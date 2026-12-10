import type { CompletionShell } from "@shipfr/contracts";
import type { CommandEntry, CommandTable } from "./commands/table.ts";
import { BASH_ENGINE, FISH_ENGINE, POWERSHELL_ENGINE, ZSH_ENGINE } from "./completion-engines.ts";

// Shell completion (ADR 0034, call 2): a static script for bash, zsh, fish or PowerShell (ADR 0036), generated from
// the command table. The script holds every command, flag and fixed value it completes, so nothing runs ShipFR at
// Tab: no process, no registry, no network. Each shell gets the same lookups, written as `case` (fish's `switch`,
// PowerShell's dictionaries) over the table, and a short function that walks the words typed so far through them.

/** What a flag's value or an argument completes to. */
type Value =
	| {
			readonly kind: "choices";
			readonly choices: readonly string[];
			/** Whether it takes several, separated with commas: each after a comma completes too. */
			readonly list: boolean;
	  }
	| { readonly kind: "file" | "folder" | "none" };

interface Flag {
	/** Its long name, else its short one: what the list of flags offers. */
	readonly name: string;
	/** Every name the walk knows it by. */
	readonly names: readonly string[];
	readonly description: string;
	readonly takes: "required" | "optional" | null;
	readonly value: Value;
}

/** What a script completes. */
interface Completion {
	/** The program, then every visible command. */
	readonly nodes: readonly Node[];
	/** The flags every command takes: the program's (`--json`, `--project`) and `--help`. */
	readonly common: readonly Flag[];
}

interface Node {
	/** The command's words joined with spaces; "" for `shipfr` itself. */
	readonly key: string;
	/** The visible commands under it, with what each does. */
	readonly words: readonly (readonly [word: string, description: string])[];
	/** Every word that walks to a command under it, aliases included: word to the command's key. */
	readonly children: readonly (readonly [word: string, key: string])[];
	/** Its own flags and its parents'; the ones every command takes are `common`. */
	readonly flags: readonly Flag[];
	readonly args: readonly Value[];
	/** Whether its last argument takes several words. */
	readonly variadic: boolean;
}

/** A placeholder naming a file or a folder; any other placeholder (a ref, a key, a state, text) completes nothing. */
const FILE_PLACEHOLDERS: ReadonlySet<string> = new Set(["path", "file", "bundle", "path|url"]);
const FOLDER_PLACEHOLDERS: ReadonlySet<string> = new Set(["folder"]);

/** The flags every command takes that Commander adds itself. */
const HELP: Flag = {
	name: "--help",
	names: ["-h", "--help"],
	description: "display help for command",
	takes: null,
	value: { kind: "none" },
};

/** The script that completes `shipfr` in a shell, from the table, naming the ShipFR version it came from. */
export function completionScript(
	table: CommandTable,
	shell: CompletionShell,
	version: string,
): string {
	const completion = completionOf(table);
	switch (shell) {
		case "bash":
			return bashScript(completion, version);
		case "zsh":
			return zshScript(completion, version);
		case "fish":
			return fishScript(completion, version);
		case "powershell":
			return powershellScript(completion, version);
	}
}

/** The commands completion offers, each with what it completes: every visible command and the program. */
function completionOf(table: CommandTable): Completion {
	const visible = table.entries.filter((entry) => !entry.hidden);
	const globals = table.globals.map(flagOf);
	const under = (path: readonly string[]): CommandEntry[] =>
		visible.filter(
			(entry) =>
				entry.path.length === path.length + 1 &&
				entry.path.slice(0, -1).join(" ") === path.join(" "),
		);
	const node = (path: readonly string[], own: readonly Flag[]): Node => {
		const entry = path.length === 0 ? undefined : table.find(path);
		const children = under(path);
		const args = entry?.arguments ?? [];
		return {
			key: path.join(" "),
			words: children.map((child) => [child.path.at(-1) ?? "", short(child.description)] as const),
			children: children.flatMap((child) =>
				[child.path.at(-1) ?? "", ...child.aliases].map(
					(word) => [word, child.path.join(" ")] as const,
				),
			),
			flags: unique(own),
			args: args.map((argument) => valueFor(argument.choices, argument.name)),
			variadic: args.at(-1)?.variadic === true,
		};
	};
	// `--version` belongs to the program alone; its other flags (`--json`, `--project`) go with every command.
	const version = (flag: Flag): boolean => flag.names.includes("--version");
	const common = unique([...globals.filter((flag) => !version(flag)), HELP]);
	const taken = new Set(common.flatMap((flag) => flag.names));
	const nodes = [node([], globals.filter(version))];
	for (const entry of visible) {
		// A command takes its own flags, then its parents', as Commander reads them.
		const own: Flag[] = [];
		for (let depth = entry.path.length; depth > 0; depth -= 1) {
			own.push(...(table.find(entry.path.slice(0, depth))?.options.map(flagOf) ?? []));
		}
		nodes.push(
			node(
				entry.path,
				own.filter((flag) => !flag.names.some((name) => taken.has(name))),
			),
		);
	}
	return { nodes, common };
}

function flagOf(option: CommandEntry["options"][number]): Flag {
	const names = [option.short, option.long].filter((name): name is string => name !== null);
	return {
		name: option.long ?? option.short ?? "",
		names,
		description: short(option.description),
		takes: option.value,
		value: valueFor(
			option.choices,
			/[<[]([^>\]]+)[>\]]/.exec(option.flags)?.[1] ?? "",
			// A flag that takes several values says so in its help: "repeat or separate with commas".
			/\bcomma/.test(option.description),
		),
	};
}

function valueFor(choices: readonly string[] | null, placeholder: string, list = false): Value {
	if (choices !== null) return { kind: "choices", choices, list };
	const name = placeholder.replace(/\.\.\.$/, "");
	if (FILE_PLACEHOLDERS.has(name)) return { kind: "file" };
	if (FOLDER_PLACEHOLDERS.has(name)) return { kind: "folder" };
	return { kind: "none" };
}

/** The first of several flags with one name wins: a command's own over its parents' and the program's. */
function unique(flags: readonly Flag[]): Flag[] {
	const seen = new Set<string>();
	return flags.filter((flag) => {
		if (flag.names.some((name) => seen.has(name))) return false;
		for (const name of flag.names) seen.add(name);
		return true;
	});
}

/** A description short enough for a completion menu: its first clause, at most 60 characters, on one line. */
function short(description: string): string {
	const line = description.replace(/\s+/g, " ").trim();
	const clause = line.split(/; | \(|: (?=[a-z])/)[0] ?? line;
	if (clause.length <= 60) return clause;
	const cut = clause.slice(0, 57);
	return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 40))}...`;
}

/** How a value is written in the scripts: `choices a b`, `list a b` (several, with commas), `file`, `folder` or `none`. */
function spec(value: Value): string {
	if (value.kind !== "choices") return value.kind;
	return `${value.list ? "list" : "choices"} ${value.choices.join(" ")}`;
}

/** One case of a lookup: the patterns that match, and what it answers. */
interface Case {
	readonly patterns: readonly Pattern[];
	readonly answer: string;
}

/** A pattern: a literal `key/word`, or one that matches any word after a key (`key/` then anything). */
interface Pattern {
	readonly literal: string;
	readonly any: boolean;
}

/** Cases with one answer share one arm; literal arms come first, so a wildcard never hides a literal. */
function arms(cases: readonly { readonly pattern: Pattern; readonly answer: string }[]): Case[] {
	const ordered = [
		...cases.filter((item) => !item.pattern.any),
		...cases.filter((item) => item.pattern.any),
	];
	const byAnswer = new Map<string, Pattern[]>();
	const order: string[] = [];
	for (const item of ordered) {
		const id = `${item.pattern.any ? "*" : "="}${item.answer}`;
		const list = byAnswer.get(id);
		if (list === undefined) {
			byAnswer.set(id, [item.pattern]);
			order.push(id);
		} else list.push(item.pattern);
	}
	return order.map((id) => ({ patterns: byAnswer.get(id) ?? [], answer: id.slice(1) }));
}

const literal = (text: string): Pattern => ({ literal: text, any: false });
const anyAfter = (text: string): Pattern => ({ literal: text, any: true });

/** The lookups every script has, as cases over `key/word`. */
function lookups({ nodes, common }: Completion): {
	child: Case[];
	flag: Case[];
	arg: Case[];
} {
	const child = arms(
		nodes.flatMap((node) =>
			node.children.map(([word, key]) => ({
				pattern: literal(`${node.key}/${word}`),
				answer: key,
			})),
		),
	);
	// A flag that takes a value, so the walk steps over its value. The common flags hold under every command.
	const valued = (key: string | null, flags: readonly Flag[]) =>
		flags
			.filter((item) => item.takes !== null)
			.flatMap((item) =>
				item.names.map((name) => ({
					pattern: key === null ? anyAfter(`/${name}`) : literal(`${key}/${name}`),
					answer: `${item.takes} ${spec(item.value)}`,
				})),
			);
	const flag = arms([
		...nodes.flatMap((node) => valued(node.key, node.flags)),
		...valued(null, common),
	]);
	const arg = arms(
		nodes.flatMap((node) =>
			node.args.map((value, index) => ({
				pattern:
					node.variadic && index === node.args.length - 1
						? anyAfter(`${node.key}/`)
						: literal(`${node.key}/${index}`),
				answer: spec(value),
			})),
		),
	);
	return { child, flag, arg };
}

// bash and zsh share the lookups' syntax: `case "$1/$2" in 'issue list/--sort') r='required choices …' ;; esac`.

const shQuote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

function shPattern(pattern: Pattern): string {
	if (!pattern.any) return shQuote(pattern.literal);
	// The program's flags hold under every command: `*'/--project'`. A variadic argument: `'issue ac check/'*`.
	return pattern.literal.startsWith("/")
		? `*${shQuote(pattern.literal)}`
		: `${shQuote(pattern.literal)}*`;
}

function shCase(name: string, about: string, cases: readonly Case[]): string {
	const body = cases.map(
		(item) =>
			`\t\t${item.patterns.map(shPattern).join(" | \\\n\t\t")})\n\t\t\tr=${shQuote(item.answer)} ;;`,
	);
	return [
		`# ${about}`,
		`${name}() {`,
		'\tcase "$1/$2" in',
		...body,
		"\t\t*) return 1 ;;",
		"\tesac",
		"}",
	].join("\n");
}

function header(shell: CompletionShell, version: string, load: readonly string[]): string {
	return [
		`# shipfr completion for ${shell}, from ShipFR ${version}. Load it again after an upgrade.`,
		...load.map((line) => `# ${line}`),
		"# It never runs ShipFR: every command, flag and fixed value it completes is written below.",
	].join("\n");
}

function shLookups(completion: Completion): string {
	const { child, flag, arg } = lookups(completion);
	return [
		shCase("_shipfr_child", "The command a word names under a command: r is its key.", child),
		shCase(
			"_shipfr_flag",
			"A flag that takes a value: r is required or optional, then what the value completes to.",
			flag,
		),
		shCase(
			"_shipfr_arg",
			"A command's argument by its position from 0: r is what it completes to.",
			arg,
		),
	].join("\n\n");
}

function bashScript(completion: Completion, version: string): string {
	const { nodes, common } = completion;
	const words = arms(
		nodes
			.filter((node) => node.words.length > 0)
			.map((node) => ({
				pattern: literal(`${node.key}/`),
				answer: node.words.map(([word]) => word).join(" "),
			})),
	);
	const flags = arms(
		nodes
			.filter((node) => node.flags.length > 0)
			.map((node) => ({
				pattern: literal(`${node.key}/`),
				answer: node.flags.map((flag) => flag.name).join(" "),
			})),
	);
	return `${[
		header("bash", version, [
			'Load it in this shell:  eval "$(shipfr completion bash)"',
			"  (eval, not source <(...), which bash 3.2 reads as empty)",
			"Load it in every shell: add that line to ~/.bashrc, or save the script as",
			"  ~/.local/share/bash-completion/completions/shipfr",
		]),
		shLookups(completion),
		shCase("_shipfr_words", "The commands under a command.", words),
		shCase("_shipfr_flags", "The flags a command takes, besides the common ones.", flags),
		`# The flags every command takes.\n_shipfr_common=${shQuote(common.map((flag) => flag.name).join(" "))}`,
		BASH_ENGINE,
	].join("\n\n")}\n`;
}

function zshScript(completion: Completion, version: string): string {
	const { nodes, common } = completion;
	const described = (items: readonly (readonly [string, string])[]): string =>
		`(${items.map(([word, about]) => shQuote(`${word.replaceAll(":", "\\:")}:${about}`)).join(" ")})`;
	const arrayCase = (name: string, about: string, list: readonly [string, string][]): string =>
		[
			`# ${about}`,
			`${name}() {`,
			'\tcase "$1/$2" in',
			...list.map(([key, items]) => `\t\t${shQuote(`${key}/`)})\n\t\t\trs=${items} ;;`),
			"\t\t*) return 1 ;;",
			"\tesac",
			"}",
		].join("\n");
	const words = nodes
		.filter((node) => node.words.length > 0)
		.map((node) => [node.key, described(node.words)] as [string, string]);
	const flags = nodes
		.filter((node) => node.flags.length > 0)
		.map(
			(node) =>
				[node.key, described(node.flags.map((flag) => [flag.name, flag.description] as const))] as [
					string,
					string,
				],
		);
	return `${[
		`#compdef shipfr\n${header("zsh", version, [
			'Load it in this shell:  eval "$(shipfr completion zsh)", after compinit',
			"Load it in every shell: save the script as _shipfr in a folder of your fpath, such as",
			"  ~/.zfunc/_shipfr (mkdir -p ~/.zfunc), with fpath+=(~/.zfunc) before compinit in ~/.zshrc",
		])}`,
		shLookups(completion),
		arrayCase("_shipfr_words", "The commands under a command, with what each does.", words),
		arrayCase(
			"_shipfr_flags",
			"The flags a command takes, besides the common ones, with what each does.",
			flags,
		),
		`# The flags every command takes.\n_shipfr_common=${described(common.map((flag) => [flag.name, flag.description] as const))}`,
		ZSH_ENGINE,
	].join("\n\n")}\n`;
}

// fish: the same lookups as `switch "$key/$word"`, and one function that prints `word<Tab>what it does` lines.

const fishQuote = (text: string): string =>
	`'${text.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;

function fishPattern(pattern: Pattern): string {
	if (!pattern.any) return fishQuote(pattern.literal);
	return pattern.literal.startsWith("/")
		? fishQuote(`*${pattern.literal}`)
		: fishQuote(`${pattern.literal}*`);
}

function fishSwitch(
	name: string,
	about: string,
	cases: readonly { readonly patterns: readonly string[]; readonly lines: readonly string[] }[],
): string {
	return [
		`# ${about}`,
		`function ${name} --argument-names key word`,
		'\tswitch "$key/$word"',
		...cases.flatMap((item) => [
			`\t\tcase ${item.patterns.join(" \\\n\t\t\t")}`,
			...item.lines.map((line) => `\t\t\t${line}`),
		]),
		"\t\tcase '*'",
		"\t\t\treturn 1",
		"\tend",
		"end",
	].join("\n");
}

function fishScript(completion: Completion, version: string): string {
	const { nodes, common } = completion;
	const { child, flag, arg } = lookups(completion);
	const echo = (cases: readonly Case[]) =>
		cases.map((item) => ({
			patterns: item.patterns.map(fishPattern),
			lines: [`echo ${fishQuote(item.answer)}`],
		}));
	const printed = (items: readonly (readonly [string, string])[]): string[] => [
		`printf '%s\\n' ${items.map(([word, about]) => fishQuote(`${word}\t${about}`)).join(" \\\n\t\t\t\t")}`,
	];
	const words = nodes
		.filter((node) => node.words.length > 0)
		.map((node) => ({ patterns: [fishQuote(`${node.key}/`)], lines: printed(node.words) }));
	const flags = nodes
		.filter((node) => node.flags.length > 0)
		.map((node) => ({
			patterns: [fishQuote(`${node.key}/`)],
			lines: printed(node.flags.map((item) => [item.name, item.description] as const)),
		}));
	return `${[
		header("fish", version, [
			"Load it in this shell:  shipfr completion fish | source",
			"Load it in every shell: save the script as ~/.config/fish/completions/shipfr.fish",
		]),
		fishSwitch("__shipfr_child", "The command a word names under a command: its key.", echo(child)),
		fishSwitch(
			"__shipfr_flag",
			"A flag that takes a value: required or optional, then what the value completes to.",
			echo(flag),
		),
		fishSwitch(
			"__shipfr_arg",
			"A command's argument by its position from 0: what it completes to.",
			echo(arg),
		),
		fishSwitch("__shipfr_words", "The commands under a command, with what each does.", words),
		fishSwitch(
			"__shipfr_flags",
			"The flags a command takes, besides the common ones, with what each does.",
			flags,
		),
		[
			"# The flags every command takes, with what each does.",
			"function __shipfr_common",
			`\t${printed(common.map((item) => [item.name, item.description] as const)).join("\n")}`,
			"end",
		].join("\n"),
		FISH_ENGINE,
	].join("\n\n")}\n`;
}

// PowerShell: one native argument completer, its lookups as ordinal dictionaries filled from the table and its walk
// (POWERSHELL_ENGINE) inside its script block. npm installs `shipfr.cmd` and `shipfr.ps1` beside each other, so the
// completer is registered under those names too. The script runs in a scope of its own, so in PowerShell 7 loading it
// defines nothing else. Windows PowerShell 5.1 calls no native completer for a bare `--` (PowerShell 6.0 added that),
// but calls a function named TabExpansion, if there is one, before its own completion (until PowerShell 7.4): in 5.1
// only, the script defines one that answers a bare `--` after shipfr through the same completer and passes every other
// line to the TabExpansion before it.

/** Windows PowerShell 5.1's TabExpansion: a bare `--` after shipfr through `$complete`, the rest to `$previous`. */
const POWERSHELL_51_HOOK = [
	"\t# Windows PowerShell 5.1 calls no completer for a bare --, but calls a function named TabExpansion first: this one",
	"\t# answers a bare -- after shipfr and passes every other line to the TabExpansion before it, if there was one.",
	"\tif ($PSVersionTable.PSVersion.Major -lt 6) {",
	"\t\t$previous = $null",
	"\t\t$defined = Get-Item -Path 'function:TabExpansion' -ErrorAction Ignore",
	"\t\tif ($null -ne $defined) { $previous = $defined.ScriptBlock }",
	"\t\t$hook = {",
	"\t\t\tparam($line, $lastWord)",
	"\t\t\tif ($lastWord -ceq '--') {",
	"\t\t\t\t$tokens = $null",
	"\t\t\t\t$errors = $null",
	"\t\t\t\t$ast = [System.Management.Automation.Language.Parser]::ParseInput($line, [ref]$tokens, [ref]$errors)",
	"\t\t\t\t$command = $null",
	"\t\t\t\tforeach ($node in $ast.FindAll({ $args[0] -is [System.Management.Automation.Language.CommandAst] }, $true)) {",
	"\t\t\t\t\tif ($node.Extent.EndOffset -eq $line.Length) { $command = $node }",
	"\t\t\t\t}",
	"\t\t\t\tif ($null -ne $command) {",
	"\t\t\t\t\t$name = [System.IO.Path]::GetFileName([string]$command.GetCommandName())",
	"\t\t\t\t\tif (@('shipfr', 'shipfr.cmd', 'shipfr.ps1') -contains $name) {",
	"\t\t\t\t\t\treturn & $complete '--' $command $line.Length",
	"\t\t\t\t\t}",
	"\t\t\t\t}",
	"\t\t\t}",
	"\t\t\tif ($null -ne $previous) { & $previous $line $lastWord }",
	"\t\t}",
	"\t\tSet-Item -Path 'function:global:TabExpansion' -Value $hook.GetNewClosure()",
	"\t}",
].join("\n");

/** A PowerShell string as written: single quotes, and a quote inside doubled. */
const psQuote = (text: string): string => `'${text.replaceAll("'", "''")}'`;

/** A lookup's entries, values quoted; the first of a key wins, as the first arm of a `case` does. */
function firstOf(pairs: readonly (readonly [string, string])[]): [string, string][] {
	const seen = new Map<string, string>();
	for (const [key, value] of pairs) if (!seen.has(key)) seen.set(key, psQuote(value));
	return [...seen];
}

function psDictionary(
	name: string,
	about: string,
	values: "string" | "object",
	entries: readonly (readonly [string, string])[],
): string {
	return [
		`\t# ${about}`,
		`\t$${name} = [System.Collections.Generic.Dictionary[string, ${values}]]::new([System.StringComparer]::Ordinal)`,
		...entries.map(([key, value]) => `\t$${name}[${psQuote(key)}] = ${value}`),
	].join("\n");
}

/** Words with what each does, as one flat array: word, description, word, description. */
const psPairs = (items: readonly (readonly [string, string])[]): string =>
	`@(${items.flatMap(([word, about]) => [psQuote(word), psQuote(about)]).join(", ")})`;

function powershellScript(completion: Completion, version: string): string {
	return `${[
		header("powershell", version, [
			"Load it in this shell:  shipfr completion powershell | Out-String | Invoke-Expression",
			"Load it in every shell: add that line to your profile, the file $PROFILE names.",
			"It works in PowerShell 7 and in Windows PowerShell 5.1, where it also defines TabExpansion.",
		]),
		"& {",
		"\t$complete = {",
		indented(completer(completion)),
		"\t}",
		"\tRegister-ArgumentCompleter -Native -CommandName 'shipfr', 'shipfr.cmd', 'shipfr.ps1' -ScriptBlock $complete",
		"",
		POWERSHELL_51_HOOK,
		"}",
	].join("\n")}\n`;
}

/** Each line one tab further in, an empty one left empty. */
const indented = (text: string): string =>
	text
		.split("\n")
		.map((line) => (line === "" ? line : `\t${line}`))
		.join("\n");

/** The completer's script block without its braces: its parameters, the lookups and the walk. */
function completer(completion: Completion): string {
	const { nodes, common } = completion;
	const answer = (flag: Flag): string => `${flag.takes} ${spec(flag.value)}`;
	const child = firstOf(
		nodes.flatMap((node) =>
			node.children.map(([word, key]) => [`${node.key}/${word}`, key] as const),
		),
	);
	const flag = firstOf(
		nodes.flatMap((node) =>
			node.flags
				.filter((item) => item.takes !== null)
				.flatMap((item) =>
					item.names.map((name) => [`${node.key}/${name}`, answer(item)] as const),
				),
		),
	);
	const commonFlag = firstOf(
		common
			.filter((item) => item.takes !== null)
			.flatMap((item) => item.names.map((name) => [name, answer(item)] as const)),
	);
	const arg = firstOf(
		nodes.flatMap((node) =>
			node.args.flatMap((value, index) =>
				node.variadic && index === node.args.length - 1
					? []
					: [[`${node.key}/${index}`, spec(value)] as const],
			),
		),
	);
	const variadic = firstOf(
		nodes.flatMap((node) => {
			const last = node.args.at(-1);
			return node.variadic && last !== undefined ? [[node.key, spec(last)] as const] : [];
		}),
	);
	const words = nodes
		.filter((node) => node.words.length > 0)
		.map((node) => [node.key, psPairs(node.words)] as const);
	const flags = nodes
		.filter((node) => node.flags.length > 0)
		.map(
			(node) =>
				[
					node.key,
					psPairs(node.flags.map((item) => [item.name, item.description] as const)),
				] as const,
		);
	return [
		"\tparam($wordToComplete, $commandAst, $cursorPosition)",
		"",
		psDictionary("child", "The command a word names under a command: its key.", "string", child),
		"",
		psDictionary(
			"flag",
			"A flag that takes a value: required or optional, then what the value completes to.",
			"string",
			flag,
		),
		"",
		psDictionary(
			"commonFlag",
			"The same for the flags every command takes, under any command.",
			"string",
			commonFlag,
		),
		"",
		psDictionary(
			"arg",
			"A command's argument by its position from 0: what it completes to.",
			"string",
			arg,
		),
		"",
		psDictionary(
			"variadic",
			"A command whose last argument takes several words: what each one completes to.",
			"string",
			variadic,
		),
		"",
		psDictionary("words", "The commands under a command, with what each does.", "object", words),
		"",
		psDictionary(
			"flags",
			"The flags a command takes, besides the common ones, with what each does.",
			"object",
			flags,
		),
		"",
		"\t# The flags every command takes, with what each does.",
		`\t$common = ${psPairs(common.map((item) => [item.name, item.description] as const))}`,
		"",
		POWERSHELL_ENGINE,
	].join("\n");
}
