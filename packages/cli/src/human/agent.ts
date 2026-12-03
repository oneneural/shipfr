import type { AgentChange, AgentList, AgentProfile } from "@shipfr/contracts";
import { columns, count, type HumanContext, indent, labelled, shown, tilde } from "./format.ts";

// Human output of agent profiles (ADR 0014): add, list, show and remove.

/** `agent list`: one row per profile, in the order they were added. */
export function agentList({ agents, path }: AgentList, ctx: HumanContext): string {
	const { style } = ctx;
	if (agents.length === 0) {
		return `No agent profiles yet (${tilde(path, ctx.home)}). Add one with \`shipfr agent add <name> --client <client>\`.\n`;
	}
	const rows = agents.map((agent) => [agent.name, shown(agent.client, "-"), agent.added_at]);
	return `${[
		style.bold(count(agents.length, "agent profile")),
		...columns([["NAME", "CLIENT", "ADDED"], ...rows]),
	].join("\n")}\n`;
}

/** `agent show`: the profile's values and notes. */
export function agentShow(agent: AgentProfile, ctx: HumanContext): string {
	return profileLines(`Agent  ${agent.name}`, agent, ctx);
}

/** What `agent add` and `agent remove` did. */
export function agentChange({ change, agent }: AgentChange, ctx: HumanContext): string {
	if (change === "removed") {
		return `Removed the agent profile ${agent.name}. Claims keep its name as text.\n`;
	}
	return `${profileLines(`Added the agent profile ${agent.name}`, agent, ctx)}\nStart an MCP server under it with \`shipfr mcp start --agent ${agent.name}\`.\n`;
}

function profileLines(headline: string, agent: AgentProfile, ctx: HumanContext): string {
	const { style } = ctx;
	const lines = [
		style.bold(headline),
		...labelled(
			[
				["Client", shown(agent.client, "-")],
				["Added", agent.added_at],
			],
			style,
		),
	];
	if (agent.notes !== null && agent.notes.trim() !== "") lines.push("", indent(agent.notes.trim()));
	return `${lines.join("\n")}\n`;
}
