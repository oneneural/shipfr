import type { Examples } from "./examples.ts";

// `shipfr search --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr search import recovery", "issues and documents with those words"],
		["shipfr search ATL-42", "an issue by its ID, or a document by its path"],
		["shipfr search login --all", "in every project"],
		["shipfr search --status todo --label web", "no words: what the filters keep"],
	],
	script: ["shipfr search login --json | jq -r '.data.hits[].title'", "the title of each match"],
};
