import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	Envelope,
	EvidenceAdd,
	IssueContext,
	IssueCreate,
	IssueEdit,
	IssueShow,
	IssueSubmit,
	MoveReason,
	WorkflowUse,
	WorkflowView,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { main } from "../src/compose.ts";
import { machine, revisionIn } from "./harness.ts";
import { bin, shipfr } from "./service-harness.ts";

// SHIP-329.4 (ADR 0026, Gates): a workflow file's `plan_approval`, `evidence` and `observed_evidence` gates, refused
// with the same reasons from issue move, --check, issue edit --status, MCP issue_move and issue_submit, nothing
// written, and listed by workflow show and validate; then a person's approval and observation let the issue into Done,
// from the binary as people and agents run it.

type M = ReturnType<typeof machine>;
type W = { m: M; atlas: string; ref: string; file: string };

const GATED = `---
schema_version: 1
name: "Atlas gated"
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
    requires: [evidence]
  - slug: done
    label: "Done"
    category: done
    next: any
    requires: [plan_approval, observed_evidence]
  - slug: canceled
    label: "Canceled"
    category: canceled
    next: any
---
`;

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

function cli<T>(
	w: { m: M; atlas: string },
	args: readonly string[],
	actor = "dana",
): { code: number; envelope: Envelope<T> } {
	const run = shipfr([...args, "--json"], w.atlas, w.m, { SHIPFR_ACTOR: actor });
	return { code: run.code ?? -1, envelope: JSON.parse(run.stdout) as Envelope<T> };
}

function human(w: { m: M; atlas: string }, args: readonly string[], code = 0): string {
	const run = shipfr(args, w.atlas, w.m, { SHIPFR_ACTOR: "dana" });
	expect(run.code, run.stderr).toBe(code);
	return run.stdout + run.stderr;
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

function refusal(envelope: Envelope<unknown>): {
	code: string;
	message: string;
	reasons: MoveReason[];
} {
	if (envelope.ok) throw new Error("expected a refusal");
	return {
		code: envelope.error.code,
		message: envelope.error.message,
		reasons: envelope.error.details.reasons as MoveReason[],
	};
}

/** `shipfr <args>` in-process as from a terminal, as a person approves a plan. */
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

/** Atlas on the gated workflow, with a new issue in progress that has a plan and AC-1 and AC-2. */
async function gated(): Promise<W> {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	mkdirSync(join(atlas, ".shipfr", "workflows"), { recursive: true });
	writeFileSync(join(atlas, ".shipfr", "workflows", "gated.md"), GATED);
	data(cli<WorkflowUse>({ m, atlas }, ["workflow", "use", "gated.md"]).envelope);
	const created = data(
		cli<IssueCreate>({ m, atlas }, [
			"issue",
			"create",
			"--title",
			"Share a trip by link",
			"--status",
			"in_progress",
			"--ac",
			"A signed-out visitor opens the link",
			"--ac",
			"The owner revokes the link",
		]).envelope,
	);
	const ref = created.issue.id ?? "";
	const read = await revisionIn(m, "issue", ref, atlas);
	const plan = await m.run(
		[
			"issue",
			"note",
			ref,
			"--section",
			"plan",
			"--set",
			"--body-file",
			"-",
			"--expected-revision",
			read,
		],
		atlas,
		undefined,
		"1. Add a share token.\n2. Render the trip read-only.\n",
	);
	expect(plan.code, plan.stderr).toBe(0);
	return { m, atlas, ref, file: join(atlas, created.issue.file) };
}

async function mcp(w: W, actor: string) {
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
	return async <T>(name: string, args: Record<string, unknown>): Promise<Envelope<T>> =>
		(await client.callTool({ name, arguments: args })).structuredContent as unknown as Envelope<T>;
}

const revisionOf = (w: W): string =>
	data(cli<IssueShow>(w, ["issue", "show", w.ref]).envelope).issue.revision ?? "";

describe("workflow show and validate list the completion gates", () => {
	it("accepts plan_approval, evidence and observed_evidence and lists them as each state's requires", async () => {
		const w = await gated();
		const valid = data(cli<WorkflowView>(w, ["workflow", "validate", "gated.md"]).envelope);
		expect(valid.valid).toBe(true);
		expect(valid.diagnostics).toStrictEqual([]);
		const shown = data(cli<WorkflowView>(w, ["workflow", "show"]).envelope);
		expect(shown.states.map((state) => [state.slug, state.requires])).toStrictEqual([
			["todo", []],
			["in_progress", []],
			["review", ["evidence"]],
			["done", ["plan_approval", "observed_evidence"]],
			["canceled", []],
		]);
		const text = human(w, ["workflow", "show"]);
		expect(text).toContain("evidence");
		expect(text).toContain("plan_approval, observed_evidence");
	});
});

describe("a move short of the completion gates (ADR 0026)", () => {
	it("is refused with every reason from issue move, --check and issue edit --status, and nothing is written", async () => {
		const w = await gated();
		const before = readFileSync(w.file, "utf8");
		const expected = [
			{ code: "plan_approval", problem: "no_approval", message: "The plan has no approval" },
			{ code: "observed_evidence", problem: "no_evidence", message: "AC-1 has no evidence" },
			{ code: "observed_evidence", problem: "no_evidence", message: "AC-2 has no evidence" },
		];

		const moved = cli<IssueEdit>(w, ["issue", "move", w.ref, "--to", "done"]);
		expect(moved.code).toBe(5);
		const refused = refusal(moved.envelope);
		expect(refused.code).toBe("workflow.transition_refused");
		expect(refused.message).toBe(
			`${w.ref} can't move from In Progress to Done: The plan has no approval; AC-1 has no evidence; AC-2 has no evidence. Nothing was written.`,
		);
		expect(refused.reasons).toMatchObject(expected);
		expect(refused.reasons[0]).toMatchObject({ state: "unreviewed", review: null });
		expect(refused.reasons[1]).toMatchObject({
			id: "AC-1",
			text: "A signed-out visitor opens the link",
			evidence: null,
			stale: [],
		});

		const checked = refusal(cli(w, ["issue", "move", w.ref, "--to", "done", "--check"]).envelope);
		expect(checked.reasons).toStrictEqual(refused.reasons);
		const edited = refusal(cli(w, ["issue", "edit", w.ref, "--status", "done"]).envelope);
		expect(edited.reasons).toStrictEqual(refused.reasons);

		expect(human(w, ["issue", "move", w.ref, "--to", "done"], 5)).toBe(
			[
				`error: ${w.ref} can't move from In Progress to Done (workflow.transition_refused)`,
				"  - The plan has no approval",
				"  - AC-1 has no evidence",
				"  - AC-2 has no evidence",
				"Nothing was written.",
				"hint: Fix each reason, then move it again; --check (check: true over MCP) answers without writing.",
				"",
			].join("\n"),
		);
		expect(readFileSync(w.file, "utf8")).toBe(before);

		// The context pack's completion policy says what Done still needs.
		const pack = data(cli<IssueContext>(w, ["context", w.ref]).envelope);
		expect(pack.markdown).toContain(
			"- Done: done (Done) still needs: the plan has no approval; AC-1 has no evidence; AC-2 has no evidence\n",
		);
	});

	it("gives MCP's issue_move and issue_submit the same reasons, then lets a person's approval and observation through", async () => {
		const w = await gated();
		const call = await mcp(w, "ship-cl");

		// issue_move: the same reasons as the CLI's, nothing written.
		const cliReasons = refusal(
			cli(w, ["issue", "move", w.ref, "--to", "done", "--check"]).envelope,
		).reasons;
		const before = readFileSync(w.file, "utf8");
		const moved = refusal(
			await call("issue_move", {
				ref: w.ref,
				to: "done",
				expected_revision: revisionOf(w),
				idempotency_key: "m-1",
			}),
		);
		expect(moved.code).toBe("workflow.transition_refused");
		expect(moved.reasons).toStrictEqual(cliReasons);
		expect(readFileSync(w.file, "utf8")).toBe(before);

		// issue_submit into Review, which requires evidence: refused until each criterion has a pass.
		data(await call("issue_claim", { ref: w.ref }));
		const ask = {
			ref: w.ref,
			summary: "Links share a trip read-only.",
			revision: "4f2a9c1",
		};
		const submitted = refusal(
			await call("issue_submit", { ...ask, expected_revision: revisionOf(w) }),
		);
		expect(submitted.code).toBe("workflow.transition_refused");
		expect(submitted.reasons).toMatchObject([
			{ code: "evidence", problem: "no_evidence", id: "AC-1", message: "AC-1 has no evidence" },
			{ code: "evidence", problem: "no_evidence", id: "AC-2", message: "AC-2 has no evidence" },
		]);
		const own = data(
			await call<EvidenceAdd>("issue_evidence", {
				ref: w.ref,
				criteria: ["AC-1", "AC-2"],
				outcome: "passed",
				source: "pnpm vitest run test/share-link.test.ts",
			}),
		);
		expect(own.evidence.provenance).toBe("self_reported");
		expect(
			data(
				await call<IssueSubmit>("issue_submit", {
					...ask,
					expected_revision: revisionOf(w),
					idempotency_key: "s-1",
				}),
			),
		).toMatchObject({ issue: { status: "review" }, claim: null });

		// Done counts observed evidence only, and a verified approval of the plan.
		const ev1 = `${w.ref}-ev1`;
		expect(
			refusal(cli(w, ["issue", "move", w.ref, "--to", "done"]).envelope).reasons,
		).toMatchObject([
			{ code: "plan_approval", problem: "no_approval" },
			{
				code: "observed_evidence",
				problem: "self_reported_only",
				id: "AC-1",
				evidence: ev1,
				message: `AC-1 has only self-reported evidence (${ev1})`,
			},
			{
				code: "observed_evidence",
				problem: "self_reported_only",
				id: "AC-2",
				evidence: ev1,
				message: `AC-2 has only self-reported evidence (${ev1})`,
			},
		]);

		const approved = await inTerminal(w.m, ["issue", "approve", w.ref], w.atlas, "yes\n");
		expect(approved.code, approved.stderr).toBe(0);
		const observed = data(
			cli<EvidenceAdd>(w, [
				"issue",
				"evidence",
				w.ref,
				"--ac",
				"1,2",
				"--passed",
				"--source",
				"dana opened a link signed out, then revoked it",
				"--observed",
			]).envelope,
		);
		expect(observed.evidence.provenance).toBe("observed");
		const pack = data(cli<IssueContext>(w, ["context", w.ref]).envelope);
		expect(pack.markdown).toContain(
			"- Done: done (Done) has what it needs (plan_approval, observed_evidence)\n",
		);
		expect(
			data(cli<IssueEdit>(w, ["issue", "move", w.ref, "--to", "done"]).envelope),
		).toMatchObject({ issue: { status: "done" } });
	});

	it("names a plan changed since its approval and a failed observation", async () => {
		const w = await gated();
		expect((await inTerminal(w.m, ["issue", "approve", w.ref], w.atlas, "yes\n")).code).toBe(0);
		data(
			cli(w, [
				"issue",
				"evidence",
				w.ref,
				"--ac",
				"1",
				"--failed",
				"--source",
				"the link opened the editor",
				"--observed",
			]).envelope,
		);
		const read = await revisionIn(w.m, "issue", w.ref, w.atlas);
		const plan = await w.m.run(
			[
				"issue",
				"note",
				w.ref,
				"--section",
				"plan",
				"--set",
				"--body-file",
				"-",
				"--expected-revision",
				read,
			],
			w.atlas,
			undefined,
			"1. Add a share token.\n2. Render the trip read-only.\n3. Expire it.\n",
		);
		expect(plan.code, plan.stderr).toBe(0);
		const reasons = refusal(
			cli(w, ["issue", "move", w.ref, "--to", "done", "--check"]).envelope,
		).reasons;
		expect(reasons.map((reason) => reason.message)).toStrictEqual([
			`The plan changed since dana approved it (${w.ref}-r1)`,
			`AC-1's evidence ${w.ref}-ev1 is stale: the plan changed`,
			"AC-2 has no evidence",
		]);
		expect(reasons[0]).toMatchObject({
			problem: "plan_changed",
			state: "stale",
			review: `${w.ref}-r1`,
		});
	});

	it("takes an override of a missing plan approval only from a person in a terminal, its review naming every reason", async () => {
		const w = await gated();
		const before = readFileSync(w.file, "utf8");
		const override = [
			"issue",
			"move",
			w.ref,
			"--to",
			"done",
			"--override",
			"--reason",
			"Demoed live",
		];

		// Piped (as a program or agent runs it): review.person_required, with every reason, and nothing written.
		const piped = cli(w, override);
		expect(piped.code).not.toBe(0);
		if (piped.envelope.ok) throw new Error("expected a refusal");
		expect(piped.envelope.error.code).toBe("review.person_required");
		expect(
			(piped.envelope.error.details.reasons as MoveReason[]).map((reason) => reason.message),
		).toStrictEqual(["The plan has no approval", "AC-1 has no evidence", "AC-2 has no evidence"]);
		expect(readFileSync(w.file, "utf8")).toBe(before);
		expect(existsSync(join(w.atlas, ".shipfr", "reviews"))).toBe(false);

		// A person in a terminal: moved, and the override's review lists what it skipped.
		const done = await inTerminal(w.m, override, w.atlas, "");
		expect(done.code, done.stderr).toBe(0);
		expect(readFileSync(w.file, "utf8")).toBe(
			before.replace("status: in_progress\n", "status: done\n"),
		);
		const review = readFileSync(join(w.atlas, ".shipfr", "reviews", `${w.ref}-r1.md`), "utf8");
		expect(review).toContain("decision: override\n");
		expect(review).toContain("via: terminal\n");
		for (const message of [
			"The plan has no approval",
			"AC-1 has no evidence",
			"AC-2 has no evidence",
		]) {
			expect(review).toContain(message);
		}
	});
});
