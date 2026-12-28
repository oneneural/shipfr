#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import process from "node:process";
import { homeFolder, startCompileCache } from "./compile-cache.ts";
import { ownPackage, unsupportedNodeLine } from "./node-version.ts";

// The one file that reads the process; everything else gets these values passed in.
// It says which Node ShipFR needs when this isn't one (SHIP-309, SHIP-697), then turns on Node's compile cache before it
// imports the rest of shipfr, which the cache then covers (SHIP-148.4). So it imports nothing else statically, and
// Node's modules by default import only (node-version.ts says why): the pack fails if the entry grows past this file,
// compile-cache.ts and node-version.ts, or names an import.

/** Standard error written at once: a pipe's stream would write it after the exit. */
const writeError = (text: string): number => fs.writeSync(2, text);
const own = ownPackage();
const unsupported = unsupportedNodeLine(process.versions.node, own.node);
if (unsupported !== undefined) {
	try {
		writeError(`${unsupported}\n`);
	} finally {
		process.exit(1);
	}
}
const home = homeFolder(process.env, process.platform);
startCompileCache({ env: process.env, platform: process.platform, home, version: own.version });
const { main, createLogFunnel, logModeOf, routeConsole } = await import("./compose.ts");
// Every line ShipFR logs goes through one funnel (ADR 0033), uncaught errors too: one bounded, redacted line with the
// error's class, code, message and frames, written at once, then the process exits with 1, as Node's own handling would.
const mode = logModeOf(process.argv.slice(2));
const logs = createLogFunnel((text) => process.stderr.write(text), {
	mode,
	writeSync: writeError,
});
const crash =
	(kind: "uncaughtException" | "unhandledRejection") =>
	(error: unknown): void => {
		try {
			logs.crash(kind, error);
		} finally {
			process.exit(1);
		}
	};
process.on("uncaughtException", crash("uncaughtException"));
process.on("unhandledRejection", crash("unhandledRejection"));
// In the service and MCP, stderr is a log: a library's console output and Node's warnings go through the funnel too.
if (mode !== "cli") {
	routeConsole(console, logs.line);
	process.removeAllListeners("warning");
	process.on("warning", (warning) => logs.line("warning", "", warning));
}
const user = osUser();
// Only this user's connections from this machine reach the service (ADR 0033); Windows has no UID to check.
const ownerUid = process.platform === "win32" ? undefined : process.getuid?.();
process.exitCode = await main({
	argv: process.argv.slice(2),
	cwd: process.cwd(),
	env: process.env,
	platform: process.platform,
	node: process.version,
	arch: process.arch,
	home,
	...(user === undefined ? {} : { user }),
	...(ownerUid === undefined ? {} : { ownerUid }),
	stdin: process.stdin,
	stdout: process.stdout,
	stderr: process.stderr,
	logs,
	stdio: { input: process.stdin, output: process.stdout },
	execPath: process.execPath,
	entry: process.argv[1] ?? "",
	pid: process.pid,
	// Built beside this file, and a file of its own: a thread starts from one (SHIP-707).
	stallWatch: new URL("./stall-watch.js", import.meta.url),
	onShutdownSignal: (stop) => {
		process.once("SIGTERM", stop);
		process.once("SIGINT", stop);
	},
});

/** The user's login name; none when the system can't say (a uid without a passwd entry). */
function osUser(): string | undefined {
	try {
		return os.userInfo().username;
	} catch {
		return undefined;
	}
}
