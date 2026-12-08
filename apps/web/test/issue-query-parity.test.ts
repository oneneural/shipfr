import { readFileSync } from "node:fs";
import {
	type IssueListItem,
	type Priority,
	SIMPLE_WORKFLOW,
	type ViewQuery,
	type ViewSummary,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	CURRENT_CYCLE,
	currentCycle,
	currentCycleProblem,
	filterIssues,
	type MilestoneName,
	NEXT_CYCLE,
	nextCycle,
} from "../src/issues.ts";
import { filterOfQuery, sortOfView } from "../src/saved-views.ts";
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
		readonly parent?: string;
		readonly delegate?: string;
	}[];
	readonly cases: readonly {
		readonly name: string;
		readonly cycles?: readonly DatedCycle[];
		readonly web: ViewParams;
		readonly expected: readonly string[];
		readonly web_why?: string;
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
			parent_uid: fixture.issues.find((each) => each.id === issue.parent)?.uid ?? null,
			delegate: issue.delegate ?? null,
			claim: issue.claimed
				? { actor: "agent-a", via: "cli", agent: null, expires_at: "2026-11-29T13:00:00Z" }
				: null,
		}) as unknown as IssueListItem,
);

/** The service's phase for a cycle on TODAY, the day `issue list` runs on in apps/shipfr's test (its fixed clock). */
const phaseOf = (cycle: DatedCycle) =>
	TODAY < cycle.starts
		? ("upcoming" as const)
		: TODAY > cycle.ends
			? ("past" as const)
			: ("current" as const);

/**
 * The cycles as the issues screen names them: by ID and UID, and by `current` or `next` when it is the one they name
 * (`currentCycle` and `nextCycle`, the web's one resolver for both).
 */
function namedCycles(dated: readonly DatedCycle[]): MilestoneName[] {
	const current = currentCycle(
		dated.map((cycle) => ({ id: cycle.id, current: phaseOf(cycle) === "current" })),
	);
	const next = nextCycle(
		dated.map((cycle) => ({
			id: cycle.id,
			upcoming: phaseOf(cycle) === "upcoming",
			starts: cycle.starts,
		})),
	);
	return dated.map((cycle) => ({
		id: cycle.id,
		uid: cycle.uid,
		names: [
			cycle.uid,
			...(cycle.id === current.id ? [CURRENT_CYCLE] : []),
			...(cycle.id === next ? [NEXT_CYCLE] : []),
		],
	}));
}

/** The records as the issues screen names them: each by its ID and UID, a release by its version too. */
const milestones = fixture.records.milestones.map((each) => ({ ...each, names: [each.uid] }));
const epics = fixture.records.epics.map((each) => ({ ...each, names: [each.uid] }));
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
			// A saved view runs leniently, as `issue list --view` does.
			const cycles = namedCycles(fixture.records.cycles);
			const kept = filterIssues(issues, filter, milestones, NOW, epics, cycles, releases, true);
			expect(sortIssues(kept, sort).map((issue) => issue.id)).toEqual(view.expected);
		});
	}
});

describe("the web's filter and issue list keep the same issues", () => {
	for (const each of fixture.cases) {
		it(each.name, () => {
			const { filter, sort } = viewFromParams(each.web);
			const dated = each.cycles ?? fixture.records.cycles;
			const current = currentCycle(
				dated.map((cycle) => ({ id: cycle.id, current: phaseOf(cycle) === "current" })),
			);
			expect(currentCycleProblem(current) ?? undefined).toBe(
				filter.cycles.includes(CURRENT_CYCLE) ? each.web_why : undefined,
			);
			const kept = filterIssues(
				issues,
				filter,
				milestones,
				NOW,
				epics,
				namedCycles(dated),
				releases,
			);
			expect(sortIssues(kept, sort).map((issue) => issue.id)).toEqual(each.expected);
		});
	}
});
