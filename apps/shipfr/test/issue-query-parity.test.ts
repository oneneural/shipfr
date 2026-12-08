import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IssueList } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, success } from "./harness.ts";

// ADR 0031's one issue query (AC-4 of its bulk subtask): `issue list` with each new filter keeps the same issues, in
// the same order, as the web's filter and sort on the same issues. apps/web/test/issue-query-parity.test.ts runs the
// web's side of the same table.

interface PlanningRecord {
	readonly id: string;
	readonly uid: string;
	readonly starts?: string;
	readonly ends?: string;
	readonly version?: string;
}
interface Fixture {
	readonly project: { readonly uid: string; readonly key: string; readonly name: string };
	readonly records: Readonly<
		Record<"milestones" | "epics" | "cycles" | "releases", readonly PlanningRecord[]>
	>;
	readonly issues: readonly {
		readonly id: string;
		readonly uid: string;
		readonly title: string;
		readonly status: string;
		readonly priority: string | null;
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
		readonly cycles?: readonly PlanningRecord[];
		readonly cli: readonly string[];
		readonly expected: readonly string[];
		readonly cli_error?: string;
	}[];
	readonly views: readonly {
		readonly name: string;
		readonly query?: Readonly<Record<string, unknown>>;
		readonly sort?: string;
		readonly direction?: string;
		readonly expected: readonly string[];
	}[];
}

const fixture = JSON.parse(
	readFileSync(new URL("../../web/test/fixtures/issue-query-parity.json", import.meta.url), "utf8"),
) as Fixture;

const frontmatter = (keys: readonly (string | null)[]): string =>
	`---\n${keys.filter((key) => key !== null).join("\n")}\n---\n`;

/** The project's cycle files: `cycles` and no others (a case can give its own). */
function writeCycles(root: string, cycles: readonly PlanningRecord[]): void {
	const path = join(root, ".shipfr", "cycles");
	rmSync(path, { recursive: true, force: true });
	mkdirSync(path, { recursive: true });
	for (const c of cycles) {
		writeFileSync(
			join(path, `${c.id}.md`),
			frontmatter([
				"schema_version: 1",
				`uid: "${c.uid}"`,
				`id: "${c.id}"`,
				`project_uid: "${fixture.project.uid}"`,
				`starts: "${c.starts}"`,
				`ends: "${c.ends}"`,
			]),
		);
	}
}

/** The fixture as a project's files: its descriptor, records and issues. */
function writeProject(root: string): void {
	const { project, records } = fixture;
	const folder = (name: string): string => {
		const path = join(root, ".shipfr", name);
		mkdirSync(path, { recursive: true });
		return path;
	};
	const base = (record: PlanningRecord): string[] => [
		"schema_version: 1",
		`uid: "${record.uid}"`,
		`id: "${record.id}"`,
		`project_uid: "${project.uid}"`,
	];
	folder("issues");
	writeFileSync(
		join(root, ".shipfr", "project.md"),
		frontmatter([
			"schema_version: 1",
			`uid: "${project.uid}"`,
			`key: "${project.key}"`,
			`name: "${project.name}"`,
			'created_at: "2026-11-01T10:00:00Z"',
		]),
	);
	for (const m of records.milestones) {
		writeFileSync(
			join(folder("milestones"), `${m.id}.md`),
			frontmatter([...base(m), `title: "${m.id}"`, "status: open"]),
		);
	}
	for (const e of records.epics) {
		writeFileSync(
			join(folder("epics"), `${e.id}.md`),
			frontmatter([...base(e), `title: "${e.id}"`, "status: open"]),
		);
	}
	writeCycles(root, records.cycles);
	for (const r of records.releases) {
		writeFileSync(
			join(folder("releases"), `${r.id}.md`),
			frontmatter([...base(r), `version: "${r.version}"`, "status: planned"]),
		);
	}
	// Each saved view (ADR 0031), its query as JSON, which YAML reads as a flow mapping.
	for (const [index, view] of fixture.views.entries()) {
		const n = index + 1;
		writeFileSync(
			join(folder("views"), `view-${n}.md`),
			frontmatter([
				"schema_version: 1",
				`uid: "019b3fa1-2ce8-7000-8000-00000000f${String(n).padStart(3, "0")}"`,
				`id: "view-${n}"`,
				`project_uid: "${project.uid}"`,
				`name: ${JSON.stringify(view.name)}`,
				view.query === undefined ? null : `query: ${JSON.stringify(view.query)}`,
				view.sort === undefined ? null : `sort: ${view.sort}`,
				view.direction === undefined ? null : `direction: ${view.direction}`,
			]),
		);
	}
	const uidOf = (list: readonly PlanningRecord[], id: string | null): string | null =>
		id === null ? null : (list.find((each) => each.id === id)?.uid ?? null);
	for (const issue of fixture.issues) {
		const link = (key: string, uid: string | null): string | null =>
			uid === null ? null : `${key}: "${uid}"`;
		writeFileSync(
			join(root, ".shipfr", "issues", `${issue.id}.md`),
			frontmatter([
				"schema_version: 1",
				`uid: "${issue.uid}"`,
				`id: "${issue.id}"`,
				`project_uid: "${project.uid}"`,
				`title: "${issue.title}"`,
				`status: ${issue.status}`,
				issue.priority === null ? null : `priority: ${issue.priority}`,
				issue.labels.length === 0 ? null : `labels: [${issue.labels.join(", ")}]`,
				issue.type === null ? null : `type: ${issue.type}`,
				issue.assignee === null ? null : `assignee: ${issue.assignee}`,
				link("milestone_uid", uidOf(records.milestones, issue.milestone)),
				link("epic_uid", uidOf(records.epics, issue.epic)),
				link("cycle_uid", uidOf(records.cycles, issue.cycle)),
				link("release_uid", uidOf(records.releases, issue.release)),
				link("parent_uid", fixture.issues.find((each) => each.id === issue.parent)?.uid ?? null),
				issue.delegate === undefined ? null : `delegate: ${issue.delegate}`,
				`created_at: "${issue.created_at}"`,
			]),
		);
	}
}

describe("issue list keeps the same issues as the web's filter", () => {
	it("for every case of the shared table", async () => {
		const m = machine();
		const root = m.folder("dev/query");
		writeProject(root);
		expect((await m.run(["project", "add"], root)).code).toBe(0);
		for (const issue of fixture.issues.filter((each) => each.claimed)) {
			const claimed = await m.run(["issue", "claim", issue.id, "--actor", "agent-a"], root);
			expect(claimed.code, claimed.stderr).toBe(0);
		}
		const all = success<IssueList>(await m.run(["issue", "list", "--json"], root)).data;
		expect(
			all.issues.map((issue) => [
				issue.id,
				issue.diagnostics.filter((d) => d.severity === "error"),
			]),
		).toEqual(fixture.issues.map((issue) => [issue.id, []]));
		for (const each of fixture.cases) {
			if (each.cycles !== undefined) writeCycles(root, each.cycles);
			const run = await m.run(["issue", "list", ...each.cli, "--json"], root);
			if (each.cycles !== undefined) writeCycles(root, fixture.records.cycles);
			if (each.cli_error !== undefined) {
				// The web lists nothing where `issue list` fails (`expected` is empty) and says why.
				expect(run.code, `${each.name}: ${run.stdout}${run.stderr}`).not.toBe(0);
				expect(failed(run).error.code, each.name).toBe(each.cli_error);
				expect(each.expected, each.name).toEqual([]);
				continue;
			}
			expect(run.code, `${each.name}: ${run.stdout}${run.stderr}`).toBe(0);
			const ids = success<IssueList>(run).data.issues.map((issue) => issue.id);
			expect(ids, each.name).toEqual(each.expected);
		}
		// Each saved view, run as it is saved (ADR 0031), with no warning.
		for (const [index, view] of fixture.views.entries()) {
			const run = await m.run(["issue", "list", "--view", `view-${index + 1}`, "--json"], root);
			expect(run.code, `${view.name}: ${run.stdout}${run.stderr}`).toBe(0);
			const listed = success<IssueList>(run);
			expect(listed.meta.warnings, view.name).toEqual([]);
			expect(
				listed.data.issues.map((issue) => issue.id),
				view.name,
			).toEqual(view.expected);
		}
	});
});
