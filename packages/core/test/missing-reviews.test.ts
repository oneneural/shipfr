import type { Outcome, PlanDecision, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr, type DecisionRecord, PortFailure } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

// SHIP-710, ADR 0026's amendment: the runtime store records each decision given here, and the record can only hold a gate
// or take evidence away. It never approves.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const A = "1. Drop the old table.";
const B = "1. Keep the old table.";
const WORKFLOW = [
	"---",
	"schema_version: 1",
	"name: Delivery",
	"states:",
	"  - {slug: todo, label: To Do, category: unstarted, next: any}",
	"  - {slug: doing, label: Doing, category: started, next: any, requires: [plan_approval]}",
	"  - {slug: done, label: Done, category: done, next: any, requires: [evidence]}",
	"---",
	"",
].join("\n");

const text = (n: number, plan = A): string =>
	issueText(n).replace(
		`Body of ${n}.\n`,
		`## Plan\n\n${plan}\n\n## Acceptance criteria\n\n- [ ] AC-1 It opens\n`,
	);

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error("expected a failure");
	return outcome.error;
}

function atlas({ git = false } = {}) {
	const content = new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas", ["workflow: delivery.md"]))
		.issue(ROOT, "ATL-1-one.md", text(1))
		.workflow(ROOT, "delivery.md", WORKFLOW);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	if (git) ports.git.add(ROOT, `${ROOT}/.git`, "main");
	let n = 0;
	let late = 0;
	const api = createShipfr({
		...ports,
		clock: { now: () => new Date(ports.clock.now().getTime() + late) },
		ids: {
			uuid: () => {
				n += 1;
				return `019b3fa1-2ce8-7000-8000-0000000c${String(n).padStart(4, "0")}`;
			},
		},
	});
	const show = async () => value(await api.showIssue({ scope, ref: "ATL-1" }));
	return {
		api,
		content,
		ports,
		show,
		/** Two seconds on: evidence of a reopen's own second still stands. */
		later: () => {
			late += 2000;
		},
		plan: (body: string) => content.issue(ROOT, "ATL-1-one.md", text(1, body)),
		decide: async (decision: PlanDecision) => {
			const revision = (await show()).issue.plan?.revision ?? "";
			return value(
				await api.reviewPlan({
					scope,
					ref: "ATL-1",
					decision,
					plan_revision: revision,
					...(decision === "approved" ? {} : { reason: "Not this" }),
					author: { actor: "dana", via: "terminal" },
				}),
			).review.id;
		},
		lose: (id: string) => {
			expect(content.reviews.get(ROOT)?.delete(`${id}.md`)).toBe(true);
		},
		state: async () => {
			const { reviews } = await show();
			return [reviews?.state, (reviews?.missing ?? []).map((one) => `${one.id} ${one.problem}`)];
		},
		reasons: async () => {
			const answer = await api.editIssue({
				scope,
				ref: "ATL-1",
				status: "doing",
				check: true,
			});
			if (answer.ok) return [];
			return ((answer.error.details?.reasons ?? []) as { problem: string; review: string }[]).map(
				(one) => `${one.problem} ${one.review}`,
			);
		},
	};
}

type T = ReturnType<typeof atlas>;

describe("the plan's state when the file of a decision given here is gone", () => {
	it.each<[string, readonly PlanDecision[], readonly number[], string, string[], string[]]>([
		[
			"the last word was changes requested, and it is gone",
			["approved", "changes_requested"],
			[2],
			"changes_requested",
			["ATL-1-r2 missing"],
			["decision_missing ATL-1-r2"],
		],
		[
			"both are gone",
			["approved", "changes_requested"],
			[1, 2],
			"changes_requested",
			["ATL-1-r2 missing"],
			["decision_missing ATL-1-r2"],
		],
		[
			"the approval that followed the changes is gone: the changes stand again",
			["changes_requested", "approved"],
			[2],
			"changes_requested",
			["ATL-1-r2 missing"],
			["changes_requested ATL-1-r1", "decision_missing ATL-1-r2"],
		],
		[
			"an older request is gone: the approval after it stands, and nothing is said",
			["changes_requested", "approved"],
			[1],
			"approved",
			[],
			[],
		],
		[
			"the newer of two approvals is gone: the other one stands, and nothing is said",
			["approved", "approved"],
			[2],
			"approved",
			[],
			[],
		],
	])("%s", async (_name, given, gone, state, missing, reasons) => {
		const t = atlas();
		for (const decision of given) await t.decide(decision);
		for (const n of gone) t.lose(`ATL-1-r${n}`);
		expect(await t.state()).toStrictEqual([state, missing]);
		expect(await t.reasons()).toStrictEqual(reasons);
	});

	it("goes by the plan as it stands: a lost request on another text is said only when that text is back", async () => {
		const t = atlas();
		await t.decide("approved");
		await t.decide("changes_requested");
		t.lose("ATL-1-r2");
		t.plan(B);
		expect(await t.state()).toStrictEqual(["stale", []]);
		await t.decide("approved");
		expect(await t.state()).toStrictEqual(["approved", []]);
		t.plan(A);
		expect(await t.state()).toStrictEqual(["changes_requested", ["ATL-1-r2 missing"]]);
	});

	it("never takes a lost review's number again", async () => {
		const t = atlas();
		await t.decide("approved");
		await t.decide("changes_requested");
		t.lose("ATL-1-r2");
		expect(await t.decide("approved")).toBe("ATL-1-r3");
		expect(await t.state()).toStrictEqual(["approved", []]);
	});

	it("knows nothing of a decision from before the record, which counts by its file alone", async () => {
		const t = atlas();
		await t.decide("approved");
		await t.decide("changes_requested");
		t.ports.runtime.decisions.clear();
		expect(await t.state()).toStrictEqual(["changes_requested", []]);
		t.lose("ATL-1-r2");
		expect(await t.state()).toStrictEqual(["approved", []]);
	});

	it("says a file without the key here can't be checked, not that it was altered", async () => {
		const t = atlas();
		await t.decide("changes_requested");
		t.ports.seals.key = null;
		expect(await t.state()).toStrictEqual(["changes_requested", ["ATL-1-r1 no_key"]]);
	});
});

describe("an issue renumbered by hand", () => {
	const renumbered = (t: T, status = "todo"): void => {
		t.content.issues.get(ROOT)?.delete("ATL-1-one.md");
		t.content.issue(
			ROOT,
			"ATL-1-one.md",
			text(1)
				.replace(/^id: .*$/m, 'id: "ATL-9"')
				.replace("status: todo", `status: ${status}`),
		);
	};
	const shown = async (t: T) => value(await t.api.showIssue({ scope, ref: "ATL-9" }));

	it("misses no review, and the record makes none count: a request it doesn't know can't be passed over", async () => {
		const t = atlas();
		await t.decide("approved");
		// Requested through an older ShipFR, so only its file says it.
		await t.decide("changes_requested");
		for (const [key, row] of t.ports.runtime.decisions) {
			if (row.id === "ATL-1-r2") t.ports.runtime.decisions.delete(key);
		}
		renumbered(t);
		expect((await shown(t)).reviews).toStrictEqual({ state: "unreviewed", reviews: [] });
	});

	/** Copies a review to the issue's new ID, as a pull could, with one word changed when `altered`. */
	const copied = (t: T, n: number, altered = false): void => {
		const file = t.content.reviews.get(ROOT)?.get(`ATL-1-r${n}.md`);
		const given = typeof file === "string" ? file : new TextDecoder().decode(file);
		const lee = given.replace(/^actor: .*$/m, 'actor: "lee"');
		expect(lee).not.toBe(given);
		t.content.review(ROOT, `ATL-9-r${n}.md`, altered ? lee : given);
	};
	const refused = async (t: T): Promise<string[]> => {
		const moved = await t.api.editIssue({ scope, ref: "ATL-9", status: "doing", check: true });
		if (moved.ok) return [];
		const reasons = (moved.error.details?.reasons ?? []) as { problem: string; message: string }[];
		return reasons.map((one) => `${one.problem}: ${one.message}`);
	};
	const ASKED = "changes_requested: dana requested changes to the plan (ATL-1-r2)";

	it.each([
		["with only the approval renamed", false],
		["and a copy of the request that was altered", true],
	])("holds the gate for the request left under its old name, %s", async (_what, altered) => {
		const t = atlas();
		await t.decide("approved");
		await t.decide("changes_requested");
		renumbered(t);
		copied(t, 1);
		if (altered) copied(t, 2, true);
		const { reviews } = await shown(t);
		expect(reviews?.state).toBe("changes_requested");
		expect(reviews).not.toHaveProperty("missing");
		expect(await refused(t)).toStrictEqual([ASKED]);
		// Its file gone as well, it is missing like any other.
		t.lose("ATL-1-r2");
		expect((await shown(t)).reviews).toMatchObject({
			state: "changes_requested",
			missing: [{ id: "ATL-1-r2", problem: altered ? "altered" : "missing" }],
		});
	});

	it("goes by the newest decision that counts: an approval left under its old name lifts no request", async () => {
		const t = atlas();
		await t.decide("approved");
		await t.decide("changes_requested");
		await t.decide("approved");
		renumbered(t);
		copied(t, 1);
		expect((await shown(t)).reviews?.state).toBe("changes_requested");
		t.lose("ATL-1-r3");
		expect((await shown(t)).reviews).toMatchObject({
			state: "changes_requested",
			missing: [{ id: "ATL-1-r3", decision: "approved" }],
		});
		expect(await refused(t)).toStrictEqual([
			ASKED,
			"decision_missing: dana approved the plan (ATL-1-r3), and the file of that review is missing here",
		]);
	});

	it("goes by a decision given under the new ID", async () => {
		const t = atlas();
		await t.decide("changes_requested");
		renumbered(t);
		const revision = (await shown(t)).issue.plan?.revision ?? "";
		t.later();
		value(
			await t.api.reviewPlan({
				scope,
				ref: "ATL-9",
				decision: "approved",
				plan_revision: revision,
				author: { actor: "dana", via: "terminal" },
			}),
		);
		expect((await shown(t)).reviews?.state).toBe("approved");
		expect(await refused(t)).toStrictEqual([]);
	});

	it.each([
		["", false],
		[", beside a copy that was altered", true],
	])("keeps the evidence from before its reopen stale%s", async (_what, altered) => {
		const t = atlas();
		t.content.issue(ROOT, "ATL-1-one.md", text(1).replace("status: todo", "status: done"));
		value(
			await t.api.addEvidence({
				scope,
				ref: "ATL-1",
				criteria: ["AC-1"],
				outcome: "passed",
				source: "pnpm test",
				author: { actor: "ci", via: "terminal" },
			}),
		);
		t.later();
		value(await t.api.editIssue({ scope, ref: "ATL-1", status: "todo", actor: "dana" }));
		const file = t.content.evidenceText(ROOT, "ATL-1-ev1.md");
		renumbered(t);
		if (altered) copied(t, 1, true);
		t.content.evidenceFile(ROOT, "ATL-9-ev1.md", file.replaceAll("ATL-1-ev1", "ATL-9-ev1"));
		const { reviews, evidence } = await shown(t);
		expect(reviews).not.toHaveProperty("missing");
		expect(evidence?.criteria).toMatchObject([
			{ id: "AC-1", current: null, stale: [{ id: "ATL-9-ev1", reasons: ["reopened"] }] },
		]);
	});
});

describe("when the record can't be read", () => {
	it("judges no plan gate, and the plan still shows by its files", async () => {
		const t = atlas();
		await t.decide("approved");
		t.ports.runtime.unreadable = "runtime.sqlite is damaged.";
		const refused = await t.api.editIssue({
			scope,
			ref: "ATL-1",
			status: "doing",
			check: true,
		});
		expect(error(refused).code).toBe("store.runtime_invalid");
		expect((await t.show()).reviews?.state).toBe("approved");
		const listed = await t.api.listReviews({ scope, ref: "ATL-1" });
		expect(listed.ok && listed.warnings.map((one) => one.code)).toStrictEqual([
			"claims.unavailable",
		]);
		const pack = value(await t.api.issueContext({ scope, ref: "ATL-1" }));
		expect(JSON.stringify(pack)).toContain("refused: plan_approval unknown");
	});
});

describe("what records a decision", () => {
	const rows = (t: T): Pick<DecisionRecord, "id" | "decision" | "actor">[] =>
		[...t.ports.runtime.decisions.values()].map(({ id, decision, actor }) => ({
			id,
			decision,
			actor,
		}));

	/** An approval, evidence, then Done, one second before now; the reopen comes after. */
	async function done(t: T): Promise<void> {
		t.content.issue(ROOT, "ATL-1-one.md", text(1).replace("status: todo", "status: done"));
		await t.decide("approved");
	}
	const reopen = (t: T, extra: object = {}) =>
		t.api.editIssue({
			scope,
			ref: "ATL-1",
			status: "todo",
			actor: "dana",
			...extra,
		});

	it("a reopen, never an override; a check and a dry run record nothing", async () => {
		const t = atlas();
		await done(t);
		value(await reopen(t, { check: true }));
		value(await reopen(t, { dry_run: true }));
		expect(rows(t)).toHaveLength(1);
		value(await reopen(t));
		value(
			await t.api.editIssue({
				scope,
				ref: "ATL-1",
				status: "done",
				override: { reason: "Shipped by hand", via: "terminal" },
				actor: "dana",
			}),
		);
		expect([...(t.content.reviews.get(ROOT)?.keys() ?? [])].sort()).toStrictEqual([
			"ATL-1-r1.md",
			"ATL-1-r2.md",
			"ATL-1-r3.md",
		]);
		expect(rows(t)).toStrictEqual([
			{ id: "ATL-1-r1", decision: "approved", actor: "dana" },
			{ id: "ATL-1-r2", decision: "reopened", actor: "dana" },
		]);
	});

	it("a write whose end was lost, once the next write settles it: a review and a reopen", async () => {
		const stopped = new PortFailure({ code: "store.locked", message: "the process stopped here" });
		const t = atlas();
		t.ports.runtime.endFailure = stopped;
		const revision = (await t.show()).issue.plan?.revision ?? "";
		const asked = {
			scope,
			ref: "ATL-1",
			decision: "approved",
			plan_revision: revision,
			author: { actor: "dana", via: "terminal" },
		} as const;
		expect(error(await t.api.reviewPlan(asked)).code).toBe("store.locked");
		expect(rows(t)).toStrictEqual([]);
		t.ports.runtime.endFailure = undefined;
		t.content.issue(ROOT, "ATL-1-one.md", text(1).replace("status: todo", "status: done"));
		t.ports.runtime.endFailure = stopped;
		// The next write settles the review first, and fails to end; the one after settles it.
		await reopen(t);
		t.ports.runtime.endFailure = undefined;
		value(await reopen(t));
		expect(rows(t).map((row) => row.decision)).toStrictEqual(["approved", "reopened"]);
	});

	it.each([
		["starts again: one row, with the file's own UID", 1],
		["is refused at last: none", Number.POSITIVE_INFINITY],
	] as const)(
		"by a write a Git command came to right before its first file, which %s (SHIP-714)",
		async (_what, times) => {
			for (const write of ["review", "reopen"] as const) {
				const t = atlas({ git: true });
				if (write === "reopen") await done(t);
				const before = rows(t).length;
				const revision = (await t.show()).issue.plan?.revision ?? "";
				// The gate's look at HEAD, then the one before the first file, where Git is found at work.
				const headMark = t.ports.git.headMark.bind(t.ports.git);
				let hold = 0;
				let looks = 0;
				let met = 0;
				t.ports.git.headMark = async (folder) => {
					const mark = await headMark(folder);
					if (t.ports.locks.held.size === 0 || mark === null) return mark;
					looks = t.ports.locks.taken.length === hold ? looks + 1 : 1;
					hold = t.ports.locks.taken.length;
					if (looks !== 2 || met >= times) return mark;
					met += 1;
					expect(t.ports.runtime.writes.size).toBe(1);
					return { ...mark, lock: { path: "/dev/atlas/.git/index.lock", ageMs: 1 } };
				};
				const answer =
					write === "reopen"
						? await reopen(t)
						: await t.api.reviewPlan({
								scope,
								ref: "ATL-1",
								decision: "changes_requested",
								reason: "Not this",
								plan_revision: revision,
								author: { actor: "dana", via: "terminal" },
							});
				expect(met).toBeGreaterThan(0);
				expect(t.ports.runtime.writes.size).toBe(0);
				const given = [...t.ports.runtime.decisions.values()].slice(before);
				const id = write === "reopen" ? "ATL-1-r2" : "ATL-1-r1";
				const file = t.content.reviews.get(ROOT)?.get(`${id}.md`);
				if (times === 1) {
					value<unknown>(answer);
					expect(given.map((row) => row.id)).toStrictEqual([id]);
					const text = typeof file === "string" ? file : new TextDecoder().decode(file);
					expect(text).toContain(given[0]?.uid);
				} else {
					expect(error(answer as Outcome<unknown>).code).toBe("store.git_busy");
					expect(given).toStrictEqual([]);
					expect(file).toBeUndefined();
				}
			}
		},
	);

	it("nothing when the writer fails before its file is in place", async () => {
		const t = atlas();
		t.content.duringReviewCreate = () => {
			throw new PortFailure({ code: "io.failure", message: "no space" });
		};
		const revision = (await t.show()).issue.plan?.revision ?? "";
		const failed = await t.api.reviewPlan({
			scope,
			ref: "ATL-1",
			decision: "changes_requested",
			reason: "Not this",
			plan_revision: revision,
			author: { actor: "dana", via: "terminal" },
		});
		expect(error(failed).code).toBe("io.failure");
		expect(rows(t)).toStrictEqual([]);
		expect(t.ports.runtime.writes.size).toBe(0);
		expect(await t.state()).toStrictEqual(["unreviewed", []]);
	});
});
