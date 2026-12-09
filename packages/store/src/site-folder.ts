import { mkdir, readdir, realpath, rename, rm, rmdir, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { SiteOpen, SiteSink, SiteWriter } from "@shipfr/core";
import { syncFolder, tempPath } from "./atomic.ts";
import { nodeFileOps } from "./file-ops.ts";
import { errorCode, ioFailure } from "./io-failure.ts";

// `shipfr export site` (ADR 0034): the site's folder. The target is claimed first as an empty folder, so a second
// export or anything else there is `exists`; the files go to a hidden folder beside it, and `commit` gives every file
// and folder the one time it is given, then renames the folder over the empty claim. A rename never replaces a folder
// that holds anything, so nothing there is ever replaced. Any failure removes both.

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
			try {
				await mkdir(target);
			} catch (error) {
				if (errorCode(error) === "EEXIST") return { kind: "exists" };
				throw ioFailure("write", target, error);
			}
			const temp = tempPath(target);
			try {
				await mkdir(temp, { mode: 0o755 });
			} catch (error) {
				await rmdir(target).catch(() => undefined);
				throw ioFailure("write", target, error);
			}
			return { kind: "opened", sink: siteSink(target, temp, move) };
		},
	};
}

function siteSink(
	target: string,
	temp: string,
	move: (from: string, to: string) => Promise<void>,
): SiteSink {
	const cleanUp = async (): Promise<void> => {
		await rm(temp, { recursive: true, force: true }).catch(() => undefined);
		// The claim, only while it is still the empty folder this export made.
		await rmdir(target).catch(() => undefined);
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
			const time = new Date(modifiedAt);
			try {
				await touchAll(temp, time);
			} catch (error) {
				await cleanUp();
				throw ioFailure("write", target, error);
			}
			try {
				await move(temp, target);
			} catch (error) {
				const code = errorCode(error);
				if (code === "ENOTEMPTY" || code === "EEXIST") {
					await rm(temp, { recursive: true, force: true }).catch(() => undefined);
					return { kind: "exists" } as const;
				}
				// Windows renames a folder only to a free name: give up the empty claim, then rename.
				if (code === "EPERM" || code === "EACCES" || code === "EISDIR") {
					try {
						await rmdir(target);
						await move(temp, target);
					} catch (again) {
						await rm(temp, { recursive: true, force: true }).catch(() => undefined);
						if (errorCode(again) === "ENOTEMPTY" || errorCode(again) === "EEXIST") {
							return { kind: "exists" } as const;
						}
						throw ioFailure("write", target, again);
					}
				} else {
					await cleanUp();
					throw ioFailure("write", target, error);
				}
			}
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
