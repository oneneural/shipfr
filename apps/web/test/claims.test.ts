import type { ClaimView, IssueListItem } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { holdersOf, resetConfirmation, resetDifference } from "../src/claims.ts";
import type { HeldIssue } from "../src/issues.ts";

function held(n: number, actor: string): HeldIssue {
	const claim: ClaimView = {
		actor,
		via: "cli",
		agent: null,
		session: null,
		generation: 1,
		epoch: 1,
		claimed_at: "2026-12-05T10:00:00.000Z",
		renewed_at: "2026-12-05T10:00:00.000Z",
		expires_at: "2026-12-05T11:00:00.000Z",
	};
	const issue = {
		uid: `uid-${n}`,
		id: `ATL-${n}`,
		title: `Issue ${n}`,
		file: `.shipfr/issues/ATL-${n}.md`,
		claim,
	} as IssueListItem;
	return { issue, claim };
}

describe("holdersOf", () => {
	it("names each holder once, with its issues in the list's order", () => {
		expect(holdersOf([held(4, "ann"), held(3, "ann"), held(1, "zoe")])).toStrictEqual([
			{ actor: "ann", issues: ["ATL-4", "ATL-3"] },
			{ actor: "zoe", issues: ["ATL-1"] },
		]);
	});
});

describe("resetConfirmation", () => {
	it("says there is nothing to reset when no one holds a claim, and offers no reset", () => {
		expect(resetConfirmation("ATL", [])).toStrictEqual({
			title: "No claims in ATL",
			body: "No one holds a claim in ATL, so there is nothing to reset.",
			confirm: null,
		});
	});

	it("names one claim and its holder", () => {
		expect(resetConfirmation("ATL", [held(1, "ship-cl")])).toStrictEqual({
			title: "Reset claims in ATL?",
			body: "This ends 1 live claim, held by ship-cl (ATL-1). It must claim again before it can write; its next write answers that the claim was lost.",
			confirm: "Reset 1 claim",
		});
	});

	it("counts every claim and names every holder with its issues", () => {
		const confirmation = resetConfirmation("ATL", [
			held(4, "ann"),
			held(3, "ann"),
			held(1, "bob"),
			held(2, "zoe"),
		]);
		expect(confirmation.body).toBe(
			"This ends 4 live claims, held by ann (ATL-4, ATL-3), bob (ATL-1) and zoe (ATL-2). Each must claim again before it can write; its next write answers that the claim was lost.",
		);
		expect(confirmation.confirm).toBe("Reset 4 claims");
		expect(resetConfirmation("ATL", [held(1, "ann"), held(2, "bob")]).body).toContain(
			"held by ann (ATL-1) and bob (ATL-2). Each",
		);
	});
});

describe("resetDifference", () => {
	it("says nothing when the service ended what the confirmation showed", () => {
		expect(resetDifference(2, 2)).toBeNull();
	});

	it("says the real number when it differs", () => {
		expect(resetDifference(2, 3)).toBe(
			"Ended 3 claims, 1 more than shown: a claim was taken while you confirmed.",
		);
		expect(resetDifference(2, 1)).toBe(
			"Ended 1 claim, 1 fewer than shown: the rest had already ended.",
		);
	});
});
