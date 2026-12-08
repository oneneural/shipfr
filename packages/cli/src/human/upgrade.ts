import type { ProjectUpgrade, UpgradeLeftReason } from "@shipfr/contracts";
import { columns, count, type HumanContext, labelled, shortRevision, tilde } from "./format.ts";
import { plain } from "./restore.ts";

// Human output of `project upgrade` (ADR 0032): the versions found, each file a step changes with its diff (dry run) or
// its new revision (apply), the files left and why, the snapshot, and the plan revision to apply.

const LEFT: Readonly<Record<UpgradeLeftReason, string>> = {
	newer: "newer",
	invalid: "invalid",
	refused: "refused",
	no_step: "no step",
};

/** `project upgrade --dry-run` and `--apply`. */
export function projectUpgrade(result: ProjectUpgrade, ctx: HumanContext): string {
	const { style } = ctx;
	const project = plain(
		[result.project.key, result.project.name].filter((v) => v !== null).join("  "),
	);
	const dry = result.mode === "dry_run";
	const headline = result.up_to_date
		? `${project} is at format ${result.descriptor_version ?? result.latest}, the newest this ShipFR knows: nothing to upgrade.`
		: dry
			? `Upgrading ${project} would change ${count(result.files.length, "file")} to format ${result.latest}.`
			: `Upgraded ${project}: ${count(result.files.length, "file")} now at format ${result.latest}.`;
	const versions = result.versions.map((v) => [
		`  ${v.folder}`,
		v.version === null ? "unreadable" : `format ${v.version}`,
		count(v.files, "file"),
	]);
	const lines: string[] = [
		style.bold(headline),
		"",
		...labelled(
			[
				["Project", tilde(result.project.path, ctx.home)],
				...(result.steps.length === 0
					? []
					: ([
							[
								"Steps",
								result.steps
									.map((s) => `${s.id} (${s.from} to ${s.to}, ${count(s.files, "file")})`)
									.join(", "),
							],
						] as const)),
				...(result.sealed === 0
					? []
					: ([
							[
								"Sealed",
								`${count(result.sealed, "review or resolution", "reviews and resolutions")}, never upgraded`,
							],
						] as const)),
				...(result.snapshot === null
					? []
					: ([
							[
								"Snapshot",
								`${tilde(result.snapshot.path, ctx.home)}  ${count(result.snapshot.size, "byte")}`,
							],
						] as const)),
			],
			style,
		),
		...(versions.length === 0 ? [] : ["", style.dim("Versions found:"), ...columns(versions)]),
	];
	for (const file of result.files) {
		lines.push(
			"",
			style.bold(
				`${plain(file.path)}  ${file.from} to ${file.to}  ${shortRevision(file.revision)} -> ${shortRevision(file.new_revision)}`,
			),
		);
		let last = 0;
		for (const line of file.diff ?? []) {
			if (last !== 0 && line.op !== "+" && line.line > last + 1) lines.push(style.dim("  ..."));
			if (line.op !== "+") last = line.line;
			const text = `${String(line.line).padStart(4)} ${line.op} ${plain(line.text)}`;
			lines.push(line.op === "+" ? style.ok(text) : line.op === "-" ? style.error(text) : text);
		}
	}
	if (result.left.length > 0) {
		lines.push("", style.bold(`Left as they are (${result.left.length}):`));
		lines.push(
			...columns(
				result.left.map((left) => [
					`  ${plain(left.path)}`,
					LEFT[left.reason],
					left.version === null ? "" : `format ${left.version}`,
				]),
			),
		);
	}
	if (dry && !result.up_to_date) {
		lines.push(
			"",
			`Plan revision ${result.plan_revision}`,
			style.dim(
				`To upgrade, run: shipfr project upgrade --apply --plan-revision ${result.plan_revision}`,
			),
			style.dim("It takes a snapshot in the data folder's backups/ before its first write."),
		);
	}
	return `${lines.join("\n")}\n`;
}
