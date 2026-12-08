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
import {
	changedError,
	checkLimits,
	compare,
	countsOf,
	digestOf,
	ENTRY_OVERHEAD,
	existsError,
	isWithin,
	type Planned,
	planContent,
	writeContent,
} from "./export-archive.ts";
import { auditLinks } from "./link-audit.ts";
import { listDocLinks } from "./link-problems.ts";
import { failure, success } from "./outcome.ts";
import type {
	AgentStore,
	ArchiveOpen,
	ArchiveSink,
	BackupPorts,
	ContentReader,
	RegistryReader,
	ReviewSeals,
	RuntimeStore,
	SearchIndex,
	SourceRead,
} from "./ports.ts";
import { viewResolutionFile } from "./requests.ts";
import { viewReview } from "./reviews.ts";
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
}

/** Everything a backup holds beside its content part, made between pass 1 and pass 2. */
interface RuntimePart {
	readonly createdAt: string;
	readonly manifest: BackupManifest;
	readonly manifestBytes: Uint8Array;
	readonly runtimeBytes: Uint8Array;
	readonly key: Uint8Array | null;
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
	const { backup } = ports;

	// `--output` first, so an existing file or a folder that can't be written fails before any file is read.
	let opened: Target | null = null;
	if (!ask.dryRun && ask.output !== undefined) {
		const target = ask.output;
		const open = await backup.writer.open(target, { private: true });
		if (open.kind === "exists") return existsError(target, "backup");
		if (isWithin(`${project.path}/.shipfr`, open.real)) {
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

	// Between the passes: the runtime rows in one read transaction, then what reads the files pass 2 checks again.
	const part = await runtimePart(
		ports,
		project,
		ask,
		plan.files,
		plan.skipped,
		plan.survey.images,
		{
			root: plan.root,
			revision: plan.manifest.revision,
		},
	);
	if (!part.ok) return part;
	const runtime = part.value;
	const extra = extraOf(runtime);
	const tooLarge = checkLimits<BackupCreated>(
		plan.root,
		plan.files,
		plan.folders,
		plan.manifestBytes.length,
		extra,
	);
	if (tooLarge !== null) return tooLarge;

	const answer = (path: string | null, size: number | null): BackupCreated => ({
		project: { uid: project.uid, key: project.key, name: project.name, path: project.path },
		dry_run: ask.dryRun,
		path,
		size,
		created_at: runtime.createdAt,
		content_revision: plan.manifest.revision,
		counts: countsOf(plan.files),
		runtime: runtime.manifest.runtime.counts,
		review_key: runtime.manifest.review_key,
		skipped: plan.skipped,
		left_out: runtime.manifest.left_out,
		links_leaving: runtime.leaving,
	});
	if (ask.dryRun) return success(answer(null, null), runtime.warnings);

	const target = given ?? (await openInFolder(backup, project, runtime.createdAt));
	if (target.kind === "exists") return existsError(target.path, "backup");
	const { sink } = target.opened;
	try {
		// Pass 2 and the re-list; nothing of the runtime part is written until the content part held.
		const changed = await writeContent(ports.content, backup.files, project, sink, plan);
		if (changed.length > 0) {
			await sink.abort();
			return changedError(project, changed, "backup");
		}
		await addRuntimePart(sink, runtime);
		const committed = await sink.commit();
		if (committed.kind === "exists") return existsError(target.path, "backup");
		const warnings: Diagnostic[] = [...runtime.warnings];
		if (runtime.key !== null) {
			warnings.unshift({
				code: "backup.holds_review_key",
				severity: "note",
				message: BACKUP_KEY_NOTE,
			});
		}
		return success(answer(target.path, committed.bytes), warnings);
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

/**
 * Opens `<KEY>-<YYYYMMDDTHHMMSSZ>.zip` in `backups/`, or `-2`, `-3` and so on when the name is taken: created
 * exclusively, never over a file.
 */
async function openInFolder(
	backup: BackupPorts,
	project: ProjectDetail,
	createdAt: string,
): Promise<Target | { readonly kind: "exists"; readonly path: string }> {
	await backup.folder.ensure();
	const stamp = createdAt.replace(/[-:]/g, "").replace(/\.\d+/, "");
	const base = `${backup.folder.path}/${fileKey(project)}-${stamp}`;
	let path = `${base}.zip`;
	for (let n = 2; n <= 1000; n++) {
		const open = await backup.writer.open(path, { private: true });
		if (open.kind === "opened") return { kind: "opened", path, opened: open };
		path = `${base}-${n}.zip`;
	}
	return { kind: "exists", path };
}

/** The project's key for a file name; its root folder's name, made safe, when it has none. */
function fileKey(project: ProjectDetail): string {
	if (project.key !== null) return project.key;
	const name =
		project.path
			.split(/[\\/]+/)
			.filter((part) => part !== "")
			.at(-1) ?? "project";
	return name.replace(/[^A-Za-z0-9._-]/g, "_") || "project";
}

/** The `shipfr-backup/` entries' count and bytes with their headers, for the zip's limits. */
function extraOf(part: RuntimePart): { entries: number; bytes: number } {
	const names = [
		`${BACKUP_PART}/`,
		`${BACKUP_PART}/${BACKUP_MANIFEST_NAME}`,
		`${BACKUP_PART}/${BACKUP_RUNTIME_NAME}`,
		...(part.key === null ? [] : [`${BACKUP_PART}/${BACKUP_KEY_NAME}`]),
	];
	const sizes = part.manifestBytes.length + part.runtimeBytes.length + (part.key?.length ?? 0);
	return {
		entries: names.length,
		bytes:
			names.reduce((sum, name) => sum + ENTRY_OVERHEAD + 2 * encoder.encode(name).length, 0) +
			sizes,
	};
}

async function addRuntimePart(sink: ArchiveSink, part: RuntimePart): Promise<void> {
	const modifiedAt = part.createdAt;
	await sink.add({ path: `${BACKUP_PART}/`, bytes: null, modifiedAt });
	await sink.add({
		path: `${BACKUP_PART}/${BACKUP_MANIFEST_NAME}`,
		bytes: part.manifestBytes,
		modifiedAt,
	});
	await sink.add({
		path: `${BACKUP_PART}/${BACKUP_RUNTIME_NAME}`,
		bytes: part.runtimeBytes,
		modifiedAt,
	});
	if (part.key !== null) {
		await sink.add({
			path: `${BACKUP_PART}/${BACKUP_KEY_NAME}`,
			bytes: part.key,
			modifiedAt,
			mode: 0o600,
		});
	}
}

/**
 * The runtime part, between pass 1 and pass 2: the runtime rows read in one read transaction (and the time they were
 * read), the profiles they name, the open journal entries, the key, the seals as checked here, the link audit and the
 * name collisions.
 */
async function runtimePart(
	ports: BackupWorkPorts,
	project: ProjectDetail,
	ask: BackupAsk,
	files: readonly Planned[],
	skipped: BackupCreated["skipped"],
	images: Parameters<typeof auditLinks>[1]["images"],
	content: { readonly root: string; readonly revision: string },
): Promise<Outcome<RuntimePart>> {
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
	const runtimeBytes = encoder.encode(`${JSON.stringify(runtime, null, 2)}\n`);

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

	const docLinks = await listDocLinks(ports, project, false);
	const audit = await auditLinks(ports, {
		project,
		files,
		skipped,
		images,
		docLinks: docLinks.ok ? (docLinks.value.links as readonly DocLink[]) : [],
	});

	const manifest: BackupManifest = {
		shipfr_backup: BACKUP_FORMAT_VERSION,
		shipfr_version: ports.backup.version,
		created_at: createdAt,
		project: { uid: project.uid, key: project.key, name: project.name },
		root: content.root,
		content_revision: content.revision,
		runtime: {
			sha256: digestOf(runtimeBytes),
			schema: rows.schema,
			counts: {
				claims: rows.claims.length,
				claim_epochs: rows.claimEpochs.length,
				executions: rows.executions.length,
				agents: agents.length,
			},
		},
		review_key: reviewKey,
		registry: { archived_at: project.archived_at },
		bindings: (project.repositories ?? []).map((repository) => repository.key).sort(compare),
		links: audit.links,
		seals: await sealsOf(ports.seals, project, files),
		left_out: leftOut,
	};
	return success({
		createdAt,
		manifest,
		manifestBytes: encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`),
		runtimeBytes,
		key,
		leaving: audit.leaving,
		warnings: collisionsOf(files),
	});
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
				? await viewReview(name, read, project.uid, seals)
				: await viewResolutionFile(name, read, project.uid, seals);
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
