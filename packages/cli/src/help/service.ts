import type { Examples } from "./examples.ts";

// `shipfr service --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr service start", "run the local service; commands then go through it"],
		["shipfr service status", "whether it runs, where, and since when"],
		["shipfr service set --port 4567", "the port it takes from its next start"],
		["shipfr service stop"],
	],
	script: [
		"shipfr service status --json | jq -r .data.address",
		"its address, or null when it isn't running",
	],
};
