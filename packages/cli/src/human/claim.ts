import type {
	ClaimsReset,
	IssueClaim,
	LiveClaimList,
	NextIssue,
	RemovedClaimState,
} from "@shipfr/contracts";
import { executionChangeLine } from "./execution.ts";
import {
	columns,
	count,
	type HumanContext,
	holderText,
	labelled,
	leaseEnd,
	priorityLabel,
	projectLine,
	shown,
} from "./format.ts";

// Human output of claims: claim, renew, release, revoke, the next issue and resetting a project's claims.

/** What `issue claim`, `renew`, `release` and `revoke` did; `asked` names the command for a call that did nothing. */
export function issueClaim(
	{ project, issue, change, claim, execution }: IssueClaim,
	asked: "claim" | "renew" | "release" | "revoke",
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const name = shown(issue.id, issue.uid);
	const said: Record<IssueClaim["change"], string> = {
		claimed: `Claimed ${name}`,
		renewed: `Renewed the claim on ${name}`,
		released: `Released ${name}`,
		revoked: `Revoked the claim on ${name}`,
		none: "",
	};
	const title = shown(issue.title, "(no title)");
	const headline =
		change === "none"
			? `${name}  ${title} is not claimed; nothing to ${asked}`
			: `${said[change]}  ${title}`;
	const fields: [string, string][] =
		claim === null
			? []
			: [
					["Claimed by", holderText(claim)],
					["Until", leaseEnd(claim.expires_at, ctx)],
					["Generation", String(claim.generation)],
				];
	if (execution !== undefined) fields.push(executionChangeLine(execution));
	return `${[
		style.bold(projectLine(project, ctx)),
		"",
		style.bold(headline),
		...labelled(fields, style),
	].join("\n")}\n`;
}

/** The next ready issue (ADR 0013): the one to start, and the claim taken on it with `--claim`. */
export function nextIssue(
	{ project, issue, claim, execution }: NextIssue,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	if (issue === null) {
		// A dispatched attempt whose issue can't be read now (ADR 0030): the attempt is the answer.
		const fields: [string, string][] = [];
		if (claim !== null) {
			fields.push(["Claimed by", holderText(claim)], ["Until", leaseEnd(claim.expires_at, ctx)]);
		}
		if (execution !== undefined) fields.push(executionChangeLine(execution));
		const named = execution?.execution.issue.id ?? execution?.execution.issue.uid ?? "its issue";
		return `${[
			style.bold(projectLine(project, ctx)),
			"",
			style.bold(
				`Already dispatched: ${execution?.execution.id ?? "an attempt"} on ${named}, whose file can't be read now`,
			),
			...labelled(fields, style),
			"",
			style.dim("See it with `shipfr execution show`; nothing was started."),
		].join("\n")}\n`;
	}
	const fields: [string, string][] = [
		["Status", issue.status_label],
		["Priority", issue.priority === null ? "-" : priorityLabel(issue.priority)],
		["Revision", issue.revision],
	];
	if (claim !== null) {
		fields.push(["Claimed by", holderText(claim)], ["Until", leaseEnd(claim.expires_at, ctx)]);
	}
	if (execution !== undefined) fields.push(executionChangeLine(execution));
	const headline =
		claim === null ? `Next: ${issue.id}  ${issue.title}` : `Claimed ${issue.id}  ${issue.title}`;
	const after =
		claim === null
			? `Claim it with \`shipfr issue next --claim\` (or \`shipfr issue claim ${issue.id}\`).`
			: `The status is unchanged: move it when you start, such as \`shipfr issue move ${issue.id} --to in_progress\`.`;
	return `${[
		style.bold(projectLine(project, ctx)),
		"",
		style.bold(headline),
		...labelled(fields, style),
		"",
		style.dim(after),
	].join("\n")}\n`;
}

/** What was taken out, and what is lost with it. */
function removedLine({ kind, uid, why, id, file, dispatch_key }: RemovedClaimState): string {
	if (kind === "epoch") return `the project's claim epoch: ${why}`;
	if (kind === "claim") {
		return `the claim of issue ${uid ?? ""}: ${why}; its next claim starts at generation 1`;
	}
	return `the attempt ${id ?? uid ?? ""} (${file ?? "no file"}): ${why}; whether it runs or how it ended is known from its file alone${
		dispatch_key === undefined
			? ""
			: `, and so is its dispatch key ${dispatch_key}: keep the file, or a start with that key starts a second attempt`
	}`;
}

export function claimsReset(
	{ project, epoch, ended, reset_at, removed = [] }: ClaimsReset,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const headline =
		ended === 0
			? "Reset the claims: none was live"
			: `Reset the claims: ${ended} live ${ended === 1 ? "claim" : "claims"} ended`;
	return `${[
		style.bold(projectLine(project, ctx)),
		"",
		style.bold(headline),
		...labelled(
			[
				["Epoch", String(epoch)],
				["At", reset_at],
			],
			style,
		),
		...(removed.length === 0
			? []
			: [
					style.bold("Taken out of the runtime store, which couldn't read it"),
					...removed.map((each) => `  ${removedLine(each)}`),
					"The issues, the attempts' files, the reviews and the controls stay as they are.",
				]),
		"Agents that held one claim it again before changing an issue's status.",
	].join("\n")}\n`;
}

/**
 * `claim list` (ADR 0031): how many agents are active, then one row per live claim, by project, holder and lease end.
 * A claim names its issue by UID, since no issue file is read.
 */
export function liveClaimList(
	{ projects, holders, total }: LiveClaimList,
	all: boolean,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	if (total === 0) {
		return all
			? "No agents active: no one holds a claim in any registered project.\n"
			: "No agents active: no one holds a claim in this project.\n";
	}
	const agents = holders.length === 1 ? "1 agent active" : `${holders.length} agents active`;
	const where = all ? `, in ${count(projects.length, "project")}` : "";
	const rows = projects.flatMap(({ project, claims }) =>
		claims.map(({ issue_uid, claim }) => [
			project.key ?? project.path,
			issue_uid,
			holderText(claim),
			leaseEnd(claim.expires_at, ctx),
		]),
	);
	return `${[
		style.bold(`${agents}, ${count(total, "claim")}${where}`),
		...columns([["PROJECT", "ISSUE", "HOLDER", "UNTIL"], ...rows]),
		"",
		"`shipfr issue show <uid> --project <key>` shows an issue.",
	].join("\n")}\n`;
}
