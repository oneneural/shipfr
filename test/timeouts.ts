// A test that starts a process (the binary, the service, Chrome, Git, a second Node), or waits on one (FSEvents), takes
// seconds on a busy machine or a shared CI runner, so it gets this allowance. apps/shipfr gets it for every test and
// hook (vitest.config.ts); in a package, a test or suite that starts one takes `spawns` as its options. Every other
// test keeps Vitest's defaults (5 s a test, 10 s a hook), so a slow unit test still shows.

/** Milliseconds for a test, or a hook, that starts a process. */
export const PROCESS_TIMEOUT = 60_000;

/** The options of a test or suite that starts a process: `it("…", spawns, async () => {…})`. */
export const spawns = { timeout: PROCESS_TIMEOUT } as const;
