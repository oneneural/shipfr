import { createHash, timingSafeEqual } from "node:crypto";
import {
	API_ROUTES,
	API_VERSION,
	API_VERSION_HEADER,
	ERROR_CATEGORY,
	type ErrorCode,
	EVENTS_ROUTE,
	HTTP_STATUS,
	IMAGE_ROUTE,
	type ImageReader,
	isWriteCall,
	type LogSink,
	MAX_REQUEST_BYTES,
	OPENAPI_ROUTE,
	type Outcome,
	OWNER_UNCHECKED,
	SERVICE_STATUS_ROUTE,
	SERVICE_STOP_ROUTE,
	type ServiceStatus,
	type ServiceStop,
	type SettingsShow,
	type ShipfrApi,
	type ShipfrError,
	type ShowImageInput,
	WEB_KEY_ROUTE,
	withNextStep,
} from "@shipfr/contracts";
import type { BrowserKey } from "@shipfr/store";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { BROWSER_ROUTES, LOCAL_ONLY } from "./browser-routes.ts";
import { compressAnswer } from "./compress.ts";
import { createEventLog, type EventLog } from "./event-log.ts";
import { DEFAULT_HEARTBEAT_MS, eventStream } from "./event-stream.ts";
import { isLocalPeer, isLoopbackPeer, isOwnAddress, unmapped } from "./network.ts";
import { type FromOffMachine, fromOffMachine } from "./off-machine.ts";
import {
	type ConnectionEnds,
	createOwnerCheck,
	errorCode,
	type OwnerAnswer,
	type OwnerCheck,
	type OwnerConnection,
} from "./owner.ts";
import { forOffLoopback, placesIn, saysAnotherPath } from "./paths.ts";
import { apiReference, referenceText } from "./reference.ts";
import { INPUT_SCHEMAS } from "./schemas.ts";
import { NO_WEB_APP, PAGE_HEADERS, type WebApp, type WebFile } from "./web.ts";

export interface ServiceAppOptions {
	readonly api: ShipfrApi;
	/** The per-session bearer token: the CLI and MCP send it, and every route outside ADR 0020's browser list needs it. */
	readonly token: string;
	/**
	 * The per-session read token (ADR 0035): a request that carries it may call the read methods (`API_ACCESS`), the
	 * status, the event stream, the images and the reference; every other route answers 403 `access.read_only` before it runs. None:
	 * no read token is accepted.
	 */
	readonly readToken?: string;
	/** The port the service listens on; read on each request, since the OS may pick it after the app is made. */
	readonly port: () => number;
	/** The service's status now, given how many requests it has answered. */
	readonly status: (requests: number) => ServiceStatus;
	/** Asked to stop by `POST /v1/service/stop`; called before that request's answer is sent. */
	readonly onStop: () => void;
	/** Told when each request starts and ends, and each event stream opens and closes, for the idle timer. */
	readonly activity?: { begin(): void; end(): void };
	/**
	 * Asked before each ShipFR method runs: false refuses it unrun, because the service is stopping (503
	 * `service.unavailable`, `details: { sent: false, reason: "stopping" }`); true runs it, and `end` follows once its
	 * answer is made. None: every call runs.
	 */
	readonly calls?: { begin(): boolean; end(): void };
	/** The changes `GET /v1/events` streams; the api's writes publish to it. A new, empty log by default. */
	readonly events?: EventLog;
	/** How often an idle event stream sends a comment line. Default 15 s. */
	readonly heartbeatMs?: number;
	/** The built web app the service serves at its root. None: a page saying it isn't built. */
	readonly web?: WebApp;
	/**
	 * The largest request body, `limits.request_bytes` (ADR 0033), read once when the service starts; a larger one is
	 * 413 `limit.exceeded`. None: its default, 8 MiB.
	 */
	readonly requestBytes?: number;
	/** Reads the images documents and issue bodies show, by core's rules, for `GET /v1/image`. None: no images. */
	readonly images?: ImageReader;
	/** The key the web app seals its private cookies with, for `GET /v1/web/key` (ADR 0033). None: no such route. */
	readonly browserKey?: BrowserKey;
	/**
	 * The local user the service runs as. A browser's request (one without the token) is made as them: its `actor` is
	 * this name, whatever the request said (SHIP-271.8, ADR 0023). None: no actor.
	 */
	readonly user?: string;
	/**
	 * The data folder and the OS user's home (ADR 0034, 2026-12-09): places ShipFR's words may name that an answer
	 * doesn't, replaced whole for a page off loopback. None: only the answer's own places and the projects'.
	 */
	readonly places?: { readonly dataFolder?: string; readonly home?: string };
	/**
	 * Set when the service listens on the local network (ADR 0022): it also answers requests for `addresses()` (this
	 * machine's own IPv4 addresses) on its port, from a peer on this machine or a private network. None: 127.0.0.1 only.
	 * `isOwn` says whether a peer's address that `addresses()` leaves out is this machine's all the same (`isOwnAddress`
	 * by default; tests fake it).
	 */
	readonly network?: {
		readonly addresses: () => readonly string[];
		readonly isOwn?: (peer: string, service: string) => Promise<boolean>;
	};
	/**
	 * The OS user the service runs as, by UID (ADR 0033): every connection from this machine must come from them. Read
	 * in `apps/shipfr/src/bin.ts` and passed in. On Windows `ownerAccount` names them instead. Neither (a UID the
	 * process can't tell): no owner check.
	 */
	readonly ownerUid?: number;
	/** On Windows, the account the service runs as (`HOST\\dana`, `windowsAccount`); its owner check names it (ADR 0036). */
	readonly ownerAccount?: string;
	/** Finds who holds a connection's other end; this platform's check for the owner by default (tests fake it). */
	readonly ownerCheck?: OwnerCheck;
	/**
	 * The ends each connection opened with (`runService` keeps them from the server's `connection` event), which the
	 * peer and owner checks read: a reset socket no longer knows its own. None: the socket's ends as the request finds
	 * them, and a request whose peer is unknown is refused.
	 */
	readonly connections?: ConnectionEnds;
	/** One line for the service's log, through the funnel, such as an owner check that failed; never a request body. */
	readonly log?: LogSink;
}

/** What the Node adapter passes each request: the socket it came on, whose ends the network and owner checks read. */
interface NodeBindings {
	readonly incoming?: { readonly socket?: NodeSocket };
}

/** The ends of a request's socket. */
interface NodeSocket {
	readonly remoteAddress?: string;
	readonly remotePort?: number;
	readonly localAddress?: string;
	readonly localPort?: number;
}

type Method = keyof ShipfrApi;

/**
 * How a request to `/v1/` came: with the service token (the CLI and MCP), with the read token (a read-only connection,
 * ADR 0035), or without either from the app's own page.
 */
type Via = "token" | "read" | "browser";

/**
 * Why a request was refused, in `details.reason`: no valid token for its route, a foreign Host, a foreign page, (on
 * the local network) a peer outside it, a connection from this machine that isn't the owner's or whose user couldn't
 * be checked (ADR 0033), or a page off loopback asking for what this machine's own pages alone may read or change
 * (ADR 0034).
 */
type RefusedReason =
	| "token"
	| "host"
	| "origin"
	| "peer"
	| "owner"
	| typeof OWNER_UNCHECKED
	| "local_only";

/** Old sign-in links (`/signin?code=...&to=...`, ADR 0007) still work: they redirect to their page (ADR 0023). */
const OLD_SIGN_IN_ROUTE = "/signin";

/**
 * The service's HTTP app: one `POST` route per `ShipfrApi` method, answering its `Outcome` as JSON with the HTTP
 * status of its error category, plus the status and stop routes. Every request must come for 127.0.0.1 or localhost
 * on the service's port (DNS rebinding), or with `network`, for one of this machine's own addresses on it, from a
 * private peer (ADR 0022), and carry no foreign `Origin`. With the token it may call every route; without it, only
 * ADR 0020's browser routes, from the service's own pages (ADR 0023).
 */
export function createServiceApp(options: ServiceAppOptions): Hono {
	const { api, activity } = options;
	const events = options.events ?? createEventLog();
	const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
	const expected = digest(options.token);
	const expectedRead = options.readToken === undefined ? undefined : digest(options.readToken);
	let requests = 0;
	const app = new Hono();
	// How each request proved itself, for the routes: a browser's edit is the local user's.
	const vias = new WeakMap<Context, Via>();
	const ownerCheck =
		options.ownerCheck ??
		createOwnerCheck({ uid: options.ownerUid, account: options.ownerAccount });
	// One answer per connection: a browser's keep-alive connection is checked once, not on every request. An answer that
	// couldn't tell isn't kept, so the next request on the connection is checked again.
	const callers = new WeakMap<NodeSocket, Promise<OwnerAnswer | { readonly kind: "elsewhere" }>>();
	// A failed check is logged once per cause, so a refused flood doesn't fill the log.
	const failures = new Set<string>();
	const log: LogSink = options.log ?? (() => undefined);
	/** The ends of a request's connection: as it opened, else as its socket says now. */
	const endsOf = (socket: NodeSocket): OwnerConnection =>
		options.connections?.of(socket) ?? {
			remoteAddress: socket.remoteAddress,
			remotePort: socket.remotePort,
			localAddress: socket.localAddress,
			localPort: socket.localPort,
		};
	/** The address a request came from, as its connection says; undefined when it came on no socket. */
	const peerOf = (c: Context): string | undefined => {
		const socket = (c.env as NodeBindings | undefined)?.incoming?.socket;
		return socket === undefined ? undefined : endsOf(socket).remoteAddress;
	};
	/**
	 * Whether a request is a page's from off loopback (ADR 0034, 2026-12-09): no token, with the network setting on, from
	 * a peer that isn't this machine's loopback. Such a page is told no place on this machine (`forOffLoopback`). Off
	 * the network every peer is loopback; a token call is told what it asks.
	 */
	const offLoopback = (c: Context): boolean => vias.get(c) === "browser" && offMachine(c);
	/**
	 * Whether a call, a page's or a token's, is from another machine: with the network setting on, from any peer but
	 * this machine's loopback, its own network address included. Such a call names no place here (`fromOffMachine`).
	 */
	const offMachine = (c: Context): boolean =>
		options.network !== undefined && !isLoopbackPeer(peerOf(c));
	/** The data folder and the home, for every answer's words. */
	const own = [options.places?.dataFolder, options.places?.home].filter(
		(place): place is string => place !== undefined && place !== "",
	);
	/**
	 * An answer as the request's page may be told it. Its words name the projects' folders unquoted, so a folder with
	 * a space in it is replaced whole by its place: the answer's own, the data folder and the home, and the places
	 * every registered project names when the words name any path the answer doesn't name exactly (a search's warning
	 * about another project). The home, a parent of most projects, never counts as naming one.
	 */
	const shown = async <T>(c: Context, value: T): Promise<T> => {
		if (!offLoopback(c)) return value;
		const data = options.places?.dataFolder;
		if (!saysAnotherPath(value, data === undefined || data === "" ? [] : [data])) {
			return forOffLoopback(value, own);
		}
		const listed = await api.listProjects().catch(() => undefined);
		return forOffLoopback(value, [...own, ...(listed?.ok === true ? placesIn(listed.value) : [])]);
	};
	/**
	 * Whether a connection comes from this machine, whatever address of it the caller chose. With the network setting
	 * off always, since the service listens on 127.0.0.1 only: a program here may call that from any of the machine's
	 * addresses. A peer that can't be told (no socket, or one reset before its ends were kept) counts as this machine.
	 */
	const isThisMachine = async (ends: OwnerConnection | undefined): Promise<boolean> => {
		const { network } = options;
		if (network === undefined || ends?.remoteAddress === undefined) return true;
		if (isLoopbackPeer(ends.remoteAddress)) return true;
		const peer = unmapped(ends.remoteAddress);
		if (network.addresses().includes(peer)) return true;
		return await (network.isOwn ?? isOwnAddress)(peer, unmapped(ends.localAddress ?? "127.0.0.1"));
	};
	/** Who a connection is from: another machine, or on this one whoever its owner check says. */
	const judge = async (
		check: OwnerCheck,
		ends: OwnerConnection,
	): Promise<OwnerAnswer | { readonly kind: "elsewhere" }> => {
		try {
			return (await isThisMachine(ends)) ? await check(ends) : { kind: "elsewhere" };
		} catch (error) {
			// Never the error's own words, which could name a process or a command line.
			return { kind: "failed", cause: `the check threw (${errorCode(error) ?? "no code"})` };
		}
	};
	/**
	 * Whether a connection may call the service: another machine's (which ADR 0022's rules judge), or the owner's. Asked
	 * once per socket, and again only after a check that couldn't tell; fail closed (ADR 0033). What it answers is why
	 * not: another user's, or one it couldn't check.
	 */
	const mayCall = async (
		socket: NodeSocket | undefined,
		ends: OwnerConnection | undefined,
	): Promise<"yes" | "owner" | typeof OWNER_UNCHECKED> => {
		if (ownerCheck === undefined) return "yes";
		const start = performance.now();
		let answer: ReturnType<typeof judge> | undefined;
		if (socket === undefined || ends === undefined) {
			answer = Promise.resolve({ kind: "failed", cause: "the request came on no socket" });
		} else {
			answer = callers.get(socket);
			if (answer === undefined) {
				answer = judge(ownerCheck, ends);
				callers.set(socket, answer);
			}
		}
		const found = await answer;
		if (found.kind !== "failed") return found.kind === "other" ? "owner" : "yes";
		if (socket !== undefined && callers.get(socket) === answer) callers.delete(socket);
		if (!failures.has(found.cause)) {
			failures.add(found.cause);
			const each = (found.tools ?? []).map(({ tool, ms }) => `${tool} ${ms} ms`).join(", ");
			const after = Math.round(performance.now() - start);
			log(
				"owner",
				`check failed after ${after} ms: ${found.cause}${each === "" ? "" : ` (${each})`}`,
			);
		}
		return OWNER_UNCHECKED;
	};

	/**
	 * The service token in `Authorization` works everywhere under `/v1/`. Without one, a request is a browser's (ADR
	 * 0023): it may call ADR 0020's list of methods, the images, the event stream and the status, and only from the
	 * service's own pages: a POST must carry the service's Origin (the Host check has matched it to the Host) and a
	 * JSON body (no form another page could send without a preflight), and `Sec-Fetch-Site`, when sent, must be
	 * `same-origin`. The read token (ADR 0035) is compared like the token, both in constant time, and makes a read-only
	 * connection. A wrong token is refused, never judged as a browser.
	 */
	const authenticate = (c: Context): Via | Response => {
		const authorization = c.req.header("authorization");
		if (authorization !== undefined) {
			const given = /^Bearer (\S+)$/.exec(authorization)?.[1];
			if (given !== undefined) {
				const found = digest(given);
				// Both compared every time, so the answer's timing doesn't say which token was near.
				const full = timingSafeEqual(found, expected);
				const read = expectedRead !== undefined && timingSafeEqual(found, expectedRead);
				if (full) return "token";
				if (read) return "read";
			}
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
			return refuse(c, 401, "token", `${c.req.method} ${c.req.path} needs the service token.`);
		}
		// What only this machine's own pages may read or change (ADR 0034), refused before the body is read: off the
		// network every peer is loopback. The writes also need the owner check, the one thing that says a page on this
		// machine is the owner's: without it (Windows, or a UID the process can't tell) a page gets the command instead.
		const local = LOCAL_ONLY.get(`${c.req.method} ${c.req.path}`);
		if (local !== undefined) {
			if (offMachine(c)) {
				return refuse(c, 403, "local_only", local.offLoopback, local.hint);
			}
			if (local.owner && ownerCheck === undefined) {
				return refuse(
					c,
					403,
					"local_only",
					`This ShipFR can't tell which user a page on this machine belongs to, so a page can't ${local.what}.`,
					local.hint,
				);
			}
		}
		return "browser";
	};

	// Every answer under /v1/ says the API version it was made by (ADR 0035): a success, every refusal (the checks
	// below, a read-only connection's, an asked version's, a body too large), a route not found, a thrown error and the
	// event stream. Set once the answer is made, so nothing on the way can leave it out; the web app's pages don't carry it.
	app.use(async (c, next) => {
		await next();
		if (c.req.path === "/v1" || c.req.path.startsWith("/v1/")) {
			c.res.headers.set(API_VERSION_HEADER, API_VERSION);
		}
	});

	// Compressed for another machine only (SHIP-410.2): on this one it saves nothing. Never the page's key.
	app.use(async (c, next) => {
		await next();
		if (options.network === undefined || isLoopbackPeer(peerOf(c))) return;
		if (c.req.path !== WEB_KEY_ROUTE) await compressAnswer(c);
	});

	// The key the page seals its private cookies with is never cached: not its answer, nor any refusal of it.
	app.use(WEB_KEY_ROUTE, async (c, next) => {
		await next();
		c.res.headers.set("cache-control", "no-store");
	});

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
		// On the network, every request's peer is checked first, whatever Host it names (ADR 0022).
		const socket = (c.env as NodeBindings | undefined)?.incoming?.socket;
		const ends = socket === undefined ? undefined : endsOf(socket);
		const peer = ends?.remoteAddress;
		if (network !== undefined && !isLocalPeer(peer)) {
			return refuse(
				c,
				403,
				"peer",
				`The service answers only this machine and private network addresses, not ${peer ?? "an unknown peer"}.`,
			);
		}
		// A connection from this machine must be the owner's, with the token or without, for the API and the pages alike
		// (ADR 0033). Another machine keeps ADR 0022's rules.
		const may = await mayCall(socket, ends);
		if (may === "owner") {
			return refuse(
				c,
				403,
				"owner",
				"This ShipFR belongs to another user on this machine.",
				"Run your own: shipfr service start.",
			);
		}
		// Not known to be another user's, so it isn't called that. Nothing has been read yet, so the call never ran.
		if (may === OWNER_UNCHECKED) {
			return refuse(
				c,
				403,
				OWNER_UNCHECKED,
				"ShipFR couldn't check who is calling, so it refused the call. Nothing was read or changed.",
				"Try again: on a busy machine the check can run out of time. If it keeps failing, `service.log` in ShipFR's data folder says why.",
			);
		}
		// A credential is never read from a URL (ADR 0033): one in the query string is refused, after the peer and the
		// owner and before anything else, so no address with a token in it works anywhere, or is worth keeping.
		const names = [...new URL(c.req.url).searchParams.keys()].map((name) =>
			name.trim().toLowerCase(),
		);
		if (names.some((name) => CREDENTIAL_PARAMS.has(name))) {
			return refuse(
				c,
				401,
				"token",
				"The service never reads a credential from a URL; send the token in the Authorization header.",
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
		// The version a program asks for (ADR 0035), once the request has proved itself and before the read-only check and
		// the body: one this service doesn't have is refused unrun. Without the header nothing is checked.
		const asked = c.req.header(API_VERSION_HEADER);
		if (asked !== undefined) {
			const refused = versionRefusal(asked);
			if (refused !== undefined) return answer(c, refused);
		}
		// A read-only connection's refused routes (ADR 0035), before anything is read: the stop, and the web app's key.
		// HEAD runs the GET handler (Hono) with its method unchanged, so it is judged as the GET it is.
		const route = `${c.req.method === "HEAD" ? "GET" : c.req.method} ${c.req.path}`;
		if (via === "read" && READ_REFUSED_ROUTES.has(route)) return readOnly(c, { route });
		vias.set(c, via);
		await next();
		requests += 1;
	});
	const requestBytes = options.requestBytes ?? MAX_REQUEST_BYTES;
	app.use(
		bodyLimit({
			maxSize: requestBytes,
			onError: (c) => {
				// The size the request declares; one sent in chunks is known only to be past the limit.
				const declared = Number(c.req.header("content-length"));
				const size =
					Number.isSafeInteger(declared) && declared > requestBytes ? declared : requestBytes + 1;
				return answer(c, { ok: false, error: tooLargeBody(requestBytes, size) }, 413);
			},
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
			// A read-only connection calls the reads only (ADR 0035): a write, or a read in its writing form, is refused
			// here, before every other check and before `calls.begin`, so nothing runs, is written or is published.
			if (vias.get(c) === "read" && isWriteCall(method, body)) return readOnly(c, { method });
			// Only a person approves a plan or asks for changes (ADR 0026): a page is one (its author is the local user,
			// `web`), and a token call only when it carries the CLI's terminal mark. Any other is refused before it runs.
			if (method === "reviewPlan" && vias.get(c) !== "browser" && !terminalMarked(body)) {
				return answer(
					c,
					fail(
						"review.person_required",
						"Only a person approves a plan or asks for changes: from the web issue page, or with the CLI in a terminal. Nothing was written.",
						{ via: viaOf(body) },
						"Open the issue in the web app (`shipfr open`), or run `shipfr issue approve <ref>` yourself in a terminal, without --json.",
					),
				);
			}
			// A page's comment is the local user's (SHIP-428): it names no author, its own included, so none it sends could
			// pass for one the service chose.
			if (method === "addComment" && vias.get(c) === "browser" && namesAuthor(body)) {
				return answer(
					c,
					fail(
						"invalid_input",
						"A page's comment is written as the user ShipFR runs as, so a page can't name its author. Nothing was written.",
						{ field: "author" },
						"Leave `author` out.",
					),
				);
			}
			// Only a page is `web` (ADR 0029): a token call that claims it, to pass for a person's answer or comment, is
			// refused.
			if (
				(REQUEST_WRITES.has(method) || method === "addComment") &&
				vias.get(c) !== "browser" &&
				viaOf(body) === "web"
			) {
				return answer(
					c,
					fail(
						"invalid_input",
						"Only the web page writes as `web`; a program names its own surface (`cli`, `terminal`, `mcp <client>`). Nothing was written.",
						{ field: "author.via" },
					),
				);
			}
			// An elicited answer (ADR 0029, call 3) is ShipFR's MCP server reporting what the person at its client
			// answered in the form: an answer only, from a token call, like the CLI's terminal mark (ADR 0026). A page
			// or another request write can't claim it.
			const via = viaOf(body);
			if (
				REQUEST_WRITES.has(method) &&
				isElicited(via) &&
				(method !== "answerRequest" || vias.get(c) === "browser")
			) {
				return answer(
					c,
					fail(
						"invalid_input",
						"Only an answer from ShipFR's MCP server, asked inline in its client's form, is `elicitation`; a program names its own surface (`cli`, `terminal`, `mcp <client>`). Nothing was written.",
						{ field: "author.via" },
					),
				);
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
			// From another machine: its project by key or UID, and no place here, told by the text before anything is
			// looked up (SHIP-515).
			const judged = offMachine(c)
				? fromOffMachine(method, parsed.data)
				: { ok: true as const, input: parsed.data };
			if (!judged.ok) return refuseSent(c, judged);
			const browser = vias.get(c) === "browser";
			// A page adds a folder that already holds a project, never writes a descriptor into one (ADR 0034).
			if (
				browser &&
				method === "addProject" &&
				(parsed.data as { readonly init?: unknown }).init !== undefined
			) {
				return answer(
					c,
					fail(
						"invalid_input",
						"A page adds a folder that already holds a project; it never starts one in a folder. Nothing was written.",
						{ field: "init" },
						"Initialise a folder with `shipfr project add --init`.",
					),
				);
			}
			// Every write keeps its revision (ADR 0034): a page mounts or unmounts at the descriptor revision it read, so a
			// descriptor changed since is refused rather than written over. A token call may still leave it out.
			if (
				browser &&
				(method === "mountDocs" || method === "unmountDocs") &&
				(parsed.data as { readonly expected_revision?: unknown }).expected_revision === undefined
			) {
				return answer(
					c,
					fail(
						"invalid_input",
						"A page changes a project's mounts only at the descriptor revision it read. Nothing was written.",
						{ field: "expected_revision" },
						"Read the project again, then send its descriptor's revision as `expected_revision`.",
					),
				);
			}
			// A page is a person, never a runner (ADR 0030): it withdraws a control, and only the runner accepts or refuses.
			if (
				browser &&
				method === "ackControl" &&
				(parsed.data as { readonly outcome?: unknown }).outcome !== "withdrawn"
			) {
				return answer(
					c,
					fail(
						"invalid_input",
						"A page can withdraw a control, not accept or refuse it: the attempt's runner answers it. Nothing was written.",
						{ field: "outcome" },
						"The runner answers with `shipfr control ack <id> --accept` or MCP's control_ack.",
					),
				);
			}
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
			const input = browser
				? asBrowser(method, judged.input, options.user, offLoopback(c))
				: isElicited(via)
					? asElicited(judged.input, options.user)
					: judged.input;
			// Checked once the body is read, so a refused call's connection closes cleanly. A stopping service runs no
			// call, so a client that gets no answer from a clean stop knows its call never ran (SHIP-326).
			if (options.calls?.begin() === false) {
				return answer(
					c,
					fail(
						"service.unavailable",
						"The service is stopping, so it didn't run this call. Nothing was written.",
						{ sent: false, reason: "stopping" },
						"Send it again: with no service running, the CLI runs it in-process and MCP starts the service again.",
					),
					503,
				);
			}
			try {
				const outcome = await call(api, method, input);
				return answer(c, browser ? await shown(c, forPage(method, outcome)) : outcome);
			} finally {
				options.calls?.end();
			}
		});
	}

	app.get(EVENTS_ROUTE, (c) => {
		const body = eventStream({
			log: events,
			lastEventId: c.req.header("last-event-id"),
			heartbeatMs,
			...(activity === undefined ? {} : { activity }),
			...(offLoopback(c) ? { shown: <E>(event: E): E => forOffLoopback(event, own) } : {}),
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
		const input: ShowImageInput = {
			scope: { cwd: "/", project },
			src,
			...(document === undefined ? {} : { document }),
		};
		const judged = offMachine(c)
			? fromOffMachine("showImage", input)
			: { ok: true as const, input };
		if (!judged.ok) return refuseSent(c, judged);
		const read = await images.readImage(judged.input as ShowImageInput);
		if (!read.ok) return answer(c, await shown(c, read));
		const { bytes, type } = read.value;
		return c.body(bytes as Uint8Array<ArrayBuffer>, 200, {
			...IMAGE_HEADERS,
			"content-type": type,
			"content-length": String(bytes.length),
		});
	});

	// The key the page seals its private cookies with (ADR 0033): the owner check above keeps it to the owner, and no
	// cache keeps a copy (the middleware above). On the network (ADR 0022) a browser gets it only from this machine's
	// loopback: a page on another machine has no WebCrypto over plain HTTP, and its peer is no one the key protects.
	app.get(WEB_KEY_ROUTE, async (c) => {
		// Never the read token's (ADR 0035), whatever reached here: reading the key may create its file.
		if (vias.get(c) === "read") return readOnly(c, { route: `GET ${WEB_KEY_ROUTE}` });
		const { browserKey, network } = options;
		if (browserKey === undefined) {
			return answer(c, fail("invalid_input", `No route GET ${WEB_KEY_ROUTE}.`), 404);
		}
		if (network !== undefined && vias.get(c) === "browser") {
			const socket = (c.env as NodeBindings | undefined)?.incoming?.socket;
			if (!isLoopbackPeer(socket === undefined ? undefined : endsOf(socket).remoteAddress)) {
				return refuse(
					c,
					401,
					"token",
					`GET ${WEB_KEY_ROUTE} needs the service token from a network address; a browser gets it on 127.0.0.1 only.`,
				);
			}
		}
		return answer(c, await browserKey.read());
	});

	// The API's reference (ADR 0035), as built into this service, for the token, the read token and a page: the document
	// itself, not an `Outcome`, in the file's bytes. It names no place on this machine, but goes the way every answer
	// does, so a page off loopback is told none.
	app.get(OPENAPI_ROUTE, async (c) =>
		c.body(referenceText(await shown(c, apiReference())), 200, {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-cache",
		}),
	);

	// `local` tells a page whether it may add a folder and change mounts (ADR 0034): from loopback (off the network
	// every peer is), on a service whose owner check can say the page is the owner's.
	app.get(SERVICE_STATUS_ROUTE, async (c) => {
		const local =
			ownerCheck !== undefined && (options.network === undefined || isLoopbackPeer(peerOf(c)));
		return answer(c, {
			ok: true,
			value: await shown(c, { ...options.status(requests), api_version: API_VERSION, local }),
			warnings: [],
		});
	});

	app.post(SERVICE_STOP_ROUTE, (c) => {
		if (vias.get(c) === "read") return readOnly(c, { route: `POST ${SERVICE_STOP_ROUTE}` });
		const { pid, address } = options.status(requests);
		const stopped: ServiceStop = { outcome: "stopped", pid, address, removed_stale: false };
		// The service closes once requests in flight, this one included, have been answered.
		options.onStop();
		return answer(c, { ok: true, value: stopped, warnings: [] });
	});

	// An old sign-in link, with or without its code: the page it named, with nothing to swap (ADR 0023).
	app.get(OLD_SIGN_IN_ROUTE, (c) =>
		c.body(null, 303, {
			...PAGE_HEADERS,
			"cache-control": "no-store",
			location: samePath(c.req.query("to")),
		}),
	);

	// The web app: its files, and its page for every other path outside `/v1/`, where the app routes itself.
	app.get("*", async (c, next) => {
		if (c.req.path.startsWith("/v1/") || c.req.path === "/v1") return next();
		const file = (await options.web?.file(c.req.path)) ?? (await options.web?.page());
		return file === undefined ? c.html(NO_WEB_APP, 200, PAGE_HEADERS) : send(c, file);
	});

	app.notFound((c) =>
		answer(c, fail("invalid_input", `No route ${c.req.method} ${c.req.path}.`), 404),
	);

	// A thrown error is told as any answer is: a page off loopback learns no place from its message.
	app.onError(async (error, c) =>
		answer(
			c,
			await shown(
				c,
				fail(
					"internal",
					unexpected(error instanceof Error ? error.message : String(error)),
					{},
					"Run `shipfr diagnostics` and include the file in a report; nothing is sent.",
				),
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
		case "listBackups":
			return api.listBackups();
		case "collectDiagnostics":
			return api.collectDiagnostics();
		default:
			// The schema for `method` has checked that `input` is its argument.
			return (api[method] as (input: unknown) => Promise<Outcome<unknown>>)(input);
	}
}

/**
 * What a page is told of an answer (ADR 0034): `showSettings` leaves out `path`, the data folder's `config.json`, since
 * any page the service answers may read the settings, one on the network included. `workspace` and `home` name the
 * data folder and the home to a page on this machine only (`LOCAL_ONLY`). A page off loopback is then told no place on
 * this machine at all (`forOffLoopback`, ADR 0034).
 */
function forPage(method: Method, outcome: Outcome<unknown>): Outcome<unknown> {
	if (method !== "showSettings" || !outcome.ok) return outcome;
	const { path: _path, ...rest } = outcome.value as SettingsShow;
	return { ...outcome, value: rest };
}

function answer(c: Context, outcome: Outcome<unknown>, status?: number): Response {
	const code = status ?? (outcome.ok ? 200 : HTTP_STATUS[ERROR_CATEGORY[outcome.error.code]]);
	// Every error names its next step, as the CLI and MCP give it (ADR 0034).
	// And its category, for a client older than the code (ADR 0035).
	const answered = outcome.ok
		? outcome
		: {
				...outcome,
				error: { ...withNextStep(outcome.error), category: ERROR_CATEGORY[outcome.error.code] },
			};
	return c.json(answered, code as ContentfulStatusCode);
}

/** The version this service serves, as whole numbers: the major is the path's (`/v1/`). */
const SERVED = API_VERSION.split(".").map(Number) as [number, number];

/**
 * Why the service refuses the API version a request asks for (ADR 0035), or undefined when it serves it: its own major
 * with its own minor or a lower one. Another major or a newer minor is `api.version_unsupported` (422); a value that
 * isn't `<major>.<minor>`, each a whole number, is `invalid_input`.
 */
function versionRefusal(asked: string): Outcome<never> | undefined {
	const requested = asked.trim();
	const parts = /^(\d+)\.(\d+)$/.exec(requested);
	if (parts === null) {
		return fail(
			"invalid_input",
			`The ${API_VERSION_HEADER} header names the API version a program was written for, as a major and a minor, such as ${API_VERSION}. Nothing was run.`,
			{ field: API_VERSION_HEADER },
			`Send ${API_VERSION_HEADER}: ${API_VERSION}, or leave the header out.`,
		);
	}
	const [major, minor] = [Number(parts[1]), Number(parts[2])];
	if (major === SERVED[0] && minor <= SERVED[1]) return undefined;
	return fail(
		"api.version_unsupported",
		`This program was written for ShipFR's API ${requested}, and this ShipFR serves API ${API_VERSION}, so the service didn't run the request. Nothing was written.`,
		{ requested, supported: API_VERSION },
		`This program needs a newer ShipFR: upgrade it, or use the program's version for API ${API_VERSION}.`,
	);
}

/** The query names a credential could be sent under, refused on every route (ADR 0033), the read token's too (ADR 0035). */
const CREDENTIAL_PARAMS: ReadonlySet<string> = new Set([
	"token",
	"access_token",
	"key",
	"read_token",
]);

/**
 * The routes beyond the methods a read-only connection may not call (ADR 0035): the stop, a control rather than a
 * read, and the web app's key, which a program has no need of. The status, the event stream, the images and the
 * reference answer it.
 */
const READ_REFUSED_ROUTES: ReadonlySet<string> = new Set([
	`POST ${SERVICE_STOP_ROUTE}`,
	`GET ${WEB_KEY_ROUTE}`,
]);

/**
 * A read-only connection's refusal (ADR 0035): 403 `access.read_only`, naming the method (or, for the stop and the web
 * key, the route) it isn't open to. Nothing ran.
 */
function readOnly(
	c: Context,
	what: { readonly method: Method } | { readonly route: string },
): Response {
	const name = "method" in what ? what.method : what.route;
	return answer(
		c,
		fail(
			"access.read_only",
			`This connection is read-only, and ${name} isn't open to it, so the service refused it. Nothing was written.`,
			{ ...what, access: "read" },
			"Ask the person you work with to make this change.",
		),
		403,
	);
}

function refuse(
	c: Context,
	status: 401 | 403,
	reason: RefusedReason,
	message: string,
	hint = "Run `shipfr service status`; clients read the address and token from the service's record. In a browser, open the address `shipfr open` shows.",
): Response {
	return answer(c, fail("service.refused", message, { reason }, hint), status);
}

/** A call from another machine refused for what it sent (`fromOffMachine`); the answer never repeats it. */
function refuseSent(c: Context, sent: Extract<FromOffMachine, { ok: false }>): Response {
	if (sent.refused === "path") {
		return answer(
			c,
			fail(
				"invalid_input",
				`From another machine, \`${sent.field}\` is a path inside the project: relative, with no \`..\`, no backslash or drive, and no name Windows keeps for a device. Nothing was looked up.`,
				{ field: sent.field, reason: "path" },
				"Give the path relative to the project's folder, with `/` between folders.",
			),
		);
	}
	return refuse(
		c,
		403,
		"local_only",
		`\`${sent.field}\` names a place on the machine ShipFR runs on, so only a call from that machine may send it. Nothing was looked up.`,
		"Run the command on the machine ShipFR runs on.",
	);
}

/**
 * The browser writes that must name the local user, and the terminal command to use instead: a service that can't
 * name its user refuses them from a page rather than record a name the page chose (ADR 0020).
 */
const NEEDS_USER: Partial<Record<Method, { readonly who: string; readonly command: string }>> = {
	resetClaims: { who: "who reset the claims", command: "shipfr project reset-claims" },
	createProject: { who: "who created the project", command: "shipfr project create" },
	archiveProject: { who: "who archived the project", command: "shipfr project archive" },
	unarchiveProject: { who: "who unarchived the project", command: "shipfr project unarchive" },
	reviewPlan: { who: "who reviewed the plan", command: "shipfr issue approve" },
	addEvidence: { who: "who observed it", command: "shipfr issue evidence" },
	addGitLink: { who: "who linked Git", command: "shipfr issue link" },
	addComment: { who: "who wrote the comment", command: "shipfr issue comment" },
	answerRequest: { who: "who answered", command: "shipfr request answer" },
	withdrawRequest: { who: "who withdrew it", command: "shipfr request withdraw" },
	createEpic: { who: "who created the epic", command: "shipfr epic create" },
	editEpic: { who: "who edited the epic", command: "shipfr epic edit" },
	createCycle: { who: "who created the cycle", command: "shipfr cycle create" },
	editCycle: { who: "who edited the cycle", command: "shipfr cycle edit" },
	moveUnfinished: { who: "who moved the issues", command: "shipfr cycle move-unfinished" },
	bulkEditIssues: { who: "who changed the issues", command: "shipfr issue bulk" },
	createRelease: { who: "who created the release", command: "shipfr release create" },
	editRelease: {
		who: "who edited, shipped or rolled back the release",
		command: "shipfr release edit",
	},
	saveView: { who: "who saved the view", command: "shipfr view save" },
	editView: { who: "who edited the view", command: "shipfr view edit" },
	removeView: { who: "who removed the view", command: "shipfr view remove" },
	cancelExecution: { who: "who asked to cancel", command: "shipfr execution cancel" },
	retryExecution: { who: "who asked to retry", command: "shipfr execution retry" },
	ackControl: { who: "who withdrew it", command: "shipfr control ack --withdraw" },
	addProject: { who: "who added the project", command: "shipfr project add" },
	mountDocs: { who: "who mounted the docs", command: "shipfr doc mount" },
	unmountDocs: { who: "who unmounted the docs", command: "shipfr doc unmount" },
};

/**
 * The request writes (ADR 0029) and control writes (ADR 0030) whose author a token call names, never as `web` or
 * through elicitation: a person's surface withdraws a control it didn't ask, as it answers a request. A page writes
 * them as the local user (`asBrowser`).
 */
const REQUEST_WRITES: ReadonlySet<Method> = new Set([
	"askRequest",
	"answerRequest",
	"withdrawRequest",
	"cancelExecution",
	"retryExecution",
	"ackControl",
]);

/** Whether a token call's review carries the CLI's terminal mark (ADR 0026): its author's `via` is `terminal`. */
function terminalMarked(input: unknown): boolean {
	return viaOf(input) === "terminal";
}

/** Whether a request write's author `via` is MCP elicitation's: `elicitation`, or `elicitation <client>`. */
function isElicited(via: string | null): boolean {
	return via === "elicitation" || via?.startsWith("elicitation ") === true;
}

/**
 * An elicited answer as the person at the agent's client gave it: the user the service runs as (when it knows it),
 * from that client's form, and never the asking agent's profile or session.
 */
function asElicited(input: unknown, user: string | undefined): unknown {
	if (typeof input !== "object" || input === null) return input;
	const { author, ...rest } = input as { readonly author: { actor: string; via: string } };
	return { ...rest, author: { actor: user ?? author.actor, via: author.via } };
}

/** Whether a request body has an `author`, whatever it holds. */
function namesAuthor(input: unknown): boolean {
	return typeof input === "object" && input !== null && Object.hasOwn(input, "author");
}

function viaOf(input: unknown): string | null {
	const author =
		typeof input === "object" && input !== null
			? (input as { author?: unknown }).author
			: undefined;
	const via =
		typeof author === "object" && author !== null ? (author as { via?: unknown }).via : undefined;
	return typeof via === "string" ? via : null;
}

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

/**
 * A browser's request as the local user makes it: a create's (issue or project), an edit's, a move's, a reset's, an
 * archive's or an unarchive's `actor` is the user the service runs as, never a name the page sent, so the change event
 * and the epoch's record say who it was (SHIP-271.8, ADR 0020, SHIP-301). A page holds no claim and has no override (ADR 0020), so a `holder` or `override` it sends
 * is dropped.
 */
function asBrowser(
	method: Method,
	input: unknown,
	user: string | undefined,
	network: boolean,
): unknown {
	if (typeof input !== "object" || input === null) return input;
	if (
		method === "createIssue" ||
		method === "resetClaims" ||
		method === "createProject" ||
		method === "addProject" ||
		method === "mountDocs" ||
		method === "unmountDocs" ||
		method === "archiveProject" ||
		method === "unarchiveProject" ||
		method === "rankMilestone" ||
		method === "createEpic" ||
		method === "editEpic" ||
		method === "createCycle" ||
		method === "editCycle" ||
		method === "moveUnfinished" ||
		method === "createRelease" ||
		method === "editRelease" ||
		method === "saveView" ||
		method === "editView" ||
		method === "removeView"
	) {
		const { actor: _actor, ...rest } = input as { readonly actor?: string };
		return user === undefined ? rest : { ...rest, actor: user };
	}
	if (method === "issueContext") {
		// A page's pack is for another tool's prompt (SHIP-419): always the one to share, its secrets masked and no path
		// of this machine added to its text, and never as a claim's holder, which a page isn't. The answer's project.path
		// stays, for a page on loopback (`forOffLoopback`). A page off loopback isn't given the project's instructions
		// file, which no other call gives it.
		const { holder: _holder, ...rest } = input as { readonly holder?: unknown };
		return { ...rest, share: network ? "network" : "here" };
	}
	if (method === "reviewPlan") {
		// A page's review is the local user's, from the web (ADR 0026): never a name or a surface the page sent.
		const { author: _author, ...rest } = input as { readonly author?: unknown };
		return user === undefined ? rest : { ...rest, author: { actor: user, via: "web" } };
	}
	if (method === "answerRequest" || method === "withdrawRequest") {
		// A page's answer or withdrawal is the local user's, from the web (ADR 0029): a person's surface, never a name,
		// agent or session the page sent.
		const { author: _author, ...rest } = input as { readonly author?: unknown };
		return user === undefined ? rest : { ...rest, author: { actor: user, via: "web" } };
	}
	if (method === "cancelExecution" || method === "retryExecution" || method === "ackControl") {
		// A page's control or withdrawal is the local user's, from the web (ADR 0030's amendment to ADR 0020): never a
		// name, agent, session or runner the page sent.
		const {
			author: _author,
			runner: _runner,
			...rest
		} = input as { readonly author?: unknown; readonly runner?: unknown };
		return user === undefined ? rest : { ...rest, author: { actor: user, via: "web" } };
	}
	if (method === "addEvidence" || method === "addComment") {
		// A page's evidence is the local user's observation, from the web (ADR 0026), and so is its comment (SHIP-428):
		// never a name the page sent.
		const { author: _author, ...rest } = input as { readonly author?: unknown };
		return user === undefined ? rest : { ...rest, author: { actor: user, via: "web" } };
	}
	if (method === "addGitLink") {
		// A page's Git link is the local user's, from the web, and only as told (ADR 0028): the service never reads its
		// own folder's checkout for a page, and never takes an author, agent or session the page sent.
		const {
			author: _author,
			checkout: _checkout,
			base: _base,
			...rest
		} = input as {
			readonly author?: unknown;
			readonly checkout?: unknown;
			readonly base?: unknown;
		};
		return user === undefined ? rest : { ...rest, author: { actor: user, via: "web" } };
	}
	if (method === "updateDoc" || method === "appendDoc" || method === "renameDoc") {
		// Who saved a document, for the activity log (ADR 0024): the local user, never a name the page sent.
		const { actor: _actor, ...rest } = input as { readonly actor?: string };
		return user === undefined ? rest : { ...rest, actor: user };
	}
	if (method === "bulkEditIssues") {
		// A page's bulk edit is the local user's (ADR 0031): it holds no claim, so a holder it sends is dropped.
		const {
			actor: _actor,
			holder: _holder,
			reopen: _reopen,
			...rest
		} = input as {
			readonly actor?: string;
			readonly holder?: unknown;
			readonly reopen?: unknown;
			readonly change?: { readonly status?: unknown };
		};
		// A status change from a page that moves an issue out of Done is a reopen made from the web (ADR 0026), as for
		// one issue's edit.
		const web =
			typeof rest.change === "object" && rest.change !== null && rest.change.status !== undefined
				? { reopen: { via: "web" } }
				: {};
		return user === undefined ? { ...rest, ...web } : { ...rest, ...web, actor: user };
	}
	if (method !== "editIssue" && method !== "rankIssue") return input;
	const {
		actor: _actor,
		holder: _holder,
		override: _override,
		reopen,
		...rest
	} = input as {
		readonly actor?: string;
		readonly holder?: unknown;
		readonly override?: unknown;
		readonly reopen?: { readonly reason?: unknown };
		readonly status?: unknown;
	};
	// A move out of Done from a page is a reopen made from the web (ADR 0026): its review says so, whatever the page sent.
	const reason =
		typeof reopen === "object" && reopen !== null && reopen.reason !== undefined
			? { reason: reopen.reason }
			: {};
	const web =
		method === "editIssue" && rest.status !== undefined
			? { reopen: { ...reason, via: "web" } }
			: {};
	// The activity log says the edit came from the web (SHIP-427). An order isn't recorded with where it was made.
	const from = method === "editIssue" ? { via: "web" } : {};
	return user === undefined
		? { ...rest, ...web, ...from }
		: { ...rest, ...web, ...from, actor: user };
}

/** Whether a `Content-Type` names JSON: `application/json`, with or without parameters. */
function isJson(type: string | undefined): boolean {
	return type?.split(";")[0]?.trim().toLowerCase() === "application/json";
}

/** The path an old sign-in link names: `/` unless `to` is a path here (not `//host`, no backslash). */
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

/** A request body over `limits.request_bytes` (ADR 0033): `limit.exceeded`, as core words every limit. */
function tooLargeBody(max: number, size: number): ShipfrError {
	const grouped = (value: number): string => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
	return {
		code: "limit.exceeded",
		message: `The request body would be ${grouped(size)} bytes, more than request_bytes (${grouped(max)}), so nothing was written.`,
		hint: "Raise it with shipfr settings set limits.request_bytes <size>, then restart the service.",
		details: { limit: "request_bytes", max, size },
	};
}

/** An unexpected error's message: what it said, then that it is a bug in ShipFR (ADR 0034). */
function unexpected(text: string): string {
	const said = text.trim();
	return `Unexpected error: ${/[.!?]$/.test(said) ? said : `${said}.`} This is a bug in ShipFR.`;
}
