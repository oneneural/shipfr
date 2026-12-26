import {
	INBOX_RESOLVED_DAYS,
	type Inbox,
	type InboxExecution,
	type RequestAsk,
	type RequestList,
	type RequestResolve,
	type RequestShow,
	type RequestState,
	type RequestView,
	type ResolutionView,
} from "@shipfr/contracts";
import {
	columns,
	diagnosticLines,
	type HumanContext,
	indent,
	labelled,
	projectLine,
	shortRevision,
} from "./format.ts";
import { plain } from "./plain.ts";

// Human output of requests to people and their answers (ADR 0029).

/** A request's state, coloured for what it means. */
function stateText(state: RequestState, ctx: HumanContext): string {
	if (state === "pending") return ctx.style.warning("pending");
	if (state === "answered") return ctx.style.ok("answered");
	return ctx.style.dim("withdrawn");
}

function askerText(request: RequestView): string {
	const who = request.actor ?? "unknown";
	const agent = request.agent === null || request.agent === who ? "" : ` / ${request.agent}`;
	return `${who}${agent}${request.via === null ? "" : ` (${request.via})`}`;
}

function resolverText(resolution: ResolutionView): string {
	const who = resolution.actor ?? "unknown";
	const agent =
		resolution.agent === null || resolution.agent === who ? "" : ` / ${resolution.agent}`;
	return `${who}${agent}${resolution.via === null ? "" : ` (${resolution.via})`}`;
}

/**
 * What follows who answered when an agent asked under the person's own name (ADR 0029): an answer by the asker's name
 * that counts came from a person's surface, so it says that it is the person's.
 */
function personsAnswer(request: RequestView, resolution: ResolutionView): string {
	return resolution.counts &&
		resolution.outcome === "answered" &&
		resolution.actor !== null &&
		resolution.actor === request.actor
		? ", a person's answer"
		: "";
}

/** `issue ask`: the request written, where it waits, and how to read its answer. */
export function requestAsk({ project, request }: RequestAsk, ctx: HumanContext): string {
	const { style } = ctx;
	const lines = [
		`${style.bold(`Asked on ${request.issue.id ?? request.issue.uid ?? "?"}`)}  ${request.id}`,
		...labelled(
			[
				["Title", request.title ?? ""],
				["Kind", request.kind ?? "?"],
				...(request.options.length === 0
					? []
					: ([["Options", request.options.map((option) => option.key).join(", ")]] as const)),
				["Answer by", request.answer_by === "anyone" ? "anyone" : "a person"],
				...(request.to === null ? [] : ([["To", request.to]] as const)),
				...(request.execution === null ? [] : ([["Execution", request.execution]] as const)),
				["State", stateText(request.state, ctx)],
				[
					"File",
					`${request.file}${request.revision === null ? "" : `  ${shortRevision(request.revision)}`}`,
				],
				["Project", projectLine(project, ctx)],
			],
			style,
		),
	];
	// After `--wait`, the answer or the withdrawal that came.
	if (request.state === "pending") {
		lines.push(
			style.dim(
				`It waits ${request.answer_by === "anyone" ? "for an answer" : "for a person"}, in the web inbox or with \`shipfr request answer ${request.id}\` in a terminal. Read the answer: shipfr request show ${request.id}`,
			),
		);
	} else {
		lines.push("", ...requestLines(request, ctx));
	}
	return `${lines.join("\n")}\n`;
}

/**
 * An issue's or an execution's requests (ADR 0029), as `issue show` and `execution show` end with them: one line
 * each, newest first, with the answer's first line when there is one.
 */
export function requestSummaryLines(requests: readonly RequestView[], ctx: HumanContext): string[] {
	const { style } = ctx;
	const pending = requests.filter((request) => request.state === "pending").length;
	const lines = [
		`${style.bold("Requests")}  ${pending === 0 ? "none pending" : style.warning(`${pending} pending`)}`,
	];
	for (const request of requests) {
		lines.push(
			`  ${request.id}  ${stateText(request.state, ctx)}  ${request.title ?? ""}${request.agent === null && request.actor === null ? "" : style.dim(`  asked by ${request.agent ?? request.actor}`)}`,
		);
		const { resolution } = request;
		if (resolution?.counts) {
			const choice =
				resolution.option === null
					? ""
					: `${resolution.option}${resolution.option_label === null ? "" : ` (${resolution.option_label})`}`;
			const text = (resolution.body ?? "").split("\n").find((line) => line.trim() !== "") ?? "";
			const what = [choice, text].filter((part) => part !== "").join(": ");
			lines.push(
				`      ${what === "" ? resolution.outcome : what}${style.dim(`  by ${resolverText(resolution)}${personsAnswer(request, resolution)}`)}`,
			);
		}
	}
	const first = requests[0];
	if (first !== undefined) lines.push(style.dim(`  Read one: shipfr request show ${first.id}`));
	return lines;
}

/** `request show`: the request in full, its options, its context, then its answer or that it waits. */
export function requestShow({ request }: RequestShow, ctx: HumanContext): string {
	return `${requestLines(request, ctx).join("\n")}\n`;
}

function requestLines(request: RequestView, ctx: HumanContext): string[] {
	const { style } = ctx;
	const lines = [
		`${style.bold(request.id)}  ${stateText(request.state, ctx)}  ${request.title ?? ""}`,
		...labelled(
			[
				["Issue", request.issue.id ?? request.issue.uid ?? "?"],
				["Kind", request.kind ?? "?"],
				["Answer by", request.answer_by === "anyone" ? "anyone" : "a person"],
				...(request.to === null ? [] : ([["To", request.to]] as const)),
				["Asked by", askerText(request)],
				["Asked at", request.created_at ?? "unknown"],
				...(request.execution === null ? [] : ([["Execution", request.execution]] as const)),
				["Revision", request.revision ?? "unreadable"],
			],
			ctx.style,
		),
	];
	if (request.options.length > 0) {
		lines.push("", style.bold("Options"));
		for (const option of request.options) {
			const chosen =
				request.resolution?.counts === true && request.resolution.option === option.key;
			lines.push(
				`  ${chosen ? style.ok("*") : " "} ${style.bold(option.key)}  ${option.label}${option.description === null ? "" : style.dim(`  ${option.description}`)}`,
			);
		}
	}
	if (request.body !== null && request.body !== "") lines.push("", indent(request.body));
	if (request.diagnostics.length > 0) lines.push("", diagnosticLines(request.diagnostics, ctx));
	const { resolution } = request;
	lines.push("");
	if (resolution === null) {
		lines.push(
			style.dim(
				request.answer_by === "anyone"
					? `Waiting for an answer: shipfr request answer ${request.id}`
					: `Waiting for a person's answer: in the web inbox, or shipfr request answer ${request.id} in a terminal`,
			),
		);
		return lines;
	}
	const heading =
		resolution.outcome === "withdrawn"
			? "Withdrawn"
			: resolution.option !== null
				? `Answered: ${resolution.option}${resolution.option_label === null ? "" : ` (${resolution.option_label})`}`
				: "Answered";
	lines.push(
		`${style.bold(heading)}${resolution.counts ? "" : `  ${style.warning(`doesn't count: ${resolution.fault}`)}`}`,
		...labelled(
			[
				["By", `${resolverText(resolution)}${personsAnswer(request, resolution)}`],
				["At", resolution.created_at ?? "unknown"],
				["File", resolution.file],
			],
			ctx.style,
		),
	);
	if (resolution.body !== null) lines.push("", indent(resolution.body));
	if (resolution.diagnostics.length > 0)
		lines.push("", diagnosticLines(resolution.diagnostics, ctx));
	return lines;
}

/** `request list`: one request a line, newest first. */
export function requestList({ project, requests }: RequestList, ctx: HumanContext): string {
	const { style } = ctx;
	if (requests.length === 0) return `No requests in ${project.key} match.\n`;
	const rows = [
		["ID", "STATE", "KIND", "ASKED BY", "ASKED AT", "TITLE"].map((head) => style.dim(head)),
		...requests.map((request) => [
			request.id,
			request.state,
			request.kind ?? "?",
			request.agent ?? request.actor ?? "?",
			request.created_at ?? "",
			request.title ?? "",
		]),
	];
	return `${columns(rows).join("\n")}\n`;
}

/** `request answer` and `request withdraw`: the request as it stands after, with its answer. */
export function requestResolve({ project, request }: RequestResolve, ctx: HumanContext): string {
	const { style } = ctx;
	const verb = request.state === "withdrawn" ? "Withdrew" : "Answered";
	return `${style.bold(`${verb} ${request.id}`)}  ${projectLine(project, ctx)}\n\n${requestLines(request, ctx).join("\n")}\n`;
}

/** The asker's execution as the inbox says it. */
function executionText(execution: InboxExecution | null, ctx: HumanContext): string {
	if (execution === null) return "";
	if (execution === "ended") return ctx.style.dim("ended");
	return execution;
}

/** `inbox`: one request a line across projects, newest first; resolved ones with who answered, how and when. */
export function inbox(
	{ items, resolved, for: name, unavailable }: Inbox,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const lines: string[] = [];
	for (const { project, message } of unavailable) {
		lines.push(style.warning(`${plain(projectKey(project))} isn't listed: ${plain(message)}`));
	}
	if (unavailable.length > 0) lines.push("");
	const forText = name === null ? "" : ` for ${name}`;
	if (items.length === 0) {
		lines.push(
			resolved
				? `No requests${forText} were answered or withdrawn in the last ${INBOX_RESOLVED_DAYS} days.`
				: `No requests${forText} are waiting.`,
		);
		return `${lines.join("\n")}\n`;
	}
	const head = resolved
		? ["PROJECT", "ID", "KIND", "STATE", "BY", "AT", "TITLE"]
		: ["PROJECT", "ID", "KIND", "ASKED BY", "TO", "SINCE", "EXECUTION", "TITLE"];
	const rows = [
		head.map((each) => style.dim(each)),
		...items.map(({ project, request, execution }) =>
			resolved
				? [
						projectKey(project),
						request.id,
						request.kind ?? "?",
						request.state,
						request.resolution === null ? "?" : resolverText(request.resolution),
						request.resolution?.created_at ?? "",
						request.title ?? "",
					]
				: [
						projectKey(project),
						request.id,
						request.kind ?? "?",
						askerText(request),
						request.to ?? "",
						request.created_at ?? "",
						executionText(execution, ctx),
						request.title ?? "",
					],
		),
	];
	lines.push(...columns(rows));
	if (!resolved) {
		lines.push(
			"",
			style.dim(
				"Answer with `shipfr request answer <id>`, or open the inbox in the web (`shipfr open`).",
			),
		);
	}
	return `${lines.join("\n")}\n`;
}

/** A project as the inbox names it: its key, else its name, else its folder (a missing project's only name). */
function projectKey(project: Inbox["items"][number]["project"]): string {
	return project.key ?? project.name ?? project.path;
}
