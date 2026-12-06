import {
	type ArchiveExport,
	EXPORT_FILE_MAX_BYTES,
	EXPORT_FILE_ROLES,
	EXPORT_LEFT_OUT,
	EXPORT_MANIFEST_NAME,
	EXPORT_MANIFEST_VERSION,
	EXPORT_MAX_BYTES,
	EXPORT_MAX_ENTRIES,
	type ExportFileRole,
	type ExportLeftOutItem,
	type ExportManifest,
	type ExportManifestFile,
	type ExportSkipped,
	MAX_IMAGE_BYTES,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { revisionOf } from "@shipfr/markdown";
import { collectDocuments, resolveMounts } from "./docs.ts";
import { isImageName } from "./images.ts";
import { failure, success } from "./outcome.ts";
import {
	type ArchivePorts,
	type ArchiveSink,
	type ContentReader,
	type DocumentFile,
	PortFailure,
} from "./ports.ts";
import { checkProjectReadable } from "./writable.ts";

/**
 * `shipfr export archive` (SHIP-315.2, ADR 0025): the project's files as they are on disk, in one zip under a top
 * folder, with the manifest `shipfr-export.json`. Every file under `.shipfr/`, the mounts' documents and the images in
 * folder mounts go in byte for byte; nothing in the project is written.
 *
 * A file changed while exporting is caught: pass 1 hashes every file (the manifest), pass 2 reads each again and
 * writes it only when its digest is the same, and the files are listed again at the end. Every pass-1 read ends before
 * any pass-2 read starts, so a passing export holds one moment's bytes for every file.
 */

const encoder = new TextEncoder();

/** The project's `.shipfr/` folders whose `*.md` files have a role of their own. */
const SHIPFR_ROLES: Readonly<Record<string, ExportFileRole>> = {
	issues: "issue",
	milestones: "milestone",
	workflows: "workflow",
	comments: "comment",
	reviews: "review",
	evidence: "evidence",
	"git-links": "git_link",
	executions: "execution",
	imports: "import",
};

/** Bytes a zip entry costs beyond its name and data: local header, central header and the timestamp fields. */
const ENTRY_OVERHEAD = 30 + 46 + 2 * 9;
/** The end of central directory record. */
const END_BYTES = 22;

/** Where a file is read from again in pass 2. */
type Source =
	| { readonly kind: "shipfr" }
	| {
			readonly kind: "mount";
			readonly mount: string;
			readonly file: DocumentFile;
			readonly limit: number;
	  };

interface Planned extends ExportManifestFile {
	readonly modifiedAt: string;
	readonly source: Source;
}

/** What pass 1 found: the files with their digests, the files skipped, and the files gone while it read. */
interface Survey {
	readonly files: readonly Planned[];
	readonly skipped: readonly ExportSkipped[];
	readonly gone: readonly string[];
	/** Folders the archive holds even when empty: the folder mounts'. */
	readonly mountFolders: readonly string[];
}

export async function exportArchive(
	content: ContentReader,
	archive: ArchivePorts,
	project: ProjectDetail,
	input: { readonly cwd: string; readonly output?: string },
): Promise<Outcome<ArchiveExport>> {
	const readable = checkProjectReadable(project);
	if (!readable.ok) return readable;
	const root = rootName(project.path);

	// The target first, so an existing file or a folder that can't be written fails before any file is read.
	const target = input.output ?? `${input.cwd.replace(/[\\/]+$/, "")}/${root}.zip`;
	const opened = await archive.writer.open(target);
	if (opened.kind === "exists") return existsError(target);
	const { sink } = opened;
	try {
		const outcome = await writeArchive(content, archive, project, sink, root, target, opened.real);
		if (!outcome.ok) await sink.abort();
		return outcome;
	} catch (error) {
		await sink.abort();
		throw error;
	}
}

/** Pass 1, the manifest, pass 2 and the re-list, into an opened archive; a failure leaves the caller to abort it. */
async function writeArchive(
	content: ContentReader,
	archive: ArchivePorts,
	project: ProjectDetail,
	sink: ArchiveSink,
	root: string,
	target: string,
	real: string,
): Promise<Outcome<ArchiveExport>> {
	if (isWithin(`${project.path}/.shipfr`, real)) {
		return failure(
			"invalid_input",
			`${target} is inside the project's .shipfr folder, which holds only project files.`,
			{ hint: "Give --output a file outside .shipfr.", details: { path: target } },
		);
	}
	const survey = await surveyFiles(content, archive, project, true);
	if (survey.gone.length > 0) return changedError(project, survey.gone);
	const files = [...survey.files].sort((a, b) => compare(a.path, b.path));
	const skipped = [...survey.skipped].sort((a, b) => compare(a.path, b.path));
	const folders = foldersOf(files, survey.mountFolders);

	const manifest: ExportManifest = {
		shipfr_export: EXPORT_MANIFEST_VERSION,
		format: "archive",
		shipfr_version: archive.version,
		project: { uid: project.uid, key: project.key, name: project.name },
		root,
		revision: revisionOf(
			encoder.encode(files.map((file) => `${file.path}\n${file.sha256}\n`).join("")),
		),
		files: files.map(({ path, role, size, sha256 }) => ({ path, role, size, sha256 })),
		skipped,
		left_out: (Object.keys(EXPORT_LEFT_OUT) as ExportLeftOutItem[]).map((what) => ({
			what,
			why: EXPORT_LEFT_OUT[what],
		})),
	};
	const manifestBytes = encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`);
	const tooLarge = checkLimits(root, files, folders, manifestBytes.length);
	if (tooLarge !== null) return tooLarge;

	// The newest file's time stands for the manifest and the folders, so the same files give the same bytes.
	const newest =
		files
			.map((file) => file.modifiedAt)
			.sort(compare)
			.at(-1) ?? "1980-01-01T00:00:00.000Z";
	await sink.add({
		path: `${root}/${EXPORT_MANIFEST_NAME}`,
		bytes: manifestBytes,
		modifiedAt: newest,
	});
	const changed = await writeEntries(content, archive, project, sink, root, files, folders, newest);
	if (changed.length === 0) {
		// Pass 2 checked every file's bytes; a file added or removed since pass 1 is caught here.
		const again = await surveyFiles(content, archive, project, false);
		changed.push(...differences(survey, again));
	}
	if (changed.length > 0) return changedError(project, changed);
	const committed = await sink.commit();
	if (committed.kind === "exists") return existsError(target);
	return success({
		project: { uid: project.uid, key: project.key, name: project.name, path: project.path },
		output: target,
		bytes: committed.bytes,
		revision: manifest.revision,
		root,
		counts: EXPORT_FILE_ROLES.map((role) => ({
			role,
			files: files.filter((file) => file.role === role).length,
		})),
		file_bytes: files.reduce((sum, file) => sum + file.size, 0),
		skipped,
		left_out: manifest.left_out.map((item) => item.what),
	});
}

/**
 * Pass 2: each folder, and each file read again and written only when its digest is pass 1's. Answers the paths
 * that changed or went; nothing more is written once one has.
 */
async function writeEntries(
	content: ContentReader,
	archive: ArchivePorts,
	project: ProjectDetail,
	sink: ArchiveSink,
	root: string,
	files: readonly Planned[],
	folders: readonly string[],
	newest: string,
): Promise<string[]> {
	// Folders and files in one path order, each folder just before what it holds.
	const entries = [
		...folders.map((folder) => ({ name: `${folder}/`, file: null })),
		...files.map((file) => ({ name: file.path, file })),
	].sort((a, b) => compare(a.name, b.name));
	const changed: string[] = [];
	for (const { name, file } of entries) {
		if (file === null) {
			if (changed.length === 0)
				await sink.add({ path: `${root}/${name}`, bytes: null, modifiedAt: newest });
			continue;
		}
		const read = await readAgain(content, archive, project, file);
		if (read === null || digestOf(read) !== file.sha256) {
			changed.push(file.path);
			continue;
		}
		if (changed.length === 0) {
			await sink.add({ path: `${root}/${file.path}`, bytes: read, modifiedAt: file.modifiedAt });
		}
	}
	return changed;
}

async function readAgain(
	content: ContentReader,
	archive: ArchivePorts,
	project: ProjectDetail,
	file: Planned,
): Promise<Uint8Array | null> {
	if (file.source.kind === "shipfr") {
		const read = await archive.files.readShipfrFile(project.path, file.path, EXPORT_FILE_MAX_BYTES);
		return read.kind === "read" ? read.bytes : null;
	}
	const read = await content.readDocument(
		project.path,
		file.source.mount,
		file.source.file,
		file.source.limit,
	);
	return read.kind === "read" ? read.bytes : null;
}

/**
 * Lists every file the archive takes and, when `hash` (pass 1), reads and hashes each. Without `hash` (the re-list)
 * nothing is opened, and sizes and digests are left empty.
 */
async function surveyFiles(
	content: ContentReader,
	archive: ArchivePorts,
	project: ProjectDetail,
	hash: boolean,
): Promise<Survey> {
	const files: Planned[] = [];
	const skipped: ExportSkipped[] = [];
	const gone: string[] = [];
	const seen = new Set<string>();

	const listing = await archive.files.listShipfrFiles(project.path);
	if (listing.kind === "unreadable") {
		return failSurvey(project, listing.message);
	}
	for (const entry of listing.entries) {
		seen.add(entry.path);
		if (entry.kind !== "file") {
			skipped.push({
				path: entry.path,
				reason:
					entry.kind === "symlink"
						? "symlink"
						: entry.kind === "unreadable"
							? "unreadable"
							: "not_regular",
			});
			continue;
		}
		if (entry.size > EXPORT_FILE_MAX_BYTES) {
			skipped.push({ path: entry.path, reason: "too_large" });
			continue;
		}
		const role = shipfrRole(entry.path);
		if (!hash) {
			files.push(planned(entry.path, role, 0, "", entry.modifiedAt, { kind: "shipfr" }));
			continue;
		}
		const read = await archive.files.readShipfrFile(
			project.path,
			entry.path,
			EXPORT_FILE_MAX_BYTES,
		);
		if (read.kind === "refused") {
			if (read.reason === "missing") gone.push(entry.path);
			else skipped.push({ path: entry.path, reason: read.reason });
			continue;
		}
		files.push(
			planned(entry.path, role, read.bytes.length, digestOf(read.bytes), read.modifiedAt, {
				kind: "shipfr",
			}),
		);
	}

	const mounts = await resolveMounts(content, project);
	for (const [role, wanted, limit] of [
		["document", undefined, EXPORT_FILE_MAX_BYTES],
		["image", isImageName, MAX_IMAGE_BYTES],
	] as const) {
		const collected = await collectDocuments(content, project, mounts, wanted);
		for (const file of collected.skipped) {
			if (seen.has(file.path)) continue;
			seen.add(file.path);
			skipped.push({ path: file.path, reason: "symlink" });
		}
		for (const [path, { mount, file }] of collected.owner) {
			if (seen.has(path)) continue;
			seen.add(path);
			const source: Source = { kind: "mount", mount: mount.mount.path, file, limit };
			if (file.size > limit) {
				skipped.push({ path, reason: "too_large" });
				continue;
			}
			if (!hash) {
				files.push(planned(path, role, 0, "", file.modifiedAt, source));
				continue;
			}
			const read = await content.readDocument(project.path, mount.mount.path, file, limit);
			if (read.kind === "refused") {
				if (read.reason === "missing") gone.push(path);
				else skipped.push({ path, reason: read.reason === "too_large" ? "too_large" : "symlink" });
				continue;
			}
			files.push(
				planned(path, role, read.bytes.length, digestOf(read.bytes), read.modifiedAt, source),
			);
		}
	}
	const mountFolders = mounts
		.filter((mount) => mount.held === "folder" && mount.mount.path !== ".")
		.map((mount) => mount.mount.path);
	return { files, skipped, gone, mountFolders };
}

function planned(
	path: string,
	role: ExportFileRole,
	size: number,
	sha256: string,
	modifiedAt: string,
	source: Source,
): Planned {
	return { path, role, size, sha256, modifiedAt, source };
}

/** `.shipfr/` can't be listed: the export stops, as for an unavailable project. */
function failSurvey(project: ProjectDetail, message: string): never {
	throw new PortFailure({
		code: "project.unavailable",
		message: `The project at ${project.path} can't be exported: its .shipfr folder can't be listed (${message}).`,
		hint: "Check the folder's permissions, then run shipfr export archive again.",
		details: { uid: project.uid, path: project.path },
	});
}

/** The paths listed in one survey and not the other: files added or removed while exporting. */
function differences(before: Survey, after: Survey): string[] {
	const paths = (survey: Survey): Set<string> =>
		new Set([...survey.files.map((file) => file.path), ...survey.skipped.map((file) => file.path)]);
	const was = paths(before);
	const now = paths(after);
	return [
		...[...was].filter((path) => !now.has(path)),
		...[...now].filter((path) => !was.has(path)),
	].sort(compare);
}

function shipfrRole(path: string): ExportFileRole {
	if (path === ".shipfr/project.md") return "descriptor";
	const match = /^\.shipfr\/([^/]+)\/[^/]+\.md$/.exec(path);
	return (match?.[1] === undefined ? undefined : SHIPFR_ROLES[match[1]]) ?? "other";
}

/** Every folder that holds an archived file, and the folder mounts', each with its parents; sorted. */
function foldersOf(files: readonly Planned[], mountFolders: readonly string[]): string[] {
	const folders = new Set<string>();
	const addWithParents = (folder: string): void => {
		const segments = folder.split("/");
		for (let i = 1; i <= segments.length; i++) folders.add(segments.slice(0, i).join("/"));
	};
	for (const file of files) {
		const slash = file.path.lastIndexOf("/");
		if (slash > 0) addWithParents(file.path.slice(0, slash));
	}
	for (const folder of mountFolders) addWithParents(folder);
	return [...folders].sort(compare);
}

/** Refuses an archive a zip without ZIP64 can't hold, before anything is written. */
export function checkLimits(
	root: string,
	files: readonly Planned[],
	folders: readonly string[],
	manifestBytes: number,
): Outcome<ArchiveExport> | null {
	const entries = files.length + folders.length + 1;
	const nameBytes = (path: string): number => encoder.encode(`${root}/${path}`).length;
	const bytes =
		files.reduce((sum, file) => sum + file.size + ENTRY_OVERHEAD + 2 * nameBytes(file.path), 0) +
		folders.reduce((sum, folder) => sum + ENTRY_OVERHEAD + 2 * (nameBytes(folder) + 1), 0) +
		manifestBytes +
		ENTRY_OVERHEAD +
		2 * nameBytes(EXPORT_MANIFEST_NAME) +
		END_BYTES;
	if (entries <= EXPORT_MAX_ENTRIES && bytes <= EXPORT_MAX_BYTES) return null;
	return failure(
		"export.too_large",
		entries > EXPORT_MAX_ENTRIES
			? `The project has ${entries} files and folders to archive; a zip archive ShipFR writes holds at most ${EXPORT_MAX_ENTRIES}.`
			: `The project's files come to about ${bytes} bytes; a zip archive ShipFR writes holds at most 4 GiB.`,
		{
			hint: "Nothing was written. Copy the project folder with your own tools, or move large files out of its mounts.",
			details: { entries, bytes },
		},
	);
}

function changedError(project: ProjectDetail, paths: readonly string[]): Outcome<ArchiveExport> {
	const shown = paths.slice(0, 5).join(", ");
	return failure(
		"export.changed",
		`${paths.length === 1 ? "A file" : `${paths.length} files`} of ${project.key ?? project.path} changed while exporting (${shown}${paths.length > 5 ? ", ..." : ""}), so no archive was written.`,
		{
			hint: "Run shipfr export archive again once nothing is writing to the project.",
			details: { paths },
		},
	);
}

function existsError(target: string): Outcome<ArchiveExport> {
	return failure(
		"export.exists",
		`${target} already exists; export archive never replaces a file.`,
		{
			hint: "Remove it, or give --output another name.",
			details: { path: target },
		},
	);
}

/** The project root folder's name, the archive's top folder: its last segment, in NFC. */
function rootName(path: string): string {
	const segments = path.split(/[\\/]+/).filter((segment) => segment !== "");
	return (segments.at(-1) ?? "project").normalize("NFC");
}

function isWithin(folder: string, path: string): boolean {
	return path === folder || path.startsWith(`${folder}/`);
}

function digestOf(bytes: Uint8Array): string {
	return revisionOf(bytes).slice("sha256:".length);
}

/** Code-unit order, the same on every machine (no locale). */
function compare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}
