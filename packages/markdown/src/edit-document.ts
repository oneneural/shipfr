import { decodeUtf8 } from "./decode.ts";
import { type EditSourceResult, editSource, type FieldValue } from "./edit-source.ts";
import { readIssueSource } from "./issue-source.ts";
import { revisionOf } from "./revision.ts";

export interface EditDocumentInput {
	/** Top-level frontmatter keys to set or clear, as `editSource` takes them. */
	readonly fields: readonly FieldValue[];
	/** The new body: the text after the frontmatter, or the whole text of a document without a readable one. */
	readonly body?: string;
	/**
	 * The document's whole new text, frontmatter included, without a byte order mark (SHIP-305.5). Only alone: not with
	 * `fields` or `body`.
	 */
	readonly source?: string;
	/** The revision the caller read. */
	readonly expectedRevision: string;
}

export type EditDocumentResult = EditSourceResult;

const encoder = new TextEncoder();

/**
 * Edits a document (ADR 0017) by splicing its bytes, guarded by the expected revision. A document with readable
 * frontmatter is edited as an issue file is (`editSource`): the keys are spliced, and a new body replaces the text
 * after the closing `---`, so the frontmatter stays byte for byte. A document without readable frontmatter has its
 * whole text as its body (as `parseDocument` reads it): a new body replaces that text, keeping a byte order mark and
 * written with the file's newline, while setting a key is refused, since ShipFR never adds or fixes frontmatter.
 */
export function editDocument(bytes: Uint8Array, input: EditDocumentInput): EditDocumentResult {
	const { fields, body, expectedRevision } = input;
	if (input.source !== undefined) return replaceSource(bytes, input.source, input);
	const read = readIssueSource(bytes);
	if (read.ok) {
		return editSource(bytes, {
			fields,
			...(body === undefined ? {} : { body }),
			expectedRevision,
		});
	}
	const currentRevision = revisionOf(bytes);
	if (fields.length === 0 && body === undefined) {
		return fail({ code: "invalid_input", message: "Name at least one key to set, or a body." });
	}
	if (body?.includes("\0")) {
		return fail({ code: "invalid_input", message: "The body must not contain a NUL character." });
	}
	if (currentRevision !== expectedRevision) {
		return fail({ code: "conflict.stale_revision", expectedRevision, currentRevision });
	}
	// No frontmatter, or one that can't be read: a key has nowhere to go that ShipFR may write.
	if (fields.length > 0) return fail({ code: "refused", diagnostics: read.diagnostics });
	const decoded = decodeUtf8(bytes);
	if (!decoded.ok) return fail({ code: "malformed", diagnostics: [decoded.diagnostic] });
	const bom = decoded.text.slice(0, decoded.bomLength);
	const text = decoded.text.slice(decoded.bomLength);
	const newline = text.match(/\r?\n/)?.[0] ?? "\n";
	const next = (body ?? text).replace(/\r?\n/g, newline);
	if (next === text) {
		return {
			ok: true,
			bytes,
			revision: currentRevision,
			previousRevision: currentRevision,
			change: "unchanged",
			edited: [],
			body: null,
		};
	}
	const written = encoder.encode(`${bom}${next}`);
	return {
		ok: true,
		bytes: written,
		revision: revisionOf(written),
		previousRevision: currentRevision,
		change: "edited",
		edited: [],
		body: next,
	};
}

/**
 * Replaces a document's whole text with `source`, exactly as given, guarded by the expected revision (SHIP-305.5). The
 * file's byte order mark stays. Lines the edit left alone (the common leading and trailing lines) keep their own line
 * endings; new and changed lines take the file's first newline (LF in a file with none), so a CRLF file stays CRLF and
 * a file with mixed endings changes only where it was edited. A lone CR is text. A source that differs from the file
 * only in its line endings is `unchanged`. Frontmatter is text here, never parsed: what was typed is what is written.
 */
function replaceSource(
	bytes: Uint8Array,
	source: string,
	{ fields, body, expectedRevision }: EditDocumentInput,
): EditDocumentResult {
	if (fields.length > 0 || body !== undefined) {
		return fail({
			code: "invalid_input",
			message: "A whole source replaces the document alone: not with keys or a body.",
		});
	}
	if (source.includes("\0")) {
		return fail({ code: "invalid_input", message: "The text must not contain a NUL character." });
	}
	const currentRevision = revisionOf(bytes);
	if (currentRevision !== expectedRevision) {
		return fail({ code: "conflict.stale_revision", expectedRevision, currentRevision });
	}
	const decoded = decodeUtf8(bytes);
	if (!decoded.ok) return fail({ code: "malformed", diagnostics: [decoded.diagnostic] });
	const bom = decoded.text.slice(0, decoded.bomLength);
	const text = decoded.text.slice(decoded.bomLength);
	const old = text.split(LINE_END);
	const oldEnds = text.match(LINE_END_ALL) ?? [];
	const next = source.split(LINE_END);
	if (old.length === next.length && old.every((line, at) => line === next[at])) {
		return {
			ok: true,
			bytes,
			revision: currentRevision,
			previousRevision: currentRevision,
			change: "unchanged",
			edited: [],
			body: null,
		};
	}
	const newline = oldEnds[0] ?? "\n";
	let head = 0;
	while (head < old.length && head < next.length && old[head] === next[head]) head += 1;
	let tail = 0;
	const room = Math.min(old.length, next.length) - head;
	while (tail < room && old[old.length - 1 - tail] === next[next.length - 1 - tail]) tail += 1;
	const shift = old.length - next.length;
	let out = "";
	for (let at = 0; at < next.length; at += 1) {
		out += next[at];
		if (at === next.length - 1) break;
		// The line's own ending when it is one the edit left alone and it had one; else the file's newline.
		const was = at < head ? at : at >= next.length - tail ? at + shift : -1;
		out += (was >= 0 ? oldEnds[was] : undefined) ?? newline;
	}
	const written = encoder.encode(`${bom}${out}`);
	return {
		ok: true,
		bytes: written,
		revision: revisionOf(written),
		previousRevision: currentRevision,
		change: "edited",
		edited: [],
		body: out,
	};
}

const LINE_END = /\r?\n/;
const LINE_END_ALL = /\r?\n/g;

function fail(
	error: Extract<EditSourceResult, { ok: false }>["error"],
): Extract<EditSourceResult, { ok: false }> {
	return { ok: false, error };
}
