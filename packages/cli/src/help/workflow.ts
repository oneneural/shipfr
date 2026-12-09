import type { Examples } from "./examples.ts";

// `shipfr workflow --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr workflow show", "the project's states, transitions and gates"],
		["shipfr workflow use software", "switch (or simple, or a file in .shipfr/workflows/)"],
		["shipfr workflow use software --map todo=ready", "moving issues in states it lacks"],
		["shipfr workflow validate delivery.md", "check a workflow file without choosing it"],
	],
	script: [
		"shipfr workflow show --json | jq -r '.data.states[].slug'",
		"the states, in workflow order",
	],
};
