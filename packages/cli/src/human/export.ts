import type {
	ArchiveExport,
	BackupNameProblem,
	BundleExport,
	BundleRecordKind,
	Diagnostic,
	ExportFileRole,
	ExportSkipped,
	ExportSkipReason,
	SiteExport,
} from "@shipfr/contracts";
import {
	columns,
	commandPath,
	count,
	type HumanContext,
	labelled,
	shortRevision,
	tilde,
} from "./format.ts";
import { plain } from "./plain.ts";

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
			lines.push(rows[i] ?? "", `    ${style.dim(plain(n.message))}`);
		});
	}
	lines.push("");
	lines.push(
		style.ok(
			output === null
				? "Nothing in the project was written. Check the saved bundle with shipfr import check <file>."
				: `Nothing in the project was written. Check it: shipfr import check ${commandPath(output, ctx.home)}`,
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
	excluded: "its mount's exclusions leave it out",
	name_too_long: "its name is too long to restore",
	name_not_restorable: "its name can't be restored",
};

/** What a restore refuses in a name (SHIP-493), after "its name can't be restored: ". */
const NAME_PROBLEM: Readonly<Record<BackupNameProblem, string>> = {
	name_too_long: "it is too long",
	backslash: "it has a backslash",
	absolute: "it is an absolute path",
	control_character: "it has a control character",
	byte_order_mark: "it has a byte order mark (U+FEFF)",
	dot_segment: 'it has a "." or ".." folder',
	empty_segment: "it has an empty folder name",
	git_folder: "it is in a folder that can be read as Git's",
};

/** The files left out, each with why, a line each; a name's control and invisible characters are escaped. */
export function skippedLines(files: readonly ExportSkipped[]): string[] {
	return columns(files.map((file) => [`  ${plain(file.path)}`, exportSkipText(file)]));
}

/** Why a file was left out; one over a limit names it and its value (ADR 0033): `larger than asset_bytes (1,024 bytes)`. */
function exportSkipText(file: ExportSkipped): string {
	if (file.reason === "name_not_restorable" && file.problem !== undefined) {
		return `${SKIP_REASON[file.reason]}: ${NAME_PROBLEM[file.problem]}`;
	}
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
		lines.push(...skippedLines(result.skipped));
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

/** The most secrets `export site`'s text lists, and warns of one by one; `--json` has every one. */
const SECRETS_SHOWN = 20;

/**
 * `export site`'s warnings as its text prints them: the secrets' first ones, then how many more there are, so a site
 * with hundreds stays readable. Every other warning is kept.
 */
export function siteWarnings(warnings: readonly Diagnostic[]): readonly Diagnostic[] {
	const secrets = warnings.filter((each) => each.code === "content.secret_allowed");
	if (secrets.length <= SECRETS_SHOWN) return warnings;
	const shown = new Set(secrets.slice(0, SECRETS_SHOWN));
	return [
		...warnings.filter((each) => each.code !== "content.secret_allowed" || shown.has(each)),
		{
			code: "content.secret_allowed",
			severity: "warning",
			message: `${secrets.length - SECRETS_SHOWN} more were written because of --allow-secret; --json lists each.`,
		},
	];
}

/** `export site` (SHIP-357.8, ADR 0034): what the site holds, where it is, what its pages leave out and how to open it. */
export function siteExport(result: SiteExport, ctx: HumanContext): string {
	const { style } = ctx;
	const where = tilde(result.output, ctx.home);
	const held = [
		count(result.issues, "issue"),
		count(result.documents, "document"),
		...(result.images === 0 ? [] : [count(result.images, "image")]),
	].join(", ");
	const lines = [
		style.bold(`Exported ${result.title} to ${where}: ${held}.`),
		"",
		...labelled(
			[
				["Folder", `${where}  ${count(result.files, "file")}  ${count(result.bytes, "byte")}`],
				["Open", `${where}/index.html in a browser; it needs no server and makes no request`],
			],
			style,
		),
	];
	if (result.left_out.length > 0) {
		lines.push("", `Shown as text, not in this snapshot (${result.left_out.length})`);
		lines.push(
			...columns(
				result.left_out.map((item) => [
					`  ${item.target}`,
					`${item.kind}, from ${item.from.length === 1 ? item.from[0] : `${item.from.length} pages`}${item.reason === "excluded" ? ": the exclusions leave it out" : ""}`,
				]),
			),
		);
	}
	if (result.allowed_secrets.length > 0) {
		lines.push(
			"",
			style.warning(
				`Written with a secret, because of --allow-secret (${result.allowed_secrets.length})`,
			),
		);
		const named = result.allowed_secrets.slice(0, SECRETS_SHOWN);
		lines.push(
			...columns(
				named.map((item) => [
					`  ${item.path}`,
					`${item.count === undefined ? "" : `${item.count} of `}${item.pattern}`,
					item.source === null ? `in its ${item.field}` : `line ${item.line} of ${item.source}`,
				]),
			),
		);
		const more = result.allowed_secrets.length - named.length;
		if (more > 0) lines.push(`  and ${more} more: --json lists each`);
	}
	lines.push("", style.ok("Nothing in the project was written. The manifest is shipfr-site.json."));
	return `${lines.join("\n")}\n`;
}
