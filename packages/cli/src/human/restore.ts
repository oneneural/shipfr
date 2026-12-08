import type {
	BackupKeyTrusted,
	BackupLink,
	BackupRestored,
	RestoreImport,
	RestoreKeyTrust,
	RestoreLinkMissing,
	RestoreLinkWhy,
	RestoreRegistration,
} from "@shipfr/contracts";
import { count, type HumanContext, labelled, tilde } from "./format.ts";

// Human output of `backup restore` and `backup trust` (ADR 0032): what a restore did, would do or finds (the restore
// report), and the reviews a backup's review key verifies. The key is shown only by its fingerprint, and every text
// from a backup or a project file goes through `plain`.

/**
 * Text from a backup or a project file, safe to print: every C0 and C1 control, DEL, bidi and invisible mark as
 * `\uXXXX`, so none can act on the terminal.
 */
export function plain(text: string): string {
	return text.replace(
		// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this escapes.
		/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

/** A project's key and name, as printed. */
function projectOf(project: { readonly key: string | null; readonly name: string | null }): string {
	return plain([project.key, project.name].filter((v) => v !== null).join("  "));
}

const REGISTRATION: Readonly<Record<RestoreRegistration, string>> = {
	registered: "registered",
	relocated: "registered: its entry, whose folder was gone, moved here",
	already_registered: "already registered here",
	would_register: "would be registered",
	would_relocate: "would move its registration here: the folder it names is gone",
};

const IMPORT: Readonly<Record<RestoreImport, string>> = {
	imported: "imported, then the claim epoch moved on: no claim is live",
	kept: "this machine's rows kept (the backup's not inserted), then the claim epoch moved on",
	skipped: "not imported: the project was registered here before the import ran",
	done: "imported by an earlier run",
	would_import: "would be imported, then the claim epoch moved on",
	would_keep: "this machine has rows of the project: they would be kept, and the epoch moved on",
};

const TRUST: Readonly<Record<RestoreKeyTrust, string>> = {
	trusted: "trusted now for the restored approvals",
	already_trusted: "already trusted for this project",
	own_key: "this machine's own key",
	not_trusted: "not trusted: a person runs shipfr backup trust at a terminal",
	not_included: "not in the backup",
	would_ask: "a restore at a terminal asks before trusting it",
};

const LINK_WHY: Readonly<Record<RestoreLinkWhy, string>> = {
	not_registered: "its project isn't registered here",
	unavailable: "its project can't be read here",
	archived: "its project is archived here",
	not_bound: "the repository isn't bound here",
	not_in_backup: "not in the backup",
	missing: "not here",
};

/** A link's target, as printed: a path, a UID or a key, or another project's issue. */
function linkTo(to: BackupLink["to"]): string {
	return typeof to === "string"
		? plain(to)
		: `${plain(to.issue_uid)} of project ${plain(to.project_uid)}`;
}

/** One link of the audit, as printed. */
function linkLine(link: BackupLink | RestoreLinkMissing, why: string): string {
	return `  ${link.kind}  ${plain(link.from)} -> ${linkTo(link.to)}  (${why})`;
}

/** `backup restore`: the restored project, with `--dry-run` what a restore would do, with `--verify` what it finds. */
export function backupRestored(result: BackupRestored, ctx: HumanContext): string {
	const { style } = ctx;
	const dry = result.mode === "dry_run";
	const verify = result.mode === "verify";
	const project = projectOf(result.project);
	const target = plain(tilde(result.target, ctx.home));
	const { runtime, review_key: key, seals } = result;
	const lossy = result.files.missing.length + result.files.changed.length > 0;
	const files = verify
		? lossy
			? `${count(result.files.count, "file")}: ${result.files.missing.length} missing, ${result.files.changed.length} changed`
			: `${count(result.files.count, "file")}, each with the backup's bytes`
		: result.files.state === "present"
			? `${count(result.files.count, "file")} already there from an earlier run`
			: `${count(result.files.count, "file")}${dry ? " would be written" : " written"}`;
	const { links, attachments, identity } = result;
	const epoch =
		runtime.epoch === null ? "" : `; epoch ${runtime.epoch.before} to ${runtime.epoch.after}`;
	const lines = [
		style.bold(
			dry
				? `Restoring ${project} would write ${target}.`
				: verify
					? `Verified ${project} at ${target} against the backup.`
					: `Restored ${project} to ${target}.`,
		),
		"",
		...labelled(
			[
				[
					"Backup",
					plain(
						`${tilde(result.backup.path, ctx.home)}, made ${result.backup.created_at} by ShipFR ${result.backup.shipfr_version}`,
					),
				],
				["Files", files],
				...(identity === null
					? []
					: [
							[
								"Identity",
								identity.differ.length === 0
									? `${count(identity.checked, "record")}, each with the backup's UID and ID`
									: `${count(identity.checked, "record")}: ${identity.differ.length} differ`,
							] as [string, string],
						]),
				[
					"Links",
					`${count(links.checked, "link")}: ${links.missing.length} resolved on the source and ${dry ? "won't" : "don't"} here, ${links.already_unresolved.length} already unresolved on the source`,
				],
				[
					"Attachments",
					`${count(attachments.images, "image")}, ${count(attachments.documents, "document")}${attachments.missing.length + attachments.changed.length === 0 ? "" : ` (${attachments.missing.length} missing, ${attachments.changed.length} changed)`}${attachments.not_carried.length === 0 ? "" : `; ${count(attachments.not_carried.length, "image")} named and not carried`}`,
				],
				["Registry", REGISTRATION[result.registration]],
				[
					"Runtime",
					`${count(runtime.claims, "claim")}, ${count(runtime.executions, "execution")}: ${IMPORT[runtime.import]}${epoch}`,
				],
				[
					"Review key",
					key.included ? `key ID ${key.key_id ?? ""}, ${TRUST[key.trust]}` : TRUST.not_included,
				],
				[
					"Approvals",
					dry
						? `${count(seals.verified_at_source, "verified review")} in the backup`
						: `${seals.verified_here} of ${count(seals.verified_at_source, "verified review")} verified here`,
				],
				...(result.profiles.added.length + result.profiles.kept.length === 0
					? []
					: [
							[
								"Agents",
								[
									result.profiles.added.length === 0
										? null
										: `added ${plain(result.profiles.added.join(", "))}`,
									result.profiles.kept.length === 0
										? null
										: `kept this machine's ${plain(result.profiles.kept.join(", "))}`,
								]
									.filter((part) => part !== null)
									.join("; "),
							] as [string, string],
						]),
				...(result.index === null
					? []
					: [
							["Index", `rebuilt, ${count(result.index.entries, "entry", "entries")}`] as [
								string,
								string,
							],
						]),
			],
			style,
		),
	];
	if (identity !== null && identity.differ.length > 0) {
		lines.push("", `Identity differs (${identity.differ.length}):`);
		lines.push(
			...identity.differ.map(
				(d) =>
					`  ${plain(d.path)}  ${d.field}: ${plain(d.backup ?? "none")} in the backup, ${plain(d.here ?? "none")} here`,
			),
		);
	}
	if (lossy) {
		lines.push(
			"",
			`Files that differ from the backup (${result.files.missing.length + result.files.changed.length}):`,
		);
		lines.push(...result.files.missing.map((path) => `  missing  ${plain(path)}`));
		lines.push(...result.files.changed.map((path) => `  changed  ${plain(path)}`));
	}
	if (links.missing.length > 0) {
		lines.push(
			"",
			`Links that resolved on the source and ${dry ? "won't" : "don't"} here (${links.missing.length}):`,
		);
		lines.push(...links.missing.map((link) => linkLine(link, LINK_WHY[link.why])));
	}
	if (links.already_unresolved.length > 0) {
		lines.push(
			"",
			`Already unresolved on the source, not losses (${links.already_unresolved.length}):`,
		);
		lines.push(
			...links.already_unresolved.map((link) => linkLine(link, link.at_source.replace(/_/g, " "))),
		);
	}
	if (attachments.not_carried.length > 0) {
		lines.push("", `Images named and not in the backup (${attachments.not_carried.length}):`);
		lines.push(
			...attachments.not_carried.map(
				(image) =>
					`  ${plain(image.from)} -> ${plain(image.to)}  (${image.why.replace(/_/g, " ")})`,
			),
		);
	}
	if (seals.lost.length > 0 && !dry) {
		lines.push("", `Approvals verified on the source and not here (${seals.lost.length}):`);
		lines.push(
			...seals.lost.map(
				(lost) => `  ${plain(lost.id ?? lost.path)}  ${lost.why.replace(/_/g, " ")}`,
			),
		);
	}
	if (result.handoffs !== null && result.handoffs.length > 0) {
		lines.push("", `Work to pick up (${result.handoffs.length}):`);
		for (const handoff of result.handoffs) {
			const facts = [
				handoff.state ?? "unreadable",
				handoff.last_handoff ? "its handoff reads" : "no handoff",
				handoff.claimable ? "claimable" : "not claimable now",
			].join(", ");
			lines.push(
				`  ${plain(handoff.execution.id ?? handoff.execution.file)}  ${plain(handoff.issue.id ?? handoff.issue.uid ?? "")}  ${facts}`,
			);
			if (handoff.commands.length > 0) {
				lines.push(`    ${handoff.commands.map(plain).join(", then ")}`);
			}
		}
	}
	if (runtime.dropped.length > 0) {
		lines.push(
			"",
			`Left out (${runtime.dropped.length}): executions whose file isn't in the backup`,
		);
		lines.push(...runtime.dropped.map((row) => `  ${plain(row.uid)}  ${plain(row.file)}`));
	}
	if (result.bindings.length > 0) {
		lines.push("", "Bind its repositories on this machine:");
		lines.push(...result.bindings.map((binding) => `  ${plain(binding.command)}`));
	}
	if (verify) {
		lines.push(
			"",
			result.ok
				? style.ok("Nothing the source had is lost here. Nothing was written.")
				: style.warning(
						"The restored project differs from the backup, as listed. Nothing was written.",
					),
		);
		return `${lines.join("\n")}\n`;
	}
	lines.push(
		"",
		style.ok(
			dry
				? "Nothing was written."
				: runtime.live_claims === 0
					? "No claim is live: an agent picks work up again by claiming the issue."
					: `${count(runtime.live_claims, "claim")} live.`,
		),
	);
	return `${lines.join("\n")}\n`;
}

/** What a person is asked before a backup's key is trusted. */
export function trustPrompt(result: BackupKeyTrusted, ctx: HumanContext): string {
	const project = projectOf(result.project);
	const lines = [
		ctx.style.bold(
			`The backup's review key ${result.key_id} verifies ${count(result.reviews.length, "review")} of ${project} (${plain(tilde(result.project.path, ctx.home))}):`,
		),
		...result.reviews.map(
			(review) => `  ${plain(review.id ?? review.path)}  ${plain(review.path)}`,
		),
		"",
		"Trusting it lets only these reviews, with these exact bytes, verify here. It never seals a new review.",
		"Trust it? Type yes to confirm: ",
	];
	return lines.join("\n");
}

/** `backup trust`: what the key now verifies, or why there was nothing to trust. */
export function backupTrusted(result: BackupKeyTrusted, ctx: HumanContext): string {
	const project = projectOf(result.project);
	switch (result.trust) {
		case "own_key":
			return `${ctx.style.ok(`The backup's key ${result.key_id} is this machine's own: ${project}'s reviews verify already. Nothing was written.`)}\n`;
		case "already_trusted":
			return `${ctx.style.ok(`The backup's key ${result.key_id} is already trusted for ${count(result.reviews.length, "review")} of ${project}. Nothing was written.`)}\n`;
		case "trusted":
			if (result.reviews.length === 0) {
				return `${ctx.style.dim(`The backup's key ${result.key_id} verifies no review of ${project} here, so nothing was trusted. Nothing was written.`)}\n`;
			}
			return `${ctx.style.ok(`Trusted the backup's key ${result.key_id} for ${count(result.reviews.length, "review")} of ${project}: they verify here now.`)}\n`;
	}
}
