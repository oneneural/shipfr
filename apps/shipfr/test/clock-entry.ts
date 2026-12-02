#!/usr/bin/env node
// Tests only, never shipped: `shipfr` as `src/bin.ts` runs it, with the real adapters, except that its clock runs
// ahead of the system clock by the number of milliseconds in the file SHIPFR_TEST_CLOCK_FILE names, read at every
// reading of the clock. The CLI, the service and MCP servers started from it all run this file, so a test moves one
// clock for every process by writing that file (SHIP-12.6: leases that end without waiting for them).
// Without the variable it is `shipfr`.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import process from "node:process";
import type { Clock } from "@shipfr/core";
import { main } from "../src/compose.ts";

const file = process.env.SHIPFR_TEST_CLOCK_FILE ?? "";
const offset = (): number => {
	try {
		return Number(readFileSync(file, "utf8").trim()) || 0;
	} catch {
		return 0;
	}
};
const clock: Clock = { now: () => new Date(Date.now() + offset()) };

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
	...(file === "" ? {} : { clock }),
});
