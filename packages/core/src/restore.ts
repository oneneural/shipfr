import {
	type BackupRestored,
	type Diagnostic,
	type Outcome,
	type ProjectDetail,
	REQUESTS_FOLDER,
	RESTORE_ROTATED_BY,
	REVIEWS_FOLDER,
	type RestoreDroppedRow,
	type RestoreFilesState,
	type RestoreImport,
	type RestoreKeyTrust,
	type RestoreMode,
	type RestoreRegistration,
	type RestoreSealLost,
	type ShipfrError,
} from "@shipfr/contracts";
import { pathRegistered, viewRegistered } from "./add-project.ts";
import { type CheckedBackup, checkBackup, invalidBackup } from "./backup-check.ts";
import { isLive } from "./claims.ts";
import { isHomeFolderName } from "./create-project.ts";
import { publish } from "./events.ts";
import { compare } from "./export-archive.ts";
import { childPath, locateHome, parentOf } from "./home.ts";
import { rebuildIndex } from "./index-admin.ts";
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
import { viewResolutionFile } from "./requests.ts";
import { viewReview } from "./reviews.ts";
import { wholeSeconds } from "./time.ts";

// `shipfr backup restore` (ADR 0032, SHIP-345.4), steps 1 to 6 and 8 to 10: the backup checked, a new folder written
// through a hidden temporary folder and one rename, the runtime rows imported with the claim epoch moved on, the
// folder registered, missing agent profiles added, the index rebuilt, and one `project.restored` activity entry. Each
// step finds its own work already done, so a restore stopped at any step is finished by running it again. Step 7, the
// key's trust, is only ever a person's at the CLI's terminal (`trust-key.ts`).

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
		const checked = await checkBackup(archive, ports.backup.importer.schema);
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
	const apply = ask.mode === "apply";
	const { restore } = ports.backup;
	const warnings: Diagnostic[] = [];

	// Step 2: the target. An apply holds the target's restore lock from here to its last step.
	const chosen = await targetOf(ports, ask.target, checked.manifest.root);
	if (!chosen.ok) return chosen;
	const target = chosen.value;
	if (!apply) return restoreAt(ports, ask, checked, archive, target, warnings);
	// A refusal writes nothing, not even the lock: the dry run's checks first, then again under the lock.
	const checks = await restoreAt(ports, { ...ask, mode: "dry_run" }, checked, archive, target, []);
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
): Promise<Outcome<BackupRestored>> {
	const { manifest } = checked;
	const uid = manifest.project.uid;
	const apply = ask.mode === "apply";
	const { restore } = ports.backup;
	const present = await filesAt(restore, target, checked);
	if (!present.ok) return present;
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
		return success(
			await answerOf(ports, checked, ask, target, {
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
		files,
		registration: done.value.registration,
		relocated: done.value.relocated,
		runtime: done.value.runtime,
		trust,
		project,
		index: counted === null || counted === undefined ? null : counted.issues + counted.documents,
		profiles,
	});
	warnings.push(...sealWarnings(answer, checked.path));
	return success(answer, warnings);
}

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
				const [a, b] = collision.paths;
				return invalidBackup(
					checked.path,
					"name_collision",
					a,
					collision.kind,
					`it holds ${JSON.stringify(a)} and ${JSON.stringify(b)}, which this ${collision.kind === "case" ? "case-insensitive" : "normalising"} volume can't tell apart`,
					{ paths: collision.paths },
				);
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

/** The part of the answer every mode shares. */
interface Done {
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
		done.project === null
			? { verified_at_source: verifiedAtSource(checked).length, verified_here: 0, lost: [] }
			: await sealsHere(ports, checked, done.project, done.trust);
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
		files: { state: done.files, count: checked.files.length },
		registration: done.registration,
		relocated: done.relocated,
		runtime: {
			import: done.runtime.import,
			claims: checked.runtime.claims.length,
			executions: kept,
			dropped,
			epoch: done.runtime.epoch,
			live_claims: done.project === null ? 0 : await liveClaims(ports, uid),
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
		bindings: manifest.bindings.map((key) => ({
			key,
			command: `shipfr project bind ${key} <path to its checkout>`,
		})),
	};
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
			? await viewReview(name, read, project.uid, ports.seals)
			: await viewResolutionFile(name, read, project.uid, ports.seals);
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

/** The project's claims live here now. */
async function liveClaims(ports: RestorePorts, uid: string): Promise<number> {
	const read = await ports.runtime.readExecutions(uid);
	if (read.kind !== "read") return 0;
	const time = { now: ports.clock.now().getTime(), stepped: false };
	let live = 0;
	for (const claim of read.claims.values()) if (isLive(claim, time, read.epoch.epoch)) live += 1;
	return live;
}

/** A backup's text in a message: every C0 and C1 control, DEL, bidi and invisible mark as `\\uXXXX`. */
function printable(text: string): string {
	return text.replace(
		// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this escapes.
		/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}
