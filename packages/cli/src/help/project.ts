import type { Examples } from "./examples.ts";

// `shipfr project --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr project add --init --key ATL", "start a new project in this folder"],
		["shipfr project add", "register the project in this folder (it has .shipfr/)"],
		["shipfr project add --attach", "in a copy of a registered project: another checkout of it"],
		['shipfr project add --fork --name "Atlas fork"', "in a copy: a new project from here on"],
		["shipfr project detach ../atlas-copy", "stop using an attached checkout"],
		["shipfr project relocate", "after moving or renaming its folder"],
	],
	script: [
		"shipfr project list --json | jq -r '.data.projects[].key'",
		"every registered project's key",
	],
};
