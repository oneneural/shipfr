import { ACTIVITY_KINDS, type ActivityEntry, SOFTWARE_WORKFLOW } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	ACTIVITY_GROUPS,
	activityParams,
	byDay,
	dayLabel,
	keptText,
	kindsOf,
	namesIn,
	whatOf,
	whoOf,
} from "../src/activity.ts";

// SHIP-314.3, ADR 0024: the Activity pages' filters, who and what each entry says, and its day groups.

function entry(overrides: Partial<ActivityEntry>): ActivityEntry {
	return {
		cursor: "1",
		at: "2026-12-06T10:15:00Z",
		kind: "issue.edited",
		origin: "shipfr",
		project: { uid: "p-1", key: "ATL" },
		actor: "dana",
		agent: null,
		via: null,
		issue: { uid: "u1", id: "ATL-1", title: "Plan the trip" },
		document: null,
		comment: null,
		git_link: null,
		review: null,
		evidence: null,
		execution: null,
		fields: null,
		move: null,
		allow_secret: false as boolean,
		...overrides,
	};
}

describe("the kind filter", () => {
	it("puts every kind the log keeps in exactly one group", () => {
		const grouped = ACTIVITY_GROUPS.flatMap((each) => each.kinds);
		expect([...grouped].sort()).toStrictEqual([...ACTIVITY_KINDS].sort());
		expect(kindsOf("moved")).toStrictEqual(["issue.moved"]);
		expect(kindsOf(undefined)).toBeUndefined();
	});

	it("reads the URL's filters, dropping an unknown group and an empty name", () => {
		expect(activityParams({ who: " ship-cl ", kind: "claims" })).toStrictEqual({
			who: "ship-cl",
			kind: "claims",
		});
		expect(activityParams({ who: "  ", kind: "everything" })).toStrictEqual({});
		expect(activityParams({ who: 7 })).toStrictEqual({});
	});
});

describe("what the machine keeps (ADR 0033)", () => {
	it("says the days kept, that recording is off, or which groups aren't recorded", () => {
		const kept = { days: 30, entries: 100_000, recording: true, kinds: null };
		expect(keptText(kept)).toBe("Changes made on this machine, kept 30 days.");
		expect(keptText({ ...kept, days: 0, recording: false })).toBe(
			"Activity is off on this machine: nothing new is recorded. The changes kept from before are shown.",
		);
		const most = ACTIVITY_KINDS.filter(
			(kind) => !kind.startsWith("comment.") && kind !== "evidence.removed",
		);
		expect(keptText({ ...kept, kinds: most })).toBe(
			"Changes made on this machine, kept 30 days. Not recorded: comments, some evidence.",
		);
		expect(
			keptText({ ...kept, kinds: ACTIVITY_KINDS.filter((kind) => !kind.startsWith("git_link.")) }),
		).toBe("Changes made on this machine, kept 30 days. Not recorded: Git links.");
		expect(keptText({ ...kept, kinds: [...ACTIVITY_KINDS] })).toBe(
			"Changes made on this machine, kept 30 days.",
		);
	});

	it("names a pruned record", () => {
		expect(
			whatOf(
				entry({
					kind: "evidence.removed",
					evidence: {
						id: "ATL-1-ev1",
						outcome: "passed",
						provenance: "observed",
						criteria: ["AC-1"],
					},
					fields: [".shipfr/evidence/ATL-1-ev1.md"],
				}),
				undefined,
			),
		).toMatchObject({ verb: "pruned evidence of", after: "ATL-1-ev1" });
	});
});

describe("who and what an entry says", () => {
	it("names the actor with the agent, outside ShipFR for an outside change, and someone otherwise", () => {
		expect(whoOf(entry({ actor: "ship-cl", agent: "claude-1" }))).toStrictEqual({
			name: "ship-cl",
			agent: "claude-1",
			outside: false,
		});
		expect(whoOf(entry({ actor: "dana", agent: "dana" })).agent).toBeNull();
		expect(whoOf(entry({ actor: null, origin: "external" }))).toStrictEqual({
			name: "Outside ShipFR",
			agent: null,
			outside: true,
		});
		expect(whoOf(entry({ actor: null })).name).toBe("Someone");
	});

	it("says what changed in words: fields, a move with its workflow's labels, an execution's outcome", () => {
		const states = SOFTWARE_WORKFLOW.states;
		expect(
			whatOf(entry({ fields: ["title", "blocked_by", "acceptance_criteria"] }), states),
		).toStrictEqual({
			verb: "edited",
			after: "title, dependencies and acceptance criteria",
		});
		// A field named after a name every object inherits is shown as written, never a function's source.
		expect(
			whatOf(entry({ fields: ["constructor", "hasOwnProperty", "toString"] }), states),
		).toStrictEqual({ verb: "edited", after: "constructor, hasOwnProperty and toString" });
		expect(whatOf(entry({ origin: "external", actor: null }), states)).toStrictEqual({
			verb: "changed",
			after: null,
		});
		expect(
			whatOf(
				entry({
					kind: "issue.moved",
					fields: ["status", "assignee"],
					move: { from: "todo", to: "in_progress", override: null },
				}),
				states,
			),
		).toStrictEqual({ verb: "moved", after: "from To Do to In Progress, and edited assignee" });
		expect(
			whatOf(
				entry({ kind: "issue.moved", move: { from: null, to: "todo", override: null } }),
				states,
			).after,
		).toBe("from no status to To Do");
		// SHIP-329.5: a move a person overrode says so, with the reason and its review.
		expect(
			whatOf(
				entry({
					kind: "issue.moved",
					move: {
						from: "todo",
						to: "in_progress",
						override: { reason: "Checked by hand.", review: "ATL-1-r3" },
					},
				}),
				states,
			).after,
		).toBe("from To Do to In Progress by override: Checked by hand. (ATL-1-r3)");
		expect(
			whatOf(
				entry({ kind: "execution.ended", execution: { id: "ATL-1-e2", outcome: "submitted" } }),
				states,
			),
		).toStrictEqual({ verb: "ended work on", after: "ATL-1-e2, submitted" });
		expect(
			whatOf(
				entry({
					kind: "git_link.changed",
					origin: "external",
					actor: null,
					git_link: { id: "ATL-1-g2", kind: null, target: null, change: null, state: null },
				}),
				states,
			),
		).toStrictEqual({ verb: "changed a Git link on", after: "ATL-1-g2" });
		expect(whatOf(entry({ kind: "project.archived", issue: null }), states).verb).toBe(
			"archived the project",
		);
	});

	it("has words for every kind", () => {
		for (const kind of ACTIVITY_KINDS) {
			const what = whatOf(entry({ kind }), SOFTWARE_WORKFLOW.states);
			if (typeof what?.verb !== "string" || what.verb === "") expect.fail(`no words for ${kind}`);
		}
	});

	it("suggests everyone named so far, each once, sorted", () => {
		const entries = [
			entry({ actor: "ship-cl", agent: "claude-1" }),
			entry({ actor: "dana" }),
			entry({ actor: null, origin: "external" }),
			entry({ actor: "ship-cl" }),
		];
		expect(namesIn(entries)).toStrictEqual(["claude-1", "dana", "ship-cl"]);
	});
});

describe("day groups", () => {
	const now = new Date(2026, 11, 6, 15, 0).getTime();
	const local = (day: number, hour: number): string => new Date(2026, 11, day, hour).toISOString();

	it("groups entries by local day, newest first, labelled today, yesterday, then the date", () => {
		const days = byDay(
			[
				entry({ cursor: "4", at: local(6, 9) }),
				entry({ cursor: "3", at: local(6, 1) }),
				entry({ cursor: "2", at: local(5, 23) }),
				entry({ cursor: "1", at: local(2, 12) }),
			],
			now,
		);
		expect(days.map((d) => [d.label, d.entries.map((e) => e.cursor)])).toStrictEqual([
			["Today", ["4", "3"]],
			["Yesterday", ["2"]],
			[dayLabel(new Date(local(2, 12)), now), ["1"]],
		]);
		// The date's wording is the browser's (ICU); only this year's is shown without the year.
		expect(dayLabel(new Date(2026, 11, 2), now, "en-GB")).toMatch(/^Wed,? 2 Dec$/);
		expect(dayLabel(new Date(2025, 11, 2), now, "en-GB")).toMatch(/^Tue,? 2 Dec,? 2025$/);
		expect(dayLabel(new Date("not a date"), now)).toBe("Unknown day");
	});
});
