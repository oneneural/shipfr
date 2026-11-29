import { isDeepStrictEqual } from "node:util";
import type { RefusedCode } from "@shipfr/contracts";
import { isAlias, isScalar, Scalar } from "yaml";
import { isMalformed, type SourceDiagnostic, sourceError } from "./diagnostic.ts";
import { findStatusPair, type IssueSource, readIssueSource } from "./issue-source.ts";
import { positionAt } from "./lines.ts";
import { revisionOf } from "./revision.ts";
import { renderScalar } from "./scalar.ts";

export interface SetStatusInput {
	/** The new status: a non-empty single line without control characters or surrounding spaces. */
	readonly status: string;
	/** The revision the caller read. The edit applies only if the file still has exactly this content. */
	readonly expectedRevision: string;
}

/** The file changed since the caller read it. Nothing was edited. */
export interface StaleRevisionConflict {
	readonly code: "conflict.stale_revision";
	readonly expectedRevision: string;
	readonly currentRevision: string;
}

export type SetStatusError =
	| StaleRevisionConflict
	| { readonly code: "malformed"; readonly diagnostics: readonly SourceDiagnostic[] }
	| { readonly code: "refused"; readonly diagnostics: readonly SourceDiagnostic[] }
	| { readonly code: "invalid_input"; readonly message: string };

export type SetStatusResult =
	| {
			readonly ok: true;
			/** The new file content: the original bytes with only the status value replaced or one line inserted. */
			readonly bytes: Uint8Array;
			readonly revision: string;
			readonly previousRevision: string;
			readonly change: "replaced" | "inserted" | "unchanged";
	  }
	| { readonly ok: false; readonly error: SetStatusError };

interface Splice {
	/** Character range in the text to replace. */
	readonly start: number;
	readonly end: number;
	readonly insert: string;
	readonly change: "replaced" | "inserted";
}

const encoder = new TextEncoder();
// Control characters and the Unicode line and paragraph separators.
const UNSAFE_STATUS = /[\p{Cc}\u2028\u2029]/u;

/**
 * Sets an issue's top-level `status` by splicing only that value's bytes (or inserting one `status:` line before
 * the closing `---` when the key is missing), guarded by the expected revision. Pure: returns new bytes and never
 * writes. Every byte outside the splice is the original byte.
 */
export function setStatus(bytes: Uint8Array, input: SetStatusInput): SetStatusResult {
	const { status, expectedRevision } = input;
	if (status === "" || status !== status.trim() || UNSAFE_STATUS.test(status)) {
		const message =
			"A status must be a non-empty single line without control characters or surrounding spaces.";
		return fail({ code: "invalid_input", message });
	}

	const currentRevision = revisionOf(bytes);
	if (currentRevision !== expectedRevision) {
		return fail({ code: "conflict.stale_revision", expectedRevision, currentRevision });
	}

	const read = readIssueSource(bytes);
	if (!read.ok) return fail(diagnosticsError(read.diagnostics));
	const { source } = read;

	const planned = planSplice(source, status);
	if ("diagnostic" in planned) return fail({ code: "refused", diagnostics: [planned.diagnostic] });
	if (planned.splice === null) {
		return {
			ok: true,
			bytes,
			revision: currentRevision,
			previousRevision: currentRevision,
			change: "unchanged",
		};
	}

	const { splice } = planned;
	const next = spliceBytes(bytes, source.text, splice);
	const unsafe = verify(source, next, status);
	if (unsafe !== null) return fail({ code: "refused", diagnostics: [unsafe] });

	return {
		ok: true,
		bytes: next,
		revision: revisionOf(next),
		previousRevision: currentRevision,
		change: splice.change,
	};
}

function planSplice(
	source: IssueSource,
	status: string,
): { readonly splice: Splice | null } | { readonly diagnostic: SourceDiagnostic } {
	const { text, block, root } = source;
	const at = (offset: number): number => block.start + offset;

	if (root?.flow === true) {
		return refuse(
			text,
			at(root.range?.[0] ?? 0),
			"refused.flow_mapping",
			"The frontmatter is a flow mapping ({...}); ShipFR edits only block mappings.",
		);
	}

	const pair = findStatusPair(root);
	if (pair === undefined) {
		const insert = `status: ${renderScalar(status, Scalar.PLAIN)}${block.newlineBeforeEnd}`;
		return { splice: { start: block.end, end: block.end, insert, change: "inserted" } };
	}

	const keyStart = at(isScalar(pair.key) ? (pair.key.range?.[0] ?? 0) : 0);
	const value = pair.value;
	if (isAlias(value)) {
		return refuse(
			text,
			keyStart,
			"refused.status_alias",
			"`status` is an alias (*name); changing it would change what it points to.",
		);
	}
	if (!isScalar(value) || value.range === undefined || value.range === null) {
		return refuse(
			text,
			keyStart,
			"refused.status_not_scalar",
			"`status` is not a single value (it is a list, a mapping or missing).",
		);
	}
	if (value.anchor !== undefined) {
		return refuse(
			text,
			keyStart,
			"refused.status_anchor",
			"`status` carries an anchor (&name) that other keys may share.",
		);
	}
	if (value.tag !== undefined) {
		return refuse(text, keyStart, "refused.status_tag", "`status` carries an explicit tag (!tag).");
	}
	const [valueStart, valueEnd] = value.range;
	const original = text.slice(at(valueStart), at(valueEnd));
	if (
		value.type === Scalar.BLOCK_LITERAL ||
		value.type === Scalar.BLOCK_FOLDED ||
		/[\r\n]/.test(original)
	) {
		return refuse(
			text,
			keyStart,
			"refused.status_multiline",
			"`status` spans several lines (a block or multi-line scalar).",
		);
	}

	let rendered = renderScalar(status, value.type);
	if (original === "") {
		// `status:` with no value: write the value where yaml places it, keeping it apart from the colon and from a
		// following comment (`status:   # note` places it just before the `#`).
		const before = text[at(valueStart) - 1];
		const after = text[at(valueStart)];
		const lead = before === " " || before === "\t" ? "" : " ";
		const trail = after === "#" ? " " : "";
		rendered = `${lead}${rendered}${trail}`;
	}
	if (rendered === original) return { splice: null };
	return {
		splice: { start: at(valueStart), end: at(valueEnd), insert: rendered, change: "replaced" },
	};
}

/** Copies the original bytes before and after the splice untouched; only the inserted text is encoded. */
function spliceBytes(bytes: Uint8Array, text: string, splice: Splice): Uint8Array {
	const start = encoder.encode(text.slice(0, splice.start)).length;
	const end = encoder.encode(text.slice(0, splice.end)).length;
	const insert = encoder.encode(splice.insert);
	const next = new Uint8Array(start + insert.length + (bytes.length - end));
	next.set(bytes.subarray(0, start), 0);
	next.set(insert, start);
	next.set(bytes.subarray(end), start + insert.length);
	return next;
}

/** Re-reads the edited file: it must parse, hold the new status, and keep every other key's data equal. */
function verify(source: IssueSource, next: Uint8Array, status: string): SourceDiagnostic | null {
	const reread = readIssueSource(next);
	const before = withoutStatus(source.data);
	const ok =
		reread.ok &&
		reread.source.data.status === status &&
		isDeepStrictEqual(withoutStatus(reread.source.data), before);
	if (ok) return null;
	const message =
		"The edited file would not read back with only its status changed, so it was not edited.";
	return sourceError("refused.unsafe_edit", message, 1);
}

function withoutStatus(data: Readonly<Record<string, unknown>>): Record<string, unknown> {
	const { status: _status, ...rest } = data;
	return rest;
}

function refuse(
	text: string,
	index: number,
	code: RefusedCode,
	message: string,
): { readonly diagnostic: SourceDiagnostic } {
	return { diagnostic: sourceError(code, message, positionAt(text, index).line) };
}

function diagnosticsError(diagnostics: readonly SourceDiagnostic[]): SetStatusError {
	return diagnostics.some(isMalformed)
		? { code: "malformed", diagnostics }
		: { code: "refused", diagnostics };
}

function fail(error: SetStatusError): SetStatusResult {
	return { ok: false, error };
}
