import {
	BUNDLE_PROBLEMS_SHOWN,
	type BundleCheck,
	type BundleProblem,
	type BundleRecord,
	type BundleRecordKind,
	type BundleSchemaNode,
	type CheckImportBundleInput,
	type DiagnosticCode,
	IMPORT_BUNDLE_SCHEMA,
	IMPORT_BUNDLE_VERSION,
	type ImportBundleHeader,
	type Outcome,
	type SchemaType,
} from "@shipfr/contracts";
import { windowsNameProblem } from "./doc-paths.ts";
import {
	checkSchema,
	isJsonObject as isObject,
	type Json,
	type JsonObject,
	resolveRef,
	type SchemaFault,
	shortJson,
	typeWords,
} from "./json-schema.ts";
import { limitExceededError } from "./limits.ts";
import { failure, success } from "./outcome.ts";
import type { BundleRead, BundleReader } from "./ports.ts";
import { newDocumentPath } from "./write-docs.ts";

/**
 * Reading and checking an import bundle (ADR 0019, "The interchange form"; SHIP-293.2). `parseBundle` reads
 * `bundle.jsonl`'s bytes line by line and checks each line against the published schema, `IMPORT_BUNDLE_SCHEMA`, by
 * reading the schema itself, so the check is exactly what `shipfr import schema` prints. It adds what one line's
 * schema can't say: the first line is the header and no other is, each `id` is used once per kind, and links name
 * records of the bundle (a warning when one doesn't). Pure: no file, no clock.
 */

/** A bundle read line by line: the header and the records that passed, and every problem. */
export interface ParsedBundle {
	/** The header, when the first line is a valid one. */
	readonly header: ImportBundleHeader | null;
	/** Every record line that passed the schema, in line order. */
	readonly records: readonly { readonly line: number; readonly record: BundleRecord }[];
	/** How many lines of each kind the bundle holds, valid or not. */
	readonly counts: Readonly<Record<BundleRecordKind, number>>;
	/** Every problem, in line order. */
	readonly problems: readonly BundleProblem[];
	/** How many lines the bundle has, blank ones included. */
	readonly lines: number;
}

type Kind = BundleRecordKind | "header";

const BOM = [0xef, 0xbb, 0xbf] as const;

/** The line's branches of the schema's `oneOf`: each record kind by its `kind` constant, and the header. */
const BRANCHES = (() => {
	const kinds = new Map<string, BundleSchemaNode>();
	let header: BundleSchemaNode | null = null;
	for (const branch of IMPORT_BUNDLE_SCHEMA.oneOf ?? []) {
		const node = resolve(branch);
		const kind = node.properties?.kind?.const;
		if (typeof kind === "string") kinds.set(kind, node);
		else header = node;
	}
	if (header === null) throw new Error("The import bundle schema has no header.");
	return { kinds, header };
})();

/** The record kinds, in the schema's order. */
export const BUNDLE_KINDS: readonly BundleRecordKind[] = [
	...BRANCHES.kinds.keys(),
] as BundleRecordKind[];

/** Reads and checks a bundle's bytes. Stops after the header when it is of a version this ShipFR doesn't read. */
export function parseBundle(bytes: Uint8Array): ParsedBundle {
	const problems: BundleProblem[] = [];
	const counts = Object.fromEntries(BUNDLE_KINDS.map((kind) => [kind, 0])) as Record<
		BundleRecordKind,
		number
	>;
	const records: { line: number; record: BundleRecord }[] = [];
	let header: ImportBundleHeader | null = null;
	let headerSeen = false;
	/** Every record with a string `id`, by kind then id: the first line that has it. */
	const ids = new Map<BundleRecordKind, Map<string, number>>(
		BUNDLE_KINDS.map((k) => [k, new Map()]),
	);
	/** Values that should name a record, checked once every line is read. */
	const links: Link[] = [];
	const decoder = new TextDecoder("utf-8", { fatal: true });

	const segments = splitLines(bytes);
	for (const [index, segment] of segments.entries()) {
		const line = index + 1;
		let raw = segment;
		if (line === 1 && startsWithBom(raw)) {
			problems.push(
				problem(line, "import.bundle_encoding", null, null, {
					message:
						"The bundle starts with a byte order mark; write UTF-8 without one (the check reads on as if it weren't there).",
				}),
			);
			raw = raw.subarray(BOM.length);
		}
		let text: string;
		try {
			text = decoder.decode(raw);
		} catch {
			problems.push(
				problem(line, "import.bundle_encoding", null, null, {
					message: `Line ${line} is not UTF-8; write the bundle as UTF-8.`,
				}),
			);
			continue;
		}
		if (text.trim() === "") continue;
		let value: unknown;
		try {
			value = JSON.parse(text);
		} catch (error) {
			problems.push(
				problem(line, "import.bundle_json", null, null, {
					message: `Line ${line} is not JSON (${error instanceof Error ? error.message : String(error)}); each line is one JSON object.`,
				}),
			);
			headerSeen = true;
			continue;
		}
		if (!isObject(value)) {
			problems.push(
				problem(line, "import.bundle_json", null, null, {
					message: `Line ${line} is ${describe(value as Json)}, not a JSON object; each line is one JSON object.`,
				}),
			);
			headerSeen = true;
			continue;
		}
		const first = !headerSeen;
		headerSeen = true;
		const hasKind = Object.hasOwn(value, "kind");
		if (!hasKind && (first || Object.hasOwn(value, "shipfr_import"))) {
			if (!first) {
				problems.push(
					problem(line, "import.bundle_header", "header", null, {
						message: `Line ${line} is a header; only the first line is the header.`,
					}),
				);
				continue;
			}
			const version = value.shipfr_import;
			if (
				typeof version === "number" &&
				Number.isInteger(version) &&
				version > IMPORT_BUNDLE_VERSION
			) {
				problems.push(
					problem(line, "import.bundle_version", "header", null, {
						key: "shipfr_import",
						message: `The bundle is shipfr_import ${version}, and this ShipFR reads shipfr_import ${IMPORT_BUNDLE_VERSION}; update ShipFR to import it. Nothing after the header was checked.`,
					}),
				);
				return finish();
			}
			const found: BundleProblem[] = [];
			check(BRANCHES.header, value, { line, kind: "header", record: null }, found);
			problems.push(...found);
			if (found.length === 0) header = value as unknown as ImportBundleHeader;
			continue;
		}
		const kind = value.kind;
		const record = typeof value.id === "string" ? value.id : null;
		if (first) {
			problems.push(
				problem(line, "import.bundle_header", null, record, {
					message: `Line ${line} must be the header, such as {"shipfr_import":1,"source":{"name":"linear"}}, before any record.`,
				}),
			);
		}
		if (!hasKind) {
			problems.push(
				problem(line, "import.bundle_key_missing", null, record, {
					key: "kind",
					message: `Line ${line} has no \`kind\`; a record's kind is one of ${BUNDLE_KINDS.join(", ")}.`,
				}),
			);
			continue;
		}
		const node = typeof kind === "string" ? BRANCHES.kinds.get(kind) : undefined;
		if (node === undefined) {
			problems.push(
				problem(line, "import.bundle_value", null, record, {
					key: "kind",
					message: `\`kind\` must be one of ${BUNDLE_KINDS.join(", ")} (it is ${shortJson(kind as Json)}).`,
				}),
			);
			continue;
		}
		const recordKind = kind as BundleRecordKind;
		counts[recordKind] += 1;
		const found: BundleProblem[] = [];
		check(node, value, { line, kind: recordKind, record }, found);
		if (record !== null) {
			const seen = ids.get(recordKind) as Map<string, number>;
			const at = seen.get(record);
			if (at === undefined) seen.set(record, line);
			else {
				found.push(
					problem(line, "import.duplicate_id", recordKind, record, {
						key: "id",
						message: `Another ${recordKind}, on line ${at}, has the id ${JSON.stringify(record)}; an id is used once per kind.`,
					}),
				);
			}
		}
		problems.push(...found);
		links.push(...linksOf(recordKind, value, line, record));
		if (found.length === 0) records.push({ line, record: value as unknown as BundleRecord });
	}
	if (!headerSeen) {
		problems.push(
			problem(1, "import.bundle_header", null, null, {
				message: `The bundle is empty; line 1 is the header, such as {"shipfr_import":1,"source":{"name":"linear"}}.`,
			}),
		);
	}

	// Links to records the bundle doesn't hold: kept by the import and reported as unresolved, so only a warning.
	const people = (ids.get("person") as Map<string, number>).size > 0;
	for (const link of links) {
		if (link.to === "person" && !people) continue;
		const known = link.to === "any" ? ["issue", "milestone", "document"] : [link.to];
		if (known.some((kind) => ids.get(kind as BundleRecordKind)?.has(link.value))) continue;
		if (link.to === "any" && (link.value.includes("/") || link.value.endsWith(".md"))) continue;
		problems.push(
			problem(link.line, "import.bundle_unresolved", link.kind, link.record, {
				severity: "warning",
				key: link.key,
				message: `\`${link.key}\` names ${JSON.stringify(link.value)}, which is no ${link.to === "any" ? "record" : link.to} of the bundle; the import keeps it and reports it as unresolved.`,
			}),
		);
	}
	return finish();

	function finish(): ParsedBundle {
		problems.sort((a, b) => a.line - b.line);
		return { header, records, counts, problems, lines: segments.length };
	}
}

/**
 * `shipfr import check <bundle>`: reads the bundle through the reader and checks it, writing nothing. A bundle with
 * any error is `import.bundle_invalid`, with the check in `details.report`. It knows no project, so of a document's
 * path it says what holds in every one (`pathProblems`); the dry run says the rest.
 */
export async function checkImportBundle(
	reader: BundleReader,
	input: Omit<CheckImportBundleInput, "scope">,
	cwd: string,
): Promise<Outcome<BundleCheck>> {
	const checked = await readCheckedBundle(reader, input.bundle, cwd, pathProblems);
	return checked.ok ? success(checked.value.check) : checked;
}

/**
 * What `doc create` refuses of a document's `path` in any project: its form, a hidden or excluded folder, a name that
 * isn't Markdown or that Windows can't hold. A folder by such a name is a warning: one already in the project may keep
 * it. A mount's key alone (`readme/`) names a mount that is one file, whose path only the project knows.
 */
function pathProblems(parsed: ParsedBundle): BundleProblem[] {
	return parsed.records.flatMap(({ line, record }): BundleProblem[] => {
		if (record.kind !== "document" || record.path === undefined) return [];
		const [, ...inside] = record.path.split("/");
		if (inside.join("/") === "") return [];
		const problem = (severity: "error" | "warning", message: string): BundleProblem => ({
			code: "import.bundle_value",
			severity,
			message,
			line,
			kind: "document",
			record: record.id,
			key: "path",
		});
		const named = newDocumentPath(record.path);
		if (!named.ok) return [problem("error", named.error.message)];
		const names = named.value.split("/").slice(1);
		const file = windowsNameProblem(names.at(-1) ?? "");
		if (file !== null) return [problem("error", `${named.value} can't be created: ${file}.`)];
		const folder = names
			.slice(0, -1)
			.map(windowsNameProblem)
			.find((why) => why !== null);
		return folder === undefined || folder === null
			? []
			: [
					problem(
						"warning",
						`${named.value} is imported only into a project that has its folder already: ${folder}.`,
					),
				];
	});
}

/** A bundle read and checked: the file as read, its parsed lines, and the check `import check` reports. */
export interface CheckedBundle {
	readonly read: Extract<BundleRead, { kind: "read" }>;
	readonly parsed: ParsedBundle;
	readonly check: BundleCheck;
}

/**
 * Reads the bundle `given` names (relative to `cwd`) and checks it (`import check`, and the first step of every
 * `import bundle` mode): `import.source_invalid` when it can't be read, `import.bundle_invalid` with the check in
 * `details.report` when a line has an error.
 */
export async function readCheckedBundle(
	reader: BundleReader,
	given: unknown,
	cwd: string,
	/** What the caller checks beside the lines themselves. */
	more: (parsed: ParsedBundle) => readonly BundleProblem[] = () => [],
): Promise<Outcome<CheckedBundle>> {
	if (typeof given !== "string" || given.trim() === "") {
		return failure("invalid_input", "Give the bundle, such as bundle.jsonl.", {
			details: { field: "bundle" },
		});
	}
	const read = await reader.readBundle(cwd, given);
	if (read.kind !== "read") return unreadable(given, read);
	const parsed = parseBundle(read.bytes);
	const problems = [...parsed.problems, ...more(parsed)].sort((a, b) => a.line - b.line);
	const errors = problems.filter((p) => p.severity === "error").length;
	const check: BundleCheck = {
		bundle: { path: read.path, revision: read.revision, lines: parsed.lines, files: read.files },
		source: parsed.header?.source ?? null,
		counts: BUNDLE_KINDS.map((kind) => ({ kind, records: parsed.counts[kind] })),
		problems: problems.slice(0, BUNDLE_PROBLEMS_SHOWN),
		errors,
		warnings: problems.length - errors,
		truncated: problems.length > BUNDLE_PROBLEMS_SHOWN,
		valid: errors === 0,
	};
	if (errors === 0) return success({ read, parsed, check });
	const lines = new Set(problems.filter((p) => p.severity === "error").map((p) => p.line));
	return failure(
		"import.bundle_invalid",
		`${read.path.slice(read.path.lastIndexOf("/") + 1)} has ${errors === 1 ? "1 problem" : `${errors} problems`} on ${lines.size === 1 ? "1 line" : `${lines.size} lines`}; it can't be imported until ${errors === 1 ? "it is" : "they are"} fixed.`,
		{
			hint: "Fix each line listed (`shipfr import schema` prints the schema every line must match), then check it again.",
			details: { report: check },
		},
	);
}

/** Why the bundle can't be read at all (`import.source_invalid`). */
function unreadable(given: string, read: Exclude<BundleRead, { kind: "read" }>): Outcome<never> {
	switch (read.kind) {
		case "missing":
			return failure(
				"import.source_invalid",
				`${given} can't be read: there is no file or folder there.`,
				{
					hint: "Give the bundle file (bundle.jsonl), or the folder holding it.",
					details: { path: given, reason: "missing" },
				},
			);
		case "no_bundle":
			return failure("import.source_invalid", `${given} is a folder with no bundle.jsonl in it.`, {
				hint: "Give the bundle file itself, or the folder holding bundle.jsonl.",
				details: { path: read.folder, reason: "no_bundle" },
			});
		case "too_large":
			return {
				ok: false,
				error: {
					...limitExceededError("import_bytes", read.max, read.size, given, read.path),
					hint: "Split the source into smaller bundles, such as one per team or project, or raise the limit with shipfr settings set limits.import_bytes <size>.",
				},
			};
		default:
			return failure("import.source_invalid", `${given} can't be read: ${read.message}.`, {
				details: { path: given, reason: "unreadable" },
			});
	}
}

/** Where a problem is: the line, and what of it could be read. */
interface At {
	readonly line: number;
	readonly kind: Kind | null;
	readonly record: string | null;
}

/**
 * Checks a line against its branch of the schema (core's shared checker), adding a problem for each key that fails; a
 * failing key's insides are not checked. A definition's `description` says what its value must be.
 */
function check(node: BundleSchemaNode, value: Json, at: At, out: BundleProblem[]): void {
	const faults: SchemaFault[] = [];
	checkSchema(IMPORT_BUNDLE_SCHEMA, value, faults, node);
	for (const fault of faults) out.push(problemOf(fault, at));
}

/** A fault of the shared checker as the bundle reports it: its code, key and message. */
function problemOf(fault: SchemaFault, at: At): BundleProblem {
	switch (fault.kind) {
		case "missing":
			return problem(at.line, "import.bundle_key_missing", at.kind, at.record, {
				key: fault.key,
				message: `Missing required key \`${fault.key}\`.`,
			});
		case "unknown": {
			const inFields = fault.path === "" && Object.hasOwn(fault.parent.properties ?? {}, "fields");
			return problem(at.line, "import.bundle_key_unknown", at.kind, at.record, {
				key: fault.key,
				message: `Unknown key \`${fault.key}\`${inFields ? "; a field the schema doesn't name goes in `fields`" : ""}.`,
			});
		}
		default: {
			const shown = fault.path === "" ? "The line" : `\`${fault.path}\``;
			return problem(at.line, "import.bundle_value", at.kind, at.record, {
				...(fault.path === "" ? {} : { key: fault.path }),
				message: `${shown} must be ${fault.wanted} (it is ${shortJson(fault.value)}).`,
			});
		}
	}
}

/** A node of the bundle's schema with its `$ref` followed. */
function resolve(node: BundleSchemaNode): BundleSchemaNode {
	return resolveRef(IMPORT_BUNDLE_SCHEMA, node);
}

/** A value that should name another record: checked once the whole bundle is read. */
interface Link {
	readonly line: number;
	readonly kind: BundleRecordKind;
	readonly record: string | null;
	readonly key: string;
	readonly value: string;
	/** The kind it names; `any` for a relation's target, which may be an issue, a milestone or a document. */
	readonly to: BundleRecordKind | "any";
}

function linksOf(
	kind: BundleRecordKind,
	value: JsonObject,
	line: number,
	record: string | null,
): Link[] {
	const links: Link[] = [];
	const add = (key: string, named: Json | undefined, to: Link["to"]): void => {
		if (typeof named === "string" && named !== "")
			links.push({ line, kind, record, key, value: named, to });
	};
	switch (kind) {
		case "issue": {
			add("parent", value.parent, "issue");
			add("milestone", value.milestone, "milestone");
			add("assignee", value.assignee, "person");
			const relations = value.relations;
			if (Array.isArray(relations)) {
				relations.forEach((relation, i) => {
					if (isObject(relation)) add(`relations[${i}].target`, relation.target, "any");
				});
			}
			break;
		}
		case "comment":
			add("issue", value.issue, "issue");
			add("parent", value.parent, "comment");
			add("author", value.author, "person");
			break;
		case "attachment":
			add("issue", value.issue, "issue");
			break;
		default:
	}
	return links;
}

function problem(
	line: number,
	code: DiagnosticCode,
	kind: Kind | null,
	record: string | null,
	rest: { message: string; key?: string; severity?: "error" | "warning" },
): BundleProblem {
	return {
		code,
		severity: rest.severity ?? "error",
		message: rest.message,
		line,
		kind,
		record,
		...(rest.key === undefined ? {} : { key: rest.key }),
	};
}

/** The bytes split at each line feed, a carriage return before it dropped; no last empty line after a final one. */
function splitLines(bytes: Uint8Array): Uint8Array[] {
	const lines: Uint8Array[] = [];
	let start = 0;
	for (let i = 0; i <= bytes.length; i++) {
		if (i < bytes.length && bytes[i] !== 0x0a) continue;
		if (i === bytes.length && start === bytes.length) break;
		const end = i > start && bytes[i - 1] === 0x0d ? i - 1 : i;
		lines.push(bytes.subarray(start, end));
		start = i + 1;
	}
	return lines;
}

function startsWithBom(bytes: Uint8Array): boolean {
	return bytes[0] === BOM[0] && bytes[1] === BOM[1] && bytes[2] === BOM[2];
}

function describe(value: Json): string {
	if (value === null) return "null";
	if (Array.isArray(value)) return "an array";
	return typeWords(typeof value as SchemaType);
}
