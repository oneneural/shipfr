import {
	type IssueStatus,
	SIMPLE_WORKFLOW,
	SOFTWARE_WORKFLOW,
	type WorkflowCategory,
	type WorkflowState,
} from "@shipfr/contracts";

/**
 * The states the browser knows by slug: the simple preset's, then the software preset's (ADR 0012). A project's own
 * workflow file is shown by slug until the browser reads its workflow (SHIP-271.7).
 */
const KNOWN: readonly WorkflowState[] = [
	...SIMPLE_WORKFLOW.states,
	...SOFTWARE_WORKFLOW.states.filter(
		(state) => !SIMPLE_WORKFLOW.states.some((simple) => simple.slug === state.slug),
	),
];

/** Every known slug, in the order lists group them. */
export const KNOWN_STATUSES: readonly IssueStatus[] = KNOWN.map((state) => state.slug);

/** A status's label, or its slug when the browser doesn't know it. */
export function statusLabel(status: IssueStatus): string {
	return KNOWN.find((state) => state.slug === status)?.label ?? status;
}

/** A status's category, or null when the browser doesn't know it. */
export function statusCategory(status: IssueStatus): WorkflowCategory | null {
	return KNOWN.find((state) => state.slug === status)?.category ?? null;
}
