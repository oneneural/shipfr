import {
	type Blocker,
	type ClaimView,
	CRITERIA_SECTION_LABEL,
	CRITERIA_SECTIONS,
	type CriteriaList,
	type CriteriaSection,
	type Criterion,
	claimedPastDelegate,
	type DocumentRefusal,
	type IssueCreate,
	type IssueDeps,
	type IssueDetail,
	type IssueList,
	type IssuePlan,
	type IssueShow,
	type IssueStatus,
	type IssueSummary,
	READY_EXCLUSIONS,
	type ReadyExclusion,
	type ReadyList,
	type RefFilter,
	type WorkflowState,
} from "@shipfr/contracts";
import { issueCommentLines } from "./comment.ts";
import { cycleText } from "./cycle.ts";
import { epicText } from "./epic.ts";
import { issueEvidenceLines } from "./evidence.ts";
import { liveExecutionLine } from "./execution.ts";
import {
	blockedTypeText,
	columns,
	count,
	diagnosticLines,
	estimateValue,
	fieldValue,
	fileName,
	fitTitles,
	type HumanContext,
	holderText,
	indent,
	labelled,
	leaseEnd,
	lineCount,
	moreLines,
	optional,
	priorityLabel,
	projectLine,
	shortRevision,
	shown,
	statusLabel,
} from "./format.ts";
import { issueGitLinkLines } from "./git-link.ts";
import { milestoneText } from "./milestone.ts";
import { releaseText, shippedText } from "./release.ts";
import { requestSummaryLines } from "./request.ts";
import { issueReviewLines, planStateText } from "./review.ts";
import { issueListViewLine } from "./view.ts";

// Human output of reading and creating issues: the list, the ready work and one issue.

export function issueList(list: IssueList, ctx: HumanContext): string {
	const { style } = ctx;
	const { issues, total, status_filter: filter } = list;
	const header = `${style.bold(projectLine(list.project, ctx))}${list.view === undefined ? "" : `\n${issueListViewLine(list.view, ctx)}`}`;
	const label = (status: IssueStatus | null): string => statusLabel(status, list.states);
	/** A reference filter as words: ` (epic epic-1 or none)`; the list, whatever the count (ADR 0031). */
	const refText = (
		filters: readonly RefFilter[] | undefined,
		named: string,
		none: string,
	): string =>
		filters === undefined
			? ""
			: ` (${filters.map((each) => (each === "none" ? none : `${named} ${each.id}`)).join(" or ")})`;
	const parentText = [
		refText(list.parent_filters, "children of", "top-level"),
		refText(list.milestone_filters, "milestone", "in no milestone"),
		refText(list.epic_filters, "epic", "in no epic"),
		refText(list.cycle_filters, "cycle", "in no cycle"),
		refText(list.release_filters, "release", "in no release"),
		list.priority_filter === undefined ? "" : ` (priority ${list.priority_filter.join(" or ")})`,
		list.claimed_filter === undefined ? "" : list.claimed_filter ? " (claimed)" : " (not claimed)",
		list.label_filter === undefined ? "" : ` (labelled ${list.label_filter.join(" or ")})`,
		list.assignee_filter === undefined ? "" : ` (assigned to ${list.assignee_filter.join(" or ")})`,
		list.delegate_filter === undefined
			? ""
			: ` (delegated to ${list.delegate_filter.join(" or ")})`,
		list.type_filter === undefined ? "" : ` (type ${list.type_filter.join(" or ")})`,
		list.sort === undefined ? "" : ` (sorted by ${list.sort.key}, ${list.sort.direction})`,
	].join("");
	const filterText = `${filter === null ? "" : ` (${filter.map((s) => label(s)).join(", ")})`}${parentText}`;
	if (total === 0) {
		return `${header}

No issues yet: each issue is a Markdown file in .shipfr/issues/ (file format v1).
`;
	}
	if (issues.length === 0) {
		return `${header}

No issues match${filterText}${list.blocked_filter === true ? " (blocked)" : list.blocked_filter === false ? " (not blocked)" : ""}; the project has ${count(total, "issue")}.
`;
	}

	const markers = issues.map((issue) =>
		[
			...issueMarkers(issue),
			...(issue.claim === null ? [] : [`claimed by ${issue.claim.actor}`]),
			...(claimedPastDelegate(issue.claim, issue.delegate) ? ["not the delegate"] : []),
		].join(", "),
	);
	// The assignee and the delegate side by side (ADR 0029), only when a listed issue has a delegate, so other lists
	// keep their columns.
	const delegated = issues.some((issue) => issue.delegate !== null);
	const cells = issues.map((issue, i) => [
		shown(issue.id, "-"),
		label(issue.status),
		issue.priority === null ? "-" : priorityLabel(issue.priority),
		...(delegated ? [issue.assignee ?? "-", issue.delegate ?? "-"] : []),
		issue.title ?? fileName(issue.file),
		markers[i] ?? "",
	]);
	const head = [
		"ID",
		"STATUS",
		"PRIORITY",
		...(delegated ? ["ASSIGNEE", "DELEGATE"] : []),
		"TITLE",
		"",
	];
	fitTitles(head, cells, ctx.width);
	const table = columns([head, ...cells]).map((line, index) => {
		if (index === 0) return style.dim(line);
		const issue = issues[index - 1];
		return issue !== undefined && issue.state !== "ok" ? style.warning(line) : line;
	});

	const troubled = issues.filter((issue) => issue.diagnostics.some((d) => d.severity !== "note"));
	const filtered = filter !== null || list.blocked_filter !== null || parentText !== "";
	const counted = filtered
		? `${issues.length} of ${count(total, "issue")}${filterText}${list.blocked_filter === null ? "" : list.blocked_filter ? " (blocked)" : " (not blocked)"}`
		: count(total, "issue");
	// Each blocked issue's type and note, then what unblocks it and who acts next (ADR 0012).
	const blocked = issues
		.filter((issue) => issue.blocked)
		.map((issue) => {
			const id = shown(issue.id, fileName(issue.file));
			const why = `${blockedTypeText(issue.blocked_type)}${issue.blocked_reason === null ? "" : `: ${issue.blocked_reason}`}`;
			const next = [
				...(issue.blocked_next_action === null ? [] : [`Next: ${issue.blocked_next_action}`]),
				...(issue.blocked_owner === null ? [] : [`by ${issue.blocked_owner}`]),
			].join(" ");
			return `${style.bold(id)}  ${why}${next === "" ? "" : `\n${" ".repeat(id.length + 2)}${style.dim(next)}`}`;
		});
	// Who holds each claimed issue and until when (SHIP-260), as `issue show` says it.
	const claimed = issues.flatMap(({ id, file, claim }) =>
		claim === null ? [] : [`${style.bold(shown(id, fileName(file)))}  ${claimLine(claim, ctx)}`],
	);
	const summary = `${counted}${troubled.length > 0 ? `, ${troubled.length} with problems` : ""}`;
	const problems = issues
		.filter((issue) => issue.diagnostics.length > 0)
		.map(
			(issue) =>
				`${style.bold(`${issue.id === null ? "" : `${issue.id}  `}${issue.file}`)}\n${diagnosticLines(issue.diagnostics, ctx)}`,
		);
	return [
		header,
		"",
		table.join("\n"),
		"",
		style.dim(summary),
		...moreLines(list.next_cursor, issues.length, ctx),
		...(claimed.length > 0 ? ["", style.bold("Claimed"), ...claimed] : []),
		...(blocked.length > 0 ? ["", style.bold("Blocked"), ...blocked] : []),
		...(problems.length > 0 ? ["", ...problems] : []),
		"",
	].join("\n");
}

/** How the ready work's left-out counts read, by reason (ADR 0013). */
const EXCLUSION_TEXT: Readonly<Record<ReadyExclusion, string>> = {
	invalid: "invalid",
	state: "not in a ready state",
	blocked: "blocked",
	waiting: "waiting on a prerequisite",
	sub_issues: "waiting on sub-issues",
	claimed: "claimed",
};

/** A project's ready work (SHIP-273.3): the rows in order, how many are ready, and what was left out and why. */
export function readyList(list: ReadyList, ctx: HumanContext): string {
	const { style, width } = ctx;
	const { issues } = list;
	const header = style.bold(projectLine(list.project, ctx));
	const left = READY_EXCLUSIONS.filter((reason) => list.excluded[reason] > 0).map(
		(reason) => `${list.excluded[reason]} ${EXCLUSION_TEXT[reason]}`,
	);
	const leftOut = left.length === 0 ? "" : `. Left out: ${left.join(", ")}`;
	if (list.ready === 0) {
		return `${header}

Nothing is ready to start${leftOut}.
`;
	}
	const cells = issues.map((issue) => [
		issue.id,
		issue.status_label,
		issue.priority === null ? "-" : priorityLabel(issue.priority),
		issue.title,
		"",
	]);
	const head = ["ID", "STATUS", "PRIORITY", "TITLE", ""];
	fitTitles(head, cells, width);
	const table = columns([head, ...cells]).map((line, index) =>
		index === 0 ? style.dim(line) : line,
	);
	return [
		header,
		"",
		...(issues.length === 0 ? ["No more ready issues after this cursor."] : table),
		"",
		style.dim(`${list.ready} ready${leftOut}`),
		...moreLines(list.next_cursor, issues.length, ctx),
		"",
	].join("\n");
}

export function issueShow(
	{
		project,
		issue,
		blockers,
		blocks,
		documents,
		claim,
		execution,
		states,
		parent = null,
		children = [],
		children_progress: progress,
		milestone = null,
		epic,
		cycle,
		release,
		shipped_in: shippedIn = [],
		comments,
		git_links: gitLinks,
		reviews,
		evidence,
		requests,
		related = [],
		duplicate_of: duplicateOf,
		duplicates = [],
		unread = [],
	}: IssueShow,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const fields: [string, string][] = [
		["Status", statusLabel(issue.status, states)],
		...optional("Type", issue.type ?? null),
		...optional("Parent", parent === null ? null : blockerText(parent, ctx, states)),
		...optional("Milestone", milestone === null ? null : milestoneText(milestone, ctx)),
		...optional("Epic", epic === undefined ? null : epicText(epic, ctx)),
		...optional("Cycle", cycle === undefined ? null : cycleText(cycle, ctx)),
		...optional("Release", release === undefined ? null : releaseText(release, ctx)),
		// ADR 0031: a shipped issue that is open again shows both facts.
		...optional(
			"Shipped in",
			shippedIn.length === 0
				? null
				: shippedText(
						shippedIn,
						states.find((state) => state.slug === issue.status)?.category !== "done",
					),
		),
		...optional("Priority", issue.priority === null ? null : priorityLabel(issue.priority)),
		...blockedFields(issue),
		...optional("Assignee", issue.assignee),
		...optional("Delegate", issue.delegate),
		...optional(
			"Claimed by",
			claim === null
				? null
				: `${claimLine(claim, ctx)}${claimedPastDelegate(claim, issue.delegate) ? `, not the delegate (${issue.delegate})` : ""}`,
		),
		...optional("Execution", execution === null ? null : liveExecutionLine(execution)),
		...optional("Labels", issue.labels.length === 0 ? null : issue.labels.join(", ")),
		...optional("Estimate", estimateText(issue)),
		...optional("Due", issue.due),
		...optional("Rank", issue.rank ?? null),
		...blockers.map((b, i): [string, string] => [
			i === 0 ? "Waits on" : "",
			blockerText(b, ctx, states),
		]),
		...blocks.map((b, i): [string, string] => [
			i === 0 ? "Blocks" : "",
			blockerText(b, ctx, states),
		]),
		// Related issues and duplicates (ADR 0031), whichever side holds the link.
		...related.map((b, i): [string, string] => [
			i === 0 ? "Related" : "",
			blockerText(b, ctx, states),
		]),
		...optional(
			"Duplicate of",
			duplicateOf === undefined ? null : blockerText(duplicateOf, ctx, states),
		),
		...duplicates.map((b, i): [string, string] => [
			i === 0 ? "Duplicates" : "",
			blockerText(b, ctx, states),
		]),
		// Projects a read across projects couldn't use (ADR 0013): what they wait on or block there isn't known.
		...unread.map((u, i): [string, string] => [
			i === 0 ? "Not read" : "",
			`${u.key ?? u.uid}  ${style.dim(`(unavailable: ${u.path})`)}`,
		]),
		// The children (ADR 0017), with how many are done: `Children  3/12 done` and one line each.
		...(children.length === 0
			? []
			: [
					[
						"Children",
						progress === undefined
							? `${children.length}`
							: `${progress.done}/${progress.total} done`,
					] as [string, string],
					...children.map((c): [string, string] => ["", blockerText(c, ctx, states)]),
				]),
		...documents.map((d, i): [string, string] => [
			i === 0 ? "Documents" : "",
			d.resolved
				? `${d.path}  ${shown(d.title, "")}`
				: `${d.path}  ${style.dim(`(not a document: ${REFUSAL_TEXT[d.reason ?? "missing"]})`)}`,
		]),
		// The plan's revision (ADR 0026); a service older than v0.12 sends none, and an unreadable body has no plan to show.
		...optional(
			"Plan",
			issue.plan === undefined || issue.body === null ? null : planText(issue.plan, ctx),
		),
		// The plan's review state (ADR 0026), from the verified reviews; absent from a service older than v0.12.
		...optional(
			"Review",
			reviews === undefined || reviews.state === "no_plan"
				? null
				: planStateText(reviews.state, ctx),
		),
		...optional("Created", issue.created_at),
		...optional("UID", issue.uid),
		["Project", projectLine(project, ctx)],
		["File", `${issue.file}${issue.revision === null ? "" : `  ${shortRevision(issue.revision)}`}`],
		...(issue.state === "ok"
			? []
			: [
					[
						"State",
						issue.state === "read_only"
							? "read-only: a newer schema, never written by this ShipFR"
							: "invalid: shown as far as it reads, never written until fixed",
					] as [string, string],
				]),
	];
	const heading =
		issue.id === null && issue.title === null
			? fileName(issue.file)
			: `${shown(issue.id, "-")}  ${shown(issue.title, "(no title)")}`;
	const lines = [style.bold(heading), ...labelled(fields, style)];
	for (const section of CRITERIA_SECTIONS) {
		const list = issue.criteria?.[section];
		if (list !== undefined && list.items.length > 0)
			lines.push("", ...criteriaLines(section, list, ctx));
	}
	if (issue.diagnostics.length > 0) {
		lines.push("", style.bold("Problems"), diagnosticLines(issue.diagnostics, ctx));
	}
	const body = issue.body?.trim() ?? "";
	if (body !== "") lines.push("", indent(body));
	// The Git links after the body (ADR 0028): the current one of each target.
	if (gitLinks !== undefined && gitLinks.records > 0) {
		lines.push("", ...issueGitLinkLines(gitLinks, issue.id ?? issue.uid ?? issue.file, ctx));
	}
	// The plan's reviews (ADR 0026), each verified, unverified or stale.
	if (reviews !== undefined && reviews.reviews.length > 0) {
		lines.push("", ...issueReviewLines(reviews, issue.id ?? issue.uid ?? issue.file, ctx, states));
	}
	// Each acceptance criterion's evidence (ADR 0026), when the issue has any record.
	if (evidence !== undefined && evidence.records.length > 0) {
		lines.push("", ...issueEvidenceLines(evidence, issue.id ?? issue.uid ?? issue.file, ctx));
	}
	// Requests to people (ADR 0029): pending, and answered since the live execution started.
	if (requests !== undefined && requests.length > 0) {
		lines.push("", ...requestSummaryLines(requests, ctx));
	}
	// The comments last (ADR 0021): the latest, oldest first.
	if (comments !== undefined && comments.total > 0) {
		lines.push("", ...issueCommentLines(comments, issue.id ?? issue.uid ?? issue.file, ctx));
	}
	return `${lines.join("\n")}\n`;
}

/** A criteria section: its name and progress, then one line per item, a removed one struck and dimmed. */
export function criteriaLines(
	section: CriteriaSection,
	list: CriteriaList,
	ctx: HumanContext,
): string[] {
	const { style } = ctx;
	const width = Math.max(0, ...list.items.map((item) => (item.id ?? "").length));
	return [
		`${style.bold(CRITERIA_SECTION_LABEL[section])}  ${list.checked}/${list.total} checked ${style.dim("(self-reported)")}`,
		...list.items.map((item) => `  ${criterionText(item, width, ctx)}`),
	];
}

function criterionText(item: Criterion, width: number, { style }: HumanContext): string {
	const id = (item.id ?? "").padEnd(width);
	const box = item.checked ? "[x]" : "[ ]";
	if (item.removed) return style.dim(`${box} ${id}  ~~${item.text}~~ (removed)`);
	const text = item.id === null ? `${item.text} ${style.dim("(no ID)")}` : item.text;
	return `${item.checked ? style.ok(box) : box} ${id}  ${text}`;
}

/** `issue deps`: what the issue waits on and blocks, one line each, and the projects that couldn't be read. */
export function issueDeps(
	{ project, issue, blockers, blocks, unread = [] }: IssueDeps,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const name = shown(issue.id, issue.uid ?? "");
	const fields: [string, string][] = [
		...(blockers.length === 0
			? ([["Waits on", "(nothing)"]] as [string, string][])
			: blockers.map((b, i): [string, string] => [i === 0 ? "Waits on" : "", blockerText(b, ctx)])),
		...(blocks.length === 0
			? ([["Blocks", "(nothing)"]] as [string, string][])
			: blocks.map((b, i): [string, string] => [i === 0 ? "Blocks" : "", blockerText(b, ctx)])),
		...unread.map((u, i): [string, string] => [
			i === 0 ? "Not read" : "",
			`${u.key ?? u.uid}  ${style.dim(`(unavailable: ${u.path})`)}`,
		]),
	];
	return `${style.bold(projectLine(project, ctx))}

${style.bold(name)}  ${shown(issue.title, "(no title)")}

${labelled(fields, style).join("\n")}
`;
}

/** One issue an issue waits on or blocks: its ID, title and status, or its UID when it matches no issue. */
export function blockerText(
	b: Blocker,
	{ style }: HumanContext,
	states: readonly WorkflowState[] = [],
): string {
	if (b.project_uid !== undefined) return crossBlockerText(b, { style });
	return b.resolved
		? `${shown(b.id, b.uid)}  ${shown(b.title, "(no title)")}  ${style.dim(`(${statusLabel(b.status, states)})`)}`
		: `${b.uid}  ${style.dim("(no such issue in this project)")}`;
}

/** An issue in another project (ADR 0013): `WEB-7 (Atlas web)`, its title and status, and its disclosure. */
function crossBlockerText(b: Blocker, { style }: Pick<HumanContext, "style">): string {
	const where = b.project_name ?? b.project_key ?? b.project_uid ?? "";
	if (b.resolved) {
		const status = b.status_label ?? b.status ?? "-";
		const archived = b.disclosure === "archived" ? ", archived project" : "";
		return `${shown(b.id, b.uid)} (${where})  ${shown(b.title, "(no title)")}  ${style.dim(`(${status}${archived})`)}`;
	}
	const why =
		b.disclosure === "unavailable"
			? `project ${b.project_key ?? b.project_uid} is unavailable, so it counts as open`
			: b.disclosure === "not_registered"
				? `in project ${b.project_uid}, not registered here, so it counts as open`
				: `no such issue in ${b.project_key ?? b.project_uid}, so it counts as open`;
	return `${b.uid}  ${style.dim(`(${why})`)}`;
}

/** How a dependency edit names an issue: its ID, `WEB-7 (Atlas web)` in another project, or its UID. */
export function blockerName(b: Blocker): string {
	if (!b.resolved) return b.uid;
	const name = shown(b.id, b.uid);
	return b.project_uid === undefined
		? name
		: `${name} (${b.project_name ?? b.project_key ?? b.project_uid})`;
}

/** Why a link is not a document, in a few words. */
const REFUSAL_TEXT: Readonly<Record<DocumentRefusal, string>> = {
	path_form: "its form is refused",
	outside_root: "it leaves the project root",
	outside_mount: "no mount holds it",
	excluded: "excluded",
	not_markdown: "not Markdown",
	missing: "no such document",
	too_large: "too large",
	no_record: "no such record",
	duplicate: "a record ID on more than one document",
};

/** `sha256:3c9a0d41b2e7  (## Plan, line 12)`, or `none` when the body has no plan. */
function planText(plan: IssuePlan | null, { style }: HumanContext): string {
	if (plan === null) return style.dim("none");
	return `${shortRevision(plan.revision)}  ${style.dim(`(## ${plan.section}, line ${plan.line})`)}`;
}

function claimLine(claim: ClaimView, ctx: HumanContext): string {
	return `${holderText(claim)} until ${leaseEnd(claim.expires_at, ctx)}`;
}

export function issueCreate({ project, issue, dry_run }: IssueCreate, ctx: HumanContext): string {
	const { style } = ctx;
	const fields: [string, string][] = [
		["Status", statusLabel(issue.status)],
		...optional(
			"Priority",
			issue.priority === null ? null : fieldValue("priority", issue.priority),
		),
		...optional("Assignee", issue.assignee),
		...optional("Delegate", issue.delegate),
		...optional("Labels", issue.labels.length === 0 ? null : issue.labels.join(", ")),
		...optional("Estimate", issue.estimate === null ? null : estimateValue(issue.estimate)),
		...optional("Due", issue.due),
		...optional("Body", issue.body === null || issue.body === "" ? null : lineCount(issue.body)),
		...optional("Revision", issue.revision === null ? null : shortRevision(issue.revision)),
		["File", issue.file],
	];
	const lines = [
		style.bold(projectLine(project, ctx)),
		"",
		style.bold(
			`${dry_run === true ? "Would create" : "Created"} ${shown(issue.id, issue.uid ?? fileName(issue.file))}  ${shown(issue.title, "(no title)")}`,
		),
		...(dry_run === true
			? [
					"Nothing was written (--dry-run). The ID is the next free one now: another create first would take it.",
				]
			: []),
		...labelled(fields, style),
	];
	if (issue.diagnostics.length > 0) {
		lines.push("", style.bold("Problems"), diagnosticLines(issue.diagnostics, ctx));
	}
	return `${lines.join("\n")}\n`;
}

/**
 * A blocked issue's type, note, next action and who acts next (ADR 0012). Nothing while it isn't blocked: then those
 * keys mean nothing.
 */
function blockedFields(issue: IssueSummary): [string, string][] {
	if (!issue.blocked) return [];
	return [
		[
			"Blocked",
			`${blockedTypeText(issue.blocked_type)}${issue.blocked_reason === null ? "" : `: ${issue.blocked_reason}`}`,
		],
		...optional("Next action", issue.blocked_next_action),
		...optional("Next by", issue.blocked_owner),
	];
}

function issueMarkers(issue: IssueSummary): string[] {
	return [
		...(issue.blocked
			? [issue.blocked_type === null ? "blocked" : `blocked (${issue.blocked_type})`]
			: []),
		...(issue.state === "invalid" ? ["invalid"] : []),
		...(issue.state === "read_only" ? ["read-only"] : []),
	];
}

function estimateText({ estimate }: IssueDetail): string | null {
	return estimate === null ? null : estimateValue(estimate);
}
