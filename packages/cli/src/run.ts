import { Command, CommanderError } from "commander";
import { isMcp, usageMessage, wantsJson } from "./argv.ts";
import { registerActivity } from "./commands/activity.ts";
import { registerAgent } from "./commands/agent.ts";
import { registerBackup } from "./commands/backup.ts";
import { registerClaimList, registerClaims, registerNext } from "./commands/claim.ts";
import { registerCompletion } from "./commands/completion.ts";
import { registerContext } from "./commands/context.ts";
import { registerControl } from "./commands/control.ts";
import { registerCycle } from "./commands/cycle.ts";
import { registerDiagnostics } from "./commands/diagnostics.ts";
import { registerDoc } from "./commands/doc.ts";
import { registerDoctor } from "./commands/doctor.ts";
import { registerEpic } from "./commands/epic.ts";
import { registerExecution, registerSubmit } from "./commands/execution.ts";
import { registerExport } from "./commands/export.ts";
import { registerFeedback } from "./commands/feedback.ts";
import { registerHome } from "./commands/home.ts";
import { registerImport } from "./commands/import.ts";
import { registerInbox } from "./commands/inbox.ts";
import { registerIssue } from "./commands/issue.ts";
import { registerBlock } from "./commands/issue-block.ts";
import { registerBulk } from "./commands/issue-bulk.ts";
import { registerComment } from "./commands/issue-comment.ts";
import { registerCriteria } from "./commands/issue-criteria.ts";
import { registerEvidence } from "./commands/issue-evidence.ts";
import { registerLink } from "./commands/issue-link.ts";
import { registerNote } from "./commands/issue-note.ts";
import { registerRelate } from "./commands/issue-relate.ts";
import { registerReview } from "./commands/issue-review.ts";
import { registerMcp } from "./commands/mcp.ts";
import { registerMilestone } from "./commands/milestone.ts";
import { registerProject, registerWorkspace } from "./commands/project.ts";
import { registerPrune } from "./commands/prune.ts";
import { registerRelease } from "./commands/release.ts";
import { registerAsk, registerRequest } from "./commands/request.ts";
import { registerSearch } from "./commands/search.ts";
import { registerService } from "./commands/service.ts";
import { registerSettings } from "./commands/settings.ts";
import { runStart } from "./commands/start.ts";
import { type CommandTable, commandOf, commandTable, helpHint } from "./commands/table.ts";
import { registerView } from "./commands/view.ts";
import { registerWorkflow } from "./commands/workflow.ts";
import { EXIT_OK, EXIT_USAGE } from "./exit-codes.ts";
import { addExamples } from "./help/examples.ts";
import { HELP_AFTER } from "./help.ts";
import type { CliIo } from "./io.ts";
import { READ_ONLY_OPTION, refusingApi, switching } from "./read-only.ts";
import { createRunner, type Runner } from "./runner.ts";
import { addSecretFlag, allowing } from "./secrets.ts";
import { atTerminal } from "./terminal.ts";

/** Runs one `shipfr` command and returns its exit code. */
export async function runCli(given: CliIo): Promise<number> {
	// `mcp start` owns stdout for the protocol, so even its usage errors go to stderr as text.
	const mcp = isMcp(given.argv);
	const json = wantsJson(given.argv) && !mcp;
	// From here on nothing is written to a terminal but what a person can see (ADR 0026).
	const io = atTerminal(given, json);
	// Whether the command being run said --allow-secret (ADR 0033), known once the commands are registered.
	let allowSecret = (): boolean => false;
	// A read-only run (ADR 0035) calls the read-only API from the moment it is known to be one.
	const api = switching(
		allowing(io.api, () => allowSecret()),
		allowing(io.readOnlyApi ?? refusingApi(), () => allowSecret()),
		() => cli.readOnly !== null,
	);
	// Its service control too: the read-only one sends the read token, never the token, even to see the service answer.
	const service = switching(
		io.service,
		io.readOnlyService ?? refusingApi<CliIo["service"]>(),
		() => cli.readOnly !== null,
	);
	const cli = createRunner({ ...io, api, service }, json);
	// Help Commander prints for a noun without its verb (`shipfr issue`), held until the run knows where it goes.
	let held = "";
	const { program, table, secret } = buildProgram(cli, {
		writeOut: (text) => io.stdout.write(text),
		writeErr: (text) => {
			held += text;
		},
	});
	allowSecret = secret;
	cli.helpHint = () => helpHint(table, io.argv);
	// Every command reports its own name, even on a usage error its action finds (ADR 0034).
	program.hook("preAction", (_program, action) => {
		const name = table.entryOf(action)?.name;
		if (name !== undefined && name !== null) cli.ran = name;
		// The one global --read-only, anywhere on the line (ADR 0035, review r1's call 1); it wins over the variable.
		if (action.optsWithGlobals<{ readOnly?: boolean }>().readOnly === true) cli.readOnly = "flag";
	});

	try {
		await program.parseAsync([...io.argv], { from: "user" });
	} catch (error) {
		if (!(error instanceof CommanderError)) {
			// A bug in a command. Where stderr is a log (the service, MCP), the crash handler logs it with its frames and
			// exits, as a process serving must; in a terminal it is a calm `internal` error, with no stack (ADR 0034).
			if (mcp || io.stderrIsLog === true) throw error;
			cli.fail(cli.ran, {
				code: "internal",
				message: `Unexpected error: ${error instanceof Error ? error.message : String(error)}`,
			});
			return cli.exitCode;
		}
		if (error.code === "commander.helpDisplayed" || error.code === "commander.version") {
			return EXIT_OK;
		}
		// `shipfr help issue` prints the help it asked for (exit 0); a noun without its verb is help as an error.
		if (error.code === "commander.help" && error.exitCode === 0) return EXIT_OK;
		if (error.code === "commander.help") {
			await noVerb(cli, table, program, held);
			return cli.exitCode;
		}
		cli.ran = commandOf(table, io.argv);
		const reached = table.reached(io.argv);
		const message = usageMessage(error.message);
		cli.usage(
			error.code === "commander.unknownCommand"
				? unknownCommand(message, table, reached?.path ?? [])
				: message,
		);
	}
	return cli.exitCode;
}

/**
 * Every command, registered on a new program, and the command table read from it (ADR 0034). The table is the one
 * description of the grammar: help, usage errors and `commandOf` read it.
 */
export function buildProgram(
	cli: Runner,
	output: { writeOut(text: string): void; writeErr(text: string): void },
): { program: Command; table: CommandTable; secret: () => boolean } {
	const program = new Command("shipfr")
		.description("Plan, document and ship with your coding agents.")
		.version(cli.io.version, "-V, --version")
		.option("--json", "print one JSON envelope on stdout instead of text")
		.option("--project <ref>", "the project to work on: a key, a UID or a path")
		.option(...READ_ONLY_OPTION)
		.showHelpAfterError(false)
		.exitOverride()
		.configureOutput({
			...output,
			// Usage errors are reported once, by the run, as text or as an envelope.
			outputError: () => undefined,
		})
		// An alias (`doc edit`, `import backlog`) still runs, but help names each command once.
		.configureHelp({ subcommandTerm: termWithoutAlias })
		.addHelpText("after", HELP_AFTER);

	// Commander lists commands in the order they are added; the table then sorts the top level into help's groups.
	registerProject(cli, program);
	const issue = registerIssue(cli, program);
	registerBulk(cli, issue);
	registerBlock(cli, issue);
	registerRelate(cli, issue);
	registerCriteria(cli, issue);
	registerNote(cli, issue);
	registerComment(cli, issue);
	registerLink(cli, issue);
	registerReview(cli, issue);
	registerEvidence(cli, issue);
	registerAsk(cli, issue);
	registerRequest(cli, program);
	registerInbox(cli, program);
	registerDoc(cli, program);
	registerWorkflow(cli, program);
	registerMilestone(cli, program);
	registerEpic(cli, program);
	registerCycle(cli, program);
	registerView(cli, program);
	registerRelease(cli, program);
	registerClaims(cli, issue);
	registerClaimList(cli, program);
	registerSubmit(cli, issue);
	registerNext(cli, issue, "next");
	registerNext(cli, program, "next");
	registerContext(cli, issue, "context");
	registerContext(cli, program, "context");
	registerExecution(cli, program);
	registerControl(cli, program);
	registerActivity(cli, program);
	registerSearch(cli, program);
	registerWorkspace(cli, program);
	registerImport(cli, program);
	registerExport(cli, program);
	registerBackup(cli, program);
	registerDiagnostics(cli, program);
	registerDoctor(cli, program);
	registerFeedback(cli, program);
	registerHome(cli, program);
	registerAgent(cli, program);
	registerService(cli, program);
	registerSettings(cli, program);
	registerPrune(cli, program);
	registerCompletion(cli, program, () => table);
	registerMcp(cli, program);
	const secret = addSecretFlag(program);
	const table = commandTable(program);
	addExamples(program, table);
	return { program, table, secret };
}

/**
 * Bare `shipfr` prints where to start and exits 0. A noun without its verb (`shipfr issue`) stays a usage error, exit
 * 2, since scripts rely on it: its help goes to stdout, or with --json only the failure envelope (ADR 0034).
 */
async function noVerb(
	cli: Runner,
	table: CommandTable,
	program: Command,
	help: string,
): Promise<void> {
	const reached = table.reached(cli.io.argv);
	if (reached === null) {
		const { project, readOnly } = program.opts<{ project?: string; readOnly?: boolean }>();
		if (readOnly === true) cli.readOnly = "flag";
		return runStart(cli, {
			description: program.description(),
			doctor: table.find(["doctor"]) !== undefined,
			...(project === undefined ? {} : { project }),
		});
	}
	const noun = reached.path.join(" ");
	if (cli.json) {
		cli.ran = "shipfr";
		cli.usage(
			`\`shipfr ${noun}\` needs a command, such as \`shipfr ${noun} ${firstVerb(table, reached.path)}\`.`,
		);
		return;
	}
	// `shipfr mcp` alone: stdout is the protocol's (`isMcp`), so its help goes to stderr.
	(isMcp(cli.io.argv) ? cli.io.stderr : cli.io.stdout).write(help);
	cli.exitCode = EXIT_USAGE;
}

/**
 * An unknown command's message, naming the noun it was under; a word close to a hidden command (`mcp strat`) is
 * pointed to it too, since Commander suggests only what help lists.
 */
function unknownCommand(message: string, table: CommandTable, path: readonly string[]): string {
	const named =
		path.length === 0
			? message
			: message.replace(/^(Unknown command '[^']*')/, `$1 for ${path.join(" ")}`);
	if (named.includes("Did you mean")) return named;
	const word = /^Unknown command '([^']*)'/.exec(message)?.[1] ?? "";
	const hidden = table.entries.find(
		(entry) =>
			entry.hidden &&
			entry.path.length === path.length + 1 &&
			entry.path.slice(0, -1).join(" ") === path.join(" ") &&
			similar(word, entry.path.at(-1) ?? ""),
	);
	return hidden === undefined
		? named
		: `${named.replace(/\.$/, "")}. Did you mean ${hidden.path.at(-1)}?`;
}

/** Whether a typed word is close to a command's: at most a third of its letters off, as Commander judges. */
function similar(typed: string, word: string): boolean {
	if (typed.length < 2) return false;
	let previous = Array.from({ length: word.length + 1 }, (_, j) => j);
	for (let i = 1; i <= typed.length; i += 1) {
		const row = [i];
		for (let j = 1; j <= word.length; j += 1) {
			const cost = typed[i - 1] === word[j - 1] ? 0 : 1;
			row.push(
				Math.min((previous[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost),
			);
		}
		previous = row;
	}
	const distance = previous[word.length] ?? word.length;
	return distance <= Math.max(1, Math.floor(word.length / 3)) || isTransposed(typed, word);
}

/** Two neighbouring letters swapped: `strat` for `start`. */
function isTransposed(typed: string, word: string): boolean {
	if (typed.length !== word.length) return false;
	const differ = [...typed].flatMap((letter, i) => (letter === word[i] ? [] : [i]));
	const [a, b] = differ;
	return (
		differ.length === 2 &&
		a !== undefined &&
		b === a + 1 &&
		typed[a] === word[b] &&
		typed[b] === word[a]
	);
}

/** The first verb help lists under a noun. */
function firstVerb(table: CommandTable, path: readonly string[]): string {
	const verb = table.entries.find(
		(entry) =>
			!entry.hidden &&
			entry.path.length === path.length + 1 &&
			entry.path.slice(0, -1).join(" ") === path.join(" "),
	);
	return verb?.path.at(-1) ?? "--help";
}

/** Commander's term for a subcommand in a list, without its alias. */
function termWithoutAlias(command: Command): string {
	const args = command.registeredArguments
		.map((argument) => {
			const name = `${argument.name()}${argument.variadic ? "..." : ""}`;
			return argument.required ? `<${name}>` : `[${name}]`;
		})
		.join(" ");
	return `${command.name()}${command.options.length > 0 ? " [options]" : ""}${args === "" ? "" : ` ${args}`}`;
}
