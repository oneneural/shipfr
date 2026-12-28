import {
	closeSync,
	constants,
	type Dirent,
	fstatSync,
	lstatSync,
	openSync,
	readFileSync,
} from "node:fs";
import { access, lstat, open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { DEFAULT_LIMITS, LIMIT_SPECS, type ParsedSource } from "@shipfr/contracts";
import {
	type ContentStore,
	type DescriptorField,
	type DescriptorFieldsEdit,
	type DescriptorFieldsWrite,
	type DescriptorListEdit,
	type DescriptorReplace,
	type DescriptorWrite,
	type DocumentCreateWrite,
	type DocumentEdit,
	type DocumentFolderProblem,
	type DocumentIdentity,
	type DocumentMove,
	type DocumentRemove,
	type DocumentRevisionRead,
	type DocumentTarget,
	type DocumentWrite,
	type ExecutionAppend,
	type ExecutionTextsRead,
	type ExecutionWrite,
	type FieldsEdit,
	grouped,
	type IssueCreateWrite,
	type IssueFolderRead,
	type IssueStampsRead,
	type IssueWrite,
	type LimitsSource,
	type LinkOut,
	limitFailure,
	linkOutReason,
	type ModifiedTime,
	type NewDocument,
	type NewIssueFile,
	overLimitDetails,
	overLimitReason,
	PortFailure,
	type PreparedFile,
	REVIEW_TEMP_PREFIX,
	type RecordRemove,
	type RemovalState,
	type SourceRead,
	type WriteEntry,
	type WriteJournal,
	type WritePlan,
	type WrittenFile,
} from "@shipfr/core";
import {
	appendExecutionEntry,
	editDocument,
	editListItems,
	editSource,
	formatNewFile,
	parseSource,
	revisionOf,
} from "@shipfr/markdown";
import {
	clearLeftover,
	createFile,
	finishPlacedFile,
	leftoverName,
	placeFile,
	replaceFile,
	syncFolder,
	tempPath,
	unplaceFile,
} from "./atomic.ts";
import { createDocumentReader, type OpenForRead, stampOf } from "./documents.ts";
import { changeIf, type FileOps, nodeFileOps } from "./file-ops.ts";
import { createFolderCheck } from "./folder-check.ts";
import { errorCode, ioFailure } from "./io-failure.ts";
import { createMachinePaths } from "./machine-paths.ts";
import { createParseCache, EXECUTION_CACHE_BYTES, executionMemory } from "./parse-cache.ts";
import { createProjectFiles, type ProjectFiles } from "./project-files.ts";
import { createFolderRuns, type FolderRun, linkOut, type ProjectLinks } from "./project-links.ts";

/**
 * The most a recovery reads of a file it compares (a temporary file, one placed by an interrupted write): the highest
 * `limits.document_bytes`, so lowering the limit never changes how a write left open is settled.
 */
const RECOVERY_MAX_BYTES = LIMIT_SPECS.document_bytes.max;
const NOT_THERE = new Set(["ENOENT", "ENOTDIR"]);
const encoder = new TextEncoder();

export interface ContentStoreOptions {
	/** The calls an issue write makes; tests pass failing ones. */
	readonly fileOps?: FileOps;
	/** How a document is opened for reading; tests pass a recording one. */
	readonly openDocument?: OpenForRead;
	/**
	 * The most bytes of issue files whose parses are kept for reuse (16 MiB by default), and the most memory the kept
	 * execution files' take (32 MiB by default); tests pass a small one for both.
	 */
	readonly parseCacheBytes?: number;
	/** `limits.document_bytes` (ADR 0033), what every project file is read and written up to; none: its default. */
	readonly limits?: LimitsSource;
	/** The platform whose machine path rules core compares by (ADR 0036, call 7); none: core compares paths as text. */
	readonly platform?: NodeJS.Platform;
	/** The person's own folders an absolute link may be spelled through (`LinkRules.places`); none by default. */
	readonly places?: readonly string[];
	/** Hears which file's text is worked on (`ContentReader.workingOn`): the service's, to name one that takes long. */
	readonly workingOn?: (root: string, file: string | null) => void;
}

/**
 * Project files on disk. Reading never writes, creates or touches anything (SHIP-45), and goes through no link that
 * leads out of the project: every look at a project's folder or file asks `linkOut` right before it, and a run of reads
 * from one record folder asks once before and once after (SHIP-709).
 */
export function createFileContentStore({
	fileOps = nodeFileOps,
	openDocument,
	parseCacheBytes,
	limits,
	platform,
	places = [],
	workingOn,
}: ContentStoreOptions = {}): ContentStore {
	/** `limits.document_bytes` now: a file larger is not read, and no write leaves one larger (ADR 0033). */
	const max = (): number => (limits?.current() ?? DEFAULT_LIMITS).document_bytes;
	/** Refuses, before anything is written, a write that would leave `path` larger than `limits.document_bytes`. */
	const fits = (path: string, size: number): void => {
		const limit = max();
		if (size > limit) {
			throw limitFailure("document_bytes", limit, size, shipfrPath(path), shipfrPath(path));
		}
	};
	const linksOf = (root: string): ProjectLinks => ({
		linkOut: (path) => linkOut(root, path, { places }),
	});
	const runOf = createFolderRuns({ places });
	/** `parse`, with the file at `path` named while it runs: its bytes were read, so its folder was judged before. */
	const naming =
		(root: string, path: string, parse: Parse = parseSource): Parse =>
		(bytes) => {
			if (workingOn === undefined) return parse(bytes);
			workingOn(root, shipfrPath(path));
			try {
				return parse(bytes);
			} finally {
				workingOn(root, null);
			}
		};
	const readRegular = (root: string, path: string, parse?: Parse): Promise<SourceRead> =>
		readRegularUpTo(runOf(root, dirname(path)), path, max(), naming(root, path, parse));
	/**
	 * Each named file of a record folder as `use` takes its bytes (null for one that isn't a regular file, or is over the
	 * limit), read in one synchronous run: the folder is judged before it, and after it, when a link gives nothing.
	 */
	const filesIn = <T>(
		root: string,
		folder: string,
		names: readonly string[],
		use: (name: string, bytes: Buffer | null) => T,
	): { readonly kind: "read"; readonly files: T[] } | ReturnType<typeof throughLink> => {
		const links = linksOf(root);
		const limit = max();
		const before = links.linkOut(folder);
		if (before !== null) return throughLink(before);
		const files = names.map((name) => use(name, regularFileNow(join(folder, name), limit)));
		const after = links.linkOut(folder);
		return after === null ? { kind: "read", files } : throughLink(after);
	};
	/** The calls that change the files of the project at `root`: the only ones a write here makes (SHIP-490). */
	const diskOf = (root: string): ProjectFiles => createProjectFiles(root, fileOps, { places });
	const readForWrite = (
		disk: ProjectFiles,
		path: string,
	): Promise<{ bytes: Uint8Array; mode: number } | null> => readForWriteUpTo(disk, path, max());
	const regularFile = (root: string, path: string): Promise<FileNow | null> =>
		regularFileUpTo(linksOf(root), path, max());
	/** A file a recovery compares, read up to the highest limit. */
	const recoveryFile = (links: ProjectLinks, path: string): Promise<FileNow | null> =>
		regularFileUpTo(links, path, RECOVERY_MAX_BYTES);
	// Each read of an issue file or a descriptor reads its bytes; their parse is reused while they are the same (SHIP-148.1).
	const issueParses = createParseCache(parseCacheBytes);
	// An execution file's the same (SHIP-410.2), with room of its own, so a list of either never pushes out the other's.
	const executionParses = createParseCache(
		parseCacheBytes ?? EXECUTION_CACHE_BYTES,
		executionMemory,
	);
	/** Creates a new file in one of `.shipfr/`'s folders without ever replacing one (an issue or an execution). */
	/**
	 * Replaces a whole file (the descriptor, an import config file) with the bytes given in one atomic write, only if it
	 * still has the expected revision: checked against the bytes read and again just before the rename.
	 */
	async function replaceWhole(
		disk: ProjectFiles,
		path: string,
		name: string,
		replace: DescriptorReplace,
		journal: WriteJournal | undefined,
		/** What the journal's names start with: `issues/` for `project upgrade`'s record files, none otherwise. */
		prefix = "",
	): Promise<DescriptorWrite> {
		const current = await readForWrite(disk, path);
		if (current === null) return { kind: "missing" };
		const before = revisionOf(current.bytes);
		if (before !== replace.expectedRevision) return { kind: "stale", currentRevision: before };
		fits(path, replace.bytes.length);
		const revision = revisionOf(replace.bytes);
		const temp = tempPath(path);
		await journal?.begin({
			file: `${prefix}${name}`,
			newRevision: revision,
			temps: [`${prefix}${basename(temp)}`],
			edited: [],
			body: null,
			text: { path: shipfrPath(path), before: current.bytes, after: replace.bytes },
		});
		let latest = replace.expectedRevision;
		let replaced: boolean;
		try {
			replaced = await replaceFile(path, replace.bytes, {
				mode: current.mode,
				temp,
				ops: disk,
				beforeRename: async () => {
					latest = await revisionNow(disk, path);
					if (latest !== replace.expectedRevision) return false;
					await journal?.ready?.();
					return true;
				},
			});
		} catch (error) {
			if (error instanceof PortFailure) throw error;
			throw ioFailure("write", path, error);
		}
		return replaced ? { kind: "written", revision } : { kind: "stale", currentRevision: latest };
	}

	async function createIn(
		disk: ProjectFiles,
		folder: string,
		name: string,
		what: string,
		file: NewIssueFile | PreparedFile,
		journal: WriteJournal | undefined,
	): Promise<IssueCreateWrite> {
		const path = join(folder, name);
		if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
			throw refusal(path, `is not ${what} file name`);
		}
		// Before the journal entry too, so a refused create leaves nothing to settle; the calls below check again.
		disk.check(folder);
		const bytes = "bytes" in file ? file.bytes : formatNewFile(file.fields, file.body);
		fits(path, bytes.length);
		const at = "bytes" in file && file.modifiedAt !== undefined ? new Date(file.modifiedAt) : null;
		if (at !== null && Number.isNaN(at.getTime())) throw refusal(path, "can't take that time");
		const revision = revisionOf(bytes);
		const temps = [tempPath(path), tempPath(path)] as const;
		await journal?.begin({
			file: name,
			newRevision: revision,
			temps: temps.map((temp) => basename(temp)),
			edited: "bytes" in file ? [] : file.fields.map(({ key }) => key),
			body: null,
			text: { path: shipfrPath(path), before: null, after: bytes },
		});
		let madeFolder = false;
		try {
			madeFolder = (await disk.mkdir(folder)) === undefined;
		} catch (error) {
			if (errorCode(error) !== "EEXIST") throw ioFailure("create", folder, error);
		}
		try {
			return (await createFile(path, bytes, disk, temps, {
				...(at === null ? {} : { prepare: (temp) => disk.lutimes(temp, at, at) }),
				beforeLink: async () => journal?.ready?.(),
			}))
				? { kind: "created", revision }
				: { kind: "exists" };
		} catch (error) {
			if (madeFolder) await disk.rmdir(folder).catch(() => undefined);
			if (error instanceof PortFailure) throw error;
			throw ioFailure("write", path, error);
		}
	}

	/** Splices values into a file of one of `.shipfr/`'s folders (an issue or a milestone), as `editIssueFields` says. */
	async function editFieldsIn(
		disk: ProjectFiles,
		folder: string,
		name: string,
		what: string,
		edit: FieldsEdit,
		journal: WriteJournal | undefined,
		/** Where a review written with the edit goes (`.shipfr/reviews/`); null where none may be (a milestone). */
		reviewFolder: string | null = null,
	): Promise<IssueWrite> {
		if (basename(name) !== name || name.startsWith(".")) {
			throw refusal(join(folder, name), `is not ${what} file name`);
		}
		const path = join(folder, name);
		const current = await readForWrite(disk, path);
		if (current === null) return { kind: "missing" };

		const result = editSource(current.bytes, edit);
		if (!result.ok) {
			const { error } = result;
			if (error.code === "conflict.stale_revision") {
				return { kind: "stale", currentRevision: error.currentRevision };
			}
			// Core checked the value; reaching this is a bug, reported as `internal`.
			if (error.code === "invalid_input") throw new Error(error.message);
			return { kind: "refused", diagnostics: error.diagnostics };
		}
		if (result.change === "unchanged") return { kind: "unchanged" };
		fits(path, result.bytes.length);

		// The reviews written with the edit (an override's, a reopen's, ADR 0026), linked into place before the issue is
		// replaced.
		const reviews = (edit.reviews ?? []).map((review) => plannedReview(reviewFolder, review));
		for (const review of reviews) disk.check(review.folder);
		// Recorded before anything is written: a failure to record leaves the file untouched.
		const temp = tempPath(path);
		await journal?.begin({
			file: name,
			newRevision: result.revision,
			temps: [
				basename(temp),
				...reviews.flatMap((review) =>
					review.temps.map((reviewTemp) => `${REVIEW_TEMP_PREFIX}${basename(reviewTemp)}`),
				),
			],
			edited: result.edited.map(({ key }) => key),
			body: result.body,
			text: { path: shipfrPath(path), before: current.bytes, after: result.bytes },
			also: reviews.map((review) => ({
				path: shipfrPath(review.path),
				before: null,
				after: review.bytes,
			})),
		});
		const placed: PlannedReview[] = [];
		const unplace = async (): Promise<void> => {
			for (const review of placed) await unplaceFile(review.path, disk, review.temps);
		};
		for (const review of reviews) {
			let fits: boolean;
			try {
				fits = await placeReview(disk, review, journal);
			} catch (error) {
				await unplace();
				throw error;
			}
			if (!fits) {
				// Neither: the ones already placed go again.
				await unplace();
				return { kind: "review_exists" };
			}
			placed.push(review);
		}
		let latest = edit.expectedRevision;
		let replaced: boolean;
		try {
			replaced = await replaceFile(path, result.bytes, {
				mode: current.mode,
				temp,
				ops: disk,
				// The lock keeps ShipFR writers out, but not an editor: look once more just before the rename.
				beforeRename: async () => {
					latest = await revisionNow(disk, path);
					if (latest !== edit.expectedRevision) return false;
					await journal?.ready?.();
					return true;
				},
			});
		} catch (error) {
			// The issue file is as it was, so the reviews go too: all land or none does.
			await unplace();
			if (error instanceof PortFailure) throw error;
			throw ioFailure("write", path, error);
		}
		if (!replaced) {
			await unplace();
			return { kind: "stale", currentRevision: latest };
		}
		// The issue file's replace committed them all; each review's create is finished, as `createFile` finishes one.
		for (const review of placed) await finishPlacedFile(review.path, disk, review.temps);
		return {
			kind: "written",
			revision: result.revision,
			edited: result.edited.map(({ key }) => key),
			body: result.body,
			modifiedAt: await modifiedAt(path),
			...(placed.length === 0 ? {} : { reviewRevisions: placed.map((review) => review.revision) }),
		};
	}

	/** A review to write with an issue edit: where it goes, its bytes and revision, and its two temporary files. */
	function plannedReview(
		folder: string | null,
		review: NonNullable<FieldsEdit["reviews"]>[number],
	): PlannedReview {
		const path = join(folder ?? "", review.name);
		if (
			folder === null ||
			basename(review.name) !== review.name ||
			review.name.startsWith(".") ||
			!review.name.endsWith(".md")
		) {
			throw refusal(path, "is not a review file name");
		}
		const bytes = formatNewFile(review.file.fields, review.file.body);
		fits(path, bytes.length);
		return {
			folder,
			path,
			bytes,
			revision: revisionOf(bytes),
			temps: [tempPath(path), tempPath(path)],
		};
	}

	/** Links a review into place (`placeFile`), making its folder when missing; false when the name is taken. */
	async function placeReview(
		disk: ProjectFiles,
		review: PlannedReview,
		journal: WriteJournal | undefined,
	): Promise<boolean> {
		let madeFolder = false;
		try {
			madeFolder = (await disk.mkdir(review.folder)) === undefined;
		} catch (error) {
			if (errorCode(error) !== "EEXIST") throw ioFailure("create", review.folder, error);
		}
		try {
			const placed = await placeFile(review.path, review.bytes, disk, review.temps, async () =>
				journal?.ready?.(),
			);
			if (!placed && madeFolder) await disk.rmdir(review.folder).catch(() => undefined);
			return placed;
		} catch (error) {
			if (madeFolder) await disk.rmdir(review.folder).catch(() => undefined);
			if (error instanceof PortFailure) throw error;
			throw ioFailure("write", review.path, error);
		}
	}

	/** Settles a write to a file of `folder` that stopped mid-way: its temporary files go, a create's copy is placed. */
	async function settleIn(
		disk: ProjectFiles,
		folder: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void> {
		const { file } = write;
		if (basename(file) !== file || file.startsWith(".")) return;
		const target = join(folder, file);
		const own = write.temps.filter((temp) => isTempOf(file, temp)).map((t) => join(folder, t));
		// Best effort throughout: the decision was made on the file's revision, and a temporary file left behind
		// is never listed.
		if (direction === "forward") {
			const placed = await recoveryFile(disk, target);
			for (const temp of own) {
				const candidate = await recoveryFile(disk, temp);
				if (placed === null || candidate === null || candidate.id === placed.id) continue;
				if (!sameBytes(candidate.bytes, placed.bytes)) continue;
				// A create stopped between its link and its last rename: the copy, never linked, takes the name.
				try {
					await changeIf(
						disk,
						() => stillHolds(disk, target, placed),
						(each) => each.rename(temp, target),
					);
					await syncFolder(folder, disk);
				} catch {
					// The name holds the complete file already.
				}
				break;
			}
		}
		for (const temp of own) {
			if ((await recoveryFile(disk, temp)) !== null) await disk.unlink(temp).catch(() => undefined);
		}
	}

	return {
		...createDocumentReader(openDocument, { places }),
		...(limits === undefined ? {} : { limits }),
		...(platform === undefined ? {} : { paths: createMachinePaths(platform) }),
		...(workingOn === undefined ? {} : { workingOn }),

		async resolveDirectory(base, path) {
			const absolute = resolve(base, path);
			try {
				const real = await realpath(absolute);
				return (await stat(real)).isDirectory() ? real : null;
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return null;
				throw ioFailure("open the folder", absolute, error);
			}
		},

		folderNow: createFolderCheck(),

		async folderExists(root, path) {
			const absolute = join(root, ...path.split("/"));
			if (linkOut(root, absolute, { places }) !== null) return false;
			try {
				return (await stat(absolute)).isDirectory();
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return false;
				throw ioFailure("open the folder", absolute, error);
			}
		},

		async findProjectRoot(start) {
			for (let folder = start; ; folder = dirname(folder)) {
				// One reached through a link out of the folder is no project's here; `readDescriptor` says which link.
				const descriptor = descriptorPath(folder);
				if (linkOut(folder, descriptor, { places }) === null && (await isFile(descriptor))) {
					return folder;
				}
				if (dirname(folder) === folder) return null;
			}
		},

		async readDescriptorBytes(root): Promise<Uint8Array | null> {
			return (await regularFile(root, descriptorPath(root)))?.bytes ?? null;
		},

		async readDescriptor(root): Promise<SourceRead> {
			// Every command reads the descriptor of each registered project.
			const path = descriptorPath(root);
			const link = linkOut(root, path, { places });
			if (link !== null) return throughLink(link);
			return readSourceNow(
				path,
				constants.O_RDONLY,
				naming(root, path, (bytes) => issueParses.parse(path, bytes)),
				max(),
			);
		},

		listIssueFiles(root): Promise<IssueFolderRead> {
			return listMarkdown(linksOf(root), issuesPath(root));
		},

		listExecutionFiles(root): Promise<IssueFolderRead> {
			return listMarkdown(linksOf(root), executionsPath(root));
		},

		stampIssueFiles(root): Promise<IssueStampsRead> {
			return stampMarkdown(linksOf(root), issuesPath(root));
		},

		async findIssueFiles(root, needle): Promise<IssueFolderRead> {
			const folder = issuesPath(root);
			const listed = await listMarkdown(linksOf(root), folder);
			if (listed.kind !== "read") return listed;
			const wanted = Buffer.from(needle, "utf8");
			// Synchronous reads, as for issue lists (ADR 0006): nothing is parsed, so a scan of thousands of files stays cheap.
			const found = filesIn(root, folder, listed.names, (name, bytes) =>
				bytes !== null && bytes.indexOf(wanted) !== -1 ? name : null,
			);
			if (found.kind !== "read") return found;
			return { kind: "read", names: found.files.filter((name) => name !== null) };
		},

		readIssueFile(root, name): Promise<SourceRead> {
			if (basename(name) !== name || name.startsWith(".")) {
				return Promise.resolve({ kind: "unreadable", message: "it is not an issue file name" });
			}
			const path = join(issuesPath(root), name);
			return readRegular(root, path, (bytes) => issueParses.parse(path, bytes));
		},

		listCommentFiles(root): Promise<IssueFolderRead> {
			return listMarkdown(linksOf(root), commentsPath(root));
		},

		readCommentFile(root, name): Promise<SourceRead> {
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				return Promise.resolve({ kind: "unreadable", message: "it is not a comment file name" });
			}
			return readRegular(root, join(commentsPath(root), name));
		},

		stampCommentFiles(root): Promise<IssueStampsRead> {
			return stampMarkdown(linksOf(root), commentsPath(root));
		},

		stampReviewFiles(root): Promise<IssueStampsRead> {
			return stampMarkdown(linksOf(root), reviewsPath(root));
		},

		stampEvidenceFiles(root): Promise<IssueStampsRead> {
			return stampMarkdown(linksOf(root), evidencePath(root));
		},

		listGitLinkFiles(root): Promise<IssueFolderRead> {
			return listMarkdown(linksOf(root), gitLinksPath(root));
		},

		stampGitLinkFiles(root): Promise<IssueStampsRead> {
			return stampMarkdown(linksOf(root), gitLinksPath(root));
		},

		readGitLinkFile(root, name): Promise<SourceRead> {
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				return Promise.resolve({ kind: "unreadable", message: "it is not a Git link file name" });
			}
			return readRegular(root, join(gitLinksPath(root), name));
		},

		createGitLinkFile(
			root,
			name,
			file: NewIssueFile,
			journal?: WriteJournal,
		): Promise<IssueCreateWrite> {
			return createIn(diskOf(root), gitLinksPath(root), name, "a Git link", file, journal);
		},

		settleGitLinkWrite(root, write, direction): Promise<void> {
			return settleIn(diskOf(root), gitLinksPath(root), write, direction);
		},

		createCommentFile(
			root,
			name,
			file: NewIssueFile | PreparedFile,
			journal?: WriteJournal,
		): Promise<IssueCreateWrite> {
			return createIn(diskOf(root), commentsPath(root), name, "a comment", file, journal);
		},

		settleCommentWrite(root, write, direction): Promise<void> {
			return settleIn(diskOf(root), commentsPath(root), write, direction);
		},

		listReviewFiles(root): Promise<IssueFolderRead> {
			return listMarkdown(linksOf(root), reviewsPath(root));
		},

		readReviewFile(root, name): Promise<SourceRead> {
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				return Promise.resolve({ kind: "unreadable", message: "it is not a review file name" });
			}
			return readRegular(root, join(reviewsPath(root), name));
		},

		createReviewFile(
			root,
			name,
			file: NewIssueFile,
			journal?: WriteJournal,
		): Promise<IssueCreateWrite> {
			return createIn(diskOf(root), reviewsPath(root), name, "a review", file, journal);
		},

		settleReviewWrite(root, write, direction): Promise<void> {
			return settleIn(diskOf(root), reviewsPath(root), write, direction);
		},

		listEvidenceFiles(root): Promise<IssueFolderRead> {
			return listMarkdown(linksOf(root), evidencePath(root));
		},

		readEvidenceFile(root, name): Promise<SourceRead> {
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				return Promise.resolve({ kind: "unreadable", message: "it is not an evidence file name" });
			}
			return readRegular(root, join(evidencePath(root), name));
		},

		createEvidenceFile(
			root,
			name,
			file: NewIssueFile,
			journal?: WriteJournal,
		): Promise<IssueCreateWrite> {
			return createIn(diskOf(root), evidencePath(root), name, "an evidence", file, journal);
		},

		settleEvidenceWrite(root, write, direction): Promise<void> {
			return settleIn(diskOf(root), evidencePath(root), write, direction);
		},

		listRequestFiles(root): Promise<IssueFolderRead> {
			return listMarkdown(linksOf(root), requestsPath(root));
		},

		stampRequestFiles(root): Promise<IssueStampsRead> {
			return stampMarkdown(linksOf(root), requestsPath(root));
		},

		readRequestFile(root, name): Promise<SourceRead> {
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				return Promise.resolve({ kind: "unreadable", message: "it is not a request file name" });
			}
			return readRegular(root, join(requestsPath(root), name));
		},

		createRequestFile(
			root,
			name,
			file: NewIssueFile,
			journal?: WriteJournal,
		): Promise<IssueCreateWrite> {
			return createIn(diskOf(root), requestsPath(root), name, "a request", file, journal);
		},

		settleRequestWrite(root, write, direction): Promise<void> {
			return settleIn(diskOf(root), requestsPath(root), write, direction);
		},

		listControlFiles(root): Promise<IssueFolderRead> {
			return listMarkdown(linksOf(root), controlsPath(root));
		},

		stampControlFiles(root): Promise<IssueStampsRead> {
			return stampMarkdown(linksOf(root), controlsPath(root));
		},

		readControlFile(root, name): Promise<SourceRead> {
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				return Promise.resolve({ kind: "unreadable", message: "it is not a control file name" });
			}
			return readRegular(root, join(controlsPath(root), name));
		},

		createControlFile(
			root,
			name,
			file: NewIssueFile,
			journal?: WriteJournal,
		): Promise<IssueCreateWrite> {
			return createIn(diskOf(root), controlsPath(root), name, "a control", file, journal);
		},

		settleControlWrite(root, write, direction): Promise<void> {
			return settleIn(diskOf(root), controlsPath(root), write, direction);
		},

		async undoReviewWrite(root, write): Promise<void> {
			const disk = diskOf(root);
			const folder = reviewsPath(root);
			const { file } = write;
			if (basename(file) !== file || file.startsWith(".") || !file.endsWith(".md")) return;
			const target = join(folder, file);
			const own = write.temps.filter((temp) => isTempOf(file, temp)).map((t) => join(folder, t));
			// Best effort, as settling is: the name is ShipFR's file only if a temporary file of the write holds its bytes.
			const placed = await recoveryFile(disk, target);
			if (placed !== null) {
				for (const temp of own) {
					const candidate = await recoveryFile(disk, temp);
					if (candidate === null) continue;
					if (candidate.id !== placed.id && !sameBytes(candidate.bytes, placed.bytes)) continue;
					await changeIf(
						disk,
						() => stillHolds(disk, target, placed),
						(each) => each.unlink(target),
					).catch(() => undefined);
					await syncFolder(folder, disk);
					break;
				}
			}
			for (const temp of own) {
				if ((await recoveryFile(disk, temp)) !== null)
					await disk.unlink(temp).catch(() => undefined);
			}
		},

		listMilestoneFiles(root): Promise<IssueFolderRead> {
			return listMarkdown(linksOf(root), milestonesPath(root));
		},

		readMilestoneFile(root, name): Promise<SourceRead> {
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				return Promise.resolve({ kind: "unreadable", message: "it is not a milestone file name" });
			}
			return readRegular(root, join(milestonesPath(root), name));
		},

		listEpicFiles(root): Promise<IssueFolderRead> {
			return listMarkdown(linksOf(root), epicsPath(root));
		},

		readEpicFile(root, name): Promise<SourceRead> {
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				return Promise.resolve({ kind: "unreadable", message: "it is not an epic file name" });
			}
			return readRegular(root, join(epicsPath(root), name));
		},

		listCycleFiles(root): Promise<IssueFolderRead> {
			return listMarkdown(linksOf(root), cyclesPath(root));
		},

		readCycleFile(root, name): Promise<SourceRead> {
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				return Promise.resolve({ kind: "unreadable", message: "it is not a cycle file name" });
			}
			return readRegular(root, join(cyclesPath(root), name));
		},

		listReleaseFiles(root): Promise<IssueFolderRead> {
			return listMarkdown(linksOf(root), releasesPath(root));
		},

		listViewFiles(root): Promise<IssueFolderRead> {
			return listMarkdown(linksOf(root), viewsPath(root));
		},

		readViewFile(root, name): Promise<SourceRead> {
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				return Promise.resolve({ kind: "unreadable", message: "it is not a view file name" });
			}
			return readRegular(root, join(viewsPath(root), name));
		},

		readReleaseFile(root, name): Promise<SourceRead> {
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				return Promise.resolve({ kind: "unreadable", message: "it is not a release file name" });
			}
			return readRegular(root, join(releasesPath(root), name));
		},

		readExecutionFile(root, name): Promise<SourceRead> {
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				return Promise.resolve({ kind: "unreadable", message: "it is not an execution file name" });
			}
			const path = join(executionsPath(root), name);
			return readRegular(root, path, (bytes) => executionParses.parse(path, bytes));
		},

		async readExecutionTexts(root): Promise<ExecutionTextsRead> {
			const listed = await this.listExecutionFiles(root);
			if (listed.kind !== "read") return listed;
			const folder = executionsPath(root);
			const decoder = new TextDecoder();
			// Reading 2,000 files takes a few milliseconds; parsing them takes about 150 ms (SHIP-335.3).
			return filesIn(root, folder, listed.names, (name, bytes) => ({
				name,
				text: bytes === null ? null : decoder.decode(bytes),
			}));
		},

		async readImportConfig(root, name): Promise<SourceRead> {
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				return { kind: "unreadable", message: "it is not an import config file name" };
			}
			// Read as data, like a workflow file; links are not followed (SHIP-293.5).
			return readRegular(root, join(importsPath(root), name));
		},

		async readImportConfigBytes(root, name): Promise<Uint8Array | null> {
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) return null;
			return (await regularFile(root, join(importsPath(root), name)))?.bytes ?? null;
		},

		async readWorkflowFile(root, name): Promise<SourceRead> {
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				return { kind: "unreadable", message: "it is not a workflow file name" };
			}
			// Read as data and never run, opened or fetched (ADR 0012, SHIP-106); links are not followed, as for issues.
			return readRegular(root, join(root, ".shipfr", "workflows", name));
		},

		editIssueFields(root, name, edit: FieldsEdit, journal?: WriteJournal): Promise<IssueWrite> {
			return editFieldsIn(
				diskOf(root),
				issuesPath(root),
				name,
				"an issue",
				edit,
				journal,
				reviewsPath(root),
			);
		},

		createIssueFile(
			root,
			name,
			file: NewIssueFile | PreparedFile,
			journal?: WriteJournal,
		): Promise<IssueCreateWrite> {
			return createIn(diskOf(root), issuesPath(root), name, "an issue", file, journal);
		},

		createExecutionFile(
			root,
			name,
			file: NewIssueFile,
			journal?: WriteJournal,
		): Promise<IssueCreateWrite> {
			return createIn(diskOf(root), executionsPath(root), name, "an execution", file, journal);
		},

		async appendExecutionFile(
			root,
			name,
			append: ExecutionAppend,
			journal?: WriteJournal,
		): Promise<ExecutionWrite> {
			const disk = diskOf(root);
			const path = join(executionsPath(root), name);
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				throw refusal(path, "is not an execution file name");
			}
			const current = await readForWrite(disk, path);
			if (current === null) return { kind: "missing" };
			// Read under the project lock: an editor's change since core's read is a stale revision, read again by core.
			const before = revisionOf(current.bytes);
			if (before !== append.expectedRevision) return { kind: "stale", currentRevision: before };
			const result = appendExecutionEntry(current.bytes, {
				entry: append.entry,
				...(append.before === undefined ? {} : { before: append.before }),
				...(append.end === undefined ? {} : { end: append.end }),
			});
			if (!result.ok) return { kind: "refused", message: result.message };
			if (result.bytes.length > max())
				return { kind: "too_large", size: result.bytes.length, max: max() };
			const temp = tempPath(path);
			await journal?.begin({
				file: name,
				newRevision: result.revision,
				temps: [basename(temp)],
				edited: append.end === undefined ? [] : ["ended_at", "outcome"],
				body: null,
				text: { path: shipfrPath(path), before: current.bytes, after: result.bytes },
			});
			let latest = append.expectedRevision;
			let replaced: boolean;
			try {
				replaced = await replaceFile(path, result.bytes, {
					mode: current.mode,
					temp,
					ops: disk,
					// The lock keeps ShipFR writers out, but not an editor: look once more just before the rename.
					beforeRename: async () => {
						latest = await revisionNow(disk, path);
						if (latest !== append.expectedRevision) return false;
						await journal?.ready?.();
						return true;
					},
				});
			} catch (error) {
				if (error instanceof PortFailure) throw error;
				throw ioFailure("write", path, error);
			}
			return replaced
				? { kind: "written", revision: result.revision }
				: { kind: "stale", currentRevision: latest };
		},

		settleWrite(root, write: Pick<WritePlan, "file" | "temps">, direction: "back" | "forward") {
			return settleIn(diskOf(root), issuesPath(root), write, direction);
		},

		createMilestoneFile(
			root,
			name,
			file: NewIssueFile | PreparedFile,
			journal?: WriteJournal,
		): Promise<IssueCreateWrite> {
			return createIn(diskOf(root), milestonesPath(root), name, "a milestone", file, journal);
		},

		editMilestoneFields(root, name, edit: FieldsEdit, journal?: WriteJournal): Promise<IssueWrite> {
			return editFieldsIn(diskOf(root), milestonesPath(root), name, "a milestone", edit, journal);
		},

		settleMilestoneWrite(root, write, direction): Promise<void> {
			return settleIn(diskOf(root), milestonesPath(root), write, direction);
		},

		createEpicFile(
			root,
			name,
			file: NewIssueFile | PreparedFile,
			journal?: WriteJournal,
		): Promise<IssueCreateWrite> {
			return createIn(diskOf(root), epicsPath(root), name, "an epic", file, journal);
		},

		editEpicFields(root, name, edit: FieldsEdit, journal?: WriteJournal): Promise<IssueWrite> {
			return editFieldsIn(diskOf(root), epicsPath(root), name, "an epic", edit, journal);
		},

		settleEpicWrite(root, write, direction): Promise<void> {
			return settleIn(diskOf(root), epicsPath(root), write, direction);
		},

		createCycleFile(
			root,
			name,
			file: NewIssueFile | PreparedFile,
			journal?: WriteJournal,
		): Promise<IssueCreateWrite> {
			return createIn(diskOf(root), cyclesPath(root), name, "a cycle", file, journal);
		},

		editCycleFields(root, name, edit: FieldsEdit, journal?: WriteJournal): Promise<IssueWrite> {
			return editFieldsIn(diskOf(root), cyclesPath(root), name, "a cycle", edit, journal);
		},

		settleCycleWrite(root, write, direction): Promise<void> {
			return settleIn(diskOf(root), cyclesPath(root), write, direction);
		},

		createReleaseFile(
			root,
			name,
			file: NewIssueFile | PreparedFile,
			journal?: WriteJournal,
		): Promise<IssueCreateWrite> {
			return createIn(diskOf(root), releasesPath(root), name, "a release", file, journal);
		},

		editReleaseFields(root, name, edit: FieldsEdit, journal?: WriteJournal): Promise<IssueWrite> {
			return editFieldsIn(diskOf(root), releasesPath(root), name, "a release", edit, journal);
		},

		settleReleaseWrite(root, write, direction): Promise<void> {
			return settleIn(diskOf(root), releasesPath(root), write, direction);
		},

		createViewFile(
			root,
			name,
			file: NewIssueFile | PreparedFile,
			journal?: WriteJournal,
		): Promise<IssueCreateWrite> {
			return createIn(diskOf(root), viewsPath(root), name, "a view", file, journal);
		},

		editViewFields(root, name, edit: FieldsEdit, journal?: WriteJournal): Promise<IssueWrite> {
			return editFieldsIn(diskOf(root), viewsPath(root), name, "a view", edit, journal);
		},

		settleViewWrite(root, write, direction): Promise<void> {
			return settleIn(diskOf(root), viewsPath(root), write, direction);
		},

		async removeViewFile(root, name, expectedRevision): Promise<DocumentRemove> {
			const disk = diskOf(root);
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				throw refusal(join(viewsPath(root), name), "is not a view file name");
			}
			const path = join(viewsPath(root), name);
			const current = await readForWrite(disk, path);
			if (current === null) return { kind: "missing" };
			const before = revisionOf(current.bytes);
			if (before !== expectedRevision) return { kind: "stale", currentRevision: before };
			// The lock keeps ShipFR writers out, but not an editor: look once more just before every try of the unlink.
			let latest = before;
			try {
				const removed = await changeIf(
					disk,
					async () => {
						latest = await revisionNow(disk, path);
						return latest === expectedRevision;
					},
					(each) => each.unlink(path),
				);
				if (!removed) {
					return latest === "" ? { kind: "missing" } : { kind: "stale", currentRevision: latest };
				}
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
				throw ioFailure("write", path, error);
			}
			return { kind: "removed" };
		},

		async removeRecordFile(root, path, expectedRevision, journal): Promise<RecordRemove> {
			const disk = diskOf(root);
			const at = prunablePath(root, path);
			// Read up to the highest document_bytes: what a person was shown is hashed whole, whatever the limit now.
			const current = await readForWriteUpTo(disk, at, LIMIT_SPECS.document_bytes.max);
			if (current === null) return { kind: "gone" };
			const before = revisionOf(current.bytes);
			if (before !== expectedRevision) {
				return { kind: "changed", currentRevision: before, keptAside: null };
			}
			const temp = tempPath(at);
			await journal.begin({
				file: path,
				newRevision: "",
				temps: [basename(temp)],
				edited: [],
				body: null,
				// A removal leaves no text: nothing for the secret check (ADR 0033).
				text: { path, before: null, after: new Uint8Array() },
			});
			await journal.ready?.();
			try {
				await disk.rename(at, temp);
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "gone" };
				throw ioFailure("write", at, error);
			}
			// The lock keeps ShipFR's writers out, not an editor: the bytes moved aside are the ones hashed. From here on
			// nothing throws: a step that fails puts the file back under its name, or says where it is kept.
			let moved: string;
			try {
				moved = await revisionNow(disk, temp);
			} catch (error) {
				return {
					kind: "kept",
					message: `${ioFailure("read", temp, error).message}`,
					keptAside: await putBack(at, temp, disk),
				};
			}
			// Removed by someone else meanwhile: gone, as if before the rename.
			if (moved === "") return { kind: "gone" };
			if (moved !== expectedRevision) {
				return {
					kind: "changed",
					currentRevision: moved,
					keptAside: await putBack(at, temp, disk),
				};
			}
			try {
				await disk.unlink(temp);
			} catch (error) {
				if (!NOT_THERE.has(errorCode(error) ?? "")) {
					return {
						kind: "kept",
						message: ioFailure("write", temp, error).message,
						keptAside: await putBack(at, temp, disk),
					};
				}
			}
			await syncFolder(dirname(at), disk).catch(() => undefined);
			return { kind: "removed" };
		},

		async readRemoval(root, write: WriteEntry): Promise<RemovalState> {
			const links = linksOf(root);
			const at = prunablePath(root, write.file);
			const temp = removalTemp(at, write);
			const file = await revisionAt(links, at);
			return {
				file: file === "" ? null : file,
				temp: temp === null ? null : (await revisionAt(links, temp)) || null,
			};
		},

		async dropRemovalTemp(root, write: WriteEntry): Promise<string | null> {
			const disk = diskOf(root);
			const at = prunablePath(root, write.file);
			const temp = removalTemp(at, write);
			if (temp === null || write.expectedRevision === null) return null;
			// Only the bytes that were listed: a temporary file of another revision was never shown to anyone, so it stays,
			// and its name is answered for the person to rename back.
			const now = await revisionNow(disk, temp);
			if (now === "") return null;
			if (now !== write.expectedRevision) return basename(temp);
			try {
				await disk.unlink(temp);
			} catch (error) {
				if (!NOT_THERE.has(errorCode(error) ?? "")) throw ioFailure("write", temp, error);
			}
			return null;
		},

		async listRemovalTemps(root): Promise<readonly string[]> {
			const found: string[] = [];
			for (const folder of PRUNABLE_FOLDERS) {
				const location = join(root, ...folder.split("/"));
				if (linkOut(root, location, { places }) !== null) continue;
				let names: string[];
				try {
					names = await readdir(location);
				} catch {
					continue;
				}
				for (const name of names.sort()) {
					if (REMOVAL_TEMP.test(name)) found.push(`${folder}/${name}`);
				}
			}
			return found;
		},

		async documentFolder(root, target: DocumentTarget): Promise<DocumentFolderProblem | null> {
			const place = await folderOf(diskOf(root), root, target);
			return typeof place === "string" ? place : null;
		},

		async createDocument(
			root,
			target: DocumentTarget,
			document: NewDocument | PreparedFile,
			journal?: WriteJournal,
		): Promise<DocumentCreateWrite> {
			const disk = diskOf(root);
			const segments = documentSegments(target.path);
			const path = join(root, ...segments);
			const bytes =
				"bytes" in document
					? document.bytes
					: document.fields === null
						? encoder.encode(document.body)
						: formatNewFile(document.fields, document.body);
			if (bytes.length > max()) return { kind: "too_large", size: bytes.length, max: max() };
			const folder = dirname(path);
			const place = await folderOf(disk, root, target);
			if (typeof place === "string") return { kind: "refused", reason: place };
			const { rootReal, mountReal } = place;
			disk.check(folder);

			const revision = revisionOf(bytes);
			const temps = [tempPath(path), tempPath(path)] as const;
			await journal?.begin({
				file: target.path,
				newRevision: revision,
				temps: temps.map((temp) => basename(temp)),
				edited: "bytes" in document ? [] : (document.fields?.map(({ key }) => key) ?? []),
				body: null,
				text: { path: target.path, before: null, after: bytes },
			});
			// The missing folders, one at a time from the root down, so none is made through a link that appeared since.
			const made: string[] = [];
			try {
				for (let i = 1; i < segments.length; i++) {
					const at = join(root, ...segments.slice(0, i));
					try {
						await disk.mkdir(at);
						made.push(at);
					} catch (error) {
						if (errorCode(error) !== "EEXIST") throw error;
					}
				}
				const now = disk.linkOut(folder) === null ? await realpath(folder) : null;
				if (now === null || !inside(mountReal, now) || !inside(rootReal, now)) {
					throw refusal(
						folder,
						"leads out of its mount through a symbolic link that appeared meanwhile",
					);
				}
				return (await createFile(path, bytes, disk, temps, {
					beforeLink: async () => journal?.ready?.(),
				}))
					? { kind: "created", revision }
					: { kind: "exists" };
			} catch (error) {
				for (const at of made.reverse()) await disk.rmdir(at).catch(() => undefined);
				if (error instanceof PortFailure) throw error;
				throw ioFailure("write", path, error);
			}
		},

		async editDocument(
			root,
			target: DocumentTarget,
			edit: DocumentEdit,
			journal?: WriteJournal,
		): Promise<DocumentWrite> {
			const disk = diskOf(root);
			const path = await inItsMount(disk, root, target);
			if (path === null) return { kind: "missing" };
			const current = await readForWrite(disk, path);
			if (current === null) return { kind: "missing" };
			const result = editDocument(current.bytes, {
				fields: edit.fields,
				...(edit.body === undefined ? {} : { body: edit.body }),
				...(edit.source === undefined ? {} : { source: edit.source }),
				expectedRevision: edit.expectedRevision,
				...(edit.insertFrontmatter === true ? { insertFrontmatter: true } : {}),
			});
			if (!result.ok) {
				const { error } = result;
				if (error.code === "conflict.stale_revision") {
					return { kind: "stale", currentRevision: error.currentRevision };
				}
				// Core checked the values; reaching this is a bug, reported as `internal`.
				if (error.code === "invalid_input") throw new Error(error.message);
				return { kind: "refused", diagnostics: error.diagnostics };
			}
			if (result.change === "unchanged") return { kind: "unchanged" };
			if (result.bytes.length > max()) {
				return { kind: "too_large", size: result.bytes.length, max: max() };
			}
			const temp = tempPath(path);
			await journal?.begin({
				file: target.path,
				newRevision: result.revision,
				temps: [basename(temp)],
				edited: result.edited.map(({ key }) => key),
				body: result.body,
				text: { path: target.path, before: current.bytes, after: result.bytes },
			});
			let latest = edit.expectedRevision;
			let replaced: boolean;
			try {
				replaced = await replaceFile(path, result.bytes, {
					mode: current.mode,
					temp,
					ops: disk,
					// The lock keeps ShipFR writers out, but not an editor: look once more just before the rename.
					beforeRename: async () => {
						latest = await revisionNow(disk, path);
						if (latest !== edit.expectedRevision) return false;
						await journal?.ready?.();
						return true;
					},
				});
			} catch (error) {
				if (error instanceof PortFailure) throw error;
				throw ioFailure("write", path, error);
			}
			return replaced
				? { kind: "written", revision: result.revision }
				: { kind: "stale", currentRevision: latest };
		},

		async removeDocument(
			root,
			target: DocumentTarget,
			expectedRevision: string,
		): Promise<DocumentRemove> {
			const disk = diskOf(root);
			const path = await inItsMount(disk, root, target);
			if (path === null) return { kind: "missing" };
			const current = await readForWrite(disk, path);
			if (current === null) return { kind: "missing" };
			const before = revisionOf(current.bytes);
			if (before !== expectedRevision) return { kind: "stale", currentRevision: before };
			// The lock keeps ShipFR writers out, but not an editor: look once more just before every try of the unlink.
			let latest = before;
			try {
				const removed = await changeIf(
					disk,
					async () => {
						latest = await revisionNow(disk, path);
						return latest === expectedRevision;
					},
					(each) => each.unlink(path),
				);
				if (!removed) {
					return latest === "" ? { kind: "missing" } : { kind: "stale", currentRevision: latest };
				}
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
				throw ioFailure("write", path, error);
			}
			return { kind: "removed" };
		},

		async documentIdentity(root, path): Promise<DocumentIdentity | null> {
			const at = join(root, ...documentSegments(path));
			if (linkOut(root, dirname(at), { places }) !== null) return null;
			const id = await identityOf(at);
			if (id === null) return null;
			const name = basename(at);
			let names: string[];
			try {
				names = await readdir(dirname(at));
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return null;
				throw ioFailure("read", dirname(at), error);
			}
			if (names.includes(name)) return { id, listed: name };
			// Found under another spelling: the folder's own name for the same file.
			for (const listed of names) {
				if (listed.toLowerCase() !== name.toLowerCase()) continue;
				if ((await identityOf(join(dirname(at), listed))) === id) return { id, listed };
			}
			return { id, listed: name };
		},

		async moveDocument(
			root,
			target: DocumentTarget,
			to: string,
			expectedRevision: string,
		): Promise<DocumentMove> {
			const disk = diskOf(root);
			const from = await inItsMount(disk, root, target);
			if (from === null) return { kind: "missing" };
			const toSegments = documentSegments(to);
			const destination = join(root, ...toSegments);
			if (dirname(destination) !== dirname(from)) {
				throw refusal(to, `is not in the same folder as ${target.path}`);
			}
			const current = await readForWrite(disk, from);
			if (current === null) return { kind: "missing" };
			const before = revisionOf(current.bytes);
			if (before !== expectedRevision) return { kind: "stale", currentRevision: before };
			// The lock keeps ShipFR writers out, but not an editor: look once more at both names just before every try of the
			// rename, which would replace anything at `to`. On a volume that finds a name under another case, `to` is free only
			// once the file has left `from`, so a case-only rename takes two moves through a name of its own.
			let taken = false;
			let latest = before;
			try {
				const moved = await changeIf(
					disk,
					async () => {
						taken = (await identityOf(destination)) !== null;
						if (taken) return false;
						latest = await revisionNow(disk, from);
						return latest === expectedRevision;
					},
					(each) => each.rename(from, destination),
				);
				if (taken) return { kind: "exists" };
				if (!moved) {
					return latest === "" ? { kind: "missing" } : { kind: "stale", currentRevision: latest };
				}
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
				throw ioFailure("write", from, error);
			}
			await syncFolder(dirname(from), disk).catch(() => undefined);
			return { kind: "moved" };
		},

		async documentRevision(root, path): Promise<DocumentRevisionRead> {
			let at: string;
			try {
				at = join(root, ...documentSegments(path));
			} catch {
				return { kind: "unreadable" };
			}
			if (linkOut(root, dirname(at), { places }) !== null) return { kind: "unreadable" };
			try {
				const info = await lstat(at);
				// A settle reads it: up to the highest limit, so lowering the limit while a write is open never turns
				// its recovery back or blocks it (ADR 0033).
				if (!info.isFile() || info.size > RECOVERY_MAX_BYTES) return { kind: "unreadable" };
				return { kind: "read", revision: revisionOf(new Uint8Array(await readFile(at))) };
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
				return { kind: "unreadable" };
			}
		},

		async settleDocumentWrite(
			root,
			write: Pick<WritePlan, "file" | "temps">,
			direction: "back" | "forward",
		): Promise<void> {
			let segments: string[];
			try {
				segments = documentSegments(write.file);
			} catch {
				return;
			}
			const name = segments.pop() as string;
			await settleIn(
				diskOf(root),
				join(root, ...segments),
				{ file: name, temps: write.temps },
				direction,
			);
		},

		settleExecutionWrite(
			root,
			write: Pick<WritePlan, "file" | "temps">,
			direction: "back" | "forward",
		) {
			return settleIn(diskOf(root), executionsPath(root), write, direction);
		},

		async editDescriptorList(
			root,
			edit: DescriptorListEdit,
			journal?: WriteJournal,
		): Promise<DescriptorWrite> {
			const disk = diskOf(root);
			const path = descriptorPath(root);
			const current = await readForWrite(disk, path);
			if (current === null) return { kind: "missing" };
			const result = editListItems(current.bytes, edit);
			if (!result.ok) {
				const { error } = result;
				if (error.code === "conflict.stale_revision") {
					return { kind: "stale", currentRevision: error.currentRevision };
				}
				// Core decided the edit; reaching this is a bug, reported as `internal`.
				if (error.code === "invalid_input") throw new Error(error.message);
				return { kind: "refused", diagnostics: error.diagnostics };
			}
			fits(path, result.bytes.length);
			const temp = tempPath(path);
			await journal?.begin({
				file: DESCRIPTOR_NAME,
				newRevision: result.revision,
				temps: [basename(temp)],
				edited: [edit.key],
				body: null,
				text: { path: shipfrPath(path), before: current.bytes, after: result.bytes },
			});
			let latest = edit.expectedRevision;
			let replaced: boolean;
			try {
				replaced = await replaceFile(path, result.bytes, {
					mode: current.mode,
					temp,
					ops: disk,
					beforeRename: async () => {
						latest = await revisionNow(disk, path);
						if (latest !== edit.expectedRevision) return false;
						await journal?.ready?.();
						return true;
					},
				});
			} catch (error) {
				if (error instanceof PortFailure) throw error;
				throw ioFailure("write", path, error);
			}
			return replaced
				? { kind: "written", revision: result.revision }
				: { kind: "stale", currentRevision: latest };
		},

		createWorkflowFile(
			root,
			name,
			file: PreparedFile,
			journal?: WriteJournal,
		): Promise<IssueCreateWrite> {
			return createIn(diskOf(root), workflowsPath(root), name, "a workflow", file, journal);
		},

		settleWorkflowWrite(root, write, direction): Promise<void> {
			return settleIn(diskOf(root), workflowsPath(root), write, direction);
		},

		createImportConfig(
			root,
			name,
			file: PreparedFile,
			journal?: WriteJournal,
		): Promise<IssueCreateWrite> {
			return createIn(diskOf(root), importsPath(root), name, "an import config", file, journal);
		},

		async replaceImportConfig(
			root,
			name,
			replace: DescriptorReplace,
			journal?: WriteJournal,
		): Promise<DescriptorWrite> {
			const path = join(importsPath(root), name);
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				throw refusal(path, "is not an import config file name");
			}
			return replaceWhole(diskOf(root), path, name, replace, journal);
		},

		settleImportConfigWrite(root, write, direction): Promise<void> {
			return settleIn(diskOf(root), importsPath(root), write, direction);
		},

		replaceDescriptor(
			root,
			replace: DescriptorReplace,
			journal?: WriteJournal,
		): Promise<DescriptorWrite> {
			return replaceWhole(diskOf(root), descriptorPath(root), DESCRIPTOR_NAME, replace, journal);
		},

		async replaceShipfrFile(
			root,
			file,
			replace: DescriptorReplace,
			journal?: WriteJournal,
		): Promise<DescriptorWrite> {
			const where = shipfrFileOf(root, file);
			if (where === null) {
				throw refusal(join(root, ".shipfr", file), "is not a ShipFR file an upgrade writes");
			}
			// No folder on the way may be a link, as readShipfrFile reads: the file is replaced where it was read.
			const folder = await shipfrFolderRefusal(root, where.prefix);
			if (folder !== null) throw refusal(folder.path, folder.why);
			return replaceWhole(diskOf(root), where.path, where.name, replace, journal, where.prefix);
		},

		async shipfrFileRefusal(root, file): Promise<string | null> {
			const where = shipfrFileOf(root, file);
			if (where === null) return "is not a ShipFR file an upgrade writes";
			const folder = await shipfrFolderRefusal(root, where.prefix);
			if (folder !== null) return `can't be written: ${folder.path} ${folder.why}`;
			let info: Awaited<ReturnType<typeof lstat>>;
			try {
				info = await lstat(where.path);
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return null;
				return `can't be read (${errorCode(error) ?? "unknown error"})`;
			}
			// The checks readForWrite makes before a replace, so the plan leaves a file the write would refuse.
			if (info.isSymbolicLink()) return "is a symbolic link; ShipFR doesn't write through links";
			if (!info.isFile()) return "is not a regular file";
			// ShipFR's own leftover name is no obstacle: the write clears it first.
			if (info.nlink > 1 && (await leftoverName(where.path).catch(() => null)) === null) {
				return linkedMessage(info.nlink);
			}
			try {
				await access(where.path, constants.W_OK);
			} catch {
				return "is read-only for this user; ShipFR leaves it as it is";
			}
			return null;
		},

		async shipfrFileRevision(root, file): Promise<DocumentRevisionRead> {
			const where = shipfrFileOf(root, file);
			if (where === null || linkOut(root, dirname(where.path), { places }) !== null) {
				return { kind: "unreadable" };
			}
			try {
				const info = await lstat(where.path);
				// A settle reads it: up to the highest limit, so lowering the limit never blocks recovery (ADR 0033).
				if (!info.isFile() || info.size > RECOVERY_MAX_BYTES) return { kind: "unreadable" };
				return { kind: "read", revision: revisionOf(new Uint8Array(await readFile(where.path))) };
			} catch (error) {
				if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
				return { kind: "unreadable" };
			}
		},

		async settleShipfrWrite(
			root,
			write: Pick<WritePlan, "file" | "temps">,
			direction: "back" | "forward",
		): Promise<void> {
			const where = shipfrFileOf(root, write.file);
			if (where === null) return;
			const temps = write.temps
				.filter((temp) => temp.startsWith(where.prefix))
				.map((temp) => temp.slice(where.prefix.length));
			await settleIn(diskOf(root), dirname(where.path), { file: where.name, temps }, direction);
		},

		async setModifiedTimes(root, times: readonly ModifiedTime[]): Promise<void> {
			const disk = diskOf(root);
			for (const { path, at } of times) {
				const location = join(root, ...documentSegments(path));
				const when = new Date(at);
				if (Number.isNaN(when.getTime())) throw refusal(location, `can't take the time ${at}`);
				try {
					// lutimes: a link that replaced the file meanwhile is never followed.
					await disk.lutimes(location, when, when);
				} catch (error) {
					if (NOT_THERE.has(errorCode(error) ?? "")) continue;
					throw ioFailure("write", location, error);
				}
			}
		},

		async discardFiles(
			root,
			files: readonly WrittenFile[],
			folders: readonly string[],
		): Promise<readonly string[]> {
			const disk = diskOf(root);
			const kept: string[] = [];
			for (const { path, revision } of [...files].reverse()) {
				// A path no write takes was never written: nothing to take back.
				if (!isDocumentPath(path)) continue;
				// Each file by itself: one that can't be read or taken back is named, and the others still go.
				try {
					const location = join(root, ...documentSegments(path));
					const now = await recoveryFile(disk, location);
					if (now === null) continue;
					if (revisionOf(now.bytes) !== revision) {
						kept.push(path);
						continue;
					}
					// Its revision again before every try: one saved while another program held it is the person's now.
					const removed = await changeIf(
						disk,
						async () => (await revisionNow(disk, location)) === revision,
						(each) => each.unlink(location),
					);
					if (!removed && (await identityOf(location)) !== null) kept.push(path);
				} catch (error) {
					if (!NOT_THERE.has(errorCode(error) ?? "")) kept.push(path);
				}
			}
			const deepest = [...folders].sort((a, b) => b.split("/").length - a.split("/").length);
			for (const folder of deepest) {
				if (!isDocumentPath(folder)) continue;
				try {
					const location = join(root, ...documentSegments(folder));
					// Only an empty folder goes; one that holds anything stays as it is.
					await disk.rmdir(location);
				} catch (error) {
					if (!NOT_THERE.has(errorCode(error) ?? "")) kept.push(folder);
				}
			}
			for (const folder of new Set(
				files
					.filter(({ path }) => isDocumentPath(path))
					.map(({ path }) => dirname(join(root, path))),
			)) {
				await syncFolder(folder, disk);
			}
			return kept;
		},

		async editDescriptorFields(
			root,
			edit: DescriptorFieldsEdit,
			journal?: WriteJournal,
		): Promise<DescriptorFieldsWrite> {
			const disk = diskOf(root);
			const path = descriptorPath(root);
			const current = await readForWrite(disk, path);
			if (current === null) return { kind: "missing" };
			const result = editSource(current.bytes, edit);
			if (!result.ok) {
				const { error } = result;
				if (error.code === "conflict.stale_revision") {
					return { kind: "stale", currentRevision: error.currentRevision };
				}
				// Core checked the value; reaching this is a bug, reported as `internal`.
				if (error.code === "invalid_input") throw new Error(error.message);
				return { kind: "refused", diagnostics: error.diagnostics };
			}
			if (result.change === "unchanged") return { kind: "unchanged" };
			fits(path, result.bytes.length);
			const temp = tempPath(path);
			await journal?.begin({
				file: DESCRIPTOR_NAME,
				newRevision: result.revision,
				temps: [basename(temp)],
				edited: result.edited.map(({ key }) => key),
				body: null,
				text: { path: shipfrPath(path), before: current.bytes, after: result.bytes },
			});
			let latest = edit.expectedRevision;
			let replaced: boolean;
			try {
				replaced = await replaceFile(path, result.bytes, {
					mode: current.mode,
					temp,
					ops: disk,
					beforeRename: async () => {
						latest = await revisionNow(disk, path);
						if (latest !== edit.expectedRevision) return false;
						await journal?.ready?.();
						return true;
					},
				});
			} catch (error) {
				if (error instanceof PortFailure) throw error;
				throw ioFailure("write", path, error);
			}
			return replaced
				? { kind: "written", revision: result.revision }
				: { kind: "stale", currentRevision: latest };
		},

		async settleDescriptorWrite(root, temps) {
			const disk = diskOf(root);
			const folder = join(root, ".shipfr");
			for (const temp of temps) {
				if (!isTempOf(DESCRIPTOR_NAME, temp)) continue;
				const path = join(folder, temp);
				if ((await recoveryFile(disk, path)) !== null)
					await disk.unlink(path).catch(() => undefined);
			}
		},

		async createDescriptor(root, fields: readonly DescriptorField[]) {
			const disk = diskOf(root);
			const folder = join(root, ".shipfr");
			const bytes = formatNewFile(fields);
			let madeFolder = false;
			try {
				madeFolder = (await disk.mkdir(folder)) === undefined;
			} catch (error) {
				if (errorCode(error) !== "EEXIST") throw ioFailure("create", folder, error);
			}
			try {
				return (await createFile(descriptorPath(root), bytes, disk)) ? "created" : "exists";
			} catch (error) {
				if (madeFolder) await disk.rmdir(folder).catch(() => undefined);
				throw ioFailure("write", descriptorPath(root), error);
			}
		},
	};
}

// Windows has neither flag; the lstat check before opening covers it there.
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const NON_BLOCK = constants.O_NONBLOCK ?? 0;

/** Turns a file's bytes into its parse: `parseSource`, or a cache's reuse of it. */
type Parse = (bytes: Uint8Array) => ParsedSource;

/**
 * Reads and parses one regular file of at most `max` bytes (`limits.document_bytes`), never writing or creating
 * anything, and never waiting on a pipe. The caller has asked `linkOut` right before. The calls are synchronous, as a
 * document's are: a project's issue files are read on every list, and five
 * promise calls a file cost about three times the time of the reads themselves (ADR 0006).
 */
function readSourceNow(path: string, flags: number, parse: Parse, max: number): SourceRead {
	let fd: number;
	try {
		fd = openSync(path, flags | NON_BLOCK);
	} catch (error) {
		const code = errorCode(error);
		if (NOT_THERE.has(code ?? "")) return { kind: "missing" };
		if (code === "ELOOP") {
			return {
				kind: "unreadable",
				message: "it is a symbolic link, which ShipFR doesn't follow here",
			};
		}
		return { kind: "unreadable", message: reason(error) };
	}
	try {
		const info = fstatSync(fd);
		if (!info.isFile()) return { kind: "unreadable", message: "it is not a regular file" };
		if (info.size > max) {
			return {
				kind: "unreadable",
				message: overLimitReason("document_bytes", max),
				limit: overLimitDetails("document_bytes", max, info.size, shipfrPath(path)),
			};
		}
		const bytes = new Uint8Array(readFileSync(fd));
		return { kind: "read", source: parse(bytes), modifiedAt: info.mtime.toISOString(), bytes };
	} catch (error) {
		return { kind: "unreadable", message: reason(error) };
	} finally {
		closeSync(fd);
	}
}

/** The answer for what lies behind a link out of the project: which link, and nothing of what it leads to. */
function throughLink(link: LinkOut): {
	readonly kind: "unreadable";
	readonly message: string;
	readonly link: LinkOut;
} {
	return { kind: "unreadable", message: linkOutReason(link), link };
}

/** The `*.md` entries of a record folder, each with its stamp; nothing is opened. */
async function stampMarkdown(links: ProjectLinks, folder: string): Promise<IssueStampsRead> {
	const listed = await listMarkdown(links, folder);
	if (listed.kind !== "read") return listed;
	// The folder again: it was listed a moment ago.
	const link = links.linkOut(folder);
	if (link !== null) return throughLink(link);
	// One synchronous lstat each, on a path joined once: 2,500 awaited one after another take about five times as
	// long, and all at once still wait on the thread pool (SHIP-300.3).
	const stamped = listed.names.map((name): { name: string; stamp: string } | null => {
		try {
			return { name, stamp: stampOf(lstatSync(`${folder}${sep}${name}`)) };
		} catch (error) {
			// Gone since the listing.
			if (NOT_THERE.has(errorCode(error) ?? "")) return null;
			return { name, stamp: `unreadable:${reason(error)}` };
		}
	});
	return { kind: "read", files: stamped.filter((file) => file !== null) };
}

/** The Markdown files of one of `.shipfr/`'s folders, sorted; none when it doesn't exist. */
async function listMarkdown(links: ProjectLinks, folder: string): Promise<IssueFolderRead> {
	const link = links.linkOut(folder);
	if (link !== null) return throughLink(link);
	let entries: Dirent[];
	try {
		entries = await readdir(folder, { withFileTypes: true });
	} catch (error) {
		const code = errorCode(error);
		if (code === "ENOENT") return { kind: "read", names: [] };
		return {
			kind: "unreadable",
			message: code === "ENOTDIR" ? "it is not a folder" : reason(error),
		};
	}
	// Names starting with `.` are editor lock and temporary files; other files are reserved, and so is a subfolder,
	// skipped whatever its name (ADR 0001, ADR 0037 C8). A symbolic link is listed, and its read says why it isn't read.
	const files = entries
		.filter((entry) => !entry.isDirectory())
		.map((entry) => entry.name)
		.filter((name) => !name.startsWith(".") && name.endsWith(".md"));
	return { kind: "read", names: files.sort() };
}

/**
 * Reads a regular file that is not a symbolic link, never following one or blocking on a pipe. Nothing is awaited before
 * the file is read, so the reads a list starts together are one run, for which `folder` was judged.
 */
async function readRegularUpTo(
	folder: FolderRun,
	path: string,
	max: number,
	parse?: Parse,
): Promise<SourceRead> {
	if (folder.before !== null) return throughLink(folder.before);
	const read = regularSourceNow(path, max, parse);
	const link = await folder.after;
	return link === null ? read : throughLink(link);
}

/** The read of `readRegularUpTo`, whose folder was judged. */
function regularSourceNow(path: string, max: number, parse: Parse = parseSource): SourceRead {
	try {
		const info = lstatSync(path);
		if (info.isSymbolicLink()) {
			return {
				kind: "unreadable",
				message: "it is a symbolic link, which ShipFR doesn't follow here",
			};
		}
		if (!info.isFile()) return { kind: "unreadable", message: "it is not a regular file" };
	} catch (error) {
		if (NOT_THERE.has(errorCode(error) ?? "")) return { kind: "missing" };
		return { kind: "unreadable", message: reason(error) };
	}
	// No following a link that appeared since the check.
	return readSourceNow(path, constants.O_RDONLY | NO_FOLLOW, parse, max);
}

/** A file's modification time now, ISO 8601 in UTC; null when it can't be stat'ed (it changed again meanwhile). */
async function modifiedAt(path: string): Promise<string | null> {
	try {
		return (await lstat(path)).mtime.toISOString();
	} catch {
		return null;
	}
}

/**
 * The bytes and mode of an issue file about to be replaced, or null when it is gone. Refuses, untouched, what a
 * rename would damage or a person protected: a symbolic link, a file with other hard links, a file this user can't
 * write, and anything that is not a regular file.
 */
async function readForWriteUpTo(
	disk: ProjectFiles,
	path: string,
	max: number,
): Promise<{ bytes: Uint8Array; mode: number } | null> {
	disk.check(dirname(path));
	let info: Awaited<ReturnType<typeof lstat>>;
	try {
		info = await lstat(path);
	} catch (error) {
		if (NOT_THERE.has(errorCode(error) ?? "")) return null;
		throw ioFailure("read", path, error);
	}
	if (info.isSymbolicLink()) {
		throw refusal(path, "is a symbolic link; ShipFR doesn't write through links");
	}
	if (!info.isFile()) throw refusal(path, "is not a regular file");
	if (info.nlink > 1) {
		try {
			await clearLeftover(path, disk);
			info = await lstat(path);
		} catch (error) {
			if (NOT_THERE.has(errorCode(error) ?? "")) return null;
			throw ioFailure("write", path, error);
		}
		if (!info.isFile()) throw refusal(path, "is not a regular file");
		if (info.nlink > 1) throw refusal(path, linkedMessage(info.nlink), LINKED_HINT);
	}
	try {
		await access(path, constants.W_OK);
	} catch {
		throw refusal(path, "is read-only for this user; ShipFR leaves it as it is");
	}
	let handle: Awaited<ReturnType<typeof open>>;
	try {
		handle = await open(path, constants.O_RDONLY | NO_FOLLOW | NON_BLOCK);
	} catch (error) {
		if (NOT_THERE.has(errorCode(error) ?? "")) return null;
		throw ioFailure("read", path, error);
	}
	try {
		const opened = await handle.stat();
		if (!opened.isFile()) throw refusal(path, "is not a regular file");
		if (opened.size > max) throw tooLargeFile(path, opened.size, max);
		return { bytes: new Uint8Array(await handle.readFile()), mode: opened.mode & 0o7777 };
	} catch (error) {
		if (error instanceof PortFailure) throw error;
		throw ioFailure("read", path, error);
	} finally {
		await handle.close();
	}
}

/** The folders `shipfr prune` removes from (ADR 0033), relative to the project root. */
const PRUNABLE_FOLDERS = [".shipfr/evidence", ".shipfr/executions"];

/**
 * The file a removal names, under the root: one Markdown file directly in `.shipfr/evidence/` or `.shipfr/executions/`,
 * never a hidden one; anything else is refused before it is touched.
 */
function prunablePath(root: string, path: string): string {
	const folder = PRUNABLE_FOLDERS.find((one) => path.startsWith(`${one}/`));
	const name = folder === undefined ? "" : path.slice(folder.length + 1);
	if (
		folder === undefined ||
		basename(name) !== name ||
		name.startsWith(".") ||
		!name.endsWith(".md")
	) {
		throw refusal(join(root, path), "is not an evidence or execution file");
	}
	return join(root, ...folder.split("/"), name);
}

/** A temporary name `tempPath` gives a record file: what a removal moved aside, or any write's temporary file. */
const REMOVAL_TEMP = /^\.[^/\\]+\.md\.\d+\.[0-9a-f]{8}\.tmp$/;

/**
 * Puts a file moved aside back under its name, never over a file there now: a link, or, where links aren't offered
 * (exFAT, some network shares), a rename once the name is free. Answers the temporary name when the file stays there
 * (the name was taken, or both failed), else null.
 */
async function putBack(at: string, temp: string, fileOps: FileOps): Promise<string | null> {
	try {
		await fileOps.link(temp, at);
	} catch (error) {
		if (errorCode(error) === "EEXIST") return basename(temp);
		try {
			await lstat(at);
			return basename(temp);
		} catch (missing) {
			if (!NOT_THERE.has(errorCode(missing) ?? "")) return basename(temp);
		}
		try {
			// Only while nothing has the name, looked at before every try: a file saved there meanwhile stays.
			const back = await changeIf(
				fileOps,
				async () => (await identityOf(at)) === null,
				(each) => each.rename(temp, at),
			);
			return back ? null : basename(temp);
		} catch {
			return basename(temp);
		}
	}
	try {
		await fileOps.unlink(temp);
		return null;
	} catch {
		// Both names hold the same bytes: the file is back, and its second name is left to say so.
		return basename(temp);
	}
}

/** The entry's own temporary file beside `at`, when its one temporary name is one `tempPath` gives for it. */
function removalTemp(at: string, write: Pick<WriteEntry, "temps">): string | null {
	const [temp] = write.temps;
	if (temp === undefined || write.temps.length !== 1 || !isTempOf(basename(at), temp)) return null;
	return join(dirname(at), temp);
}

/** `revisionAt` for a write: one whose folder leads out of the project by now is refused, as its rename would be. */
async function revisionNow(disk: ProjectFiles, path: string): Promise<string> {
	disk.check(dirname(path));
	return revisionAt(disk, path);
}

/** The revision of the bytes at `path` now, or an empty string when there is no regular file there. */
async function revisionAt(links: ProjectLinks, path: string): Promise<string> {
	if (links.linkOut(dirname(path)) !== null) return "";
	let handle: Awaited<ReturnType<typeof open>>;
	try {
		handle = await open(path, constants.O_RDONLY | NO_FOLLOW | NON_BLOCK);
	} catch (error) {
		if (NOT_THERE.has(errorCode(error) ?? "") || errorCode(error) === "ELOOP") return "";
		throw error;
	}
	try {
		return (await handle.stat()).isFile()
			? revisionOf(new Uint8Array(await handle.readFile()))
			: "";
	} finally {
		await handle.close();
	}
}

/** Whether `temp` is one of the names `tempPath` gives for `.shipfr/issues/<file>`. */
function isTempOf(file: string, temp: string): boolean {
	if (!temp.startsWith(`.${file}.`)) return false;
	return /^\d+\.[0-9a-f]{8}\.tmp$/.test(temp.slice(file.length + 2));
}

/**
 * A regular file's bytes (at most `max`), read synchronously without following a link; null when it can't be. The caller
 * has judged its folder.
 */
function regularFileNow(path: string, max: number): Buffer | null {
	let fd: number;
	try {
		// Without O_NOFOLLOW (Windows), a link is refused by its lstat first, as `regularSourceNow` does.
		if (NO_FOLLOW === 0 && lstatSync(path).isSymbolicLink()) return null;
		fd = openSync(path, constants.O_RDONLY | NO_FOLLOW | NON_BLOCK);
	} catch {
		return null;
	}
	try {
		const info = fstatSync(fd);
		if (!info.isFile() || info.size > max) return null;
		return readFileSync(fd);
	} catch {
		return null;
	} finally {
		closeSync(fd);
	}
}

/** A regular file as it is now: its device and file number, and its bytes. */
interface FileNow {
	/** From `bigint`s: Windows' file numbers are 64 bits, and two of them can be one `number`. */
	readonly id: string;
	readonly bytes: Uint8Array;
}

/**
 * Whether a name still holds the file `then`, unchanged. A file that can't be read now says nothing, so that error is
 * thrown: held by a program that lets nobody read it, the look is tried again (`changeIf`).
 */
async function stillHolds(links: ProjectLinks, path: string, then: FileNow): Promise<boolean> {
	try {
		const now = await fileNow(links, path, then.bytes.length);
		return now !== null && now.id === then.id && sameBytes(now.bytes, then.bytes);
	} catch (error) {
		if (NOT_THERE.has(errorCode(error) ?? "")) return false;
		throw error;
	}
}

/** A regular file's identity and bytes, or null when it is another kind or larger than `max`. */
async function fileNow(links: ProjectLinks, path: string, max: number): Promise<FileNow | null> {
	if (links.linkOut(dirname(path)) !== null) return null;
	const info = await lstat(path, { bigint: true });
	if (!info.isFile() || info.size > max) return null;
	return { id: `${info.dev}:${info.ino}`, bytes: new Uint8Array(await readFile(path)) };
}

/** A regular file's identity and bytes (at most `max`), or null when there is none or it can't be read. */
async function regularFileUpTo(
	links: ProjectLinks,
	path: string,
	max: number,
): Promise<FileNow | null> {
	try {
		return await fileNow(links, path, max);
	} catch {
		return null;
	}
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/**
 * The segments of a document path relative to the root, as core checked it: never empty, `.`, `..`, or with a
 * backslash. Anything else is a bug in the caller, refused before it touches the disk.
 */
function documentSegments(path: string): string[] {
	if (!isDocumentPath(path)) {
		throw refusal(path, "is not a document path relative to the project root");
	}
	return path.split("/");
}

function isDocumentPath(path: string): boolean {
	return (
		path !== "" &&
		!path.includes("\\") &&
		!path.includes("\0") &&
		path.split("/").every((s) => s !== "" && s !== "." && s !== "..")
	);
}

/** The real root and mount a new document's folder must stay inside, or why that folder can't hold it. */
async function folderOf(
	disk: Pick<ProjectFiles, "linkOut">,
	root: string,
	target: DocumentTarget,
): Promise<DocumentFolderProblem | { readonly rootReal: string; readonly mountReal: string }> {
	const folder = dirname(join(root, ...documentSegments(target.path)));
	const mountLocation = join(root, ...(target.mount === "." ? [] : documentSegments(target.mount)));
	// A file mount holds only its own path: the folder it sits in is the one to stay inside.
	const within = target.mount === target.path ? dirname(mountLocation) : mountLocation;
	if (disk.linkOut(within) !== null) return "outside_root";
	if (disk.linkOut(folder) !== null) return "outside_mount";
	const rootReal = await realpath(root);
	const mountReal = await projectedReal(within);
	if (mountReal === "not_folder") return "not_folder";
	if (!inside(rootReal, mountReal)) return "outside_root";
	const folderReal = await projectedReal(folder);
	if (folderReal === "not_folder") return "not_folder";
	if (!inside(mountReal, folderReal)) return "outside_mount";
	return { rootReal, mountReal };
}

/**
 * The real path `location` has, or will have once its missing folders are made: the real path of its nearest
 * existing ancestor, with the missing names after it. `not_folder` when that ancestor (or `location` itself) is not a
 * folder, such as a file or a link that leads nowhere.
 */
async function projectedReal(location: string): Promise<string | "not_folder"> {
	const missing: string[] = [];
	for (let at = location; ; at = dirname(at)) {
		let info: Awaited<ReturnType<typeof lstat>> | null = null;
		try {
			info = await lstat(at);
		} catch (error) {
			if (!NOT_THERE.has(errorCode(error) ?? "")) throw ioFailure("open the folder", at, error);
		}
		if (info !== null) {
			const real = await realOrNull(at);
			if (real === null) return "not_folder";
			const held = await stat(real);
			if (!held.isDirectory()) return "not_folder";
			return join(real, ...missing.reverse());
		}
		if (dirname(at) === at) return "not_folder";
		missing.push(basename(at));
	}
}

/** The volume and file number of what is at `path` (links not followed), or null when nothing is. */
async function identityOf(path: string): Promise<string | null> {
	try {
		const info = await lstat(path, { bigint: true });
		return `${info.dev}:${info.ino}`;
	} catch (error) {
		if (NOT_THERE.has(errorCode(error) ?? "")) return null;
		throw ioFailure("read", path, error);
	}
}

/**
 * The absolute path of the document `target` names, when its mount's real path is inside the root and its folder's
 * real path inside the mount's; null otherwise (gone, or a link out of it).
 */
async function inItsMount(
	links: ProjectLinks,
	root: string,
	target: DocumentTarget,
): Promise<string | null> {
	const segments = documentSegments(target.path);
	const mountSegments = target.mount === "." ? [] : documentSegments(target.mount);
	const path = join(root, ...segments);
	const mountLocation = join(root, ...mountSegments);
	const within = target.mount === target.path ? dirname(mountLocation) : mountLocation;
	if (links.linkOut(within) !== null || links.linkOut(dirname(path)) !== null) return null;
	const rootReal = await realpath(root);
	const mountReal = await realOrNull(within);
	const folderReal = await realOrNull(dirname(path));
	if (
		mountReal === null ||
		folderReal === null ||
		!inside(rootReal, mountReal) ||
		!inside(mountReal, folderReal)
	) {
		return null;
	}
	return path;
}

async function realOrNull(path: string): Promise<string | null> {
	try {
		return await realpath(path);
	} catch {
		return null;
	}
}

function inside(folder: string, path: string): boolean {
	return path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
}

/** A file ShipFR won't write, reported as `io.failure` with the reason, and left untouched. */
/** A file already larger than `limits.document_bytes`: never read, so never changed (ADR 0033). */
function tooLargeFile(path: string, size: number, max: number): PortFailure {
	const shown = shipfrPath(path);
	return new PortFailure({
		code: "limit.exceeded",
		message: `${shown} is ${grouped(size)} bytes, more than document_bytes (${grouped(max)}), so ShipFR doesn't read or change it.`,
		hint: "Raise it with shipfr settings set limits.document_bytes <size>.",
		details: { limit: "document_bytes", max, size, path: shown },
	});
}

/** Why a file with other hard links isn't replaced: the other names would keep the old text. */
function linkedMessage(links: number): string {
	return `has ${links} hard links; replacing it would split them, so ShipFR leaves it as it is`;
}

const LINKED_HINT =
	"The file has another name somewhere on this disk (a hard link), and an edit would leave the old text under it. List the names with `fsutil hardlink list <file>` on Windows or `find <folder> -samefile <file>` elsewhere, remove the one you don't need, then try again.";

function refusal(path: string, why: string, hint?: string): PortFailure {
	return new PortFailure({
		code: "io.failure",
		message: `${path} ${why}.`,
		...(hint === undefined ? {} : { hint }),
		details: { path },
	});
}

const DESCRIPTOR_NAME = "project.md";

/**
 * A path under a project's `.shipfr/` relative to the root, with `/`: the folder and file named from `.shipfr` on
 * (`.shipfr/issues/ATL-1-x.md`, `.shipfr/project.md`), as a secret's refusal names it (ADR 0033).
 */
function shipfrPath(path: string): string {
	const parts = path.split(sep);
	const at = parts.lastIndexOf(".shipfr");
	return (at === -1 ? parts.slice(-1) : parts.slice(at)).join("/");
}

/** The record folders of `.shipfr/` whose files `project upgrade` may replace (ADR 0032). */
const UPGRADE_FOLDERS = new Set([
	"issues",
	"milestones",
	"epics",
	"cycles",
	"releases",
	"views",
	"comments",
	"evidence",
	"git-links",
	"requests",
	"controls",
	"executions",
	"imports",
	"workflows",
]);

/**
 * Where a file `replaceShipfrFile` writes is, from its name relative to `.shipfr/`: `project.md`, or `<folder>/<name>.md`
 * of one record folder, the name never starting with `.`. Anything else is null, refused before the disk is touched.
 */
function shipfrFileOf(
	root: string,
	file: string,
): { readonly path: string; readonly name: string; readonly prefix: string } | null {
	if (file === DESCRIPTOR_NAME) return { path: descriptorPath(root), name: file, prefix: "" };
	const parts = file.split("/");
	if (parts.length !== 2) return null;
	const [folder, name] = parts as [string, string];
	if (!UPGRADE_FOLDERS.has(folder) || name.startsWith(".") || !name.endsWith(".md")) return null;
	if (name.includes("\\") || name === ".md") return null;
	// A request's resolution is sealed, as a review is: never upgraded (ADR 0032).
	if (folder === "requests" && name.endsWith("-resolution.md")) return null;
	return { path: join(root, ".shipfr", folder, name), name, prefix: `${folder}/` };
}

/**
 * `.shipfr/` and, for a record, its folder (`prefix`, `issues/`): each must be a real folder, never a link, so a
 * replace never lands outside the project. Null when both are; a missing one is left for the write to find.
 */
async function shipfrFolderRefusal(
	root: string,
	prefix: string,
): Promise<{ readonly path: string; readonly why: string } | null> {
	const folders = [join(root, ".shipfr")];
	if (prefix !== "") folders.push(join(root, ".shipfr", prefix.slice(0, -1)));
	for (const folder of folders) {
		try {
			const info = await lstat(folder);
			if (info.isSymbolicLink()) {
				return { path: folder, why: "is a symbolic link; ShipFR doesn't write through links" };
			}
			if (!info.isDirectory()) return { path: folder, why: "is not a folder" };
		} catch (error) {
			if (NOT_THERE.has(errorCode(error) ?? "")) return null;
			throw ioFailure("read", folder, error);
		}
	}
	return null;
}

function descriptorPath(root: string): string {
	return join(root, ".shipfr", DESCRIPTOR_NAME);
}

function issuesPath(root: string): string {
	return join(root, ".shipfr", "issues");
}

function executionsPath(root: string): string {
	return join(root, ".shipfr", "executions");
}

function commentsPath(root: string): string {
	return join(root, ".shipfr", "comments");
}

function gitLinksPath(root: string): string {
	return join(root, ".shipfr", "git-links");
}

/** `.shipfr/controls/` of a project (ADR 0030). */
function controlsPath(root: string): string {
	return join(root, ".shipfr", "controls");
}

/** `.shipfr/requests/` of a project (ADR 0029). */
function requestsPath(root: string): string {
	return join(root, ".shipfr", "requests");
}

/** `.shipfr/evidence/` of a project (ADR 0026). */
function evidencePath(root: string): string {
	return join(root, ".shipfr", "evidence");
}

/** `.shipfr/reviews/` of a project (ADR 0026). */
function reviewsPath(root: string): string {
	return join(root, ".shipfr", "reviews");
}

function milestonesPath(root: string): string {
	return join(root, ".shipfr", "milestones");
}

function epicsPath(root: string): string {
	return join(root, ".shipfr", "epics");
}

function cyclesPath(root: string): string {
	return join(root, ".shipfr", "cycles");
}

function releasesPath(root: string): string {
	return join(root, ".shipfr", "releases");
}

function viewsPath(root: string): string {
	return join(root, ".shipfr", "views");
}

function importsPath(root: string): string {
	return join(root, ".shipfr", "imports");
}

function workflowsPath(root: string): string {
	return join(root, ".shipfr", "workflows");
}

async function isFile(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isFile();
	} catch {
		return false;
	}
}

function reason(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** A review written with an issue edit (ADR 0026), as `plannedReview` lays it out. */
interface PlannedReview {
	readonly folder: string;
	readonly path: string;
	readonly bytes: Uint8Array;
	readonly revision: string;
	readonly temps: readonly [claim: string, copy: string];
}
