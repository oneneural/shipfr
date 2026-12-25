import type {
	CycleCreate,
	CycleDetail,
	CycleEdit,
	CycleLink,
	CycleList,
	CycleMoveUnfinished,
	CycleProgress,
	CycleShow,
	CycleSummary,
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
import { plain } from "./plain.ts";

// Human output of cycles (ADR 0031): create, list, show, edit and move unfinished, and an issue's cycle.

function name(cycle: Pick<CycleSummary, "id" | "uid" | "file">): string {
	return shown(cycle.id, cycle.uid ?? fileName(cycle.file));
}

/** `2026-11-29 to 2026-12-12`, or what of it reads. */
function datesText(cycle: {
	readonly starts: string | null;
	readonly ends: string | null;
}): string {
	return `${shown(cycle.starts, "?")} to ${shown(cycle.ends, "?")}`;
}

/** Where the cycle is in time: `current, 3 days left`, `upcoming, starts in 5 days` or `past`. */
function whenText(cycle: CycleSummary): string {
	if (cycle.phase === "current" && cycle.days_left !== null) {
		return `current, ${count(cycle.days_left, "day")} left`;
	}
	if (cycle.phase === "upcoming" && cycle.starts_in !== null) {
		return `upcoming, starts in ${count(cycle.starts_in, "day")}`;
	}
	return shown(cycle.phase, "-");
}

function progressText(progress: CycleProgress): string {
	return `${progress.done}/${progress.total} done`;
}

/** `cycle list`: one row per cycle by start date, with its dates, phase and progress. */
export function cycleList(list: CycleList, ctx: HumanContext): string {
	const { style } = ctx;
	const header = style.bold(projectLine(list.project, ctx));
	if (list.cycles.length === 0) {
		return `${header}

No cycles: they are optional. Start one with \`shipfr cycle create --starts <date> --ends <date>\` (a file in .shipfr/cycles/).
`;
	}
	const rows = list.cycles.map((c) => [
		name(c),
		datesText(c),
		whenText(c),
		progressText(c.progress),
		`${shown(c.name, "(no name)")}${c.valid ? "" : `  ${style.dim(`(${c.state === "read_only" ? "read-only" : "invalid"})`)}`}${c.diagnostics.some((d) => d.code === "cycle.overlap") ? `  ${style.dim("(overlaps)")}` : ""}`,
	]);
	const table = columns([["ID", "DATES", "WHEN", "PROGRESS", "NAME"], ...rows]).map(
		(line, index) => (index === 0 ? style.dim(line) : line),
	);
	return `${[header, "", ...table, "", style.dim(`Today is ${list.today}.`)].join("\n")}\n`;
}

/** `cycle show`: its values, then its issues grouped by state in workflow order. */
export function cycleShow(
	{ project, cycle, issues, states }: CycleShow,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const lines = [
		style.bold(`${name(cycle)}  ${shown(cycle.name, "(no name)")}`),
		...labelled(fields(cycle), style),
	];
	const body = cycle.body?.trim() ?? "";
	if (body !== "") lines.push("", indent(body));
	if (issues.length === 0) {
		const ref = shown(cycle.id, cycle.uid ?? "");
		lines.push("", `No issues yet: put one in with \`shipfr issue edit <ref> --cycle ${ref}\`.`);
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
	if (cycle.diagnostics.length > 0) {
		lines.push("", style.bold("Problems"), diagnosticLines(cycle.diagnostics, ctx));
	}
	lines.push("", style.dim(projectLine(project, ctx)));
	return `${lines.join("\n")}\n`;
}

function fields(cycle: CycleDetail): [string, string][] {
	return [
		["Dates", `${datesText(cycle)}${cycle.days === null ? "" : `  (${count(cycle.days, "day")})`}`],
		["When", whenText(cycle)],
		["Progress", progressText(cycle.progress)],
		...optional("Created", cycle.created_at),
		...optional("UID", cycle.uid),
		["File", `${cycle.file}${cycle.revision === null ? "" : `  ${shortRevision(cycle.revision)}`}`],
		...(cycle.state === "ok"
			? []
			: [
					[
						"State",
						cycle.state === "read_only"
							? "read-only: a newer schema, never written by this ShipFR"
							: "invalid: shown as far as it reads, never written until fixed",
					] as [string, string],
				]),
	];
}

/** `cycle create`: the new cycle. */
export function cycleCreate({ project, cycle }: CycleCreate, ctx: HumanContext): string {
	const { style } = ctx;
	return `${[
		style.bold(projectLine(project, ctx)),
		"",
		style.bold(`Created ${name(cycle)}  ${shown(cycle.name, "(no name)")}`),
		...labelled(
			[
				[
					"Dates",
					`${datesText(cycle)}${cycle.days === null ? "" : `  (${count(cycle.days, "day")})`}`,
				],
				["When", whenText(cycle)],
				...optional(
					"Body",
					cycle.body === null || cycle.body === "" ? null : lineCount(cycle.body),
				),
				...optional("Revision", cycle.revision === null ? null : shortRevision(cycle.revision)),
				["File", cycle.file],
			],
			style,
		),
	].join("\n")}\n`;
}

const FIELD_LABEL = { title: "Title", starts: "Starts", ends: "Ends", body: "Body" } as const;

/** `cycle edit`: what changed, and the revision. */
export function cycleEdit(result: CycleEdit, ctx: HumanContext): string {
	const { style } = ctx;
	const { cycle } = result;
	const lines =
		result.change === "unchanged"
			? [`${name(cycle)} already has these values; nothing written.`]
			: result.changes.map(({ field, previous, value }) =>
					field === "body"
						? `Body  ${lineCount(value ?? "")} ${style.dim(`(was ${lineCount(previous ?? "")})`)}`
						: `${FIELD_LABEL[field]}  ${shown(value, "(none)")} ${style.dim(`(was ${shown(previous, "none")})`)}`,
				);
	const fieldsShown: [string, string][] = [
		["When", whenText(cycle)],
		["Progress", progressText(cycle.progress)],
		[
			"Revision",
			result.change === "unchanged"
				? shortRevision(result.revision)
				: `${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
		],
		["File", cycle.file],
	];
	return `${style.bold(projectLine(result.project, ctx))}

${style.bold(`${name(cycle)}  ${shown(cycle.name, "(no name)")}`)}
${lines.join("\n")}

${labelled(fieldsShown, style).join("\n")}
`;
}

/** `cycle move-unfinished`: each issue's result, then the counts. */
export function cycleMoveUnfinished(result: CycleMoveUnfinished, ctx: HumanContext): string {
	const { style } = ctx;
	const from = cycleText(result.from, ctx);
	const to = cycleText(result.to, ctx);
	const lines = [
		style.bold(projectLine(result.project, ctx)),
		"",
		style.bold(
			`${result.dry_run ? "Would move" : "Moving"} the unfinished issues of ${shown(result.from.id, result.from.uid)} to ${shown(result.to.id, result.to.uid)}`,
		),
		...labelled(
			[
				["From", from],
				["To", to],
			],
			style,
		),
		"",
	];
	if (result.issues.length === 0) {
		lines.push(
			`${shown(result.from.id, result.from.uid)} has no unfinished issues; nothing to move.`,
		);
	}
	const verb = {
		changed: result.dry_run ? "would move" : "moved",
		unchanged: "already there",
		failed: "failed",
	};
	for (const moved of result.issues) {
		const what = `${shown(moved.issue.id, "-")}  ${shown(moved.issue.title, fileName(moved.issue.file))}`;
		const outcome =
			moved.error === null
				? verb[moved.result]
				: `${verb.failed}: ${moved.error.code}: ${plain(moved.error.message)}`;
		lines.push(
			moved.result === "failed"
				? `  ${plain(what)}  ${style.bold(outcome)}`
				: `  ${what}  ${style.dim(outcome)}`,
		);
	}
	const { changed, unchanged, failed } = result.counts;
	lines.push(
		"",
		`${result.dry_run ? "Would move" : "Moved"} ${changed}, ${unchanged} already there, ${failed} failed.`,
	);
	return `${lines.join("\n")}\n`;
}

/** An issue's cycle on `issue show`: its ID, name, dates and phase, or that it names none. */
export function cycleText(link: CycleLink, { style }: HumanContext): string {
	return link.resolved
		? `${shown(link.id, link.uid)}  ${shown(link.name, "(no name)")}  ${style.dim(`(${datesText(link)}, ${shown(link.phase, "-")})`)}`
		: `${link.uid}  ${style.dim("(no such cycle in this project)")}`;
}
