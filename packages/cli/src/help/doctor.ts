import type { Examples } from "./examples.ts";

// `shipfr doctor --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr doctor", "this project, or every project outside one; changes nothing"],
		["shipfr doctor --all --links", "every project, and every record link"],
		["shipfr mcp doctor", "then test a live MCP connection, which doctor never starts"],
	],
	script: [
		"shipfr doctor --json | jq -r '(.data // .error.details.report).checks[] | select(.status == \"fail\") | .fix'",
		"the fix for each problem",
	],
};
