import type { Examples } from "./examples.ts";

// `shipfr feedback --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		[
			"shipfr feedback",
			"the bug report form, with the ShipFR and Node versions and the OS filled in",
		],
		["shipfr feedback --idea", "the feature request form"],
		["shipfr feedback --no-browser", "print the form's link instead"],
	],
	script: [
		"shipfr feedback --no-browser --json | jq -r .data.url",
		"the bug report form's link, for another browser",
	],
};
