import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	ControlAck,
	ControlCreate,
	ControlList,
	Envelope,
	ExecutionResume,
	IssueClaim,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { bin, shipfr, startService } from "./service-harness.ts";

// SHIP-335.5, ADR 0030: agents and runners act on controls over MCP and reconcile after a reconnect. An MCP agent
// hears a cancel on its next call, acknowledges it and releases, and the control shows done; a runner's check-in after
// a service restart gives each accepted retry once in to_start and a revoked attempt in to_stop; a session that
// reconnects mid-cancel finds the control in execution_resume; a blocked retry names its reason.

type M = ReturnType<typeof machine>;

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

/** An MCP session in `cwd`, run by herdr unless `runner` is false: herdr lists both controls. */
async function mcp(m: M, cwd: string, actor: string, runner = true): Promise<Client> {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [bin, "mcp", "start", "--actor", actor],
		cwd,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: m.home,
			SHIPFR_HOME: m.data,
			NO_COLOR: "1",
			...(runner ? { SHIPFR_RUNNER: "herdr", SHIPFR_RUNNER_CONTROLS: "cancel,retry" } : {}),
		}),
		stderr: "pipe",
	});
	const client = new Client({ name: "mcp-controls-test", version: "0" });
	await client.connect(transport);
	agents.push(client);
	return client;
}

async function envelope<T>(
	client: Client,
	name: string,
	args: Record<string, unknown>,
): Promise<Envelope<T>> {
	const result = await client.callTool({ name, arguments: args });
	return result.structuredContent as unknown as Envelope<T>;
}

async function call<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
	const answer = await envelope<T>(client, name, args);
	if (!answer.ok) throw new Error(JSON.stringify(answer.error));
	return answer.data;
}

function warningCodes(answer: Envelope<unknown>): string[] {
	if (!answer.ok) throw new Error(JSON.stringify(answer.error));
	return answer.meta.warnings.map((one) => one.code);
}

function checkIn(m: M, atlas: string, ...more: string[]): ControlList {
	const ran = shipfr(["control", "list", "--runner", "herdr", ...more, "--json"], atlas, m, {
		SHIPFR_ACTOR: "herdr",
	});
	const answer = JSON.parse(ran.stdout) as Envelope<ControlList>;
	if (!answer.ok) throw new Error(JSON.stringify(answer.error));
	return answer.data;
}

async function registered(): Promise<{ m: M; atlas: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	await startService(m);
	return { m, atlas };
}

describe("an MCP agent answers a cancel (AC-1)", () => {
	it("hears it on its next call, acknowledges it, releases with it, and the control shows done", async () => {
		const { m, atlas } = await registered();
		const agent = await mcp(m, atlas, "claude-1");
		const asker = await mcp(m, atlas, "lee", false);
		const claimed = await call<IssueClaim>(agent, "issue_claim", { ref: "ATL-42", start: true });
		expect(claimed.execution?.execution).toMatchObject({
			id: "ATL-42-e1",
			runner: { name: "herdr" },
		});
		const made = await call<ControlCreate>(asker, "execution_cancel", {
			ref: "ATL-42",
			reason: "The tests hang on the port clash.",
		});
		expect(made.control).toMatchObject({
			id: "ATL-42-e1-c1",
			kind: "cancel",
			state: "pending",
			agent: null,
			actor: "lee",
			via: "mcp mcp-controls-test",
		});
		const progress = await envelope(agent, "execution_progress", {
			ref: "ATL-42",
			summary: "Running the tests.",
		});
		expect(warningCodes(progress)).toContain("execution.control_pending");
		if (!progress.ok) throw new Error("progress failed");
		expect(
			progress.meta.warnings.find((w) => w.code === "execution.control_pending"),
		).toMatchObject({
			details: { id: "ATL-42-e1-c1", kind: "cancel", reason: "The tests hang on the port clash." },
		});
		const acked = await call<ControlAck>(agent, "control_ack", {
			id: "ATL-42-e1-c1",
			outcome: "accepted",
			runner: "herdr",
		});
		expect(acked.control).toMatchObject({ state: "accepted", ack: { actor: "claude-1" } });
		// Once acknowledged, the agent isn't told again.
		const renewed = await envelope(agent, "issue_renew", { ref: "ATL-42" });
		expect(warningCodes(renewed)).not.toContain("execution.control_pending");
		await call(agent, "issue_release", { ref: "ATL-42", control: "ATL-42-e1-c1" });
		const listed = await call<ControlList>(asker, "control_list", { execution: "ATL-42-e1" });
		expect(listed.controls).toMatchObject([{ id: "ATL-42-e1-c1", state: "done" }]);
	});
});

describe("reconciling after a restart (AC-2, AC-3)", () => {
	it("gives an accepted retry in to_start once and a revoked attempt in to_stop after the service restarts", async () => {
		// The fixture's ATL-43 is open and not blocked, so a retry on it can be started; ATL-31 is revoked.
		const { m, atlas } = await registered();
		const agent = await mcp(m, atlas, "claude-1");
		await call(agent, "issue_claim", { ref: "ATL-43", start: true });
		await call(agent, "issue_claim", { ref: "ATL-31", start: true });
		const first = checkIn(m, atlas);
		expect(first.runner).toMatchObject({ name: "herdr", previous_check_in: null, to_stop: [] });

		const asker = await mcp(m, atlas, "lee", false);
		await call(asker, "execution_retry", { ref: "ATL-43-e1", reason: "Start from main." });
		await call(agent, "control_ack", { id: "ATL-43-e1-c1", outcome: "accepted", runner: "herdr" });
		await call(agent, "issue_release", { ref: "ATL-43", control: "ATL-43-e1-c1" });
		expect(shipfr(["issue", "revoke", "ATL-31"], atlas, m, { SHIPFR_ACTOR: "dana" }).code).toBe(0);

		await agent.close();
		expect((await m.run(["service", "stop"], atlas)).code).toBe(0);
		await startService(m);
		const after = checkIn(m, atlas).runner;
		expect(after?.previous_check_in).toBe(first.runner?.checked_in_at);
		expect(after?.to_start).toMatchObject([
			{ control: { id: "ATL-43-e1-c1", state: "accepted" }, dispatch_key: "ATL-43-e1-c1" },
		]);
		expect(after?.to_stop).toMatchObject([
			{ execution: { id: "ATL-31-e1" }, state: "revoked", reason: "revoked" },
		]);
		const human = shipfr(["control", "list", "--runner", "herdr"], atlas, m, {
			SHIPFR_ACTOR: "herdr",
		});
		expect(human.stdout).toContain("Checked in as herdr");
		expect(human.stdout).toContain("ATL-43  retry of ATL-43-e1  dispatch key ATL-43-e1-c1");
		// The last two answers were lost on a reconnect: with since, the runner hears of the revoke again over MCP.
		const harness = await mcp(m, atlas, "herdr", false);
		const resent = await call<ControlList>(harness, "control_list", {
			runner: "herdr",
			since: first.runner?.checked_in_at,
		});
		expect(resent.runner?.to_stop.map((one) => one.execution.id)).toStrictEqual(["ATL-31-e1"]);

		// The runner starts the retry with its key; a check-in after that has nothing to start, nor to stop again.
		const runner = await mcp(m, atlas, "claude-1");
		const started = await call<IssueClaim>(runner, "issue_claim", {
			ref: "ATL-43",
			start: true,
			dispatch_key: "ATL-43-e1-c1",
			retry_of: "ATL-43-e1",
		});
		expect(started.execution?.execution).toMatchObject({ id: "ATL-43-e2" });
		const later = checkIn(m, atlas).runner;
		expect(later?.to_start).toStrictEqual([]);
		// No new stop; the revoke may come again when it ended within the few seconds' margin before the last check-in.
		expect(
			later?.to_stop
				.filter((one) => one.execution.id !== "ATL-31-e1")
				.map((one) => one.execution.id),
		).toStrictEqual([]);
	});

	it("loses nothing when the agent reconnects mid-cancel: execution_resume shows the control to answer", async () => {
		const { m, atlas } = await registered();
		const agent = await mcp(m, atlas, "claude-1");
		await call(agent, "issue_claim", { ref: "ATL-42", start: true });
		await agent.close();
		const asker = await mcp(m, atlas, "lee", false);
		await call(asker, "execution_cancel", { ref: "ATL-42-e1" });
		expect((await m.run(["service", "stop"], atlas)).code).toBe(0);
		await startService(m);

		const back = await mcp(m, atlas, "claude-1");
		const resumed = await envelope<ExecutionResume>(back, "execution_resume", {
			ref: "ATL-42-e1",
		});
		expect(warningCodes(resumed)).toContain("execution.control_pending");
		if (!resumed.ok) throw new Error("resume failed");
		expect(resumed.data.controls).toMatchObject([{ id: "ATL-42-e1-c1", state: "pending" }]);
		await call(back, "control_ack", { id: "ATL-42-e1-c1", outcome: "accepted" });
		await call(back, "issue_release", { ref: "ATL-42", control: "ATL-42-e1-c1" });
		const listed = await call<ControlList>(asker, "control_list", { issue: "ATL-42" });
		expect(listed.controls).toMatchObject([{ id: "ATL-42-e1-c1", state: "done" }]);
	});

	it("shows a retry on an issue someone else claimed as blocked by claim_held", async () => {
		const { m, atlas } = await registered();
		const agent = await mcp(m, atlas, "claude-1");
		await call(agent, "issue_claim", { ref: "ATL-43", start: true });
		await call(agent, "issue_release", { ref: "ATL-43" });
		const other = await mcp(m, atlas, "claude-2", false);
		await call(other, "issue_claim", { ref: "ATL-43" });
		const asker = await mcp(m, atlas, "lee", false);
		const made = await call<ControlCreate>(asker, "execution_retry", { ref: "ATL-43-e1" });
		expect(made.control).toMatchObject({ state: "blocked", blocked_reason: "claim_held" });
		expect(checkIn(m, atlas).runner?.blocked).toMatchObject([
			{ id: "ATL-43-e1-c1", blocked_reason: "claim_held" },
		]);
		const shown = shipfr(["control", "show", "ATL-43-e1-c1"], atlas, m);
		expect(shown.stdout).toContain("ATL-43-e1-c1  blocked (claim_held)  retry");
	});
});
