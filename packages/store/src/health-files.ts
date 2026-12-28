import type { Stats } from "node:fs";
import { constants } from "node:fs";
import { access, copyFile, lstat, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import {
	basename,
	delimiter,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
	win32,
} from "node:path";
import { pathToFileURL } from "node:url";
import type {
	HealthFolder,
	HealthFolderAcl,
	HealthJournal,
	HealthJournalEntry,
	ShipfrOnPath,
} from "@shipfr/core";
import { ACTIVITY_SCHEMA_VERSION } from "./activity-store.ts";
import { INDEX_SCHEMA_VERSION } from "./index-store.ts";
import { RUNTIME_FILE, RUNTIME_SCHEMA_VERSION } from "./runtime-store.ts";
import {
	type FolderAclRead,
	type FolderGuard,
	nodeFolderGuard,
	protectCommand,
} from "./windows-acl.ts";

// What `shipfr doctor` reads of the data folder and the install (ADR 0034, SHIP-357.5). Nothing here creates, changes
// or removes a file in the data folder: not even a SQLite store's `-wal` or `-shm` file, which a read-only open of a
// WAL store adds beside it.

export interface HealthFiles {
	inspectFolder(): Promise<HealthFolder>;
	readonly schemas: { readonly runtime: number; readonly index: number; readonly activity: number };
	readJournal(): Promise<HealthJournal>;
}

/**
 * `guard` reads a Windows folder's access list (ADR 0036); elsewhere it reads none, and the mode says who may reach
 * the folder.
 */
export function createHealthFiles(
	dataFolder: string,
	{ guard = nodeFolderGuard }: { readonly guard?: FolderGuard } = {},
): HealthFiles {
	const uid = process.getuid?.();
	return {
		async inspectFolder() {
			const info = await look(dataFolder);
			if (info === null) return { path: dataFolder, kind: null, mode: null, owned: null };
			const kind = info.isDirectory()
				? "folder"
				: info.isSymbolicLink()
					? "link"
					: info.isFile()
						? "file"
						: "other";
			const acl = kind === "folder" ? await guard.read(dataFolder) : null;
			return {
				path: dataFolder,
				kind,
				// A link's own mode says nothing (0777 on Linux).
				mode: kind === "link" ? null : `0${(info.mode & 0o777).toString(8).padStart(3, "0")}`,
				owned: uid === undefined ? null : info.uid === uid,
				...(acl === null ? {} : { acl: aclFacts(dataFolder, acl) }),
			};
		},
		schemas: {
			runtime: RUNTIME_SCHEMA_VERSION,
			index: INDEX_SCHEMA_VERSION,
			activity: ACTIVITY_SCHEMA_VERSION,
		},
		readJournal: () => readJournal(join(dataFolder, RUNTIME_FILE)),
	};
}

/** What `doctor` is told of a folder's access list: an open one with the command that makes it private. */
function aclFacts(folder: string, acl: FolderAclRead): HealthFolderAcl {
	if (acl.kind === "open") {
		return { kind: "open", others: acl.others, fix: protectCommand(folder, acl.user, acl.others) };
	}
	return acl.kind === "private" ? { kind: "private" } : acl;
}

/**
 * The journal's entries (the `writes` table), read without a file appearing or changing in the data folder. With no
 * write-ahead log beside the store (no process has it open), the file alone is the whole store: it is opened
 * `immutable`, which takes no lock and adds no file. With one (the service runs, or a process died holding it), the
 * store and its log are copied to a private temporary folder and the copy is read, so the log's entries are seen and
 * its `-shm` file is never touched. A store from before the journal has none.
 */
async function readJournal(path: string): Promise<HealthJournal> {
	const info = await look(path);
	if (info === null) return { kind: "read", entries: [] };
	if (!info.isFile()) return { kind: "unreadable", message: `${path} is not a regular file` };
	const wal = await look(`${path}-wal`);
	let copy: string | null = null;
	try {
		let url: URL;
		if (wal === null || !wal.isFile() || wal.size === 0) {
			url = pathToFileURL(path);
			url.searchParams.set("immutable", "1");
		} else {
			copy = await mkdtemp(join(tmpdir(), "shipfr-doctor-"));
			const target = join(copy, RUNTIME_FILE);
			await copyFile(path, target);
			await copyFile(`${path}-wal`, `${target}-wal`);
			url = pathToFileURL(target);
		}
		const { DatabaseSync } = await import("node:sqlite");
		const db = new DatabaseSync(url, { readOnly: true });
		try {
			const table = db
				.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'writes'")
				.get();
			if (table === undefined) return { kind: "read", entries: [] };
			const rows = db
				.prepare(
					// An older store, not yet migrated, may have no `planned` column.
					`SELECT project_uid, operation, file, state, started_at, ${
						(db.prepare("PRAGMA table_info(writes)").all() as { name: string }[]).some(
							(column) => column.name === "planned",
						)
							? "planned"
							: "NULL AS planned"
					} FROM writes ORDER BY id`,
				)
				.all() as unknown as {
				project_uid: string;
				operation: string;
				file: string;
				state: string;
				started_at: string;
				planned: string | null;
			}[];
			const entries: HealthJournalEntry[] = rows.map((row) => ({
				projectUid: row.project_uid,
				operation: row.operation,
				file: row.file,
				state: row.state === "blocked" ? "blocked" : "open",
				startedAt: row.started_at,
				fork: row.operation === "project.fork" ? forkOf(row.planned) : null,
			}));
			return { kind: "read", entries };
		} finally {
			db.close();
		}
	} catch (error) {
		return { kind: "unreadable", message: error instanceof Error ? error.message : String(error) };
	} finally {
		if (copy !== null) await rm(copy, { recursive: true, force: true });
	}
}

/** A `project.fork` entry's planned copy (ADR 0034): `{ folder, from }`, or null when it can't be read. */
function forkOf(planned: string | null): { folder: string; from: string } | null {
	if (planned === null) return null;
	try {
		const value = JSON.parse(planned) as { folder?: unknown; from?: unknown };
		return typeof value.folder === "string" && typeof value.from === "string"
			? { folder: value.folder, from: value.from }
			: null;
	} catch {
		return null;
	}
}

/**
 * This `shipfr` and the first one on `path` (a PATH value), as a client that starts `shipfr mcp start` finds it. The
 * one on PATH is this one when it is the same file, or a wrapper script naming it (version managers' and package
 * managers' shims). On Windows a client starts it through `cmd /c` (ADR 0036, call 11), which runs only a name with an
 * extension from PATHEXT, such as npm's `shipfr.cmd`, never the extensionless sh shim npm writes beside it.
 */
export async function findShipfr(input: {
	readonly path: string;
	readonly entry: string | undefined;
	readonly version: string;
	/** Whose lookup: `cmd /c`'s on win32. Default: this system's. */
	readonly platform?: NodeJS.Platform;
	/** PATHEXT on Windows; cmd's own default when unset. */
	readonly pathext?: string;
}): Promise<ShipfrOnPath> {
	const windows = (input.platform ?? process.platform) === "win32";
	const self =
		input.entry === undefined || input.entry === ""
			? null
			: await realpath(input.entry).catch(() => input.entry ?? null);
	const names = windows ? windowsNames("shipfr", input.pathext) : ["shipfr"];
	const found = await onPath(names, input.path);
	if (found === null) return { version: input.version, self, onPath: null, same: false };
	const real = await realpath(found).catch(() => found);
	const same = self === null || real === self || (await wraps(found, self, windows));
	return { version: input.version, self, onPath: found, same };
}

/** What `leadsToShipfr` and `ownPathLeadsAlike` compare with: the person's PATH and this ShipFR. */
interface PersonsShipfr {
	readonly path: string;
	readonly entry: string | undefined;
	readonly platform?: NodeJS.Platform;
	readonly pathext?: string;
}

/**
 * Whether a client that starts `command`, a path, in `cwd` starts the first `shipfr` on `path` (the person's PATH) or
 * this one (`entry`): the same file, links followed, whatever the path's last word is. It runs nothing, and a script
 * that only names ShipFR's file is no proof, as it is to `findShipfr` for what the person put on their PATH: the command
 * may come from a repository, which can hold such a script too. A null `cwd` isn't known: a relative path leads nowhere.
 */
export async function leadsToShipfr(
	command: string,
	cwd: string | null,
	ours: PersonsShipfr,
): Promise<boolean> {
	if (cwd === null && !isAbsolute(command)) return false;
	const found = await firstProgram(namesOf(resolve(cwd ?? "", command), ours));
	return found !== null && (await isPersonsShipfr(found, ours));
}

/**
 * Whether a client that is given `ownPath` in place of the person's PATH finds the same `programs` on it: `node`, which
 * ShipFR's file is run by, and `shipfr` when the command is that name. Nor may it add a relative folder, or one in
 * `project`, the repository the entry came with: ShipFR and a version manager's shim start other programs by name too.
 */
export async function ownPathLeadsAlike(
	ownPath: string,
	project: string | null,
	programs: readonly ("node" | "shipfr")[],
	ours: PersonsShipfr,
): Promise<boolean> {
	const windows = onWindows(ours);
	const plain = (folder: string): string => (windows ? folder.toLowerCase() : folder);
	const persons = new Set(ours.path.split(delimiter).map(plain));
	for (const folder of ownPath.split(delimiter)) {
		// Windows passes over an empty folder; elsewhere it is the one the program starts in.
		if (persons.has(plain(folder)) || (windows && folder === "")) continue;
		if (!(await isPersonsFolder(folder, project === null ? [] : [project]))) return false;
	}
	for (const program of programs) {
		const names = namesOf(program, ours);
		const found = await onPath(names, ownPath);
		const theirs = await onPath(names, ours.path);
		if (program === "shipfr") {
			if (found === null || !(await isPersonsShipfr(found, ours))) return false;
		} else if (found !== theirs) {
			if (found === null || theirs === null || !(await sameFile(found, theirs))) return false;
		}
	}
	return true;
}

/**
 * Whether a PATH's folder can only be the person's: absolute, since a relative one is wherever a program starts, and in
 * none of `projects`, the folders a repository's files are in, links followed.
 */
export async function isPersonsFolder(
	folder: string,
	projects: readonly string[],
): Promise<boolean> {
	if (!isAbsolute(folder)) return false;
	for (const project of projects) if (await isInside(folder, project)) return false;
	return true;
}

/** Whether `path` is `folder` or in it, links followed for as much of `path` as there is. */
export async function isInside(path: string, folder: string): Promise<boolean> {
	const real = async (at: string): Promise<string> =>
		await realpath(at).catch(async () =>
			dirname(at) === at ? at : join(await real(dirname(at)), basename(at)),
		);
	const from = relative(await real(resolve(folder)), await real(resolve(path)));
	return !(from === ".." || from.startsWith(`..${sep}`) || isAbsolute(from));
}

/** Whose names a lookup tries: Windows' with PATHEXT's extensions, or the plain one. */
type Lookup = Pick<PersonsShipfr, "platform" | "pathext">;

function onWindows({ platform = process.platform }: Lookup): boolean {
	return platform === "win32";
}

/** The files `name` can stand for: on Windows, with each extension of PATHEXT when it has none. */
export function namesOf(name: string, ours: Lookup): string[] {
	return onWindows(ours) && !/\.[a-z0-9]+$/i.test(name) ? windowsNames(name, ours.pathext) : [name];
}

async function isPersonsShipfr(found: string, ours: PersonsShipfr): Promise<boolean> {
	const onShell = await onPath(namesOf("shipfr", ours), ours.path);
	for (const path of [onShell, ours.entry]) {
		if (path != null && path !== "" && (await sameFile(found, path))) return true;
	}
	return false;
}

/** Whether two paths lead to one file, links followed: the file system compares the letters' case. */
async function sameFile(a: string, b: string): Promise<boolean> {
	try {
		const [one, other] = await Promise.all([a, b].map((path) => stat(path, { bigint: true })));
		// A file system that numbers no files says 0 for each.
		if (one?.ino !== 0n) return one?.ino === other?.ino && one?.dev === other?.dev;
		return (await realpath(a)) === (await realpath(b));
	} catch {
		return false;
	}
}

/** cmd's PATHEXT when the environment has none. */
const PATHEXT_DEFAULT = ".COM;.EXE;.BAT;.CMD";

/** The names cmd tries for `name` in each folder, in PATHEXT's order (lower case: Windows' names ignore case). */
function windowsNames(name: string, pathext: string | undefined): string[] {
	const extensions = (pathext === undefined || pathext.trim() === "" ? PATHEXT_DEFAULT : pathext)
		.split(";")
		.map((ext) => ext.trim().toLowerCase())
		.filter((ext) => /^\.[a-z0-9]+$/.test(ext));
	return extensions.map((ext) => `${name}${ext}`);
}

/** The most of a wrapper script `wraps` reads: shims are a few hundred bytes. */
const WRAPPER_BYTES = 64 * 1024;

/**
 * Whether `script` is a wrapper that runs `entry`: a text file starting with `#!` that names it, by an absolute path
 * or one relative to the script's folder (`$basedir/...`, as pnpm's and npm's shims write it), symlinks resolved. On
 * Windows, a `.cmd` or `.bat` file naming it in double quotes (`cmdShimPaths`).
 */
async function wraps(script: string, entry: string, windows: boolean): Promise<boolean> {
	let text: string;
	try {
		if ((await stat(script)).size > WRAPPER_BYTES) return false;
		text = await readFile(script, "utf8");
	} catch {
		return false;
	}
	const folder = dirname(script);
	if (windows && /\.(cmd|bat)$/i.test(script)) {
		for (const path of cmdShimPaths(text, folder)) {
			if ((await realpath(path).catch(() => null)) === entry) return true;
		}
		return false;
	}
	if (!text.startsWith("#!")) return false;
	const named = new Set<string>();
	for (const [, base, path] of text.matchAll(
		/(\$\{?basedir\}?|\$\(dirname "\$0"\))?(\/[^\s"'`;|&<>()$]+)/g,
	)) {
		if (path === undefined) continue;
		named.add(base === undefined ? path : resolve(folder, `.${path}`));
	}
	for (const path of named) {
		if ((await realpath(path).catch(() => null)) === entry) return true;
	}
	return false;
}

/**
 * The paths a Windows `.cmd` shim in `folder` names in double quotes: from its own folder through `%~dp0` (pnpm's) or
 * `%dp0%` (npm's), or absolute. Anything else in quotes, such as `%_prog%`, names no file.
 */
export function cmdShimPaths(text: string, folder: string): string[] {
	const named: string[] = [];
	// Each quoted string of a line, in order, so a closing quote never opens the next one.
	for (const [, quoted = ""] of text.matchAll(/"([^"\r\n]*)"/g)) {
		const relative = /^(?:%~dp0|%dp0%)([^%]+)$/.exec(quoted)?.[1];
		if (relative !== undefined) {
			named.push(join(folder, ...relative.split(/[\\/]/).filter((s) => s !== "")));
		} else if (!quoted.includes("%") && win32.isAbsolute(quoted)) {
			named.push(quoted);
		}
	}
	return named;
}

/** The first executable of `names` on a PATH, folder by folder, as a shell finds it; null when there is none. */
export async function onPath(names: readonly string[], path: string): Promise<string | null> {
	for (const folder of path.split(delimiter)) {
		if (folder === "") continue;
		const found = await firstProgram(names.map((name) => join(folder, name)));
		if (found !== null) return found;
	}
	return null;
}

/** The first of these files that can be run; null when none can. */
export async function firstProgram(candidates: readonly string[]): Promise<string | null> {
	for (const candidate of candidates) {
		try {
			if (!(await stat(candidate)).isFile()) continue;
			await access(candidate, constants.X_OK);
			return candidate;
		} catch {
			// Not here.
		}
	}
	return null;
}

async function look(path: string): Promise<Stats | null> {
	try {
		return await lstat(path);
	} catch {
		return null;
	}
}
