import type {
	BackupKeyTrusted,
	BackupRestored,
	Diagnostic,
	Outcome,
	ShipfrError,
	TrustExpected,
} from "@shipfr/contracts";
import type { Command } from "commander";
import { wantsJson } from "../argv.ts";
import * as human from "../human.ts";
import { refusedHere, reviewKeyRefused } from "../read-only.ts";
import { type Runner, scopeOf } from "../runner.ts";

// `backup create`, `backup list`, `backup restore` and `backup trust` (ADR 0032, SHIP-345.3 to SHIP-345.5): a project and its runtime state in one zip. Without
// --output it goes through the service (or this process) into the data folder's backups/; --output is written by this
// process only, as `export archive` is. Neither replaces a file; the review key is shown only by its key ID.
export function registerBackup(cli: Runner, program: Command): void {
	const group = program
		.command("backup")
		.description("back up a project with its runtime state, list the backups, and restore one");

	group
		.command("create")
		.description(
			"back up the project's files (as export archive writes them, with a manifest) and its runtime state (claims, the claim epoch, executions, the agent profiles they name) and the review key, to one zip in the data folder's backups/ (mode 0700, the file 0600); writes nothing in the project and never replaces a file",
		)
		.option("--output <file>", "write the backup to this new file instead of backups/")
		.option(
			"--no-review-key",
			"leave out the review key that seals approvals (a restored project's approvals then show as unverified)",
		)
		.option(
			"--dry-run",
			"list what the backup would hold, what it leaves out and every link leaving it; write nothing",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "backup.create";
			const options = command.optsWithGlobals<{
				project?: string;
				output?: string;
				reviewKey?: boolean;
				dryRun?: boolean;
			}>();
			// Read-only (ADR 0035): a backup to a file of the caller's is a read, but not with the review key.
			if (cli.readOnly !== null && options.output !== undefined && options.reviewKey !== false) {
				return cli.fail("backup.create", reviewKeyRefused());
			}
			const input = {
				scope: scopeOf(cli.io.cwd, options.project),
				...(options.reviewKey === false ? { review_key: false } : {}),
				...(options.dryRun === true ? { dry_run: true } : {}),
			};
			const outcome =
				options.output === undefined
					? await cli.io.api.createBackup(input)
					: await cli.io.writeBackup({ ...input, output: options.output });
			if (!outcome.ok) return cli.fail("backup.create", outcome.error);
			cli.report("backup.create", outcome, (value, here) => human.backupCreated(value, here));
		});

	group
		.command("restore <file>")
		.description(
			"restore a backup into a new folder (--into, or the home folder named like the backup's) and register it: the same UID, IDs and files, its claims and executions imported and ended, its agent profiles added, its index built; never writes into a folder that holds anything. It reports identity, files, links (each one that resolved on the source and doesn't here, with why), attachments, approvals, runtime, handoffs and the index. At a terminal it asks before trusting the backup's review key for the restored approvals",
		)
		.option("--into <folder>", "restore into this new folder instead of the home")
		.option(
			"--dry-run",
			"check the backup and say what a restore would do, with every link that resolved on the source and won't here; write nothing",
		)
		.option(
			"--verify",
			"read the restored project against the backup and report every loss; write nothing (exit 5 on a loss)",
		)
		.action(async (file: string, _options: unknown, command: Command) => {
			cli.ran = "backup.restore";
			if (cli.readOnly !== null) return cli.fail("backup.restore", refusedHere("backup restore"));
			const options = command.optsWithGlobals<{
				into?: string;
				dryRun?: boolean;
				verify?: boolean;
				actor?: string;
			}>();
			if (options.dryRun === true && options.verify === true) {
				return cli.usage("--dry-run and --verify go one at a time.");
			}
			const mode =
				options.dryRun === true ? "dry_run" : options.verify === true ? "verify" : "apply";
			const actor = cli.actorOf(options);
			const outcome =
				options.into === undefined
					? await cli.io.api.restoreBackup({
							scope: scopeOf(cli.io.cwd, undefined),
							backup: file,
							mode,
							...(actor === null ? {} : { actor }),
						})
					: await cli.io.restoreBackupInto({
							backup: file,
							into: options.into,
							mode,
							...(actor === null ? {} : { actor }),
						});
			if (!outcome.ok) {
				// A verify that found a loss prints the whole report, then the error; --json carries it in details.report.
				const report = outcome.error.details?.report as BackupRestored | undefined;
				if (report !== undefined && !wantsJson(cli.io.argv)) {
					cli.io.stdout.write(human.backupRestored(human.readable(report), cli.ctx));
				}
				return cli.fail("backup.restore", outcome.error);
			}
			// Step 7 (ADR 0032): only a person, here at a terminal, trusts the backup's key, in this process.
			const trusted =
				mode === "apply" && outcome.value.review_key.trust === "not_trusted" && terminal(cli)
					? await askTrust(cli, file, actor, outcome)
					: outcome;
			cli.report("backup.restore", trusted, (value, here) => human.backupRestored(value, here));
		});

	group
		.command("trust <file>")
		.description(
			"trust a backup's review key for its restored project, at a terminal: only for the reviews the backup carried as verified, with the same bytes here; never seals with it",
		)
		.action(async (file: string, _options: unknown, command: Command) => {
			cli.ran = "backup.trust";
			if (cli.readOnly !== null) return cli.fail("backup.trust", refusedHere("backup trust"));
			const options = command.optsWithGlobals<{ actor?: string }>();
			if (!terminal(cli)) return cli.fail("backup.trust", personRequired(cli.json));
			const actor = cli.actorOf(options) ?? cli.io.user ?? "person";
			const preview = await cli.io.trustBackupKey({ backup: file, mode: "preview", actor });
			if (!preview.ok) return cli.fail("backup.trust", preview.error);
			if (preview.value.trust !== "trusted" || preview.value.reviews.length === 0) {
				return cli.report("backup.trust", preview, (value, here) =>
					human.backupTrusted(value, here),
				);
			}
			if (!(await confirm(cli, preview.value))) {
				return cli.fail("backup.trust", notConfirmed());
			}
			const applied = await cli.io.trustBackupKey({
				backup: file,
				mode: "apply",
				actor,
				expected: shownIn(preview.value),
			});
			cli.report("backup.trust", applied, (value, here) => human.backupTrusted(value, here));
		});

	group
		.command("list")
		.description(
			"list the backups in the data folder's backups/, newest first, each read from its backup.json; reads only",
		)
		.action(async () => {
			cli.ran = "backup.list";
			const outcome = await cli.io.api.listBackups();
			if (!outcome.ok) return cli.fail("backup.list", outcome.error);
			cli.report("backup.list", outcome, (value, here) => human.backupList(value, here));
		});
}

/** Standard input and output are a terminal, and the output isn't JSON: a person is there to confirm (ADR 0026). */
function terminal(cli: Runner): boolean {
	const { io } = cli;
	return (
		!cli.json &&
		io.stdin.isTTY === true &&
		io.stdout.isTTY === true &&
		io.stdin.readLine !== undefined
	);
}

function personRequired(json: boolean): ShipfrError {
	return {
		code: "review.person_required",
		message: json
			? "Only a person trusts a backup's review key, in a terminal: --json is for programs, so it is refused. Nothing was written."
			: "Only a person trusts a backup's review key: this needs a terminal on standard input and output, and there is none. Nothing was written.",
		hint: "Run it yourself in a terminal without --json.",
		details: { reason: json ? "json" : "no_terminal" },
	};
}

function notConfirmed(): ShipfrError {
	return {
		code: "invalid_input",
		message: "Not confirmed, so nothing was written.",
		hint: "Run it again and type yes to confirm.",
		details: { field: "confirmation" },
	};
}

/** The key and the reviews a preview showed the person: an apply trusts only these, read again. */
function shownIn(preview: BackupKeyTrusted): TrustExpected {
	return {
		key_id: preview.key_id,
		reviews: preview.reviews.map(({ path, sha256 }) => ({ path, sha256 })),
	};
}

/** Shows what the key would verify and asks the person to type yes. */
async function confirm(cli: Runner, preview: BackupKeyTrusted): Promise<boolean> {
	cli.io.stdout.write(human.trustPrompt(preview, cli.ctx));
	const answer = (await cli.io.stdin.readLine?.()) ?? null;
	return answer !== null && /^\s*y(es)?\s*$/i.test(answer);
}

/**
 * A terminal restore's step 7: shows the key's ID, the project and the reviews it would verify, and trusts it in this
 * process when the person types yes. The restore stands either way; the answer says which.
 */
async function askTrust(
	cli: Runner,
	file: string,
	actor: string | null,
	outcome: Extract<Outcome<BackupRestored>, { ok: true }>,
): Promise<Outcome<BackupRestored>> {
	const restored = outcome.value;
	const who = actor ?? cli.io.user ?? "person";
	const preview = await cli.io.trustBackupKey({ backup: file, mode: "preview", actor: who });
	if (!preview.ok || preview.value.trust !== "trusted" || preview.value.reviews.length === 0) {
		return outcome;
	}
	if (!(await confirm(cli, preview.value))) {
		cli.io.stdout.write("Not trusted: the restored approvals stay unverified.\n\n");
		return outcome;
	}
	const applied = await cli.io.trustBackupKey({
		backup: file,
		mode: "apply",
		actor: who,
		expected: shownIn(preview.value),
	});
	if (!applied.ok) {
		// The restore stands; only the trust didn't happen.
		cli.io.stdout.write(
			`Not trusted: ${human.plain(applied.error.message)} The restored approvals stay unverified.\n\n`,
		);
		return outcome;
	}
	const trusted = new Set(applied.value.reviews.map((review) => review.path));
	const lost = restored.seals.lost.filter((each) => !trusted.has(each.path));
	const value: BackupRestored = {
		...restored,
		review_key: { ...restored.review_key, trust: "trusted", reviews: trusted.size },
		seals: {
			...restored.seals,
			verified_here: restored.seals.verified_here + (restored.seals.lost.length - lost.length),
			lost,
		},
	};
	return {
		...outcome,
		value,
		warnings: [
			...outcome.warnings.filter((warning) => warning.code !== "restore.seal_unverified"),
			...sealWarnings(value, file),
		],
	};
}

/** `restore.seal_unverified` for each review still lost, with the command a person runs. */
function sealWarnings(restored: BackupRestored, file: string): Diagnostic[] {
	return restored.seals.lost.map((lost) => ({
		code: "restore.seal_unverified" as const,
		severity: "warning" as const,
		message:
			lost.why === "not_trusted"
				? `${lost.id ?? lost.path} was verified on the source and isn't here until a person trusts the backup's key at a terminal: \`shipfr backup trust ${file}\`.`
				: `${lost.id ?? lost.path} was verified on the source and isn't here (${lost.why}).`,
	}));
}
