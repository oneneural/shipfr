import type { IssueRank, RankedIssue } from "@shipfr/contracts";
import {
	fileName,
	type HumanContext,
	labelled,
	projectLine,
	shortRevision,
	shown,
} from "./format.ts";

// Human output of `issue rank` (ADR 0018): where the issue is in the project's order now.

/** `issue rank`: the issue's place between its neighbours, its rank, and any issues a rebalance re-ranked. */
export function issueRank(result: IssueRank, ctx: HumanContext): string {
	const { style } = ctx;
	const { issue } = result;
	const name = shown(issue.id, issue.uid ?? fileName(issue.file));
	const header = style.bold(projectLine(result.project, ctx));
	const place = placeText(result);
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
						`${result.rebalanced.length} other ${result.rebalanced.length === 1 ? "issue" : "issues"} re-ranked to make room: ${result.rebalanced.map(nameOf).join(", ")}`,
					],
				] as [string, string][])),
		[
			"Revision",
			`${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
		],
		["File", issue.file],
	];
	return `${header}

${style.bold(`${name}  ${shown(issue.title, "(no title)")}`)}
${labelled(fields, style).join("\n")}
`;
}

function placeText({ position, previous, next, rank }: IssueRank): string {
	const where =
		previous === null && next === null
			? "the only issue"
			: previous === null
				? `at the top, before ${nameOf(next as RankedIssue)}`
				: next === null
					? `at the bottom, after ${nameOf(previous)}`
					: `after ${nameOf(previous)}, before ${nameOf(next)}`;
	return `${position}, ${where}${rank === null ? " (at its number)" : ""}`;
}

function rankText(rank: string | null): string {
	return rank === null ? "none" : rank;
}

function nameOf(issue: RankedIssue): string {
	return issue.id ?? issue.uid ?? "(no ID)";
}
