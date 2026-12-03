import {
	type AddProjectResult,
	BLOCKED_TYPE_LABEL,
	type BlockedType,
	type Blocker,
	type ClaimsReset,
	type ClaimView,
	CRITERIA_SECTION_LABEL,
	CRITERIA_SECTIONS,
	type CriteriaList,
	type CriteriaSection,
	type Criterion,
	type Diagnostic,
	type DocList,
	type DocMountResult,
	type DocShow,
	type DocumentRefusal,
	type EditableField,
	type Estimate,
	type FieldChange,
	type IndexFileState,
	type IndexRebuild,
	type IndexStatus,
	type IssueClaim,
	type IssueCreate,
	type IssueDetail,
	type IssueEdit,
	type IssueList,
	type IssueShow,
	type IssueStatus,
	type IssueSummary,
	type NextIssue,
	PRIORITY_LABEL,
	type Priority,
	type ProjectDetail,
	type ProjectList,
	type ProjectRef,
	type ProjectState,
	type ProjectSummary,
	READY_EXCLUSIONS,
	type ReadyExclusion,
	type ReadyList,
	type RelocateProjectResult,
	type SearchHit,
	type SearchResult,
	type ServiceStart,
	type ServiceStatus,
	type ServiceStop,
	type ShipfrError,
	SIMPLE_WORKFLOW,
	SOFTWARE_WORKFLOW,
	type TextField,
	type WebOpen,
	type WorkflowState,
	type WorkflowUse,
	type WorkflowView,
	type WorkspaceInfo,
} from "@shipfr/contracts";
import type { Style } from "./style.ts";

/** How human output is rendered: styling, the home folder shown as `~`, and the terminal width on a TTY. */
export interface HumanContext {
	readonly style: Style;
	readonly home: string | undefined;
	/** Set only on a TTY: long titles are cut to fit. */
	readonly width?: number;
	/** The Git worktree the command ran in, when it reached the project's registered checkout from another one. */
	readonly worktree?: string;
}

const STATE_LABEL: Readonly<Record<ProjectState, string>> = {
	ok: "",
	read_only: "read-only",
	invalid: "invalid",
	missing: "missing",
};

export function projectList({ projects }: ProjectList, ctx: HumanContext): string {
	const { style } = ctx;
	if (projects.length === 0) {
		return "No projects registered yet.\nRun `shipfr project add` in a project folder to register it.\n";
	}
	const rows = projects.map((p) => [
		shown(p.key, "-"),
		shown(p.name, "-"),
		issueCount(p.issue_count),
		tilde(p.path, ctx.home),
		STATE_LABEL[p.state],
	]);
	const table = columns([["KEY", "NAME", "ISSUES", "PATH", ""], ...rows]).map((line, index) => {
		if (index === 0) return style.dim(line);
		const project = projects[index - 1];
		return project !== undefined && project.state !== "ok" ? style.warning(line) : line;
	});
	const troubled = projects.filter((p) => p.diagnostics.some((d) => d.severity !== "note"));
	const summary = `${count(projects.length, "project")}${troubled.length > 0 ? `, ${troubled.length} with problems` : ""}`;
	const problems = projects
		.filter((p) => p.diagnostics.length > 0)
		.map((p) => `${style.bold(heading(p, ctx))}\n${diagnosticLines(p.diagnostics, ctx)}`);
	return [
		table.join("\n"),
		"",
		style.dim(summary),
		...(problems.length > 0 ? ["", ...problems] : []),
		"",
	].join("\n");
}

export function projectDetail(project: ProjectDetail, ctx: HumanContext): string {
	const { style } = ctx;
	const revision = project.descriptor.revision;
	const fields: [string, string][] = [
		["Path", tilde(project.path, ctx.home)],
		["UID", project.uid],
		["State", project.state === "ok" ? "ok" : STATE_LABEL[project.state]],
		["Issues", issueCount(project.issue_count)],
		["Added", project.added_at],
		...(project.git === null
			? []
			: [["Home branch", shortRef(project.git.home_branch)] as [string, string]]),
		...(ctx.worktree === undefined
			? []
			: [
					["Worktree", `${tilde(ctx.worktree, ctx.home)} (reaches the queue at Path)`] as [
						string,
						string,
					],
				]),
		...(project.created_at === null ? [] : [["Created", project.created_at] as [string, string]]),
		...(project.description === null
			? []
			: [["Description", project.description] as [string, string]]),
		[
			"Descriptor",
			`${project.descriptor.file}${revision === null ? "" : `  ${shortRevision(revision)}`}`,
		],
	];
	const lines = [style.bold(title(project)), ...labelled(fields, style)];
	if (project.documentation.length > 0) {
		lines.push(
			"",
			style.bold("Documentation"),
			...columns(project.documentation.map((mount) => [mount.key, mount.path])).map(
				(line) => `  ${line}`,
			),
		);
	}
	if (project.diagnostics.length > 0) {
		lines.push("", style.bold("Problems"), diagnosticLines(project.diagnostics, ctx));
	}
	const overview = project.overview?.trim() ?? "";
	if (overview !== "") lines.push("", style.bold("Overview"), indent(overview));
	return `${lines.join("\n")}\n`;
}

export function addResult({ outcome, project }: AddProjectResult, ctx: HumanContext): string {
	const { style } = ctx;
	const path = tilde(project.path, ctx.home);
	const name = style.bold(title(project));
	switch (outcome) {
		case "initialized":
			return `${style.ok("Created")} ${path}/${project.descriptor.file} and registered ${name}\n${labelled([["UID", project.uid]], style).join("\n")}\n`;
		case "registered":
			return `${style.ok("Registered")} ${name}\n${labelled(
				[
					["Path", path],
					["UID", project.uid],
					...(project.state === "read_only"
						? [["State", "read-only: a newer schema, never written by this ShipFR"] as const]
						: []),
				],
				style,
			).join("\n")}\n`;
		case "already_registered":
			return ctx.worktree === undefined
				? `${name} is already registered at ${path}. Nothing changed.\n`
				: `${name} is registered at ${path}. ${tilde(ctx.worktree, ctx.home)} is another Git worktree of its repository, so commands here use that queue. Nothing changed.\n`;
	}
}

export function relocateResult(result: RelocateProjectResult, ctx: HumanContext): string {
	const { style } = ctx;
	const { project } = result;
	const path = tilde(project.path, ctx.home);
	const name = style.bold(title(project));
	if (result.outcome === "already_registered") {
		return `${name} is already registered at ${path}. Nothing changed.\n`;
	}
	const branch = branchChange(result);
	if (result.outcome === "branch_accepted") {
		return `${style.ok("Updated")} ${name} at ${path}\n${labelled(branch, style).join("\n")}\n`;
	}
	const previous = tilde(result.previous_path, ctx.home);
	const checked =
		result.previous_state === "same_folder"
			? `The old path ${previous} now leads to this folder.`
			: result.previous_state === "other_worktree"
				? `${previous} is another Git worktree of the same repository: the queue now lives here.`
				: `The old folder ${previous} no longer holds this project.`;
	return `${style.ok("Relocated")} ${name}\n${labelled(
		[
			["From", previous],
			["To", path],
			["UID", project.uid],
			...branch,
			...(project.state === "read_only"
				? [["State", "read-only: a newer schema, never written by this ShipFR"] as const]
				: []),
		],
		style,
	).join("\n")}\n${checked}\n`;
}

export function workspace(info: WorkspaceInfo, ctx: HumanContext): string {
	const registry = tilde(info.registry_path, ctx.home);
	return `${labelled(
		[
			["Data folder", tilde(info.data_folder, ctx.home)],
			[
				"Registry",
				info.registry_exists
					? registry
					: `${registry} ${ctx.style.dim("(not created yet: the first `shipfr project add` creates it)")}`,
			],
			["Projects", String(info.project_count)],
		],
		ctx.style,
	).join("\n")}\n`;
}

export function failure(error: ShipfrError, ctx: HumanContext): string {
	const { style } = ctx;
	const lines = [`${style.error("error:")} ${error.message} ${style.dim(`(${error.code})`)}`];
	const reasons = error.details?.reasons;
	if (error.code === "workflow.transition_refused" && Array.isArray(reasons)) {
		// Every reason on its own line, under a header without them (ADR 0012).
		const { issue, labels } = (error.details ?? {}) as {
			issue?: string | null;
			labels?: { from: string | null; to: string };
		};
		if (labels !== undefined) {
			const what =
				labels.from === null || issue == null
					? `A new issue can't start in ${labels.to}`
					: `${issue} can't move from ${labels.from} to ${labels.to}`;
			lines[0] = `${style.error("error:")} ${what} ${style.dim(`(${error.code})`)}`;
		}
		for (const reason of reasons as { message: string }[]) lines.push(`  - ${reason.message}`);
		if (labels !== undefined) lines.push("Nothing was written.");
	}
	const diagnostics = error.details?.diagnostics;
	if (Array.isArray(diagnostics) && diagnostics.length > 0) {
		lines.push(diagnosticLines(diagnostics as Diagnostic[], ctx));
	}
	const issues = error.details?.issues;
	if (Array.isArray(issues) && error.code === "workflow.unmapped_status") {
		lines.push(
			...columns(
				(issues as Pick<IssueSummary, "id" | "status" | "title" | "file">[]).map((issue) => [
					shown(issue.id, issue.file),
					shown(issue.status, "-"),
					shown(issue.title, "(no title)"),
				]),
			).map((line) => `  ${line}`),
		);
	}
	const candidates = error.details?.candidates;
	if (Array.isArray(candidates) && error.code === "identity.ambiguous_id") {
		lines.push(
			...columns(
				(candidates as Pick<IssueSummary, "uid" | "id" | "file">[]).map((c) => [
					shown(c.id, "-"),
					c.file,
					shown(c.uid, "-"),
				]),
			).map((line) => `  ${line}`),
		);
	} else if (Array.isArray(candidates)) {
		lines.push(
			...columns(
				(candidates as Pick<ProjectSummary, "key" | "name" | "path" | "uid">[]).map((c) => [
					shown(c.key, "-"),
					shown(c.name, "-"),
					tilde(c.path, ctx.home),
					c.uid,
				]),
			).map((line) => `  ${line}`),
		);
	}
	if (error.hint !== undefined) lines.push(`${style.dim("hint:")} ${error.hint}`);
	return `${lines.join("\n")}\n`;
}

export function warnings(list: readonly Diagnostic[], ctx: HumanContext): string {
	return list
		.map((d) => `${ctx.style.warning("warning:")} ${d.message} ${ctx.style.dim(`(${d.code})`)}\n`)
		.join("");
}

export function issueList(list: IssueList, ctx: HumanContext): string {
	const { style } = ctx;
	const { issues, total, status_filter: filter } = list;
	const header = style.bold(projectLine(list.project, ctx));
	const label = (status: IssueStatus | null): string => statusLabel(status, list.states);
	const filterText = filter === null ? "" : ` (${filter.map((s) => label(s)).join(", ")})`;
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

	const markers = issues.map((issue) => issueMarkers(issue).join(", "));
	const cells = issues.map((issue, i) => [
		shown(issue.id, "-"),
		label(issue.status),
		issue.priority === null ? "-" : priorityLabel(issue.priority),
		issue.title ?? fileName(issue.file),
		markers[i] ?? "",
	]);
	const head = ["ID", "STATUS", "PRIORITY", "TITLE", ""];
	fitTitles(head, cells, ctx.width);
	const table = columns([head, ...cells]).map((line, index) => {
		if (index === 0) return style.dim(line);
		const issue = issues[index - 1];
		return issue !== undefined && issue.state !== "ok" ? style.warning(line) : line;
	});

	const troubled = issues.filter((issue) => issue.diagnostics.some((d) => d.severity !== "note"));
	const filtered = filter !== null || list.blocked_filter !== null;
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

/** The line under a page that isn't the last: how to get the next one (SHIP-273.2). */
function moreLines(cursor: string | null, shownCount: number, ctx: HumanContext): string[] {
	if (cursor === null) return [];
	return [
		ctx.style.dim(
			`${shownCount} shown. For the next page, run the same command with --cursor ${cursor}`,
		),
	];
}

export function issueShow(
	{ project, issue, blockers, blocks, documents, claim, states }: IssueShow,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const fields: [string, string][] = [
		["Status", statusLabel(issue.status, states)],
		...optional("Priority", issue.priority === null ? null : priorityLabel(issue.priority)),
		...blockedFields(issue),
		...optional("Assignee", issue.assignee),
		...optional("Claimed by", claim === null ? null : claimLine(claim)),
		...optional("Labels", issue.labels.length === 0 ? null : issue.labels.join(", ")),
		...optional("Estimate", estimateText(issue)),
		...optional("Due", issue.due),
		...blockers.map((b, i): [string, string] => [
			i === 0 ? "Waits on" : "",
			blockerText(b, ctx, states),
		]),
		...blocks.map((b, i): [string, string] => [
			i === 0 ? "Blocks" : "",
			blockerText(b, ctx, states),
		]),
		...documents.map((d, i): [string, string] => [
			i === 0 ? "Documents" : "",
			d.resolved
				? `${d.path}  ${shown(d.title, "")}`
				: `${d.path}  ${style.dim(`(not a document: ${REFUSAL_TEXT[d.reason ?? "missing"]})`)}`,
		]),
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
	return `${lines.join("\n")}\n`;
}

/** A criteria section: its name and progress, then one line per item, a removed one struck and dimmed. */
function criteriaLines(section: CriteriaSection, list: CriteriaList, ctx: HumanContext): string[] {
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

/** One issue an issue waits on or blocks: its ID, title and status, or its UID when it matches no issue. */
function blockerText(
	b: Blocker,
	{ style }: HumanContext,
	states: readonly WorkflowState[] = [],
): string {
	return b.resolved
		? `${shown(b.id, b.uid)}  ${shown(b.title, "(no title)")}  ${style.dim(`(${statusLabel(b.status, states)})`)}`
		: `${b.uid}  ${style.dim("(no such issue in this project)")}`;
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
	const label = (b: Blocker): string => (b.resolved ? shown(b.id, b.uid) : b.uid);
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

export function issueEdit(result: IssueEdit, ctx: HumanContext): string {
	const { style } = ctx;
	const { issue } = result;
	const name = shown(issue.id, issue.uid ?? fileName(issue.file));
	const header = style.bold(projectLine(result.project, ctx));
	if (result.change === "unchanged") {
		return `${header}

${name} already has these values; nothing written.
${labelled([["Revision", shortRevision(result.revision)]], style).join("\n")}
`;
	}
	const fields: [string, string][] = [
		...result.changes.map((change): [string, string] => {
			const [previous, value] = changeValues(change);
			return [FIELD_LABEL[change.field], `${previous} -> ${style.ok(value)}`];
		}),
		[
			"Revision",
			`${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
		],
		["File", issue.file],
	];
	return `${header}

${style.bold(`${name}  ${shown(issue.title, "(no title)")}`)}
${labelled(fields, style).join("\n")}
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

${name} can move from ${from} to ${style.ok(to)}. Nothing was written (--check).
${labelled([["Revision", shortRevision(result.revision)]], style).join("\n")}
`;
	}
	const others = result.changes.filter((change) => change.field !== "status");
	const fields: [string, string][] = [
		...others.map((change): [string, string] => {
			const [previous, value] = changeValues(change);
			return [FIELD_LABEL[change.field], `${previous} -> ${style.ok(value)}`];
		}),
		...(move.override === null
			? []
			: [
					[
						"Override",
						`${move.override.reason}${move.override.actor === null ? "" : style.dim(` (by ${move.override.actor})`)}`,
					] as [string, string],
				]),
		[
			"Revision",
			`${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
		],
		["File", issue.file],
	];
	return `${header}

${style.bold(`${name}  ${shown(issue.title, "(no title)")}`)}
Moved from ${from} to ${style.ok(to)}${move.override === null ? "" : style.warning(", skipping the workflow's rules")}.
${labelled(fields, style).join("\n")}
`;
}

const SKIP_REASON: Readonly<Record<DocList["skipped"][number]["reason"], string>> = {
	too_large: "larger than 1 MiB",
	not_markdown: "not UTF-8 text",
	outside_mount: "a link out of its mount",
};

/** `doc list`: the mounts, then every document by path with its title; skipped files last. */
export function docList(list: DocList, ctx: HumanContext): string {
	const { style } = ctx;
	const header = style.bold(projectLine(list.project, ctx));
	if (list.mounts.length === 0) {
		return `${header}

Nothing is mounted. Mount a folder or a Markdown file with \`shipfr doc mount <path>\`, such as \`shipfr doc mount docs\`.
`;
	}
	const mountRows = list.mounts.map((mount) => [
		mount.key,
		mount.path,
		mount.state === "ok"
			? count(mount.document_count, "document")
			: style.warning(mount.state.replace("_", " ")),
	]);
	const lines = [
		header,
		"",
		style.bold("Mounts"),
		...columns(mountRows).map((line) => `  ${line}`),
	];
	if (list.documents.length === 0) {
		lines.push("", "No documents.");
	} else {
		const cells = list.documents.map((document) => [document.path, document.title]);
		const head = ["PATH", "TITLE"];
		lines.push(
			"",
			...columns([head, ...cells]).map((line, i) => (i === 0 ? style.dim(line) : line)),
		);
		if (list.next_cursor !== null) {
			lines.push("", ...moreLines(list.next_cursor, list.documents.length, ctx));
		}
	}
	if (list.skipped.length > 0) {
		lines.push(
			"",
			style.bold("Skipped"),
			...columns(list.skipped.map((file) => [file.path, SKIP_REASON[file.reason]])).map(
				(line) => `  ${style.warning(line)}`,
			),
		);
	}
	return `${lines.join("\n")}\n`;
}

/** `search`: one line per hit (what it is and its title), the snippet under it, and how many there are. */
export function searchResult(result: SearchResult, ctx: HumanContext): string {
	const { style } = ctx;
	if (result.hits.length === 0) {
		const where =
			result.scope === "workspace"
				? `${count(result.projects.length, "project")}`
				: (result.projects[0]?.key ?? result.projects[0]?.path ?? "the project");
		return `No matches for ${JSON.stringify(result.query)} in ${where}.\n`;
	}
	const workspace = result.scope === "workspace";
	const lines: string[] = [];
	for (const hit of result.hits) {
		const where =
			hit.kind === "issue"
				? (hit.id ?? hit.file)
				: workspace
					? `${hit.project.key ?? hit.project.name ?? "?"}:${hit.path}`
					: hit.path;
		const title = hit.title ?? "(no title)";
		const tag =
			hit.match === "text" ? "" : `  ${style.dim(hit.match === "id" ? "(the ID)" : "(the path)")}`;
		lines.push(`${style.bold(where)}  ${title}${tag}`);
		if (hit.snippet !== "") lines.push(`    ${marked(hit.snippet, hit.highlights, style)}`);
	}
	const shown = result.offset + result.hits.length;
	const more =
		shown < result.total
			? `, ${result.offset + 1} to ${shown} shown; --offset ${shown} for more`
			: "";
	lines.push("", style.dim(`${count(result.total, "match", "matches")}${more}.`));
	return `${lines.join("\n")}\n`;
}

/** `index status`: the file, then one line per project. */
export function indexStatus(status: IndexStatus, ctx: HumanContext): string {
	const { style } = ctx;
	const lines = [
		style.bold("Search index"),
		...labelled(
			[
				["File", tilde(status.file.path, ctx.home)],
				["State", INDEX_FILE_STATE[status.file.state]],
				...(status.file.size === null
					? []
					: ([["Size", `${status.file.size} bytes`]] as [string, string][])),
				...(status.fts5 ? [] : ([["FTS5", "missing: search can't run"]] as [string, string][])),
			],
			style,
		),
	];
	if (status.projects.length === 0) {
		lines.push("", "No projects are registered.");
	} else {
		const rows = status.projects.map((view) => [
			title(view.project),
			view.state === "fresh" ? style.ok(view.state) : style.warning(view.state),
			count(view.issues, "issue"),
			count(view.documents, "document"),
			view.out_of_date === 0 ? "" : `${view.out_of_date} out of date`,
		]);
		lines.push(
			"",
			...columns([["PROJECT", "STATE", "ISSUES", "DOCUMENTS", ""], ...rows]).map((line, i) =>
				i === 0 ? style.dim(line) : line,
			),
		);
	}
	return `${lines.join("\n")}\n`;
}

/** `index rebuild`: what was indexed, and how long it took. */
export function indexRebuild(rebuild: IndexRebuild, ctx: HumanContext): string {
	const { style } = ctx;
	const where = rebuild.index === "memory" ? "in memory" : tilde(rebuild.file.path, ctx.home);
	const lines = [`Rebuilt the search index ${where} in ${rebuild.took_ms} ms.`];
	for (const { project, issues, documents } of rebuild.projects) {
		lines.push(
			`  ${style.bold(title(project))}  ${count(issues, "issue")}, ${count(documents, "document")}`,
		);
	}
	return `${lines.join("\n")}\n`;
}

const INDEX_FILE_STATE: Readonly<Record<IndexFileState, string>> = {
	ok: "ok",
	missing: "not made yet: the next search makes it",
	older: "an earlier version's: the next search builds it again",
	newer: "a newer ShipFR's: searches use an index in memory",
	damaged: "damaged: the next search replaces it",
	foreign: "not ShipFR's: searches use an index in memory until it is moved away",
	not_a_file: "not a regular file: searches use an index in memory",
	unreadable: "can't be read: searches use an index in memory",
};

/** A snippet with its matches in bold. */
function marked(
	text: string,
	highlights: SearchHit["highlights"],
	style: HumanContext["style"],
): string {
	let out = "";
	let at = 0;
	for (const [start, end] of highlights) {
		out += text.slice(at, start) + style.bold(text.slice(start, end));
		at = end;
	}
	return out + text.slice(at);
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
};

/** `doc show`: the title, where it is, the issues that link to it, then the body as written. */
export function docShow({ project, document, linked_issues }: DocShow, ctx: HumanContext): string {
	const { style } = ctx;
	const fields: [string, string][] = [
		["Path", `${document.path}  ${shortRevision(document.revision)}`],
		["Mount", document.mount],
		["Project", projectLine(project, ctx)],
		["Modified", document.modified_at],
		...(linked_issues.length === 0
			? [["Linked issues", style.dim("(none)")] as [string, string]]
			: linked_issues.map((issue, i): [string, string] => [
					i === 0 ? "Linked issues" : "",
					`${shown(issue.id, issue.uid ?? fileName(issue.file))}  ${shown(issue.title, "(no title)")}  ${style.dim(`(${statusLabel(issue.status)})`)}`,
				])),
	];
	const lines = [style.bold(document.title), ...labelled(fields, style)];
	if (document.diagnostics.length > 0) {
		lines.push("", style.bold("Problems"), diagnosticLines(document.diagnostics, ctx));
	}
	const body = document.body.trim();
	if (body !== "") lines.push("", indent(body));
	return `${lines.join("\n")}\n`;
}

/** `doc mount` and `doc unmount`: what changed in the descriptor. */
export function docMount(result: DocMountResult, ctx: HumanContext): string {
	const { style } = ctx;
	const { mount } = result;
	const fields: [string, string][] = [
		["Key", mount.key],
		["Path", mount.path],
		...optional("Exclude", mount.exclude.length === 0 ? null : mount.exclude.join(", ")),
		...optional("Landing", mount.landing),
		[
			"Revision",
			`${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
		],
	];
	const what =
		result.change === "mounted"
			? `Mounted ${mount.path} as \`${mount.key}\` in .shipfr/project.md.`
			: `Unmounted \`${mount.key}\` from .shipfr/project.md; ${mount.path} is untouched.`;
	return `${style.bold(projectLine(result.project, ctx))}

${style.ok(what)}
${labelled(fields, style).join("\n")}
`;
}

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

/** What `issue claim`, `renew`, `release` and `revoke` did; `asked` names the command for a call that did nothing. */
export function issueClaim(
	{ project, issue, change, claim }: IssueClaim,
	asked: "claim" | "renew" | "release" | "revoke",
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const name = shown(issue.id, issue.uid);
	const said: Record<IssueClaim["change"], string> = {
		claimed: `Claimed ${name}`,
		renewed: `Renewed the claim on ${name}`,
		released: `Released ${name}`,
		revoked: `Revoked the claim on ${name}`,
		none: "",
	};
	const title = shown(issue.title, "(no title)");
	const headline =
		change === "none"
			? `${name}  ${title} is not claimed; nothing to ${asked}`
			: `${said[change]}  ${title}`;
	const fields: [string, string][] =
		claim === null
			? []
			: [
					["Claimed by", `${claim.actor} (${claim.via})`],
					["Until", claim.expires_at],
					["Generation", String(claim.generation)],
				];
	return `${[
		style.bold(projectLine(project, ctx)),
		"",
		style.bold(headline),
		...labelled(fields, style),
	].join("\n")}\n`;
}

/** The next ready issue (ADR 0013): the one to start, and the claim taken on it with `--claim`. */
export function nextIssue({ project, issue, claim }: NextIssue, ctx: HumanContext): string {
	const { style } = ctx;
	const fields: [string, string][] = [
		["Status", issue.status_label],
		["Priority", issue.priority === null ? "-" : priorityLabel(issue.priority)],
		["Revision", issue.revision],
	];
	if (claim !== null) {
		fields.push(["Claimed by", `${claim.actor} (${claim.via})`], ["Until", claim.expires_at]);
	}
	const headline =
		claim === null ? `Next: ${issue.id}  ${issue.title}` : `Claimed ${issue.id}  ${issue.title}`;
	const after =
		claim === null
			? `Claim it with \`shipfr issue next --claim\` (or \`shipfr issue claim ${issue.id}\`).`
			: `The status is unchanged: move it when you start, such as \`shipfr issue move ${issue.id} --to in_progress\`.`;
	return `${[
		style.bold(projectLine(project, ctx)),
		"",
		style.bold(headline),
		...labelled(fields, style),
		"",
		style.dim(after),
	].join("\n")}\n`;
}

export function claimsReset(
	{ project, epoch, ended, reset_at }: ClaimsReset,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const headline =
		ended === 0
			? "Reset the claims: none was live"
			: `Reset the claims: ${ended} live ${ended === 1 ? "claim" : "claims"} ended`;
	return `${[
		style.bold(projectLine(project, ctx)),
		"",
		style.bold(headline),
		...labelled(
			[
				["Epoch", String(epoch)],
				["At", reset_at],
			],
			style,
		),
		"Agents that held one claim it again before changing an issue's status.",
	].join("\n")}\n`;
}

function claimLine(claim: ClaimView): string {
	return `${claim.actor} (${claim.via}) until ${claim.expires_at}`;
}

export function issueCreate({ project, issue }: IssueCreate, ctx: HumanContext): string {
	const { style } = ctx;
	const fields: [string, string][] = [
		["Status", statusLabel(issue.status)],
		...optional(
			"Priority",
			issue.priority === null ? null : fieldValue("priority", issue.priority),
		),
		...optional("Assignee", issue.assignee),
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
			`Created ${shown(issue.id, issue.uid ?? fileName(issue.file))}  ${shown(issue.title, "(no title)")}`,
		),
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

/** `Decision`, or `Type unspecified` for a v1 file without one. */
function blockedTypeText(type: string | null): string {
	if (type === null) return "Type unspecified";
	return Object.hasOwn(BLOCKED_TYPE_LABEL, type) ? BLOCKED_TYPE_LABEL[type as BlockedType] : type;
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
	status: "Status",
	blocked: "Blocked",
	blocked_type: "Blocked type",
	blocked_reason: "Blocked reason",
	blocked_owner: "Next by",
	blocked_next_action: "Next action",
	priority: "Priority",
	assignee: "Assignee",
	labels: "Labels",
	estimate: "Estimate",
	due: "Due",
	blocked_by: "Waits on",
	documents: "Documents",
	body: "Body",
};

/** A change's old and new value as `issue edit` shows them; the body by its number of lines. */
function changeValues(change: FieldChange): [string, string] {
	switch (change.field) {
		case "labels":
		case "documents":
		case "blocked_by":
			return [labelsText(change.previous), labelsText(change.value)];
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

/** A text field's value: the status or priority label, a quoted title. */
function fieldValue(field: TextField, value: string | null): string {
	if (value === null) return "(none)";
	switch (field) {
		case "title":
			return JSON.stringify(value);
		case "status":
			return statusLabel(value);
		case "priority":
			return priorityLabel(value);
		case "blocked_type":
			return blockedTypeText(value);
		default:
			return value;
	}
}

function labelsText(labels: readonly string[]): string {
	return labels.length === 0 ? "(none)" : labels.join(", ");
}

/** The singular of each stored unit, for a value of exactly 1. The files and `--json` keep the plural slug. */
const UNIT_OF_ONE: ReadonlyMap<string, string> = new Map([
	["points", "point"],
	["hours", "hour"],
	["days", "day"],
]);

function estimateValue(estimate: Estimate | null): string {
	if (estimate === null) return "(none)";
	const unit =
		estimate.value === 1 ? (UNIT_OF_ONE.get(estimate.unit) ?? estimate.unit) : estimate.unit;
	return `${estimate.value} ${unit}`;
}

/** `12 lines`, `1 line` or `empty`: a final line break ends the last line rather than starting another. */
function lineCount(text: string): string {
	if (text === "") return "empty";
	const lines = text.split(/\r?\n/).length - (/\n$/.test(text) ? 1 : 0);
	return lines === 1 ? "1 line" : `${lines} lines`;
}

/** One line per diagnostic: severity, line, message and code, indented under its file or project. */
function diagnosticLines(diagnostics: readonly Diagnostic[], ctx: HumanContext): string {
	const { style } = ctx;
	return diagnostics
		.map((d) => {
			const severity = d.severity.padEnd(7);
			const painted =
				d.severity === "error"
					? style.error(severity)
					: d.severity === "warning"
						? style.warning(severity)
						: style.dim(severity);
			const where = (d.line === undefined ? "" : `line ${d.line}`).padEnd(8);
			return `  ${painted} ${where} ${d.message} ${style.dim(`(${d.code})`)}`;
		})
		.join("\n");
}

function projectLine(project: ProjectRef, ctx: HumanContext): string {
	const state = project.state === "ok" ? "" : `  ${STATE_LABEL[project.state]}`;
	const from =
		ctx.worktree === undefined ? "" : `  (from worktree ${tilde(ctx.worktree, ctx.home)})`;
	return `${title(project)}  ${tilde(project.path, ctx.home)}${state}${from}`;
}

/** `refs/heads/main` as people say it: `main`. */
function shortRef(ref: string): string {
	return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
}

/** The home-branch lines of a relocation: the branch it records now, and the one before when it changed. */
function branchChange(result: RelocateProjectResult): (readonly [string, string])[] {
	const now = result.project.git;
	if (now === null && result.previous_home_branch === null) return [];
	const lines: (readonly [string, string])[] = [
		[
			"Home branch",
			now === null ? "none (no longer in a Git repository)" : shortRef(now.home_branch),
		],
	];
	if (result.previous_home_branch !== null) {
		lines.push(["Was", shortRef(result.previous_home_branch)]);
	}
	return lines;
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

/**
 * A status's label: from the project's states when the result carries them, else from the presets (results that
 * don't carry the states), else the slug as written.
 */
function statusLabel(status: IssueStatus | null, states: readonly WorkflowState[] = []): string {
	if (status === null) return "-";
	for (const list of [states, SIMPLE_WORKFLOW.states, SOFTWARE_WORKFLOW.states]) {
		const state = list.find((s) => s.slug === status);
		if (state !== undefined) return state.label;
	}
	return status;
}

/** A priority's label; any other text (only from a broken file) as written. */
function priorityLabel(priority: string): string {
	return Object.hasOwn(PRIORITY_LABEL, priority) ? PRIORITY_LABEL[priority as Priority] : priority;
}

function issueCount(n: number | null): string {
	return n === null ? "-" : String(n);
}

function estimateText({ estimate }: IssueDetail): string | null {
	return estimate === null ? null : estimateValue(estimate);
}

function optional(label: string, value: string | null): [string, string][] {
	return value === null ? [] : [[label, value]];
}

function fileName(file: string): string {
	return file.slice(file.lastIndexOf("/") + 1);
}

/** Cuts the title column (index 3) so each row fits `width`, keeping at least 16 characters of it. */
function fitTitles(head: readonly string[], rows: string[][], width: number | undefined): void {
	if (width === undefined) return;
	const widthOf = (i: number): number =>
		Math.max(head[i]?.length ?? 0, ...rows.map((row) => row[i]?.length ?? 0));
	const before = widthOf(0) + widthOf(1) + widthOf(2) + 6;
	for (const row of rows) {
		const marker = row[4] ?? "";
		const room = Math.max(16, width - before - (marker === "" ? 0 : marker.length + 2));
		const text = row[3] ?? "";
		if (text.length > room) row[3] = `${text.slice(0, room - 1)}\u2026`;
	}
}

function title(project: Pick<ProjectSummary, "key" | "name">): string {
	return `${shown(project.key, "(no key)")}  ${shown(project.name, "(no name)")}`;
}

function heading(project: ProjectSummary, ctx: HumanContext): string {
	const path = tilde(project.path, ctx.home);
	return project.key === null ? path : `${project.key}  ${path}`;
}

function labelled(fields: readonly (readonly [string, string])[], style: Style): string[] {
	const width = Math.max(...fields.map(([label]) => label.length));
	return fields.map(([label, value]) => `${style.dim(label.padEnd(width))}  ${value}`);
}

/** Left-aligned columns two spaces apart, without trailing spaces. */
function columns(rows: readonly (readonly string[])[]): string[] {
	const widths: number[] = [];
	for (const row of rows) {
		row.forEach((cell, i) => {
			widths[i] = Math.max(widths[i] ?? 0, cell.length);
		});
	}
	return rows.map((row) =>
		row
			.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i] ?? 0)))
			.join("  ")
			.trimEnd(),
	);
}

function indent(text: string): string {
	return text
		.split(/\r?\n/)
		.map((line) => (line === "" ? "" : `  ${line}`))
		.join("\n");
}

export function webOpen(open: WebOpen, ctx: HumanContext): string {
	const project =
		open.project === null
			? ""
			: ` (${open.project.name ?? open.project.key ?? open.project.uid}${open.project.key === null || open.project.name === null ? "" : `, ${open.project.key}`})`;
	const started = open.started
		? `${ctx.style.ok("Started")} the ShipFR service at ${open.address}.\n`
		: "";
	if (open.opened)
		return `${started}${ctx.style.ok("Opened")} ShipFR${project} in your browser at ${open.address}/.\n`;
	return `${started}Open this link in your browser to sign in to ShipFR${project}. It works once, within 60 s:\n${open.url}\n`;
}

export function serviceStart({ outcome, status }: ServiceStart, ctx: HumanContext): string {
	const where = `${status.address ?? "?"} (pid ${status.pid ?? "?"})`;
	return outcome === "started"
		? `${ctx.style.ok("Started")} the ShipFR service at ${where}.\nCommands now go through it; \`shipfr service stop\` stops it.\n`
		: `The ShipFR service is already running at ${where}. Nothing changed.\n`;
}

export function serviceStatus(status: ServiceStatus, ctx: HumanContext): string {
	const { style } = ctx;
	if (!status.running) {
		const stale = status.stale
			? `\n${style.dim("A stopped service left files behind; the next `shipfr service start` or `stop` removes them.")}`
			: "";
		return `The ShipFR service is not running. Commands run in-process.${stale}\n`;
	}
	return `${labelled(
		[
			["Status", style.ok("running")],
			["Address", status.address ?? "-"],
			["PID", String(status.pid ?? "-")],
			["Version", status.version ?? "-"],
			[
				"Started",
				`${status.started_at ?? "-"}${status.uptime_seconds === null ? "" : ` (up ${duration(status.uptime_seconds)})`}`,
			],
			["Requests", String(status.requests ?? 0)],
			["Data folder", tilde(status.data_folder, ctx.home)],
		],
		style,
	).join("\n")}\n`;
}

export function serviceStop(result: ServiceStop, ctx: HumanContext): string {
	const removed = result.removed_stale
		? `\n${ctx.style.dim("Removed the files a stopped service left behind.")}`
		: "";
	return result.outcome === "stopped"
		? `${ctx.style.ok("Stopped")} the ShipFR service (pid ${result.pid ?? "?"}).${removed}\n`
		: `The ShipFR service is not running. Nothing to stop.${removed}\n`;
}

/** `3d 4h`, `2h 5m`, `5m 3s` or `12s`: the two largest units. */
function duration(seconds: number): string {
	const units: [string, number][] = [
		["d", 86_400],
		["h", 3_600],
		["m", 60],
		["s", 1],
	];
	const parts: string[] = [];
	let rest = Math.max(0, Math.floor(seconds));
	for (const [unit, size] of units) {
		const n = Math.floor(rest / size);
		rest -= n * size;
		if (n > 0 || (parts.length > 0 && parts.length < 2)) parts.push(`${n}${unit}`);
		if (parts.length === 2) break;
	}
	return parts.length === 0 ? "0s" : parts.join(" ");
}

/** A value from a file, or a placeholder when it is missing or empty. */
function shown(value: string | null, placeholder: string): string {
	return value === null || value.trim() === "" ? placeholder : value;
}

function count(n: number, noun: string, plural = `${noun}s`): string {
	return `${n} ${n === 1 ? noun : plural}`;
}

function shortRevision(revision: string): string {
	return revision.replace(/^(sha256:[0-9a-f]{12})[0-9a-f]+$/, "$1");
}

/** Shows a path under the home folder as `~/...`. */
export function tilde(path: string, home: string | undefined): string {
	if (home === undefined || home === "" || home === "/") return path;
	if (path === home) return "~";
	const prefix = home.endsWith("/") ? home : `${home}/`;
	return path.startsWith(prefix) ? `~/${path.slice(prefix.length)}` : path;
}
