import type { McpCheck, McpClientName, McpDoctor, McpSetup } from "@shipfr/contracts";
import { columns, type HumanContext, indent, tilde } from "./format.ts";
import { printable } from "./plain.ts";

// Human output of `mcp setup` and `mcp doctor` (ADR 0015).

const CLIENT_LABEL: Readonly<Record<McpClientName, string>> = {
	"claude-code": "Claude Code",
	codex: "Codex",
};

/** A command's words as a person types them, quoting any word a shell would split: in sh, or in Windows' cmd and
 * PowerShell, which both read double quotes (`mcp setup` lets no word in that either would read otherwise). */
function shellLine(words: readonly string[], windows: boolean): string {
	const bare = windows ? /^[\w.:\\/-][\w.:\\/=@-]*$/ : /^[\w@%+:,./-][\w@%+=:,./-]*$/;
	return words
		.map((word) => {
			if (bare.test(word)) return word;
			return windows ? `"${word}"` : `'${word.replaceAll("'", "'\\''")}'`;
		})
		.join(" ");
}

type Line = (words: readonly string[]) => string;

/** What the names that stand for several things say. */
const OTHERS: ReadonlyMap<string, string> = new Map([
	["args", "other words of its args"],
	["env", "other variables of its env"],
	["keys", "other keys of it"],
]);

/** The agent profile and the data folder: whose work it is and on which data, so not to be missed at the next start. */
const NEEDED = /^(?:--agent|(?:env|args)\.(?:SHIPFR_AGENT|SHIPFR_HOME|SHIPFR_PROJECTS_HOME))$/i;

/** What a command of `mcp setup`'s leaves out of the entry it renews, named and never shown. */
function leavesOut(names: readonly string[], indent: string, label: string): string[] {
	const said = (some: readonly string[]): string =>
		printable(some.map((name) => OTHERS.get(name) ?? name)).join(", ");
	const needed = names.filter((name) => NEEDED.test(name));
	const rest = names.filter((name) => !NEEDED.test(name));
	return [
		...(needed.length === 0
			? []
			: [
					`${indent}It leaves out, to add by hand before you start ${label} again: ${said(needed)}`,
				]),
		...(rest.length === 0
			? []
			: [`${indent}It leaves out, for you to set again if you need it: ${said(rest)}`]),
	];
}

export function mcpSetup(setup: McpSetup, ctx: HumanContext): string {
	const { style } = ctx;
	// Only on Windows is there a command for Claude Code's own scope, or a variable in ShipFR's entry (ADR 0036).
	const onWindows = setup.local_command !== null || setup.entry.env !== undefined;
	const line = (words: readonly string[]): string => shellLine(words, onWindows);
	const label = CLIENT_LABEL[setup.client];
	const path = tilde(setup.config.path, ctx.home);
	const where =
		setup.config.scope === "project"
			? "this project's file, shared through its repository"
			: `your own file, for every folder you run ${label} in`;
	if (setup.write !== null) {
		const { change, lines, kept } = setup.write;
		if (change === "unchanged") {
			return `${path} already has the MCP server ${setup.name} running ${line([setup.entry.command, ...setup.entry.args])}. Nothing changed.\n${windows(setup, line)}${next(setup, ctx)}`;
		}
		const verb = change === "added" ? "Added" : "Replaced the command and args of";
		const moved =
			ctx.worktree !== undefined
				? `${style.dim(`Written in the registered checkout, not this worktree: commit .mcp.json for worktrees to have it.`)}\n`
				: ctx.binding !== undefined && path !== tilde(`${ctx.binding.root}/.mcp.json`, ctx.home)
					? `${style.dim(`Written in the bound checkout, not this worktree: commit .mcp.json for worktrees to have it.`)}\n`
					: "";
		return `${style.ok(verb)} the MCP server ${setup.name} in ${path}:\n${indent(lines.join("\n"))}\n${keeps(kept)}${moved}${windows(setup, line)}${next(setup, ctx)}`;
	}
	const { keep } = setup;
	const now: Record<McpSetup["config"]["state"], string> = {
		absent: "no file yet",
		missing_entry: `no server named ${setup.name}`,
		same: `the same entry: ${setup.name} is set up`,
		outdated: `${setup.name} as an older ShipFR wrote it, which --write renews`,
		differs: `${keep === null ? "another server" : "an entry"} named ${setup.name}${setup.config.current === null ? "" : `, running ${line([setup.config.current.command, ...setup.config.current.args])}`}`,
	};
	const readOnly = setup.entry.args.includes("--read-only");
	const adds =
		keep === null
			? [
					`${style.bold(`Set up ${label}`)} to start ShipFR's ${readOnly ? "read-only " : ""}MCP server, either way:`,
					"",
					`  ${label}'s own command:`,
					`    ${line(setup.client_command)}`,
					"",
					"  Or let ShipFR add it:",
					`    ${line(setupCommand(setup))}`,
				]
			: [
					`${style.bold(`${label} already has an entry named ${setup.name}`)}${keep.read_only ? ", and it is read-only" : ""}. To give it ShipFR's command and keep its settings:`,
					"",
					`    ${line(keep.command)}`,
					...leavesOut(keep.leaves_out, "    ", label),
					"",
					`  Or change it in ${path} yourself. --replace without those options drops them${keep.read_only ? ": without --read-only its agent can write" : ""}.`,
				];
	const lines = [
		...adds,
		"",
		...(setup.local_command === null
			? []
			: [
					...own(setup, line, [
						"On Windows, also add your own entry here, which Claude Code starts instead; the shared",
						`file keeps ${keep === null ? line([setup.entry.command, ...setup.entry.args]) : "its entry"} for teammates on other systems:`,
					]).map((line) => `  ${line}`),
					"",
				]),
		`File: ${path} (${where})`,
		`Now:  ${now[setup.config.state]}`,
		...(keep === null ? ["", "--write adds:", indent(setup.snippet.replace(/\n$/, ""))] : []),
	];
	return `${lines.join("\n")}\n`;
}

/** `shipfr mcp setup` with the options asked, and what writes the entry. */
function setupCommand(setup: McpSetup): string[] {
	const { args } = setup.entry;
	return [
		...["shipfr", "mcp", "setup", setup.client],
		...args.slice(args.indexOf("start") + 1),
		"--write",
		...(setup.config.state === "differs" ? ["--replace"] : []),
		...(setup.name === "shipfr" ? [] : ["--name", setup.name]),
	];
}

/** What a replaced entry held besides, by name: a value there can be a key. */
function keeps(kept: readonly string[]): string {
	return kept.length === 0 ? "" : `Kept, values not shown: ${printable(kept).join(", ")}\n`;
}

/** On Windows, what to run for the person's own entry in Claude Code, which the shared file can't be (ADR 0036). */
function windows(setup: McpSetup, line: Line): string {
	if (setup.local_command === null) return "";
	const lead =
		"On Windows, Claude Code can't start that entry: add your own here, which it starts instead:";
	return `${own(setup, line, [lead]).join("\n")}\n`;
}

/** The commands, under `lead`; or, over an older ShipFR's entry, the two that renew it. */
function own(setup: McpSetup, line: Line, lead: readonly string[]): string[] {
	const add = `    ${line(setup.local_command ?? [])}`;
	if (setup.remove_command !== null) {
		return [
			"On Windows, your own entry in Claude Code is an older ShipFR's: it can start a program from the",
			"project's folder in place of ShipFR. Renew it with these two commands, here:",
			`    ${line(setup.remove_command)}`,
			add,
			...leavesOut(setup.local_leaves_out, "    ", CLIENT_LABEL[setup.client]),
		];
	}
	const remove = line(["claude", "mcp", "remove", "--scope", "local", setup.name]);
	return [
		...lead,
		add,
		...leavesOut(setup.local_leaves_out, "    ", CLIENT_LABEL[setup.client]),
		`If you have one there already, first run ${remove}`,
	];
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

/** Every check, then what a client started here gets: "ready" and "read-only" only when each of its entries is so. */
export function mcpDoctor(doctor: McpDoctor, ctx: HumanContext): string {
	const { style } = ctx;
	const project = doctor.project === null ? "" : ` for ${doctor.project.key ?? doctor.project.uid}`;
	const checks = mcpChecks(doctor.checks, ctx);
	const entries = doctor.checks.filter((c) => c.name === "client").map((c) => c.details);
	const label = CLIENT_LABEL[entries[0]?.client as McpClientName];
	// The client's entry starts another program than the one that answered here, or other code in it (SHIP-678), or
	// doesn't start (SHIP-680).
	const but = entries.some((entry) => entry.other_program === true)
		? `${label} would start another program in its place`
		: entries.some((entry) => entry.code_variables !== undefined)
			? `${label}'s entry can make it run other code`
			: entries.some((entry) => entry.unread === true)
				? `ShipFR couldn't read all that ${label} starts`
				: entries.some((entry) => entry.starts === false)
					? `${label} has an entry that doesn't start it`
					: null;
	if (but !== null) {
		return `${checks}${style.warning("Not ready:")} ShipFR's MCP server works here, but ${but}.\n`;
	}
	const access = !doctor.checks.some((c) => c.name === "access" && c.status === "ok")
		? ""
		: entries.some((entry) => entry.read_only === false)
			? ", but its agent can write"
			: ", read-only";
	return `${checks}${style.ok("Ready:")} a client started here gets ShipFR's ${doctor.tools.count} tools${project} over MCP ${doctor.protocol_version ?? ""}${access}.\n`;
}
