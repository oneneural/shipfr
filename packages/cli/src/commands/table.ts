import {
	ACTIVITY_KINDS,
	BLOCKED_TYPES,
	BULK_FIELDS,
	COMMAND_NAMES,
	CONTROL_STATES,
	type CommandName,
	EPIC_STATUSES,
	EXECUTION_ISOLATIONS,
	ISSUE_QUERY_FIELDS,
	ISSUE_SORT_KEYS,
	MCP_CLIENTS,
	MILESTONE_STATUSES,
	PRIORITIES,
	PULL_REQUEST_STATES,
	SEARCH_KINDS,
	SETTING_NAMES,
	VIEW_LAYOUTS,
	WORKFLOW_PRESETS,
} from "@shipfr/contracts";
import { type Command, Help } from "commander";
import { DOC_CLEARABLE } from "./doc.ts";
import { CLEARABLE } from "./issue-input.ts";

// The command table (ADR 0034): every command the CLI has, read once from Commander's tree after registration. Help,
// usage errors and `commandOf` read it, and completion and the next-step hints build on it, so the grammar is written
// down once: in the `register*` functions that make the commands.

/** Where a top-level command is listed in `shipfr --help`. */
export type CommandGroup =
	| "projects"
	| "issues"
	| "planning"
	| "docs"
	| "agents"
	| "import-export"
	| "machine"
	| "shortcuts";

/** Each group's heading in `shipfr --help`, in the order help lists them. */
const GROUP_HEADINGS: Readonly<Record<CommandGroup, string>> = {
	projects: "Projects:",
	issues: "Issues:",
	planning: "Planning:",
	docs: "Docs:",
	agents: "Agents and runs:",
	"import-export": "Import and export:",
	machine: "This machine:",
	shortcuts: "Shortcuts:",
};

/**
 * The group of every top-level word. A command added at the top level needs a line here: the table test fails for one
 * without, so `shipfr --help` never lists a command outside its groups.
 */
export const GROUPS: Readonly<Record<string, CommandGroup>> = {
	project: "projects",
	home: "projects",
	workspace: "projects",
	open: "projects",
	issue: "issues",
	search: "issues",
	request: "issues",
	inbox: "issues",
	milestone: "planning",
	epic: "planning",
	cycle: "planning",
	release: "planning",
	view: "planning",
	workflow: "planning",
	doc: "docs",
	agent: "agents",
	claim: "agents",
	execution: "agents",
	control: "agents",
	mcp: "agents",
	import: "import-export",
	export: "import-export",
	backup: "import-export",
	service: "machine",
	settings: "machine",
	prune: "machine",
	completion: "machine",
	index: "machine",
	activity: "machine",
	diagnostics: "machine",
	doctor: "machine",
	feedback: "machine",
	next: "shortcuts",
	context: "shortcuts",
};

/** A top-level command's group, This machine for one the table doesn't name. */
function groupOf(command: Command): CommandGroup {
	const name = command.name();
	return (Object.hasOwn(GROUPS, name) ? GROUPS[name] : undefined) ?? "machine";
}

/** The command each shortcut runs as well, named in its line of `shipfr --help`. */
const SHORTCUTS: Readonly<Record<string, string>> = {
	next: "issue next",
	context: "issue context",
};

/**
 * A command whose `CommandName` isn't its path joined with dots. Null: the command has no envelope of its own (`mcp
 * start` speaks MCP on stdout).
 */
const NAMES: Readonly<Record<string, CommandName | null>> = {
	home: "home.show",
	next: "issue.next",
	context: "issue.context",
	"settings unset": "settings.set",
	"mcp start": null,
};

/** A command that reports a second name, chosen by its arguments: `issue evidence` lists without `--ac`. */
export const ALSO_NAMED: Readonly<Record<string, CommandName>> = {
	"issue evidence": "issue.evidence-list",
};

/**
 * The fixed values of the flags and arguments that check their values themselves (in the action, or in core), by the
 * command's path and the flag, or the argument as `<name>`. Commander's `.choices()` would check them first, with its
 * own error, so they are written here for completion (ADR 0034) instead. A value from the project (a workflow's
 * state, a key, a ref) is never fixed. The table test fails for a key that names no flag or argument.
 */
export const VALUES: Readonly<Record<string, readonly string[]>> = (() => {
	const values: Record<string, readonly string[]> = {};
	const add = (paths: readonly string[], flag: string, list: readonly string[]): void => {
		for (const path of paths) values[`${path} ${flag}`] = list;
	};
	const placing = ["issue claim", "issue next", "next", "execution start"];
	add([...placing, "execution progress", "execution handoff"], "--isolation", EXECUTION_ISOLATIONS);
	add(["issue list", "view save", "view edit"], "--priority", [...PRIORITIES, "none"]);
	add(["issue create", "issue edit", "issue bulk"], "--priority", PRIORITIES);
	add(["issue list", "view save", "view edit"], "--sort", ISSUE_SORT_KEYS);
	add(["issue list", "view save", "view edit"], "--direction", ["asc", "desc"]);
	add(["view save", "view edit"], "--layout", VIEW_LAYOUTS);
	add(["view edit"], "--drop", [...ISSUE_QUERY_FIELDS, "all"]);
	add(["issue edit"], "--clear", CLEARABLE);
	add(
		["issue bulk"],
		"--clear",
		CLEARABLE.filter((field) => (BULK_FIELDS as readonly string[]).includes(field)),
	);
	add(["doc update"], "--clear", DOC_CLEARABLE);
	add(["issue block"], "--type", BLOCKED_TYPES);
	add(["issue link"], "--state", PULL_REQUEST_STATES);
	add(["issue context", "context"], "--format", ["markdown", "json"]);
	add(["request list"], "--state", ["pending", "answered", "withdrawn", "all"]);
	add(["control list"], "--state", [...CONTROL_STATES, "all"]);
	add(["search"], "--kind", SEARCH_KINDS);
	add(["activity"], "--kind", ACTIVITY_KINDS);
	add(["milestone create", "milestone edit"], "--status", MILESTONE_STATUSES);
	add(["epic create", "epic edit"], "--status", EPIC_STATUSES);
	add(["mcp doctor"], "--client", MCP_CLIENTS);
	add(["mcp setup"], "<client>", MCP_CLIENTS);
	add(["settings set", "settings unset"], "<name>", SETTING_NAMES);
	add(["workflow use", "workflow validate"], "<workflow>", Object.keys(WORKFLOW_PRESETS));
	return values;
})();

interface CommandArgument {
	readonly name: string;
	readonly required: boolean;
	readonly variadic: boolean;
	/** Its fixed values, when it has them. */
	readonly choices: readonly string[] | null;
}

interface CommandOption {
	/** As written: `--status <state>`, `-V, --version`. */
	readonly flags: string;
	readonly description: string;
	readonly long: string | null;
	readonly short: string | null;
	/** Whether it takes a value: `<value>` always, `[value]` when the next word isn't a flag. */
	readonly value: "required" | "optional" | null;
	/** Its fixed values, when it has them (`--direction asc|desc`): Commander's choices, or `VALUES`. */
	readonly choices: readonly string[] | null;
}

export interface CommandEntry {
	/** The words after `shipfr`: `["issue", "dep", "add"]`. */
	readonly path: readonly string[];
	/** What its envelope names it; null for a noun that only holds verbs (`issue`, `issue dep`) and for `mcp start`. */
	readonly name: CommandName | null;
	readonly group: CommandGroup;
	readonly description: string;
	/** Other words that run it (`doc edit` for `doc update`); never listed in help. */
	readonly aliases: readonly string[];
	readonly arguments: readonly CommandArgument[];
	/** Its own options; the program's (`--json`, `--project`) are the table's `globals`. */
	readonly options: readonly CommandOption[];
	/** Left out of help and completion, but still run: `mcp start`, which MCP clients run. */
	readonly hidden: boolean;
	/** Whether `shipfr <path>` runs something, rather than being a noun that needs a verb. */
	readonly runs: boolean;
}

export interface CommandTable {
	/** Every command below the program, parents before their children, in help's order. */
	readonly entries: readonly CommandEntry[];
	/** The program's own options, taken by every command. */
	readonly globals: readonly CommandOption[];
	/** The entry for a path, by its words or aliases; undefined for none. */
	find(path: readonly string[]): CommandEntry | undefined;
	/** The entry for a Commander command of this program. */
	entryOf(command: Command): CommandEntry | undefined;
	/** How far the arguments reach into the table: the deepest command they name, or null for the program itself. */
	reached(argv: readonly string[]): CommandEntry | null;
}

const KNOWN_NAMES: ReadonlySet<string> = new Set(COMMAND_NAMES);

/**
 * Reads the program's commands into the table, and arranges `shipfr --help`: top-level commands sorted into their
 * groups, under the group headings. Run once, after every command is registered.
 */
export function commandTable(program: Command): CommandTable {
	groupForHelp(program);
	const help = new Help();
	const entries: CommandEntry[] = [];
	const byCommand = new Map<Command, CommandEntry>();
	const visit = (parent: Command, prefix: readonly string[], group: CommandGroup | null): void => {
		const visible = new Set(help.visibleCommands(parent));
		for (const command of parent.commands) {
			const path = [...prefix, command.name()];
			const own = group ?? groupOf(command);
			const key = path.join(" ");
			const runs = hasAction(command);
			const entry: CommandEntry = {
				path,
				name: runs ? nameOf(key) : null,
				group: own,
				description: command.description(),
				aliases: command.aliases(),
				arguments: command.registeredArguments.map((argument) => ({
					name: argument.name(),
					required: argument.required,
					variadic: argument.variadic,
					choices: argument.argChoices ?? VALUES[`${key} <${argument.name()}>`] ?? null,
				})),
				options: command.options
					.filter((option) => !option.hidden)
					.map((option) => optionOf(option, key)),
				hidden: !visible.has(command),
				runs,
			};
			entries.push(entry);
			byCommand.set(command, entry);
			visit(command, path, own);
		}
	};
	visit(program, [], null);
	const globals = program.options.map((option) => optionOf(option, ""));

	const find = (path: readonly string[]): CommandEntry | undefined => {
		let at: CommandEntry | undefined;
		let level: readonly CommandEntry[] = entries.filter((entry) => entry.path.length === 1);
		for (const word of path) {
			at = level.find((entry) => entry.path.at(-1) === word || entry.aliases.includes(word));
			if (at === undefined) return undefined;
			const depth = at.path.length + 1;
			const parent = at.path.join(" ");
			level = entries.filter(
				(entry) => entry.path.length === depth && entry.path.slice(0, -1).join(" ") === parent,
			);
		}
		return at;
	};

	return {
		entries,
		globals,
		find,
		entryOf: (command) => byCommand.get(command),
		reached(argv) {
			const end = argv.indexOf("--");
			const args = end === -1 ? argv : argv.slice(0, end);
			let at: CommandEntry | null = null;
			let options = globals;
			for (let i = 0; i < args.length; i += 1) {
				const arg = args[i] ?? "";
				if (arg.startsWith("-")) {
					// A flag, and its value when it takes one and the value isn't written with `=`.
					if (arg.includes("=")) continue;
					const option = options.find(
						(candidate) => candidate.long === arg || candidate.short === arg,
					);
					if (option?.value === "required") i += 1;
					else if (option?.value === "optional" && !(args[i + 1] ?? "-").startsWith("-")) i += 1;
					continue;
				}
				const next = find([...(at?.path ?? []), arg]);
				// The first word that isn't a command is an argument (or an unknown command): the command is reached.
				if (next === undefined) break;
				at = next;
				options = [...next.options, ...options];
			}
			return at;
		},
	};
}

/** The `CommandName` of a command that runs, from its path: `issue dep add` is `issue.dep.add`. */
function nameOf(key: string): CommandName | null {
	if (Object.hasOwn(NAMES, key)) return NAMES[key] ?? null;
	const name = key.replaceAll(" ", ".");
	return KNOWN_NAMES.has(name) ? (name as CommandName) : null;
}

/** The `CommandName` the arguments are for: the command they reach, else `shipfr`. */
export function commandOf(table: CommandTable, argv: readonly string[]): CommandName {
	const entry = table.reached(argv);
	if (entry === null || entry.name === null) return "shipfr";
	const path = entry.path.join(" ");
	const also = Object.hasOwn(ALSO_NAMED, path) ? ALSO_NAMED[path] : undefined;
	// `issue evidence` records evidence with --ac and lists it without.
	if (also !== undefined && !argv.some((word) => word === "--ac" || word.startsWith("--ac="))) {
		return also;
	}
	return entry.name;
}

/** The help a usage error points to: the deepest command the arguments reach. */
export function helpHint(table: CommandTable, argv: readonly string[]): string {
	const entry = table.reached(argv);
	return entry === null ? "Run `shipfr --help`." : `Run \`shipfr ${entry.path.join(" ")} --help\`.`;
}

function optionOf(
	option: {
		readonly flags: string;
		readonly description: string;
		readonly long?: string | undefined;
		readonly short?: string | undefined;
		readonly required: boolean;
		readonly optional: boolean;
		readonly argChoices?: string[] | undefined;
	},
	path: string,
): CommandOption {
	return {
		flags: option.flags,
		description: option.description,
		long: option.long ?? null,
		short: option.short ?? null,
		value: option.required ? "required" : option.optional ? "optional" : null,
		choices: option.argChoices ?? VALUES[`${path} ${option.long ?? option.short}`] ?? null,
	};
}

/**
 * Sorts the top-level commands into help's group order and gives each its group's heading. Commander lists groups in
 * the order their first command appears, so sorting the program's list is all the ordering it needs; it finds
 * commands by name, never by position.
 */
function groupForHelp(program: Command): void {
	// `help [command]` is listed under This machine, so the shortcuts stay the last group; it still runs as before.
	program
		.commandsGroup(GROUP_HEADINGS.machine)
		.helpCommand("help [command]", "display help for command");
	const order = Object.keys(GROUP_HEADINGS);
	const rank = (command: Command): number => order.indexOf(groupOf(command));
	(program.commands as Command[]).sort((a, b) => rank(a) - rank(b));
	for (const command of program.commands) {
		command.helpGroup(GROUP_HEADINGS[groupOf(command)]);
		const name = command.name();
		const of = Object.hasOwn(SHORTCUTS, name) ? SHORTCUTS[name] : undefined;
		if (of !== undefined) command.description(`as \`shipfr ${of}\`: ${command.description()}`);
	}
}

/**
 * Whether `shipfr <path>` runs something: the command has an action, as `home` has beside `home set`, rather than
 * being a noun that only holds verbs. Commander keeps the action in a field it doesn't type, read here only.
 */
function hasAction(command: Command): boolean {
	return (command as unknown as { readonly _actionHandler: unknown })._actionHandler != null;
}
