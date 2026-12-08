import type {
	BackupCreated,
	BackupLeavingReason,
	BackupLinkLeaving,
	BackupList,
} from "@shipfr/contracts";
import { ROLE_NOUN, SKIP_REASON } from "./export.ts";
import { columns, count, type HumanContext, labelled, shortRevision, tilde } from "./format.ts";

// Human output of `backup create` and `backup list` (ADR 0032): what a backup holds, where it went, the links that
// leave it, and the data folder's backups. The review key is shown only by its fingerprint.

const LEAVING: Readonly<Record<BackupLeavingReason, string>> = {
	other_project: "another project's issue",
	bound_repository: "a bound repository, not in the backup",
	too_large: "an image too large to carry",
	outside_root: "an image outside the project folder",
	symlink: "an image reached through a symbolic link",
	skipped: "a file the backup skipped",
};

/** `backup create`: the backup, or with `--dry-run` what it would hold, and every link leaving it. */
export function backupCreated(result: BackupCreated, ctx: HumanContext): string {
	const { style } = ctx;
	const held = result.counts.filter((c) => c.files > 0 && c.role !== "descriptor");
	const files = result.counts.reduce((sum, c) => sum + c.files, 0);
	const project = [result.project.key, result.project.name].filter((v) => v !== null).join("  ");
	const what =
		held.length === 0
			? "the descriptor"
			: held.map((c) => count(c.files, ROLE_NOUN[c.role][0], ROLE_NOUN[c.role][1])).join(", ");
	const where = result.path === null ? null : tilde(result.path, ctx.home);
	const { claims, claim_epochs, executions, agents } = result.runtime;
	const lines = [
		style.bold(
			where === null
				? `A backup of ${project} would hold ${what}.`
				: `Backed up ${project} to ${where}: ${what}.`,
		),
		"",
		...labelled(
			[
				[
					"Backup",
					where === null
						? `(dry run)  ${count(files, "file")}  ${shortRevision(result.content_revision)}`
						: `${where}  ${count(result.size ?? 0, "byte")}  ${count(files, "file")}  ${shortRevision(result.content_revision)}`,
				],
				[
					"Runtime",
					`${count(claims, "claim")}, ${count(claim_epochs, "epoch row", "epoch rows")}, ${count(executions, "execution")}, ${count(agents, "agent profile")}, read ${result.created_at}`,
				],
				[
					"Review key",
					result.review_key.included
						? `included, key ID ${result.review_key.key_id ?? ""}`
						: "not included",
				],
			],
			style,
		),
	];
	if (result.skipped.length > 0) {
		lines.push("", `Skipped (${result.skipped.length})`);
		lines.push(...columns(result.skipped.map((s) => [`  ${s.path}`, SKIP_REASON[s.reason]])));
	}
	if (result.links_leaving.length > 0) {
		lines.push("", `Links leaving the backup (${result.links_leaving.length})`);
		lines.push(
			...columns(
				result.links_leaving.map((link) => [
					`  ${link.from}`,
					link.kind,
					targetOf(link),
					`${LEAVING[link.why]}${link.at_source === "resolved" ? "" : ` (${link.at_source} here)`}`,
				]),
			),
		);
	}
	const journal = result.left_out.filter((item) => item.issue !== undefined);
	const kinds = [...new Set(result.left_out.map((item) => item.what))];
	lines.push(
		"",
		`Left out: ${kinds.join(", ")} (backup.json says why).`,
		...(journal.length === 0
			? []
			: [
					`Open writes, backed up as their files were read: ${journal.map((item) => item.issue).join(", ")}.`,
				]),
		"",
		style.ok(
			where === null
				? "Nothing was written."
				: "Nothing in the project was written. The backup was created at mode 0600 and never replaces a file.",
		),
	);
	return `${lines.join("\n")}\n`;
}

function targetOf(link: BackupLinkLeaving): string {
	return typeof link.to === "string" ? link.to : `${link.to.project_uid} ${link.to.issue_uid}`;
}

/** `backup list`: the data folder's backups, newest first; a file that isn't a readable backup says why. */
export function backupList(result: BackupList, ctx: HumanContext): string {
	const { style } = ctx;
	const folder = tilde(result.folder, ctx.home);
	if (result.backups.length === 0) {
		return `${style.dim(`No backups in ${folder}. Make one with shipfr backup create.`)}\n`;
	}
	const rows = columns(
		result.backups.map((backup) =>
			backup.problem === null
				? [
						backup.name,
						[backup.project?.key, backup.project?.name].filter((v) => v != null).join("  "),
						backup.created_at ?? "",
						count(backup.size, "byte"),
						backup.review_key === true ? "with the review key" : "without the review key",
					]
				: [
						backup.name,
						`not a readable backup: ${backup.problem}`,
						"",
						count(backup.size, "byte"),
						"",
					],
		),
	);
	return `${style.bold(`${count(result.backups.length, "backup")} in ${folder}`)}\n\n${rows.join("\n")}\n`;
}
