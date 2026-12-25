import type { ServiceEvent } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { DEAD_PORT } from "../../../test/ports.ts";
import { createServiceClient } from "../src/index.ts";
import { createSseParser } from "../src/sse.ts";

const ADDRESS = "http://127.0.0.1:4321";
const RUN = "0123456789abcdef";

describe("the SSE parser", () => {
	it("dispatches on a blank line, joins data lines, and skips comments, across any chunking and line ends", () => {
		const text =
			'retry: 1500\r\n\r\n: ping\r\n\r\nid: a.1\r\nevent: change\r\ndata: one\r\ndata:two\r\n\r\nid: a.2\rdata: {"x":1}\r\r' +
			"data: last\n\n";
		for (const size of [1, 2, 3, 7, text.length]) {
			const messages: unknown[] = [];
			const retries: number[] = [];
			const parser = createSseParser({
				onMessage: (m) => messages.push(m),
				onRetry: (ms) => retries.push(ms),
			});
			for (let at = 0; at < text.length; at += size) parser.feed(text.slice(at, at + size));
			expect(retries).toStrictEqual([1500]);
			expect(messages).toStrictEqual([
				{ event: "change", data: "one\ntwo", id: "a.1" },
				{ event: "message", data: '{"x":1}', id: "a.2" },
				{ event: "message", data: "last", id: undefined },
			]);
		}
	});

	it("keeps a message without its blank line until one comes", () => {
		const messages: unknown[] = [];
		const parser = createSseParser({ onMessage: (m) => messages.push(m) });
		parser.feed("data: half\n");
		expect(messages).toStrictEqual([]);
		parser.feed("\n");
		expect(messages).toHaveLength(1);
	});
});

/** A scripted event stream: the test pushes frames and ends or breaks it. */
function scriptedStream() {
	const encoder = new TextEncoder();
	let controller!: ReadableStreamDefaultController<Uint8Array>;
	let cancelled = false;
	const body = new ReadableStream<Uint8Array>({
		start: (c) => {
			controller = c;
		},
		cancel: () => {
			cancelled = true;
		},
	});
	return {
		body,
		send: (event: ServiceEvent) =>
			controller.enqueue(
				encoder.encode(
					`id: ${event.cursor}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
				),
			),
		raw: (text: string) => controller.enqueue(encoder.encode(text)),
		end: () => controller.close(),
		fail: () => controller.error(new TypeError("terminated")),
		get cancelled() {
			return cancelled;
		},
	};
}

const sse = (body: ReadableStream<Uint8Array>): Response =>
	new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });

const change = (n: number): ServiceEvent => ({
	type: "change",
	cursor: `${RUN}.${n}`,
	at: "2026-11-30T10:00:00Z",
	kind: "issue.edited",
	origin: "shipfr",
	project: { uid: "p", key: "ATL", path: "/a" },
	issue: { uid: `u${n}`, id: `ATL-${n}`, file: `ATL-${n}.md`, previous_file: null },
	revision: `sha256:${n}`,
	fields: ["status"],
});
const ready = (n: number): ServiceEvent => ({ type: "ready", cursor: `${RUN}.${n}` });
const stopped = (n: number): ServiceEvent => ({
	type: "stopped",
	cursor: `${RUN}.${n}`,
	reason: "asked",
});

/** A fetch that answers each connection with the next responder, recording the headers each was sent with. */
function connections(
	...responders: ((headers: Record<string, string>) => Response | Promise<Response>)[]
) {
	const sent: Record<string, string>[] = [];
	const fetch = (async (url: string, init: RequestInit) => {
		expect(url).toBe(`${ADDRESS}/v1/events`);
		const headers = init.headers as Record<string, string>;
		sent.push(headers);
		const next = responders.shift();
		if (next === undefined) throw new Error("no more connections expected");
		return next(headers);
	}) as unknown as typeof globalThis.fetch;
	return { fetch, sent };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

describe("subscribe", () => {
	it("passes events on, reconnects with Last-Event-ID after a drop, and ends on stopped", async () => {
		const first = scriptedStream();
		const second = scriptedStream();
		const { fetch, sent } = connections(
			() => sse(first.body),
			() => sse(second.body),
		);
		const client = createServiceClient({ address: ADDRESS, token: "tk", fetch });
		const seen: string[] = [];
		const done = client.subscribe({
			onEvent: (e) => seen.push(`${e.type}:${e.cursor.slice(-1)}`),
			onDrop: () => seen.push("drop"),
			retryMs: 1,
		});
		await tick();
		first.raw("retry: 1\n\n: ping\n\n");
		first.send(ready(0));
		first.send(change(1));
		await tick();
		first.fail();
		await tick();
		second.send(change(2));
		second.send(ready(2));
		second.send(stopped(2));
		const end = await done;
		expect(seen).toStrictEqual(["ready:0", "change:1", "drop", "change:2", "ready:2", "stopped:2"]);
		expect(sent.map((h) => h["last-event-id"])).toStrictEqual([undefined, `${RUN}.1`]);
		expect(sent[0]).toMatchObject({
			authorization: "Bearer tk",
			accept: "text/event-stream",
			"ShipFR-API-Version": "1.3",
		});
		expect(sent[1]).toMatchObject({ "ShipFR-API-Version": "1.3" });
		expect(end).toStrictEqual({ reason: "stopped", cursor: `${RUN}.2`, event: stopped(2) });
	});

	// SHIP-13.12: a client reads `document.changed`, and one built before a kind existed passes it on all the same, as
	// the client checks only an event's type and cursor; what a kind means is the caller's (the web refreshes the project).
	it("passes on a document change, and a change of a kind it doesn't know, without dropping the stream", async () => {
		const stream = scriptedStream();
		const { fetch } = connections(() => sse(stream.body));
		const client = createServiceClient({ address: ADDRESS, token: "tk", fetch });
		const seen: ServiceEvent[] = [];
		const done = client.subscribe({
			onEvent: (e) => seen.push(e),
			onDrop: () => seen.push(ready(-1)),
		});
		await tick();
		const document: ServiceEvent = {
			type: "change",
			cursor: `${RUN}.1`,
			at: "2026-12-03T10:00:00Z",
			kind: "document.changed",
			origin: "external",
			project: { uid: "p", key: "ATL", path: "/a" },
			issue: null,
			document: { path: "docs/guide.md", mount: "docs", previous_path: null },
			revision: "sha256:1",
			fields: null,
		};
		const future = { ...change(2), kind: "something.newer", issue: null, extra: { any: true } };
		stream.send(document);
		stream.raw(`id: ${RUN}.2\nevent: change\ndata: ${JSON.stringify(future)}\n\n`);
		stream.send(stopped(2));
		await done;
		expect(seen).toStrictEqual([document, future, stopped(2)]);
	});

	it("starts from the cursor it is given, and reconnects when the body simply ends", async () => {
		const first = scriptedStream();
		const second = scriptedStream();
		const { fetch, sent } = connections(
			() => sse(first.body),
			() => sse(second.body),
		);
		const client = createServiceClient({ address: ADDRESS, token: "tk", fetch });
		const done = client.subscribe({ cursor: `${RUN}.7`, onEvent: () => undefined, retryMs: 1 });
		await tick();
		first.end();
		await tick();
		second.send(stopped(7));
		await done;
		expect(sent.map((h) => h["last-event-id"])).toStrictEqual([`${RUN}.7`, `${RUN}.7`]);
	});

	it("reconnects after silence longer than silenceMs", async () => {
		const quiet = scriptedStream();
		const next = scriptedStream();
		const { fetch, sent } = connections(
			() => sse(quiet.body),
			() => sse(next.body),
		);
		const client = createServiceClient({ address: ADDRESS, token: "tk", fetch });
		const started = Date.now();
		const done = client.subscribe({ onEvent: () => undefined, retryMs: 1, silenceMs: 30 });
		while (sent.length < 2) await tick();
		expect(Date.now() - started).toBeGreaterThanOrEqual(25);
		expect(quiet.cancelled).toBe(true);
		next.send(stopped(0));
		expect((await done).reason).toBe("stopped");
	});

	it("retries a connection that fails, waiting longer each time", async () => {
		const stream = scriptedStream();
		const times: number[] = [];
		const reset = (): never => {
			times.push(Date.now());
			throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
		};
		const { fetch } = connections(reset, reset, reset, () => {
			times.push(Date.now());
			return sse(stream.body);
		});
		const client = createServiceClient({ address: ADDRESS, token: "tk", fetch });
		const done = client.subscribe({ onEvent: () => undefined, retryMs: 20, maxRetryMs: 40 });
		await new Promise((resolve) => setTimeout(resolve, 150));
		stream.send(stopped(0));
		await done;
		const gaps = times.slice(1).map((t, i) => t - (times[i] ?? t));
		expect(gaps[0]).toBeGreaterThanOrEqual(15);
		expect(gaps[1]).toBeGreaterThanOrEqual(35);
		expect(gaps[2]).toBeGreaterThanOrEqual(35);
		expect(gaps[2]).toBeLessThan(100);
	});

	it.each([401, 403])("ends as refused on %s, with the service's error", async (status) => {
		const error = { code: "service.refused", message: "no" };
		const { fetch } = connections(
			() => new Response(JSON.stringify({ ok: false, error }), { status }),
		);
		const client = createServiceClient({ address: ADDRESS, token: "tk", fetch });
		expect(await client.subscribe({ onEvent: () => undefined })).toStrictEqual({
			reason: "refused",
			cursor: undefined,
			error,
		});
	});

	it.each([
		[
			422,
			{
				code: "api.version_unsupported",
				message:
					"This program was written for ShipFR's API 1.4, and this ShipFR serves API 1.3, so the service didn't run the request. Nothing was written.",
				hint: "This program needs a newer ShipFR: upgrade it, or use the program's version for API 1.3.",
				details: { requested: "1.4", supported: "1.3" },
			},
		],
		[
			400,
			{
				code: "invalid_input",
				message: "The ShipFR-API-Version header names the API version a program was written for.",
				details: { field: "ShipFR-API-Version" },
			},
		],
	])(
		"ends as refused on another refusal the service explains (%s), keeping its code and hint (ADR 0035)",
		async (status, error) => {
			const { fetch, sent } = connections(
				() =>
					new Response(JSON.stringify({ ok: false, error }), {
						status,
						headers: { "content-type": "application/json" },
					}),
			);
			const client = createServiceClient({ address: ADDRESS, token: "tk", fetch });
			expect(await client.subscribe({ onEvent: () => undefined, retryMs: 1 })).toStrictEqual({
				reason: "refused",
				cursor: undefined,
				error,
			});
			// Refused once, never tried again.
			expect(sent).toHaveLength(1);
		},
	);

	it("ends as unavailable with the service's own error on a 5xx outcome", async () => {
		const error = { code: "internal", message: "Unexpected error: boom. This is a bug in ShipFR." };
		const { fetch } = connections(
			() => new Response(JSON.stringify({ ok: false, error }), { status: 500 }),
		);
		const client = createServiceClient({ address: ADDRESS, token: "tk", fetch });
		expect(await client.subscribe({ onEvent: () => undefined })).toStrictEqual({
			reason: "unavailable",
			cursor: undefined,
			error,
		});
	});

	it("ends as unavailable on an answer that isn't an event stream", async () => {
		const { fetch } = connections(() => new Response("{}", { status: 404 }));
		const client = createServiceClient({ address: ADDRESS, token: "tk", fetch });
		const end = await client.subscribe({ onEvent: () => undefined });
		expect(end.reason).toBe("unavailable");
		expect(end.reason === "unavailable" && end.error.message).toContain("HTTP 404");
	});

	it("ends as unavailable when nothing listens at the address", async () => {
		const client = createServiceClient({ address: `http://127.0.0.1:${DEAD_PORT}`, token: "tk" });
		const end = await client.subscribe({ cursor: `${RUN}.3`, onEvent: () => undefined });
		expect(end).toMatchObject({
			reason: "unavailable",
			cursor: `${RUN}.3`,
			error: { code: "service.unavailable", details: { sent: false } },
		});
	});

	it("ends as aborted when the signal aborts, closing the connection", async () => {
		const stream = scriptedStream();
		const { fetch } = connections(() => sse(stream.body));
		const client = createServiceClient({ address: ADDRESS, token: "tk", fetch });
		const controller = new AbortController();
		const done = client.subscribe({ onEvent: () => undefined, signal: controller.signal });
		await tick();
		stream.send(ready(4));
		await tick();
		controller.abort();
		expect(await done).toStrictEqual({ reason: "aborted", cursor: `${RUN}.4` });
		expect(stream.cancelled).toBe(true);
	});

	it("ignores data that isn't a ShipFR event, and rejects when onEvent throws", async () => {
		const stream = scriptedStream();
		const { fetch } = connections(() => sse(stream.body));
		const client = createServiceClient({ address: ADDRESS, token: "tk", fetch });
		const seen: string[] = [];
		const done = client.subscribe({
			onEvent: (e) => {
				seen.push(e.type);
				if (e.type === "change") throw new Error("the handler broke");
			},
		});
		await tick();
		stream.raw('data: not json\n\ndata: {"type":"other","cursor":"x"}\n\n');
		stream.send(ready(0));
		stream.send(change(1));
		await expect(done).rejects.toThrow("the handler broke");
		expect(seen).toStrictEqual(["ready", "change"]);
		expect(stream.cancelled).toBe(true);
	});
});

describe("subscribe in the web app, with no token", () => {
	it("follows the same origin's stream with no Authorization header, sending the browser's cookie", async () => {
		const stream = scriptedStream();
		const seen: {
			url: string;
			headers: Record<string, string>;
			credentials?: RequestInit["credentials"];
		}[] = [];
		const fetch = (async (url: string, init: RequestInit) => {
			seen.push({
				url,
				headers: init.headers as Record<string, string>,
				...(init.credentials === undefined ? {} : { credentials: init.credentials }),
			});
			return sse(stream.body);
		}) as unknown as typeof globalThis.fetch;
		const done = createServiceClient({ address: "", fetch }).subscribe({
			onEvent: () => undefined,
		});
		await tick();
		stream.send(stopped(1));
		expect((await done).reason).toBe("stopped");
		expect(seen).toStrictEqual([
			{
				url: "/v1/events",
				headers: { accept: "text/event-stream", "ShipFR-API-Version": "1.3" },
				credentials: "same-origin",
			},
		]);
	});
});

describe("the default fetch", () => {
	it("is called as a plain function, as a browser's fetch must be", async () => {
		const original = globalThis.fetch;
		const receivers: unknown[] = [];
		globalThis.fetch = function (this: unknown) {
			receivers.push(this);
			return Promise.resolve(sse(new ReadableStream({ start: (c) => c.close() })));
		} as typeof fetch;
		try {
			const controller = new AbortController();
			const done = createServiceClient({ address: "" }).subscribe({
				onEvent: () => undefined,
				onDrop: () => controller.abort(),
				signal: controller.signal,
			});
			expect((await done).reason).toBe("aborted");
			expect(receivers).toStrictEqual([undefined]);
		} finally {
			globalThis.fetch = original;
		}
	});
});
