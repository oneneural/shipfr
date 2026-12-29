import type { Scope } from "./api.ts";
import type { CommentAuthor } from "./comment.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { ProjectRef } from "./issue.ts";
import type { SecretAllowance } from "./secrets.ts";

/** The folder of Git link files, relative to the project root (ADR 0001 reserved it; ADR 0028). */
export const GIT_LINKS_FOLDER = ".shipfr/git-links";

/** The most bytes a Git link's note may have, in UTF-8 (ADR 0028): a comment's limit. */
export const GIT_LINK_NOTE_MAX = 64 * 1024;

/** The most changed paths one Git link records (ADR 0028); a checkout with more records how many it left out. */
export const GIT_LINK_PATHS_MAX = 500;

/** What a Git link names (ADR 0028). */
export type GitLinkKind = "branch" | "commit" | "pull_request";

export const GIT_LINK_KINDS: readonly GitLinkKind[] = ["branch", "commit", "pull_request"];

/** A pull request's state, as someone told ShipFR (ADR 0028): never read from a Git host. */
export type PullRequestState = "open" | "merged" | "closed";

export const PULL_REQUEST_STATES: readonly PullRequestState[] = ["open", "merged", "closed"];

/** Where a link's facts came from: `told` by whoever recorded it, or read from a `checkout` by local Git. */
export type GitLinkSource = "told" | "checkout";

/** At most this many commits are compared with a base in one issue's read (ADR 0028): the newest links' first. */
export const GIT_LINK_LOCAL_CHECK_MAX = 20;

/**
 * Where a link's commit is in local Git (ADR 0028, call C), as one issue's read finds it; computed, never stored.
 * - `in_base`: an ancestor of `base` (`git merge-base --is-ancestor`).
 * - `not_in_base`: in the repository, not in `base`.
 * - `not_found`: not in the local repository.
 * - `not_checked`: `reason` says why.
 */
export interface GitLinkLocal {
	/** The commit checked: a pull request's merge commit, a branch's head, a commit, or an execution's revision. */
	readonly commit: string;
	readonly status: "in_base" | "not_in_base" | "not_found" | "not_checked";
	/** The branch it was compared with; null when it wasn't. */
	readonly base: string | null;
	/**
	 * Why it wasn't checked, or wasn't compared: `no_repository` (no local repository for it), `git_unavailable`,
	 * `no_base`, `base_not_found`, `past_newest` (beyond the newest `GIT_LINK_LOCAL_CHECK_MAX`) or `incomplete_clone` (a
	 * clone made with a depth, whose history ends before it can tell); null otherwise.
	 */
	readonly reason:
		| "no_repository"
		| "git_unavailable"
		| "no_base"
		| "base_not_found"
		| "past_newest"
		| "incomplete_clone"
		| null;
	/** Git's own message, for `git_unavailable`; what the clone lacks and what to run, for `incomplete_clone`; else null. */
	readonly message: string | null;
}

/** A Git link as ShipFR knew it already, from an execution's `Branch` and `Revision` facts (ADR 0028, call D). */
export interface DerivedGitLink {
	/** The execution (`ATL-44-e2`). */
	readonly execution: string;
	/** The entry the facts are from: `Submitted`, or `Handoff 2`. */
	readonly entry: string;
	/** The entry's `At` fact; null when missing. */
	readonly at: string | null;
	readonly branch: string | null;
	readonly revision: string | null;
	/** The revision in local Git, when it is a commit ID; null otherwise. */
	readonly local: GitLinkLocal | null;
	/** How every client words it; never "merged". */
	readonly proof: string;
}

/** What a write did (ADR 0028): a new link, a change of a current one, a removal, or nothing, as the same facts. */
export type GitLinkChange = "added" | "changed" | "removed" | "unchanged";

/** Who records a Git link: a label, not proof, as for a comment (ADR 0021, ADR 0028). */
export type GitLinkAuthor = CommentAuthor;

/** One Git link record, as read from its file (`.shipfr/git-links/<issue ID>-g<n>.md`). */
export interface GitLinkView {
	/** `<issue ID>-g<n>` (`SHIP-9-g2`); from the file name when the frontmatter has no valid one. */
	readonly id: string;
	/** The record's UID; null when its file has no valid one. */
	readonly uid: string | null;
	/** Relative to the project root. */
	readonly file: string;
	/** Null when the file has no valid `kind`. */
	readonly kind: GitLinkKind | null;
	/** A key of the descriptor's `repositories` (ADR 0016); null when the record names none. */
	readonly repository: string | null;
	/** The repository's normalized remote (`github.com/acme/atlas`); null when not known. */
	readonly remote: string | null;
	/** A branch's short name (never `refs/heads/`); for a pull request, its head branch when told. */
	readonly branch: string | null;
	/** The commit a branch pointed at when it was recorded: the checkout revision. */
	readonly head: string | null;
	/** What a branch's `paths` were compared with. */
	readonly base: string | null;
	/** A commit's ID, lowercase hex: full when read from local Git, as given when told. */
	readonly commit: string | null;
	/** A commit's first line, when read from local Git. */
	readonly subject: string | null;
	/** A pull request's URL: `https`, no user, query or fragment. */
	readonly url: string | null;
	/** A pull request's number, parsed from a known URL form. */
	readonly number: number | null;
	/** A pull request's state as told; null when no one told it. */
	readonly state: PullRequestState | null;
	/** The commit a pull request was merged as, when told. */
	readonly merge_commit: string | null;
	/** Changed paths, relative to the repository's root. */
	readonly paths: readonly string[];
	/** How many changed paths were left out past `GIT_LINK_PATHS_MAX`; 0 when none. */
	readonly paths_truncated: number;
	/** True for a record that removes the link to its target. */
	readonly removed: boolean;
	readonly source: GitLinkSource | null;
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	readonly session: string | null;
	readonly created_at: string | null;
	/** The record's Markdown note; null when it has none or the file can't be parsed. */
	readonly note: string | null;
	/** The SHA-256 of the file's bytes; null when it can't be read. */
	readonly revision: string | null;
	readonly diagnostics: readonly Diagnostic[];
	/** On a current link of one issue's read: its commit in local Git; null when it names none. */
	readonly local?: GitLinkLocal | null;
	/**
	 * On a current link of one issue's read: how every client words it (ADR 0028's table), such as
	 * `merged (told by dana); merge commit 3310adc9e1f0 is in local main`. A branch is never worded merged.
	 */
	readonly proof?: string;
}

/**
 * An issue's Git links (ADR 0028): `current` holds the newest record of each target that isn't a removal, in the
 * order their newest records were made; `records` counts every record of the issue; `invalid` lists the records whose
 * files have errors, which take no part in `current`.
 */
export interface IssueGitLinks {
	readonly current: readonly GitLinkView[];
	readonly records: number;
	readonly invalid: readonly GitLinkView[];
	/** The links its executions' facts name, newest first; never records (ADR 0028, call D). */
	readonly derived: readonly DerivedGitLink[];
}

/**
 * Records a Git link on an issue, as told (ADR 0028): a new file, never over another, numbered under the project lock.
 * `kind` says which of `branch`, `commit` and `url` names the target.
 */
export interface AddGitLinkInput extends SecretAllowance {
	readonly scope: Scope;
	/** The issue: a readable ID (`ATL-42`, any case) or a UID. */
	readonly ref: string;
	/** What the link names; left out with `checkout`, which reads it from Git. */
	readonly kind?: GitLinkKind;
	/**
	 * Read the link from the caller's checkout (`scope.cwd`, SHIP-331.2): its branch, HEAD, origin, the paths changed
	 * since `base`, and whether the work tree is dirty. A detached HEAD is recorded as a commit. Takes no `kind`,
	 * `branch`, `commit`, `url`, `remote` or `paths`.
	 */
	readonly checkout?: boolean;
	/** With `checkout`: what the changed paths are compared with; default `origin`'s HEAD when it exists locally. */
	readonly base?: string;
	/**
	 * A link ID (`ATL-42-g1`) naming the target to change or remove, instead of `kind` and its target; takes no
	 * `repository` or `remote` either.
	 */
	readonly link?: string;
	/** For a pull request: its state, as told. */
	readonly state?: PullRequestState;
	/** For a pull request: the commit it was merged as (7 to 64 hex digits); implies `merged` when no state is given. */
	readonly merge_commit?: string;
	/** Removes the target's link: a record with `removed: true`; takes no other fact than a note. */
	readonly removed?: boolean;
	/** The branch's short name, for `branch`; a pull request's head branch, optionally. */
	readonly branch?: string;
	/** For `commit`: 7 to 64 hex digits. */
	readonly commit?: string;
	/** For `pull_request`: an `https` URL with no user or password. */
	readonly url?: string;
	/** A key of the descriptor's `repositories`. */
	readonly repository?: string;
	/** A remote URL in any form Git takes; stored normalized (ADR 0016). */
	readonly remote?: string;
	/** Changed paths, relative to the repository's root; at most `GIT_LINK_PATHS_MAX`. */
	readonly paths?: readonly string[];
	/** A note in Markdown, at most `GIT_LINK_NOTE_MAX` bytes in UTF-8. */
	readonly note?: string;
	/** Who records it. Not part of the idempotency comparison. */
	readonly author: GitLinkAuthor;
	/** Makes the write safe to send again, as for a comment. */
	readonly idempotency_key?: string;
}

export interface GitLinkAdd {
	readonly project: ProjectRef;
	readonly issue: { readonly uid: string; readonly id: string | null };
	/** The record written; for `unchanged`, the target's newest record, as it stands. */
	readonly link: GitLinkView;
	readonly change: GitLinkChange;
}

/** An issue's Git links: the current ones, and every record oldest first. */
export interface ListGitLinksInput {
	readonly scope: Scope;
	/** The issue: a readable ID (any case) or a UID. */
	readonly ref: string;
}

export interface GitLinkList {
	readonly project: ProjectRef;
	readonly issue: { readonly uid: string | null; readonly id: string | null };
	/** As `IssueGitLinks.current`. */
	readonly current: readonly GitLinkView[];
	/** Every record of the issue, oldest first, removals and invalid files included. */
	readonly records: readonly GitLinkView[];
	/** As `IssueGitLinks.derived`. */
	readonly derived: readonly DerivedGitLink[];
}
