import { constants } from "node:fs";
import {
	access,
	lstat,
	mkdir,
	open,
	readdir,
	readFile,
	realpath,
	rmdir,
	stat,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import {
	type ContentStore,
	type DescriptorField,
	type DescriptorFieldsEdit,
	type DescriptorFieldsWrite,
	type DescriptorListEdit,
	type DescriptorWrite,
	type ExecutionAppend,
	type ExecutionWrite,
	type FieldsEdit,
	type IssueCreateWrite,
	type IssueFolderRead,
	type IssueStampsRead,
	type IssueWrite,
	type NewIssueFile,
	PortFailure,
	type SourceRead,
	type WriteJournal,
	type WritePlan,
} from "@shipfr/core";
import {
	appendExecutionEntry,
	editListItems,
	editSource,
	formatNewFile,
	parseSource,
	revisionOf,
} from "@shipfr/markdown";
import { createFile, replaceFile, syncFolder, tempPath } from "./atomic.ts";
import { createDocumentReader, type OpenForRead, stampOf } from "./documents.ts";
import { type FileOps, nodeFileOps } from "./file-ops.ts";
import { errorCode, ioFailure } from "./io-failure.ts";

/** A file larger than this is not read: it is not a hand-written project file. */
const MAX_FILE_BYTES = 1024 * 1024;
const NOT_THERE = new Set(["ENOENT", "ENOTDIR"]);

export interface ContentStoreOptions {
	/** The calls an issue write makes; tests pass failing ones. */
	readonly fileOps?: FileOps;
	/** How a document is opened for reading; tests pass a recording one. */
	readonly openDocument?: OpenForRead;
}

/** Project files on disk. Reading never writes, creates or touches anything (SHIP-45). */
export function createFileContentStore({
	fileOps = nodeFileOps,
	openDocument,
}: ContentStoreOptions = {}): ContentStore {
	/** Creates a new file in one of `.shipfr/`'s folders without ever replacing one (an issue or an execution). */
	async function createIn(
		folder: string,
		name: string,
		what: string,
		file: NewIssueFile,
		journal: WriteJournal | undefined,
	): Promise<IssueCreateWrite> {
		const path = join(folder, name);
		if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
			throw refusal(path, `is not ${what} file name`);
		}
		const bytes = formatNewFile(file.fields, file.body);
		if (bytes.length > MAX_FILE_BYTES) {
			throw refusal(path, `would be larger than ${MAX_FILE_BYTES} bytes, the most ShipFR reads`);
		}
		const revision = revisionOf(bytes);
		const temps = [tempPath(path), tempPath(path)] as const;
		await journal?.begin({
			file: name,
			newRevision: revision,
			temps: temps.map((temp) => basename(temp)),
			edited: file.fields.map(({ key }) => key),
			body: null,
		});
		let madeFolder = false;
		try {
			madeFolder = (await mkdir(folder)) === undefined;
		} catch (error) {
			if (errorCode(error) !== "EEXIST") throw ioFailure("create", folder, error);
		}
		try {
			return (await createFile(path, bytes, fileOps, temps))
				? { kind: "created", revision }
				: { kind: "exists" };
		} catch (error) {
			if (madeFolder) await rmdir(folder).catch(() => undefined);
			throw ioFailure("write", path, error);
		}
	}

	/** Settles a write to a file of `folder` that stopped mid-way: its temporary files go, a create's copy is placed. */
	async function settleIn(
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
			const placed = await regularFile(target);
			for (const temp of own) {
				const candidate = await regularFile(temp);
				if (placed === null || candidate === null || candidate.ino === placed.ino) continue;
				if (!sameBytes(candidate.bytes, placed.bytes)) continue;
				// A create stopped between its link and its last rename: the copy, never linked, takes the name.
				try {
					await fileOps.rename(temp, target);
					await syncFolder(folder, fileOps);
				} catch {
					// The name holds the complete file already.
				}
				break;
			}
		}
		for (const temp of own) {
			if ((await regularFile(temp)) !== null) await fileOps.unlink(temp).catch(() => undefined);
		}
	}

	return {
		...createDocumentReader(openDocument),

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

		async findProjectRoot(start) {
			for (let folder = start; ; folder = dirname(folder)) {
				if (await isFile(descriptorPath(folder))) return folder;
				if (dirname(folder) === folder) return null;
			}
		},

		readDescriptor(root): Promise<SourceRead> {
			return readSource(descriptorPath(root), constants.O_RDONLY);
		},

		listIssueFiles(root): Promise<IssueFolderRead> {
			return listMarkdown(issuesPath(root));
		},

		listExecutionFiles(root): Promise<IssueFolderRead> {
			return listMarkdown(executionsPath(root));
		},

		async stampIssueFiles(root): Promise<IssueStampsRead> {
			const listed = await this.listIssueFiles(root);
			if (listed.kind !== "read") return listed;
			const files: { name: string; stamp: string }[] = [];
			for (const name of listed.names) {
				try {
					files.push({ name, stamp: stampOf(await lstat(join(issuesPath(root), name))) });
				} catch (error) {
					// Gone since the listing: it is no longer an issue file.
					if (NOT_THERE.has(errorCode(error) ?? "")) continue;
					files.push({ name, stamp: `unreadable:${reason(error)}` });
				}
			}
			return { kind: "read", files };
		},

		readIssueFile(root, name): Promise<SourceRead> {
			if (basename(name) !== name || name.startsWith(".")) {
				return Promise.resolve({ kind: "unreadable", message: "it is not an issue file name" });
			}
			return readRegular(join(issuesPath(root), name));
		},

		readExecutionFile(root, name): Promise<SourceRead> {
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				return Promise.resolve({ kind: "unreadable", message: "it is not an execution file name" });
			}
			return readRegular(join(executionsPath(root), name));
		},

		async readWorkflowFile(root, name): Promise<SourceRead> {
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				return { kind: "unreadable", message: "it is not a workflow file name" };
			}
			// Read as data and never run, opened or fetched (ADR 0012, SHIP-106); links are not followed, as for issues.
			return readRegular(join(root, ".shipfr", "workflows", name));
		},

		async editIssueFields(
			root,
			name,
			edit: FieldsEdit,
			journal?: WriteJournal,
		): Promise<IssueWrite> {
			if (basename(name) !== name || name.startsWith(".")) {
				throw refusal(join(issuesPath(root), name), "is not an issue file name");
			}
			const path = join(issuesPath(root), name);
			const current = await readForWrite(path);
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
			if (result.bytes.length > MAX_FILE_BYTES) {
				throw refusal(path, `would be larger than ${MAX_FILE_BYTES} bytes, the most ShipFR reads`);
			}

			// Recorded before anything is written: a failure to record leaves the file untouched.
			const temp = tempPath(path);
			await journal?.begin({
				file: name,
				newRevision: result.revision,
				temps: [basename(temp)],
				edited: result.edited.map(({ key }) => key),
				body: result.body,
			});
			let latest = edit.expectedRevision;
			let replaced: boolean;
			try {
				replaced = await replaceFile(path, result.bytes, {
					mode: current.mode,
					temp,
					ops: fileOps,
					// The lock keeps ShipFR writers out, but not an editor: look once more just before the rename.
					beforeRename: async () => {
						latest = await revisionNow(path);
						return latest === edit.expectedRevision;
					},
				});
			} catch (error) {
				if (error instanceof PortFailure) throw error;
				throw ioFailure("write", path, error);
			}
			return replaced
				? {
						kind: "written",
						revision: result.revision,
						edited: result.edited.map(({ key }) => key),
						body: result.body,
						modifiedAt: await modifiedAt(path),
					}
				: { kind: "stale", currentRevision: latest };
		},

		createIssueFile(
			root,
			name,
			file: NewIssueFile,
			journal?: WriteJournal,
		): Promise<IssueCreateWrite> {
			return createIn(issuesPath(root), name, "an issue", file, journal);
		},

		createExecutionFile(
			root,
			name,
			file: NewIssueFile,
			journal?: WriteJournal,
		): Promise<IssueCreateWrite> {
			return createIn(executionsPath(root), name, "an execution", file, journal);
		},

		async appendExecutionFile(
			root,
			name,
			append: ExecutionAppend,
			journal?: WriteJournal,
		): Promise<ExecutionWrite> {
			const path = join(executionsPath(root), name);
			if (basename(name) !== name || name.startsWith(".") || !name.endsWith(".md")) {
				throw refusal(path, "is not an execution file name");
			}
			const current = await readForWrite(path);
			if (current === null) return { kind: "missing" };
			// Read under the project lock: an editor's change since core's read is a stale revision, read again by core.
			const before = revisionOf(current.bytes);
			if (before !== append.expectedRevision) return { kind: "stale", currentRevision: before };
			const result = appendExecutionEntry(current.bytes, {
				entry: append.entry,
				...(append.end === undefined ? {} : { end: append.end }),
			});
			if (!result.ok) return { kind: "refused", message: result.message };
			if (result.bytes.length > MAX_FILE_BYTES)
				return { kind: "too_large", size: result.bytes.length };
			const temp = tempPath(path);
			await journal?.begin({
				file: name,
				newRevision: result.revision,
				temps: [basename(temp)],
				edited: append.end === undefined ? [] : ["ended_at", "outcome"],
				body: null,
			});
			let latest = append.expectedRevision;
			let replaced: boolean;
			try {
				replaced = await replaceFile(path, result.bytes, {
					mode: current.mode,
					temp,
					ops: fileOps,
					// The lock keeps ShipFR writers out, but not an editor: look once more just before the rename.
					beforeRename: async () => {
						latest = await revisionNow(path);
						return latest === append.expectedRevision;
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
			return settleIn(issuesPath(root), write, direction);
		},

		settleExecutionWrite(
			root,
			write: Pick<WritePlan, "file" | "temps">,
			direction: "back" | "forward",
		) {
			return settleIn(executionsPath(root), write, direction);
		},

		async editDescriptorList(
			root,
			edit: DescriptorListEdit,
			journal?: WriteJournal,
		): Promise<DescriptorWrite> {
			const path = descriptorPath(root);
			const current = await readForWrite(path);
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
			if (result.bytes.length > MAX_FILE_BYTES) {
				throw refusal(path, `would be larger than ${MAX_FILE_BYTES} bytes, the most ShipFR reads`);
			}
			const temp = tempPath(path);
			await journal?.begin({
				file: DESCRIPTOR_NAME,
				newRevision: result.revision,
				temps: [basename(temp)],
				edited: [edit.key],
				body: null,
			});
			let latest = edit.expectedRevision;
			let replaced: boolean;
			try {
				replaced = await replaceFile(path, result.bytes, {
					mode: current.mode,
					temp,
					ops: fileOps,
					beforeRename: async () => {
						latest = await revisionNow(path);
						return latest === edit.expectedRevision;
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

		async editDescriptorFields(
			root,
			edit: DescriptorFieldsEdit,
			journal?: WriteJournal,
		): Promise<DescriptorFieldsWrite> {
			const path = descriptorPath(root);
			const current = await readForWrite(path);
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
			if (result.bytes.length > MAX_FILE_BYTES) {
				throw refusal(path, `would be larger than ${MAX_FILE_BYTES} bytes, the most ShipFR reads`);
			}
			const temp = tempPath(path);
			await journal?.begin({
				file: DESCRIPTOR_NAME,
				newRevision: result.revision,
				temps: [basename(temp)],
				edited: result.edited.map(({ key }) => key),
				body: null,
			});
			let latest = edit.expectedRevision;
			let replaced: boolean;
			try {
				replaced = await replaceFile(path, result.bytes, {
					mode: current.mode,
					temp,
					ops: fileOps,
					beforeRename: async () => {
						latest = await revisionNow(path);
						return latest === edit.expectedRevision;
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
			const folder = join(root, ".shipfr");
			for (const temp of temps) {
				if (!isTempOf(DESCRIPTOR_NAME, temp)) continue;
				const path = join(folder, temp);
				if ((await regularFile(path)) !== null) await fileOps.unlink(path).catch(() => undefined);
			}
		},

		async createDescriptor(root, fields: readonly DescriptorField[]) {
			const folder = join(root, ".shipfr");
			const bytes = formatNewFile(fields);
			let madeFolder = false;
			try {
				madeFolder = (await mkdir(folder)) === undefined;
			} catch (error) {
				if (errorCode(error) !== "EEXIST") throw ioFailure("create", folder, error);
			}
			try {
				return (await createFile(descriptorPath(root), bytes, fileOps)) ? "created" : "exists";
			} catch (error) {
				if (madeFolder) await rmdir(folder).catch(() => undefined);
				throw ioFailure("write", descriptorPath(root), error);
			}
		},
	};
}

// Windows has neither flag; the lstat check before opening covers it there.
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const NON_BLOCK = constants.O_NONBLOCK ?? 0;

/** Reads and parses one regular file of at most `MAX_FILE_BYTES`, never writing or creating anything. */
async function readSource(path: string, flags: number): Promise<SourceRead> {
	let handle: Awaited<ReturnType<typeof open>>;
	try {
		handle = await open(path, flags);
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
		const info = await handle.stat();
		if (!info.isFile()) return { kind: "unreadable", message: "it is not a regular file" };
		if (info.size > MAX_FILE_BYTES) {
			return { kind: "unreadable", message: `it is larger than ${MAX_FILE_BYTES} bytes` };
		}
		return {
			kind: "read",
			source: parseSource(new Uint8Array(await handle.readFile())),
			modifiedAt: info.mtime.toISOString(),
		};
	} catch (error) {
		return { kind: "unreadable", message: reason(error) };
	} finally {
		await handle.close();
	}
}

/** The Markdown files of one of `.shipfr/`'s folders, sorted; none when it doesn't exist. */
async function listMarkdown(folder: string): Promise<IssueFolderRead> {
	let names: string[];
	try {
		names = await readdir(folder);
	} catch (error) {
		const code = errorCode(error);
		if (code === "ENOENT") return { kind: "read", names: [] };
		return {
			kind: "unreadable",
			message: code === "ENOTDIR" ? "it is not a folder" : reason(error),
		};
	}
	// Names starting with `.` are editor lock and temporary files; subfolders and other files are reserved.
	const files = names.filter((name) => !name.startsWith(".") && name.endsWith(".md"));
	return { kind: "read", names: files.sort() };
}

/** Reads a regular file that is not a symbolic link, never following one or blocking on a pipe. */
async function readRegular(path: string): Promise<SourceRead> {
	try {
		const info = await lstat(path);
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
	// No following a link that appeared since the check, and no blocking on a pipe.
	return readSource(path, constants.O_RDONLY | NO_FOLLOW | NON_BLOCK);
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
async function readForWrite(path: string): Promise<{ bytes: Uint8Array; mode: number } | null> {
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
		throw refusal(
			path,
			`has ${info.nlink} hard links; replacing it would split them, so ShipFR leaves it as it is`,
		);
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
		if (opened.size > MAX_FILE_BYTES) throw refusal(path, `is larger than ${MAX_FILE_BYTES} bytes`);
		return { bytes: new Uint8Array(await handle.readFile()), mode: opened.mode & 0o7777 };
	} catch (error) {
		if (error instanceof PortFailure) throw error;
		throw ioFailure("read", path, error);
	} finally {
		await handle.close();
	}
}

/** The revision of the bytes at `path` now, or an empty string when there is no regular file there. */
async function revisionNow(path: string): Promise<string> {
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

/** A regular file's inode and bytes (at most 1 MiB), or null when there is none or it can't be read. */
async function regularFile(path: string): Promise<{ ino: number; bytes: Uint8Array } | null> {
	try {
		const info = await lstat(path);
		if (!info.isFile() || info.size > MAX_FILE_BYTES) return null;
		return { ino: info.ino, bytes: new Uint8Array(await readFile(path)) };
	} catch {
		return null;
	}
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/** A file ShipFR won't write, reported as `io.failure` with the reason, and left untouched. */
function refusal(path: string, why: string): PortFailure {
	return new PortFailure({
		code: "io.failure",
		message: `${path} ${why}.`,
		details: { path },
	});
}

const DESCRIPTOR_NAME = "project.md";

function descriptorPath(root: string): string {
	return join(root, ".shipfr", DESCRIPTOR_NAME);
}

function issuesPath(root: string): string {
	return join(root, ".shipfr", "issues");
}

function executionsPath(root: string): string {
	return join(root, ".shipfr", "executions");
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
