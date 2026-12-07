import type {
	ControlAck,
	ControlAckView,
	ControlCreate,
	ControlList,
	ControlShow,
	ControlState,
	ControlView,
} from "@shipfr/contracts";
import {
	columns,
	diagnosticLines,
	type HumanContext,
	indent,
	labelled,
	projectLine,
} from "./format.ts";

// Human output of controls and their acknowledgements (ADR 0030): cancel and retry, asked of an attempt's runner.

/** A control's state, coloured for what it means. */
function stateText(state: ControlState, ctx: HumanContext): string {
	if (state === "pending" || state === "accepted") return ctx.style.warning(state);
	if (state === "done") return ctx.style.ok("done");
	if (state === "unsupported" || state === "refused") return ctx.style.error(state);
	return ctx.style.dim(state);
}

function whoText(one: {
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
}): string {
	const who = one.actor ?? "unknown";
	const agent = one.agent === null || one.agent === who ? "" : ` / ${one.agent}`;
	return `${who}${agent}${one.via === null ? "" : ` (${one.via})`}`;
}

/** What the state means for whoever reads it next. */
function stateHint(control: ControlView): string {
	switch (control.state) {
		case "pending":
			return `Waiting for ${control.runner?.name ?? "the runner"} to acknowledge it: shipfr control ack ${control.id} --accept`;
		case "unsupported":
			return control.runner === null
				? "The attempt names no runner, so nothing acts on it. Withdraw it, or stop the agent yourself."
				: `${control.runner.name} doesn't act on ${control.kind ?? "this"}: nothing will. Withdraw it, or stop the agent yourself.`;
		case "accepted":
			return control.kind === "retry"
				? `Accepted: the runner starts the next attempt with dispatch key ${control.id}.`
				: "Accepted: the runner stops the attempt and releases it.";
		case "done":
			return control.kind === "retry"
				? `Done: ${control.retried_by ?? "the next attempt"} started from it.`
				: "Done: the attempt ended after it was asked.";
		case "refused":
			return "Refused by the runner; its reason is below.";
		case "withdrawn":
			return "Withdrawn: nothing acts on it.";
	}
}

/** `execution cancel` and `execution retry`: the control written, and who acts on it. */
export function controlCreate({ project, control }: ControlCreate, ctx: HumanContext): string {
	const { style } = ctx;
	const verb = control.kind === "retry" ? "Asked to retry" : "Asked to cancel";
	const lines = [
		`${style.bold(`${verb} ${control.execution.id ?? "?"}`)}  ${control.id}`,
		...labelled(
			[
				["Issue", control.issue.id ?? control.issue.uid ?? "?"],
				["State", stateText(control.state, ctx)],
				["Runner", control.runner === null ? "none" : control.runner.name],
				["File", control.file],
				["Project", projectLine(project, ctx)],
			],
			style,
		),
		style.dim(stateHint(control)),
	];
	return `${lines.join("\n")}\n`;
}

/** `control show`: the control in full, then its acknowledgement. */
export function controlShow({ control }: ControlShow, ctx: HumanContext): string {
	return `${controlLines(control, ctx).join("\n")}\n`;
}

/** `control ack`: the control as it stands after, with its acknowledgement. */
export function controlAck({ control }: ControlAck, ctx: HumanContext): string {
	return `${controlLines(control, ctx).join("\n")}\n`;
}

function controlLines(control: ControlView, ctx: HumanContext): string[] {
	const { style } = ctx;
	const lines = [
		`${style.bold(control.id)}  ${stateText(control.state, ctx)}  ${control.kind ?? "?"}`,
		...labelled(
			[
				["Issue", control.issue.id ?? control.issue.uid ?? "?"],
				["Attempt", control.execution.id ?? control.execution.uid ?? "?"],
				[
					"Runner",
					control.runner === null
						? "none"
						: `${control.runner.name}${control.runner.supports ? "" : ` (doesn't act on ${control.kind ?? "it"})`}`,
				],
				["Asked by", whoText(control)],
				["Asked at", control.created_at ?? "unknown"],
				...(control.retried_by === null ? [] : ([["Retried by", control.retried_by]] as const)),
				["File", control.file],
			],
			style,
		),
	];
	if (control.reason !== null && control.reason !== "") lines.push("", control.reason);
	if (control.diagnostics.length > 0) lines.push("", diagnosticLines(control.diagnostics, ctx));
	lines.push("");
	if (control.ack !== null) lines.push(...ackLines(control.ack, ctx), "");
	lines.push(style.dim(stateHint(control)));
	return lines;
}

function ackLines(ack: ControlAckView, ctx: HumanContext): string[] {
	const { style } = ctx;
	const heading = ack.outcome === null ? "Acknowledged" : capitalized(ack.outcome);
	const lines = [
		`${style.bold(heading)}${ack.counts ? "" : `  ${style.warning("doesn't count")}`}`,
		...labelled(
			[
				["By", whoText(ack)],
				...(ack.runner === null ? [] : ([["Runner", ack.runner]] as const)),
				["At", ack.created_at ?? "unknown"],
				["File", ack.file],
			],
			style,
		),
	];
	if (ack.body !== null && ack.body !== "") lines.push("", indent(ack.body));
	if (ack.diagnostics.length > 0) lines.push("", diagnosticLines(ack.diagnostics, ctx));
	return lines;
}

function capitalized(text: string): string {
	return `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;
}

/** `control list`: one control a line, newest first. */
export function controlList({ project, controls }: ControlList, ctx: HumanContext): string {
	const { style } = ctx;
	if (controls.length === 0) return `No controls in ${project.key} match.\n`;
	const rows = [
		["ID", "KIND", "STATE", "RUNNER", "ASKED BY", "ASKED AT"].map((head) => style.dim(head)),
		...controls.map((control) => [
			control.id,
			control.kind ?? "?",
			control.state,
			control.runner?.name ?? "none",
			control.agent ?? control.actor ?? "?",
			control.created_at ?? "",
		]),
	];
	return `${columns(rows).join("\n")}\n`;
}
