import {
	type ArchiveExport,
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
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { parseSource, readLinks, revisionOf } from "@shipfr/markdown";
import { backupNameProblem } from "./backup-names.ts";
import { collectDocuments, keptOutOf, resolveMounts } from "./docs.ts";
import { type Exclusions, exclusionsOf } from "./exclusions.ts";
import { isImageName } from "./images.ts";
import { contentLimits } from "./limits.ts";
import { failure, success } from "./outcome.ts";
import { pathsOf } from "./paths.ts";
import {
	type ArchivePorts,
	type ArchiveSink,
	type ContentReader,
	type DocumentFile,
	type MachinePaths,
	PortFailure,
	type ShipfrFilesReader,
} from "./ports.ts";
import { resolveAddress } from "./relative-address.ts";
import { checkProjectReadable } from "./writable.ts";

/**
 * `shipfr export archive` (SHIP-315.2, ADR 0025): the project's files as they are on disk, in one zip under a top
 * folder, with the manifest `shipfr-export.json`. Every file under `.shipfr/`, the mounts' documents, the images in
 * folder mounts and the local images issue bodies name (ADR 0032's amendment) go in byte for byte; nothing in the
 * project is written. A backup (ADR 0032) writes the same content part through `planContent` and `writeContent`.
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
export const ENTRY_OVERHEAD = 30 + 46 + 2 * 9;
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

export interface Planned extends ExportManifestFile {
	readonly modifiedAt: string;
	readonly source: Source;
	/** Pass 1's bytes of a Markdown file, kept when asked (a backup's link audit reads them); null otherwise. */
	readonly bytes: Uint8Array | null;
}

/** What became of an image an issue body names (ADR 0032's amendment of ADR 0025), or another record's `left_out`. */
export interface BodyImage {
	/** The issue file, or the other record's, relative to the project root. */
	readonly from: string;
	/** The address as written. */
	readonly address: string;
	/** The path it names, relative to the project root; null when it names none (outside the root, a bad form). */
	readonly path: string | null;
	/**
	 * `taken` (in the archive), `already` (in it through a mount), `too_large` and `symlink` (skipped), `outside_root`,
	 * `missing`, `excluded` (`.shipfr`, a hidden folder or `node_modules`), `left_out` (skipped: its mount's exclusions)
	 * or `not_image`.
	 */
	readonly outcome:
		| "taken"
		| "already"
		| "too_large"
		| "symlink"
		| "outside_root"
		| "missing"
		| "excluded"
		| "left_out"
		| "not_image";
}

/** What pass 1 found: the files with their digests, the files skipped, and the files gone while it read. */
interface Survey {
	readonly files: readonly Planned[];
	readonly skipped: readonly ExportSkipped[];
	readonly gone: readonly string[];
	/** Folders the archive holds even when empty: the folder mounts'. */
	readonly mountFolders: readonly string[];
	/** Each local image an issue body names, and what became of it; and each another record names that is left out. */
	readonly images: readonly BodyImage[];
}

/** Pass 1 and the manifest of a content part: what `writeContent` writes, unless a file changes first. */
export interface ContentPlan {
	readonly root: string;
	readonly survey: Survey;
	/** Sorted by path. */
	readonly files: readonly Planned[];
	readonly skipped: readonly ExportSkipped[];
	readonly folders: readonly string[];
	readonly manifest: ExportManifest;
	readonly manifestBytes: Uint8Array;
	/** The newest file's time, which the manifest and the folders take. */
	readonly newest: string;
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

	// The target first, so an existing file or a folder that can't be written fails before any file is read. It is
	// joined by the machine's rules, so on Windows its name follows a `\\` like the rest of the path.
	const target = input.output ?? pathsOf(content).join(input.cwd, `${root}.zip`);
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
	if (inShipfrFolder(pathsOf(content), project, real)) {
		return failure(
			"invalid_input",
			`${target} is inside the project's .shipfr folder, which holds only project files.`,
			{ hint: "Give --output a file outside .shipfr.", details: { path: target } },
		);
	}
	const planned = await planContent(content, archive.files, archive.version, project, false);
	if (!planned.ok) return planned;
	const plan = planned.value;
	const tooLarge = checkLimits(root, plan.files, plan.folders, plan.manifestBytes.length);
	if (tooLarge !== null) return tooLarge;
	const changed = await writeContent(content, archive.files, project, sink, plan);
	if (changed.length > 0) return changedError(project, changed);
	const committed = await sink.commit();
	if (committed.kind === "exists") return existsError(target);
	return success({
		project: { uid: project.uid, key: project.key, name: project.name, path: project.path },
		output: target,
		bytes: committed.bytes,
		revision: plan.manifest.revision,
		root,
		counts: countsOf(plan.files),
		file_bytes: plan.files.reduce((sum, file) => sum + file.size, 0),
		skipped: plan.skipped,
		left_out: plan.manifest.left_out.map((item) => item.what),
	});
}

/** How many files of each role, every role in `EXPORT_FILE_ROLES`'s order. */
export function countsOf(
	files: readonly Planned[],
): { readonly role: ExportFileRole; readonly files: number }[] {
	return EXPORT_FILE_ROLES.map((role) => ({
		role,
		files: files.filter((file) => file.role === role).length,
	}));
}

/**
 * Pass 1 of a content part (ADR 0025): every file listed, read and hashed, and the manifest made. For a backup
 * (ADR 0032), `backup` keeps the Markdown files' bytes for its link audit and skips a file or a mounted folder whose
 * name a restore refuses (`backupNameProblem`: `name_too_long`, `name_not_restorable`), so no backup is made that can't
 * restore. A file gone while it read is `export.changed`.
 */
export async function planContent(
	content: ContentReader,
	reader: ShipfrFilesReader,
	version: string,
	project: ProjectDetail,
	backup: boolean,
): Promise<Outcome<ContentPlan>> {
	const root = rootName(project.path);
	const survey = await surveyFiles(content, reader, project, { hash: true, keep: backup });
	if (survey.gone.length > 0) return changedError(project, survey.gone);
	const files: Planned[] = [];
	const unnameable: ExportSkipped[] = [];
	for (const file of survey.files) {
		const skip = backup ? nameSkip(root, file.path) : null;
		if (skip === null) files.push(file);
		else unnameable.push(skip);
	}
	files.sort((a, b) => compare(a.path, b.path));
	const mountFolders: string[] = [];
	for (const folder of survey.mountFolders) {
		const skip = backup ? nameSkip(root, folder) : null;
		if (skip === null) mountFolders.push(folder);
		// A folder that held files is named by them.
		else if (!unnameable.some((file) => file.path.startsWith(`${folder}/`))) unnameable.push(skip);
	}
	const skipped = [...survey.skipped, ...unnameable].sort((a, b) => compare(a.path, b.path));
	const folders = foldersOf(files, mountFolders);
	const manifest: ExportManifest = {
		shipfr_export: EXPORT_MANIFEST_VERSION,
		format: "archive",
		shipfr_version: version,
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
	// The newest file's time stands for the manifest and the folders, so the same files give the same bytes.
	const newest =
		files
			.map((file) => file.modifiedAt)
			.sort(compare)
			.at(-1) ?? "1980-01-01T00:00:00.000Z";
	return success({
		root,
		survey,
		files,
		skipped,
		folders,
		manifest,
		manifestBytes: encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`),
		newest,
	});
}

/** The skip of the file or folder at `path` whose name a restore would refuse; null when it wouldn't. */
function nameSkip(root: string, path: string): ExportSkipped | null {
	const named = backupNameProblem(root, path);
	if (named === null) return null;
	return named.problem === "name_too_long"
		? { path, reason: "name_too_long" }
		: { path, reason: "name_not_restorable", problem: named.problem };
}

/**
 * Writes a planned content part: the manifest, then pass 2 (each file read again and written only when its digest is
 * pass 1's), then the re-list. Answers the paths that changed, were added or went; none means the part is written.
 */
export async function writeContent(
	content: ContentReader,
	reader: ShipfrFilesReader,
	project: ProjectDetail,
	sink: ArchiveSink,
	plan: ContentPlan,
): Promise<string[]> {
	await sink.add({
		path: `${plan.root}/${EXPORT_MANIFEST_NAME}`,
		bytes: plan.manifestBytes,
		modifiedAt: plan.newest,
	});
	const changed = await writeEntries(
		content,
		reader,
		project,
		sink,
		plan.root,
		plan.files,
		plan.folders,
		plan.newest,
	);
	if (changed.length === 0) {
		// Pass 2 checked every file's bytes; a file added or removed since pass 1 is caught here.
		const again = await surveyFiles(content, reader, project, {
			hash: false,
			keep: false,
			images: plan.survey,
		});
		changed.push(...differences(plan.survey, again));
	}
	return changed;
}

/**
 * Pass 2: each folder, and each file read again and written only when its digest is pass 1's. Answers the paths
 * that changed or went; nothing more is written once one has.
 */
async function writeEntries(
	content: ContentReader,
	reader: ShipfrFilesReader,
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
		const read = await readAgain(content, reader, project, file);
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
	reader: ShipfrFilesReader,
	project: ProjectDetail,
	file: Planned,
): Promise<Uint8Array | null> {
	if (file.source.kind === "shipfr") {
		const max = contentLimits(content).asset_bytes;
		const read = await reader.readShipfrFile(project.path, file.path, max);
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
 * nothing is opened, and sizes and digests are left empty; the issue bodies' images are `images`' (pass 1's), since
 * pass 2 checked both the bodies and the images.
 */
async function surveyFiles(
	content: ContentReader,
	reader: ShipfrFilesReader,
	project: ProjectDetail,
	options: { readonly hash: boolean; readonly keep: boolean; readonly images?: Survey },
): Promise<Survey> {
	const { hash, keep } = options;
	const limits = contentLimits(content);
	/** A file over `limits.asset_bytes` or `limits.image_bytes`: skipped as `too_large`, the limit named (ADR 0033). */
	const tooLarge = (path: string, limit: "asset_bytes" | "image_bytes"): ExportSkipped => ({
		path,
		reason: "too_large",
		limit,
		max: limits[limit],
	});
	const files: Planned[] = [];
	const skipped: ExportSkipped[] = [];
	const gone: string[] = [];
	const seen = new Set<string>();
	/** The records read in pass 1 whose text may name an image; only an issue's own images are taken. */
	const naming: { readonly path: string; readonly bytes: Uint8Array; readonly takes: boolean }[] =
		[];
	const kept = (path: string, bytes: Uint8Array): Uint8Array | null =>
		keep && /\.(md|markdown)$/i.test(path) ? bytes : null;

	const listing = await reader.listShipfrFiles(project.path);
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
		if (entry.size > limits.asset_bytes) {
			skipped.push(tooLarge(entry.path, "asset_bytes"));
			continue;
		}
		const role = shipfrRole(entry.path);
		if (!hash) {
			files.push(planned(entry.path, role, 0, "", entry.modifiedAt, { kind: "shipfr" }, null));
			continue;
		}
		const read = await reader.readShipfrFile(project.path, entry.path, limits.asset_bytes);
		if (read.kind === "refused") {
			if (read.reason === "missing") gone.push(entry.path);
			else if (read.reason === "too_large") skipped.push(tooLarge(entry.path, "asset_bytes"));
			else skipped.push({ path: entry.path, reason: read.reason });
			continue;
		}
		if (entry.path.endsWith(".md") && mayNameImage(read.bytes)) {
			naming.push({ path: entry.path, bytes: read.bytes, takes: role === "issue" });
		}
		files.push(
			planned(
				entry.path,
				role,
				read.bytes.length,
				digestOf(read.bytes),
				read.modifiedAt,
				{ kind: "shipfr" },
				kept(entry.path, read.bytes),
			),
		);
	}

	const mounts = await resolveMounts(content, project);
	for (const [role, wanted, name] of [
		["document", undefined, "asset_bytes"],
		["image", isImageName, "image_bytes"],
	] as const) {
		const limit = limits[name];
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
				skipped.push(tooLarge(path, name));
				continue;
			}
			if (!hash) {
				files.push(planned(path, role, 0, "", file.modifiedAt, source, null));
				continue;
			}
			const read = await content.readDocument(project.path, mount.mount.path, file, limit);
			if (read.kind === "refused") {
				if (read.reason === "missing") gone.push(path);
				else if (read.reason === "too_large") skipped.push(tooLarge(path, name));
				else skipped.push({ path, reason: "symlink" });
				continue;
			}
			files.push(
				planned(
					path,
					role,
					read.bytes.length,
					digestOf(read.bytes),
					read.modifiedAt,
					source,
					role === "document" ? kept(path, read.bytes) : null,
				),
			);
		}
	}
	const mountFolders = mounts
		.filter((mount) => mount.held === "folder" && mount.mount.path !== ".")
		.map((mount) => mount.mount.path);

	if (!hash) {
		// The re-list: pass 1's body images, each still where pass 2 read it.
		const before = options.images;
		for (const file of before?.files ?? []) {
			if (file.source.kind === "mount" && file.source.mount === "." && !seen.has(file.path)) {
				seen.add(file.path);
				files.push(planned(file.path, file.role, 0, "", file.modifiedAt, file.source, null));
			}
		}
		for (const image of before?.images ?? []) {
			if (image.path === null || seen.has(image.path)) continue;
			if (image.outcome === "too_large") {
				seen.add(image.path);
				skipped.push(tooLarge(image.path, "image_bytes"));
			} else if (image.outcome === "symlink" || image.outcome === "left_out") {
				seen.add(image.path);
				skipped.push({
					path: image.path,
					reason: image.outcome === "symlink" ? "symlink" : "excluded",
				});
			}
		}
		return { files, skipped, gone, mountFolders, images: before?.images ?? [] };
	}

	const images: BodyImage[] = [];
	const keptOut = await keptOutOf(content, project);
	/** The images left out so far: another record that names one is told so too. */
	const leftOut = new Set<string>();
	for (const record of naming) {
		const survey = { seen, leftOut, keptOut, takes: record.takes };
		for (const address of bodyImageAddresses(record.bytes)) {
			const found = await bodyImage(content, project, survey, address);
			if (found === null) continue;
			images.push({ from: record.path, address, ...found.image });
			if (found.take === null) continue;
			seen.add(found.take.path);
			if (found.take.kind === "skipped") {
				if (found.take.reason === "excluded") leftOut.add(found.take.path);
				skipped.push(
					found.take.reason === "too_large"
						? tooLarge(found.take.path, "image_bytes")
						: { path: found.take.path, reason: found.take.reason },
				);
			} else if (found.take.kind === "gone") {
				gone.push(found.take.path);
			} else {
				files.push(found.take.file);
			}
		}
	}
	return { files, skipped, gone, mountFolders, images };
}

/** Whether a record's bytes hold `![`, which every image in Markdown starts with: one without is never parsed. */
function mayNameImage(bytes: Uint8Array): boolean {
	for (let at = bytes.indexOf(0x21); at !== -1; at = bytes.indexOf(0x21, at + 1)) {
		if (bytes[at + 1] === 0x5b) return true;
	}
	return false;
}

/** The image addresses a record's body writes, each once, in order (`![alt](address)`). */
function bodyImageAddresses(bytes: Uint8Array): string[] {
	const parsed = parseSource(bytes);
	if (!parsed.ok || parsed.body === null) return [];
	const seen = new Set<string>();
	const addresses: string[] = [];
	for (const link of readLinks(parsed.body, { images: true })) {
		if (link.kind !== "image" || seen.has(link.url)) continue;
		seen.add(link.url);
		addresses.push(link.url);
	}
	return addresses;
}

type BodyImageTake =
	| { readonly kind: "file"; readonly path: string; readonly file: Planned }
	| {
			readonly kind: "skipped";
			readonly path: string;
			readonly reason: "too_large" | "symlink" | "excluded";
	  }
	| { readonly kind: "gone"; readonly path: string };

/**
 * Finds one image an issue body names as `images.ts` resolves it: against the project root, inside it, outside the
 * default exclusions, named as an image, never through a link, at most `limits.image_bytes`; read and hashed when it is
 * not in the archive yet. An address with a scheme is no local image. One that its mounts keep out (`keptOutOf`, by the
 * path written, the path listed and where the file really is) is skipped as `excluded`.
 *
 * Another record's image (`takes` false: a comment's, a milestone's) is never carried: null, unless it is kept out, so
 * the person is told of that one too.
 */
async function bodyImage(
	content: ContentReader,
	project: ProjectDetail,
	survey: {
		readonly seen: ReadonlySet<string>;
		readonly leftOut: ReadonlySet<string>;
		readonly keptOut: Exclusions;
		readonly takes: boolean;
	},
	address: string,
): Promise<{
	readonly image: Pick<BodyImage, "path" | "outcome">;
	readonly take: BodyImageTake | null;
} | null> {
	const { seen, leftOut, keptOut, takes } = survey;
	const none = (outcome: BodyImage["outcome"], path: string | null = null) =>
		takes || outcome === "left_out" ? { image: { path, outcome }, take: null } : null;
	const resolved = resolveAddress(address, "");
	if (!resolved.ok) {
		return resolved.reason === "outside_root" || isAbsoluteAddress(address)
			? none("outside_root")
			: none("not_image");
	}
	const path = resolved.path;
	const exclusions = exclusionsOf([]);
	if (exclusions.excludes(path)) return none("excluded", path);
	if (!isImageName(path)) return none("not_image", path);
	if (leftOut.has(path)) return none("left_out", path);
	if (seen.has(path)) return none("already", path);
	let kept = keptOut.excludes(path);
	const located = await content.locateDocument(project.path, ".", path, (rel) => {
		kept ||= keptOut.excludes(rel);
		return exclusions.excludes(rel);
	});
	if (located.kind === "refused") {
		if (located.reason === "missing") return none("missing", path);
		if (located.reason === "excluded") return none("excluded", path);
		if (located.reason === "outside_root") return none("outside_root", path);
		if (!takes) return null;
		return {
			image: { path, outcome: "symlink" },
			take: { kind: "skipped", path, reason: "symlink" },
		};
	}
	// The listed spelling can differ in case or normalization: it is the file's name in the archive.
	const listed = located.file.path;
	if (exclusions.excludes(listed)) return none("excluded", listed);
	if (!isImageName(listed)) return none("not_image", listed);
	if (leftOut.has(listed)) return none("left_out", listed);
	if (seen.has(listed)) return none("already", listed);
	if (kept || keptOut.excludes(listed)) {
		return {
			image: { path: listed, outcome: "left_out" },
			take: { kind: "skipped", path: listed, reason: "excluded" },
		};
	}
	if (!takes) return null;
	const max = contentLimits(content).image_bytes;
	if (located.file.size > max) {
		return {
			image: { path: listed, outcome: "too_large" },
			take: { kind: "skipped", path: listed, reason: "too_large" },
		};
	}
	const read = await content.readDocument(project.path, ".", located.file, max);
	if (read.kind === "refused") {
		if (read.reason === "missing") {
			return { image: { path: listed, outcome: "taken" }, take: { kind: "gone", path: listed } };
		}
		const reason = read.reason === "too_large" ? "too_large" : "symlink";
		return {
			image: { path: listed, outcome: reason },
			take: { kind: "skipped", path: listed, reason },
		};
	}
	const source: Source = { kind: "mount", mount: ".", file: located.file, limit: max };
	return {
		image: { path: listed, outcome: "taken" },
		take: {
			kind: "file",
			path: listed,
			file: planned(
				listed,
				"image",
				read.bytes.length,
				digestOf(read.bytes),
				read.modifiedAt,
				source,
				null,
			),
		},
	};
}

function planned(
	path: string,
	role: ExportFileRole,
	size: number,
	sha256: string,
	modifiedAt: string,
	source: Source,
	bytes: Uint8Array | null,
): Planned {
	return { path, role, size, sha256, modifiedAt, source, bytes };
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

export function shipfrRole(path: string): ExportFileRole {
	if (path === ".shipfr/project.md") return "descriptor";
	const match = /^\.shipfr\/([^/]+)\/[^/]+\.md$/.exec(path);
	const folder = match?.[1] ?? "";
	// Only the table's own folders: `.shipfr/constructor/` is `other`.
	return (Object.hasOwn(SHIPFR_ROLES, folder) ? SHIPFR_ROLES[folder] : undefined) ?? "other";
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
export function checkLimits<T = ArchiveExport>(
	root: string,
	files: readonly Planned[],
	folders: readonly string[],
	manifestBytes: number,
	/** What a backup adds beside the content part: its entries, and their bytes with their headers. */
	extra: { readonly entries: number; readonly bytes: number } = { entries: 0, bytes: 0 },
): Outcome<T> | null {
	const entries = files.length + folders.length + 1 + extra.entries;
	const nameBytes = (path: string): number => encoder.encode(`${root}/${path}`).length;
	const bytes =
		files.reduce((sum, file) => sum + file.size + ENTRY_OVERHEAD + 2 * nameBytes(file.path), 0) +
		folders.reduce((sum, folder) => sum + ENTRY_OVERHEAD + 2 * (nameBytes(folder) + 1), 0) +
		manifestBytes +
		ENTRY_OVERHEAD +
		2 * nameBytes(EXPORT_MANIFEST_NAME) +
		extra.bytes +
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

/** `export.changed`: files changed while exporting or backing up, so nothing was written. */
export function changedError<T = ArchiveExport>(
	project: ProjectDetail,
	paths: readonly string[],
	what: "archive" | "backup" = "archive",
): Outcome<T> {
	const shown = paths.slice(0, 5).join(", ");
	return failure(
		"export.changed",
		`${paths.length === 1 ? "A file" : `${paths.length} files`} of ${project.key ?? project.path} changed while ${what === "archive" ? "exporting" : "backing up"} (${shown}${paths.length > 5 ? ", ..." : ""}), so no ${what} was written.`,
		{
			hint: `Run shipfr ${what === "archive" ? "export archive" : "backup create"} again once nothing is writing to the project.`,
			details: { paths },
		},
	);
}

/** `export.exists`: the target is there, and is never replaced. */
export function existsError<T = ArchiveExport>(
	target: string,
	what: "archive" | "backup" = "archive",
): Outcome<T> {
	return failure(
		"export.exists",
		`${target} already exists; ${what === "archive" ? "export archive" : "backup create"} never replaces a file.`,
		{
			hint: "Remove it, or give --output another name.",
			details: { path: target },
		},
	);
}

/**
 * An address naming a place on this machine rather than in the project (`/etc/x.png`, `\\server\x.png`, `C:/x.png`):
 * `resolveAddress` refuses its form, and for an image it is a link out of the project, as one above the root is.
 */
export function isAbsoluteAddress(address: string): boolean {
	return /^\s*([/\\]|[A-Za-z]:[/\\])/.test(address);
}

/** The project root folder's name, the archive's top folder: its last segment, in NFC. */
export function rootName(path: string): string {
	const segments = path.split(/[\\/]+/).filter((segment) => segment !== "");
	return (segments.at(-1) ?? "project").normalize("NFC");
}

/** Whether `real`, a machine path, is in the project's `.shipfr` folder, by this system's path rules (ADR 0036). */
export function inShipfrFolder(paths: MachinePaths, project: ProjectDetail, real: string): boolean {
	return paths.inside(paths.join(project.path, ".shipfr"), real);
}

export function digestOf(bytes: Uint8Array): string {
	return revisionOf(bytes).slice("sha256:".length);
}

/** Code-unit order, the same on every machine (no locale). */
export function compare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}
