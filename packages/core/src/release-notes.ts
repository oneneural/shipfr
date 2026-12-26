// Release notes and the changelog (ADR 0031, call 7): the notes a ship writes into an empty release body, from the
// issues it shipped, and the changelog derived from the released and rolled-back releases. Pure: no reads, no writes.

import { CHANGELOG_MARKER } from "@shipfr/contracts";
import { openFence } from "@shipfr/markdown";

/** One shipped issue as the notes name it. */
export interface NoteIssue {
	readonly id: string | null;
	readonly uid: string;
	readonly title: string | null;
	readonly type: string | null;
}

/** The notes' groups in the order written, and the issue types each takes; `Changed` takes every other type and none. */
const GROUPS: readonly { readonly heading: string; readonly type: string | null }[] = [
	{ heading: "Added", type: "feature" },
	{ heading: "Fixed", type: "bug" },
	{ heading: "Changed", type: null },
];

/** Whether a release body holds no notes: none, or blank lines only. */
export function bodyIsEmpty(body: string | null): boolean {
	return body === null || body.trim() === "";
}

/**
 * The notes a ship writes (ADR 0031): the shipped issues grouped by type, `feature` under `### Added`, `bug` under
 * `### Fixed`, any other type and none under `### Changed`; in each group `- <title> (<ID>)` in the order given (the
 * frozen `shipped` order, by readable number); empty groups left out. The body starts with a blank line after the
 * frontmatter, as the ADR's example shows. Empty when no issue shipped.
 */
export function releaseNotes(issues: readonly NoteIssue[]): string {
	const sections: string[] = [];
	for (const group of GROUPS) {
		const members = issues.filter((issue) =>
			group.type === null
				? issue.type !== "feature" && issue.type !== "bug"
				: issue.type === group.type,
		);
		if (members.length === 0) continue;
		sections.push(`### ${group.heading}\n\n${members.map(noteLine).join("\n")}\n`);
	}
	return sections.length === 0 ? "" : `\n${sections.join("\n")}`;
}

/** An issue as `regeneratedNotes` reads it: an `IssueDetail` will do. */
export interface NoteSource {
	readonly uid: string | null;
	readonly id: string | null;
	readonly title: string | null;
	readonly type?: string | null;
}

/**
 * The notes regenerated from a release's frozen `shipped` UIDs, in their order, each issue read as it is now; one no
 * longer in the project is named by its UID under Changed.
 */
export function regeneratedNotes(
	shipped: readonly string[],
	issues: readonly NoteSource[],
): string {
	const byUid = new Map(
		issues.flatMap((issue) => (issue.uid === null ? [] : [[issue.uid, issue] as const])),
	);
	return releaseNotes(
		shipped.map((uid) => {
			const issue = byUid.get(uid);
			return {
				uid,
				id: issue?.id ?? null,
				title: issue?.title ?? null,
				type: issue?.type ?? null,
			};
		}),
	);
}

function noteLine(issue: NoteIssue): string {
	const id = issue.id ?? issue.uid;
	const title = issue.title === null ? null : oneLine(issue.title);
	return title === null || title === "" ? `- ${id}` : `- ${title} (${id})`;
}

function oneLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

/** One release as the changelog reads it. */
export interface ChangelogRelease {
	readonly id: string | null;
	readonly uid: string | null;
	readonly file: string;
	readonly version: string | null;
	readonly status: string | null;
	readonly released_at: string | null;
	readonly body: string | null;
}

/**
 * The releases a changelog lists (ADR 0031): released and rolled back, newest first by `released_at`, a tie by the
 * higher release number first; one with no readable `released_at` (only a hand-written file can lack it) last.
 * Planned releases are left out.
 */
export function changelogReleases<T extends ChangelogRelease>(releases: readonly T[]): T[] {
	const keyed = releases
		.filter((release) => release.status === "released" || release.status === "rolled_back")
		.map((release) => ({
			release,
			at: instantOf(release.released_at),
			number: numberOf(release.id),
		}));
	keyed.sort((a, b) => {
		if (a.at !== b.at) {
			if (a.at === null) return 1;
			if (b.at === null) return -1;
			return b.at - a.at;
		}
		if (a.number !== b.number) {
			if (a.number === null) return 1;
			if (b.number === null) return -1;
			return a.number < b.number ? 1 : -1;
		}
		return a.release.file < b.release.file ? -1 : a.release.file > b.release.file ? 1 : 0;
	});
	return keyed.map(({ release }) => release);
}

/**
 * The changelog (ADR 0031): ShipFR's marker line, `# Changelog`, then for each release `changelogReleases` keeps a
 * `## <version> (<UTC date of released_at>)` heading, ` (rolled back)` after a rolled-back one, and its notes, with
 * their surrounding blank lines trimmed. A code block the notes never close is closed after them, so it can't take in
 * the older releases. Ends with one newline.
 */
export function changelogMarkdown(releases: readonly ChangelogRelease[]): string {
	const parts = [CHANGELOG_MARKER, "# Changelog"];
	for (const release of changelogReleases(releases)) {
		const name = release.version ?? release.id ?? release.uid ?? release.file;
		const at = instantOf(release.released_at);
		const date = at === null ? "no date" : new Date(at).toISOString().slice(0, 10);
		const rolled = release.status === "rolled_back" ? " (rolled back)" : "";
		parts.push(`## ${oneLine(name)} (${date})${rolled}`);
		const notes = trimBlankLines(release.body ?? "");
		if (notes !== "") parts.push(closed(notes));
	}
	return `${parts.join("\n\n")}\n`;
}

/** Notes with the code block they leave open closed after them; one in a list or a quote ends with it, so needs none. */
function closed(notes: string): string {
	const line = openFence(notes);
	if (line === null) return notes;
	const mark = /`{3,}|~{3,}/.exec(notes.split(/\r?\n/)[line - 1] ?? "")?.[0] ?? "";
	return `${notes}\n${mark}`;
}

function instantOf(at: string | null): number | null {
	if (at === null) return null;
	const time = Date.parse(at);
	return Number.isNaN(time) ? null : time;
}

function numberOf(id: string | null): bigint | null {
	const match = id === null ? null : /-(\d+)$/.exec(id);
	return match === null ? null : BigInt(match[1] as string);
}

function trimBlankLines(text: string): string {
	return text
		.replace(/\r\n/g, "\n")
		.replace(/^(?:[ \t]*\n)+/, "")
		.replace(/(?:\n[ \t]*)+$/, "")
		.trimEnd();
}
