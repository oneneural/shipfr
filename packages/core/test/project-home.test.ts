import { fileURLToPath } from "node:url";
import {
	type ClaimHolder,
	EXECUTION_LIST_MAX,
	type ExecutionSummary,
	type Outcome,
	PROJECT_HOME_ROWS,
	type ProjectHome,
	type ShipfrApi,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	RESEARCH_UID,
	uid,
} from "./memory-ports.ts";

// SHIP-410.2: what Home shows of a project, in one read. It carries less than the three reads Home made before (the
// whole list, the ready work, the ended executions) and must show the same: the two are compared here row by row, and
// written side by side to fixtures/project-home.json, which the web app's test shows through Home's own rules
// (apps/web/test/home-reads.test.ts). `pnpm vitest run --project core project-home -u` writes the file again.

const ATLAS = "/dev/atlas";
const STUDIO = "/dev/studio";
const STUDIO_UID = "019b3fa1-2ce8-7000-8000-000000000003";
const BROKEN_UID = "019b3fa1-2ce8-7000-8000-000000000004";
const GONE_UID = "019b3fa1-2ce8-7000-8000-000000000005";
const MINUTE = 60_000;
const START = Date.parse("2026-12-20T10:00:00.000Z");
const FIXTURE = fileURLToPath(new URL("./fixtures/project-home.json", import.meta.url));

const WORKFLOW = `---
schema_version: 1
name: "Delivery"
states:
  - slug: ideas
    label: "Ideas"
    category: backlog
    next: [ready, dropped]
  - slug: ready
    label: "Ready"
    category: unstarted
    next: [building, dropped]
  - slug: building
    label: "Building"
    category: started
    next: [checking, dropped]
  - slug: checking
    label: "Checking"
    category: review
    next: [shipped, building]
  - slug: shipped
    label: "Shipped"
    category: done
    next: [ready]
  - slug: dropped
    label: "Dropped"
    category: canceled
    next: [ideas]
---
`;

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function executionText(n: number, changes: Record<string, string> = {}): string {
	const keys = {
		schema_version: "1",
		uid: `"${uid(9000 + n)}"`,
		id: `"ATL-${n}-e1"`,
		project_uid: `"${ATLAS_UID}"`,
		issue_uid: `"${uid(n)}"`,
		actor: '"dana"',
		via: '"cli"',
		generation: "1",
		started_at: '"2026-11-01T08:00:00Z"',
		ended_at: '"2026-11-01T09:00:00Z"',
		outcome: "expired",
		...changes,
	};
	return ["---", ...Object.entries(keys).map(([key, v]) => `${key}: ${v}`), "---", ""].join("\n");
}

function setup(content = new MemoryContent(), registry = new MemoryRegistry()) {
	content
		.descriptor(ATLAS, descriptorText(ATLAS_UID, "ATL", "Atlas", ["workflow: delivery.md"]))
		.workflow(ATLAS, "delivery.md", WORKFLOW);
	registry.with({ uid: ATLAS_UID, path: ATLAS, added_at: "2026-11-01T09:00:00Z" });
	const ports = memoryPorts(content, registry);
	let now = START;
	let next = 0x5000;
	const api: ShipfrApi = createShipfr({
		...ports,
		clock: { now: () => new Date(now) },
		ids: { uuid: () => uid(next++) },
	});
	const holder = (actor: string): ClaimHolder => ({
		token: actor.padEnd(43, "x"),
		actor,
		via: "cli",
	});
	const t = {
		content,
		ports,
		api,
		now: () => now,
		tick: (minutes: number) => {
			now += minutes * MINUTE;
		},
		put: (n: number, changes: Record<string, string | null> = {}, lines: string[] = []) => {
			content.issue(ATLAS, `ATL-${n}-i.md`, issueText(n, { status: "ready", ...changes }, lines));
			return t;
		},
		start: async (ref: string, lease_minutes: number, actor = "dana") =>
			value(
				await api.startExecution({
					scope: { cwd: ATLAS },
					ref,
					holder: holder(actor),
					lease_minutes,
				}),
			),
		release: async (ref: string, actor = "dana") =>
			value(await api.releaseClaim({ scope: { cwd: ATLAS }, ref, holder: holder(actor) })),
		home: async (cwd = ATLAS): Promise<ProjectHome> =>
			value(await api.projectHome({ scope: { cwd } })),
	};
	return t;
}

/** Every ended execution of a project, all pages. */
async function endedOf(api: ShipfrApi, cwd: string): Promise<readonly ExecutionSummary[]> {
	const ask = { scope: { cwd }, live: false, limit: EXECUTION_LIST_MAX };
	let page = value(await api.listExecutions(ask));
	const all = [...page.executions];
	while (page.next_cursor !== null) {
		page = value(await api.listExecutions({ ...ask, cursor: page.next_cursor }));
		all.push(...page.executions);
	}
	return all;
}

/** Atlas, in a workflow of its own with a bit of everything Home judges; Studio; an archived, a broken and a gone one. */
async function workspace() {
	const content = new MemoryContent()
		.descriptor(STUDIO, descriptorText(STUDIO_UID, "STU", "Studio"))
		.descriptor("/dev/research", descriptorText(RESEARCH_UID, "RES", "Research"))
		.descriptor(
			"/dev/broken",
			descriptorText(BROKEN_UID, "BRK", "Broken").replace('"BRK"', '"b!"'),
		);
	const studio = (n: number, status: string, lines: string[] = []) =>
		content.issue(
			STUDIO,
			`STU-${n}-i.md`,
			issueText(
				n,
				{ uid: `"${uid(700 + n)}"`, id: `"STU-${n}"`, project_uid: `"${STUDIO_UID}"`, status },
				lines,
			),
		);
	studio(1, "todo", ['priority: "urgent"']);
	studio(2, "done");
	studio(3, "review");
	content.issue(
		"/dev/research",
		"RES-1-i.md",
		issueText(1, {
			uid: `"${uid(801)}"`,
			id: '"RES-1"',
			project_uid: `"${RESEARCH_UID}"`,
			status: "review",
		}),
	);
	const added_at = "2026-11-01T09:00:00Z";
	const registry = new MemoryRegistry().with(
		{ uid: STUDIO_UID, path: STUDIO, added_at },
		{
			uid: RESEARCH_UID,
			path: "/dev/research",
			added_at,
			archived_at: "2026-12-01T10:00:00Z",
		},
		{ uid: BROKEN_UID, path: "/dev/broken", added_at },
		{ uid: GONE_UID, path: "/dev/gone", added_at },
	);
	const t = setup(content, registry);
	const person = ['blocked_type: "decision"', 'blocked_owner: "Kim"', 'blocked_reason: "Two ways"'];
	for (const n of [1, 2, 5, 6, 7, 8, 14, 15]) t.put(n);
	t.put(3, { blocked: "true" }, person)
		.put(4, { status: "checking" })
		.put(9, { status: "shipped", blocked: "true" }, person)
		.put(10, { status: "dropped" })
		.put(11, { status: "nowhere" })
		.put(12, { status: "ideas", title: null });
	// More ready work than a section shows, and Done issues, some changed last and some long ago.
	for (let n = 20; n < 31; n++) t.put(n, { priority: n % 3 === 0 ? "high" : null });
	for (let n = 40; n < 53; n++) {
		t.put(n, { status: "shipped" });
		if (n < 47) t.content.modified(ATLAS, `ATL-${n}-i.md`, `2026-12-1${n - 40}T10:00:00.000Z`);
	}

	// ATL-7 and ATL-8 end with a claim that ran out, then get new IDs: ATL-7's old one now names a Done issue.
	await t.start("ATL-7", 1);
	await t.start("ATL-8", 1);
	await t.start("ATL-2", 1);
	await t.start("ATL-6", 1);
	await t.start("ATL-14", 1);
	await t.start("ATL-15", 1);
	t.tick(5);
	for (const [old, id] of [
		[7, 107],
		[8, 108],
	] as const) {
		t.content.issues.get(ATLAS)?.delete(`ATL-${old}-i.md`);
		t.put(old, { id: `"ATL-${id}"`, status: "building" });
		const text = t.content.issueBytes(ATLAS, `ATL-${old}-i.md`);
		t.content.issues.get(ATLAS)?.delete(`ATL-${old}-i.md`);
		t.content.issue(ATLAS, `ATL-${id}-i.md`, text);
	}
	t.content.issue(
		ATLAS,
		"ATL-7-taken.md",
		issueText(207, { id: '"ATL-7"', status: "shipped", title: '"Took the ID"' }),
	);
	// ATL-14 is held again; ATL-15's next claim was let go, so nobody's ran out last.
	await t.start("ATL-14", 60, "kim");
	await t.start("ATL-15", 60, "kim");
	t.tick(1);
	await t.release("ATL-15", "kim");
	await t.start("ATL-1", 30);
	await t.start("ATL-5", 90);
	t.put(5, { status: "shipped" })
		.put(6, { status: "shipped" })
		.put(2, { status: "building" })
		.put(1, { status: "building" });
	return t;
}

const isOpen = (home: ProjectHome, status: string | null): boolean =>
	!["done", "canceled"].includes(home.states.find((s) => s.slug === status)?.category ?? "");

describe("projectHome", () => {
	it("carries what Home showed from the list, the ready work and the ended executions", async () => {
		const t = await workspace();
		const projects = value(await t.api.listProjects()).projects;
		const reads: Record<string, unknown> = {};
		for (const cwd of [ATLAS, STUDIO]) {
			const list = value(await t.api.listIssues({ scope: { cwd } }));
			const ready = value(await t.api.readyIssues({ scope: { cwd }, limit: PROJECT_HOME_ROWS }));
			const ended = await endedOf(t.api, cwd);
			const home = await t.home(cwd);

			expect(home.states).toStrictEqual(list.states);
			expect(home.changed_total).toBe(list.issues.length);
			// Rows as the list gives them, in its order, and none that matters left out.
			const carried = new Set(home.issues.map((issue) => issue.uid));
			expect(home.issues).toStrictEqual(list.issues.filter((issue) => carried.has(issue.uid)));
			const last = [...list.issues]
				.sort((a, b) => Date.parse(b.updated_at ?? "") - Date.parse(a.updated_at ?? ""))
				.slice(0, PROJECT_HOME_ROWS);
			const wanted = list.issues.filter(
				(issue) => isOpen(home, issue.status) || issue.blocked || last.includes(issue),
			);
			expect(home.issues).toStrictEqual(wanted);
			expect([home.ready, home.ready_total, home.ready_error]).toStrictEqual([
				ready.issues,
				ready.ready,
				null,
			]);
			const open = new Set(
				list.issues.filter((issue) => isOpen(home, issue.status)).map((issue) => issue.uid),
			);
			expect(home.ended).toStrictEqual(ended.filter((one) => open.has(one.issue.uid)));
			reads[home.project.uid] = {
				before: { issues: list.issues, ready: ready.issues, ready_total: ready.ready, ended },
				home,
			};
		}
		const atlas = await t.home();
		expect(atlas.issues.length).toBeLessThan(atlas.changed_total);
		// The renumbered issues keep the executions named for their old IDs.
		expect(new Set(atlas.ended?.map((one) => one.id))).toStrictEqual(
			new Set(["ATL-2-e1", "ATL-7-e1", "ATL-8-e1", "ATL-14-e1", "ATL-15-e1", "ATL-15-e2"]),
		);
		await expect(
			`${JSON.stringify({ now: new Date(t.now()).toISOString(), projects, reads }, null, "\t")}\n`,
		).toMatchFileSnapshot(FIXTURE);
	});

	it("reads each issue file once, and only the executions that may be an open issue's", async () => {
		const t = setup();
		t.put(1, { status: "building" });
		for (let n = 2; n < 6; n++) t.put(n, { status: "shipped" });
		for (let n = 1; n < 8; n++) t.content.execution(ATLAS, `ATL-${n}-e1.md`, executionText(n));
		t.content.issueReads.length = 0;
		const executionReads: string[] = [];
		const read = t.content.readExecutionFile.bind(t.content);
		t.content.readExecutionFile = async (root, name) => {
			executionReads.push(name);
			return read(root, name);
		};
		const home = await t.home();
		expect([...t.content.issueReads].sort()).toStrictEqual(
			[1, 2, 3, 4, 5].map((n) => `ATL-${n}-i.md`),
		);
		// ATL-6 and ATL-7 name no issue now, so they may be an open one's old ID.
		expect(executionReads.sort()).toStrictEqual(["ATL-1-e1.md", "ATL-6-e1.md", "ATL-7-e1.md"]);
		expect(home.ended?.map((one) => one.id)).toStrictEqual(["ATL-1-e1"]);
	});

	it("finds a claim that ran out however many executions ended since", async () => {
		const t = setup();
		t.put(1, { status: "building" }).put(2, { status: "shipped" });
		t.content.execution(ATLAS, "ATL-1-e1.md", executionText(1));
		for (let n = 1; n <= EXECUTION_LIST_MAX + 5; n++) {
			t.content.execution(
				ATLAS,
				`ATL-2-e${n}.md`,
				executionText(2, {
					uid: `"${uid(20_000 + n)}"`,
					id: `"ATL-2-e${n}"`,
					generation: String(n),
					started_at: '"2026-12-01T08:00:00Z"',
					ended_at: '"2026-12-01T09:00:00Z"',
					outcome: "submitted",
				}),
			);
		}
		const newest = value(
			await t.api.listExecutions({ scope: { cwd: ATLAS }, live: false, limit: EXECUTION_LIST_MAX }),
		);
		expect(newest.executions.map((one) => one.id)).not.toContain("ATL-1-e1");
		expect((await t.home()).ended).toMatchObject([{ id: "ATL-1-e1", state: "expired" }]);
	});

	it("still lists the issues when the workflow is invalid or the executions can't be read, and says so", async () => {
		const t = setup();
		t.put(1, { status: "building" }).put(2);
		t.content.workflow(
			ATLAS,
			"delivery.md",
			WORKFLOW.replace("category: unstarted", "category: x"),
		);
		t.content.listExecutionFiles = async () => ({ kind: "unreadable", message: "EACCES" });
		const home = await t.home();
		expect(home.issues.map((issue) => issue.id)).toStrictEqual(["ATL-1", "ATL-2"]);
		expect(home).toMatchObject({
			states: [],
			ready: null,
			ready_total: null,
			ready_error: { code: "workflow.invalid" },
			ended: null,
			ended_error: { code: "io.failure" },
		});
	});

	it("fails, never empty, when the issues or the project can't be read", async () => {
		const t = await workspace();
		t.content.unlistable.set(ATLAS, "EACCES");
		expect(await t.api.projectHome({ scope: { cwd: ATLAS } })).toMatchObject({
			ok: false,
			error: { code: "io.failure" },
		});
		for (const project of ["b!", GONE_UID]) {
			const refused = await t.api.projectHome({ scope: { cwd: "/", project } });
			expect(refused.ok).toBe(false);
		}
	});

	it("offers no ready work in an archived project, as `issue ready` doesn't", async () => {
		const t = await workspace();
		const scope = { cwd: "/", project: RESEARCH_UID };
		const home = await t.api.projectHome({ scope });
		const ready = await t.api.readyIssues({ scope });
		if (!home.ok || !ready.ok) throw new Error("both answer");
		expect([home.value.ready, home.value.ready_total]).toStrictEqual([[], 0]);
		expect(home.warnings).toStrictEqual(ready.warnings);
		expect(ready.warnings).toHaveLength(1);
	});
});
