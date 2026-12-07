import type { ErrorCategory } from "@shipfr/contracts";

/** Exit-code groups (decision-11): scripts can branch on the group without parsing output. */
export const EXIT_CODE: Readonly<Record<ErrorCategory, number>> = {
	internal: 1,
	invalid_argument: 2,
	not_found: 3,
	ambiguous_project: 4,
	ambiguous_issue: 4,
	recovery_required: 4,
	conflict: 4,
	validation_failed: 5,
	schema_unsupported: 5,
	store_unavailable: 6,
	io_failure: 6,
};

export const EXIT_OK = 0;
/** `--wait` ran out with the request still pending (ADR 0029): the answer is `ok`, but there is no answer yet. */
export const EXIT_WAIT_TIMEOUT = 7;
/**
 * A bulk operation (ADR 0031) failed for some of its items: the answer is `ok` with every item's result, but not all
 * of them were done.
 */
export const EXIT_SOME_FAILED = 1;
export const EXIT_USAGE = EXIT_CODE.invalid_argument;
