import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach } from "vitest";
import { removeFolders, tempRoot } from "../../../test/temp.ts";

const made: string[] = [];

/** A new empty folder (a real path) removed after the test. Tests never touch the user's home. */
export function tempFolder(): string {
	const folder = tempRoot("shipfr-store-");
	made.push(folder);
	return folder;
}

afterEach(() => removeFolders(made));

/** Every path under `root` with its type, size, mtime and content hash, to prove nothing changed. */
export function snapshot(root: string): Record<string, string> {
	const result: Record<string, string> = {};
	const walk = (path: string, rel: string): void => {
		const info = lstatSync(path, { bigint: true });
		const hash = info.isFile() ? createHash("sha256").update(readFileSync(path)).digest("hex") : "";
		result[rel] = `${info.mode} ${info.size} ${info.mtimeNs} ${hash}`;
		if (info.isDirectory())
			for (const name of readdirSync(path)) walk(join(path, name), `${rel}/${name}`);
	};
	walk(root, ".");
	return result;
}
