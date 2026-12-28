import {
	type BackupRestored,
	type Diagnostic,
	EXECUTION_LIST_MAX,
	type ExecutionSummary,
	LIMIT_SPECS,
	type Outcome,
	type ProjectDetail,
	REQUESTS_FOLDER,
	RESTORE_ROTATED_BY,
	REVIEWS_FOLDER,
	type RestoreDroppedRow,
	type RestoreFilesState,
	type RestoreHandoff,
	type RestoreImport,
	type RestoreKeyTrust,
	type RestoreLinkMissing,
	type RestoreLinks,
	type RestoreMode,
	type RestoreRegistration,
	type RestoreSealLost,
	type ShipfrError,
} from "@shipfr/contracts";
import { pathRegistered, viewRegistered } from "./add-project.ts";
import { type CheckedBackup, checkBackup, invalidBackup } from "./backup-check.ts";
import { isLive } from "./claims.ts";
import { isHomeFolderName } from "./create-project.ts";
import { windowsNameProblem } from "./doc-paths.ts";
import { publish } from "./events.ts";
import { listExecutions, showExecution } from "./execution-reads.ts";
import { compare, digestOf } from "./export-archive.ts";
import { childPath, locateHome, parentOf } from "./home.ts";
import { rebuildIndex } from "./index-admin.ts";
import { readOtherProjects, resolveOnTarget } from "./link-audit.ts";
import { failure, success } from "./outcome.ts";
import { checkOldPath, movedError } from "./placement.ts";
import type {
	BackupArchive,
	BackupArchiveReader,
	BackupPorts,
	BackupRowsImporter,
	Ports,
	RegistryDecision,
	RegistryEntry,
	RestoreFolders,
	TrustedKeys,
} from "./ports.ts";
import { isRepositoryKey } from "./repositories.ts";
import { viewResolutionFile } from "./requests.ts";
import { namesNotHeld } from "./restore-names.ts";
import {
	attachmentsOf,
	byState,
	carriedLive,
	compareIdentity,
	type FileIdentity,
	handoffCommands,
	holdingOf,
	identityOf,
	reportOk,
} from "./restore-report.ts";
import { viewReview } from "./reviews.ts";
import { wholeSeconds } from "./time.ts";
import { gitAtWork } from "./worktree.ts";

// `shipfr backup restore` (ADR 0032, SHIP-345.4), steps 1 to 6 and 8 to 10: the backup checked, a new folder written
// through a hidden temporary folder and one rename, the runtime rows imported with the claim epoch moved on, the
// folder registered, missing agent profiles added, the index rebuilt, and one `project.restored` activity entry. Each
// step finds its own work already done, so a restore stopped at any step is finished by running it again. Step 7, the
// key's trust, is only ever a person's at the CLI's terminal (`trust-key.ts`).
// The answer is ADR 0032's restore report (SHIP-345.5), and `verify` reads a restored project against the backup
// at any later time, writing nothing (`restore-report.ts`, and `link-audit.ts` for the links).

/** What a restore needs: every port, and the backup ones a restore uses. */
export type RestorePorts = Ports & {
	readonly backup: BackupPorts & {
		readonly archive: BackupArchiveReader;
		readonly restore: RestoreFolders;
		readonly importer: BackupRowsImporter;
		readonly trusted: TrustedKeys;
	};
};

/** Where to restore: a path from the CLI's own process (`--into`), or a folder in the home. */
type RestoreTarget =
	| { readonly kind: "into"; readonly path: string }
	| { readonly kind: "home"; readonly folder?: string };

export interface RestoreAsk {
	/** The backup, relative to `cwd` or absolute. */
	readonly backup: string;
	readonly cwd: string;
	readonly target: RestoreTarget;
	readonly mode: RestoreMode;
	readonly actor: string | null;
}

/** Opens and checks a backup (step 1), closing it after `work`. */
export async function withCheckedBackup<T>(
	ports: Pick<RestorePorts, "backup">,
	cwd: string,
	path: string,
	work: (checked: CheckedBackup, archive: BackupArchive) => Promise<Outcome<T>>,
): Promise<Outcome<T>> {
	const archive = await ports.backup.archive.open(cwd, path);
	try {
		const checked = await checkBackup(archive, ports.backup.importer);
		if (!checked.ok) return checked;
		return await work(checked.value, archive);
	} finally {
		await archive.close();
	}
}

export async function restoreBackup(
	ports: RestorePorts,
	ask: RestoreAsk,
): Promise<Outcome<BackupRestored>> {
	return withCheckedBackup(ports, ask.cwd, ask.backup, (checked, archive) =>
		restoreChecked(ports, ask, checked, archive),
	);
}

async function restoreChecked(
	ports: RestorePorts,
	ask: RestoreAsk,
	checked: CheckedBackup,
	archive: BackupArchive,
): Promise<Outcome<BackupRestored>> {
	if (ask.mode === "verify") return verifyRestored(ports, ask, checked);
	const apply = ask.mode === "apply";
	const { restore } = ports.backup;
	const warnings: Diagnostic[] = [];

	// Step 2: the target. An apply holds the target's restore lock from here to its last step.
	const chosen = await targetOf(ports, ask.target, checked.manifest.root);
	if (!chosen.ok) return chosen;
	const target = chosen.value;
	for (const { code, message } of checked.descriptor.errors) {
		warnings.push({
			code,
			severity: "warning",
			message: `The backup's .shipfr/project.md isn't one \`shipfr project add\` takes: ${message} It is restored as it is. Fix it in the restored folder, or the project can't be added again once it is unregistered.`,
		});
	}
	if (!apply) return restoreAt(ports, ask, checked, archive, target, warnings);
	// A refusal writes nothing, not even the lock: the dry run's checks first, then again under the lock. The checks
	// alone: the report, and its link audit, come once, from the apply.
	const checks = await restoreAt(
		ports,
		{ ...ask, mode: "dry_run" },
		checked,
		archive,
		target,
		[],
		true,
	);
	if (!checks.ok) return checks;
	return restore.withTargetLock(target, () =>
		restoreAt(ports, ask, checked, archive, target, warnings),
	);
}

async function restoreAt(
	ports: RestorePorts,
	ask: RestoreAsk,
	checked: CheckedBackup,
	archive: BackupArchive,
	target: string,
	warnings: Diagnostic[],
	checksOnly = false,
): Promise<Outcome<BackupRestored>> {
	const { manifest } = checked;
	const uid = manifest.project.uid;
	const apply = ask.mode === "apply";
	const { restore } = ports.backup;
	const present = await filesAt(restore, target, checked);
	if (!present.ok) return present;
	if (!present.value) {
		const held = await checkNames(restore, checked, target, apply ? [] : warnings);
		if (!held.ok) return held;
	}
	let files: RestoreFilesState = present.value ? "present" : apply ? "written" : "would_write";

	// Step 3: the UID. Registered at this target is an earlier run; elsewhere with its folder there, a copy.
	const registered = await registrationOf(ports, uid, target, present.value);
	if (!registered.ok) return registered;
	const { entry, relocate } = registered.value;
	const atTarget = entry !== null && relocate === null;

	// Step 5's precondition, before anything is written: an execution UID this machine holds for another project
	// would stop the import, and every run after it, so it is refused here.
	if (!atTarget && !(await hasRows(ports, uid))) {
		const taken = await ports.backup.importer.takenExecutions(
			uid,
			droppedRows(checked).kept.map((row) => String(row.uid)),
		);
		if (taken.length > 0) return runtimeConflict(checked, taken);
	}

	if (!apply) {
		const here = atTarget && entry !== null ? (await viewRegistered(ports, entry)).project : null;
		return success(
			await answerOf(ports, checked, ask, target, {
				checksOnly,
				bound: boundOf(here),
				seen: carriedSeen(checked),
				files,
				registration: atTarget
					? "already_registered"
					: relocate !== null
						? "would_relocate"
						: "would_register",
				relocated: relocate === null ? null : { from: relocate.path },
				runtime: atTarget
					? await importDone(ports, uid, warnings)
					: {
							import: (await hasRows(ports, uid)) ? "would_keep" : "would_import",
							epoch: null,
						},
				trust: manifest.review_key.included ? "would_ask" : "not_included",
				project: null,
				index: null,
				profiles: { added: [], kept: [] },
			}),
			warnings,
		);
	}

	// Step 4: the files, through a hidden temporary folder and one rename.
	if (!present.value) {
		const busy = await gitAtWork(ports.git, target);
		if (busy !== null) return busy;
		await restore.clearLeftovers(target);
		const written = await writeFiles(ports, checked, archive, target);
		if (!written.ok) return written;
	} else {
		await restore.clearLeftovers(target);
		files = "present";
	}
	const real = (await ports.content.resolveDirectory(target, ".")) ?? target;

	// Steps 5 and 6, under the project's lock: the runtime rows only while the project isn't registered here.
	const done = await ports.locks.withProjectLock(uid, async () => {
		const now = (await ports.registry.read()).entries.find((each) => each.uid === uid);
		if (now !== undefined && now.path === real) {
			return success({
				registration: "already_registered" as RestoreRegistration,
				relocated: null,
				runtime: await importDone(ports, uid, warnings),
			});
		}
		const rows = droppedRows(checked);
		const imported = await ports.backup.importer.importBackupRows(
			uid,
			{
				claimEpochs: checked.runtime.claim_epochs,
				claims: checked.runtime.claims,
				executions: rows.kept,
			},
			{ at: new Date(ports.clock.now()).toISOString(), by: RESTORE_ROTATED_BY },
		);
		ports.backup.restoreStep?.("runtime");
		for (const row of rows.dropped) {
			warnings.push({
				code: "restore.row_dropped",
				severity: "warning",
				message: `The execution ${printable(row.uid)} was left out: its file ${printable(row.file)} isn't in the backup.`,
			});
		}
		const added = await register(ports, checked, real, relocate === null ? null : relocate.path);
		if (!added.ok) return added;
		ports.backup.restoreStep?.("registry");
		if (added.value === "relocated" && relocate !== null) {
			warnings.push({
				code: "restore.relocated",
				severity: "note",
				message: `The project was registered at ${relocate.path}, whose folder is gone; its registration now points at ${real}.`,
			});
		}
		return success({
			registration: added.value,
			relocated: added.value === "relocated" && relocate !== null ? { from: relocate.path } : null,
			runtime: {
				import: (imported.inserted ? "imported" : "kept") as RestoreImport,
				epoch: imported.epoch,
				dropped: rows.dropped,
			},
		});
	});
	if (!done.ok) return done;

	// The project as registered now.
	const entryNow = (await ports.registry.read()).entries.find((each) => each.uid === uid);
	if (entryNow === undefined) {
		return failure("internal", `The restored project ${uid} isn't registered after the restore.`, {
			details: { uid, path: real },
		});
	}
	const { project } = await viewRegistered(ports, entryNow);

	// Step 7 in this process: only whether the key is this machine's or already trusted; a person trusts it in the CLI.
	const trust = await trustOf(ports, checked, uid);

	// Step 8: the agent profiles the rows name.
	const profiles = await addProfiles(ports, checked, warnings);

	// Step 9: the project's index.
	const rebuilt = await rebuildIndex(
		{ content: ports.content, index: ports.index, clock: ports.clock },
		[project],
		true,
	);
	const counted = rebuilt.ok
		? rebuilt.value.projects.find((each) => each.project.uid === uid)
		: null;
	if (!rebuilt.ok) {
		warnings.push({
			code: "index.bypassed",
			severity: "warning",
			message: `The project's index wasn't rebuilt: ${rebuilt.error.message} Run \`shipfr index rebuild\` in it.`,
		});
	}

	// Step 10: one activity entry, once the import is done, unless an earlier run recorded it (a run killed after
	// registering never did).
	if (await restoredEntryDue(ports, uid, done.value)) {
		publish(ports.events, {
			kind: "project.restored",
			origin: "shipfr",
			project: { uid, key: project.key, path: project.path },
			issue: null,
			revision: project.descriptor.revision,
			fields: null,
			...(ask.actor === null ? {} : { actor: ask.actor }),
			restore: {
				backup_created_at: manifest.created_at,
				shipfr_version: manifest.shipfr_version,
			},
		});
	}

	const answer = await answerOf(ports, checked, ask, real, {
		checksOnly: false,
		bound: boundOf(project),
		seen: carriedSeen(checked),
		files,
		registration: done.value.registration,
		relocated: done.value.relocated,
		runtime: done.value.runtime,
		trust,
		project,
		index: counted === null || counted === undefined ? null : counted.issues + counted.documents,
		profiles,
	});
	warnings.push(...linkWarnings(answer.links), ...sealWarnings(answer, checked.path));
	return success(answer, warnings);
}

/**
 * `--verify` (ADR 0032): the project registered under the backup's UID, read against the backup at any later time.
 * Every content file is read once, for its SHA-256 and its identity. Writes nothing; a loss is `restore.differences`
 * with the whole report in `details.report`.
 */
async function verifyRestored(
	ports: RestorePorts,
	ask: RestoreAsk,
	checked: CheckedBackup,
): Promise<Outcome<BackupRestored>> {
	const { manifest } = checked;
	const uid = manifest.project.uid;
	const entry = (await ports.registry.read()).entries.find((each) => each.uid === uid);
	if (entry === undefined) {
		return failure(
			"project.not_registered",
			`The backup's project (uid ${uid}) isn't registered here, so there is no restore to verify.`,
			{
				hint: "Restore it first with `shipfr backup restore <file>`, then verify.",
				details: { uid, path: checked.path },
			},
		);
	}
	// A target the caller names must be where the project is registered.
	if (ask.target.kind === "into" || ask.target.folder !== undefined) {
		const path = await targetOf(ports, ask.target, manifest.root);
		if (!path.ok) return path;
		const real = (await ports.content.resolveDirectory(path.value, ".")) ?? path.value;
		if (real !== entry.path) {
			return failure(
				"invalid_input",
				`The backup's project is registered at ${entry.path}, not ${path.value}.`,
				{
					hint: "Verify without --into or folder: the project registered under the backup's UID is read.",
					details: { uid, path: path.value, registered: entry.path },
				},
			);
		}
	}
	const { project } = await viewRegistered(ports, entry);
	const warnings: Diagnostic[] = [];
	const seen = await readTarget(ports, checked, project.path);
	const answer = await answerOf(ports, checked, ask, project.path, {
		checksOnly: false,
		bound: boundOf(project),
		seen,
		files: "present",
		registration: "already_registered",
		relocated: null,
		runtime: await importDone(ports, uid, warnings),
		trust: await trustOf(ports, checked, uid),
		project,
		index: null,
		profiles: { added: [], kept: [] },
	});
	if (!answer.ok) {
		return failure(
			"restore.differences",
			`The restored project at ${project.path} differs from the backup: ${problemsOf(answer).join("; ")}. Nothing was written.`,
			{
				hint: "The report lists each loss. Links to other projects or repositories resolve once those are restored or bound here; a file edited by hand since the restore shows here too.",
				details: { report: answer },
			},
		);
	}
	return success(answer, warnings);
}

/** What made a report not ok, in words, for `restore.differences`' message. */
function problemsOf(report: BackupRestored): string[] {
	const problems: string[] = [];
	const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
	if ((report.identity?.differ.length ?? 0) > 0) {
		problems.push(
			count(report.identity?.differ.length ?? 0, "identity differs", "identities differ"),
		);
	}
	if (report.files.missing.length > 0) {
		problems.push(count(report.files.missing.length, "file missing", "files missing"));
	}
	if (report.files.changed.length > 0) {
		problems.push(count(report.files.changed.length, "file changed", "files changed"));
	}
	if (report.links.missing.length > 0) {
		problems.push(count(report.links.missing.length, "link missing", "links missing"));
	}
	const lost = report.seals.lost.filter((each) => each.why !== "not_trusted").length;
	if (lost > 0)
		problems.push(count(lost, "approval no longer verified", "approvals no longer verified"));
	if (report.runtime.import === "skipped") problems.push("the runtime rows were never imported");
	if (report.runtime.carried_live > 0) {
		problems.push(count(report.runtime.carried_live, "carried claim live", "carried claims live"));
	}
	return problems;
}

/**
 * The restored folder against the backup: each content file missing, or with another SHA-256, and each Markdown
 * file's identity as read now. A Markdown file is read once for both; any other is only hashed.
 */
async function readTarget(
	ports: RestorePorts,
	checked: CheckedBackup,
	root: string,
): Promise<Seen> {
	const { restore } = ports.backup;
	const missing: string[] = [];
	const changed: string[] = [];
	const unread: string[] = [];
	const identities = new Map<string, FileIdentity>();
	for (const file of checked.files) {
		if (/\.(md|markdown)$/i.test(file.path)) {
			// As large as the backup's copy, or as any limits.document_bytes lets ShipFR read (ADR 0033).
			const cap = Math.max(file.size, LIMIT_SPECS.document_bytes.max);
			const read = await restore.read(root, file.path, cap);
			if (read.kind === "missing") {
				missing.push(file.path);
				continue;
			}
			if (read.kind === "too_large") {
				// Grown past its backup copy and past what ShipFR reads as a record: changed, unread, and standing on the
				// backup's identity, so links to it and its handoff still find it.
				changed.push(file.path);
				unread.push(file.path);
				const kept = checked.identities.get(file.path);
				if (kept !== undefined) identities.set(file.path, kept);
				continue;
			}
			const { bytes } = read;
			if (digestOf(bytes) !== file.sha256) changed.push(file.path);
			const identity = identityOf(file.path, bytes);
			if (identity !== null) identities.set(file.path, identity);
			continue;
		}
		const hash = await restore.hash(root, file.path);
		if (hash === null) missing.push(file.path);
		else if (hash !== file.sha256) changed.push(file.path);
	}
	return { missing, changed, identities, unread };
}

/** After a dry run or an apply, the target holds the backup's bytes: those step 1 read, or the ones written and hashed. */
function carriedSeen(checked: CheckedBackup): Seen {
	return { missing: [], changed: [], identities: checked.identities, unread: [] };
}

/** The repository keys a project binds on this machine. */
function boundOf(project: ProjectDetail | null): ReadonlySet<string> {
	return new Set(
		(project?.repositories ?? [])
			.filter((repository) => repository.local !== null)
			.map((repository) => repository.key),
	);
}

/** At most this many `restore.link_missing` warnings; the report lists every one. */
const LINK_WARNINGS_MAX = 20;

/** `restore.link_missing` for each link that resolved on the source and doesn't here, the first 20 and a count. */
function linkWarnings(links: RestoreLinks): Diagnostic[] {
	const warnings: Diagnostic[] = links.missing.slice(0, LINK_WARNINGS_MAX).map((link) => ({
		code: "restore.link_missing",
		severity: "warning",
		message: `${printable(link.from)} links ${linkTarget(link)} (${link.kind}), which resolved on the source and doesn't here: ${LINK_WHY[link.why]}.`,
	}));
	const more = links.missing.length - LINK_WARNINGS_MAX;
	if (more > 0) {
		warnings.push({
			code: "restore.link_missing",
			severity: "warning",
			message: `${more} more ${more === 1 ? "link" : "links"} resolved on the source and don't here: the report lists each.`,
		});
	}
	return warnings;
}

/** A link's target in a message, escaped. */
function linkTarget(link: RestoreLinkMissing): string {
	return typeof link.to === "string"
		? printable(link.to)
		: `${printable(link.to.issue_uid)} of project ${printable(link.to.project_uid)}`;
}

const LINK_WHY: Readonly<Record<RestoreLinkMissing["why"], string>> = {
	not_registered: "its project isn't registered here",
	unavailable: "its project is registered here and can't be read",
	archived: "its project is archived here",
	not_bound: "the repository isn't bound here",
	not_in_backup: "the backup doesn't hold it",
	missing: "it isn't here",
};

/**
 * Whether step 10 owes the project's `project.restored` entry. Always when this run registered or relocated it. On a
 * rerun whose import an earlier run did (killed before step 10), only when the log holds no such entry of the project
 * as new as that import's epoch row, so the earlier restores' entries never count and the rerun never adds a second.
 * A log that can't be read gets the entry only from the run that registered the project.
 */
async function restoredEntryDue(
	ports: RestorePorts,
	uid: string,
	done: {
		readonly registration: RestoreRegistration;
		readonly runtime: { readonly import: RestoreImport };
	},
): Promise<boolean> {
	if (done.registration === "registered" || done.registration === "relocated") return true;
	if (done.runtime.import !== "done") return false;
	const runtime = await ports.runtime.readExecutions(uid);
	const imported = runtime.kind === "read" ? runtime.epoch.rotatedAt : null;
	if (imported === null) return false;
	const read = await ports.activity
		?.read({ projects: [uid], kinds: ["project.restored"], limit: 1 })
		.catch(() => null);
	if (read === undefined || read === null || read.kind === "unavailable") return false;
	if (read.kind === "missing") return true;
	// The newest entry first; whole seconds, as the log and the epoch row may keep different precision.
	const second = (at: string): number => Math.floor(Date.parse(at) / 1000);
	const newest = read.records[0];
	return newest === undefined || second(newest.at) < second(imported);
}

/** `restore.runtime_conflict`: the backup's executions name UIDs this machine holds for another project. */
function runtimeConflict<T>(
	checked: CheckedBackup,
	taken: readonly { readonly uid: string; readonly project_uid: string }[],
): Outcome<T> {
	const first = taken[0];
	return failure(
		"restore.runtime_conflict",
		`The backup's execution ${first?.uid} is already recorded here for another project (uid ${first?.project_uid}), so its runtime rows can't be imported. Nothing was written.`,
		{
			hint: "Execution UIDs are unique, so this backup's rows were copied from another project's. Restore it on a machine without that project, or make a new backup on the machine that has the project.",
			details: {
				path: checked.path,
				executions: taken
					.slice(0, 50)
					.map((each) => ({ uid: each.uid, project_uid: each.project_uid })),
				count: taken.length,
			},
		},
	);
}

/** Step 2's path: `--into` as given, or `<home>/<folder>`, the folder a name directly in the home. */
async function targetOf(
	ports: RestorePorts,
	target: RestoreTarget,
	root: string,
): Promise<Outcome<string>> {
	if (target.kind === "into") return success(target.path);
	const folder = target.folder ?? root;
	if (!isHomeFolderName(folder)) {
		return failure(
			"invalid_input",
			`The folder "${folder}" must be one folder name of 1 to 64 characters, not starting with "." and without / or \\.`,
			{
				hint:
					target.folder === undefined
						? "Name a folder in the home to restore into."
						: "Name one folder directly in the home.",
				details: { folder },
			},
		);
	}
	const located = await locateHome(ports);
	if (!located.ok) return located;
	const { listing, location } = located.value;
	if (listing.kind === "not_a_folder") {
		return failure("invalid_input", `The home ${location.path} is not a folder.`, {
			hint: "Point the home at a folder with `shipfr home set <path>`.",
			details: { path: location.path, reason: "not_a_folder" },
		});
	}
	return success(childPath(listing.real, folder));
}

/**
 * Step 2's check: true when the target holds exactly the content part's files (an earlier run of this restore), false
 * when nothing is there; `conflict.folder_exists` for anything else, naming what differs.
 */
async function filesAt(
	restore: RestoreFolders,
	target: string,
	checked: CheckedBackup,
): Promise<Outcome<boolean>> {
	const state = await restore.inspect(target);
	if (state.kind === "missing") return success(false);
	if (state.kind === "other") return folderExists(target, [], "it isn't a folder");
	const wanted = new Map(checked.files.map((file) => [file.path, file]));
	const differ: string[] = [];
	for (const entry of state.entries) {
		const file = wanted.get(entry.path) ?? wanted.get(entry.path.normalize("NFC"));
		if (file === undefined || entry.kind !== "file" || entry.size !== file.size)
			differ.push(entry.path);
	}
	const found = new Set(state.entries.map((entry) => entry.path.normalize("NFC")));
	for (const path of wanted.keys()) if (!found.has(path.normalize("NFC"))) differ.push(path);
	if (differ.length === 0) {
		for (const file of checked.files) {
			if ((await restore.hash(target, file.path)) !== file.sha256) differ.push(file.path);
		}
	}
	if (differ.length === 0) return success(true);
	return folderExists(
		target,
		differ,
		state.entries.length === 0 ? "it is an empty folder" : "it holds other files than the backup's",
	);
}

function folderExists<T>(target: string, differ: readonly string[], why: string): Outcome<T> {
	const sorted = [...new Set(differ)].sort(compare);
	return failure(
		"conflict.folder_exists",
		`${target} already exists, and a restore never writes into a folder that holds anything (${why}). Nothing was written.`,
		{
			hint: "Restore into a new folder: give another --into or --folder, or move the folder aside.",
			details: { path: target, differ: sorted.slice(0, 50), differ_count: sorted.length },
		},
	);
}

/**
 * Step 3: the UID's registration here. At this target: an earlier run. Elsewhere with its folder there: refused, a
 * copy. Elsewhere with its folder gone: relocated in step 6. A registration of another project at the target refuses.
 */
async function registrationOf(
	ports: RestorePorts,
	uid: string,
	target: string,
	present: boolean,
): Promise<Outcome<{ entry: RegistryEntry | null; relocate: RegistryEntry | null }>> {
	const { entries } = await ports.registry.read();
	const real = present
		? ((await ports.content.resolveDirectory(target, ".")) ?? target)
		: await realOf(ports, target);
	const entry = entries.find((each) => each.uid === uid) ?? null;
	const holder = entries.find((each) => each.path === real && each.uid !== uid);
	if (holder !== undefined) return pathRegistered(real, holder);
	if (entry === null || entry.path === real) return success({ entry, relocate: null });
	const old = await checkOldPath(ports.content, entry, real);
	if (old.kind === "moved") return success({ entry, relocate: entry });
	const error: ShipfrError = movedError({ uid, key: null }, entry, real, old);
	return {
		ok: false,
		error: {
			...error,
			message: `${error.message} A restore never makes a second copy of a project on one machine. Nothing was written.`,
			hint: `Unregister it first (\`shipfr project unregister\`) and restore again, or restore it on another machine.`,
		},
	};
}

/** A target's path as the registry records paths: its parent's real path and its name. */
async function realOf(ports: RestorePorts, target: string): Promise<string> {
	const parent = parentOf(target);
	const name = target.slice(parent.length).replace(/^[/\\]+/, "");
	const real = await ports.content.resolveDirectory(parent, ".");
	return real === null || name === "" ? target : childPath(real, name);
}

/** How many names a refusal's message spells out; `details` has them all. */
const NAMES_SHOWN = 10;

function listed(names: readonly string[]): string {
	const more = names.length - NAMES_SHOWN;
	return `${names.slice(0, NAMES_SHOWN).join("; ")}${more > 0 ? `; and ${more} more (--json lists them all)` : ""}`;
}

/** The refusal for names the disk can't tell apart: `details.paths` is the first pair, `details.pairs` every one. */
function collide(backup: string, collisions: CheckedBackup["collisions"]): Outcome<null> {
	const [first] = collisions;
	if (first === undefined) return success(null);
	const pairs = collisions.map(
		({ paths: [a, b] }) => `${JSON.stringify(a)} and ${JSON.stringify(b)}`,
	);
	return invalidBackup(
		backup,
		"name_collision",
		first.paths[0],
		first.kind,
		`this ${first.kind === "case" ? "case-insensitive" : "normalising"} disk can't tell apart ${listed(pairs)}`,
		{ paths: first.paths, pairs: collisions.map((each) => each.paths) },
	);
}

/**
 * Before step 4, in the dry run and the apply alike: every name the target's system can't hold as it is, refused
 * together and before anything is written. None is ever restored under another name: links to it, a rerun and `--verify`
 * all go by the backup's own.
 */
async function checkNames(
	restore: RestoreFolders,
	checked: CheckedBackup,
	target: string,
	warnings: Diagnostic[],
): Promise<Outcome<null>> {
	const held = await restore.names(target);
	const folder = target.slice(parentOf(target).length).replace(/^[/\\]+/, "");
	const own = held.windows ? windowsNameProblem(folder) : null;
	if (own !== null) {
		return failure(
			"invalid_input",
			`The project can't be restored into ${target}: ${own}. Nothing was written.`,
			{
				hint: "Give another folder with `--into <folder>`.",
				details: { path: target, problem: "windows_name" },
			},
		);
	}
	const { windows, collisions, unsure } = namesNotHeld(checked, held);
	const [first] = windows;
	if (first !== undefined) {
		return invalidBackup(
			checked.path,
			"name_not_held",
			first.path,
			"windows_name",
			`Windows can't hold ${windows.length === 1 ? "one of its names" : `${windows.length} of its names`}: ${listed(windows.map(({ path, why }) => `${JSON.stringify(path)} (${why})`))}`,
			{ paths: windows.map((each) => each.path), pairs: collisions.map((each) => each.paths) },
		);
	}
	for (const { kind, paths } of unsure) {
		warnings.push({
			code: "backup.name_collision",
			severity: "warning",
			message: `${JSON.stringify(paths[0])} and ${JSON.stringify(paths[1])} differ only in ${kind === "case" ? "case" : "Unicode normalisation"}. A dry run can't tell whether this disk holds both; the restore checks first, and refuses before it writes the project if it doesn't.`,
		});
	}
	return collide(checked.path, collisions);
}

/** Step 4: every file into a hidden temporary folder beside the target, then one rename to it. */
async function writeFiles(
	ports: RestorePorts,
	checked: CheckedBackup,
	archive: BackupArchive,
	target: string,
): Promise<Outcome<null>> {
	const { restore } = ports.backup;
	const staging = await restore.stage(target);
	try {
		for (const collision of checked.collisions) {
			if (!(await staging.tellsApart(collision.kind))) {
				await staging.discard();
				return collide(checked.path, [collision]);
			}
		}
		for (const folder of checked.folders) await staging.folder(folder);
		for (const file of checked.files) {
			const bytes = await archive.read(file.entry, file.size);
			const written = await staging.file(file.path, bytes, file.entry.modifiedAt);
			if (written !== file.sha256) {
				await staging.discard();
				return invalidBackup(
					checked.path,
					"bad_checksum",
					`${checked.manifest.root}/${file.path}`,
					"sha256",
					`${file.path} read back with another SHA-256 than its manifest gives`,
				);
			}
		}
		ports.backup.restoreStep?.("files");
		const committed = await staging.commit();
		if (committed === "exists") {
			return folderExists(target, [], "it appeared while the restore wrote its files");
		}
		ports.backup.restoreStep?.("rename");
		return success(null);
	} catch (error) {
		await staging.discard();
		throw error;
	}
}

/** Execution rows whose file is in the content part, and the ones dropped (ADR 0032, call 11). */
function droppedRows(checked: CheckedBackup): {
	kept: CheckedBackup["runtime"]["executions"];
	dropped: RestoreDroppedRow[];
} {
	const paths = new Set(checked.files.map((file) => file.path));
	const dropped: RestoreDroppedRow[] = [];
	const kept = checked.runtime.executions.filter((row) => {
		const file = String(row.file);
		if (paths.has(file)) return true;
		dropped.push({ table: "executions", uid: String(row.uid), file });
		return false;
	});
	return { kept, dropped };
}

/** Whether this machine's store has any claim, execution or epoch row of the project. */
async function hasRows(ports: RestorePorts, uid: string): Promise<boolean> {
	const read = await ports.runtime.readExecutions(uid);
	if (read.kind !== "read") return false;
	return read.executions.length > 0 || read.claims.size > 0 || read.epoch.epoch > 1;
}

/**
 * Steps 5 and 6 skipped (registered at the target): the import ran in an earlier run when the epoch row says the
 * restore moved it; otherwise it never ran, and `restore.import_skipped` says what to do.
 */
async function importDone(
	ports: RestorePorts,
	uid: string,
	warnings: Diagnostic[],
): Promise<{ import: RestoreImport; epoch: null }> {
	const read = await ports.runtime.readExecutions(uid);
	if (
		read.kind === "read" &&
		read.epoch.by === RESTORE_ROTATED_BY &&
		read.epoch.reason === "reset"
	) {
		return { import: "done", epoch: null };
	}
	warnings.push({
		code: "restore.import_skipped",
		severity: "warning",
		message:
			"The project was registered here before the restore imported its runtime rows, so they weren't imported and its claim epoch didn't move on: a claim this machine held on it may still be live. Run `shipfr project reset-claims` to end every old claim now, or `shipfr project unregister` and this same restore again to import the rows too. (A `project reset-claims` after a finished restore also reads as this: the epoch row keeps no history.)",
	});
	return { import: "skipped", epoch: null };
}

/** Step 6: registers the folder as `project add` does, or moves the UID's entry whose folder is gone. */
async function register(
	ports: RestorePorts,
	checked: CheckedBackup,
	root: string,
	relocateFrom: string | null,
): Promise<Outcome<RestoreRegistration>> {
	const uid = checked.manifest.project.uid;
	const here = await ports.git.inspect(root);
	const git =
		here.kind === "worktree" && here.branch !== null
			? { common_dir: here.commonDir, branch: here.branch }
			: undefined;
	const archived = checked.manifest.registry.archived_at;
	const decision = await ports.registry.update((current): RegistryDecision => {
		const same = current.entries.find((each) => each.uid === uid);
		if (same !== undefined && same.path === root) return { kind: "keep", entry: same };
		const holder = current.entries.find((each) => each.path === root);
		if (holder !== undefined) return { kind: "refuse", error: pathRegistered(root, holder).error };
		if (same !== undefined) {
			if (same.path !== relocateFrom) {
				return {
					kind: "refuse",
					error: movedError({ uid, key: null }, same, root, { kind: "moved", state: "missing" }),
				};
			}
			const { git: _old, ...rest } = same;
			return {
				kind: "move",
				entry: { ...rest, path: root, ...(git === undefined ? {} : { git }) },
			};
		}
		return {
			kind: "add",
			entry: {
				uid,
				path: root,
				added_at: wholeSeconds(ports.clock.now()),
				...(git === undefined ? {} : { git }),
				...(archived === null ? {} : { archived_at: archived }),
			},
		};
	});
	if (decision.kind === "refuse") return { ok: false, error: decision.error };
	if (decision.kind === "keep") return success("already_registered");
	return success(decision.kind === "move" ? "relocated" : "registered");
}

/** What this process knows of the key's trust: this machine's own, already trusted for the project, or not. */
async function trustOf(
	ports: RestorePorts,
	checked: CheckedBackup,
	uid: string,
): Promise<RestoreKeyTrust> {
	const { key_id: keyId, included } = checked.manifest.review_key;
	if (!included || keyId === null) return "not_included";
	const own = await ports.backup.key.readKey().catch(() => ({ kind: "none" }) as const);
	if (own.kind === "read" && own.keyId === keyId) return "own_key";
	const record = await ports.backup.trusted.read(keyId);
	if (record?.projects.some((project) => project.uid === uid) === true) return "already_trusted";
	return "not_trusted";
}

/** Step 8: each profile the rows name that this machine lacks is added; one that differs keeps this machine's. */
async function addProfiles(
	ports: RestorePorts,
	checked: CheckedBackup,
	warnings: Diagnostic[],
): Promise<{ added: string[]; kept: string[] }> {
	const added: string[] = [];
	const kept: string[] = [];
	for (const agent of checked.runtime.agents) {
		const profile = {
			name: agent.name,
			client: agent.client ?? null,
			notes: agent.notes ?? null,
			added_at: agent.added_at,
		};
		const decided = await ports.agents.update((current) => {
			const here = current.agents.find((each) => each.name === agent.name);
			if (here === undefined) return { kind: "add", agent: profile };
			return {
				kind: "refuse",
				error: {
					code: "conflict.agent_exists",
					message: "",
					details: { same: here.client === profile.client && here.notes === profile.notes },
				},
			};
		});
		if (decided.kind === "add") {
			added.push(agent.name);
			continue;
		}
		if (decided.kind === "refuse" && decided.error.details?.same === false) {
			kept.push(agent.name);
			warnings.push({
				code: "restore.profile_kept",
				severity: "warning",
				message: `The agent profile ${agent.name} differs from this machine's, which is kept.`,
			});
		}
	}
	return { added, kept };
}

/** What the target holds, as the report reads it. */
interface Seen {
	/** Content files missing here, or with another SHA-256: empty after a dry run or an apply. */
	readonly missing: readonly string[];
	readonly changed: readonly string[];
	/** Each Markdown file's identity here. */
	readonly identities: ReadonlyMap<string, FileIdentity>;
	/** Markdown files too large to read for their identity: changed, and left out of the identity check. */
	readonly unread: readonly string[];
}

/** The part of the answer every mode shares. */
interface Done {
	/** Apply's dry-run pre-check, whose answer is dropped: no report, no link audit. */
	readonly checksOnly: boolean;
	readonly bound: ReadonlySet<string>;
	readonly seen: Seen;
	readonly files: RestoreFilesState;
	readonly registration: RestoreRegistration;
	readonly relocated: { readonly from: string } | null;
	readonly runtime: {
		readonly import: RestoreImport;
		readonly epoch: { readonly before: number; readonly after: number } | null;
		readonly dropped?: readonly RestoreDroppedRow[];
	};
	readonly trust: RestoreKeyTrust;
	readonly project: ProjectDetail | null;
	readonly index: number | null;
	readonly profiles: { readonly added: readonly string[]; readonly kept: readonly string[] };
}

async function answerOf(
	ports: RestorePorts,
	checked: CheckedBackup,
	ask: RestoreAsk,
	target: string,
	done: Done,
): Promise<BackupRestored> {
	const { manifest } = checked;
	const uid = manifest.project.uid;
	const dropped = done.runtime.dropped ?? droppedRows(checked).dropped;
	const kept = checked.runtime.executions.length - dropped.length;
	const seals =
		done.project === null || done.checksOnly
			? { verified_at_source: verifiedAtSource(checked).length, verified_here: 0, lost: [] }
			: await sealsHere(ports, checked, done.project, done.trust);
	const { seen } = done;
	const missing = new Set(seen.missing);
	const hereFiles = checked.files.filter((file) => !missing.has(file.path));
	// A picture its mounts keep out of the backup was left out by the person's choice: `not_carried` names it with why,
	// and it is no link this restore lost.
	const keptOut = new Set(
		checked.content.skipped.filter((file) => file.reason === "excluded").map((file) => file.path),
	);
	const carriedLinks = manifest.links.filter(
		(link) => link.kind !== "image" || typeof link.to !== "string" || !keptOut.has(link.to),
	);
	const links = done.checksOnly
		? resolveOnTarget([], {
				here: holdingOf([], new Map()),
				carried: holdingOf([], new Map()),
				bound: done.bound,
				other: new Map(),
			})
		: resolveOnTarget(carriedLinks, {
				here: holdingOf(hereFiles, seen.identities),
				carried: holdingOf(checked.files, checked.identities),
				bound: done.bound,
				other: await readOtherProjects(ports, uid, carriedLinks),
			});
	const identity =
		done.project === null || done.checksOnly
			? null
			: compareIdentity(
					{ uid, key: checked.descriptor.key },
					{ uid: done.project.uid, key: done.project.key },
					checked.identities,
					seen.identities,
					new Set([...seen.missing, ...seen.unread]),
				);
	const read = done.project === null ? null : await ports.runtime.readExecutions(uid);
	const live =
		read === null
			? { live: 0, carried: 0 }
			: carriedLive(read, checked.runtime.claims, ports.clock.now().getTime());
	const executions =
		done.project === null || done.checksOnly ? [] : await executionsOf(ports, done.project);
	const handoffs =
		done.project === null || done.checksOnly
			? null
			: await handoffsOf(ports, done.project, seen, executions, read);
	const ok = reportOk({
		identity,
		files: seen,
		links,
		lost: seals.lost,
		import: done.runtime.import,
		carriedLive: live.carried,
	});
	return {
		mode: ask.mode,
		backup: {
			path: checked.path,
			created_at: manifest.created_at,
			shipfr_version: manifest.shipfr_version,
			root: manifest.root,
			review_key: manifest.review_key,
		},
		project: {
			uid,
			key: checked.descriptor.key,
			name: checked.descriptor.name,
			path: done.project?.path ?? target,
		},
		target: done.project?.path ?? target,
		files: {
			state: done.files,
			count: checked.files.length,
			missing: [...seen.missing],
			changed: [...seen.changed],
		},
		identity,
		registration: done.registration,
		relocated: done.relocated,
		runtime: {
			import: done.runtime.import,
			claims: checked.runtime.claims.length,
			executions: kept,
			dropped,
			epoch: done.runtime.epoch,
			live_claims: live.live,
			carried_live: live.carried,
			executions_by_state: byState(executions.map((row) => row.state)),
			left_out: manifest.left_out,
		},
		review_key: {
			...manifest.review_key,
			trust: done.trust,
			reviews:
				done.trust === "not_included"
					? 0
					: seals.verified_here > 0 && done.trust !== "not_trusted"
						? seals.verified_here
						: verifiedAtSource(checked).length,
		},
		seals,
		profiles: { added: [...done.profiles.added], kept: [...done.profiles.kept] },
		index: done.index === null ? null : { entries: done.index },
		bindings: manifest.bindings.filter(isRepositoryKey).map((key) => ({
			key,
			command: `shipfr project bind ${key} <path to its checkout>`,
		})),
		links,
		attachments: attachmentsOf(
			checked.files,
			checked.content.skipped,
			manifest.links,
			seen.missing,
			seen.changed,
		),
		handoffs,
		ok,
	};
}

/** Every execution of the project here, with its state, read a page at a time. */
async function executionsOf(
	ports: RestorePorts,
	project: ProjectDetail,
): Promise<ExecutionSummary[]> {
	const rows: ExecutionSummary[] = [];
	let cursor: string | undefined;
	for (;;) {
		const page = await listExecutions(readPorts(ports), project, {
			limit: EXECUTION_LIST_MAX,
			...(cursor === undefined ? {} : { cursor }),
		});
		if (!page.ok) return rows;
		rows.push(...page.value.executions);
		if (page.value.next_cursor === null) return rows;
		cursor = page.value.next_cursor;
	}
}

function readPorts(ports: RestorePorts): Parameters<typeof listExecutions>[0] {
	return {
		content: ports.content,
		claims: { reader: ports.runtime, clock: ports.clock },
		seals: ports.seals,
		git: ports.git,
	};
}

/**
 * ADR 0032's `handoffs`: each execution whose file here records no end, its state, whether its last handoff reads,
 * whether its issue can be claimed now, and the commands to go on.
 */
async function handoffsOf(
	ports: RestorePorts,
	project: ProjectDetail,
	seen: Seen,
	executions: readonly ExecutionSummary[],
	read: Awaited<ReturnType<RestorePorts["runtime"]["readExecutions"]>> | null,
): Promise<RestoreHandoff[]> {
	const rows = new Map(executions.map((row) => [row.file, row]));
	const issues = new Map<string, string | null>();
	for (const identity of seen.identities.values()) {
		if (identity.path.startsWith(".shipfr/issues/") && identity.uid !== null) {
			issues.set(identity.uid, identity.id);
		}
	}
	const time = { now: ports.clock.now().getTime(), stepped: false };
	const handoffs: RestoreHandoff[] = [];
	const open = [...seen.identities.values()]
		.filter((identity) => identity.open)
		.sort((a, b) => compare(a.path, b.path));
	for (const identity of open) {
		const row = rows.get(identity.path);
		const issueUid = identity.issueUid;
		const issueId = row?.issue.id ?? (issueUid === null ? null : (issues.get(issueUid) ?? null));
		const shown =
			row === undefined
				? null
				: await showExecution(readPorts(ports), project, { ref: row.id, limit: 1 });
		const claim =
			issueUid === null || read?.kind !== "read" ? undefined : read.claims.get(issueUid);
		const held =
			claim !== undefined && read?.kind === "read" && isLive(claim, time, read.epoch.epoch);
		handoffs.push({
			execution: { uid: identity.uid, id: identity.id ?? row?.id ?? null, file: identity.path },
			issue: { uid: issueUid, id: issueId },
			state: row?.state ?? null,
			last_handoff: shown?.ok === true && shown.value.last_handoff !== null,
			claimable: issueUid !== null && issues.has(issueUid) && !held,
			commands: handoffCommands(issueId),
		});
	}
	return handoffs;
}

/** The reviews and request resolutions the backup carried as verified. */
export function verifiedAtSource(checked: CheckedBackup): CheckedBackup["manifest"]["seals"] {
	return checked.manifest.seals.filter((seal) => seal.seal === "verified");
}

/** How each review verified on the source checks in the restored folder (ADR 0032's `seals`). */
async function sealsHere(
	ports: RestorePorts,
	checked: CheckedBackup,
	project: ProjectDetail,
	trust: RestoreKeyTrust,
): Promise<BackupRestored["seals"]> {
	const wanted = verifiedAtSource(checked);
	const hashes = new Map(checked.files.map((file) => [file.path, file.sha256]));
	const lost: RestoreSealLost[] = [];
	let verified = 0;
	for (const seal of wanted) {
		const name = seal.path.slice(seal.path.lastIndexOf("/") + 1);
		const review = seal.path === `${REVIEWS_FOLDER}/${name}`;
		const resolution = seal.path === `${REQUESTS_FOLDER}/${name}`;
		const read = review
			? await ports.content.readReviewFile(project.path, name)
			: resolution
				? await ports.content.readRequestFile(project.path, name)
				: ({ kind: "missing" } as const);
		if (read.kind !== "read") {
			lost.push({ path: seal.path, id: seal.id, why: "missing" });
			continue;
		}
		if (read.source.revision !== `sha256:${hashes.get(seal.path) ?? ""}`) {
			lost.push({ path: seal.path, id: seal.id, why: "changed" });
			continue;
		}
		const viewed = review
			? await viewReview(name, read, project, ports.seals)
			: await viewResolutionFile(name, read, project, ports.seals);
		if (viewed === null || !viewed.valid) {
			lost.push({ path: seal.path, id: seal.id, why: "invalid" });
			continue;
		}
		if (viewed.unverified === null) {
			verified += 1;
			continue;
		}
		const why: RestoreSealLost["why"] =
			trust === "not_trusted"
				? "not_trusted"
				: trust === "not_included"
					? "no_key"
					: viewed.unverified === "bad_seal"
						? "bad_seal"
						: "no_key";
		lost.push({ path: seal.path, id: seal.id, why });
	}
	return {
		verified_at_source: wanted.length,
		verified_here: verified,
		lost: lost.sort((a, b) => compare(a.path, b.path)),
	};
}

/** `restore.seal_unverified` for each review lost, with the command a person runs for an untrusted key. */
function sealWarnings(answer: BackupRestored, backup: string): Diagnostic[] {
	return answer.seals.lost.map((lost) => ({
		code: "restore.seal_unverified",
		severity: "warning",
		message:
			lost.why === "not_trusted"
				? `${lost.id ?? lost.path} was verified on the source and isn't here until a person trusts the backup's key at a terminal: \`shipfr backup trust ${quoteArg(backup)}\`.`
				: `${lost.id ?? lost.path} was verified on the source and isn't here (${lost.why}).`,
	}));
}

/** A path as one shell word, quoted only when it needs it. */
function quoteArg(path: string): string {
	return /^[A-Za-z0-9_./:@%+=-]+$/.test(path) ? path : `'${path.replace(/'/g, "'\\''")}'`;
}

/** A backup's text in a message: every C0 and C1 control, DEL, bidi and invisible mark as `\\uXXXX`. */
function printable(text: string): string {
	return text.replace(
		// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this escapes.
		/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}
