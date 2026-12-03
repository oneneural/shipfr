import { decodeUtf8 } from "./decode.ts";
import { type EditSourceResult, editSource, type FieldValue } from "./edit-source.ts";
import { readIssueSource } from "./issue-source.ts";
import { revisionOf } from "./revision.ts";

export interface EditDocumentInput {
	/** Top-level frontmatter keys to set or clear, as `editSource` takes them. */
	readonly fields: readonly FieldValue[];
	/** The new body: the text after the frontmatter, or the whole text of a document without a readable one. */
	readonly body?: string;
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

function fail(
	error: Extract<EditSourceResult, { ok: false }>["error"],
): Extract<EditSourceResult, { ok: false }> {
	return { ok: false, error };
}
