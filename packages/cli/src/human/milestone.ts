import type {
	MilestoneCreate,
	MilestoneEdit,
	MilestoneLink,
	MilestoneList,
	MilestoneProgress,
	MilestoneShow,
	MilestoneSummary,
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

// Human output of milestones (ADR 0017): create, list, show and edit, and an issue's milestone.

/** `done/total done`, with the open count when a done milestone still has open issues (it may: a person's call). */
function progressText(status: string | null, progress: MilestoneProgress): string {
	const done = `${progress.done}/${progress.total} done`;
	return status === "done" && progress.open > 0
		? `${done}, ${count(progress.open, "open issue")}`
		: done;
}

function name(milestone: Pick<MilestoneSummary, "id" | "uid" | "file">): string {
	return shown(milestone.id, milestone.uid ?? fileName(milestone.file));
}

/** `milestone list`: one row per milestone with its status and progress. */
export function milestoneList(list: MilestoneList, ctx: HumanContext): string {
	const { style } = ctx;
	const header = style.bold(projectLine(list.project, ctx));
	if (list.milestones.length === 0) {
		return `${header}

No milestones yet: create one with \`shipfr milestone create <title>\` (a file in .shipfr/milestones/).
`;
	}
	const rows = list.milestones.map((m) => [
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

/** `milestone show`: its values, then its issues grouped by state in workflow order. */
export function milestoneShow(
	{ project, milestone, issues, states }: MilestoneShow,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const lines = [
		style.bold(`${name(milestone)}  ${shown(milestone.title, "(no title)")}`),
		...labelled(fields(milestone), style),
	];
	const body = milestone.body?.trim() ?? "";
	if (body !== "") lines.push("", indent(body));
	if (issues.length === 0) {
		const ref = shown(milestone.id, milestone.uid ?? "");
		lines.push("", `No issues yet: file one with \`shipfr issue edit <ref> --milestone ${ref}\`.`);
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
	if (milestone.diagnostics.length > 0) {
		lines.push("", style.bold("Problems"), diagnosticLines(milestone.diagnostics, ctx));
	}
	lines.push("", style.dim(projectLine(project, ctx)));
	return `${lines.join("\n")}\n`;
}

function fields(milestone: MilestoneShow["milestone"]): [string, string][] {
	return [
		["Status", shown(milestone.status, "-")],
		["Progress", progressText(milestone.status, milestone.progress)],
		...optional("Due", milestone.due),
		...optional("Rank", milestone.rank),
		...optional("Created", milestone.created_at),
		...optional("UID", milestone.uid),
		[
			"File",
			`${milestone.file}${milestone.revision === null ? "" : `  ${shortRevision(milestone.revision)}`}`,
		],
		...(milestone.state === "ok"
			? []
			: [
					[
						"State",
						milestone.state === "read_only"
							? "read-only: a newer schema, never written by this ShipFR"
							: "invalid: shown as far as it reads, never written until fixed",
					] as [string, string],
				]),
	];
}

/** `milestone create`: the new milestone. */
export function milestoneCreate(
	{ project, milestone }: MilestoneCreate,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	return `${[
		style.bold(projectLine(project, ctx)),
		"",
		style.bold(`Created ${name(milestone)}  ${shown(milestone.title, "(no title)")}`),
		...labelled(
			[
				["Status", shown(milestone.status, "-")],
				...optional("Due", milestone.due),
				...optional(
					"Body",
					milestone.body === null || milestone.body === "" ? null : lineCount(milestone.body),
				),
				...optional(
					"Revision",
					milestone.revision === null ? null : shortRevision(milestone.revision),
				),
				["File", milestone.file],
			],
			style,
		),
	].join("\n")}\n`;
}

/** `milestone edit`: what changed, and the revision. */
export function milestoneEdit(result: MilestoneEdit, ctx: HumanContext): string {
	const { style } = ctx;
	const { milestone } = result;
	const lines =
		result.change === "unchanged"
			? [`${name(milestone)} already has these values; nothing written.`]
			: result.changes.map(({ field, previous, value }) =>
					field === "body"
						? `Body  ${lineCount(value ?? "")} ${style.dim(`(was ${lineCount(previous ?? "")})`)}`
						: `${FIELD_LABEL[field]}  ${shown(value, "(none)")} ${style.dim(`(was ${shown(previous, "none")})`)}`,
				);
	const fieldsShown: [string, string][] = [
		["Progress", progressText(milestone.status, milestone.progress)],
		[
			"Revision",
			result.change === "unchanged"
				? shortRevision(result.revision)
				: `${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
		],
		["File", milestone.file],
	];
	return `${style.bold(projectLine(result.project, ctx))}

${style.bold(`${name(milestone)}  ${shown(milestone.title, "(no title)")}`)}
${lines.join("\n")}

${labelled(fieldsShown, style).join("\n")}
`;
}

const FIELD_LABEL = { title: "Title", status: "Status", due: "Due", body: "Body" } as const;

/** An issue's milestone on `issue show`: its ID, title and status, or that it names none. */
export function milestoneText(link: MilestoneLink, { style }: HumanContext): string {
	return link.resolved
		? `${shown(link.id, link.uid)}  ${shown(link.title, "(no title)")}  ${style.dim(`(${shown(link.status, "-")})`)}`
		: `${link.uid}  ${style.dim("(no such milestone in this project)")}`;
}
