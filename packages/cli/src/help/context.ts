import type { Examples } from "./examples.ts";

// `shipfr context --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr context ATL-1", "the context pack, as issue context"],
		["shipfr context ATL-1 --budget 16384", "a smaller pack; what is left out says how to read it"],
	],
	script: [
		"shipfr context ATL-1 --json | jq -r .data.markdown",
		"the pack as Markdown, for a prompt",
	],
};
