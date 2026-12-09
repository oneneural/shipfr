import type { Examples } from "./examples.ts";

// `shipfr home --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr home", "the home: its path, Git state and projects"],
		["shipfr project create ATL --name Atlas", "make a project in the home and register it"],
		["shipfr home set ~/Work/ShipFR", "make new projects there from now on"],
	],
	script: ["shipfr home --json | jq -r .data.path", "the home's folder"],
};
