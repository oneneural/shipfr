import { type Dirent, rmSync } from "node:fs";
import { lstat, mkdir, readdir, realpath, rename, rm, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import type { SiteOpen, SiteSink, SiteWriter } from "@shipfr/core";
import { syncFolder, tempPath } from "./atomic.ts";
import { nodeFileOps } from "./file-ops.ts";
import { errorCode, ioFailure } from "./io-failure.ts";
import { isProcessAlive } from "./lock.ts";

// `shipfr export site` (ADR 0034): the site's folder. Nothing is made at the target until the site is complete: the
// files go to a hidden folder beside it (`.<name>.<pid>.<8 hex>.tmp`), and `commit` gives every file and folder the one
// time it is given, then renames that folder to the target. Anything at the target, before or by then, is `exists`
// and is never replaced. A failure, `abort`, Ctrl-C and SIGTERM remove the hidden folder; one a killed export left is
// removed by the next export to the same target, once its process is gone.

const SIGNALS = ["SIGINT", "SIGTERM"] as const;

/** Options for tests: the rename that puts the site in place. */
export interface SiteFolderOptions {
	readonly rename?: (from: string, to: string) => Promise<void>;
}

export function createSiteFolderWriter({
	rename: move = rename,
}: SiteFolderOptions = {}): SiteWriter {
	return {
		async locate(target): Promise<string> {
			try {
				return join(await realpath(dirname(target)), basename(target));
			} catch (error) {
				throw ioFailure("write", target, error);
			}
		},
		async open(target): Promise<SiteOpen> {
			await removeStale(target);
			if (await present(target)) return { kind: "exists" };
			const temp = tempPath(target);
			// Watching for Ctrl-C before the folder exists, so no signal falls between the two.
			const forget = onSignals(temp);
			try {
				await mkdir(temp, { mode: 0o755 });
			} catch (error) {
				forget();
				throw ioFailure("write", target, error);
			}
			return { kind: "opened", sink: siteSink(target, temp, move, forget) };
		},
	};
}

/** True when anything, a dangling link included, is at `path`. */
async function present(path: string): Promise<boolean> {
	try {
		await lstat(path);
		return true;
	} catch (error) {
		if (errorCode(error) === "ENOENT") return false;
		throw ioFailure("write", path, error);
	}
}

/** Removes the hidden folders beside `target` that an export killed before it finished left there. */
async function removeStale(target: string): Promise<void> {
	const prefix = `.${basename(target)}.`;
	let entries: Dirent[];
	try {
		entries = await readdir(dirname(target), { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
		const pid = /^(\d+)\.[0-9a-f]{8}\.tmp$/.exec(entry.name.slice(prefix.length))?.[1];
		if (pid === undefined || isProcessAlive(Number(pid))) continue;
		await rm(join(dirname(target), entry.name), { recursive: true, force: true }).catch(
			() => undefined,
		);
	}
}

/**
 * On Ctrl-C or SIGTERM while a site is written, removes its hidden folder, then lets the signal do what it would have
 * done. Answers the function that stops watching.
 */
function onSignals(temp: string): () => void {
	const onSignal = (signal: NodeJS.Signals): void => {
		rmSync(temp, { recursive: true, force: true });
		forget();
		process.kill(process.pid, signal);
	};
	const forget = (): void => {
		for (const signal of SIGNALS) process.off(signal, onSignal);
	};
	for (const signal of SIGNALS) process.once(signal, onSignal);
	return forget;
}

function siteSink(
	target: string,
	temp: string,
	move: (from: string, to: string) => Promise<void>,
	forget: () => void,
): SiteSink {
	const cleanUp = async (): Promise<void> => {
		await rm(temp, { recursive: true, force: true }).catch(() => undefined);
		forget();
	};
	return {
		async add(path, bytes): Promise<void> {
			const segments = path.split("/");
			if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
				throw ioFailure("write", join(target, path), new Error("not a path inside the site"));
			}
			const file = join(temp, ...segments);
			try {
				await mkdir(dirname(file), { recursive: true });
				await writeFile(file, bytes, { flag: "wx", mode: 0o644 });
			} catch (error) {
				throw ioFailure("write", join(target, path), error);
			}
		},

		async commit(modifiedAt) {
			try {
				await touchAll(temp, new Date(modifiedAt));
				if (await present(target)) {
					await cleanUp();
					return { kind: "exists" } as const;
				}
				await move(temp, target);
			} catch (error) {
				await cleanUp();
				// Something reached the target between the look and the rename: a folder holding anything (ENOTEMPTY,
				// EEXIST), a file (ENOTDIR), or anything on Windows (EPERM).
				if (await present(target).catch(() => false)) return { kind: "exists" } as const;
				throw ioFailure("write", target, error);
			}
			forget();
			await syncFolder(dirname(target), nodeFileOps);
			return { kind: "written" } as const;
		},

		async abort(): Promise<void> {
			await cleanUp();
		},
	};
}

/** Gives every file and folder under `folder`, and the folder itself, `time`; folders after what they hold. */
async function touchAll(folder: string, time: Date): Promise<void> {
	for (const entry of await readdir(folder, { withFileTypes: true })) {
		const path = join(folder, entry.name);
		if (entry.isDirectory()) await touchAll(path, time);
		else await utimes(path, time, time);
	}
	await utimes(folder, time, time);
}
