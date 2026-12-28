import {
	type CriterionEvidence,
	type Diagnostic,
	EVIDENCE_CRITERIA_MAX,
	EVIDENCE_FOLDER,
	type EvidenceCommitCheck,
	type EvidenceCriterion,
	type EvidenceOutcome,
	type EvidenceProvenance,
	type EvidenceStaleReason,
	type EvidenceSummary,
	type EvidenceView,
	type GitLinkView,
	type IssueEvidence,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { revisionOf } from "@shipfr/markdown";
import { AGENT_NAME } from "./agents.ts";
import { readCriteria } from "./criteria.ts";
import { ownedText, ownsProjectUid, type ProjectOwner } from "./forks.ts";
import {
	type FileRules,
	hasError,
	locate,
	sortDiagnostics,
	validateFrontmatter,
} from "./frontmatter-rules.ts";
import { currentGitLinks, gitLinkTarget, loadIssueGitLinks } from "./git-links.ts";
import { ISSUE_ID_SOURCE } from "./issue-ids.ts";
import { unreadableDiagnostic } from "./limits.ts";
import { folderFailure } from "./link-out.ts";
import { success } from "./outcome.ts";
import type { ContentReader, SourceRead } from "./ports.ts";
import { recordNameCheck } from "./record-names.ts";
import { type LoadedReviews, loadIssueReviews, NO_REVIEWS, type ReviewReads } from "./reviews.ts";
import { extensions, oneOf, singleLine, timestamp, uid, type ValueCheck } from "./values.ts";

/** An evidence record's ID as ShipFR writes it (ADR 0026): the issue's readable ID, `-ev` and a number: `ATL-44-ev2`. */
const EVIDENCE_ID = new RegExp(`^(${ISSUE_ID_SOURCE})-ev([1-9][0-9]*)$`);
const evidenceNameProblems = recordNameCheck(EVIDENCE_ID);

const SHA256 = /^sha256:[0-9a-f]{64}$/;
const CRITERION_ID = /^AC-[1-9][0-9]*$/;
const COMMIT = /^[0-9a-f]{7,64}$/;
const EXECUTION_ID = new RegExp(`^(${ISSUE_ID_SOURCE})-e([1-9][0-9]*)$`);
const encoder = new TextEncoder();

const OUTCOMES: readonly EvidenceOutcome[] = ["passed", "failed"];
const PROVENANCES: readonly EvidenceProvenance[] = ["self_reported", "observed"];

/** The digest of a criterion's text as ADR 0012 reads it (a removed one's without its `~~`), as evidence names it. */
export function criterionDigest(text: string): string {
	return revisionOf(encoder.encode(text));
}

/**
 * Whether an artifact is a path relative to the project root (no leading `/`, no `..` part, no backslash, one line) or
 * an `http` or `https` URL (ADR 0026).
 */
export function isArtifact(value: string): boolean {
	if (value === "" || value.trim() !== value || !/^[^\r\n]*$/.test(value)) return false;
	if (/^https?:\/\//i.test(value)) {
		try {
			const url = new URL(value);
			return (url.protocol === "http:" || url.protocol === "https:") && url.host !== "";
		} catch {
			return false;
		}
	}
	if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("/") || value.includes("\\")) {
		return false;
	}
	return !value.split("/").some((part) => part === ".." || part === "");
}

/** The evidence ID a file name is, `ATL-44-ev1` for `ATL-44-ev1.md`, or null. */
function evidenceNameId(name: string): string | null {
	if (!name.endsWith(".md")) return null;
	const id = name.slice(0, -3);
	return EVIDENCE_ID.test(id) ? id : null;
}

/** The number of an evidence ID, or null when it isn't one. */
function numberOf(id: string | null): number | null {
	const match = id === null ? null : EVIDENCE_ID.exec(id);
	return match === null || match === undefined ? null : Number(match[2]);
}

const evidenceId: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a string such as ATL-44-ev1" }
		: EVIDENCE_ID.test(value)
			? null
			: { code: "validation.bad_value", expected: "an issue's ID, -ev and a number (ATL-44-ev1)" };

const agentName: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a profile name" }
		: AGENT_NAME.test(value)
			? null
			: {
					code: "validation.bad_value",
					expected: "a profile name: a lowercase letter, then lowercase letters, digits and -",
				};

const sha256: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a digest string (sha256: and 64 hex digits)" }
		: SHA256.test(value)
			? null
			: { code: "validation.bad_value", expected: "sha256: and 64 lowercase hex digits" };

const criteriaList: ValueCheck = (value) => {
	const expected = `a list of 1 to ${EVIDENCE_CRITERIA_MAX} mappings of id (AC-<n>) and text_sha256, each id once`;
	if (!Array.isArray(value)) return { code: "validation.wrong_type", expected };
	if (value.length === 0 || value.length > EVIDENCE_CRITERIA_MAX) {
		return { code: "validation.bad_value", expected };
	}
	const seen = new Set<string>();
	for (const item of value) {
		if (item === null || typeof item !== "object" || Array.isArray(item)) {
			return { code: "validation.bad_value", expected };
		}
		const { id, text_sha256, ...rest } = item as Record<string, unknown>;
		if (
			typeof id !== "string" ||
			!CRITERION_ID.test(id) ||
			typeof text_sha256 !== "string" ||
			!SHA256.test(text_sha256) ||
			Object.keys(rest).length > 0 ||
			seen.has(id)
		) {
			return { code: "validation.bad_value", expected };
		}
		seen.add(id);
	}
	return null;
};

const source: ValueCheck = (value) => {
	if (typeof value !== "string") return { code: "validation.wrong_type", expected: "a string" };
	return value.trim() === "" || !/^[^\r\n]*$/.test(value)
		? { code: "validation.bad_value", expected: "a non-empty string without line breaks" }
		: null;
};

const artifact: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a string" }
		: isArtifact(value)
			? null
			: {
					code: "validation.bad_value",
					expected: "a path relative to the project root, or an http or https URL",
				};

const commit: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a string of 7 to 64 hex digits" }
		: COMMIT.test(value)
			? null
			: { code: "validation.bad_value", expected: "7 to 64 lowercase hex digits" };

const execution: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "an execution ID such as ATL-44-e1" }
		: EXECUTION_ID.test(value)
			? null
			: { code: "validation.bad_value", expected: "an issue's ID, -e and a number (ATL-44-e1)" };

/** ADR 0026's frontmatter of an evidence file; `plan_revision`, which may be null, is checked after. */
export const EVIDENCE_RULES: FileRules = {
	noun: "The evidence",
	keys: {
		uid: { required: true, check: uid },
		id: { required: true, check: evidenceId },
		project_uid: { required: true, check: uid },
		issue_uid: { required: true, check: uid },
		criteria: { required: true, check: criteriaList },
		plan_revision: { required: false, check: sha256 },
		outcome: { required: true, check: oneOf(OUTCOMES) },
		provenance: { required: true, check: oneOf(PROVENANCES) },
		source: { required: true, check: source },
		artifact: { required: false, check: artifact },
		artifact_sha256: { required: false, check: sha256 },
		execution: { required: false, check: execution },
		commit: { required: false, check: commit },
		actor: { required: true, check: singleLine },
		agent: { required: false, check: agentName },
		via: { required: true, check: singleLine },
		session: { required: false, check: uid },
		created_at: { required: true, check: timestamp },
		extensions: { required: false, check: extensions },
	},
	reserved: new Set(),
};

/** One evidence file as read and checked on its own (ADR 0026). */
export interface EvidenceFile {
	/** The file name in `.shipfr/evidence/`. */
	readonly name: string;
	/** Relative to the project root. */
	readonly file: string;
	readonly revision: string | null;
	/** The frontmatter's values where they follow their rule; null otherwise. */
	readonly uid: string | null;
	readonly id: string | null;
	readonly issueUid: string | null;
	readonly criteria: readonly { readonly id: string; readonly text_sha256: string }[];
	readonly planRevision: string | null;
	readonly outcome: EvidenceOutcome | null;
	readonly provenance: EvidenceProvenance | null;
	readonly source: string | null;
	readonly artifact: string | null;
	readonly artifactSha256: string | null;
	readonly execution: string | null;
	readonly commit: string | null;
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	readonly session: string | null;
	readonly createdAt: string | null;
	/** The body as written; null when the file can't be parsed. */
	readonly body: string | null;
	readonly diagnostics: readonly Diagnostic[];
	readonly valid: boolean;
}

/**
 * An evidence file as it is on disk (ADR 0026): its values where they follow their rule, and every problem on its own.
 * A record is never repaired: an invalid one is shown as it is, and never counts.
 */
export function viewEvidence(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	owner: ProjectOwner,
): EvidenceFile {
	const file = `${EVIDENCE_FOLDER}/${name}`;
	const none = {
		name,
		file,
		uid: null,
		id: null,
		issueUid: null,
		criteria: [],
		planRevision: null,
		outcome: null,
		provenance: null,
		source: null,
		artifact: null,
		artifactSha256: null,
		execution: null,
		commit: null,
		actor: null,
		agent: null,
		via: null,
		session: null,
		createdAt: null,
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
	const { source: parsed } = read;
	if (!parsed.ok) return { ...none, revision: parsed.revision, diagnostics: parsed.diagnostics };

	const validation = validateFrontmatter(parsed, EVIDENCE_RULES);
	const at = locate(parsed);
	const diagnostics: Diagnostic[] = [...validation.diagnostics];
	const value = <T>(key: string): T | null =>
		validation.brokenKeys.has(key) ? null : ((parsed.data[key] as T | undefined) ?? null);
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
	diagnostics.push(...evidenceNameProblems(name, id, at));
	if (!Object.hasOwn(parsed.data, "plan_revision")) {
		diagnostics.push({
			code: "validation.missing_key",
			severity: "error",
			message:
				"`plan_revision` is required: the plan's revision, or null when the issue had no plan.",
			...at("plan_revision"),
		});
	}
	const body = parsed.body;
	if (encoder.encode(body).length > 64 * 1024) {
		diagnostics.push({
			code: "validation.bad_value",
			severity: "error",
			message: "The evidence's body is more than 64 KiB.",
		});
	}
	const ordered = sortDiagnostics(diagnostics);
	const criteria =
		value<readonly { id: string; text_sha256: string }[]>("criteria")?.map((item) => ({
			id: item.id,
			text_sha256: item.text_sha256,
		})) ?? [];
	return {
		name,
		file,
		revision: parsed.revision,
		uid: value("uid"),
		id,
		issueUid: value("issue_uid"),
		criteria,
		planRevision: value("plan_revision"),
		outcome: value("outcome"),
		provenance: value("provenance"),
		source: value("source"),
		artifact: value("artifact"),
		artifactSha256: value("artifact_sha256"),
		execution: value("execution"),
		commit: value("commit"),
		actor: value("actor"),
		agent: value("agent"),
		via: value("via"),
		session: value("session"),
		createdAt: value("created_at"),
		body,
		diagnostics: ordered,
		valid: !hasError(ordered),
	};
}

/** Whether a file name may hold one of the issue's evidence records: its ID, `-ev`, a number, in any case. */
export function namesIssueEvidence(issueId: string): (name: string) => boolean {
	const prefix = `${issueId.toLowerCase()}-ev`;
	return (name) => {
		const lower = name.toLowerCase();
		return lower.startsWith(prefix) && /^[0-9]+\.md$/.test(lower.slice(prefix.length));
	};
}

/**
 * The evidence files whose names may belong to the issue, read and checked on their own, oldest first; a file removed
 * meanwhile is left out, and so is one whose `issue_uid` names another issue.
 */
export async function loadIssueEvidence(
	content: ContentReader,
	root: string,
	owner: ProjectOwner,
	issue: { readonly id: string | null; readonly uid: string | null },
): Promise<Outcome<EvidenceFile[]>> {
	if (issue.id === null) return success([]);
	const folder = await content.listEvidenceFiles(root);
	if (folder.kind === "unreadable") {
		return folderFailure(EVIDENCE_FOLDER, root, folder);
	}
	const keep = namesIssueEvidence(issue.id);
	const files = await Promise.all(
		folder.names.filter(keep).map(async (name): Promise<EvidenceFile | null> => {
			const read = await content.readEvidenceFile(root, name);
			return read.kind === "missing" ? null : viewEvidence(name, read, owner);
		}),
	);
	return success(
		sortEvidence(
			files.filter(
				(file): file is EvidenceFile =>
					file !== null &&
					!(file.issueUid !== null && issue.uid !== null && file.issueUid !== issue.uid),
			),
		),
	);
}

/** Records in order: by `created_at`, then by number; one without a valid time after those with one. */
function sortEvidence(files: readonly EvidenceFile[]): EvidenceFile[] {
	const n = (file: EvidenceFile): number =>
		numberOf(file.id) ?? numberOf(evidenceNameId(file.name)) ?? Number.POSITIVE_INFINITY;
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
 * The next evidence ID of an issue: one more than the highest number among its evidence files' names and `id`s, so a
 * gap is never filled. `names` are every name in the folder; only the issue's count.
 */
export function nextEvidenceId(
	issueId: string,
	names: readonly string[],
	ids: readonly (string | null)[],
): string {
	const keep = namesIssueEvidence(issueId);
	let highest = 0;
	for (const name of names) {
		if (!keep(name)) continue;
		const n = Number(name.slice(issueId.length + 3, -3));
		if (Number.isSafeInteger(n) && n > highest) highest = n;
	}
	for (const id of ids) {
		const n = numberOf(id);
		if (n !== null && id?.toLowerCase().startsWith(`${issueId.toLowerCase()}-ev`) && n > highest) {
			highest = n;
		}
	}
	return `${issueId}-ev${highest + 1}`;
}

/** What staleness is judged against: the issue as it is now (ADR 0026). */
export interface EvidenceBasis {
	/** The plan's revision now; null without a plan. */
	readonly planRevision: string | null;
	/** Each acceptance criterion now, by ID: its digest and whether it is struck through. */
	readonly criteria: ReadonlyMap<
		string,
		{
			readonly text: string;
			readonly digest: string;
			readonly removed: boolean;
			readonly checked: boolean;
		}
	>;
	/** When the issue was last reopened by a verified `reopened` review; null when never. */
	readonly reopenedAt: string | null;
	/** The issue's newest Git link commit, which each record's commit is shown beside; null when it has none. */
	readonly gitCommit: GitCommit | null;
}

/** A Git link's commit that evidence is compared with (ADR 0028, call E). */
export interface GitCommit {
	readonly link: string;
	/** How the link is named: `branch atl-44`, `PR #812`. */
	readonly target: string;
	readonly against: EvidenceCommitCheck["against"];
	readonly commit: string;
}

/**
 * The commit an issue's evidence is compared with (ADR 0028, call E): among its current Git links, newest first, the
 * first merged pull request's merge commit or branch's linked head, whatever its repository (a record names none). A
 * commit link names no branch, so it is passed over. A linked head is as recorded, never read again from Git.
 */
function newestGitCommit(links: readonly GitLinkView[]): GitCommit | null {
	for (const link of [...links].reverse()) {
		if (link.kind === "pull_request" && link.merge_commit !== null) {
			return {
				link: link.id,
				target: gitLinkTarget(link),
				against: "merge_commit",
				commit: link.merge_commit,
			};
		}
		if (link.kind === "branch" && link.head !== null) {
			return {
				link: link.id,
				target: gitLinkTarget(link),
				against: "linked_head",
				commit: link.head,
			};
		}
	}
	return null;
}

/** How many hex digits a commit is shown with beside evidence: `4f1e2ab`. */
const SHORT_COMMIT = 7;

/**
 * A record's commit beside the issue's newest Git link commit (ADR 0028, call E): the same when one ID is a prefix of
 * the other, case ignored. Null when the record has no commit or the issue has no such link. Informational only, and
 * worded without an order: a linked head is where the branch was when linked, not where it is now.
 */
export function commitCheckOf(
	commit: string | null,
	newest: GitCommit | null,
): EvidenceCommitCheck | null {
	if (commit === null || newest === null) return null;
	const made = commit.toLowerCase();
	const now = newest.commit.toLowerCase();
	const same = made.startsWith(now) || now.startsWith(made);
	const at = made.slice(0, SHORT_COMMIT);
	const other = now.slice(0, SHORT_COMMIT);
	const merged = newest.against === "merge_commit";
	const text = same
		? merged
			? `made at ${at}, the merge commit of ${newest.target}`
			: `made at ${at}, where ${newest.target} was linked`
		: merged
			? `made at ${at}; ${newest.target} was merged as ${other}`
			: `made at ${at}; ${newest.target} was linked at ${other}`;
	return { link: newest.link, against: newest.against, commit: newest.commit, same, text };
}

/** The basis of an issue's body and reviews: its plan, its acceptance criteria and its newest verified reopen. */
export function evidenceBasis(
	body: string,
	planRevision: string | null,
	reviews: LoadedReviews,
	links: readonly GitLinkView[],
): EvidenceBasis {
	const criteria = new Map<
		string,
		{ text: string; digest: string; removed: boolean; checked: boolean }
	>();
	for (const item of readCriteria(body).items) {
		if (item.section !== "acceptance_criteria" || item.id === null) continue;
		const known = criteria.get(item.id);
		// The first live item of an ID stands for it; a duplicate is ambiguous, so it can't stand for the old text.
		if (known !== undefined) {
			if (known.removed && !item.removed) {
				criteria.set(item.id, {
					text: item.text,
					digest: criterionDigest(item.text),
					removed: false,
					checked: item.checked,
				});
			} else if (!item.removed) {
				criteria.set(item.id, { ...known, digest: "duplicate" });
			}
			continue;
		}
		criteria.set(item.id, {
			text: item.text,
			digest: criterionDigest(item.text),
			removed: item.removed,
			checked: item.checked,
		});
	}
	// A reopen made here still counts when its file is missing or altered, or has the issue's former ID.
	const reopenedAt = newestReopen([
		...reviews.files.filter((review) => review.valid && review.unverified === null),
		...reviews.lost,
		...reviews.renamed,
	]);
	return { planRevision, criteria, reopenedAt, gitCommit: newestGitCommit(links) };
}

/** When the newest reopen among these reviews was made; null when none is one. */
export function newestReopen(
	reviews: readonly { readonly decision: string | null; readonly createdAt: string | null }[],
): string | null {
	let newest: string | null = null;
	for (const { decision, createdAt } of reviews) {
		if (decision !== "reopened" || createdAt === null) continue;
		if (newest === null || Date.parse(createdAt) > Date.parse(newest)) newest = createdAt;
	}
	return newest;
}

/** Why a record is stale for one criterion it covers, in the ADR's order; empty while it stands. */
function staleFor(
	file: EvidenceFile,
	criterion: { readonly id: string; readonly text_sha256: string },
	basis: EvidenceBasis,
): EvidenceStaleReason[] {
	const reasons: EvidenceStaleReason[] = [];
	if (file.planRevision !== basis.planRevision) reasons.push("plan_changed");
	const now = basis.criteria.get(criterion.id);
	if (now === undefined || now.removed || now.digest !== criterion.text_sha256) {
		reasons.push("criterion_changed");
	}
	if (basis.reopenedAt !== null && staleByReopen(file, basis.reopenedAt)) reasons.push("reopened");
	return reasons;
}

/**
 * Whether a record is stale from a reopen at `reopenedAt` (ADR 0026): recorded before the reopen's second. Both times
 * are whole seconds, so a record from the same second, or from a clock that stepped back, still stands. The one rule
 * for staleness and for what a reopen's answer says it makes stale.
 */
export function staleByReopen(file: Pick<EvidenceFile, "createdAt">, reopenedAt: string): boolean {
	return file.createdAt !== null && Date.parse(file.createdAt) < Date.parse(reopenedAt);
}

/** A record as results show it, each criterion with why it is stale for it. */
export function evidenceViewOf(file: EvidenceFile, basis: EvidenceBasis): EvidenceView {
	const criteria: EvidenceCriterion[] = file.criteria.map((criterion) => ({
		id: criterion.id,
		text_sha256: criterion.text_sha256,
		stale: file.valid ? staleFor(file, criterion, basis) : [],
	}));
	return {
		id: file.id ?? evidenceNameId(file.name) ?? file.name.replace(/\.md$/, ""),
		uid: file.uid,
		file: file.file,
		criteria,
		plan_revision: file.planRevision,
		outcome: file.outcome,
		provenance: file.provenance,
		source: file.source,
		artifact: file.artifact,
		artifact_sha256: file.artifactSha256,
		execution: file.execution,
		commit: file.commit,
		commit_check: commitCheckOf(file.commit, basis.gitCommit),
		actor: file.actor,
		agent: file.agent,
		via: file.via,
		session: file.session,
		created_at: file.createdAt,
		body: file.body,
		revision: file.revision,
		diagnostics: file.diagnostics,
		valid: file.valid,
	};
}

function summaryOf(view: EvidenceView): EvidenceSummary {
	return {
		id: view.id,
		outcome: view.outcome,
		provenance: view.provenance,
		source: view.source,
		actor: view.actor,
		created_at: view.created_at,
		...(view.commit_check === null || view.commit_check.same
			? {}
			: { commit_check: view.commit_check }),
	};
}

/** The number of an `AC-<n>`, for ID order. */
function criterionNumber(id: string): number {
	return Number(id.slice(3));
}

/**
 * Each acceptance criterion's evidence (ADR 0026): every criterion the issue has, removed ones only when a record names
 * them, and any a record names that is gone, in ID order. For each, the newest valid record covering it that isn't
 * stale for it stands; older ones that stand are history; stale ones are listed with why. Invalid records count for
 * none.
 */
export function criterionEvidenceOf(
	views: readonly EvidenceView[],
	basis: EvidenceBasis,
): CriterionEvidence[] {
	const named = new Set<string>();
	for (const view of views) {
		if (!view.valid) continue;
		for (const criterion of view.criteria) named.add(criterion.id);
	}
	const ids = new Set<string>();
	for (const [id, now] of basis.criteria) if (!now.removed || named.has(id)) ids.add(id);
	for (const id of named) ids.add(id);
	const newest = [...views].reverse().filter((view) => view.valid);
	return [...ids]
		.sort((a, b) => criterionNumber(a) - criterionNumber(b))
		.map((id): CriterionEvidence => {
			const now = basis.criteria.get(id);
			let current: EvidenceSummary | null = null;
			const stale: (EvidenceSummary & { reasons: readonly EvidenceStaleReason[] })[] = [];
			const history: EvidenceSummary[] = [];
			for (const view of newest) {
				const covered = view.criteria.find((criterion) => criterion.id === id);
				if (covered === undefined) continue;
				if (covered.stale.length > 0) stale.push({ ...summaryOf(view), reasons: covered.stale });
				else if (current === null) current = summaryOf(view);
				else history.push(summaryOf(view));
			}
			return {
				id,
				text: now?.text ?? null,
				removed: now?.removed ?? false,
				checked: now?.checked ?? false,
				current,
				stale,
				history,
			};
		});
}

/** An issue's evidence, by criterion and every record, against its body, plan and reviews now. */
function issueEvidenceOf(files: readonly EvidenceFile[], basis: EvidenceBasis): IssueEvidence {
	const records = files.map((file) => evidenceViewOf(file, basis));
	return { criteria: criterionEvidenceOf(records, basis), records };
}

/**
 * What `issue show` and `listEvidence` carry of an issue's evidence (ADR 0026): its evidence files, judged against the
 * issue's body, plan and verified reopens now. Reviews that can't be read count as no reopen. Each record's commit is
 * shown beside the issue's newest Git link commit (ADR 0028): `links` are its current links when the caller has them;
 * otherwise they are read, and links that can't be read count as none.
 */
export async function loadEvidenceOf(
	ports: ReviewReads,
	project: ProjectDetail,
	issue: {
		readonly uid: string | null;
		readonly id: string | null;
		readonly body: string | null;
	},
	planRevision: string | null,
	reviews?: LoadedReviews,
	links?: readonly GitLinkView[],
): Promise<Outcome<IssueEvidence>> {
	const loaded = await loadIssueEvidence(ports.content, project.path, project, issue);
	if (!loaded.ok) return loaded;
	let known = reviews;
	if (known === undefined) {
		const read = await loadIssueReviews(ports, project.path, project, issue);
		known = read.ok ? read.value : NO_REVIEWS;
	}
	const current = links ?? (await readCurrentGitLinks(ports.content, project, issue));
	return success(
		issueEvidenceOf(loaded.value, evidenceBasis(issue.body ?? "", planRevision, known, current)),
	);
}

/** An issue's current Git links, from their files alone; none when the folder can't be read. */
export async function readCurrentGitLinks(
	content: ContentReader,
	project: ProjectDetail,
	issue: { readonly uid: string | null; readonly id: string | null },
): Promise<GitLinkView[]> {
	const read = await loadIssueGitLinks(content, project.path, project, issue);
	return read.ok ? currentGitLinks(read.value) : [];
}
