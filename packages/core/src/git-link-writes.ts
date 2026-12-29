import {
	type AddGitLinkInput,
	type Diagnostic,
	FORMAT_VERSION,
	GIT_LINK_KINDS,
	GIT_LINK_NOTE_MAX,
	GIT_LINK_PATHS_MAX,
	GIT_LINKS_FOLDER,
	type GitLinkAdd,
	type GitLinkAuthor,
	type GitLinkChange,
	type GitLinkKind,
	type GitLinkSource,
	type GitLinkView,
	NO_CALLER_FOLDER,
	type Outcome,
	type ProjectDetail,
	PULL_REQUEST_STATES,
	type PullRequestState,
} from "@shipfr/contracts";
import { trimBlankLines, withoutEnding } from "@shipfr/markdown";
import { AGENT_NAME } from "./agents.ts";
import { cloneGapText } from "./clone-gap.ts";
import { publish } from "./events.ts";
import type { ProjectOwner } from "./forks.ts";
import {
	branchProblem,
	type GitLinkFile,
	gitLinkTarget,
	isGitLinkId,
	loadIssueGitLinks,
	nextGitLinkId,
	parsePullRequestUrl,
	pathProblem,
	targetOf,
	viewGitLink,
} from "./git-links.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { findIssue, loadIssues, parseIssueRef, refOf } from "./issues.ts";
import { journaledWrite } from "./journal.ts";
import { folderFailure } from "./link-out.ts";
import { failure, success } from "./outcome.ts";
import type {
	Clock,
	CloneGap,
	ContentStore,
	EventSink,
	GitReader,
	IdGenerator,
	NewIssueField,
	ProjectLocks,
	Registry,
	RuntimeStore,
} from "./ports.ts";
import { entryOf, viewProject } from "./project-view.ts";
import { normalizeRemote } from "./repositories.ts";
import { wholeSeconds } from "./time.ts";
import { isSingleLine } from "./values.ts";
import { decorate, withWriteLock } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";

interface GitLinkPorts {
	readonly content: ContentStore;
	readonly registry: Registry;
	readonly git: GitReader;
	readonly locks: ProjectLocks;
	readonly clock: Clock;
	readonly ids: IdGenerator;
	readonly runtime: RuntimeStore;
	readonly events?: EventSink;
}

/** How often a name that appeared after the scan is numbered again before giving up. */
const ATTEMPTS = 3;

const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const COMMIT = /^[0-9a-f]{7,64}$/;
const encoder = new TextEncoder();

/** A link's facts as checked, before the project's repositories are looked at. */
interface TargetFacts {
	readonly kind: GitLinkKind;
	readonly branch: string | null;
	readonly commit: string | null;
	readonly url: string | null;
	readonly number: number | null;
	/** The remote the URL names, for a known pull request form. */
	readonly urlRemote: string | null;
	readonly repository: string | null;
	readonly remote: string | null;
	readonly paths: readonly string[];
	readonly note: string | null;
	/** A branch's commit when recorded, read from the checkout. */
	readonly head: string | null;
	/** What a checkout's paths were compared with. */
	readonly base: string | null;
	/** A commit's first line, read from local Git. */
	readonly subject: string | null;
	/** How many changed paths were left out past `GIT_LINK_PATHS_MAX`. */
	readonly pathsTruncated: number;
	readonly source: GitLinkSource;
	/** A pull request's state, as told. */
	readonly state: PullRequestState | null;
	/** The commit a pull request was merged as, as told. */
	readonly mergeCommit: string | null;
	/** A record that removes the target's link. */
	readonly removed: boolean;
	/** The link ID naming the target, instead of the kind and its target; the rest is filled from its records. */
	readonly link: string | null;
}

/** What local Git said about a told commit, kept when the caller's repository is the link's. */
interface CommitFound {
	/** The full ID; null when the clone lacks the commit, with `gap` saying why. */
	readonly commit: string | null;
	readonly subject: string | null;
	readonly paths: readonly string[];
	readonly pathsTruncated: number;
	/** Why the commit, or its paths, couldn't be read; null when nothing is missing. */
	readonly gap: CloneGap | null;
	/** The caller's `origin`, normalized; null without one. */
	readonly remote: string | null;
}

/** A checkout capture's facts, and the common Git directory a binding names. */
interface Captured {
	readonly facts: TargetFacts;
	readonly commonDir: string;
	readonly warnings: readonly Diagnostic[];
}

/**
 * The warning for a link recorded without what its clone lacks (ADR 0028): `lacks` is what the record doesn't hold, and
 * `fetches` the command that brings it into a clone made with a filter.
 */
function incomplete(gap: CloneGap, lacks: string, fetches: string): Diagnostic {
	const why = gap.kind === "failed" ? gap.message : cloneGapText(gap.kind, fetches);
	return {
		code: "git_link.incomplete",
		severity: "warning",
		message: `${lacks}: ${why}.${gap.kind === "failed" ? "" : " Then link it again."}`,
	};
}

/** The warning for a commit's record without its paths, or without the commit itself. */
function commitGap(gap: CloneGap, commit: string, found: boolean): Diagnostic {
	const name = commit.slice(0, 12);
	if (found) {
		return incomplete(
			gap,
			`The files commit ${name} changed can't be told, so none are recorded`,
			`git show --name-only ${name}`,
		);
	}
	return incomplete(
		gap,
		`Commit ${name} ${gap.kind === "failed" ? "can't be read" : "isn't here"}, so it is recorded as told, without its subject and files`,
		// A remote gives a commit by its full ID only.
		commit.length >= 40 ? `git fetch origin ${commit}` : "git fetch origin",
	);
}

/**
 * Records a Git link on an issue (ADR 0028), as told or read from the caller's checkout (`folder`). Every value is
 * checked first. With `checkout`, local Git is read before the lock: the branch, HEAD, origin, the paths changed
 * since the base and whether the work tree is dirty; outside a work tree or without Git, nothing is written. A told
 * commit the caller's repository has is stored in full with its subject and paths. Nothing reaches the network.
 * Under the project lock, core finds the issue, checks a named repository against the descriptor's `repositories`,
 * lists `.shipfr/git-links/`, takes the issue's next number (`<issue ID>-g<n>`) and asks the writer to create the file,
 * never over an existing one: a name that appeared meanwhile is numbered again. No claim and no revision are needed,
 * and the issue file is not written. With an idempotency key, a repeated call returns the first one's result.
 */
export async function addGitLink(
	ports: GitLinkPorts,
	project: ProjectDetail,
	input: Omit<AddGitLinkInput, "scope">,
	folder: string,
): Promise<Outcome<GitLinkAdd>> {
	const ref = parseIssueRef(input.ref);
	if (!ref.ok) return ref;
	const told =
		input.checkout === true
			? parseCheckoutInput(input)
			: input.link !== undefined
				? parseLinkInput(input)
				: parseTarget(input);
	if (!told.ok) return told;
	const author = parseAuthor(input.author);
	if (!author.ok) return author;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	// Local Git, before the lock: it may take a while, and it decides nothing about the project's files.
	let facts: TargetFacts = told.value;
	let captured: Captured | null = null;
	let local: CommitFound | null = null;
	if (input.checkout === true) {
		const read = await captureCheckout(ports.git, folder, told.value);
		if (!read.ok) return read;
		captured = read.value;
		facts = captured.facts;
	} else if (
		told.value.kind === "commit" &&
		told.value.commit !== null &&
		folder !== NO_CALLER_FOLDER
	) {
		local = await findCommit(ports.git, folder, told.value.commit);
	}
	const warnings = [...(captured?.warnings ?? [])];
	const keyed =
		key.value === null
			? null
			: {
					key: key.value,
					operation: "git_link.add" as const,
					projectUid: project.uid,
					// The author is not compared: a resend after a reconnect may come from a new session.
					input: { ...withoutAuthor(input), idempotency_key: key.value },
				};
	return withWriteLock(ports, project, async (gate) => {
		return decorate(
			await journaledWrite<GitLinkAdd>(ports, project, "git_link.add", keyed, async (session) => {
				// Read again under the lock: another writer may have changed the project since it was resolved.
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const repository = resolveRepository(facts, current, captured?.commonDir ?? null);
				if (!repository.ok) return repository;
				const resolved = { ...withCommit(facts, repository.value, local), ...repository.value };
				const issues = await loadIssues(ports.content, current);
				if (!issues.ok) return issues;
				const found = findIssue(issues.value, ref.value, current, "Link Git to");
				if (!found.ok) return found;
				const { uid: issueUid, id: issueId } = found.value.detail;
				if (issueUid === null || issueId === null) {
					return failure(
						"validation.failed",
						`${found.value.detail.file} has no valid \`uid\` or \`id\`, so a Git link can't name it.`,
						{
							hint: `Fix ${found.value.detail.file} so \`shipfr issue show\` reads it, then link again.`,
							details: { file: found.value.detail.file },
						},
					);
				}
				// The target's records, read under the lock: a change carries the current facts forward, and a repeat of
				// them writes nothing.
				const loaded = await loadIssueGitLinks(ports.content, current.path, current, {
					uid: issueUid,
					id: issueId,
				});
				if (!loaded.ok) return loaded;
				const settled = settleChange(resolved, loaded.value, issueId);
				if (!settled.ok) return settled;
				const kept =
					settled.value.change === "unchanged" ? settled.value.latest : settled.value.facts;
				// Said only when the record lacks it: paths told, or recorded before, are kept.
				if (local !== null && local.gap !== null && kept.paths.length === 0 && !kept.removed) {
					if (ofRepository(local, repository.value) && kept.commit !== null) {
						warnings.push(commitGap(local.gap, kept.commit, local.commit !== null));
					}
				}
				if (settled.value.change === "unchanged") {
					return success(
						{
							project: refOf(current),
							issue: { uid: issueUid, id: issueId },
							link: settled.value.latest,
							change: "unchanged" as const,
						},
						warnings,
					);
				}
				const { facts: record, change } = settled.value;
				const uid = ports.ids.uuid();
				const createdAt = wholeSeconds(ports.clock.now());
				let name = "";
				for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
					const listed = await ports.content.listGitLinkFiles(current.path);
					if (listed.kind === "unreadable") {
						return folderFailure(GIT_LINKS_FOLDER, current.path, listed);
					}
					const id = nextGitLinkId(
						issueId,
						listed.names,
						await frontmatterIds(ports, current, issueId, listed.names),
					);
					name = `${id}.md`;
					const fields = newFields(
						{ uid, id, projectUid: current.uid, issueUid, createdAt },
						record,
						author.value,
					);
					const body = record.note === null ? "" : record.note;
					const planned = (revision: string): GitLinkAdd => ({
						project: refOf(current),
						issue: { uid: issueUid, id: issueId },
						link: plannedView(name, fields, body, revision, current),
						change,
					});
					const write = await ports.content.createGitLinkFile(
						current.path,
						name,
						{ fields, body },
						session.attempt({
							issueUid,
							issueId,
							expectedRevision: null,
							planned: (plan) => planned(plan.newRevision),
						}),
					);
					if (write.kind === "exists") {
						await session.discard();
						continue;
					}
					session.wrote();
					const result = planned(write.revision);
					publish(ports.events, {
						kind: "git_link.added",
						origin: "shipfr",
						project: { uid: current.uid, key: current.key, path: current.path },
						issue: { uid: issueUid, id: issueId, file: found.value.name, previous_file: null },
						revision: write.revision,
						fields: null,
						actor: author.value.actor,
						...(author.value.agent === undefined ? {} : { agent: author.value.agent }),
						...(author.value.session === undefined ? {} : { session: author.value.session }),
						git_link: {
							uid,
							id,
							file: result.link.file,
							kind: record.kind,
							target: gitLinkTarget(result.link),
							change,
							state: record.state,
						},
					});
					return success(result, warnings);
				}
				return failure(
					"conflict.issue_exists",
					`${GIT_LINKS_FOLDER}/${name} appeared while ShipFR was creating it, ${ATTEMPTS} times; nothing was written.`,
					{
						hint: "Another program is writing Git link files here. Try again when it has finished.",
						details: { file: `${GIT_LINKS_FOLDER}/${name}` },
					},
				);
			}),
			gate.value,
			undefined,
		);
	});
}

/** The input without its author, as an idempotent resend is compared. */
function withoutAuthor(input: Omit<AddGitLinkInput, "scope">): Record<string, unknown> {
	const { author: _author, ...rest } = input;
	return rest;
}

/**
 * The `id`s in the frontmatter of the issue's Git link files, read under the lock, so a file a person named otherwise
 * still holds its number. Only files whose names already say they are the issue's are read.
 */
async function frontmatterIds(
	ports: GitLinkPorts,
	project: ProjectDetail,
	issueId: string,
	names: readonly string[],
): Promise<GitLinkFile[]> {
	const prefix = `${issueId.toLowerCase()}-g`;
	const files: GitLinkFile[] = [];
	for (const name of names) {
		if (!name.toLowerCase().startsWith(prefix)) continue;
		const read = await ports.content.readGitLinkFile(project.path, name);
		if (read.kind !== "missing") files.push(viewGitLink(name, read, project));
	}
	return files;
}

const invalid = <T>(field: string, message: string, hint?: string): Outcome<T> =>
	failure("invalid_input", message, {
		...(hint === undefined ? {} : { hint }),
		details: { field },
	});

/** Checks what a told link names (ADR 0028): its kind, its target, the repository, the paths and the note. */
function parseTarget(input: Omit<AddGitLinkInput, "scope">): Outcome<TargetFacts> {
	const { kind } = input;
	if (typeof kind !== "string" || !(GIT_LINK_KINDS as readonly string[]).includes(kind)) {
		return invalid(
			"kind",
			`A Git link's kind is one of ${GIT_LINK_KINDS.join(", ")}, unless it is read from the checkout.`,
		);
	}
	const given = (name: "branch" | "commit" | "url"): string | null => {
		const value = input[name];
		return value === undefined ? null : value;
	};
	const branchText = given("branch");
	const commitText = given("commit");
	const urlText = given("url");
	// Exactly the target its kind needs; a pull request may also name its head branch.
	if (kind === "branch" && (branchText === null || commitText !== null || urlText !== null)) {
		return invalid("branch", "A branch link names one branch, and no commit or URL.");
	}
	if (kind === "commit" && (commitText === null || branchText !== null || urlText !== null)) {
		return invalid("commit", "A commit link names one commit, and no branch or URL.");
	}
	if (kind === "pull_request" && (urlText === null || commitText !== null)) {
		return invalid("url", "A pull request link names its URL, and no commit.");
	}

	let branch: string | null = null;
	if (branchText !== null) {
		const text = typeof branchText === "string" ? branchText.replace(/^refs\/heads\//, "") : "";
		const problem = typeof branchText === "string" ? branchProblem(text) : "it is not a string";
		if (problem !== null) {
			return invalid(
				"branch",
				`${JSON.stringify(branchText)} is not a branch name Git takes: ${problem}.`,
				"Give the branch's name as `git branch` shows it, such as atl-44-share-links.",
			);
		}
		branch = text;
	}

	let commit: string | null = null;
	if (commitText !== null) {
		const text = typeof commitText === "string" ? commitText.trim().toLowerCase() : "";
		if (!COMMIT.test(text)) {
			return invalid(
				"commit",
				`${JSON.stringify(commitText)} is not a commit ID: give 7 to 64 hex digits.`,
				"Copy it from `git log --oneline` or the pull request page.",
			);
		}
		commit = text;
	}

	let url: string | null = null;
	let number: number | null = null;
	let urlRemote: string | null = null;
	if (urlText !== null) {
		if (typeof urlText !== "string") return invalid("url", "A pull request's URL is a string.");
		const parsed = parsePullRequestUrl(urlText);
		if (!parsed.ok) return parsed;
		({ url, number } = parsed.value);
		urlRemote = parsed.value.remote;
	}

	let repository: string | null = null;
	if (input.repository !== undefined) {
		if (typeof input.repository !== "string" || input.repository === "") {
			return invalid(
				"repository",
				"A repository is named by its key, as `shipfr project show` lists it.",
			);
		}
		repository = input.repository;
	}
	let remote: string | null = null;
	if (input.remote !== undefined) {
		const normalized = typeof input.remote === "string" ? normalizeRemote(input.remote) : null;
		if (normalized === null) {
			return invalid(
				"remote",
				// Never repeats a user name or password the text carried.
				`${JSON.stringify(String(input.remote).replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/i, "$1…@"))} is not a remote with a host and a path.`,
				"Give it as `git remote get-url origin` prints it, such as git@github.com:acme/atlas.git.",
			);
		}
		remote = normalized;
	}
	if (urlRemote !== null && remote !== null && urlRemote !== remote) {
		return invalid(
			"remote",
			`The pull request's URL is in ${urlRemote}, not ${remote}.`,
			"Leave the remote out: the URL names it.",
		);
	}

	const paths = parsePaths(input.paths);
	if (!paths.ok) return paths;
	const change = parseChangeFacts(input, kind);
	if (!change.ok) return change;
	const note = parseNote(input.note);
	if (!note.ok) return note;
	return success({
		...change.value,
		link: null,
		kind,
		branch,
		commit,
		url,
		number,
		urlRemote,
		repository,
		remote: remote ?? urlRemote,
		paths: paths.value,
		note: note.value,
		head: null,
		base: null,
		subject: null,
		pathsTruncated: 0,
		source: "told",
	});
}

/** The keys a checkout capture reads from Git, so they can't be given with it. */
const READ_FROM_GIT = ["kind", "branch", "commit", "url", "remote", "paths"] as const;

/** Checks what a checkout capture may be given (ADR 0028): the base, the repository's key and the note. */
function parseCheckoutInput(input: Omit<AddGitLinkInput, "scope">): Outcome<TargetFacts> {
	for (const name of ["link", "state", "merge_commit", "removed"] as const) {
		if (input[name] !== undefined) {
			return invalid(
				name,
				`A link read from the checkout records what Git reads there, so ${name} can't be given with it.`,
				"Record the change as told, without --checkout.",
			);
		}
	}
	for (const name of READ_FROM_GIT) {
		if (input[name] !== undefined) {
			return invalid(
				name,
				`A link read from the checkout takes its kind, branch, commit, remote and paths from Git, so ${name} can't be given with it.`,
				"Leave it out, or record the link as told without --checkout.",
			);
		}
	}
	let base: string | null = null;
	if (input.base !== undefined) {
		const problem =
			typeof input.base === "string" ? branchProblem(input.base) : "it is not a string";
		if (problem !== null) {
			return invalid(
				"base",
				`${JSON.stringify(input.base)} is not a base to compare with: ${problem}.`,
				"Give a branch, tag or commit, such as main or origin/main.",
			);
		}
		base = input.base;
	}
	let repository: string | null = null;
	if (input.repository !== undefined) {
		if (typeof input.repository !== "string" || input.repository === "") {
			return invalid(
				"repository",
				"A repository is named by its key, as `shipfr project show` lists it.",
			);
		}
		repository = input.repository;
	}
	const note = parseNote(input.note);
	if (!note.ok) return note;
	return success({
		kind: "branch",
		branch: null,
		commit: null,
		url: null,
		number: null,
		urlRemote: null,
		repository,
		remote: null,
		paths: [],
		note: note.value,
		head: null,
		base,
		subject: null,
		pathsTruncated: 0,
		source: "checkout",
		state: null,
		mergeCommit: null,
		removed: false,
		link: null,
	});
}

/** The keys that name a target, so they can't be given with a link ID, which names it already. */
const NAMED_BY_LINK = ["kind", "branch", "commit", "url", "repository", "remote", "base"] as const;

/**
 * Checks a change or removal of the link a link ID names (ADR 0028): the state, merge commit, paths and note it may
 * carry. Its kind and target come from the link's records, under the lock.
 */
function parseLinkInput(input: Omit<AddGitLinkInput, "scope">): Outcome<TargetFacts> {
	const link = input.link;
	if (typeof link !== "string" || !isGitLinkId(link)) {
		return invalid(
			"link",
			`${JSON.stringify(link)} is not a Git link ID, such as ATL-42-g1.`,
			"Find it with `shipfr issue links <ref>`.",
		);
	}
	for (const name of NAMED_BY_LINK) {
		if (input[name] !== undefined) {
			return invalid(
				name,
				`A link ID names the link already, so ${name} can't be given with it.`,
				"Give the link ID, or the kind and its target, not both.",
			);
		}
	}
	const paths = parsePaths(input.paths);
	if (!paths.ok) return paths;
	const change = parseChangeFacts(input, null);
	if (!change.ok) return change;
	const note = parseNote(input.note);
	if (!note.ok) return note;
	return success({
		...change.value,
		link,
		// Placeholders until the link's records are read.
		kind: "branch",
		branch: null,
		commit: null,
		url: null,
		number: null,
		urlRemote: null,
		repository: null,
		remote: null,
		paths: paths.value,
		note: note.value,
		head: null,
		base: null,
		subject: null,
		pathsTruncated: 0,
		source: "told",
	});
}

/** Changed paths as given: valid, each once, at most `GIT_LINK_PATHS_MAX`. */
function parsePaths(given: unknown): Outcome<string[]> {
	const paths: string[] = [];
	if (given === undefined) return success(paths);
	if (!Array.isArray(given)) return invalid("paths", "Changed paths are a list of strings.");
	for (const path of given as readonly unknown[]) {
		const problem = typeof path === "string" ? pathProblem(path) : "it is not a string";
		if (problem !== null) {
			return invalid(
				"paths",
				`${JSON.stringify(path)} is not a changed path: ${problem}.`,
				"Give paths relative to the repository's root, as `git diff --name-only` prints them.",
			);
		}
		if (!paths.includes(path as string)) paths.push(path as string);
	}
	if (paths.length > GIT_LINK_PATHS_MAX) {
		return invalid(
			"paths",
			`A Git link records at most ${GIT_LINK_PATHS_MAX} changed paths; ${paths.length} were given.`,
		);
	}
	return success(paths);
}

/**
 * A pull request's state and merge commit, and a removal (ADR 0028, SHIP-331.3). A merge commit says the pull request
 * merged; a removal takes no other fact than a note. `kind` is null when a link ID names the target, so the kind is
 * checked later.
 */
function parseChangeFacts(
	input: Omit<AddGitLinkInput, "scope">,
	kind: GitLinkKind | null,
): Outcome<Pick<TargetFacts, "state" | "mergeCommit" | "removed">> {
	if (input.removed !== undefined && typeof input.removed !== "boolean") {
		return invalid("removed", "`removed` is true, or left out.");
	}
	const removed = input.removed === true;
	let state: PullRequestState | null = null;
	if (input.state !== undefined) {
		if (!(PULL_REQUEST_STATES as readonly unknown[]).includes(input.state)) {
			return invalid(
				"state",
				`${JSON.stringify(input.state)} is not a pull request state: give one of ${PULL_REQUEST_STATES.join(", ")}.`,
			);
		}
		state = input.state;
	}
	let mergeCommit: string | null = null;
	if (input.merge_commit !== undefined) {
		const text =
			typeof input.merge_commit === "string" ? input.merge_commit.trim().toLowerCase() : "";
		if (!COMMIT.test(text)) {
			return invalid(
				"merge_commit",
				`${JSON.stringify(input.merge_commit)} is not a commit ID: give 7 to 64 hex digits.`,
				"Copy it from the pull request page or `git log --oneline` on the base branch.",
			);
		}
		mergeCommit = text;
	}
	if (removed) {
		for (const name of ["state", "merge_commit", "paths"] as const) {
			if (input[name] !== undefined) {
				return invalid(
					name,
					`A removal takes no other fact than a note, so ${name} can't be given with it.`,
				);
			}
		}
	}
	if (kind !== null && kind !== "pull_request" && (state !== null || mergeCommit !== null)) {
		return invalid(
			state !== null ? "state" : "merge_commit",
			`Only a pull request has a state or a merge commit; a ${kind} link takes neither.`,
		);
	}
	if (state !== null && state !== "merged" && mergeCommit !== null) {
		return invalid(
			"merge_commit",
			`A merge commit says the pull request merged, so its state can't be ${state}.`,
			"Leave the merge commit out, or give the state merged.",
		);
	}
	// A merge commit told without a state says the pull request merged.
	return success({
		state: mergeCommit !== null && state === null ? "merged" : state,
		mergeCommit,
		removed,
	});
}

/** What a write does to its target (ADR 0028): a record to write, or nothing, with the target's newest record. */
type Settled =
	| { readonly change: "unchanged"; readonly latest: GitLinkView }
	| { readonly change: Exclude<GitLinkChange, "unchanged">; readonly facts: TargetFacts };

/**
 * Settles a write against the target's records, read under the lock (ADR 0028, SHIP-331.3). A link ID gives the kind
 * and target from its records. A removal of a current link is a record with `removed: true`; of a removed one, nothing.
 * A change carries forward the facts it doesn't give; the same facts as the current record (and no new note) write
 * nothing. A target never linked can't be removed, nor a link ID that isn't the issue's.
 */
function settleChange(
	given: TargetFacts,
	files: readonly GitLinkFile[],
	issueId: string,
): Outcome<Settled> {
	let facts = given;
	let latest: GitLinkView | null;
	if (given.link !== null) {
		const wanted = given.link.toLowerCase();
		const named = files.find((file) => file.valid && file.view.id.toLowerCase() === wanted);
		if (named === undefined || named.view.kind === null) {
			return failure("not_found.git_link", `${issueId} has no valid Git link ${given.link}.`, {
				hint: `List its links with \`shipfr issue links ${issueId} --history\`.`,
				details: { link: given.link, issue: issueId },
			});
		}
		latest = latestFor(files, named.view) ?? named.view;
		const kind = named.view.kind;
		if (kind !== "pull_request" && (facts.state !== null || facts.mergeCommit !== null)) {
			return invalid(
				facts.state !== null ? "state" : "merge_commit",
				`${named.view.id} links a ${kind}; only a pull request has a state or a merge commit.`,
			);
		}
		facts = {
			...facts,
			kind,
			repository: latest.repository,
			remote: latest.remote,
			url: latest.url,
			number: latest.number,
			branch: kind === "branch" ? latest.branch : null,
			commit: latest.commit,
		};
	} else {
		latest = latestFor(files, facts);
	}
	if (facts.removed) {
		if (latest === null) {
			return failure(
				"not_found.git_link",
				`${issueId} has no link to ${gitLinkTarget(facts)} to remove.`,
				{
					hint: `List its links with \`shipfr issue links ${issueId}\`.`,
					details: { issue: issueId, target: gitLinkTarget(facts) },
				},
			);
		}
		if (latest.removed) return success({ change: "unchanged", latest });
		return success({ change: "removed", facts: removalOf(latest, facts.note) });
	}
	const previous = latest !== null && !latest.removed ? latest : null;
	const record = carryForward(facts, previous);
	if (previous !== null && sameFacts(record, previous)) {
		return success({ change: "unchanged", latest: previous });
	}
	return success({ change: previous === null ? "added" : "changed", facts: record });
}

/**
 * The target's newest valid record, removals included. A told commit also matches a record of the same repository
 * whose commit starts with it, or that it starts with, as a short and a full ID name one commit.
 */
function latestFor(
	files: readonly GitLinkFile[],
	facts: Pick<GitLinkView, "kind" | "branch" | "commit" | "url" | "repository" | "remote">,
): GitLinkView | null {
	const key = targetOf(facts);
	if (key === null) return null;
	let exact: GitLinkView | null = null;
	let prefixed: GitLinkView | null = null;
	const place = facts.repository ?? facts.remote ?? "";
	for (const file of files) {
		if (!file.valid) continue;
		if (targetOf(file.view) === key) exact = file.view;
		else if (
			facts.kind === "commit" &&
			file.view.kind === "commit" &&
			facts.commit !== null &&
			file.view.commit !== null &&
			(file.view.repository ?? file.view.remote ?? "") === place &&
			(file.view.commit.startsWith(facts.commit) || facts.commit.startsWith(file.view.commit))
		) {
			prefixed = file.view;
		}
	}
	return exact ?? prefixed;
}

/** A removal of the target `latest` names: its kind and target, and the note. */
function removalOf(latest: GitLinkView, note: string | null): TargetFacts {
	return {
		kind: latest.kind ?? "branch",
		branch: latest.kind === "branch" ? latest.branch : null,
		commit: latest.kind === "commit" ? latest.commit : null,
		url: latest.url,
		number: latest.number,
		urlRemote: null,
		repository: latest.repository,
		remote: latest.remote,
		paths: [],
		note,
		head: null,
		base: null,
		subject: null,
		pathsTruncated: 0,
		source: "told",
		state: null,
		mergeCommit: null,
		removed: true,
		link: null,
	};
}

/**
 * The facts a change doesn't give, from the current record (ADR 0028, SHIP-331.3): a pull request's head branch, state
 * and merge commit (a state other than merged drops the merge commit), a told branch's head, base and paths, a told
 * commit's subject and paths, and the full ID of a commit told short. A note is never carried forward; a checkout
 * capture is a fresh read, so its Git facts aren't either.
 */
function carryForward(facts: TargetFacts, previous: GitLinkView | null): TargetFacts {
	if (previous === null) return facts;
	const told = facts.source === "told";
	const noPaths = facts.paths.length === 0;
	const next: TargetFacts = {
		...facts,
		repository: facts.repository ?? previous.repository,
		remote: facts.remote ?? previous.remote,
	};
	switch (facts.kind) {
		case "pull_request": {
			const merged = (facts.state ?? previous.state) === "merged";
			return {
				...next,
				branch: facts.branch ?? previous.branch,
				state: facts.state ?? previous.state,
				mergeCommit: merged ? (facts.mergeCommit ?? previous.merge_commit) : null,
			};
		}
		case "branch":
			if (!told) return next;
			return {
				...next,
				head: facts.head ?? previous.head,
				base: facts.base ?? previous.base,
				paths: noPaths ? previous.paths : facts.paths,
				pathsTruncated: noPaths ? previous.paths_truncated : facts.pathsTruncated,
			};
		case "commit":
			if (!told) return next;
			return {
				...next,
				commit:
					previous.commit !== null &&
					facts.commit !== null &&
					previous.commit.startsWith(facts.commit)
						? previous.commit
						: facts.commit,
				subject: facts.subject ?? previous.subject,
				paths: noPaths ? previous.paths : facts.paths,
				pathsTruncated: noPaths ? previous.paths_truncated : facts.pathsTruncated,
			};
	}
}

/** Whether a change says nothing new: the same facts as the current record, and no other note. */
function sameFacts(facts: TargetFacts, previous: GitLinkView): boolean {
	return (
		facts.kind === previous.kind &&
		facts.repository === previous.repository &&
		facts.remote === previous.remote &&
		facts.url === previous.url &&
		facts.number === previous.number &&
		facts.branch === previous.branch &&
		facts.head === previous.head &&
		facts.base === previous.base &&
		facts.commit === previous.commit &&
		facts.subject === previous.subject &&
		facts.state === previous.state &&
		facts.mergeCommit === previous.merge_commit &&
		facts.pathsTruncated === previous.paths_truncated &&
		facts.paths.length === previous.paths.length &&
		facts.paths.every((path, i) => path === previous.paths[i]) &&
		// A read note has no final newline; a written one does.
		(facts.note === null || withoutEnding(facts.note, "\n") === previous.note)
	);
}

/** Paths Git printed, as a link keeps them: valid ones, each once, at most `GIT_LINK_PATHS_MAX`; the rest counted. */
function keepPaths(paths: readonly string[]): { paths: string[]; truncated: number } {
	const kept: string[] = [];
	const seen = new Set<string>();
	for (const path of paths) {
		if (pathProblem(path) !== null || seen.has(path)) continue;
		seen.add(path);
		if (kept.length < GIT_LINK_PATHS_MAX) kept.push(path);
	}
	return { paths: kept, truncated: paths.length - kept.length };
}

/**
 * Reads the caller's checkout (ADR 0028): a branch record with its head, the base and the paths changed since the
 * merge base; a commit record, with its subject and paths, on a detached HEAD. Outside a work tree or without Git it
 * is `git_link.no_checkout`; a base Git doesn't have is `invalid_input`. A dirty work tree, and no base, warn.
 */
async function captureCheckout(
	git: GitReader,
	folder: string,
	told: TargetFacts,
): Promise<Outcome<Captured>> {
	if (folder === NO_CALLER_FOLDER) {
		return failure(
			"git_link.no_checkout",
			"The caller has no folder on this machine, so there is no checkout to read; nothing was written.",
			{ hint: "Name the branch with `branch`.", details: { reason: "not_a_work_tree" } },
		);
	}
	const read = await git.checkout(folder, told.base);
	if (read.kind === "none") {
		return failure(
			"git_link.no_checkout",
			`${folder} is not in a Git work tree, so there is no checkout to read; nothing was written.`,
			{
				hint: "Run it in the clone or worktree you work in, or name the branch with --branch.",
				details: { path: folder, reason: "not_a_work_tree" },
			},
		);
	}
	if (read.kind === "unavailable") {
		return failure(
			"git_link.no_checkout",
			`Git can't read the checkout at ${folder}: ${read.message}; nothing was written.`,
			{
				hint: "Make `git` runnable (install it or fix PATH) and try again, or name the branch with --branch.",
				details: { path: folder, reason: "git_unavailable" },
			},
		);
	}
	// ADR 0028 records no partial checkout: a failed diff is refused, with what to do about it.
	// A clone made with a depth or a filter still tells the branch and its head, which are recorded without paths.
	if (read.kind === "checkout" && read.diffFailed !== undefined && read.gap === undefined) {
		return failure(
			"git_link.no_checkout",
			`Git can't find what ${folder} changed since its base: ${read.diffFailed}; nothing was written.`,
			{
				hint: "Pass --base with a branch or commit this clone has in its history (a shallow clone may need `git fetch --unshallow`), or name the branch with --branch.",
				details: { path: folder, reason: "diff_failed" },
			},
		);
	}
	if (read.kind === "no_such_base") {
		return invalid(
			"base",
			`${JSON.stringify(read.base)} names no commit in this repository, so there is nothing to compare with; nothing was written.`,
			"Give a branch, tag or commit the checkout has, such as main or origin/main. Nothing is fetched.",
		);
	}
	const remote = read.origin === null ? null : normalizeRemote(read.origin);
	const warnings: Diagnostic[] = [];
	if (read.dirty) {
		warnings.push({
			code: "git_link.dirty",
			severity: "warning",
			message: `The work tree at ${read.root} has uncommitted changes; the link records committed work only.`,
		});
	}
	if (read.branch !== null) {
		const problem = branchProblem(read.branch);
		if (problem !== null) {
			return invalid(
				"branch",
				`The checkout's branch ${read.branch} can't be recorded: ${problem}.`,
			);
		}
		if (read.gap !== undefined) {
			warnings.push(
				incomplete(
					{ kind: read.gap, message: read.diffFailed ?? "" },
					`The files branch ${read.branch} changed since ${told.base ?? "origin's HEAD"} can't be told, so none are recorded`,
					`git diff --name-only ${told.base ?? "origin/HEAD"}...HEAD`,
				),
			);
		} else if (read.head !== null && read.paths === null) {
			warnings.push({
				code: "git_link.no_base",
				severity: "warning",
				message:
					"There is no base to compare with (origin has no HEAD in this clone), so no changed paths are recorded; pass --base, such as main, to record them.",
			});
		}
		const kept = keepPaths(read.paths ?? []);
		return success({
			commonDir: read.commonDir,
			warnings,
			facts: {
				...told,
				kind: "branch",
				branch: read.branch,
				head: read.head,
				base: read.paths === null ? null : read.base,
				paths: kept.paths,
				pathsTruncated: kept.truncated,
				remote,
			},
		});
	}
	if (read.head === null) {
		return failure(
			"git_link.no_checkout",
			`The checkout at ${folder} has neither a branch nor a commit; nothing was written.`,
			{ details: { path: folder, reason: "not_a_work_tree" } },
		);
	}
	// A detached HEAD: the commit itself, with its subject and paths; a base doesn't apply.
	const commit = await git.commit(folder, read.head);
	if (commit.gap !== undefined) warnings.push(commitGap(commit.gap, read.head, true));
	const kept = keepPaths(commit.kind === "commit" ? (commit.paths ?? []) : []);
	return success({
		commonDir: read.commonDir,
		warnings,
		facts: {
			...told,
			kind: "commit",
			commit: read.head,
			base: null,
			subject: commit.kind === "commit" ? commit.subject : null,
			paths: kept.paths,
			pathsTruncated: kept.truncated,
			remote,
		},
	});
}

/**
 * A told commit as the caller's repository has it, with that repository's origin; null when it doesn't, unless the clone
 * may lack it because of how it was made.
 */
async function findCommit(
	git: GitReader,
	folder: string,
	commit: string,
): Promise<CommitFound | null> {
	const read = await git.commit(folder, commit);
	if (read.kind !== "commit" && read.gap === undefined) return null;
	const origin = await git.origin(folder);
	const kept = keepPaths(read.kind === "commit" ? (read.paths ?? []) : []);
	return {
		commit: read.kind === "commit" ? read.commit : null,
		subject: read.kind === "commit" ? read.subject : null,
		paths: kept.paths,
		pathsTruncated: kept.truncated,
		gap: read.gap ?? null,
		remote: origin === null ? null : normalizeRemote(origin),
	};
}

/** Whether the caller's repository is the link's, as far as the link names one. */
function ofRepository(found: CommitFound, repository: { readonly remote: string | null }): boolean {
	return repository.remote === null || repository.remote === found.remote;
}

/**
 * A told commit completed from local Git: the full ID, the subject and (unless paths were told) the paths. Only
 * when the link names no remote, or the caller's origin is that remote: a short ID may be another commit elsewhere.
 */
function withCommit(
	facts: TargetFacts,
	repository: { readonly remote: string | null },
	found: CommitFound | null,
): TargetFacts {
	if (found === null || found.commit === null || !ofRepository(found, repository)) return facts;
	const told = facts.paths.length > 0;
	return {
		...facts,
		commit: found.commit,
		subject: found.subject,
		paths: told ? facts.paths : found.paths,
		pathsTruncated: told ? 0 : found.pathsTruncated,
	};
}

/**
 * The link's repository (ADR 0016's bindings): a named key must be one of the descriptor's `repositories`, and gives
 * the remote; a remote given or read from the URL picks the key of the repository with that remote, when one has it.
 */
function resolveRepository(
	facts: TargetFacts,
	project: ProjectDetail,
	commonDir: string | null,
): Outcome<{ readonly repository: string | null; readonly remote: string | null }> {
	const repositories = project.repositories ?? [];
	// A checkout this machine binds names its repository (ADR 0016); the remote is the one its origin says.
	const bound =
		commonDir === null
			? undefined
			: repositories.find((repository) => repository.local?.common_dir === commonDir);
	if (bound !== undefined && (facts.repository === null || facts.repository === bound.key)) {
		return success({ repository: bound.key, remote: facts.remote ?? bound.remote });
	}
	if (facts.repository !== null) {
		const item = repositories.find((repository) => repository.key === facts.repository);
		if (item === undefined) {
			const keys = repositories.map((repository) => repository.key);
			return failure(
				"invalid_input",
				`The project has no repository with the key ${facts.repository}.`,
				{
					hint:
						keys.length === 0
							? "The project binds no repository: leave --repo out, or give --remote."
							: `Use one of: ${keys.join(", ")}.`,
					details: { field: "repository", repositories: keys },
				},
			);
		}
		if (facts.remote !== null && item.remote !== null && item.remote !== facts.remote) {
			return failure(
				"invalid_input",
				`The repository ${item.key} has the remote ${item.remote}, not ${facts.remote}.`,
				{ hint: "Give the repository or the remote, not both.", details: { field: "remote" } },
			);
		}
		return success({ repository: item.key, remote: facts.remote ?? item.remote });
	}
	if (facts.remote === null) return success({ repository: null, remote: null });
	const matching = repositories.filter((repository) => repository.remote === facts.remote);
	return success({
		repository: matching.length === 1 ? (matching[0]?.key ?? null) : null,
		remote: facts.remote,
	});
}

function newFields(
	identity: {
		readonly uid: string;
		readonly id: string;
		readonly projectUid: string;
		readonly issueUid: string;
		readonly createdAt: string;
	},
	facts: TargetFacts,
	author: GitLinkAuthor,
): NewIssueField[] {
	const fields: NewIssueField[] = [
		{ key: "schema_version", value: FORMAT_VERSION },
		{ key: "uid", value: identity.uid, quote: true },
		{ key: "id", value: identity.id, quote: true },
		{ key: "project_uid", value: identity.projectUid, quote: true },
		{ key: "issue_uid", value: identity.issueUid, quote: true },
		{ key: "kind", value: facts.kind },
	];
	if (facts.repository !== null) fields.push({ key: "repository", value: facts.repository });
	if (facts.remote !== null) fields.push({ key: "remote", value: facts.remote, quote: true });
	if (facts.url !== null) fields.push({ key: "url", value: facts.url, quote: true });
	if (facts.number !== null) fields.push({ key: "number", value: facts.number });
	if (facts.branch !== null) fields.push({ key: "branch", value: facts.branch, quote: true });
	if (facts.head !== null) fields.push({ key: "head", value: facts.head, quote: true });
	if (facts.base !== null) fields.push({ key: "base", value: facts.base, quote: true });
	if (facts.commit !== null) fields.push({ key: "commit", value: facts.commit, quote: true });
	if (facts.subject !== null) fields.push({ key: "subject", value: facts.subject, quote: true });
	if (facts.state !== null) fields.push({ key: "state", value: facts.state });
	if (facts.mergeCommit !== null)
		fields.push({ key: "merge_commit", value: facts.mergeCommit, quote: true });
	if (facts.paths.length > 0) fields.push({ key: "paths", value: facts.paths });
	if (facts.pathsTruncated > 0)
		fields.push({ key: "paths_truncated", value: facts.pathsTruncated });
	if (facts.removed) fields.push({ key: "removed", value: true });
	fields.push({ key: "source", value: facts.source });
	fields.push({ key: "actor", value: author.actor, quote: true });
	if (author.agent !== undefined) fields.push({ key: "agent", value: author.agent, quote: true });
	fields.push({ key: "via", value: author.via, quote: true });
	if (author.session !== undefined)
		fields.push({ key: "session", value: author.session, quote: true });
	fields.push({ key: "created_at", value: identity.createdAt, quote: true });
	return fields;
}

/** The link as reading the file just written gives it. */
function plannedView(
	name: string,
	fields: readonly NewIssueField[],
	body: string,
	revision: string,
	owner: ProjectOwner,
): GitLinkView {
	const data: Record<string, unknown> = {};
	for (const field of fields) data[field.key] = field.value;
	// The same view a read gives, from the same facts, so a result and a later read agree.
	return viewGitLink(
		name,
		{
			kind: "read",
			modifiedAt: null,
			source: { ok: true, data, body, revision, keyLines: new Map(), bodyLine: 1 },
		},
		owner,
	).view;
}

/**
 * A link's note as it is written: line endings as `\n`, blank lines at the start and end trimmed, a final newline;
 * none when left out or blank. More than `GIT_LINK_NOTE_MAX` bytes is refused.
 */
function parseNote(note: unknown): Outcome<string | null> {
	if (note === undefined) return success(null);
	if (typeof note !== "string")
		return invalid("note", "A Git link's note is Markdown text, as a string.");
	const text = trimBlankLines(note.replace(/\r\n?/g, "\n"));
	if (text.trim() === "") return success(null);
	const bytes = encoder.encode(text).length;
	if (bytes > GIT_LINK_NOTE_MAX) {
		return failure(
			"invalid_input",
			`The note is ${bytes} bytes; a Git link's note holds at most ${GIT_LINK_NOTE_MAX} bytes.`,
			{ details: { field: "note", bytes, max_bytes: GIT_LINK_NOTE_MAX } },
		);
	}
	return success(`${text}\n`);
}

function parseAuthor(author: GitLinkAuthor | undefined): Outcome<GitLinkAuthor> {
	const bad = (field: string, expected: string): Outcome<GitLinkAuthor> =>
		invalid(`author.${field}`, `The Git link's author has no valid ${field}: ${expected}.`);
	if (author === undefined || author === null || typeof author !== "object") {
		return invalid("author", "A Git link needs its author.");
	}
	const { actor, via, agent, session } = author;
	if (typeof actor !== "string" || actor.trim() !== actor || actor === "" || !isSingleLine(actor)) {
		return bad("actor", "a non-empty single line");
	}
	if (typeof via !== "string" || via.trim() !== via || via === "" || !isSingleLine(via)) {
		return bad("via", "a non-empty single line");
	}
	if (agent !== undefined && (typeof agent !== "string" || !AGENT_NAME.test(agent))) {
		return bad("agent", "a profile name");
	}
	if (session !== undefined && (typeof session !== "string" || !UID.test(session))) {
		return bad("session", "a UID");
	}
	return success({
		actor,
		via,
		...(agent === undefined ? {} : { agent }),
		...(session === undefined ? {} : { session }),
	});
}
