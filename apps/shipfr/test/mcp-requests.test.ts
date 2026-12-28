import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	Envelope,
	ExecutionList,
	ExecutionShow,
	IssueContext,
	IssueShow,
	RequestAsk,
	RequestShow,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { main } from "../src/compose.ts";
import { machine, revisionIn } from "./harness.ts";
import { bin, startService } from "./service-harness.ts";

// SHIP-333.2 (ADR 0029): an agent asks a person over MCP and learns the answer on the same connection, without being
// signalled or reconnecting; its execution shows as waiting meanwhile; the answer is in issue_show, execution_show and
// a later session's issue_context after the service restarts; and the CLI's --wait exits 7 when the time runs out.

type M = ReturnType<typeof machine>;

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

async function connect(m: M, cwd: string): Promise<{ client: Client; pid: () => number | null }> {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [bin, "mcp", "start", "--actor", "ship-cl"],
		cwd,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: m.home,
			SHIPFR_HOME: m.data,
			NO_COLOR: "1",
		}),
		stderr: "pipe",
	});
	const client = new Client({ name: "ship-cl", version: "0" });
	await client.connect(transport);
	agents.push(client);
	return { client, pid: () => transport.pid };
}

async function call<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
	const result = await client.callTool({ name, arguments: args });
	const envelope = result.structuredContent as unknown as Envelope<T>;
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

/** `shipfr <args>` in-process as from a terminal: standard input and output are TTYs, and `typed` is what is typed. */
async function inTerminal(
	m: M,
	args: readonly string[],
	cwd: string,
	typed: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
	let stdout = "";
	let stderr = "";
	const code = await main({
		argv: args,
		cwd,
		env: { HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1", SHIPFR_ACTOR: "dana" },
		platform: process.platform,
		home: m.home,
		stdin: {
			isTTY: true,
			async *[Symbol.asyncIterator]() {
				yield typed;
			},
		},
		stdout: { write: (text: string) => (stdout += text), isTTY: true },
		stderr: { write: (text: string) => (stderr += text), isTTY: true },
	});
	return { code, stdout, stderr };
}

describe("asking a person over MCP (ADR 0029)", () => {
	it("returns a terminal's answer to the same session's request_show, shows the execution waiting until then, and keeps the answer across a restart", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect((await m.run(["project", "add"], atlas)).code).toBe(0);
		await startService(m);
		const agent = await connect(m, atlas);
		const pid = agent.pid();
		await call(agent.client, "issue_claim", { ref: "ATL-42", start: true });
		const asked = await call<RequestAsk>(agent.client, "issue_ask", {
			ref: "ATL-42",
			kind: "decision",
			title: "Which sign-in code length?",
			options: [
				{ key: "six", label: "6 digits" },
				{ key: "eight", label: "8 digits" },
			],
			body: "Six is what most banks use.",
		});
		expect(asked.request).toMatchObject({
			id: "ATL-42-q1",
			state: "pending",
			actor: "ship-cl",
			via: "mcp ship-cl",
			execution: "ATL-42-e1",
		});
		const waiting = await call<ExecutionList>(agent.client, "execution_list", {});
		expect(waiting.executions[0]).toMatchObject({
			id: "ATL-42-e1",
			state: "waiting",
			blocker: "Which sign-in code length?",
		});
		// An agent can't answer a person's request.
		const refused = await agent.client.callTool({
			name: "request_answer",
			arguments: {
				id: "ATL-42-q1",
				request_revision: asked.request.revision,
				option: "six",
			},
		});
		expect(refused.structuredContent).toMatchObject({ ok: false });

		// The agent waits on its connection while a person answers in a terminal.
		const waited = call<RequestShow>(agent.client, "request_show", {
			id: "ATL-42-q1",
			wait_seconds: 45,
		});
		const answered = await inTerminal(
			m,
			["request", "answer", "ATL-42-q1", "--option", "eight", "--text", "Harder to guess."],
			atlas,
			"yes\n",
		);
		expect(answered.code, answered.stderr).toBe(0);
		const shown = await waited;
		expect(shown.request).toMatchObject({
			state: "answered",
			resolution: {
				option: "eight",
				option_label: "8 digits",
				body: "Harder to guess.",
				actor: "dana",
				via: "terminal",
				counts: true,
			},
		});
		// The same server process answered: never restarted, signalled or reconnected.
		expect(agent.pid()).toBe(pid);

		const running = await call<ExecutionList>(agent.client, "execution_list", {});
		expect(running.executions[0]).toMatchObject({ state: "running", blocker: null });
		const issue = await call<IssueShow>(agent.client, "issue_show", { ref: "ATL-42" });
		expect(issue.requests).toMatchObject([{ id: "ATL-42-q1", state: "answered" }]);
		const execution = await call<ExecutionShow>(agent.client, "execution_show", {
			ref: "ATL-42-e1",
		});
		expect(execution.requests).toMatchObject([
			{ id: "ATL-42-q1", resolution: { option: "eight" } },
		]);

		// A new session after the service restarts reads the answer in its context pack.
		await agent.client.close();
		expect((await m.run(["service", "stop"], atlas)).code).toBe(0);
		await startService(m);
		const next = await connect(m, atlas);
		const pack = await call<IssueContext>(next.client, "issue_context", { ref: "ATL-42" });
		expect(pack.markdown).toContain("## Requests");
		expect(pack.markdown).toContain("### ATL-42-q1: Which sign-in code length?");
		expect(pack.markdown).toContain("Harder to guess.");
		expect(pack.sources.filter((s) => s.kind === "request").map((s) => s.included)).toStrictEqual([
			"whole",
		]);
	});
});

describe("the CLI's --wait (ADR 0029)", () => {
	it("exits 7 with the request still pending when the time runs out, and 0 once it is answered", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect((await m.run(["project", "add"], atlas)).code).toBe(0);
		const asAgent = { SHIPFR_ACTOR: "ship-cl" };
		const asked = await m.runWith(
			asAgent,
			[
				"issue",
				"ask",
				"ATL-42",
				"Ship on Friday?",
				"--answer-by",
				"anyone",
				"--wait",
				"1",
				"--json",
			],
			atlas,
		);
		expect(asked.code, asked.stderr).toBe(7);
		expect(JSON.parse(asked.stdout)).toMatchObject({
			ok: true,
			command: "issue.ask",
			data: { request: { id: "ATL-42-q1", state: "pending" } },
		});
		const timedOut = await m.run(["request", "show", "ATL-42-q1", "--wait", "1"], atlas);
		expect(timedOut.code).toBe(7);
		expect(timedOut.stdout).toContain("Waiting for an answer");
		expect((await m.run(["request", "show", "ATL-42-q1", "--wait", "3601"], atlas)).code).toBe(2);
		expect((await m.run(["request", "show", "ATL-42-q1", "--wait", "soon"], atlas)).code).toBe(2);

		const read = await revisionIn(m, "request", "ATL-42-q1", atlas);
		const answer = await m.runWith(
			{ SHIPFR_ACTOR: "jo" },
			["request", "answer", "ATL-42-q1", "--text", "Yes.", "--expected-revision", read],
			atlas,
		);
		expect(answer.code, answer.stderr).toBe(0);
		const started = Date.now();
		const done = await m.run(["request", "show", "ATL-42-q1", "--wait", "30", "--json"], atlas);
		expect(done.code).toBe(0);
		expect(Date.now() - started).toBeLessThan(20_000);
		expect(JSON.parse(done.stdout)).toMatchObject({
			ok: true,
			data: { request: { state: "answered", resolution: { body: "Yes.", actor: "jo" } } },
		});
		// Without --wait, a pending request is exit 0 as before.
		await m.runWith(asAgent, ["issue", "ask", "ATL-42", "Another?", "--json"], atlas);
		expect((await m.run(["request", "show", "ATL-42-q2"], atlas)).code).toBe(0);
	});
});
