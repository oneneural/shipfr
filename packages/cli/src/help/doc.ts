import type { Examples } from "./examples.ts";

// `shipfr doc --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr doc mount docs", "mount the docs folder where it is"],
		["shipfr doc list", "the project's documents, by path"],
		["shipfr doc show docs/guide.md", "one document: title, linked issues and body"],
		[
			'shipfr doc create decisions --series decision --title "Use SQLite"',
			"the next decision-<n>, proposed",
		],
		[
			"shipfr doc append docs/guide.md --heading Notes --body-file -",
			"add text at the end of a section",
		],
	],
	script: ["shipfr doc list --json | jq -r '.data.documents[].path'", "every document's path"],
};
