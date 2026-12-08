import { readFileSync } from "node:fs";
import {
	type IssueListItem,
	type Priority,
	SIMPLE_WORKFLOW,
	type ViewQuery,
	type ViewSummary,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { filterIssues, type MilestoneName } from "../src/issues.ts";
import { filterOfQuery, sortOfView } from "../src/saved-views.ts";
import { sortIssues, type ViewParams, viewFromParams } from "../src/view.ts";

// ADR 0031's one issue query (AC-4 of its bulk subtask): the web's filter and sort keep the same issues, in the same
// order, as `issue list` with the same filter (apps/shipfr/test/issue-query-parity.test.ts reads the same table).

interface Fixture {
	readonly records: Readonly<
		Record<"milestones" | "epics" | "cycles" | "releases", readonly MilestoneName[]>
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
		readonly parent?: string;
		readonly delegate?: string;
	}[];
	readonly cases: readonly {
		readonly name: string;
		readonly web: ViewParams;
		readonly expected: readonly string[];
	}[];
	readonly views: readonly {
		readonly name: string;
		readonly query?: Readonly<Record<string, unknown>>;
		readonly sort?: ViewSummary["sort"];
		readonly direction?: ViewSummary["direction"];
		readonly expected: readonly string[];
	}[];
}

const fixture = JSON.parse(
	readFileSync(new URL("./fixtures/issue-query-parity.json", import.meta.url), "utf8"),
) as Fixture;
const NOW = Date.parse("2026-11-29T12:00:00Z");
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
			parent_uid: fixture.issues.find((each) => each.id === issue.parent)?.uid ?? null,
			delegate: issue.delegate ?? null,
			claim: issue.claimed
				? { actor: "agent-a", via: "cli", agent: null, expires_at: "2026-11-29T13:00:00Z" }
				: null,
		}) as unknown as IssueListItem,
);

/** The records as the issues screen names them: a release by its ID, UID or version too. */
const releases = fixture.records.releases.map((each) => ({
	...each,
	names: [each.uid, (each as { version?: string }).version ?? null],
}));

/** A query as the service gives it (`ViewSummary.query`): each list field a list of texts. */
function asServed(query: Readonly<Record<string, unknown>> | undefined): ViewQuery | null {
	if (query === undefined) return null;
	return Object.fromEntries(
		Object.entries(query).map(([key, value]) => [
			key,
			typeof value === "boolean" ? value : (Array.isArray(value) ? value : [value]).map(String),
		]),
	) as ViewQuery;
}

describe("a saved view keeps the same issues in the web as issue list --view (ADR 0031)", () => {
	for (const view of fixture.views) {
		it(view.name, () => {
			const filter = filterOfQuery(asServed(view.query), SIMPLE_WORKFLOW.states);
			const sort = sortOfView({ sort: view.sort ?? null, direction: view.direction ?? null });
			const kept = filterIssues(
				issues,
				filter,
				fixture.records.milestones,
				NOW,
				fixture.records.epics,
				fixture.records.cycles,
				releases,
			);
			expect(sortIssues(kept, sort).map((issue) => issue.id)).toEqual(view.expected);
		});
	}
});

describe("the web's filter and issue list keep the same issues", () => {
	for (const each of fixture.cases) {
		it(each.name, () => {
			const { filter, sort } = viewFromParams(each.web);
			const kept = filterIssues(
				issues,
				filter,
				fixture.records.milestones,
				NOW,
				fixture.records.epics,
				fixture.records.cycles,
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
