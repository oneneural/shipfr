import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { BacklogImportReport, Outcome, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { planImport } from "../src/import-backlog.ts";
import { type BacklogFile, createShipfr } from "../src/index.ts";
import {
	descriptorText,
	issueText,
	MemoryBacklog,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

// The Backlog.md import's dry run (ADR 0017, SHIP-282.9): the mapping, checked byte for byte against the ADR's
// examples, and everything the report lists.

const ROOT = "/home/dana/ShipFR/shipfr";
const SOURCE = "/work/backlog";
const SHIP_UID = "019b4a2c-5f10-7000-8000-000000000001";
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const MTIME = "2026-12-03T10:00:00.000Z";

/** ADR 0017's examples, kept byte-equal to the ADR by the markdown package's format-v1-records test. */
const fixture = (name: string): string =>
	readFileSync(
		fileURLToPath(
			new URL(`../../markdown/test/fixtures/format-v1-records/${name}.md`, import.meta.url),
		),
		"utf8",
	);

const MOUNTS = [
	"documentation:",
	"  - key: docs",
	"    path: docs",
	"  - key: decisions",
	"    path: decisions",
];

const CONFIG = [
	'project_name: "ShipFR"',
	'default_status: "To Do"',
	'statuses: ["Backlog", "To Do", "In Progress", "Review", "Done"]',
	'labels: ["release", "docs"]',
	'date_format: "yyyy-mm-dd"',
	"default_port: 6422",
	'task_prefix: "SHIP"',
	"",
].join("\n");

/** A task file: the keys every task has, `extra` replacing any of them it names, then the body. */
const task = (id: string, extra: string[] = [], body = "\n## Description\n\nText.\n"): string => {
	const named = new Set(extra.flatMap((line) => /^([a-z_]+):/.exec(line)?.[1] ?? []));
	const defaults = [
		"status: Done",
		"assignee: []",
		"created_date: '2026-12-01T10:00:00Z'",
		"labels: []",
		"dependencies: []",
	].filter((line) => !named.has(line.slice(0, line.indexOf(":"))));
	return ["---", `id: ${id}`, `title: Task ${id}`, ...defaults, ...extra, "---", body].join("\n");
};

const MILESTONE = [
	"---",
	"id: m-0",
	'title: "M1 Offline delivery loop"',
	"---",
	"",
	"## Description",
	"",
	"Two projects, one linked issue and wiki page, three clients. Pass offline, stale-write, single-claim and rebuild checks.",
	"",
].join("\n");

const DOC = [
	"---",
	"id: doc-3",
	"title: Architecture and tech stack",
	"type: specification",
	"created_date: '2026-11-29T08:03:54Z'",
	"updated_date: '2026-12-02T13:05:48Z'",
	"---",
	"## Status",
	"",
	"Accepted direction for M1.",
	"",
].join("\n");

const DECISION = [
	"---",
	"id: decision-33",
	"title: The M1 offline run uses scripted agents with networking off",
	"date: '2026-12-02T11:39:50Z'",
	"status: accepted",
	"---",
	"## Context",
	"",
	"<!-- SECTION:CONTEXT:BEGIN -->",
	"",
	"SHIP-13 AC 3: the founder completes the doc-1 journey with networking disabled; a real coding agent needs the network.",
	"<!-- SECTION:CONTEXT:END -->",
	"",
	"## Decision",
	"",
	"<!-- SECTION:DECISION:BEGIN -->",
	'Founder, 2026-12-02: "Go with recommendation", answering the coordinator\'s eight questions on SHIP-12 and SHIP-13 (all A).',
	"<!-- SECTION:DECISION:END -->",
	"",
].join("\n");

/** The ADR's example source, with the records it links to. */
function adrSource(): Record<string, string> {
	return {
		"config.yml": CONFIG,
		"tasks/ship-13 - Parent.md": task("SHIP-13"),
		"tasks/ship-13.6 - Blocker.md": task("SHIP-13.6", ["parent_task_id: SHIP-13"]),
		"tasks/ship-13.7 - Prove-ShipFR-works-with-the-network-off-and-script-the-M1-journey.md":
			fixture("backlog-ship-13.7"),
		"milestones/m-0 - M1-Offline-delivery-loop.md": MILESTONE,
		"docs/doc-3 - Architecture-and-tech-stack.md": DOC,
		"decisions/decision-33 - The-M1-offline-run-uses-scripted-agents-with-networking-off.md":
			DECISION,
	};
}

function setup(
	files: Record<string, string> = adrSource(),
	options: { mounts?: string[]; key?: string; extra?: (content: MemoryContent) => void } = {},
) {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(SHIP_UID, options.key ?? "SHIP", "ShipFR", options.mounts ?? MOUNTS),
	);
	content.folder(`${ROOT}/docs`).folder(`${ROOT}/decisions`);
	options.extra?.(content);
	const backlog = new MemoryBacklog();
	backlog.folders.set(
		SOURCE,
		Object.entries(files).map(
			([path, text]): BacklogFile => ({ path, bytes: encoder.encode(text), modifiedAt: MTIME }),
		),
	);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: SHIP_UID, path: ROOT, added_at: "2026-12-03T16:00:00Z" }),
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		backlog,
	);
	return { ports, content, backlog, api: createShipfr(ports) };
}

const run = (api: ReturnType<typeof createShipfr>, folder = SOURCE) =>
	api.importBacklog({ scope: { cwd: ROOT }, folder, mode: "dry_run" });

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error, null, 2));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error("expected a failure");
	return outcome.error;
}

async function writes(ports: ReturnType<typeof setup>["ports"]): Promise<Map<string, string>> {
	const project = value(await createShipfr(ports).showProject({ cwd: ROOT }));
	const plan = value(
		await planImport(
			{ content: ports.content, backlog: ports.backlog },
			project,
			{ folder: SOURCE },
			ROOT,
		),
	);
	return new Map(plan.writes.map((w) => [w.path, decoder.decode(w.bytes)]));
}

describe("the Backlog.md import's plan", () => {
	it("writes ADR 0017's imported issue, milestone, decision and document byte for byte", async () => {
		const { ports } = setup();
		const files = await writes(ports);
		expect(
			files.get(".shipfr/issues/SHIP-13.7-prove-shipfr-works-with-the-network-off-and-script.md"),
		).toBe(fixture("SHIP-13.7-prove-shipfr-works-with-the-network-off-and-script"));
		expect(files.get(".shipfr/milestones/m-0-m1-offline-delivery-loop.md")).toBe(
			fixture("m-0-m1-offline-delivery-loop"),
		);
		expect(files.get("decisions/decision-33-the-m1-offline-run-uses-scripted-agents-with.md")).toBe(
			fixture("decision-33-the-m1-offline-run-uses-scripted-agents-with"),
		);
		expect(files.get("docs/doc-3-architecture-and-tech-stack.md")).toBe(
			fixture("doc-3-architecture-and-tech-stack"),
		);
	});

	it("writes the workflow file from config.yml's statuses, as ADR 0017's SHIP workflow states", async () => {
		const { ports } = setup();
		const workflow = (await writes(ports)).get(".shipfr/workflows/ship.md") ?? "";
		const front = (text: string): string => text.split("\n---\n")[0]?.split("states:\n")[1] ?? "";
		expect(front(workflow)).toBe(front(fixture("ship")));
		expect(workflow).toContain('name: "ShipFR delivery"');
	});

	it("reports the plan in order, with UIDs, statuses and modification times, and passes", async () => {
		const { api } = setup();
		const report = value(await run(api));
		expect(report.valid).toBe(true);
		expect(report.empty_target).toBe(true);
		expect(report.workflow).toBe(".shipfr/workflows/ship.md");
		expect(report.files.map((f) => [f.kind, f.path, f.uid, f.status, f.modified_at])).toStrictEqual(
			[
				["workflow", ".shipfr/workflows/ship.md", null, null, null],
				[
					"milestone",
					".shipfr/milestones/m-0-m1-offline-delivery-loop.md",
					"9c3839aa-0d33-5753-8e07-ddc8184c14c2",
					"open",
					null,
				],
				[
					"document",
					"docs/doc-3-architecture-and-tech-stack.md",
					null,
					null,
					"2026-12-02T13:05:48Z",
				],
				[
					"decision",
					"decisions/decision-33-the-m1-offline-run-uses-scripted-agents-with.md",
					null,
					"accepted",
					null,
				],
				[
					"task",
					".shipfr/issues/SHIP-13-task-ship-13.md",
					"5036aadd-7fd3-56a5-8f8e-137bccbf2ba4",
					"done",
					null,
				],
				[
					"task",
					".shipfr/issues/SHIP-13.6-task-ship-13-6.md",
					"1ee45219-b016-5d00-9a31-c53ed9a7a18f",
					"done",
					null,
				],
				[
					"task",
					".shipfr/issues/SHIP-13.7-prove-shipfr-works-with-the-network-off-and-script.md",
					"c9c586c2-8dda-5f90-9e1f-73c7ce7bc128",
					"done",
					"2026-12-02T20:38:48Z",
				],
			],
		);
		expect(report.statuses).toStrictEqual([
			{ from: "Backlog", to: "backlog" },
			{ from: "To Do", to: "todo" },
			{ from: "In Progress", to: "in_progress" },
			{ from: "Review", to: "review" },
			{ from: "Done", to: "done" },
		]);
		expect(report.counts.find((c) => c.kind === "task")).toStrictEqual({
			kind: "task",
			total: 3,
			statuses: { Done: 3 },
		});
		expect(report.counts.find((c) => c.kind === "decision")?.statuses).toStrictEqual({
			accepted: 1,
		});
		expect(report.files.at(-1)?.lossy).toStrictEqual([
			"file_name",
			"frontmatter_style",
			"section_markers",
			"criteria_ids",
			"headings_demoted",
			"updated_date",
			"ordinal",
			"modified_files",
		]);
		expect(report.lossy.find((l) => l.item === "config_settings")?.values).toStrictEqual([
			"date_format",
			"default_port",
		]);
		expect(report.fields).toContainEqual({
			kind: "task",
			from: "parent_task_id",
			to: "parent_uid",
			records: 2,
			kept: "changed",
		});
		expect(report.fields).toContainEqual({
			kind: "task",
			from: "## Implementation Plan",
			to: "body",
			records: 1,
			kept: "changed",
		});
		// Every issue of m-0 is done: it imports open, and is listed for a person to close.
		expect(report.finished_milestones).toStrictEqual(["m-0"]);
		expect(report.source).toMatchObject({
			folder: SOURCE,
			files: 7,
			project_name: "ShipFR",
			task_prefix: "SHIP",
		});
	});

	it("plans the same twice", async () => {
		const { ports, api } = setup();
		expect(value(await run(api))).toStrictEqual(value(await run(api)));
		expect(await writes(ports)).toStrictEqual(await writes(ports));
	});

	it("never writes the project or the source", async () => {
		const { api, content, backlog } = setup();
		const before = JSON.stringify(
			[...(backlog.folders.get(SOURCE) ?? [])].map((f) => [f.path, [...f.bytes]]),
		);
		value(await run(api));
		expect(content.writes).toBe(0);
		expect(content.issueCreates).toStrictEqual([]);
		expect(content.plans).toStrictEqual([]);
		expect(
			JSON.stringify([...(backlog.folders.get(SOURCE) ?? [])].map((f) => [f.path, [...f.bytes]])),
		).toBe(before);
	});
});

describe("what the dry run reports", () => {
	it("refuses a heading demotion can't reverse, naming its line (ADR 0017 call 6)", async () => {
		const body = [
			"",
			"## Implementation Plan",
			"",
			"<!-- SECTION:PLAN:BEGIN -->",
			"# Top level",
			"###### Deepest",
			"<!-- SECTION:PLAN:END -->",
			"",
		].join("\n");
		const { api } = setup({ ...adrSource(), "tasks/ship-14 - X.md": task("SHIP-14", [], body) });
		const failed = error(await run(api));
		expect(failed.code).toBe("import.records_invalid");
		const report = failed.details?.report as BacklogImportReport;
		expect(report.valid).toBe(false);
		expect(report.invalid).toStrictEqual([
			expect.objectContaining({
				record: "SHIP-14",
				source: "tasks/ship-14 - X.md",
				diagnostics: [
					expect.objectContaining({ code: "import.heading_unmovable", line: 14 }),
					expect.objectContaining({ code: "import.heading_unmovable", line: 15 }),
				],
			}),
		]);
	});

	it("refuses a status no state maps, with the report", async () => {
		const { api } = setup({
			...adrSource(),
			"config.yml": CONFIG.replace('"Review", "Done"', '"QA", "Done"'),
		});
		const failed = error(await run(api));
		expect(failed.code).toBe("import.unmapped_status");
		expect(failed.details?.statuses).toStrictEqual(["QA"]);
		expect((failed.details as { report: BacklogImportReport }).report.workflow).toBeNull();
	});

	it("maps statuses onto the project's own workflow by label when it has one", async () => {
		const workflow = [
			"---",
			"schema_version: 1",
			"name: Mine",
			"states:",
			"  - { slug: idea, label: Backlog, category: backlog, next: [doing] }",
			"  - { slug: ready, label: To Do, category: unstarted, next: [doing] }",
			"  - { slug: doing, label: In Progress, category: started, next: [check] }",
			"  - { slug: check, label: Review, category: review, next: [shipped] }",
			"  - { slug: shipped, label: Done, category: done, next: [ready] }",
			"  - { slug: dropped, label: Dropped, category: canceled, next: [idea] }",
			"---",
			"",
		].join("\n");
		const { api } = setup(adrSource(), {
			mounts: [...MOUNTS, "workflow: mine.md"],
			extra: (content) => content.workflow(ROOT, "mine.md", workflow),
		});
		const report = value(await run(api));
		expect(report.workflow).toBeNull();
		expect(report.statuses.find((s) => s.from === "Done")?.to).toBe("shipped");
		expect(report.files.every((f) => f.kind !== "workflow")).toBe(true);
	});

	it("lists unresolved links, task references and workspace paths, and whether each is a document", async () => {
		const { api } = setup(
			{
				...adrSource(),
				"tasks/ship-20 - Links.md": task("SHIP-20", [
					"milestone: m-9",
					"parent_task_id: SHIP-99",
					"dependencies:",
					"  - SHIP-13",
					"  - SHIP-98",
					"references:",
					"  - SHIP-13.6",
					"  - docs/research/brief.md",
					"  - docs/design/wireframe.svg",
					"  - decision-77",
					"documentation:",
					"  - doc-3",
				]),
			},
			{ extra: (content) => content.document(ROOT, "docs/research/brief.md", "# Brief\n") },
		);
		const report = value(await run(api));
		expect(report.unresolved).toStrictEqual([
			{ record: "SHIP-20", field: "parent_task_id", value: "SHIP-99" },
			{ record: "SHIP-20", field: "milestone", value: "m-9" },
			{ record: "SHIP-20", field: "dependencies", value: "SHIP-98" },
			{ record: "SHIP-20", field: "references", value: "decision-77" },
		]);
		expect(report.references).toStrictEqual([
			{
				record: "SHIP-20",
				field: "references",
				value: "docs/research/brief.md",
				resolves: true,
				document: "docs/research/brief.md",
			},
			{
				record: "SHIP-20",
				field: "references",
				value: "docs/design/wireframe.svg",
				resolves: false,
				document: null,
			},
		]);
		const planned = report.files.find((f) => f.id === "SHIP-20");
		expect(planned?.lossy).toContain("task_references");
	});

	it("lists what the project already holds that the plan collides with", async () => {
		const { api } = setup(adrSource(), {
			extra: (content) => {
				content.issue(
					ROOT,
					"SHIP-13-existing.md",
					issueText(13, { id: '"SHIP-13"', project_uid: `"${SHIP_UID}"` }),
				);
				content.document(
					ROOT,
					"docs/doc-3-architecture-and-tech-stack.md",
					"---\nid: doc-3\ntitle: X\n---\n",
				);
				content.workflow(ROOT, "ship.md", "not a workflow");
				content.milestone(
					ROOT,
					"m-0-existing.md",
					`---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-0000000000e0"\nid: m-0\nproject_uid: "${SHIP_UID}"\ntitle: Existing\nstatus: open\n---\n`,
				);
			},
		});
		const report = value(await run(api));
		expect(report.empty_target).toBe(false);
		expect(report.collisions).toStrictEqual([
			{
				kind: "workflow_file",
				value: "ship.md",
				path: ".shipfr/workflows/ship.md",
				existing: ".shipfr/workflows/ship.md",
			},
			{
				kind: "milestone_id",
				value: "m-0",
				path: ".shipfr/milestones/m-0-m1-offline-delivery-loop.md",
				existing: ".shipfr/milestones/m-0-existing.md",
			},
			{
				kind: "document_path",
				value: "docs/doc-3-architecture-and-tech-stack.md",
				path: "docs/doc-3-architecture-and-tech-stack.md",
				existing: "docs/doc-3-architecture-and-tech-stack.md",
			},
			{
				kind: "issue_id",
				value: "SHIP-13",
				path: ".shipfr/issues/SHIP-13-task-ship-13.md",
				existing: ".shipfr/issues/SHIP-13-existing.md",
			},
		]);
	});

	it("replaces another key and keeps the original ID, maps archived tasks and drafts, and @ assignees", async () => {
		const { api, ports } = setup(
			{
				"config.yml": CONFIG.replace('task_prefix: "SHIP"', 'task_prefix: "task"'),
				"tasks/task-1 - One.md": task("task-1", ["assignee:", "  - '@ship-cl'"]),
				"archive/tasks/task-2 - Two.md": task("task-2").replace("status: Done", "status: To Do"),
				"drafts/task-3 - Three.md": task("task-3").replace("status: Done", "status: Draft"),
			},
			{ key: "ATL" },
		);
		const report = value(await run(api));
		expect(
			report.files.filter((f) => f.kind !== "workflow").map((f) => [f.id, f.kind, f.status]),
		).toStrictEqual([
			["ATL-1", "task", "done"],
			["ATL-2", "archived_task", "canceled"],
			["ATL-3", "draft", "backlog"],
		]);
		const files = await writes(ports);
		const one = files.get(".shipfr/issues/ATL-1-task-task-1.md") ?? "";
		expect(one).toContain('assignee: "ship-cl"');
		expect(one).toContain('    id: "task-1"\n    assignee:\n      - "@ship-cl"');
		const two = files.get(".shipfr/issues/ATL-2-task-task-2.md") ?? "";
		expect(two).toContain('    id: "task-2"\n    archived: true\n    status: "To Do"');
		const three = files.get(".shipfr/issues/ATL-3-task-task-3.md") ?? "";
		expect(three).toContain('    draft: true\n    status: "Draft"');
		expect(report.lossy.map((l) => l.item)).toEqual(
			expect.arrayContaining(["id_key", "assignee", "archived", "draft"]),
		);
	});

	it("refuses records without a mount, duplicate IDs and files that aren't records", async () => {
		const { api } = setup(
			{
				...adrSource(),
				"tasks/ship-13 - Again.md": task("SHIP-13"),
				"tasks/broken.md": "no frontmatter\n",
			},
			{ mounts: [] },
		);
		const report = error(await run(api)).details?.report as BacklogImportReport;
		const codes = report.invalid.map((r) => [r.source, r.diagnostics.map((d) => d.code)]);
		expect(codes).toEqual(
			expect.arrayContaining([
				["tasks/broken.md", ["import.source_invalid", "refused.no_frontmatter"]],
				["docs/doc-3 - Architecture-and-tech-stack.md", ["import.mount_missing"]],
				[
					"decisions/decision-33 - The-M1-offline-run-uses-scripted-agents-with-networking-off.md",
					["import.mount_missing"],
				],
				["tasks/ship-13 - Parent.md", ["import.duplicate_id"]],
				["tasks/ship-13 - Again.md", ["import.duplicate_id"]],
			]),
		);
	});

	it("lists a record ShipFR's own rules refuse with their diagnostics", async () => {
		const { api } = setup({
			...adrSource(),
			"tasks/ship-30 - Bad.md": task("SHIP-30", ["type: Feature"]),
		});
		const report = error(await run(api)).details?.report as BacklogImportReport;
		expect(report.invalid).toStrictEqual([
			expect.objectContaining({
				record: "SHIP-30",
				diagnostics: [expect.objectContaining({ code: "validation.bad_value", key: "type" })],
			}),
		]);
	});

	it("says why a folder can't be imported", async () => {
		const { api } = setup({ "tasks/ship-1 - X.md": task("SHIP-1") });
		expect(error(await run(api))).toMatchObject({
			code: "import.source_invalid",
			details: { reason: "not_backlog" },
		});
		expect(error(await run(api, "/nowhere"))).toMatchObject({
			code: "import.source_invalid",
			details: { reason: "missing" },
		});
		const bad = setup({ "config.yml": "statuses: [a\n" });
		expect(error(await run(bad.api)).code).toBe("import.source_invalid");
		expect(
			error(
				await bad.api.importBacklog({
					scope: { cwd: ROOT },
					folder: SOURCE,
					mode: "apply" as "dry_run",
				}),
			).code,
		).toBe("invalid_input");
	});
});
