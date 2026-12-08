#!/usr/bin/env node
import { homedir, userInfo } from "node:os";
import process from "node:process";
import { ownVersion, startCompileCache } from "./compile-cache.ts";

// The one file that reads the process; everything else gets these values passed in.
// It turns on Node's compile cache before it imports the rest of shipfr, which the cache then covers (SHIP-148.4), so
// it imports nothing else statically: the pack fails if the entry grows past this file and compile-cache.ts.
const home = homedir();
startCompileCache({ env: process.env, platform: process.platform, home, version: ownVersion() });
const { main } = await import("./compose.ts");
const user = osUser();
// Only this user's connections from this machine reach the service (ADR 0033); Windows has no UID to check.
const ownerUid = process.platform === "win32" ? undefined : process.getuid?.();
process.exitCode = await main({
	argv: process.argv.slice(2),
	cwd: process.cwd(),
	env: process.env,
	platform: process.platform,
	home,
	...(user === undefined ? {} : { user }),
	...(ownerUid === undefined ? {} : { ownerUid }),
	stdin: process.stdin,
	stdout: process.stdout,
	stderr: process.stderr,
	stdio: { input: process.stdin, output: process.stdout },
	execPath: process.execPath,
	entry: process.argv[1] ?? "",
	pid: process.pid,
	onShutdownSignal: (stop) => {
		process.once("SIGTERM", stop);
		process.once("SIGINT", stop);
	},
});

/** The user's login name; none when the system can't say (a uid without a passwd entry). */
function osUser(): string | undefined {
	try {
		return userInfo().username;
	} catch {
		return undefined;
	}
}
