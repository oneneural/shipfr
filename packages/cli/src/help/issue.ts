import type { Examples } from "./examples.ts";

// `shipfr issue --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		[
			'shipfr issue create --title "Add email sign-in" --ac "A code arrives"',
			"file an issue with a criterion",
		],
		["shipfr issue list --status todo", "what is still to do"],
		["shipfr issue show ATL-1", "one issue: fields, body, criteria and problems"],
		["shipfr issue claim ATL-1", "take it for an hour, so no one else does"],
		["shipfr issue ac check ATL-1 AC-1", "check a criterion as it passes"],
		["shipfr issue move ATL-1 --to done", "move it through the workflow"],
	],
	script: [
		"shipfr issue list --status todo --json | jq -r '.data.issues[].id'",
		"the IDs still to do",
	],
};
