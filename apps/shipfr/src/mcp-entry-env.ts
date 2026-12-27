import { dirname, resolve } from "node:path";
import { isInside, windowsTool } from "@shipfr/store";
import { sameWindowsFolder } from "./mcp-entry.ts";

// The variables of an MCP client's entry that can make ShipFR run other code (SHIP-678): the entry starts ShipFR, and
// Node, the system's loader or a shim's shell then loads what the variable names. From Node's list of its variables
// (cli.md, 26.13.1) and the loaders' own; those that hold data, a setting or a place to write are left out.

type Env = Readonly<Record<string, string | undefined>>;

const LOADS: ReadonlySet<string> = new Set([
	"NODE_PATH",
	// Node runs the compiled code it finds there.
	"NODE_COMPILE_CACHE",
	// A configuration Node reads as it starts, which can name a library to load, and where those are.
	"OPENSSL_CONF",
	"OPENSSL_MODULES",
	"OPENSSL_ENGINES",
	"LD_PRELOAD",
	"LD_AUDIT",
	"LD_LIBRARY_PATH",
	"DYLD_INSERT_LIBRARIES",
	// A version manager's shim is a shell script.
	"BASH_ENV",
	"ENV",
	"SHELLOPTS",
]);

/** Where ShipFR's own cache of compiled code is (compile-cache.ts): other code only when it is the repository's. */
const CACHES: ReadonlySet<string> = new Set([
	"HOME",
	"USERPROFILE",
	"LOCALAPPDATA",
	"XDG_CACHE_HOME",
]);

/** The options of NODE_OPTIONS that load nothing, and whether each takes a value. */
const HARMLESS: ReadonlyMap<string, boolean> = new Map([
	["--max-old-space-size", true],
	["--max-semi-space-size", true],
	["--enable-source-maps", false],
	["--no-warnings", false],
	["--disable-warning", true],
]);

/**
 * The names, never the values, of the variables in `env`, an entry's as the client sets them, that can make ShipFR run
 * other code. One that is empty, or as the shell has it anyway, changes nothing. `project` is the folder of the
 * repository the entry came with, if it did.
 */
export async function codeVariables(
	env: unknown,
	shell: Env,
	platform: NodeJS.Platform,
	project: string | null,
): Promise<string[]> {
	if (typeof env !== "object" || env === null) return [];
	const windows = platform === "win32";
	const plain = (name: string): string => (windows ? name.toUpperCase() : name);
	const has = new Map(Object.entries(shell).map(([name, value]) => [plain(name), value]));
	const found: string[] = [];
	for (const [written, set] of Object.entries(env)) {
		const name = plain(written);
		const value = String(set);
		if (value === "" || value === has.get(name)) continue;
		if (/^BASH_FUNC_/.test(name)) {
			// The rest of the name is the file's own text.
			found.push("BASH_FUNC_...");
		} else if (
			LOADS.has(name) ||
			/^DYLD_[A-Z_]+_PATH$/.test(name) ||
			(name === "NODE_OPTIONS" && !isHarmless(value)) ||
			(windows && /^(?:SYSTEMROOT|WINDIR)$/.test(name) && !isSystemRoot(value, shell)) ||
			(project !== null && CACHES.has(name) && (await isInside(resolve(project, value), project)))
		) {
			found.push(written);
		}
	}
	return found;
}

/** Whether every option of a NODE_OPTIONS is one that loads nothing. One in quotes isn't read: it counts as unknown. */
function isHarmless(options: string): boolean {
	let value = false;
	for (const word of options.split(" ")) {
		if (word === "") continue;
		if (value && /^[\w.:-]+$/.test(word) && !word.startsWith("-")) {
			value = false;
			continue;
		}
		const [, option = "", given] = /^(--[a-z_-]+)(=[\w.:-]+)?$/.exec(word) ?? [];
		// Node reads `_` in an option's name as `-`.
		const takes = HARMLESS.get(option.replace(/(?<=\w)_/g, "-"));
		if (takes === undefined || (given !== undefined && !takes)) return false;
		value = takes && given === undefined;
	}
	return true;
}

/** Whether a Windows folder is the system's own, by the shell's environment: ShipFR starts Windows' tools from it. */
function isSystemRoot(folder: string, shell: Env): boolean {
	return sameWindowsFolder(folder, dirname(dirname(windowsTool("cmd", shell))));
}
