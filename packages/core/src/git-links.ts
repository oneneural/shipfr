import {
	type Diagnostic,
	GIT_LINK_KINDS,
	GIT_LINK_PATHS_MAX,
	GIT_LINKS_FOLDER,
	type GitLinkKind,
	type GitLinkSource,
	type GitLinkView,
	type Outcome,
	PULL_REQUEST_STATES,
	type PullRequestState,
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
import { isRepositoryKey, normalizeRemote } from "./repositories.ts";
import {
	boolean,
	extensions,
	oneOf,
	singleLine,
	timestamp,
	uid,
	type ValueCheck,
} from "./values.ts";

/**
 * A Git link's ID as ShipFR writes it (ADR 0028): the issue's readable ID (dotted for a child), `-g`, and a number:
 * `ATL-44-g1`, `SHIP-331.1-g2`.
 */
const GIT_LINK_ID = new RegExp(`^(${ISSUE_ID_SOURCE})-g([1-9][0-9]*)$`);

/** A commit ID: 7 to 64 lowercase hex digits (SHA-1 or SHA-256, abbreviated or full). */
const COMMIT = /^[0-9a-f]{7,64}$/;

/** The longest branch name, pull request URL or path ShipFR records. */
const BRANCH_MAX = 255;
const URL_MAX = 2048;
const PATH_MAX = 1024;

const GIT_LINK_ID_ANY_CASE = new RegExp(GIT_LINK_ID.source, "i");

/** Whether the text is a Git link ID (`ATL-42-g1`, any case). */
export function isGitLinkId(text: string): boolean {
	return GIT_LINK_ID_ANY_CASE.test(text);
}

/** The Git link ID a file name is, in any case, `atl-44-g1` for `atl-44-g1.md`, or null: links are found by name ignoring case. */
function gitLinkNameId(name: string): string | null {
	if (!name.endsWith(".md")) return null;
	const id = name.slice(0, -3);
	return GIT_LINK_ID_ANY_CASE.test(id) ? id : null;
}

/** The number of a Git link ID in any case, or null when it isn't one. */
function numberOf(id: string | null): number | null {
	const match = id === null ? null : GIT_LINK_ID_ANY_CASE.exec(id);
	return match === null || match === undefined ? null : Number(match[2]);
}

/**
 * Why a branch name isn't one Git takes as a branch (`git check-ref-format --branch` rules, checked without Git), or
 * null when it is. `refs/heads/` is not part of the name.
 */
export function branchProblem(name: string): string | null {
	if (name === "") return "it is empty";
	if (name.length > BRANCH_MAX) return `it is longer than ${BRANCH_MAX} characters`;
	if (name.startsWith("refs/")) return "it is a full ref; give the branch's short name";
	// biome-ignore lint/suspicious/noControlCharactersInRegex: Git refuses control characters in a ref.
	if (/[\u0000- \u007f~^:?*[\\]/.test(name)) {
		return "it has a space, a control character or one of ~ ^ : ? * [ \\";
	}
	if (name.startsWith("-")) return "it starts with -";
	if (name === "@") return "it is @";
	if (name.includes("..") || name.includes("@{") || name.includes("//")) {
		return "it has .., @{ or //";
	}
	if (name.startsWith("/") || name.endsWith("/") || name.endsWith(".")) {
		return "it starts or ends with /, or ends with .";
	}
	if (name.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"))) {
		return "a part of it starts with . or ends with .lock";
	}
	return null;
}

/** Why a changed path isn't one a link records (relative to the repository's root, `/` separators), or null. */
export function pathProblem(path: string): string | null {
	if (path === "") return "it is empty";
	if (path.length > PATH_MAX) return `it is longer than ${PATH_MAX} characters`;
	if (/[\n\r]/.test(path) || path.includes("\0")) return "it has a line break or a NUL";
	if (path.startsWith("/") || /^[A-Za-z]:/.test(path) || path.includes("\\")) {
		return "it is not relative to the repository's root with / separators";
	}
	if (path.split("/").some((part) => part === "" || part === "." || part === "..")) {
		return "it has an empty, . or .. part";
	}
	return null;
}

/** A pull request URL as ADR 0028 records it, its number and its repository's remote when the form is known. */
export interface PullRequestUrl {
	readonly url: string;
	readonly number: number | null;
	readonly remote: string | null;
}

/**
 * Reads a pull request URL (ADR 0028): `https` with a host and a path, no user or password; the query and fragment
 * are dropped, and a trailing `/`. The number and remote come from GitHub's `/pull/N`, GitLab's
 * `/-/merge_requests/N`, Bitbucket's `/pull-requests/N` and Gitea's or Forgejo's `/pulls/N`.
 */
export function parsePullRequestUrl(text: string): Outcome<PullRequestUrl> {
	// A refusal never repeats a user name or password the text carried.
	const shown = JSON.stringify(text.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/i, "$1…@"));
	const bad = (why: string): Outcome<PullRequestUrl> =>
		failure("invalid_input", `${shown} is not a pull request URL: ${why}.`, {
			hint: "Give the pull request's https URL, as its page shows it, such as https://github.com/acme/atlas/pull/812.",
			details: { field: "url" },
		});
	if (text.length > URL_MAX) return bad(`it is longer than ${URL_MAX} characters`);
	let parsed: URL;
	try {
		parsed = new URL(text.trim());
	} catch {
		return bad("it is not a URL");
	}
	if (parsed.protocol !== "https:") return bad("it is not https");
	if (parsed.username !== "" || parsed.password !== "") {
		return bad("it carries a user name or password, which would land in a shared file");
	}
	if (parsed.hostname === "") return bad("it has no host");
	const path = parsed.pathname.replace(/\/+$/, "");
	if (path === "") return bad("it has no path");
	const url = `https://${parsed.host.toLowerCase()}${path}`;
	const known =
		/^(.+?)\/pull\/([1-9][0-9]*)$/.exec(path) ??
		/^(.+?)\/-\/merge_requests\/([1-9][0-9]*)$/.exec(path) ??
		/^(.+?)\/pull-requests\/([1-9][0-9]*)$/.exec(path) ??
		/^(.+?)\/pulls\/([1-9][0-9]*)$/.exec(path);
	if (known === null) return success({ url, number: null, remote: null });
	const number = Number(known[2]);
	return success({
		url,
		number: Number.isSafeInteger(number) ? number : null,
		remote: normalizeRemote(`${parsed.hostname.toLowerCase()}${known[1]}`),
	});
}

const gitLinkId: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a string such as ATL-44-g1" }
		: GIT_LINK_ID.test(value)
			? null
			: { code: "validation.bad_value", expected: "an issue's ID, -g and a number (ATL-44-g1)" };

const agentName: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a profile name" }
		: AGENT_NAME.test(value)
			? null
			: {
					code: "validation.bad_value",
					expected: "a profile name: a lowercase letter, then lowercase letters, digits and -",
				};

const commitId: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a commit ID as a string" }
		: COMMIT.test(value)
			? null
			: { code: "validation.bad_value", expected: "7 to 64 lowercase hex digits" };

const branchName: ValueCheck = (value) => {
	if (typeof value !== "string")
		return { code: "validation.wrong_type", expected: "a branch name" };
	const problem = branchProblem(value);
	return problem === null
		? null
		: { code: "validation.bad_value", expected: `a branch name Git takes, but ${problem}` };
};

const repositoryKey: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a repository key" }
		: isRepositoryKey(value)
			? null
			: {
					code: "validation.bad_value",
					expected: "a repository key: a lowercase letter, then lowercase letters, digits and -",
				};

const remote: ValueCheck = (value) =>
	typeof value !== "string"
		? {
				code: "validation.wrong_type",
				expected: "a normalized remote such as github.com/acme/atlas",
			}
		: normalizeRemote(value) === value
			? null
			: {
					code: "validation.bad_value",
					expected: "a normalized remote such as github.com/acme/atlas",
				};

const pullRequestUrl: ValueCheck = (value) => {
	if (typeof value !== "string") return { code: "validation.wrong_type", expected: "an https URL" };
	const parsed = parsePullRequestUrl(value);
	return parsed.ok && parsed.value.url === value
		? null
		: { code: "validation.bad_value", expected: "an https URL with no user, query or fragment" };
};

/** A whole number from `min`: any other type is wrong_type, a whole number out of range is bad_value. */
const wholeNumberFrom =
	(min: number): ValueCheck =>
	(value) =>
		typeof value !== "number" || !Number.isInteger(value)
			? { code: "validation.wrong_type", expected: `a whole number from ${min}` }
			: Number.isSafeInteger(value) && value >= min
				? null
				: { code: "validation.bad_value", expected: `a whole number from ${min}` };

const positiveInteger = wholeNumberFrom(1);
const count = wholeNumberFrom(0);

const changedPaths: ValueCheck = (value) => {
	if (!Array.isArray(value)) return { code: "validation.wrong_type", expected: "a list of paths" };
	if (value.length > GIT_LINK_PATHS_MAX) {
		return { code: "validation.bad_value", expected: `at most ${GIT_LINK_PATHS_MAX} paths` };
	}
	for (const item of value) {
		if (typeof item !== "string") {
			return { code: "validation.wrong_type", expected: "a list of paths as strings" };
		}
		const problem = pathProblem(item);
		if (problem !== null) {
			return {
				code: "validation.bad_value",
				expected: `paths relative to the repository's root, but ${JSON.stringify(item)}: ${problem}`,
			};
		}
	}
	return null;
};

/** ADR 0028's frontmatter of a Git link file. */
export const GIT_LINK_RULES: FileRules = {
	noun: "The Git link",
	keys: {
		uid: { required: true, check: uid },
		id: { required: true, check: gitLinkId },
		project_uid: { required: true, check: uid },
		issue_uid: { required: true, check: uid },
		kind: { required: true, check: oneOf(GIT_LINK_KINDS) },
		repository: { required: false, check: repositoryKey },
		remote: { required: false, check: remote },
		branch: { required: false, check: branchName },
		head: { required: false, check: commitId },
		base: { required: false, check: branchName },
		commit: { required: false, check: commitId },
		subject: { required: false, check: singleLine },
		url: { required: false, check: pullRequestUrl },
		number: { required: false, check: positiveInteger },
		state: { required: false, check: oneOf(PULL_REQUEST_STATES) },
		merge_commit: { required: false, check: commitId },
		paths: { required: false, check: changedPaths },
		paths_truncated: { required: false, check: count },
		removed: { required: false, check: boolean },
		source: { required: true, check: oneOf(["told", "checkout"]) },
		actor: { required: true, check: singleLine },
		agent: { required: false, check: agentName },
		via: { required: true, check: singleLine },
		session: { required: false, check: uid },
		created_at: { required: true, check: timestamp },
		extensions: { required: false, check: extensions },
	},
	reserved: new Set(),
};

/** The key that names a kind's target (ADR 0028). */
const TARGET_KEY: Readonly<Record<GitLinkKind, "branch" | "commit" | "url">> = {
	branch: "branch",
	commit: "commit",
	pull_request: "url",
};

/** One Git link file as read and checked on its own. */
export interface GitLinkFile {
	/** The file name in `.shipfr/git-links/`. */
	readonly name: string;
	readonly issueUid: string | null;
	/** True when the file has no error, so it takes part in the issue's current links. */
	readonly valid: boolean;
	readonly view: GitLinkView;
}

/** A Git link file as it is on disk: its values where they follow their rule, and every problem on its own. */
export function viewGitLink(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	owner: ProjectOwner,
): GitLinkFile {
	const file = `${GIT_LINKS_FOLDER}/${name}`;
	const fallbackId = gitLinkNameId(name) ?? name.replace(/\.md$/, "");
	const empty = (revision: string | null, diagnostics: readonly Diagnostic[]): GitLinkFile => ({
		name,
		issueUid: null,
		valid: false,
		view: {
			id: fallbackId,
			uid: null,
			file,
			kind: null,
			repository: null,
			remote: null,
			branch: null,
			head: null,
			base: null,
			commit: null,
			subject: null,
			url: null,
			number: null,
			state: null,
			merge_commit: null,
			paths: [],
			paths_truncated: 0,
			removed: false,
			source: null,
			actor: null,
			agent: null,
			via: null,
			session: null,
			created_at: null,
			note: null,
			revision,
			diagnostics,
		},
	});
	if (read.kind === "unreadable") {
		return empty(null, [unreadableDiagnostic(file, read)]);
	}
	const { source } = read;
	if (!source.ok) return empty(source.revision, source.diagnostics);

	const validation = validateFrontmatter(source, GIT_LINK_RULES);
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
	const kind = value<GitLinkKind>("kind");
	if (
		kind !== null &&
		!validation.brokenKeys.has(TARGET_KEY[kind]) &&
		value(TARGET_KEY[kind]) === null
	) {
		diagnostics.push({
			code: "validation.missing_key",
			severity: "error",
			message: `\`${TARGET_KEY[kind]}\` is required for a ${kind.replace("_", " ")} link.`,
			...at("kind"),
		});
	}
	const id = value<string>("id");
	// The name's ID compared ignoring case, as the file was found (ADR 0037 C9).
	const named = gitLinkNameId(name);
	if (id !== null && named !== null && named.toLowerCase() !== id.toLowerCase()) {
		diagnostics.push({
			code: "identity.file_name_mismatch",
			severity: "warning",
			message: `The file is named ${name}, but its \`id\` is ${id}.`,
			...at("id"),
		});
	}
	const ordered = sortDiagnostics(diagnostics);
	const note = trimBlankLines(source.body);
	return {
		name,
		issueUid: value("issue_uid"),
		valid: !hasError(ordered),
		view: {
			id: id ?? fallbackId,
			uid: value("uid"),
			file,
			kind,
			repository: value("repository"),
			remote: value("remote"),
			branch: value("branch"),
			head: value("head"),
			base: value("base"),
			commit: value("commit"),
			subject: value("subject"),
			url: value("url"),
			number: value("number"),
			state: value<PullRequestState>("state"),
			merge_commit: value("merge_commit"),
			paths: value<string[]>("paths") ?? [],
			paths_truncated: value<number>("paths_truncated") ?? 0,
			removed: value<boolean>("removed") ?? false,
			source: value<GitLinkSource>("source"),
			actor: value("actor"),
			agent: value("agent"),
			via: value("via"),
			session: value("session"),
			created_at: value("created_at"),
			note: note === "" ? null : note,
			revision: source.revision,
			diagnostics: ordered,
		},
	};
}

/** The text without blank lines at its start and end, line endings as `\n`. */
function trimBlankLines(text: string): string {
	return text
		.replace(/\r\n/g, "\n")
		.replace(/^(?:[ \t]*\n)+/, "")
		.replace(/(?:\n[ \t]*)+$/, "")
		.replace(/^[ \t]*$/, "");
}

/** Whether a file name may hold one of the issue's Git links: its ID, `-g`, a number, in any case. */
function namesIssueGitLink(issueId: string): (name: string) => boolean {
	const prefix = `${issueId.toLowerCase()}-g`;
	return (name) => {
		const lower = name.toLowerCase();
		return lower.startsWith(prefix) && /^[0-9]+\.md$/.test(lower.slice(prefix.length));
	};
}

/**
 * The Git link files whose names may belong to the issue, read and checked on their own, oldest first; a file removed
 * meanwhile is left out, and so is one whose `issue_uid` names another issue.
 */
export async function loadIssueGitLinks(
	content: ContentReader,
	root: string,
	owner: ProjectOwner,
	issue: { readonly id: string | null; readonly uid: string | null },
): Promise<Outcome<GitLinkFile[]>> {
	if (issue.id === null) return success([]);
	const folder = await content.listGitLinkFiles(root);
	if (folder.kind === "unreadable") {
		return failure(
			"io.failure",
			`${GIT_LINKS_FOLDER} at ${root} can't be read: ${folder.message}.`,
			{
				details: { path: root },
			},
		);
	}
	const keep = namesIssueGitLink(issue.id);
	const reads = await Promise.all(
		folder.names
			.filter(keep)
			.map(
				async (name): Promise<[string, SourceRead]> => [
					name,
					await content.readGitLinkFile(root, name),
				],
			),
	);
	const files: GitLinkFile[] = [];
	for (const [name, read] of reads) {
		if (read.kind === "missing") continue;
		const file = viewGitLink(name, read, owner);
		if (file.issueUid !== null && issue.uid !== null && file.issueUid !== issue.uid) continue;
		files.push(file);
	}
	return success(sortGitLinks(files));
}

/**
 * Records in order (ADR 0028): by `created_at`, then by number. A file without a valid time goes after those with one,
 * by number; one without a number after those with one, by name.
 */
function sortGitLinks(files: readonly GitLinkFile[]): GitLinkFile[] {
	const n = (file: GitLinkFile): number =>
		numberOf(file.view.id) ?? numberOf(gitLinkNameId(file.name)) ?? Number.POSITIVE_INFINITY;
	return [...files].sort((a, b) => {
		const at = a.view.created_at;
		const bt = b.view.created_at;
		if (at !== bt) {
			if (at === null) return 1;
			if (bt === null) return -1;
			const byTime = Date.parse(at) - Date.parse(bt);
			if (byTime !== 0) return byTime;
		}
		const byNumber = n(a) - n(b);
		if (byNumber !== 0 && !Number.isNaN(byNumber)) return byNumber;
		return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
	});
}

/**
 * What a link names (ADR 0028): its kind, its repository (the key, else the remote) and its branch, commit or URL. A
 * pull request's URL names its repository already. Null for a record without a valid kind or target.
 */
export function targetOf(
	view: Pick<GitLinkView, "kind" | "branch" | "commit" | "url" | "repository" | "remote">,
): string | null {
	if (view.kind === null) return null;
	const value = view[TARGET_KEY[view.kind]];
	if (value === null) return null;
	if (view.kind === "pull_request") return `pull_request ${value}`;
	return `${view.kind} ${view.repository ?? view.remote ?? ""} ${value}`;
}

/**
 * The current links among an issue's records, oldest first (ADR 0028): for each target, its newest valid record wins,
 * and a target whose newest record is a removal has no current link. Ordered by when the winning record was made.
 */
export function currentGitLinks(files: readonly GitLinkFile[]): GitLinkView[] {
	const newest = new Map<string, GitLinkView>();
	for (const file of files) {
		if (!file.valid) continue;
		const target = targetOf(file.view);
		if (target === null) continue;
		// `files` are oldest first: a later record replaces the earlier one and moves to the end.
		newest.delete(target);
		newest.set(target, file.view);
	}
	return [...newest.values()].filter((view) => !view.removed);
}

/** How a link is named in a line: `branch atl-44`, `commit 3310adc9e1f0`, `PR #812` (else its URL). */
export function gitLinkTarget(
	view: Pick<GitLinkView, "kind" | "branch" | "commit" | "url" | "number">,
): string {
	switch (view.kind) {
		case "branch":
			return `branch ${view.branch ?? "?"}`;
		case "commit":
			return `commit ${(view.commit ?? "?").slice(0, 12)}`;
		case "pull_request":
			return view.number === null ? `PR ${view.url ?? "?"}` : `PR #${view.number}`;
		default:
			return "a Git link";
	}
}

/**
 * The next Git link ID of an issue: one more than the highest number among its files' names and `id`s (ADR 0028,
 * numbered as comments are). `names` are every name in the folder; only the issue's count.
 */
export function nextGitLinkId(
	issueId: string,
	names: readonly string[],
	files: readonly GitLinkFile[],
): string {
	const keep = namesIssueGitLink(issueId);
	let highest = 0;
	for (const name of names) {
		if (!keep(name)) continue;
		const n = Number(name.slice(issueId.length + 2, -3));
		if (Number.isSafeInteger(n) && n > highest) highest = n;
	}
	const prefix = `${issueId.toLowerCase()}-g`;
	for (const file of files) {
		const n = numberOf(file.view.id);
		if (n !== null && file.view.id.toLowerCase().startsWith(prefix) && n > highest) highest = n;
	}
	return `${issueId}-g${highest + 1}`;
}
