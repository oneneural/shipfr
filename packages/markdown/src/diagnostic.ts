/** Why a file can't be read as an issue: the file itself is broken. */
export type MalformedCode =
	| "malformed.binary"
	| "malformed.encoding"
	| "malformed.unterminated_frontmatter"
	| "malformed.yaml"
	| "malformed.duplicate_key"
	| "malformed.not_a_mapping";

/** Why ShipFR won't edit a well-formed file: the edit can't be made without touching other bytes. */
export type RefusedCode =
	| "refused.no_frontmatter"
	| "refused.flow_mapping"
	| "refused.status_alias"
	| "refused.status_anchor"
	| "refused.status_tag"
	| "refused.status_not_scalar"
	| "refused.status_multiline"
	| "refused.unsafe_edit";

export type DiagnosticCode = MalformedCode | RefusedCode;

/** A problem with a file, located by its 1-based line (and column when known). */
export interface Diagnostic {
	readonly code: DiagnosticCode;
	readonly message: string;
	readonly line: number;
	readonly column?: number;
}

export function isMalformed(diagnostic: Diagnostic): boolean {
	return diagnostic.code.startsWith("malformed.");
}
