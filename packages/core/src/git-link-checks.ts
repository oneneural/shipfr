import {
	type DerivedGitLink,
	GIT_LINK_LOCAL_CHECK_MAX,
	type GitLinkLocal,
	type GitLinkView,
	type IssueGitLinks,
	NO_CALLER_FOLDER,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { cloneGapText } from "./clone-gap.ts";
import { loadExecutions, namesIssue } from "./executions.ts";
import { currentGitLinks, type GitLinkFile, loadIssueGitLinks, targetOf } from "./git-links.ts";
import { success } from "./outcome.ts";
import type { ContentReader, GitReader, Place, PlaceAsk } from "./ports.ts";
import { normalizeRemote } from "./repositories.ts";

/** What one issue's read asks of local Git: the reader, and the caller's folder (ADR 0028, call C). */
export interface GitLinkCheck {
	readonly git: GitReader;
	/** The caller's folder: the last place a link's repository is looked for. */
	readonly folder: string;
}

/** An execution revision ShipFR checks: a commit ID. Anything else is shown as given, unchecked. */
const COMMIT = /^[0-9a-f]{7,64}$/i;

/** The entries whose facts name the branch and revision an execution handed over or submitted (ADR 0014). */
const FACT_ENTRIES = new Set(["Handoff", "Submitted"]);

/**
 * What one issue's read carries of its Git links (ADR 0028): the current links, checked in local Git and worded, the
 * links its executions name, and the records with errors.
 */
export async function issueGitLinksOf(
	content: ContentReader,
	check: GitLinkCheck,
	project: ProjectDetail,
	issue: { readonly uid: string | null; readonly id: string | null },
): Promise<Outcome<IssueGitLinks>> {
	const loaded = await loadIssueGitLinks(content, project.path, project, issue);
	if (!loaded.ok) return loaded;
	const files = loaded.value;
	const checked = await checkGitLinks(content, check, project, issue, files);
	return success({
		current: checked.current,
		records: files.length,
		invalid: files.filter((file) => !file.valid).map((file) => file.view),
		derived: checked.derived,
	});
}

/** What a link's local check is about: the commit, the base, and the repository it names. */
interface Candidate {
	readonly commit: string | null;
	readonly base: string | null;
	readonly repository: string | null;
	readonly remote: string | null;
}

/**
 * One issue's current Git links with their local check and wording, and the links its executions name (ADR 0028,
 * calls C and D). Only commits are checked: a pull request's merge commit, a branch's head, a commit, an execution's
 * revision. The newest `GIT_LINK_LOCAL_CHECK_MAX` are asked of Git, one `places` call per repository; the rest are
 * "not checked". Nothing is fetched, nothing is stored, and a link with no commit asks nothing.
 */
export async function checkGitLinks(
	content: ContentReader,
	check: GitLinkCheck,
	project: ProjectDetail,
	issue: { readonly uid: string | null; readonly id: string | null },
	files: readonly GitLinkFile[],
): Promise<{ current: GitLinkView[]; derived: DerivedGitLink[] }> {
	const current = currentGitLinks(files);
	const derived = await derivedLinks(content, project, issue);
	const linkCandidates = current.map(candidateOf);
	const derivedCandidates = derived.map(
		(link): Candidate => ({
			commit:
				link.revision !== null && COMMIT.test(link.revision) ? link.revision.toLowerCase() : null,
			base: null,
			repository: null,
			remote: null,
		}),
	);
	// Newest first: the current links' newest records, then the executions, newest first already.
	const ordered: { candidate: Candidate; slot: Slot }[] = [
		...linkCandidates
			.map((candidate, i) => ({ candidate, slot: { list: "current" as const, i } }))
			.reverse(),
		...derivedCandidates.map((candidate, i) => ({
			candidate,
			slot: { list: "derived" as const, i },
		})),
	];
	const locals = await placeAll(check, project, ordered);
	return {
		current: current.map((view, i) => {
			const local = locals.get(`current ${i}`) ?? null;
			return { ...view, local, proof: proofOf(view, local, toldBy(files, view)) };
		}),
		derived: derived.map((link, i) => {
			const local = locals.get(`derived ${i}`) ?? null;
			return { ...link, local, proof: derivedProof(link, local) };
		}),
	};
}

interface Slot {
	readonly list: "current" | "derived";
	readonly i: number;
}

/** The commit a link's check is about: a merged pull request's merge commit, a branch's head, a commit. */
function candidateOf(view: GitLinkView): Candidate {
	const where = { repository: view.repository, remote: view.remote };
	switch (view.kind) {
		case "pull_request":
			return {
				...where,
				commit: view.state === "merged" ? view.merge_commit : null,
				base: null,
			};
		case "branch":
			return { ...where, commit: view.head, base: view.base };
		case "commit":
			return { ...where, commit: view.commit, base: null };
		default:
			return { ...where, commit: null, base: null };
	}
}

/**
 * Asks local Git where the newest commits are: the first `GIT_LINK_LOCAL_CHECK_MAX` with a commit, grouped by the
 * repository folder each names, one `places` call per folder. Keyed by `<list> <i>`.
 */
async function placeAll(
	check: GitLinkCheck,
	project: ProjectDetail,
	ordered: readonly { candidate: Candidate; slot: Slot }[],
): Promise<Map<string, GitLinkLocal>> {
	const locals = new Map<string, GitLinkLocal>();
	const notChecked = (
		commit: string,
		reason: NonNullable<GitLinkLocal["reason"]>,
		base: string | null = null,
		message: string | null = null,
	): GitLinkLocal => ({ commit, status: "not_checked", base, reason, message });
	const origins = new Map<string, Promise<string | null>>();
	const originOf = (folder: string): Promise<string | null> => {
		let read = origins.get(folder);
		if (read === undefined) {
			read = check.git.origin(folder).then((url) => (url === null ? null : normalizeRemote(url)));
			origins.set(folder, read);
		}
		return read;
	};
	const groups = new Map<string, { key: string; ask: PlaceAsk }[]>();
	let asked = 0;
	for (const { candidate, slot } of ordered) {
		if (candidate.commit === null) continue;
		const key = `${slot.list} ${slot.i}`;
		if (asked >= GIT_LINK_LOCAL_CHECK_MAX) {
			locals.set(key, notChecked(candidate.commit, "past_newest"));
			continue;
		}
		asked += 1;
		const folder = await folderFor(candidate, project, check.folder, originOf);
		if (folder === null) {
			locals.set(key, notChecked(candidate.commit, "no_repository"));
			continue;
		}
		const group = groups.get(folder) ?? [];
		group.push({ key, ask: { commit: candidate.commit, base: candidate.base } });
		groups.set(folder, group);
	}
	await Promise.all(
		[...groups].map(async ([folder, group]) => {
			const read = await check.git.places(
				folder,
				group.map((item) => item.ask),
			);
			for (const [n, { key, ask }] of group.entries()) {
				if (read.kind === "none") {
					locals.set(key, notChecked(ask.commit, "no_repository"));
				} else if (read.kind === "unavailable") {
					locals.set(key, notChecked(ask.commit, "git_unavailable", null, read.message));
				} else {
					locals.set(key, localOf(ask.commit, read.places[n]));
				}
			}
		}),
	);
	return locals;
}

function localOf(commit: string, place: Place | undefined): GitLinkLocal {
	const none = { reason: null, message: null };
	switch (place?.status) {
		case "in_base":
		case "not_in_base":
			return { commit, status: place.status, base: place.base, ...none };
		case "unknown":
			return {
				commit,
				status: "not_checked",
				base: place.base,
				reason: "incomplete_clone",
				message: cloneGapText("shallow"),
			};
		case "not_found":
			return { commit, status: "not_found", base: null, ...none };
		case "base_not_found":
			return {
				commit,
				status: "not_checked",
				base: place.base,
				reason: "base_not_found",
				message: null,
			};
		default:
			return { commit, status: "not_checked", base: null, reason: "no_base", message: null };
	}
}

/**
 * The folder whose repository a link names (ADR 0028): the binding's checkout on this machine, else the project's
 * folder when its `origin` is the link's remote, else the caller's folder when its `origin` is. A link naming no
 * repository or remote (an execution's revision, a branch told by name) asks the project's only bound checkout on this
 * machine, else the caller's folder. Null when none is the link's. A caller on another machine has no folder here.
 */
async function folderFor(
	candidate: Candidate,
	project: ProjectDetail,
	cwd: string,
	originOf: (folder: string) => Promise<string | null>,
): Promise<string | null> {
	const repositories = project.repositories ?? [];
	let remote = candidate.remote;
	if (candidate.repository !== null) {
		const binding = repositories.find((repository) => repository.key === candidate.repository);
		if (binding?.local != null) return binding.local.path;
		remote = binding?.remote ?? remote;
	}
	if (remote === null) {
		if (candidate.repository !== null) return null;
		const bound = repositories.filter((repository) => repository.local != null);
		if (bound.length === 1 && bound[0]?.local != null) return bound[0].local.path;
		return cwd === NO_CALLER_FOLDER ? null : cwd;
	}
	for (const folder of cwd === NO_CALLER_FOLDER ? [project.path] : [project.path, cwd]) {
		if ((await originOf(folder)) === remote) return folder;
	}
	return null;
}

/** The actor who told the current state: the first of the latest run of the target's records with that state. */
function toldBy(files: readonly GitLinkFile[], view: GitLinkView): string | null {
	if (view.kind !== "pull_request" || view.state === null) return null;
	const target = targetOf(view);
	const records = files.filter((file) => file.valid && targetOf(file.view) === target);
	const end = records.findIndex((file) => file.view.id === view.id);
	let by = view.actor;
	for (let i = end; i >= 0; i -= 1) {
		const record = records[i]?.view;
		if (record === undefined || record.removed || record.state !== view.state) break;
		by = record.actor;
	}
	return by;
}

const short = (commit: string): string => commit.slice(0, 12);

/** Where a commit is, in words (ADR 0028's table): "in local main", "not found locally", "not checked (why)". */
function placeText(local: GitLinkLocal): string {
	switch (local.status) {
		case "in_base":
			return `in local ${local.base ?? "main"}`;
		case "not_in_base":
			return `present locally, not in ${local.base ?? "main"}`;
		case "not_found":
			return "not found locally";
		default:
			return `not checked (${reasonText(local)})`;
	}
}

function reasonText(local: GitLinkLocal): string {
	switch (local.reason) {
		case "no_repository":
			return "no local repository for it";
		case "git_unavailable":
			return local.message ?? "Git can't be run";
		case "incomplete_clone":
			return local.message ?? "the local clone is incomplete";
		case "base_not_found":
			return `base ${local.base ?? "?"} not found locally`;
		case "past_newest":
			return `only the newest ${GIT_LINK_LOCAL_CHECK_MAX} commits are checked`;
		default:
			return "no base branch";
	}
}

/**
 * How every client words a current link (ADR 0028's table). A pull request is merged only as told, naming who told it;
 * a branch is never merged, whatever its name; a commit only has a place.
 */
function proofOf(view: GitLinkView, local: GitLinkLocal | null, by: string | null): string {
	switch (view.kind) {
		case "pull_request": {
			if (view.state === null) return "state not told";
			const told = `${view.state} (told by ${by ?? "someone"})`;
			if (view.state !== "merged" || view.merge_commit === null) return told;
			return `${told}; merge commit ${short(view.merge_commit)}${local === null ? "" : ` is ${placeText(local)}`}`;
		}
		case "branch":
			if (view.head === null || local === null) return "head not recorded";
			return `head ${short(view.head)} is ${placeText(local)}`;
		case "commit":
			return local === null ? "not checked (no commit)" : placeText(local);
		default:
			return "";
	}
}

function derivedProof(
	link: Omit<DerivedGitLink, "local" | "proof">,
	local: GitLinkLocal | null,
): string {
	if (link.revision === null) return "no revision recorded";
	if (local === null) return `revision ${link.revision} not checked (not a commit ID)`;
	return `revision ${short(link.revision)} is ${placeText(local)}`;
}

/**
 * The links an issue's executions name (ADR 0028, call D): for each execution, the newest Handoff or Submitted entry
 * with a `Branch` or `Revision` fact, newest execution first. Never records; an executions folder that can't be read
 * names none.
 */
async function derivedLinks(
	content: ContentReader,
	project: ProjectDetail,
	issue: { readonly uid: string | null; readonly id: string | null },
): Promise<Omit<DerivedGitLink, "local" | "proof">[]> {
	if (issue.id === null) return [];
	const loaded = await loadExecutions(content, project.path, project, namesIssue(issue.id));
	if (!loaded.ok) return [];
	const found: (Omit<DerivedGitLink, "local" | "proof"> & { n: number })[] = [];
	for (const execution of loaded.value) {
		if (execution.issueUid !== null && issue.uid !== null && execution.issueUid !== issue.uid)
			continue;
		const entries = execution.body?.entries ?? [];
		for (let i = entries.length - 1; i >= 0; i -= 1) {
			const entry = entries[i];
			if (entry === undefined || !FACT_ENTRIES.has(entry.kind)) continue;
			const fact = (label: string): string | null => {
				const value = entry.facts.find(([name]) => name === label)?.[1]?.trim();
				return value === undefined || value === "" ? null : value;
			};
			const branch = fact("Branch");
			const revision = fact("Revision");
			if (branch === null && revision === null) continue;
			const id = execution.id ?? execution.name.replace(/\.md$/, "");
			found.push({
				execution: id,
				entry: entry.n === null ? entry.kind : `${entry.kind} ${entry.n}`,
				at: fact("At"),
				branch,
				revision,
				n: Number(/-e([0-9]+)$/i.exec(id)?.[1] ?? 0),
			});
			break;
		}
	}
	return found.sort((a, b) => b.n - a.n).map(({ n: _n, ...link }) => link);
}
