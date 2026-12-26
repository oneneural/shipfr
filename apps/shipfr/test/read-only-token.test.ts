import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { ClientRequest } from "node:http";
import { PassThrough } from "node:stream";
import { SERVICE_STATUS_ROUTE } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { testPorts } from "../../../test/ports.ts";
import { main } from "../src/compose.ts";
import { machine } from "./harness.ts";
import { bin, portTaken, serviceFiles, until } from "./service-harness.ts";

// ADR 0035: a read-only CLI or MCP session sends the service its read token and never its token, on every request:
// the calls, the checks that a service it starts answers, `service status`, `service start` and `open`. Each runs in
// this process, so every request it sends, over node:http (src/local-client.ts) or a `fetch`, is noted here with the
// credential it carries.

type M = ReturnType<typeof machine>;

interface Sent {
	readonly path: string;
	readonly authorization: string | null;
}

/** Each request this process sends while `run` runs: its path and its `authorization` header. */
async function recorded(run: () => Promise<void>): Promise<readonly Sent[]> {
	const real = globalThis.fetch;
	const sent: Sent[] = [];
	const overHttp = (message: unknown): void => {
		const { request } = message as { request: ClientRequest };
		const authorization = request.getHeader("authorization");
		const { pathname } = new URL(request.path, "http://127.0.0.1");
		sent.push({
			path: pathname,
			authorization: authorization === undefined ? null : String(authorization),
		});
	};
	subscribe("http.client.request.start", overHttp);
	globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
		const url = input instanceof Request ? input.url : String(input);
		const headers = new Headers(input instanceof Request ? input.headers : init?.headers);
		sent.push({ path: new URL(url).pathname, authorization: headers.get("authorization") });
		return real(input, init);
	}) as typeof fetch;
	try {
		await run();
	} finally {
		unsubscribe("http.client.request.start", overHttp);
		globalThis.fetch = real;
	}
	return sent;
}

/**
 * `shipfr <argv>` in this process, able to start the service as a new process on `port`: with childEnv's environment,
 * which the service gets too, so on Windows its home is the test's (SHIP-364.20).
 */
async function shipfrHere(
	m: M,
	port: number,
	argv: readonly string[],
	cwd: string,
	options: {
		readonly env?: Readonly<Record<string, string>>;
		readonly stdio?: { readonly input: PassThrough; readonly output: PassThrough };
	} = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
	let stdout = "";
	let stderr = "";
	const code = await main({
		argv,
		cwd,
		env: childEnv({
			HOME: m.home,
			SHIPFR_HOME: m.data,
			NO_COLOR: "1",
			SHIPFR_SERVICE_PORT: String(port),
			...options.env,
		}),
		platform: process.platform,
		home: m.home,
		stdout: { write: (text: string) => (stdout += text), isTTY: false },
		stderr: { write: (text: string) => (stderr += text), isTTY: false },
		execPath: process.execPath,
		entry: bin,
		browser: { open: async () => true },
		...(options.stdio === undefined ? {} : { stdio: options.stdio }),
	});
	return { code, stdout, stderr };
}

/** The service's two credentials, from its record. */
function credentials(m: M): { token: string; read: string } {
	const record = serviceFiles(m).read();
	if (record?.read_token === undefined) throw new Error("no service record with a read token");
	return { token: record.token, read: record.read_token };
}

/** Every request carried the read token, and the checks that the service answers were among them. */
function onlyRead(m: M, sent: readonly Sent[]): void {
	const { token, read } = credentials(m);
	const wrong = sent.filter((request) => request.authorization !== `Bearer ${read}`);
	const full = sent.filter((request) => request.authorization?.includes(token) === true);
	expect({ wrong, full }).toStrictEqual({ wrong: [], full: [] });
	expect(sent.some((request) => request.path === SERVICE_STATUS_ROUTE)).toBe(true);
}

describe("a read-only connection never sends the service its token (ADR 0035)", () => {
	it("from the CLI: starting the service, its calls, service status, service start and open", () =>
		retriedIfPortTaken(async (m, port) => {
			const project = m.project("atlas");
			expect((await m.run(["project", "add"], project)).code).toBe(0);
			const env = { SHIPFR_READ_ONLY: "1" };
			const codes: number[] = [];
			const sent = await recorded(async () => {
				for (const argv of [
					["issue", "show", "ATL-42", "--json"],
					["issue", "claim", "ATL-42", "--actor", "reader", "--json"],
					["service", "status", "--json"],
					["service", "start", "--json"],
					["open", "--json"],
				]) {
					codes.push((await shipfrHere(m, port, argv, project, { env })).code);
				}
			});
			expect(codes).toStrictEqual([0, 5, 0, 0, 0]);
			onlyRead(m, sent);
		}));

	it("from an MCP session: starting the service, then each tool call", () =>
		retriedIfPortTaken(async (m, port) => {
			const project = m.project("atlas");
			expect((await m.run(["project", "add"], project)).code).toBe(0);
			const input = new PassThrough();
			const output = new PassThrough();
			let answers = "";
			output.on("data", (chunk: Buffer) => {
				answers += chunk.toString("utf8");
			});
			const send = (message: object): void => {
				input.write(`${JSON.stringify(message)}\n`);
			};
			const answered = (id: number): Promise<void> =>
				until(() => answers.split("\n").some((line) => line.includes(`"id":${id}`)));
			const call = (id: number, name: string, args: object): void =>
				send({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
			const sent = await recorded(async () => {
				const served = shipfrHere(m, port, ["mcp", "start", "--read-only"], project, {
					env: { SHIPFR_ACTOR: "reader" },
					stdio: { input, output },
				});
				send({
					jsonrpc: "2.0",
					id: 1,
					method: "initialize",
					params: {
						protocolVersion: "2025-11-25",
						capabilities: {},
						clientInfo: { name: "raw", version: "0" },
					},
				});
				await answered(1);
				send({ jsonrpc: "2.0", method: "notifications/initialized" });
				call(2, "issue_show", { ref: "ATL-42" });
				call(3, "issue_claim", { ref: "ATL-42" });
				call(4, "health_check", {});
				await answered(2);
				await answered(3);
				await answered(4);
				input.end();
				expect((await served).code).toBe(0);
			});
			const lines = answers.split("\n").filter((line) => line !== "");
			const claim = lines.find((line) => line.includes('"id":3')) ?? "";
			expect(claim).toContain("access.read_only");
			onlyRead(m, sent);
		}));
});

/**
 * Runs the test again (3 tries in all) on a new machine when the service it started found its port taken: it starts
 * the service on the one port SHIPFR_SERVICE_PORT names, which another suite on the machine may hold.
 */
async function retriedIfPortTaken(test: (m: M, port: number) => Promise<void>): Promise<void> {
	const ports = testPorts();
	for (let tries = 1; ; tries += 1) {
		const m = machine();
		try {
			return await test(m, ports[(tries - 1) % ports.length] ?? 0);
		} catch (error) {
			if (tries === 3 || !portTaken(m)) throw error;
		}
	}
}
