import type { Examples } from "./examples.ts";

// `shipfr control --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		['shipfr execution cancel ATL-1 --reason "Wrong branch"', "ask the attempt to stop"],
		["shipfr control list --pending", "what was asked and isn't answered yet"],
		["shipfr control show ATL-1-e1-c1", "one control and its answer"],
		["shipfr control ack ATL-1-e1-c1 --accept", "the runner says it will"],
	],
	script: [
		"shipfr control list --pending --json | jq -r '.data.controls[].id'",
		"the controls still waiting",
	],
};
