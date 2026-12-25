import { type IncomingMessage, request, type Server } from "node:http";
import { gunzipSync } from "node:zlib";
import { createAdaptorServer } from "@hono/node-server";
import {
	API_ROUTES,
	API_VERSION,
	API_VERSION_HEADER,
	EVENTS_ROUTE,
	type ServiceStatus,
	type ShipfrApi,
	WEB_KEY_ROUTE,
} from "@shipfr/contracts";
import { describe, expect, it, onTestFinished } from "vitest";
import { bindTestPort } from "../../../test/ports.ts";
import { takesGzip } from "../src/compress.ts";
import { createServiceApp } from "../src/index.ts";

// SHIP-410.2: an answer to another machine is compressed when it says it takes gzip, and never one to this machine. The
// answer is the same either way; the event stream, the page's key and what is compressed already go as they are.

const PORT = 4321;
const NETWORK = `http://192.168.1.20:${PORT}`;
const LOOPBACK = `http://127.0.0.1:${PORT}`;
const TOKEN = "s3cret-token";
const LONG = Array.from({ length: 500 }, (_, n) => `ATL-${n} "Zürich" → done`);
const SCRIPT = `export const rows = ${JSON.stringify(LONG)};`;
const FONT = new Uint8Array(5000).fill(7);

function setup(network = true) {
	const value = { long: LONG };
	const api = {
		listIssues: async () => ({ ok: true, value, warnings: [] }),
		listProjects: async () => ({ ok: true, value: { projects: [] }, warnings: [] }),
		showIssue: async () => ({
			ok: false,
			error: { code: "not_found.issue", message: `No issue. ${LONG.join(" ")}` },
		}),
	} as unknown as ShipfrApi;
	const app = createServiceApp({
		api,
		token: TOKEN,
		port: () => PORT,
		status: () => ({}) as ServiceStatus,
		onStop: () => undefined,
		browserKey: {
			read: async () => ({ ok: true, value: { key: "k".repeat(5000) }, warnings: [] }),
		} as never,
		web: {
			file: async (path) =>
				path === "/assets/app.js"
					? { body: Buffer.from(SCRIPT), type: "text/javascript; charset=utf-8", immutable: true }
					: path === "/assets/font.woff2"
						? { body: FONT, type: "font/woff2", immutable: true }
						: undefined,
			page: async () => undefined,
		},
		...(network ? { network: { addresses: () => ["192.168.1.20"] } } : {}),
	});
	const send = (
		path: string,
		{
			from = "192.168.1.30",
			accept = "gzip, deflate",
			method = "GET",
		}: { from?: string; accept?: string | null; method?: string } = {},
	) =>
		app.request(
			`${from === "127.0.0.1" ? LOOPBACK : NETWORK}${path}`,
			{
				method,
				headers: {
					authorization: `Bearer ${TOKEN}`,
					"content-type": "application/json",
					...(accept === null ? {} : { "accept-encoding": accept }),
				},
				...(method === "POST"
					? {
							body: JSON.stringify({
								...(path === API_ROUTES.listProjects ? {} : { scope: { cwd: "/" } }),
								...(path.includes("show") ? { ref: "ATL-1" } : {}),
							}),
						}
					: {}),
			},
			{ incoming: { socket: { remoteAddress: from } } },
		);
	return { app, send, value };
}

const encoding = (response: Response): string | null => response.headers.get("content-encoding");
const unzipped = async (response: Response): Promise<string> =>
	gunzipSync(new Uint8Array(await response.arrayBuffer())).toString("utf8");

describe("answers to another machine", () => {
	it("compresses a long answer, the same one, with its status and headers", async () => {
		const { send, value } = setup();
		const list = await send(API_ROUTES.listIssues, { method: "POST" });
		expect(list.status).toBe(200);
		expect(encoding(list)).toBe("gzip");
		expect(list.headers.get("vary")).toBe("Accept-Encoding");
		expect(list.headers.get("content-type")).toMatch(/^application\/json/);
		expect(list.headers.get("content-length")).toBe(
			String((await list.clone().arrayBuffer()).byteLength),
		);
		expect(list.headers.get(API_VERSION_HEADER)).toBe(API_VERSION);
		expect(JSON.parse(await unzipped(list))).toStrictEqual({ ok: true, value, warnings: [] });

		const refused = await send(API_ROUTES.showIssue, { method: "POST" });
		expect(refused.status).toBe(404);
		expect(encoding(refused)).toBe("gzip");
		expect(JSON.parse(await unzipped(refused))).toMatchObject({
			error: { code: "not_found.issue" },
		});
	});

	it("compresses the web app's script, keeping its cache and page headers", async () => {
		const { send } = setup();
		const script = await send("/assets/app.js");
		expect(encoding(script)).toBe("gzip");
		expect(script.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
		expect(script.headers.get("x-content-type-options")).toBe("nosniff");
		expect(await unzipped(script)).toBe(SCRIPT);
	});

	it("sends a short answer, a font, the page's key and the event stream as they are", async () => {
		const { send } = setup();
		const short = await send(API_ROUTES.listProjects, { method: "POST" });
		expect(encoding(short)).toBeNull();
		expect(await short.json()).toStrictEqual({ ok: true, value: { projects: [] }, warnings: [] });
		const font = await send("/assets/font.woff2");
		expect(encoding(font)).toBeNull();
		expect(new Uint8Array(await font.arrayBuffer())).toStrictEqual(FONT);
		const key = await send(WEB_KEY_ROUTE);
		expect(encoding(key)).toBeNull();
		expect(await key.text()).toContain("k".repeat(5000));
		const events = await send(EVENTS_ROUTE);
		expect(encoding(events)).toBeNull();
		expect(events.headers.get("content-type")).toMatch(/^text\/event-stream/);
		await events.body?.cancel();
	});

	it("sends one that doesn't take gzip the whole answer, saying it depends on the header", async () => {
		const { send, value } = setup();
		for (const accept of [null, "identity", "br", "gzip;q=0"]) {
			const plain = await send(API_ROUTES.listIssues, { method: "POST", accept });
			expect(encoding(plain)).toBeNull();
			expect(plain.headers.get("vary")).toBe("Accept-Encoding");
			expect(await plain.json()).toStrictEqual({ ok: true, value, warnings: [] });
		}
	});
});

describe("over a socket, to another machine", () => {
	/** The app on a port, told every connection is another machine's. */
	async function listening() {
		const { app } = setup();
		const server = createAdaptorServer({
			fetch: (request) =>
				app.fetch(request, { incoming: { socket: { remoteAddress: "192.168.1.30" } } }),
		}) as Server;
		const port = await bindTestPort(
			(at) =>
				new Promise<number>((resolve, reject) => {
					server.once("error", reject);
					server.listen(at, "127.0.0.1", () => resolve(at));
				}),
		);
		onTestFinished(() => {
			server.closeAllConnections();
			server.close();
		});
		const ask = (path: string, method: string) => {
			const headers = {
				host: `192.168.1.20:${PORT}`,
				authorization: `Bearer ${TOKEN}`,
				"accept-encoding": "gzip",
				"content-type": "application/json",
			};
			const sent = request({ host: "127.0.0.1", port, path, method, headers });
			sent.end(method === "POST" ? JSON.stringify({ scope: { cwd: "/" } }) : undefined);
			return sent;
		};
		const answer = (path: string, method: string) =>
			new Promise<{ response: IncomingMessage; body: Buffer }>((resolve, reject) => {
				ask(path, method)
					.on("error", reject)
					.on("response", (response) => {
						const chunks: Buffer[] = [];
						response
							.on("data", (chunk: Buffer) => chunks.push(chunk))
							.on("end", () => resolve({ response, body: Buffer.concat(chunks) }));
					});
			});
		return { server, ask, answer };
	}

	it("says the length it sends, once, and answers HEAD as before, with no body", async () => {
		const { answer } = await listening();
		const { response, body } = await answer(API_ROUTES.listIssues, "POST");
		expect(response.headers["content-encoding"]).toBe("gzip");
		expect(response.headers["content-length"]).toBe(String(body.length));
		expect(response.headers["transfer-encoding"]).toBeUndefined();
		// Compressed once: one unzip gives the JSON.
		expect(JSON.parse(gunzipSync(body).toString("utf8"))).toMatchObject({ value: { long: LONG } });

		const head = await answer("/assets/app.js", "HEAD");
		expect(head.response.statusCode).toBe(200);
		expect(head.response.headers["content-encoding"]).toBeUndefined();
		expect(head.response.headers["content-type"]).toBe("text/javascript; charset=utf-8");
		expect(head.body).toHaveLength(0);
	});

	it("leaves nothing open for clients that hang up, and answers the next one", async () => {
		const { server, ask, answer } = await listening();
		// Some before the answer, some at its first byte.
		await Promise.all(
			Array.from(
				{ length: 10 },
				(_, n) =>
					new Promise<void>((resolve) => {
						const sent = ask(API_ROUTES.listIssues, "POST");
						sent.on("error", () => undefined).on("close", () => resolve());
						sent.on("response", (response) => response.destroy());
						if (n % 2 === 0) sent.on("finish", () => sent.destroy());
					}),
			),
		);
		const { body } = await answer(API_ROUTES.listIssues, "POST");
		expect(JSON.parse(gunzipSync(body).toString("utf8"))).toMatchObject({ ok: true });
		server.closeIdleConnections();
		await expect
			.poll(() => new Promise((resolve) => server.getConnections((_, open) => resolve(open))))
			.toBe(0);
	});
});

describe("answers to this machine", () => {
	it.each([true, false])("are never compressed (the network setting on: %s)", async (network) => {
		const { send } = setup(network);
		const list = await send(API_ROUTES.listIssues, { method: "POST", from: "127.0.0.1" });
		expect(list.status).toBe(200);
		expect(encoding(list)).toBeNull();
		expect(list.headers.get("vary")).toBeNull();
	});
});

describe("takesGzip", () => {
	it.each([
		["gzip", true],
		["gzip, deflate, br, zstd", true],
		["br;q=1.0, GZIP;q=0.5", true],
		["*", true],
		["*;q=0", false],
		["*, gzip;q=0", false],
		["gzip;q=0.000", false],
		["gzip;q=0.001", true],
		["identity", false],
		["", false],
		[undefined, false],
	])("%s: %s", (header, takes) => {
		expect(takesGzip(header)).toBe(takes);
	});
});
