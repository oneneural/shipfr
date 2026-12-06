import {
	type AddGitLinkInput,
	FORMAT_VERSION,
	GIT_LINK_KINDS,
	GIT_LINK_NOTE_MAX,
	GIT_LINK_PATHS_MAX,
	GIT_LINKS_FOLDER,
	type GitLinkAdd,
	type GitLinkAuthor,
	type GitLinkKind,
	type GitLinkView,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { AGENT_NAME } from "./agents.ts";
import { publish } from "./events.ts";
import {
	branchProblem,
	type GitLinkFile,
	gitLinkTarget,
	nextGitLinkId,
	parsePullRequestUrl,
	pathProblem,
	viewGitLink,
} from "./git-links.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { findIssue, loadIssues, parseIssueRef, refOf } from "./issues.ts";
import { journaledWrite } from "./journal.ts";
import { failure, success } from "./outcome.ts";
import type {
	Clock,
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
import { decorate, gateWrite } from "./worktree.ts";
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
}

/**
 * Records a Git link on an issue as told (ADR 0028). Every value is checked first; nothing asks Git or the network.
 * Under the project lock, core finds the issue, checks a named repository against the descriptor's `repositories`,
 * lists `.shipfr/git-links/`, takes the issue's next number (`<issue ID>-g<n>`) and asks the writer to create the file,
 * never over an existing one: a name that appeared meanwhile is numbered again. No claim and no revision are needed,
 * and the issue file is not written. With an idempotency key, a repeated call returns the first one's result.
 */
export async function addGitLink(
	ports: GitLinkPorts,
	project: ProjectDetail,
	input: Omit<AddGitLinkInput, "scope">,
): Promise<Outcome<GitLinkAdd>> {
	const ref = parseIssueRef(input.ref);
	if (!ref.ok) return ref;
	const facts = parseTarget(input);
	if (!facts.ok) return facts;
	const author = parseAuthor(input.author);
	if (!author.ok) return author;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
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
	return ports.locks.withProjectLock(project.uid, async () => {
		// A paused project writes nothing and settles no journal entry (ADR 0008).
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		return decorate(
			await journaledWrite<GitLinkAdd>(ports, project, "git_link.add", keyed, async (session) => {
				// Read again under the lock: another writer may have changed the project since it was resolved.
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const repository = resolveRepository(facts.value, current);
				if (!repository.ok) return repository;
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
				const uid = ports.ids.uuid();
				const createdAt = wholeSeconds(ports.clock.now());
				let name = "";
				for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
					const listed = await ports.content.listGitLinkFiles(current.path);
					if (listed.kind === "unreadable") {
						return failure(
							"io.failure",
							`${GIT_LINKS_FOLDER} at ${current.path} can't be read: ${listed.message}.`,
							{ details: { path: current.path } },
						);
					}
					const id = nextGitLinkId(
						issueId,
						listed.names,
						await frontmatterIds(ports, current, issueId, listed.names),
					);
					name = `${id}.md`;
					const fields = newFields(
						{ uid, id, projectUid: current.uid, issueUid, createdAt },
						{ ...facts.value, ...repository.value },
						author.value,
					);
					const body = facts.value.note === null ? "" : facts.value.note;
					const planned = (revision: string): GitLinkAdd => ({
						project: refOf(current),
						issue: { uid: issueUid, id: issueId },
						link: plannedView(name, fields, body, revision, current.uid),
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
							kind: facts.value.kind,
							target: gitLinkTarget(result.link),
						},
					});
					return success(result);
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
		if (read.kind !== "missing") files.push(viewGitLink(name, read, project.uid));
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
		return invalid("kind", `A Git link's kind is one of ${GIT_LINK_KINDS.join(", ")}.`);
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

	const paths: string[] = [];
	if (input.paths !== undefined) {
		if (!Array.isArray(input.paths))
			return invalid("paths", "Changed paths are a list of strings.");
		for (const path of input.paths as readonly unknown[]) {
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
	}

	const note = parseNote(input.note);
	if (!note.ok) return note;
	return success({
		kind,
		branch,
		commit,
		url,
		number,
		urlRemote,
		repository,
		remote: remote ?? urlRemote,
		paths,
		note: note.value,
	});
}

/**
 * The link's repository (ADR 0016's bindings): a named key must be one of the descriptor's `repositories`, and gives
 * the remote; a remote given or read from the URL picks the key of the repository with that remote, when one has it.
 */
function resolveRepository(
	facts: TargetFacts,
	project: ProjectDetail,
): Outcome<{ readonly repository: string | null; readonly remote: string | null }> {
	const repositories = project.repositories ?? [];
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
	if (facts.commit !== null) fields.push({ key: "commit", value: facts.commit, quote: true });
	if (facts.paths.length > 0) fields.push({ key: "paths", value: facts.paths });
	fields.push({ key: "source", value: "told" });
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
	projectUid: string,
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
		projectUid,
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
	const text = note
		.replace(/\r\n?/g, "\n")
		.replace(/^(?:[ \t]*\n)+/, "")
		.replace(/(?:\n[ \t]*)+$/, "");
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
