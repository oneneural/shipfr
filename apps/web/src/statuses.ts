import {
	type IssueStatus,
	SIMPLE_WORKFLOW,
	SOFTWARE_WORKFLOW,
	type WorkflowCategory,
	type WorkflowState,
} from "@shipfr/contracts";
import { createContext, useContext } from "react";

/**
 * The states every build knows by slug: the simple preset's, then the software preset's (ADR 0012). A status that the
 * project's own states don't have (an issue left in a state of another workflow) is still shown by these.
 */
export const PRESET_STATES: readonly WorkflowState[] = [
	...SIMPLE_WORKFLOW.states,
	...SOFTWARE_WORKFLOW.states.filter(
		(state) => !SIMPLE_WORKFLOW.states.some((simple) => simple.slug === state.slug),
	),
];

/**
 * The states a view shows statuses by: the project's own, in workflow order (`IssueList.states`, `IssueShow.states`),
 * or the presets' when it has none to give (a view across projects, or an invalid workflow, which lists no states).
 */
export function viewStates(states: readonly WorkflowState[] | undefined): readonly WorkflowState[] {
	return states === undefined || states.length === 0 ? PRESET_STATES : states;
}

function stateOf(status: IssueStatus, states: readonly WorkflowState[]): WorkflowState | undefined {
	return (
		states.find((state) => state.slug === status) ??
		PRESET_STATES.find((state) => state.slug === status)
	);
}

/** A status's label in these states (then the presets'), or its slug when neither has it. */
export function statusLabel(
	status: IssueStatus,
	states: readonly WorkflowState[] = PRESET_STATES,
): string {
	return stateOf(status, states)?.label ?? status;
}

/** A status's category in these states (then the presets'), or null when neither has it. */
export function statusCategory(
	status: IssueStatus,
	states: readonly WorkflowState[] = PRESET_STATES,
): WorkflowCategory | null {
	return stateOf(status, states)?.category ?? null;
}

/**
 * The states of the project in view, for the components that draw a status (the icon, the rail): a project's list
 * and issue provide them; anything else falls back to the presets'.
 */
export const StatesContext = createContext<readonly WorkflowState[]>(PRESET_STATES);

export function useStates(): readonly WorkflowState[] {
	return useContext(StatesContext);
}
