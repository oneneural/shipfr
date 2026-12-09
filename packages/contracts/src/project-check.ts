import type { Diagnostic } from "./diagnostic.ts";

// Checking every file of a project folder against the published format (ADR 0037): what core's `checkProjectFiles`
// gives, the conformance corpus compares, and `shipfr project check` shows.

/** The file kinds of format 1 (ADR 0037): one JSON Schema each, and the kind each checked file is reported as. */
export const PROJECT_FILE_KINDS = [
	"project",
	"issue",
	"workflow",
	"milestone",
	"epic",
	"cycle",
	"release",
	"view",
	"comment",
	"review",
	"evidence",
	"git-link",
	"request",
	"request-resolution",
	"control",
	"control-ack",
	"execution",
	"import",
	"document",
	"decision",
] as const;

export type ProjectFileKind = (typeof PROJECT_FILE_KINDS)[number];

/**
 * - `valid`: no error, but `workflow.invalid`, which is about the project and leaves its file valid.
 * - `newer`: valid, with a newer `schema_version`: read as far as format 1 reads it, and never written.
 * - `invalid`: at least one other error.
 */
export type CheckedFileState = "valid" | "newer" | "invalid";

/** One file of the project, judged as ShipFR's reads judge it. */
export interface CheckedFile {
	/** From the project root, with `/` separators: `.shipfr/issues/ATL-1-plan-a-weekend-trip.md`, `docs/sign-in.md`. */
	readonly path: string;
	readonly kind: ProjectFileKind;
	readonly state: CheckedFileState;
	/** Every diagnostic a read gives the file, errors first. */
	readonly diagnostics: readonly Diagnostic[];
}

/** Every file of a project folder the format gives a kind, sorted by path. Names a reader skips are not listed. */
export interface ProjectCheck {
	readonly files: readonly CheckedFile[];
}
