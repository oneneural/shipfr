// On a machine others share, SHIPFR_TEST_WORKERS caps the run's workers, as a number or a share of the cores (`8`,
// `40%`), so two checkouts' runs fit in its memory side by side (docs/releasing.md). Unset, Vitest picks. The root
// config and every file-based project (apps/site/vitest.config.ts) take the same cap: Vitest refuses projects of one
// group whose `maxWorkers` differ.

/** `{ maxWorkers }` from SHIPFR_TEST_WORKERS, or nothing when it is unset. */
export function testWorkers(): { maxWorkers?: number | string } {
	const workers = process.env["SHIPFR_TEST_WORKERS"]?.trim() ?? "";
	if (workers === "") return {};
	return { maxWorkers: /^\d+$/.test(workers) ? Number(workers) : workers };
}
