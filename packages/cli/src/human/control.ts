import type {
	ControlAck,
	ControlAckView,
	ControlCreate,
	ControlFileProblem,
	ControlFromFile,
	ControlList,
	ControlShow,
	ControlState,
	ControlView,
	RunnerControls,
} from "@shipfr/contracts";
import {
	columns,
	diagnosticLines,
	type HumanContext,
	indent,
	labelled,
	projectLine,
} from "./format.ts";
import { readable } from "./plain.ts";

// Human output of controls and their acknowledgements (ADR 0030): cancel and retry, asked of an attempt's runner.

/** A control's state, coloured for what it means. */
function stateText(state: ControlState, ctx: HumanContext): string {
	if (
		state === "pending" ||
		state === "accepted" ||
		state === "blocked" ||
		state === "unverified"
	) {
		return ctx.style.warning(state);
	}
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

/** Who a file that isn't verified here names, as what it says and not as who it was. */
function fileSays(file: ControlFromFile): string {
	return `unknown; the file says ${whoText(readable(file))}`;
}

/** After the file's name: what became of the file of a control or an answer given here, which counts all the same. */
function missingText(problem: ControlFileProblem | undefined): string {
	switch (problem) {
		case undefined:
			return "";
		case "missing":
			return "  (missing here)";
		case "altered":
			return "  (altered)";
		case "no_key":
			return "  (no key here to check it)";
	}
}

/** An unverified file's text under a line that says whose it is; none when it has none. */
function fileText(file: ControlFromFile): string[] {
	if (file.text === null || file.text.trim() === "") return [];
	return [
		"The file's text (from the project's files, not verified):",
		indent(readable({ body: file.text }).body),
	];
}

/** What an unverified control means here, and what a person does next. */
function unverifiedHint(control: ControlView): string {
	if (control.over) {
		return control.unverified === "no_seal"
			? "It is from before ShipFR sealed these, or from another tool. It is over: there is nothing to do."
			: "This machine can't tell who asked. It is over: there is nothing to do.";
	}
	const kind = control.kind ?? "cancel";
	const again =
		control.execution.id === null
			? "ask again here"
			: `ask again here: shipfr execution ${kind} ${control.execution.id}`;
	const dismiss =
		control.ack === null
			? ` To dismiss it, in a terminal: shipfr control ack ${control.id} --withdraw`
			: "";
	return `Unverified: this machine can't tell who asked, so nobody acts on it. If you asked for it on another machine, or before an upgrade, ${again}.${dismiss}`;
}

/** What the state means for whoever reads it next. */
function stateHint(control: ControlView): string {
	switch (control.state) {
		case "pending":
			return `Waiting for ${control.runner?.name ?? "the runner"} to acknowledge it: shipfr control ack ${control.id} --accept`;
		case "unsupported":
			if (control.runner?.here === false) {
				return `The attempt ran on another machine, so no runner here acts on this. Ask on that machine, or start ${control.issue.id ?? "the issue"} again here.`;
			}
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
			return control.ack?.body === null
				? "Refused by the runner; why isn't known without the file of its answer."
				: "Refused by the runner; its reason is below.";
		case "withdrawn":
			return "Withdrawn: nothing acts on it.";
		case "blocked":
			return blockedHint(control);
		case "unverified":
			return unverifiedHint(control);
	}
}

/** Why a blocked control waits, and what moves it on (ADR 0030). */
function blockedHint(control: ControlView): string {
	const runner = control.runner?.name ?? "the runner";
	switch (control.blocked_reason) {
		case "issue_closed":
			return "Blocked: the issue is done or canceled, so nothing starts it again. Reopen it, or withdraw this.";
		case "issue_blocked":
			return "Blocked: the issue is marked blocked. Unblock it for the retry to start.";
		case "claim_held":
			return "Blocked: someone else holds the issue's claim. The retry starts once it is released.";
		case "live_attempt":
			return "Blocked: another attempt runs on the issue. The retry starts once it ends.";
		case "stalled":
			return `Blocked: ${runner} accepted it longer ago than the lease length and hasn't acted. Check on ${runner}, or end the attempt with shipfr issue revoke.`;
		case "runner_unseen":
			return `Blocked: ${runner} hasn't checked in since this was asked, for longer than the lease length. Check that it runs.`;
		case null:
			return "Blocked.";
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
		`${style.bold(control.id)}  ${stateText(control.state, ctx)}${control.blocked_reason === null ? "" : ` (${control.blocked_reason})`}  ${control.kind ?? "?"}`,
		...labelled(
			[
				["Issue", control.issue.id ?? control.issue.uid ?? "?"],
				["Attempt", control.execution.id ?? control.execution.uid ?? "?"],
				[
					"Runner",
					control.runner === null
						? "none"
						: `${control.runner.name}${control.runner.supports ? "" : control.runner.here === false ? " (ran on another machine)" : ` (doesn't act on ${control.kind ?? "it"})`}`,
				],
				[
					"Asked by",
					control.unverified === null || control.from_file === null
						? whoText(control)
						: fileSays(control.from_file),
				],
				["Asked at", control.created_at ?? "unknown"],
				...(control.retried_by === null ? [] : ([["Retried by", control.retried_by]] as const)),
				["File", `${control.file}${missingText(control.missing)}`],
			],
			style,
		),
	];
	if (control.reason !== null && control.reason !== "") lines.push("", control.reason);
	if (control.from_file !== null) {
		const text = fileText(control.from_file);
		if (text.length > 0) lines.push("", ...text);
	}
	if (control.diagnostics.length > 0) lines.push("", diagnosticLines(control.diagnostics, ctx));
	lines.push("");
	if (control.ack !== null) lines.push(...ackLines(control.ack, ctx), "");
	lines.push(style.dim(stateHint(control)));
	return lines;
}

function ackLines(ack: ControlAckView, ctx: HumanContext): string[] {
	const { style } = ctx;
	const heading =
		ack.unverified !== null
			? `A file says ${ack.outcome ?? "acknowledged"}`
			: ack.outcome === null
				? "Acknowledged"
				: capitalized(ack.outcome);
	const lines = [
		`${style.bold(heading)}${ack.counts ? "" : `  ${style.warning("doesn't count")}`}`,
		...labelled(
			[
				[
					"By",
					ack.unverified === null || ack.from_file === null
						? whoText(ack)
						: fileSays(ack.from_file),
				],
				...(ack.runner === null ? [] : ([["Runner", ack.runner]] as const)),
				["At", ack.created_at ?? "unknown"],
				["File", `${ack.file}${missingText(ack.missing)}`],
			],
			style,
		),
	];
	if (ack.body !== null && ack.body !== "") lines.push("", indent(ack.body));
	if (ack.from_file !== null) {
		const text = fileText(ack.from_file);
		if (text.length > 0) lines.push("", ...text);
	}
	if (ack.diagnostics.length > 0) lines.push("", diagnosticLines(ack.diagnostics, ctx));
	return lines;
}

function capitalized(text: string): string {
	return `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;
}

/** `control list`: one control a line, newest first; with `--runner`, what that runner has to do. */
export function controlList({ project, controls, runner }: ControlList, ctx: HumanContext): string {
	if (runner !== undefined) return runnerGroupsText(runner, ctx);
	if (controls.length === 0) return `No controls in ${project.key} match.\n`;
	return `${controlRows(controls, ctx).join("\n")}\n`;
}

/** An attempt's controls in `execution show` and `execution resume`, newest first, with what each waits on. */
export function controlSummaryLines(controls: readonly ControlView[], ctx: HumanContext): string[] {
	return [
		ctx.style.bold("Controls, newest first"),
		...controlRows(controls, ctx).map((line) => `  ${line.trimEnd()}`),
	];
}

/** A control's state in a list: why it is blocked, or who withdrew it. */
function stateCell({ state, blocked_reason, ack }: ControlView): string {
	if (blocked_reason !== null) return `blocked (${blocked_reason})`;
	return state === "withdrawn" && ack !== null ? `withdrawn by ${whoText(ack)}` : state;
}

function controlRows(controls: readonly ControlView[], ctx: HumanContext): string[] {
	const { style } = ctx;
	return columns([
		["ID", "KIND", "STATE", "RUNNER", "ASKED BY", "ASKED AT"].map((head) => style.dim(head)),
		...controls.map((control) => [
			control.id,
			control.kind ?? "?",
			stateCell(control),
			control.runner?.name ?? "none",
			control.unverified === null ? (control.agent ?? control.actor ?? "?") : "unknown",
			control.created_at ?? "",
		]),
	]);
}

/** `control list --runner`: the check-in, then each group with what to do about it. */
function runnerGroupsText(runner: RunnerControls, ctx: HumanContext): string {
	const { style } = ctx;
	const who = runner.instance === null ? runner.name : `${runner.name} (${runner.instance})`;
	const lines = [
		`${style.bold(runner.recorded ? `Checked in as ${who}` : `Looked as ${who}`)}  ${runner.checked_in_at}`,
		style.dim(
			runner.previous_check_in === null
				? "First check-in on this machine."
				: `Previous check-in: ${runner.previous_check_in}`,
		),
	];
	if (!runner.recorded) {
		lines.push(
			style.dim("Not recorded: a list kept to an issue or an attempt doesn't move the check-in."),
		);
	}
	if (runner.since !== null && runner.since !== runner.previous_check_in) {
		lines.push(style.dim(`Stops counted from ${runner.since}`));
	}
	const group = (title: string, hint: string, body: string[]): void => {
		lines.push(
			"",
			`${style.bold(title)}  ${style.dim(hint)}`,
			...(body.length === 0 ? [style.dim("none")] : body),
		);
	};
	group(
		"To answer",
		"shipfr control ack <id> --accept, or --refuse --reason <text>",
		runner.to_answer.length === 0 ? [] : controlRows(runner.to_answer, ctx),
	);
	group(
		"To start",
		"start the next attempt with --dispatch-key <key>; a resend returns the same attempt",
		runner.to_start.map(
			({ control, dispatch_key }) =>
				`${control.issue.id ?? control.issue.uid ?? "?"}  retry of ${control.execution.id ?? "?"}  dispatch key ${dispatch_key}`,
		),
	);
	group(
		"To stop",
		"ShipFR no longer counts these attempts: stop them",
		runner.to_stop.map(
			(stop) =>
				`${stop.execution.id}  ${stop.issue.id ?? stop.issue.uid ?? "?"}  ${stop.reason}${stop.ended_at === null ? "" : `  ${stop.ended_at}`}`,
		),
	);
	group(
		"Blocked",
		"shipfr control show <id> says why",
		runner.blocked.length === 0 ? [] : controlRows(runner.blocked, ctx),
	);
	const unverified = runner.unverified ?? [];
	if (unverified.length > 0) {
		group(
			"Unverified",
			"don't act on these: this machine can't tell who asked; shipfr control show <id> says what a person does",
			controlRows(unverified, ctx),
		);
	}
	return `${lines.join("\n")}\n`;
}
