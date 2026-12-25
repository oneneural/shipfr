import type { BulkChange, BulkItem, IssueBulkEdit } from "@shipfr/contracts";
import { fileName, type HumanContext, projectLine, shown } from "./format.ts";
import { plain } from "./plain.ts";

// Human output of `issue bulk` (ADR 0031): the change, each issue's result under its project, and the counts.

/** The change in words: `priority high, add labels web`. */
function changeText(change: BulkChange): string {
	const parts: string[] = [];
	const value = (v: string | null | undefined): string =>
		v === null || v === undefined ? "none" : v;
	if (change.status !== undefined) parts.push(`status ${change.status}`);
	for (const field of [
		"priority",
		"assignee",
		"delegate",
		"type",
		"milestone",
		"epic",
		"cycle",
		"release",
	] as const) {
		if (change[field] !== undefined) parts.push(`${field} ${value(change[field])}`);
	}
	if (change.labels !== undefined) {
		parts.push(
			`labels ${change.labels === null || change.labels.length === 0 ? "none" : change.labels.join(", ")}`,
		);
	}
	if (change.add_labels !== undefined) parts.push(`add labels ${change.add_labels.join(", ")}`);
	if (change.remove_labels !== undefined)
		parts.push(`remove labels ${change.remove_labels.join(", ")}`);
	return parts.join("; ");
}

/** `issue bulk`: a line per issue, grouped by project, then a line per project and the totals. */
export function issueBulk(result: IssueBulkEdit, ctx: HumanContext): string {
	const { style } = ctx;
	const dry = result.dry_run;
	const verb: Readonly<Record<BulkItem["result"], string>> = {
		changed: dry ? "would change" : "changed",
		unchanged: "already so",
		failed: "failed",
		not_reached: "not reached",
	};
	const lines = [
		style.bold(`${dry ? "Would change" : "Changed"}: ${changeText(result.change)}`),
		"",
	];
	for (const entry of result.projects) {
		const name = entry.project?.uid ?? null;
		lines.push(
			style.bold(
				entry.project === null
					? "Issues whose project couldn't be found"
					: projectLine(entry.project, ctx),
			),
		);
		for (const item of result.items) {
			if ((item.project?.uid ?? null) !== name) continue;
			const what =
				item.issue === null
					? item.ref
					: `${shown(item.issue.id, item.ref)}  ${shown(item.issue.title, fileName(item.issue.file))}`;
			const outcome =
				item.error === null
					? verb[item.result]
					: `${verb.failed}: ${item.error.code}: ${plain(item.error.message)}`;
			lines.push(
				item.result === "failed"
					? `  ${plain(what)}  ${style.bold(outcome)}`
					: `  ${what}  ${style.dim(outcome)}`,
			);
			// The item's own warnings, under its line, so a replayed or settled write is never mistaken for a fresh one.
			for (const warning of item.warnings) {
				lines.push(style.dim(`    warning: ${warning.code}: ${plain(warning.message)}`));
			}
		}
		const key =
			entry.project === null ? "unresolved" : shown(entry.project.key, entry.project.path);
		lines.push(style.dim(`  ${key}: ${countsText(entry, dry)}`), "");
	}
	if (result.items.length === 0) lines.push("No issues.", "");
	lines.push(`In all: ${countsText(result.counts, dry)}.`);
	return `${lines.join("\n")}\n`;
}

function countsText(
	counts: {
		readonly changed: number;
		readonly unchanged: number;
		readonly failed: number;
		readonly not_reached: number;
	},
	dry: boolean,
): string {
	const parts = [
		`${counts.changed} ${dry ? "would change" : "changed"}`,
		`${counts.unchanged} already so`,
		`${counts.failed} failed`,
	];
	if (counts.not_reached > 0) parts.push(`${counts.not_reached} not reached`);
	return parts.join(", ");
}
