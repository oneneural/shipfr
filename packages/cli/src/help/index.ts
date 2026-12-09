import type { Examples } from "./examples.ts";

// `shipfr index --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr index status", "how current the search index is"],
		["shipfr index rebuild", "build it again from the files"],
	],
	script: [
		"shipfr index status --json | jq -r '.data.projects[] | select(.out_of_date > 0) | .project.key'",
		"the projects whose index is behind",
	],
};
