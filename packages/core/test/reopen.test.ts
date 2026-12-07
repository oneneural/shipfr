import { createHash } from "node:crypto";
import type {
	ClaimHolder,
	EditIssueInput,
	IssueShow,
	Outcome,
	ShipfrError,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import { isReopen } from "../src/reopen.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// SHIP-329.6, ADR 0026 (Reopening, call D): a move out of Done writes a sealed `reopened` review with the move, in the
// same journaled write, and its answer states the consequences: earlier evidence goes stale, approvals of the plan as it
// stands still count, the claim is unchanged, and no record is edited or deleted.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const PLAN = "1. Add a share token.\n2. Render the trip read-only.";
const REV = `sha256:${createHash("sha256").update(PLAN, "utf8").digest("hex")}`;
const BODY = [
	"## Acceptance criteria",
	"",
	"- [x] AC-1 A signed-out visitor opens the link.",
	"- [x] AC-2 The owner revokes the link.",
	"",
	"## Plan",
	"",
	PLAN,
	"",
].join("\n");
const A: ClaimHolder = {
	token: "a".repeat(43),
	actor: "agent-a",
	via: "mcp claude-code",
	agent: "ship-cl",
	session: "019b3fa1-2ce8-7000-8000-0000000000ee",
};

function issue(n: number, status: string): string {
	return issueText(n, { status }).replace(`\nBody of ${n}.\n`, `\n${BODY}`);
}

/** Atlas on `workflow` with ATL-1 Done, its plan approved by dana and both criteria observed by CI, a second later. */
async function atlas(workflow = "software") {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", [`workflow: ${workflow}`]),
	);
	if (workflow.endsWith(".md")) content.workflow(ROOT, workflow, GATED);
	content.issue(ROOT, "ATL-1-one.md", issue(1, "done"));
	content.issue(ROOT, "ATL-2-two.md", issueText(2, { status: "triage" }));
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
	const t = {
		content,
		ports,
		api,
		tick: (ms = 1000) => {
			now += ms;
		},
		text: (name = "ATL-1-one.md"): string =>
			new TextDecoder().decode(content.issueBytes(ROOT, name)),
		reviews: (): string[] => [...(content.reviews.get(ROOT)?.keys() ?? [])].sort(),
		edit: (input: Omit<EditIssueInput, "scope" | "ref">, ref = "ATL-1") =>
			api.editIssue({ scope, ref, ...input }),
		show: async (ref = "ATL-1"): Promise<IssueShow> => value(await api.showIssue({ scope, ref })),
	};
	value(
		await api.reviewPlan({
			scope,
			ref: "ATL-1",
			decision: "approved",
			plan_revision: REV,
			author: { actor: "dana", via: "terminal" },
		}),
	);
	t.tick();
	value(
		await api.addEvidence({
			scope,
			ref: "ATL-1",
			criteria: ["AC-1", "AC-2"],
			outcome: "passed",
			source: "ci: run 812",
			author: { actor: "ci", via: "cli" },
		}),
	);
	t.tick();
	ports.events.changes.length = 0;
	return t;
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

const CONSEQUENCES = [
	"ATL-1-ev1 is now stale (reopened) and no longer counts: Done needs new evidence",
	"ATL-1-r1 still approves the plan while it is unchanged",
	"The issue has no claim, and the reopen takes none",
	"No record was edited or deleted",
];

const WOULD = [
	"ATL-1-ev1 would be stale (reopened) and no longer count: Done would need new evidence",
	"ATL-1-r1 would still approve the plan while it is unchanged",
	"The issue has no claim, and the reopen would take none",
	"No record would be edited or deleted",
];

/** Done needs observed evidence on every criterion; the other states need nothing. */
const GATED = [
	"---",
	"schema_version: 1",
	'name: "Gated"',
	"states:",
	"  - slug: doing",
	'    label: "Doing"',
	"    category: started",
	"    next: any",
	"  - slug: done",
	'    label: "Done"',
	"    category: done",
	"    next: any",
	"    requires: [observed_evidence]",
	"---",
	"",
].join("\n");

describe("what a reopen is (ADR 0026)", () => {
	it("is a move from a done state to one in neither done nor canceled", async () => {
		const { SOFTWARE_WORKFLOW } = await import("@shipfr/contracts");
		expect(isReopen(SOFTWARE_WORKFLOW, "done", "ready")).toBe(true);
		expect(isReopen(SOFTWARE_WORKFLOW, "done", "in_progress")).toBe(true);
		expect(isReopen(SOFTWARE_WORKFLOW, "done", "canceled")).toBe(false);
		expect(isReopen(SOFTWARE_WORKFLOW, "canceled", "triage")).toBe(false);
		expect(isReopen(SOFTWARE_WORKFLOW, "validation", "in_progress")).toBe(false);
		expect(isReopen(SOFTWARE_WORKFLOW, null, "ready")).toBe(false);
		expect(isReopen(SOFTWARE_WORKFLOW, "done", "nowhere")).toBe(false);
	});
});

describe("a reopen's review and consequences (SHIP-329.6)", () => {
	it("writes a sealed reopened review with the move and states what it does", async () => {
		const t = await atlas();
		const moved = value(
			await t.edit({
				status: "ready",
				reopen: { reason: "The revoked link still shows the title." },
				actor: "dana",
			}),
		);
		expect(moved.move).toMatchObject({ from: "done", to: "ready", override: null });
		expect(moved.reopen).toStrictEqual({
			review: "ATL-1-r2",
			reason: "The revoked link still shows the title.",
			evidence: ["ATL-1-ev1"],
			approvals: ["ATL-1-r1"],
			claim: null,
			consequences: CONSEQUENCES,
		});
		expect(t.text()).toContain("\nstatus: ready\n");
		expect(t.reviews()).toStrictEqual(["ATL-1-r1.md", "ATL-1-r2.md"]);
		const text = t.content.reviewText(ROOT, "ATL-1-r2.md");
		expect(text).toBe(
			[
				"---",
				"schema_version: 1",
				`uid: "${text.match(/uid: "(.+)"/)?.[1]}"`,
				'id: "ATL-1-r2"',
				`project_uid: "${ATLAS_UID}"`,
				`issue_uid: "${uid(1)}"`,
				"decision: reopened",
				`plan_revision: "${REV}"`,
				"move:",
				"  from: done",
				"  to: ready",
				'reason: "The revoked link still shows the title."',
				'actor: "dana"',
				"via: cli",
				'created_at: "2026-12-06T10:00:02Z"',
				`seal: "${text.match(/seal: "(.+)"/)?.[1]}"`,
				"---",
				"",
			].join("\n"),
		);
		expect(text).toMatch(/\nseal: "hmac-sha256:[0-9a-f]{64}"\n/);
		// One change, carrying the reopen's review with its own revision, so the watcher counts it as seen.
		expect(t.ports.events.changes).toHaveLength(1);
		expect(t.ports.events.changes[0]).toMatchObject({
			kind: "issue.edited",
			fields: ["status"],
			review: {
				id: "ATL-1-r2",
				file: ".shipfr/reviews/ATL-1-r2.md",
				decision: "reopened",
				revision: expect.stringMatching(/^sha256:/),
			},
		});
		const first = t.ports.events.changes[0];
		expect(first !== undefined && "reviews" in first ? first.reviews : undefined).toBeUndefined();

		// The issue now shows it: the review verified, the plan still approved, the evidence stale (reopened).
		const shown = await t.show();
		expect(shown.reviews?.state).toBe("approved");
		expect(shown.reviews?.reviews.map((r) => [r.id, r.decision, r.standing])).toStrictEqual([
			["ATL-1-r1", "approved", "verified"],
			["ATL-1-r2", "reopened", "verified"],
		]);
		for (const criterion of shown.evidence?.criteria ?? []) {
			expect(criterion.current).toBeNull();
			expect(criterion.stale.map((s) => [s.id, s.reasons])).toStrictEqual([
				["ATL-1-ev1", ["reopened"]],
			]);
		}
		// Nothing was edited or deleted: the approval and the evidence keep their bytes.
		expect(t.content.evidenceText(ROOT, "ATL-1-ev1.md")).toContain('source: "ci: run 812"');
		expect(t.content.reviewText(ROOT, "ATL-1-r1.md")).toContain("decision: approved\n");
	});

	it("takes no reason, and leaves out the key", async () => {
		const t = await atlas();
		const moved = value(await t.edit({ status: "ready", actor: "dana" }));
		expect(moved.reopen?.reason).toBeNull();
		expect(t.content.reviewText(ROOT, "ATL-1-r2.md")).not.toContain("reason:");
	});

	it("names the claim it leaves, and records the holder's agent, session and via", async () => {
		const t = await atlas("simple");
		value(await t.api.claimIssue({ scope, ref: "ATL-1", holder: A }));
		const moved = value(await t.edit({ status: "in_progress", holder: A }));
		expect(moved.reopen?.claim).toMatchObject({ actor: "agent-a", via: "mcp claude-code" });
		expect(moved.reopen?.consequences[2]).toBe("agent-a's claim is unchanged");
		const text = t.content.reviewText(ROOT, "ATL-1-r2.md");
		expect(text).toContain('actor: "agent-a"\nagent: "ship-cl"\nvia: "mcp claude-code"\n');
		expect(text).toContain(`session: "${A.session}"\n`);
		expect((await t.show()).claim).toMatchObject({ actor: "agent-a" });
	});

	it("says there is nothing to keep or make stale, for an issue with no approval or evidence", async () => {
		const t = await atlas("simple");
		t.content.issue(ROOT, "ATL-3-three.md", issueText(3, { status: "done" }));
		const moved = value(await t.edit({ status: "todo", actor: "dana" }, "ATL-3"));
		expect(moved.reopen).toMatchObject({ evidence: [], approvals: [] });
		expect(moved.reopen?.consequences.slice(0, 2)).toStrictEqual([
			"There is no evidence to make stale: Done needs evidence recorded from now on",
			"The plan has no approval to keep",
		]);
	});

	it("is no reopen out of Done to Canceled, nor a move from any other state", async () => {
		const t = await atlas("simple");
		const canceled = value(await t.edit({ status: "canceled", actor: "dana" }));
		expect(canceled.reopen).toBeUndefined();
		expect(t.reviews()).toStrictEqual(["ATL-1-r1.md"]);
		const back = value(await t.edit({ status: "todo", actor: "dana" }));
		expect(back.reopen).toBeUndefined();
		expect(t.reviews()).toStrictEqual(["ATL-1-r1.md"]);
	});

	it("refuses a reason for a move that isn't a reopen, and a reopen without a status", async () => {
		const t = await atlas();
		expect(
			error(
				await t.edit({ status: "specification", reopen: { reason: "x" }, actor: "dana" }, "ATL-2"),
			),
		).toMatchObject({ code: "invalid_input", details: { field: "reopen.reason" } });
		expect(error(await t.edit({ title: "Renamed", reopen: { reason: "x" } }))).toMatchObject({
			code: "invalid_input",
			details: { field: "reopen" },
		});
		expect(t.reviews()).toStrictEqual(["ATL-1-r1.md"]);
	});

	it("checks and dry-runs a reopen with its consequences, writing nothing", async () => {
		const t = await atlas();
		const before = t.text();
		const checked = value(await t.edit({ status: "ready", check: true, actor: "dana" }));
		expect(checked.reopen).toMatchObject({ review: null, evidence: ["ATL-1-ev1"] });
		// A check and a dry run write nothing, so they say what the reopen would do.
		expect(checked.reopen?.consequences).toStrictEqual(WOULD);
		const dry = value(await t.edit({ status: "ready", dry_run: true, actor: "dana" }));
		expect(dry.reopen).toMatchObject({ review: "ATL-1-r2", consequences: WOULD });
		expect(t.text()).toBe(before);
		expect(t.reviews()).toStrictEqual(["ATL-1-r1.md"]);
	});

	it("writes the override's review and then the reopen's when a person overrides a move out of Done", async () => {
		const t = await atlas();
		const moved = value(
			await t.edit({
				status: "in_progress",
				override: { reason: "Back to work on it.", via: "terminal" },
				actor: "dana",
			}),
		);
		expect(moved.move?.override).toMatchObject({ review: "ATL-1-r2" });
		expect(moved.reopen).toMatchObject({ review: "ATL-1-r3", reason: "Back to work on it." });
		expect(t.reviews()).toStrictEqual(["ATL-1-r1.md", "ATL-1-r2.md", "ATL-1-r3.md"]);
		expect(t.content.reviewText(ROOT, "ATL-1-r2.md")).toContain("decision: override\n");
		const reopened = t.content.reviewText(ROOT, "ATL-1-r3.md");
		expect(reopened).toContain("decision: reopened\n");
		expect(reopened).toContain("via: terminal\n");
		expect(reopened).not.toContain("refused:");
		const found = t.ports.events.changes[0];
		const change = found !== undefined && found.kind !== "document.changed" ? found : undefined;
		expect(change?.review).toMatchObject({ id: "ATL-1-r3", decision: "reopened" });
		expect(change?.reviews?.map((r) => [r.id, r.decision])).toStrictEqual([
			["ATL-1-r2", "override"],
			["ATL-1-r3", "reopened"],
		]);
	});
});

describe("a killed reopen write leaves all or none (SHIP-329.6)", () => {
	it("rolls back: the issue never moved, so the reviews ShipFR placed are taken back", async () => {
		const t = await atlas();
		const before = t.text();
		const stopped = new PortFailure({ code: "store.locked", message: "stopped here" });
		t.content.duringOverrideWrite = () => {
			t.ports.runtime.endFailure = stopped;
			throw stopped;
		};
		expect(
			(
				await t.edit({
					status: "in_progress",
					override: { reason: "Back to work on it.", via: "terminal" },
					actor: "dana",
				})
			).ok,
		).toBe(false);
		t.ports.runtime.endFailure = undefined;
		t.content.duringOverrideWrite = undefined;
		value(await t.edit({ title: "Another", actor: "dana" }, "ATL-2"));
		expect(t.text()).toBe(before);
		expect(t.reviews()).toStrictEqual(["ATL-1-r1.md"]);
		expect([...t.content.temps.keys()]).toStrictEqual([]);
	});

	it("rolls forward: the issue moved, so both reviews stay", async () => {
		const t = await atlas();
		t.ports.runtime.endFailure = new PortFailure({ code: "store.locked", message: "stopped" });
		expect(
			(
				await t.edit({
					status: "in_progress",
					override: { reason: "Back to work on it.", via: "terminal" },
					actor: "dana",
				})
			).ok,
		).toBe(false);
		t.ports.runtime.endFailure = undefined;
		value(await t.edit({ title: "Another", actor: "dana" }, "ATL-2"));
		expect(t.text()).toContain("\nstatus: in_progress\n");
		expect(t.reviews()).toStrictEqual(["ATL-1-r1.md", "ATL-1-r2.md", "ATL-1-r3.md"]);
		expect(t.content.settled).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ file: "ATL-1-r2.md", direction: "forward" }),
				expect.objectContaining({ file: "ATL-1-r3.md", direction: "forward" }),
			]),
		);
	});
});

describe("a reopen and the evidence gates (SHIP-329.6, AC-2)", () => {
	it("leaves earlier evidence no longer satisfying Done's evidence gate, until new evidence is recorded", async () => {
		const t = await atlas("gated.md");
		value(await t.edit({ status: "doing", actor: "dana" }));
		const refused = error(await t.edit({ status: "done", actor: "dana" }));
		expect(refused.code).toBe("workflow.transition_refused");
		expect(
			((refused.details?.reasons ?? []) as { code: string; message: string }[]).map(
				(r) => r.message,
			),
		).toStrictEqual([
			"AC-1's evidence ATL-1-ev1 is stale: the issue was reopened",
			"AC-2's evidence ATL-1-ev1 is stale: the issue was reopened",
		]);
		t.tick();
		value(
			await t.api.addEvidence({
				scope,
				ref: "ATL-1",
				criteria: ["AC-1", "AC-2"],
				outcome: "passed",
				source: "ci: run 813",
				author: { actor: "ci", via: "cli" },
			}),
		);
		expect(value(await t.edit({ status: "done", actor: "dana" })).issue.status).toBe("done");
	});
});

describe("a reopen's answer agrees with staleness to the second (SHIP-329.6)", () => {
	it("lists an invalid evidence file neither as stale nor as still counting", async () => {
		const t = await atlas();
		// ATL-1-ev1 copied as ATL-1-ev3 without its created_at: invalid, so it counts for nothing either way.
		const records = t.content.evidence.get(ROOT);
		const ev1 = records?.get("ATL-1-ev1.md");
		if (!(ev1 instanceof Uint8Array)) throw new Error("ATL-1-ev1 isn't stored as bytes");
		records?.set(
			"ATL-1-ev3.md",
			new TextEncoder().encode(
				new TextDecoder()
					.decode(ev1)
					.replace('id: "ATL-1-ev1"', 'id: "ATL-1-ev3"')
					.replace(/^uid: .*\n/m, `uid: "${uid(903)}"\n`)
					.replace(/^created_at: .*\n/m, ""),
			),
		);
		const moved = value(await t.edit({ status: "ready", actor: "dana" }));
		expect(moved.reopen?.evidence).toStrictEqual(["ATL-1-ev1"]);
		expect(moved.reopen?.consequences.join("\n")).not.toContain("ATL-1-ev3");
	});

	it("names as stale only evidence recorded before the reopen's second, as the issue then shows", async () => {
		const t = await atlas();
		// Recorded in the same second the reopen is about to be stamped with.
		value(
			await t.api.addEvidence({
				scope,
				ref: "ATL-1",
				criteria: ["AC-1"],
				outcome: "passed",
				source: "ci: run 813",
				author: { actor: "ci", via: "cli" },
			}),
		);
		const moved = value(await t.edit({ status: "ready", actor: "dana" }));
		expect(moved.reopen?.evidence).toStrictEqual(["ATL-1-ev1"]);
		expect(moved.reopen?.consequences).toContain(
			"ATL-1-ev2 was recorded in the reopen's second or later, so it still counts",
		);
		const shown = await t.show();
		expect(
			shown.evidence?.criteria.map((c) => [c.id, c.current?.id ?? null, c.stale.map((e) => e.id)]),
		).toStrictEqual([
			["AC-1", "ATL-1-ev2", ["ATL-1-ev1"]],
			["AC-2", null, ["ATL-1-ev1"]],
		]);
	});
});

describe("a reopen sent again, and one nobody can be named for (SHIP-329.6)", () => {
	it("answers a move sent again with its reason, once it landed, as unchanged", async () => {
		const t = await atlas();
		const input = { status: "ready", reopen: { reason: "It broke again." }, actor: "dana" };
		expect(value(await t.edit(input)).reopen?.review).toBe("ATL-1-r2");
		const again = value(await t.edit(input));
		expect(again.change).toBe("unchanged");
		expect(again.reopen).toBeUndefined();
		expect(t.reviews()).toStrictEqual(["ATL-1-r1.md", "ATL-1-r2.md"]);
	});

	it("refuses a browser's reopen when the service can't name its user, naming the terminal's command", async () => {
		const t = await atlas();
		const before = t.text();
		expect(error(await t.edit({ status: "ready", reopen: { via: "web" } }))).toMatchObject({
			code: "invalid_input",
			message:
				"This service can't tell which user it runs as, so it can't record who reopened ATL-1. Nothing was written.",
			hint: "Run `shipfr issue move ATL-1 --to ready` in a terminal instead.",
			details: { field: "actor" },
		});
		// A move that isn't a reopen needs no name, as before: triage to specification is written, with no review.
		const moved = value(await t.edit({ status: "specification", reopen: { via: "web" } }, "ATL-2"));
		expect(moved.reopen).toBeUndefined();
		expect(moved.changes).toStrictEqual([
			{ field: "status", previous: "triage", value: "specification" },
		]);
		expect(t.text("ATL-2-two.md")).toContain("status: specification\n");
		expect(t.text()).toBe(before);
		expect(t.reviews()).toStrictEqual(["ATL-1-r1.md"]);
	});
});
