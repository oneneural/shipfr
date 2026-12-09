import type { Examples } from "./examples.ts";

// `shipfr open --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr open", "the board, on the project you are in (starts the service)"],
		["shipfr open --no-browser", "print the board's address instead"],
	],
	script: [
		"shipfr open --no-browser --json | jq -r .data.url",
		"the board's address, for another browser",
	],
};
