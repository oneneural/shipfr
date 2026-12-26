import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { FolderNow } from "@shipfr/core";
import { errorCode } from "./io-failure.ts";

// Whether a folder is on the disk now, for a read that must not wait for it (SHIP-418). A folder on a network mount that
// went away can hold a file call for minutes, and each such call keeps one of Node's few file threads until it ends. So
// an answer comes within `timeoutMs`, and at most `atOnce` of these calls run at a time, however many are asked for: the
// rest of ShipFR's file work keeps its threads. A folder still being asked about isn't asked about again.

const NOT_THERE = new Set(["ENOENT", "ENOTDIR"]);

export interface FolderCheckOptions {
	/** The longest an answer takes. */
	readonly timeoutMs?: number;
	/** The most file calls at a time; Node has four threads for them by default. */
	readonly atOnce?: number;
	/** The folder's real path; null when it isn't a folder. Tests pass one that never answers. */
	readonly real?: (path: string) => Promise<string | null>;
}

async function realFolder(path: string): Promise<string | null> {
	const real = await realpath(path);
	return (await stat(real)).isDirectory() ? real : null;
}

export function createFolderCheck({
	timeoutMs = 500,
	atOnce = 2,
	real = realFolder,
}: FolderCheckOptions = {}): (base: string, path: string) => Promise<FolderNow> {
	/** The folders being asked about, a call that hasn't started included. */
	const asked = new Map<string, Promise<FolderNow>>();
	const waiting: (() => void)[] = [];
	let running = 0;

	const ask = async (path: string): Promise<FolderNow> => {
		if (running >= atOnce) await new Promise<void>((go) => waiting.push(go));
		else running++;
		try {
			const found = await real(path);
			return found === null ? { state: "gone" } : { state: "there", path: found };
		} catch (error) {
			const code = errorCode(error);
			return NOT_THERE.has(code ?? "")
				? { state: "gone" }
				: {
						state: "unknown",
						why: `${path} can't be read${code === undefined ? "" : ` (${code})`}`,
					};
		} finally {
			asked.delete(path);
			// The place goes to the next in line, else back.
			const next = waiting.shift();
			if (next === undefined) running--;
			else next();
		}
	};

	return async (base, path) => {
		const absolute = resolve(base, path);
		let answer = asked.get(absolute);
		if (answer === undefined) {
			answer = ask(absolute);
			asked.set(absolute, answer);
		}
		let timer: NodeJS.Timeout | undefined;
		const late = new Promise<FolderNow>((give) => {
			timer = setTimeout(
				() => give({ state: "unknown", why: `${absolute} didn't answer within ${timeoutMs} ms` }),
				timeoutMs,
			);
		});
		try {
			return await Promise.race([answer, late]);
		} finally {
			clearTimeout(timer);
		}
	};
}
