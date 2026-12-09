import type { Outcome } from "@shipfr/contracts";
import { failure } from "./outcome.ts";

/** The records whose whole body, or whose file, a write may replace only at the revision the caller read. */
export type ReplacedRecord = "issue" | "milestone" | "epic" | "cycle" | "release" | "view";

/** Why a new whole body needs the revision read. */
export const WHOLE_BODY = "Setting the whole body replaces text you must have read";

/**
 * Refuses a write that replaces or removes text the caller must have read, sent without `expected_revision` (ADR
 * 0035, the tightened replaces): an issue's, milestone's, epic's, cycle's, release's or view's whole body, a section
 * set, regenerated release notes, or a view's removal. The same refusal on every surface, `invalid_input` with
 * `details.reason: "revision_required"` as a bulk edit's, and a hint naming the show command that gives the revision,
 * with the project the caller named, and the input key that takes it on every surface (and the CLI's flag).
 * Undefined when the revision is there.
 */
export function revisionRequired<T>(
	given: string | undefined,
	record: ReplacedRecord,
	ref: string,
	/** Why, such as "Setting the whole body replaces text you must have read". */
	why: string,
	/** The project the caller named (`scope.project`), if any, so the command reads the same record. */
	project?: string,
): Outcome<T> | undefined {
	if (given !== undefined) return undefined;
	const scoped = project === undefined ? "" : ` --project ${word(project)}`;
	return failure(
		"invalid_input",
		`${why}, so it needs the revision you read (expected_revision). Nothing was written.`,
		{
			hint: `Run \`shipfr ${record} show ${word(ref)}${scoped}\` and send its revision as expected_revision (--expected-revision in the CLI).`,
			details: { field: "expected_revision", reason: "revision_required" },
		},
	);
}

/** A value as one shell word: as it is when it is plain, else single-quoted. */
function word(value: string): string {
	return /^[\w@%+=:,./~-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}
