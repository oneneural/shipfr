import type { Examples } from "./examples.ts";

// `shipfr next --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr next", "the first ready issue, as issue next"],
		["shipfr next --claim", "take it and claim it in one step"],
		["shipfr next --claim --start", "and open an execution"],
	],
	script: [
		"shipfr next --claim --json | jq -r .data.issue.id",
		"claim the next issue and print its ID",
	],
};
