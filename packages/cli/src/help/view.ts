import type { Examples } from "./examples.ts";

// `shipfr view --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		[
			'shipfr view save --name "Open bugs" --type bug --status todo',
			"a saved query, view-1 in a new project",
		],
		["shipfr issue list --view view-1", "run it; more flags narrow it"],
		["shipfr view edit view-1 --status todo,review", "a filter given replaces it; the rest stay"],
		["shipfr view list", "every saved view"],
	],
	script: [
		"shipfr view list --json | jq -r '.data.views[] | \"\\(.id) \\(.name)\"'",
		"each view's ID and name",
	],
};
