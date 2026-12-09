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
 * `details.reason: "revision_required"` as a bulk edit's, and a hint naming the show command that gives the revision.
 * Undefined when the revision is there.
 */
export function revisionRequired<T>(
	given: string | undefined,
	record: ReplacedRecord,
	ref: string,
	/** Why, such as "Setting the whole body replaces text you must have read". */
	why: string,
): Outcome<T> | undefined {
	if (given !== undefined) return undefined;
	return failure(
		"invalid_input",
		`${why}, so it needs the revision you read (expected_revision). Nothing was written.`,
		{
			hint: `Run \`shipfr ${record} show ${ref}\` and pass its revision with --expected-revision.`,
			details: { field: "expected_revision", reason: "revision_required" },
		},
	);
}
