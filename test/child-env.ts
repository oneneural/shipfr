import { win32 } from "node:path";

// A test starts a process with an environment of its own (PATH, a temporary HOME, SHIPFR_HOME), never the runner's
// whole one. On Windows that is too little: without SystemRoot a process can't open a socket (WSAEPROVIDERFAILEDINIT),
// without TEMP and TMP its temporary folder is `undefined\temp`, and its home comes from USERPROFILE, not HOME, so it
// would find the real one. `childEnv` adds what Windows needs, and points the Windows home variables into the test's
// HOME, as HOME already is on macOS and Linux.

// Every process gets the run's one compile cache too (SHIP-389), made and filled once by `test/compile-cache.ts`. Each
// test's HOME is new, so with ShipFR's own cache folder there every first run of a test wrote Node's whole cache (about
// 770 files) after its exit event, and on a loaded Windows runner that took past the harness's 30 s at times. A test of
// the cache itself names NODE_COMPILE_CACHE or NODE_DISABLE_COMPILE_CACHE, even as undefined, and keeps ShipFR's own.

// childEnv marks what it gives with CHILD_ENV, an own enumerable symbol that a spread (`{ ...childEnv(…), X: "1" }`, or
// MCP's stdio transport adding its defaults) keeps and a process never sees. The setup file every worker loads
// (real-home-guard.ts) refuses a node process started with an environment that lacks it, on every system, so a hand-built
// one fails on Linux before it reaches a Windows run (SHIP-364.20).

/** The mark on an environment childEnv made: `Symbol.for`, so every copy of this module that Vitest loads shares it. */
export const CHILD_ENV: unique symbol = Symbol.for("shipfr.test.childEnv");

/** The variable naming the run's shared compile cache, set by `test/compile-cache.ts` and read here. */
export const SHARED_COMPILE_CACHE = "SHIPFR_TEST_COMPILE_CACHE";

/** What every process on Windows needs from the runner's environment, passed on as they are. */
const WINDOWS_SYSTEM = [
	"SystemRoot",
	"SystemDrive",
	"windir",
	"TEMP",
	"TMP",
	"ComSpec",
	"PATHEXT",
] as const;

/**
 * The environment for a process a test starts: `env`, the run's shared compile cache from `parent` (unless `env` names
 * Node's cache variables), and on Windows the system variables from `parent` and a home (USERPROFILE, APPDATA,
 * LOCALAPPDATA) inside `env.HOME`. A variable `env` sets wins, and one it leaves undefined is left out.
 */
export function childEnv(
	env: Readonly<Record<string, string | undefined>>,
	platform: NodeJS.Platform = process.platform,
	parent: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
	const shared = variable(parent, SHARED_COMPILE_CACHE);
	if (
		shared !== undefined &&
		shared !== "" &&
		!Object.hasOwn(env, "NODE_COMPILE_CACHE") &&
		!Object.hasOwn(env, "NODE_DISABLE_COMPILE_CACHE")
	) {
		env = { NODE_COMPILE_CACHE: shared, ...env };
	}
	if (platform !== "win32") return marked(defined(env));
	const system: Record<string, string | undefined> = {};
	for (const name of WINDOWS_SYSTEM) {
		const value = variable(parent, name);
		if (value !== undefined) system[name] = value;
	}
	const home = env.HOME;
	const profile =
		home === undefined
			? {}
			: {
					USERPROFILE: home,
					APPDATA: win32.join(home, "AppData", "Roaming"),
					LOCALAPPDATA: win32.join(home, "AppData", "Local"),
				};
	return marked(defined({ ...system, ...profile, ...env }));
}

/** Whether `env` is one childEnv made, or a copy of one. */
export function fromChildEnv(env: object): boolean {
	return Object.hasOwn(env, CHILD_ENV);
}

function marked(env: Record<string, string>): Record<string, string> {
	Object.defineProperty(env, CHILD_ENV, { value: true, enumerable: true });
	return env;
}

function defined(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
	return Object.fromEntries(
		Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
	);
}

/** A variable of `parent`, by its name in any case, as Windows reads them (`Path`, `PATH`). */
function variable(
	parent: Readonly<Record<string, string | undefined>>,
	name: string,
): string | undefined {
	const key = Object.keys(parent).find(
		(candidate) => candidate.toLowerCase() === name.toLowerCase(),
	);
	return key === undefined ? undefined : parent[key];
}

/**
 * Whether ShipFR started with `env` would ask the system for this account's home, which is the real one (SHIP-646):
 * its HOME is empty, and the stand-in, account-home-preload.ts, isn't loaded with a home of its own.
 */
function emptyHome(env: Readonly<Record<string, unknown>>): boolean {
	if (env.HOME !== "" && env.USERPROFILE !== "") return false;
	return (
		typeof env.SHIPFR_TEST_ACCOUNT_HOME !== "string" ||
		!String(env.NODE_OPTIONS).includes("/account-home-preload.ts")
	);
}

/** The child_process functions a test starts a process through, each with where its options are. */
export const STARTS = ["spawn", "spawnSync", "execFile", "execFileSync", "fork"] as const;

/**
 * Why a call of child_process's `call` with `args` breaks the rules above (what it starts, and why not), or null when it
 * keeps them: it starts node
 * (`fork` always does; the others when the program is `execPath`, or `node` by name) with an environment of its own that
 * childEnv didn't make. A process that inherits the worker's environment, or a program other than node (Git, a shell,
 * PowerShell), is left alone.
 */
export function unmarkedChild(
	call: (typeof STARTS)[number],
	args: readonly unknown[],
	execPath: string = process.execPath,
): string | null {
	const [program, second, third] = args;
	const options = Array.isArray(second) ? third : second;
	if (typeof options !== "object" || options === null) return null;
	const env = (options as { env?: unknown }).env;
	if (typeof env !== "object" || env === null) return null;
	const homeless = emptyHome(env as Readonly<Record<string, unknown>>);
	if (fromChildEnv(env) && !homeless) return null;
	const node =
		call === "fork" ||
		(typeof program === "string" &&
			(program === execPath || /^node(\.exe)?$/i.test(win32.basename(program))));
	if (!node) return null;
	if (homeless) {
		return `${String(program)} with an empty HOME and without account-home-preload.ts (apps/shipfr/test): ShipFR would use the real home of the account that runs the tests`;
	}
	return `${String(program)} with an environment not from childEnv (test/child-env.ts): on Windows it would find the runner's own profile`;
}
