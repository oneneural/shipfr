import { createHash } from "node:crypto";
import type {
	ClaimHolder,
	EditIssueInput,
	MoveReason,
	Outcome,
	ShipfrError,
} from "@shipfr/contracts";
import { reviewSealMessage } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	readFor,
	uid,
} from "./memory-ports.ts";

// SHIP-329.4, ADR 0026 (Gates): a workflow's `requires` takes `plan_approval`, `evidence` and `observed_evidence`.
// Each refusal reason names the criterion, review or evidence and why, from every way to move, and nothing is written.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const PLAN = "1. Add a share token.\n2. Render the trip read-only.";
const sha = (text: string): string =>
	`sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
const REV = sha(PLAN);
const AC1 = "A signed-out visitor opens the link";
const AC2 = "The owner revokes the link";
const PERSON = { actor: "dana", via: "terminal" } as const;
const AGENT: ClaimHolder = {
	token: "a".repeat(43),
	actor: "ship-cl",
	via: "mcp claude-code",
	agent: "ship-cl",
	session: "019b3fa1-2ce8-7000-8000-000000000a01",
};

/** Review asks for evidence on every criterion; Done for an approved plan and observed evidence. */
const GATED = [
	"---",
	"schema_version: 1",
	'name: "Gated"',
	"states:",
	"  - slug: todo",
	'    label: "To Do"',
	"    category: unstarted",
	"    next: any",
	"  - slug: doing",
	'    label: "Doing"',
	"    category: started",
	"    next: any",
	"  - slug: review",
	'    label: "Review"',
	"    category: review",
	"    next: any",
	"    requires: [evidence]",
	"  - slug: done",
	'    label: "Done"',
	"    category: done",
	"    next: any",
	"    requires: [plan_approval, observed_evidence]",
	"---",
	"",
].join("\n");

function body(
	options: { plan?: string | null; criteria?: readonly string[]; extra?: string } = {},
): string {
	const plan = options.plan === undefined ? PLAN : options.plan;
	const criteria = options.criteria ?? [`- [x] AC-1 ${AC1}`, `- [ ] AC-2 ${AC2}`];
	return [
		...(plan === null ? [] : ["## Plan", "", plan, ""]),
		...(criteria.length === 0 ? [] : ["## Acceptance criteria", "", ...criteria, ""]),
		...(options.extra === undefined ? [] : [options.extra]),
	].join("\n");
}

const withBody = (text: string, status = "doing"): string =>
	issueText(1, { status }).replace("Body of 1.\n", text);

function atlas(text = body(), status = "doing") {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", ["workflow: gated.md"]),
	);
	content.workflow(ROOT, "gated.md", GATED);
	content.issue(ROOT, "ATL-1-one.md", withBody(text, status));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	let n = 0;
	let now = Date.parse("2026-12-06T10:00:00Z");
	const api = createShipfr({
		...ports,
		clock: { now: () => new Date(now) },
		ids: {
			uuid: () => {
				n += 1;
				return `019b3fa1-2ce8-7000-8000-0000000c${String(n).padStart(4, "0")}`;
			},
		},
	});
	const decoder = new TextDecoder();
	return {
		api,
		content,
		seals: ports.seals,
		tick: (ms = 1000) => {
			now += ms;
		},
		text: (): string => decoder.decode(content.issueBytes(ROOT, "ATL-1-one.md")),
		put: (text: string, at = status) => content.issue(ROOT, "ATL-1-one.md", withBody(text, at)),
		// A whole body replaces only the text read (ADR 0035): the issue's revision as it is now, unless given.
		edit: async (input: Omit<EditIssueInput, "scope" | "ref">) =>
			api.editIssue({
				scope,
				ref: "ATL-1",
				...(await readFor(api, scope, "ATL-1", input)),
				...input,
			}),
		approve: (decision: "approved" | "changes_requested" = "approved", revision = REV) =>
			api.reviewPlan({
				scope,
				ref: "ATL-1",
				decision,
				plan_revision: revision,
				...(decision === "changes_requested" ? { reason: "Say how long it lasts." } : {}),
				author: PERSON,
			}),
	};
}

/** An evidence file as a tool wrote it: observed unless said otherwise, on AC-1 of the plan above. */
function evidenceText(n: number, changes: Record<string, unknown> = {}): string {
	const data: Record<string, unknown> = {
		schema_version: 1,
		uid: uid(800 + n),
		id: `ATL-1-ev${n}`,
		project_uid: ATLAS_UID,
		issue_uid: uid(1),
		criteria: [{ id: "AC-1", text_sha256: sha(AC1) }],
		plan_revision: REV,
		outcome: "passed",
		provenance: "observed",
		source: "ci: run 812",
		actor: "ci",
		via: "cli",
		created_at: `2026-12-06T09:0${n}:00Z`,
		...changes,
	};
	const lines = Object.entries(data).map(([name, value]) => `${name}: ${JSON.stringify(value)}`);
	return `---\n${lines.join("\n")}\n---\n\nRun 812.\n`;
}

/** A review file written by hand: no seal, so it never counts. */
function handReview(n: number, revision = REV): string {
	return [
		"---",
		"schema_version: 1",
		`uid: "${uid(700 + n)}"`,
		`id: "ATL-1-r${n}"`,
		`project_uid: "${ATLAS_UID}"`,
		`issue_uid: "${uid(1)}"`,
		"decision: approved",
		`plan_revision: "${revision}"`,
		'actor: "lee"',
		"via: web",
		'created_at: "2026-12-06T09:30:00Z"',
		"---",
		"",
		`${PLAN}\n`,
	].join("\n");
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

const warningCodes = <T>(outcome: Outcome<T>): string[] =>
	outcome.ok ? outcome.warnings.map((warning) => warning.code) : [];
const reasonsOf = (e: ShipfrError): MoveReason[] => e.details?.reasons as MoveReason[];
const messages = (e: ShipfrError): string[] => reasonsOf(e).map((reason) => reason.message);
const of = (e: ShipfrError, code: string): MoveReason[] =>
	reasonsOf(e).filter((reason) => reason.code === code);

describe("plan_approval (SHIP-329.4)", () => {
	it("is refused with no plan, and with a plan nobody approved, naming the plan's state", async () => {
		const bare = atlas(body({ plan: null }));
		const none = error(await bare.edit({ status: "done" }));
		expect(of(none, "plan_approval")).toStrictEqual([
			{
				code: "plan_approval",
				message: "ATL-1 has no plan",
				problem: "no_plan",
				state: "no_plan",
				review: null,
				unverified: null,
			},
		]);
		const t = atlas();
		expect(of(error(await t.edit({ status: "done" })), "plan_approval")).toStrictEqual([
			{
				code: "plan_approval",
				message: "The plan has no approval",
				problem: "no_approval",
				state: "unreviewed",
				review: null,
				unverified: null,
			},
		]);
	});

	it("holds with a verified approval of the plan as it is, and names the approval once the plan changes", async () => {
		const t = atlas();
		value(await t.approve());
		expect(of(error(await t.edit({ status: "done" })), "plan_approval")).toStrictEqual([]);
		t.put(body({ plan: `${PLAN}\n3. Expire it.` }));
		expect(of(error(await t.edit({ status: "done" })), "plan_approval")).toStrictEqual([
			{
				code: "plan_approval",
				message: "The plan changed since dana approved it (ATL-1-r1)",
				problem: "plan_changed",
				state: "stale",
				review: "ATL-1-r1",
				unverified: null,
			},
		]);
	});

	it("names a change request on the plan as it is", async () => {
		const t = atlas();
		value(await t.approve());
		t.tick();
		value(await t.approve("changes_requested"));
		expect(of(error(await t.edit({ status: "done" })), "plan_approval")).toStrictEqual([
			{
				code: "plan_approval",
				message: "dana requested changes to the plan (ATL-1-r2)",
				problem: "changes_requested",
				state: "changes_requested",
				review: "ATL-1-r2",
				unverified: null,
			},
		]);
	});

	it("never counts a review written by hand, and says why it doesn't", async () => {
		const t = atlas();
		t.content.review(ROOT, "ATL-1-r1.md", handReview(1));
		expect(of(error(await t.edit({ status: "done" })), "plan_approval")).toStrictEqual([
			{
				code: "plan_approval",
				message: "The plan has no approval",
				problem: "no_approval",
				state: "unreviewed",
				review: null,
				unverified: null,
			},
			{
				code: "plan_approval",
				message: "ATL-1-r1 is unverified, so it doesn't count",
				problem: "unverified",
				state: "unreviewed",
				review: "ATL-1-r1",
				unverified: "no_seal",
			},
		]);
	});
});

describe("evidence and observed_evidence (SHIP-329.4)", () => {
	it("needs passing evidence on every acceptance criterion, naming each that has none or failed", async () => {
		const t = atlas();
		const before = t.text();
		const none = error(await t.edit({ status: "review" }));
		expect(reasonsOf(none)).toStrictEqual([
			{
				code: "evidence",
				message: "AC-1 has no evidence",
				problem: "no_evidence",
				id: "AC-1",
				text: AC1,
				evidence: null,
				stale: [],
			},
			{
				code: "evidence",
				message: "AC-2 has no evidence",
				problem: "no_evidence",
				id: "AC-2",
				text: AC2,
				evidence: null,
				stale: [],
			},
		]);
		expect(t.text()).toBe(before);
		t.content.evidenceFile(ROOT, "ATL-1-ev1.md", evidenceText(1));
		t.content.evidenceFile(
			ROOT,
			"ATL-1-ev2.md",
			evidenceText(2, { criteria: [{ id: "AC-2", text_sha256: sha(AC2) }], outcome: "failed" }),
		);
		expect(reasonsOf(error(await t.edit({ status: "review" })))).toStrictEqual([
			{
				code: "evidence",
				message: "AC-2's evidence ATL-1-ev2 failed",
				problem: "failed",
				id: "AC-2",
				text: AC2,
				evidence: "ATL-1-ev2",
				stale: [],
			},
		]);
		// A newer pass stands for AC-2, and the move goes through.
		t.content.evidenceFile(
			ROOT,
			"ATL-1-ev3.md",
			evidenceText(3, { criteria: [{ id: "AC-2", text_sha256: sha(AC2) }] }),
		);
		expect(value(await t.edit({ status: "review" })).issue.status).toBe("review");
	});

	it("names stale evidence and why, when the plan or the criterion changed since", async () => {
		const t = atlas(
			body({ plan: `${PLAN}\n3. Expire it.`, criteria: [`- [ ] AC-1 ${AC1} today`] }),
		);
		t.content.evidenceFile(ROOT, "ATL-1-ev1.md", evidenceText(1));
		expect(reasonsOf(error(await t.edit({ status: "review" })))).toStrictEqual([
			{
				code: "evidence",
				message: "AC-1's evidence ATL-1-ev1 is stale: the plan changed and the criterion changed",
				problem: "stale",
				id: "AC-1",
				text: `${AC1} today`,
				evidence: "ATL-1-ev1",
				stale: ["plan_changed", "criterion_changed"],
			},
		]);
	});

	it("leaves out removed criteria and the Definition of Done, names an item without an ID, and passes with no criteria", async () => {
		const t = atlas(
			body({
				criteria: [`- [ ] AC-1 ${AC1}`, `- [ ] AC-2 ~~${AC2}~~`, "- [ ] Ask Dana"],
				extra: "## Definition of Done\n\n- [x] DOD-1 Tests cover the change\n",
			}),
		);
		t.content.evidenceFile(ROOT, "ATL-1-ev1.md", evidenceText(1));
		expect(reasonsOf(error(await t.edit({ status: "review" })))).toStrictEqual([
			{
				code: "evidence",
				message: '"Ask Dana" has no ID such as AC-1, so it can\'t have evidence',
				problem: "no_id",
				id: null,
				text: "Ask Dana",
				evidence: null,
				stale: [],
			},
		]);
		const plain = atlas(body({ criteria: [] }));
		expect(value(await plain.edit({ status: "review" })).issue.status).toBe("review");
	});

	it("counts only observed records for observed_evidence, and says when there is only self-reported evidence", async () => {
		const t = atlas(body({ criteria: [`- [x] AC-1 ${AC1}`] }));
		value(await t.approve());
		t.content.evidenceFile(
			ROOT,
			"ATL-1-ev1.md",
			evidenceText(1, { provenance: "self_reported", actor: "ship-cl", agent: "ship-cl" }),
		);
		// `evidence` takes it: Review lets the issue in.
		expect(value(await t.edit({ status: "review" })).issue.status).toBe("review");
		expect(reasonsOf(error(await t.edit({ status: "done" })))).toStrictEqual([
			{
				code: "observed_evidence",
				message: "AC-1 has only self-reported evidence (ATL-1-ev1)",
				problem: "self_reported_only",
				id: "AC-1",
				text: AC1,
				evidence: "ATL-1-ev1",
				stale: [],
			},
		]);
		t.content.evidenceFile(ROOT, "ATL-1-ev2.md", evidenceText(2));
		expect(value(await t.edit({ status: "done" })).issue.status).toBe("done");
	});
});

describe("every way to move gives the same reasons (SHIP-329.4)", () => {
	it("issue move, --check, issue edit --status with a new body, issue submit and issue create, nothing written", async () => {
		const t = atlas();
		const before = t.text();
		const moved = error(await t.edit({ status: "done" }));
		expect(messages(moved)).toStrictEqual([
			"The plan has no approval",
			"AC-1 has no evidence",
			"AC-2 has no evidence",
		]);
		expect(moved.message).toBe(
			"ATL-1 can't move from Doing to Done: The plan has no approval; AC-1 has no evidence; AC-2 has no evidence. Nothing was written.",
		);
		const checked = error(await t.edit({ status: "done", check: true }));
		expect(reasonsOf(checked)).toStrictEqual(reasonsOf(moved));
		expect(t.text()).toBe(before);
		// Judged on the issue as the write would leave it: a body without the plan has no plan.
		const edited = error(
			await t.edit({ status: "done", body: body({ plan: null, criteria: [`- [ ] AC-1 ${AC1}`] }) }),
		);
		expect(messages(edited)).toStrictEqual(["ATL-1 has no plan", "AC-1 has no evidence"]);
		expect(t.text()).toBe(before);

		// issue submit into a review state that asks for evidence.
		value(await t.api.claimIssue({ scope, ref: "ATL-1", holder: AGENT }));
		const submitted = error(
			await t.api.submitIssue({ scope, ref: "ATL-1", holder: AGENT, summary: "Done." }),
		);
		expect(submitted.code).toBe("workflow.transition_refused");
		expect(messages(submitted)).toStrictEqual(["AC-1 has no evidence", "AC-2 has no evidence"]);
		expect(t.text()).toBe(before);

		// A new issue straight into Done: no plan, no evidence.
		const created = error(
			await t.api.createIssue({
				scope,
				title: "Straight to done",
				status: "done",
				acceptance_criteria: ["It ships"],
			}),
		);
		expect(messages(created)).toStrictEqual(["A new issue has no plan", "AC-1 has no evidence"]);
	});

	it("an override skips the gates, a missing approval's only from a person's terminal", async () => {
		const t = atlas();
		const reason = "Shipped by hand.";
		const piped = await t.edit({ status: "done", override: { reason }, actor: "dana" });
		expect(piped.ok ? piped : piped.error.code).toBe("review.person_required");
		const moved = value(
			await t.edit({ status: "done", override: { reason, via: "terminal" }, actor: "dana" }),
		);
		expect(moved.issue.status).toBe("done");
		expect(moved.move?.override?.refused.map((skipped) => skipped.message)).toStrictEqual([
			"The plan has no approval",
			"AC-1 has no evidence",
			"AC-2 has no evidence",
		]);
	});
});

describe("the context pack's completion policy (SHIP-329.4)", () => {
	it("says what Done still needs, and that it has what it needs once it does", async () => {
		const t = atlas(body({ criteria: [`- [x] AC-1 ${AC1}`] }));
		const pack = async () =>
			value(await t.api.issueContext({ scope, ref: "ATL-1", format: "json" })).sections;
		const first = await pack();
		expect(first?.completion?.done).toStrictEqual({
			to: "done",
			label: "Done",
			requires: ["plan_approval", "observed_evidence"],
			allowed: false,
			reasons: [
				expect.objectContaining({ code: "plan_approval", message: "The plan has no approval" }),
				expect.objectContaining({ code: "observed_evidence", message: "AC-1 has no evidence" }),
			],
		});
		const markdown = value(await t.api.issueContext({ scope, ref: "ATL-1" }));
		expect(markdown.markdown).toContain(
			"- Done: done (Done) still needs: the plan has no approval; AC-1 has no evidence\n",
		);
		value(await t.approve());
		t.content.evidenceFile(ROOT, "ATL-1-ev1.md", evidenceText(1));
		expect((await pack())?.completion?.done?.allowed).toBe(true);
		expect(value(await t.api.issueContext({ scope, ref: "ATL-1" })).markdown).toContain(
			"- Done: done (Done) has what it needs (plan_approval, observed_evidence)\n",
		);
	});
});

describe("the gates when the review or evidence folder can't be read (SHIP-329.4)", () => {
	it("refuses a gated move, its check and a submit as io.failure naming the folder, and writes nothing", async () => {
		const t = atlas();
		const before = t.text();
		t.content.unlistableReviews.set(ROOT, "permission denied");
		for (const moved of [
			await t.edit({ status: "done" }),
			await t.edit({ status: "done", check: true }),
		]) {
			expect(error(moved)).toMatchObject({
				code: "io.failure",
				details: { folder: ".shipfr/reviews" },
			});
		}
		expect(t.text()).toBe(before);
		// A move into a state with no completion gate reads neither folder.
		expect(value(await t.edit({ status: "todo" })).issue.status).toBe("todo");
		t.put(body());

		t.content.unlistableReviews.delete(ROOT);
		t.content.unlistableEvidence.set(ROOT, "permission denied");
		value(await t.api.claimIssue({ scope, ref: "ATL-1", holder: AGENT }));
		const claimed = t.text();
		const submitted = error(
			await t.api.submitIssue({ scope, ref: "ATL-1", holder: AGENT, summary: "Done." }),
		);
		expect(submitted).toMatchObject({
			code: "io.failure",
			details: { folder: ".shipfr/evidence" },
		});
		expect(t.text()).toBe(claimed);
	});

	it("leaves the pack's plan and evidence gates unjudged, under the folder's own warning, never stated as fact", async () => {
		const t = atlas(body({ criteria: [`- [x] AC-1 ${AC1}`] }));
		const json = async () =>
			value(await t.api.issueContext({ scope, ref: "ATL-1", format: "json" }));
		t.content.unlistableEvidence.set(ROOT, "permission denied");
		const evidenceGone = await json();
		expect(evidenceGone.sections?.completion?.done).toStrictEqual({
			to: "done",
			label: "Done",
			requires: ["plan_approval", "observed_evidence"],
			allowed: false,
			reasons: [],
			unjudged: ["plan_approval", "observed_evidence"],
		});
		const codes = warningCodes(await t.api.issueContext({ scope, ref: "ATL-1", format: "json" }));
		expect(codes.filter((code) => code === "evidence.unreadable")).toHaveLength(1);
		expect(codes).not.toContain("reviews.unreadable");
		const markdown = value(await t.api.issueContext({ scope, ref: "ATL-1" })).markdown;
		expect(markdown).toContain(
			"- Done: done (Done) still needs: plan_approval and observed_evidence can't be judged now: the issue's review or evidence files can't be read\n",
		);
		expect(markdown).not.toContain("has no approval");
		// The Review move needs evidence: unknown in the table, and not allowed.
		const review = evidenceGone.sections?.completion?.moves.find((move) => move.to === "review");
		expect(review).toMatchObject({ allowed: false, reasons: [], unjudged: ["evidence"] });
		expect(markdown).toContain("| review | review | evidence | refused: evidence unknown |");

		t.content.unlistableEvidence.delete(ROOT);
		t.content.unlistableReviews.set(ROOT, "permission denied");
		const reviewsGone = await t.api.issueContext({ scope, ref: "ATL-1", format: "json" });
		expect(warningCodes(reviewsGone)).toContain("reviews.unreadable");
		expect(warningCodes(reviewsGone)).not.toContain("evidence.unreadable");
		// A move into a state with no completion gate is judged as always.
		const todo = value(reviewsGone).sections?.completion?.moves.find((move) => move.to === "todo");
		expect(todo).toStrictEqual(expect.objectContaining({ allowed: true, reasons: [] }));
		expect(todo).not.toHaveProperty("unjudged");
	});
});

describe("a review with errors through the gate (SHIP-329.4)", () => {
	it("names a review of the plan that has errors, which never counts", async () => {
		const t = atlas();
		// An approval of the plan as it is that breaks a rule: its time isn't one.
		t.content.review(
			ROOT,
			"ATL-1-r1.md",
			handReview(1).replace('created_at: "2026-12-06T09:30:00Z"', 'created_at: "yesterday"'),
		);
		const refused = error(await t.edit({ status: "done" }));
		expect(of(refused, "plan_approval")).toStrictEqual([
			expect.objectContaining({ problem: "no_approval", message: "The plan has no approval" }),
			expect.objectContaining({
				problem: "invalid",
				review: "ATL-1-r1",
				message: "ATL-1-r1 has errors, so it doesn't count",
			}),
		]);
	});
});

describe("the pack's reasons mid-sentence (SHIP-329.4)", () => {
	it("keeps a person's capitalised name as written, and lowers only ShipFR's own first words", async () => {
		const t = atlas(body({ criteria: [`- [x] AC-1 ${AC1}`] }));
		value(
			await t.api.reviewPlan({
				scope,
				ref: "ATL-1",
				decision: "changes_requested",
				plan_revision: REV,
				reason: "Say how long it lasts.",
				author: { actor: "Dana", via: "terminal" },
			}),
		);
		const markdown = value(await t.api.issueContext({ scope, ref: "ATL-1" })).markdown;
		expect(markdown).toContain(
			"- Done: done (Done) still needs: Dana requested changes to the plan (ATL-1-r1); AC-1 has no evidence\n",
		);
	});
});

describe("evidence made stale by a reopen, through the gate (SHIP-329.4)", () => {
	it("names evidence recorded before a verified reopen as stale, and an unsealed reopen changes nothing", async () => {
		const t = atlas(body({ criteria: [`- [x] AC-1 ${AC1}`] }));
		value(await t.approve());
		t.content.evidenceFile(ROOT, "ATL-1-ev1.md", evidenceText(1));
		const data = {
			schema_version: 1,
			uid: uid(702),
			id: "ATL-1-r2",
			project_uid: ATLAS_UID,
			issue_uid: uid(1),
			decision: "reopened",
			plan_revision: REV,
			move: { from: "done", to: "doing" },
			actor: "dana",
			via: "terminal",
			created_at: "2026-12-06T09:30:00Z",
		};
		const lines = (seal: string | null) =>
			[
				"---",
				...Object.entries(data).map(([k, v]) => `${k}: ${JSON.stringify(v)}`),
				...(seal === null ? [] : [`seal: "${seal}"`]),
				"---",
				"",
			].join("\n");
		// Without its seal, the reopen never counts: Done has what it needs.
		t.content.review(ROOT, "ATL-1-r2.md", lines(null));
		expect(value(await t.edit({ status: "done", check: true })).move?.check).toBe(true);
		// Sealed, it makes the evidence before it stale.
		const seal = await t.seals.seal(reviewSealMessage(data, ""));
		t.content.review(ROOT, "ATL-1-r2.md", lines(seal));
		const refused = error(await t.edit({ status: "done" }));
		expect(of(refused, "observed_evidence")).toStrictEqual([
			expect.objectContaining({
				problem: "stale",
				evidence: "ATL-1-ev1",
				stale: ["reopened"],
				message: "AC-1's evidence ATL-1-ev1 is stale: the issue was reopened",
			}),
		]);
	});
});
