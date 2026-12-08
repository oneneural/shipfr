import type { Examples } from "./examples.ts";

// `shipfr import --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr import csv issues.csv --init", "write .shipfr/imports/csv.md from the file's columns"],
		["shipfr import csv issues.csv --dry-run", "every file it would write; writes nothing"],
		[
			"shipfr import csv issues.csv --apply --source-revision sha256:… --config-revision sha256:…",
			"import it, once, all or nothing",
		],
		["shipfr import csv issues.csv --verify", "check that nothing was lost"],
		["shipfr import backlog-md backlog --dry-run", "the same steps for a Backlog.md folder"],
	],
	script: [
		"shipfr import csv issues.csv --dry-run --json | jq -r .data.source.revision",
		"the revision --apply needs",
	],
};
