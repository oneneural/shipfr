import { readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { answerLost, closedUnanswered, neverSent } from "@shipfr/client";
import { afterEach, describe, expect, it } from "vitest";
import { bindTestPort, DEAD_PORT } from "../../../test/ports.ts";
import { createLocalClient, localFetch } from "../src/local-client.ts";

// The `fetch` this app's calls to the local service go through, over node:http so that no proxy is asked (SHIP-513): it
// behaves as the global one did, for what the client uses of it. That no proxy sees a call is no-proxy.test.ts's.

const servers: Server[] = [];
afterEach(async () => {
	for (const server of servers.splice(0)) {
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
	}
});

/** A server on a test port, and its address. */
async function serve(listener: RequestListener): Promise<{ address: string; server: Server }> {
	const server = createServer(listener);
	servers.push(server);
	await bindTestPort(
		(port) =>
			new Promise<true>((resolve, reject) => {
				server.once("error", reject);
				server.listen(port, "127.0.0.1", () => {
					server.off("error", reject);
					resolve(true);
				});
			}),
	);
	return { address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

const bodyOf = async (request: IncomingMessage): Promise<string> => {
	let text = "";
	for await (const chunk of request.setEncoding("utf8")) text += chunk;
	return text;
};
const ok = (value: unknown): string => JSON.stringify({ ok: true, value, warnings: [] });

describe("a call to the local service", () => {
	it("sends the method, the headers and the body as they are, and reads the answer's", async () => {
		const seen: unknown[] = [];
		const { address } = await serve(async (request, response) => {
			const { authorization, "content-type": type, "content-length": length } = request.headers;
			seen.push([request.method, request.url, authorization, type, length, await bodyOf(request)]);
			response.writeHead(201, { "x-one": "1", "content-type": "text/plain; charset=utf-8" });
			response.end("héllo");
		});
		const answer = await localFetch(`${address}/v1/createIssue`, {
			method: "POST",
			headers: { authorization: "Bearer tk", "content-type": "application/json" },
			body: '{"title":"Ünï"}',
		});
		expect(seen).toStrictEqual([
			["POST", "/v1/createIssue", "Bearer tk", "application/json", "17", '{"title":"Ünï"}'],
		]);
		expect([answer.status, answer.ok, answer.headers.get("x-one")]).toStrictEqual([201, true, "1"]);
		expect(await answer.text()).toBe("héllo");
	});

	it("carries a large body and a large answer whole", async () => {
		const { address } = await serve(async (request, response) => {
			response.end(ok(await bodyOf(request)));
		});
		const large = "0123456789abcdef".repeat(512 * 1024);
		const outcome = await createLocalClient({ address, token: "tk" }).search({
			scope: { cwd: "/" },
			query: large,
		});
		expect(outcome.ok && (outcome.value as unknown as string).length).toBeGreaterThan(large.length);
	});

	it("keeps its connection for the next call, so the service checks its owner once", async () => {
		let connections = 0;
		const { address, server } = await serve((_, response) => void response.end(ok([])));
		server.on("connection", () => {
			connections += 1;
		});
		const client = createLocalClient({ address, token: "tk" });
		for (let i = 0; i < 5; i += 1) expect((await client.listProjects()).ok).toBe(true);
		expect(connections).toBe(1);
	});

	it("lets a kept connection go before the service would, by the service's own word", async () => {
		const { address, server } = await serve((_, response) => void response.end(ok([])));
		// The service says 2 s, and closes a free connection then: the client's lasts 1 s of it.
		server.keepAliveTimeout = 2000;
		const closed = new Promise<number>((resolve) => {
			server.on("connection", (socket) => {
				const at = performance.now();
				socket.on("end", () => resolve(performance.now() - at));
			});
		});
		await createLocalClient({ address, token: "tk" }).listProjects();
		expect(await closed).toBeLessThan(2000);
	});

	it("is `never sent` when nothing listens", async () => {
		const outcome = await createLocalClient({
			address: `http://127.0.0.1:${DEAD_PORT}`,
			token: "tk",
		}).listProjects();
		expect(neverSent(outcome)).toBe(true);
		expect(outcome).toMatchObject({
			error: { message: `Nothing is listening at http://127.0.0.1:${DEAD_PORT}.` },
		});
	});

	it("is `answer lost`, closed, when the service goes away before it answers", async () => {
		const { address } = await serve((request) => void request.socket.destroy());
		const outcome = await createLocalClient({ address, token: "tk" }).listProjects();
		expect([answerLost(outcome), closedUnanswered(outcome)]).toStrictEqual([true, true]);
	});

	it("is `answer lost`, not closed unanswered, when an answer is cut off", async () => {
		const { address } = await serve((request, response) => {
			response.writeHead(200, { "content-length": "1000" });
			response.write('{"ok":true,"value":');
			setImmediate(() => request.socket.destroy());
		});
		const outcome = await createLocalClient({ address, token: "tk" }).listProjects();
		expect([answerLost(outcome), closedUnanswered(outcome)]).toStrictEqual([true, false]);
		expect(outcome).toMatchObject({
			error: { message: expect.stringContaining("answered HTTP 200 without a ShipFR outcome") },
		});
	});

	it.each([
		["the answer", false],
		["the rest of it", true],
	])("gives up at its time limit, waiting for %s", async (_, begun) => {
		const { address } = await serve((__, response) => {
			if (begun) response.writeHead(200).write('{"ok":');
		});
		const outcome = await createLocalClient({
			address,
			token: "tk",
			timeoutMs: 200,
		}).listProjects();
		expect(answerLost(outcome)).toBe(true);
		expect(outcome).toMatchObject({
			error: { message: expect.stringContaining("gave no answer within 0.2 s") },
		});
	});

	/** The service's refusal of a call for `reason`, as it answers it. */
	const refusal = (reason: string): string =>
		JSON.stringify({
			ok: false,
			error: { code: "service.refused", message: "No.", details: { reason } },
		});

	it("goes again once, the same request, when the service couldn't check who called (SHIP-564)", async () => {
		const seen: unknown[] = [];
		const { address } = await serve(async (request, response) => {
			seen.push([request.method, request.url, request.headers, await bodyOf(request)]);
			if (seen.length > 1) response.end(ok("made"));
			else response.writeHead(403).end(refusal("owner_unchecked"));
		});
		const made = await createLocalClient({ address, token: "tk" }).createIssue({
			scope: { cwd: "/" },
			title: "Ünï",
			idempotency_key: "key-1",
		});
		expect(made).toStrictEqual({ ok: true, value: "made", warnings: [] });
		expect(seen).toHaveLength(2);
		expect(seen[1]).toStrictEqual(seen[0]);
	});

	it("goes again once and not twice, and never for another refusal", async () => {
		for (const [reason, times] of [
			["owner_unchecked", 2],
			["owner", 1],
			["token", 1],
			["origin", 1],
		] as const) {
			let calls = 0;
			const { address } = await serve((_, response) => {
				calls += 1;
				response.writeHead(403).end(refusal(reason));
			});
			const outcome = await createLocalClient({ address, token: "tk" }).listProjects();
			expect(outcome).toMatchObject({
				ok: false,
				error: { code: "service.refused", details: { reason } },
			});
			expect([reason, calls]).toStrictEqual([reason, times]);
		}
	});

	it("doesn't go again once the caller has cancelled it, and one time limit covers both tries", async () => {
		const stop = new AbortController();
		let calls = 0;
		const { address } = await serve((_, response) => {
			calls += 1;
			// The second try gets no answer.
			if (calls === 1) response.writeHead(403).end(refusal("owner_unchecked"));
		});
		const late = await createLocalClient({
			address,
			token: "tk",
			timeoutMs: 200,
		}).listProjects();
		expect(late).toMatchObject({
			error: { message: expect.stringContaining("gave no answer within 0.2 s") },
		});
		expect(calls).toBe(2);
		// Cancelled as the refusal arrives: the event stream ends as aborted, and nothing is sent again.
		let opened = 0;
		const cancelled = await createLocalClient({
			address,
			token: "tk",
			fetch: async () => {
				opened += 1;
				stop.abort();
				return new Response(refusal("owner_unchecked"), { status: 403 });
			},
		}).subscribe({ signal: stop.signal, onEvent: () => undefined });
		expect(cancelled.reason).toBe("aborted");
		expect(opened).toBe(1);
	});

	it("follows the event stream, each event as it comes, and closes it when the caller stops", async () => {
		let closed: (() => void) | undefined;
		const gone = new Promise<void>((resolve) => {
			closed = resolve;
		});
		const { address } = await serve((_, response) => {
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.write('data: {"type":"ready","cursor":"a-1"}\n\n');
			response.on("close", () => closed?.());
		});
		const stop = new AbortController();
		const end = await createLocalClient({ address, token: "tk" }).subscribe({
			signal: stop.signal,
			// The stream is still open: the event came before its end.
			onEvent: () => stop.abort(),
		});
		expect(end).toStrictEqual({ reason: "aborted", cursor: "a-1" });
		await gone;
	});

	it("fails with the caller's own reason when it is stopped first", async () => {
		const reason = new Error("stopped");
		await expect(
			localFetch(`http://127.0.0.1:${DEAD_PORT}/`, { signal: AbortSignal.abort(reason) }),
		).rejects.toBe(reason);
	});
});

/** What would call the service, or anything else, another way than local-client.ts. */
const ANOTHER_WAY =
	/\bcreateServiceClient\b|(?<![.\w])fetch\(|globalThis\.fetch|["'](?:node:)?(?:https?|net|tls)["']|["']undici["']|\bWebSocket\b/;

it("is the only way this app calls the service: no source uses `fetch` or a client of its own", () => {
	const root = fileURLToPath(new URL("../src/", import.meta.url));
	const others = readdirSync(root, { recursive: true, encoding: "utf8" })
		.filter((name) => name.endsWith(".ts") && name !== "local-client.ts")
		.filter((name) => ANOTHER_WAY.test(readFileSync(join(root, name), "utf8")));
	expect(others).toStrictEqual([]);
	// The scan does find each way, and this app's own file, which uses one.
	for (const line of [
		"createServiceClient({ address })",
		"await fetch(url)",
		"globalThis.fetch",
		'import { request } from "node:http";',
		'import { connect } from "node:net";',
		'import { fetch } from "undici";',
	])
		expect(line).toMatch(ANOTHER_WAY);
	expect(readFileSync(join(root, "local-client.ts"), "utf8")).toMatch(ANOTHER_WAY);
});
