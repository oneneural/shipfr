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

/** What a relation type becomes. */
type RelationPlace = "blocked_by" | "parent" | "documents" | "extension";

/** A config file as read: every mapping, `"?"` kept as written for the dry run to refuse. */
export interface ImportConfig {
	readonly namespace: string;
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
const KEYS = [
	"schema_version",
	"source",
	"namespace",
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

/** True for a config file name `--name` may give: the namespace form. */
export function isImportName(name: string): boolean {
	return NAME.test(name) && name.length <= 64;
}

/**
 * Reads a parsed config file. Every unknown key, value of the wrong form, and value ADR 0019 names that the import
 * doesn't build yet is an `import.config_invalid` diagnostic with its key and line; nothing is defaulted silently.
 */
export function readImportConfig(source: ParsedSource, file: string): ConfigRead {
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
	for (const key of Object.keys(data)) {
		if (!(KEYS as readonly string[]).includes(key)) {
			wrong(
				key,
				`\`${key}\` is not a key of an import config file; the keys are ${KEYS.filter((k) => k !== "origin").join(", ")}.`,
			);
		}
	}
	if (data.schema_version !== 1) {
		wrong("schema_version", "`schema_version` must be 1.");
	}
	if (data.source !== "bundle") {
		wrong(
			"source",
			`\`source\` must be bundle, the reader this file is for${data.source === undefined ? "" : ` (it is ${JSON.stringify(data.source)})`}.`,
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
	if (diagnostics.length > 0) return { ok: false, diagnostics };
	return {
		ok: true,
		config: {
			namespace,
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
}

/**
 * The config file `--init` writes (ADR 0019 section 4): every key in order, each mapping with a YAML comment giving the
 * record count, then free notes. Keys and values are JSON-quoted, which YAML reads as written. No machine path, token
 * or email is written.
 */
export function initConfigText(content: InitContent): string {
	const q = (value: string): string => JSON.stringify(value);
	const lines = ["---", "schema_version: 1", "source: bundle", `namespace: ${content.namespace}`];
	const block = (key: string, entries: readonly InitEntry[], always: boolean): void => {
		if (entries.length === 0) {
			if (always) lines.push(`${key}: {}`);
			return;
		}
		lines.push(`${key}:`);
		for (const entry of entries) {
			const to = entry.to === null ? "null" : q(entry.to);
			const count = `${entry.records} ${entry.records === 1 ? "record" : "records"}`;
			lines.push(
				`  ${q(entry.from)}: ${to} # ${count}${entry.note === undefined ? "" : `, ${entry.note}`}`,
			);
		}
	};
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
	block("relations", content.relations, false);
	lines.push("milestones: milestone");
	lines.push(
		`comments: write # ${content.comments} ${content.comments === 1 ? "comment" : "comments"}: write (as comment files on their issues) or skip`,
	);
	lines.push(
		`attachments: link # ${content.attachments} ${content.attachments === 1 ? "attachment" : "attachments"}: link (kept as links) or skip`,
	);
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
