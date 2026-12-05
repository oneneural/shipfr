import { createHash, timingSafeEqual } from "node:crypto";
import {
	API_ROUTES,
	ERROR_CATEGORY,
	type ErrorCode,
	EVENTS_ROUTE,
	HTTP_STATUS,
	IMAGE_ROUTE,
	type ImageReader,
	type Outcome,
	SERVICE_STATUS_ROUTE,
	SERVICE_STOP_ROUTE,
	type ServiceStatus,
	type ServiceStop,
	type ShipfrApi,
	type ShipfrError,
	WEB_CODE_ROUTE,
	WEB_SIGN_IN_ROUTE,
	type WebCode,
} from "@shipfr/contracts";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { createEventLog, type EventLog } from "./event-log.ts";
import { DEFAULT_HEARTBEAT_MS, eventStream } from "./event-stream.ts";
import { isLocalPeer, isLoopbackPeer } from "./network.ts";
import { INPUT_SCHEMAS } from "./schemas.ts";
import { NO_WEB_APP, PAGE_HEADERS, type WebApp, type WebFile } from "./web.ts";
import { createWebSessions, type WebSessions } from "./web-auth.ts";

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
	/** The built web app the service serves at its root. None: a page saying it isn't built. */
	readonly web?: WebApp;
	/** Reads the images documents and issue bodies show, by core's rules, for `GET /v1/image`. None: no images. */
	readonly images?: ImageReader;
	/** The browsers' one-time codes and sessions. New and empty by default. */
	readonly sessions?: WebSessions;
	/** The clock the codes expire by. */
	readonly now?: () => Date;
	/**
	 * The local user the service runs as. A signed-in browser is that user (`shipfr open` signed it in), so an edit
	 * it sends is made as them: its `actor` is this name, whatever the request said (SHIP-271.8). None: no actor.
	 */
	readonly user?: string;
	/**
	 * Set when the service listens on the local network (ADR 0022): it also answers requests for `addresses()` (this
	 * machine's own IPv4 addresses) on its port, from a peer on this machine or a private network. None: 127.0.0.1 only.
	 */
	readonly network?: { readonly addresses: () => readonly string[] };
}

/** What the Node adapter passes each request: the socket it came on, whose peer the network check reads. */
interface NodeBindings {
	readonly incoming?: { readonly socket?: { readonly remoteAddress?: string } };
}

type Method = keyof ShipfrApi;

/** How a request to `/v1/` proved itself: the service token, or a signed-in browser's cookie. */
type Via = "token" | "cookie";

/**
 * Why a request was refused, in `details.reason`: no valid token or cookie, a foreign Host, a foreign page, or (on the
 * local network) a peer outside it.
 */
type RefusedReason = "token" | "host" | "origin" | "peer";

/** The cookie a signed-in browser holds; the port is in its name, since browsers share cookies across ports. */
export function sessionCookieName(port: number): string {
	return `shipfr_session_${port}`;
}

/**
 * The service's HTTP app: one `POST` route per `ShipfrApi` method, answering its `Outcome` as JSON with the HTTP
 * status of its error category, plus the status and stop routes. Every request must come for 127.0.0.1 or localhost
 * on the service's port (DNS rebinding), or with `network`, for one of this machine's own addresses on it, from a
 * private peer (ADR 0022); carry no foreign `Origin`; and carry the token.
 */
export function createServiceApp(options: ServiceAppOptions): Hono {
	const { api, activity } = options;
	const events = options.events ?? createEventLog();
	const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
	const expected = digest(options.token);
	let requests = 0;
	const sessions =
		options.sessions ?? createWebSessions({ now: options.now ?? (() => new Date()) });
	const app = new Hono();
	// How each request proved itself, for the routes: a browser's edit is the local user's.
	const vias = new WeakMap<Context, Via>();

	/**
	 * The service token in `Authorization` works everywhere under `/v1/`. Without one, a signed-in browser's cookie
	 * works for ADR 0020's list of methods, the event stream and the status, and only from the service's own pages: a
	 * POST must carry the service's Origin and a JSON body (no form another page could send without a preflight), and
	 * `Sec-Fetch-Site`, when sent, must be `same-origin`.
	 */
	const authenticate = (c: Context): Via | Response => {
		const authorization = c.req.header("authorization");
		if (authorization !== undefined) {
			const given = /^Bearer (\S+)$/.exec(authorization)?.[1];
			return given !== undefined && timingSafeEqual(digest(given), expected)
				? "token"
				: refuse(c, 401, "token", "The request has no valid service token.");
		}
		const id = cookieValue(c.req.header("cookie"), sessionCookieName(options.port()));
		if (id === undefined || !sessions.isSession(id)) {
			return refuse(c, 401, "token", "The request has no valid service token.");
		}
		const site = c.req.header("sec-fetch-site");
		if (
			(site !== undefined && site !== "same-origin") ||
			(c.req.method !== "GET" &&
				(c.req.header("origin") === undefined || !isJson(c.req.header("content-type"))))
		) {
			return refuse(c, 403, "origin", "A browser may call the service only from its own pages.");
		}
		if (!BROWSER_ROUTES.has(`${c.req.method} ${c.req.path}`)) {
			return refuse(c, 403, "token", `${c.req.method} ${c.req.path} needs the service token.`);
		}
		return "cookie";
	};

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
		const loopback = [`127.0.0.1:${port}`, `localhost:${port}`];
		// The adapter builds the URL from the Host header, so this refuses a request a rebound DNS name sent here.
		const host = new URL(c.req.url).host;
		const origin = c.req.header("origin");
		const { network } = options;
		// On the network, every request's peer is checked first, whatever Host it names (ADR 0022). Off it, the
		// service listens on 127.0.0.1 only, so every peer is this machine.
		const peer = (c.env as NodeBindings | undefined)?.incoming?.socket?.remoteAddress;
		if (network !== undefined && !isLocalPeer(peer)) {
			return refuse(
				c,
				403,
				"peer",
				`The service answers only this machine and private network addresses, not ${peer ?? "an unknown peer"}.`,
			);
		}
		if (loopback.includes(host)) {
			// Another machine naming 127.0.0.1 or localhost is lying about where it sent the request.
			if (network !== undefined && !isLoopbackPeer(peer)) {
				return refuse(
					c,
					403,
					"host",
					"The service answers requests for 127.0.0.1 or localhost only from this machine.",
				);
			}
			if (origin !== undefined && !loopback.some((allowed) => origin === `http://${allowed}`)) {
				return refuse(
					c,
					403,
					"origin",
					`The service refuses requests from the web page at ${origin}.`,
				);
			}
			return next();
		}
		// Only an IP literal of this machine's: a DNS name, even one that resolves here, is refused (ADR 0022).
		if (
			network === undefined ||
			!network.addresses().some((address) => host === `${address}:${port}`)
		) {
			return refuse(
				c,
				403,
				"host",
				network === undefined
					? "The service answers only requests for 127.0.0.1 or localhost on its port."
					: "The service answers only requests for 127.0.0.1, localhost or this machine's network addresses on its port.",
			);
		}
		// A page on the network address may call only its own origin, never 127.0.0.1's or another address's.
		if (origin !== undefined && origin !== `http://${host}`) {
			return refuse(
				c,
				403,
				"origin",
				`The service refuses requests from the web page at ${origin}.`,
			);
		}
		await next();
	});

	app.use("/v1/*", async (c, next) => {
		const via = authenticate(c);
		if (typeof via !== "string") return via;
		vias.set(c, via);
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
			const browser = vias.get(c) === "cookie";
			const unnamed = browser && options.user === undefined ? NEEDS_USER[method] : undefined;
			if (unnamed !== undefined) {
				// A page never names who acts (ADR 0020): with no local user to record, the browser can't make this write.
				return answer(
					c,
					fail(
						"invalid_input",
						`This service can't tell which user it runs as, so it can't record ${unnamed.who}.`,
						{ field: "actor" },
						`Run \`${unnamed.command}\` in a terminal instead.`,
					),
				);
			}
			const input = browser ? asBrowser(method, parsed.data, options.user) : parsed.data;
			return answer(c, await call(api, method, input));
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

	// An image a document or an issue body shows (SHIP-305.3): core resolves, bounds and types it; this only answers
	// its bytes, with headers that keep them an image, or its refusal as JSON.
	app.get(IMAGE_ROUTE, async (c) => {
		const { images } = options;
		if (images === undefined) {
			return answer(c, fail("invalid_input", `No route GET ${IMAGE_ROUTE}.`), 404);
		}
		// Each parameter once: undefined when absent, null when given more than once.
		const one = (name: string): string | undefined | null => {
			const values = c.req.queries(name) ?? [];
			return values.length > 1 ? null : values[0];
		};
		const project = one("project");
		const src = one("src");
		const document = one("document");
		if (!project || typeof src !== "string" || document === null || document === "") {
			return answer(
				c,
				fail(
					"invalid_input",
					`GET ${IMAGE_ROUTE} needs one \`project\` and one \`src\`, and at most one \`document\`.`,
					{ fields: ["project", "src", "document"] },
				),
			);
		}
		const read = await images.readImage({
			scope: { cwd: "/", project },
			src,
			...(document === undefined ? {} : { document }),
		});
		if (!read.ok) return answer(c, read);
		const { bytes, type } = read.value;
		return c.body(bytes as Uint8Array<ArrayBuffer>, 200, {
			...IMAGE_HEADERS,
			"content-type": type,
			"content-length": String(bytes.length),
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

	app.post(WEB_CODE_ROUTE, (c) => {
		// The `/v1/` check let this request through, so an `Authorization` header here is the valid token.
		if (c.req.header("authorization") === undefined) {
			return refuse(c, 403, "token", "Only a holder of the service token can mint a sign-in code.");
		}
		const { code, expiresAt } = sessions.mintCode();
		const value: WebCode = { code, expires_at: iso(expiresAt) };
		return answer(c, { ok: true, value, warnings: [] });
	});

	// A code works once: a valid one sets the browser's cookie, and every answer redirects to a URL without it.
	app.get(WEB_SIGN_IN_ROUTE, (c) => {
		const id = sessions.redeem(c.req.query("code") ?? "");
		const headers: Record<string, string> = {
			...PAGE_HEADERS,
			"cache-control": "no-store",
			location: samePath(c.req.query("to")),
		};
		if (id !== undefined) {
			headers["set-cookie"] =
				`${sessionCookieName(options.port())}=${id}; Path=/; HttpOnly; SameSite=Strict`;
		}
		return c.body(null, 303, headers);
	});

	// The web app: its files, and its page for every other path outside `/v1/`, where the app routes itself.
	app.get("*", async (c, next) => {
		if (c.req.path.startsWith("/v1/") || c.req.path === "/v1") return next();
		const file = (await options.web?.file(c.req.path)) ?? (await options.web?.page());
		return file === undefined ? c.html(NO_WEB_APP, 200, PAGE_HEADERS) : send(c, file);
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
		case "home":
			return api.home();
		case "listAgents":
			return api.listAgents();
		default:
			// The schema for `method` has checked that `input` is its argument.
			return (api[method] as (input: unknown) => Promise<Outcome<unknown>>)(input);
	}
}

function answer(c: Context, outcome: Outcome<unknown>, status?: number): Response {
	const code = status ?? (outcome.ok ? 200 : HTTP_STATUS[ERROR_CATEGORY[outcome.error.code]]);
	return c.json(outcome, code as ContentfulStatusCode);
}

function refuse(c: Context, status: 401 | 403, reason: RefusedReason, message: string): Response {
	return answer(
		c,
		fail(
			"service.refused",
			message,
			{ reason },
			"Run `shipfr service status`; clients read the address and token from the service's record. In a browser, run `shipfr open`.",
		),
		status,
	);
}

/**
 * The methods a signed-in browser may call (ADR 0020): the reads the web app uses (an issue's comments among them,
 * SHIP-300.5; adding one needs the token; a project's ready work and its executions for Home, SHIP-299.4; the images
 * documents and issue bodies show, SHIP-305.3, with `GET /v1/image`; one execution and its entries for the agents
 * view, the issue's agent work and the execution page, SHIP-314.1), creating
 * an issue, editing one,
 * moving one in the manual order (SHIP-289.3), ending a project's claims after a confirmation (SHIP-289.9),
 * creating a project in the home (SHIP-299.3) and saving a document in a writable mount (SHIP-305.5). Everything else,
 * adding an existing folder, the home, binding, mount, import, workflow, document create, milestone, agent and
 * execution writes, every other claim write and the index rebuild, needs the token. A new browser feature amends ADR 0020 and this list.
 */
const BROWSER_METHODS: readonly Method[] = [
	"listProjects",
	"showProject",
	"listIssues",
	"showIssue",
	"listComments",
	"listMilestones",
	"showMilestone",
	"listDocs",
	"showDoc",
	"showImage",
	"search",
	"indexStatus",
	"showWorkflow",
	"listAgents",
	"readyIssues",
	"listExecutions",
	"showExecution",
	"createIssue",
	"editIssue",
	"rankIssue",
	"resetClaims",
	"createProject",
	"updateDoc",
];

/**
 * The browser writes that must name the local user, and the terminal command to use instead: a service that can't
 * name its user refuses them from a page rather than record a name the page chose (ADR 0020).
 */
const NEEDS_USER: Partial<Record<Method, { readonly who: string; readonly command: string }>> = {
	resetClaims: { who: "who reset the claims", command: "shipfr project reset-claims" },
	createProject: { who: "who created the project", command: "shipfr project create" },
};

/**
 * The headers on an image's bytes (SHIP-305.3): its type as core read it from the bytes, never guessed again; nothing
 * it could load or run even if opened as a page; no use by another origin; read again each time.
 */
const IMAGE_HEADERS: Readonly<Record<string, string>> = {
	"x-content-type-options": "nosniff",
	"content-security-policy": "default-src 'none'; sandbox",
	"cross-origin-resource-policy": "same-origin",
	"referrer-policy": "no-referrer",
	"cache-control": "no-store",
};

/** The routes a signed-in browser may call: ADR 0020's methods, the images, the event stream and the status. */
const BROWSER_ROUTES: ReadonlySet<string> = new Set([
	...BROWSER_METHODS.map((method) => `POST ${API_ROUTES[method]}`),
	`GET ${IMAGE_ROUTE}`,
	`GET ${EVENTS_ROUTE}`,
	`GET ${SERVICE_STATUS_ROUTE}`,
]);

/**
 * A signed-in browser's request as the local user makes it: a create's (issue or project), an edit's, a move's or a reset's `actor` is
 * the user the service runs as, never a name the page sent, so the change event and the epoch's record say who it was
 * (SHIP-271.8, ADR 0020). A page holds no claim and has no override (ADR 0020), so a `holder` or `override` it sends
 * is dropped.
 */
function asBrowser(method: Method, input: unknown, user: string | undefined): unknown {
	if (typeof input !== "object" || input === null) return input;
	if (method === "createIssue" || method === "resetClaims" || method === "createProject") {
		const { actor: _actor, ...rest } = input as { readonly actor?: string };
		return user === undefined ? rest : { ...rest, actor: user };
	}
	if (method !== "editIssue" && method !== "rankIssue") return input;
	const {
		actor: _actor,
		holder: _holder,
		override: _override,
		...rest
	} = input as { readonly actor?: string; readonly holder?: unknown; readonly override?: unknown };
	return user === undefined ? rest : { ...rest, actor: user };
}

/** Whether a `Content-Type` names JSON: `application/json`, with or without parameters. */
function isJson(type: string | undefined): boolean {
	return type?.split(";")[0]?.trim().toLowerCase() === "application/json";
}

/** The value of one cookie in a `Cookie` header. */
function cookieValue(header: string | undefined, name: string): string | undefined {
	for (const pair of (header ?? "").split(";")) {
		const at = pair.indexOf("=");
		if (at > 0 && pair.slice(0, at).trim() === name) return pair.slice(at + 1).trim();
	}
	return undefined;
}

/** A path on this service to go to after signing in: `/` unless `to` is a path here (not `//host`, no backslash). */
function samePath(to: string | undefined): string {
	return to !== undefined && /^\/(?![/\\])[^\\\s]*$/.test(to) ? to : "/";
}

function send(c: Context, file: WebFile): Response {
	return c.body(file.body as Uint8Array<ArrayBuffer>, 200, {
		...PAGE_HEADERS,
		"content-type": file.type,
		"cache-control": file.immutable ? "public, max-age=31536000, immutable" : "no-store",
	});
}

function iso(date: Date): string {
	return date.toISOString().replace(/\.\d{3}Z$/, "Z");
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
