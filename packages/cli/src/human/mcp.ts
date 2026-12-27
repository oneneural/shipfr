import type { McpCheck, McpClientName, McpDoctor, McpSetup } from "@shipfr/contracts";
import { columns, type HumanContext, indent, tilde } from "./format.ts";
import { printable } from "./plain.ts";

// Human output of `mcp setup` and `mcp doctor` (ADR 0015).

const CLIENT_LABEL: Readonly<Record<McpClientName, string>> = {
	"claude-code": "Claude Code",
	codex: "Codex",
};

/** A command's words as a person types them, quoting any word a shell would split. A Windows path is left as it is: cmd
 * keeps single quotes, and PowerShell needs none. */
function shellLine(words: readonly string[]): string {
	return words
		.map((word) =>
			/^(?:[A-Za-z0-9_@%+=:,./-]+|[A-Za-z]:\\[\w.\\/-]+)$/.test(word)
				? word
				: `'${word.replaceAll("'", "'\\''")}'`,
		)
		.join(" ");
}

export function mcpSetup(setup: McpSetup, ctx: HumanContext): string {
	const { style } = ctx;
	const label = CLIENT_LABEL[setup.client];
	const path = tilde(setup.config.path, ctx.home);
	const where =
		setup.config.scope === "project"
			? "this project's file, shared through its repository"
			: `your own file, for every folder you run ${label} in`;
	if (setup.write !== null) {
		const { change, lines, kept } = setup.write;
		if (change === "unchanged") {
			return `${path} already has the MCP server ${setup.name} running ${shellLine([setup.entry.command, ...setup.entry.args])}. Nothing changed.\n${windows(setup)}${next(setup, ctx)}`;
		}
		const verb = change === "added" ? "Added" : "Replaced the command and args of";
		const moved =
			ctx.worktree !== undefined
				? `${style.dim(`Written in the registered checkout, not this worktree: commit .mcp.json for worktrees to have it.`)}\n`
				: ctx.binding !== undefined && path !== tilde(`${ctx.binding.root}/.mcp.json`, ctx.home)
					? `${style.dim(`Written in the bound checkout, not this worktree: commit .mcp.json for worktrees to have it.`)}\n`
					: "";
		return `${style.ok(verb)} the MCP server ${setup.name} in ${path}:\n${indent(lines.join("\n"))}\n${keeps(kept)}${moved}${windows(setup)}${next(setup, ctx)}`;
	}
	const now: Record<McpSetup["config"]["state"], string> = {
		absent: "no file yet",
		missing_entry: `no server named ${setup.name}`,
		same: `the same entry: ${setup.name} is set up`,
		outdated: `${setup.name} as an older ShipFR wrote it, which --write renews`,
		differs: `another server named ${setup.name}${setup.config.current === null ? "" : `, running ${shellLine([setup.config.current.command, ...setup.config.current.args])}`}`,
	};
	const readOnly = setup.entry.args.includes("--read-only");
	const lines = [
		`${style.bold(`Set up ${label}`)} to start ShipFR's ${readOnly ? "read-only " : ""}MCP server, either way:`,
		"",
		`  ${label}'s own command:`,
		`    ${shellLine(setup.client_command)}`,
		"",
		"  Or let ShipFR add it:",
		`    shipfr mcp setup ${setup.client}${readOnly ? " --read-only" : ""}${setup.name === "shipfr" ? "" : ` --name ${setup.name}`}${setup.entry.args.includes("--agent") ? ` --agent ${setup.entry.args.at(-1)}` : ""} --write${setup.config.state === "differs" ? " --replace" : ""}`,
		"",
		...(setup.local_command === null
			? []
			: [
					...own(setup, [
						"On Windows, also add your own entry here, which Claude Code starts instead; the shared",
						`file keeps ${shellLine([setup.entry.command, ...setup.entry.args])} for teammates on other systems:`,
					]).map((line) => `  ${line}`),
					"",
				]),
		`File: ${path} (${where})`,
		`Now:  ${now[setup.config.state]}`,
		"",
		"--write adds:",
		indent(setup.snippet.replace(/\n$/, "")),
	];
	return `${lines.join("\n")}\n`;
}

/** What a replaced entry held besides, by name: a value there can be a key. */
function keeps(kept: readonly string[]): string {
	return kept.length === 0 ? "" : `Kept, values not shown: ${printable(kept).join(", ")}\n`;
}

/** On Windows, what to run for the person's own entry in Claude Code, which the shared file can't be (ADR 0036). */
function windows(setup: McpSetup): string {
	if (setup.local_command === null) return "";
	const lead =
		"On Windows, Claude Code can't start that entry: add your own here, which it starts instead:";
	return `${own(setup, [lead]).join("\n")}\n`;
}

/** The commands, under `lead`; or, over an older ShipFR's entry, the two that renew it. */
function own(setup: McpSetup, lead: readonly string[]): string[] {
	const add = `    ${shellLine(setup.local_command ?? [])}`;
	if (setup.remove_command !== null) {
		return [
			"On Windows, your own entry in Claude Code is an older ShipFR's: it can start a program from the",
			"project's folder in place of ShipFR. Renew it with these two commands, here:",
			`    ${shellLine(setup.remove_command)}`,
			add,
		];
	}
	const remove = shellLine(["claude", "mcp", "remove", "--scope", "local", setup.name]);
	return [...lead, add, `If you have one there already, first run ${remove}`];
}

/** What to do after setting up: check it. */
function next(setup: McpSetup, ctx: HumanContext): string {
	const readOnly = setup.entry.args.includes("--read-only") ? " --read-only" : "";
	return `${ctx.style.dim(`Check it with \`shipfr mcp doctor${readOnly} --client ${setup.client}\`; ${CLIENT_LABEL[setup.client]} starts it the next time it opens${setup.client === "claude-code" ? " here and asks you to approve it" : ""}.`)}\n`;
}

/** One line per check, then a summary. */
export function mcpChecks(given: readonly McpCheck[], ctx: HumanContext): string {
	const checks = printable(given);
	const { style } = ctx;
	const paint = (status: McpCheck["status"]): string =>
		status === "ok"
			? style.ok(status)
			: status === "warn"
				? style.warning(status)
				: status === "fail"
					? style.error(status)
					: style.dim(status);
	// Columns are padded on the plain words, then painted, so colour doesn't shift them.
	const rows = columns(checks.map((c) => [c.status, c.name, c.message]));
	return `${rows
		.map((row, i) => {
			const status = checks[i]?.status ?? "ok";
			const hint = checks[i]?.hint;
			const line = paint(status) + row.slice(status.length);
			return status === "warn" && hint !== null && hint !== undefined
				? `${line}\n${" ".repeat(row.indexOf(checks[i]?.message ?? ""))}${style.dim(hint)}`
				: line;
		})
		.join("\n")}\n`;
}

export function mcpDoctor(doctor: McpDoctor, ctx: HumanContext): string {
	const project = doctor.project === null ? "" : ` for ${doctor.project.key ?? doctor.project.uid}`;
	const readOnly = doctor.checks.some((c) => c.name === "access" && c.status === "ok")
		? ", read-only"
		: "";
	const checks = mcpChecks(doctor.checks, ctx);
	// The client's entry starts another program than the one that answered here, or other code in it (SHIP-678).
	const client = doctor.checks.find((c) => c.name === "client")?.details ?? {};
	if (client.other_program === true || client.code_variables !== undefined) {
		const label = CLIENT_LABEL[client.client as McpClientName];
		const but =
			client.other_program === true
				? `${label} would start another program in its place`
				: `${label}'s entry can make it run other code`;
		return `${checks}${ctx.style.warning("Not ready:")} ShipFR's MCP server works here, but ${but}.\n`;
	}
	return `${checks}${ctx.style.ok("Ready:")} a client started here gets ShipFR's ${doctor.tools.count} tools${project} over MCP ${doctor.protocol_version ?? ""}${readOnly}.\n`;
}
