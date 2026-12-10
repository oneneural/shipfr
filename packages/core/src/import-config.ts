import {
	type Diagnostic,
	type ImportConfigGap,
	type ImportOrigin,
	type ParsedSource,
	PRIORITIES,
} from "@shipfr/contracts";
import { isIssueType } from "./values.ts";

/**
 * The per-import config file, `.shipfr/imports/<name>.md` (ADR 0019 section 4, SHIP-293.5): Markdown with YAML
 * frontmatter, the frontmatter the mapping and the body free notes. This module reads it, refusing any key or value it
 * doesn't know (`import.config_invalid`), so a typo is never a silent default; and writes the file `--init` makes.
 */

export const IMPORTS_FOLDER = ".shipfr/imports";

/** The reader a config file is for: `source:` (ADR 0019 section 3). */
export type ImportReader = "bundle" | FileReader;
/** The readers of a file through `columns` or `paths` (SHIP-293.4), or of Markdown through `keys` (ADR 0034). */
export type FileReader = "csv" | "json" | "markdown";

/**
 * What a column (CSV) or path (JSON) becomes: a bundle issue key, an estimate in its unit, a custom field placed by
 * `fields`, or `skip` (SHIP-293.4).
 */
const FILE_TARGETS = [
	"id",
	"key",
	"title",
	"status",
	"priority",
	"type",
	"labels",
	"assignee",
	"created_at",
	"updated_at",
	"due",
	"estimate.points",
	"estimate.hours",
	"estimate.days",
	"parent",
	"milestone",
	"blocked_by",
	"body",
	"url",
	"field",
	"skip",
] as const;
export type FileTarget = (typeof FILE_TARGETS)[number];
/** How the `markdown` reader splits a file into issues (ADR 0034). */
export type MarkdownSplit = "file" | "heading" | "task";
const SPLITS: readonly MarkdownSplit[] = ["file", "heading", "task"];

/** Targets more than one column may map to: lists are joined in column order. */
const MANY_TARGETS: ReadonlySet<FileTarget> = new Set(["labels", "blocked_by", "field", "skip"]);
/** The delimiters `delimiter` may name. */
const FILE_DELIMITERS = [",", ";", "\t", "|"] as const;

/** What a relation type becomes. */
type RelationPlace = "blocked_by" | "parent" | "documents" | "extension";

/** A config file as read: every mapping, `"?"` kept as written for the dry run to refuse. */
export interface ImportConfig {
	/** The reader: `bundle`, `csv` or `json`. */
	readonly source: ImportReader;
	readonly namespace: string;
	/**
	 * `columns` (CSV) or `paths` (JSON): each column or path to its target, or `"?"`, in file order; empty for a bundle.
	 */
	readonly columns: ReadonlyMap<string, FileTarget | "?">;
	/** CSV: the cell delimiter (`,` unless given). */
	readonly delimiter: string;
	/** What separates list values (labels, blocked_by) in one cell or string (`,` unless given). */
	readonly listSeparator: string;
	/** JSON: the dotted path to the array of records, or null for a top-level array. */
	readonly records: string | null;
	/** Markdown: how a file splits into issues; null for the default (`file` for a folder, `heading` for one file). */
	readonly split: MarkdownSplit | null;
	/** Markdown: the heading level `split: heading` splits at (2 unless given). */
	readonly headingLevel: number;
	/** Source status to a workflow state's slug, or `"?"`. */
	readonly statuses: ReadonlyMap<string, string>;
	/** Source priority to ShipFR's, `null` for none, or `"?"`. */
	readonly priorities: ReadonlyMap<string, string | null>;
	/** Source type to a ShipFR type, or `"?"`. */
	readonly types: ReadonlyMap<string, string>;
	readonly ids: "keep" | "renumber" | "?";
	/** A person's `id` to the assignee written. */
	readonly people: ReadonlyMap<string, string>;
	/** A label to its new name, or null to drop it. */
	readonly labels: ReadonlyMap<string, string | null>;
	readonly fields: ReadonlyMap<string, "extension" | "label" | "?">;
	readonly relations: ReadonlyMap<string, RelationPlace | "?">;
	readonly milestones: "milestone" | "?";
	readonly comments: "write" | "skip" | "?";
	readonly attachments: "link" | "skip" | "?";
	readonly workflow: "existing" | "generate" | "?";
	/** The origin ShipFR records; null before the first `--apply`. */
	readonly origin: ImportOrigin | null;
	/** Every value left `"?"`, in file order. */
	readonly undecided: readonly ImportConfigGap[];
}

export type ConfigRead =
	| { readonly ok: true; readonly config: ImportConfig }
	| { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

/**
 * The extensions namespace the import writes: a namespace (no `_`) that is also a plain key (no `-` or `.`), as ShipFR
 * writes frontmatter keys unquoted.
 */
const PLAIN_NAMESPACE = /^[a-z][a-z0-9]{0,63}$/;

/** The namespace `--init` writes for a source name: its lowercase letters and digits (`ops-sheet` is `opssheet`). */
export function namespaceOf(name: string): string {
	const plain = name
		.toLowerCase()
		.replace(/[^a-z0-9]/g, "")
		.slice(0, 64);
	return plain === "shipfr" || !/^[a-z]/.test(plain) ? `s${plain}`.slice(0, 64) : plain;
}
const NAME = /^[a-z][a-z0-9.-]*$/;
const SLUG = /^[a-z][a-z0-9_]*$/;
const SOURCE_REVISION = /^sha256:[0-9a-f]{64}$/;
const UNDECIDED = "?";

/** Every key the file may hold, in the order `--init` writes them. */
export const KEYS = [
	"schema_version",
	"source",
	"namespace",
	"delimiter",
	"list_separator",
	"records",
	"split",
	"heading_level",
	"columns",
	"paths",
	"keys",
	"statuses",
	"priorities",
	"types",
	"ids",
	"people",
	"labels",
	"fields",
	"relations",
	"milestones",
	"comments",
	"attachments",
	"workflow",
	"origin",
	"extensions",
] as const;

/** Keys only some readers take, and why another refuses them. */
const READER_KEYS: Readonly<Record<string, { readers: readonly ImportReader[]; why: string }>> = {
	delimiter: { readers: ["csv"], why: "it says how a CSV file separates its cells" },
	list_separator: {
		readers: ["csv", "json"],
		why: "it splits a CSV cell or JSON string into a list",
	},
	records: { readers: ["json"], why: "it names where a JSON file holds its records" },
	columns: { readers: ["csv"], why: "it maps a CSV file's columns; a JSON file's are paths" },
	paths: { readers: ["json"], why: "it maps a JSON file's paths; a CSV file's are columns" },
	comments: { readers: ["bundle"], why: "a row carries no comments" },
	attachments: { readers: ["bundle"], why: "a row carries no attachments" },
	relations: {
		readers: ["bundle"],
		why: "blocked_by is the one relation a row carries, mapped in columns or paths",
	},
	split: { readers: ["markdown"], why: "it says how a Markdown file splits into issues" },
	heading_level: {
		readers: ["markdown"],
		why: "it is the heading level a Markdown file splits at",
	},
	keys: { readers: ["markdown"], why: "it maps a Markdown file's keys" },
};

/** The readers a key is only for, by the table's own names: a `constructor:` key is no reader's. */
function readersOf(key: string): (typeof READER_KEYS)[string] | undefined {
	return Object.hasOwn(READER_KEYS, key) ? READER_KEYS[key] : undefined;
}

/** Why the `markdown` reader refuses a key another reader takes (ADR 0034). */
const NOT_MARKDOWN: Readonly<Record<string, string>> = {
	columns: "Markdown has keys, mapped in keys",
	paths: "Markdown has keys, mapped in keys",
	delimiter: "Markdown has no cells",
	list_separator: "a key's list is a YAML list, or a line's values separated by commas",
	records: "each file, heading or task item is a record, as split says",
	comments: "a Markdown record carries no comments",
	attachments: "a Markdown record carries no attachments",
	relations: "blocked_by and parent are the relations a Markdown record carries, mapped in keys",
};

/** True for a config file name `--name` may give: the namespace form. */
export function isImportName(name: string): boolean {
	return NAME.test(name) && name.length <= 64;
}

/**
 * Reads a parsed config file. Every unknown key, value of the wrong form, and value ADR 0019 names that the import
 * doesn't build yet is an `import.config_invalid` diagnostic with its key and line; nothing is defaulted silently.
 */
export function readImportConfig(
	source: ParsedSource,
	file: string,
	reader: ImportReader = "bundle",
): ConfigRead {
	if (!source.ok) {
		return {
			ok: false,
			diagnostics: source.diagnostics.map((d) => ({ ...d, message: `${file}: ${d.message}` })),
		};
	}
	const { data, keyLines } = source;
	const diagnostics: Diagnostic[] = [];
	const undecided: ImportConfigGap[] = [];
	const wrong = (key: string, message: string): void => {
		const line = keyLines.get(key);
		diagnostics.push({
			code: "import.config_invalid",
			severity: "error",
			message: `${file}: ${message}`,
			key,
			...(line === undefined ? {} : { line }),
		});
	};
	const keys = KEYS.filter(
		(k) => k !== "origin" && (readersOf(k)?.readers.includes(reader) ?? true),
	);
	for (const key of Object.keys(data)) {
		const only = readersOf(key);
		if (!(KEYS as readonly string[]).includes(key)) {
			wrong(
				key,
				`\`${key}\` is not a key of an import config file; the keys are ${keys.join(", ")}.`,
			);
		} else if (only !== undefined && !only.readers.includes(reader)) {
			const why =
				(reader === "markdown" && Object.hasOwn(NOT_MARKDOWN, key)
					? NOT_MARKDOWN[key]
					: undefined) ?? only.why;
			wrong(key, `\`${key}\` has no meaning for a ${reader} import: ${why}.`);
		}
	}
	if (data.schema_version !== 1) {
		wrong("schema_version", "`schema_version` must be 1.");
	}
	if (data.source !== reader) {
		wrong(
			"source",
			`\`source\` must be ${reader}, the reader this file is for${data.source === undefined ? "" : ` (it is ${JSON.stringify(data.source)})`}.`,
		);
	}
	const namespace = typeof data.namespace === "string" ? data.namespace : "";
	if (!PLAIN_NAMESPACE.test(namespace) || namespace === "shipfr") {
		wrong(
			"namespace",
			"`namespace` must be the extensions namespace the import writes: lowercase letters and digits, starting with a letter, and not shipfr.",
		);
	}

	/** A mapping of source values; each value checked by `value`, `"?"` recorded. */
	const mapping = <T>(
		key: string,
		required: boolean,
		value: (written: unknown) => T | undefined,
		expected: string,
	): Map<string, T> => {
		const out = new Map<string, T>();
		const given = data[key];
		if (given === undefined || given === null) {
			if (required) wrong(key, `\`${key}\` is required: ${expected}.`);
			return out;
		}
		if (typeof given !== "object" || Array.isArray(given)) {
			wrong(key, `\`${key}\` must be a mapping: ${expected}.`);
			return out;
		}
		for (const [from, to] of Object.entries(given as Record<string, unknown>)) {
			if (to === UNDECIDED) {
				undecided.push({ key, value: from, records: 0 });
				out.set(from, UNDECIDED as T);
				continue;
			}
			const read = value(to);
			if (read === undefined) {
				wrong(
					key,
					`\`${key}\` maps ${JSON.stringify(from)} to ${JSON.stringify(to)}; ${expected}.`,
				);
				continue;
			}
			out.set(from, read);
		}
		return out;
	};
	/** A key of one value from a fixed list; `later` lists values ADR 0019 names that are not built yet. */
	const choice = <T extends string>(
		key: string,
		values: readonly T[],
		fallback: T,
		later: Readonly<Record<string, string>> = {},
	): T | "?" => {
		const given = data[key];
		if (given === undefined || given === null) return fallback;
		if (given === UNDECIDED) {
			undecided.push({ key, value: null, records: 0 });
			return UNDECIDED;
		}
		if (typeof given === "string" && (values as readonly string[]).includes(given))
			return given as T;
		if (typeof given === "string" && Object.hasOwn(later, given)) {
			wrong(
				key,
				`\`${key}: ${given}\` is not built yet (${later[given]}); use ${values.join(" or ")}.`,
			);
			return fallback;
		}
		wrong(
			key,
			`\`${key}\` must be ${values.join(" or ")}${typeof given === "string" ? ` (it is ${JSON.stringify(given)})` : ""}.`,
		);
		return fallback;
	};

	const statuses = mapping(
		"statuses",
		true,
		(to) => (typeof to === "string" && SLUG.test(to) ? to : undefined),
		"each source status maps to the slug of a state of the project's workflow",
	);
	const priorities = mapping(
		"priorities",
		false,
		(to) =>
			to === null
				? null
				: typeof to === "string" && (PRIORITIES as readonly string[]).includes(to)
					? to
					: undefined,
		`each source priority maps to ${PRIORITIES.join(", ")} or null`,
	);
	const types = mapping(
		"types",
		false,
		(to) => (typeof to === "string" && isIssueType(to) ? to : undefined),
		"each source type maps to a ShipFR type: a lowercase letter, then lowercase letters, digits and hyphens",
	);
	const people = mapping(
		"people",
		false,
		(to) => (typeof to === "string" && to.trim() !== "" && !/[\n\r]/.test(to) ? to : undefined),
		"each person's id maps to the assignee written, one line",
	);
	const labels = mapping(
		"labels",
		false,
		(to) => (to === null ? null : typeof to === "string" && to.trim() !== "" ? to : undefined),
		"each label maps to its new name, or null to drop it",
	);
	const fields = new Map<string, "extension" | "label" | "?">();
	const givenFields = data.fields;
	if (givenFields !== undefined && givenFields !== null) {
		if (typeof givenFields !== "object" || Array.isArray(givenFields)) {
			wrong("fields", "`fields` must be a mapping: each field to extension or label.");
		} else {
			for (const [name, to] of Object.entries(givenFields as Record<string, unknown>)) {
				if (to === "extension" || to === "label") fields.set(name, to);
				else if (to === UNDECIDED) {
					undecided.push({ key: "fields", value: name, records: 0 });
					fields.set(name, UNDECIDED);
				} else if (typeof to === "string" && to.trim() !== "") {
					wrong(
						"fields",
						`\`fields\` maps ${JSON.stringify(name)} to ${JSON.stringify(to)}: a field onto a ShipFR key is not built yet; use extension or label.`,
					);
				} else {
					wrong(
						"fields",
						`\`fields\` maps ${JSON.stringify(name)} to ${JSON.stringify(to)}; use extension or label.`,
					);
				}
			}
		}
	}
	const relations = mapping(
		"relations",
		false,
		(to) =>
			to === "blocked_by" || to === "parent" || to === "documents" || to === "extension"
				? (to as RelationPlace)
				: undefined,
		"each relation type maps to blocked_by, parent, documents or extension",
	);
	const ids = choice("ids", ["keep", "renumber"] as const, "keep");
	const milestones = choice("milestones", ["milestone"] as const, "milestone", {
		label: "milestones as labels",
		extension: "milestones kept in the extension",
	});
	// `wait` was the only value before comments imported (SHIP-293.5): refused, so the choice is made, not guessed.
	let comments: "write" | "skip" | "?" = "write";
	if (data.comments === "wait") {
		wrong(
			"comments",
			"`comments: wait` was for releases that couldn't import comments; use write or skip.",
		);
	} else {
		comments = choice("comments", ["write", "skip"] as const, "write");
	}
	const attachments = choice("attachments", ["link", "skip"] as const, "link");
	const workflow = choice("workflow", ["existing", "generate"] as const, "existing");
	if (
		data.extensions !== undefined &&
		(typeof data.extensions !== "object" ||
			data.extensions === null ||
			Array.isArray(data.extensions))
	) {
		wrong("extensions", "`extensions` must be a mapping of namespaces.");
	}
	const origin = readConfigOrigin(data.origin, wrong);

	// SHIP-293.4: how a CSV or JSON file is read; ADR 0034: how Markdown is.
	const columnsKey = reader === "csv" ? "columns" : reader === "json" ? "paths" : "keys";
	const word = reader === "csv" ? "column" : reader === "json" ? "path" : "key";
	const columns = new Map<string, FileTarget | "?">();
	let delimiter = ",";
	let listSeparator = ",";
	let records: string | null = null;
	let split: MarkdownSplit | null = null;
	let headingLevel = 2;
	if (reader !== "bundle") {
		const given = data[columnsKey];
		// A Markdown record's body is its text, so no key gives it.
		const targets = FILE_TARGETS.filter((t) => reader !== "markdown" || t !== "body");
		const expected = `each ${word} maps to ${targets.join(", ")}`;
		if (given === undefined || given === null) {
			// Markdown without keys (a TODO file split by task) needs none.
			if (reader !== "markdown") wrong(columnsKey, `\`${columnsKey}\` is required: ${expected}.`);
		} else if (typeof given !== "object" || Array.isArray(given)) {
			wrong(columnsKey, `\`${columnsKey}\` must be a mapping: ${expected}.`);
		} else {
			const used = new Map<FileTarget, string>();
			for (const [from, to] of Object.entries(given as Record<string, unknown>)) {
				if (to === UNDECIDED) {
					undecided.push({ key: columnsKey, value: from, records: 0 });
					columns.set(from, UNDECIDED);
					continue;
				}
				if (typeof to !== "string" || !(targets as readonly string[]).includes(to)) {
					wrong(
						columnsKey,
						`\`${columnsKey}\` maps ${JSON.stringify(from)} to ${JSON.stringify(to)}; ${to === "body" ? "a Markdown record's body is its text, so " : ""}${expected}.`,
					);
					continue;
				}
				const target = to as FileTarget;
				const before = used.get(target);
				if (before !== undefined && !MANY_TARGETS.has(target)) {
					wrong(
						columnsKey,
						`\`${columnsKey}\` maps both ${JSON.stringify(before)} and ${JSON.stringify(from)} to ${target}; one ${word} gives it (only labels, blocked_by, field and skip take several).`,
					);
					continue;
				}
				used.set(target, from);
				columns.set(from, target);
			}
			const open = [...columns.values()].includes(UNDECIDED);
			// A Markdown record has a title and a status word without a key.
			for (const required of reader === "markdown" ? [] : (["title", "status"] as const)) {
				if (!open && !used.has(required)) {
					wrong(
						columnsKey,
						`\`${columnsKey}\` maps no ${word} to ${required}, which every issue needs.`,
					);
				}
			}
		}
		if (reader === "csv" && data.delimiter !== undefined && data.delimiter !== null) {
			// A tab is "\t" in double quotes; a backslash and a t, written unquoted, means it too.
			const written = data.delimiter === "\\t" ? "\t" : data.delimiter;
			if (typeof written === "string" && (FILE_DELIMITERS as readonly string[]).includes(written)) {
				delimiter = written;
			} else {
				wrong(
					"delimiter",
					`\`delimiter\` must be ",", ";", "\\t" (a tab) or "|"${typeof data.delimiter === "string" ? ` (it is ${JSON.stringify(data.delimiter)})` : ""}.`,
				);
			}
		}
		if (data.list_separator !== undefined && data.list_separator !== null) {
			if (
				typeof data.list_separator === "string" &&
				data.list_separator !== "" &&
				!/[\n\r]/.test(data.list_separator)
			) {
				listSeparator = data.list_separator;
			} else {
				wrong("list_separator", '`list_separator` must be text on one line, such as "," or ";".');
			}
		}
		if (reader === "markdown") {
			const givenSplit = data.split;
			if (givenSplit !== undefined && givenSplit !== null) {
				if (typeof givenSplit === "string" && (SPLITS as readonly string[]).includes(givenSplit)) {
					split = givenSplit as MarkdownSplit;
				} else {
					wrong(
						"split",
						`\`split\` must be file, heading or task${typeof givenSplit === "string" ? ` (it is ${JSON.stringify(givenSplit)})` : ""}.`,
					);
				}
			}
			const level = data.heading_level;
			if (level !== undefined && level !== null) {
				if (typeof level === "number" && Number.isInteger(level) && level >= 1 && level <= 6) {
					headingLevel = level;
				} else {
					wrong("heading_level", "`heading_level` must be a heading level, 1 to 6.");
				}
			}
		}
		if (reader === "json" && data.records !== undefined && data.records !== null) {
			if (typeof data.records === "string" && data.records.trim() !== "") records = data.records;
			else
				wrong(
					"records",
					"`records` must be the dotted path to the array of records, such as issues.",
				);
		}
	}
	if (diagnostics.length > 0) return { ok: false, diagnostics };
	return {
		ok: true,
		config: {
			source: reader,
			namespace,
			columns,
			delimiter,
			listSeparator,
			records,
			split,
			headingLevel,
			statuses,
			priorities,
			types,
			ids,
			people,
			labels,
			fields,
			relations,
			milestones,
			comments,
			attachments,
			workflow,
			origin,
			undecided,
		},
	};
}

function readConfigOrigin(
	value: unknown,
	wrong: (key: string, message: string) => void,
): ImportOrigin | null {
	if (value === undefined || value === null) return null;
	const record =
		typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
	const { source_revision, started_at, completed_at } = record ?? {};
	if (
		record === null ||
		typeof source_revision !== "string" ||
		!SOURCE_REVISION.test(source_revision) ||
		typeof started_at !== "string" ||
		(completed_at !== undefined && typeof completed_at !== "string")
	) {
		wrong(
			"origin",
			"`origin` is what ShipFR records of an import (source_revision, started_at, completed_at); it can't be read, so remove it only if no import was made from this file.",
		);
		return null;
	}
	return {
		source_revision,
		started_at,
		completed_at: typeof completed_at === "string" ? completed_at : null,
	};
}

/** One mapping `--init` writes: each source value, what it maps to (`"?"` when undecided), and its record count. */
export interface InitEntry {
	readonly from: string;
	/** A slug, a name, null (YAML null), or `"?"`. */
	readonly to: string | null;
	readonly records: number;
	/** A note after the count, such as `by name` or `by category`. */
	readonly note?: string;
}

/** What `--init` writes: every mapping it found in the bundle, matched or undecided. */
export interface InitContent {
	/** The header's `source.name`. */
	readonly name: string;
	readonly namespace: string;
	readonly title: string | null;
	readonly converter: string | null;
	readonly project: string;
	readonly statuses: readonly InitEntry[];
	readonly priorities: readonly InitEntry[];
	readonly types: readonly InitEntry[];
	readonly people: readonly InitEntry[];
	readonly labels: readonly { readonly name: string; readonly records: number }[];
	readonly fields: readonly InitEntry[];
	readonly relations: readonly InitEntry[];
	readonly comments: number;
	readonly attachments: number;
	/** SHIP-293.4: a CSV or JSON file's reader, its columns or paths, and how it was read. */
	readonly file?: {
		readonly reader: FileReader;
		readonly columns: readonly InitEntry[];
		readonly delimiter: string;
		readonly records: string | null;
		/** ADR 0034: how Markdown was split, and at which heading level. */
		readonly split?: MarkdownSplit;
		readonly headingLevel?: number;
	};
}

/**
 * The config file `--init` writes (ADR 0019 section 4): every key in order, each mapping with a YAML comment giving the
 * record count, then free notes. Keys and values are JSON-quoted, which YAML reads as written. No machine path, token
 * or email is written.
 */
export function initConfigText(content: InitContent): string {
	const q = (value: string): string => JSON.stringify(value);
	const file = content.file;
	const lines = [
		"---",
		"schema_version: 1",
		`source: ${file?.reader ?? "bundle"}`,
		`namespace: ${content.namespace}`,
	];
	const noun = file?.reader === "csv" ? "row" : "record";
	const block = (key: string, entries: readonly InitEntry[], always: boolean): void => {
		if (entries.length === 0) {
			if (always) lines.push(`${key}: {}`);
			return;
		}
		lines.push(`${key}:`);
		for (const entry of entries) {
			const to = entry.to === null ? "null" : q(entry.to);
			const count = `${entry.records} ${entry.records === 1 ? noun : `${noun}s`}`;
			lines.push(
				`  ${q(entry.from)}: ${to} # ${count}${entry.note === undefined ? "" : `, ${entry.note}`}`,
			);
		}
	};
	if (file !== undefined) {
		const key = file.reader === "csv" ? "columns" : file.reader === "json" ? "paths" : "keys";
		if (file.reader === "csv") {
			lines.push(
				`delimiter: ${q(file.delimiter)} # what separates the cells: ",", ";", "\\t" (a tab) or "|"`,
			);
		}
		if (file.reader === "markdown") {
			lines.push(
				`split: ${file.split ?? "file"} # file: an issue per file; heading: per heading of heading_level; task: per task item`,
				`heading_level: ${file.headingLevel ?? 2} # the level split: heading splits at, 1 to 6`,
			);
		} else {
			lines.push(
				`list_separator: "," # what separates labels and blocked_by in one ${file.reader === "csv" ? "cell" : "string"}`,
			);
		}
		if (file.records !== null)
			lines.push(`records: ${q(file.records)} # where the file holds its records`);
		const targets = FILE_TARGETS.filter(
			(t) => t !== "field" && t !== "skip" && (file.reader !== "markdown" || t !== "body"),
		);
		lines.push(
			`# ${key}: each to ${targets.join(", ")}; field (a custom field, placed by fields) or skip`,
		);
		block(key, file.columns, true);
	}
	block("statuses", content.statuses, true);
	block("priorities", content.priorities, false);
	block("types", content.types, false);
	lines.push(
		"ids: keep # keep: the source key when it fits the project; renumber: always the next number",
	);
	block("people", content.people, false);
	if (content.labels.length > 0) {
		lines.push("# labels, kept as they are unless mapped here (old: new, or old: null to drop):");
		for (const label of content.labels) {
			lines.push(
				`#   ${q(label.name)}: ${label.records} ${label.records === 1 ? "record" : "records"}`,
			);
		}
	}
	block("fields", content.fields, false);
	if (file === undefined) block("relations", content.relations, false);
	lines.push("milestones: milestone");
	if (file === undefined) {
		lines.push(
			`comments: write # ${content.comments} ${content.comments === 1 ? "comment" : "comments"}: write (as comment files on their issues) or skip`,
		);
		lines.push(
			`attachments: link # ${content.attachments} ${content.attachments === 1 ? "attachment" : "attachments"}: link (kept as links) or skip`,
		);
	}
	lines.push(
		"workflow: existing # existing: the project's workflow; generate: one written from the statuses",
	);
	lines.push("---");
	const from = [
		content.title,
		content.converter === null ? null : `written by ${content.converter}`,
	]
		.filter((part): part is string => part !== null)
		.join(", ");
	lines.push(
		`How ${content.name}${from === "" ? "" : ` (${from})`} imports into ${content.project}. Decide every value marked "?", check the rest, then run the dry run again.`,
	);
	lines.push("");
	return lines.join("\n");
}
