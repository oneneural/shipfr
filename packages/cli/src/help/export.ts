import type { Examples } from "./examples.ts";

// `shipfr export --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr export bundle > bundle.jsonl", "the project as an import bundle other tools read"],
		["shipfr export archive", "its files in one zip with a manifest"],
		["shipfr import bundle bundle.jsonl --init --dry-run", "bring a bundle into another project"],
	],
	script: ["shipfr export archive --json | jq -r .data.output", "the zip it wrote"],
};
