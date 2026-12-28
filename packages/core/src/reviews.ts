import {
	type Diagnostic,
	type IssueReviews,
	type MissingReviewProblem,
	type Outcome,
	type PlanDiff,
	type PlanState,
	REVIEWS_FOLDER,
	type ReviewDecision,
	type ReviewStanding,
	type ReviewView,
	type SkippedReason,
	type UnverifiedReason,
} from "@shipfr/contracts";
import { diffLines, planText, reviewSealMessage } from "@shipfr/markdown";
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
import { folderFailure } from "./link-out.ts";
import { success } from "./outcome.ts";
import type {
	ContentReader,
	DecisionReader,
	DecisionRecord,
	ReviewSeals,
	SourceRead,
} from "./ports.ts";
import { recordNameCheck } from "./record-names.ts";
import { suspectedInSource } from "./secret-writes.ts";
import { extensions, oneOf, singleLine, timestamp, uid, type ValueCheck } from "./values.ts";

/** A review's ID as ShipFR writes it (ADR 0026): the issue's readable ID, `-r` and a number: `ATL-44-r2`. */
const REVIEW_ID = new RegExp(`^(${ISSUE_ID_SOURCE})-r([1-9][0-9]*)$`);
const reviewNameProblems = recordNameCheck(REVIEW_ID);

/** A plan's revision as a review names it. */
const PLAN_REVISION = /^sha256:[0-9a-f]{64}$/;

/** A seal as a review holds it. */
const SEAL = /^hmac-sha256:[0-9a-f]{64}$/;

const REVIEW_DECISIONS: readonly ReviewDecision[] = [
	"approved",
	"changes_requested",
	"override",
	"reopened",
];

/** The decisions a person makes on a plan, which name its revision and hold its text. */
function onPlan(decision: ReviewDecision | null): decision is "approved" | "changes_requested" {
	return decision === "approved" || decision === "changes_requested";
}

/** The review ID a file name is, `ATL-44-r1` for `ATL-44-r1.md`, or null. */
function reviewNameId(name: string): string | null {
	if (!name.endsWith(".md")) return null;
	const id = name.slice(0, -3);
	return REVIEW_ID.test(id) ? id : null;
}

/** The number of a review ID, or null when it isn't one. */
function numberOf(id: string | null): number | null {
	const match = id === null ? null : REVIEW_ID.exec(id);
	return match === null || match === undefined ? null : Number(match[2]);
}

const reviewId: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a string such as ATL-44-r1" }
		: REVIEW_ID.test(value)
			? null
			: { code: "validation.bad_value", expected: "an issue's ID, -r and a number (ATL-44-r1)" };

const agentName: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a profile name" }
		: AGENT_NAME.test(value)
			? null
			: {
					code: "validation.bad_value",
					expected: "a profile name: a lowercase letter, then lowercase letters, digits and -",
				};

const planRevision: ValueCheck = (value) =>
	typeof value !== "string"
		? {
				code: "validation.wrong_type",
				expected: "a plan revision string (sha256: and 64 hex digits)",
			}
		: PLAN_REVISION.test(value)
			? null
			: { code: "validation.bad_value", expected: "sha256: and 64 lowercase hex digits" };

const sealValue: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a seal string (hmac-sha256: and 64 hex digits)" }
		: SEAL.test(value)
			? null
			: { code: "validation.bad_value", expected: "hmac-sha256: and 64 lowercase hex digits" };

const nonEmpty: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a string" }
		: value.trim() === ""
			? { code: "validation.bad_value", expected: "a non-empty string" }
			: null;

const move: ValueCheck = (value) => {
	const expected = "a mapping of from and to, each a state's slug";
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		return { code: "validation.wrong_type", expected };
	}
	const { from, to, ...rest } = value as Record<string, unknown>;
	return typeof from === "string" && typeof to === "string" && Object.keys(rest).length === 0
		? null
		: { code: "validation.bad_value", expected };
};

const refused: ValueCheck = (value) => {
	const expected = "a list of mappings of code and message";
	if (!Array.isArray(value)) return { code: "validation.wrong_type", expected };
	const fits = value.every(
		(item) =>
			item !== null &&
			typeof item === "object" &&
			typeof (item as Record<string, unknown>).code === "string" &&
			typeof (item as Record<string, unknown>).message === "string",
	);
	return fits ? null : { code: "validation.bad_value", expected };
};

/** ADR 0026's frontmatter of a review file; `plan_revision` and the keys some decisions need are checked after. */
export const REVIEW_RULES: FileRules = {
	noun: "The review",
	keys: {
		uid: { required: true, check: uid },
		id: { required: true, check: reviewId },
		project_uid: { required: true, check: uid },
		issue_uid: { required: true, check: uid },
		decision: { required: true, check: oneOf(REVIEW_DECISIONS) },
		plan_revision: { required: false, check: planRevision },
		move: { required: false, check: move },
		refused: { required: false, check: refused },
		reason: { required: false, check: nonEmpty },
		actor: { required: true, check: singleLine },
		agent: { required: false, check: agentName },
		via: { required: true, check: singleLine },
		session: { required: false, check: uid },
		created_at: { required: true, check: timestamp },
		seal: { required: false, check: sealValue },
		extensions: { required: false, check: extensions },
	},
	reserved: new Set(),
};

/** One review file as read and checked on its own, its seal checked against this machine's key. */
export interface ReviewFile {
	/** The file name in `.shipfr/reviews/`. */
	readonly name: string;
	/** Relative to the project root. */
	readonly file: string;
	readonly revision: string | null;
	/** The frontmatter's values where they follow their rule; null otherwise. */
	readonly uid: string | null;
	readonly id: string | null;
	readonly issueUid: string | null;
	readonly decision: ReviewDecision | null;
	readonly planRevision: string | null;
	readonly reason: string | null;
	readonly move: { readonly from: string; readonly to: string } | null;
	/** An override's skipped reasons, each its code and message; null when the file has none valid. */
	readonly refused: readonly SkippedReason[] | null;
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	readonly session: string | null;
	readonly createdAt: string | null;
	/** The plan text it holds (blank lines at both ends dropped, LF line endings); null when it can't be parsed. */
	readonly body: string | null;
	/** Null when its seal checks; why it doesn't otherwise (null too for an invalid or unreadable file). */
	readonly unverified: UnverifiedReason | null;
	readonly diagnostics: readonly Diagnostic[];
	readonly valid: boolean;
}

/**
 * A review file as it is on disk (ADR 0026): its values where they follow their rule, every problem on its own, and
 * whether its seal checks with this machine's key. A review is never repaired: an invalid or unverified one is shown
 * as it is, and never counts.
 */
export async function viewReview(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	owner: ProjectOwner,
	seals: Pick<ReviewSeals, "check">,
): Promise<ReviewFile> {
	const judged = reviewFileOf(name, read, owner);
	// The seal is checked on a valid file only: an invalid one never counts, whatever its seal.
	if (!judged.valid || read.kind !== "read" || !read.source.ok) return judged;
	const { source } = read;
	const seal = typeof source.data.seal === "string" ? source.data.seal : null;
	let unverified: UnverifiedReason | null = "no_seal";
	if (seal !== null) {
		const checked = await seals.check(reviewSealMessage(source.data, source.body), seal, {
			// Trusted keys are listed by the project's own UID: a fork's carried reviews verify with this machine's key
			// only (ADR 0034).
			projectUid: owner.uid,
			path: judged.file,
			sha256: source.revision.slice("sha256:".length),
		});
		unverified = checked === "verified" ? null : checked;
	}
	if (unverified === null) return judged;
	const note: Diagnostic = {
		code: "review.unverified",
		severity: "note",
		message: UNVERIFIED_MESSAGE[unverified] as string,
		...(unverified === "no_seal" ? {} : locate(source)("seal")),
	};
	return { ...judged, unverified, diagnostics: sortDiagnostics([...judged.diagnostics, note]) };
}

/**
 * A review file judged by its own rules alone, its seal not checked (`unverified` null): what `viewReview` gives but
 * the seal's note. The format upgrade judges a review by these rules (ADR 0032).
 */
export function reviewFileOf(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	owner: ProjectOwner,
): ReviewFile {
	const file = `${REVIEWS_FOLDER}/${name}`;
	const none = {
		name,
		file,
		uid: null,
		id: null,
		issueUid: null,
		decision: null,
		planRevision: null,
		reason: null,
		move: null,
		refused: null,
		actor: null,
		agent: null,
		via: null,
		session: null,
		createdAt: null,
		body: null,
		unverified: null,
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

	const validation = validateFrontmatter(source, REVIEW_RULES);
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
	diagnostics.push(...reviewNameProblems(name, id, at));
	const decision = value<ReviewDecision>("decision");
	// A required key is missing when it is absent, null or an empty list, which ADR 0001 reads as none (so an
	// override's `refused: []` names nothing it refused).
	const needs = (key: string, why: string): void => {
		const given = source.data[key];
		if (given === undefined || given === null || (Array.isArray(given) && given.length === 0)) {
			if (validation.brokenKeys.has(key)) return;
			diagnostics.push({
				code: "validation.missing_key",
				severity: "error",
				message: `\`${key}\` is required ${why}.`,
				...at(key),
			});
		}
	};
	if (!Object.hasOwn(source.data, "plan_revision")) {
		diagnostics.push({
			code: "validation.missing_key",
			severity: "error",
			message:
				"`plan_revision` is required: the plan's revision, or null when the issue had no plan.",
			...at("plan_revision"),
		});
	} else if (onPlan(decision)) {
		needs("plan_revision", `for a review of the plan (${decision})`);
	}
	if (decision === "changes_requested" || decision === "override") {
		needs("reason", `for ${decision}`);
	}
	if (decision === "override" || decision === "reopened") needs("move", `for ${decision}`);
	if (decision === "override") needs("refused", "for override");
	const via = value<string>("via");
	if (onPlan(decision) && via !== null && via !== "web" && via !== "terminal") {
		diagnostics.push({
			code: "validation.bad_value",
			severity: "error",
			message: `\`via\` must be web or terminal for ${decision}: only a person approves or asks for changes; found ${JSON.stringify(via)}.`,
			...at("via"),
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
		decision,
		planRevision: value("plan_revision"),
		reason: value("reason"),
		move: value("move"),
		refused: skippedOf(value("refused")),
		actor: value("actor"),
		agent: value("agent"),
		via,
		session: value("session"),
		createdAt: value("created_at"),
		body: planText(source.body) ?? "",
		unverified: null,
		diagnostics: ordered,
		valid: !hasError(ordered),
	};
}

/** An override's `refused` as results show it: each item's code and message, any other key left out. */
function skippedOf(value: unknown): readonly SkippedReason[] | null {
	if (!Array.isArray(value)) return null;
	return value.map((item) => {
		const { code, message } = item as { readonly code: string; readonly message: string };
		return { code, message };
	});
}

const UNVERIFIED_MESSAGE: Readonly<Record<UnverifiedReason, string>> = {
	no_seal:
		"The review has no seal: ShipFR didn't write it, so it is unverified and never counts as a review.",
	bad_seal:
		"The review's seal doesn't match what it says: it was edited, or written by something else, so it is unverified and never counts.",
	no_key:
		"This machine has no key to check the review's seal (it was written on another machine, or the key was lost), so it is unverified and never counts.",
};

/** Whether a file name may hold one of the issue's reviews: its ID, `-r`, a number, in any case. */
function namesIssueReview(issueId: string): (name: string) => boolean {
	const prefix = `${issueId.toLowerCase()}-r`;
	return (name) => {
		const lower = name.toLowerCase();
		return lower.startsWith(prefix) && /^[0-9]+\.md$/.test(lower.slice(prefix.length));
	};
}

/** What reading an issue's reviews needs. `runtime` null goes by the files alone, whatever was given here (prune). */
export interface ReviewReads {
	readonly content: ContentReader;
	readonly seals: ReviewSeals;
	readonly runtime: DecisionReader | null;
}

/** A decision given on this machine (ADR 0026) that no verified file holds now. */
export interface LostDecision extends DecisionRecord {
	readonly problem: MissingReviewProblem;
}

/** An issue's reviews: its files, and the decisions given here whose files are missing or altered, oldest first. */
export interface LoadedReviews {
	readonly files: readonly ReviewFile[];
	readonly lost: readonly LostDecision[];
	/**
	 * The decisions given here whose verified file is only under another issue ID's name: an issue renumbered by hand, or
	 * by a pull. A request for changes and a reopen among them still hold; an approval counts for nothing.
	 */
	readonly renamed: readonly DecisionRecord[];
	/** Why the decisions given here can't be read; null when they were. */
	readonly unread: string | null;
}

/** No review at all. */
export const NO_REVIEWS: LoadedReviews = { files: [], lost: [], renamed: [], unread: null };

/**
 * The review files whose names may belong to the issue, read and checked on their own, oldest first, and the decisions
 * given here that none of them holds. A file removed meanwhile is left out, and so is one whose `issue_uid` names
 * another issue (it is that issue's, under a wrong name). A decision's file is also looked for under the name it was
 * given, so an issue renumbered by hand misses none (`renamed`); a record here never makes an approval count.
 */
export async function loadIssueReviews(
	ports: ReviewReads,
	root: string,
	owner: ProjectOwner & { readonly uid: string },
	issue: { readonly id: string | null; readonly uid: string | null },
): Promise<Outcome<LoadedReviews>> {
	if (issue.id === null) return success(NO_REVIEWS);
	const recorded =
		ports.runtime === null || issue.uid === null
			? { kind: "read" as const, decisions: [] }
			: await ports.runtime.readDecisions({ projectUid: owner.uid, issueUid: issue.uid });
	const decisions = recorded.kind === "read" ? recorded.decisions : [];
	const folder = await ports.content.listReviewFiles(root);
	if (folder.kind === "unreadable") {
		return folderFailure(REVIEWS_FOLDER, root, folder);
	}
	const keep = namesIssueReview(issue.id);
	const given = new Set(decisions.map((decision) => `${decision.id}.md`));
	const read = await Promise.all(
		folder.names
			.filter((name) => keep(name) || given.has(name))
			.map(async (name): Promise<ReviewFile | null> => {
				const read = await ports.content.readReviewFile(root, name);
				return read.kind === "missing" ? null : viewReview(name, read, owner, ports.seals);
			}),
	);
	const found = sortReviews(
		read.filter(
			(file): file is ReviewFile =>
				file !== null &&
				!(file.issueUid !== null && issue.uid !== null && file.issueUid !== issue.uid),
		),
	);
	const files = found.filter((file) => keep(file.name));
	return success({
		files,
		renamed: decisions.filter(
			({ uid }) =>
				// A copy that was altered is no copy.
				!files.some((file) => file.uid === uid && counts(file)) &&
				found.some((file) => file.uid === uid && counts(file)),
		),
		lost: decisions.flatMap((decision) => {
			const problem = problemOf(decision, found);
			return problem === null ? [] : [{ ...decision, problem }];
		}),
		unread: recorded.kind === "read" ? null : recorded.message,
	});
}

/** What happened to the file of a decision given here; null while a verified file holds it. */
function problemOf(
	decision: DecisionRecord,
	files: readonly ReviewFile[],
): MissingReviewProblem | null {
	const same = files.filter((file) => file.uid === decision.uid);
	if (same.some(counts)) return null;
	if (same.some((file) => file.valid && file.unverified === "no_key")) return "no_key";
	const name = `${decision.id}.md`.toLowerCase();
	return same.length > 0 || files.some((file) => file.name.toLowerCase() === name)
		? "altered"
		: "missing";
}

/** The record of a decision ShipFR sealed, from its file; null for an override, or a file without its values. */
export function decisionRecordOf(projectUid: string, file: ReviewFile): DecisionRecord | null {
	const { uid, id, issueUid, decision, planRevision, actor, createdAt } = file;
	if (!file.valid || uid === null || id === null || issueUid === null) return null;
	if (decision === null || decision === "override" || actor === null || createdAt === null) {
		return null;
	}
	return { projectUid, uid, issueUid, id, decision, planRevision, actor, createdAt };
}

/**
 * Reviews in order (ADR 0026): by `created_at`, then by number. A file without a valid time goes after those with
 * one, by number; one without a number after those with one, by name.
 */
function sortReviews(files: readonly ReviewFile[]): ReviewFile[] {
	const n = (file: ReviewFile): number =>
		numberOf(file.id) ?? numberOf(reviewNameId(file.name)) ?? Number.POSITIVE_INFINITY;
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
 * The next review ID of an issue: one more than the highest number among its review files' names and `id`s (ADR 0026,
 * as for comments). `names` are every name in the folder; only the issue's count.
 */
export function nextReviewId(
	issueId: string,
	names: readonly string[],
	ids: readonly (string | null)[],
): string {
	const keep = namesIssueReview(issueId);
	let highest = 0;
	for (const name of names) {
		if (!keep(name)) continue;
		const n = Number(name.slice(issueId.length + 2, -3));
		if (Number.isSafeInteger(n) && n > highest) highest = n;
	}
	for (const id of ids) {
		const n = numberOf(id);
		if (n !== null && id?.toLowerCase().startsWith(`${issueId.toLowerCase()}-r`) && n > highest) {
			highest = n;
		}
	}
	return `${issueId}-r${highest + 1}`;
}

/** Whether a review counts (ADR 0026): valid and sealed by this machine. */
function counts(file: ReviewFile): boolean {
	return file.valid && file.unverified === null;
}

/** How a review stands against the plan's revision now. */
function standingOf(file: ReviewFile, current: string | null): ReviewStanding {
	if (!file.valid) return "invalid";
	if (file.unverified !== null) return "unverified";
	if (onPlan(file.decision) && file.planRevision !== current) return "stale";
	return "verified";
}

/** Whether the first of two decisions was given after the second: by time, then by number. */
function after(
	a: { readonly createdAt: string | null; readonly id: string | null },
	b: { readonly createdAt: string | null; readonly id: string | null },
): boolean {
	const byTime = Date.parse(a.createdAt ?? "") - Date.parse(b.createdAt ?? "");
	return byTime === 0 ? (numberOf(a.id) ?? 0) > (numberOf(b.id) ?? 0) : byTime > 0;
}

/** The newest of these decisions on this revision of the plan. */
function newestOn<T extends Pick<ReviewFile, "decision" | "planRevision" | "createdAt" | "id">>(
	decisions: readonly T[],
	revision: string,
): T | null {
	return decisions
		.filter((one) => onPlan(one.decision) && one.planRevision === revision)
		.reduce<T | null>((a, b) => (a === null || after(b, a) ? b : a), null);
}

/**
 * The newest decision on the plan's revision now that counts: a verified review of the issue, or a request for changes
 * given here whose verified file still has the issue's former ID. An approval under a former ID counts for nothing.
 */
export function newestCounting(
	{ files, renamed }: LoadedReviews,
	current: string | null,
): Pick<ReviewFile, "id" | "decision" | "actor" | "createdAt" | "planRevision"> | null {
	if (current === null) return null;
	return newestOn(
		[...files.filter(counts), ...renamed.filter((one) => one.decision === "changes_requested")],
		current,
	);
}

/** The newest decision on the plan's revision now, when it was given here and its file is missing or altered. */
export function newestLost(loaded: LoadedReviews, current: string | null): LostDecision | null {
	if (current === null) return null;
	const lost = newestOn(loaded.lost, current);
	const counting = newestCounting(loaded, current);
	return lost !== null && counting !== null && after(counting, lost) ? null : lost;
}

/**
 * The plan's state (ADR 0026), from the verified reviews of the plan, newest first: the newest of the current
 * revision decides; with none, `stale` if an earlier revision was reviewed, else `unreviewed`. Changes requested here
 * stand while they are the newest decision, though their file is missing, altered or under the issue's former ID; a
 * lost approval approves nothing.
 */
function planStateOf(loaded: LoadedReviews, current: string | null): PlanState {
	if (current === null) return "no_plan";
	if (newestLost(loaded, current)?.decision === "changes_requested") return "changes_requested";
	const newest = newestCounting(loaded, current);
	if (newest !== null) return newest.decision === "approved" ? "approved" : "changes_requested";
	const reviewed = loaded.files.some((file) => counts(file) && onPlan(file.decision));
	return reviewed ? "stale" : "unreviewed";
}

/** A review as results show it, standing against the plan's revision now. */
function reviewViewOf(file: ReviewFile, current: string | null): ReviewView {
	return {
		id: file.id ?? reviewNameId(file.name) ?? file.name.replace(/\.md$/, ""),
		uid: file.uid,
		file: file.file,
		decision: file.decision,
		plan_revision: file.planRevision,
		reason: file.reason,
		move: file.move,
		refused: file.refused,
		actor: file.actor,
		agent: file.agent,
		via: file.via,
		session: file.session,
		created_at: file.createdAt,
		standing: standingOf(file, current),
		unverified: file.unverified,
		body: file.body,
		revision: file.revision,
		diagnostics: file.diagnostics,
	};
}

/** The plan's state and every review, as `issue show` carries them. */
export function issueReviewsOf(loaded: LoadedReviews, current: string | null): IssueReviews {
	return {
		state: planStateOf(loaded, current),
		reviews: loaded.files.map((file) => reviewViewOf(file, current)),
	};
}

/**
 * What changed in the plan since its last verified approval (ADR 0026): the approval's text against the plan's now,
 * line by line. Null when no verified approval has a text.
 */
export function planDiffOf(
	files: readonly ReviewFile[],
	plan: { readonly revision: string; readonly text: string } | null,
): PlanDiff | null {
	const approval = [...files]
		.reverse()
		.find(
			(file) =>
				counts(file) &&
				file.decision === "approved" &&
				file.planRevision !== null &&
				file.body !== null,
		);
	if (approval === undefined) return null;
	const before = approval.body === "" ? [] : (approval.body ?? "").split("\n");
	const after = plan === null ? [] : plan.text.split("\n");
	return {
		review: approval.id ?? reviewNameId(approval.name) ?? approval.name,
		from_revision: approval.planRevision as string,
		to_revision: plan?.revision ?? null,
		lines: diffLines(before, after),
	};
}
