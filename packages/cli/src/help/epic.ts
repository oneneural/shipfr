import type { Examples } from "./examples.ts";

// `shipfr epic --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		['shipfr epic create --title "Sign in"', "the next ID, epic-1 in a new project"],
		["shipfr issue edit ATL-1 --epic epic-1", "put an issue in it"],
		["shipfr epic list", "each epic's status and progress"],
		["shipfr epic show epic-1", "one epic and its issues"],
	],
	script: [
		"shipfr epic list --json | jq -r '.data.epics[] | \"\\(.id) \\(.title)\"'",
		"each epic's ID and title",
	],
};
