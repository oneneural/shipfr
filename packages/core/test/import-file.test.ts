import type {
	BundleImportApplied,
	BundleImportCheck,
	BundleImportInit,
	BundleImportReport,
	ImportFileInput,
	Outcome,
	ShipfrError,
} from "@shipfr/contracts";
import { parseSource } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { lastName } from "../src/import-bundle.ts";
import { readImportConfig } from "../src/import-config.ts";
import { fileBundle, readTable, recordsPathOf } from "../src/import-file.ts";
import { createShipfr } from "../src/index.ts";
import {
	descriptorText,
	issueText,
	MemoryBundles,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

// SHIP-293.4: `shipfr import csv` and `shipfr import json`, a spreadsheet or an export read through the config's
// `columns` or `paths` into the bundle's pipeline. Every refusal writes nothing.

const ROOT = "/home/dana/ShipFR/ops";
const OPS_UID = "019b4a2c-5f10-7000-8000-000000000004";
const CSV = "/work/ops/tickets.csv";
const JSON_FILE = "/work/ops/export.json";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** A spreadsheet saved as CSV: a byte order mark, CRLF, quoted commas and quotes, a cell over two lines. */
const SHEET = [
	"\uFEFFTicket,Summary,Stage,Priority,Owner,Tags,Notes,Points,Milestone,Customer,Row colour",
	'OPS-1,"Rotate the keys, all of them",Open,P1,Asha Rao,"auth, ops","Rotate every key.',
	'Then check.",3,Launch,Acme,red',
	"OPS-2,Renew the cert,Doing,P2,Bo,ops,,1,,,",
	'OPS-3,Move backups,Closed,,Asha Rao,,"Done, ""finally"".",,Launch,Beta Co,',
	"",
].join("\r\n");

/** The config the person ends with: every column decided. */
const CSV_CONFIG = [
	"---",
	"schema_version: 1",
	"source: csv",
	"namespace: csv",
	"columns:",
	'  "Ticket": key',
	'  "Summary": title',
	'  "Stage": status',
	'  "Priority": priority',
	'  "Owner": assignee',
	'  "Tags": labels',
	'  "Notes": body',
	'  "Points": estimate.points',
	'  "Milestone": milestone',
	'  "Customer": field',
	'  "Row colour": skip',
	"statuses:",
	'  "Open": todo',
	'  "Doing": in_progress',
	'  "Closed": done',
	"priorities:",
	'  "P1": urgent',
	'  "P2": low',
	"people:",
	'  "Asha Rao": asha',
	"---",
	"",
].join("\n");

/** A tool's JSON export: an object holding the records, nested values, a list, an object kept as one field. */
const EXPORT = JSON.stringify({
	total: 2,
	issues: [
		{
			id: 10001,
			key: "OPS-1",
			fields: {
				summary: "Rotate the keys",
				status: { name: "Open" },
				labels: ["auth", "ops"],
				assignee: { displayName: "Asha Rao" },
				"story.points": 3,
				custom: { team: "Core", sprint: 4 },
			},
		},
		{
			id: 10002,
			key: "OPS-2",
			fields: {
				summary: "Renew the cert",
				status: { name: "Closed" },
				labels: [],
				assignee: null,
				"story.points": null,
				custom: { team: "Edge" },
			},
		},
	],
});

const JSON_CONFIG = [
	"---",
	"schema_version: 1",
	"source: json",
	"namespace: json",
	"records: issues",
	"paths:",
	'  "id": id',
	'  "key": key',
	'  "fields.summary": title',
	'  "fields.status.name": status',
	'  "fields.labels": labels',
	'  "fields.assignee.displayName": assignee',
	'  "fields.story\\\\.points": estimate.points',
	'  "fields.custom": field',
	"statuses:",
	'  "Open": todo',
	'  "Closed": done',
	"---",
	"",
].join("\n");

function setup(
	options: {
		files?: Record<string, string>;
		configs?: Record<string, string>;
		extra?: (content: MemoryContent) => void;
	} = {},
) {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(OPS_UID, "OPS", "Ops", ["documentation:", "  - key: docs", "    path: docs"]),
	);
	content.folder(`${ROOT}/docs`);
	for (const [name, text] of Object.entries(options.configs ?? {}))
		content.importConfig(ROOT, name, text);
	options.extra?.(content);
	const bundles = new MemoryBundles();
	for (const [path, text] of Object.entries(
		options.files ?? { [CSV]: SHEET, [JSON_FILE]: EXPORT },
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
	reader: "csv" | "json",
	input: Omit<ImportFileInput, "scope" | "file" | "reader">,
): Promise<Outcome<T>> =>
	(await api.importFile({
		scope: { cwd: ROOT },
		reader,
		file: reader === "csv" ? CSV : JSON_FILE,
		...input,
	})) as Outcome<T>;
const dryRun = (api: Api, reader: "csv" | "json" = "csv") =>
	call<BundleImportReport>(api, reader, { mode: "dry_run" });
const init = (api: Api, reader: "csv" | "json" = "csv") =>
	call<BundleImportInit>(api, reader, { mode: "init" });
const verify = (api: Api, reader: "csv" | "json" = "csv") =>
	call<BundleImportCheck>(api, reader, { mode: "verify" });
async function apply(api: Api, reader: "csv" | "json" = "csv") {
	const report = value(await dryRun(api, reader));
	return call<BundleImportApplied>(api, reader, {
		mode: "apply",
		source_revision: report.source.revision,
		config_revision: report.config.revision,
		plan_revision: report.plan_revision,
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

function state(content: MemoryContent): string {
	const text = (bytes: Uint8Array | string): string =>
		typeof bytes === "string" ? bytes : decoder.decode(bytes);
	const files = (map: Map<string, Map<string, Uint8Array | string>>) =>
		[...map].map(([root, names]) => [root, [...names].map(([n, b]) => [n, text(b)])]);
	return JSON.stringify({
		descriptors: [...content.descriptors].map(([k, b]) => [k, text(b)]),
		issues: files(content.issues),
		milestones: files(content.milestones),
		imports: files(content.importConfigs),
		workflows: files(content.workflows),
	});
}

const issueFile = (content: MemoryContent, id: string): string => {
	const entry = [...(content.issues.get(ROOT) ?? [])].find(([name]) => name.startsWith(`${id}-`));
	if (entry === undefined) throw new Error(`no file for ${id}`);
	return typeof entry[1] === "string" ? entry[1] : decoder.decode(entry[1]);
};

const configOf = (text: string, reader: "bundle" | "csv" | "json") =>
	readImportConfig(parseSource(encoder.encode(text)), ".shipfr/imports/x.md", reader);

describe("the columns and paths config keys", () => {
	it("reads columns, delimiter and list_separator for csv, and paths and records for json", () => {
		const csv = configOf(
			CSV_CONFIG.replace(
				"namespace: csv\n",
				'namespace: csv\ndelimiter: ";"\nlist_separator: "|"\n',
			),
			"csv",
		);
		if (!csv.ok) throw new Error(JSON.stringify(csv.diagnostics));
		expect(csv.config.source).toBe("csv");
		expect(csv.config.delimiter).toBe(";");
		expect(csv.config.listSeparator).toBe("|");
		expect([...csv.config.columns].slice(0, 3)).toStrictEqual([
			["Ticket", "key"],
			["Summary", "title"],
			["Stage", "status"],
		]);
		const tab = configOf(
			CSV_CONFIG.replace("namespace: csv\n", 'namespace: csv\ndelimiter: "\\t"\n'),
			"csv",
		);
		expect(tab.ok && tab.config.delimiter).toBe("\t");
		const json = configOf(JSON_CONFIG, "json");
		if (!json.ok) throw new Error(JSON.stringify(json.diagnostics));
		expect(json.config.records).toBe("issues");
		expect(json.config.columns.get("fields.story\\.points")).toBe("estimate.points");
	});

	it("refuses keys that mean nothing for the reader, a target twice, an unknown target, and no title, by name", () => {
		const refused = (text: string, reader: "bundle" | "csv" | "json") => {
			const read = configOf(text, reader);
			if (read.ok) throw new Error("expected a refusal");
			return read.diagnostics.map((d) => d.message.replace(".shipfr/imports/x.md: ", ""));
		};
		expect(
			refused(`${CSV_CONFIG.slice(0, -4)}comments: skip\nrelations: {}\npaths: {}\n---\n`, "csv"),
		).toStrictEqual([
			"`comments` has no meaning for a csv import: a row carries no comments.",
			"`relations` has no meaning for a csv import: blocked_by is the one relation a row carries, mapped in columns or paths.",
			"`paths` has no meaning for a csv import: it maps a JSON file's paths; a CSV file's are columns.",
		]);
		expect(refused(JSON_CONFIG.replace('"key": key', '"key": title'), "json")).toStrictEqual([
			'`paths` maps both "key" and "fields.summary" to title; one path gives it (only labels, blocked_by, field and skip take several).',
		]);
		expect(refused(CSV_CONFIG.replace('"Owner": assignee', '"Owner": owner'), "csv")[0]).toContain(
			'`columns` maps "Owner" to "owner"; each column maps to id, key, title,',
		);
		expect(refused(CSV_CONFIG.replace('  "Summary": title\n', ""), "csv")).toStrictEqual([
			"`columns` maps no column to title, which every issue needs.",
		]);
		expect(refused(CSV_CONFIG.replace("source: csv", "source: json"), "csv")).toStrictEqual([
			'`source` must be csv, the reader this file is for (it is "json").',
		]);
		expect(
			refused(CSV_CONFIG.replace("namespace: csv\n", "namespace: csv\ndelimiter: x\n"), "csv"),
		).toStrictEqual(['`delimiter` must be ",", ";", "\\t" (a tab) or "|" (it is "x").']);
		expect(
			refused(
				"---\nschema_version: 1\nsource: bundle\nnamespace: ops\nstatuses: {}\ncolumns: {}\n---\n",
				"bundle",
			)[0],
		).toBe(
			"`columns` has no meaning for a bundle import: it maps a CSV file's columns; a JSON file's are paths.",
		);
	});
});

describe("reading a JSON file", () => {
	it("lists each record's leaf paths, a dot in a key written \\., and keeps lists and objects whole", () => {
		const read = readTable("json", encoder.encode(EXPORT), { delimiter: ",", records: "issues" });
		if (!read.ok) throw new Error(JSON.stringify(read.diagnostics));
		expect(read.table.columns).toStrictEqual([
			"id",
			"key",
			"fields.summary",
			"fields.status.name",
			"fields.labels",
			"fields.assignee.displayName",
			"fields.story\\.points",
			"fields.custom.team",
			"fields.custom.sprint",
		]);
		expect(read.table.records[0]?.values.get("fields.labels")).toStrictEqual(["auth", "ops"]);
		expect(recordsPathOf(JSON.parse(EXPORT))).toBe("issues");
		expect(recordsPathOf({ meta: { n: 1 }, data: { "page.1": { items: [{ id: 1 }] } } })).toBe(
			"data.page\\.1.items",
		);
		expect(recordsPathOf({ data: { tags: ["a"] } })).toBe(null);
		const top = readTable("json", encoder.encode(EXPORT), { delimiter: ",", records: null });
		expect(!top.ok && top.diagnostics[0]?.message).toBe(
			"The file is an object, not an array of records: name the array with `records: issues`.",
		);
	});

	it("reads a records path through the file's own keys only: `toString` names nothing", () => {
		const json = encoder.encode('{"items":[{"id":1}]}');
		for (const records of ["toString", "constructor", "__proto__", "items.length.toString"]) {
			const read = readTable("json", json, { delimiter: ",", records });
			expect(!read.ok && read.diagnostics[0]?.message, records).toBe(
				`\`records: ${records}\` names nothing in the file; it names the array of records.`,
			);
		}
		const own = readTable("json", encoder.encode('{"constructor":[{"id":1}]}'), {
			delimiter: ",",
			records: "constructor",
		});
		expect(own.ok && own.table.records.length).toBe(1);
	});

	it("covers every path under one that names an object with field, as one value", () => {
		const read = readTable("json", encoder.encode(EXPORT), { delimiter: ",", records: "issues" });
		if (!read.ok) throw new Error("unreadable");
		const config = configOf(JSON_CONFIG, "json");
		if (!config.ok) throw new Error(JSON.stringify(config.diagnostics));
		const made = fileBundle(read.table, config.config, { name: "json", title: "export.json" });
		expect(made.problems).toStrictEqual([]);
		expect(made.parsed.records.map((r) => r.record)).toStrictEqual([
			{ kind: "person", id: "Asha Rao", name: "Asha Rao" },
			{
				kind: "issue",
				id: "10001",
				key: "OPS-1",
				title: "Rotate the keys",
				status: "Open",
				assignee: "Asha Rao",
				estimate: { value: 3, unit: "points" },
				labels: ["auth", "ops"],
				fields: { "fields.custom": { team: "Core", sprint: 4 } },
			},
			{
				kind: "issue",
				id: "10002",
				key: "OPS-2",
				title: "Renew the cert",
				status: "Closed",
				fields: { "fields.custom": { team: "Edge" } },
			},
		]);
	});
});

describe("shipfr import csv", () => {
	it("--init lists the columns with samples and writes them matched by name, else ?, never overwriting (AC-1)", async () => {
		const { api, content } = setup();
		const made = value(await init(api));
		expect(made.created).toBe(true);
		expect(made.config.path).toBe(".shipfr/imports/csv.md");
		expect(made.columns).toStrictEqual([
			{ name: "Ticket", target: "key", records: 3, samples: ["OPS-1", "OPS-2", "OPS-3"] },
			{
				name: "Summary",
				target: "title",
				records: 3,
				samples: ["Rotate the keys, all of them", "Renew the cert", "Move backups"],
			},
			{ name: "Stage", target: "status", records: 3, samples: ["Open", "Doing", "Closed"] },
			{ name: "Priority", target: "priority", records: 2, samples: ["P1", "P2"] },
			{ name: "Owner", target: "assignee", records: 3, samples: ["Asha Rao", "Bo"] },
			{ name: "Tags", target: "labels", records: 2, samples: ["auth, ops", "ops"] },
			{
				name: "Notes",
				target: "body",
				records: 2,
				samples: ["Rotate every key. Then check.", 'Done, "finally".'],
			},
			{ name: "Points", target: "estimate.points", records: 2, samples: ["3", "1"] },
			{ name: "Milestone", target: "milestone", records: 2, samples: ["Launch"] },
			{ name: "Customer", target: "?", records: 2, samples: ["Acme", "Beta Co"] },
			{ name: "Row colour", target: "?", records: 1, samples: ["red"] },
		]);
		expect(made.undecided.map((g) => [g.key, g.value, g.records])).toStrictEqual([
			["columns", "Customer", 2],
			["columns", "Row colour", 1],
			["statuses", "Open", 1],
			["statuses", "Doing", 1],
			["statuses", "Closed", 1],
			["priorities", "P1", 1],
			["priorities", "P2", 1],
		]);
		const text = decoder.decode(content.importConfigs.get(ROOT)?.get("csv.md") as Uint8Array);
		expect(text).toContain('source: csv\nnamespace: csv\ndelimiter: "," #');
		expect(text).toContain(
			'columns:\n  "Ticket": "key" # 3 rows, by name\n  "Summary": "title" # 3 rows, by name\n',
		);
		expect(text).toContain('  "Customer": "?" # 2 rows\n');
		expect(text).toContain(
			'statuses:\n  "Open": "?" # 1 row\n  "Doing": "?" # 1 row\n  "Closed": "?" # 1 row\n',
		);
		// Samples are shown, never written into the committed file.
		expect(text).not.toContain("Acme");
		expect(text).not.toContain("comments:");
		expect(text).not.toContain("relations:");
		const configText = configOf(
			text
				.replaceAll('"?"', "skip")
				.replace(/"Open": skip|"Doing": skip/g, (m) => m.replace("skip", "todo"))
				.replace(/"P1": skip|"P2": skip/g, (m) => m.replace("skip", "low")),
			"csv",
		);
		expect(configText.ok).toBe(true);

		// Never overwritten: the file gained a column and lost one, which --init says.
		const before = state(content);
		const { api: again } = setup({
			files: { [CSV]: SHEET.replace("Row colour", "Sprint").replace(",Milestone,", ",Due,") },
			configs: { "csv.md": text },
		});
		const second = value(await init(again));
		expect(second.created).toBe(false);
		expect(second.unmapped.filter((g) => g.key === "columns").map((g) => g.value)).toStrictEqual([
			"Due",
			"Sprint",
		]);
		expect(second.stale.filter((g) => g.key === "columns").map((g) => g.value)).toStrictEqual([
			"Milestone",
			"Row colour",
		]);
		expect(state(content)).toBe(before);
	});

	it("refuses while a column is ?, unlisted, or listed and not in the file", async () => {
		const undecided = setup({
			configs: { "csv.md": CSV_CONFIG.replace('"Customer": field', '"Customer": "?"') },
		});
		const open = error(await dryRun(undecided.api));
		expect(open.code).toBe("import.config_incomplete");
		expect(open.details?.undecided).toStrictEqual([
			{ key: "columns", value: "Customer", records: 2 },
		]);
		const unlisted = setup({
			configs: { "csv.md": CSV_CONFIG.replace('  "Customer": field\n', "") },
		});
		const missing = error(await dryRun(unlisted.api));
		expect(missing.code).toBe("import.config_incomplete");
		expect(missing.details?.unmapped).toStrictEqual([
			{ key: "columns", value: "Customer", records: 2 },
		]);
		const gone = setup({
			configs: {
				"csv.md": CSV_CONFIG.replace(
					'  "Customer": field\n',
					'  "Customer": field\n  "Sprint": skip\n',
				),
			},
		});
		const wrong = error(await dryRun(gone.api));
		expect(wrong.code).toBe("import.config_invalid");
		expect(JSON.stringify(wrong.details?.diagnostics)).toContain(
			'names \\"Sprint\\", a column the file doesn\'t hold',
		);
	});

	it("plans, imports and checks a spreadsheet: quoted commas, a cell over two lines, BOM and CRLF (AC-2)", async () => {
		const { api, content } = setup({ configs: { "csv.md": CSV_CONFIG } });
		const report = value(await dryRun(api));
		expect(report.valid).toBe(true);
		expect(report.source).toMatchObject({
			path: CSV,
			name: "csv",
			title: "tickets.csv",
			lines: 5,
			files: 0,
		});
		expect(report.files.map((f) => [f.path, f.status])).toStrictEqual([
			[".shipfr/milestones/m-1-launch.md", "open"],
			[".shipfr/issues/OPS-1-rotate-the-keys-all-of-them.md", "todo"],
			[".shipfr/issues/OPS-2-renew-the-cert.md", "in_progress"],
			[".shipfr/issues/OPS-3-move-backups.md", "done"],
		]);
		expect(report.lossy).toContainEqual({
			item: "skipped",
			message: "Columns or paths mapped to skip are not imported.",
			records: 1,
			values: ["Row colour"],
		});
		expect(report.lossy.map((l) => l.item)).not.toContain("person");
		const applied = value(await apply(api));
		expect(applied.written).toBe(4);
		const one = issueFile(content, "OPS-1");
		expect(one).toContain('title: "Rotate the keys, all of them"\n');
		expect(one).toContain("priority: urgent\n");
		expect(one).toContain('assignee: "asha"\n');
		expect(one).toMatch(/labels: \[auth, ops\]|labels:\n {2}- auth\n {2}- ops\n/);
		expect(one).toContain("Rotate every key.\nThen check.");
		expect(one).toMatch(/estimate:\n {2}value: 3\n {2}unit: points\n/);
		expect(one).toContain('  csv:\n    key: "OPS-1"\n');
		expect(one).toContain('    customer: "Acme"\n');
		expect(issueFile(content, "OPS-3")).toContain('Done, "finally".');
		expect(issueFile(content, "OPS-2")).toContain('assignee: "Bo"\n');
		const check = value(await verify(api));
		expect(check.equal).toBe(true);
		expect(check.counts).toContainEqual({ kind: "issue", compared: 3, differing: 0 });
	});

	it("imports under a namespace named after a name every object inherits into a project with other extensions", async () => {
		const { api, content } = setup({
			configs: { "csv.md": CSV_CONFIG.replace("namespace: csv\n", "namespace: constructor\n") },
			extra: (c) =>
				c.descriptor(
					ROOT,
					descriptorText(OPS_UID, "OPS", "Ops", [
						"documentation:",
						"  - key: docs",
						"    path: docs",
						"extensions:",
						"  team:",
						"    lead: asha",
					]),
				),
		});
		// The descriptor's `extensions.team` is no `extensions.constructor`: the project is still empty.
		expect(value(await apply(api)).written).toBe(4);
		expect(issueFile(content, "OPS-1")).toContain("constructor:");
		expect(value(await verify(api)).equal).toBe(true);
	});

	it("refuses a file or config changed since the dry run, writing nothing (ADR 0035)", async () => {
		const { api, content } = setup({ configs: { "csv.md": CSV_CONFIG } });
		const report = value(await dryRun(api));
		const read = {
			mode: "apply" as const,
			source_revision: report.source.revision,
			config_revision: report.config.revision,
			plan_revision: report.plan_revision,
		};
		const before = state(content);
		const stale = `sha256:${"0".repeat(64)}`;
		expect(error(await call(api, "csv", { ...read, source_revision: stale })).code).toBe(
			"conflict.source_changed",
		);
		expect(error(await call(api, "csv", { ...read, config_revision: stale })).code).toBe(
			"conflict.config_changed",
		);
		expect(state(content)).toBe(before);
		expect(value(await call<BundleImportApplied>(api, "csv", read)).written).toBe(4);
	});

	it("refuses a row that can't become a record by its row number, writing nothing (AC-3)", async () => {
		const sheet = `${SHEET}OPS-4,,Open,,,,,two,,,\r\nOPS-1,Again,Open,,,,,,,,\r\n`;
		const { api, content } = setup({ files: { [CSV]: sheet }, configs: { "csv.md": CSV_CONFIG } });
		const before = state(content);
		const failed = error(await dryRun(api));
		expect(failed.code).toBe("import.records_invalid");
		const report = failed.details?.report as BundleImportReport;
		expect(
			report.invalid.map((r) => [r.source, r.diagnostics.map((d) => d.message)]),
		).toStrictEqual([
			[
				"row 5",
				[
					'Row 5, column "Points" (estimate): "two" is not a number.',
					'Row 5 has no title: its cell in "Summary" is empty.',
				],
			],
			[
				"row 6",
				['Row 6, column "Ticket" (id): it has the id "OPS-1", as row 2 does; an id is used once.'],
			],
		]);
		const refused = error(
			await call(api, "csv", {
				mode: "apply",
				source_revision: report.source.revision,
				config_revision: report.config.revision,
			}),
		);
		expect(refused.code).toBe("import.records_invalid");
		expect(state(content)).toBe(before);
	});

	it("refuses a file that isn't CSV, and --init finds a ; delimiter", async () => {
		const broken = setup({
			files: { [CSV]: 'Summary,Stage\n"open,Open\n' },
			configs: { "csv.md": CSV_CONFIG },
		});
		const refused = error(await dryRun(broken.api));
		expect(refused.code).toBe("import.source_invalid");
		expect(refused.message).toBe(
			"tickets.csv can't be read as CSV (line 2): Row 2 opens a quoted cell that never closes.",
		);
		const semicolons = setup({ files: { [CSV]: "Summary;Stage\nOne;Open\n" } });
		value(await init(semicolons.api));
		const text = decoder.decode(
			semicolons.content.importConfigs.get(ROOT)?.get("csv.md") as Uint8Array,
		);
		expect(text).toContain("source: csv\nnamespace: csv\n");
		expect(text).toContain('delimiter: ";" #');
		// A second sheet named with --name gets a namespace of its own, so its UIDs are its own.
		value(await call(semicolons.api, "csv", { mode: "init", name: "sheet-2" }));
		const second = decoder.decode(
			semicolons.content.importConfigs.get(ROOT)?.get("sheet-2.md") as Uint8Array,
		);
		expect(second).toContain("source: csv\nnamespace: sheet2\n");
		expect(text).toContain(
			'  "Summary": "title" # 1 row, by name\n  "Stage": "status" # 1 row, by name\n',
		);
	});

	it("gives a row with no id or key its row number, and says so", async () => {
		const sheet = "Summary,Stage\nOne,Open\nTwo,Open\n";
		const config = [
			"---",
			"schema_version: 1",
			"source: csv",
			"namespace: csv",
			"columns:",
			'  "Summary": title',
			'  "Stage": status',
			"statuses:",
			'  "Open": todo',
			"---",
			"",
		].join("\n");
		const { api } = setup({ files: { [CSV]: sheet }, configs: { "csv.md": config } });
		const report = value(await dryRun(api));
		expect(report.files.map((f) => f.path)).toStrictEqual([
			".shipfr/issues/OPS-1-one.md",
			".shipfr/issues/OPS-2-two.md",
		]);
		expect(report.lossy.find((l) => l.item === "row_id")?.records).toBe(2);
	});

	it("imports into a project in use, a taken key renumbered, and checks it (AC-2)", async () => {
		const ours = issueText(1, {
			id: '"OPS-1"',
			project_uid: `"${OPS_UID}"`,
			uid: '"019b4a2c-5f10-7000-8000-000000000901"',
		});
		const { api, content, ports } = setup({
			configs: { "csv.md": CSV_CONFIG },
			extra: (c) => c.issue(ROOT, "OPS-1-ours.md", ours),
		});
		const report = value(await dryRun(api));
		expect(report.target).toMatchObject({ issues: 1 });
		expect(report.ids.filter((i) => i.kind === "issue")).toStrictEqual([
			{ kind: "issue", record: "OPS-1", from: "OPS-1", to: "OPS-4", kept: false },
			{ kind: "issue", record: "OPS-2", from: "OPS-2", to: "OPS-2", kept: true },
			{ kind: "issue", record: "OPS-3", from: "OPS-3", to: "OPS-3", kept: true },
		]);
		// The rows have no created_at, so they take the import's start time; a dry run a few seconds before the import
		// still plans the same project.
		const planned = value(await dryRun(api));
		(ports as { clock: { now: () => Date } }).clock = {
			now: () => new Date(Date.parse("2026-11-29T12:35:01Z")),
		};
		value(
			await call(api, "csv", {
				mode: "apply",
				source_revision: planned.source.revision,
				config_revision: planned.config.revision,
				plan_revision: planned.plan_revision,
			}),
		);
		expect(issueFile(content, "OPS-4")).toContain('created_at: "2026-11-29T12:35:01Z"');
		expect(issueFile(content, "OPS-1")).toBe(ours);
		expect(value(await verify(api)).equal).toBe(true);
	});
});

describe("shipfr import json", () => {
	it("--init finds the records' array and lists their paths (AC-1)", async () => {
		const { api, content } = setup();
		const made = value(await init(api, "json"));
		expect(made.config.path).toBe(".shipfr/imports/json.md");
		expect(made.columns?.map((c) => [c.name, c.target])).toStrictEqual([
			["id", "id"],
			["key", "key"],
			["fields.summary", "title"],
			["fields.status.name", "status"],
			["fields.labels", "labels"],
			["fields.assignee.displayName", "assignee"],
			["fields.story\\.points", "?"],
			["fields.custom.team", "?"],
			["fields.custom.sprint", "?"],
		]);
		const text = decoder.decode(content.importConfigs.get(ROOT)?.get("json.md") as Uint8Array);
		expect(text).toContain('source: json\nnamespace: json\nlist_separator: "," #');
		expect(text).toContain('records: "issues" #');
		expect(text).toContain('paths:\n  "id": "id" # 2 records, by name\n');
	});

	it("plans, imports and checks a JSON export through its paths (AC-2)", async () => {
		const { api, content } = setup({ configs: { "json.md": JSON_CONFIG } });
		const report = value(await dryRun(api, "json"));
		expect(report.valid).toBe(true);
		expect(report.files.map((f) => f.path)).toStrictEqual([
			".shipfr/issues/OPS-1-rotate-the-keys.md",
			".shipfr/issues/OPS-2-renew-the-cert.md",
		]);
		value(await apply(api, "json"));
		const one = issueFile(content, "OPS-1");
		expect(one).toContain('assignee: "Asha Rao"\n');
		expect(one).toMatch(/fields\.custom:|fields_custom:/);
		expect(value(await verify(api, "json")).equal).toBe(true);
	});

	it("links a parent and blocked_by that name a key to the record with that key", () => {
		const exported = JSON.stringify([
			{ id: 1, key: "WEB-1", title: "One", status: "Open" },
			{
				id: 2,
				key: "WEB-2",
				title: "Two",
				status: "Open",
				parent: "WEB-1",
				blocked_by: ["WEB-1", "1", "GONE-9"],
			},
		]);
		const read = readTable("json", encoder.encode(exported), { delimiter: ",", records: null });
		if (!read.ok) throw new Error("unreadable");
		const columns = new Map(read.table.columns.map((c) => [c, c as never]));
		const made = fileBundle(
			read.table,
			{ columns, listSeparator: "," },
			{ name: "json", title: "x.json" },
		);
		expect(made.parsed.records.map((r) => r.record)[1]).toMatchObject({
			id: "2",
			parent: "1",
			relations: [
				{ type: "blocked_by", target: "1" },
				{ type: "blocked_by", target: "GONE-9" },
			],
		});
	});

	it("refuses a record that is not an object by its number", async () => {
		const exported = JSON.stringify({ issues: [JSON.parse(EXPORT).issues[0], "oops"] });
		const { api } = setup({
			files: { [JSON_FILE]: exported },
			configs: { "json.md": JSON_CONFIG },
		});
		const report = error(await dryRun(api, "json")).details?.report as BundleImportReport;
		expect(report.invalid.map((r) => [r.source, r.diagnostics[0]?.message])).toStrictEqual([
			["record 2", "Record 2 is a string, not an object."],
		]);
	});
});

describe("a finished import", () => {
	it("is refused by the dry run as by the import, with when it finished (SHIP-317)", async () => {
		for (const reader of ["csv", "json"] as const) {
			const { api, content } = setup({
				configs: { [`${reader}.md`]: reader === "csv" ? CSV_CONFIG : JSON_CONFIG },
			});
			const planned = value(await dryRun(api, reader));
			const applied = value(await apply(api, reader));
			const after = state(content);
			const repeat = error(
				await call(api, reader, {
					mode: "apply",
					source_revision: planned.source.revision,
					config_revision: planned.config.revision,
					plan_revision: planned.plan_revision,
				}),
			);
			expect(repeat.code).toBe("conflict.already_imported");
			const dry = error(await dryRun(api, reader));
			expect(dry).toStrictEqual(repeat);
			expect(dry.message).toBe(
				`OPS already holds an import from this ${reader.toUpperCase()} file, finished at ${applied.origin.completed_at}; nothing was written.`,
			);
			expect(dry.hint).toBe(
				`The import runs once. Check it with \`shipfr import ${reader} <file> --verify\`.`,
			);
			expect(state(content)).toBe(after);
		}
	});
});

// SHIP-364.8 (ADR 0036): the source's title is its machine path's last name. On Windows the path holds `\`, and the
// title was the whole `C:\…\TODO.md`, so `--init` said "for C:\…\TODO.md" where it says "for TODO.md".
describe("a source's name", () => {
	it.each([
		["/work/ops/tickets.csv", "tickets.csv"],
		["C:\\Users\\dana\\code\\atlas\\TODO.md", "TODO.md"],
		["c:/Users/dana/backlog", "backlog"],
		["\\\\server\\share\\export.json", "export.json"],
		// A `\` is a name's own character on macOS and Linux.
		["/work/odd\\name.csv", "odd\\name.csv"],
	])("of %s is %s", (path, name) => {
		expect(lastName(path)).toBe(name);
	});
});
