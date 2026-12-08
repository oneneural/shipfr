import type { UpgradeStep } from "@shipfr/core";

/**
 * Tests only, never shipped (ADR 0032, call 8): a format step from 1 to 2 over every file an upgrade reads. It inserts
 * `upgraded_by` and sets `obsolete` to null where a file has it, and the engine moves `schema_version`, so a test sees
 * each edit of the vocabulary land with every other byte kept. An import config takes no key it doesn't know (ADR
 * 0019), so there, as a real step would, it only moves `schema_version`.
 */
export const TEST_STEP: UpgradeStep = {
	id: "test.1-to-2",
	from: 1,
	to: 2,
	applies: () => true,
	edits: (data, path) =>
		path.startsWith(".shipfr/imports/")
			? []
			: [
					{ key: "upgraded_by", value: "test.1-to-2" },
					...(Object.hasOwn(data, "obsolete") ? [{ key: "obsolete", value: null }] : []),
				],
};
