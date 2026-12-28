import type {
	CriterionEvidence,
	EvidenceView,
	GitLinkView,
	IssueGitLinks,
	IssueReviews,
	RequestView,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	countSteps,
	evidenceLine,
	evidenceMark,
	gitLine,
	planLine,
	planWaits,
	questionsLine,
	textLine,
} from "../src/issue-records.ts";

const reviews = (state: IssueReviews["state"], each: readonly object[] = []): IssueReviews =>
	({ state, reviews: each }) as unknown as IssueReviews;

const criterion = (id: string, over: object = {}): CriterionEvidence =>
	({
		id,
		text: `Criterion ${id}`,
		removed: false,
		checked: false,
		current: null,
		stale: [],
		history: [],
		...over,
	}) as unknown as CriterionEvidence;

const record = (over: object = {}): EvidenceView =>
	({ valid: true, provenance: "self_reported", ...over }) as unknown as EvidenceView;

const link = (over: object): GitLinkView =>
	({
		id: "ATL-1-g1",
		branch: null,
		head: null,
		commit: null,
		number: null,
		url: null,
		state: null,
		...over,
	}) as unknown as GitLinkView;

const links = (over: Partial<IssueGitLinks>): IssueGitLinks => ({
	current: [],
	records: 0,
	invalid: [],
	derived: [],
	...over,
});

describe("a plan's line (SHIP-433.2)", () => {
	const plan = ["1. Send the code.", "2. Check it.", "   - quietly", "3. Expire it."];

	it("counts the top-level steps, not what is nested or in code", () => {
		expect(countSteps(plan)).toBe(3);
		expect(countSteps(["```", "1. not a step", "```", "- one", "- two"])).toBe(2);
		expect(countSteps(["Just words."])).toBe(0);
	});

	it("says the steps and where the review stands", () => {
		expect(planLine(plan, reviews("unreviewed"), undefined)).toStrictEqual({
			text: "3 steps, unreviewed",
			warnings: [],
		});
		expect(planLine(["**Do** it `now`."], reviews("approved"), undefined).text).toBe(
			"Do it now · approved",
		);
	});

	it("parts a plan's own words from its state, however the sentence ends", () => {
		for (const [words, said] of [
			["Add a token, then a public route.", "Add a token, then a public route · unreviewed"],
			["Which one first?", "Which one first? · unreviewed"],
			["In this order:", "In this order · unreviewed"],
			["And so on...", "And so on · unreviewed"],
			["Bump to v1.2.", "Bump to v1.2 · unreviewed"],
			["`route.`", "route · unreviewed"],
		] as const) {
			expect(planLine([words], reviews("unreviewed"), undefined).text).toBe(said);
		}
		expect(planLine(["Send it."], null, undefined).text).toBe("Send it");
		expect(planLine([], reviews("unreviewed"), undefined).text).toBe("unreviewed");
	});

	it("warns of a stale approval, changes asked for, a review not counted and unreadable reviews", () => {
		const approved = { decision: "approved", standing: "stale" };
		expect(planLine(plan, reviews("stale", [approved]), undefined).warnings).toStrictEqual([
			"changed since it was approved",
		]);
		expect(planLine(plan, reviews("stale"), undefined).warnings).toStrictEqual([
			"changed since its review",
		]);
		expect(planLine(plan, reviews("changes_requested"), undefined).warnings).toStrictEqual([
			"changes requested",
		]);
		expect(
			planLine(plan, reviews("unreviewed", [{ standing: "unverified" }]), undefined).warnings,
		).toStrictEqual(["1 review not counted"]);
		// A decision given here whose file was altered is said once, and a person decides again.
		const altered = { id: "ATL-1-r2", decision: "changes_requested" } as const;
		const lost = {
			...reviews("changes_requested", [{ id: "ATL-1-r2", standing: "unverified" }]),
			missing: [altered],
		} as unknown as IssueReviews;
		expect(planLine(plan, lost, undefined).warnings).toStrictEqual([
			"changes requested",
			"1 review missing or altered",
		]);
		expect(planWaits(lost)).toBe(true);
		expect(planWaits(reviews("changes_requested"))).toBe(false);
		expect(planLine(plan, null, "EACCES")).toStrictEqual({
			text: "3 steps",
			warnings: ["its reviews can't be read"],
		});
	});

	it("waits for a person until it is reviewed as it is now", () => {
		expect(["unreviewed", "stale"].every((s) => planWaits(reviews(s as "stale")))).toBe(true);
		expect(planWaits(reviews("approved"))).toBe(false);
		expect(planWaits(reviews("changes_requested"))).toBe(false);
		expect(planWaits(null)).toBe(false);
	});
});

describe("the other records' lines", () => {
	it("counts dated entries and names the latest day, else the first words", () => {
		const notes = ["2026-12-24 agent-1: one", "more", "2026-12-20 dana: two"];
		expect(textLine(notes, "note", "notes").text).toBe("2 notes, 2026-12-24");
		expect(textLine(["", "- [x] See [the plan](plan.md)."], "note", "notes").text).toBe(
			"See the plan",
		);
	});

	it("says what was answered, withdrawn or changed since", () => {
		const resolved = [
			{ state: "answered", resolution: { request_changed: true } },
			{ state: "answered", resolution: {} },
			{ state: "withdrawn", resolution: {} },
		] as unknown as RequestView[];
		expect(questionsLine(resolved, undefined)).toStrictEqual({
			text: "2 answered, 1 withdrawn",
			warnings: ["1 changed since"],
		});
		// One withdrawn had no answer, and its file may change all the same.
		const withdrawn = [
			{ state: "withdrawn", resolution: { request_changed: true } },
		] as unknown as RequestView[];
		expect(questionsLine(withdrawn, undefined)).toStrictEqual({
			text: "1 withdrawn",
			warnings: ["1 changed since"],
		});
		expect(questionsLine([], "EACCES").warnings).toStrictEqual(["can't be read"]);
	});

	it("names the Git links, and says how many have errors", () => {
		const current = [
			link({ kind: "branch", branch: "atl-1" }),
			link({ kind: "commit", commit: "5f49af57b0521234" }),
			link({ kind: "pull_request", number: 18, state: "open" }),
		];
		expect(gitLine(links({ current })).text).toBe("Branch, commit 5f49af57b052, PR #18 open");
		expect(
			gitLine(links({ current: [...current, link({ kind: "commit", commit: "a" })] })).text,
		).toBe("Branch, commit 5f49af57b052, PR #18 open, 1 more");
		expect(gitLine(links({ invalid: [link({ kind: null })] })).warnings).toStrictEqual([
			"1 with errors",
		]);
	});

	it("marks each criterion by what stands for it", () => {
		expect(evidenceMark(undefined)).toBe("none");
		expect(evidenceMark(criterion("AC-1"))).toBe("none");
		expect(evidenceMark(criterion("AC-1", { stale: [{}] }))).toBe("stale");
		expect(evidenceMark(criterion("AC-1", { current: { outcome: "failed" }, stale: [{}] }))).toBe(
			"failed",
		);
	});

	it("never hides failed, stale or uncounted evidence, or that it can't be read", () => {
		const evidence = {
			criteria: [
				criterion("AC-1", { current: { outcome: "passed" } }),
				criterion("AC-2", { current: { outcome: "failed", commit_check: {} } }),
				criterion("AC-3", { stale: [{}] }),
				criterion("AC-4", { removed: true, stale: [{}] }),
			],
			records: [record(), record({ provenance: "observed" }), record({ valid: false })],
		};
		expect(evidenceLine(evidence, undefined)).toStrictEqual({
			text: "3 records, 1 observed, 1 of 3 passed",
			warnings: ["1 failed", "1 stale", "1 made at another commit", "1 not counted"],
		});
		expect(evidenceLine({ criteria: [], records: [] }, undefined).text).toBe("none yet");
		expect(evidenceLine(null, "EACCES")).toStrictEqual({ text: "", warnings: ["can't be read"] });
	});
});
