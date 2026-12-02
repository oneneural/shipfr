import { type FSWatcher, lstatSync, readdirSync, statSync, watch } from "node:fs";
import { join } from "node:path";
import { errorCode } from "./io-failure.ts";

/**
 * What a project's folders report. A hint only says where to look; what changed is decided by reading the files.
 * - `names`: these entries of `.shipfr/issues/` (none: only `.shipfr/project.md`) may have changed.
 * - `all`: look at every file: the system gave no name, or `.shipfr/issues/` appeared, went or was replaced.
 * - `failed`: a watcher reported an error; both are closed, and nothing more is reported.
 */
export type FolderHint =
	| { readonly kind: "names"; readonly names: readonly string[] }
	| { readonly kind: "all"; readonly reason: "unnamed" | "issues_folder" }
	| { readonly kind: "failed"; readonly message: string };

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
	close(): void;
}

/**
 * Watches `<root>/.shipfr/` and `<root>/.shipfr/issues/` with `node:fs.watch`, not recursively. Names starting with
 * `.` (the store's temporary files) and names not ending in `.md` are not reported, as `listIssueFiles` doesn't list
 * them. A folder that doesn't exist yet isn't watched: `.shipfr/issues/` is picked up when `.shipfr/` reports it, and
 * `current()` turns false when either appears.
 */
export function watchProjectFolders(root: string, onHint: (hint: FolderHint) => void): FolderWatch {
	const shipfr = join(root, ".shipfr");
	const issues = join(shipfr, "issues");
	let closed = false;
	let top: FSWatcher | null = null;
	let inner: FSWatcher | null = null;
	let topId = identity(shipfr);
	let innerId = identity(issues);

	const closeAll = (): void => {
		closed = true;
		top?.close();
		inner?.close();
		top = null;
		inner = null;
	};
	const fail = (error: unknown): void => {
		if (closed) return;
		closeAll();
		onHint({ kind: "failed", message: error instanceof Error ? error.message : String(error) });
	};
	const open = (path: string, listener: (name: string | null) => void): FSWatcher | null => {
		try {
			const watcher = watch(path, { persistent: true }, (_type, name) => {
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
	// Taken after both watchers started: a change made from here on gives an event or is found by `check()`.
	let snapshot = statFiles(shipfr, issues);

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
		close: closeAll,
	};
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
