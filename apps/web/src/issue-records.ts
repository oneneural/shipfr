import type {
	CriterionEvidence,
	IssueEvidence,
	IssueGitLinks,
	IssueReviews,
	RequestView,
} from "@shipfr/contracts";
import { linkTarget } from "./git-links.ts";
import { fenceAfter } from "./issue-sections.ts";

/**
 * What each of an issue's records says on its folded line (SHIP-433.2): a few words, and apart from them whatever needs
 * the person, so folding never hides a warning.
 */
export interface RecordLine {
	readonly text: string;
	/** What is wrong or waits; empty when nothing is. */
	readonly warnings: readonly string[];
}

/** An issue's records, in the order the page lists them. */
export type RecordName = "plan" | "notes" | "summary" | "questions" | "git" | "evidence";

const plural = (count: number, one: string, many = `${one}s`): string =>
	`${count} ${count === 1 ? one : many}`;

const line = (parts: readonly (string | null)[], warnings: readonly (string | null)[] = []) => ({
	text: parts.filter((part): part is string => part !== null && part !== "").join(", "),
	warnings: warnings.filter((warning): warning is string => warning !== null),
});

/** The lines outside fenced code. */
function outsideFences(lines: readonly string[]): string[] {
	let fence: string | null = null;
	return lines.filter((each) => {
		const inside = fence !== null;
		fence = fenceAfter(fence, each);
		return !inside && fence === null;
	});
}

/** How many steps a plan has: its top-level numbered items, else its top-level bullets. */
export function countSteps(lines: readonly string[]): number {
	const own = outsideFences(lines);
	const numbered = own.filter((each) => /^\d{1,9}[.)] /.test(each)).length;
	return numbered > 0 ? numbered : own.filter((each) => /^[-*+] /.test(each)).length;
}

/** The first line with words, without the marks around them or the stop at its end: what a text says it is about. */
function firstWords(lines: readonly string[]): string {
	const first = outsideFences(lines).find((each) => /[\p{L}\p{N}]/u.test(each)) ?? "";
	return first
		.replace(/^\s*(?:#{1,6}|>|[-*+]|\d{1,9}[.)])\s+/, "")
		.replace(/^\[[ xX]\]\s+/, "")
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/(\*\*|__|`|~~)/g, "")
		.replace(/[\s.,:;。]+$/, "")
		.trim();
}

const PLAN_STATE_WORDS = {
	no_plan: "no plan",
	unreviewed: "unreviewed",
	approved: "approved",
	changes_requested: null,
	stale: null,
} as const;

/** The plan's line: its steps and where its review stands. */
export function planLine(
	lines: readonly string[],
	reviews: IssueReviews | null,
	unreadable: string | undefined,
): RecordLine {
	const steps = countSteps(lines);
	const state = unreadable === undefined ? (reviews?.state ?? null) : null;
	// A decision given here whose file was altered is counted once, as that.
	const uncounted = (reviews?.reviews ?? []).filter(
		(review) =>
			(review.standing === "invalid" || review.standing === "unverified") &&
			!reviews?.missing?.some((one) => one.id === review.id),
	).length;
	const lost = reviews?.missing?.length ?? 0;
	const approvedBefore = (reviews?.reviews ?? []).some(
		(review) => review.decision === "approved" && review.standing === "stale",
	);
	const stands = state === null ? null : PLAN_STATE_WORDS[state];
	const words = steps > 0 || state === "no_plan" ? "" : firstWords(lines);
	return line(
		// The plan's own words may hold commas, so its state is parted from them another way.
		words !== "" && stands !== null
			? [`${words} · ${stands}`]
			: [steps > 0 ? plural(steps, "step") : words, stands],
		[
			state === "stale"
				? approvedBefore
					? "changed since it was approved"
					: "changed since its review"
				: null,
			state === "changes_requested" ? "changes requested" : null,
			lost > 0 ? `${plural(lost, "review")} missing or altered` : null,
			uncounted > 0 ? `${plural(uncounted, "review")} not counted` : null,
			unreadable === undefined ? null : "its reviews can't be read",
		],
	);
}

/** Whether the plan waits for a person's review: also when the file of the decision it rests on is missing or altered. */
export function planWaits(reviews: IssueReviews | null): boolean {
	return (
		reviews?.state === "unreviewed" ||
		reviews?.state === "stale" ||
		(reviews?.missing ?? []).some((one) => one.decision !== "reopened")
	);
}

/** An entry `shipfr issue note` appends: `2026-12-24 agent-1: text`. */
const ENTRY = /^(\d{4}-\d{2}-\d{2}) [^:]{1,200}:/;

/** The notes' or the summary's line: how many dated entries and the latest day, else its first words. */
export function textLine(lines: readonly string[], one: string, many: string): RecordLine {
	const days = outsideFences(lines).flatMap((each) => ENTRY.exec(each)?.[1] ?? []);
	if (days.length === 0) return line([firstWords(lines)]);
	return line([plural(days.length, one, many), [...days].sort().at(-1) ?? null]);
}

/** The line of the questions answered or withdrawn; the pending ones are under the title. */
export function questionsLine(
	resolved: readonly RequestView[],
	unreadable: string | undefined,
): RecordLine {
	const answered = resolved.filter((request) => request.state === "answered").length;
	const withdrawn = resolved.length - answered;
	const changed = resolved.filter((request) => request.resolution?.request_changed === true).length;
	return line(
		[answered > 0 ? `${answered} answered` : null, withdrawn > 0 ? `${withdrawn} withdrawn` : null],
		[
			changed > 0 ? `${changed} changed since` : null,
			unreadable === undefined ? null : "can't be read",
		],
	);
}

/** Names more links than this and the line says how many more there are. */
const LINKS_NAMED = 3;

/** The Git links' line: what each names and, for a pull request, its state as told. */
export function gitLine(links: IssueGitLinks): RecordLine {
	const named = links.current.map((link) => {
		if (link.kind === "branch") return "branch";
		if (link.kind !== "pull_request") return linkTarget(link);
		return link.state === null
			? linkTarget(link)
			: `${linkTarget(link)} ${link.state}${link.state === "merged" ? " (told)" : ""}`;
	});
	const branches = named.filter((name) => name === "branch").length;
	const once = [
		...(branches === 0 ? [] : [branches === 1 ? "branch" : `${branches} branches`]),
		...named.filter((name) => name !== "branch"),
	];
	const more = once.length - LINKS_NAMED;
	const text = [
		...once.slice(0, LINKS_NAMED),
		more > 0 ? `${more} more` : null,
		once.length === 0 && links.derived.length > 0
			? `${links.derived.length} from executions`
			: null,
		once.length === 0 && links.derived.length === 0 && links.invalid.length === 0
			? "none current"
			: null,
	];
	const said = line(text, [
		links.invalid.length > 0 ? `${links.invalid.length} with errors` : null,
	]);
	return { ...said, text: said.text.charAt(0).toUpperCase() + said.text.slice(1) };
}

/** What stands for one criterion, as its row's mark says it. */
export type EvidenceMark = "passed" | "failed" | "unknown" | "stale" | "none";

export function evidenceMark(criterion: CriterionEvidence | undefined): EvidenceMark {
	if (criterion === undefined) return "none";
	if (criterion.current !== null) return criterion.current.outcome ?? "unknown";
	return criterion.stale.length > 0 ? "stale" : "none";
}

export const MARK_LABEL: Readonly<Record<EvidenceMark, string>> = {
	passed: "Passed",
	failed: "Failed",
	unknown: "Unknown",
	stale: "Stale evidence",
	none: "No evidence",
};

/** The evidence's line: how many records, who they come from, and what fails or no longer stands. */
export function evidenceLine(
	evidence: IssueEvidence | null,
	unreadable: string | undefined,
): RecordLine {
	const records = evidence?.records ?? [];
	const live = (evidence?.criteria ?? []).filter(
		(criterion) => !criterion.removed && criterion.text !== null,
	);
	const count = (mark: EvidenceMark): number =>
		live.filter((criterion) => evidenceMark(criterion) === mark).length;
	const observed = records.filter((record) => record.provenance === "observed").length;
	const invalid = records.filter((record) => !record.valid).length;
	const elsewhere = live.filter(
		(criterion) => criterion.current?.commit_check !== undefined,
	).length;
	return line(
		unreadable !== undefined && records.length === 0
			? []
			: records.length === 0
				? ["none yet"]
				: [
						plural(records.length, "record"),
						observed === 0
							? "all self-reported"
							: observed === records.length
								? "all observed"
								: `${observed} observed`,
						live.length === 0 ? null : `${count("passed")} of ${live.length} passed`,
					],
		[
			count("failed") > 0 ? `${count("failed")} failed` : null,
			count("stale") > 0 ? `${count("stale")} stale` : null,
			elsewhere > 0 ? `${elsewhere} made at another commit` : null,
			invalid > 0 ? `${invalid} not counted` : null,
			unreadable === undefined ? null : "can't be read",
		],
	);
}
