import type { Examples } from "./examples.ts";

// `shipfr agent --help` ends with these (ADR 0034).
export const examples: Examples = {
	happy: [
		["shipfr agent add agent-1 --client claude-code", "name a coding agent you run"],
		["shipfr agent list", "every profile on this machine"],
		["shipfr mcp setup claude-code --agent agent-1", "start its MCP server as that profile"],
	],
	script: ["shipfr agent list --json | jq -r '.data.agents[].name'", "every profile's name"],
};
