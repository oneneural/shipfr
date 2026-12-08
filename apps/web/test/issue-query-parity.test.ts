import { readFileSync } from "node:fs";
import type { IssueListItem, Priority } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	CURRENT_CYCLE,
	currentCycle,
	currentCycleProblem,
	filterIssues,
	type MilestoneName,
} from "../src/issues.ts";
import { sortIssues, type ViewParams, viewFromParams } from "../src/view.ts";

// ADR 0031's one issue query (AC-4 of its bulk subtask): the web's filter and sort keep the same issues, in the same
// order, as `issue list` with the same filter (apps/shipfr/test/issue-query-parity.test.ts reads the same table).

interface DatedCycle extends MilestoneName {
	readonly starts: string;
	readonly ends: string;
}
interface Fixture {
	readonly records: Readonly<
		Record<"milestones" | "epics" | "releases", readonly MilestoneName[]> & {
			readonly cycles: readonly DatedCycle[];
		}
	>;
	readonly issues: readonly {
		readonly id: string;
		readonly uid: string;
		readonly title: string;
		readonly status: string;
		readonly priority: Priority | null;
		readonly labels: readonly string[];
		readonly type: string | null;
		readonly assignee: string | null;
		readonly milestone: string | null;
		readonly epic: string | null;
		readonly cycle: string | null;
		readonly release: string | null;
		readonly created_at: string;
		readonly claimed: boolean;
	}[];
	readonly cases: readonly {
		readonly name: string;
		readonly cycles?: readonly DatedCycle[];
		readonly web: ViewParams;
		readonly expected: readonly string[];
		readonly web_why?: string;
	}[];
}

const fixture = JSON.parse(
	readFileSync(new URL("./fixtures/issue-query-parity.json", import.meta.url), "utf8"),
) as Fixture;
const NOW = Date.parse("2026-11-29T12:00:00Z");
const TODAY = "2026-11-29";
const uidOf = (names: readonly MilestoneName[], id: string | null): string | null =>
	id === null ? null : (names.find((each) => each.id === id)?.uid ?? null);

const issues = fixture.issues.map(
	(issue) =>
		({
			uid: issue.uid,
			id: issue.id,
			title: issue.title,
			status: issue.status,
			priority: issue.priority,
			blocked: false,
			labels: issue.labels,
			assignee: issue.assignee,
			diagnostics: [],
			revision: `sha256:${"0".repeat(64)}`,
			updated_at: null,
			created_at: issue.created_at,
			type: issue.type,
			milestone_uid: uidOf(fixture.records.milestones, issue.milestone),
			epic_uid: uidOf(fixture.records.epics, issue.epic),
			cycle_uid: uidOf(fixture.records.cycles, issue.cycle),
			release_uid: uidOf(fixture.records.releases, issue.release),
			claim: issue.claimed
				? { actor: "agent-a", via: "cli", agent: null, expires_at: "2026-11-29T13:00:00Z" }
				: null,
		}) as unknown as IssueListItem,
);

describe("the web's filter and issue list keep the same issues", () => {
	for (const each of fixture.cases) {
		it(each.name, () => {
			const { filter, sort } = viewFromParams(each.web);
			// As the issues screen names the cycle `current` names: the one holding today, by the service's phase.
			const dated = each.cycles ?? fixture.records.cycles;
			const current = currentCycle(
				dated.map((cycle) => ({
					id: cycle.id,
					current: cycle.starts <= TODAY && TODAY <= cycle.ends,
				})),
			);
			const cycles = dated.map((cycle) => ({
				id: cycle.id,
				uid: cycle.uid,
				...(cycle.id === current.id ? { names: [CURRENT_CYCLE] } : {}),
			}));
			expect(currentCycleProblem(current) ?? undefined).toBe(
				filter.cycles.includes(CURRENT_CYCLE) ? each.web_why : undefined,
			);
			const kept = filterIssues(
				issues,
				filter,
				fixture.records.milestones,
				NOW,
				fixture.records.epics,
				cycles,
				// As the issues screen names a release: by ID, UID or version.
				fixture.records.releases.map((each) => ({
					...each,
					names: [each.uid, (each as { version?: string }).version ?? null],
				})),
			);
			expect(sortIssues(kept, sort).map((issue) => issue.id)).toEqual(each.expected);
		});
	}
});
