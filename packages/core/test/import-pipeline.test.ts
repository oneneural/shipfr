import type { BundleRecord, ImportBundleHeader, ProjectDetail } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { checkBacklogBundle, readBacklogBundle } from "../src/backlog-md-reader.ts";
import { readConfig, readSourceRecords } from "../src/backlog-source.ts";
import {
	type BundleEntry,
	type ImportMapping,
	type ImportTarget,
	isProjectPath,
	planBundleImport,
	type ReadBundle,
} from "../src/import-plan.ts";

// SHIP-293.1: ADR 0019's pipeline. The shared planner takes bundle records, not Backlog.md files; the backlog-md
// reader turns a folder into them; the reader's level 2 check proves the bundle kept the source.

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const UID = "019b4a2c-5f10-7000-8000-000000000002";

const PROJECT: ProjectDetail = {
	uid: UID,
	key: "ENG",
	name: "Engine",
	path: "/home/dana/ShipFR/engine",
	description: null,
	created_at: null,
	overview: null,
	documentation: [
		{ key: "docs", path: "docs" },
		{ key: "decisions", path: "decisions" },
	],
	descriptor: { file: ".shipfr/project.md", revision: null },
} as unknown as ProjectDetail;

const STATES = [
	{ slug: "todo", label: "Todo", category: "unstarted" as const },
	{ slug: "in_progress", label: "In Progress", category: "started" as const },
	{ slug: "done", label: "Done", category: "done" as const },
	{ slug: "canceled", label: "Canceled", category: "canceled" as const },
];

/** A project with its own workflow, one document already there, and nothing else. */
const TARGET: ImportTarget = {
	project: PROJECT,
	workflow: { setting: "eng.md", states: STATES },
	issues: [],
	milestones: [],
	documents: { paths: new Set(["docs/guide.md"]), ids: new Map() },
	workflowFileExists: () => false,
	comments: [],
	hasOrigin: false,
};

/** A plain mapping, as a bundle from outside would get: names as the bundle's own keys. */
const MAPPING: ImportMapping = {
	namespace: "tickets",
	uidName: (kind, id) => `tickets:${kind}:${id}`,
	names: {
		key: "key",
		status: "status",
		priority: "priority",
		parent: "parent_task_id",
		milestone: "milestone",
	},
	priority: (written) => written.toLowerCase(),
	relations: { blocked_by: "blocked_by", documents: "documents" },
	draftField: null,
	generate: () => ({ states: [], slugOf: () => null, bytes: null }),
};

const HEADER: ImportBundleHeader = {
	shipfr_import: 1,
	source: { name: "tickets" },
	statuses: [{ name: "Todo" }, { name: "Done" }],
};

function bundle(records: readonly BundleRecord[]): ReadBundle {
	return {
		header: HEADER,
		entries: records.map(
			(record): BundleEntry => ({
				record,
				facts: {
					kind:
						record.kind === "issue"
							? "task"
							: record.kind === "document"
								? "document"
								: "milestone",
					from: `line ${records.indexOf(record) + 2}`,
				},
			}),
		),
		source: {
			summary: {
				folder: "/work/tickets",
				revision: `sha256:${"0".repeat(64)}`,
				files: 1,
				config: "bundle.jsonl",
				project_name: null,
				task_prefix: null,
			},
			counts: [],
			problems: [],
			config: {},
			configRows: () => [],
			configLossy: [],
		},
		mapping: MAPPING,
	};
}

describe("the shared planner", () => {
	it("plans issues, links and documents from bundle records alone", () => {
		const plan = planBundleImport(
			bundle([
				{
					kind: "issue",
					id: "t-1",
					key: "OPS-17",
					title: "Sign in",
					status: "todo",
					priority: "High",
					created_at: "2026-11-01T09:00:00Z",
					updated_at: "2026-11-02T10:00:00Z",
					relations: [
						{ type: "blocked_by", target: "t-2" },
						{ type: "blocked_by", target: "t-9" },
						{ type: "documents", target: "d-4" },
						{ type: "documents", target: "docs/guide.md" },
					],
					body: { format: "markdown", text: "Users sign in.\n" },
				},
				{
					kind: "issue",
					id: "t-2",
					key: "ENG-2",
					title: "Mail",
					status: "Done",
					created_at: "2026-11-01T09:00:00Z",
				},
				{
					kind: "document",
					id: "d-4",
					series_id: "doc-4",
					title: "Auth design",
					path: "docs/doc-4-auth-design.md",
					updated_at: "2026-11-03T08:00:00Z",
					body: { format: "markdown", text: "# Auth design\n" },
				},
			]),
			TARGET,
		);
		expect(plan.report.invalid).toStrictEqual([]);
		expect(plan.report.valid).toBe(true);
		const files = new Map(plan.writes.map((w) => [w.path, w]));
		const one = decoder.decode(files.get(".shipfr/issues/ENG-17-sign-in.md")?.bytes);
		// The key's number under the project key, the original kept; the status by label, case ignored, kept as
		// written; the priority mapped and kept; the blocker outside the bundle kept and reported.
		expect(one).toContain('id: "ENG-17"');
		expect(one).toContain("status: todo\n");
		expect(one).toContain("priority: high\n");
		expect(one).toContain('    key: "OPS-17"\n');
		expect(one).toContain('    status: "todo"\n');
		expect(one).toContain('    priority: "High"\n');
		expect(one).toContain('    blocked_by:\n      - "t-2"\n      - "t-9"\n');
		expect(one).toContain("documents:\n  - docs/doc-4-auth-design.md\n  - docs/guide.md\n");
		expect(files.get(".shipfr/issues/ENG-17-sign-in.md")?.modifiedAt).toBe("2026-11-02T10:00:00Z");
		expect(plan.report.unresolved).toStrictEqual([
			{ record: "t-1", field: "blocked_by", value: "t-9" },
		]);
		expect(plan.report.references).toStrictEqual([
			{
				record: "t-1",
				field: "documents",
				value: "docs/guide.md",
				resolves: true,
				document: "docs/guide.md",
			},
		]);
		// The document's updated_at is its modification time (ADR 0019's 2026-12-05 amendment).
		expect(files.get("docs/doc-4-auth-design.md")?.modifiedAt).toBe("2026-11-03T08:00:00Z");
		expect(plan.namespace).toBe("tickets");
	});

	it("links a documents path only when it is a project path inside a mount", () => {
		for (const path of [
			"../outside.md",
			"/etc/passwd",
			"docs/../docs/guide.md",
			"src/guide.md",
			"~/guide.md",
		]) {
			expect(isProjectPath(path, PROJECT)).toBe(false);
		}
		expect(isProjectPath("docs/guide.md", PROJECT)).toBe(true);
		const plan = planBundleImport(
			bundle([
				{
					kind: "issue",
					id: "t-1",
					key: "ENG-1",
					title: "One",
					status: "Todo",
					created_at: "2026-11-01T09:00:00Z",
					relations: [{ type: "documents", target: "docs/../docs/guide.md" }],
				},
			]),
			{ ...TARGET, documents: { paths: new Set(["docs/../docs/guide.md"]), ids: new Map() } },
		);
		expect(plan.report.references[0]).toMatchObject({ resolves: false, document: null });
		expect(decoder.decode(plan.writes[0]?.bytes)).not.toContain("documents:");
	});

	it("refuses what it can't place yet instead of dropping it", () => {
		const plan = planBundleImport(
			bundle([
				{
					kind: "issue",
					id: "t-1",
					key: "ENG-1",
					title: "One",
					status: "Todo",
					created_at: "2026-11-01T09:00:00Z",
					criteria: [{ text: "Works", checked: false }],
					relations: [{ type: "related", target: "t-2" }],
				},
				{ kind: "comment", id: "c-1", issue: "t-1", body: { format: "markdown", text: "Hi" } },
			]),
			TARGET,
		);
		expect(plan.report.valid).toBe(false);
		expect(
			plan.report.invalid.map((i) => [i.record, i.diagnostics.map((d) => d.message)]),
		).toStrictEqual([
			[
				"c-1",
				[
					"The import can't place comment records yet (SHIP-293.2); nothing of this record is imported.",
				],
			],
			[
				"t-1",
				[
					"The import can't place an issue's criteria yet (SHIP-293.2); nothing of this record is imported.",
					'The import can\'t place the relation type "related" yet (SHIP-293.2); nothing of this record is imported.',
				],
			],
		]);
	});
});

describe("the backlog-md reader", () => {
	const files = {
		"config.yml": 'project_name: "Engine"\nstatuses: ["To Do", "Done"]\n',
		"tasks/eng-1 - One.md": [
			"---",
			"id: ENG-1",
			"title: One",
			"status: To Do",
			"assignee: ['@dana']",
			"priority: Must",
			"dependencies: [eng-2]",
			"ordinal: 3",
			"---",
			"",
			"## Description",
			"",
			"<!-- SECTION:DESCRIPTION:BEGIN -->",
			"### Detail",
			"<!-- SECTION:DESCRIPTION:END -->",
			"",
		].join("\n"),
		"tasks/eng-2 - Two.md": "---\nid: ENG-2\ntitle: Two\nstatus: Done\n---\n",
	};
	const read = (given: Readonly<Record<string, string>> = files) => {
		const source = Object.entries(given).map(([path, text]) => ({
			path,
			bytes: encoder.encode(text),
			modifiedAt: "2026-12-03T10:00:00.000Z",
		}));
		const config = readConfig(source[0]);
		if (!config.ok) throw new Error("config");
		const { records, problems } = readSourceRecords(source);
		return readBacklogBundle({
			folder: "/work/backlog",
			revision: `sha256:${"1".repeat(64)}`,
			files: source.length,
			skipped: [],
			configPath: "config.yml",
			config: config.config,
			records,
			problems,
		});
	};

	it("turns tasks into issue records in Backlog.md's words", () => {
		const { bundle: made } = read();
		expect(made.header).toStrictEqual({
			shipfr_import: 1,
			source: { name: "backlog-md", title: "Engine" },
			statuses: [
				{ name: "To Do", category: "unstarted" },
				{ name: "Done", category: "done" },
			],
			revision: `sha256:${"1".repeat(64)}`,
		});
		expect(made.entries[0]?.record).toStrictEqual({
			kind: "issue",
			id: "ENG-1",
			key: "ENG-1",
			title: "One",
			status: "To Do",
			priority: "Must",
			assignee: "dana",
			relations: [{ type: "dependencies", target: "ENG-2" }],
			body: {
				format: "markdown",
				text: "\n## Description\n\n#### Detail\n",
			},
			fields: { assignee: ["@dana"], ordinal: 3, dependencies: ["eng-2"] },
		});
		expect(made.entries[0]?.facts.layout).toStrictEqual([
			"id",
			"status",
			"assignee",
			"priority",
			"ordinal",
			"dependencies",
		]);
	});

	it("reads a status or priority named after a name every object inherits as unknown", () => {
		const made = read({
			"config.yml":
				'project_name: "Engine"\nstatuses: ["To Do", "constructor", "__proto__", "toString"]\n',
			"tasks/eng-1 - One.md":
				"---\nid: ENG-1\ntitle: One\nstatus: constructor\npriority: constructor\n---\n",
			"tasks/eng-2 - Two.md":
				"---\nid: ENG-2\ntitle: Two\nstatus: __proto__\npriority: toString\n---\n",
			"tasks/eng-3 - Three.md":
				"---\nid: ENG-3\ntitle: Three\nstatus: toString\npriority: __proto__\n---\n",
		});
		expect(made.bundle.header.statuses).toStrictEqual([
			{ name: "To Do", category: "unstarted" },
			{ name: "constructor" },
			{ name: "__proto__" },
			{ name: "toString" },
		]);
		const { mapping } = made.bundle;
		expect(["constructor", "__proto__", "toString", "Must"].map(mapping.priority)).toStrictEqual([
			"constructor",
			"__proto__",
			"toString",
			"high",
		]);
		const workflow = mapping.generate?.(["To Do", "constructor", "__proto__", "toString"], PROJECT);
		expect(workflow?.bytes).toBeNull();
		expect(
			["To Do", "constructor", "__proto__", "toString"].map((s) => workflow?.slugOf(s)),
		).toStrictEqual(["todo", null, null, null]);
		const tasks = made.bundle.source.counts.find((c) => c.kind === "task");
		expect(Object.entries(tasks?.statuses ?? {})).toStrictEqual([
			["constructor", 1],
			["__proto__", 1],
			["toString", 1],
		]);
	});

	it("finds no difference between the bundle and the source, and finds a byte a reader lost (level 2)", () => {
		const kept = read();
		expect(checkBacklogBundle(kept)).toStrictEqual([]);

		const lost = read();
		const entry = lost.bundle.entries[0] as BundleEntry;
		const record = entry.record as Extract<BundleRecord, { kind: "issue" }>;
		const changed = {
			...record,
			body: { format: "markdown" as const, text: "\n## Description\n\n" },
		};
		const sources = new Map(lost.sources);
		sources.set(changed, lost.sources.get(record) as never);
		const differences = checkBacklogBundle({
			bundle: { ...lost.bundle, entries: [{ ...entry, record: changed }] },
			sources,
		});
		expect(differences.map((d) => [d.level, d.record, d.field, d.line])).toStrictEqual([
			["source", "ENG-1", "body", 5],
		]);
	});
});
