import { type FSWatcher, lstatSync, readdirSync, realpathSync, statSync, watch } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { WatchMount } from "@shipfr/core";
import { scanMount } from "./documents.ts";
import { errorCode } from "./io-failure.ts";

/**
 * The most folders of a project's mounts watched with `fs.watch` (SHIP-13.12), shallowest first. The files of the
 * rest are still compared by `checkDocuments()`, so a change there shows within a check's interval.
 */
export const MOUNT_FOLDER_CAP = 256;

/**
 * What a project's folders report. A hint only says where to look; what changed is decided by reading the files.
 * - `names`: these entries of `.shipfr/issues/` (none: only `.shipfr/project.md`) may have changed.
 * - `all`: look at every file: the system gave no name, or `.shipfr/issues/` appeared, went or was replaced.
 * - `failed`: a watcher reported an error; both are closed, and nothing more is reported.
 */
export type FolderHint =
	| { readonly kind: "names"; readonly names: readonly string[] }
	| { readonly kind: "all"; readonly reason: "unnamed" | "issues_folder" }
	| { readonly kind: "failed"; readonly message: string }
	| DocumentsHint;

/**
 * What a project's mount folders report (SHIP-13.12), with paths relative to the project root:
 * - `paths` a list: these documents may have changed; `unwatched` lists those of them in folders beyond the cap,
 *   which no file event could have named (only from `checkDocuments()`).
 * - `paths` `all`: look at every document: the system gave no name (`unnamed`), or a folder of a mount appeared, went
 *   or was replaced, or a mount itself did (`folders`); the watched folders have already followed.
 */
export type DocumentsHint =
	| {
			readonly kind: "documents";
			readonly paths: readonly string[];
			readonly unwatched: readonly string[];
	  }
	| { readonly kind: "documents"; readonly paths: "all"; readonly reason: "unnamed" | "folders" };

export interface FolderWatch {
	/**
	 * Whether the folders are still the ones being watched: the same `.shipfr/` and `.shipfr/issues/` (device, inode
	 * and birth time), each watched if it exists. False after a folder was moved, deleted or replaced, when a watcher may have
	 * gone quiet without an error (macOS does that after a move), so the caller should watch again.
	 */
	current(): boolean;
	/**
	 * Compares the watched files' stats (inode, size, modification and change time) with the last check, or with the
	 * moment the watch started, and keeps the new ones: the names that differ (none: only `.shipfr/project.md`), `all`
	 * when `.shipfr/issues/` appeared, went or was replaced, or null when nothing differs. It finds a change whose
	 * file event the system dropped (macOS, a busy fseventsd). It reads no file's content and writes nothing. After
	 * `close()` it gives null.
	 */
	check(): FolderHint | null;
	/**
	 * The same for the documents of the mounts (SHIP-13.12): walks each mount as `doc list` does (excluded folders
	 * never entered, nothing opened) and compares each document's stats and the set of folders with the last check.
	 * A changed folder set re-arms the folder watchers first and gives `all` (reason `folders`).
	 */
	checkDocuments(): DocumentsHint | null;
	/** Watches these mounts from now on: only the folders that differ are opened or closed. */
	mounts(next: readonly WatchMount[]): void;
	/** How many folders the mounts hold, and how many of them are watched (at most the cap). */
	folders(): { readonly total: number; readonly watched: number };
	close(): void;
}

export interface WatchOptions {
	/** The most mount folders watched; default `MOUNT_FOLDER_CAP`. */
	readonly mountFolderCap?: number;
	/** Tests only: what opens a watcher, to see which folders are watched. */
	readonly watch?: (
		path: string,
		listener: (type: string, name: string | null) => void,
	) => FSWatcher;
}

/**
 * Watches `<root>/.shipfr/` and `<root>/.shipfr/issues/` with `node:fs.watch`, not recursively. Names starting with
 * `.` (the store's temporary files) and names not ending in `.md` are not reported, as `listIssueFiles` doesn't list
 * them. A folder that doesn't exist yet isn't watched: `.shipfr/issues/` is picked up when `.shipfr/` reports it, and
 * `current()` turns false when either appears.
 *
 * With `mounts`, it also watches each folder the walk of a mount enters (`scanMount`, so never an excluded one), one
 * by one and not recursively, up to the cap; a file mount watches its folder for its own name only (SHIP-13.12).
 */
export function watchProjectFolders(
	root: string,
	onHint: (hint: FolderHint) => void,
	mounts: readonly WatchMount[] = [],
	options: WatchOptions = {},
): FolderWatch {
	const startWatch =
		options.watch ??
		((path: string, listener: (type: string, name: string | null) => void) =>
			watch(path, { persistent: true }, listener));
	const cap = options.mountFolderCap ?? MOUNT_FOLDER_CAP;
	const shipfr = join(root, ".shipfr");
	const issues = join(shipfr, "issues");
	let closed = false;
	let top: FSWatcher | null = null;
	let inner: FSWatcher | null = null;
	let topId = identity(shipfr);
	let innerId = identity(issues);

	let mountSet: readonly WatchMount[] = mounts;
	/** The watched mount folders, by real path. */
	const mountWatchers = new Map<string, { folder: MountFolder; watcher: FSWatcher | null }>();
	let mountScan: MountsScan = emptyScan();

	const closeAll = (): void => {
		closed = true;
		top?.close();
		inner?.close();
		top = null;
		inner = null;
		for (const { watcher } of mountWatchers.values()) watcher?.close();
		mountWatchers.clear();
	};
	const fail = (error: unknown): void => {
		if (closed) return;
		closeAll();
		onHint({ kind: "failed", message: error instanceof Error ? error.message : String(error) });
	};
	const open = (path: string, listener: (name: string | null) => void): FSWatcher | null => {
		try {
			const watcher = startWatch(path, (_type, name) => {
				if (!closed) listener(name);
			});
			watcher.on("error", fail);
			return watcher;
		} catch (error) {
			const code = errorCode(error);
			if (code === "ENOENT" || code === "ENOTDIR") return null;
			// Reported after the caller has its handle.
			queueMicrotask(() => fail(error));
			return null;
		}
	};

	const armIssues = (): void => {
		inner?.close();
		inner = open(issues, (name) => {
			if (name === null) onHint({ kind: "all", reason: "unnamed" });
			else if (!name.startsWith(".") && name.endsWith(".md")) {
				onHint({ kind: "names", names: [name] });
			}
		});
	};

	top = open(shipfr, (name) => {
		if (name === null) {
			onHint({ kind: "all", reason: "unnamed" });
		} else if (name === "issues") {
			// Always watched again: a folder removed and made again at once can get the same inode back (Linux).
			innerId = identity(issues);
			armIssues();
			onHint({ kind: "all", reason: "issues_folder" });
		} else if (name === "project.md") {
			onHint({ kind: "names", names: [] });
		}
	});
	if (top === null) topId = null;
	armIssues();
	if (inner === null) innerId = null;

	/** A watched mount folder reported `name`: a document to look at, or a folder that came or went. */
	const onMountEvent = (folder: MountFolder, name: string | null): void => {
		if (name === null) {
			onHint({ kind: "documents", paths: "all", reason: "unnamed" });
			return;
		}
		const listed = name.normalize("NFC");
		const path = folder.prefix === "" ? listed : `${folder.prefix}/${listed}`;
		if (folder.only !== null) {
			if (folder.only.has(listed)) onHint({ kind: "documents", paths: [path], unwatched: [] });
			return;
		}
		const rel = folder.rel === "" ? listed : `${folder.rel}/${listed}`;
		if (folder.filter.excluded(rel)) return;
		let entry: ReturnType<typeof lstatSync> | null = null;
		try {
			entry = lstatSync(join(folder.location, name));
		} catch {
			entry = null;
		}
		const wasFolder = mountScan.prefixes.has(path);
		if (entry?.isDirectory() || entry?.isSymbolicLink() || (entry === null && wasFolder)) {
			follow(scanMounts(root, mountSet, cap));
			onHint({ kind: "documents", paths: "all", reason: "folders" });
		} else if (folder.filter.wanted(listed)) {
			onHint({ kind: "documents", paths: [path], unwatched: [] });
		}
	};

	/** Makes the watched mount folders the scan's: opens the new ones, closes the gone ones. */
	const follow = (scan: MountsScan): void => {
		mountScan = scan;
		if (closed) return;
		const wanted = new Map(scan.watched.map((folder) => [folder.real, folder]));
		for (const [real, { watcher }] of mountWatchers) {
			if (wanted.has(real)) continue;
			watcher?.close();
			mountWatchers.delete(real);
		}
		for (const [real, folder] of wanted) {
			const had = mountWatchers.get(real);
			if (had !== undefined && sameFolder(had.folder, folder)) {
				// The same folder: only its filter may be new (the mounts were read again).
				had.folder = folder;
				continue;
			}
			had?.watcher?.close();
			const entry: { folder: MountFolder; watcher: FSWatcher | null } = { folder, watcher: null };
			mountWatchers.set(real, entry);
			entry.watcher = open(folder.location, (name) => onMountEvent(entry.folder, name));
		}
	};

	follow(scanMounts(root, mountSet, cap));
	// Taken after every watcher started: a change made from here on gives an event or is found by a check.
	let snapshot = statFiles(shipfr, issues);
	let documents = mountScan.files;

	return {
		current: () =>
			!closed &&
			identity(shipfr) === topId &&
			identity(issues) === innerId &&
			(topId === null) === (top === null) &&
			(innerId === null) === (inner === null),
		check: () => {
			if (closed) return null;
			const now = statFiles(shipfr, issues);
			const before = snapshot;
			snapshot = now;
			if (now.folder !== before.folder) return { kind: "all", reason: "issues_folder" };
			const names: string[] = [];
			for (const [name, key] of now.files) if (before.files.get(name) !== key) names.push(name);
			for (const name of before.files.keys()) if (!now.files.has(name)) names.push(name);
			if (names.length > 0) return { kind: "names", names };
			return now.descriptor === before.descriptor ? null : { kind: "names", names: [] };
		},
		checkDocuments: () => {
			if (closed) return null;
			const scan = scanMounts(root, mountSet, cap);
			const before = documents;
			documents = scan.files;
			if (scan.signature !== mountScan.signature) {
				follow(scan);
				return { kind: "documents", paths: "all", reason: "folders" };
			}
			mountScan = scan;
			const paths: string[] = [];
			for (const [path, stamp] of scan.files) if (before.get(path) !== stamp) paths.push(path);
			for (const path of before.keys()) if (!scan.files.has(path)) paths.push(path);
			if (paths.length === 0) return null;
			const unwatched = paths.filter((path) => scan.unwatched.has(folderOf(path)));
			return { kind: "documents", paths, unwatched };
		},
		mounts: (next) => {
			if (closed) return;
			mountSet = next;
			const scan = scanMounts(root, mountSet, cap);
			follow(scan);
			documents = scan.files;
		},
		folders: () => ({ total: mountScan.total, watched: mountWatchers.size }),
		close: closeAll,
	};
}

/** A mount folder to watch: where it is, its path relative to the project root and to its mount, and its filter. */
interface MountFolder {
	readonly location: string;
	readonly real: string;
	/** Relative to the project root, `/`-separated, NFC; "" for the root itself. */
	readonly prefix: string;
	/** Relative to its mount; "" for the mount's own folder. */
	readonly rel: string;
	readonly filter: WatchMount["filter"];
	/** For the folder of a file mount: the only names reported. Null: every name the filter wants. */
	readonly only: ReadonlySet<string> | null;
}

/** What the mounts hold now: their documents' stamps, the folders to watch and the rest, and one string for both. */
interface MountsScan {
	readonly files: ReadonlyMap<string, string>;
	readonly watched: readonly MountFolder[];
	/** The project-relative paths of the folders beyond the cap. */
	readonly unwatched: ReadonlySet<string>;
	/** The project-relative paths of every folder walked. */
	readonly prefixes: ReadonlySet<string>;
	readonly total: number;
	/** Each mount's state and each folder's path and identity: when it changes, the watchers follow. */
	readonly signature: string;
}

function emptyScan(): MountsScan {
	return {
		files: new Map(),
		watched: [],
		unwatched: new Set(),
		prefixes: new Set(),
		total: 0,
		signature: "",
	};
}

/**
 * Walks every mount with its own filter (the walk `doc list` makes) and gathers the documents' stamps and the folders
 * to watch, each real folder once, the shallowest `cap` of them watched.
 */
function scanMounts(root: string, mounts: readonly WatchMount[], cap: number): MountsScan {
	const files = new Map<string, string>();
	const byReal = new Map<string, MountFolder>();
	const signature: string[] = [];
	for (const mount of mounts) {
		const scan = scanMount(root, mount.path, mount.filter);
		if (scan.kind !== "listed") {
			signature.push(`${mount.path}:${scan.kind}`);
			continue;
		}
		signature.push(`${mount.path}:${scan.mount}`);
		for (const entry of scan.entries) {
			if (entry.kind === "file" && !files.has(entry.file.path)) {
				files.set(entry.file.path, entry.file.stamp);
			}
		}
		if (scan.mount === "file") {
			const location = dirname(scan.location);
			const real = realOrNull(location);
			if (real === null) continue;
			const name = basename(mount.path);
			const had = byReal.get(real);
			if (had === undefined) {
				const slash = mount.path.lastIndexOf("/");
				const prefix = slash < 0 ? "" : mount.path.slice(0, slash);
				byReal.set(real, {
					location,
					real,
					prefix,
					rel: "",
					filter: mount.filter,
					only: new Set([name]),
				});
			} else if (had.only !== null) {
				byReal.set(real, { ...had, only: new Set([...had.only, name]) });
			}
			continue;
		}
		for (const folder of scan.folders) {
			const prefix =
				mount.path === "."
					? folder.rel
					: folder.rel === ""
						? mount.path
						: `${mount.path}/${folder.rel}`;
			const had = byReal.get(folder.real);
			// A folder that a file mount watches for one name is watched for every name of this mount.
			if (had !== undefined && had.only === null) continue;
			byReal.set(folder.real, {
				location: folder.location,
				real: folder.real,
				prefix,
				rel: folder.rel,
				filter: mount.filter,
				only: null,
			});
		}
	}
	const all = [...byReal.values()].sort(
		(a, b) =>
			depth(a.prefix) - depth(b.prefix) || (a.prefix < b.prefix ? -1 : a.prefix > b.prefix ? 1 : 0),
	);
	for (const folder of all) signature.push(`${folder.prefix}=${identity(folder.location) ?? "-"}`);
	return {
		files,
		watched: all.slice(0, cap),
		unwatched: new Set(all.slice(cap).map((folder) => folder.prefix)),
		prefixes: new Set(all.map((folder) => folder.prefix)),
		total: all.length,
		signature: signature.join("\n"),
	};
}

function sameFolder(a: MountFolder, b: MountFolder): boolean {
	const names = (set: ReadonlySet<string> | null): string =>
		set === null ? "*" : [...set].sort().join("/");
	return (
		a.location === b.location &&
		a.prefix === b.prefix &&
		a.rel === b.rel &&
		names(a.only) === names(b.only)
	);
}

/** The folder of a project-relative path ("" at the root). */
function folderOf(path: string): string {
	const slash = path.lastIndexOf("/");
	return slash < 0 ? "" : path.slice(0, slash);
}

function depth(prefix: string): number {
	return prefix === "" ? 0 : prefix.split("/").length;
}

function realOrNull(path: string): string | null {
	try {
		return realpathSync(path);
	} catch {
		return null;
	}
}

/** What `check()` compares: the descriptor's and each issue file's stats, and the issues folder's identity. */
interface FileStats {
	readonly descriptor: string | null;
	readonly folder: string | null;
	readonly files: ReadonlyMap<string, string>;
}

/**
 * The stats of `.shipfr/project.md` and of each `.shipfr/issues/` entry the watcher would report (not a dot-file,
 * ending in `.md`), with `lstat`, so nothing is opened or followed. The change time is in the key because no tool
 * can set it: an edit that keeps the size and the modification time is still seen. About 10 µs a file on a laptop
 * when run every few seconds.
 */
function statFiles(shipfr: string, issues: string): FileStats {
	const files = new Map<string, string>();
	const folder = identity(issues);
	if (folder !== null) {
		let names: string[] = [];
		try {
			names = readdirSync(issues);
		} catch {
			// Unreadable now: every name looks gone, so the reconcile looks and reports what it finds.
		}
		for (const name of names) {
			if (name.startsWith(".") || !name.endsWith(".md")) continue;
			const key = statKey(join(issues, name));
			if (key !== null) files.set(name, key);
		}
	}
	return { descriptor: statKey(join(shipfr, "project.md")), folder, files };
}

function statKey(path: string): string | null {
	try {
		const stats = lstatSync(path, { bigint: true });
		return `${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`;
	} catch {
		return null;
	}
}

/**
 * A folder's device, inode and birth time (0 where the filesystem keeps none), or null when there is no folder at
 * `path`. The birth time tells apart a folder made again with the inode of the one removed.
 */
function identity(path: string): string | null {
	try {
		const stats = statSync(path);
		return stats.isDirectory() ? `${stats.dev}:${stats.ino}:${stats.birthtimeMs}` : null;
	} catch {
		return null;
	}
}
