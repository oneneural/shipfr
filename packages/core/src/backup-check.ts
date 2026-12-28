import {
	AGENT_LIMITS,
	BACKUP_FORMAT_VERSION,
	BACKUP_KEY_NAME,
	BACKUP_MANIFEST_NAME,
	BACKUP_PART,
	BACKUP_RUNTIME_NAME,
	type BackupAgent,
	type BackupManifest,
	type BackupRow,
	type BackupRuntime,
	type Diagnostic,
	EXPORT_FILE_MAX_BYTES,
	EXPORT_MANIFEST_NAME,
	EXPORT_MANIFEST_VERSION,
	type ExportFileRole,
	type ExportManifest,
	LIMIT_SPECS,
	type Outcome,
} from "@shipfr/contracts";
import { parseSource } from "@shipfr/markdown";
import { hasGitSegment, UNRESTORABLE_BACKUP_HINT } from "./backup-names.ts";
import { isMarkdownName } from "./doc-paths.ts";
import { compare, digestOf, shipfrRole } from "./export-archive.ts";
import { isImageName } from "./images.ts";
import { isBackupLink } from "./link-audit.ts";
import { failure, success } from "./outcome.ts";
import type { BackupArchive, BackupArchiveEntry, BackupRowsImporter, RefusedRow } from "./ports.ts";
import { isRepositoryKey } from "./repositories.ts";
import { type FileIdentity, identityOf } from "./restore-report.ts";
import { validateDescriptor } from "./validate-descriptor.ts";
import { AGENT_NAME, isProjectKey, isSingleLine, isUid } from "./values.ts";

// A restore's step 1 (ADR 0032): the backup read and checked before anything is written. The zip reader (SHIP-345.2)
// has already refused an unsafe or damaged zip; this checks what the zip holds against its two manifests: every file
// present with its size and SHA-256, nothing more, no newer format, the runtime part and the key as backup.json says.

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/** A review key's length. */
const KEY_BYTES = 32;

/** A file of the content part, checked: its path relative to the project's top folder. */
interface CheckedFile {
	readonly path: string;
	readonly role: ExportFileRole;
	readonly size: number;
	readonly sha256: string;
	readonly entry: BackupArchiveEntry;
}

/** A backup that passed step 1: its manifests, its runtime rows, its key and its content part. */
export interface CheckedBackup {
	readonly path: string;
	readonly manifest: BackupManifest;
	readonly content: ExportManifest;
	readonly runtime: BackupRuntime;
	/** The key's 32 bytes when the backup holds them: never shown, only `manifest.review_key.key_id`. */
	readonly key: Uint8Array | null;
	readonly files: readonly CheckedFile[];
	/** The content part's folders, relative to the project's top folder, as the zip lists them. */
	readonly folders: readonly string[];
	readonly collisions: BackupArchive["collisions"];
	/**
	 * Each Markdown file's UID and ID (and an execution's issue and end), from the bytes this step read and hashed, so
	 * the restore report never reads the backup twice (SHIP-345.5).
	 */
	readonly identities: ReadonlyMap<string, FileIdentity>;
	/** The project's key and name as its descriptor gives them, the ones shown: never backup.json's own text. */
	readonly descriptor: {
		readonly key: string | null;
		readonly name: string | null;
		/**
		 * Why `project add` would refuse the descriptor; none when it wouldn't. Said, never refused: `backup create` backs
		 * a project up with the descriptor it has.
		 */
		readonly errors: readonly Diagnostic[];
	};
}

type Reason =
	| "no_manifest"
	| "newer_format"
	| "missing_file"
	| "extra_file"
	| "bad_checksum"
	| "too_large"
	| "unsafe_entry";

/** The backup is whole, and only this system or disk can't hold it. */
const NOT_HELD_HINT =
	"Rename them in the project on the machine that has it, and make a new backup with `shipfr backup create`; or restore this one on a system or disk that holds such names.";

/** `restore.invalid_backup` (ADR 0032) with `details.reason`, the entry's path and the exact problem. */
export function invalidBackup<T>(
	backup: string,
	reason: Reason | "name_collision" | "name_not_held",
	path: string,
	problem: string,
	message: string,
	extra: Readonly<Record<string, unknown>> = {},
): Outcome<T> {
	return failure(
		"restore.invalid_backup",
		`${backup} isn't a backup ShipFR can restore: ${message}. Nothing was written.`,
		{
			hint:
				problem === "git_folder"
					? UNRESTORABLE_BACKUP_HINT
					: reason === "name_collision" || reason === "name_not_held"
						? NOT_HELD_HINT
						: "Restore another backup, or make a new one with `shipfr backup create` on the machine that has the project.",
			details: { reason, path, problem, ...extra },
		},
	);
}

/**
 * Reads and checks every entry of an opened backup (ADR 0032, step 1), holding one file's bytes at a time. Writes
 * nothing. `store` is this machine's runtime store: a newer `runtime_schema` is refused, and so is a row it couldn't
 * read back.
 */
export async function checkBackup(
	archive: BackupArchive,
	store: Pick<BackupRowsImporter, "schema" | "refusedRows">,
): Promise<Outcome<CheckedBackup>> {
	const runtimeSchema = store.schema;
	const name = archive.path;
	const bad = <T>(
		reason: Reason,
		path: string,
		problem: string,
		message: string,
		extra?: Readonly<Record<string, unknown>>,
	): Outcome<T> => invalidBackup<T>(name, reason, path, problem, message, extra);
	const byPath = new Map(archive.entries.map((entry) => [entry.path, entry]));

	// backup.json first: it names the project's top folder.
	const manifestPath = `${BACKUP_PART}/${BACKUP_MANIFEST_NAME}`;
	const manifestEntry = byPath.get(manifestPath);
	if (manifestEntry === undefined || manifestEntry.kind !== "file") {
		return bad("no_manifest", manifestPath, "missing", `it has no ${manifestPath}`);
	}
	const manifestData = parseJson(await archive.read(manifestEntry, EXPORT_FILE_MAX_BYTES));
	const version = (manifestData as { shipfr_backup?: unknown } | null)?.shipfr_backup;
	if (typeof version === "number" && Number.isInteger(version) && version > BACKUP_FORMAT_VERSION) {
		return bad(
			"newer_format",
			manifestPath,
			"shipfr_backup",
			`it is a backup of format ${version}, and this ShipFR reads format ${BACKUP_FORMAT_VERSION}`,
			{ version },
		);
	}
	const manifest = asManifest(manifestData);
	if (manifest === null) {
		return bad(
			"no_manifest",
			manifestPath,
			"malformed",
			`its ${manifestPath} isn't a backup's manifest`,
		);
	}
	const root = manifest.root;
	const tops = new Set(archive.topFolders);
	if (!tops.has(root) || [...tops].some((top) => top !== root && top !== BACKUP_PART)) {
		return bad(
			"unsafe_entry",
			root,
			"top_folders",
			`its top folders are ${[...tops].map((top) => JSON.stringify(top)).join(" and ")}, and a backup has only ${JSON.stringify(root)} and ${JSON.stringify(BACKUP_PART)}`,
		);
	}

	// The content part's manifest, tied to backup.json by its revision.
	const contentPath = `${root}/${EXPORT_MANIFEST_NAME}`;
	const contentEntry = byPath.get(contentPath);
	if (contentEntry === undefined || contentEntry.kind !== "file") {
		return bad("no_manifest", contentPath, "missing", `it has no ${contentPath}`);
	}
	const contentData = parseJson(await archive.read(contentEntry, EXPORT_FILE_MAX_BYTES));
	const exportVersion = (contentData as { shipfr_export?: unknown } | null)?.shipfr_export;
	if (
		typeof exportVersion === "number" &&
		Number.isInteger(exportVersion) &&
		exportVersion > EXPORT_MANIFEST_VERSION
	) {
		return bad(
			"newer_format",
			contentPath,
			"shipfr_export",
			`its content part is an archive of format ${exportVersion}, and this ShipFR reads format ${EXPORT_MANIFEST_VERSION}`,
			{ version: exportVersion },
		);
	}
	const content = asContent(contentData);
	if (content === null || content.root !== root || content.project.uid !== manifest.project.uid) {
		return bad(
			"no_manifest",
			contentPath,
			"malformed",
			`its ${contentPath} isn't the manifest of ${JSON.stringify(root)}'s archive`,
		);
	}
	if (content.revision !== manifest.content_revision || revisionOf(content) !== content.revision) {
		return bad(
			"bad_checksum",
			contentPath,
			"content_revision",
			`its ${contentPath} doesn't match the revision ${manifestPath} gives it`,
		);
	}

	// runtime.json, by backup.json's SHA-256.
	const runtimePath = `${BACKUP_PART}/${BACKUP_RUNTIME_NAME}`;
	const runtimeEntry = byPath.get(runtimePath);
	if (runtimeEntry === undefined || runtimeEntry.kind !== "file") {
		return bad("missing_file", runtimePath, "missing", `it has no ${runtimePath}`);
	}
	const runtimeBytes = await archive.read(runtimeEntry, EXPORT_FILE_MAX_BYTES);
	if (digestOf(runtimeBytes) !== manifest.runtime.sha256) {
		return bad(
			"bad_checksum",
			runtimePath,
			"sha256",
			`its ${runtimePath} doesn't have the SHA-256 ${manifestPath} gives it`,
		);
	}
	const runtimeData = parseJson(runtimeBytes);
	const schema = (runtimeData as { runtime_schema?: unknown } | null)?.runtime_schema;
	if (typeof schema === "number" && Number.isInteger(schema) && schema > runtimeSchema) {
		return bad(
			"newer_format",
			runtimePath,
			"runtime_schema",
			`its runtime rows are from a store of schema ${schema}, and this ShipFR's is ${runtimeSchema}`,
			{ version: schema },
		);
	}
	const runtime = asRuntime(runtimeData, manifest.project.uid);
	if (runtime === null) {
		return bad(
			"no_manifest",
			runtimePath,
			"runtime_invalid",
			`its ${runtimePath} doesn't hold the rows of the project ${manifest.project.uid}`,
		);
	}
	// A claim is live while its epoch is the project's: none may be granted past the backup's epoch row, or moving the
	// epoch on by one would leave it live here.
	const epoch = Number(runtime.claim_epochs[0]?.epoch ?? 1);
	const ahead = runtime.claims.find(
		(row) => row.epoch !== undefined && row.epoch !== null && !(Number(row.epoch) <= epoch),
	);
	if (!Number.isSafeInteger(epoch) || epoch < 1 || ahead !== undefined) {
		return bad(
			"no_manifest",
			runtimePath,
			"claim_epoch",
			`its ${runtimePath} holds a claim of an epoch past the project's (${epoch}), which no ShipFR grants`,
		);
	}

	// Every row as the store would hold and read it: one it can't read back would stop each claim after the restore.
	const refused = await store.refusedRows(manifest.project.uid, {
		claimEpochs: runtime.claim_epochs,
		claims: runtime.claims,
		executions: runtime.executions,
	});
	if (refused.length > 0) {
		const named = refused.slice(0, ROWS_NAMED).map(rowSaid).join("; ");
		const more = refused.length > ROWS_NAMED ? `; and ${refused.length - ROWS_NAMED} more` : "";
		return bad(
			"no_manifest",
			runtimePath,
			"runtime_rows",
			`its ${runtimePath} holds ${refused.length === 1 ? "a row" : `${refused.length} rows`} no ShipFR writes: ${named}${more}`,
			{ rows: refused },
		);
	}

	// The key: present exactly when backup.json says, 32 bytes, with its fingerprint.
	const keyPath = `${BACKUP_PART}/${BACKUP_KEY_NAME}`;
	const keyEntry = byPath.get(keyPath);
	let key: Uint8Array | null = null;
	if (manifest.review_key.included) {
		if (keyEntry === undefined || keyEntry.kind !== "file") {
			return bad(
				"missing_file",
				keyPath,
				"missing",
				`${manifestPath} says it holds the review key, and it has no ${keyPath}`,
			);
		}
		if (keyEntry.size > KEY_BYTES) {
			return bad("too_large", keyPath, "over_cap", `its ${keyPath} is larger than a key`);
		}
		key = await archive.read(keyEntry, KEY_BYTES);
		if (key.length !== KEY_BYTES || digestOf(key).slice(0, 16) !== manifest.review_key.key_id) {
			return bad(
				"bad_checksum",
				keyPath,
				"key_id",
				`its ${keyPath} isn't the key whose fingerprint ${manifestPath} gives`,
			);
		}
	} else if (keyEntry !== undefined) {
		return bad(
			"extra_file",
			keyPath,
			"not_listed",
			`it holds ${keyPath}, and ${manifestPath} says it doesn't`,
		);
	}

	// Every content file: present, its size, its SHA-256; one at a time.
	const files: CheckedFile[] = [];
	const listed = new Set<string>([manifestPath, contentPath, runtimePath, keyPath]);
	let descriptor: CheckedBackup["descriptor"] | null = null;
	const identities = new Map<string, FileIdentity>();
	for (const file of content.files) {
		const path = `${root}/${file.path}`;
		listed.add(path);
		const rule = pathProblem(file.path, file.role);
		if (rule !== null) return bad("unsafe_entry", path, rule.problem, `its ${path} ${rule.why}`);
		const entry = byPath.get(path);
		if (entry === undefined || entry.kind !== "file") {
			return bad("missing_file", path, "missing", `it has no ${path}, which its manifest lists`);
		}
		// The highest limits (ADR 0033): a backup made with raised limits is checked alike on any machine.
		const cap =
			file.role === "image" ? Math.min(file.size, LIMIT_SPECS.image_bytes.max) : file.size;
		if (entry.size > cap || file.size > LIMIT_SPECS.asset_bytes.max) {
			return bad(
				"too_large",
				path,
				"over_cap",
				`its ${path} is larger than its manifest or the format allows`,
			);
		}
		if (entry.size !== file.size) {
			return bad("bad_checksum", path, "size", `its ${path} isn't the size its manifest gives`);
		}
		const bytes = await archive.read(entry, cap);
		if (digestOf(bytes) !== file.sha256) {
			return bad(
				"bad_checksum",
				path,
				"sha256",
				`its ${path} doesn't have the SHA-256 its manifest gives`,
			);
		}
		if (file.path === DESCRIPTOR_PATH) {
			// The descriptor is the project the files say they are: its UID and key must be backup.json's.
			const read = descriptorOf(bytes, manifest);
			if ("problem" in read) {
				return bad("no_manifest", path, read.problem, `its ${path} ${read.why}`);
			}
			descriptor = read;
		}
		const identity = identityOf(file.path, bytes);
		if (identity !== null) identities.set(file.path, identity);
		files.push({ ...file, entry });
	}
	if (descriptor === null) {
		return bad(
			"missing_file",
			`${root}/${DESCRIPTOR_PATH}`,
			"missing",
			`it has no ${root}/${DESCRIPTOR_PATH}, the project's descriptor`,
		);
	}

	// Nothing more: folders only in the project's top folder (and `shipfr-backup/` itself), files only as listed.
	const folders: string[] = [];
	for (const entry of archive.entries) {
		if (entry.kind === "folder") {
			const folder = entry.path.replace(/\/$/, "");
			if (folder === BACKUP_PART || folder === root) continue;
			if (folder.startsWith(`${root}/`)) {
				const relative = folder.slice(root.length + 1);
				if (hasGitSegment(relative)) {
					return bad(
						"unsafe_entry",
						entry.path,
						"git_folder",
						`it holds ${entry.path}, a Git folder, which a backup never holds`,
					);
				}
				folders.push(relative);
				continue;
			}
			return bad(
				"extra_file",
				entry.path,
				"not_listed",
				`it holds ${entry.path}, which no manifest lists`,
			);
		}
		if (!listed.has(entry.path)) {
			return bad(
				"extra_file",
				entry.path,
				"not_listed",
				`it holds ${entry.path}, which no manifest lists`,
			);
		}
	}
	return success({
		path: name,
		manifest,
		content,
		runtime,
		key,
		files,
		folders: folders.sort(compare),
		collisions: archive.collisions,
		identities,
		descriptor,
	});
}

/** The most rows a refusal names; `details.rows` has every one. */
const ROWS_NAMED = 10;

function rowSaid({ table, uid, why }: RefusedRow): string {
	const row =
		table === "claim_epochs"
			? "the claim epoch"
			: `the ${table === "claims" ? "claim of issue" : "execution"} ${uid === null ? "without a UID" : JSON.stringify(uid)}`;
	return `${row} (${why})`;
}

function parseJson(bytes: Uint8Array): unknown {
	try {
		return JSON.parse(decoder.decode(bytes));
	} catch {
		return null;
	}
}

/** The content manifest's revision, from its files (ADR 0025). */
function revisionOf(content: ExportManifest): string {
	const lines = [...content.files]
		.sort((a, b) => compare(a.path, b.path))
		.map((file) => `${file.path}\n${file.sha256}\n`)
		.join("");
	return `sha256:${digestOf(encoder.encode(lines))}`;
}

const HEX64 = /^[0-9a-f]{64}$/;
const KEY_ID = /^[0-9a-f]{16}$/;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const ROLES: ReadonlySet<string> = new Set([
	"descriptor",
	"issue",
	"milestone",
	"workflow",
	"comment",
	"review",
	"evidence",
	"git_link",
	"execution",
	"import",
	"document",
	"image",
	"other",
]);

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

const nullableString = (value: unknown): value is string | null =>
	value === null || typeof value === "string";

/** backup.json, when it has every key a restore uses with the right type; null otherwise. */
function asManifest(data: unknown): BackupManifest | null {
	if (!isObject(data) || data.shipfr_backup !== BACKUP_FORMAT_VERSION) return null;
	const { project, runtime, review_key: key, registry, bindings, seals } = data;
	if (
		typeof data.shipfr_version !== "string" ||
		typeof data.created_at !== "string" ||
		!TIME.test(data.created_at) ||
		typeof data.root !== "string" ||
		data.root === "" ||
		typeof data.content_revision !== "string" ||
		!isObject(project) ||
		typeof project.uid !== "string" ||
		!isUid(project.uid) ||
		!nullableString(project.key ?? null) ||
		!nullableString(project.name ?? null) ||
		!isObject(runtime) ||
		typeof runtime.sha256 !== "string" ||
		!HEX64.test(runtime.sha256) ||
		typeof runtime.schema !== "number" ||
		!isObject(key) ||
		typeof key.included !== "boolean" ||
		(key.included
			? typeof key.key_id !== "string" || !KEY_ID.test(key.key_id)
			: key.key_id !== null) ||
		!isObject(registry) ||
		!nullableString(registry.archived_at ?? null) ||
		(typeof registry.archived_at === "string" && !TIME.test(registry.archived_at)) ||
		!Array.isArray(bindings) ||
		!bindings.every((binding) => typeof binding === "string" && isRepositoryKey(binding)) ||
		!Array.isArray(seals) ||
		!seals.every(
			(seal) =>
				isObject(seal) &&
				typeof seal.path === "string" &&
				nullableString(seal.id ?? null) &&
				typeof seal.seal === "string",
		) ||
		(data.left_out !== undefined &&
			(!Array.isArray(data.left_out) || !data.left_out.every(isLeftOut))) ||
		// Each link as the audit writes one: its text reaches the restore report (SHIP-345.5).
		(data.links !== undefined && (!Array.isArray(data.links) || !data.links.every(isBackupLink)))
	) {
		return null;
	}
	return {
		...(data as unknown as BackupManifest),
		links: Array.isArray(data.links) ? (data.links as BackupManifest["links"]) : [],
		left_out: Array.isArray(data.left_out) ? (data.left_out as BackupManifest["left_out"]) : [],
	};
}

/** What a manifest says it leaves out, and why. */
function isLeftOut(item: unknown): boolean {
	return (
		isObject(item) &&
		typeof item.what === "string" &&
		typeof item.why === "string" &&
		(item.issue === undefined || typeof item.issue === "string")
	);
}

/** A file the export found and didn't take, and why. */
function isSkipped(file: unknown): boolean {
	return isObject(file) && typeof file.path === "string" && typeof file.reason === "string";
}

/** shipfr-export.json, when its keys are as ADR 0025 writes them; null otherwise. */
function asContent(data: unknown): ExportManifest | null {
	if (
		!isObject(data) ||
		data.shipfr_export !== EXPORT_MANIFEST_VERSION ||
		data.format !== "archive"
	) {
		return null;
	}
	const { project, files, skipped } = data;
	if (
		typeof data.root !== "string" ||
		typeof data.revision !== "string" ||
		!isObject(project) ||
		typeof project.uid !== "string" ||
		!Array.isArray(files) ||
		!Array.isArray(skipped) ||
		!skipped.every(isSkipped)
	) {
		return null;
	}
	const seen = new Set<string>();
	for (const file of files) {
		if (
			!isObject(file) ||
			typeof file.path !== "string" ||
			file.path === "" ||
			typeof file.role !== "string" ||
			!ROLES.has(file.role) ||
			typeof file.size !== "number" ||
			!Number.isSafeInteger(file.size) ||
			file.size < 0 ||
			typeof file.sha256 !== "string" ||
			!HEX64.test(file.sha256) ||
			file.path === EXPORT_MANIFEST_NAME ||
			seen.has(file.path)
		) {
			return null;
		}
		seen.add(file.path);
	}
	return data as unknown as ExportManifest;
}

/** A row's values are strings, numbers or nulls, and its `project_uid` is the backup's project. */
function isRow(row: unknown, projectUid: string): row is BackupRow {
	return (
		isObject(row) &&
		row.project_uid === projectUid &&
		Object.values(row).every(
			(value) => value === null || typeof value === "string" || typeof value === "number",
		)
	);
}

/** runtime.json, every row of the project and every profile valid; null otherwise. */
function asRuntime(data: unknown, projectUid: string): BackupRuntime | null {
	if (!isObject(data) || typeof data.runtime_schema !== "number") return null;
	const { claim_epochs: epochs, claims, executions, agents } = data;
	if (
		!Array.isArray(epochs) ||
		epochs.length > 1 ||
		!epochs.every((row) => isRow(row, projectUid)) ||
		!Array.isArray(claims) ||
		!claims.every((row) => isRow(row, projectUid) && typeof row.issue_uid === "string") ||
		!Array.isArray(executions) ||
		!executions.every(
			(row) =>
				isRow(row, projectUid) &&
				typeof row.uid === "string" &&
				EXECUTION_UID.test(row.uid) &&
				typeof row.file === "string" &&
				EXECUTION_FILE.test(row.file),
		) ||
		!Array.isArray(agents) ||
		!agents.every(isAgent)
	) {
		return null;
	}
	return data as unknown as BackupRuntime;
}

function isAgent(agent: unknown): agent is BackupAgent {
	return (
		isObject(agent) &&
		typeof agent.name === "string" &&
		AGENT_NAME.test(agent.name) &&
		typeof agent.added_at === "string" &&
		!Number.isNaN(Date.parse(agent.added_at)) &&
		(agent.client === undefined ||
			(typeof agent.client === "string" && agent.client.length <= AGENT_LIMITS.client)) &&
		(agent.notes === undefined ||
			(typeof agent.notes === "string" && agent.notes.length <= AGENT_LIMITS.notes))
	);
}

/** The descriptor's path in the content part. */
const DESCRIPTOR_PATH = ".shipfr/project.md";

/** An execution's UID, as ShipFR makes them: a UUID in lowercase. */
const EXECUTION_UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** An execution's file, as ShipFR writes them: `.shipfr/executions/<name>.md`, a name of safe characters. */
const EXECUTION_FILE = /^\.shipfr\/executions\/[A-Za-z0-9][A-Za-z0-9._-]{0,200}\.md$/;

/**
 * Why a content file is one `backup create` never writes, or null (ADR 0032, step 1): the descriptor and the records
 * in `.shipfr/` by their role, documents as Markdown files outside it, images by their type; never a Git folder.
 */
function pathProblem(path: string, role: ExportFileRole): { problem: string; why: string } | null {
	if (hasGitSegment(path))
		return { problem: "git_folder", why: "is in a Git folder, which a backup never holds" };
	const inShipfr = path.startsWith(".shipfr/");
	const fits =
		role === "descriptor"
			? path === DESCRIPTOR_PATH
			: role === "document"
				? isMarkdownName(path) && !inShipfr
				: role === "image"
					? isImageName(path)
					: role === "other"
						? inShipfr && shipfrRole(path) === "other"
						: inShipfr && shipfrRole(path) === role;
	return fits
		? null
		: {
				problem: "not_backup_file",
				why: `isn't a file a backup holds as ${role === "other" ? "a .shipfr file" : `a ${role}`}`,
			};
}

/** The descriptor's key and name, or why it isn't the project backup.json names (its UID, its key). */
function descriptorOf(
	bytes: Uint8Array,
	manifest: BackupManifest,
): CheckedBackup["descriptor"] | { problem: string; why: string } {
	const source = parseSource(bytes);
	if (!source.ok) return { problem: "descriptor_invalid", why: "isn't a descriptor ShipFR reads" };
	if (source.data.uid !== manifest.project.uid) {
		return {
			problem: "descriptor_uid",
			why: `names another project UID than backup.json's ${manifest.project.uid}`,
		};
	}
	if (manifest.project.key !== null && source.data.key !== manifest.project.key) {
		return {
			problem: "descriptor_key",
			why: `names another project key than backup.json's ${manifest.project.key}`,
		};
	}
	const { key, name } = source.data;
	return {
		key: typeof key === "string" && isProjectKey(key) ? key : null,
		name: typeof name === "string" && isSingleLine(name) ? name : null,
		errors: validateDescriptor(source).diagnostics.filter((d) => d.severity === "error"),
	};
}
