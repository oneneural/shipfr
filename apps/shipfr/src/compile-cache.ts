import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { constants, enableCompileCache } from "node:module";
import { join, posix, win32 } from "node:path";

// Node's compile cache for everything the entry imports after it (SHIP-148.4, the data folder doc's "The compile
// cache"). This file is part of the entry, loaded before the rest of shipfr, so it imports Node's modules only.

export interface CompileCacheInput {
	/** The environment, passed in so nothing here reads `process.env`. */
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly platform: NodeJS.Platform;
	readonly home: string;
	/** ShipFR's version: each version's cache is a folder of its own. */
	readonly version: string;
}

/**
 * The platform's cache folder for shipfr's compiled code, none when Node's own variables decide: the person turned the
 * cache off (`NODE_DISABLE_COMPILE_CACHE`, set to anything) or chose its folder (`NODE_COMPILE_CACHE`).
 */
export function compileCacheFolder({
	env,
	platform,
	home,
}: Omit<CompileCacheInput, "version">): string | undefined {
	if (
		env.NODE_DISABLE_COMPILE_CACHE !== undefined ||
		nonEmpty(env.NODE_COMPILE_CACHE) !== undefined
	)
		return undefined;
	if (platform === "darwin") return posix.join(home, "Library", "Caches", "shipfr", "compile");
	if (platform === "win32") {
		const local = nonEmpty(env.LOCALAPPDATA) ?? win32.join(home, "AppData", "Local");
		return win32.join(local, "shipfr-cache", "compile");
	}
	const xdg = nonEmpty(env.XDG_CACHE_HOME);
	// The XDG spec ignores a relative XDG_CACHE_HOME.
	return posix.join(
		xdg?.startsWith("/") === true ? xdg : posix.join(home, ".cache"),
		"shipfr",
		"compile",
	);
}

/**
 * Turns on Node's compile cache in this version's folder, and removes the other versions' folders when this one is
 * new. Never throws and never prints: when the folder can't be made or written, the command runs uncached.
 */
export function startCompileCache(input: CompileCacheInput): void {
	try {
		const root = compileCacheFolder(input);
		if (root === undefined || !safeName(input.version)) return;
		const folder = join(root, input.version);
		const isNew = !existsSync(folder);
		mkdirSync(folder, { recursive: true, mode: 0o700 });
		if (enableCompileCache(folder).status !== constants.compileCacheStatus.ENABLED) return;
		if (isNew) removeOtherVersions(root, input.version);
	} catch {
		// No cache: the command is only slower to start.
	}
}

/** ShipFR's version, from the package.json beside `dist/` as compose.ts reads it; empty when it can't be read. */
export function ownVersion(): string {
	try {
		const manifest = JSON.parse(
			readFileSync(new URL("../package.json", import.meta.url), "utf8"),
		) as {
			version?: unknown;
		};
		return typeof manifest.version === "string" ? manifest.version : "";
	} catch {
		return "";
	}
}

function removeOtherVersions(root: string, version: string): void {
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		if (entry.name === version || !entry.isDirectory()) continue;
		try {
			rmSync(join(root, entry.name), { recursive: true, force: true });
		} catch {
			// Another process may be removing it, or it isn't ours to remove: it stays.
		}
	}
}

/** A version that names one folder: no separator, no `.` or `..`. */
function safeName(version: string): boolean {
	return /^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(version);
}

function nonEmpty(value: string | undefined): string | undefined {
	return value === undefined || value === "" ? undefined : value;
}
