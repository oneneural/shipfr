import type { Examples } from "./examples.ts";

// `shipfr milestone --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		[
			'shipfr milestone create --title "Email sign-in" --due 2026-12-20',
			"the next ID, m-1 in a new project",
		],
		["shipfr issue edit ATL-1 --milestone m-1", "file an issue under it"],
		["shipfr milestone list", "each milestone's status and done out of total"],
		["shipfr milestone rank m-2 --before m-1", "put it in the order you'll work them"],
		["shipfr milestone show m-1", "one milestone and its issues by state"],
		["shipfr milestone edit m-1 --status done", "close it; done is your call"],
	],
	script: [
		"shipfr milestone list --json | jq -r '.data.milestones[] | select(.status == \"open\") | .id'",
		"the open milestones",
	],
};
