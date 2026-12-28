import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { removeFolder } from "./temp.ts";

// No test may resolve the real ShipFR home, ~/ShipFR (ADR 0016, SHIP-282.3): every test runs with a temporary HOME,
// and a process a test starts gets that HOME in its environment. Two parts hold it:
// - real-home-guard.ts, a setup file of every Vitest project, runs in each worker. It wraps the `node:fs/promises`
//   calls the home is reached through (finding its real path, listing it, reading or making a folder in it, opening a
//   file in it), so that any of them on a path in the real ~/ShipFR is refused and logged with the test that made it.
//   Resolving the home always lists it, so a test that resolves the real home is caught however it got there. It also
//   refuses a node process started with an environment not from childEnv (child-env.ts): on Windows that process
//   would take its home from the runner's USERPROFILE, not the test's HOME (SHIP-364.20). And one with an empty HOME
//   and no stand-in for the account's home, which ShipFR would take from the system (SHIP-646).
// - `setup` here, a Vitest globalSetup, fails the run at its end, naming each test the log holds.

/** The variable naming the run's log of refused paths, set by `setup` and read by the workers. */
export const REAL_HOME_LOG = "SHIPFR_TEST_REAL_HOME_LOG";

/** The real home of the person running the tests, as the app would default to it. */
export const REAL_HOME = join(homedir(), "ShipFR");

/** Vitest globalSetup: makes the log, and returns the end-of-run check. */
export function setup(): () => Promise<void> {
	const folder = mkdtempSync(join(tmpdir(), "shipfr-test-home-"));
	const log = join(folder, "real-home.log");
	process.env[REAL_HOME_LOG] = log;
	return async () => {
		try {
			if (!existsSync(log)) return;
			const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
			if (lines.length === 0) return;
			const named = [
				...new Set(
					lines.map((line) => {
						const { test, call, path } = JSON.parse(line) as Record<string, string>;
						return `- ${test}: ${call} ${path}`;
					}),
				),
			];
			throw new Error(
				`Tests reached the real ShipFR home ${REAL_HOME}, or started node with an environment not from childEnv, which on Windows finds the runner's own profile, or with an empty HOME, which finds the account's; every test uses a temporary HOME (apps/shipfr test/harness.ts, test/child-env.ts):\n${named.join("\n")}`,
			);
		} finally {
			await removeFolder(folder);
		}
	};
}
