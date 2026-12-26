import {
	type Blocker,
	type EditableField,
	type FieldChange,
	type IssueEdit,
	type LinkEntry,
	SECTION_SHORT_NAMES,
} from "@shipfr/contracts";
import {
	estimateValue,
	fieldValue,
	fileName,
	type HumanContext,
	labelled,
	lineCount,
	projectLine,
	shortRevision,
	shown,
	statusLabel,
} from "./format.ts";
import { blockerName, blockerText, criteriaLines } from "./issue.ts";
import { plain } from "./plain.ts";

// Human output of changing an issue: edit, move, block, dependencies, acceptance criteria and Definition of Done.

const CRITERIA_DONE: Readonly<Record<IssueEditCriteria["action"], [string, string]>> = {
	add: ["added", "already there"],
	check: ["checked", "already checked"],
	uncheck: ["unchecked", "already unchecked"],
	remove: ["removed (struck through)", "already removed"],
};

type IssueEditCriteria = NonNullable<IssueEdit["criteria"]>;

/** `issue ac` and `issue dod`: what happened to each item named, the section after it, and the revision. */
export function issueCriteria(result: IssueEdit, ctx: HumanContext): string {
	const { style } = ctx;
	const { issue } = result;
	const name = shown(issue.id, issue.uid ?? fileName(issue.file));
	const edit = result.criteria;
	const lines: string[] = [];
	if (edit !== undefined) {
		const [done, already] = CRITERIA_DONE[edit.action];
		for (const item of edit.changed) {
			lines.push(
				`${name} ${item.id ?? ""} ${done}${edit.action === "add" ? `: ${item.text}` : "."}`,
			);
		}
		for (const item of edit.already)
			lines.push(`${name} ${item.id ?? ""} ${already}; nothing to change.`);
	}
	if (result.change === "unchanged") lines.push("Nothing written.");
	const section = edit === undefined ? [] : ["", ...criteriaLines(edit.section, edit.list, ctx)];
	const fields: [string, string][] = [
		[
			"Revision",
			result.change === "unchanged"
				? shortRevision(result.revision)
				: `${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
		],
		["File", issue.file],
	];
	return `${style.bold(projectLine(result.project, ctx))}

${[...lines, ...section].join("\n")}

${labelled(fields, style).join("\n")}
`;
}

/** Whether a section is the issue's plan: `Plan` or Backlog.md's `Implementation Plan`, in any case (ADR 0026). */
function isPlanSection(section: string): boolean {
	const key = section.trim().toLowerCase();
	return (SECTION_SHORT_NAMES.plan ?? []).some((name) => name.toLowerCase() === key);
}

/** `issue note`: which section got what, where it is, and the revision. */
export function issueNote(result: IssueEdit, ctx: HumanContext): string {
	const { style } = ctx;
	const { issue } = result;
	const name = shown(issue.id, issue.uid ?? fileName(issue.file));
	const edit = result.section;
	const lines: string[] = [];
	if (edit !== undefined) {
		const where = `${edit.created ? "new section" : "section"} ## ${edit.section}, line ${edit.line}`;
		if (result.change === "unchanged") {
			lines.push(`${name}'s ${edit.section} already has this text. Nothing written.`);
		} else if (edit.mode === "append") {
			const [date = "", gap, text] = (edit.entry ?? "").split("\n");
			// A date line of its own, before a text that starts with a block, is shown with the text's first line.
			const first =
				gap === "" && date.endsWith(":") && text !== undefined ? `${date} ${text}` : date;
			lines.push(`${name}: entry appended to ${where}.`, "", `  ${style.dim(first)}`);
		} else {
			lines.push(`${name}: text set in ${where}.`);
		}
	}
	const fields: [string, string][] = [
		// The plan's revision after a plan write (ADR 0026); `--json` carries it after every section write.
		...(edit?.plan_revision === undefined || !isPlanSection(edit.section)
			? []
			: [
					[
						"Plan",
						edit.plan_revision === null ? style.dim("none") : shortRevision(edit.plan_revision),
					] as [string, string],
				]),
		[
			"Revision",
			result.change === "unchanged"
				? shortRevision(result.revision)
				: `${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
		],
		["File", issue.file],
	];
	return `${style.bold(projectLine(result.project, ctx))}

${lines.join("\n")}

${labelled(fields, style).join("\n")}
`;
}

/**
 * `issue dep add` and `issue dep remove`: what changed for each issue named, what was already so, and what the issue
 * waits on now.
 */
export function issueDep(result: IssueEdit, adding: boolean, ctx: HumanContext): string {
	const { style } = ctx;
	const { issue } = result;
	const name = shown(issue.id, issue.uid ?? fileName(issue.file));
	const deps = result.dependencies ?? { changed: [], already: [], blockers: [] };
	const label = blockerName;
	const lines: string[] = [
		...deps.changed.map(
			(b) => `${name} ${adding ? "now waits on" : "no longer waits on"} ${label(b)}.`,
		),
		...deps.already.map(
			(b) =>
				`${name} ${adding ? "already waits on" : "doesn't wait on"} ${label(b)}; nothing to change.`,
		),
	];
	if (result.change === "unchanged") lines.push("Nothing written.");
	const fields: [string, string][] = [
		...(deps.blockers.length === 0
			? ([["Waits on", "(nothing)"]] as [string, string][])
			: deps.blockers.map((b, i): [string, string] => [
					i === 0 ? "Waits on" : "",
					blockerText(b, ctx),
				])),
		[
			"Revision",
			result.change === "unchanged"
				? shortRevision(result.revision)
				: `${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
		],
		["File", issue.file],
	];
	return `${style.bold(projectLine(result.project, ctx))}

${lines.join("\n")}
${labelled(fields, style).join("\n")}
`;
}

/**
 * `issue relate` and `issue unrelate` (ADR 0031): what changed for each issue named, what was already so, the other
 * issues written for a removal, and the issue's related issues as written on it.
 */
export function issueRelate(result: IssueEdit, adding: boolean, ctx: HumanContext): string {
	const { style } = ctx;
	const { issue } = result;
	const name = shown(issue.id, issue.uid ?? fileName(issue.file));
	const edit = result.related ?? { changed: [], already: [], related: [] };
	const lines: string[] = [
		...edit.changed.map(
			(b) =>
				`${name} ${adding ? "is now related to" : "is no longer related to"} ${blockerName(b)}.`,
		),
		...edit.already.map(
			(b) =>
				`${name} ${adding ? "is already related to" : "isn't related to"} ${blockerName(b)}; nothing to change.`,
		),
		...(result.other_sides ?? []).map(
			(side) =>
				`Removed from ${shown(side.issue.id, side.issue.uid ?? fileName(side.issue.file))}, which held the link (${side.issue.file}).`,
		),
	];
	if (result.change === "unchanged" && (result.other_sides ?? []).length === 0) {
		lines.push("Nothing written.");
	}
	const fields: [string, string][] = [
		...(edit.related.length === 0
			? ([["Related", "(none written here)"]] as [string, string][])
			: edit.related.map((b, i): [string, string] => [
					i === 0 ? "Related" : "",
					blockerText(b, ctx),
				])),
		[
			"Revision",
			result.change === "unchanged"
				? shortRevision(result.revision)
				: `${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
		],
		["File", issue.file],
	];
	return `${style.bold(projectLine(result.project, ctx))}

${lines.join("\n")}
${labelled(fields, style).join("\n")}
`;
}

/** `issue duplicate` (ADR 0031): what it duplicates now, the move it made, and the revision. */
export function issueDuplicate(result: IssueEdit, ctx: HumanContext): string {
	const { style } = ctx;
	const { issue } = result;
	const name = shown(issue.id, issue.uid ?? fileName(issue.file));
	const duplicate = result.duplicate ?? null;
	const status = result.changes.find((change) => change.field === "status");
	const lines = [
		duplicate === null
			? `${name} duplicates nothing${result.change === "unchanged" ? " already; nothing written" : " now"}.`
			: `${name} duplicates ${blockerName(duplicate)}${result.change === "unchanged" ? " already; nothing written" : ""}.`,
		...(status?.field === "status" && status.value !== null
			? [`Moved to ${statusLabel(status.value)}.`]
			: []),
	];
	const fields: [string, string][] = [
		["Duplicate of", duplicate === null ? "(none)" : blockerText(duplicate, ctx)],
		["Status", statusLabel(issue.status)],
		[
			"Revision",
			result.change === "unchanged"
				? shortRevision(result.revision)
				: `${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
		],
		["File", issue.file],
	];
	return `${style.bold(projectLine(result.project, ctx))}

${lines.join("\n")}
${labelled(fields, style).join("\n")}
`;
}

export function issueEdit(result: IssueEdit, ctx: HumanContext): string {
	const { style } = ctx;
	const { issue } = result;
	const name = shown(issue.id, issue.uid ?? fileName(issue.file));
	const header = style.bold(projectLine(result.project, ctx));
	const dry = result.dry_run === true;
	if (result.change === "unchanged") {
		return `${header}

${name} already has these values; ${dry ? "nothing would change (--dry-run)" : "nothing written"}.
${labelled([["Revision", shortRevision(result.revision)]], style).join("\n")}
`;
	}
	const fields: [string, string][] = [
		...result.changes.map((change): [string, string] => {
			const [previous, value] = changeValues(change, result.links, result.project.uid);
			return [FIELD_LABEL[change.field], `${previous} -> ${style.ok(value)}`];
		}),
		[
			"Revision",
			dry
				? shortRevision(result.revision)
				: `${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
		],
		["File", issue.file],
	];
	return `${header}

${style.bold(`${name}  ${shown(issue.title, "(no title)")}`)}
${dry ? `${style.warning("Would change")} these values. Nothing was written (--dry-run).\n` : ""}${labelled(fields, style).join("\n")}
${reopenText(result.reopen, dry ? "The reopen would write" : "", ctx)}`;
}

/**
 * What a reopen does (ADR 0026, Reopening): its review, the reason, and each consequence on a line of its own, as every
 * client states them. Empty for any other edit. `would` heads a check's or a dry run's.
 */
function reopenText(reopen: IssueEdit["reopen"], would: string, ctx: HumanContext): string {
	if (reopen === undefined) return "";
	const { style } = ctx;
	const recorded =
		reopen.review === null
			? []
			: [
					`${would === "" ? "Recorded" : would}  ${reopen.review}  ${style.dim(`.shipfr/reviews/${reopen.review}.md`)}`,
				];
	return `${[
		...recorded,
		...(reopen.reason === null ? [] : [`Reason    ${reopen.reason}`]),
		style.bold(would === "" ? "What the reopen does" : "What the reopen would do"),
		...reopen.consequences.map((line) => `  - ${line}`),
	].join("\n")}
`;
}

/**
 * `issue move`, and `issue edit` with a status: where the issue moved, or that it can (a check), and a person's
 * override with its reason.
 */
export function issueMove(result: IssueEdit, ctx: HumanContext): string {
	const { style } = ctx;
	const { issue, move } = result;
	const name = shown(issue.id, issue.uid ?? fileName(issue.file));
	const header = style.bold(projectLine(result.project, ctx));
	if (move === undefined) {
		if (result.change === "replaced") return issueEdit(result, ctx);
		return `${header}

${name} is already ${statusLabel(issue.status)}; nothing written.
${labelled([["Revision", shortRevision(result.revision)]], style).join("\n")}
`;
	}
	const from = statusLabel(move.from);
	const to = statusLabel(move.to);
	if (move.check) {
		return `${header}

${name} can move from ${from} to ${style.ok(to)}${result.reopen === undefined ? "" : ", reopening it"}. Nothing was written (--check).
${labelled([["Revision", shortRevision(result.revision)]], style).join("\n")}
${reopenText(result.reopen, "Would record", ctx)}`;
	}
	const others = result.changes.filter((change) => change.field !== "status");
	const fields: [string, string][] = [
		...others.map((change): [string, string] => {
			const [previous, value] = changeValues(change, result.links, result.project.uid);
			return [FIELD_LABEL[change.field], `${previous} -> ${style.ok(value)}`];
		}),
		...(move.override === null
			? []
			: [
					[
						"Override",
						`${move.override.reason}${move.override.actor === null ? "" : style.dim(` (by ${move.override.actor})`)}`,
					] as [string, string],
					// What it skipped, and the review that records it with the move (ADR 0026).
					...move.override.refused.map((reason, i): [string, string] => [
						i === 0 ? "Skipped" : "",
						plain(reason.message),
					]),
					...(move.override.review === null
						? []
						: [
								[
									"Recorded",
									`${move.override.review}  ${style.dim(`.shipfr/reviews/${move.override.review}.md`)}`,
								] as [string, string],
							]),
				]),
		[
			"Revision",
			`${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
		],
		["File", issue.file],
	];
	return `${header}

${style.bold(`${name}  ${shown(issue.title, "(no title)")}`)}
${result.reopen === undefined ? "Moved" : "Reopened, moving it"} from ${from} to ${style.ok(to)}${move.override === null ? "" : style.warning(", skipping the workflow's rules")}.
${labelled(fields, style).join("\n")}
${reopenText(result.reopen, "", ctx)}`;
}

/** `issue block` and `issue unblock`: what changed, as `issue edit` shows it, or why nothing was written. */
export function issueBlock(result: IssueEdit, blocking: boolean, ctx: HumanContext): string {
	if (result.change === "replaced") return issueEdit(result, ctx);
	const { style } = ctx;
	const { issue } = result;
	const name = shown(issue.id, issue.uid ?? fileName(issue.file));
	const why = blocking
		? `${name} is already blocked with these values; nothing written.`
		: `${name} isn't blocked; nothing written.`;
	return `${style.bold(projectLine(result.project, ctx))}

${why}
${labelled([["Revision", shortRevision(result.revision)]], style).join("\n")}
`;
}

const FIELD_LABEL: Readonly<Record<EditableField, string>> = {
	title: "Title",
	type: "Type",
	parent_uid: "Parent",
	milestone_uid: "Milestone",
	epic_uid: "Epic",
	cycle_uid: "Cycle",
	release_uid: "Release",
	status: "Status",
	blocked: "Blocked",
	blocked_type: "Blocked type",
	blocked_reason: "Blocked reason",
	blocked_owner: "Next by",
	blocked_next_action: "Next action",
	priority: "Priority",
	assignee: "Assignee",
	delegate: "Delegate",
	labels: "Labels",
	estimate: "Estimate",
	due: "Due",
	blocked_by: "Waits on",
	related: "Related",
	duplicate_of: "Duplicate of",
	documents: "Documents",
	body: "Body",
};

/**
 * A change's old and new value as `issue edit` shows them; the body by its number of lines, and an issue its UID names
 * (the parent, what it waits on) by its ID and title, as `issue show` does.
 */
function changeValues(
	change: FieldChange,
	links: readonly Blocker[] = [],
	/** The issue's own project: a mapping naming it is the plain UID. */
	home?: string,
): [string, string] {
	const issue = (entry: LinkEntry): string => {
		const uid = typeof entry === "string" ? entry : entry.issue_uid;
		const named = typeof entry === "string" ? undefined : entry.project_uid;
		const project = named === home ? undefined : named;
		const link = links.find((l) => l.uid === uid && (l.project_uid ?? undefined) === project);
		return link === undefined || !link.resolved
			? uid
			: `${blockerName(link)}  ${shown(link.title, "(no title)")}`;
	};
	switch (change.field) {
		case "labels":
		case "documents":
			return [labelsText(change.previous), labelsText(change.value)];
		case "blocked_by":
		case "related":
			return [labelsText(change.previous.map(issue)), labelsText(change.value.map(issue))];
		case "duplicate_of":
		case "parent_uid":
			return [
				change.previous === null ? "(none)" : issue(change.previous),
				change.value === null ? "(none)" : issue(change.value),
			];
		case "estimate":
			return [estimateValue(change.previous), estimateValue(change.value)];
		case "body":
			return [lineCount(change.previous), lineCount(change.value)];
		case "blocked":
			return [change.previous ? "yes" : "no", change.value ? "yes" : "no"];
		default:
			return [fieldValue(change.field, change.previous), fieldValue(change.field, change.value)];
	}
}

function labelsText(labels: readonly string[]): string {
	return labels.length === 0 ? "(none)" : labels.join(", ");
}
