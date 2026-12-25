import { readFileSync } from "node:fs";
import type {
	ExecutionSummary,
	IssueListItem,
	ProjectHome,
	ProjectListItem,
	ReadyIssue,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { needsAttention, nextReady, recentChanges, SECTION_ROWS } from "../src/home.ts";
import { projectProblem } from "../src/projects.ts";
import { isArchived } from "../src/state.ts";

// SHIP-410.2: Home shows the same from its one read of a project (`projectHome`) as from the three it made before: the
// whole issue list, the ready work and the ended executions. Core writes both, from one workspace, to the fixture and
// fails when they no longer are what it answers (packages/core/test/project-home.test.ts).

interface Reads {
	readonly before: {
		readonly issues: readonly IssueListItem[];
		readonly ready: readonly ReadyIssue[];
		readonly ready_total: number;
		readonly ended: readonly ExecutionSummary[];
	};
	readonly home: ProjectHome;
}

const fixture = JSON.parse(
	readFileSync(
		new URL("../../../packages/core/test/fixtures/project-home.json", import.meta.url),
		"utf8",
	),
) as {
	readonly now: string;
	readonly projects: readonly ProjectListItem[];
	readonly reads: Readonly<Record<string, Reads>>;
};
const NOW = Date.parse(fixture.now);
const shown = fixture.projects.filter((project) => !isArchived(project));

/** Home's three sections from these reads, as the screen cuts and counts them. */
function sections(
	of: (reads: Reads) => Reads["before"] & { readonly changed: number },
	now: number,
) {
	const reads = shown.flatMap((project) => {
		const found = new Map(Object.entries(fixture.reads)).get(project.uid);
		return found === undefined ? [] : [{ project, states: found.home.states, read: of(found) }];
	});
	const lists = reads.map(({ project, states, read }) => ({
		project,
		list: { issues: read.issues, states },
	}));
	const attention = needsAttention({
		lists,
		executions: new Map(reads.map(({ project, read }) => [project.uid, read.ended])),
		unavailable: shown
			.filter((project) => !lists.some((list) => list.project === project))
			.map((project) => ({ project, message: projectProblem(project)?.message ?? "" })),
		agents: ["ship-one"],
		now,
	});
	const ready = nextReady(
		reads.map(({ project, states, read }) => ({
			project,
			list: { issues: read.ready, ready: read.ready_total, states },
		})),
	);
	return {
		attention,
		ready: { rows: ready.rows.slice(0, SECTION_ROWS), total: ready.total },
		recent: {
			rows: recentChanges(lists).slice(0, SECTION_ROWS),
			total: reads.reduce((sum, { read }) => sum + read.changed, 0),
		},
	};
}

const before = (now: number) =>
	sections(({ before }) => ({ ...before, changed: before.issues.length }), now);
const after = (now: number) =>
	sections(
		({ home }) => ({
			issues: home.issues,
			ready: home.ready ?? [],
			ready_total: home.ready_total ?? 0,
			ended: home.ended ?? [],
			changed: home.changed_total,
		}),
		now,
	);

describe("Home from one read of each project", () => {
	it("shows the rows, details, times and counts the three reads showed", () => {
		expect(after(NOW)).toStrictEqual(before(NOW));
		// And once the live claims' leases have ended.
		expect(after(NOW + 3 * 3_600_000)).toStrictEqual(before(NOW + 3 * 3_600_000));
	});

	it("is compared on every kind of row: unreadable, blocked, ran out (renumbered too), in review", () => {
		const { attention, ready, recent } = after(NOW);
		expect(
			attention.map((item) => [
				item.kind,
				item.kind === "unavailable" ? item.project.uid.slice(-1) : item.issue.id,
			]),
		).toStrictEqual([
			["unavailable", "4"],
			["unavailable", "5"],
			["blocked", "ATL-3"],
			["blocked", "ATL-9"],
			["expired", "ATL-2"],
			["expired", "ATL-107"],
			["expired", "ATL-108"],
			["review", "ATL-4"],
			["review", "STU-3"],
		]);
		expect(ready.total).toBeGreaterThan(SECTION_ROWS);
		expect(recent.total).toBeGreaterThan(SECTION_ROWS);
		// The project that is archived isn't there, nor work of a Done issue that is still claimed.
		expect(attention.some((item) => item.project.key === "RES")).toBe(false);
		expect(JSON.stringify(attention)).not.toContain('"id":"ATL-5"');
	});
});
