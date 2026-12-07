import type {
	EpicCreate,
	EpicEdit,
	EpicLink,
	EpicList,
	EpicProgress,
	EpicShow,
	EpicSummary,
} from "@shipfr/contracts";
import {
	columns,
	count,
	diagnosticLines,
	fileName,
	type HumanContext,
	indent,
	labelled,
	lineCount,
	optional,
	priorityLabel,
	projectLine,
	shortRevision,
	shown,
	statusLabel,
} from "./format.ts";

// Human output of epics (ADR 0031): create, list, show and edit, and an issue's epic.

/** `done/total done`, with the open count when a done or canceled epic still has open issues (a person's call). */
function progressText(status: string | null, progress: EpicProgress): string {
	const done = `${progress.done}/${progress.total} done`;
	return (status === "done" || status === "canceled") && progress.open > 0
		? `${done}, ${count(progress.open, "open issue")}`
		: done;
}

function name(epic: Pick<EpicSummary, "id" | "uid" | "file">): string {
	return shown(epic.id, epic.uid ?? fileName(epic.file));
}

/** `epic list`: one row per epic with its status and progress. */
export function epicList(list: EpicList, ctx: HumanContext): string {
	const { style } = ctx;
	const header = style.bold(projectLine(list.project, ctx));
	if (list.epics.length === 0) {
		return `${header}

No epics yet: create one with \`shipfr epic create --title <title>\` (a file in .shipfr/epics/).
`;
	}
	const rows = list.epics.map((m) => [
		name(m),
		shown(m.status, "-"),
		progressText(m.status, m.progress),
		shown(m.due, ""),
		`${shown(m.title, "(no title)")}${m.valid ? "" : `  ${style.dim(`(${m.state === "read_only" ? "read-only" : "invalid"})`)}`}`,
	]);
	const table = columns([["ID", "STATUS", "PROGRESS", "DUE", "TITLE"], ...rows]).map(
		(line, index) => (index === 0 ? style.dim(line) : line),
	);
	return `${[header, "", ...table].join("\n")}\n`;
}

/** `epic show`: its values, then its issues grouped by state in workflow order. */
export function epicShow({ project, epic, issues, states }: EpicShow, ctx: HumanContext): string {
	const { style } = ctx;
	const lines = [
		style.bold(`${name(epic)}  ${shown(epic.title, "(no title)")}`),
		...labelled(fields(epic), style),
	];
	const body = epic.body?.trim() ?? "";
	if (body !== "") lines.push("", indent(body));
	if (issues.length === 0) {
		const ref = shown(epic.id, epic.uid ?? "");
		lines.push("", `No issues yet: put one in with \`shipfr issue edit <ref> --epic ${ref}\`.`);
	}
	let group: string | null | undefined;
	for (const issue of issues) {
		if (issue.status !== group) {
			group = issue.status;
			const inState = issues.filter((other) => other.status === group).length;
			lines.push("", style.bold(`${statusLabel(group, states)} (${inState})`));
		}
		const priority = issue.priority === null ? "" : `  ${style.dim(priorityLabel(issue.priority))}`;
		lines.push(`  ${shown(issue.id, "-")}  ${shown(issue.title, fileName(issue.file))}${priority}`);
	}
	if (epic.diagnostics.length > 0) {
		lines.push("", style.bold("Problems"), diagnosticLines(epic.diagnostics, ctx));
	}
	lines.push("", style.dim(projectLine(project, ctx)));
	return `${lines.join("\n")}\n`;
}

function fields(epic: EpicShow["epic"]): [string, string][] {
	return [
		["Status", shown(epic.status, "-")],
		["Progress", progressText(epic.status, epic.progress)],
		...optional("Due", epic.due),
		...optional("Created", epic.created_at),
		...optional("UID", epic.uid),
		["File", `${epic.file}${epic.revision === null ? "" : `  ${shortRevision(epic.revision)}`}`],
		...(epic.state === "ok"
			? []
			: [
					[
						"State",
						epic.state === "read_only"
							? "read-only: a newer schema, never written by this ShipFR"
							: "invalid: shown as far as it reads, never written until fixed",
					] as [string, string],
				]),
	];
}

/** `epic create`: the new epic. */
export function epicCreate({ project, epic }: EpicCreate, ctx: HumanContext): string {
	const { style } = ctx;
	return `${[
		style.bold(projectLine(project, ctx)),
		"",
		style.bold(`Created ${name(epic)}  ${shown(epic.title, "(no title)")}`),
		...labelled(
			[
				["Status", shown(epic.status, "-")],
				...optional("Due", epic.due),
				...optional("Body", epic.body === null || epic.body === "" ? null : lineCount(epic.body)),
				...optional("Revision", epic.revision === null ? null : shortRevision(epic.revision)),
				["File", epic.file],
			],
			style,
		),
	].join("\n")}\n`;
}

/** `epic edit`: what changed, and the revision. */
export function epicEdit(result: EpicEdit, ctx: HumanContext): string {
	const { style } = ctx;
	const { epic } = result;
	const lines =
		result.change === "unchanged"
			? [`${name(epic)} already has these values; nothing written.`]
			: result.changes.map(({ field, previous, value }) =>
					field === "body"
						? `Body  ${lineCount(value ?? "")} ${style.dim(`(was ${lineCount(previous ?? "")})`)}`
						: `${FIELD_LABEL[field]}  ${shown(value, "(none)")} ${style.dim(`(was ${shown(previous, "none")})`)}`,
				);
	const fieldsShown: [string, string][] = [
		["Progress", progressText(epic.status, epic.progress)],
		[
			"Revision",
			result.change === "unchanged"
				? shortRevision(result.revision)
				: `${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
		],
		["File", epic.file],
	];
	return `${style.bold(projectLine(result.project, ctx))}

${style.bold(`${name(epic)}  ${shown(epic.title, "(no title)")}`)}
${lines.join("\n")}

${labelled(fieldsShown, style).join("\n")}
`;
}

const FIELD_LABEL = { title: "Title", status: "Status", due: "Due", body: "Body" } as const;

/** An issue's epic on `issue show`: its ID, title and status, or that it names none. */
export function epicText(link: EpicLink, { style }: HumanContext): string {
	return link.resolved
		? `${shown(link.id, link.uid)}  ${shown(link.title, "(no title)")}  ${style.dim(`(${shown(link.status, "-")})`)}`
		: `${link.uid}  ${style.dim("(no such epic in this project)")}`;
}
