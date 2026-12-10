import { win32 } from "node:path";

// A test starts a process with an environment of its own (PATH, a temporary HOME, SHIPFR_HOME), never the runner's
// whole one. On Windows that is too little: without SystemRoot a process can't open a socket (WSAEPROVIDERFAILEDINIT),
// without TEMP and TMP its temporary folder is `undefined\temp`, and its home comes from USERPROFILE, not HOME, so it
// would find the real one. `childEnv` adds what Windows needs, and points the Windows home variables into the test's
// HOME, as HOME already is on macOS and Linux.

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
 * The environment for a process a test starts: `env`, and on Windows the system variables from `parent` and a home
 * (USERPROFILE, APPDATA, LOCALAPPDATA) inside `env.HOME`. A variable `env` sets wins, and one it leaves undefined is
 * left out; elsewhere `env` is all there is.
 */
export function childEnv(
	env: Readonly<Record<string, string | undefined>>,
	platform: NodeJS.Platform = process.platform,
	parent: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
	if (platform !== "win32") return defined(env);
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
	return defined({ ...system, ...profile, ...env });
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
