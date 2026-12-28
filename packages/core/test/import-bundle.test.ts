import type {
	BundleImportApplied,
	BundleImportCheck,
	BundleImportInit,
	BundleImportReport,
	ImportBundleInput,
	Outcome,
	ShipfrError,
} from "@shipfr/contracts";
import { parseSource, revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { readImportConfig } from "../src/import-config.ts";
import { createShipfr, PortFailure } from "../src/index.ts";
import { nameUid } from "../src/name-uid.ts";
import {
	descriptorText,
	issueText,
	MemoryBundles,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

// SHIP-293.5: `shipfr import bundle`, a converter's bundle into a project through `.shipfr/imports/<name>.md` and the
// pipeline `import backlog-md` uses. Every refusal writes nothing.

const ROOT = "/home/dana/ShipFR/engine";
const BUNDLE = "/work/ops/bundle.jsonl";
const ENG_UID = "019b4a2c-5f10-7000-8000-000000000003";
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const CONFIG = ".shipfr/imports/ops.md";

const line = (value: unknown): string => JSON.stringify(value);

const HEADER = {
	shipfr_import: 1,
	source: { name: "ops", title: "Ops tickets", converter: "to-bundle.mjs 1" },
	statuses: [
		{ name: "Open", category: "unstarted" },
		{ name: "Doing", category: "started" },
		{ name: "Closed", category: "done" },
		{ name: "Won't do" },
	],
};

/** People, a milestone, four issues (one a child), a comment and an attachment. */
const RECORDS: unknown[] = [
	{ kind: "person", id: "u-1", handle: "asha", name: "Asha Rao" },
	{ kind: "person", id: "u-2", name: "Bo Chen" },
	{ kind: "milestone", id: "ms-1", title: "Launch", status: "open", due: "2026-12-20" },
	{
		kind: "issue",
		id: "t-1",
		key: "ENG-7",
		title: "Sign in",
		status: "Open",
		priority: "P1",
		type: "Bug",
		labels: ["auth", "needs-design", "spam"],
		assignee: "u-1",
		created_at: "2026-11-01T09:00:00Z",
		updated_at: "2026-11-02T10:00:00Z",
		due: "2026-12-15",
		estimate: { value: 3, unit: "points" },
		milestone: "ms-1",
		criteria: [
			{ text: "Works with a password", checked: true },
			{ text: "Tested", checked: false },
		],
		done_criteria: [{ text: "Docs updated", checked: false }],
		fields: { Customer: "Acme", "Story points": 5, Sprint: null, Tags: [1, 2] },
		relations: [
			{ type: "blocked_by", target: "t-2" },
			{ type: "related", target: "t-3" },
			{ type: "blocked_by", target: "t-99" },
		],
		body: { format: "markdown", text: "Users sign in.\n" },
		url: "https://tickets.example/t-1",
	},
	{
		kind: "issue",
		id: "t-2",
		key: "OPS-2",
		title: "Mail",
		status: "Doing",
		priority: "High",
		assignee: "u-2",
		created_at: "2026-11-01T09:00:00Z",
	},
	{
		kind: "issue",
		id: "t-3",
		title: "Docs",
		status: "Closed",
		created_at: "2026-11-03T09:00:00Z",
		body: { format: "text", text: "Plain *text*.\n" },
	},
	{
		kind: "issue",
		id: "t-4",
		key: "ENG-8",
		title: "Sign in with SSO",
		status: "Won't do",
		parent: "t-1",
		created_at: "2026-11-04T09:00:00Z",
	},
	{
		kind: "comment",
		id: "c-1",
		issue: "t-1",
		author: "u-1",
		body: { format: "markdown", text: "Blocked on mail." },
	},
	{
		kind: "attachment",
		id: "a-1",
		issue: "t-1",
		title: "Mockup",
		url: "https://files.example/m.png",
	},
];

const bundleText = (records: readonly unknown[] = RECORDS, header: unknown = HEADER): string =>
	`${[header, ...records].map(line).join("\n")}\n`;

/** A config that decides everything the bundle holds. */
const CONFIG_TEXT = [
	"---",
	"schema_version: 1",
	"source: bundle",
	"namespace: ops",
	"statuses:",
	'  "Open": todo # 1 record',
	'  "Doing": in_progress',
	'  "Closed": done',
	'  "Won\'t do": canceled',
	"priorities:",
	'  "P1": urgent',
	"people:",
	'  "u-1": asha',
	"labels:",
	'  "needs-design": design',
	'  "spam": null',
	"fields:",
	'  "Customer": label',
	"relations:",
	'  "related": extension',
	"---",
	"Mapping notes stay as written.",
	"",
].join("\n");

function setup(
	options: {
		bundle?: string;
		config?: string | null;
		workflow?: string;
		extra?: (content: MemoryContent) => void;
	} = {},
) {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ENG_UID, "ENG", "Engine", [
			...(options.workflow === undefined ? [] : [`workflow: ${options.workflow}`]),
			"documentation:",
			"  - key: docs",
			"    path: docs",
		]),
	);
	content.folder(`${ROOT}/docs`);
	if (options.config !== null) content.importConfig(ROOT, "ops.md", options.config ?? CONFIG_TEXT);
	options.extra?.(content);
	const bundles = new MemoryBundles();
	bundles.files.set(BUNDLE, encoder.encode(options.bundle ?? bundleText()));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ENG_UID, path: ROOT, added_at: "2026-12-03T16:00:00Z" }),
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		bundles,
	);
	return { ports, content, bundles, api: createShipfr(ports) };
}

type Api = ReturnType<typeof createShipfr>;

const call = async <T>(
	api: Api,
	input: Omit<ImportBundleInput, "scope" | "bundle">,
): Promise<Outcome<T>> =>
	(await api.importBundle({ scope: { cwd: ROOT }, bundle: BUNDLE, ...input })) as Outcome<T>;
const dryRun = (api: Api) => call<BundleImportReport>(api, { mode: "dry_run" });
const init = (api: Api) => call<BundleImportInit>(api, { mode: "init" });
const verify = (api: Api) => call<BundleImportCheck>(api, { mode: "verify" });
async function apply(api: Api, revisions: { source?: string; config?: string } = {}) {
	const report = value(await dryRun(api));
	return call<BundleImportApplied>(api, {
		mode: "apply",
		source_revision: revisions.source ?? report.source.revision,
		config_revision: revisions.config ?? report.config.revision,
	});
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error, null, 2));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error("expected a failure");
	return outcome.error;
}

/** Everything the project holds in memory, as text, to compare before and after. */
function state(content: MemoryContent): string {
	const text = (bytes: Uint8Array | string): string =>
		typeof bytes === "string" ? bytes : decoder.decode(bytes);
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
			imports: files(content.importConfigs),
			comments: files(content.comments),
			documents: [...content.documents].map(([k, b]) => [k, text(b)]),
			folders: [...content.folders].sort(),
		},
		null,
		1,
	);
}

const issueFile = (content: MemoryContent, id: string): string => {
	const entry = [...(content.issues.get(ROOT) ?? [])].find(([name]) => name.startsWith(`${id}-`));
	if (entry === undefined) throw new Error(`no file for ${id}`);
	return typeof entry[1] === "string" ? entry[1] : decoder.decode(entry[1]);
};

const configText = (content: MemoryContent): string => {
	const bytes = content.importConfigs.get(ROOT)?.get("ops.md");
	return bytes === undefined ? "" : typeof bytes === "string" ? bytes : decoder.decode(bytes);
};

describe("the config file", () => {
	const read = (text: string) => readImportConfig(parseSource(encoder.encode(text)), CONFIG);

	it("reads every key, with the defaults ADR 0019 gives", () => {
		const config = read(CONFIG_TEXT);
		if (!config.ok) throw new Error(JSON.stringify(config.diagnostics));
		expect(config.config).toMatchObject({
			namespace: "ops",
			ids: "keep",
			milestones: "milestone",
			comments: "write",
			attachments: "link",
			workflow: "existing",
			origin: null,
			undecided: [],
		});
		expect([...config.config.statuses]).toStrictEqual([
			["Open", "todo"],
			["Doing", "in_progress"],
			["Closed", "done"],
			["Won't do", "canceled"],
		]);
		expect([...config.config.labels]).toStrictEqual([
			["needs-design", "design"],
			["spam", null],
		]);
	});

	it('keeps each "?" for the dry run to refuse', () => {
		const config = read(
			'---\nschema_version: 1\nsource: bundle\nnamespace: ops\nstatuses:\n  Open: "?"\nids: "?"\n---\n',
		);
		if (!config.ok) throw new Error(JSON.stringify(config.diagnostics));
		expect(config.config.undecided).toStrictEqual([
			{ key: "statuses", value: "Open", records: 0 },
			{ key: "ids", value: null, records: 0 },
		]);
	});

	it("refuses an unknown key, a wrong value and a value not built yet, each by key and line", () => {
		const config = read(
			[
				"---",
				"schema_version: 1",
				"source: bundle",
				"namespace: Ops",
				"statuses:",
				"  Open: To Do",
				"priorites:",
				"  P1: urgent",
				"fields:",
				'  "Story points": estimate.points',
				"milestones: label",
				"comments: wait",
				"workflow: maybe",
				"---",
				"",
			].join("\n"),
		);
		if (config.ok) throw new Error("expected a refusal");
		expect(config.diagnostics.map((d) => [d.key, d.line, d.code])).toStrictEqual([
			["priorites", 7, "import.config_invalid"],
			["namespace", 4, "import.config_invalid"],
			["statuses", 5, "import.config_invalid"],
			["fields", 9, "import.config_invalid"],
			["milestones", 11, "import.config_invalid"],
			["comments", 12, "import.config_invalid"],
			["workflow", 13, "import.config_invalid"],
		]);
		expect(config.diagnostics.map((d) => d.message)).toContain(
			`${CONFIG}: \`fields\` maps "Story points" to "estimate.points": a field onto a ShipFR key is not built yet; use extension or label.`,
		);
		expect(config.diagnostics.map((d) => d.message)).toContain(
			`${CONFIG}: \`comments: wait\` was for releases that couldn't import comments; use write or skip.`,
		);
	});
});

describe("--init", () => {
	it('writes the config pre-filled: matched by name or category, else "?", with record counts', async () => {
		const { api, content } = setup({ config: null });
		const made = value(await init(api));
		expect(made).toMatchObject({ mode: "init", created: true, config: { path: CONFIG } });
		expect(made.undecided).toStrictEqual([
			{ key: "statuses", value: "Won't do", records: 1 },
			{ key: "priorities", value: "P1", records: 1 },
		]);
		expect(configText(content)).toBe(
			[
				"---",
				"schema_version: 1",
				"source: bundle",
				"namespace: ops",
				"statuses:",
				'  "Open": "todo" # 1 record, by category',
				'  "Doing": "in_progress" # 1 record, by category',
				'  "Closed": "done" # 1 record, by category',
				'  "Won\'t do": "?" # 1 record',
				"priorities:",
				'  "P1": "?" # 1 record',
				'  "High": "high" # 1 record, by name',
				"types:",
				'  "Bug": "bug" # 1 record, by name',
				"ids: keep # keep: the source key when it fits the project; renumber: always the next number",
				"people:",
				'  "u-1": "asha" # 2 records, handle',
				'  "u-2": "Bo Chen" # 1 record, name',
				"# labels, kept as they are unless mapped here (old: new, or old: null to drop):",
				'#   "auth": 1 record',
				'#   "needs-design": 1 record',
				'#   "spam": 1 record',
				"fields:",
				'  "Customer": "extension" # 1 record',
				'  "Story points": "extension" # 1 record',
				'  "Sprint": "extension" # 1 record',
				'  "Tags": "extension" # 1 record',
				"relations:",
				'  "blocked_by": "blocked_by" # 1 record',
				'  "related": "extension" # 1 record',
				"milestones: milestone",
				"comments: write # 1 comment: write (as comment files on their issues) or skip",
				"attachments: link # 1 attachment: link (kept as links) or skip",
				"workflow: existing # existing: the project's workflow; generate: one written from the statuses",
				"---",
				'How ops (Ops tickets, written by to-bundle.mjs 1) imports into ENG. Decide every value marked "?", check the rest, then run the dry run again.',
				"",
			].join("\n"),
		);
		// What it wrote reads back as a config, its "?" kept for the dry run to refuse.
		const reread = readImportConfig(parseSource(encoder.encode(configText(content))), CONFIG);
		expect(reread.ok && reread.config.undecided.length).toBe(2);
		expect(content.importConfigs.get(ROOT)?.size).toBe(1);
	});

	it("never overwrites: answers what changed in the bundle since, writing nothing", async () => {
		const { api, content } = setup({
			config: CONFIG_TEXT.replace(
				'  "Doing": in_progress\n',
				'  "Doing": in_progress\n  "Parked": todo\n',
			),
			bundle: bundleText([
				...RECORDS,
				{ kind: "issue", id: "t-5", title: "New", status: "Blocked", type: "Story Point" },
			]),
		});
		const before = state(content);
		const again = value(await init(api));
		expect(again.created).toBe(false);
		expect(again.unmapped).toStrictEqual([
			{ key: "statuses", value: "Blocked", records: 1 },
			{ key: "types", value: "Story Point", records: 1 },
		]);
		expect(again.stale).toContainEqual({ key: "statuses", value: "Parked", records: 0 });
		expect(state(content)).toBe(before);
	});
});

describe("names every object inherits", () => {
	// `constructor`, `__proto__` and `toString` are a source's own words, never JavaScript's.
	const BUILT_IN = ["constructor", "__proto__", "toString"];
	const records = BUILT_IN.map((name, i) => ({
		kind: "issue",
		id: `b-${i + 1}`,
		title: `Named ${name}`,
		status: name,
		created_at: "2026-11-01T09:00:00Z",
		relations: [{ type: name, target: "b-1" }],
	}));
	const header = { ...HEADER, statuses: BUILT_IN.map((name) => ({ name, category: "unstarted" })) };

	it("--init keeps a relation type named after one as an extension", async () => {
		const { api, content } = setup({ config: null, bundle: bundleText(records, header) });
		value(await init(api));
		const text = configText(content);
		expect(text).toContain(
			[
				"relations:",
				'  "constructor": "extension" # 1 record',
				'  "__proto__": "extension" # 1 record',
				'  "toString": "extension" # 1 record',
			].join("\n"),
		);
		expect(text).not.toContain("function");
	});

	it("the dry run counts a status named after one like any other", async () => {
		const config = CONFIG_TEXT.replace(
			'  "Won\'t do": canceled\n',
			'  "Won\'t do": canceled\n  "constructor": todo\n  "__proto__": todo\n  "toString": todo\n',
		).replace('  "related": extension\n', BUILT_IN.map((n) => `  "${n}": extension\n`).join(""));
		const { api } = setup({ config, bundle: bundleText(records, header) });
		const report = value(await dryRun(api));
		expect(report.invalid).toStrictEqual([]);
		const issues = report.counts.find((c) => c.kind === "issue");
		expect(issues?.total).toBe(3);
		expect(Object.entries(issues?.statuses ?? {})).toStrictEqual([
			["constructor", 1],
			["__proto__", 1],
			["toString", 1],
		]);
	});
});

describe("the config file's writes", () => {
	it("settles a --init that landed before its process stopped, and never writes it twice", async () => {
		const { api, ports, content } = setup({ config: null });
		ports.runtime.endFailure = new PortFailure({ code: "store.locked", message: "stopped here" });
		expect(error(await init(api)).code).toBe("store.locked");
		ports.runtime.endFailure = undefined;
		expect([...ports.runtime.writes.values()]).toMatchObject([
			{ operation: "import.init", file: "ops.md", state: "open" },
		]);
		const written = configText(content);
		const again = value(await init(api));
		expect(again.created).toBe(false);
		expect([...ports.runtime.writes.values()]).toStrictEqual([]);
		expect(content.settled).toMatchObject([{ file: "ops.md", direction: "forward" }]);
		expect(configText(content)).toBe(written);
	});

	it("refuses a config file name that isn't plain, writing nothing", async () => {
		const { api, content } = setup({ config: null });
		const before = state(content);
		expect(error(await call(api, { mode: "init", name: "../project" })).details).toMatchObject({
			field: "name",
		});
		expect(state(content)).toBe(before);
	});
});

describe("the dry run", () => {
	it("asks for --init when there is no config file", async () => {
		const { api } = setup({ config: null });
		expect(error(await dryRun(api))).toMatchObject({
			code: "import.config_missing",
			details: { path: CONFIG },
		});
	});

	it('refuses while a "?" is left or a status, priority or type is placed nowhere, writing nothing', async () => {
		const { api, content } = setup({
			config: CONFIG_TEXT.replace('  "Won\'t do": canceled\n', "").replace(
				'  "P1": urgent',
				'  "P1": "?"',
			),
			bundle: bundleText([
				...RECORDS,
				{ kind: "issue", id: "t-5", title: "Odd", status: "Open", type: "Story Point" },
			]),
		});
		const before = state(content);
		const refused = error(await dryRun(api));
		expect(refused.code).toBe("import.config_incomplete");
		expect(refused.details).toMatchObject({
			undecided: [{ key: "priorities", value: "P1", records: 1 }],
			unmapped: [
				{ key: "statuses", value: "Won't do", records: 1 },
				{ key: "types", value: "Story Point", records: 1 },
			],
		});
		expect(state(content)).toBe(before);
	});

	it("refuses a slug the workflow doesn't have, by line", async () => {
		const { api } = setup({
			config: CONFIG_TEXT.replace('"Doing": in_progress', '"Doing": doing'),
		});
		const refused = error(await dryRun(api));
		expect(refused.code).toBe("import.config_invalid");
		expect(refused.details?.diagnostics).toMatchObject([{ key: "statuses", line: 5 }]);
	});

	it("plans every record through the config, and passes", async () => {
		const { api } = setup();
		const report = value(await dryRun(api));
		expect(report.valid).toBe(true);
		expect(report.invalid).toStrictEqual([]);
		expect(report.source).toMatchObject({ name: "ops", title: "Ops tickets", lines: 10 });
		expect(report.config).toMatchObject({
			path: CONFIG,
			revision: revisionOf(encoder.encode(CONFIG_TEXT)),
		});
		expect(report.files.map((f) => [f.path, f.id, f.status])).toStrictEqual([
			[".shipfr/milestones/m-1-launch.md", "m-1", "open"],
			[".shipfr/issues/ENG-7-sign-in.md", "ENG-7", "todo"],
			[".shipfr/issues/ENG-9-mail.md", "ENG-9", "in_progress"],
			[".shipfr/issues/ENG-10-docs.md", "ENG-10", "done"],
			[".shipfr/issues/ENG-8-sign-in-with-sso.md", "ENG-8", "canceled"],
			[".shipfr/comments/ENG-7-c1.md", "ENG-7-c1", null],
		]);
		expect(report.counts.map((c) => [c.kind, c.total])).toStrictEqual([
			["issue", 4],
			["milestone", 1],
			["document", 0],
			["comment", 1],
			["person", 2],
			["attachment", 1],
		]);
		expect(report.lossy.map((l) => [l.item, l.records])).toStrictEqual([
			["file_name", 6],
			["frontmatter_style", 6],
			["renumbered", 1],
			["text_body", 1],
			["relation_extension", 1],
			["attachment_link", 1],
			["field_key", 1],
			["field_value", 1],
			["person", 2],
		]);
		expect(report.unresolved).toStrictEqual([
			{ record: "t-1", field: "blocked_by", value: "t-99" },
		]);
		expect(report.resumes).toBe(false);
		expect(report.fields).toContainEqual({
			kind: "issue",
			from: "fields: Story points",
			to: "extensions.ops.story_points",
			kept: "extension",
			records: 1,
		});
	});

	it("renumbers every issue with ids: renumber", async () => {
		const { api } = setup({
			config: CONFIG_TEXT.replace("---\nMapping", "ids: renumber\n---\nMapping"),
		});
		const report = value(await dryRun(api));
		expect(report.files.filter((f) => f.kind === "issue").map((f) => f.id)).toStrictEqual([
			"ENG-1",
			"ENG-2",
			"ENG-3",
			"ENG-4",
		]);
	});
});

describe("a project already in use", () => {
	const EXISTING = {
		issue: [
			"---",
			"schema_version: 1",
			'uid: "019b4a2c-5f10-7000-8000-000000000907"',
			'id: "ENG-7"',
			`project_uid: "${ENG_UID}"`,
			'title: "Ours"',
			"status: todo",
			'created_at: "2026-10-01T09:00:00Z"',
			"---",
			"Ours.",
			"",
		].join("\n"),
		milestone: [
			"---",
			"schema_version: 1",
			'uid: "019b4a2c-5f10-7000-8000-000000000901"',
			'id: "m-1"',
			`project_uid: "${ENG_UID}"`,
			'title: "Ours"',
			"status: open",
			"---",
			"",
		].join("\n"),
		document: "---\nid: doc-1\ntitle: Notes\n---\nNotes.\n",
		comment: [
			"---",
			"schema_version: 1",
			'uid: "019b4a2c-5f10-7000-8000-000000000971"',
			'id: "ENG-7-c1"',
			`project_uid: "${ENG_UID}"`,
			'issue_uid: "019b4a2c-5f10-7000-8000-000000000907"',
			'actor: "dana"',
			'via: "cli"',
			'created_at: "2026-10-02T09:00:00Z"',
			"---",
			"Ours too.",
			"",
		].join("\n"),
	};
	/** An issue, a milestone, a document and a comment of the project's own: ENG-7 and m-1 are taken. */
	const inUse = (content: MemoryContent): void => {
		content.issue(ROOT, "ENG-7-ours.md", EXISTING.issue);
		content.milestone(ROOT, "m-1-ours.md", EXISTING.milestone);
		content.document(ROOT, "docs/notes.md", EXISTING.document);
		content.comment(ROOT, "ENG-7-c1.md", EXISTING.comment);
	};
	const untouched = (content: MemoryContent): void => {
		expect(issueFile(content, "ENG-7")).toBe(EXISTING.issue);
		expect(content.milestoneText(ROOT, "m-1-ours.md")).toBe(EXISTING.milestone);
		expect(decoder.decode(content.documents.get(`${ROOT}/docs/notes.md`) as Uint8Array)).toBe(
			EXISTING.document,
		);
		expect(content.commentText(ROOT, "ENG-7-c1.md")).toBe(EXISTING.comment);
	};
	/** The import as the dry run printed it; `null` leaves out the plan's revision. */
	const applyIn = (
		api: Api,
		report: BundleImportReport,
		plan: string | null = report.plan_revision,
	) =>
		call<BundleImportApplied>(api, {
			mode: "apply",
			source_revision: report.source.revision,
			config_revision: report.config.revision,
			...(plan === null ? {} : { plan_revision: plan }),
		});

	it("adds the bundle's records beside the project's own, a taken key renumbered, and writes nothing that was there", async () => {
		const { api, content } = setup({ extra: inUse });
		const report = value(await dryRun(api));
		expect(report.valid).toBe(true);
		expect(report.empty_target).toBe(false);
		expect(report.target).toStrictEqual({ issues: 1, milestones: 1, documents: 1, comments: 1 });
		expect(report.collisions).toStrictEqual([]);
		// ENG-7 is the project's: t-1 takes the next number; ENG-8 is free and kept; OPS-2 doesn't fit the key.
		expect(report.ids).toStrictEqual([
			{ kind: "milestone", record: "ms-1", from: "ms-1", to: "m-2", kept: false },
			{ kind: "issue", record: "t-1", from: "ENG-7", to: "ENG-9", kept: false },
			{ kind: "issue", record: "t-2", from: "OPS-2", to: "ENG-10", kept: false },
			{ kind: "issue", record: "t-4", from: "ENG-8", to: "ENG-8", kept: true },
		]);
		expect(report.files.map((f) => f.id)).toStrictEqual([
			"m-2",
			"ENG-9",
			"ENG-10",
			"ENG-11",
			"ENG-8",
			"ENG-9-c1",
		]);
		expect(report.plan_revision).toMatch(/^sha256:[0-9a-f]{64}$/);

		// Without the plan's revision, the import needs an empty project, as before.
		const before = state(content);
		const bare = error(await applyIn(api, report, null));
		expect(bare.code).toBe("conflict.project_not_empty");
		expect(bare.hint).toContain("--plan-revision");
		expect(state(content)).toBe(before);

		const applied = value(await applyIn(api, report));
		expect(applied).toMatchObject({ resumed: false, written: 6 });
		untouched(content);
		expect(issueFile(content, "ENG-9")).toContain('  ops:\n    key: "ENG-7"\n');
		expect(content.commentText(ROOT, "ENG-9-c1.md")).toContain('id: "ENG-9-c1"\n');
		const check = value(await verify(api));
		expect(check.equal).toBe(true);
		expect(check.counts).toContainEqual({ kind: "issue", compared: 4, differing: 0 });
		const again = error(await applyIn(api, report));
		expect(again.code).toBe("conflict.already_imported");
		expect(error(await dryRun(api))).toStrictEqual(again);
		untouched(content);

		// The project grows after the import: the renumbered records keep the IDs they have, and the check still holds.
		content.issue(
			ROOT,
			"ENG-12-later.md",
			EXISTING.issue.replace(/000000000907"\nid: "ENG-7"/, '000000000912"\nid: "ENG-12"'),
		);
		content.milestone(
			ROOT,
			"m-3-later.md",
			EXISTING.milestone.replace(/000000000901"\nid: "m-1"/, '000000000903"\nid: "m-3"'),
		);
		expect(value(await verify(api)).equal).toBe(true);
	});

	it("refuses a planned path or UID the project has, workflow: generate, and a project changed since the dry run, writing nothing", async () => {
		// A comment file at a planned path.
		const stray = setup({
			extra: (c) => {
				inUse(c);
				c.comment(ROOT, "ENG-9-c1.md", "Left behind.\n");
			},
		});
		const strayReport = value(await dryRun(stray.api));
		expect(strayReport.collisions).toStrictEqual([
			{
				kind: "path",
				value: ".shipfr/comments/ENG-9-c1.md",
				path: ".shipfr/comments/ENG-9-c1.md",
				existing: ".shipfr/comments/ENG-9-c1.md",
			},
		]);
		let before = state(stray.content);
		expect(error(await applyIn(stray.api, strayReport)).code).toBe("conflict.project_not_empty");
		expect(state(stray.content)).toBe(before);

		// An issue carrying the UID a bundle record gets.
		const t2 = nameUid(ENG_UID, "ops:issue:t-2");
		const copied = setup({
			extra: (c) => {
				inUse(c);
				c.issue(
					ROOT,
					"ENG-30-copy.md",
					EXISTING.issue.replace(/uid: "[^"]+"\nid: "ENG-7"/, `uid: "${t2}"\nid: "ENG-30"`),
				);
			},
		});
		const copiedReport = value(await dryRun(copied.api));
		expect(copiedReport.collisions).toMatchObject([
			{
				kind: "uid",
				value: t2,
				// The file with t-2's UID reads as the import's own, so t-2 keeps its ID; a first run refuses it.
				path: ".shipfr/issues/ENG-30-mail.md",
				existing: ".shipfr/issues/ENG-30-copy.md",
			},
		]);
		before = state(copied.content);
		expect(error(await applyIn(copied.api, copiedReport)).code).toBe("conflict.project_not_empty");
		expect(state(copied.content)).toBe(before);

		// workflow: generate would change the workflow the project's issues are read with.
		const generating = setup({
			extra: inUse,
			config: CONFIG_TEXT.replace("---\nMapping", "workflow: generate\n---\nMapping"),
		});
		const refused = error(await dryRun(generating.api));
		expect(refused.code).toBe("import.config_invalid");
		expect(JSON.stringify(refused.details)).toContain("is in use");

		// ENG-9 taken after the dry run: the plan moved, so the import is refused.
		const moved = setup({ extra: inUse });
		const movedReport = value(await dryRun(moved.api));
		moved.content.issue(
			ROOT,
			"ENG-9-theirs.md",
			EXISTING.issue.replace(
				/uid: "[^"]+"\nid: "ENG-7"/,
				`uid: "019b4a2c-5f10-7000-8000-000000000909"\nid: "ENG-9"`,
			),
		);
		before = state(moved.content);
		const changed = error(await applyIn(moved.api, movedReport));
		expect(changed.code).toBe("conflict.target_changed");
		expect(state(moved.content)).toBe(before);

		// An empty project that is in use by the time of the import is refused too.
		const filled = setup();
		const filledReport = value(await dryRun(filled.api));
		expect(filledReport.plan_revision).toMatch(/^sha256:/);
		inUse(filled.content);
		before = state(filled.content);
		expect(error(await applyIn(filled.api, filledReport, null)).code).toBe(
			"conflict.project_not_empty",
		);
		expect(state(filled.content)).toBe(before);
	});

	it("resumes a killed import into a project in use with the same plan, then verifies only its own records", async () => {
		const killed = setup({ extra: inUse });
		const first = value(await dryRun(killed.api));
		let stopped = false;
		killed.content.beforeCreate = (path) => {
			if (stopped || path === ".shipfr/issues/ENG-11-docs.md") {
				stopped = true;
				throw new Error("killed");
			}
		};
		killed.content.discardFiles = async () => [];
		error(await applyIn(killed.api, first));
		killed.content.beforeCreate = undefined;
		Reflect.deleteProperty(killed.content, "discardFiles");
		const again = value(await dryRun(killed.api));
		expect(again.resumes).toBe(true);
		expect(again.collisions).toStrictEqual([]);
		expect(again.plan_revision).toBe(first.plan_revision);
		expect(again.files.map((f) => f.id)).toStrictEqual(first.files.map((f) => f.id));
		const resumed = value(await applyIn(killed.api, again));
		expect(resumed).toMatchObject({ resumed: true, written: 3 });
		untouched(killed.content);
		expect(value(await verify(killed.api)).equal).toBe(true);
	});
});

describe("comments", () => {
	/** The fixture's issues and people, and comments on two issues: out of time order, a reply, no author, a lost parent. */
	const withComments = (comments: readonly unknown[]): string =>
		bundleText([...RECORDS.filter((r) => (r as { kind: string }).kind !== "comment"), ...comments]);
	const COMMENTS = [
		{
			kind: "comment",
			id: "c-2",
			issue: "t-1",
			author: "u-2",
			created_at: "2026-11-03T10:00:00Z",
			body: { format: "markdown", text: "Second.\r\n\r\n" },
		},
		{
			kind: "comment",
			id: "c-1",
			issue: "t-1",
			author: "u-1",
			created_at: "2026-11-02T10:00:00Z",
			body: { format: "markdown", text: "\nFirst, **with** Markdown." },
		},
		{
			kind: "comment",
			id: "c-3",
			issue: "t-1",
			author: "u-9",
			created_at: "2026-11-03T10:00:00Z",
			parent: "c-1",
			body: { format: "markdown", text: "A reply." },
		},
		{
			kind: "comment",
			id: "c-4",
			issue: "t-2",
			parent: "c-99",
			body: { format: "text", text: "Plain *text*." },
		},
	];

	it("plans one comment file per record, numbered per issue in time order, with replies and their source", async () => {
		const { api } = setup({ bundle: withComments(COMMENTS) });
		const report = value(await dryRun(api));
		expect(report.valid).toBe(true);
		const comments = report.files.filter((f) => f.kind === "comment");
		expect(comments.map((f) => [f.path, f.id, f.source])).toStrictEqual([
			[".shipfr/comments/ENG-7-c1.md", "ENG-7-c1", "line 11"],
			[".shipfr/comments/ENG-7-c2.md", "ENG-7-c2", "line 10"],
			[".shipfr/comments/ENG-7-c3.md", "ENG-7-c3", "line 12"],
			[".shipfr/comments/ENG-9-c1.md", "ENG-9-c1", "line 13"],
		]);
		expect(report.counts).toContainEqual({ kind: "comment", total: 4, statuses: {} });
		expect(report.unresolved).toContainEqual({ record: "c-4", field: "parent", value: "c-99" });
		expect(report.lossy.map((l) => l.item)).not.toContain("comment");
		expect(report.fields).toContainEqual({
			kind: "comment",
			from: "parent",
			to: "reply_to",
			kept: "changed",
			records: 2,
		});
	});

	it("writes each comment as ADR 0021's file, all with the issues, and verifies them", async () => {
		const { api, content } = setup({ bundle: withComments(COMMENTS) });
		const applied = value(await apply(api));
		expect(applied.written).toBe(9);
		const uid = (id: string): string => applied.files.find((f) => f.id === id)?.uid ?? "";
		expect(content.commentText(ROOT, "ENG-7-c3.md")).toBe(
			[
				"---",
				"schema_version: 1",
				`uid: "${uid("ENG-7-c3")}"`,
				'id: "ENG-7-c3"',
				`project_uid: "${ENG_UID}"`,
				`issue_uid: "${uid("ENG-7")}"`,
				'actor: "u-9"',
				'via: "import bundle"',
				'created_at: "2026-11-03T10:00:00Z"',
				`reply_to: "${uid("ENG-7-c1")}"`,
				"extensions:",
				"  import:",
				'    source: "ops"',
				'    id: "c-3"',
				"---",
				"A reply.",
				"",
			].join("\n"),
		);
		expect(content.commentText(ROOT, "ENG-7-c1.md")).toContain('actor: "asha"\n');
		expect(content.commentText(ROOT, "ENG-7-c1.md")).toMatch(
			/---\nFirst, \*\*with\*\* Markdown\.\n$/,
		);
		expect(content.commentText(ROOT, "ENG-7-c2.md")).toContain('actor: "Bo Chen"\n');
		expect(content.commentText(ROOT, "ENG-7-c2.md")).toMatch(/---\nSecond\.\n$/);
		// No author: the source's name; no time: the import's start; a parent outside the bundle kept with the source.
		const lone = content.commentText(ROOT, "ENG-9-c1.md");
		expect(lone).toContain(
			'actor: "ops"\nvia: "import bundle"\ncreated_at: "2026-11-29T12:34:56Z"\n',
		);
		expect(lone).toContain(
			'  import:\n    source: "ops"\n    id: "c-4"\n    parent: "c-99"\n---\nPlain *text*.\n',
		);
		// Every reader sees them: issue show, in order, with the reply named.
		const shown = value(await api.showIssue({ scope: { cwd: ROOT }, ref: "ENG-7" }));
		expect(shown.comments?.total).toBe(3);
		expect(shown.comments?.latest.map((c) => [c.id, c.actor, c.reply_to])).toStrictEqual([
			["ENG-7-c1", "asha", null],
			["ENG-7-c2", "Bo Chen", null],
			["ENG-7-c3", "u-9", "ENG-7-c1"],
		]);
		expect(value(await verify(api)).counts).toContainEqual({
			kind: "comment",
			compared: 4,
			differing: 0,
		});

		// An edited comment is a difference; one added since is not the import's, so the check leaves it alone.
		content.comment(
			ROOT,
			"ENG-7-c2.md",
			content.commentText(ROOT, "ENG-7-c2.md").replace("Second.", "Changed."),
		);
		value(
			await api.addComment({
				scope: { cwd: ROOT },
				ref: "ENG-9",
				body: "Later.",
				author: { actor: "dana", via: "cli" },
			}),
		);
		const refused = error(await verify(api));
		expect((refused.details as { report: BundleImportCheck }).report.differences).toMatchObject([
			{ kind: "comment", record: "c-2", field: "body", expected: "Second.", actual: "Changed." },
		]);
	});

	it("comments: skip imports none and says so", async () => {
		const { api, content } = setup({
			bundle: withComments(COMMENTS),
			config: CONFIG_TEXT.replace("---\nMapping", "comments: skip\n---\nMapping"),
		});
		const report = value(await dryRun(api));
		expect(report.files.some((f) => f.kind === "comment")).toBe(false);
		expect(report.lossy).toContainEqual({
			item: "comment",
			message: expect.stringContaining("comments: skip"),
			records: 4,
		});
		value(await apply(api));
		expect(content.comments.get(ROOT)?.size ?? 0).toBe(0);
		expect(value(await verify(api)).equal).toBe(true);
	});

	it("refuses a comment on no issue of the bundle, an empty one and comments: wait, writing nothing", async () => {
		for (const [bundle, config, code] of [
			[
				withComments([
					{ kind: "comment", id: "c-1", issue: "t-77", body: { format: "markdown", text: "Hi" } },
				]),
				undefined,
				"import.records_invalid",
			],
			[
				withComments([
					{ kind: "comment", id: "c-1", issue: "t-1", body: { format: "markdown", text: " \n " } },
				]),
				undefined,
				"import.records_invalid",
			],
			[
				withComments([{ kind: "comment", id: "c-1", issue: "t-1" }]),
				undefined,
				"import.records_invalid",
			],
			[
				withComments(COMMENTS),
				CONFIG_TEXT.replace("---\nMapping", "comments: wait\n---\nMapping"),
				"import.config_invalid",
			],
		] as const) {
			const { api, content } = setup({ bundle, ...(config === undefined ? {} : { config }) });
			const before = state(content);
			expect(error(await dryRun(api)).code).toBe(code);
			const refused = await call(api, {
				mode: "apply",
				source_revision: `sha256:${"0".repeat(64)}`,
				config_revision: `sha256:${"0".repeat(64)}`,
			});
			expect(refused.ok).toBe(false);
			expect(state(content)).toBe(before);
		}
	});

	it("undoes the comments with the issues when a write fails part-way, and resumes a killed run", async () => {
		const failing = setup({ bundle: withComments(COMMENTS) });
		const before = state(failing.content);
		const report = value(await dryRun(failing.api));
		failing.content.beforeCreate = (path) => {
			if (path === ".shipfr/comments/ENG-7-c3.md") throw new Error("disk full");
		};
		const failed = error(
			await call(failing.api, {
				mode: "apply",
				source_revision: report.source.revision,
				config_revision: report.config.revision,
			}),
		);
		expect(failed.message).toContain("The import was undone: the project is as it was.");
		failing.content.beforeCreate = undefined;
		expect(state(failing.content)).toBe(before);

		const killed = setup({ bundle: withComments(COMMENTS) });
		const first = value(await dryRun(killed.api));
		let stopped = false;
		killed.content.beforeCreate = (path) => {
			if (stopped || path === ".shipfr/comments/ENG-7-c2.md") {
				stopped = true;
				throw new Error("killed");
			}
		};
		killed.content.discardFiles = async () => [];
		error(
			await call(killed.api, {
				mode: "apply",
				source_revision: first.source.revision,
				config_revision: first.config.revision,
			}),
		);
		killed.content.beforeCreate = undefined;
		Reflect.deleteProperty(killed.content, "discardFiles");
		expect([...(killed.content.comments.get(ROOT)?.keys() ?? [])]).toStrictEqual(["ENG-7-c1.md"]);
		const again = value(await dryRun(killed.api));
		const resumed = value(
			await call<BundleImportApplied>(killed.api, {
				mode: "apply",
				source_revision: again.source.revision,
				config_revision: again.config.revision,
			}),
		);
		expect(resumed).toMatchObject({ resumed: true, written: 3 });
		expect(value(await verify(killed.api)).equal).toBe(true);
	});
});

describe("an issue without dates", () => {
	const undated = RECORDS.map((r) => {
		const record = r as { kind: string; created_at?: string; updated_at?: string };
		if (record.kind !== "issue") return r;
		const { created_at: _c, updated_at: _u, ...rest } = record;
		return rest;
	});

	it("takes the import's start time as created_at, reported in the fields, and verifies equal", async () => {
		const { api, content } = setup({ bundle: bundleText(undated) });
		const report = value(await dryRun(api));
		expect(report.valid).toBe(true);
		expect(report.fields).toContainEqual({
			kind: "issue",
			from: "created_at (none)",
			to: "created_at: the import's start",
			kept: "changed",
			records: 4,
		});
		const applied = value(
			await call<BundleImportApplied>(api, {
				mode: "apply",
				source_revision: report.source.revision,
				config_revision: report.config.revision,
			}),
		);
		expect(applied.origin.started_at).toBe("2026-11-29T12:34:56Z");
		for (const id of ["ENG-7", "ENG-8", "ENG-9", "ENG-10"]) {
			expect(issueFile(content, id)).toContain('created_at: "2026-11-29T12:34:56Z"\n');
		}
		expect(value(await verify(api)).equal).toBe(true);
	});

	it("keeps the first run's start time when a killed import resumes", async () => {
		const { api, content, ports } = setup({ bundle: bundleText(undated) });
		const report = value(await dryRun(api));
		let creates = 0;
		let stopped = false;
		content.beforeCreate = (path) => {
			if (stopped) throw new Error("killed");
			if (path.startsWith(".shipfr/issues/") && ++creates === 2) {
				stopped = true;
				throw new Error("killed");
			}
		};
		content.discardFiles = async () => [];
		error(
			await call(api, {
				mode: "apply",
				source_revision: report.source.revision,
				config_revision: report.config.revision,
			}),
		);
		content.beforeCreate = undefined;
		Reflect.deleteProperty(content, "discardFiles");
		// Later, by another clock: the resume and the check use the start time the origin recorded.
		(ports as { clock: { now: () => Date } }).clock = {
			now: () => new Date("2026-12-01T08:00:00Z"),
		};
		const later = createShipfr(ports);
		const again = value(await dryRun(later));
		const resumed = value(
			await call<BundleImportApplied>(later, {
				mode: "apply",
				source_revision: again.source.revision,
				config_revision: again.config.revision,
			}),
		);
		expect(resumed.resumed).toBe(true);
		expect(issueFile(content, "ENG-10")).toContain('created_at: "2026-11-29T12:34:56Z"\n');
		expect(value(await verify(later)).equal).toBe(true);
	});
});

describe("the import", () => {
	it("writes every record as the config places it, and records the origin in the config file", async () => {
		const { api, content, ports } = setup();
		const applied = value(await apply(api));
		expect(applied).toMatchObject({ mode: "apply", resumed: false, written: 6 });
		expect(issueFile(content, "ENG-7")).toBe(
			[
				"---",
				"schema_version: 1",
				`uid: "${applied.files[1]?.uid}"`,
				'id: "ENG-7"',
				`project_uid: "${ENG_UID}"`,
				'title: "Sign in"',
				"status: todo",
				'created_at: "2026-11-01T09:00:00Z"',
				"type: bug",
				"priority: urgent",
				'assignee: "asha"',
				"labels:",
				"  - auth",
				"  - design",
				"  - Acme",
				'due: "2026-12-15"',
				"estimate:",
				"  value: 3",
				"  unit: points",
				`milestone_uid: "${applied.files[0]?.uid}"`,
				`blocked_by:\n  - "${applied.files[2]?.uid}"`,
				"extensions:",
				"  ops:",
				'    key: "ENG-7"',
				'    url: "https://tickets.example/t-1"',
				'    status: "Open"',
				'    priority: "P1"',
				'    type: "Bug"',
				'    assignee: "u-1"',
				"    labels:",
				'      - "auth"',
				'      - "needs-design"',
				'      - "spam"',
				"    relations:",
				"      related:",
				'        - "t-3"',
				"      blocked_by:",
				'        - "t-99"',
				"    attachments:",
				"      a1:",
				'        id: "a-1"',
				'        title: "Mockup"',
				'        url: "https://files.example/m.png"',
				"    story_points: 5",
				'    tags: "[1,2]"',
				"---",
				"Users sign in.",
				"",
				"## Acceptance criteria",
				"",
				"- [x] AC-1 Works with a password",
				"- [ ] AC-2 Tested",
				"",
				"## Definition of Done",
				"",
				"- [ ] DOD-1 Docs updated",
				"",
			].join("\n"),
		);
		// A child keeps its own key with its parent's UID; a renumbered key stays in the extension.
		expect(issueFile(content, "ENG-8")).toContain(`parent_uid: "${applied.files[1]?.uid}"`);
		expect(issueFile(content, "ENG-9")).toContain('assignee: "Bo Chen"');
		expect(issueFile(content, "ENG-9")).toContain('    key: "OPS-2"\n');
		expect(issueFile(content, "ENG-10")).toContain("---\nPlain *text*.\n");
		const milestone = decoder.decode(
			content.milestones.get(ROOT)?.get("m-1-launch.md") as Uint8Array,
		);
		expect(milestone).toContain('status: open\ndue: "2026-12-20"\n');
		// The origin, inserted into the config file with every other byte kept, its comment and notes included.
		const config = configText(content);
		expect(config).toMatch(
			/ {2}"related": extension\norigin:\n {2}source_revision: "sha256:[0-9a-f]{64}"\n {2}started_at: "[^"]+"\n {2}completed_at: "[^"]+"\n {2}issues: 4\n {2}milestones: 1\n {2}documents: 0\n---\nMapping notes stay as written.\n$/,
		);
		expect(config.startsWith(CONFIG_TEXT.slice(0, CONFIG_TEXT.indexOf("---\nMapping")))).toBe(true);
		expect(applied.config.revision).toBe(revisionOf(encoder.encode(config)));
		// No workflow file, no descriptor change: the project's own workflow (the simple preset) took the statuses.
		expect(content.workflows.get(ROOT)?.size ?? 0).toBe(0);
		expect(
			ports.events.changes.map((c) => [c.kind, "fields" in c ? c.fields : null]),
		).toStrictEqual([["project.edited", ["import"]]]);
		expect(ports.runtime.writes.size).toBe(0);
		expect(value(await verify(api))).toMatchObject({ equal: true, levels: ["bundle"] });
	});

	it("refuses an issue whose criteria a code block left open would hide, writing nothing (SHIP-541)", async () => {
		const body = { format: "markdown", text: "Steps:\n\n```\nnpm test\n" };
		const { api, content } = setup({
			bundle: bundleText(
				RECORDS.map((record) =>
					(record as { id: string }).id === "t-1" ? { ...(record as object), body } : record,
				),
			),
		});
		const before = state(content);
		const report = error(await dryRun(api)).details?.report as BundleImportReport;
		expect(report.invalid).toMatchObject([
			{
				diagnostics: [
					{
						code: "import.source_invalid",
						key: "body",
						message: expect.stringContaining("line 3 of the body"),
					},
				],
			},
		]);
		expect(state(content)).toBe(before);
	});

	it("refuses a stale bundle or config revision, writing nothing", async () => {
		const { api, content, bundles } = setup();
		const report = value(await dryRun(api));
		const before = state(content);
		bundles.files.set(BUNDLE, encoder.encode(bundleText(RECORDS.slice(0, -1))));
		expect(
			error(
				await call(api, {
					mode: "apply",
					source_revision: report.source.revision,
					config_revision: report.config.revision,
				}),
			).code,
		).toBe("conflict.source_changed");
		bundles.files.set(BUNDLE, encoder.encode(bundleText()));
		content.importConfig(ROOT, "ops.md", `${CONFIG_TEXT}More notes.\n`);
		const changed = state(content);
		expect(
			error(
				await call(api, {
					mode: "apply",
					source_revision: report.source.revision,
					config_revision: report.config.revision,
				}),
			),
		).toMatchObject({ code: "conflict.config_changed", details: { path: CONFIG } });
		expect(state(content)).toBe(changed);
		expect(before).not.toBe(changed);
		expect(
			error(await call(api, { mode: "apply", source_revision: report.source.revision })).details,
		).toMatchObject({ field: "config_revision" });
	});

	it("refuses an unknown status at apply too, writing nothing", async () => {
		const { api, content, bundles } = setup();
		const report = value(await dryRun(api));
		bundles.files.set(
			BUNDLE,
			encoder.encode(
				bundleText([
					...RECORDS,
					{
						kind: "issue",
						id: "t-9",
						title: "X",
						status: "Limbo",
						created_at: "2026-11-04T09:00:00Z",
					},
				]),
			),
		);
		const before = state(content);
		expect(
			error(
				await call(api, {
					mode: "apply",
					source_revision: report.source.revision,
					config_revision: report.config.revision,
				}),
			).code,
		).toBe("import.config_incomplete");
		expect(state(content)).toBe(before);
	});

	it("undoes everything when a planned file appears during the import", async () => {
		const { api, content } = setup();
		const report = value(await dryRun(api));
		const before = state(content);
		let creates = 0;
		content.beforeCreate = (path) => {
			if (path.startsWith(".shipfr/issues/") && ++creates === 2) {
				content.issue(ROOT, "ENG-9-mail.md", issueText(9, { status: "todo" }));
			}
		};
		const failed = error(
			await call(api, {
				mode: "apply",
				source_revision: report.source.revision,
				config_revision: report.config.revision,
			}),
		);
		expect(failed.code).toBe("conflict.project_not_empty");
		expect(failed.message).toContain("The import was undone: the project is as it was.");
		content.beforeCreate = undefined;
		content.issues.get(ROOT)?.delete("ENG-9-mail.md");
		expect(state(content)).toBe(before);
	});

	it("resumes a killed import from a new dry run, then verifies equal", async () => {
		const { api, content } = setup();
		const report = value(await dryRun(api));
		let creates = 0;
		let stopped = false;
		content.beforeCreate = (path) => {
			if (stopped) throw new Error("killed");
			if (path.startsWith(".shipfr/issues/") && ++creates === 3) {
				stopped = true;
				throw new Error("killed");
			}
		};
		content.discardFiles = async () => [];
		expect(
			error(
				await call(api, {
					mode: "apply",
					source_revision: report.source.revision,
					config_revision: report.config.revision,
				}),
			).details,
		).toMatchObject({ undone: false });
		content.beforeCreate = undefined;
		Reflect.deleteProperty(content, "discardFiles");
		expect(configText(content)).toContain("started_at");
		expect(configText(content)).not.toContain("completed_at");
		// The config file now holds the origin, so its revision moved on: the old one is refused.
		expect(
			error(
				await call(api, {
					mode: "apply",
					source_revision: report.source.revision,
					config_revision: report.config.revision,
				}),
			).code,
		).toBe("conflict.config_changed");
		const again = value(await dryRun(api));
		expect(again.resumes).toBe(true);
		const resumed = value(
			await call<BundleImportApplied>(api, {
				mode: "apply",
				source_revision: again.source.revision,
				config_revision: again.config.revision,
			}),
		);
		expect(resumed).toMatchObject({ resumed: true, written: 3 });
		expect(value(await verify(api)).equal).toBe(true);
	});

	it("runs once: a repeat is refused, and a project that holds issues is refused, writing nothing", async () => {
		const { api, content } = setup();
		const planned = value(await dryRun(api));
		value(await apply(api));
		const after = state(content);
		const repeat = error(
			await call<BundleImportApplied>(api, {
				mode: "apply",
				source_revision: planned.source.revision,
				config_revision: planned.config.revision,
			}),
		);
		expect(repeat.code).toBe("conflict.already_imported");
		// The dry run answers as the import does, with when it finished, so it offers no import to be refused (SHIP-317).
		const dry = error(await dryRun(api));
		expect(dry).toStrictEqual(repeat);
		expect(dry.message).toBe(
			"ENG already holds an import from this bundle, finished at 2026-11-29T12:34:56Z; nothing was written.",
		);
		expect(dry.details).toMatchObject({ origin: { completed_at: "2026-11-29T12:34:56Z" } });
		expect(state(content)).toBe(after);

		const busy = setup({
			extra: (c) => {
				c.issue(ROOT, "ENG-1-existing.md", issueText(1, { status: "todo" }));
			},
		});
		const held = state(busy.content);
		expect(error(await apply(busy.api)).code).toBe("conflict.project_not_empty");
		expect(state(busy.content)).toBe(held);
	});

	it("verify finds a value changed since and the origin, and refuses", async () => {
		const { api, content } = setup();
		value(await apply(api));
		const name = [...(content.issues.get(ROOT)?.keys() ?? [])].find((n) => n.startsWith("ENG-9-"));
		const bytes = content.issues.get(ROOT)?.get(name ?? "") as Uint8Array;
		content.issue(
			ROOT,
			name ?? "",
			decoder.decode(bytes).replace("status: in_progress", "status: done"),
		);
		const refused = error(await verify(api));
		expect(refused.code).toBe("import.differences");
		expect((refused.details as { report: BundleImportCheck }).report.differences).toMatchObject([
			{
				level: "bundle",
				kind: "issue",
				record: "t-2",
				field: "status",
				expected: "in_progress",
				actual: "done",
			},
		]);
	});

	it("writes a workflow from the statuses with workflow: generate, and refuses it over a workflow set", async () => {
		const generate = CONFIG_TEXT.replace('  "Won\'t do": canceled\n', "").replace(
			"---\nMapping",
			"workflow: generate\n---\nMapping",
		);
		const header = { ...HEADER, statuses: HEADER.statuses.slice(0, 3) };
		const records = RECORDS.filter((r) => (r as { id?: string }).id !== "t-4");
		const { api, content } = setup({ config: generate, bundle: bundleText(records, header) });
		const applied = value(await apply(api));
		expect(applied.workflow).toBe(".shipfr/workflows/eng.md");
		expect(decoder.decode(content.descriptors.get(ROOT))).toContain("workflow: eng.md\n");
		expect(decoder.decode(content.workflows.get(ROOT)?.get("eng.md") as Uint8Array)).toContain(
			'  - slug: in_progress\n    label: "Doing"\n    category: started\n    next: [todo, done]\n',
		);
		expect(value(await verify(api)).equal).toBe(true);

		const set = setup({
			config: generate,
			bundle: bundleText(records, header),
			workflow: "simple",
		});
		expect(error(await dryRun(set.api))).toMatchObject({
			code: "import.config_invalid",
			details: { diagnostics: [{ key: "workflow" }] },
		});
	});
});

describe("the workflow of a project whose key is a name Windows keeps", () => {
	const con = (workflow?: string) =>
		setup({
			config: CONFIG_TEXT.replace('  "Won\'t do": canceled\n', "").replace(
				"---\nMapping",
				"workflow: generate\n---\nMapping",
			),
			bundle: bundleText(
				RECORDS.filter((r) => (r as { id?: string }).id !== "t-4"),
				{ ...HEADER, statuses: HEADER.statuses.slice(0, 3) },
			),
			extra: (content) => {
				content.descriptor(
					ROOT,
					descriptorText(ENG_UID, "CON", "Engine", [
						...(workflow === undefined ? [] : [`workflow: ${workflow}`]),
						"documentation:",
						"  - key: docs",
						"    path: docs",
					]),
				);
			},
		});

	it("is a file every system holds", async () => {
		const { api, content } = con();
		expect(value(await apply(api)).workflow).toBe(".shipfr/workflows/con-workflow.md");
		expect([...(content.workflows.get(ROOT)?.keys() ?? [])]).toStrictEqual(["con-workflow.md"]);
		expect(value(await verify(api)).equal).toBe(true);
	});

	it("is found by --verify under the name an earlier version gave it", async () => {
		const { api, content } = con();
		value(await apply(api));
		const files = content.workflows.get(ROOT) as Map<string, Uint8Array | string>;
		files.set("con.md", files.get("con-workflow.md") as Uint8Array);
		files.delete("con-workflow.md");
		const descriptor = decoder.decode(content.descriptors.get(ROOT));
		expect(descriptor).toContain("workflow: con-workflow.md");
		content.descriptor(ROOT, descriptor.replace("con-workflow.md", "con.md"));
		expect(value(await verify(api)).equal).toBe(true);
	});
});

describe("in a fork (ADR 0034)", () => {
	const FORK_UID = "019b3fa1-2ce8-7000-8000-0000000000f1";

	/** Makes the project a fork of itself: a new uid, the old one in forked_from, registered under the new one. */
	function fork(made: ReturnType<typeof setup>): void {
		made.content.descriptor(
			ROOT,
			descriptorText(FORK_UID, "ENG", "Engine", [
				"forked_from:",
				`  - uid: "${ENG_UID}"`,
				'    at: "2026-12-04T09:00:00Z"',
				"documentation:",
				"  - key: docs",
				"    path: docs",
			]),
		);
		made.ports.registry.entries = [{ uid: FORK_UID, path: ROOT, added_at: "2026-12-04T09:00:00Z" }];
	}

	it("verifies an import made before the fork, by the UID its records are named under", async () => {
		const made = setup();
		value(await apply(made.api));
		fork(made);
		const check = value(await verify(made.api));
		expect(check.equal).toBe(true);
		expect(check.counts).toContainEqual(expect.objectContaining({ kind: "issue", differing: 0 }));
	});

	it("resumes an import stopped before the fork, and it then verifies", async () => {
		const killed = setup();
		const first = value(await dryRun(killed.api));
		let stopped = false;
		killed.content.beforeCreate = (path) => {
			if (stopped || path.startsWith(".shipfr/issues/ENG-9")) {
				stopped = true;
				throw new Error("killed");
			}
		};
		killed.content.discardFiles = async () => [];
		error(await apply(killed.api));
		killed.content.beforeCreate = undefined;
		Reflect.deleteProperty(killed.content, "discardFiles");
		fork(killed);
		const again = value(await dryRun(killed.api));
		expect(again.resumes).toBe(true);
		expect(again.files.map((f) => f.id)).toStrictEqual(first.files.map((f) => f.id));
		const carried = issueFile(killed.content, "ENG-7");
		expect(carried).toContain(`project_uid: "${ENG_UID}"`);
		const resumed = value(await apply(killed.api));
		expect(resumed.resumed).toBe(true);
		expect(resumed.project.uid).toBe(FORK_UID);
		// Files written before the fork keep their bytes; the ones the resume writes are the fork's (ADR 0034).
		expect(issueFile(killed.content, "ENG-7")).toBe(carried);
		expect(issueFile(killed.content, "ENG-9")).toContain(`project_uid: "${FORK_UID}"`);
		expect(value(await verify(killed.api)).equal).toBe(true);
	});

	it("names a new import's records under the fork's UID", async () => {
		const made = setup();
		fork(made);
		value(await apply(made.api));
		expect(issueFile(made.content, "ENG-7")).toContain(`project_uid: "${FORK_UID}"`);
		expect(value(await verify(made.api)).equal).toBe(true);
	});
});
