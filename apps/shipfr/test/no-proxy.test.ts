import { execFile } from "node:child_process";
import { type AddressInfo, createServer, type Server } from "node:net";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { bindTestPort, DEAD_PORT } from "../../../test/ports.ts";
import { machine } from "./harness.ts";
import { bin } from "./service-harness.ts";

// SHIP-513: a call to the local service goes straight to it, whatever Node and the environment say of a proxy. The proxy
// here notes every connection, and what it is sent, before it refuses it.

type M = ReturnType<typeof machine>;

interface Proxy {
	readonly address: string;
	/** What each connection sent, as text. */
	readonly seen: string[];
}

const servers: Server[] = [];
const clients: Client[] = [];
afterEach(async () => {
	for (const client of clients.splice(0)) await client.close().catch(() => undefined);
	for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

async function proxy(): Promise<Proxy> {
	const seen: string[] = [];
	const server = createServer((socket) => {
		const at = seen.push("") - 1;
		socket.setEncoding("latin1").on("data", (text: string) => {
			seen[at] += text;
			socket.end("HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
		});
		socket.on("error", () => undefined);
	});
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
	return { address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

/** The ways to have Node use the environment's proxy, each with a `NO_PROXY` that leaves this machine out of it. */
const WAYS: readonly [string, (address: string) => Record<string, string>][] = [
	[
		"NODE_USE_ENV_PROXY and upper case names",
		(at) => ({
			NODE_USE_ENV_PROXY: "1",
			HTTP_PROXY: at,
			HTTPS_PROXY: at,
			ALL_PROXY: at,
			NO_PROXY: "example.com",
		}),
	],
	[
		"NODE_USE_ENV_PROXY and lower case names",
		(at) => ({
			NODE_USE_ENV_PROXY: "1",
			http_proxy: at,
			https_proxy: at,
			all_proxy: at,
			no_proxy: "example.com",
		}),
	],
	[
		"--use-env-proxy in NODE_OPTIONS",
		(at) => ({ NODE_OPTIONS: "--use-env-proxy", HTTP_PROXY: at }),
	],
];

const envOf = (m: M, more: Record<string, string>): Record<string, string> =>
	childEnv({
		PATH: process.env.PATH ?? "",
		HOME: m.home,
		SHIPFR_HOME: m.data,
		NO_COLOR: "1",
		SHIPFR_ACTOR: "dana",
		...more,
	});

/** Runs the built `shipfr`, this process free to answer as the proxy meanwhile. */
function run(m: M, args: readonly string[], cwd: string, env: Record<string, string>) {
	return new Promise<{ code: unknown; out: string }>((resolve) => {
		execFile(
			process.execPath,
			[bin, ...args],
			{ cwd, env: envOf(m, env) },
			(error, stdout, stderr) =>
				resolve({ code: error === null ? 0 : error.code, out: stdout + stderr }),
		);
	});
}

describe.each(WAYS)("with %s", (_, way) => {
	it("the stand-in is one Node's own `fetch` goes to", async () => {
		const m = machine();
		const { address, seen } = await proxy();
		await new Promise<void>((resolve) => {
			execFile(
				process.execPath,
				[
					"-e",
					`fetch("http://127.0.0.1:${DEAD_PORT}/").catch(() => {}).finally(() => process.exit())`,
				],
				{ env: envOf(m, way(address)) },
				() => resolve(),
			);
		});
		expect(seen).toHaveLength(1);
	});

	it("the CLI's calls and an MCP session's reach the service, and nothing reaches the proxy", async () => {
		const m = machine();
		const { address, seen } = await proxy();
		const env = way(address);
		const atlas = m.project("atlas");
		expect((await m.run(["project", "add"], atlas)).code).toBe(0);
		const shipfr = (...args: string[]) => run(m, args, atlas, env);

		expect(await shipfr("service", "start")).toMatchObject({ code: 0 });
		const status = await shipfr("service", "status", "--json");
		expect(JSON.parse(status.out).data).toMatchObject({ running: true });
		const created = await shipfr("issue", "create", "--title", "Private words", "--json");
		expect(created).toMatchObject({ code: 0 });
		expect((await shipfr("issue", "list")).out).toContain("Private words");
		// The service answered them, not this command's own engine: it counts its requests, this one too.
		const after = await shipfr("service", "status", "--json");
		expect(JSON.parse(after.out).data.requests).toBeGreaterThanOrEqual(
			JSON.parse(status.out).data.requests + 3,
		);

		const client = new Client({ name: "agent-1", version: "0" });
		clients.push(client);
		await client.connect(
			new StdioClientTransport({
				command: process.execPath,
				args: [bin, "mcp", "start"],
				cwd: atlas,
				env: envOf(m, env),
				stderr: "ignore",
			}),
		);
		const listed = await client.callTool({ name: "issue_list", arguments: {} });
		expect(JSON.stringify(listed.structuredContent)).toContain("Private words");
		expect(await shipfr("service", "stop")).toMatchObject({ code: 0 });

		expect(seen).toStrictEqual([]);
	});
});
