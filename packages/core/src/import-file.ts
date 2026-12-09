import type { BundleImportSource, Diagnostic, ImportInvalidRecord } from "@shipfr/contracts";
import { type ParsedBundle, parseBundle } from "./bundle-check.ts";
import { detectDelimiter, parseCsv } from "./csv.ts";
import type { FileReader, FileTarget } from "./import-config.ts";

/**
 * The `csv` and `json` readers (ADR 0019 section 3, SHIP-293.4): a spreadsheet or a tool's export read through the
 * config's `columns` (CSV) or `paths` (JSON) into bundle records, for the same planner, apply and check as a bundle.
 * Pure: bytes and the mapping in, a table, then bundle lines checked by the bundle's own schema, out. A row that can't
 * become a valid record is named by its row (CSV, as a spreadsheet numbers it) or record (JSON, from 1).
 */

/**
 * What a Markdown record gives without its keys (ADR 0034): its name in messages, its file, its source ID, its title
 * and body, and the fixed status word.
 */
export interface MarkdownGiven {
	/** Its name in messages and its default source ID: `notes/a.md`, `TODO.md#3`. */
	readonly label: string;
	/** The file it is in, relative to the source folder (for one file, its name). */
	readonly file: string;
	/** The title when no key gives one: the heading or task item, else (`file`) the first heading or the file name. */
	readonly title: string;
	/** The body that goes with that title; null when empty. */
	readonly body: string | null;
	/** The body when a key gives the title (`file`: the whole text after the frontmatter); null when empty. */
	readonly keyedBody: string | null;
	/** The status word when no key is mapped to status: `open`, or `checked` and `unchecked`. */
	readonly status: string;
}

/** One record of the file: its number, the line it starts on (CSV), and each column's or path's value. */
export interface FileRecord {
	readonly n: number;
	readonly line: number | null;
	/** CSV: each column's cell. JSON: each leaf path's value (a scalar, null, or an array). */
	readonly values: ReadonlyMap<string, unknown>;
	/** JSON: the record as written, for a path that names an object. */
	readonly raw: unknown;
	/** Why the record can't be read at all (a JSON element that is not an object). */
	readonly problem: string | null;
	/** The problem's code: `import.bundle_value` unless given (`limit.exceeded` for a Markdown file too large). */
	readonly problemCode?: Diagnostic["code"];
	/** For `markdown`: what the record gives besides its keys. */
	readonly given?: MarkdownGiven;
}

/** Markdown text not imported (ADR 0034): before the first split point, or between them; its file and line count. */
export interface Preamble {
	readonly file: string;
	readonly lines: number;
}

/** The file as a table: its columns (CSV header) or leaf paths (JSON, in first-seen order), and its records. */
export interface FileTable {
	readonly reader: FileReader;
	readonly columns: readonly string[];
	readonly records: readonly FileRecord[];
	/** How many lines the file has. */
	readonly lines: number;
	/** For `markdown`: the text each file holds outside its records. */
	readonly preamble?: readonly Preamble[];
}

export type TableRead =
	| { readonly ok: true; readonly table: FileTable }
	| { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

/** How the file is read: the CSV delimiter, and the JSON records' path. */
export interface TableOptions {
	readonly delimiter: string;
	readonly records: string | null;
}

/** What a record is called in a message: `Row 7`, `Record 3`, or a Markdown record's file and position. */
function recordLabel(reader: FileReader, n: number, record?: FileRecord): string {
	if (record?.given !== undefined) return record.given.label;
	return `${reader === "csv" ? "Row" : "Record"} ${n}`;
}

/** A record's name in the report's lists: `row 7`, `record 3`, `notes/a.md`. */
function sourceLabel(reader: FileReader, record: FileRecord): string {
	return record.given?.label ?? recordLabel(reader, record.n).toLowerCase();
}

/** What a column of the table is called: a CSV column, a JSON path, a Markdown key. */
function columnWord(reader: FileReader): "column" | "path" | "key" {
	return reader === "csv" ? "column" : reader === "json" ? "path" : "key";
}

function invalidSource(message: string, line = 1): TableRead {
	return {
		ok: false,
		diagnostics: [{ code: "import.source_invalid", severity: "error", message, line }],
	};
}

function decode(bytes: Uint8Array): string | null {
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		return null;
	}
}

/** How many lines a file has (0 when it isn't UTF-8 text). */
export function fileLines(bytes: Uint8Array): number {
	return lineCount(decode(bytes) ?? "");
}

function lineCount(text: string): number {
	if (text === "") return 0;
	const breaks = text.match(/\r\n|\r|\n/g)?.length ?? 0;
	return /[\r\n]$/.test(text) ? breaks : breaks + 1;
}

/** Reads the file into a table: `import.source_invalid` when it is not UTF-8, not CSV, or not JSON records. */
export function readTable(
	reader: "csv" | "json",
	bytes: Uint8Array,
	options: TableOptions,
): TableRead {
	const text = decode(bytes);
	if (text === null) return invalidSource("The file is not UTF-8 text.");
	const lines = lineCount(text);
	if (reader === "csv") {
		const parsed = parseCsv(text, options.delimiter);
		if (!parsed.ok) return { ok: false, diagnostics: parsed.diagnostics };
		return {
			ok: true,
			table: {
				reader,
				columns: parsed.header,
				lines,
				records: parsed.rows.map((row) => ({
					n: row.row,
					line: row.line,
					values: new Map(parsed.header.map((column, i) => [column, row.cells[i] ?? ""])),
					raw: null,
					problem: null,
				})),
			},
		};
	}
	let data: unknown;
	try {
		data = JSON.parse(text.startsWith("﻿") ? text.slice(1) : text);
	} catch (error) {
		return invalidSource(`The file is not JSON: ${(error as Error).message}.`);
	}
	let array: unknown = data;
	if (options.records !== null) {
		array = valueAt(data, splitPath(options.records));
		if (!Array.isArray(array)) {
			return invalidSource(
				`\`records: ${options.records}\` names ${array === undefined ? "nothing" : "no array"} in the file; it names the array of records.`,
			);
		}
	} else if (!Array.isArray(data)) {
		const found = recordsPathOf(data);
		return invalidSource(
			`The file is ${data === null ? "null" : typeof data === "object" ? "an object" : `a ${typeof data}`}, not an array of records${found === null ? "" : `: name the array with \`records: ${found}\``}.`,
		);
	}
	const columns: string[] = [];
	const seen = new Set<string>();
	const records = (array as unknown[]).map((element, i): FileRecord => {
		const n = i + 1;
		if (element === null || typeof element !== "object" || Array.isArray(element)) {
			return {
				n,
				line: null,
				values: new Map(),
				raw: element,
				problem: `${recordLabel("json", n)} is ${Array.isArray(element) ? "an array" : element === null ? "null" : `a ${typeof element}`}, not an object.`,
			};
		}
		const values = new Map<string, unknown>();
		leaves(element as Record<string, unknown>, "", values);
		for (const path of values.keys()) {
			if (!seen.has(path)) {
				seen.add(path);
				columns.push(path);
			}
		}
		return { n, line: null, values, raw: element, problem: null };
	});
	// A path that is an object in some records and null (or a scalar) in others is listed by the paths under it.
	const parents = new Set(
		columns.flatMap((c) => {
			const keys = splitPath(c);
			return keys.slice(1).map((_, i) =>
				keys
					.slice(0, i + 1)
					.map(segment)
					.join("."),
			);
		}),
	);
	return {
		ok: true,
		table: { reader, columns: columns.filter((c) => !parents.has(c)), records, lines },
	};
}

/** A key as a path segment: a `.` or `\` in it written with a `\` before it. */
export function segment(key: string): string {
	return key.replace(/\\/g, "\\\\").replace(/\./g, "\\.");
}

/** A dotted path's keys, `\.` and `\\` read as a `.` and a `\`. */
function splitPath(path: string): string[] {
	const keys: string[] = [];
	let key = "";
	for (let i = 0; i < path.length; i++) {
		const char = path[i] as string;
		if (char === "\\" && i + 1 < path.length) {
			key += path[i + 1];
			i++;
		} else if (char === ".") {
			keys.push(key);
			key = "";
		} else key += char;
	}
	keys.push(key);
	return keys;
}

function valueAt(data: unknown, keys: readonly string[]): unknown {
	let value = data;
	for (const key of keys) {
		if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
		// The data's own keys only: a path `toString` names nothing, never a function every object has.
		if (!Object.hasOwn(value, key)) return undefined;
		value = (value as Record<string, unknown>)[key];
	}
	return value;
}

/** Every leaf under an object: scalars, nulls and arrays (not descended), by dotted path. */
export function leaves(
	value: Record<string, unknown>,
	prefix: string,
	out: Map<string, unknown>,
): void {
	for (const [key, inner] of Object.entries(value)) {
		const path = prefix === "" ? segment(key) : `${prefix}.${segment(key)}`;
		if (inner !== null && typeof inner === "object" && !Array.isArray(inner)) {
			leaves(inner as Record<string, unknown>, path, out);
		} else out.set(path, inner);
	}
}

/** For `--init`: the first top-level key of an object holding an array of objects, or null. */
export function recordsPathOf(data: unknown): string | null {
	// Breadth first, four levels down: the shallowest array of objects is the records (`issues`, `data.items`).
	let level: [string, unknown][] = [["", data]];
	for (let depth = 0; depth < 4 && level.length > 0; depth++) {
		const next: [string, unknown][] = [];
		for (const [path, value] of level) {
			if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
			for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
				const at = path === "" ? segment(key) : `${path}.${segment(key)}`;
				if (
					Array.isArray(child) &&
					child.some((v) => v !== null && typeof v === "object" && !Array.isArray(v))
				) {
					return at;
				}
				next.push([at, child]);
			}
		}
		level = next;
	}
	return null;
}

/** For `--init`: how the file reads with no config, the delimiter and records path found in it. */
export function optionsOf(reader: "csv" | "json", bytes: Uint8Array): TableOptions {
	const text = decode(bytes) ?? "";
	if (reader === "csv") return { delimiter: detectDelimiter(text), records: null };
	try {
		const data: unknown = JSON.parse(text.startsWith("﻿") ? text.slice(1) : text);
		return { delimiter: ",", records: Array.isArray(data) ? null : recordsPathOf(data) };
	} catch {
		return { delimiter: ",", records: null };
	}
}

/** Whether a value counts as given: not empty, not null, not an empty list. */
function given(value: unknown): boolean {
	if (value === null || value === undefined) return false;
	if (typeof value === "string") return value.trim() !== "";
	if (Array.isArray(value)) return value.length > 0;
	return true;
}

/** What `--init` lists of each column or path: how many records give it, and up to three sample values. */
export interface ColumnFacts {
	readonly name: string;
	readonly records: number;
	readonly samples: readonly string[];
}

export function columnFacts(table: FileTable): ColumnFacts[] {
	return table.columns.map((name) => {
		let records = 0;
		const samples: string[] = [];
		for (const record of table.records) {
			const value = record.values.get(name);
			if (!given(value)) continue;
			records++;
			const shown = typeof value === "string" ? value.trim() : JSON.stringify(value);
			const one = shown.replace(/\s+/g, " ");
			const short = one.length > 40 ? `${one.slice(0, 39)}…` : one;
			if (samples.length < 3 && !samples.includes(short)) samples.push(short);
		}
		return { name, records, samples };
	});
}

/** Names `--init` matches to a target, compared lowercase without spaces, `-` and `_` (the last path segment). */
const NAMES: Readonly<Record<string, FileTarget>> = {
	id: "id",
	key: "key",
	issuekey: "key",
	ticket: "key",
	ref: "key",
	reference: "key",
	title: "title",
	summary: "title",
	subject: "title",
	name: "title",
	status: "status",
	state: "status",
	stage: "status",
	priority: "priority",
	type: "type",
	issuetype: "type",
	kind: "type",
	labels: "labels",
	label: "labels",
	tags: "labels",
	tag: "labels",
	assignee: "assignee",
	owner: "assignee",
	assignedto: "assignee",
	createdat: "created_at",
	created: "created_at",
	createddate: "created_at",
	opened: "created_at",
	updatedat: "updated_at",
	updated: "updated_at",
	updateddate: "updated_at",
	modified: "updated_at",
	due: "due",
	duedate: "due",
	deadline: "due",
	points: "estimate.points",
	storypoints: "estimate.points",
	estimate: "estimate.points",
	parent: "parent",
	parentid: "parent",
	parentkey: "parent",
	milestone: "milestone",
	blockedby: "blocked_by",
	dependson: "blocked_by",
	dependencies: "blocked_by",
	body: "body",
	description: "body",
	notes: "body",
	details: "body",
	url: "url",
	link: "url",
};

/** The target a name matches (`NAMES`), compared as it says; undefined for any other name, `Constructor` too. */
function namedTarget(name: string): FileTarget | undefined {
	const key = name.toLowerCase().replace(/[\s_-]+/g, "");
	return Object.hasOwn(NAMES, key) ? NAMES[key] : undefined;
}

/**
 * Whether a Markdown key line's name is one ShipFR knows (`Status`, `Assignee`, `Due date`): a target `--init` maps it
 * to by name, other than the body.
 */
export function knownKey(name: string): boolean {
	const target = namedTarget(name);
	return target !== undefined && target !== "body";
}

/**
 * `--init`'s first guess for each column or path: a target where its name matches one (each target once, but labels and
 * blocked_by), otherwise `"?"`.
 */
export function suggestColumns(
	reader: FileReader,
	columns: readonly string[],
): Map<string, FileTarget | "?"> {
	const out = new Map<string, FileTarget | "?">(columns.map((c) => [c, "?"]));
	const used = new Set<FileTarget>();
	const take = (column: string, name: string | undefined): void => {
		if (name === undefined || out.get(column) !== "?") return;
		const target = namedTarget(name);
		// A Markdown record's body is its text, never a key.
		if (target === "body" && reader === "markdown") return;
		if (
			target !== undefined &&
			(!used.has(target) || target === "labels" || target === "blocked_by")
		) {
			used.add(target);
			out.set(column, target);
		}
	};
	// By the column's name, or a path's last key; then a path still undecided by the key above it (`state.name` is
	// the status, `owner.login` the assignee).
	const paths = reader !== "csv";
	for (const column of columns) take(column, paths ? splitPath(column).at(-1) : column);
	if (paths) for (const column of columns) take(column, splitPath(column).at(-2));
	return out;
}

/** The config entry a column or leaf path falls under: itself, else (JSON) the longest path above it that is listed. */
export function entryFor(
	reader: FileReader,
	columns: ReadonlyMap<string, FileTarget | "?">,
	path: string,
): string | undefined {
	if (columns.has(path)) return path;
	const lower = [...columns.keys()].find((k) => k.toLowerCase() === path.toLowerCase());
	if (lower !== undefined) return lower;
	if (reader === "csv") return undefined;
	const keys = splitPath(path);
	for (let n = keys.length - 1; n > 0; n--) {
		const above = keys.slice(0, n).map(segment).join(".");
		if (columns.has(above)) return above;
	}
	return undefined;
}

/** How the config's `columns` or `paths` covers the file: what it doesn't list, and what it lists wrongly. */
export interface Coverage {
	/** Columns or paths of the file no entry covers, with how many records give each. */
	readonly unmapped: readonly { readonly value: string; readonly records: number }[];
	/** Entries naming nothing the file holds, or a path above others mapped to a single key. */
	readonly invalid: readonly { readonly value: string; readonly message: string }[];
	/** Entries the file no longer holds (for `--init` over an existing file). */
	readonly stale: readonly string[];
}

export function coverageOf(
	table: FileTable,
	columns: ReadonlyMap<string, FileTarget | "?">,
): Coverage {
	const facts = new Map(columnFacts(table).map((f) => [f.name, f.records]));
	const unmapped: { value: string; records: number }[] = [];
	const covered = new Set<string>();
	for (const column of table.columns) {
		const entry = entryFor(table.reader, columns, column);
		if (entry === undefined) unmapped.push({ value: column, records: facts.get(column) ?? 0 });
		else covered.add(entry);
	}
	const invalid: { value: string; message: string }[] = [];
	const stale: string[] = [];
	const what = columnWord(table.reader);
	for (const [entry, target] of columns) {
		if (!covered.has(entry)) {
			stale.push(entry);
			invalid.push({
				value: entry,
				message: `\`${what}s\` names ${JSON.stringify(entry)}, a ${what} the ${table.reader === "markdown" ? "source" : "file"} doesn't hold${table.reader === "csv" ? ` (its columns are ${table.columns.map((c) => JSON.stringify(c)).join(", ")})` : ""}.`,
			});
			continue;
		}
		const above = !table.columns.some(
			(c) => c === entry || c.toLowerCase() === entry.toLowerCase(),
		);
		if (above && target !== "field" && target !== "skip" && target !== "?") {
			invalid.push({
				value: entry,
				message: `\`${what}s\` maps ${JSON.stringify(entry)}, which holds an object, to ${target}; a ${what} above others takes field or skip.`,
			});
		}
	}
	return { unmapped, invalid, stale };
}

/** The records the file gives through the mapping: a checked bundle, the rows refused, and what the report says. */
export interface FileBundle {
	readonly parsed: ParsedBundle;
	/** Each refused row or record, with its diagnostics (the plan lists them as invalid). */
	readonly problems: readonly ImportInvalidRecord[];
	/** Each bundle line's name in messages: `row 7`, `milestone Beta`. */
	readonly from: ReadonlyMap<number, string>;
	/** How many records took their row or record number as id (no id or key given). */
	readonly numbered: number;
	/** The columns or paths mapped to `skip`, and how many records gave one of them a value. */
	readonly skipped: readonly string[];
	readonly skippedRecords: number;
	/** For `--init`: every issue built, valid or not, to count statuses, priorities, types and people. */
	readonly built: readonly Record<string, unknown>[];
	/** For `markdown`: the text each file holds outside its records (the lossy `preamble`). */
	readonly preamble: readonly Preamble[];
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const NUMBER = /^\d+(?:\.\d+)?$/;

/**
 * Turns each record into a bundle issue through `columns`, then checks the whole as a bundle (`parseBundle`), so a row
 * meets exactly the rules a converter's line does. Milestones are made from the names in the `milestone` column, and
 * one person per assignee for `people`. A `"?"` is read as `skip` (`--init` counts with it; the dry run refuses it
 * first).
 */
export function fileBundle(
	table: FileTable,
	mapping: {
		readonly columns: ReadonlyMap<string, FileTarget | "?">;
		readonly listSeparator: string;
	},
	summary: Pick<BundleImportSource, "name" | "title">,
): FileBundle {
	const { reader } = table;
	const problems: ImportInvalidRecord[] = [];
	const lines: string[] = [];
	const from = new Map<number, string>();
	const built: Record<string, unknown>[] = [];
	const skipped = table.columns.filter(
		(c) => mapping.columns.get(entryFor(reader, mapping.columns, c) ?? "") === "skip",
	);
	const header: Record<string, unknown> = {
		shipfr_import: 1,
		source: { name: summary.name, ...(summary.title === null ? {} : { title: summary.title }) },
	};
	lines.push(JSON.stringify(header));
	type Row = {
		readonly record: FileRecord;
		readonly issue: Record<string, unknown>;
		/** Which column gave each bundle key, for messages. */
		readonly gave: Map<string, string>;
	};
	const rows: Row[] = [];
	const ids = new Map<string, FileRecord>();
	let numbered = 0;
	const listOf = (value: unknown): string[] | string => {
		if (Array.isArray(value)) {
			const out: string[] = [];
			for (const item of value) {
				if (item === null || item === undefined) continue;
				if (typeof item === "object") return "holds a list of objects";
				const text = String(item).trim();
				if (text !== "") out.push(text);
			}
			return out;
		}
		if (value === null || value === undefined) return [];
		if (typeof value === "object") return "holds an object";
		return String(value)
			.split(mapping.listSeparator)
			.map((s) => s.trim())
			.filter((s) => s !== "");
	};
	const what = columnWord(reader);
	for (const record of table.records) {
		const label = recordLabel(reader, record.n, record);
		const diagnostics: Diagnostic[] = [];
		const wrong = (column: string | null, key: string, message: string): void => {
			diagnostics.push({
				code: "import.bundle_value",
				severity: "error",
				message: `${label}${column === null ? "" : `, ${what} ${JSON.stringify(column)} (${key})`}: ${message}`,
				key,
				...(record.line === null ? {} : { line: record.line }),
			});
		};
		if (record.problem !== null) {
			problems.push({
				record: null,
				kind: "issue",
				source: sourceLabel(reader, record),
				path: null,
				diagnostics: [
					{
						code: record.problemCode ?? "import.bundle_value",
						severity: "error",
						message: record.problem,
					},
				],
			});
			continue;
		}
		const issue: Record<string, unknown> = { kind: "issue" };
		const gave = new Map<string, string>();
		const labels: string[] = [];
		const blocked: string[] = [];
		const fields: Record<string, unknown> = {};
		const objectFields = new Set<string>();
		for (const [path, value] of record.values) {
			const entry = entryFor(reader, mapping.columns, path);
			if (entry === undefined) continue;
			const target = mapping.columns.get(entry);
			if (target === undefined || target === "?" || target === "skip") continue;
			if (entry !== path) {
				// A path above others: one field holding the object as written.
				if (target === "field" && !objectFields.has(entry)) {
					objectFields.add(entry);
					fields[entry] = valueAt(record.raw, splitPath(entry));
				}
				continue;
			}
			if (target === "field") {
				if (given(value)) fields[path] = typeof value === "string" ? value.trim() : value;
				continue;
			}
			if (target === "labels" || target === "blocked_by") {
				const list = listOf(value);
				if (typeof list === "string") wrong(path, target, `it ${list}, not a list of names.`);
				else (target === "labels" ? labels : blocked).push(...list);
				if (typeof list !== "string" && list.length > 0) gave.set(target, path);
				continue;
			}
			if (!given(value)) continue;
			if (typeof value === "object") {
				wrong(
					path,
					target,
					`it holds ${Array.isArray(value) ? "a list" : "an object"}, and ${target} takes one value.`,
				);
				continue;
			}
			gave.set(target.startsWith("estimate.") ? "estimate" : target, path);
			if (target === "body") {
				if (typeof value !== "string") wrong(path, target, "it is not text.");
				else issue.body = { format: "markdown", text: value };
				continue;
			}
			const text = String(value).trim();
			if (target.startsWith("estimate.")) {
				const amount =
					typeof value === "number" ? value : NUMBER.test(text) ? Number(text) : Number.NaN;
				if (Number.isNaN(amount))
					wrong(path, "estimate", `${JSON.stringify(text)} is not a number.`);
				else issue.estimate = { value: amount, unit: target.slice("estimate.".length) };
				continue;
			}
			if (target === "created_at" || target === "updated_at") {
				issue[target] = DATE.test(text) ? `${text}T00:00:00Z` : text;
				continue;
			}
			issue[target] = text;
		}
		// A Markdown record's title, body and status where no key gives them (ADR 0034).
		const md = record.given;
		if (md !== undefined) {
			const body = issue.title === undefined ? md.body : md.keyedBody;
			if (issue.title === undefined) issue.title = md.title;
			if (body !== null) issue.body = { format: "markdown", text: body };
			// A record without the status key (key lines are optional, unlike a CSV column) takes the word too: `open`, the
			// workflow's first state, where a new issue starts (ADR 0034, as built).
			if (issue.status === undefined) issue.status = md.status;
		}
		const unique = (list: string[]) => [...new Set(list)];
		if (labels.length > 0) issue.labels = unique(labels);
		if (blocked.length > 0) {
			issue.relations = unique(blocked).map((target) => ({ type: "blocked_by", target }));
		}
		if (Object.keys(fields).length > 0) issue.fields = fields;
		// The id: the id column, else the key, else the record's number; a Markdown record's own source ID.
		const id =
			(issue.id as string | undefined) ??
			(md === undefined ? (issue.key as string | undefined) : md.label);
		if (id === undefined) numbered++;
		issue.id = id ?? `${reader === "csv" ? "row" : "record"}-${record.n}`;
		const same = ids.get(issue.id as string);
		if (same !== undefined) {
			wrong(
				gave.get("id") ?? gave.get("key") ?? null,
				"id",
				`it has the id ${JSON.stringify(issue.id)}, as ${sourceLabel(reader, same)} does; an id is used once.`,
			);
		} else ids.set(issue.id as string, record);
		for (const required of ["title", "status"] as const) {
			if (!Object.hasOwn(issue, required) || issue[required] === undefined) {
				const column = [...mapping.columns].find(([, t]) => t === required)?.[0];
				diagnostics.push({
					code: "import.bundle_key_missing",
					severity: "error",
					message: `${label} has no ${required}${column === undefined ? "" : `: ${reader === "csv" ? "its cell in" : "its"} ${JSON.stringify(column)} is ${reader === "markdown" ? "not given" : "empty"}`}.`,
					key: required,
					...(record.line === null ? {} : { line: record.line }),
				});
			}
		}
		built.push(issue);
		if (diagnostics.length > 0) {
			problems.push({
				record: typeof issue.id === "string" && id !== undefined ? issue.id : null,
				kind: "issue",
				source: sourceLabel(reader, record),
				path: null,
				diagnostics,
			});
			continue;
		}
		rows.push({ record, issue, gave });
	}
	// A parent or blocked_by naming no record's id but one record's key is that record (an export with numeric ids
	// whose links name keys).
	const byKey = new Map<string, string | null>();
	for (const { issue } of rows) {
		if (typeof issue.key !== "string" || issue.key === issue.id) continue;
		byKey.set(issue.key, byKey.has(issue.key) ? null : (issue.id as string));
	}
	// A Markdown link may name another imported file by its relative `.md` path (ADR 0034): that file's record.
	const byFile = new Map<string, string | null>();
	for (const { record, issue } of rows) {
		const file = record.given?.file;
		if (file === undefined) continue;
		byFile.set(file, byFile.has(file) ? null : (issue.id as string));
	}
	const linked = (target: string, from: FileRecord): string => {
		if (ids.has(target)) return target;
		const keyed = byKey.get(target);
		if (keyed !== undefined && keyed !== null) return keyed;
		const file = from.given === undefined ? null : relativeMarkdown(from.given.file, target);
		return (file === null ? null : byFile.get(file)) ?? target;
	};
	for (const { issue, record } of rows) {
		if (typeof issue.parent === "string") issue.parent = linked(issue.parent, record);
		if (Array.isArray(issue.relations)) {
			const targets = (issue.relations as { target: string }[]).map((r) =>
				linked(r.target, record),
			);
			issue.relations = [...new Set(targets)].map((target) => ({ type: "blocked_by", target }));
		}
	}
	// Milestones from the names given, then one person per assignee, then the issues.
	const milestones = [
		...new Set(
			rows.flatMap((r) => (typeof r.issue.milestone === "string" ? [r.issue.milestone] : [])),
		),
	];
	for (const name of milestones) {
		lines.push(JSON.stringify({ kind: "milestone", id: name, title: name }));
		from.set(lines.length, `milestone ${JSON.stringify(name)}`);
	}
	const people = [
		...new Set(
			rows.flatMap((r) => (typeof r.issue.assignee === "string" ? [r.issue.assignee] : [])),
		),
	];
	for (const person of people) {
		lines.push(JSON.stringify({ kind: "person", id: person, name: person }));
		from.set(lines.length, `person ${JSON.stringify(person)}`);
	}
	const rowAt = new Map<number, Row>();
	for (const row of rows) {
		lines.push(JSON.stringify(row.issue));
		from.set(lines.length, sourceLabel(reader, row.record));
		rowAt.set(lines.length, row);
	}
	const parsed = parseBundle(new TextEncoder().encode(`${lines.join("\n")}\n`));
	// The schema's problems, said of the row and the column that gave the value.
	const refused = new Map<number, Diagnostic[]>();
	for (const problem of parsed.problems) {
		if (problem.severity !== "error") continue;
		const row = rowAt.get(problem.line);
		const key = problem.key ?? "";
		const top = key.replace(/[.[].*$/, "");
		const column = row?.gave.get(top);
		const label =
			row === undefined
				? (from.get(problem.line) ?? `line ${problem.line}`)
				: recordLabel(reader, row.record.n, row.record);
		const diagnostic: Diagnostic = {
			code: problem.code,
			severity: "error",
			message: `${label}${column === undefined ? "" : `, ${what} ${JSON.stringify(column)}`}: ${problem.message}`,
			...(problem.key === undefined ? {} : { key: problem.key }),
			...(row?.record.line == null ? {} : { line: row.record.line }),
		};
		refused.set(problem.line, [...(refused.get(problem.line) ?? []), diagnostic]);
	}
	for (const [line, diagnostics] of refused) {
		const row = rowAt.get(line);
		problems.push({
			record: row === undefined ? null : (row.issue.id as string),
			kind:
				row === undefined && (from.get(line) ?? "").startsWith("milestone") ? "milestone" : "issue",
			source: from.get(line) ?? `line ${line}`,
			path: null,
			diagnostics,
		});
	}
	if (reader !== "markdown") problems.sort((a, b) => order(a.source) - order(b.source));
	else {
		const at = new Map(table.records.map((r, i) => [sourceLabel(reader, r), i]));
		problems.sort((a, b) => (at.get(a.source ?? "") ?? 0) - (at.get(b.source ?? "") ?? 0));
	}
	const skippedRecords = table.records.filter((r) =>
		skipped.some((column) => given(r.values.get(column))),
	).length;
	return {
		parsed,
		problems,
		from,
		numbered,
		skipped,
		skippedRecords,
		built,
		preamble: table.preamble ?? [],
	};
}

/**
 * A relative `.md` (or `.markdown`) path written in `file`'s record, as a path from the source folder (`../b.md` from `epics/a.md` is
 * `b.md`); null when it is not one or leaves the folder.
 */
function relativeMarkdown(file: string, target: string): string | null {
	const written = target.trim();
	if (
		!/\.(?:md|markdown)$/i.test(written) ||
		written.startsWith("/") ||
		/^[a-z][a-z0-9+.-]*:/i.test(written)
	) {
		return null;
	}
	const parts = file.split("/").slice(0, -1);
	for (const part of written.split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") {
			if (parts.length === 0) return null;
			parts.pop();
		} else parts.push(part);
	}
	return parts.join("/");
}

/** A problem's place in the report: by its row or record number. */
function order(source: string | null): number {
	const n = /(\d+)$/.exec(source ?? "")?.[1];
	return n === undefined ? 0 : Number(n);
}
