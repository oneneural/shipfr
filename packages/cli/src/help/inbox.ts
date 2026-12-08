import type { Examples } from "./examples.ts";

// `shipfr inbox --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr inbox", "requests waiting for a person, across projects"],
		["shipfr inbox --for dana", "only those asked of dana"],
		["shipfr inbox --resolved", "those already answered or withdrawn"],
	],
	script: ["shipfr inbox --json | jq '.data.items | length'", "how many wait"],
};
