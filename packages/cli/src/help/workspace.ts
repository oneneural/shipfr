import type { Examples } from "./examples.ts";

// `shipfr workspace --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr workspace", "the data folder, the registry and how many projects it holds"],
		["shipfr project list", "the projects themselves"],
	],
	script: [
		"shipfr workspace --json | jq -r .data.data_folder",
		"where this machine keeps ShipFR's data",
	],
};
