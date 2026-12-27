import type {
	AddProjectResult,
	CheckoutDifferences,
	DetachCheckoutResult,
	ProjectArchiveResult,
	ProjectDetail,
	ProjectList,
	ProjectSummary,
	ProjectUnregisterResult,
	RelocateProjectResult,
	ShipfrError,
	WorkspaceInfo,
} from "@shipfr/contracts";
import { repositoryPlace } from "./binding.ts";
import {
	columns,
	count,
	DESCRIPTOR_FILE,
	diagnosticLines,
	type HumanContext,
	indent,
	labelled,
	STATE_LABEL,
	shortRevision,
	shown,
	shownIn,
	tilde,
	title,
} from "./format.ts";
import { printable } from "./plain.ts";

// Human output of the project commands and `workspace`.

export function projectList({ projects, home }: ProjectList, ctx: HumanContext): string {
	const { style } = ctx;
	if (projects.length === 0) {
		return "No projects registered yet.\nRun `shipfr project create KEY` to make one in the home, or `shipfr project add` in a project folder to register it.\n";
	}
	const rows = projects.map((p) => [
		shown(p.key, "-"),
		shown(p.name, "-"),
		issueCount(p.issue_count),
		p.location,
		tilde(p.path, ctx.home),
		marks(p),
	]);
	const table = columns([["KEY", "NAME", "ISSUES", "IN", "PATH", ""], ...rows]).map(
		(line, index) => {
			if (index === 0) return style.dim(line);
			const project = projects[index - 1];
			if (project === undefined) return line;
			if (project.state !== "ok") return style.warning(line);
			return archivedAt(project) === null ? line : style.dim(line);
		},
	);
	const troubled = projects.filter((p) => p.diagnostics.some((d) => d.severity !== "note"));
	const inHome = projects.filter((p) => p.location === "home").length;
	const archived = projects.filter((p) => archivedAt(p) !== null).length;
	const summary = `${count(projects.length, "project")}, ${inHome} in the home (${tilde(home.path, ctx.home)})${archived > 0 ? `, ${archived} archived` : ""}${troubled.length > 0 ? `, ${troubled.length} with problems` : ""}`;
	const problems = projects
		.filter((p) => p.diagnostics.length > 0)
		.map((p) => `${style.bold(problemHeading(p, ctx))}\n${diagnosticLines(p.diagnostics, ctx)}`);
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
		...(archivedAt(project) === null
			? []
			: [
					["Archived", `${archivedAt(project)} (read only: unarchive to work in it)`] as [
						string,
						string,
					],
				]),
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
		...(ctx.checkout === undefined
			? []
			: [
					[
						"Checkout",
						`${tilde(ctx.checkout, ctx.home)} (attached: reaches the queue at Path)`,
					] as [string, string],
				]),
		...((project.forked_from ?? []).length === 0
			? []
			: [
					[
						"Forked from",
						(project.forked_from ?? []).map((from) => `${from.uid} (${from.at})`).join(", "),
					] as [string, string],
				]),
		...(ctx.binding === undefined
			? []
			: [
					[
						"Reached",
						`through bound repository ${ctx.binding.key}, ${tilde(ctx.binding.root, ctx.home)}`,
					] as [string, string],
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
	const repositories = project.repositories ?? [];
	if (repositories.length > 0) {
		lines.push(
			"",
			style.bold("Repositories"),
			...columns(
				repositories.map((repository) => [
					repository.key,
					repository.remote ?? "no remote",
					repository.path_base ?? "whole repository",
					repositoryPlace(repository, ctx),
				]),
			).map((line) => `  ${line}`),
		);
	}
	const checkouts = project.checkouts ?? [];
	if (checkouts.length > 0) {
		lines.push(
			"",
			style.bold("Checkouts"),
			...columns(
				checkouts.map((checkout) => [
					tilde(checkout.path, ctx.home),
					`attached ${checkout.added_at}`,
				]),
			).map((line) => `  ${line}`),
		);
	}
	if (project.diagnostics.length > 0) {
		lines.push("", style.bold("Problems"), diagnosticLines(project.diagnostics, ctx));
	}
	const overview = project.overview?.trim() ?? "";
	if (overview !== "") lines.push("", style.bold("Overview"), indent(overview));
	return `${lines.join("\n")}\n`;
}

export function addResult(result: AddProjectResult, ctx: HumanContext): string {
	const { outcome, project } = result;
	const { style } = ctx;
	const path = tilde(project.path, ctx.home);
	const name = style.bold(title(project));
	switch (outcome) {
		case "initialized":
			return `${style.ok("Created")} ${shownIn(path, project.descriptor.file)} and registered ${name}\n${labelled([["UID", project.uid]], style).join("\n")}\n`;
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
			return ctx.worktree !== undefined
				? `${name} is registered at ${path}. ${tilde(ctx.worktree, ctx.home)} is another Git worktree of its repository, so commands here use that queue. Nothing changed.\n`
				: result.checkout !== undefined
					? `${name} is registered at ${path}. ${tilde(result.checkout, ctx.home)} is attached as another checkout of it, so commands here use that queue. Nothing changed.\n`
					: `${name} is already registered at ${path}. Nothing changed.\n`;
		case "attached": {
			const here = tilde(result.checkout ?? "", ctx.home);
			const count = (result.differs?.paths.length ?? 0) + (result.differs?.more ?? 0);
			return `${style.ok("Attached")} ${here} as another checkout of ${name}\n${labelled(
				[
					["Queue", path],
					["UID", project.uid],
					...(result.differs === undefined
						? [["Ignored", "its .shipfr/, which couldn't be compared"] as const]
						: count === 0
							? []
							: [
									[
										"Ignored",
										`${count} ${count === 1 ? "file" : "files"} in its .shipfr/ that ${count === 1 ? "differs" : "differ"}`,
									] as const,
								]),
				],
				style,
			).join(
				"\n",
			)}\nCommands in ${here} read and write the issues at ${path}. Undo with \`shipfr project detach\`.\n`;
		}
		case "forked":
			return `${style.ok("Forked")} ${name}: a new project with its own issues from here on\n${labelled(
				[
					["Path", path],
					["UID", project.uid],
					["Forked from", result.forked_from?.uid ?? ""],
				],
				style,
			).join(
				"\n",
			)}\nOnly ${project.descriptor.file} changed. It keeps the key ${project.key ?? ""}: name it by its path or UID with --project.\n`;
	}
}

/**
 * The question `project add` asks at a terminal in a copy (ADR 0034), from `project.copy_found`'s details, with how
 * many files of the copy's `.shipfr/` would be ignored if it is attached.
 */
export function copyQuestion(asked: ShipfrError, ctx: HumanContext): string {
	const error = printable(asked);
	const details = (error.details ?? {}) as {
		key?: string | null;
		uid?: string;
		registered_path?: string;
		path?: string;
		differs?: CheckoutDifferences;
	};
	const key = details.key ?? "the project";
	const count = (details.differs?.paths.length ?? 0) + (details.differs?.more ?? 0);
	const differ =
		details.differs === undefined
			? `\n   ${ctx.style.dim("(its .shipfr/ couldn't be compared; it would be ignored)")}`
			: count === 0
				? ""
				: `\n   ${ctx.style.dim(`(${count} ${count === 1 ? "file" : "files"} in its .shipfr/ ${count === 1 ? "differs" : "differ"} and would be ignored)`)}`;
	return [
		`${key} (uid ${details.uid ?? ""}) is registered at ${tilde(details.registered_path ?? "", ctx.home)}, which still holds it.`,
		`Is ${tilde(details.path ?? "", ctx.home)}`,
		`  1) another checkout of ${key}, sharing its issues, or${differ}`,
		"  2) a fork: a new project with its own issues from here on?",
		"Answer 1 or 2: ",
	].join("\n");
}

/** The question `project relocate` asks at a terminal before an attached checkout's files become the queue. */
export function differencesQuestion(asked: ShipfrError, ctx: HumanContext): string {
	const error = printable(asked);
	const differs = (error.details?.differs ?? { paths: [], more: 0 }) as CheckoutDifferences;
	const shown = differs.paths.map((path) => `  ${path}`);
	const more = differs.more === 0 ? [] : [ctx.style.dim(`  and ${differs.more} more`)];
	return [error.message, ...shown, ...more, "Make this checkout's files the queue? [y/N] "].join(
		"\n",
	);
}

/** What `project detach` did (ADR 0034). */
export function detachResult(result: DetachCheckoutResult, ctx: HumanContext): string {
	const name = ctx.style.bold(title(result.project));
	return `${ctx.style.ok("Detached")} ${tilde(result.path, ctx.home)} from ${name}\nCommands there no longer reach the issues at ${tilde(result.project.path, ctx.home)}. Nothing was written in either folder.\n`;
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
				: result.previous_state === "attached_checkout"
					? `This was an attached checkout: the queue now lives here, and ${previous} is attached in its place.`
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
			[
				"Home",
				`${tilde(info.home.path, ctx.home)} ${ctx.style.dim(`(${info.home.source === "env" ? "SHIPFR_PROJECTS_HOME" : info.home.source === "config" ? "set with `shipfr home set`" : "the default"})`)}`,
			],
		],
		ctx.style,
	).join("\n")}\n`;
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

/** `project archive` and `project unarchive`: what changed, and the command that undoes it. */
export function archiveResult(
	{ changed, project, undo }: ProjectArchiveResult,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const shown = heading(project, ctx);
	const archived = archivedAt(project) !== null;
	const line = changed
		? archived
			? `Archived ${shown}. Its issues stay readable; writes and claims are refused until it is unarchived.`
			: `Unarchived ${shown}. It is offered as ready work and can be written again.`
		: archived
			? `${shown} was already archived (since ${project.archived_at}). Nothing changed.`
			: `${shown} is not archived. Nothing changed.`;
	return `${line}\nNo project file was written: only this machine's registry.\n${style.dim(`Undo: ${undo}`)}\n`;
}

/** `project unregister`: what is gone, and how to bring it back. */
export function unregisterResult(
	{ project, undo }: ProjectUnregisterResult,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	return `Unregistered ${heading(project, ctx)}. Its files are untouched; ShipFR no longer lists or searches it on this machine.\n${style.dim(`Undo: ${undo}`)}\n`;
}

/** The last column of a project list row: its state, and Archived. */
function marks(project: ProjectSummary): string {
	return [STATE_LABEL[project.state], archivedAt(project) === null ? "" : "archived"]
		.filter((mark) => mark !== "")
		.join(", ");
}

/** When the project was archived; null when it isn't, or the service is older than archiving (SHIP-300.7). */
function archivedAt(project: ProjectSummary): string | null {
	return project.archived_at ?? null;
}

function issueCount(n: number | null): string {
	return n === null ? "-" : String(n);
}

/** `heading`, with the file in place of the folder when the problems listed under it are the descriptor's. */
function problemHeading(project: ProjectSummary, ctx: HumanContext): string {
	if (project.state !== "invalid") return heading(project, ctx);
	const file = shownIn(tilde(project.path, ctx.home), DESCRIPTOR_FILE);
	return project.key === null ? file : `${project.key}  ${file}`;
}

function heading(project: ProjectSummary, ctx: HumanContext): string {
	const path = tilde(project.path, ctx.home);
	return project.key === null ? path : `${project.key}  ${path}`;
}
