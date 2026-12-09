import type { Examples } from "./examples.ts";

// `shipfr project --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr project add --init --key ATL", "start a new project in this folder"],
		["shipfr project add", "register the project in this folder (it has .shipfr/)"],
		["shipfr project list", "every project registered on this machine"],
		["shipfr project show", "the project you are in"],
		["shipfr project relocate", "after moving or renaming its folder"],
	],
	script: [
		"shipfr project list --json | jq -r '.data.projects[].key'",
		"every registered project's key",
	],
};
