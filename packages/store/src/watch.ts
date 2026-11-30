import { type FSWatcher, statSync, watch } from "node:fs";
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

	return {
		current: () =>
			!closed &&
			identity(shipfr) === topId &&
			identity(issues) === innerId &&
			(topId === null) === (top === null) &&
			(innerId === null) === (inner === null),
		close: closeAll,
	};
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
