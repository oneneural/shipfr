import type { Examples } from "./examples.ts";

// `shipfr cycle --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		[
			"shipfr cycle create --starts 2026-12-01 --ends 2026-12-14",
			"optional; later ones follow the latest",
		],
		["shipfr issue edit ATL-1 --cycle current", "plan an issue into this cycle"],
		["shipfr cycle list", "upcoming, current and past, with days left"],
		["shipfr cycle move-unfinished current", "what isn't done, to the next cycle"],
	],
	script: [
		"shipfr cycle list --json | jq -r '.data.cycles[] | select(.phase == \"current\") | .days_left'",
		"days left in this cycle",
	],
};
