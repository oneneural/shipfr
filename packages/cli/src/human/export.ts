import type {
	ArchiveExport,
	BundleExport,
	BundleRecordKind,
	ExportFileRole,
	ExportSkipped,
	ExportSkipReason,
} from "@shipfr/contracts";
import { columns, count, type HumanContext, labelled, shortRevision, tilde } from "./format.ts";

// Human output of `export bundle` (SHIP-315.1) and `export archive` (SHIP-315.2): what each holds and where it went.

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

export const ROLE_NOUN: Readonly<Record<ExportFileRole, [string, string]>> = {
	descriptor: ["descriptor", "descriptors"],
	issue: ["issue", "issues"],
	milestone: ["milestone", "milestones"],
	workflow: ["workflow", "workflows"],
	comment: ["comment", "comments"],
	review: ["review", "reviews"],
	evidence: ["evidence record", "evidence records"],
	git_link: ["Git link", "Git links"],
	execution: ["execution", "executions"],
	import: ["import config", "import configs"],
	document: ["document", "documents"],
	image: ["image", "images"],
	other: ["other file", "other files"],
};

const SKIP_REASON: Readonly<Record<ExportSkipReason, string>> = {
	symlink: "a symbolic link, not followed",
	not_regular: "not a regular file",
	too_large: "larger than the size limit",
	unreadable: "can't be read",
	name_too_long: "its name is too long to restore",
};

/** Why a file was left out; one over a limit names it and its value (ADR 0033): `larger than asset_bytes (1,024 bytes)`. */
export function exportSkipText(file: ExportSkipped): string {
	if (file.reason !== "too_large" || file.limit === undefined || file.max === undefined) {
		return SKIP_REASON[file.reason];
	}
	return `larger than ${file.limit} (${file.max.toLocaleString("en-US")} bytes)`;
}

/** `export archive` (SHIP-315.2): what the archive holds, where it went, what was skipped and how to unpack it. */
export function archiveExport(result: ArchiveExport, ctx: HumanContext): string {
	const { style } = ctx;
	const held = result.counts.filter((c) => c.files > 0 && c.role !== "descriptor");
	const files = result.counts.reduce((sum, c) => sum + c.files, 0);
	const project = [result.project.key, result.project.name].filter((v) => v !== null).join("  ");
	const where = tilde(result.output, ctx.home);
	const name = result.output.slice(
		Math.max(result.output.lastIndexOf("/"), result.output.lastIndexOf("\\")) + 1,
	);
	const lines = [
		style.bold(
			`Exported ${project} to ${where}: ${held.length === 0 ? "the descriptor" : held.map((c) => count(c.files, ROLE_NOUN[c.role][0], ROLE_NOUN[c.role][1])).join(", ")}.`,
		),
		"",
		...labelled(
			[
				[
					"Archive",
					`${where}  ${count(result.bytes, "byte")}  ${count(files, "file")} of ${count(result.file_bytes, "byte")}  ${shortRevision(result.revision)}`,
				],
				["Folder", `${result.root}/, with the manifest shipfr-export.json`],
			],
			style,
		),
	];
	if (result.skipped.length > 0) {
		lines.push("", `Skipped (${result.skipped.length})`);
		lines.push(...columns(result.skipped.map((s) => [`  ${s.path}`, exportSkipText(s)])));
	}
	lines.push(
		"",
		`Left out: ${result.left_out.join(", ")} (shipfr-export.json says why).`,
		"",
		style.ok(
			`Nothing in the project was written. Unpack it anywhere and register it: unzip ${name} && cd ${result.root} && shipfr project add`,
		),
	);
	return `${lines.join("\n")}\n`;
}
