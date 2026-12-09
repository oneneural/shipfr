import type {
	BundleImportApplied,
	BundleImportCheck,
	BundleImportInit,
	BundleImportReport,
	ImportFileInput,
	Outcome,
	ShipfrError,
} from "@shipfr/contracts";
import { DEFAULT_LIMITS } from "@shipfr/contracts";
import { parseSource } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { readImportConfig } from "../src/import-config.ts";
import { fileBundle } from "../src/import-file.ts";
import { markdownTable } from "../src/import-markdown.ts";
import { createShipfr } from "../src/index.ts";
import {
	descriptorText,
	MemoryBundles,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

// ADR 0034, SHIP-357.7: `shipfr import markdown`, a folder of Markdown files or one file split by heading or task
// item, read into the csv and json readers' table and run through the bundle's pipeline. The source is only read;
// every refusal writes nothing.

const ROOT = "/home/dana/ShipFR/ops";
const OPS_UID = "019b4a2c-5f10-7000-8000-000000000004";
const NOTES = "/work/ops/notes";
const PLAN = "/work/ops/plan.md";
const TODO = "/work/ops/TODO.md";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** A folder of notes: frontmatter with a nested key, a heading as title, a link by relative path, a file name title. */
const FOLDER: Record<string, string> = {
	[`${NOTES}/auth/rotate-keys.md`]: [
		"---",
		"status: Open",
		"priority: high",
		"tags: [auth, ops]",
		"parent: ../epic.md",
		"meta:",
		"  owner: Asha",
		"---",
		"",
		"# Rotate the keys",
		"",
		"Rotate every key, then check.",
		"",
	].join("\n"),
	[`${NOTES}/epic.md`]: ["---", "status: Doing", "---", "# Harden ops", "", "The epic."].join("\n"),
	[`${NOTES}/renew-cert.md`]: "---\nstatus: Open\n---\nRenew it before it lapses.\n",
	[`${NOTES}/.drafts/skip.md`]: "# Not imported\n",
};

/** One plan split by `##`: key lines open a section; text before the first is the preamble. */
const PLAN_TEXT = [
	"# Q1 plan",
	"",
	"Some intro.",
	"",
	"## Ship the importer",
	"Status: doing",
	"Labels: import, cli",
	"",
	"Build it on the pipeline.",
	"",
	"### Notes",
	"",
	"A sub-heading stays in the body.",
	"",
	"## Write the docs",
	"",
	"Note: check a real export first.",
	"",
	"Docs for the reader and the recipes.",
	"",
	"# Later",
	"",
	"Not imported.",
	"",
].join("\n");

const TODO_TEXT = [
	"# TODO",
	"",
	"- [ ] Rotate the keys",
	"  Every key, then check.",
	"- [x] Renew the cert",
	"- a plain item, not imported",
	"",
].join("\n");

function setup(
	options: {
		files?: Record<string, string>;
		configs?: Record<string, string>;
		documentBytes?: number;
	} = {},
) {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(OPS_UID, "OPS", "Ops"));
	if (options.documentBytes !== undefined) {
		const limits = { ...DEFAULT_LIMITS, document_bytes: options.documentBytes };
		content.limits = { current: () => limits };
	}
	for (const [name, text] of Object.entries(options.configs ?? {}))
		content.importConfig(ROOT, name, text);
	const bundles = new MemoryBundles();
	for (const [path, text] of Object.entries(
		options.files ?? { ...FOLDER, [PLAN]: PLAN_TEXT, [TODO]: TODO_TEXT },
	)) {
		bundles.files.set(path, encoder.encode(text));
	}
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: OPS_UID, path: ROOT, added_at: "2026-12-03T16:00:00Z" }),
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
	file: string,
	input: Omit<ImportFileInput, "scope" | "file" | "reader">,
): Promise<Outcome<T>> =>
	(await api.importFile({
		scope: { cwd: ROOT },
		reader: "markdown",
		file,
		...input,
	})) as Outcome<T>;
const init = (api: Api, file: string, name?: string) =>
	call<BundleImportInit>(api, file, { mode: "init", ...(name === undefined ? {} : { name }) });
const dryRun = (api: Api, file: string, name?: string) =>
	call<BundleImportReport>(api, file, { mode: "dry_run", ...(name === undefined ? {} : { name }) });
const verify = (api: Api, file: string, name?: string) =>
	call<BundleImportCheck>(api, file, { mode: "verify", ...(name === undefined ? {} : { name }) });
const applyWith = (api: Api, file: string, report: BundleImportReport, name?: string) =>
	call<BundleImportApplied>(api, file, {
		mode: "apply",
		source_revision: report.source.revision,
		config_revision: report.config.revision,
		plan_revision: report.plan_revision,
		...(name === undefined ? {} : { name }),
	});

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error, null, 2));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error("expected a failure");
	return outcome.error;
}

const configText = (content: MemoryContent, name: string): string => {
	const bytes = content.importConfigs.get(ROOT)?.get(name);
	if (bytes === undefined) throw new Error(`no ${name}`);
	return typeof bytes === "string" ? bytes : decoder.decode(bytes);
};

const issueFile = (content: MemoryContent, id: string): string => {
	const entry = [...(content.issues.get(ROOT) ?? [])].find(([name]) => name.startsWith(`${id}-`));
	if (entry === undefined) throw new Error(`no file for ${id}`);
	return typeof entry[1] === "string" ? entry[1] : decoder.decode(entry[1]);
};

/** The source's bytes, to show nothing was written to it. */
const sourceOf = (bundles: MemoryBundles): string =>
	JSON.stringify([...bundles.files].map(([path, bytes]) => [path, decoder.decode(bytes)]));

const table = (files: Record<string, string>, split: "file" | "heading" | "task", level = 2) =>
	markdownTable(
		Object.entries(files).map(([path, text]) => ({ path, bytes: encoder.encode(text) })),
		{ split, headingLevel: level, documentBytes: DEFAULT_LIMITS.document_bytes },
	);

describe("markdownTable", () => {
	it("split: file gives one record per file: frontmatter keys, the first heading as title, else the file name", () => {
		const read = table(
			{
				"auth/rotate-keys.md": FOLDER[`${NOTES}/auth/rotate-keys.md`] as string,
				"renew-cert.md": "Renew it before it lapses.\n",
				"no-status.md": "---\nstatus: Open\n---\n",
			},
			"file",
		);
		expect(read.columns).toStrictEqual(["status", "priority", "tags", "parent", "meta.owner"]);
		const [first, second, third] = read.records;
		expect(first?.values.get("meta.owner")).toBe("Asha");
		expect(first?.given).toStrictEqual({
			label: "auth/rotate-keys.md",
			file: "auth/rotate-keys.md",
			title: "Rotate the keys",
			body: "Rotate every key, then check.",
			keyedBody: "# Rotate the keys\n\nRotate every key, then check.",
			status: "open",
		});
		expect(second?.given).toMatchObject({
			title: "renew-cert",
			body: "Renew it before it lapses.",
		});
		expect(third?.given).toMatchObject({ title: "no-status", body: null, keyedBody: null });
		expect(read.preamble).toStrictEqual([]);
	});

	it("split: heading gives one record per heading of the level, with its key lines; the rest is preamble", () => {
		const read = table({ "plan.md": PLAN_TEXT }, "heading");
		expect(read.records.map((r) => [r.given?.label, r.given?.title, r.line])).toStrictEqual([
			["plan.md#1", "Ship the importer", 5],
			["plan.md#2", "Write the docs", 15],
		]);
		expect([...(read.records[0]?.values ?? [])]).toStrictEqual([
			["Status", "doing"],
			["Labels", "import, cli"],
		]);
		// The key lines stay in the body, byte for byte; a deeper heading too.
		expect(read.records[0]?.given?.body).toBe(
			"Status: doing\nLabels: import, cli\n\nBuild it on the pipeline.\n\n### Notes\n\nA sub-heading stays in the body.",
		);
		expect(read.records[1]?.values.size).toBe(0);
		expect(read.preamble).toStrictEqual([{ file: "plan.md", lines: 4 }]);
		expect(
			table({ "plan.md": PLAN_TEXT }, "heading", 1).records.map((r) => r.given?.title),
		).toStrictEqual(["Q1 plan", "Later"]);
	});

	it("split: task gives one record per top-level task item: checked or unchecked, its lines unindented", () => {
		const read = table({ "TODO.md": TODO_TEXT }, "task");
		expect(read.records.map((r) => r.given)).toStrictEqual([
			{
				label: "TODO.md#1",
				file: "TODO.md",
				title: "Rotate the keys",
				body: "Every key, then check.",
				keyedBody: "Every key, then check.",
				status: "unchecked",
			},
			{
				label: "TODO.md#2",
				file: "TODO.md",
				title: "Renew the cert",
				body: null,
				keyedBody: null,
				status: "checked",
			},
		]);
		expect(read.preamble).toStrictEqual([{ file: "TODO.md", lines: 2 }]);
	});

	it("refuses a file over document_bytes, or not UTF-8, on its own", () => {
		const read = markdownTable(
			[
				{ path: "big.md", bytes: encoder.encode("x".repeat(20)) },
				{ path: "bad.md", bytes: new Uint8Array([0xff, 0xfe, 0x00]) },
				{ path: "ok.md", bytes: encoder.encode("# OK\n") },
			],
			{ split: "file", headingLevel: 2, documentBytes: 10 },
		);
		expect(read.records.map((r) => [r.given?.label, r.problemCode ?? null])).toStrictEqual([
			["big.md", "limit.exceeded"],
			["bad.md", "import.source_invalid"],
			["ok.md", null],
		]);
		const built = fileBundle(
			read,
			{ columns: new Map(), listSeparator: "," },
			{
				name: "markdown",
				title: null,
			},
		);
		expect(built.problems.map((p) => [p.source, p.diagnostics[0]?.code])).toStrictEqual([
			["big.md", "limit.exceeded"],
			["bad.md", "import.source_invalid"],
		]);
	});
});

const configOf = (text: string) =>
	readImportConfig(parseSource(encoder.encode(text)), ".shipfr/imports/x.md", "markdown");

describe("the markdown config keys", () => {
	it("reads split, heading_level and keys, and needs no keys at all", () => {
		const read = configOf(
			[
				"---",
				"schema_version: 1",
				"source: markdown",
				"namespace: markdown",
				"split: heading",
				"heading_level: 3",
				"keys:",
				'  "Status": status',
				"statuses:",
				'  "doing": in_progress',
				"---",
				"",
			].join("\n"),
		);
		if (!read.ok) throw new Error(JSON.stringify(read.diagnostics));
		expect(read.config.split).toBe("heading");
		expect(read.config.headingLevel).toBe(3);
		expect([...read.config.columns]).toStrictEqual([["Status", "status"]]);
		const bare = configOf(
			"---\nschema_version: 1\nsource: markdown\nnamespace: markdown\nstatuses: {}\n---\n",
		);
		expect(bare.ok && bare.config.split).toBe(null);
	});

	it("refuses the keys the ADR names, a body target and a wrong split or level, by name", () => {
		const read = configOf(
			[
				"---",
				"schema_version: 1",
				"source: markdown",
				"namespace: markdown",
				"split: paragraph",
				"heading_level: 7",
				"columns: {}",
				"paths: {}",
				'delimiter: ","',
				'list_separator: ","',
				"records: issues",
				"comments: write",
				"attachments: link",
				"relations: {}",
				"keys:",
				'  "Notes": body',
				"statuses: {}",
				"---",
				"",
			].join("\n"),
		);
		if (read.ok) throw new Error("expected a refusal");
		const messages = read.diagnostics.map((d) => d.message.replace(".shipfr/imports/x.md: ", ""));
		for (const key of [
			"columns",
			"paths",
			"delimiter",
			"list_separator",
			"records",
			"comments",
			"attachments",
			"relations",
		]) {
			expect(messages).toContainEqual(
				expect.stringMatching(new RegExp(`^\`${key}\` has no meaning for a markdown import`)),
			);
		}
		expect(messages).toContainEqual(
			expect.stringContaining(
				'`keys` maps "Notes" to "body"; a Markdown record\'s body is its text',
			),
		);
		expect(messages).toContainEqual('`split` must be file, heading or task (it is "paragraph").');
		expect(messages).toContainEqual("`heading_level` must be a heading level, 1 to 6.");
	});
});

describe("importFile with the markdown reader", () => {
	it("imports a folder by file: --init, dry run, apply and verify; links by relative path; the source untouched", async () => {
		const { api, content, bundles } = setup();
		const source = sourceOf(bundles);
		const made = value(await init(api, NOTES));
		expect(made.config.path).toBe(".shipfr/imports/markdown.md");
		const text = configText(content, "markdown.md");
		expect(text).toContain("source: markdown\n");
		expect(text).toContain("split: file #");
		expect(text).toContain('  "status": "status" # 3 records, by name\n');
		expect(text).toContain('  "tags": "labels" # 1 record, by name\n');
		expect(text).toContain('  "meta.owner": "assignee" # 1 record, by name\n');
		expect(made.undecided.map((g) => [g.key, g.value])).toStrictEqual([
			["statuses", "Open"],
			["statuses", "Doing"],
		]);
		content.importConfig(
			ROOT,
			"markdown.md",
			text
				.replace('"Open": "?"', '"Open": "todo"')
				.replace('"Doing": "?"', '"Doing": "in_progress"'),
		);
		const report = value(await dryRun(api, NOTES));
		expect(report.files.map((f) => [f.id, f.source])).toStrictEqual([
			["OPS-1", "auth/rotate-keys.md"],
			["OPS-2", "epic.md"],
			["OPS-3", "renew-cert.md"],
		]);
		expect(report.source.files).toBe(3);
		const applied = value(await applyWith(api, NOTES, report));
		expect(applied).toMatchObject({ mode: "apply", resumed: false, written: 3 });
		const rotate = issueFile(content, "OPS-1");
		expect(rotate).toContain('title: "Rotate the keys"');
		expect(rotate).toContain("status: todo");
		expect(rotate).toContain("priority: high");
		expect(rotate).toContain('assignee: "Asha"');
		// `parent: ../epic.md` names epic.md's record by its path.
		const epicUid = /uid: "([0-9a-f-]{36})"/.exec(issueFile(content, "OPS-2"))?.[1];
		expect(rotate).toContain(`parent_uid: "${epicUid}"`);
		expect(rotate).toMatch(/\n---\nRotate every key, then check.\n$/);
		expect(issueFile(content, "OPS-3")).toContain('title: "renew-cert"');
		expect(value(await verify(api, NOTES)).equal).toBe(true);
		// A second run is refused: the config file records the finished import.
		expect(error(await dryRun(api, NOTES)).code).toBe("conflict.already_imported");
		expect(sourceOf(bundles)).toBe(source);
	});

	it("imports one file by heading: the status from its key lines, else the first state; a prose line is no key", async () => {
		const { api, content, bundles } = setup();
		const source = sourceOf(bundles);
		const made = value(await init(api, PLAN, "plan"));
		const text = configText(content, "plan.md");
		expect(text).toContain("split: heading #");
		expect(text).toContain("heading_level: 2 #");
		expect(text).toContain('  "Status": "status" # 1 record, by name\n');
		expect(text).toContain('  "Labels": "labels" # 1 record, by name\n');
		// `Note: check a real export first.` opens Write the docs, but Note is no key ShipFR knows: it stays prose.
		expect(text).not.toContain('"Note"');
		expect(made.columns?.map((c) => c.name)).toStrictEqual(["Status", "Labels"]);
		// Write the docs has no Status line (ADR 0034, as built): it takes the word open, the workflow's first state.
		expect(text).toContain('  "open": "todo" # 1 record, the first state\n');
		expect(made.undecided.map((g) => [g.key, g.value])).toStrictEqual([["statuses", "doing"]]);
		content.importConfig(ROOT, "plan.md", text.replace('"doing": "?"', '"doing": "in_progress"'));
		const report = value(await dryRun(api, PLAN, "plan"));
		expect(report.invalid).toStrictEqual([]);
		expect(report.files.map((f) => [f.id, f.status])).toStrictEqual([
			["OPS-1", "in_progress"],
			["OPS-2", "todo"],
		]);
		expect(report.lossy).toContainEqual({
			item: "preamble",
			message: expect.stringContaining("before the first heading or task item"),
			records: 1,
			values: ["plan.md (4 lines)"],
		});
		value(await applyWith(api, PLAN, report, "plan"));
		const ship = issueFile(content, "OPS-1");
		expect(ship).toContain('title: "Ship the importer"');
		expect(ship).toContain("status: in_progress");
		expect(ship).toContain("  - import\n  - cli\n");
		expect(ship).toContain("Status: doing\nLabels: import, cli\n\nBuild it on the pipeline.");
		const docs = issueFile(content, "OPS-2");
		expect(docs).toContain("status: todo");
		expect(docs).toMatch(
			/\n---\nNote: check a real export first.\n\nDocs for the reader and the recipes.\n$/,
		);
		expect(value(await verify(api, PLAN, "plan")).equal).toBe(true);
		expect(sourceOf(bundles)).toBe(source);
	});

	it("reads a key line ShipFR doesn't know only when the config's keys names it", async () => {
		const files = {
			[PLAN]: ["## One", "Sprint: 4", "Status: doing", "", "Text.", ""].join("\n"),
		};
		const { api, content } = setup({ files });
		value(await init(api, PLAN, "plan"));
		const text = configText(content, "plan.md");
		expect(text).not.toContain('"Sprint"');
		content.importConfig(
			ROOT,
			"plan.md",
			text
				.replace('"Status": "status"', '"Sprint": "field"\n  "Status": "status"')
				.replace('"doing": "?"', '"doing": "in_progress"'),
		);
		const report = value(await dryRun(api, PLAN, "plan"));
		expect(report.fields).toContainEqual({
			kind: "issue",
			from: "fields: Sprint",
			to: "extensions.plan.sprint",
			kept: "extension",
			records: 1,
		});
		value(await applyWith(api, PLAN, report, "plan"));
		const one = issueFile(content, "OPS-1");
		expect(one).toContain("Sprint: 4\nStatus: doing\n\nText.");
	});

	it("reads .markdown and .MD files; names each entry left unread in --init, the dry run and verify", async () => {
		const files = {
			[`${NOTES}/a.md`]: "# Alpha\n\nThe first.\n",
			[`${NOTES}/Beta.markdown`]: "No heading: the file name is the title.\n",
			[`${NOTES}/C.MD`]: "---\nparent: Beta.markdown\n---\n# Gamma\n",
		};
		const { api, content, bundles } = setup({ files });
		bundles.links.add(`${NOTES}/link.md`);
		const unread = [
			{ path: "link.md", reason: "it is a symbolic link, which the import doesn't follow" },
		];
		const made = value(await init(api, NOTES));
		expect(made.source.skipped).toStrictEqual(unread);
		const text = configText(content, "markdown.md");
		expect(text).toContain('  "open": "todo" # 3 records, the first state\n');
		const report = value(await dryRun(api, NOTES));
		expect(report.source.skipped).toStrictEqual(unread);
		expect(report.files.map((f) => [f.id, f.source])).toStrictEqual([
			["OPS-1", "Beta.markdown"],
			["OPS-2", "C.MD"],
			["OPS-3", "a.md"],
		]);
		const lossy = {
			item: "unread",
			message: expect.stringContaining("symbolic link"),
			records: 1,
			values: ["link.md (it is a symbolic link, which the import doesn't follow)"],
		};
		expect(report.lossy).toContainEqual(lossy);
		value(await applyWith(api, NOTES, report));
		expect(issueFile(content, "OPS-1")).toContain('title: "Beta"');
		const betaUid = /uid: "([0-9a-f-]{36})"/.exec(issueFile(content, "OPS-1"))?.[1];
		expect(issueFile(content, "OPS-2")).toContain(`parent_uid: "${betaUid}"`);
		const check = value(await verify(api, NOTES));
		expect(check.equal).toBe(true);
		expect(check.lossy).toStrictEqual([lossy]);
	});

	it("names the entries left unread when a folder holds no Markdown file it reads", async () => {
		const { api, bundles } = setup({ files: { [`${NOTES}/x.txt`]: "not Markdown" } });
		bundles.links.add(`${NOTES}/link.md`);
		bundles.files.set(`${NOTES}/link.md`, encoder.encode("# Through a link\n"));
		const refused = error(await init(api, NOTES));
		expect(refused.code).toBe("import.source_invalid");
		expect(refused.message).toContain("holds no Markdown files (*.md or *.markdown)");
		expect(refused.message).toContain("link.md (it is a symbolic link");
	});

	it("imports a TODO by task: checked and unchecked as --init maps them; a killed apply resumes", async () => {
		const { api, content, bundles } = setup();
		const source = sourceOf(bundles);
		const config = [
			"---",
			"schema_version: 1",
			"source: markdown",
			"namespace: todo",
			"split: task",
			"statuses:",
			'  "unchecked": todo',
			'  "checked": done',
			"---",
			"",
		].join("\n");
		content.importConfig(ROOT, "todo.md", config);
		const first = value(await dryRun(api, TODO, "todo"));
		expect(first.files.map((f) => [f.id, f.source, f.status])).toStrictEqual([
			["OPS-1", "TODO.md#1", "todo"],
			["OPS-2", "TODO.md#2", "done"],
		]);
		let stopped = false;
		content.beforeCreate = (path) => {
			if (stopped || path.startsWith(".shipfr/issues/OPS-2-")) {
				stopped = true;
				throw new Error("killed");
			}
		};
		content.discardFiles = async () => [];
		error(await applyWith(api, TODO, first, "todo"));
		content.beforeCreate = undefined;
		Reflect.deleteProperty(content, "discardFiles");
		const again = value(await dryRun(api, TODO, "todo"));
		expect(again.resumes).toBe(true);
		const resumed = value(await applyWith(api, TODO, again, "todo"));
		expect(resumed.resumed).toBe(true);
		expect(issueFile(content, "OPS-2")).toContain("status: done");
		expect(value(await verify(api, TODO, "todo")).equal).toBe(true);
		expect(error(await dryRun(api, TODO, "todo")).code).toBe("conflict.already_imported");
		expect(sourceOf(bundles)).toBe(source);
	});

	it("--init writes the status words with the workflow's first state and its first done state", async () => {
		const { api, content } = setup();
		const made = value(await init(api, TODO, "todo"));
		const text = configText(content, "todo.md");
		expect(text).toContain("split: task #");
		expect(text).toContain("keys: {}\n");
		expect(text).toContain('  "unchecked": "todo" # 1 record, the first state\n');
		expect(text).toContain('  "checked": "done" # 1 record, the first done state\n');
		expect(made.undecided).toStrictEqual([]);
	});

	it("fails the plan for a file over document_bytes, listing it, and writes nothing", async () => {
		const files = {
			[`${NOTES}/big.md`]: `# Big\n\n${"x".repeat(200)}\n`,
			[`${NOTES}/ok.md`]: "# OK\n",
		};
		const { api, content } = setup({
			files,
			documentBytes: 100,
			configs: {
				"markdown.md":
					'---\nschema_version: 1\nsource: markdown\nnamespace: markdown\nstatuses:\n  "open": todo\n---\n',
			},
		});
		const refused = error(await dryRun(api, NOTES));
		expect(refused.code).toBe("import.records_invalid");
		const invalid = (
			refused.details as { invalid: { source: string; diagnostics: { code: string }[] }[] }
		).invalid;
		expect(invalid.map((i) => [i.source, i.diagnostics[0]?.code])).toStrictEqual([
			["big.md", "limit.exceeded"],
		]);
		expect(content.issues.get(ROOT)?.size ?? 0).toBe(0);
	});

	it("says what is wrong with the path: nothing there, or no Markdown in it", async () => {
		const { api } = setup();
		const missing = error(await init(api, "/work/ops/none"));
		expect(missing).toMatchObject({
			code: "import.source_invalid",
			details: { reason: "missing" },
		});
		expect(error(await call(api, "", { mode: "dry_run" })).code).toBe("invalid_input");
	});
});
