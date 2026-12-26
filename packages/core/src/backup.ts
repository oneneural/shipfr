import {
	BACKUP_FORMAT_VERSION,
	BACKUP_KEY_NAME,
	BACKUP_KEY_NOTE,
	BACKUP_LEFT_OUT,
	BACKUP_MANIFEST_NAME,
	BACKUP_PART,
	BACKUP_RUNTIME_NAME,
	type BackupAgent,
	type BackupCreated,
	type BackupKeyState,
	type BackupLeftOut,
	type BackupLeftOutItem,
	type BackupList,
	type BackupListed,
	type BackupManifest,
	type BackupRuntime,
	type BackupSeal,
	type Diagnostic,
	type DocLink,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { parseSource } from "@shipfr/markdown";
import { entryNameProblem } from "./backup-names.ts";
import {
	type ContentPlan,
	changedError,
	checkLimits,
	compare,
	countsOf,
	digestOf,
	ENTRY_OVERHEAD,
	existsError,
	inShipfrFolder,
	type Planned,
	planContent,
	rootName,
	writeContent,
} from "./export-archive.ts";
import { auditLinks } from "./link-audit.ts";
import { listDocLinks } from "./link-problems.ts";
import { failure, success } from "./outcome.ts";
import { pathsOf } from "./paths.ts";
import type {
	AgentStore,
	ArchiveOpen,
	ArchiveSink,
	BackupPorts,
	ContentReader,
	MachinePaths,
	RegistryReader,
	ReviewSeals,
	RuntimeStore,
	SearchIndex,
	SourceRead,
} from "./ports.ts";
import { viewResolutionFile } from "./requests.ts";
import { viewReview } from "./reviews.ts";
import { isProjectKey } from "./values.ts";
import { checkProjectReadable } from "./writable.ts";

// `shipfr backup create` (ADR 0032, SHIP-345.3): the project's content part exactly as `export archive` writes it,
// and beside it `shipfr-backup/` with the backup's manifest, the project's runtime rows and, unless asked not to, the
// review key. The key's bytes go only into the `review.key` entry: never into an answer, a warning, an error or an
// event; only its fingerprint, `key_id`, is shown.

const encoder = new TextEncoder();

export interface BackupWorkPorts {
	readonly content: ContentReader;
	readonly registry: RegistryReader;
	readonly agents: Pick<AgentStore, "read">;
	readonly runtime: Pick<RuntimeStore, "peekInterruptedWrites">;
	readonly index: Pick<SearchIndex, "issueLinks" | "documentLinks">;
	readonly seals: ReviewSeals;
	readonly clock: { now(): Date };
	readonly backup: BackupPorts;
}

export interface BackupAsk {
	/** Put the review key in the backup. */
	readonly reviewKey: boolean;
	readonly dryRun: boolean;
	/** `--output`, absolute: only the CLI's process gives one. `backups/` otherwise. */
	readonly output?: string;
	/** What the name in `backups/` ends with after its stamp: `pre-upgrade` for an upgrade's snapshot (ADR 0032). */
	readonly suffix?: "pre-upgrade";
}

/** What a backup reads between pass 1 and pass 2: the runtime rows, the key and the open journal entries. */
interface RuntimeRows {
	readonly createdAt: string;
	readonly schema: number;
	readonly counts: BackupManifest["runtime"]["counts"];
	readonly runtimeBytes: Uint8Array;
	readonly key: Uint8Array | null;
	readonly reviewKey: BackupKeyState;
	readonly leftOut: readonly BackupLeftOut[];
}

/** What a backup makes from pass 1's bytes once pass 2 has held: backup.json and what it tells. */
interface RuntimePart {
	readonly manifest: BackupManifest;
	readonly manifestBytes: Uint8Array;
	readonly leaving: BackupCreated["links_leaving"];
	readonly warnings: readonly Diagnostic[];
}

export async function createBackup(
	ports: BackupWorkPorts,
	project: ProjectDetail,
	ask: BackupAsk,
): Promise<Outcome<BackupCreated>> {
	const readable = checkProjectReadable(project);
	if (!readable.ok) return readable;
	const named = checkRootName(project);
	if (!named.ok) return named;
	const { backup } = ports;

	// `--output` first, so an existing file or a folder that can't be written fails before any file is read.
	let opened: Target | null = null;
	if (!ask.dryRun && ask.output !== undefined) {
		const target = ask.output;
		const open = await backup.writer.open(target, { private: true });
		if (open.kind === "exists") return existsError(target, "backup");
		if (inShipfrFolder(pathsOf(ports.content), project, open.real)) {
			await open.sink.abort();
			return failure(
				"invalid_input",
				`${target} is inside the project's .shipfr folder, which holds only project files.`,
				{ hint: "Give --output a file outside .shipfr.", details: { path: target } },
			);
		}
		opened = { kind: "opened", path: target, opened: open };
	}
	try {
		const outcome = await backUp(ports, project, ask, opened);
		if (!outcome.ok && opened !== null) await opened.opened.sink.abort();
		return outcome;
	} catch (error) {
		if (opened !== null) await opened.opened.sink.abort();
		throw error;
	}
}

/**
 * The project folder's own name is every entry's first folder in the zip, so one a restore refuses can't be left out as
 * a file is: the backup is refused before anything is written, rather than made under a name the person never gave.
 */
function checkRootName(project: ProjectDetail): Outcome<null> {
	const root = rootName(project.path);
	const problem = entryNameProblem(`${root}/`);
	if (problem === null) return success(null);
	return failure(
		"invalid_input",
		`No backup was made: the project's folder is named ${JSON.stringify(root)}, a name a restore refuses, because in the backup it ${problem.why}.`,
		{
			hint: "Rename the folder, run `shipfr project relocate` in it, and make the backup again.",
			details: { path: project.path, problem: problem.problem },
		},
	);
}

/** Where a backup goes: an opened file and its path. */
interface Target {
	readonly kind: "opened";
	readonly path: string;
	readonly opened: Extract<ArchiveOpen, { kind: "opened" }>;
}

async function backUp(
	ports: BackupWorkPorts,
	project: ProjectDetail,
	ask: BackupAsk,
	given: Target | null,
): Promise<Outcome<BackupCreated>> {
	const { backup } = ports;
	// Pass 1: every file read and hashed, and the content part's manifest.
	const planned = await planContent(ports.content, backup.files, backup.version, project, true);
	if (!planned.ok) return changedFrom(planned, project);
	const plan = planned.value;

	// Between the passes, and only this: the runtime rows in one read transaction, with the key and the open journal
	// entries. The link audit, the seals and the manifest read pass 1's bytes, so they wait until pass 2 has held and
	// keep the window in which a change is export.changed short (ADR 0032).
	const rowsRead = await runtimeRows(ports, project, ask);
	if (!rowsRead.ok) return rowsRead;
	const rows = rowsRead.value;
	// The zip's limits without backup.json, before pass 2 writes anything; again with it below.
	const early = checkLimits<BackupCreated>(
		plan.root,
		plan.files,
		plan.folders,
		plan.manifestBytes.length,
		extraOf(rows, new Uint8Array()),
	);
	if (early !== null) return early;

	const finish = async (): Promise<RuntimePart | Outcome<BackupCreated>> => {
		const part = await finishPart(ports, project, rows, plan);
		const tooLarge = checkLimits<BackupCreated>(
			plan.root,
			plan.files,
			plan.folders,
			plan.manifestBytes.length,
			extraOf(rows, part.manifestBytes),
		);
		return tooLarge ?? part;
	};
	const answer = (part: RuntimePart, path: string | null, size: number | null): BackupCreated => ({
		project: { uid: project.uid, key: project.key, name: project.name, path: project.path },
		dry_run: ask.dryRun,
		path,
		size,
		created_at: rows.createdAt,
		content_revision: plan.manifest.revision,
		counts: countsOf(plan.files),
		runtime: part.manifest.runtime.counts,
		review_key: part.manifest.review_key,
		skipped: plan.skipped,
		left_out: part.manifest.left_out,
		links_leaving: part.leaving,
	});
	if (ask.dryRun) {
		const part = await finish();
		if ("ok" in part) return part;
		return success(answer(part, null, null), part.warnings);
	}

	const target =
		given ??
		(await openInFolder(backup, pathsOf(ports.content), project, rows.createdAt, ask.suffix));
	if (target.kind !== "opened") {
		return target.kind === "exists"
			? existsError(target.path, "backup")
			: outsideError(target.path);
	}
	const { sink } = target.opened;
	try {
		// Pass 2 and the re-list; nothing of the runtime part is written until the content part held.
		const changed = await writeContent(ports.content, backup.files, project, sink, plan);
		if (changed.length > 0) {
			await sink.abort();
			return changedError(project, changed, "backup");
		}
		const part = await finish();
		if ("ok" in part) {
			await sink.abort();
			return part;
		}
		await addRuntimePart(sink, rows, part);
		const committed = await sink.commit();
		if (committed.kind === "exists") return existsError(target.path, "backup");
		const warnings: Diagnostic[] = [...part.warnings];
		if (rows.key !== null) {
			warnings.unshift({
				code: "backup.holds_review_key",
				severity: "note",
				message: BACKUP_KEY_NOTE,
			});
		}
		return success(answer(part, target.path, committed.bytes), warnings);
	} catch (error) {
		await sink.abort();
		throw error;
	}
}

/** `planContent`'s `export.changed` says "exporting": a backup's says "backing up". */
function changedFrom(
	outcome: Extract<Outcome<unknown>, { ok: false }>,
	project: ProjectDetail,
): Outcome<BackupCreated> {
	if (outcome.error.code === "export.changed") {
		const paths = (outcome.error.details as { paths?: readonly string[] } | undefined)?.paths ?? [];
		return changedError(project, paths, "backup");
	}
	return outcome;
}

/** A name that would put the backup anywhere but directly in `backups/`: never opened. */
function outsideError(path: string): Outcome<BackupCreated> {
	return failure(
		"internal",
		`The backup's name ${JSON.stringify(path)} is not in backups/, so no backup was made.`,
		{
			details: { path },
		},
	);
}

/**
 * Opens `<KEY>-<YYYYMMDDTHHMMSSZ>.zip` in `backups/` (`<KEY>-<stamp>-pre-upgrade.zip` for an upgrade's snapshot), or
 * `-2`, `-3` and so on when the name is taken: created exclusively, never over a file, and only directly in `backups/`.
 */
async function openInFolder(
	backup: BackupPorts,
	paths: MachinePaths,
	project: ProjectDetail,
	createdAt: string,
	suffix: BackupAsk["suffix"],
): Promise<Target | { readonly kind: "exists" | "outside"; readonly path: string }> {
	const stamp = createdAt.replace(/[-:]/g, "").replace(/\.\d+/, "");
	const name = `${fileKey(project)}-${stamp}${suffix === undefined ? "" : `-${suffix}`}`;
	const base = paths.join(backup.folder.path, name);
	// fileKey gives only letters, digits, `.`, `_` and `-`; this holds the line however it is changed.
	if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(name) || name.includes("..")) {
		return { kind: "outside", path: `${base}.zip` };
	}
	const folder = await backup.folder.ensure();
	let path = `${base}.zip`;
	for (let n = 2; n <= 1000; n++) {
		const open = await backup.writer.open(path, { private: true });
		if (open.kind === "opened") {
			if (!paths.same(folderOfPath(open.real), folder)) {
				await open.sink.abort();
				return { kind: "outside", path };
			}
			return { kind: "opened", path, opened: open };
		}
		path = `${base}-${n}.zip`;
	}
	return { kind: "exists", path };
}

/** The folder of an absolute machine path, cut at its last separator (`\` or `/` on Windows, `/` elsewhere). */
function folderOfPath(path: string): string {
	return path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")));
}

/**
 * The project's key for a file name, only when it is a valid project key (letters and digits, as `project add` checks):
 * a key written by hand in the descriptor (`../../x`, `a/b`) is never a path. Otherwise its root folder's name, made
 * safe.
 */
function fileKey(project: ProjectDetail): string {
	if (project.key !== null && isProjectKey(project.key)) return project.key;
	const name =
		project.path
			.split(/[\\/]+/)
			.filter((part) => part !== "")
			.at(-1) ?? "project";
	const safe = name.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^[.]+/, "_");
	return safe === "" ? "project" : safe;
}

/** The `shipfr-backup/` entries' count and bytes with their headers, for the zip's limits. */
function extraOf(rows: RuntimeRows, manifestBytes: Uint8Array): { entries: number; bytes: number } {
	const names = [
		`${BACKUP_PART}/`,
		`${BACKUP_PART}/${BACKUP_MANIFEST_NAME}`,
		`${BACKUP_PART}/${BACKUP_RUNTIME_NAME}`,
		...(rows.key === null ? [] : [`${BACKUP_PART}/${BACKUP_KEY_NAME}`]),
	];
	const sizes = manifestBytes.length + rows.runtimeBytes.length + (rows.key?.length ?? 0);
	return {
		entries: names.length,
		bytes:
			names.reduce((sum, name) => sum + ENTRY_OVERHEAD + 2 * encoder.encode(name).length, 0) +
			sizes,
	};
}

async function addRuntimePart(
	sink: ArchiveSink,
	rows: RuntimeRows,
	part: RuntimePart,
): Promise<void> {
	const modifiedAt = rows.createdAt;
	await sink.add({ path: `${BACKUP_PART}/`, bytes: null, modifiedAt });
	await sink.add({
		path: `${BACKUP_PART}/${BACKUP_MANIFEST_NAME}`,
		bytes: part.manifestBytes,
		modifiedAt,
	});
	await sink.add({
		path: `${BACKUP_PART}/${BACKUP_RUNTIME_NAME}`,
		bytes: rows.runtimeBytes,
		modifiedAt,
	});
	if (rows.key !== null) {
		await sink.add({
			path: `${BACKUP_PART}/${BACKUP_KEY_NAME}`,
			bytes: rows.key,
			modifiedAt,
			mode: 0o600,
		});
	}
}

/**
 * Between pass 1 and pass 2: the runtime rows read in one read transaction (and the time they were read), the
 * profiles they name, the open journal entries and the key.
 */
async function runtimeRows(
	ports: BackupWorkPorts,
	project: ProjectDetail,
	ask: BackupAsk,
): Promise<Outcome<RuntimeRows>> {
	const rows = await ports.backup.rows.readBackupRows(project.uid);
	if (rows.kind === "unavailable") {
		return failure(
			"store.runtime_invalid",
			`The runtime store can't be read, so no backup was made: ${rows.message}`,
			{ hint: "Run shipfr doctor, then make the backup again." },
		);
	}
	const createdAt = `${ports.clock.now().toISOString().slice(0, 19)}Z`;

	const named = new Set<string>();
	for (const row of [...rows.claims, ...rows.executions]) {
		if (typeof row.agent === "string") named.add(row.agent);
	}
	const profiles = named.size === 0 ? [] : (await ports.agents.read()).agents;
	const agents: BackupAgent[] = profiles
		.filter((agent) => named.has(agent.name))
		.map((agent) => ({
			name: agent.name,
			added_at: agent.added_at,
			...(agent.client === null ? {} : { client: agent.client }),
			...(agent.notes === null ? {} : { notes: agent.notes }),
		}))
		.sort((a, b) => compare(a.name, b.name));
	const runtime: BackupRuntime = {
		runtime_schema: rows.schema,
		claim_epochs: rows.claimEpochs,
		claims: rows.claims,
		executions: rows.executions,
		agents,
	};

	let key: Uint8Array | null = null;
	let reviewKey: BackupKeyState = { included: false, key_id: null };
	if (ask.reviewKey) {
		const read = await ports.backup.key.readKey();
		if (read.kind === "read") {
			key = read.bytes;
			reviewKey = { included: true, key_id: read.keyId };
		}
	}

	const leftOut: BackupLeftOut[] = [];
	const open = await ports.runtime.peekInterruptedWrites(project.uid);
	for (const what of Object.keys(BACKUP_LEFT_OUT) as BackupLeftOutItem[]) {
		leftOut.push({ what, why: BACKUP_LEFT_OUT[what] });
		if (what !== "journal") continue;
		const issues = new Set(open.map((entry) => entry.issueId ?? entry.file));
		for (const issue of [...issues].sort(compare)) {
			leftOut.push({ what, why: BACKUP_LEFT_OUT[what], issue });
		}
	}
	return success({
		createdAt,
		schema: rows.schema,
		counts: {
			claims: rows.claims.length,
			claim_epochs: rows.claimEpochs.length,
			executions: rows.executions.length,
			agents: agents.length,
		},
		runtimeBytes: encoder.encode(`${JSON.stringify(runtime, null, 2)}\n`),
		key,
		reviewKey,
		leftOut,
	});
}

/**
 * After pass 2 (or for a dry run, after the rows): the link audit, the seals as checked here and the name collisions,
 * all from pass 1's bytes, and backup.json.
 */
async function finishPart(
	ports: BackupWorkPorts,
	project: ProjectDetail,
	rows: RuntimeRows,
	plan: ContentPlan,
): Promise<RuntimePart> {
	const files = plan.files;
	const docLinks = await listDocLinks(ports, project, false);
	const audit = await auditLinks(ports, {
		project,
		files,
		skipped: plan.skipped,
		images: plan.survey.images,
		docLinks: docLinks.ok ? (docLinks.value.links as readonly DocLink[]) : [],
	});
	const manifest: BackupManifest = {
		shipfr_backup: BACKUP_FORMAT_VERSION,
		shipfr_version: ports.backup.version,
		created_at: rows.createdAt,
		project: { uid: project.uid, key: project.key, name: project.name },
		root: plan.root,
		content_revision: plan.manifest.revision,
		runtime: {
			sha256: digestOf(rows.runtimeBytes),
			schema: rows.schema,
			counts: rows.counts,
		},
		review_key: rows.reviewKey,
		registry: { archived_at: project.archived_at },
		bindings: (project.repositories ?? []).map((repository) => repository.key).sort(compare),
		links: audit.links,
		seals: await sealsOf(ports.seals, project, files),
		left_out: rows.leftOut,
	};
	return {
		manifest,
		manifestBytes: encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`),
		leaving: audit.leaving,
		warnings: collisionsOf(files),
	};
}

/** Each review and request resolution, sorted by path, its seal checked with this machine's key (ADR 0026). */
async function sealsOf(
	seals: ReviewSeals,
	project: ProjectDetail,
	files: readonly Planned[],
): Promise<BackupSeal[]> {
	const found: BackupSeal[] = [];
	for (const file of files) {
		if (file.bytes === null) continue;
		const review = /^\.shipfr\/reviews\/([^/]+\.md)$/.exec(file.path);
		const resolution = /^\.shipfr\/requests\/([^/]+-resolution\.md)$/.exec(file.path);
		const name = review?.[1] ?? resolution?.[1];
		if (name === undefined) continue;
		const read: Exclude<SourceRead, { kind: "missing" }> = {
			kind: "read",
			source: parseSource(file.bytes),
			modifiedAt: file.modifiedAt,
			bytes: file.bytes,
		};
		const viewed =
			review !== null
				? await viewReview(name, read, project, seals)
				: await viewResolutionFile(name, read, project, seals);
		found.push({
			path: file.path,
			id: viewed.id,
			seal: viewed.valid ? (viewed.unverified ?? "verified") : "invalid",
		});
	}
	return found.sort((a, b) => compare(a.path, b.path));
}

/**
 * `backup.name_collision`: each pair of backed-up files whose names are equal after case folding or NFC
 * normalisation, which a case-insensitive or normalising volume can't restore both of (ADR 0032).
 */
function collisionsOf(files: readonly Planned[]): Diagnostic[] {
	const byFolded = new Map<string, string[]>();
	for (const file of files) {
		const folded = file.path.normalize("NFC").toLowerCase();
		byFolded.set(folded, [...(byFolded.get(folded) ?? []), file.path]);
	}
	const warnings: Diagnostic[] = [];
	for (const paths of [...byFolded.values()].filter((group) => group.length > 1)) {
		const sorted = [...paths].sort(compare);
		for (let i = 1; i < sorted.length; i++) {
			warnings.push({
				code: "backup.name_collision",
				severity: "warning",
				message: `${JSON.stringify(sorted[0])} and ${JSON.stringify(sorted[i])} differ only in case or Unicode normalisation: both are kept, and a case-insensitive or normalising volume can't restore both.`,
			});
		}
	}
	return warnings.sort((a, b) => compare(a.message, b.message));
}

/** `backup list` (ADR 0032): each file of `backups/`, newest first, from its `backup.json`; reads only. */
export async function listBackups(backup: BackupPorts): Promise<Outcome<BackupList>> {
	const files = await backup.folder.list();
	const listed: BackupListed[] = files.map((file) => {
		const base = { name: file.name, path: file.path, size: file.size };
		const broken = (problem: string): BackupListed => ({
			...base,
			project: null,
			created_at: null,
			review_key: null,
			problem,
		});
		if (file.manifest.kind === "unreadable") return broken(file.manifest.why);
		let data: unknown;
		try {
			data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(file.manifest.bytes));
		} catch {
			return broken(`its ${BACKUP_MANIFEST_NAME} is not JSON`);
		}
		const manifest = data as Partial<Record<keyof BackupManifest, unknown>>;
		if (typeof data !== "object" || data === null || typeof manifest.shipfr_backup !== "number") {
			return broken(`its ${BACKUP_MANIFEST_NAME} is not a backup's manifest`);
		}
		if (manifest.shipfr_backup > BACKUP_FORMAT_VERSION) {
			return broken(
				`it is a backup of format ${manifest.shipfr_backup}, newer than this ShipFR reads (${BACKUP_FORMAT_VERSION})`,
			);
		}
		const project = manifest.project as Partial<BackupManifest["project"]> | undefined;
		const createdAt = manifest.created_at;
		const key = manifest.review_key as Partial<BackupKeyState> | undefined;
		if (
			typeof project?.uid !== "string" ||
			typeof createdAt !== "string" ||
			typeof key?.included !== "boolean"
		) {
			return broken(`its ${BACKUP_MANIFEST_NAME} is missing the project, created_at or review_key`);
		}
		return {
			...base,
			project: {
				uid: project.uid,
				key: typeof project.key === "string" ? project.key : null,
				name: typeof project.name === "string" ? project.name : null,
			},
			created_at: createdAt,
			review_key: key.included,
			problem: null,
		};
	});
	// Newest first; an unreadable file after the backups, by name.
	listed.sort(
		(a, b) =>
			(a.created_at === null ? 1 : 0) - (b.created_at === null ? 1 : 0) ||
			compare(b.created_at ?? "", a.created_at ?? "") ||
			compare(a.name, b.name),
	);
	return success({ folder: backup.folder.path, backups: listed });
}
