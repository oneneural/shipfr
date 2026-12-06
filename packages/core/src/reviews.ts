import {
	type Diagnostic,
	type IssueReviews,
	type Outcome,
	type PlanDiff,
	type PlanDiffLine,
	type PlanState,
	REVIEWS_FOLDER,
	type ReviewDecision,
	type ReviewStanding,
	type ReviewView,
	type SkippedReason,
	type UnverifiedReason,
} from "@shipfr/contracts";
import { planText, reviewSealMessage } from "@shipfr/markdown";
import { AGENT_NAME } from "./agents.ts";
import {
	type FileRules,
	hasError,
	locate,
	sortDiagnostics,
	validateFrontmatter,
} from "./frontmatter-rules.ts";
import { ISSUE_ID_SOURCE } from "./issue-ids.ts";
import { failure, success } from "./outcome.ts";
import type { ContentReader, ReviewSeals, SourceRead } from "./ports.ts";
import { extensions, oneOf, singleLine, timestamp, uid, type ValueCheck } from "./values.ts";

/** A review's ID as ShipFR writes it (ADR 0026): the issue's readable ID, `-r` and a number: `ATL-44-r2`. */
const REVIEW_ID = new RegExp(`^(${ISSUE_ID_SOURCE})-r([1-9][0-9]*)$`);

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
const REVIEW_RULES: FileRules = {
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
async function viewReview(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	projectUid: string,
	seals: ReviewSeals,
): Promise<ReviewFile> {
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
			diagnostics: [
				{
					code: "file.unreadable",
					severity: "error",
					message: `${file} can't be read: ${read.message}.`,
				},
			],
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
	if (project !== null && project !== projectUid) {
		diagnostics.push({
			code: "validation.project_mismatch",
			severity: "error",
			message: `\`project_uid\` is ${project}, but the project's descriptor has ${projectUid}.`,
			...at("project_uid"),
		});
	}
	const id = value<string>("id");
	const named = reviewNameId(name);
	if (id !== null && named !== null && named !== id) {
		diagnostics.push({
			code: "identity.file_name_mismatch",
			severity: "warning",
			message: `The file is named ${name}, but its \`id\` is ${id}.`,
			...at("id"),
		});
	}
	const decision = value<ReviewDecision>("decision");
	const needs = (key: string, why: string): void => {
		if (source.data[key] === undefined || source.data[key] === null) {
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
	const ordered = sortDiagnostics(diagnostics);
	const valid = !hasError(ordered);
	// The seal is checked on a valid file only: an invalid one never counts, whatever its seal.
	let unverified: UnverifiedReason | null = null;
	if (valid) {
		const seal = value<string>("seal");
		if (seal === null) unverified = "no_seal";
		else {
			const checked = await seals.check(reviewSealMessage(source.data, source.body), seal);
			unverified = checked === "verified" ? null : checked;
		}
	}
	const notes: Diagnostic[] =
		unverified === null
			? []
			: [
					{
						code: "review.unverified",
						severity: "note",
						message: UNVERIFIED_MESSAGE[unverified] as string,
						...(unverified === "no_seal" ? {} : at("seal")),
					},
				];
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
		unverified,
		diagnostics: sortDiagnostics([...ordered, ...notes]),
		valid,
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

/**
 * The review files whose names may belong to the issue, read and checked on their own, oldest first; a file removed
 * meanwhile is left out, and so is one whose `issue_uid` names another issue (it is that issue's, under a wrong name).
 */
export async function loadIssueReviews(
	ports: { readonly content: ContentReader; readonly seals: ReviewSeals },
	root: string,
	projectUid: string,
	issue: { readonly id: string | null; readonly uid: string | null },
): Promise<Outcome<ReviewFile[]>> {
	if (issue.id === null) return success([]);
	const folder = await ports.content.listReviewFiles(root);
	if (folder.kind === "unreadable") {
		return failure("io.failure", `${REVIEWS_FOLDER} at ${root} can't be read: ${folder.message}.`, {
			details: { path: root },
		});
	}
	const keep = namesIssueReview(issue.id);
	const files = await Promise.all(
		folder.names.filter(keep).map(async (name): Promise<ReviewFile | null> => {
			const read = await ports.content.readReviewFile(root, name);
			return read.kind === "missing" ? null : viewReview(name, read, projectUid, ports.seals);
		}),
	);
	return success(
		sortReviews(
			files.filter(
				(file): file is ReviewFile =>
					file !== null &&
					!(file.issueUid !== null && issue.uid !== null && file.issueUid !== issue.uid),
			),
		),
	);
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

/**
 * The plan's state (ADR 0026), from the verified reviews of the plan, newest first: the newest of the current
 * revision decides; with none, `stale` if an earlier revision was reviewed, else `unreviewed`.
 */
function planStateOf(files: readonly ReviewFile[], current: string | null): PlanState {
	if (current === null) return "no_plan";
	const reviewed = files.filter((file) => counts(file) && onPlan(file.decision));
	const newest = [...reviewed].reverse();
	const ofCurrent = newest.find((file) => file.planRevision === current);
	if (ofCurrent !== undefined)
		return ofCurrent.decision === "approved" ? "approved" : "changes_requested";
	return reviewed.length > 0 ? "stale" : "unreviewed";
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
export function issueReviewsOf(files: readonly ReviewFile[], current: string | null): IssueReviews {
	return {
		state: planStateOf(files, current),
		reviews: files.map((file) => reviewViewOf(file, current)),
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

/** A line diff by the longest common subsequence: removed lines before added ones at each change. */
function diffLines(before: readonly string[], after: readonly string[]): PlanDiffLine[] {
	const n = before.length;
	const m = after.length;
	// lcs[i][j]: the longest common subsequence of before[i..] and after[j..]. Plans are short, so n×m is small.
	const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
	for (let i = n - 1; i >= 0; i -= 1) {
		const row = lcs[i] as number[];
		const below = lcs[i + 1] as number[];
		for (let j = m - 1; j >= 0; j -= 1) {
			row[j] =
				before[i] === after[j]
					? (below[j + 1] as number) + 1
					: Math.max(below[j] as number, row[j + 1] as number);
		}
	}
	const lines: PlanDiffLine[] = [];
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (before[i] === after[j]) {
			lines.push({ op: " ", text: before[i] as string });
			i += 1;
			j += 1;
		} else if ((lcs[i + 1]?.[j] ?? 0) >= (lcs[i]?.[j + 1] ?? 0)) {
			lines.push({ op: "-", text: before[i] as string });
			i += 1;
		} else {
			lines.push({ op: "+", text: after[j] as string });
			j += 1;
		}
	}
	for (; i < n; i += 1) lines.push({ op: "-", text: before[i] as string });
	for (; j < m; j += 1) lines.push({ op: "+", text: after[j] as string });
	return lines;
}
