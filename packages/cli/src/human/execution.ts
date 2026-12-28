import type {
	ExecutionChange,
	ExecutionEntry,
	ExecutionList,
	ExecutionPost,
	ExecutionResume,
	ExecutionShow,
	ExecutionStart,
	ExecutionSummary,
	ExecutionView,
	IssueSubmit,
} from "@shipfr/contracts";
import { overlapText, runnerText, workspaceText } from "@shipfr/contracts";
import { controlSummaryLines } from "./control.ts";
import {
	columns,
	count,
	diagnosticLines,
	type HumanContext,
	holderText,
	indent,
	labelled,
	leaseEnd,
	moreLines,
	projectLine,
	shortRevision,
	shown,
	statusLabel,
} from "./format.ts";
import { requestSummaryLines } from "./request.ts";

// Human output of executions (ADR 0014): start, list and show, and the line other commands print about one.

/**
 * `execution start`: the claim and the execution opened under it, the live one returned as it is, or the attempt the
 * dispatch key already names (ADR 0030), with nothing started.
 */
export function executionStart(
	{ project, issue, change, dispatched, claim, execution }: ExecutionStart,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const name = shown(issue.id, issue.uid);
	const headline =
		dispatched === true
			? `Already dispatched: ${execution.id} on ${name} (${execution.state}) has this dispatch key; nothing was started`
			: change === "started"
				? `Started ${execution.id} on ${name}  ${shown(issue.title, "(no title)")}`
				: `${execution.id} on ${name} is running; the claim is renewed`;
	return `${[
		style.bold(projectLine(project, ctx)),
		"",
		style.bold(headline),
		...labelled(
			[
				...(claim === null
					? ([["Claimed by", "you hold no claim on it"]] as [string, string][])
					: ([
							["Claimed by", holderText(claim)],
							["Until", leaseEnd(claim.expires_at, ctx)],
							["Generation", String(claim.generation)],
						] as [string, string][])),
				...placeFields(execution),
				...dispatchFields(execution),
				["File", fileText(execution)],
			],
			style,
		),
		"",
		style.dim(
			dispatched === true
				? `See it with \`shipfr execution show ${execution.id}\`; another attempt needs a new dispatch key.`
				: `Release the claim when you stop (\`shipfr issue release ${name}\`): the execution ends with it.`,
		),
	].join("\n")}\n`;
}

/** `execution progress` and `execution handoff`: the entry as written, the execution's state and the renewed claim. */
export function executionPost(
	{ project, issue, opened, claim, execution, entry }: ExecutionPost,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const name = shown(issue.id, issue.uid);
	const title = `${entry.kind[0]?.toUpperCase()}${entry.kind.slice(1)} ${entry.n ?? ""}`.trim();
	const lines = [
		style.bold(projectLine(project, ctx)),
		"",
		style.bold(`${title} posted to ${execution.id} on ${name}  ${execution.state}`),
		...labelled(
			[
				...(opened
					? ([["Opened", `${execution.id}: no execution was live under your claim`]] as [
							string,
							string,
						][])
					: []),
				["Claimed by", holderText(claim)],
				["Until", leaseEnd(claim.expires_at, ctx)],
				...placeFields(execution).filter(([label]) => label === "Workspace" || label === "Overlap"),
				["File", fileText(execution)],
			],
			style,
		),
		"",
		...entryLines(entry, ctx),
	];
	if (execution.state === "waiting") {
		lines.push(
			"",
			style.dim(
				"The execution is waiting on an answer until your next progress report or handoff.",
			),
		);
	}
	return `${lines.join("\n")}\n`;
}

/** The line a claim, a release or `issue next` prints about the execution it opened, kept or ended. */
export function executionChangeLine({
	change,
	dispatched,
	execution,
}: ExecutionChange): [string, string] {
	const said = { started: "started", unchanged: "running", ended: `ended (${execution.state})` };
	const what =
		dispatched === true
			? `already dispatched with this key (${execution.state}); nothing was started`
			: said[change];
	return ["Execution", `${execution.id}  ${what}  ${fileText(execution)}`];
}

/** An execution's file, and what became of it when this machine shows the attempt from its record (ADR 0014). */
function fileText({ file, missing }: Pick<ExecutionSummary, "file" | "missing">): string {
	if (missing === undefined) return file;
	return `${file} (${missing === "missing" ? "missing here" : "altered, can't be read"})`;
}

/** `issue show`'s line about the live execution. */
export function liveExecutionLine(execution: ExecutionView): string {
	const where = execution.workspace === null ? "" : `, ${workspaceText(execution.workspace)}`;
	const overlaps =
		execution.overlaps.length === 0
			? ""
			: `, overlaps ${execution.overlaps.map((overlap) => overlap.execution.id).join(", ")}`;
	const file = execution.missing === undefined ? "" : `, its file ${execution.missing}`;
	return `${execution.id}  ${execution.state}${where}${overlaps}${file}, last update ${execution.last_update}`;
}

/** `execution list`: one row per execution, newest first. */
export function executionList(
	{ project, executions, total, next_cursor }: ExecutionList,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	if (total === 0) {
		return `${[
			style.bold(projectLine(project, ctx)),
			"",
			"No executions match. Start one with `shipfr execution start <issue>`.",
		].join("\n")}\n`;
	}
	// WHERE only when a listed execution recorded where it works, RETRY OF when one retries another (ADR 0030).
	const where = executions.some((e) => e.workspace !== null);
	const retries = executions.some((e) => e.retry_of !== null);
	// OVERLAPS only when a listed live execution overlaps another (ADR 0030): the other attempts' IDs.
	const overlapping = executions.some((e) => e.overlaps.length > 0);
	// Where a file says otherwise than this computer's record, which the row goes by (ADR 0014).
	const differing = executions.flatMap((e) =>
		e.diagnostics.filter(
			({ code }) =>
				code === "execution.holder_mismatch" ||
				code === "execution.state_mismatch" ||
				code === "execution.missing",
		),
	);
	const rows = executions.map((e) => [
		e.id,
		...(retries ? [e.retry_of ?? "-"] : []),
		e.state,
		e.agent ?? e.actor ?? "-",
		...(where ? [e.workspace === null ? "-" : workspaceText(e.workspace)] : []),
		...(overlapping
			? [e.overlaps.length === 0 ? "-" : e.overlaps.map((o) => o.execution.id).join(",")]
			: []),
		e.started_at ?? "-",
		e.last_update ?? "-",
		String(e.entries),
	]);
	const head = [
		"ID",
		...(retries ? ["RETRY OF"] : []),
		"STATE",
		"BY",
		...(where ? ["WHERE"] : []),
		...(overlapping ? ["OVERLAPS"] : []),
		"STARTED",
		"LAST UPDATE",
		"ENTRIES",
	];
	return `${[
		style.bold(projectLine(project, ctx)),
		"",
		style.bold(count(total, "execution")),
		...columns([head, ...rows]),
		...(differing.length === 0 ? [] : ["", diagnosticLines(differing, ctx)]),
		...moreLines(next_cursor, executions.length, ctx),
	].join("\n")}\n`;
}

/** `execution show`: the execution's facts, its last handoff, then its entries newest first. */
export function executionShow(
	{
		project,
		execution,
		last_handoff,
		entries,
		next_cursor,
		requests,
		attempts,
		controls,
	}: ExecutionShow,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const lines = [
		style.bold(projectLine(project, ctx)),
		"",
		style.bold(`${execution.id}  ${execution.state}`),
		...labelled(summaryFields(execution), style),
	];
	// The attempts chain (ADR 0030), when it has more than this one; absent from an older service.
	if (attempts !== undefined && attempts.length > 1) {
		lines.push(
			"",
			style.bold("Attempts, oldest first"),
			...columns(
				attempts.map((a) => [
					a.id === execution.id ? `${a.id} (this one)` : a.id,
					a.state,
					a.retry_of === null ? "" : `retry of ${a.retry_of}`,
				]),
			).map((line) => `  ${line.trimEnd()}`),
		);
	}
	if (execution.diagnostics.length > 0) {
		lines.push("", "Problems:", diagnosticLines(execution.diagnostics, ctx));
	}
	if (last_handoff !== null)
		lines.push("", style.bold("Last handoff"), ...entryLines(last_handoff, ctx));
	// Its issue's requests to people (ADR 0029): pending, and answered since it started.
	if (requests !== undefined && requests.length > 0) {
		lines.push("", ...requestSummaryLines(requests, ctx));
	}
	// Cancels and retries asked of this attempt (ADR 0030); absent when it has none.
	if (controls !== undefined && controls.length > 0) {
		lines.push("", ...controlSummaryLines(controls, ctx));
	}
	if (entries.length > 0) {
		lines.push("", style.bold("Entries, newest first"));
		for (const entry of entries) lines.push("", ...entryLines(entry, ctx, true));
	}
	lines.push(...moreLines(next_cursor, entries.length, ctx));
	return `${lines.join("\n")}\n`;
}

/** `execution resume`: the claim this session took over (or already held), then the execution as `show` gives it. */
export function executionResume(value: ExecutionResume, ctx: HumanContext): string {
	const { style } = ctx;
	const { change, claim, execution } = value;
	const headline =
		change === "resumed"
			? `Resumed ${execution.id}: you hold its claim now`
			: `${execution.id} is already yours`;
	const head = [
		style.bold(headline),
		...labelled(
			[
				["Claimed by", holderText(claim)],
				["Until", leaseEnd(claim.expires_at, ctx)],
				["Generation", String(claim.generation)],
			],
			style,
		),
		"",
	].join("\n");
	return `${head}\n${executionShow(value, ctx)}`;
}

function summaryFields(e: ExecutionSummary): [string, string][] {
	return [
		["Issue", shown(e.issue.id, e.issue.uid ?? "-")],
		[
			"By",
			e.actor === null || e.via === null
				? shown(e.agent, "-")
				: holderText({ actor: e.actor, via: e.via, agent: e.agent }),
		],
		...placeFields(e),
		...dispatchFields(e),
		["Started", e.started_at ?? "-"],
		...(e.ended_at === null ? [] : ([["Ended", e.ended_at]] as [string, string][])),
		["Last update", e.last_update ?? "-"],
		["Entries", String(e.entries)],
		["File", fileText(e)],
	];
}

/**
 * What runs the execution and where it works (ADR 0030), when recorded: the work tree's path on this machine, and one
 * line per live attempt it overlaps.
 */
function placeFields(e: ExecutionSummary): [string, string][] {
	return [
		...(e.runner === null ? [] : ([["Runner", runnerText(e.runner)]] as [string, string][])),
		...(e.workspace === null
			? []
			: ([["Workspace", workspaceText(e.workspace)]] as [string, string][])),
		...(e.worktree_path === null
			? []
			: ([["Worktree path", `${e.worktree_path} (this machine)`]] as [string, string][])),
		...e.overlaps.map((overlap): [string, string] => ["Overlap", overlapText(overlap)]),
	];
}

/** The dispatch key and the attempt it retries (ADR 0030), when recorded; absent from an older service. */
function dispatchFields(e: ExecutionSummary): [string, string][] {
	return [
		...(e.retry_of == null ? [] : ([["Retry of", e.retry_of]] as [string, string][])),
		...(e.dispatch_key == null ? [] : ([["Dispatch key", e.dispatch_key]] as [string, string][])),
	];
}

function entryLines(entry: ExecutionEntry, ctx: HumanContext, heading = false): string[] {
	const { style } = ctx;
	const title = `${entry.kind[0]?.toUpperCase()}${entry.kind.slice(1)}${entry.n === null ? "" : ` ${entry.n}`}`;
	const lines: string[] = heading ? [style.bold(title)] : [];
	if (entry.unrecorded === true) {
		lines.push(style.warning("Only the file says this: it isn't how the attempt ended here."));
	}
	lines.push(
		...labelled(
			Object.entries(entry.facts).map(([k, v]): [string, string] => [k, v]),
			style,
		),
	);
	if (entry.text.trim() !== "") lines.push(indent(entry.text.trim()));
	for (const [name, value] of Object.entries(entry.fields)) {
		lines.push(`  ${style.bold(name)}`, indent(indent(value.trim())));
	}
	return lines;
}

/** `issue submit`: the move to review, the Submitted entry, and the claim released or kept; or, with --check, that it can. */
export function issueSubmit(result: IssueSubmit, ctx: HumanContext): string {
	const { style } = ctx;
	const { issue, move, execution, entry, claim } = result;
	const name = shown(issue.id, issue.uid);
	const header = style.bold(projectLine(result.project, ctx));
	const to = statusLabel(move?.to ?? issue.status);
	if (result.check) {
		return `${[
			header,
			"",
			move === null
				? `${name} is in ${style.ok(to)} already: a submit would record it and move nothing. Nothing was written (--check).`
				: `${name} can be submitted from ${statusLabel(move.from)} to ${style.ok(to)}. Nothing was written (--check).`,
			...labelled([["Revision", shortRevision(result.revision)]], style),
		].join("\n")}\n`;
	}
	const lines = [
		header,
		"",
		style.bold(
			move === null
				? `Submitted ${name}  ${to} (it was there already)`
				: `Submitted ${name}  ${statusLabel(move.from)} -> ${style.ok(to)}`,
		),
		...labelled(
			[
				...(execution === null
					? []
					: ([
							[
								"Execution",
								`${execution.id}  ${execution.state}${result.opened ? style.dim(" (opened: none was live under your claim)") : ""}`,
							],
						] as [string, string][])),
				[
					"Claim",
					claim === null
						? "released"
						: `kept by ${holderText(claim)} until ${leaseEnd(claim.expires_at, ctx)}`,
				],
				[
					"Revision",
					`${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
				],
				...(execution === null ? [] : ([["File", fileText(execution)]] as [string, string][])),
			],
			style,
		),
	];
	if (entry !== null) lines.push("", ...entryLines(entry, ctx));
	return `${lines.join("\n")}\n`;
}
