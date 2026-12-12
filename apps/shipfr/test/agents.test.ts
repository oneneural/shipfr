import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createServiceClient } from "@shipfr/client";
import type {
	AgentChange,
	AgentList,
	AgentProfile,
	Envelope,
	IssueClaim,
	IssueShow,
	ServiceEvent,
	SuccessEnvelope,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { bin, serviceFiles, shipfr, startService, until } from "./service-harness.ts";

// SHIP-277.2, ADR 0014: agent profiles from the built binary, and an MCP session started with --agent that names its
// profile, actor and session in the claim, every write's result and the service's change events. Every service
// started here is stopped after the test (service-harness's afterEach); every MCP client is closed.

type M = ReturnType<typeof machine>;

const clients: Client[] = [];
const watchers: AbortController[] = [];
afterEach(async () => {
	for (const watcher of watchers.splice(0)) watcher.abort();
	for (const client of clients.splice(0)) await client.close().catch(() => undefined);
});

async function registered(): Promise<{ m: M; atlas: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	await m.run(["project", "add"], atlas);
	return { m, atlas };
}

function json<T>(
	args: readonly string[],
	cwd: string,
	m: M,
): { code: number | null; envelope: Envelope<T> } {
	const run = shipfr([...args, "--json"], cwd, m);
	return { code: run.code, envelope: JSON.parse(run.stdout) as Envelope<T> };
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

/** `shipfr mcp start` with the given arguments in `cwd`, its stderr kept, the SDK's client named claude-code. */
async function mcp(
	m: M,
	cwd: string,
	args: readonly string[],
): Promise<{ client: Client; stderr: () => string }> {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [bin, "mcp", "start", ...args],
		cwd,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: m.home,
			SHIPFR_HOME: m.data,
			NO_COLOR: "1",
		}),
		stderr: "pipe",
	});
	let stderr = "";
	transport.stderr?.on("data", (chunk: Buffer) => {
		stderr += chunk.toString("utf8");
	});
	const client = new Client({ name: "claude-code", version: "0" });
	await client.connect(transport);
	clients.push(client);
	return { client, stderr: () => stderr };
}

async function tool<T = IssueClaim>(
	client: Client,
	name: string,
	args: Record<string, unknown>,
): Promise<Envelope<T>> {
	const result = await client.callTool({ name, arguments: args });
	return result.structuredContent as unknown as Envelope<T>;
}

describe("agent profiles from the binary (AC1)", () => {
	it("adds, lists, shows and removes profiles in the data folder, from a project folder", async () => {
		const { m, atlas } = await registered();
		const added = json<AgentChange>(
			["agent", "add", "ship-cl", "--client", "claude-code", "--notes", "Executor."],
			atlas,
			m,
		);
		expect(added.code).toBe(0);
		expect(data(added.envelope)).toMatchObject({
			change: "added",
			agent: { name: "ship-cl", client: "claude-code", notes: "Executor." },
		});
		expect(json(["agent", "add", "ship-cx"], atlas, m).code).toBe(0);
		const file = join(m.data, "agents.json");
		expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
			schema_version: 1,
			agents: [{ name: "ship-cl", client: "claude-code", notes: "Executor." }, { name: "ship-cx" }],
		});
		const listed = data(json<AgentList>(["agent", "list"], atlas, m).envelope);
		expect(listed).toMatchObject({ path: file });
		expect(listed.agents.map((a) => a.name)).toStrictEqual(["ship-cl", "ship-cx"]);
		expect(data(json<AgentProfile>(["agent", "show", "ship-cx"], atlas, m).envelope)).toMatchObject(
			{
				name: "ship-cx",
				client: null,
				notes: null,
			},
		);

		// A name in use, a bad name, and an unknown one: each with its code and exit code, and nothing written.
		const before = readFileSync(file, "utf8");
		const taken = json(["agent", "add", "ship-cl"], atlas, m);
		expect([taken.code, taken.envelope.ok ? null : taken.envelope.error.code]).toStrictEqual([
			4,
			"conflict.agent_exists",
		]);
		const bad = json(["agent", "add", "Ship CL"], atlas, m);
		expect([bad.code, bad.envelope.ok ? null : bad.envelope.error.code]).toStrictEqual([
			2,
			"invalid_input",
		]);
		const unknown = json(["agent", "remove", "ship-xx"], atlas, m);
		expect(unknown.code).toBe(3);
		expect(unknown.envelope.ok ? null : unknown.envelope.error.details).toStrictEqual({
			name: "ship-xx",
			agents: ["ship-cl", "ship-cx"],
		});
		expect(readFileSync(file, "utf8")).toBe(before);

		// Through the service too, the same file.
		await startService(m);
		expect(data(json<AgentChange>(["agent", "remove", "ship-cx"], atlas, m).envelope).change).toBe(
			"removed",
		);
		const human = shipfr(["agent", "list"], atlas, m);
		expect(human.stdout).toContain(
			"1 agent profile\nNAME     CLIENT       ADDED\nship-cl  claude-code  ",
		);
	});
});

describe("mcp start --agent (AC2, AC4)", () => {
	it("refuses an unknown profile as a usage error naming the known ones, before serving anything", async () => {
		const { m, atlas } = await registered();
		json(["agent", "add", "ship-cl"], atlas, m);
		const run = shipfr(["mcp", "start", "--agent", "ship-xx"], atlas, m);
		expect(run.code).toBe(2);
		expect(run.stdout).toBe("");
		expect(run.stderr).toContain("--agent ship-xx names no agent profile, so MCP was not started.");
		expect(run.stderr).toContain("Known profiles: ship-cl.");
		expect(serviceFiles(m).read()).toBeNull();
	});

	it("names the profile, actor and session in the claim, every write's result and the change events", async () => {
		const { m, atlas } = await registered();
		json(["agent", "add", "ship-cl", "--client", "claude-code"], atlas, m);
		await startService(m);
		const record = serviceFiles(m).read();
		if (record === null) throw new Error("no service");
		const events: ServiceEvent[] = [];
		const controller = new AbortController();
		watchers.push(controller);
		void createServiceClient({ address: record.address, token: record.token }).subscribe({
			onEvent: (event) => events.push(event),
			signal: controller.signal,
			retryMs: 50,
		});
		await until(() => events.length > 0);

		const agent = await mcp(m, atlas, ["--agent", "ship-cl", "--actor", "dana"]);
		const claimed = await tool(agent.client, "issue_claim", { ref: "ATL-43" });
		const session = claimed.ok ? (claimed.meta.attribution?.session ?? "") : "";
		expect(session).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/);
		expect(agent.stderr()).toContain(`shipfr mcp: session ${session}, agent ship-cl, actor dana.`);
		const by = { agent: "ship-cl", actor: "dana", via: "mcp claude-code", session };
		expect((claimed as SuccessEnvelope<IssueClaim>).meta.attribution).toStrictEqual(by);
		expect(data(claimed).claim).toMatchObject({ actor: "dana", agent: "ship-cl", session });

		// A move, a criterion added then checked under the claim, and an edit: each result names the session.
		const revision = async (): Promise<string> =>
			data(await tool<IssueShow>(agent.client, "issue_show", { ref: "ATL-43" })).issue.revision ??
			"";
		const writes: Envelope<unknown>[] = [];
		writes.push(
			await tool(agent.client, "issue_move", {
				ref: "ATL-43",
				to: "in_progress",
				expected_revision: await revision(),
			}),
		);
		writes.push(
			await tool(agent.client, "issue_criteria", {
				ref: "ATL-43",
				section: "acceptance_criteria",
				action: "add",
				texts: ["The header shows the dates"],
				expected_revision: await revision(),
			}),
		);
		writes.push(
			await tool(agent.client, "issue_criteria", {
				ref: "ATL-43",
				section: "acceptance_criteria",
				action: "check",
				ids: ["AC-1"],
				expected_revision: await revision(),
			}),
		);
		writes.push(
			await tool(agent.client, "issue_edit", {
				ref: "ATL-43",
				priority: "high",
				expected_revision: await revision(),
			}),
		);
		for (const write of writes) {
			expect(write.ok).toBe(true);
			expect((write as SuccessEnvelope<unknown>).meta.attribution).toStrictEqual(by);
		}
		// A read names no one.
		const shown = await tool<IssueShow>(agent.client, "issue_show", { ref: "ATL-43" });
		expect((shown as SuccessEnvelope<IssueShow>).meta).not.toHaveProperty("attribution");
		expect(data(shown).claim).toMatchObject({ agent: "ship-cl", session });
		// The CLI sees the same claim.
		const cli = data(json<IssueShow>(["issue", "show", "ATL-43"], atlas, m).envelope);
		expect(cli.claim).toMatchObject({
			actor: "dana",
			via: "mcp claude-code",
			agent: "ship-cl",
			session,
		});

		await until(() => events.filter((e) => e.type === "change").length >= 5);
		const changes = events.flatMap((e) =>
			e.type === "change" && e.kind !== "document.changed" && e.kind !== "settings.changed"
				? [{ kind: e.kind, actor: e.actor, agent: e.agent, session: e.session }]
				: [],
		);
		expect(changes).toStrictEqual([
			{ kind: "issue.claimed", actor: "dana", agent: "ship-cl", session },
			...Array(4).fill({ kind: "issue.edited", actor: "dana", agent: "ship-cl", session }),
		]);

		// Without --agent nothing changes: the actor alone, no profile, and a session of its own.
		const plain = await mcp(m, atlas, ["--actor", "ship-cx"]);
		const other = await tool(plain.client, "issue_claim", { ref: "ATL-42" });
		expect((other as SuccessEnvelope<IssueClaim>).meta.attribution).toMatchObject({
			agent: null,
			actor: "ship-cx",
		});
		expect(data(other).claim).toMatchObject({ actor: "ship-cx", agent: null });
		expect(data(other).claim?.session).not.toBe(session);
	});
});
