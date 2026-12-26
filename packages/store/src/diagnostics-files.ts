import type { Stats } from "node:fs";
import { lstat, open, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
	BACKUPS_FOLDER,
	type DiagnosticsDataFile,
	type DiagnosticsDataFolder,
	type DiagnosticsSettings,
	REVIEW_KEYS_FOLDER,
} from "@shipfr/contracts";
import { ACTIVITY_FILE } from "./activity-store.ts";
import { BROWSER_KEY_FILE } from "./browser-key.ts";
import { HOLDERS_FOLDER } from "./holder-tokens.ts";
import { INDEX_FILE } from "./index-store.ts";
import { createServiceSettings } from "./registry.ts";
import { REVIEW_KEY_FILE } from "./review-key.ts";
import { RUNTIME_FILE } from "./runtime-store.ts";
import { STALE_LOCKS_FILE } from "./stale-locks.ts";

// What `shipfr diagnostics` reads of the data folder (ADR 0033, SHIP-346.6). Each file is looked at with lstat and
// never followed; a credential is never opened; a SQLite file is opened read-only, never created; nothing is written.

/** The data folder's known files and folders, in the order the bundle lists them. A folder's name ends with `/`. */
export const DIAGNOSTICS_DATA_FILES: readonly {
	readonly name: string;
	readonly credential: boolean;
}[] = [
	{ name: "config.json", credential: false },
	{ name: "agents.json", credential: false },
	{ name: RUNTIME_FILE, credential: false },
	{ name: INDEX_FILE, credential: false },
	{ name: ACTIVITY_FILE, credential: false },
	{ name: REVIEW_KEY_FILE, credential: true },
	{ name: BROWSER_KEY_FILE, credential: true },
	{ name: `${HOLDERS_FOLDER}/`, credential: true },
	{ name: "service/", credential: false },
	{ name: "service/service.json", credential: true },
	{ name: "service/service.lock", credential: false },
	{ name: "service/service.log", credential: false },
	{ name: `service/${STALE_LOCKS_FILE}`, credential: false },
	{ name: "locks/", credential: false },
	{ name: STALE_LOCKS_FILE, credential: false },
	{ name: `${REVIEW_KEYS_FOLDER}/`, credential: false },
	{ name: `${BACKUPS_FOLDER}/`, credential: false },
];

/** The most of `service.log`'s end read: far more than its last lines hold, each bounded by the funnel. */
const LOG_READ_MAX = 1_048_576;

export interface DiagnosticsFiles {
	inspectDataFolder(): Promise<DiagnosticsDataFolder>;
	readSettings(): Promise<DiagnosticsSettings>;
	readLog(
		lines: number,
	): Promise<{ readonly lines: readonly string[]; readonly omitted: number } | null>;
}

/** Each file's owner is compared with the user running ShipFR; where the system has no UID (Windows) it is null. */
export function createDiagnosticsFiles(dataFolder: string): DiagnosticsFiles {
	const uid = process.getuid?.();
	return {
		async inspectDataFolder() {
			const folder = await look(dataFolder);
			const files: DiagnosticsDataFile[] = [];
			for (const { name, credential } of DIAGNOSTICS_DATA_FILES) {
				const info = folder === null ? null : await look(join(dataFolder, name));
				files.push(describe(name, credential, info, uid));
			}
			return {
				path: dataFolder,
				exists: folder?.isDirectory() === true,
				files,
				schemas: {
					runtime: await userVersion(join(dataFolder, RUNTIME_FILE)),
					index: await userVersion(join(dataFolder, INDEX_FILE)),
					activity: await userVersion(join(dataFolder, ACTIVITY_FILE)),
				},
			};
		},

		async readSettings() {
			const defaults = { port: null, network: false };
			let raw: Record<string, unknown>;
			let service: DiagnosticsSettings["service"];
			try {
				service = await createServiceSettings(dataFolder).read();
				const text = await readText(join(dataFolder, "config.json"));
				raw = text === null ? {} : (JSON.parse(text) as Record<string, unknown>);
			} catch {
				return { readable: false, service: defaults, limits: null, retention: null };
			}
			return {
				readable: true,
				service,
				limits: raw.limits ?? null,
				retention: raw.retention ?? null,
			};
		},

		async readLog(lines) {
			const path = join(dataFolder, "service", "service.log");
			const info = await look(path);
			if (info === null || !info.isFile()) return null;
			const handle = await open(path, "r");
			try {
				const start = Math.max(0, info.size - LOG_READ_MAX);
				const buffer = Buffer.alloc(info.size - start);
				const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
				let text = buffer.subarray(0, bytesRead).toString("utf8");
				// A cut start leaves part of a line: it is dropped, and counted with the ones before.
				let cut = 0;
				if (start > 0) {
					const first = text.indexOf("\n");
					text = first === -1 ? "" : text.slice(first + 1);
					cut = 1;
				}
				const all = text.split("\n");
				if (all.at(-1) === "") all.pop();
				const kept = all.slice(-lines);
				return { lines: kept, omitted: all.length - kept.length + cut };
			} finally {
				await handle.close();
			}
		},
	};
}

function describe(
	name: string,
	credential: boolean,
	info: Stats | null,
	uid: number | undefined,
): DiagnosticsDataFile {
	if (info === null) {
		return { name, credential, kind: null, size: null, mode: null, owned: null };
	}
	const kind = info.isFile()
		? "file"
		: info.isDirectory()
			? "folder"
			: info.isSymbolicLink()
				? "link"
				: "other";
	return {
		name,
		credential,
		kind,
		size: kind === "file" && !credential ? info.size : null,
		// A link's own mode says nothing (0777 on Linux): it is reported as a link, with no mode.
		mode: kind === "link" ? null : `0${(info.mode & 0o777).toString(8).padStart(3, "0")}`,
		owned: uid === undefined ? null : info.uid === uid,
	};
}

async function look(path: string): Promise<Stats | null> {
	try {
		return await lstat(path);
	} catch {
		return null;
	}
}

async function readText(path: string): Promise<string | null> {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

/**
 * A SQLite file's `user_version`, read from its header (big-endian, at byte 60) without opening it as a database, so
 * nothing is created beside it (no `-wal` or `-shm`) and no lock is taken; null when absent, not a file or not SQLite.
 * A version a migration wrote that is still in the write-ahead log shows once it is checkpointed.
 */
async function userVersion(path: string): Promise<number | null> {
	const info = await look(path);
	if (info === null || !info.isFile() || info.size < 100) return null;
	try {
		const handle = await open(path, "r");
		try {
			const header = Buffer.alloc(100);
			const { bytesRead } = await handle.read(header, 0, 100, 0);
			if (bytesRead < 100 || header.toString("latin1", 0, 16) !== "SQLite format 3\0") return null;
			return header.readInt32BE(60);
		} finally {
			await handle.close();
		}
	} catch {
		return null;
	}
}
