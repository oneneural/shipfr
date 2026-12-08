#!/usr/bin/env node
import { homedir, userInfo } from "node:os";
import process from "node:process";
import { ownVersion, startCompileCache } from "./compile-cache.ts";

// The one file that reads the process; everything else gets these values passed in.
// It turns on Node's compile cache before it imports the rest of shipfr, which the cache then covers (SHIP-148.4), so
// it imports nothing else statically: the pack fails if the entry grows past this file and compile-cache.ts.
const home = homedir();
startCompileCache({ env: process.env, platform: process.platform, home, version: ownVersion() });
const { main, createLogFunnel } = await import("./compose.ts");
// Every line ShipFR logs goes through one funnel (ADR 0033), uncaught errors too: one bounded, redacted line with the
// error's class, code, message and frames, then the process exits with 1, as Node's own handling would.
const logs = createLogFunnel((text) => process.stderr.write(text));
const crash =
	(kind: "uncaughtException" | "unhandledRejection") =>
	(error: unknown): void => {
		logs.crash(kind, error);
		process.exit(1);
	};
process.on("uncaughtException", crash("uncaughtException"));
process.on("unhandledRejection", crash("unhandledRejection"));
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
	logs,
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
