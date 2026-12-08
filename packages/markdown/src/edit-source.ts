import { isDeepStrictEqual } from "node:util";
import { isAlias, isMap, isScalar, isSeq, Scalar } from "yaml";
import type { BodyLineEdit } from "./body-lines.ts";
import { isMalformed, type SourceDiagnostic, sourceError } from "./diagnostic.ts";
import { findPair, type IssueSource, readIssueSource } from "./issue-source.ts";
import { inPlaceOfNull, keyPlan, type Planned, refusal, type Splice } from "./plan.ts";
import { bodyOf, type PlannedBody, planBody, planBodyLines } from "./plan-body.ts";
import {
	collectionProblem,
	isCollection,
	planClearCollection,
	planCollectionAs,
	planList,
	planMapping,
} from "./plan-collection.ts";
import { planScalar } from "./plan-scalar.ts";
import {
	planWholeMapping,
	renderWholeEntries,
	renderWholeFlow,
	type WholeMapping,
} from "./plan-whole-mapping.ts";
import { revisionOf } from "./revision.ts";
import {
	renderBlockList,
	renderBlockMapping,
	renderFlowList,
	renderFlowMapping,
	renderNumber,
	renderScalar,
} from "./scalar.ts";

/**
 * A list item to write: a string, or a flat mapping of strings (ADR 0013's cross-project `blocked_by` entry,
 * `{ project_uid, issue_uid }`).
 */
export type ListItem = string | Readonly<Record<string, string>>;

/**
 * A value to write: a string, a number, a boolean, a list (at least one item) of strings and flat mappings, or a
 * mapping of scalars.
 */
export type FieldData =
	| string
	| number
	| boolean
	| readonly ListItem[]
	| Readonly<Record<string, string | number>>;

/** One top-level key to set, or to clear with `null`. */
export interface FieldValue {
	readonly key: string;
	/**
	 * The new value. Strings are non-empty single lines without control characters or surrounding spaces; numbers are
	 * finite; booleans are written plain (`true`, `false`); null clears.
	 */
	readonly value: FieldData | WholeMapping | null;
	/**
	 * Write a string double-quoted when the key is inserted or its old value reads as null, as ShipFR does for
	 * dates. An existing string keeps its style either way.
	 */
	readonly quote?: boolean;
	/**
	 * Let a single value replace a list or mapping the key holds (its entries' lines go, the key's line stays), as
	 * `workflow use` does for a `workflow` written as a list or mapping (SHIP-272). Off by default: an issue field
	 * that holds a list where one value belongs is refused (`refused.value_not_scalar`). The refusals of a list or
	 * mapping still apply (a comment inside, an anchor, a tag, a nested value).
	 */
	readonly replaceCollection?: boolean;
	/**
	 * Let a mapping replace a single value the key holds, on its line, as `issue duplicate` does when `duplicate_of`
	 * changes from a UID to another project's issue (ADR 0031). Off by default: a mapping goes only in place of a
	 * value that reads as null.
	 */
	readonly replaceScalar?: boolean;
	/**
	 * Write a list or mapping the key gets when it is inserted one entry per line (block style), as a release's
	 * `source` and `shipped` are written (ADR 0031). Off by default: an inserted list of strings or mapping is written
	 * on one line (flow style). It changes nothing for a key the file already has.
	 */
	readonly block?: boolean;
	/**
	 * Replace the key's mapping whole with this one (a saved view's `query`, ADR 0031), whose values may also be booleans
	 * and lists of strings: a block mapping's entry lines become the new entries at their indent, lists on one line; a
	 * flow mapping is replaced where it stands; a missing key gets a block mapping, and one that reads as null a flow
	 * mapping on its line. Refused when the old mapping holds a comment, an anchor, a tag, an alias or anything deeper
	 * than a list of single values. Only with a mapping value or null.
	 */
	readonly whole?: boolean;
}

export interface EditSourceInput {
	/** Distinct top-level keys, in the order missing ones are inserted. May be empty when `body` is given. */
	readonly fields: readonly FieldValue[];
	/** The new body: everything after the closing `---` line. Left alone when omitted. Not with `lines`. */
	readonly body?: string;
	/**
	 * Line edits in the body (ADR 0012): a range inside one line replaced, or whole lines inserted, every other byte of
	 * the body kept, its line breaks included. At least one when given. Not with `body`.
	 */
	readonly lines?: readonly BodyLineEdit[];
	/** The revision the caller read. The edit applies only if the file still has exactly this content. */
	readonly expectedRevision: string;
}

/** The file changed since the caller read it. Nothing was edited. */
export interface StaleRevisionConflict {
	readonly code: "conflict.stale_revision";
	readonly expectedRevision: string;
	readonly currentRevision: string;
}

export type EditSourceError =
	| StaleRevisionConflict
	| { readonly code: "malformed"; readonly diagnostics: readonly SourceDiagnostic[] }
	| { readonly code: "refused"; readonly diagnostics: readonly SourceDiagnostic[] }
	| { readonly code: "invalid_input"; readonly message: string };

/**
 * How one key was edited: its value's bytes replaced in place, one line inserted before the closing `---`, or (a list
 * whose last item went, with `removeKeyWhenEmpty`) the key's lines removed.
 */
export interface EditedKey {
	readonly key: string;
	readonly how: "replaced" | "inserted" | "removed";
}

export type EditSourceResult =
	| {
			readonly ok: true;
			/** The new file content: the original bytes with only the edited values and body replaced or lines inserted. */
			readonly bytes: Uint8Array;
			readonly revision: string;
			readonly previousRevision: string;
			/** `unchanged` when every key and the body already had their values: the bytes are the original ones. */
			readonly change: "edited" | "unchanged";
			/** The keys whose bytes changed, in the order given. */
			readonly edited: readonly EditedKey[];
			/** The body as written, when the edit replaced it; null when the body was not changed. */
			readonly body: string | null;
	  }
	| { readonly ok: false; readonly error: EditSourceError };

const encoder = new TextEncoder();
// Control characters and the Unicode line and paragraph separators.
const UNSAFE_VALUE = /[\p{Cc}\u2028\u2029]/u;
// A key ShipFR may insert as `key: value` without quoting the key.
export const SIMPLE_KEY = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/**
 * Sets or clears top-level frontmatter keys and replaces the body by splicing only their bytes (or inserting one
 * `key: value` line per missing key before the closing `---`), guarded by the expected revision. Pure: returns new
 * bytes and never writes. Every byte outside the splices is the original byte. Everything is edited or nothing is.
 */
export function editSource(bytes: Uint8Array, input: EditSourceInput): EditSourceResult {
	const { fields, body, lines, expectedRevision } = input;
	const invalid = checkInput(fields, body, lines);
	if (invalid !== null) return fail({ code: "invalid_input", message: invalid });

	const currentRevision = revisionOf(bytes);
	if (currentRevision !== expectedRevision) {
		return fail({ code: "conflict.stale_revision", expectedRevision, currentRevision });
	}

	const read = readIssueSource(bytes);
	if (!read.ok) return fail(diagnosticsError(read.diagnostics));
	const { source } = read;

	if (source.root?.flow === true && fields.length > 0) {
		const diagnostic = refusal(
			source.text,
			source.block.start + (source.root.range?.[0] ?? 0),
			"refused.flow_mapping",
			"The frontmatter is a flow mapping ({...}); ShipFR edits only block mappings.",
		);
		return fail({ code: "refused", diagnostics: [diagnostic] });
	}

	const splices: Splice[] = [];
	const inserted: string[] = [];
	const edited: EditedKey[] = [];
	for (const field of fields) {
		const planned = plan(source, field);
		switch (planned.kind) {
			case "refuse":
				return fail({ code: "refused", diagnostics: [planned.diagnostic] });
			case "unchanged":
				break;
			case "replace":
				splices.push(...planned.splices);
				edited.push({ key: field.key, how: "replaced" });
				break;
			case "insert":
				inserted.push(planned.line);
				edited.push({ key: field.key, how: "inserted" });
				break;
		}
	}
	let plannedBody: PlannedBody | null = null;
	if (body !== undefined) plannedBody = planBody(source, body);
	if (lines !== undefined) {
		const planned = planBodyLines(source, lines);
		if (!planned.ok) return fail({ code: "invalid_input", message: planned.message });
		plannedBody = planned.planned;
	}
	const newBody = plannedBody?.kind === "replace" ? plannedBody.body : null;
	if (plannedBody?.kind === "replace") splices.push(plannedBody.splice);

	if (edited.length === 0 && newBody === null) {
		return {
			ok: true,
			bytes,
			revision: currentRevision,
			previousRevision: currentRevision,
			change: "unchanged",
			edited,
			body: null,
		};
	}

	const { block } = source;
	if (inserted.length > 0) {
		// An inserted key may span lines (a block list): each line ends with the file's newline.
		const insert = inserted
			.map((line) => `${line.split("\n").join(block.newlineBeforeEnd)}${block.newlineBeforeEnd}`)
			.join("");
		splices.push({ start: block.end, end: block.end, insert });
	}
	const next = spliceBytes(bytes, source.text, splices);
	const unsafe = verify(source, next, fields, edited, newBody);
	if (unsafe !== null) return fail({ code: "refused", diagnostics: [unsafe] });

	return {
		ok: true,
		bytes: next,
		revision: revisionOf(next),
		previousRevision: currentRevision,
		change: "edited",
		edited,
		body: newBody,
	};
}

function checkInput(
	fields: readonly FieldValue[],
	body: string | undefined,
	lines: readonly BodyLineEdit[] | undefined,
): string | null {
	if (fields.length === 0 && body === undefined && lines === undefined) {
		return "Name at least one key to set, or a body.";
	}
	if (body !== undefined && lines !== undefined) return "Give a body or line edits, not both.";
	if (lines?.length === 0) return "Give at least one line edit.";
	if (body?.includes("\0")) return "The body must not contain a NUL character.";
	const texts = (lines ?? []).flatMap((edit) =>
		edit.kind === "splice" ? [edit.text] : edit.lines,
	);
	if (texts.some((text) => text.includes("\0")))
		return "A line edit must not contain a NUL character.";
	const seen = new Set<string>();
	for (const { key, value, whole } of fields) {
		if (!SIMPLE_KEY.test(key)) return `"${key}" is not a key ShipFR edits.`;
		if (seen.has(key)) return `The key "${key}" is given more than once.`;
		seen.add(key);
		const problem = whole === true ? checkWhole(value) : checkValue(value as FieldData | null);
		if (problem !== null) return `The value of "${key}" ${problem}.`;
	}
	return null;
}

function checkValue(value: FieldData | null): string | null {
	if (value === null) return null;
	if (typeof value === "string") {
		return isSafeString(value)
			? null
			: "must be a non-empty single line without control characters or surrounding spaces";
	}
	if (typeof value === "number") return Number.isFinite(value) ? null : "must be a finite number";
	if (typeof value === "boolean") return null;
	if (isList(value)) {
		if (value.length === 0) return "must list at least one item (null clears it)";
		return value.every((item) =>
			typeof item === "string" ? isSafeString(item) : isFlatMapping(item),
		)
			? null
			: "must list non-empty single lines without control characters or surrounding spaces, or mappings of them";
	}
	const entries = Object.entries(value);
	if (entries.length === 0) return "must have at least one entry (null clears it)";
	for (const [name, entry] of entries) {
		if (!SIMPLE_KEY.test(name)) return `has a key "${name}" ShipFR doesn't write`;
		if (typeof entry === "number" ? !Number.isFinite(entry) : !isSafeString(entry)) {
			return `has an entry "${name}" that is not a finite number or a single line`;
		}
	}
	return null;
}

/**
 * Why one entry of a mapping written whole can't be written (a key that isn't plain, or a value that isn't a single
 * line, a finite number, a boolean or a non-empty list of single lines), or null when it can.
 */
export function wholeEntryProblem(name: string, entry: unknown): string | null {
	if (!SIMPLE_KEY.test(name)) return `has a key "${name}" ShipFR doesn't write`;
	const fine =
		typeof entry === "boolean" ||
		(typeof entry === "number" && Number.isFinite(entry)) ||
		(typeof entry === "string" && isSafeString(entry)) ||
		(Array.isArray(entry) &&
			entry.length > 0 &&
			entry.every((item) => typeof item === "string" && isSafeString(item)));
	return fine
		? null
		: `has an entry "${name}" that is not a single line, number, boolean or list of lines`;
}

/** A mapping to write whole: at least one entry, each a plain key and a single line, number, boolean or list of lines. */
function checkWhole(value: FieldData | WholeMapping | null): string | null {
	if (value === null) return null;
	if (typeof value !== "object" || Array.isArray(value))
		return "must be a mapping (null clears it)";
	const entries = Object.entries(value);
	if (entries.length === 0) return "must have at least one entry (null clears it)";
	for (const [name, entry] of entries) {
		const problem = wholeEntryProblem(name, entry);
		if (problem !== null) return problem;
	}
	return null;
}

export function isSafeString(value: string): boolean {
	return value !== "" && value === value.trim() && !UNSAFE_VALUE.test(value);
}

function isList(value: FieldData): value is readonly ListItem[] {
	return Array.isArray(value);
}

/** A list item that is a mapping: at least one entry, each a simple key and a safe single-line string. */
function isFlatMapping(item: unknown): boolean {
	if (typeof item !== "object" || item === null || Array.isArray(item)) return false;
	const entries = Object.entries(item);
	return (
		entries.length > 0 &&
		entries.every(
			([name, entry]) => SIMPLE_KEY.test(name) && typeof entry === "string" && isSafeString(entry),
		)
	);
}

function plan(source: IssueSource, field: FieldValue): Planned {
	const { key } = field;
	const quote = field.quote === true;
	const pair = findPair(source.root, key);
	if (field.whole === true) return planWhole(source, key, pair, field.value as WholeMapping | null);
	// Only a whole mapping holds booleans or lists inside a mapping, and it has been planned.
	const next = field.value as FieldData | null;
	if (pair === undefined) {
		// Omitted means no value (ADR 0001), so clearing a missing key changes nothing and adds no line.
		if (next === null) return { kind: "unchanged" };
		// A list holding a mapping starts as a block list (ADR 0013): the mapping's keys one per line.
		// So does any list or mapping asked for in block style (ADR 0031). An empty one is refused before this.
		if (isList(next) && (field.block === true || next.some((item) => typeof item !== "string"))) {
			return { kind: "insert", line: [`${key}:`, ...renderBlockList(next)].join("\n") };
		}
		if (field.block === true && typeof next === "object" && !isList(next)) {
			return { kind: "insert", line: [`${key}:`, ...renderBlockMapping(next)].join("\n") };
		}
		return { kind: "insert", line: `${key}: ${renderNew(next, quote)}` };
	}

	const keyed = keyPlan(source, key, pair);
	const value = pair.value;
	if (isAlias(value)) {
		return keyed.refuse(
			"refused.value_alias",
			`\`${key}\` is an alias (*name); changing it would change what it points to.`,
		);
	}
	if (isCollection(value)) {
		if (next !== null && typeof next !== "object" && field.replaceCollection === true) {
			const problem = collectionProblem(keyed, value);
			if (problem !== null) return problem;
			return planCollectionAs(keyed, value, renderNew(next, quote));
		}
		if (next !== null && typeof next !== "object") {
			return keyed.refuse(
				"refused.value_not_scalar",
				`\`${key}\` is not a single value (it is a list or a mapping).`,
			);
		}
		const problem = collectionProblem(keyed, value);
		if (problem !== null) return problem;
		if (next === null) return planClearCollection(keyed, value);
		if (isList(next) && isSeq(value)) return planList(keyed, value, next);
		if (!isList(next) && isMap(value)) return planMapping(keyed, value, next);
		return keyed.refuse(
			"refused.value_shape",
			`\`${key}\` is a ${isSeq(value) ? "list" : "mapping"}, not the ${isList(next) ? "list" : "mapping"} asked for.`,
		);
	}
	if (!isScalar(value) || value.range === undefined || value.range === null) {
		return keyed.refuse(
			"refused.value_not_scalar",
			`\`${key}\` is not a single value (it is a list, a mapping or missing).`,
		);
	}
	if (next === null || typeof next !== "object") {
		return planScalar(keyed, value, next, quote, `\`${key}\``);
	}
	// A list or mapping where the file has a scalar: only in place of a value that reads as null, unless asked.
	if (value.value !== null && (field.replaceScalar !== true || isList(next))) {
		return keyed.refuse(
			"refused.value_shape",
			`\`${key}\` holds a single value, not the ${isList(next) ? "list" : "mapping"} asked for.`,
		);
	}
	const [start, end] = value.range;
	return {
		kind: "replace",
		splices: [inPlaceOfNull(source.text, keyed.at(start), keyed.at(end), renderNew(next, quote))],
	};
}

/** `plan` for a mapping replaced whole (`FieldValue.whole`). */
function planWhole(
	source: IssueSource,
	key: string,
	pair: ReturnType<typeof findPair>,
	next: WholeMapping | null,
): Planned {
	if (pair === undefined) {
		// Omitted means no value (ADR 0001): a clear adds no line.
		if (next === null) return { kind: "unchanged" };
		return {
			kind: "insert",
			line: [`${key}:`, ...renderWholeEntries(next).map((line) => `  ${line}`)].join("\n"),
		};
	}
	const keyed = keyPlan(source, key, pair);
	const value = pair.value;
	if (isAlias(value)) {
		return keyed.refuse(
			"refused.value_alias",
			`\`${key}\` is an alias (*name); changing it would change what it points to.`,
		);
	}
	if (isMap(value)) return planWholeMapping(keyed, value, next);
	if (next === null) {
		// A clear of a single value, as any clear; `key:` with nothing after it already reads as null.
		if (isScalar(value) && value.range !== undefined && value.range !== null) {
			return planScalar(keyed, value, null, false, `\`${key}\``);
		}
		if (value === null) return { kind: "unchanged" };
		return keyed.refuse("refused.value_shape", `\`${key}\` is not a mapping.`);
	}
	if (
		isScalar(value) &&
		value.value === null &&
		value.range !== undefined &&
		value.range !== null
	) {
		const [start, end] = value.range;
		return {
			kind: "replace",
			splices: [inPlaceOfNull(source.text, keyed.at(start), keyed.at(end), renderWholeFlow(next))],
		};
	}
	if (value === null) {
		// `key:` with nothing after it: yaml gives no node to place the value at.
		return keyed.refuse("refused.value_shape", `\`${key}\` has no value ShipFR can locate.`);
	}
	return keyed.refuse("refused.value_shape", `\`${key}\` is not a mapping.`);
}

/** A value for a key that has none yet, on one line: lists and mappings in flow form. */
function renderNew(value: FieldData, quote: boolean): string {
	if (typeof value === "string")
		return renderScalar(value, quote ? Scalar.QUOTE_DOUBLE : Scalar.PLAIN);
	if (typeof value === "number") return renderNumber(value);
	if (typeof value === "boolean") return String(value);
	return isList(value) ? renderFlowList(value) : renderFlowMapping(value);
}

/**
 * Copies the original bytes between the splices untouched; only the inserted text is encoded. The splices are
 * ranges of distinct keys and the body, so they never overlap.
 */
export function spliceBytes(
	bytes: Uint8Array,
	text: string,
	splices: readonly Splice[],
): Uint8Array {
	const ordered = [...splices].sort((a, b) => a.start - b.start || a.end - b.end);
	const parts: Uint8Array[] = [];
	let from = 0;
	for (const splice of ordered) {
		const start = encoder.encode(text.slice(0, splice.start)).length;
		const end = encoder.encode(text.slice(0, splice.end)).length;
		parts.push(bytes.subarray(from, start), encoder.encode(splice.insert));
		from = end;
	}
	parts.push(bytes.subarray(from));
	const next = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		next.set(part, offset);
		offset += part.length;
	}
	return next;
}

/**
 * Re-reads the edited file: it must parse, hold each new value and body, and keep every other key's data and, when
 * the body was not asked for, the body equal.
 */
function verify(
	source: IssueSource,
	next: Uint8Array,
	fields: readonly FieldValue[],
	edited: readonly EditedKey[],
	newBody: string | null,
): SourceDiagnostic | null {
	const reread = readIssueSource(next);
	const keys = new Set(edited.map(({ key }) => key));
	const ok =
		reread.ok &&
		fields.every(
			({ key, value }) => !keys.has(key) || isDeepStrictEqual(reread.source.data[key], value),
		) &&
		isDeepStrictEqual(without(reread.source.data, keys), without(source.data, keys)) &&
		bodyOf(reread.source) === (newBody ?? bodyOf(source));
	if (ok) return null;
	const message =
		"The edited file would not read back with only the asked values changed, so it was not edited.";
	return sourceError("refused.unsafe_edit", message, 1);
}

function without(
	data: Readonly<Record<string, unknown>>,
	keys: ReadonlySet<string>,
): Record<string, unknown> {
	return Object.fromEntries(Object.entries(data).filter(([key]) => !keys.has(key)));
}

export function diagnosticsError(diagnostics: readonly SourceDiagnostic[]): EditSourceError {
	return diagnostics.some(isMalformed)
		? { code: "malformed", diagnostics }
		: { code: "refused", diagnostics };
}

function fail(error: EditSourceError): EditSourceResult {
	return { ok: false, error };
}
