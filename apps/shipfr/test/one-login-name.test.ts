import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	ControlAck,
	ControlShow,
	Envelope,
	EvidenceAdd,
	EvidenceList,
	IssueCreate,
	IssueShow,
	McpEntry,
	Outcome,
	RequestAsk,
	RequestResolve,
	RequestShow,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { main } from "../src/compose.ts";
import { failed, machine, success } from "./harness.ts";
import { bin, startService } from "./service-harness.ts";

// SHIP-650, SHIP-567: the entry `mcp setup` writes names no actor, so every agent and the person share one login name.
// What the person said stays the person's and what an agent said that agent's: a cancel, a question, and who observed.

type M = ReturnType<typeof machine>;

const user = userInfo().username;
const REF = "ATL-42";
const E1 = `${REF}-e1`;
const C1 = `${E1}-c1`;

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

/** Atlas with its service, and the entry `mcp setup --write` put in `.mcp.json` for claude-1. */
async function atlasWithEntry() {
	const m = machine();
	const atlas = m.project("atlas");
	const ran = async (args: readonly string[]) => {
		const run = await m.run(args, atlas);
		expect(run.code, run.stderr).toBe(0);
	};
	await ran(["project", "add"]);
	for (const name of ["claude-1", "codex-1"]) await ran(["agent", "add", name]);
	await ran(["mcp", "setup", "claude-code", "--agent", "claude-1", "--write"]);
	const { address } = await startService(m);
	const written = JSON.parse(readFileSync(join(atlas, ".mcp.json"), "utf8")) as {
		mcpServers: { shipfr: McpEntry };
	};
	const { args } = written.mcpServers.shipfr;
	expect(args).not.toContain("--actor");
	return { m, atlas, address, entry: args };
}

async function connect(m: M, atlas: string, args: readonly string[]): Promise<Client> {
	const client = new Client({ name: "claude-code", version: "0" });
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [bin, ...args],
			cwd: atlas,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
			}),
			stderr: "pipe",
		}),
	);
	agents.push(client);
	return client;
}

async function tool<T>(client: Client, name: string, args: Record<string, unknown>) {
	const result = await client.callTool({ name, arguments: args });
	return result.structuredContent as unknown as Envelope<T>;
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

/** `shipfr <args>` in-process as from a terminal where the person types yes. */
async function inTerminal(m: M, args: readonly string[], cwd: string): Promise<string> {
	let stdout = "";
	let stderr = "";
	const code = await main({
		argv: args,
		cwd,
		env: { HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1" },
		platform: process.platform,
		home: m.home,
		user,
		stdin: {
			isTTY: true,
			async *[Symbol.asyncIterator]() {
				yield "yes\n";
			},
		},
		stdout: { write: (text: string) => (stdout += text), isTTY: true },
		stderr: { write: (text: string) => (stderr += text), isTTY: true },
	});
	expect(code, stderr).toBe(0);
	return stdout;
}

async function asPage<T>(address: string, method: string, input: object): Promise<T> {
	const response = await fetch(`${address}/v1/${method}`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin: address,
			"sec-fetch-site": "same-origin",
		},
		body: JSON.stringify({ scope: { cwd: "/", project: "ATL" }, ...input }),
	});
	const outcome = (await response.json()) as Outcome<T>;
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

describe("a person's cancel stands against the agent that shares their name", () => {
	it.each(["terminal", "web"] as const)("given via %s", async (via) => {
		const { m, atlas, address, entry } = await atlasWithEntry();
		const agent = await connect(m, atlas, entry);
		data(await tool(agent, "issue_claim", { ref: REF, start: true }));
		const reason = "wrong branch, stop now";
		if (via === "terminal") {
			await inTerminal(m, ["execution", "cancel", REF, "--reason", reason], atlas);
		} else {
			await asPage(address, "cancelExecution", { ref: REF, reason });
		}

		// Over MCP, and from the agent's own shell under the person's login name.
		const mcp = await tool<ControlAck>(agent, "control_ack", { id: C1, outcome: "withdrawn" });
		expect(mcp).toMatchObject({ ok: false, error: { code: "control.person_required" } });
		const shell = await m.runWith(
			{ SHIPFR_ACTOR: user },
			["control", "ack", C1, "--withdraw", "--json"],
			atlas,
		);
		expect(failed(shell).error.code).toBe("control.person_required");
		const shown = success<ControlShow>(await m.run(["control", "show", C1, "--json"], atlas)).data;
		expect(shown.control).toMatchObject({ state: "pending", actor: user, via, ack: null });

		// The person takes it back, and both lists say who did.
		await inTerminal(m, ["control", "ack", C1, "--withdraw"], atlas);
		for (const args of [
			["execution", "show", E1],
			["control", "list"],
		]) {
			expect((await m.run(args, atlas)).stdout).toContain(`withdrawn by ${user} (terminal)`);
		}
	});
});

describe("an agent's question is that agent's to withdraw", () => {
	it("and no other's, though all run under one login name", async () => {
		const { m, atlas, entry } = await atlasWithEntry();
		const claude = await connect(m, atlas, entry);
		const asked = data(
			await tool<RequestAsk>(claude, "issue_ask", {
				ref: REF,
				kind: "question",
				title: "May I drop the table?",
			}),
		).request;
		const withdrawal = { id: asked.id, request_revision: asked.revision };
		const others = [
			await connect(m, atlas, ["mcp", "start", "--agent", "codex-1"]),
			await connect(m, atlas, ["mcp", "start"]),
		];
		for (const other of others) {
			expect(await tool<RequestResolve>(other, "request_withdraw", withdrawal)).toMatchObject({
				ok: false,
				error: { code: "request.person_required" },
			});
		}
		const waiting = await tool<RequestShow>(claude, "request_show", { id: asked.id });
		expect(data(waiting).request).toMatchObject({ state: "pending", resolution: null });

		// The same profile in a new session.
		const again = await connect(m, atlas, entry);
		const own = data(await tool<RequestResolve>(again, "request_withdraw", withdrawal));
		expect(own.request).toMatchObject({ state: "withdrawn", resolution: { agent: "claude-1" } });
	});
});

const OBSERVED = `---
schema_version: 1
name: "Atlas observed"
states:
  - slug: todo
    label: "To Do"
    category: unstarted
    next: any
  - slug: in_progress
    label: "In Progress"
    category: started
    next: any
  - slug: review
    label: "Review"
    category: review
    next: any
  - slug: done
    label: "Done"
    category: done
    next: any
    requires: [observed_evidence]
  - slug: canceled
    label: "Canceled"
    category: canceled
    next: any
---
`;

describe("evidence is the worker's own after its submit, and the person's when a person records it", () => {
	it.each(["terminal", "web"] as const)("through a gate, observed via %s", async (via) => {
		const { m, atlas, address, entry } = await atlasWithEntry();
		mkdirSync(join(atlas, ".shipfr", "workflows"), { recursive: true });
		writeFileSync(join(atlas, ".shipfr", "workflows", "observed.md"), OBSERVED);
		expect((await m.run(["workflow", "use", "observed.md"], atlas)).code).toBe(0);
		const agent = await connect(m, atlas, entry);
		const created = { title: "Share a link", acceptance_criteria: ["It works"] };
		const ref = data(await tool<IssueCreate>(agent, "issue_create", created)).issue.id ?? "";
		data(await tool(agent, "issue_claim", { ref, start: true }));
		const read = success<IssueShow>(await m.run(["issue", "show", ref, "--json"], atlas)).data;
		const evidence = {
			ref,
			criteria: ["AC-1"],
			outcome: "passed",
			source: "my own run",
		};
		data(
			await tool(agent, "issue_submit", {
				ref,
				summary: "Built.",
				expected_revision: read.issue.revision,
			}),
		);

		expect(await tool(agent, "issue_evidence", { ...evidence, observed: true })).toMatchObject({
			ok: false,
			error: { code: "invalid_input", details: { reason: "self_reported" } },
		});
		const own = data(await tool<EvidenceAdd>(agent, "issue_evidence", evidence));
		expect(own.evidence).toMatchObject({ provenance: "self_reported", execution: null });
		const move = ["issue", "move", ref, "--to", "done", "--json"];
		expect(failed(await m.run(move, atlas)).error.code).toBe("workflow.transition_refused");

		if (via === "terminal") {
			const typed = ["issue", "evidence", ref, "--ac", "1", "--passed", "--source", "I looked"];
			await inTerminal(m, typed, atlas);
		} else {
			await asPage(address, "addEvidence", { ...evidence, source: "I looked" });
		}
		const list = success<EvidenceList>(await m.run(["issue", "evidence", ref, "--json"], atlas));
		expect(list.data.records).toMatchObject([
			{ provenance: "self_reported", actor: user, agent: "claude-1" },
			{ provenance: "observed", actor: user, agent: null, via },
		]);
		const moved = await m.run(move, atlas);
		expect(moved.code, moved.stdout).toBe(0);
	});
});
