import type { IssueRank, MilestoneRank, RankedIssue, RankedMilestone } from "@shipfr/contracts";
import {
	fileName,
	type HumanContext,
	labelled,
	projectLine,
	shortRevision,
	shown,
} from "./format.ts";

// Human output of `issue rank` and `milestone rank` (ADR 0018): where the record is in the project's order now.

type Ranked = IssueRank | MilestoneRank;
type Beside = RankedIssue | RankedMilestone;

/** `issue rank`: the issue's place between its neighbours, its rank, and any issues a rebalance re-ranked. */
export function issueRank(result: IssueRank, ctx: HumanContext): string {
	return ranked(result, "issue", result.issue, ctx);
}

/** `milestone rank`: as `issue rank`, for a milestone. */
export function milestoneRank(result: MilestoneRank, ctx: HumanContext): string {
	return ranked(result, "milestone", result.milestone, ctx);
}

function ranked(
	result: Ranked,
	noun: "issue" | "milestone",
	record: Pick<IssueRank["issue"], "id" | "uid" | "title" | "file">,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const name = shown(record.id, record.uid ?? fileName(record.file));
	const header = style.bold(projectLine(result.project, ctx));
	const place = placeText(result, noun);
	if (result.change === "unchanged") {
		return `${header}

${name} is already ${result.to === "none" ? "out of the manual order" : "there"}; nothing written.
${labelled(
	[
		["Place", place],
		["Revision", shortRevision(result.revision)],
	],
	style,
).join("\n")}
`;
	}
	const fields: [string, string][] = [
		["Place", style.ok(place)],
		["Rank", `${rankText(result.previous_rank)} -> ${style.ok(rankText(result.rank))}`],
		...(result.rebalanced.length === 0
			? []
			: ([
					[
						"Rebalanced",
						`${result.rebalanced.length} other ${result.rebalanced.length === 1 ? noun : `${noun}s`} re-ranked to make room: ${result.rebalanced.map(nameOf).join(", ")}`,
					],
				] as [string, string][])),
		[
			"Revision",
			`${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
		],
		["File", record.file],
	];
	return `${header}

${style.bold(`${name}  ${shown(record.title, "(no title)")}`)}
${labelled(fields, style).join("\n")}
`;
}

function placeText({ position, previous, next, rank }: Ranked, noun: string): string {
	const where =
		previous === null && next === null
			? `the only ${noun}`
			: previous === null
				? `at the top, before ${nameOf(next as Beside)}`
				: next === null
					? `at the bottom, after ${nameOf(previous)}`
					: `after ${nameOf(previous)}, before ${nameOf(next)}`;
	return `${position}, ${where}${rank === null ? " (at its number)" : ""}`;
}

function rankText(rank: string | null): string {
	return rank === null ? "none" : rank;
}

function nameOf(record: Beside): string {
	return record.id ?? record.uid ?? "(no ID)";
}
