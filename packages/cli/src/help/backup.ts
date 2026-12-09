import type { Examples } from "./examples.ts";

// `shipfr backup --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr backup create", "the project and its runtime state, in the data folder's backups/"],
		["shipfr backup list", "every backup, with its project and size"],
		["shipfr backup create --output atlas.zip", "or a file you choose"],
		["shipfr backup restore atlas.zip --dry-run", "what a restore would do; writes nothing"],
		["shipfr backup restore atlas.zip --into ~/restored/atlas", "restore it into a new folder"],
	],
	script: ["shipfr backup list --json | jq -r '.data.backups[].path'", "every backup's file"],
};
