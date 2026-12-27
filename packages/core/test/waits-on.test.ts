import type { IssueListItem, Outcome } from "@shipfr/contracts";
import { describe, expect, it, vi } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// SHIP-433.3: a list's row names the prerequisites that are still open (`waits_on`), judged by the rule ready work and
// the move gate use (ADR 0013). It says nothing of an issue in another project that is archived, gone or unreadable.

const ATL = "/dev/atlas";
const WEB = "/dev/web";
const OLD = "/dev/old";
const GONE = "/dev/gone";
const WEB_UID = "019b3fa1-2ce8-7000-8000-000000000200";
const OLD_UID = "019b3fa1-2ce8-7000-8000-000000000500";
const GONE_UID = "019b3fa1-2ce8-7000-8000-000000000300";
const LOST_UID = "019b3fa1-2ce8-7000-8000-000000000400";
const added_at = "2026-11-01T09:00:00Z";

const atl = (n: number, status: string, waits: readonly string[] = []): string =>
	issueText(n, { status }, waits.length === 0 ? [] : ["blocked_by:", ...waits]);
const here = (n: number): string => `  - ${uid(n)}`;
const there = (project: string, n: number): string =>
	`  - project_uid: ${project}\n    issue_uid: ${uid(n)}`;
const other = (key: string, project: string, n: number, status: string): string =>
	issueText(n, { id: `"${key}-${n}"`, project_uid: `"${project}"`, status });

/** Atlas's issues, beside Web (open to read), an archived project and one whose folder is gone. */
function workspace(issues: Record<number, string>, workflow = "simple") {
	const content = new MemoryContent()
		.descriptor(ATL, descriptorText(ATLAS_UID, "ATL", "Atlas", [`workflow: ${workflow}`]))
		.descriptor(WEB, descriptorText(WEB_UID, "WEB", "Web"))
		.descriptor(OLD, descriptorText(OLD_UID, "OLD", "Old"));
	for (const [n, text] of Object.entries(issues)) content.issue(ATL, `ATL-${n}-x.md`, text);
	content
		.issue(WEB, "WEB-201-x.md", other("WEB", WEB_UID, 201, "todo"))
		.issue(WEB, "WEB-202-x.md", other("WEB", WEB_UID, 202, "done"))
		.issue(WEB, "WEB-203-x.md", other("WEB", WEB_UID, 203, "canceled"))
		.issue(OLD, "OLD-501-x.md", other("OLD", OLD_UID, 501, "todo"))
		.issue(OLD, "OLD-502-x.md", other("OLD", OLD_UID, 502, "done"));
	const registry = new MemoryRegistry().with(
		{ uid: ATLAS_UID, path: ATL, added_at },
		{ uid: WEB_UID, path: WEB, added_at },
		{ uid: OLD_UID, path: OLD, added_at, archived_at: "2026-12-01T09:00:00Z" },
		{ uid: GONE_UID, path: GONE, added_at },
	);
	const api = createShipfr(memoryPorts(content, registry));
	const scope = { cwd: ATL };
	return { content, api, scope };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

const waitsOf = (issues: readonly IssueListItem[]): Record<string, unknown> =>
	Object.fromEntries(issues.map((issue) => [issue.id, issue.waits_on]));

describe("what a list's row waits on", () => {
	it("names each open prerequisite of its project once, in file order, and has no field when none is open", async () => {
		const t = workspace({
			1: atl(1, "todo", [here(3), here(2), here(3), here(4), here(5)]),
			2: atl(2, "in_progress"),
			3: atl(3, "todo"),
			4: atl(4, "done"),
			5: atl(5, "canceled"),
			6: atl(6, "todo", [here(4), here(5)]),
		});
		const { issues } = value(await t.api.listIssues({ scope: t.scope }));
		expect(waitsOf(issues)["ATL-1"]).toStrictEqual([
			{ uid: uid(3), id: "ATL-3" },
			{ uid: uid(2), id: "ATL-2" },
		]);
		for (const issue of issues) if (issue.id !== "ATL-1") expect("waits_on" in issue).toBe(false);
	});

	it("counts an entry that names no issue as open, without an ID", async () => {
		const t = workspace({ 1: atl(1, "todo", [here(99)]) });
		const { issues } = value(await t.api.listIssues({ scope: t.scope }));
		expect(waitsOf(issues)).toStrictEqual({ "ATL-1": [{ uid: uid(99), id: null }] });
	});

	it("names another project's open issue, and only counts one that is archived, gone or unreadable", async () => {
		const t = workspace({
			1: atl(1, "todo", [
				there(WEB_UID, 201),
				there(WEB_UID, 202),
				there(WEB_UID, 203),
				there(WEB_UID, 299),
				there(OLD_UID, 501),
				there(OLD_UID, 502),
				there(GONE_UID, 301),
				there(LOST_UID, 401),
			]),
		});
		const { issues } = value(await t.api.listIssues({ scope: t.scope }));
		expect(waitsOf(issues)).toStrictEqual({
			"ATL-1": [
				{ uid: uid(201), id: "WEB-201", project_uid: WEB_UID },
				{ uid: uid(299), id: null, project_uid: WEB_UID },
				{ uid: uid(501), id: null, project_uid: OLD_UID },
				{ uid: uid(301), id: null, project_uid: GONE_UID },
				{ uid: uid(401), id: null, project_uid: LOST_UID },
			],
		});
		expect(JSON.stringify(issues)).not.toContain("OLD-501");
	});

	it("says nothing on an issue that is itself done or canceled, or while the workflow is invalid", async () => {
		const issues = {
			1: atl(1, "done", [here(3)]),
			2: atl(2, "canceled", [here(3)]),
			3: atl(3, "todo"),
			4: atl(4, "todo", [here(3)]),
		};
		const t = workspace(issues);
		const listed = value(await t.api.listIssues({ scope: t.scope })).issues;
		expect(listed.filter((issue) => "waits_on" in issue).map((issue) => issue.id)).toStrictEqual([
			"ATL-4",
		]);
		const broken = workspace(issues, "nowhere");
		const shown = value(await broken.api.listIssues({ scope: broken.scope })).issues;
		expect(shown.some((issue) => "waits_on" in issue)).toBe(false);
	});

	it("agrees with ready work and `issue show` on what is still open", async () => {
		const entries = [
			here(20),
			here(21),
			here(22),
			here(99),
			there(WEB_UID, 201),
			there(WEB_UID, 202),
			there(WEB_UID, 203),
			there(WEB_UID, 299),
			there(OLD_UID, 501),
			there(OLD_UID, 502),
			there(GONE_UID, 301),
			there(LOST_UID, 401),
		];
		const issues: Record<number, string> = {
			20: atl(20, "in_progress"),
			21: atl(21, "done"),
			22: atl(22, "canceled"),
		};
		// One issue per entry, and one that waits on nothing.
		entries.forEach((entry, i) => {
			issues[i + 1] = atl(i + 1, "todo", [entry]);
		});
		issues[13] = atl(13, "todo");
		const t = workspace(issues);
		const listed = value(await t.api.listIssues({ scope: t.scope })).issues;
		const ready = new Set(
			value(await t.api.readyIssues({ scope: t.scope, limit: 100 })).issues.map(({ id }) => id),
		);
		const states = value(await t.api.listIssues({ scope: t.scope })).states;
		const finished = new Set(
			states.filter((s) => s.category === "done" || s.category === "canceled").map((s) => s.slug),
		);
		for (const issue of listed.filter(({ status }) => status === "todo")) {
			const { blockers } = value(
				await t.api.showIssue({ scope: t.scope, ref: issue.id as string }),
			);
			const open = blockers.filter((b) => !(b.done ?? finished.has(b.status ?? "")));
			expect(
				(issue.waits_on ?? []).map((wait) => wait.uid),
				`${issue.id} in issue show`,
			).toStrictEqual(open.map((b) => b.uid));
			expect(issue.waits_on === undefined, `${issue.id} in ready work`).toBe(
				ready.has(issue.id as string),
			);
		}
		expect([...ready].sort()).toStrictEqual(
			["ATL-10", "ATL-13", "ATL-2", "ATL-3", "ATL-6", "ATL-7"].sort(),
		);
	});

	it("is on Home's rows too", async () => {
		const t = workspace({
			1: atl(1, "todo", [here(2), there(WEB_UID, 201)]),
			2: atl(2, "todo"),
		});
		const home = value(await t.api.projectHome({ scope: t.scope }));
		expect(waitsOf(home.issues)["ATL-1"]).toStrictEqual([
			{ uid: uid(2), id: "ATL-2" },
			{ uid: uid(201), id: "WEB-201", project_uid: WEB_UID },
		]);
	});

	it("reads another project once, and only when a row that isn't finished names it", async () => {
		const t = workspace({
			1: atl(1, "todo", [there(WEB_UID, 201)]),
			2: atl(2, "todo", [there(WEB_UID, 202)]),
			3: atl(3, "done", [there(OLD_UID, 501)]),
		});
		const read = vi.spyOn(t.content, "readIssueFile");
		const others = (): string[] =>
			read.mock.calls.map(([root, name]) => `${root}/${name}`).filter((p) => !p.startsWith(ATL));
		value(await t.api.listIssues({ scope: t.scope }));
		expect(others().sort()).toStrictEqual([
			`${WEB}/WEB-201-x.md`,
			`${WEB}/WEB-202-x.md`,
			`${WEB}/WEB-203-x.md`,
		]);
		read.mockClear();
		value(await t.api.projectHome({ scope: t.scope }));
		expect(others().filter((path) => path.startsWith(WEB))).toHaveLength(3);
		read.mockClear();
		value(await t.api.listIssues({ scope: t.scope, status: ["done"] }));
		expect(others()).toStrictEqual([]);
	});
});
