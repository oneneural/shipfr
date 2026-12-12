import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createServiceClient } from "@shipfr/client";
import type {
	Envelope,
	IssueEdit,
	IssueShow,
	MoveReason,
	Outcome,
	ServiceEvent,
	WorkflowUse,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { bin, serviceFiles, shipfr, startService, until } from "./service-harness.ts";

// SHIP-271.6 (SHIP-82, SHIP-103, ADR 0012 Moves and gates): issue move, issue edit --status, MCP and the HTTP API go
// through one rule, the binary as people run it.

type M = ReturnType<typeof machine>;
type W = { m: M; atlas: string };

const ATL_42 = join(".shipfr", "issues", "ATL-42-add-email-sign-in.md");
const ATL_43 = join(".shipfr", "issues", "ATL-43-show-trip-dates-in-the-header.md");

const agents: Client[] = [];
const watchers: AbortController[] = [];
afterEach(async () => {
	for (const watcher of watchers.splice(0)) watcher.abort();
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

/** Atlas on the software preset: its two To Do issues mapped to Ready. */
async function software(): Promise<W> {
	const m = machine();
	const atlas = m.project("atlas");
	await m.run(["project", "add"], atlas);
	const w = { m, atlas };
	const used = cli<WorkflowUse>(w, ["workflow", "use", "software", "--map", "todo=ready"]);
	expect(used.code).toBe(0);
	return w;
}

function cli<T>(
	w: W,
	args: readonly string[],
	actor = "dana",
): { code: number; envelope: Envelope<T> } {
	const run = shipfr([...args, "--json"], w.atlas, w.m, { SHIPFR_ACTOR: actor });
	return { code: run.code ?? -1, envelope: JSON.parse(run.stdout) as Envelope<T> };
}

function human(w: W, args: readonly string[], code = 0): string {
	const run = shipfr(args, w.atlas, w.m, { SHIPFR_ACTOR: "dana" });
	expect(run.code, run.stderr).toBe(code);
	return run.stdout + run.stderr;
}

async function mcp(w: W, actor: string): Promise<Client> {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [bin, "mcp", "start", "--actor", actor],
		cwd: w.atlas,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: w.m.home,
			SHIPFR_HOME: w.m.data,
			NO_COLOR: "1",
		}),
		stderr: "pipe",
	});
	const client = new Client({ name: actor, version: "0" });
	await client.connect(transport);
	agents.push(client);
	return client;
}

async function tool<T>(
	client: Client,
	name: string,
	args: Record<string, unknown>,
): Promise<Envelope<T>> {
	const result = await client.callTool({ name, arguments: args });
	return result.structuredContent as unknown as Envelope<T>;
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

function errorOf(envelope: Envelope<unknown>) {
	if (envelope.ok) throw new Error(`expected a failure: ${JSON.stringify(envelope.data)}`);
	return envelope.error;
}

const revisionOf = (w: W, ref: string): string =>
	data(cli<IssueShow>(w, ["issue", "show", ref]).envelope).issue.revision ?? "";

const read = (w: W, file: string): string => readFileSync(join(w.atlas, file), "utf8");

describe("issue move from a project folder", () => {
	it("refuses a move off the workflow with every reason and writes nothing; checks; moves under the claim", async () => {
		const w = await software();
		const before = read(w, ATL_43);

		// Ready to Review is not a transition, and Review's gates are met (no items): one reason.
		const off = cli<IssueEdit>(w, ["issue", "move", "ATL-43", "--to", "review"]);
		expect(off.code).toBe(5);
		expect(off.envelope.command).toBe("issue.move");
		const refused = errorOf(off.envelope);
		expect(refused.code).toBe("workflow.transition_refused");
		expect(refused.category).toBe("validation_failed");
		expect(refused.details).toMatchObject({ from: "ready", to: "review" });
		expect((refused.details.reasons as MoveReason[]).map((r) => r.code)).toStrictEqual([
			"transition",
		]);
		expect(human(w, ["issue", "move", "ATL-43", "--to", "review"], 5)).toBe(
			[
				"error: ATL-43 can't move from Ready to Review (workflow.transition_refused)",
				"  - Ready can't move to Review: from Ready an issue moves to In Progress, Specification or Canceled",
				"Nothing was written.",
				"hint: Fix each reason, then move it again; --check (check: true over MCP) answers without writing.",
				"",
			].join("\n"),
		);
		// In Progress needs the caller's live claim; --check says so, the same as the move.
		const unclaimed = errorOf(cli(w, ["issue", "move", "ATL-43", "--to", "in_progress"]).envelope);
		const checked = errorOf(
			cli(w, ["issue", "move", "ATL-43", "--to", "in_progress", "--check"]).envelope,
		);
		expect(checked).toStrictEqual(unclaimed);
		expect((unclaimed.details.reasons as MoveReason[]).map((r) => r.message)).toStrictEqual([
			"Moving to In Progress needs your live claim",
		]);
		expect(read(w, ATL_43)).toBe(before);

		expect(cli(w, ["issue", "claim", "ATL-43"]).code).toBe(0);
		const ok = data(
			cli<IssueEdit>(w, ["issue", "move", "ATL-43", "--to", "In Progress", "--check"]).envelope,
		);
		expect(ok.change).toBe("unchanged");
		expect(ok.move).toStrictEqual({
			from: "ready",
			to: "in_progress",
			check: true,
			override: null,
		});
		expect(read(w, ATL_43)).toBe(before);
		expect(human(w, ["issue", "move", "ATL-43", "--to", "in_progress", "--check"])).toContain(
			"ATL-43 can move from Ready to In Progress. Nothing was written (--check).",
		);

		const moved = cli<IssueEdit>(w, [
			"issue",
			"move",
			"ATL-43",
			"--to",
			"in_progress",
			"--expected-revision",
			revisionOf(w, "ATL-43"),
		]);
		expect(moved.code).toBe(0);
		expect(data(moved.envelope).move).toStrictEqual({
			from: "ready",
			to: "in_progress",
			check: false,
			override: null,
		});
		expect(read(w, ATL_43)).toBe(before.replace("status: ready\n", "status: in_progress\n"));

		// Review needs every criterion checked.
		expect(cli(w, ["issue", "ac", "add", "ATL-43", "Dates show", "Times show"]).code).toBe(0);
		const unchecked = errorOf(cli(w, ["issue", "move", "ATL-43", "--to", "review"]).envelope);
		expect(unchecked.details.reasons).toStrictEqual([
			{
				code: "acceptance_criteria",
				message: "AC-1 is not checked",
				id: "AC-1",
				text: "Dates show",
			},
			{
				code: "acceptance_criteria",
				message: "AC-2 is not checked",
				id: "AC-2",
				text: "Times show",
			},
		]);
		expect(cli(w, ["issue", "ac", "check", "ATL-43", "AC-1", "AC-2"]).code).toBe(0);
		const reviewed = cli<IssueEdit>(w, ["issue", "edit", "ATL-43", "--status", "review"]);
		expect(reviewed.code).toBe(0);
		expect(data(reviewed.envelope).issue.status).toBe("review");
	});

	it("refuses issue create into a gated state, and takes a person's override with the reason in the result and the event", async () => {
		const w = await software();
		const created = cli(w, [
			"issue",
			"create",
			"--title",
			"Straight in",
			"--status",
			"in_progress",
		]);
		expect(created.code).toBe(5);
		expect(errorOf(created.envelope).details).toMatchObject({
			from: null,
			to: "in_progress",
			reasons: [{ code: "claim", message: "A new issue has no claim, and In Progress needs one" }],
		});

		await startService(w.m);
		const record = serviceFiles(w.m).read();
		if (record === null) throw new Error("no service record");
		const events: ServiceEvent[] = [];
		const controller = new AbortController();
		watchers.push(controller);
		void createServiceClient({ address: record.address, token: record.token }).subscribe({
			onEvent: (event) => events.push(event),
			signal: controller.signal,
			retryMs: 50,
		});
		await until(() => events.some((e) => e.type === "ready"));

		const before = read(w, ATL_42);
		const overridden = cli<IssueEdit>(w, [
			"issue",
			"move",
			"ATL-42",
			"--to",
			"done",
			"--override",
			"--reason",
			"Shipped outside ShipFR",
		]);
		expect(overridden.code).toBe(0);
		const move = data(overridden.envelope).move;
		expect(move).toMatchObject({
			from: "ready",
			to: "done",
			check: false,
			override: { reason: "Shipped outside ShipFR", actor: "dana", review: "ATL-42-r1" },
		});
		const refused = move?.override?.refused ?? [];
		expect(refused.map((reason) => reason.code)).toContain("transition");
		// Only the status line in the issue: the reason and what it skipped are in its override review (SHIP-329.5).
		expect(read(w, ATL_42)).toBe(before.replace("status: ready\n", "status: done\n"));
		const review = read(w, join(".shipfr", "reviews", "ATL-42-r1.md"));
		expect(review).toContain("decision: override\n");
		expect(review).toContain("move:\n  from: ready\n  to: done\n");
		expect(review).toContain('reason: "Shipped outside ShipFR"\n');
		expect(review).toContain(`actor: "dana"\nvia: cli\n`);
		expect(review).toMatch(/\nseal: "?hmac-sha256:[0-9a-f]{64}"?\n---\n$/);
		for (const reason of refused) expect(review).toContain(reason.message);
		await until(() => events.some((e) => e.type === "change"));
		expect(events.find((e) => e.type === "change")).toMatchObject({
			kind: "issue.edited",
			fields: ["status"],
			override: { reason: "Shipped outside ShipFR", actor: "dana", review: "ATL-42-r1", refused },
			review: { id: "ATL-42-r1", decision: "override", file: ".shipfr/reviews/ATL-42-r1.md" },
		});
		// Its own review is never reported again as changed outside ShipFR.
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(events.filter((e) => e.type === "change" && e.kind === "review.changed")).toStrictEqual(
			[],
		);

		// Shown on the issue and in activity (SHIP-329.5).
		const shown = cli<IssueShow>(w, ["issue", "show", "ATL-42"]);
		expect(data(shown.envelope).reviews?.reviews).toMatchObject([
			{
				id: "ATL-42-r1",
				decision: "override",
				standing: "verified",
				reason: "Shipped outside ShipFR",
				move: { from: "ready", to: "done" },
				refused,
				via: "cli",
			},
		]);
		const text = human(w, ["issue", "show", "ATL-42"]);
		expect(text).toContain("ATL-42-r1  override Ready to Done  verified  dana (cli)");
		expect(text).toContain("  Reason   Shipped outside ShipFR\n");
		expect(text).toContain(`  Skipped  ${refused[0]?.message}\n`);
		expect(human(w, ["activity"])).toContain(
			"moved ATL-42 from Ready to Done by override: Shipped outside ShipFR (ATL-42-r1)",
		);

		// The override never passes someone else's claim.
		expect(cli(w, ["issue", "claim", "ATL-43"], "agent-a").code).toBe(0);
		const fenced = cli(w, [
			"issue",
			"move",
			"ATL-43",
			"--to",
			"canceled",
			"--override",
			"--reason",
			"No",
		]);
		expect(errorOf(fenced.envelope).code).toBe("conflict.claim_held");
	});
});

describe("issue_move over MCP", () => {
	it("needs the session's claim for In Progress, checks without writing, and moves", async () => {
		const w = await software();
		const agent = await mcp(w, "agent-a");
		const before = read(w, ATL_43);
		const args = { ref: "ATL-43", to: "in_progress", expected_revision: revisionOf(w, "ATL-43") };
		const refused = errorOf(await tool(agent, "issue_move", args));
		expect(refused.code).toBe("workflow.transition_refused");
		expect(refused.details.reasons).toStrictEqual([
			{ code: "claim", message: "Moving to In Progress needs your live claim" },
		]);
		expect(errorOf(await tool(agent, "issue_move", { ...args, check: true }))).toStrictEqual(
			refused,
		);
		expect(read(w, ATL_43)).toBe(before);

		data(await tool(agent, "issue_claim", { ref: "ATL-43" }));
		const checked = data(await tool<IssueEdit>(agent, "issue_move", { ...args, check: true }));
		expect(checked.move?.check).toBe(true);
		expect(read(w, ATL_43)).toBe(before);
		const moved = await tool<IssueEdit>(agent, "issue_move", args);
		expect(moved.command).toBe("issue.move");
		expect(data(moved).issue.status).toBe("in_progress");
		expect(read(w, ATL_43)).toBe(before.replace("status: ready\n", "status: in_progress\n"));
		// No override over MCP: the schema refuses the argument.
		const result = await agent.callTool({
			name: "issue_move",
			arguments: { ...args, to: "done", override: { reason: "x" } },
		});
		expect(result.isError).toBe(true);
	});
});

describe("one rule for every client", () => {
	it("gives the same refusal and the same check from the CLI (issue move, issue edit --status), MCP and HTTP", async () => {
		const w = await software();
		await startService(w.m);
		const record = serviceFiles(w.m).read();
		if (record === null) throw new Error("no service record");
		const agent = await mcp(w, "agent-a");
		const http = async (body: Record<string, unknown>): Promise<Outcome<IssueEdit>> => {
			const response = await fetch(`${record.address}/v1/editIssue`, {
				method: "POST",
				headers: {
					connection: "close",
					"content-type": "application/json",
					authorization: `Bearer ${record.token}`,
				},
				body: JSON.stringify({ scope: { cwd: w.atlas }, ...body }),
			});
			return (await response.json()) as Outcome<IssueEdit>;
		};
		const before = read(w, ATL_43);
		const revision = revisionOf(w, "ATL-43");
		const comparable = (error: {
			code: string;
			message: string;
			hint?: string | null;
			details?: object;
		}) => ({
			code: error.code,
			message: error.message,
			hint: error.hint ?? null,
			details: error.details,
		});

		for (const [to, codes] of [
			["review", ["transition"]],
			["in_progress", ["claim"]],
		] as const) {
			const fromCli = comparable(errorOf(cli(w, ["issue", "move", "ATL-43", "--to", to]).envelope));
			expect(
				(fromCli.details as { reasons: MoveReason[] }).reasons.map((r) => r.code),
			).toStrictEqual(codes);
			const answers = [
				comparable(errorOf(cli(w, ["issue", "move", "ATL-43", "--to", to, "--check"]).envelope)),
				comparable(errorOf(cli(w, ["issue", "edit", "ATL-43", "--status", to]).envelope)),
				comparable(
					errorOf(
						await tool(agent, "issue_move", { ref: "ATL-43", to, expected_revision: revision }),
					),
				),
				comparable(
					errorOf(
						await tool(agent, "issue_move", {
							ref: "ATL-43",
							to,
							check: true,
							expected_revision: revision,
						}),
					),
				),
				comparable(
					errorOf(
						await tool(agent, "issue_edit", {
							ref: "ATL-43",
							status: to,
							expected_revision: revision,
						}),
					),
				),
			];
			const fromHttp = await http({ ref: "ATL-43", status: to });
			if (fromHttp.ok) throw new Error("expected a refusal over HTTP");
			answers.push(comparable(fromHttp.error));
			const checkedHttp = await http({ ref: "ATL-43", status: to, check: true });
			if (checkedHttp.ok) throw new Error("expected a refusal over HTTP");
			answers.push(comparable(checkedHttp.error));
			for (const answer of answers) expect(answer).toStrictEqual(fromCli);
		}

		// An allowed move, only checked, answers the same everywhere and writes nothing.
		const fromCli = data(
			cli<IssueEdit>(w, ["issue", "move", "ATL-43", "--to", "specification", "--check"]).envelope,
		);
		expect(fromCli.move).toStrictEqual({
			from: "ready",
			to: "specification",
			check: true,
			override: null,
		});
		const fromMcp = data(
			await tool<IssueEdit>(agent, "issue_move", {
				ref: "ATL-43",
				to: "Specification",
				check: true,
				expected_revision: revision,
			}),
		);
		const fromHttp = await http({ ref: "ATL-43", status: "specification", check: true });
		expect(fromMcp).toStrictEqual(fromCli);
		expect(fromHttp.ok && fromHttp.value).toStrictEqual(fromCli);
		expect(read(w, ATL_43)).toBe(before);
	});
});
