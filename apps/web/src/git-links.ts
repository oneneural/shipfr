import type {
	AddGitLinkInput,
	DerivedGitLink,
	GitLinkChange,
	GitLinkKind,
	GitLinkView,
	Scope,
} from "@shipfr/contracts";

// What the issue page's Git links section says and sends (ADR 0028): the same words as the CLI's `issue links`.

/** Said wherever links are listed: a branch is never shown as merged. */
export const NOT_PROOF = "a branch is not proof of merge";

/** The kinds a person adds from the page, with the label of what each names. */
export const ADD_KINDS: readonly { readonly kind: GitLinkKind; readonly label: string }[] = [
	{ kind: "branch", label: "Branch" },
	{ kind: "commit", label: "Commit" },
	{ kind: "pull_request", label: "PR URL" },
];

/** What a link names, as the page shows it: `branch atl-44 at 4f2c9e1d0a7b`, `commit 3310adc9e1f0`, `PR #812`. */
export function linkTarget(link: GitLinkView): string {
	switch (link.kind) {
		case "branch":
			return `branch ${link.branch ?? "?"}${link.head === null ? "" : ` at ${link.head.slice(0, 12)}`}`;
		case "commit":
			return `commit ${(link.commit ?? "?").slice(0, 12)}`;
		case "pull_request":
			return link.number === null ? `PR ${link.url ?? "?"}` : `PR #${link.number}`;
		default:
			return link.id;
	}
}

/** The repository a link names: its binding key, else its remote; null when it names none. */
export function linkRepository(link: GitLinkView): string | null {
	return link.repository ?? link.remote;
}

/** Who recorded it: `ship-cl (claude-1) via mcp`; `unknown` when the file doesn't say. */
export function linkAuthor(link: Pick<GitLinkView, "actor" | "agent" | "via">): string {
	const agent = link.agent === null || link.agent === link.actor ? "" : ` (${link.agent})`;
	const via = link.via === null ? "" : ` via ${link.via}`;
	return `${link.actor ?? "unknown"}${agent}${via}`;
}

/**
 * How a current link is worded (ADR 0028's table): the proof one issue's read gives, else what the record says. A
 * branch is never worded merged; a pull request is merged only as told.
 */
export function linkProof(link: GitLinkView): string {
	if (link.proof !== undefined) return link.proof;
	if (link.removed) return "removed";
	return link.kind === "pull_request" ? toldState(link) : "";
}

/** A pull request's state as its record tells it, with its merge commit. */
function toldState(link: GitLinkView): string {
	const state = link.state === null ? "state not told" : `${link.state} (told)`;
	return link.merge_commit === null
		? state
		: `${state}; merge commit ${link.merge_commit.slice(0, 12)}`;
}

/** What one record of the history says it did: a removal, a pull request's told state, or the link itself. */
export function recordText(link: GitLinkView): string {
	if (link.diagnostics.some((each) => each.severity === "error")) return "has errors, not counted";
	if (link.removed) return "removed";
	if (link.kind === "pull_request") return toldState(link);
	return link.source === "checkout" ? "read from a checkout" : "told";
}

/** A derived link's words (ADR 0028, call D): its entry, branch and proof; never merged. */
export function derivedText(link: DerivedGitLink): string {
	return [link.entry, link.branch === null ? null : `branch ${link.branch}`, link.proof]
		.filter((part): part is string => part !== null && part !== "")
		.join(" · ");
}

/** A pull request that isn't merged as told can be marked merged from the page. */
export function canMarkMerged(link: GitLinkView): boolean {
	return link.kind === "pull_request" && !link.removed && link.state !== "merged";
}

/**
 * The author a page sends: the service replaces it with the local user, from the web (ADR 0020, ADR 0028), so this
 * is never recorded. The input's type needs one.
 */
const PAGE_AUTHOR = { actor: "web", via: "web" } as const;

/** The input that adds a link as told: a branch, a commit or a pull request's URL, and an optional note. */
export function addInput(
	scope: Scope,
	issueRef: string,
	kind: GitLinkKind,
	value: string,
	note: string,
	idempotencyKey: string,
): AddGitLinkInput {
	const target = value.trim();
	const told =
		kind === "branch"
			? { branch: target }
			: kind === "commit"
				? { commit: target }
				: { url: target };
	return {
		scope,
		ref: issueRef,
		kind,
		...told,
		...noteOf(note),
		author: PAGE_AUTHOR,
		idempotency_key: idempotencyKey,
	};
}

/** The input that marks a pull request merged, with the commit it was merged as when given. */
export function mergedInput(
	scope: Scope,
	issueRef: string,
	link: string,
	mergeCommit: string,
	idempotencyKey: string,
): AddGitLinkInput {
	const commit = mergeCommit.trim();
	return {
		scope,
		ref: issueRef,
		link,
		state: "merged",
		...(commit === "" ? {} : { merge_commit: commit }),
		author: PAGE_AUTHOR,
		idempotency_key: idempotencyKey,
	};
}

/** The input that removes a link. */
export function removeInput(
	scope: Scope,
	issueRef: string,
	link: string,
	idempotencyKey: string,
): AddGitLinkInput {
	return {
		scope,
		ref: issueRef,
		link,
		removed: true,
		author: PAGE_AUTHOR,
		idempotency_key: idempotencyKey,
	};
}

function noteOf(note: string): { note?: string } {
	return note.trim() === "" ? {} : { note: note.trim() };
}

/** Which of the page's fields a refusal names (`details.field`): the target's, the note's or the merge commit's. */
export function refusedField(
	details: Readonly<Record<string, unknown>> | undefined,
): "value" | "note" | "merge_commit" | null {
	const field = typeof details?.field === "string" ? details.field : null;
	if (field === null) return null;
	if (field === "note") return "note";
	if (field === "merge_commit") return "merge_commit";
	if (["kind", "branch", "commit", "url", "remote", "repository"].includes(field)) return "value";
	return null;
}

/** What the page says after a write: nothing for a new or changed record, a line when the same facts wrote nothing. */
export function changeNotice(change: GitLinkChange): string | null {
	return change === "unchanged" ? "The link says this already, so nothing was written." : null;
}
