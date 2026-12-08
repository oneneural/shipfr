// What the arguments say before Commander parses them: `mcp` and `--json`. The command a failed parse was for is the
// command table's (commands/table.ts).

/**
 * `shipfr mcp start` (or `shipfr mcp` alone), which owns stdout for the protocol: the first word that isn't an option
 * is `mcp`, and the next isn't `setup` or `doctor`, which print like any command.
 */
export function isMcp(argv: readonly string[]): boolean {
	const end = argv.indexOf("--");
	const args = end === -1 ? argv : argv.slice(0, end);
	const values = new Set(["--project", "--actor", "--agent", "--client", "--name"]);
	const words = args.filter((arg, i) => !arg.startsWith("-") && !values.has(args[i - 1] ?? ""));
	return words[0] === "mcp" && words[1] !== "setup" && words[1] !== "doctor";
}

/** `--json` anywhere before a `--` separator. */
export function wantsJson(argv: readonly string[]): boolean {
	const end = argv.indexOf("--");
	return (end === -1 ? argv : argv.slice(0, end)).includes("--json");
}

/** Commander's message as one sentence: `Unknown command 'lst'. Did you mean list?` */
export function usageMessage(message: string): string {
	return sentence(
		message
			.replace(/^error: /, "")
			.replace(/\s*\(Did you mean (.+?)\?\)\s*$/s, ". Did you mean $1?")
			.replace(/\s*\n\s*/g, " "),
	);
}

function sentence(text: string): string {
	const trimmed = text.trim();
	const capital = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
	return /[.!?]$/.test(capital) ? capital : `${capital}.`;
}
