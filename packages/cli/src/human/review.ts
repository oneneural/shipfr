import type {
	IssueReviews,
	MissingReview,
	PlanDiff,
	PlanState,
	ReviewAdd,
	ReviewList,
	ReviewView,
	WorkflowState,
} from "@shipfr/contracts";
import {
	diagnosticLines,
	type HumanContext,
	indent,
	labelled,
	projectLine,
	shortRevision,
	statusLabel,
} from "./format.ts";
import { plain } from "./plain.ts";

// Human output of plan reviews (ADR 0026).

const STATE_TEXT: Readonly<Record<PlanState, string>> = {
	no_plan: "No plan",
	unreviewed: "Unreviewed",
	approved: "Approved",
	changes_requested: "Changes requested",
	stale: "Stale: the plan changed since it was reviewed",
};

/** The plan's state as `issue show` and `issue plan` print it, coloured for what it means. */
function planStateText(state: PlanState, ctx: HumanContext): string {
	const text = STATE_TEXT[state];
	if (state === "approved") return ctx.style.ok(text);
	if (state === "changes_requested" || state === "stale") return ctx.style.warning(text);
	return text;
}

/** The plan's state, and beside it the decision given here whose file is gone, when the state rests on it. */
export function reviewStateText(reviews: IssueReviews, ctx: HumanContext): string {
	const lost = reviews.missing?.find((one) => one.decision !== "reopened");
	return `${planStateText(reviews.state, ctx)}${lost === undefined ? "" : ctx.style.warning(` (${lost.id}: ${FILE_TEXT[lost.problem]})`)}`;
}

const FILE_TEXT: Readonly<Record<MissingReview["problem"], string>> = {
	missing: "its file is missing here",
	altered: "its file has been altered",
	no_key: "no key here to check its file",
};

/** A decision given here whose file is missing or altered, on a line as a review's: ID, decision, who and when. */
function missingLine(one: MissingReview, ctx: HumanContext): string {
	const { style } = ctx;
	return `${style.bold(one.id)}  ${decisionText(one)}  ${style.warning(FILE_TEXT[one.problem])}  ${one.actor}  ${style.dim(one.created_at)}`;
}

/** What a person hears before deciding again: each decision given here whose file is missing or altered. */
export function missingText(reviews: IssueReviews): string {
	return (reviews.missing ?? []).map((one) => `${one.message}\n`).join("");
}

/** `issue approve` and `issue request-changes`: the review written, the plan's state now, and where it is. */
export function reviewAdd({ project, issue, review, state }: ReviewAdd, ctx: HumanContext): string {
	const { style } = ctx;
	const verb = review.decision === "approved" ? "Approved" : "Requested changes to";
	const lines = [
		`${style.bold(`${verb} the plan of ${issue.id ?? issue.uid}`)}  ${review.id}`,
		...labelled(
			[
				["Plan", review.plan_revision ?? "none"],
				...(review.reason === null ? [] : ([["Reason", review.reason]] as const)),
				["State", planStateText(state, ctx)],
				["By", `${review.actor ?? "unknown"} (${review.via ?? "?"})`],
				[
					"File",
					`${review.file}${review.revision === null ? "" : `  ${shortRevision(review.revision)}`}`,
				],
				["Project", projectLine(project, ctx)],
			],
			style,
		),
	];
	return `${lines.join("\n")}\n`;
}

/** `issue reviews`: the plan's state, then each review, oldest first. */
export function reviewList(list: ReviewList, ctx: HumanContext): string {
	const { style } = ctx;
	const name = list.issue.id ?? list.issue.uid ?? "?";
	const lines = [
		`${style.bold(name)}  ${reviewStateText(list, ctx)}${list.plan === null ? "" : `  ${style.dim(shortRevision(list.plan.revision))}`}`,
	];
	const missing = list.missing ?? [];
	if (list.reviews.length === 0 && missing.length === 0) lines.push("", "No reviews yet.");
	for (const review of list.reviews) lines.push("", ...reviewLines(review, ctx));
	for (const one of missing) lines.push("", missingLine(one, ctx));
	return `${lines.join("\n")}\n`;
}

/**
 * `issue plan`: the plan's revision and state, then its text; with `--diff`, what changed since the last verified
 * approval instead of the text.
 */
export function planShow(list: ReviewList, diff: boolean, ctx: HumanContext): string {
	const { style } = ctx;
	const name = list.issue.id ?? list.issue.uid ?? "?";
	if (list.plan === null || list.plan_text === null) {
		const lines = [`${style.bold(name)} has no plan.`];
		if (diff && list.diff !== null) lines.push("", ...diffLines(list.diff, ctx));
		return `${lines.join("\n")}\n`;
	}
	const lines = [
		style.bold(`Plan of ${name}`),
		...labelled(
			[
				["Revision", list.plan.revision],
				["State", reviewStateText(list, ctx)],
				["Section", `## ${list.plan.section}, line ${list.plan.line}`],
			],
			style,
		),
		"",
	];
	if (!diff) lines.push(indent(list.plan_text));
	else if (list.diff === null) lines.push(style.dim("No approved revision to compare with."));
	else lines.push(...diffLines(list.diff, ctx));
	return `${lines.join("\n")}\n`;
}

/** What changed since the last approval, on its own: `issue approve` shows it under the plan. */
export function planDiffText(diff: PlanDiff, ctx: HumanContext): string {
	return `${diffLines(diff, ctx).join("\n")}\n`;
}

/** The difference since the last approval, as `diff -u` shows lines: ` `, `-` and `+`. */
function diffLines(diff: PlanDiff, ctx: HumanContext): string[] {
	const { style } = ctx;
	const unchanged = diff.lines.every((line) => line.op === " ");
	return [
		style.dim(
			`Since ${diff.review} approved ${shortRevision(diff.from_revision)}${diff.to_revision === null ? "" : `, now ${shortRevision(diff.to_revision)}`}:`,
		),
		...(unchanged
			? [style.dim("No change.")]
			: diff.lines.map((line) =>
					line.op === "+"
						? style.ok(`+ ${line.text}`)
						: line.op === "-"
							? style.error(`- ${line.text}`)
							: `  ${line.text}`,
				)),
	];
}

/** The Plan part of `issue show`: the plan's state and each review, one line each. */
export function issueReviewLines(
	reviews: IssueReviews,
	issueRef: string,
	ctx: HumanContext,
	states: readonly WorkflowState[] = [],
): string[] {
	const { style } = ctx;
	const missing = reviews.missing ?? [];
	if (reviews.reviews.length === 0 && missing.length === 0) return [];
	const lines = [style.bold(`Reviews  ${reviews.reviews.length}`)];
	for (const review of reviews.reviews) {
		lines.push(reviewLine(review, ctx, states));
		// An override says why and what it skipped, and a reopen why, on the issue itself (ADR 0026).
		if (review.decision === "override" || review.decision === "reopened") {
			lines.push(...overrideLines(review));
		}
	}
	for (const one of missing) lines.push(missingLine(one, ctx));
	lines.push(style.dim(`The plan and its reviews: shipfr issue reviews ${issueRef}`));
	return lines;
}

/** An override's reason and the reasons it skipped, indented under its line. */
function overrideLines(review: ReviewView): string[] {
	return [
		...(review.reason === null ? [] : [indent(`Reason   ${review.reason}`)]),
		...(review.refused ?? []).map((reason, i) =>
			indent(`${i === 0 ? "Skipped" : "       "}  ${plain(reason.message)}`),
		),
	];
}

/** One review on a line: its ID, decision (an override's or reopen's move with it), standing, who and when. */
function reviewLine(
	review: ReviewView,
	ctx: HumanContext,
	states: readonly WorkflowState[] = [],
): string {
	const { style } = ctx;
	const move = review.move === null ? "" : ` ${moveText(review.move, states)}`;
	return `${style.bold(review.id)}  ${decisionText(review)}${move}  ${standingText(review, ctx)}  ${review.actor ?? "unknown"}${review.via === null ? "" : ` (${review.via})`}  ${style.dim(review.created_at ?? "")}`;
}

/** One review in full: its line, its plan revision and reason, its problems, then the plan text it reviewed. */
function reviewLines(review: ReviewView, ctx: HumanContext): string[] {
	const { style } = ctx;
	const lines = [reviewLine(review, ctx)];
	if (review.plan_revision !== null) lines.push(indent(`Plan    ${review.plan_revision}`));
	if (review.move !== null) lines.push(indent(`Move    ${moveText(review.move)}`));
	if (review.reason !== null) lines.push(indent(`Reason  ${review.reason}`));
	for (const [i, reason] of (review.refused ?? []).entries()) {
		lines.push(indent(`${i === 0 ? "Skipped" : "       "} ${plain(reason.message)}`));
	}
	if (review.diagnostics.length > 0) lines.push(diagnosticLines(review.diagnostics, ctx));
	if (review.body !== null && review.body !== "") lines.push(style.dim(indent(review.body)));
	return lines;
}

/** A review's move by the statuses' labels: the project's when given, else the presets', else the slugs. */
function moveText(
	move: NonNullable<ReviewView["move"]>,
	states: readonly WorkflowState[] = [],
): string {
	return `${statusLabel(move.from, states)} to ${statusLabel(move.to, states)}`;
}

function decisionText(review: Pick<ReviewView, "decision">): string {
	switch (review.decision) {
		case "approved":
			return "approved";
		case "changes_requested":
			return "changes requested";
		case "override":
			return "override";
		case "reopened":
			return "reopened";
		default:
			return "?";
	}
}

/** Verified, stale, or unverified with why: a review that isn't verified never counts. */
function standingText(
	review: Pick<ReviewView, "standing" | "unverified">,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	switch (review.standing) {
		case "verified":
			return style.ok("verified");
		case "stale":
			return style.warning("stale");
		case "invalid":
			return style.error("invalid");
		default:
			return style.warning(`unverified (${UNVERIFIED_TEXT[review.unverified ?? "no_seal"]})`);
	}
}

const UNVERIFIED_TEXT = {
	no_seal: "no seal: not written by ShipFR",
	bad_seal: "the seal doesn't match: edited or forged",
	no_key: "no key here to check it",
} as const;
