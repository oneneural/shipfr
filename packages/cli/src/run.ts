import {
	type CommandName,
	ENVELOPE_VERSION,
	ERROR_CATEGORY,
	type FailureEnvelope,
	isRetryable,
	type Outcome,
	type ShipfrApi,
	type ShipfrError,
	type SuccessEnvelope,
} from "@shipfr/contracts";
import { Command, CommanderError } from "commander";
import { EXIT_CODE, EXIT_OK, EXIT_USAGE } from "./exit-codes.ts";
import * as human from "./human.ts";
import { createStyle } from "./style.ts";

export interface OutputStream {
	write(text: string): unknown;
	readonly isTTY?: boolean;
}

/** Everything the CLI uses from its process, passed in, so it runs the same in tests and reads nothing global. */
export interface CliIo {
	/** The arguments after the program name. */
	readonly argv: readonly string[];
	readonly cwd: string;
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly stdout: OutputStream;
	readonly stderr: OutputStream;
	readonly api: ShipfrApi;
	readonly version: string;
}

const HELP_AFTER = `
Start here:
  cd ~/dev/atlas
  shipfr project add                    register the project in this folder
  shipfr project add --init --key ATL   start a new project in this folder
  shipfr project list                   every registered project
  shipfr project show                   the project you are in

In scripts, every command takes --json and prints one envelope on stdout:
  shipfr project show --project ATL --json | jq -r .data.path

Exit codes: 0 ok, 1 internal, 2 usage, 3 not found, 4 ambiguous or conflict,
5 validation or newer schema, 6 store or I/O.`;

/** Runs one `shipfr` command and returns its exit code. */
export async function runCli(io: CliIo): Promise<number> {
	const json = wantsJson(io.argv);
	const colour = !json && io.stdout.isTTY === true && (io.env.NO_COLOR ?? "") === "";
	const ctx: human.HumanContext = { style: createStyle(colour), home: io.env.HOME };
	let exitCode = EXIT_OK;
	let ran: CommandName = "shipfr";

	/** Prints an outcome as an envelope (--json) or as text, and sets the exit code from its error category. */
	const report = <T>(
		command: CommandName,
		outcome: Outcome<T>,
		render: (value: T) => string,
	): void => {
		ran = command;
		if (outcome.ok) {
			if (json) {
				const envelope: SuccessEnvelope<T> = {
					schema_version: ENVELOPE_VERSION,
					ok: true,
					command,
					data: outcome.value,
					meta: { warnings: outcome.warnings },
				};
				io.stdout.write(`${JSON.stringify(envelope, null, 2)}\n`);
			} else {
				io.stdout.write(render(outcome.value));
				if (outcome.warnings.length > 0) io.stderr.write(human.warnings(outcome.warnings, ctx));
			}
			exitCode = EXIT_OK;
			return;
		}
		fail(command, outcome.error);
	};

	const fail = (command: CommandName, error: ShipfrError): void => {
		const category = ERROR_CATEGORY[error.code];
		if (json) {
			const envelope: FailureEnvelope = {
				schema_version: ENVELOPE_VERSION,
				ok: false,
				command,
				error: {
					code: error.code,
					category,
					message: error.message,
					hint: error.hint ?? null,
					retryable: isRetryable(error.code),
					details: error.details ?? {},
				},
			};
			io.stdout.write(`${JSON.stringify(envelope, null, 2)}\n`);
		} else {
			io.stderr.write(human.failure(error, ctx));
		}
		exitCode = EXIT_CODE[category];
	};

	const usage = (message: string): void =>
		fail(ran, { code: "invalid_input", message, hint: "Run `shipfr --help` for usage." });

	const program = new Command("shipfr")
		.description("Local-first work management for developers and their coding agents.")
		.version(io.version, "-V, --version")
		.option("--json", "print one JSON envelope on stdout instead of text")
		.option("--project <ref>", "the project to work on: a key, a UID or a path")
		.showHelpAfterError(false)
		.exitOverride()
		.configureOutput({
			writeOut: (text) => io.stdout.write(text),
			writeErr: (text) => io.stderr.write(text),
			// Usage errors are reported once, below, as text or as an envelope.
			outputError: () => undefined,
		})
		.addHelpText("after", HELP_AFTER);

	const project = program.command("project").description("register, list and inspect projects");

	project
		.command("add [path]")
		.description(
			"register the project at or above a folder (default: here); with --init, start a new one there",
		)
		.option("--init", "write a new .shipfr/project.md first, only where none exists")
		.option("--key <key>", "with --init: the project key, such as ATL")
		.option("--name <name>", "with --init: the project name (default: the folder name)")
		.action(async (path: string | undefined, _options: unknown, command: Command) => {
			ran = "project.add";
			const options = command.optsWithGlobals<{
				init?: true;
				key?: string;
				name?: string;
				project?: string;
			}>();
			if (options.project !== undefined) {
				return usage("project add takes a path, not --project.");
			}
			if (options.init !== true && (options.key !== undefined || options.name !== undefined)) {
				return usage("--key and --name go with --init.");
			}
			if (options.init === true && options.key === undefined) {
				return usage("--init needs --key KEY, such as --key ATL.");
			}
			const init =
				options.init === true && options.key !== undefined
					? { key: options.key, ...(options.name === undefined ? {} : { name: options.name }) }
					: undefined;
			const outcome = await io.api.addProject({
				cwd: io.cwd,
				...(path === undefined ? {} : { path }),
				...(init === undefined ? {} : { init }),
			});
			report("project.add", outcome, (value) => human.addResult(value, ctx));
		});

	project
		.command("list")
		.description("every registered project with its key, name and path")
		.action(async () => {
			report("project.list", await io.api.listProjects(), (value) => human.projectList(value, ctx));
		});

	project
		.command("show [ref]")
		.description("one project: the one you are in, or a key, UID or path")
		.action(async (ref: string | undefined, _options: unknown, command: Command) => {
			ran = "project.show";
			const { project: flag } = command.optsWithGlobals<{ project?: string }>();
			if (ref !== undefined && flag !== undefined && ref !== flag) {
				return usage("Name the project once: as an argument or with --project.");
			}
			const chosen = ref ?? flag;
			const outcome = await io.api.showProject({
				cwd: io.cwd,
				...(chosen === undefined ? {} : { project: chosen }),
			});
			report("project.show", outcome, (value) => human.projectDetail(value, ctx));
		});

	program
		.command("workspace")
		.description("the data folder, the registry and how many projects it holds")
		.action(async () => {
			report("workspace", await io.api.workspace(), (value) => human.workspace(value, ctx));
		});

	try {
		await program.parseAsync([...io.argv], { from: "user" });
	} catch (error) {
		if (!(error instanceof CommanderError)) throw error;
		if (error.code === "commander.helpDisplayed" || error.code === "commander.version") {
			return EXIT_OK;
		}
		// A group without its subcommand (`shipfr`, `shipfr project`) prints help as a usage error.
		if (error.code === "commander.help") return EXIT_USAGE;
		ran = commandOf(io.argv);
		usage(usageMessage(error.message));
	}
	return exitCode;
}

/** `--json` anywhere before a `--` separator. */
function wantsJson(argv: readonly string[]): boolean {
	const end = argv.indexOf("--");
	return (end === -1 ? argv : argv.slice(0, end)).includes("--json");
}

/** The command a failed parse was for, as far as the arguments name one. */
function commandOf(argv: readonly string[]): CommandName {
	const takesValue = new Set(["--project", "--key", "--name"]);
	const words = argv.filter((arg, i) => !arg.startsWith("-") && !takesValue.has(argv[i - 1] ?? ""));
	if (words[0] === "workspace") return "workspace";
	if (words[0] === "project") {
		if (words[1] === "add") return "project.add";
		if (words[1] === "list") return "project.list";
		if (words[1] === "show") return "project.show";
	}
	return "shipfr";
}

/** Commander's message as one sentence: `Unknown command 'lst'. Did you mean list?` */
function usageMessage(message: string): string {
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
