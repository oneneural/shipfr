import { createHash, timingSafeEqual } from "node:crypto";
import {
	API_ROUTES,
	ERROR_CATEGORY,
	type ErrorCode,
	EVENTS_ROUTE,
	HTTP_STATUS,
	type Outcome,
	SERVICE_STATUS_ROUTE,
	SERVICE_STOP_ROUTE,
	type ServiceStatus,
	type ServiceStop,
	type ShipfrApi,
	type ShipfrError,
} from "@shipfr/contracts";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { createEventLog, type EventLog } from "./event-log.ts";
import { DEFAULT_HEARTBEAT_MS, eventStream } from "./event-stream.ts";
import { INPUT_SCHEMAS } from "./schemas.ts";

/** The largest request body: an issue body is at most 1 MiB, and JSON escaping can grow it. */
export const MAX_REQUEST_BYTES = 8 * 1024 * 1024;

export interface ServiceAppOptions {
	readonly api: ShipfrApi;
	/** The per-session bearer token every request must carry. */
	readonly token: string;
	/** The port the service listens on; read on each request, since the OS may pick it after the app is made. */
	readonly port: () => number;
	/** The service's status now, given how many requests it has answered. */
	readonly status: (requests: number) => ServiceStatus;
	/** Asked to stop by `POST /v1/service/stop`; called before that request's answer is sent. */
	readonly onStop: () => void;
	/** Told when each request starts and ends, and each event stream opens and closes, for the idle timer. */
	readonly activity?: { begin(): void; end(): void };
	/** The changes `GET /v1/events` streams; the api's writes publish to it. A new, empty log by default. */
	readonly events?: EventLog;
	/** How often an idle event stream sends a comment line. Default 15 s. */
	readonly heartbeatMs?: number;
}

type Method = keyof ShipfrApi;

/**
 * The service's HTTP app: one `POST` route per `ShipfrApi` method, answering its `Outcome` as JSON with the HTTP
 * status of its error category, plus the status and stop routes. Every request must come for 127.0.0.1 or localhost
 * on the service's port (DNS rebinding), carry no foreign `Origin`, and carry the token.
 */
export function createServiceApp(options: ServiceAppOptions): Hono {
	const { api, activity } = options;
	const events = options.events ?? createEventLog();
	const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
	const expected = digest(options.token);
	let requests = 0;
	const app = new Hono();

	app.use(async (_c, next) => {
		activity?.begin();
		try {
			await next();
		} finally {
			activity?.end();
		}
	});

	app.use(async (c, next) => {
		const port = options.port();
		const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
		// The adapter builds the URL from the Host header, so this refuses a request a rebound DNS name sent here.
		if (!hosts.includes(new URL(c.req.url).host)) {
			return refuse(
				c,
				403,
				"The service answers only requests for 127.0.0.1 or localhost on its port.",
			);
		}
		const origin = c.req.header("origin");
		if (origin !== undefined && !hosts.some((host) => origin === `http://${host}`)) {
			return refuse(c, 403, `The service refuses requests from the web page at ${origin}.`);
		}
		const given = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1];
		if (given === undefined || !timingSafeEqual(digest(given), expected)) {
			return refuse(c, 401, "The request has no valid service token.");
		}
		await next();
		requests += 1;
	});

	app.use(
		bodyLimit({
			maxSize: MAX_REQUEST_BYTES,
			onError: (c) =>
				answer(
					c,
					fail("invalid_input", `The request body is larger than ${MAX_REQUEST_BYTES} bytes.`),
					413,
				),
		}),
	);

	for (const [method, path] of Object.entries(API_ROUTES) as [Method, string][]) {
		app.post(path, async (c) => {
			let body: unknown;
			try {
				body = await c.req.json();
			} catch {
				return answer(c, fail("invalid_input", "The request body is not JSON."));
			}
			const parsed = INPUT_SCHEMAS[method].safeParse(body);
			if (!parsed.success) {
				return answer(
					c,
					fail("invalid_input", `The request body doesn't fit ${method}.`, {
						issues: parsed.error.issues.map((issue) => ({
							path: issue.path.map(String).join("."),
							message: issue.message,
						})),
					}),
				);
			}
			return answer(c, await call(api, method, parsed.data));
		});
	}

	app.get(EVENTS_ROUTE, (c) => {
		const body = eventStream({
			log: events,
			lastEventId: c.req.header("last-event-id"),
			heartbeatMs,
			...(activity === undefined ? {} : { activity }),
		});
		return new Response(body, {
			headers: {
				"content-type": "text/event-stream; charset=utf-8",
				"cache-control": "no-store",
			},
		});
	});

	app.get(SERVICE_STATUS_ROUTE, (c) =>
		answer(c, { ok: true, value: options.status(requests), warnings: [] }),
	);

	app.post(SERVICE_STOP_ROUTE, (c) => {
		const { pid, address } = options.status(requests);
		const stopped: ServiceStop = { outcome: "stopped", pid, address, removed_stale: false };
		// The service closes once requests in flight, this one included, have been answered.
		options.onStop();
		return answer(c, { ok: true, value: stopped, warnings: [] });
	});

	app.notFound((c) =>
		answer(c, fail("invalid_input", `No route ${c.req.method} ${c.req.path}.`), 404),
	);

	app.onError((error, c) =>
		answer(
			c,
			fail(
				"internal",
				`Unexpected error: ${error instanceof Error ? error.message : String(error)}`,
				{},
				"This is a bug in ShipFR. Please report it with the command you ran.",
			),
		),
	);

	return app;
}

/** Calls one method with its checked input. */
function call(api: ShipfrApi, method: Method, input: unknown): Promise<Outcome<unknown>> {
	switch (method) {
		case "listProjects":
			return api.listProjects();
		case "workspace":
			return api.workspace();
		default:
			// The schema for `method` has checked that `input` is its argument.
			return (api[method] as (input: unknown) => Promise<Outcome<unknown>>)(input);
	}
}

function answer(c: Context, outcome: Outcome<unknown>, status?: number): Response {
	const code = status ?? (outcome.ok ? 200 : HTTP_STATUS[ERROR_CATEGORY[outcome.error.code]]);
	return c.json(outcome, code as ContentfulStatusCode);
}

function refuse(c: Context, status: 401 | 403, message: string): Response {
	return answer(
		c,
		fail(
			"service.refused",
			message,
			{},
			"Run `shipfr service status`; clients read the address and token from the service's record.",
		),
		status,
	);
}

function fail(
	code: ErrorCode,
	message: string,
	details: Readonly<Record<string, unknown>> = {},
	hint?: string,
): Outcome<never> {
	const error: ShipfrError = {
		code,
		message,
		...(hint === undefined ? {} : { hint }),
		...(Object.keys(details).length === 0 ? {} : { details }),
	};
	return { ok: false, error };
}

/** A fixed-length digest, so tokens of any length compare in constant time. */
function digest(token: string): Buffer {
	return createHash("sha256").update(token).digest();
}
