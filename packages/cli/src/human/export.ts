import type { BundleExport, BundleRecordKind } from "@shipfr/contracts";
import { columns, count, type HumanContext, labelled, shortRevision, tilde } from "./format.ts";

// Human output of `export bundle` (SHIP-315.1): what the bundle holds, where it went, and what it can't hold.

const NOUN: Readonly<Record<BundleRecordKind, [string, string]>> = {
	issue: ["issue", "issues"],
	milestone: ["milestone", "milestones"],
	document: ["document", "documents"],
	person: ["person", "people"],
	comment: ["comment", "comments"],
	attachment: ["attachment", "attachments"],
};

/**
 * `export bundle`: the summary, for standard output when the bundle went to a file (`output` its path), or for
 * standard error when the bundle itself is standard output (`output` null).
 */
export function bundleExport(
	result: Omit<BundleExport, "bundle">,
	output: string | null,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const held = result.counts.filter((c) => c.records > 0);
	const records =
		held.length === 0
			? "no records"
			: held.map((c) => count(c.records, NOUN[c.kind][0], NOUN[c.kind][1])).join(", ");
	const project = [result.project.key, result.project.name].filter((v) => v !== null).join("  ");
	const where = output === null ? "standard output" : tilde(output, ctx.home);
	const lines = [
		style.bold(`Exported ${project} to ${where}: ${records}.`),
		"",
		...labelled(
			[
				[
					"Bundle",
					`${output === null ? "(standard output)" : where}  ${count(result.lines, "line")}  ${count(result.bytes, "byte")}  ${shortRevision(result.revision)}`,
				],
			],
			style,
		),
	];
	if (result.not_held.length > 0) {
		lines.push("", "Not held in the bundle");
		const rows = columns(
			result.not_held.map((n) => [
				`  ${n.item}`,
				count(n.records, "record"),
				n.examples.join(", ") + (n.records > n.examples.length ? ", ..." : ""),
			]),
		);
		result.not_held.forEach((n, i) => {
			lines.push(rows[i] ?? "", `    ${style.dim(n.message)}`);
		});
	}
	lines.push("");
	lines.push(
		style.ok(
			output === null
				? "Nothing in the project was written. Check the saved bundle with shipfr import check <file>."
				: `Nothing in the project was written. Check it: shipfr import check ${tilde(output, ctx.home)}`,
		),
	);
	return `${lines.join("\n")}\n`;
}
