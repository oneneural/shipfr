import type { Scope } from "./api.ts";
import type { ClaimHolder } from "./claim.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { ProjectRef } from "./issue.ts";

/**
 * A state's fixed meaning (ADR 0012). Rules use only the category, so a project can rename and add states without
 * breaking them.
 */
export type WorkflowCategory = "backlog" | "unstarted" | "started" | "review" | "done" | "canceled";

export const WORKFLOW_CATEGORIES: readonly WorkflowCategory[] = [
	"backlog",
	"unstarted",
	"started",
	"review",
	"done",
	"canceled",
];

/**
 * What an issue needs to enter a state (ADR 0012, Gates): ADR 0012's four, and ADR 0026's three completion gates, a
 * verified approval of the plan as it is now and passing evidence on every acceptance criterion (only observed
 * evidence counts for `observed_evidence`). The presets use none of the three.
 */
export type WorkflowGate =
	| "claim"
	| "prerequisites"
	| "acceptance_criteria"
	| "definition_of_done"
	| "plan_approval"
	| "evidence"
	| "observed_evidence";

export const WORKFLOW_GATES: readonly WorkflowGate[] = [
	"claim",
	"prerequisites",
	"acceptance_criteria",
	"definition_of_done",
	"plan_approval",
	"evidence",
	"observed_evidence",
];

/** One state of a workflow, as a workflow file or a preset defines it. */
export interface WorkflowState {
	/** What an issue's `status` holds: `in_progress`. */
	readonly slug: string;
	/** What clients show: `In Progress`. */
	readonly label: string;
	readonly category: WorkflowCategory;
	/** Its place in the workflow, from 1: lists, boards and filters use this order. */
	readonly order: number;
	/** The states an issue may move to from here: `any`, or their slugs (empty: it can't move on). */
	readonly next: "any" | readonly string[];
	/** The gates entering this state needs, in the order written. */
	readonly requires: readonly WorkflowGate[];
}

/** The presets built into ShipFR. Their slugs and categories never change (ADR 0012). */
export type WorkflowPreset = "simple" | "software";

/** A workflow's content, from a preset or a valid file. */
export interface WorkflowDefinition {
	readonly name: string;
	readonly description: string | null;
	/** In workflow order; the first is where a new issue starts. */
	readonly states: readonly WorkflowState[];
	/** Copied into new issues (ADR 0012, Definition of Done); the presets have none. */
	readonly definition_of_done: readonly string[];
}

type StateRow = readonly [
	slug: string,
	label: string,
	category: WorkflowCategory,
	next: "any" | readonly string[],
	requires?: readonly WorkflowGate[],
];

function statesOf(rows: readonly StateRow[]): readonly WorkflowState[] {
	return rows.map(([slug, label, category, next, requires = []], index) => ({
		slug,
		label,
		category,
		order: index + 1,
		next,
		requires,
	}));
}

/** The default: v1's four states plus Canceled, any state to any state, no gates. */
export const SIMPLE_WORKFLOW: WorkflowDefinition = {
	name: "Simple",
	description:
		"To Do, In Progress, Review and Done, plus Canceled. Any state may move to any other.",
	states: statesOf([
		["todo", "To Do", "unstarted", "any"],
		["in_progress", "In Progress", "started", "any"],
		["review", "Review", "review", "any"],
		["done", "Done", "done", "any"],
		["canceled", "Canceled", "canceled", "any"],
	]),
	definition_of_done: [],
};

/** The brief's eight states (section 9.1) with the gates of answer 4-A. */
export const SOFTWARE_WORKFLOW: WorkflowDefinition = {
	name: "Software",
	description:
		"Triage, Specification, Ready, In Progress, Review, Validation and Done, plus Canceled. In Progress needs the caller's claim and done prerequisites; Review needs every criterion and Definition of Done item checked.",
	states: statesOf([
		["triage", "Triage", "backlog", ["specification", "ready", "canceled"]],
		["specification", "Specification", "backlog", ["ready", "triage", "canceled"]],
		["ready", "Ready", "unstarted", ["in_progress", "specification", "canceled"]],
		[
			"in_progress",
			"In Progress",
			"started",
			["review", "ready", "canceled"],
			["claim", "prerequisites"],
		],
		[
			"review",
			"Review",
			"review",
			["validation", "in_progress", "canceled"],
			["acceptance_criteria", "definition_of_done"],
		],
		["validation", "Validation", "review", ["done", "in_progress", "canceled"]],
		["done", "Done", "done", ["ready"]],
		["canceled", "Canceled", "canceled", ["triage"]],
	]),
	definition_of_done: [],
};

export const WORKFLOW_PRESETS: Readonly<Record<WorkflowPreset, WorkflowDefinition>> = {
	simple: SIMPLE_WORKFLOW,
	software: SOFTWARE_WORKFLOW,
};

/** A state's label in a list of states, or the slug itself when the list doesn't have it (an invalid workflow). */
export function stateLabel(states: readonly WorkflowState[], slug: string): string {
	return states.find((state) => state.slug === slug)?.label ?? slug;
}

/** A project's workflow as ShipFR reads it now. */
export interface WorkflowView {
	readonly project: ProjectRef;
	/** The descriptor's `workflow` value as written, when it is a string; null when it is omitted or null (simple). */
	readonly workflow: string | null;
	/** A preset built into ShipFR, or a file in `.shipfr/workflows/`; null when the value names neither. */
	readonly source: "preset" | "file" | null;
	/** The workflow file, relative to the project root, with `/` separators; null for a preset. */
	readonly file: string | null;
	/** The revision of the workflow file's bytes; null for a preset, or when the file can't be read. */
	readonly revision: string | null;
	/** The revision of `.shipfr/project.md`, for `workflow use --expected-revision`. */
	readonly descriptor_revision: string | null;
	/** True when issue writes may go ahead: the value names a preset, or a file without errors. */
	readonly valid: boolean;
	/** The workflow's name; null while invalid. */
	readonly name: string | null;
	readonly description: string | null;
	/** In workflow order; empty while invalid. */
	readonly states: readonly WorkflowState[];
	readonly definition_of_done: readonly string[];
	/**
	 * Why the workflow is invalid (`workflow.invalid`), and the workflow file's own problems: errors first, then warnings
	 * and notes, such as `metadata.unknown_key` for a key ShipFR doesn't define.
	 */
	readonly diagnostics: readonly Diagnostic[];
	/** The workflow file's body, for people: shown, never parsed; null for a preset. */
	readonly body: string | null;
}

export interface ShowWorkflowInput {
	readonly scope: Scope;
}

/** Checks a workflow without choosing it: by default the one the project uses. */
export interface ValidateWorkflowInput {
	readonly scope: Scope;
	/** `simple`, `software` or `<name>.md`; the project's own when omitted. */
	readonly workflow?: string;
}

/**
 * Chooses the project's workflow: writes only the descriptor's `workflow` value (ADR 0012), unless `map` moves
 * issues whose status the new workflow doesn't have.
 */
export interface UseWorkflowInput {
	readonly scope: Scope;
	/** `simple`, `software` or `<name>.md` (a file in `.shipfr/workflows/`). */
	readonly workflow: string;
	/**
	 * For each status the new workflow doesn't have, the state of the new workflow its issues move to: `{ old: new }`.
	 * Without an entry for every such status, nothing is written (`workflow.unmapped_status`).
	 */
	readonly map?: Readonly<Record<string, string>>;
	/** The descriptor's revision the caller read, in full or its first 12 digits; checked before anything is written. */
	readonly expected_revision?: string;
	/** As for `issue edit`: a repeated call with the same key and input returns the first call's result. */
	readonly idempotency_key?: string;
	/** Who switches, as a claim holder: moving a claimed issue's status needs the holder's live claim. */
	readonly holder?: ClaimHolder;
	/** Who switches when no `holder` is sent; only named in a fenced move's hint. */
	readonly actor?: string;
}

/** One issue `workflow use --map` moved to a state of the new workflow. */
export interface WorkflowMove {
	readonly uid: string | null;
	readonly id: string | null;
	readonly file: string;
	readonly from: string;
	readonly to: string;
	readonly revision: string;
}

export interface WorkflowUse {
	readonly project: ProjectRef;
	/** `unchanged` when the descriptor already named this workflow and no issue had to move: nothing was written. */
	readonly change: "switched" | "unchanged";
	/** The descriptor's value before, as `WorkflowView.workflow`. */
	readonly previous: string | null;
	/** The issues moved, by readable number. */
	readonly moved: readonly WorkflowMove[];
	/** The workflow now. */
	readonly workflow: WorkflowView;
	readonly previous_revision: string;
	/** The descriptor's revision now. */
	readonly revision: string;
}
