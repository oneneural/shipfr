import type { ProjectPrune, PruneFile } from "@shipfr/contracts";
import { columns, type HumanContext, projectLine } from "./format.ts";

// Human output of `shipfr prune` (ADR 0033): one line per file with its ID, issue, age, why the rules name it, its
// digest, and what happened to it.

const RESULT: Readonly<Record<PruneFile["result"], string>> = {
	listed: "would go",
	removed: "removed",
	changed: "changed since the list: kept",
	gone: "already gone",
	kept: "no longer named: kept",
	blocked: "an earlier removal stopped: kept",
};

const REASON: Readonly<Record<PruneFile["reason"], string>> = {
	done: "issue done",
	canceled: "issue canceled",
	stale: "stale",
};

/** `prune --dry-run` and `prune`: each file, then what the run did. */
export function prune(result: ProjectPrune, ctx: HumanContext): string {
	const { style } = ctx;
	const ages = [
		result.evidence_days === null ? null : `evidence older than ${result.evidence_days} days`,
		result.executions_days === null
			? null
			: `executions ended more than ${result.executions_days} days ago`,
	].filter((part): part is string => part !== null);
	const scope = `Pruning ${ages.join(" and ")} on done or canceled issues${result.evidence_days === null ? "" : ", and stale evidence"}.`;
	if (result.files.length === 0) {
		return `${[style.bold(projectLine(result.project, ctx)), "", scope, "Nothing to prune."].join("\n")}\n`;
	}
	const rows = result.files.map((file) => [
		file.id,
		file.issue.id ?? "",
		file.at === "" ? "" : `${file.age_days}d`,
		file.at === "" ? "" : REASON[file.reason],
		file.sha256.slice(0, "sha256:".length + 12),
		file.result === "removed"
			? style.ok(RESULT.removed)
			: file.result === "listed" || file.result === "gone"
				? RESULT[file.result]
				: style.warning(RESULT[file.result]),
	]);
	const summary = result.dry_run
		? `${result.files.length === 1 ? "1 file" : `${result.files.length} files`} would go. Nothing was removed: run it without --dry-run to remove ${result.files.length === 1 ? "it" : "them"}.`
		: `Removed ${result.removed} of ${result.files.length}${result.skipped > 0 ? `; ${result.skipped} kept (run shipfr prune --dry-run to see them as they are now)` : ""}. A Git commit made before keeps what was removed.`;
	return `${[
		style.bold(projectLine(result.project, ctx)),
		"",
		scope,
		"",
		...columns([["FILE", "ISSUE", "AGE", "WHY", "SHA-256", "RESULT"], ...rows]),
		"",
		summary,
	].join("\n")}\n`;
}
