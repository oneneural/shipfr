import type { GitLinkAdd, GitLinkList, GitLinkView, IssueGitLinks } from "@shipfr/contracts";
import {
	count,
	diagnosticLines,
	type HumanContext,
	indent,
	labelled,
	projectLine,
	shortRevision,
} from "./format.ts";

// Human output of Git links (ADR 0028).

/** Said wherever links are listed: a branch is never shown as merged. */
const NOT_PROOF = "a branch is not proof of merge";

/** `issue link`: the link recorded, where it is, and its revision. */
export function gitLinkAdd({ project, issue, link }: GitLinkAdd, ctx: HumanContext): string {
	const { style } = ctx;
	const lines = [
		`${style.bold(`Linked ${targetText(link)}`)} to ${issue.id ?? issue.uid}  ${style.dim(link.id)}`,
		...labelled(
			[
				["Repository", repositoryText(link) ?? "not named"],
				...gitRows(link),
				["By", authorText(link)],
				["At", link.created_at ?? "unknown"],
				[
					"File",
					`${link.file}${link.revision === null ? "" : `  ${shortRevision(link.revision)}`}`,
				],
				["Project", projectLine(project, ctx)],
			],
			style,
		),
	];
	return `${lines.join("\n")}\n`;
}

/** `issue links`: the current links, or with `history` every record, oldest first. */
export function gitLinkList(list: GitLinkList, history: boolean, ctx: HumanContext): string {
	const { style } = ctx;
	const name = list.issue.id ?? list.issue.uid ?? "?";
	if (list.records.length === 0) return `${name} has no Git links.\n`;
	const shown = history ? list.records : list.current;
	const lines = [
		`${style.bold(name)}  ${history ? count(list.records.length, "Git link record") : count(list.current.length, "Git link")}  ${style.dim(`(${NOT_PROOF})`)}`,
	];
	if (shown.length === 0)
		lines.push(style.dim("No current Git links; --history lists every record."));
	for (const link of shown) lines.push(...linkLines(link, ctx, history));
	if (!history && list.records.length > list.current.length) {
		lines.push(style.dim(`${count(list.records.length, "record")} in all: --history lists each.`));
	}
	return `${lines.join("\n")}\n`;
}

/** The Git links part of `issue show`: each current link on a line, then the records with errors. */
export function issueGitLinkLines(
	links: IssueGitLinks,
	issueRef: string,
	ctx: HumanContext,
): string[] {
	const { style } = ctx;
	if (links.records === 0) return [];
	const lines = [
		`${style.bold(`Git links  ${links.current.length}`)}  ${style.dim(`(${NOT_PROOF})`)}`,
	];
	for (const link of links.current) lines.push(...linkLines(link, ctx, false));
	for (const link of links.invalid) {
		lines.push(`  ${style.bold(link.id)}  ${style.dim("has errors, not counted")}`);
		lines.push(diagnosticLines(link.diagnostics, ctx));
	}
	if (links.records > links.current.length + links.invalid.length) {
		lines.push(style.dim(`  Earlier records: shipfr issue links ${issueRef} --history`));
	}
	return lines;
}

/** One link: its ID, what it names, its repository, state and who recorded it; then its paths and note. */
function linkLines(link: GitLinkView, ctx: HumanContext, history: boolean): string[] {
	const { style } = ctx;
	const parts = [targetText(link)];
	const repository = repositoryText(link);
	if (repository !== null && link.kind !== "pull_request") parts.push(repository);
	if (link.kind === "pull_request")
		parts.push(link.state === null ? "state not told" : `${link.state} (told)`);
	if (link.removed) parts.push("removed");
	parts.push(`${link.source ?? "told"} by ${authorText(link)}`);
	if (history) parts.push(link.created_at ?? "");
	const lines = [`  ${style.bold(link.id)}  ${parts.filter((part) => part !== "").join("  ")}`];
	if (link.diagnostics.length > 0) lines.push(diagnosticLines(link.diagnostics, ctx));
	if (link.subject !== null) lines.push(indent(indent(link.subject)));
	if (link.paths.length > 0) lines.push(indent(indent(pathsText(link))));
	if (link.note !== null) lines.push(indent(indent(link.note)));
	return lines;
}

/** `branch atl-44`, `commit 3310adc9e1f0`, `PR #812 https://…`. */
function targetText(link: GitLinkView): string {
	switch (link.kind) {
		case "branch":
			return `branch ${link.branch ?? "?"}${link.head === null ? "" : ` at ${link.head.slice(0, 12)}`}`;
		case "commit":
			return `commit ${(link.commit ?? "?").slice(0, 12)}`;
		case "pull_request":
			return link.number === null
				? `PR ${link.url ?? "?"}`
				: `PR #${link.number} ${link.url ?? ""}`.trim();
		default:
			return "a Git link";
	}
}

/** What local Git said, for `issue link`: the head, the base, the subject and the changed paths. */
function gitRows(link: GitLinkView): [string, string][] {
	const rows: [string, string][] = [];
	if (link.head !== null) rows.push(["Head", link.head]);
	if (link.subject !== null) rows.push(["Subject", link.subject]);
	if (link.source === "checkout" && link.kind === "branch") {
		rows.push(["Base", link.base ?? "none: no changed paths recorded"]);
	}
	if (link.paths.length > 0 || link.paths_truncated > 0) rows.push(["Paths", pathsText(link)]);
	return rows;
}

/** `2 changed paths since main: a.ts, b.ts`, with how many more were left out. */
function pathsText(link: GitLinkView): string {
	const since = link.base === null ? "" : ` since ${link.base}`;
	const more = link.paths_truncated > 0 ? ` (and ${link.paths_truncated} more)` : "";
	return `${count(link.paths.length, "changed path")}${since}${more}: ${link.paths.join(", ")}`;
}

/** `atlas (github.com/acme/atlas)`, the key or the remote alone, or null when the link names neither. */
function repositoryText(link: Pick<GitLinkView, "repository" | "remote">): string | null {
	if (link.repository !== null && link.remote !== null)
		return `${link.repository} (${link.remote})`;
	return link.repository ?? link.remote;
}

/** `ship-cl (dana, mcp claude-code)`, or `dana (cli)` without a profile. */
function authorText(link: Pick<GitLinkView, "actor" | "agent" | "via">): string {
	const actor = link.actor ?? "unknown";
	const via = link.via ?? "";
	if (link.agent !== null) return `${link.agent} (${actor}${via === "" ? "" : `, ${via}`})`;
	return via === "" ? actor : `${actor} (${via})`;
}
