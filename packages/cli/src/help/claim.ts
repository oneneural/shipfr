import type { Examples } from "./examples.ts";

// `shipfr claim --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr issue claim ATL-1", "claim an issue for an hour (--for 2h for longer)"],
		["shipfr claim list", "who holds what in this project"],
		["shipfr claim list --all", "in every project, and how many agents are active"],
		["shipfr issue release ATL-1", "let it go"],
	],
	script: [
		"shipfr claim list --all --json | jq -r '.data.holders[]'",
		"every actor holding a claim",
	],
};
