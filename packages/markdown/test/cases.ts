import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { DiagnosticCode } from "@shipfr/contracts";
import { type EditSourceResult, editSource } from "../src/index.ts";

const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));

export function fixture(name: string): Uint8Array {
	return new Uint8Array(readFileSync(`${fixtures}${name}.md`));
}

/** A status edit: `editSource` with the one key the status goldens were written for. */
export function setStatus(
	bytes: Uint8Array,
	{ status, expectedRevision }: { status: string; expectedRevision: string },
): EditSourceResult {
	return editSource(bytes, { fields: [{ key: "status", value: status }], expectedRevision });
}

export function expectedPath(name: string): string {
	return `${fixtures}${name}.expected.md`;
}

/** An editable fixture whose status value is replaced: `from` and `to` are the whole status line, without newline. */
export interface ReplaceCase {
	readonly name: string;
	readonly status: string;
	readonly from: string;
	readonly to: string;
}

/** An editable fixture without a top-level status: one line is inserted before the closing `---`. */
export interface InsertCase {
	readonly name: string;
	readonly status: string;
	readonly line: string;
}

/** A fixture that is not edited: the expected diagnostic code and line. */
export interface RejectCase {
	readonly name: string;
	readonly code: DiagnosticCode;
	readonly line: number;
}

export const replaceCases: readonly ReplaceCase[] = [
	{ name: "lf", status: "done", from: "status: ready", to: "status: done" },
	{ name: "crlf", status: "done", from: "status: ready", to: "status: done" },
	{ name: "bom", status: "done", from: "status: ready", to: "status: done" },
	{ name: "bom-crlf", status: "done", from: "status: ready", to: "status: done" },
	{ name: "unicode", status: "レビュー 👀", from: "status: ready", to: "status: レビュー 👀" },
	{ name: "no-trailing-newline", status: "done", from: "status: ready", to: "status: done" },
	{ name: "closing-at-eof", status: "done", from: "status: ready", to: "status: done" },
	{
		name: "comments",
		status: "In Progress",
		from: "status: ready # set by the founder",
		to: "status: In Progress # set by the founder",
	},
	{ name: "key-order-unknown-keys", status: "review", from: "status: ready", to: "status: review" },
	{
		name: "double-quoted",
		status: "In Progress",
		from: 'status: "ready"',
		to: 'status: "In Progress"',
	},
	{
		name: "single-quoted",
		status: "won't fix",
		from: "status: 'ready'",
		to: "status: 'won''t fix'",
	},
	{ name: "lists", status: "done", from: "status: ready", to: "status: done" },
	{ name: "multiline-strings", status: "done", from: "status: ready", to: "status: done" },
	{ name: "anchors", status: "done", from: "status: ready", to: "status: done" },
	{ name: "status-null", status: "ready", from: "status: null", to: "status: ready" },
	{ name: "status-tilde", status: "ready", from: "status: ~", to: "status: ready" },
	{ name: "status-empty", status: "ready", from: "status:", to: "status: ready" },
	{
		name: "status-empty-comment",
		status: "ready",
		from: "status:   # to be decided",
		to: "status:   ready # to be decided",
	},
	{ name: "body-rich", status: "done", from: "status: ready", to: "status: done" },
	{ name: "empty-body", status: "done", from: "status: ready", to: "status: done" },
	{ name: "mixed-newlines", status: "done", from: "status: ready", to: "status: done" },
	{ name: "needs-quoting", status: "true", from: "status: ready", to: 'status: "true"' },
	{ name: "delimiter-trailing-spaces", status: "done", from: "status: ready", to: "status: done" },
];

export const insertCases: readonly InsertCase[] = [
	{ name: "missing-status", status: "ready", line: "status: ready" },
	{ name: "missing-status-crlf", status: "ready", line: "status: ready" },
	{ name: "empty-frontmatter", status: "ready", line: "status: ready" },
	{ name: "comment-only-frontmatter", status: "ready", line: "status: ready" },
	{ name: "status-only-nested", status: "In Progress", line: "status: In Progress" },
];

export const refusedCases: readonly RejectCase[] = [
	{ name: "status-alias", code: "refused.value_alias", line: 3 },
	{ name: "status-anchor", code: "refused.value_anchor", line: 2 },
	{ name: "status-tag", code: "refused.value_tag", line: 2 },
	{ name: "status-block", code: "refused.value_multiline", line: 2 },
	{ name: "status-list", code: "refused.value_not_scalar", line: 3 },
	{ name: "status-multiline", code: "refused.value_multiline", line: 3 },
	{ name: "flow-mapping", code: "refused.flow_mapping", line: 2 },
	{ name: "no-frontmatter", code: "refused.no_frontmatter", line: 1 },
];

export const malformedCases: readonly RejectCase[] = [
	// The list opened on line 3 is reported where the parser finds it unclosed.
	{ name: "broken-yaml", code: "malformed.yaml", line: 4 },
	{ name: "unterminated", code: "malformed.unterminated_frontmatter", line: 1 },
	{ name: "unterminated-at-eof", code: "malformed.unterminated_frontmatter", line: 1 },
	{ name: "duplicate-keys", code: "malformed.duplicate_key", line: 5 },
	{ name: "binary", code: "malformed.binary", line: 6 },
	{ name: "invalid-utf8", code: "malformed.encoding", line: 4 },
	{ name: "frontmatter-list", code: "malformed.not_a_mapping", line: 2 },
	{ name: "tab-indent", code: "malformed.yaml", line: 3 },
];
