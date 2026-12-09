import type { Examples } from "./examples.ts";

// `shipfr activity --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr activity", "what changed in this project, newest first"],
		["shipfr activity --all --actor agent-1", "one actor's changes, in every project"],
		["shipfr activity --kind issue.moved,issue.claimed", "only those kinds"],
	],
	script: [
		"shipfr activity --json | jq -r '.data.entries[] | \"\\(.at) \\(.actor) \\(.kind)\"'",
		"when, who and what",
	],
};
