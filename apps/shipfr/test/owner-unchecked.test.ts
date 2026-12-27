import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { Envelope, IssueCreate } from "@shipfr/contracts";
import { runMcpServer } from "@shipfr/mcp";
import { createEventLog, type OwnerAnswer, type OwnerCheck, runService } from "@shipfr/service";
import { createServiceFiles } from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { bindTestPort, portRefused, portUnavailable } from "../../../test/ports.ts";
import { spawns } from "../../../test/timeouts.ts";
import { createLogFunnel, createServing } from "../src/compose.ts";
import { localFetch } from "../src/local-client.ts";
import { mcpApi } from "../src/mcp-api.ts";
import type { LocalServiceControl } from "../src/service-control.ts";
import { machine, VERSION } from "./harness.ts";
import { bin } from "./service-harness.ts";

// SHIP-564, ADR 0033: a service that can't tell who calls (its check failed or ran out of time) refuses the call, says
// so, and the CLI and MCP send it once more by themselves. Here a real service with ShipFR's real files has a check the
// test answers, and is called by the built binary and by an MCP session: a call goes again once and not twice, another
// user's never, and a write refused this way is written once.

type M = ReturnType<typeof machine>;

const SLOW: OwnerAnswer = {
	kind: "failed",
	cause: "tasklist took too long",
	tools: [
		{ tool: "netstat", ms: 1810 },
		{ tool: "tasklist", ms: 190 },
	],
};
const OWNER: OwnerAnswer = { kind: "owner" };
const OTHER: OwnerAnswer = { kind: "other" };

const cleanups: (() => unknown)[] = [];
// Before the harness's own cleanup removes the machine: Windows removes no file still open.
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A service in this process whose owner check gives `answers` in turn, then the owner; `asked` counts the checks. */
async function serving(m: M, answers: OwnerAnswer[], before: OwnerCheck = async () => OWNER) {
	const lines: string[] = [];
	const log = createLogFunnel((text) => lines.push(text)).service;
	const files = createServiceFiles(m.data);
	const env = { HOME: m.home, SHIPFR_HOME: m.data };
	const asked = { count: 0 };
	const service = await bindTestPort(async (port) => {
		const events = createEventLog();
		const { close, ...parts } = createServing(
			{ env, platform: process.platform, home: m.home },
			log,
		)(events);
		const result = await runService({
			...parts,
			events,
			files,
			port,
			idleMs: 300_000,
			version: VERSION,
			pid: process.pid,
			log,
			ownerCheck: async (connection) => {
				asked.count += 1;
				await before(connection);
				return answers.shift() ?? OWNER;
			},
		});
		if (result.kind === "started") {
			cleanups.push(async () => {
				result.stop("asked");
				await result.stopped;
				close();
			});
			return result;
		}
		close();
		if (result.kind !== "failed") throw new Error(result.kind);
		const { details, message } = result.error;
		if (portUnavailable(details?.reason) || portRefused(message)) return undefined;
		throw new Error(message);
	});
	return { files, asked, lines, address: service.status.address ?? "" };
}

/** The built `shipfr` as a process of its own, beside the service in this one: each has its own connection. */
function shipfr<T>(
	m: M,
	cwd: string,
	args: readonly string[],
	stdin = "",
): Promise<{ code: number | null; said: Envelope<T> }> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [bin, ...args, "--json"], {
			cwd,
			env: childEnv({
				PATH: process.env.PATH,
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
			}),
		});
		let stdout = "";
		child.stdout.setEncoding("utf8").on("data", (text: string) => {
			stdout += text;
		});
		child.stderr.resume();
		child.once("error", reject);
		child.once("close", (code) => {
			try {
				resolve({ code, said: JSON.parse(stdout) as Envelope<T> });
			} catch (error) {
				reject(error);
			}
		});
		child.stdin.end(stdin);
	});
}

/**
 * An MCP session on the service; `sent` holds each request's body, or `undefined`. It keeps its connections, as every
 * ShipFR client does. With `closing`, each request has a connection of its own, and so a check.
 */
async function session(cwd: string, files: ReturnType<typeof createServiceFiles>, closing = false) {
	const sent: string[] = [];
	const { api } = mcpApi({
		files,
		version: VERSION,
		control: {} as LocalServiceControl,
		askedBy: "a test",
		log: () => undefined,
		fetch: (input, init) => {
			sent.push(String(init?.body));
			if (!closing) return localFetch(input, init);
			const headers = { ...(init?.headers as Record<string, string>), connection: "close" };
			return localFetch(input, { ...init, headers });
		},
	});
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	const server = runMcpServer({
		api,
		cwd,
		version: VERSION,
		transport: serverSide,
		holder: { token: "t", actor: "claude-1" },
	});
	const client = new Client({ name: "test", version: "0" });
	await client.connect(clientSide);
	cleanups.push(
		() => server.close(),
		() => client.close(),
	);
	return {
		sent,
		call: async <T>(name: string, args: Record<string, unknown> = {}): Promise<Envelope<T>> =>
			(await client.callTool({ name, arguments: args }))
				.structuredContent as unknown as Envelope<T>,
	};
}

/** The project's issue files whose text holds `mark`. */
function issuesWith(project: string, mark: string): string[] {
	const folder = join(project, ".shipfr", "issues");
	return readdirSync(folder).filter((name) =>
		readFileSync(join(folder, name), "utf8").includes(mark),
	);
}

const failure = (envelope: Envelope<unknown>) => {
	if (envelope.ok) throw new Error("It passed.");
	const { code, message, retryable, details } = envelope.error;
	return { code, message, retryable, reason: details.reason };
};
const UNCHECKED = {
	code: "service.refused",
	message:
		"ShipFR couldn't check who is calling, so it refused the call. Nothing was read or changed.",
	retryable: true,
	reason: "owner_unchecked",
};
const ANOTHER = {
	code: "service.refused",
	message: "This ShipFR belongs to another user on this machine.",
	retryable: false,
	reason: "owner",
};

async function atlas(m: M): Promise<string> {
	const project = m.project("atlas");
	expect((await m.run(["project", "add"], project)).code).toBe(0);
	return project;
}

/** A description just under 1 MiB, the most a document may be by default: far more than a socket holds unread. */
const LONG = `long-body-mark\n${"Sixty-four bytes of a description that is still on its way. ok.\n".repeat(16_000)}`;

describe("a call whose user the service couldn't check", spawns, () => {
	it("goes again once from the CLI, and passes; the log says which tool was slow and for how long", async () => {
		const m = machine();
		const project = await atlas(m);
		const { asked, lines } = await serving(m, [SLOW]);
		const list = await shipfr(m, project, ["issue", "list"]);
		expect([list.code, list.said.ok, asked.count]).toStrictEqual([0, true, 2]);
		const owner = lines.filter((line) => line.includes(" owner: "));
		expect(owner).toHaveLength(1);
		expect(owner[0]).toMatch(
			/ owner: check failed after \d+ ms: tasklist took too long \(netstat 1810 ms, tasklist 190 ms\)\n$/,
		);
	});

	it("fails from the CLI the second time, and says what happened: two checks, not three", async () => {
		const m = machine();
		const project = await atlas(m);
		const { asked } = await serving(m, [SLOW, SLOW]);
		const list = await shipfr(m, project, ["issue", "list"]);
		expect(list.code).toBe(6);
		expect(failure(list.said)).toStrictEqual(UNCHECKED);
		expect(asked.count).toBe(2);
	});

	it("is never sent again when it is another user's, from the CLI or MCP", async () => {
		const m = machine();
		const project = await atlas(m);
		const { asked, files } = await serving(m, [OTHER, OTHER]);
		const list = await shipfr(m, project, ["issue", "list"]);
		expect(list.code).toBe(6);
		expect(failure(list.said)).toStrictEqual(ANOTHER);
		expect(asked.count).toBe(1);
		const agent = await session(project, files);
		expect(failure(await agent.call("issue_list"))).toStrictEqual(ANOTHER);
		expect([asked.count, agent.sent.length]).toStrictEqual([2, 1]);
	});

	it("goes again once from MCP, and fails the second time", async () => {
		const m = machine();
		const project = await atlas(m);
		const { asked, files } = await serving(m, [SLOW, OWNER, SLOW, SLOW]);
		const agent = await session(project, files, true);
		expect((await agent.call("issue_list")).ok).toBe(true);
		expect([asked.count, agent.sent.length]).toStrictEqual([2, 2]);
		expect(failure(await agent.call("issue_list"))).toStrictEqual(UNCHECKED);
		expect([asked.count, agent.sent.length]).toStrictEqual([4, 4]);
	});

	it("writes a create once from the CLI, a body of about 1 MiB and its key included (AC-4)", async () => {
		const m = machine();
		const project = await atlas(m);
		// The check takes a moment, so the body waits on the socket unread, as it would on a slow machine.
		const { asked } = await serving(
			m,
			[SLOW],
			() => new Promise((resolve) => setTimeout(() => resolve(OWNER), 50)),
		);
		const create = [
			"issue",
			"create",
			"--title",
			"Long",
			"--body-file",
			"-",
			"--idempotency-key",
			"cli-1",
		];
		const first = await shipfr<IssueCreate>(m, project, create, LONG);
		expect(first.said).toMatchObject({ ok: true });
		expect(asked.count).toBe(2);
		expect(issuesWith(project, "long-body-mark")).toHaveLength(1);
		// The key went with it: the same command again answers the first result.
		const again = await shipfr<IssueCreate>(m, project, create, LONG);
		if (!again.said.ok || !first.said.ok) throw new Error(JSON.stringify(again.said));
		expect(again.said.meta.warnings.map(({ code }) => code)).toContain("idempotency.replayed");
		expect(again.said.data).toStrictEqual(first.said.data);
		expect(issuesWith(project, "long-body-mark")).toHaveLength(1);
	});

	it("writes a create once from MCP, sent twice alike with the one key (AC-4)", async () => {
		const m = machine();
		const project = await atlas(m);
		const { asked, files } = await serving(
			m,
			[SLOW],
			() => new Promise((resolve) => setTimeout(() => resolve(OWNER), 50)),
		);
		const agent = await session(project, files);
		const made = await agent.call<IssueCreate>("issue_create", {
			title: "Long",
			body: LONG,
			idempotency_key: "mcp-1",
		});
		expect(made).toMatchObject({ ok: true });
		expect(asked.count).toBe(2);
		expect(agent.sent).toHaveLength(2);
		expect(agent.sent[1] === agent.sent[0]).toBe(true);
		expect(JSON.parse(agent.sent[1] ?? "")).toMatchObject({ idempotency_key: "mcp-1" });
		expect(issuesWith(project, "long-body-mark")).toHaveLength(1);
	});

	it("writes a create once from MCP when the refusal may be lost with its connection (AC-4)", async () => {
		// Closing, the service resets a connection whose long body it hasn't read, and Windows can drop the refusal with
		// it. MCP then takes the answer as lost: it asks for the status and sends the keyed call again.
		const m = machine();
		const project = await atlas(m);
		const { files } = await serving(
			m,
			[SLOW],
			() => new Promise((resolve) => setTimeout(() => resolve(OWNER), 50)),
		);
		const agent = await session(project, files, true);
		const made = await agent.call<IssueCreate>("issue_create", {
			title: "Long",
			body: LONG,
			idempotency_key: "mcp-2",
		});
		expect(made).toMatchObject({ ok: true });
		expect(agent.sent.length).toBeGreaterThanOrEqual(2);
		expect(agent.sent.length).toBeLessThanOrEqual(3);
		const bodies = new Set(agent.sent.filter((body) => body !== "undefined"));
		expect(bodies.size).toBe(1);
		expect(JSON.parse([...bodies][0] ?? "")).toMatchObject({ idempotency_key: "mcp-2" });
		expect(issuesWith(project, "long-body-mark")).toHaveLength(1);
	});

	it("is said as it is by `service status` and `service stop`, which leave the service running", async () => {
		const m = machine();
		const project = await atlas(m);
		const { asked, address } = await serving(m, [SLOW, SLOW, SLOW, SLOW]);
		for (const command of ["status", "stop"]) {
			const said = await shipfr(m, project, ["service", command]);
			expect([said.code, failure(said.said)]).toStrictEqual([6, UNCHECKED]);
		}
		expect(asked.count).toBe(4);
		const status = await shipfr<{ address: string }>(m, project, ["service", "status"]);
		expect((status.said as unknown as { data: { address: string } }).data.address).toBe(address);
	});
});
