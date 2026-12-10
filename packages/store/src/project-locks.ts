import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { ProjectLocks } from "@shipfr/core";
import { ioFailure } from "./io-failure.ts";
import { type LockOptions, withLock } from "./lock.ts";
import { makeDataFolder } from "./windows-acl.ts";

const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * One lock file per project, `locks/<project-uid>.lock` in the data folder, so nothing appears in the project
 * (ADR 0001). The folder is created on the first write, never by a read.
 */
export function createFileProjectLocks(
	dataFolder: string,
	lockOptions: LockOptions = {},
): ProjectLocks {
	const folder = join(dataFolder, "locks");
	return {
		async withProjectLock(projectUid, work) {
			// Registry UIDs are checked when read; this keeps a lock path from ever leaving the folder.
			if (!UID.test(projectUid)) throw new Error(`not a project UID: ${projectUid}`);
			try {
				await makeDataFolder(dataFolder);
				await mkdir(folder, { recursive: true, mode: 0o700 });
			} catch (error) {
				throw ioFailure("create the locks folder", folder, error);
			}
			return withLock(join(folder, `${projectUid}.lock`), work, lockOptions);
		},
	};
}
