import {
	type CrossProjectEntry,
	type MoveOverride,
	type MoveReason,
	type Outcome,
	type OverrideVia,
	type SkippedReason,
	stateLabel,
	type WorkflowDefinition,
	type WorkflowState,
} from "@shipfr/contracts";
import {
	type CompletionFiles,
	evidenceReasons,
	NO_COMPLETION_FILES,
	planApprovalReasons,
} from "./completion-gates.ts";
import { readCriteria } from "./criteria.ts";
import {
	crossShown,
	type LinkedSet,
	NO_LINKED,
	resolveCrossPrerequisite,
} from "./cross-projects.ts";
import { text } from "./edit-values.ts";
import type { IssueFile } from "./issue-view.ts";
import { failure, success } from "./outcome.ts";
import { type IssuesByUid, issuesByUid, resolvePrerequisite } from "./prerequisites.ts";

/** The issue a move is judged on: as the write would leave it, so one edit can't uncheck an item and enter Review. */
export interface MoveSubject {
	readonly blockedBy: readonly string[];
	/** Its `blocked_by` entries naming another project's issues (ADR 0013); none when absent. */
	readonly crossBlockedBy?: readonly CrossProjectEntry[];
	readonly body: string;
}

/**
 * What the rule needs besides the issue: whether the caller holds its live claim, the project's issues, and for ADR
 * 0026's gates the issue's ID and its review and evidence files (`loadCompletionFiles`; none when absent).
 */
export interface MoveContext {
	readonly holdsClaim: boolean;
	readonly files: readonly IssueFile[];
	/** The issue's readable ID, for "ATL-44 has no plan"; null or absent for a new issue. */
	readonly shown?: string | null;
	readonly completion?: CompletionFiles;
	/** The projects the issue's cross-project entries name (`loadLinked`); none read when absent. */
	readonly linked?: LinkedSet;
}

/**
 * The one rule for a move (ADR 0012, Moves and gates): every reason it is refused, none when it is allowed. First the
 * transition (the target is in the current state's `next`, or `next` is `any`), then each gate of the target's
 * `requires` in the order written. `from` null is a new issue: only the gates run. Moving to the current state is not a
 * move; callers don't ask.
 */
export function moveReasons(
	workflow: WorkflowDefinition,
	from: string | null,
	to: string,
	subject: MoveSubject,
	context: MoveContext,
): MoveReason[] {
	const { states } = workflow;
	const label = (slug: string): string => stateLabel(states, slug);
	const reasons: MoveReason[] = [];
	const source = from === null ? undefined : states.find((state) => state.slug === from);
	if (from !== null && source !== undefined && !allows(source, to)) {
		const next = source.next === "any" ? [] : source.next;
		reasons.push({
			code: "transition",
			message:
				next.length === 0
					? `An issue in ${source.label} can't move on`
					: `${source.label} can't move to ${label(to)}: from ${source.label} an issue moves to ${listed(next.map(label))}`,
			next,
		});
	}
	const target = states.find((state) => state.slug === to);
	for (const gate of target?.requires ?? []) {
		switch (gate) {
			case "claim":
				if (!context.holdsClaim) {
					reasons.push({
						code: "claim",
						message:
							from === null
								? `A new issue has no claim, and ${label(to)} needs one`
								: `Moving to ${label(to)} needs your live claim`,
					});
				}
				break;
			case "prerequisites": {
				const issues = issuesByUid(context.files);
				for (const entry of subject.blockedBy) {
					const reason = openPrerequisite(entry, issues, states);
					if (reason !== null) reasons.push(reason);
				}
				for (const entry of subject.crossBlockedBy ?? []) {
					const reason = openCrossPrerequisite(entry, context.linked ?? NO_LINKED);
					if (reason !== null) reasons.push(reason);
				}
				break;
			}
			case "acceptance_criteria":
			case "definition_of_done": {
				for (const item of readCriteria(subject.body).items) {
					if (item.section !== gate || item.removed || item.checked) continue;
					// An item without an ID counts by its checked state (ADR 0012); it is named by its text.
					const { id } = item;
					reasons.push({
						code: gate,
						message: `${id ?? JSON.stringify(item.text)} is not checked`,
						id,
						text: item.text,
					});
				}
				break;
			}
			case "plan_approval":
				reasons.push(
					...planApprovalReasons(
						context.shown ?? null,
						subject.body,
						context.completion ?? NO_COMPLETION_FILES,
					),
				);
				break;
			case "evidence":
			case "observed_evidence":
				reasons.push(
					...evidenceReasons(gate, subject.body, context.completion ?? NO_COMPLETION_FILES),
				);
				break;
		}
	}
	return reasons;
}

/** The gates that read the issue's review and evidence files (ADR 0026). */
const COMPLETION_GATES: ReadonlySet<string> = new Set([
	"plan_approval",
	"evidence",
	"observed_evidence",
]);

/** Whether entering a state reads the issue's review and evidence files: when it requires one of ADR 0026's gates. */
export function needsCompletionFiles(workflow: WorkflowDefinition, to: string): boolean {
	const target = workflow.states.find((state) => state.slug === to);
	return target?.requires.some((gate) => COMPLETION_GATES.has(gate)) ?? false;
}

function allows(state: WorkflowState, to: string): boolean {
	return state.next === "any" || state.next.includes(to);
}

/** A `blocked_by` entry whose issue isn't done or canceled, by the one rule; an entry that names no issue is open. */
function openPrerequisite(
	entry: string,
	issues: IssuesByUid,
	states: readonly WorkflowState[],
): MoveReason | null {
	const judged = resolvePrerequisite(entry, issues, states);
	if (judged.done) return null;
	const found = judged.file;
	if (found === null) {
		return {
			code: "prerequisites",
			message: `${entry} names no issue, so it counts as open`,
			uid: entry,
			id: null,
			status: null,
			category: null,
		};
	}
	const { detail } = found;
	const shown = detail.id ?? found.name;
	return {
		code: "prerequisites",
		message:
			detail.status === null
				? `${shown} has no valid status`
				: `${shown} is ${stateLabel(states, detail.status)}`,
		uid: entry,
		id: detail.id,
		status: detail.status,
		category: judged.category,
	};
}

/**
 * An entry naming another project's issue that isn't done by ADR 0013's rule: its state in its own project's
 * workflow, or why its project can't tell ("WEB-7's project is unavailable").
 */
function openCrossPrerequisite(entry: CrossProjectEntry, linked: LinkedSet): MoveReason | null {
	const judged = resolveCrossPrerequisite(entry, linked);
	if (judged.done) return null;
	const project = judged.linked;
	const key =
		project?.kind === "read"
			? project.project.key
			: project?.kind === "unavailable"
				? project.key
				: null;
	const shown = crossShown(judged);
	const detail = judged.file?.detail ?? null;
	let message: string;
	if (judged.disclosure === "not_registered") {
		message = `${entry.issue_uid} is in a project not registered here (${entry.project_uid}), so it counts as open`;
	} else if (judged.disclosure === "unavailable") {
		message = `${shown}'s project${key === null ? "" : ` ${key}`} is unavailable, so it counts as open`;
	} else if (judged.disclosure === "unresolved") {
		message = `${entry.issue_uid} names no issue in ${key ?? entry.project_uid}, so it counts as open`;
	} else if (judged.workflowInvalid) {
		message = `${shown}'s project has an invalid workflow, so it counts as open`;
	} else {
		const states = project?.kind === "read" ? project.states : [];
		message =
			detail?.status == null
				? `${shown} has no valid status`
				: `${shown} is ${stateLabel(states, detail.status)}${judged.disclosure === "archived" ? " (archived project)" : ""}`;
	}
	return {
		code: "prerequisites",
		message,
		uid: entry.issue_uid,
		id: detail?.id ?? null,
		status: detail?.status ?? null,
		category: judged.category,
		project_uid: entry.project_uid,
		project_key: key,
		disclosure: judged.disclosure,
	};
}

/** `a`, `a or b`, `a, b or c`. */
function listed(words: readonly string[]): string {
	if (words.length <= 1) return words.join("");
	return `${words.slice(0, -1).join(", ")} or ${words.at(-1)}`;
}

/**
 * `workflow.transition_refused`: every reason, with the facts an agent needs, and nothing written. `from` null is a
 * new issue.
 */
export function refusedMove<T>(
	workflow: WorkflowDefinition,
	issue: { readonly shown: string | null; readonly file: string | null },
	from: string | null,
	to: string,
	reasons: readonly MoveReason[],
): Outcome<T> {
	const { states } = workflow;
	const label = (slug: string): string => stateLabel(states, slug);
	const why = reasons.map((reason) => reason.message).join("; ");
	const first = states[0];
	const claim = reasons.some((reason) => reason.code === "claim");
	const message =
		from === null
			? `A new issue can't start in ${label(to)}: ${why}. Nothing was written.`
			: `${issue.shown} can't move from ${label(from)} to ${label(to)}: ${why}. Nothing was written.`;
	const hint =
		from === null
			? `Create it in ${first === undefined ? "an earlier state" : `${first.label} (--status ${first.slug})`}, then move it along the workflow.`
			: `Fix each reason, then move it again${claim ? ` (claim it first with \`shipfr issue claim ${issue.shown}\`, or issue_claim over MCP)` : ""}; --check (check: true over MCP) answers without writing.`;
	return failure("workflow.transition_refused", message, {
		hint,
		details: {
			issue: issue.shown,
			file: issue.file,
			from,
			to,
			labels: { from: from === null ? null : label(from), to: label(to) },
			reasons,
		},
	});
}

/** Checks a move's `check` and `override` as given: each needs a status, and they don't go together or with a key. */
export function parseMoveOptions(input: {
	readonly status?: string;
	readonly check?: boolean;
	readonly override?: { readonly reason: string; readonly via?: OverrideVia };
	readonly idempotency_key?: string;
}): Outcome<{
	readonly check: boolean;
	readonly override: { readonly reason: string; readonly via: OverrideVia } | null;
}> {
	const { check, override } = input;
	if (check !== undefined && typeof check !== "boolean") {
		return failure("invalid_input", "check must be true or false.", {
			details: { field: "check", value: check },
		});
	}
	if (check === true || override !== undefined) {
		const what = check === true ? "check" : "override";
		if (input.status === undefined) {
			return failure(
				"invalid_input",
				`${what === "check" ? "Checking" : "Overriding"} is for a move: give the status to move to as well.`,
				{ details: { field: what } },
			);
		}
	}
	if (check === true && override !== undefined) {
		return failure(
			"invalid_input",
			"Check a move or override it, not both: an override is only for a write.",
			{ details: { field: "override" } },
		);
	}
	if (check === true && input.idempotency_key !== undefined) {
		return failure("invalid_input", "A check writes nothing, so it takes no idempotency key.", {
			details: { field: "idempotency_key" },
		});
	}
	if (override === undefined) return success({ check: check === true, override: null });
	const reason =
		typeof override === "object" && override !== null && typeof override.reason === "string"
			? text("override.reason", override.reason, "override reason")
			: failure<string>("invalid_input", "An override needs a reason: one line saying why.", {
					details: { field: "override.reason" },
				});
	if (!reason.ok) return reason;
	// How it was made, as its review records it (ADR 0026): the CLI's terminal mark, else the CLI without one.
	const via = override.via ?? "cli";
	if (via !== "terminal" && via !== "cli") {
		return failure("invalid_input", "override.via is terminal or cli.", {
			details: { field: "override.via", value: via },
		});
	}
	return success({ check: false, override: { reason: reason.value, via } });
}

/** The override as the result and the event record it: the reasons it skipped and the review that records them. */
export function overrideOf(
	reason: string | null,
	actor: string | null,
	refused: readonly SkippedReason[],
	review: string | null,
): MoveOverride | null {
	return reason === null ? null : { reason, actor, refused, review };
}

/** `dry_run` as a boolean (SHIP-300.6); not with `check`, which is a move's own check. */
export function parseDryRun(value: unknown, check = false): Outcome<boolean> {
	if (value !== undefined && typeof value !== "boolean") {
		return failure("invalid_input", "dry_run must be true or false.", {
			details: { field: "dry_run", value },
		});
	}
	if (value === true && check) {
		return failure(
			"invalid_input",
			"A dry run already makes every check, a move's included: give dry_run or check, not both.",
			{ details: { field: "dry_run" } },
		);
	}
	return success(value === true);
}
