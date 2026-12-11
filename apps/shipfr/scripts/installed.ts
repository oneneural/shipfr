// Where npm puts a global install, and how to run it, on each system: what smoke.ts, first-run.ts and journey.ts share.
// npm writes `<prefix>/bin/shipfr` and `<prefix>/lib/node_modules` on macOS and Linux, and `<prefix>\shipfr.cmd` (with
// `shipfr.ps1` and a `shipfr` for Git Bash) and `<prefix>\node_modules` on Windows. A `.cmd` runs only in a shell: Node
// refuses to start one without (CVE-2024-27980), cmd.exe parses its arguments again, and killing that cmd.exe leaves
// the node it started running. So on Windows the scripts run the node.exe and the JS file the shim itself names, and
// smoke.ts checks the shim a person types on its own.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";

/** The installed command and the folder holding the installed packages, for npm's global `prefix`. */
export function installedLayout(prefix: string): { bin: string; modules: string } {
	return process.platform === "win32"
		? { bin: join(prefix, "shipfr.cmd"), modules: join(prefix, "node_modules") }
		: { bin: join(prefix, "bin", "shipfr"), modules: join(prefix, "lib", "node_modules") };
}

/**
 * The program and leading arguments that run the installed `bin`: the file itself, or for npm's `.cmd` shim the Node
 * running this script and the JS file the shim starts (its `"%dp0%\<file>" %*` line).
 */
export function runnable(bin: string): { file: string; args: readonly string[] } {
	if (!bin.toLowerCase().endsWith(".cmd")) return { file: bin, args: [] };
	const shim = readFileSync(bin, "utf8");
	const target = /"%dp0%\\([^"]+\.[cm]?js)"\s+%\*/i.exec(shim)?.[1];
	if (target === undefined)
		throw new Error(`${bin} names no JS file to run (an npm shim has "%dp0%\\…js" %*)`);
	return { file: process.execPath, args: [join(dirname(bin), target)] };
}

/** npm, run by the Node running this script: on Windows its npm-cli.js (npm.cmd needs a shell), elsewhere `npm`. */
export function npmCommand(): { file: string; args: readonly string[] } {
	if (process.platform !== "win32") return { file: "npm", args: [] };
	const cli = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
	if (!existsSync(cli)) throw new Error(`no npm beside ${process.execPath} (looked for ${cli})`);
	return { file: process.execPath, args: [cli] };
}

/** The machine's variables a program on Windows can't run without (Winsock needs SystemRoot), and where it finds things. */
const WINDOWS_KEEP = [
	"SystemRoot",
	"windir",
	"SystemDrive",
	"ComSpec",
	"PATHEXT",
	"OS",
	"PROCESSOR_ARCHITECTURE",
	"NUMBER_OF_PROCESSORS",
	"ProgramData",
	"ProgramFiles",
	"ProgramFiles(x86)",
	"ProgramW6432",
	"CommonProgramFiles",
	"CommonProgramFiles(x86)",
	"CommonProgramW6432",
];

/**
 * On Windows, the variables to add to a run's minimal environment: the machine's own (above), the temporary home as
 * USERPROFILE (what `os.homedir()` reads there) and a temporary folder of the run's own as TEMP and TMP. None elsewhere.
 */
export function windowsEnv(root: string, home: string): Record<string, string> {
	if (process.platform !== "win32") return {};
	const temp = join(root, "temp");
	mkdirSync(temp, { recursive: true });
	const env: Record<string, string> = { USERPROFILE: home, TEMP: temp, TMP: temp };
	for (const name of WINDOWS_KEEP) {
		const value = process.env[name];
		if (value !== undefined && value !== "") env[name] = value;
	}
	return env;
}

/** Windows' System32 folder, where its own tools (netstat, tasklist, icacls, whoami) are. */
export function system32(): string {
	return join(process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows", "System32");
}
