import type { Examples } from "./examples.ts";

// `shipfr release --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr release create 0.12.0", "the next ID, release-1 in a new project"],
		["shipfr issue edit ATL-1 --release 0.12.0", "plan an issue into it"],
		["shipfr release ship 0.12.0", "freeze what shipped, when and from which commit"],
		["shipfr release changelog --output CHANGELOG.md", "every release, newest first"],
	],
	script: [
		"shipfr release list --json | jq -r '.data.releases[] | select(.released_at == null) | .version'",
		"the versions not shipped yet",
	],
};
