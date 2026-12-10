import {
	COMMENTS_FOLDER,
	COMMENTS_SHOWN,
	type CommentView,
	type Diagnostic,
	type IssueComments,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { AGENT_NAME } from "./agents.ts";
import { ownedText, ownsProjectUid, type ProjectOwner } from "./forks.ts";
import {
	type FileRules,
	hasError,
	locate,
	sortDiagnostics,
	validateFrontmatter,
} from "./frontmatter-rules.ts";
import { ISSUE_ID_SOURCE } from "./issue-ids.ts";
import { unreadableDiagnostic } from "./limits.ts";
import { failure, success } from "./outcome.ts";
import type { ContentReader, SourceRead } from "./ports.ts";
import { suspectedInSource } from "./secret-writes.ts";
import { extensions, singleLine, timestamp, uid, type ValueCheck } from "./values.ts";

/**
 * A comment's ID as ShipFR writes it (ADR 0021): the issue's readable ID (dotted for a child), `-c`, and a number:
 * `ATL-44-c1`, `SHIP-300.4-c2`.
 */
const COMMENT_ID = new RegExp(`^(${ISSUE_ID_SOURCE})-c([1-9][0-9]*)$`);

/** A comment ID in any case, as a file name may give it: comments are found by name ignoring case. */
const COMMENT_ID_ANY_CASE = new RegExp(COMMENT_ID.source, "i");

/** The comment ID a file name is, in any case, `atl-44-c1` for `atl-44-c1.md`, or null. */
function commentNameId(name: string): string | null {
	if (!name.endsWith(".md")) return null;
	const id = name.slice(0, -3);
	return COMMENT_ID_ANY_CASE.test(id) ? id : null;
}

/** The number of a comment ID in any case, or null when it isn't one. */
function numberOf(id: string | null): number | null {
	const match = id === null ? null : COMMENT_ID_ANY_CASE.exec(id);
	return match === null || match === undefined ? null : Number(match[2]);
}

const commentId: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a string such as ATL-44-c1" }
		: COMMENT_ID.test(value)
			? null
			: { code: "validation.bad_value", expected: "an issue's ID, -c and a number (ATL-44-c1)" };

const agentName: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a profile name" }
		: AGENT_NAME.test(value)
			? null
			: {
					code: "validation.bad_value",
					expected: "a profile name: a lowercase letter, then lowercase letters, digits and -",
				};

/** ADR 0021's frontmatter of a comment file. */
export const COMMENT_RULES: FileRules = {
	noun: "The comment",
	keys: {
		uid: { required: true, check: uid },
		id: { required: true, check: commentId },
		project_uid: { required: true, check: uid },
		issue_uid: { required: true, check: uid },
		actor: { required: true, check: singleLine },
		agent: { required: false, check: agentName },
		via: { required: true, check: singleLine },
		session: { required: false, check: uid },
		created_at: { required: true, check: timestamp },
		reply_to: { required: false, check: uid },
		extensions: { required: false, check: extensions },
	},
	reserved: new Set(),
};

/** One comment file as read and checked on its own. */
export interface CommentFile {
	/** The file name in `.shipfr/comments/`. */
	readonly name: string;
	/** Relative to the project root. */
	readonly file: string;
	readonly revision: string | null;
	/** The frontmatter's values where they follow their rule; null otherwise. */
	readonly uid: string | null;
	readonly id: string | null;
	readonly issueUid: string | null;
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	readonly session: string | null;
	readonly createdAt: string | null;
	readonly replyTo: string | null;
	/** The body's text as read; null when the file can't be parsed. */
	readonly body: string | null;
	readonly diagnostics: readonly Diagnostic[];
	readonly valid: boolean;
}

/** A comment file as it is on disk: its values where they follow their rule, and every problem on its own. */
export function viewComment(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	owner: ProjectOwner,
): CommentFile {
	const file = `${COMMENTS_FOLDER}/${name}`;
	const none = {
		name,
		file,
		uid: null,
		id: null,
		issueUid: null,
		actor: null,
		agent: null,
		via: null,
		session: null,
		createdAt: null,
		replyTo: null,
		body: null,
		valid: false,
	};
	if (read.kind === "unreadable") {
		return {
			...none,
			revision: null,
			diagnostics: [unreadableDiagnostic(file, read)],
		};
	}
	const { source } = read;
	if (!source.ok) return { ...none, revision: source.revision, diagnostics: source.diagnostics };

	const validation = validateFrontmatter(source, COMMENT_RULES);
	const at = locate(source);
	const diagnostics: Diagnostic[] = [...validation.diagnostics];
	const value = <T>(key: string): T | null =>
		validation.brokenKeys.has(key) ? null : ((source.data[key] as T | undefined) ?? null);
	const project = value<string>("project_uid");
	if (project !== null && !ownsProjectUid(owner, project)) {
		diagnostics.push({
			code: "validation.project_mismatch",
			severity: "error",
			message: `\`project_uid\` is ${project}, but the project's descriptor has ${ownedText(owner)}.`,
			...at("project_uid"),
		});
	}
	const id = value<string>("id");
	// The name's ID compared ignoring case, as the file was found (ADR 0037 C9).
	const named = commentNameId(name);
	if (id !== null && named !== null && named.toLowerCase() !== id.toLowerCase()) {
		diagnostics.push({
			code: "identity.file_name_mismatch",
			severity: "warning",
			message: `The file is named ${name}, but its \`id\` is ${id}.`,
			...at("id"),
		});
	}
	// A secret written outside ShipFR (ADR 0033): warned where it is, never shown.
	diagnostics.push(...suspectedInSource(file, source));
	const ordered = sortDiagnostics(diagnostics);
	return {
		name,
		file,
		revision: source.revision,
		uid: value("uid"),
		id,
		issueUid: value("issue_uid"),
		actor: value("actor"),
		agent: value("agent"),
		via: value("via"),
		session: value("session"),
		createdAt: value("created_at"),
		replyTo: value("reply_to"),
		body: trimBlankLines(source.body),
		diagnostics: ordered,
		valid: !hasError(ordered),
	};
}

/** The text without blank lines at its start and end, line endings as `\n` (ADR 0015's texts). */
function trimBlankLines(text: string): string {
	return text
		.replace(/\r\n/g, "\n")
		.replace(/^(?:[ \t]*\n)+/, "")
		.replace(/(?:\n[ \t]*)+$/, "")
		.replace(/^[ \t]*$/, "");
}

/** Whether a file name may hold one of the issue's comments: its ID, `-c`, a number, in any case. */
function namesIssueComment(issueId: string): (name: string) => boolean {
	const prefix = `${issueId.toLowerCase()}-c`;
	return (name) => {
		const lower = name.toLowerCase();
		return lower.startsWith(prefix) && /^[0-9]+\.md$/.test(lower.slice(prefix.length));
	};
}

/**
 * The comment files whose names may belong to the issue, read and checked on their own; a file removed meanwhile is
 * left out. A file that names another issue in `issue_uid` is left out too: it is that issue's, under a wrong name.
 */
export async function loadIssueComments(
	content: ContentReader,
	root: string,
	owner: ProjectOwner,
	issue: { readonly id: string | null; readonly uid: string | null },
): Promise<Outcome<CommentFile[]>> {
	if (issue.id === null) return success([]);
	const folder = await content.listCommentFiles(root);
	if (folder.kind === "unreadable") {
		return failure(
			"io.failure",
			`${COMMENTS_FOLDER} at ${root} can't be read: ${folder.message}.`,
			{
				details: { path: root },
			},
		);
	}
	const keep = namesIssueComment(issue.id);
	const reads = await Promise.all(
		folder.names
			.filter(keep)
			.map(
				async (name): Promise<[string, SourceRead]> => [
					name,
					await content.readCommentFile(root, name),
				],
			),
	);
	const files: CommentFile[] = [];
	for (const [name, read] of reads) {
		if (read.kind === "missing") continue;
		const file = viewComment(name, read, owner);
		if (file.issueUid !== null && issue.uid !== null && file.issueUid !== issue.uid) continue;
		files.push(file);
	}
	return success(sortComments(files));
}

/**
 * Comments in order (ADR 0021): by `created_at`, then by number. A file without a valid time goes after those with
 * one, by number; one without a number after those with one, by name.
 */
function sortComments(files: readonly CommentFile[]): CommentFile[] {
	const n = (file: CommentFile): number =>
		numberOf(file.id) ?? numberOf(commentNameId(file.name)) ?? Number.POSITIVE_INFINITY;
	return [...files].sort((a, b) => {
		if (a.createdAt !== b.createdAt) {
			if (a.createdAt === null) return 1;
			if (b.createdAt === null) return -1;
			const byTime = Date.parse(a.createdAt) - Date.parse(b.createdAt);
			if (byTime !== 0) return byTime;
		}
		const byNumber = n(a) - n(b);
		if (byNumber !== 0 && !Number.isNaN(byNumber)) return byNumber;
		return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
	});
}

/**
 * The next comment ID of an issue: one more than the highest number among its comment files' names and `id`s
 * (ADR 0021, numbered as executions are). `names` are every name in the folder; only the issue's count.
 */
export function nextCommentId(
	issueId: string,
	names: readonly string[],
	files: readonly CommentFile[],
): string {
	const keep = namesIssueComment(issueId);
	let highest = 0;
	for (const name of names) {
		if (!keep(name)) continue;
		const n = Number(name.slice(issueId.length + 2, -3));
		if (Number.isSafeInteger(n) && n > highest) highest = n;
	}
	for (const file of files) {
		const n = numberOf(file.id);
		if (
			n !== null &&
			file.id?.toLowerCase().startsWith(`${issueId.toLowerCase()}-c`) &&
			n > highest
		) {
			highest = n;
		}
	}
	return `${issueId}-c${highest + 1}`;
}

/** A comment as results show it. `reply_to` is the answered comment's ID when it is one of `all`, else its UID. */
export function commentViewOf(file: CommentFile, all: readonly CommentFile[]): CommentView {
	const answered = file.replyTo === null ? null : all.find((other) => other.uid === file.replyTo);
	return {
		id: file.id ?? commentNameId(file.name) ?? file.name.replace(/\.md$/, ""),
		uid: file.uid,
		file: file.file,
		actor: file.actor,
		agent: file.agent,
		via: file.via,
		session: file.session,
		created_at: file.createdAt,
		reply_to: file.replyTo === null ? null : (answered?.id ?? file.replyTo),
		body: file.body,
		revision: file.revision,
		diagnostics: file.diagnostics,
	};
}

/** What `issue show` carries of an issue's comments (ADR 0021): the count and the latest `COMMENTS_SHOWN`, in order. */
export async function issueCommentsOf(
	content: ContentReader,
	project: ProjectDetail,
	issue: { readonly uid: string | null; readonly id: string | null },
): Promise<Outcome<IssueComments>> {
	const loaded = await loadIssueComments(content, project.path, project, issue);
	if (!loaded.ok) return loaded;
	const all = loaded.value;
	return success({
		total: all.length,
		latest: all.slice(-COMMENTS_SHOWN).map((file) => commentViewOf(file, all)),
	});
}
