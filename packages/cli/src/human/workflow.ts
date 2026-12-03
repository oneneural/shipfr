import type { WorkflowState, WorkflowUse, WorkflowView } from "@shipfr/contracts";
import {
	columns,
	count,
	diagnosticLines,
	type HumanContext,
	indent,
	labelled,
	optional,
	projectLine,
	shortRevision,
	shown,
	statusLabel,
} from "./format.ts";

// Human output of the workflow commands.

/** `workflow show`: where the workflow comes from, its states in workflow order, and why it is invalid. */
export function workflowShow(view: WorkflowView, ctx: HumanContext): string {
	const { style } = ctx;
	const source =
		view.source === "preset"
			? `the ${view.workflow ?? "simple"} preset${view.workflow === null ? " (no workflow in .shipfr/project.md)" : ""}`
			: view.file !== null
				? `${view.file}${view.revision === null ? "" : `  ${shortRevision(view.revision)}`}`
				: JSON.stringify(view.workflow);
	const lines = [style.bold(projectLine(view.project, ctx)), ""];
	if (view.valid) {
		lines.push(
			style.bold(`Workflow  ${view.name ?? ""}`),
			...labelled([["From", source], ...optional("About", view.description)], style),
			"",
			...workflowStates(view.states, ctx),
		);
		if (view.definition_of_done.length > 0) {
			lines.push(
				"",
				style.bold("Definition of Done"),
				...view.definition_of_done.map((item) => `  - ${item}`),
			);
		}
	} else {
		lines.push(
			style.error("The workflow is invalid: ShipFR writes no issue until it is fixed."),
			...labelled([["From", source]], style),
		);
	}
	if (view.diagnostics.length > 0) {
		lines.push("", style.bold("Problems"), diagnosticLines(view.diagnostics, ctx));
	}
	const body = view.body?.trim() ?? "";
	if (body !== "") lines.push("", indent(body));
	return `${lines.join("\n")}\n`;
}

/** The states as a table: order, slug, label, category, where each may move, and what entering it needs. */
function workflowStates(states: readonly WorkflowState[], ctx: HumanContext): string[] {
	const head = ["#", "STATE", "LABEL", "CATEGORY", "NEXT", "REQUIRES"];
	const rows = states.map((state) => [
		String(state.order),
		state.slug,
		state.label,
		state.category,
		state.next === "any" ? "any" : state.next.length === 0 ? "(none)" : state.next.join(", "),
		state.requires.length === 0 ? "-" : state.requires.join(", "),
	]);
	return columns([head, ...rows]).map((line, index) => (index === 0 ? ctx.style.dim(line) : line));
}

/** `workflow validate`: a valid workflow, with any notes. An invalid one is an error, printed as one. */
export function workflowValidate(view: WorkflowView, ctx: HumanContext): string {
	const { style } = ctx;
	const what = view.file ?? `the ${view.workflow ?? "simple"} preset`;
	const notes =
		view.diagnostics.length === 0 ? "" : `\n${diagnosticLines(view.diagnostics, ctx)}\n`;
	return `${style.ok(`${what} is a valid workflow: ${count(view.states.length, "state")}.`)}\n${notes}`;
}

/** `workflow use`: the workflow chosen, the issues moved, and the descriptor's revision. */
export function workflowUse(result: WorkflowUse, ctx: HumanContext): string {
	const { style } = ctx;
	const now = result.workflow.workflow ?? "simple";
	const what =
		result.change === "unchanged"
			? `The project already uses ${now}; nothing written.`
			: `The project now uses ${now}${result.workflow.name === null ? "" : ` (${result.workflow.name})`}; .shipfr/project.md was written.`;
	const lines = [style.bold(projectLine(result.project, ctx)), "", style.ok(what)];
	const label = (slug: string): string => statusLabel(slug, result.workflow.states);
	if (result.moved.length > 0) {
		lines.push(
			"",
			style.bold("Moved"),
			...result.moved.map(
				(move) =>
					`  ${shown(move.id, move.file)}  ${move.from} -> ${label(move.to)}  ${style.dim(shortRevision(move.revision))}`,
			),
		);
	}
	lines.push(
		...labelled(
			[
				[
					"Revision",
					`${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
				],
			],
			style,
		),
	);
	return `${lines.join("\n")}\n`;
}
