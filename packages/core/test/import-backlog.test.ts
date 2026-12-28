import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
	type BacklogImportApplied,
	type BacklogImportCheck,
	type BacklogImportReport,
	DEFAULT_LIMITS,
	type ImportInvalidRecord,
	type Outcome,
	type ShipfrError,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { kindOf } from "../src/backlog-source.ts";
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

const run = async (
	api: ReturnType<typeof createShipfr>,
	folder = SOURCE,
): Promise<Outcome<BacklogImportReport>> =>
	(await api.importBacklog({
		scope: { cwd: ROOT },
		folder,
		mode: "dry_run",
	})) as Outcome<BacklogImportReport>;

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
			"## Step",
			"###### Deepest",
			"<!-- SECTION:PLAN:END -->",
			"",
			"## Implementation Notes",
			"",
			"<!-- SECTION:NOTES:BEGIN -->",
			"# Top level",
			"##### Five",
			"<!-- SECTION:NOTES:END -->",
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
					expect.objectContaining({ code: "import.heading_unmovable", line: 15 }),
					// A section holding a level-1 heading moves down two levels, so level 5 can't (SHIP-290).
					expect.objectContaining({
						code: "import.heading_unmovable",
						line: 22,
						message: expect.stringContaining("two levels"),
					}),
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

	it("lists what the project already holds that the plan collides with, renumbering taken IDs (SHIP-293.3)", async () => {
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
		// A project in use keeps its workflow, so none is written; a taken milestone or task ID takes the next number
		// (ADR 0019 section 8). A document's path stays the source's, so one that is there clashes.
		expect(report.workflow).toBeNull();
		expect(report.collisions).toStrictEqual([
			{
				kind: "document_path",
				value: "docs/doc-3-architecture-and-tech-stack.md",
				path: "docs/doc-3-architecture-and-tech-stack.md",
				existing: "docs/doc-3-architecture-and-tech-stack.md",
			},
		]);
		expect(report.files.map((f) => f.id)).toContain("m-1");
		expect(report.files.map((f) => f.id)).toContain("SHIP-14");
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
					mode: "move" as "dry_run",
				}),
			).code,
		).toBe("invalid_input");
	});
});

// The import itself and its check (SHIP-282.10): all or nothing under the lock, once, and every record compared back.

const revisionOf = async (api: ReturnType<typeof createShipfr>): Promise<string> =>
	value(await run(api)).source.revision;

const applyImport = async (
	api: ReturnType<typeof createShipfr>,
	source_revision?: string,
): Promise<Outcome<BacklogImportApplied>> =>
	(await api.importBacklog({
		scope: { cwd: ROOT },
		folder: SOURCE,
		mode: "apply",
		source_revision: source_revision ?? (await revisionOf(api)),
	})) as Outcome<BacklogImportApplied>;

const verifyImport = async (
	api: ReturnType<typeof createShipfr>,
): Promise<Outcome<BacklogImportCheck>> =>
	(await api.importBacklog({
		scope: { cwd: ROOT },
		folder: SOURCE,
		mode: "verify",
	})) as Outcome<BacklogImportCheck>;

/** Everything the project holds in memory, as text, to compare a project before and after. */
function state(content: MemoryContent): string {
	const text = (bytes: Uint8Array | string): string =>
		typeof bytes === "string" ? bytes : decoder.decode(bytes);
	// A root with no files left is no folder's content: memory keeps its empty map.
	const files = (map: Map<string, Map<string, Uint8Array | string>>) =>
		[...map]
			.filter(([, names]) => names.size > 0)
			.map(([root, names]) => [root, [...names].map(([n, b]) => [n, text(b)])]);
	return JSON.stringify(
		{
			descriptors: [...content.descriptors].map(([k, b]) => [k, text(b)]),
			issues: files(content.issues),
			milestones: files(content.milestones),
			workflows: files(content.workflows),
			documents: [...content.documents].map(([k, b]) => [k, text(b)]),
			folders: [...content.folders].sort(),
		},
		null,
		1,
	);
}

/** A task, a milestone, an archived task, a draft, a document in a subfolder and a decision, with links between. */
function richSource(): Record<string, string> {
	return {
		...adrSource(),
		"archive/tasks/ship-2 - Old.md": task("SHIP-2", ["status: Done", "milestone: m-0"]),
		"drafts/draft-1 - Idea.md": task("DRAFT-1", ["status: To Do", "labels: [docs]"]),
		"docs/guides/doc-4 - Guide.md": [
			"---",
			"id: doc-4",
			"title: Guide",
			"type: guide",
			"created_date: '2026-11-29 08:03'",
			"---",
			"# Guide",
			"",
			"Text.",
			"",
		].join("\n"),
	};
}

describe("the Backlog.md import", () => {
	it("writes every planned file with its exact bytes, under the lock, and records the origin", async () => {
		const { api, ports, content } = setup(richSource());
		const plan = await writes(ports);
		const applied = value(await applyImport(api));
		expect(applied.mode).toBe("apply");
		expect(applied.resumed).toBe(false);
		expect(applied.written).toBe(plan.size);
		expect(applied.origin.completed_at).not.toBeNull();
		const written = new Map<string, string>();
		for (const [root, names] of [
			[".shipfr/issues", content.issues.get(ROOT)],
			[".shipfr/milestones", content.milestones.get(ROOT)],
			[".shipfr/workflows", content.workflows.get(ROOT)],
		] as const) {
			for (const [name, bytes] of names ?? []) {
				written.set(`${root}/${name}`, typeof bytes === "string" ? bytes : decoder.decode(bytes));
			}
		}
		for (const [path, bytes] of content.documents) {
			if (path.startsWith(`${ROOT}/`))
				written.set(path.slice(ROOT.length + 1), decoder.decode(bytes));
		}
		expect(written).toStrictEqual(plan);
		expect(content.issueCreates.every(({ locked }) => locked)).toBe(true);
		expect(content.descriptorReplaces.every(({ locked }) => locked)).toBe(true);
		const descriptor = decoder.decode(content.descriptors.get(ROOT));
		expect(descriptor).toContain("workflow: ship.md\n");
		expect(descriptor).toMatch(
			/ {2}backlog:\n {4}import:\n {6}source_revision: "sha256:[0-9a-f]{64}"\n {6}started_at: "[^"]+"\n {6}completed_at: "[^"]+"\n {6}tasks: 3\n {6}archived_tasks: 1\n {6}drafts: 1\n {6}milestones: 1\n {6}documents: 2\n {6}decisions: 1\n/,
		);
		// The issue files keep Backlog.md's updated or created dates as their modification times.
		expect(content.modifiedTimes.length).toBeGreaterThan(0);
		// One change for the whole import, published under the lock.
		expect(
			ports.events.changes.map((c) => [c.kind, "fields" in c ? c.fields : null]),
		).toStrictEqual([["project.edited", ["import"]]]);
		expect(ports.events.publishedWhileLocked).toStrictEqual([true]);
		// Every journal entry ended: nothing is left to settle.
		expect(ports.runtime.writes.size).toBe(0);
	});

	it("leaves the project as it was when a write fails half-way", async () => {
		for (const failing of [1, 4, "completed"] as const) {
			const { api, content } = setup(richSource());
			const revision = await revisionOf(api);
			const before = state(content);
			let creates = 0;
			let descriptorWrites = 0;
			content.beforeCreate = (path) => {
				if (path === ".shipfr/project.md") {
					descriptorWrites += 1;
					if (failing === "completed" && descriptorWrites === 2) throw new Error("disk full");
					return;
				}
				creates += 1;
				if (creates === failing) throw new Error("disk full");
			};
			const failed = error(await applyImport(api, revision));
			expect(failed.message).toContain("The import was undone: the project is as it was.");
			expect(failed.details).toMatchObject({ undone: true, left: [] });
			content.beforeCreate = undefined;
			expect(state(content)).toBe(before);
			// Nothing of it is left: the import runs as if for the first time.
			expect(value(await applyImport(api, revision)).resumed).toBe(false);
		}
	});

	it("refuses a document over limits.document_bytes with limit.exceeded, leaving the project as it was (ADR 0033)", async () => {
		const { api, content } = setup(richSource());
		const revision = await revisionOf(api);
		const before = state(content);
		// Lowered after the dry run: each document over it is a refused record, before anything is written.
		content.limits = { current: () => ({ ...DEFAULT_LIMITS, document_bytes: 64 }) };
		const failed = error(await applyImport(api, revision));
		expect(failed.code).toBe("import.records_invalid");
		const { invalid } = failed.details as { invalid: ImportInvalidRecord[] };
		expect(invalid.length).toBeGreaterThan(0);
		for (const { path, diagnostics } of invalid) {
			expect(path).toMatch(/^(docs|decisions)\//);
			expect(diagnostics).toMatchObject([
				{
					code: "limit.exceeded",
					message: expect.stringContaining(
						"more than document_bytes (64), so nothing was written.",
					),
				},
			]);
		}
		delete content.limits;
		expect(state(content)).toBe(before);
		expect(value(await applyImport(api, revision)).resumed).toBe(false);
	});

	it("resumes an import a stopped process left, writing only what is missing", async () => {
		const { api, content } = setup(richSource());
		const revision = await revisionOf(api);
		let creates = 0;
		let stopped = false;
		// As if the process were killed after its third file: nothing is undone.
		content.beforeCreate = (path) => {
			if (stopped) throw new Error("killed");
			if (path !== ".shipfr/project.md" && ++creates === 4) {
				stopped = true;
				throw new Error("killed");
			}
		};
		content.discardFiles = async () => [];
		expect(error(await applyImport(api, revision)).details).toMatchObject({ undone: false });
		content.beforeCreate = undefined;
		Reflect.deleteProperty(content, "discardFiles");
		expect(decoder.decode(content.descriptors.get(ROOT))).not.toContain("completed_at");
		expect(error(await verifyImport(api)).details?.report).toMatchObject({ equal: false });

		const resumed = value(await applyImport(api, revision));
		expect(resumed.resumed).toBe(true);
		// The workflow file and the first two records were there; the descriptor already names the workflow, so the
		// plan maps statuses through it and writes it no more.
		expect(resumed.files.map((f) => f.kind)).not.toContain("workflow");
		expect(resumed.written).toBe(resumed.files.length - 2);
		expect(value(await verifyImport(api)).equal).toBe(true);
	});

	it("refuses a resume when a file it wrote was changed since", async () => {
		const { api, content } = setup(richSource());
		const revision = await revisionOf(api);
		let creates = 0;
		let stopped = false;
		content.beforeCreate = (path) => {
			if (stopped) throw new Error("killed");
			if (path !== ".shipfr/project.md" && ++creates === 3) {
				stopped = true;
				throw new Error("killed");
			}
		};
		content.discardFiles = async () => [];
		error(await applyImport(api, revision));
		content.beforeCreate = undefined;
		Reflect.deleteProperty(content, "discardFiles");
		const [name] = [...(content.milestones.get(ROOT)?.keys() ?? [])];
		content.milestone(ROOT, name ?? "", "---\nid: m-0\n---\nchanged\n");
		const refused = error(await applyImport(api, revision));
		expect(refused.code).toBe("conflict.import_diverged");
		expect(refused.details).toMatchObject({ paths: [`.shipfr/milestones/${name}`] });
	});

	it("runs once: refuses an imported project, a changed source and a project that holds issues", async () => {
		const { api, content, backlog } = setup();
		const revision = await revisionOf(api);
		const applied = value(await applyImport(api, revision));
		const after = state(content);
		const repeat = error(await applyImport(api, revision));
		expect(repeat.code).toBe("conflict.already_imported");
		// The dry run answers as the import does, with when it finished, so it offers no import to be refused (SHIP-317).
		const dry = error(await run(api));
		expect(dry).toStrictEqual(repeat);
		expect(dry.message).toBe(
			`SHIP already holds an import from Backlog.md, finished at ${applied.origin.completed_at}; nothing was written.`,
		);
		expect(dry.details).toMatchObject({ origin: applied.origin });
		expect(state(content)).toBe(after);

		const changed = setup();
		const old = await revisionOf(changed.api);
		const files = changed.backlog.folders.get(SOURCE) ?? [];
		changed.backlog.folders.set(SOURCE, [
			...files,
			{ path: "tasks/ship-14 - New.md", bytes: encoder.encode(task("SHIP-14")), modifiedAt: MTIME },
		]);
		const before = state(changed.content);
		expect(error(await applyImport(changed.api, old))).toMatchObject({
			code: "conflict.source_changed",
			details: { expected_revision: old },
		});
		expect(state(changed.content)).toBe(before);

		const busy = setup(adrSource(), {
			extra: (c) => {
				c.issue(ROOT, "SHIP-1-existing.md", issueText(1, { status: "todo" }));
			},
		});
		const held = state(busy.content);
		expect(error(await applyImport(busy.api)).code).toBe("conflict.project_not_empty");
		expect(state(busy.content)).toBe(held);

		expect(
			error(await api.importBacklog({ scope: { cwd: ROOT }, folder: SOURCE, mode: "apply" }))
				.details,
		).toMatchObject({ field: "source_revision" });
		expect(backlog.folders.get(SOURCE)?.length).toBe(Object.keys(adrSource()).length);
	});
});

describe("a Backlog.md import into a project in use", () => {
	const OURS = issueText(13, {
		uid: '"019b4a2c-5f10-7000-8000-000000000913"',
		id: '"SHIP-13"',
		project_uid: `"${SHIP_UID}"`,
	});
	const MILESTONE_OURS = [
		"---",
		"schema_version: 1",
		'uid: "019b4a2c-5f10-7000-8000-000000000900"',
		'id: "m-0"',
		`project_uid: "${SHIP_UID}"`,
		'title: "Ours"',
		"status: open",
		"---",
		"",
	].join("\n");
	const DOC_OURS = "---\nid: doc-3\ntitle: Ours\n---\nOurs.\n";
	const inUse = (content: MemoryContent): void => {
		content.issue(ROOT, "SHIP-13-ours.md", OURS);
		content.milestone(ROOT, "m-0-ours.md", MILESTONE_OURS);
		content.document(ROOT, "docs/ours.md", DOC_OURS);
	};

	it("renumbers a taken task with its subtasks, a milestone and a document, maps onto the project's workflow and writes nothing that was there", async () => {
		const { api, content } = setup(adrSource(), { extra: inUse });
		const report = value(await run(api));
		expect(report.valid).toBe(true);
		expect(report.workflow).toBeNull();
		expect(report.statuses).toStrictEqual([{ from: "Done", to: "done" }]);
		expect(report.target).toStrictEqual({ issues: 1, milestones: 1, documents: 1, comments: 0 });
		expect(report.collisions).toStrictEqual([]);
		expect(report.ids.map((i) => [i.from, i.to, i.kept])).toStrictEqual([
			["m-0", "m-1", false],
			["doc-3", "doc-4", false],
			["decision-33", "decision-33", true],
			["SHIP-13", "SHIP-14", false],
			["SHIP-13.6", "SHIP-14.6", false],
			["SHIP-13.7", "SHIP-14.7", false],
		]);
		const before = state(content);
		const bare = error(await applyImport(api, report.source.revision));
		expect(bare.code).toBe("conflict.project_not_empty");
		expect(state(content)).toBe(before);

		const applied = value(
			(await api.importBacklog({
				scope: { cwd: ROOT },
				folder: SOURCE,
				mode: "apply",
				source_revision: report.source.revision,
				plan_revision: report.plan_revision,
			})) as Outcome<BacklogImportApplied>,
		);
		expect(applied.written).toBe(report.files.length);
		expect(decoder.decode(content.issues.get(ROOT)?.get("SHIP-13-ours.md") as Uint8Array)).toBe(
			OURS,
		);
		expect(content.milestoneText(ROOT, "m-0-ours.md")).toBe(MILESTONE_OURS);
		expect(decoder.decode(content.documents.get(`${ROOT}/docs/ours.md`) as Uint8Array)).toBe(
			DOC_OURS,
		);
		expect(content.workflows.get(ROOT)?.size ?? 0).toBe(0);
		const child = [...(content.issues.get(ROOT) ?? [])].find(([name]) =>
			name.startsWith("SHIP-14.6-"),
		);
		const parent = [...(content.issues.get(ROOT) ?? [])].find(([name]) =>
			name.startsWith("SHIP-14-"),
		);
		const parentUid = /uid: "([^"]+)"/.exec(decoder.decode(parent?.[1] as Uint8Array))?.[1];
		expect(decoder.decode(child?.[1] as Uint8Array)).toContain(`parent_uid: "${parentUid}"`);
		expect(decoder.decode(child?.[1] as Uint8Array)).toContain('  backlog:\n    id: "SHIP-13.6"\n');
		expect(
			decoder.decode(
				content.documents.get(`${ROOT}/docs/doc-3-architecture-and-tech-stack.md`) as Uint8Array,
			),
		).toMatch(/^---\nid: doc-4\n/);
		expect(value(await verifyImport(api)).equal).toBe(true);

		// The project grows after the import: SHIP-14, m-1 and doc-4 stay where they are, and the check still holds.
		content.issue(
			ROOT,
			"SHIP-15-later.md",
			OURS.replace("000000000913", "000000000915").replace('id: "SHIP-13"', 'id: "SHIP-15"'),
		);
		content.milestone(
			ROOT,
			"m-2-later.md",
			MILESTONE_OURS.replace("000000000900", "000000000902").replace('id: "m-0"', 'id: "m-2"'),
		);
		content.document(ROOT, "docs/later.md", DOC_OURS.replace("doc-3", "doc-5"));
		expect(value(await verifyImport(api)).equal).toBe(true);
	});

	it("refuses an import into a project that changed since the dry run, writing nothing", async () => {
		const { api, content } = setup(adrSource(), { extra: inUse });
		const report = value(await run(api));
		content.issue(
			ROOT,
			"SHIP-14-theirs.md",
			issueText(14, { id: '"SHIP-14"', project_uid: `"${SHIP_UID}"` }),
		);
		const before = state(content);
		const changed = error(
			await api.importBacklog({
				scope: { cwd: ROOT },
				folder: SOURCE,
				mode: "apply",
				source_revision: report.source.revision,
				plan_revision: report.plan_revision,
			}),
		);
		expect(changed.code).toBe("conflict.target_changed");
		expect(state(content)).toBe(before);
	});
});

describe("the import's check", () => {
	it("finds no difference for every task, milestone, document and decision just imported", async () => {
		const { api } = setup(richSource());
		value(await applyImport(api));
		const check = value(await verifyImport(api));
		expect(check.equal).toBe(true);
		expect(check.differences).toStrictEqual([]);
		expect(
			Object.fromEntries(check.counts.map((c) => [c.kind, [c.compared, c.differing]])),
		).toStrictEqual({
			task: [3, 0],
			archived_task: [1, 0],
			draft: [1, 0],
			milestone: [1, 0],
			archived_milestone: [0, 0],
			document: [2, 0],
			decision: [1, 0],
		});
	});

	it("lists a changed body byte and a changed value, leaves a record added since alone, and refuses", async () => {
		const { api, content } = setup(richSource());
		value(await applyImport(api));
		const issues = content.issues.get(ROOT) ?? new Map();
		const name = [...issues.keys()].find((n) => n.startsWith("SHIP-13.7-")) ?? "";
		const text = decoder.decode(issues.get(name) as Uint8Array);
		const end = text.indexOf("\n---\n", 4);
		const front = text.slice(0, end).replace("type: feature", "type: chore");
		const body = text.slice(end).replace("## Description\n\n", "## Description\n\nEdited. ");
		content.issue(ROOT, name, front + body);
		content.issue(ROOT, "SHIP-99-later.md", issueText(99, { status: "todo" }));
		const failed = error(await verifyImport(api));
		expect(failed.code).toBe("import.differences");
		const report = failed.details?.report as BacklogImportCheck;
		expect(report.equal).toBe(false);
		// The check compares the import's own records only: SHIP-99 is the project's (ADR 0019 section 8).
		expect(report.differences.map((d) => [d.level, d.record, d.field])).toStrictEqual([
			["bundle", "SHIP-13.7", "type"],
			["bundle", "SHIP-13.7", "body"],
		]);
		expect(report.levels).toStrictEqual(["bundle", "source"]);
		// Level 1 speaks ShipFR's terms: what the import wrote, and what the file holds now.
		expect(report.differences[0]).toMatchObject({ expected: "feature", actual: "chore" });
		expect(report.differences[1]).toMatchObject({ path: `.shipfr/issues/${name}` });
		expect(report.differences[1]?.line).toBeGreaterThan(0);
		expect(report.counts.find((c) => c.kind === "task")).toMatchObject({
			compared: 3,
			differing: 1,
		});
	});

	it("says a project holds no import", async () => {
		const { api } = setup();
		const report = error(await verifyImport(api)).details?.report as BacklogImportCheck;
		expect(report.origin).toBeNull();
		expect(report.differences[0]).toMatchObject({ kind: "origin", field: "import" });
	});
});

// SHIP-290: Backlog.md 1.57 folders, as the founder's projects are (decision-47), with synthetic content only.
describe("Backlog.md 1.57 folders", () => {
	const CONFIG_1_57 = [
		'project_name: "Atlas"',
		'default_status: "Backlog"',
		'statuses: ["Backlog", "To Do", "In Progress", "Review", "Done"]',
		"labels: []",
		"auto_commit: false",
		'task_prefix: "ship"',
		'backlog_directory: "backlog"',
		'priorities: ["Must", "Should", "Could", "Later"]',
		'definition_of_done: ["Tests pass", "Docs updated"]',
		"",
	].join("\n");
	const PLAN_BODY = [
		"",
		"## Description",
		"",
		"<!-- SECTION:DESCRIPTION:BEGIN -->",
		"Text.",
		"<!-- SECTION:DESCRIPTION:END -->",
		"",
		"## Implementation Plan",
		"",
		"<!-- SECTION:PLAN:BEGIN -->",
		"# The plan",
		"",
		"## First step",
		"",
		"### A detail",
		"<!-- SECTION:PLAN:END -->",
		"",
	].join("\n");

	/** A 1.57 source: the records with `../backlog.config.yml`, as the reader gives a folder whose parent holds it. */
	function source1_57(config = CONFIG_1_57): Record<string, string> {
		return {
			"../backlog.config.yml": config,
			"tasks/ship-1 - One.md": task("SHIP-1", ["priority: must"]),
			"tasks/ship-2 - Two.md": task("SHIP-2", ["priority: Should"]),
			"tasks/ship-3 - Three.md": task("SHIP-3", ["priority: could"]),
			"tasks/ship-4 - Four.md": task("SHIP-4", ["priority: later"]),
			"tasks/ship-5 - Five.md": task("SHIP-5", ["priority: high"], PLAN_BODY),
		};
	}

	const issueFile = (files: Map<string, string>, id: string): string =>
		[...files].find(([path]) => path.startsWith(`.shipfr/issues/${id}-`))?.[1] ?? "";

	it("reads backlog.config.yml beside the folder as it reads config.yml inside", async () => {
		const beside = setup(source1_57());
		const report = value(await run(beside.api));
		expect(report.valid).toBe(true);
		expect(report.source).toMatchObject({ config: "../backlog.config.yml", project_name: "Atlas" });
		const { "../backlog.config.yml": config, ...records } = source1_57();
		const inside = setup({ ...records, "config.yml": config as string });
		expect(value(await run(inside.api)).source.config).toBe("config.yml");
		expect(await writes(beside.ports)).toStrictEqual(await writes(inside.ports));
	});

	it("takes the project's root, holding backlog.config.yml, to its backlog folder", async () => {
		const { api, backlog } = setup(source1_57());
		backlog.folders.set("/work", [
			{ path: "backlog.config.yml", bytes: encoder.encode(CONFIG_1_57), modifiedAt: MTIME },
		]);
		const fromRoot = value(await run(api, "/work"));
		expect(fromRoot.source.folder).toBe(SOURCE);
		expect(fromRoot).toStrictEqual(value(await run(api)));
	});

	it("refuses a folder that is not the one backlog.config.yml names", async () => {
		const { api } = setup(source1_57(CONFIG_1_57.replace('"backlog"', '"tracker"')));
		const failed = error(await run(api));
		expect(failed.code).toBe("import.source_invalid");
		expect(failed.details).toMatchObject({ reason: "other_backlog_directory" });
	});

	it("maps Must, Should, Could and Later to high, medium, low and none, keeping the value written", async () => {
		const { api, ports } = setup(source1_57());
		const files = await writes(ports);
		expect(issueFile(files, "SHIP-1")).toContain("\npriority: high\n");
		expect(issueFile(files, "SHIP-1")).toMatch(/\n {4}priority: "?must"?\n/);
		expect(issueFile(files, "SHIP-2")).toContain("\npriority: medium\n");
		expect(issueFile(files, "SHIP-2")).toMatch(/\n {4}priority: "?Should"?\n/);
		expect(issueFile(files, "SHIP-3")).toContain("\npriority: low\n");
		expect(issueFile(files, "SHIP-4")).not.toMatch(/\npriority:/);
		expect(issueFile(files, "SHIP-4")).toMatch(/\n {4}priority: "?later"?\n/);
		// ShipFR's own names stay as they are, with nothing in the extension.
		expect(issueFile(files, "SHIP-5")).toContain("\npriority: high\n");
		expect(issueFile(files, "SHIP-5")).not.toMatch(/\n {4}priority:/);
		const report = value(await run(api));
		expect(report.fields).toContainEqual(
			expect.objectContaining({ kind: "task", from: "priority", to: "priority", kept: "changed" }),
		);
		expect(report.lossy).toContainEqual(expect.objectContaining({ item: "priority", records: 4 }));
	});

	it("moves a section holding a level-1 heading down two levels, and records it", async () => {
		const { ports } = setup(source1_57());
		const text = issueFile(await writes(ports), "SHIP-5");
		expect(text).toContain(
			"## Implementation Plan\n\n### The plan\n\n#### First step\n\n##### A detail\n",
		);
		expect(text).toMatch(/\n {4}headings_down_two:\n {6}- "?PLAN"?\n/);
	});

	it("keeps the config's definition_of_done in the extension and the workflow file it writes", async () => {
		const { api, ports } = setup(source1_57());
		const files = await writes(ports);
		expect(files.get(".shipfr/workflows/ship.md")).toContain(
			'definition_of_done:\n  - "Tests pass"\n  - "Docs updated"\n---\n',
		);
		const report = value(await run(api));
		expect(report.fields).toContainEqual(
			expect.objectContaining({
				kind: "config",
				from: "definition_of_done",
				to: "extensions.backlog.config.definition_of_done",
			}),
		);
		expect(report.fields).toContainEqual(
			expect.objectContaining({
				kind: "config",
				from: "definition_of_done",
				to: ".shipfr/workflows/ship.md definition_of_done",
			}),
		);
		expect(report.lossy.find((l) => l.item === "config_settings")?.values ?? []).not.toContain(
			"definition_of_done",
		);
	});

	it("keeps definition_of_done in the extension only when the project has its own workflow", async () => {
		const workflow = [
			"---",
			"schema_version: 1",
			"name: Atlas",
			"states:",
			...[
				"Backlog:backlog",
				"Ready:unstarted",
				"In Progress:started",
				"Review:review",
				"Done:done",
			].flatMap((row) => {
				const [label, category] = row.split(":") as [string, string];
				return [
					`  - slug: ${label.toLowerCase().replace(" ", "_")}`,
					`    label: ${label}`,
					`    category: ${category}`,
					"    next: any",
				];
			}),
			"  - slug: canceled",
			"    label: Canceled",
			"    category: canceled",
			"    next: any",
			"---",
			"",
		].join("\n");
		const config = CONFIG_1_57.replace('"To Do"', '"Ready"');
		const { api } = setup(source1_57(config), {
			extra: (content) => {
				content.descriptor(
					ROOT,
					descriptorText(SHIP_UID, "SHIP", "ShipFR", [...MOUNTS, "workflow: atlas.md"]),
				);
				content.workflow(ROOT, "atlas.md", workflow);
			},
		});
		const report = value(await run(api));
		expect(report.workflow).toBeNull();
		const rows = report.fields.filter((f) => f.from === "definition_of_done");
		expect(rows.map((f) => f.to)).toStrictEqual(["extensions.backlog.config.definition_of_done"]);
	});

	it("imports all of it and finds no difference, then finds a changed priority and heading", async () => {
		const { api, content } = setup(source1_57());
		value(await applyImport(api));
		const descriptor = decoder.decode(content.descriptors.get(ROOT));
		expect(descriptor).toMatch(
			/\n {6}definition_of_done:\n {8}- "?Tests pass"?\n {8}- "?Docs updated"?\n/,
		);
		const check = value(await verifyImport(api));
		expect(check.differences).toStrictEqual([]);
		expect(check.counts.find((c) => c.kind === "task")).toMatchObject({
			compared: 5,
			differing: 0,
		});

		const issues = content.issues.get(ROOT) ?? new Map();
		for (const [id, from, to] of [
			["SHIP-1", "priority: high", "priority: low"],
			["SHIP-5", "#### First step", "### First step"],
		] as const) {
			const name = [...issues.keys()].find((n) => n.startsWith(`${id}-`)) ?? "";
			const text = decoder.decode(issues.get(name) as Uint8Array);
			content.issue(ROOT, name, text.replace(from, to));
		}
		const report = error(await verifyImport(api)).details?.report as BacklogImportCheck;
		expect(report.differences.map((d) => [d.record, d.field])).toStrictEqual([
			["SHIP-1", "priority"],
			["SHIP-5", "body"],
		]);
	});
});

// SHIP-582: a project imported by a version that didn't read `completed/`, whose recorded revision has no `completed/`.
describe("the check of an import that left completed/ out", () => {
	const checkOf = (refused: ShipfrError): BacklogImportCheck =>
		refused.details?.report as BacklogImportCheck;
	const source = {
		"config.yml": CONFIG,
		"tasks/ship-3 - Ship.md": task("SHIP-3", ["dependencies: [SHIP-1]"]),
		"tasks/ship-4 - Other.md": task("SHIP-4"),
	};
	const completed = {
		"completed/ship-1 - Pay.md": task("SHIP-1"),
		"completed/ship-2 - Choose.md": task("SHIP-2"),
	};
	const files = (texts: Record<string, string>): BacklogFile[] =>
		Object.entries(texts).map(([path, text]) => ({
			path,
			bytes: encoder.encode(text),
			modifiedAt: MTIME,
		}));

	it("names each task left out, and doesn't say that the source changed", async () => {
		// Imported as that version did: from the folder without what it didn't read.
		const { api, backlog } = setup(source);
		const revision = value(await run(api)).source.revision;
		value(
			await api.importBacklog({
				scope: { cwd: ROOT },
				folder: SOURCE,
				mode: "apply",
				source_revision: revision,
			}),
		);
		backlog.folders.set(SOURCE, files({ ...source, ...completed }));
		const refused = error(
			await api.importBacklog({ scope: { cwd: ROOT }, folder: SOURCE, mode: "verify" }),
		);
		expect(refused.code).toBe("import.differences");
		const { differences } = checkOf(refused);
		expect(differences.map((d) => d.field)).not.toContain("source_revision");
		expect(
			differences.filter((d) => d.field === "record").map((d) => [d.record, d.source]),
		).toStrictEqual([
			["SHIP-1", "completed/ship-1 - Pay.md"],
			["SHIP-2", "completed/ship-2 - Choose.md"],
		]);
		// The link the import couldn't make then is named once, on the issue that lacks it: not also as the name it kept.
		expect(differences.filter((d) => d.record === "SHIP-3").map((d) => d.field)).toStrictEqual([
			"blocked_by",
		]);
		expect(differences.filter((d) => d.record === "SHIP-4")).toStrictEqual([]);

		// A source changed in any other way is still said to have.
		backlog.folders.set(
			SOURCE,
			files({ ...source, ...completed, "tasks/ship-4 - Other.md": task("SHIP-4", ["type: bug"]) }),
		);
		const changed = checkOf(
			error(await api.importBacklog({ scope: { cwd: ROOT }, folder: SOURCE, mode: "verify" })),
		);
		expect(changed.differences.map((d) => d.field)).toContain("source_revision");
	});

	it("can't find nothing lost while the folder holds Markdown it didn't read, or may", async () => {
		const { api, backlog } = setup({
			"config.yml": CONFIG,
			"tasks/ship-4 - Other.md": task("SHIP-4"),
		});
		value(
			await api.importBacklog({
				scope: { cwd: ROOT },
				folder: SOURCE,
				mode: "apply",
				source_revision: value(await run(api)).source.revision,
			}),
		);
		const verify = () =>
			api.importBacklog({ scope: { cwd: ROOT }, folder: SOURCE, mode: "verify" });
		backlog.unread = [{ path: "plan.png", reason: "why", files: 1, markdown: 0 }];
		expect((value(await verify()) as BacklogImportCheck).source.skipped).toStrictEqual(
			backlog.unread,
		);
		for (const markdown of [1, null]) {
			backlog.unread = [{ path: "notes/", reason: "why", files: markdown, markdown }];
			const { differences } = checkOf(error(await verify()));
			expect(differences.map((d) => [d.kind, d.source])).toStrictEqual([["file", "notes/"]]);
		}
	});
});

describe("kindOf", () => {
	it("knows a folder of records by its own path, so one that can't be read refuses the import", () => {
		expect(
			["tasks", "completed", "archive/tasks", "docs", "docs/guides"].map(kindOf),
		).toStrictEqual(["task", "task", "archived_task", "document", "document"]);
		expect(["archive", "assets", "README.md"].map(kindOf)).toStrictEqual([null, null, null]);
	});
});
