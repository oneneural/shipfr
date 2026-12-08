import type { Examples } from "./examples.ts";

// `shipfr mcp --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr mcp setup claude-code", "how to add ShipFR to Claude Code"],
		["shipfr mcp setup codex --write", "add it to Codex's file, keeping the rest"],
		["shipfr mcp doctor", "check everything a client needs, from this folder"],
	],
	script: [
		'shipfr mcp doctor --json | jq -e .ok > /dev/null || echo "MCP isn\'t ready"',
		"stop a setup script when a check fails",
	],
};
