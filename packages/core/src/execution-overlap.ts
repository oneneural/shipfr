import {
	type Diagnostic,
	EXECUTION_OVERLAP_PATHS_MAX,
	type ExecutionOverlap,
	type ExecutionSummary,
	type ExecutionView,
	overlapText,
	type ProjectDetail,
} from "@shipfr/contracts";
import type { ExecutionEntrySource } from "@shipfr/markdown";
import { withoutEnding } from "@shipfr/markdown";
import {
	type ExecutionFile,
	type Liveness,
	livenessOf,
	loadAttempts,
	summarize,
} from "./executions.ts";
import { currentGitLinks, loadIssueGitLinks } from "./git-links.ts";
import type { ClaimReader, ContentReader } from "./ports.ts";

// ADR 0030, overlap (SHIP-335.2): advisory warnings derived on read, never stored and never blocking anything. Two
// live attempts of one project overlap when they work in the same repository and share a known path, and share a
// worktree when this machine recorded the same work tree for both.

/** A live attempt as overlap sees it. */
interface Attempt {
	readonly uid: string;
	readonly id: string;
	readonly issue: ExecutionSummary["issue"];
	/** The repository: its latest Workspace entry's key, else this machine's common Git directory for it. */
	readonly repository: string | null;
	readonly paths: ReadonlySet<string>;
	readonly worktreePath: string | null;
}

/** An execution read, with its summary. */
export interface SummaryOf {
	readonly file: ExecutionFile;
	readonly summary: ExecutionSummary;
	/** The common Git directory this machine last read its place from; null when none. */
	readonly commonDir: string | null;
}

/**
 * The summaries with their `overlaps` filled in from the project's live attempts (`all`, every execution file of the
 * project with its summary). Ended attempts have none and count for no one. Reads the issues' Git links for the
 * branches the live attempts work on; a folder that can't be read adds nothing.
 */
export async function withOverlaps(
	content: ContentReader,
	project: ProjectDetail,
	all: readonly SummaryOf[],
	wanted: readonly ExecutionSummary[],
): Promise<ExecutionSummary[]> {
	const live = all.filter(({ summary }) => isLive(summary) && summary.uid !== null);
	if (live.length < 2 || !wanted.some(isLive)) return [...wanted];
	const attempts = await Promise.all(live.map((one) => attemptOf(content, project, one)));
	const found = overlapsAmong(attempts);
	return wanted.map((summary) =>
		summary.uid !== null && isLive(summary)
			? { ...summary, overlaps: found.get(summary.uid) ?? [] }
			: summary,
	);
}

/**
 * The project's attempts that may be live, with their summaries, for `withOverlaps`: only the files of runtime rows
 * with no end are read, and none when fewer than two have none, so a write or read never walks every past attempt.
 * Summarized by the same liveness the caller read. Empty when the runtime store or the folder can't be read.
 */
export async function projectSummaries(
	content: ContentReader,
	project: ProjectDetail,
	liveness: Liveness,
): Promise<SummaryOf[]> {
	if (liveness.kind !== "read") return [];
	const open = new Set<string>();
	for (const row of liveness.rows.values()) {
		if (row.endedAt === null) open.add(row.file.slice(row.file.lastIndexOf("/") + 1));
	}
	if (open.size < 2) return [];
	const files = await loadAttempts(content, project, liveness, { keep: (name) => open.has(name) });
	if (!files.ok) return [];
	return files.value.map((file) => ({
		file,
		summary: summarize(file, liveness, issueIdOf(file)),
		commonDir: file.uid === null ? null : (liveness.rows.get(file.uid)?.commonDir ?? null),
	}));
}

/**
 * A write's execution with its overlaps, read after the write: one read-only pass over the runtime store, then the
 * files of the attempts that may be live (`projectSummaries`). Unchanged when nothing else is live.
 */
export async function overlapsNow(
	content: ContentReader,
	claims: { readonly reader: ClaimReader; readonly clock: { now(): Date } },
	project: ProjectDetail,
	summary: ExecutionSummary,
): Promise<ExecutionSummary> {
	if (!isLive(summary) || summary.uid === null) return summary;
	const read = await claims.reader.readExecutions(project.uid);
	const liveness = livenessOf(read, claims.clock.now(), new Map());
	// Where it works now, as the write left it, even when nothing else is live.
	const placed =
		liveness.kind === "read"
			? { ...summary, worktree_path: liveness.rows.get(summary.uid)?.worktreePath ?? null }
			: summary;
	const all = await projectSummaries(content, project, liveness);
	// The project as it stands after the write, this attempt included; the answer keeps its own fields.
	const own = all.find((one) => one.summary.uid === summary.uid);
	if (own === undefined || !isLive(own.summary)) return placed;
	const [found] = await withOverlaps(content, project, all, [own.summary]);
	return {
		...summary,
		worktree_path: own.summary.worktree_path,
		overlaps: found?.overlaps ?? [],
	};
}

/**
 * An issue's live execution (`issue show`) with its overlaps, the same way.
 */
export async function liveWithOverlaps(
	content: ContentReader,
	claims: { readonly reader: ClaimReader; readonly clock: { now(): Date } },
	project: ProjectDetail,
	execution: ExecutionView,
): Promise<ExecutionView> {
	const read = await claims.reader.readExecutions(project.uid);
	const liveness = livenessOf(read, claims.clock.now(), new Map());
	const all = await projectSummaries(content, project, liveness);
	const own = all.find(({ summary }) => summary.uid === execution.uid)?.summary;
	if (own === undefined) return execution;
	const [found] = await withOverlaps(content, project, all, [own]);
	return { ...execution, overlaps: found?.overlaps ?? [] };
}

/** One warning per overlap, for the results that show one execution (`execution.overlap`, `execution.shared_worktree`). */
export function overlapWarnings(summary: Pick<ExecutionSummary, "id" | "overlaps">): Diagnostic[] {
	return summary.overlaps.map((overlap) => ({
		code: overlap.kind === "overlap" ? "execution.overlap" : "execution.shared_worktree",
		severity: "warning",
		message: `${summary.id} ${overlapText(overlap)}. Overlap is advisory: it never says the work is free of conflicts.`,
		details: {
			execution: overlap.execution,
			issue: overlap.issue,
			paths: overlap.paths,
			count: overlap.count,
		},
	}));
}

function overlapsAmong(attempts: readonly Attempt[]): Map<string, ExecutionOverlap[]> {
	const found = new Map<string, ExecutionOverlap[]>();
	const add = (one: Attempt, other: Attempt, kind: ExecutionOverlap["kind"], shared: string[]) => {
		const list = found.get(one.uid) ?? [];
		list.push({
			kind,
			execution: { uid: other.uid, id: other.id },
			issue: other.issue,
			paths: shared.slice(0, EXECUTION_OVERLAP_PATHS_MAX),
			count: shared.length,
		});
		found.set(one.uid, list);
	};
	for (const [i, one] of attempts.entries()) {
		for (const other of attempts.slice(i + 1)) {
			const sameRepository = one.repository !== null && one.repository === other.repository;
			const shared = sameRepository
				? [...one.paths].filter((path) => other.paths.has(path)).sort()
				: [];
			const sameTree = one.worktreePath !== null && one.worktreePath === other.worktreePath;
			// The same work tree is the case that hurts most: it says so, with any paths they share.
			const kind = sameTree ? "shared_worktree" : shared.length > 0 ? "overlap" : null;
			if (kind === null) continue;
			add(one, other, kind, shared);
			add(other, one, kind, shared);
		}
	}
	for (const list of found.values())
		list.sort((a, b) => a.execution.id.localeCompare(b.execution.id));
	return found;
}

async function attemptOf(
	content: ContentReader,
	project: ProjectDetail,
	{ file, summary, commonDir }: SummaryOf,
): Promise<Attempt> {
	const workspace = summary.workspace;
	const paths = new Set<string>(workspace?.paths ?? []);
	const handoff = latest(file, "Handoff");
	for (const item of listOf(handoff, "Files")) {
		const path = filePath(item);
		if (path !== "") paths.add(path);
	}
	const branch =
		workspace?.branch ?? handoff?.facts.find(([name]) => name === "Branch")?.[1] ?? null;
	if (branch !== null && branch !== "" && summary.issue.id !== null) {
		const links = await loadIssueGitLinks(content, project.path, project, summary.issue);
		if (links.ok) {
			for (const link of currentGitLinks(links.value)) {
				if (link.branch !== branch || (link.kind !== "branch" && link.kind !== "pull_request")) {
					continue;
				}
				if (
					workspace?.repository != null &&
					link.repository !== null &&
					link.repository !== workspace.repository
				) {
					continue;
				}
				for (const path of link.paths) paths.add(path);
			}
		}
	}
	return {
		uid: summary.uid as string,
		id: summary.id,
		issue: summary.issue,
		repository: workspace?.repository ?? (commonDir === null ? null : `common-dir ${commonDir}`),
		paths,
		worktreePath: summary.worktree_path,
	};
}

function latest(file: ExecutionFile, kind: string): ExecutionEntrySource | null {
	const entries = file.body?.entries ?? [];
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i] as ExecutionEntrySource;
		if (entry.kind === kind) return entry;
	}
	return null;
}

/** A field's Markdown list items, trimmed; a plain line counts as one item. */
function listOf(entry: ExecutionEntrySource | null, field: string): string[] {
	const text = entry?.fields.find(([name]) => name === field)?.[1] ?? "";
	return text
		.split("\n")
		.map((line) => {
			const trimmed = line.trim();
			return (/^[-*+] (.*)$/.exec(trimmed)?.[1] ?? trimmed).replace(/^`(.*)`$/, "$1").trim();
		})
		.filter((path) => path !== "");
}

/** A handoff's `Files` item as a path: no leading `./`, trailing `/` or trailing note in parentheses (` (new)`). */
function filePath(item: string): string {
	return withoutEnding(withoutNote(item).replace(/^(?:\.\/)+/, ""), "/");
}

/** The item without ` (…)` at its end, when no other parenthesis is in it and white space comes before. */
function withoutNote(item: string): string {
	const last = item.length - 1;
	if (item[last] !== ")") return item;
	const open = item.lastIndexOf("(", last - 1);
	if (open === -1 || item.lastIndexOf(")", last - 1) > open) return item;
	const path = item.slice(0, open).trimEnd();
	return path.length === open ? item : path;
}

function isLive(summary: ExecutionSummary): boolean {
	return summary.state === "running" || summary.state === "waiting";
}

function issueIdOf(file: ExecutionFile): string | null {
	const id = file.id ?? file.name.replace(/\.md$/, "");
	return /^(.+)-e[0-9]+$/.exec(id)?.[1] ?? null;
}
