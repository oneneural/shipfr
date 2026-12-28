import { DISPATCH_KEY, DISPATCH_KEY_MAX, type Outcome } from "@shipfr/contracts";
import type { ClaimTarget } from "./claims.ts";
import { type ExecutionFile, parseExecutionRef } from "./executions.ts";
import { failure, success } from "./outcome.ts";
import type { ExecutionRecord } from "./ports.ts";

/**
 * A start's dispatch key and `retry_of` (ADR 0030, SHIP-335.3), checked before the project lock: a key of its form,
 * an execution ID (any case, normalized). Null for each left out.
 */
export interface DispatchAsk {
	readonly dispatchKey: string | null;
	readonly retryOf: string | null;
}

export function parseDispatch(input: {
	readonly dispatch_key?: unknown;
	readonly retry_of?: unknown;
}): Outcome<DispatchAsk> {
	const key = input.dispatch_key;
	if (key !== undefined && (typeof key !== "string" || !DISPATCH_KEY.test(key))) {
		return failure(
			"invalid_input",
			`dispatch_key must be 1 to ${DISPATCH_KEY_MAX} characters of A-Z, a-z, 0-9, ".", "_", ":", "/" and "-"; got ${JSON.stringify(key)}.`,
			{ details: { field: "dispatch_key" } },
		);
	}
	const retry = input.retry_of;
	let retryOf: string | null = null;
	if (retry !== undefined) {
		const ref = typeof retry === "string" ? parseExecutionRef(retry) : null;
		if (ref?.kind !== "id") {
			return failure(
				"invalid_input",
				`retry_of must be an execution's ID, such as ATL-44-e1; got ${JSON.stringify(retry)}.`,
				{ details: { field: "retry_of" } },
			);
		}
		retryOf = ref.id;
	}
	return success({ dispatchKey: key ?? null, retryOf });
}

/**
 * Whether `retry_of` names an execution of the issue being started (ADR 0030), from the issue's files and rows read under the
 * lock; a failure names the field.
 */
export function checkRetryOf(
	retryOf: string,
	target: Pick<ClaimTarget, "uid" | "id">,
	files: readonly ExecutionFile[],
	/** The issue's attempts started here: one whose file is gone can still be retried. */
	rows: readonly ExecutionRecord[],
): Outcome<null> {
	const names = (file: ExecutionFile): boolean =>
		file.issueUid === target.uid &&
		(file.id === retryOf || file.name.toLowerCase() === `${retryOf.toLowerCase()}.md`);
	const recorded = (row: ExecutionRecord): boolean =>
		row.started !== undefined && row.issueUid === target.uid && row.id === retryOf;
	if (files.some(names) || rows.some(recorded)) return success(null);
	return failure(
		"invalid_input",
		`retry_of is ${retryOf}, which is not an execution of ${target.id ?? target.uid}: a retry names an earlier attempt at the same issue.`,
		{
			hint: `List the issue's attempts with \`shipfr execution list --issue ${target.id ?? target.uid}\`.`,
			details: { field: "retry_of", retry_of: retryOf },
		},
	);
}
