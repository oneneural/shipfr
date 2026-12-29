import type {
	CriterionEvidence,
	EvidenceAdd,
	EvidenceCommitCheck,
	EvidenceList,
	EvidenceStaleReason,
	EvidenceSummary,
	EvidenceView,
	IssueEvidence,
} from "@shipfr/contracts";
import {
	diagnosticLines,
	type HumanContext,
	indent,
	labelled,
	projectLine,
	shortRevision,
} from "./format.ts";

// Human output of evidence on acceptance criteria (ADR 0026).

const REASON_TEXT: Readonly<Record<EvidenceStaleReason, string>> = {
	plan_changed: "the plan changed",
	criterion_changed: "the criterion changed",
	reopened: "the issue was reopened",
};

/** Why a record is stale, in words: "the plan changed, the criterion changed". */
function staleReasonsText(reasons: readonly EvidenceStaleReason[]): string {
	return reasons.map((reason) => REASON_TEXT[reason]).join(", ");
}

/** What a record showed and who produced it: "passed, observed", coloured for the outcome. */
function outcomeText(
	record: Pick<EvidenceSummary, "outcome" | "provenance">,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const outcome =
		record.outcome === "passed"
			? style.ok("passed")
			: record.outcome === "failed"
				? style.error("failed")
				: "?";
	const provenance =
		record.provenance === "observed"
			? "observed"
			: record.provenance === "self_reported"
				? "self-reported"
				: "?";
	return `${outcome}, ${provenance}`;
}

/** `issue evidence <ref> --ac ...`: the record written, the criteria it covers as they stand now, and where it is. */
export function evidenceAdd(
	{ project, issue, evidence, criteria }: EvidenceAdd,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const lines = [
		`${style.bold(`Recorded evidence on ${issue.id ?? issue.uid}`)}  ${evidence.id}`,
		...labelled(
			[
				["Outcome", outcomeText(evidence, ctx)],
				["Criteria", evidence.criteria.map((criterion) => criterion.id).join(", ")],
				["Source", evidence.source ?? "?"],
				...(evidence.artifact === null ? [] : ([["Artifact", evidence.artifact]] as const)),
				...(evidence.commit === null
					? []
					: ([["Commit", commitText(evidence.commit, evidence.commit_check)]] as const)),
				...(evidence.execution === null ? [] : ([["Execution", evidence.execution]] as const)),
				["Plan", evidence.plan_revision === null ? "none" : shortRevision(evidence.plan_revision)],
				["By", byText(evidence)],
				[
					"File",
					`${evidence.file}${evidence.revision === null ? "" : `  ${shortRevision(evidence.revision)}`}`,
				],
				["Project", projectLine(project, ctx)],
			],
			style,
		),
	];
	if (evidence.provenance === "self_reported") {
		lines.push(
			style.dim(
				"Self-reported: you work on this issue, or did last. A gate that asks for observed evidence needs someone else's.",
			),
		);
	}
	if (criteria.length > 0) lines.push("", ...criteria.flatMap((one) => criterionLines(one, ctx)));
	return `${lines.join("\n")}\n`;
}

/** `issue evidence <ref>`: each criterion's evidence, then every record, oldest first. */
export function evidenceList(list: EvidenceList, ctx: HumanContext): string {
	const { style } = ctx;
	const name = list.issue.id ?? list.issue.uid ?? "?";
	const standing = list.criteria.filter(
		(one) => !one.removed && one.text !== null && one.current?.outcome === "passed",
	).length;
	const counted = list.criteria.filter((one) => !one.removed && one.text !== null).length;
	const lines = [
		`${style.bold(`Evidence of ${name}`)}  ${counted === 0 ? "no acceptance criteria" : `${standing} of ${counted} criteria have current evidence that passed`}`,
	];
	if (list.plan !== null) lines.push(style.dim(`Plan ${shortRevision(list.plan.revision)}`));
	for (const criterion of list.criteria) lines.push("", ...criterionLines(criterion, ctx));
	if (list.records.length === 0) lines.push("", "No evidence yet.");
	else {
		lines.push("", style.bold(`Records  ${list.records.length}`));
		for (const record of list.records) lines.push(...recordLines(record, ctx));
	}
	lines.push(
		"",
		style.dim("A checked box is self-reported; evidence says who or what produced it."),
	);
	return `${lines.join("\n")}\n`;
}

/** One criterion: its line, then its current evidence, the stale records with why, and the older ones. */
function criterionLines(criterion: CriterionEvidence, ctx: HumanContext): string[] {
	const { style } = ctx;
	const box = criterion.text === null ? "   " : criterion.checked ? "[x]" : "[ ]";
	const text =
		criterion.text === null
			? style.dim("(gone from the issue)")
			: criterion.removed
				? style.dim(`~~${criterion.text}~~`)
				: criterion.text;
	const lines = [`${box} ${style.bold(criterion.id)}  ${text}`];
	const { current } = criterion;
	lines.push(
		indent(
			current === null
				? style.dim("No current evidence")
				: `${outcomeText(current, ctx)}  ${current.id}  ${current.actor ?? "unknown"}${current.source === null ? "" : `: ${current.source}`}`,
		),
	);
	if (current?.commit_check !== undefined) lines.push(indent(style.dim(current.commit_check.text)));
	for (const stale of criterion.stale) {
		lines.push(
			indent(
				`${style.warning("stale")}  ${stale.id}  ${outcomeText(stale, ctx)}: ${staleReasonsText(stale.reasons)}`,
			),
		);
	}
	for (const older of criterion.history) {
		lines.push(indent(style.dim(`earlier  ${older.id}  ${older.outcome ?? "?"}`)));
	}
	return lines;
}

/** One record: its line, its criteria, its problems, then its body. */
function recordLines(record: EvidenceView, ctx: HumanContext): string[] {
	const { style } = ctx;
	const lines = [
		`${style.bold(record.id)}  ${record.valid ? outcomeText(record, ctx) : style.error("invalid")}  ${byText(record)}  ${style.dim(record.created_at ?? "")}`,
	];
	if (record.criteria.length > 0) {
		const covered = record.criteria
			.map((one) =>
				one.stale.length === 0 ? one.id : `${one.id} (stale: ${staleReasonsText(one.stale)})`,
			)
			.join(", ");
		lines.push(indent(`Criteria  ${covered}`));
	}
	if (record.source !== null) lines.push(indent(`Source    ${record.source}`));
	if (record.artifact !== null) lines.push(indent(`Artifact  ${record.artifact}`));
	if (record.commit !== null) {
		lines.push(indent(`Commit    ${commitText(record.commit, record.commit_check)}`));
	}
	if (record.diagnostics.length > 0) lines.push(diagnosticLines(record.diagnostics, ctx));
	if (record.body !== null && record.body.trim() !== "") {
		lines.push(style.dim(indent(record.body.replace(/\n$/, ""))));
	}
	return lines;
}

/**
 * A record's commit, and beside it the issue's newest linked head or merge commit when that differs (ADR 0028):
 * "4f1e2ab9c0d1 (made at 4f1e2ab; branch atl-44 was linked at 9d81b07)". Informational: it never makes the record stale.
 */
function commitText(commit: string, check: EvidenceCommitCheck | null): string {
	return check === null || check.same ? commit : `${commit} (${check.text})`;
}

/** Who recorded it, with the agent profile and surface: "dana (agent-1, mcp claude-code)". */
function byText(record: Pick<EvidenceView, "actor" | "agent" | "via">): string {
	const how = [record.agent, record.via].filter((part): part is string => part !== null);
	return `${record.actor ?? "unknown"}${how.length === 0 ? "" : ` (${how.join(", ")})`}`;
}

/** The Evidence part of `issue show`: each criterion's current evidence on a line, when the issue has any. */
export function issueEvidenceLines(
	evidence: IssueEvidence,
	issueRef: string,
	ctx: HumanContext,
): string[] {
	const { style } = ctx;
	if (evidence.records.length === 0) return [];
	const lines = [style.bold(`Evidence  ${evidence.records.length}`)];
	for (const criterion of evidence.criteria) {
		const { current } = criterion;
		const stale = criterion.stale[0];
		const what =
			current !== null
				? `${outcomeText(current, ctx)}  ${current.id}  ${current.actor ?? "unknown"}${current.commit_check === undefined ? "" : `  ${style.dim(current.commit_check.text)}`}`
				: stale !== undefined
					? `${style.warning("stale")}  ${stale.id}: ${staleReasonsText(stale.reasons)}`
					: style.dim("none");
		lines.push(`${criterion.id}  ${what}`);
	}
	lines.push(style.dim(`Every record: shipfr issue evidence ${issueRef}`));
	return lines;
}
