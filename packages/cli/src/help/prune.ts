import type { Examples } from "./examples.ts";

// `shipfr prune --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr prune --dry-run --older-than 180", "list what would go; removes nothing"],
		["shipfr prune --older-than 180", "list, ask, then remove (--yes without a terminal)"],
		["shipfr prune --evidence", "only evidence, by retention.evidence_days"],
		["shipfr settings set retention.evidence_days 365", "the age prune uses for evidence"],
	],
	script: [
		"shipfr prune --dry-run --older-than 180 --json | jq -r '.data.files[].path'",
		"the files a prune would remove",
	],
};
