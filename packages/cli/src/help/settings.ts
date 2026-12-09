import type { Examples } from "./examples.ts";

// `shipfr settings --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr settings show", "this machine's settings and their defaults"],
		["shipfr settings set limits.document_bytes 2MiB", "change one"],
		["shipfr settings unset limits.document_bytes", "put it back to its default"],
	],
	script: [
		"shipfr settings show --json | jq -r '.data.entries[] | select(.is_default | not) | .name'",
		"the settings changed from their defaults",
	],
};
