import type { Examples } from "./examples.ts";

// `shipfr diagnostics --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr diagnostics", "one JSON file about this machine's ShipFR; nothing is sent"],
		["shipfr diagnostics --output shipfr-diagnostics.json", "choose where it goes"],
	],
	script: ["shipfr diagnostics --json | jq -r .data.path", "the file to read before you share it"],
};
