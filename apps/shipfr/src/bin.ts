#!/usr/bin/env node
import { homedir } from "node:os";
import process from "node:process";
import { main } from "./compose.ts";

// The one file that reads the process; everything else gets these values passed in.
process.exitCode = await main({
	argv: process.argv.slice(2),
	cwd: process.cwd(),
	env: process.env,
	platform: process.platform,
	home: homedir(),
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
