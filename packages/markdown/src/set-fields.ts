import { isDeepStrictEqual } from "node:util";
import type { RefusedCode } from "@shipfr/contracts";
import { isAlias, isScalar, Scalar } from "yaml";
import { isMalformed, type SourceDiagnostic, sourceError } from "./diagnostic.ts";
import { findPair, type IssueSource, readIssueSource } from "./issue-source.ts";
import { positionAt } from "./lines.ts";
import { revisionOf } from "./revision.ts";
import { renderScalar } from "./scalar.ts";

/** One top-level key to set, or to clear with `null`. */
export interface FieldValue {
	readonly key: string;
	/** The new string: a non-empty single line without control characters or surrounding spaces; null clears. */
	readonly value: string | null;
	/**
	 * Write the value double-quoted when the key is inserted or its old value reads as null, as ShipFR does for
	 * dates. An existing string keeps its style either way.
	 */
	readonly quote?: boolean;
}

export interface SetFieldsInput {
	/** Distinct top-level keys, in the order missing ones are inserted. */
	readonly fields: readonly FieldValue[];
	/** The revision the caller read. The edit applies only if the file still has exactly this content. */
	readonly expectedRevision: string;
}

/** The file changed since the caller read it. Nothing was edited. */
export interface StaleRevisionConflict {
	readonly code: "conflict.stale_revision";
	readonly expectedRevision: string;
	readonly currentRevision: string;
}

export type SetFieldsError =
	| StaleRevisionConflict
	| { readonly code: "malformed"; readonly diagnostics: readonly SourceDiagnostic[] }
	| { readonly code: "refused"; readonly diagnostics: readonly SourceDiagnostic[] }
	| { readonly code: "invalid_input"; readonly message: string };

/** How one key was edited: its value replaced in place, or one line inserted before the closing `---`. */
export interface EditedKey {
	readonly key: string;
	readonly how: "replaced" | "inserted";
}

export type SetFieldsResult =
	| {
			readonly ok: true;
			/** The new file content: the original bytes with only the edited values replaced or lines inserted. */
			readonly bytes: Uint8Array;
			readonly revision: string;
			readonly previousRevision: string;
			/** `unchanged` when every key already had its value: the bytes are the original ones. */
			readonly change: "edited" | "unchanged";
			/** The keys whose bytes changed, in the order given. */
			readonly edited: readonly EditedKey[];
	  }
	| { readonly ok: false; readonly error: SetFieldsError };

interface Splice {
	/** Character range in the text to replace. */
	readonly start: number;
	readonly end: number;
	readonly insert: string;
}

type Planned =
	| { readonly kind: "unchanged" }
	| { readonly kind: "replace"; readonly splice: Splice }
	| { readonly kind: "insert"; readonly line: string }
	| { readonly kind: "refuse"; readonly diagnostic: SourceDiagnostic };

const encoder = new TextEncoder();
// Control characters and the Unicode line and paragraph separators.
const UNSAFE_VALUE = /[\p{Cc}\u2028\u2029]/u;
// A key ShipFR may insert as `key: value` without quoting the key.
const SIMPLE_KEY = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/**
 * Sets or clears top-level frontmatter keys by splicing only their values' bytes (or inserting one `key: value` line
 * per missing key before the closing `---`), guarded by the expected revision. Pure: returns new bytes and never
 * writes. Every byte outside the splices is the original byte. All keys are edited or none is.
 */
export function setFields(bytes: Uint8Array, input: SetFieldsInput): SetFieldsResult {
	const { fields, expectedRevision } = input;
	const invalid = checkInput(fields);
	if (invalid !== null) return fail({ code: "invalid_input", message: invalid });

	const currentRevision = revisionOf(bytes);
	if (currentRevision !== expectedRevision) {
		return fail({ code: "conflict.stale_revision", expectedRevision, currentRevision });
	}

	const read = readIssueSource(bytes);
	if (!read.ok) return fail(diagnosticsError(read.diagnostics));
	const { source } = read;

	if (source.root?.flow === true) {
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
				splices.push(planned.splice);
				edited.push({ key: field.key, how: "replaced" });
				break;
			case "insert":
				inserted.push(planned.line);
				edited.push({ key: field.key, how: "inserted" });
				break;
		}
	}
	if (edited.length === 0) {
		return {
			ok: true,
			bytes,
			revision: currentRevision,
			previousRevision: currentRevision,
			change: "unchanged",
			edited,
		};
	}

	const { block } = source;
	if (inserted.length > 0) {
		const insert = inserted.map((line) => `${line}${block.newlineBeforeEnd}`).join("");
		splices.push({ start: block.end, end: block.end, insert });
	}
	const next = spliceBytes(bytes, source.text, splices);
	const unsafe = verify(source, next, fields, edited);
	if (unsafe !== null) return fail({ code: "refused", diagnostics: [unsafe] });

	return {
		ok: true,
		bytes: next,
		revision: revisionOf(next),
		previousRevision: currentRevision,
		change: "edited",
		edited,
	};
}

function checkInput(fields: readonly FieldValue[]): string | null {
	if (fields.length === 0) return "Name at least one key to set.";
	const seen = new Set<string>();
	for (const { key, value } of fields) {
		if (!SIMPLE_KEY.test(key)) return `"${key}" is not a key ShipFR edits.`;
		if (seen.has(key)) return `The key "${key}" is given more than once.`;
		seen.add(key);
		if (value !== null && (value === "" || value !== value.trim() || UNSAFE_VALUE.test(value))) {
			return `The value of "${key}" must be a non-empty single line without control characters or surrounding spaces.`;
		}
	}
	return null;
}

function plan(source: IssueSource, field: FieldValue): Planned {
	const { text, block, root } = source;
	const { key, value: next } = field;
	const at = (offset: number): number => block.start + offset;

	const pair = findPair(root, key);
	if (pair === undefined) {
		// Omitted means no value (ADR 0001), so clearing a missing key changes nothing and adds no line.
		if (next === null) return { kind: "unchanged" };
		const style = field.quote === true ? Scalar.QUOTE_DOUBLE : Scalar.PLAIN;
		return { kind: "insert", line: `${key}: ${renderScalar(next, style)}` };
	}

	const keyStart = at(isScalar(pair.key) ? (pair.key.range?.[0] ?? 0) : 0);
	const refuse = (code: RefusedCode, message: string): Planned => ({
		kind: "refuse",
		diagnostic: refusal(text, keyStart, code, message, key),
	});
	const value = pair.value;
	if (isAlias(value)) {
		return refuse(
			"refused.value_alias",
			`\`${key}\` is an alias (*name); changing it would change what it points to.`,
		);
	}
	if (!isScalar(value) || value.range === undefined || value.range === null) {
		return refuse(
			"refused.value_not_scalar",
			`\`${key}\` is not a single value (it is a list, a mapping or missing).`,
		);
	}
	if (value.anchor !== undefined) {
		return refuse(
			"refused.value_anchor",
			`\`${key}\` carries an anchor (&name) that other keys may share.`,
		);
	}
	if (value.tag !== undefined) {
		return refuse("refused.value_tag", `\`${key}\` carries an explicit tag (!tag).`);
	}
	const [valueStart, valueEnd] = value.range;
	const original = text.slice(at(valueStart), at(valueEnd));
	if (
		value.type === Scalar.BLOCK_LITERAL ||
		value.type === Scalar.BLOCK_FOLDED ||
		/[\r\n]/.test(original)
	) {
		return refuse(
			"refused.value_multiline",
			`\`${key}\` spans several lines (a block or multi-line scalar).`,
		);
	}

	// The same value, however it is written, is left alone.
	if (value.value === next) return { kind: "unchanged" };

	const wasNull = value.value === null;
	let rendered: string;
	if (next === null) {
		// Always plain: a quoted "null" would be a string.
		rendered = "null";
	} else if (wasNull) {
		rendered = renderScalar(next, field.quote === true ? Scalar.QUOTE_DOUBLE : Scalar.PLAIN);
	} else {
		rendered = renderScalar(next, value.type);
	}
	if (original === "") {
		// `key:` with no value: write the value where yaml places it, keeping it apart from the colon and from a
		// following comment (`key:   # note` places it just before the `#`).
		const before = text[at(valueStart) - 1];
		const after = text[at(valueStart)];
		const lead = before === " " || before === "\t" ? "" : " ";
		const trail = after === "#" ? " " : "";
		rendered = `${lead}${rendered}${trail}`;
	}
	if (rendered === original) return { kind: "unchanged" };
	return {
		kind: "replace",
		splice: { start: at(valueStart), end: at(valueEnd), insert: rendered },
	};
}

/**
 * Copies the original bytes between the splices untouched; only the inserted text is encoded. The splices are
 * ranges of distinct keys, so they never overlap.
 */
function spliceBytes(bytes: Uint8Array, text: string, splices: readonly Splice[]): Uint8Array {
	const ordered = [...splices].sort((a, b) => a.start - b.start);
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

/** Re-reads the edited file: it must parse, hold each new value, and keep every other key's data equal. */
function verify(
	source: IssueSource,
	next: Uint8Array,
	fields: readonly FieldValue[],
	edited: readonly EditedKey[],
): SourceDiagnostic | null {
	const reread = readIssueSource(next);
	const keys = new Set(edited.map(({ key }) => key));
	const ok =
		reread.ok &&
		fields.every(({ key, value }) => !keys.has(key) || reread.source.data[key] === value) &&
		isDeepStrictEqual(without(reread.source.data, keys), without(source.data, keys));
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

function refusal(
	text: string,
	index: number,
	code: RefusedCode,
	message: string,
	key?: string,
): SourceDiagnostic {
	return sourceError(code, message, positionAt(text, index).line, undefined, key);
}

function diagnosticsError(diagnostics: readonly SourceDiagnostic[]): SetFieldsError {
	return diagnostics.some(isMalformed)
		? { code: "malformed", diagnostics }
		: { code: "refused", diagnostics };
}

function fail(error: SetFieldsError): SetFieldsResult {
	return { ok: false, error };
}
