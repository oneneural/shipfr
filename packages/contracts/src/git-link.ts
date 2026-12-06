import type { Scope } from "./api.ts";
import type { CommentAuthor } from "./comment.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { ProjectRef } from "./issue.ts";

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
}

/**
 * Records a Git link on an issue, as told (ADR 0028): a new file, never over another, numbered under the project lock.
 * `kind` says which of `branch`, `commit` and `url` names the target.
 */
export interface AddGitLinkInput {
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
	readonly link: GitLinkView;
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
}
