import { ARRIVAL_MS } from "./file-events.ts";

// A test that starts a process (the binary, the service, Chrome, Git, a second Node) takes seconds on a busy machine
// or a shared CI runner, so it gets this allowance. apps/shipfr gets it for every test and hook (vitest.config.ts); in a
// package, a test or suite that starts one takes `spawns` as its options. Every other test keeps Vitest's defaults
// (5 s a test, 10 s a hook; 20 s a test on Windows, below), so a slow unit test still shows.

/** Milliseconds for a test, or a hook, that starts a process. */
export const PROCESS_TIMEOUT = 60_000;

/**
 * The settings of a project whose every test starts a process: apps/shipfr's two and the site's. `expect.poll` there
 * waits for a write or a page as long as any arrival check, not Vitest's 1 s, which a busy machine outlasts (SHIP-752).
 */
export const processProject = {
	testTimeout: PROCESS_TIMEOUT,
	hookTimeout: PROCESS_TIMEOUT,
	expect: { poll: { timeout: ARRIVAL_MS } },
} as const;

/** `expect.poll`'s limit in the other projects: under their 5 s a test, so a failure still says what was awaited. */
export const POLL_MS = 4_000;

/** The options of a test or suite that starts a process: `it("…", spawns, async () => {…})`. */
export const spawns = { timeout: PROCESS_TIMEOUT } as const;

/**
 * Every test's default on Windows, where a runner's file work can be many times slower than elsewhere (SHIP-389): a
 * store test that opens a new SQLite file and reads it back took 441 ms in one platform-suite run and 5,383 ms in
 * another (run 48941733977, where the whole store project ran three times slower), with nothing racing. A test that
 * starts a process keeps `PROCESS_TIMEOUT`, and a race still gets a real fix, not this.
 */
export const WINDOWS_TEST_TIMEOUT = 20_000;
