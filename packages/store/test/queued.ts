// Writers that queue on one lock file on purpose prove that no write is lost, not how long a lock waits. The lock
// isn't first come, first served (each waiter polls), and on a loaded machine one write can hold it past the 2 s
// default, or the last of several writers wait past the 20 s it allows in all, and fail with store.locked (SHIP-313,
// SHIP-364.16). So those writers wait longer, and their test gets an allowance above that wait. Tests of the wait
// itself keep their own short timeouts.

/** Lock options for writers that queue on purpose: wait up to 20 s for the others. */
export const QUEUED_LOCK = { timeoutMs: 20_000 } as const;

/** The options of a test whose writers queue on purpose: `it("…", queues, async () => {…})`. */
export const queues = { timeout: 30_000 } as const;
