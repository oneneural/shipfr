import {
	CLAIM_PROTECTED_FIELDS,
	type ClaimHolder,
	type CommandName,
	CRITERIA_PREFIX,
	type CriteriaAction,
	type CriteriaSection,
	type EditableField,
	type EditIssueInput,
	ENVELOPE_VERSION,
	ERROR_CATEGORY,
	type FailureEnvelope,
	isRetryable,
	LIST_PAGE_MAX,
	type McpControl,
	type Outcome,
	READY_PAGE_DEFAULT,
	READY_PAGE_MAX,
	type ServiceControl,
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
	/** The terminal width, when it is one. */
	readonly columns?: number;
}

/** Standard input, read only when a command asks for it (`--body-file -`). */
export interface InputStream {
	/** True when it is a terminal: the CLI then refuses to wait for typed input. */
	readonly isTTY?: boolean;
	/** Everything until the end of the stream. */
	readAll(): Promise<Uint8Array>;
}

/** Everything the CLI uses from its process, passed in, so it runs the same in tests and reads nothing global. */
export interface CliIo {
	/** The arguments after the program name. */
	readonly argv: readonly string[];
	readonly cwd: string;
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly stdin: InputStream;
	/** The bytes of a file a command names, such as `--body-file notes.md`, relative to `cwd`. */
	readFile(path: string): Promise<Uint8Array>;
	readonly stdout: OutputStream;
	readonly stderr: OutputStream;
	readonly api: ShipfrApi;
	/** Starts, inspects and stops the local service. */
	readonly service: ServiceControl;
	/** Serves MCP on standard input and output (`shipfr mcp start`). */
	readonly mcp: McpControl;
	/** Opens a link in the person's default browser (`shipfr open`). */
	readonly browser: Browser;
	/** The CLI's claim tokens, one per actor, kept where only the user can read them (SHIP-41). */
	readonly holders: HolderTokens;
	/** The OS user's name: the actor of a claim when neither --actor nor SHIPFR_ACTOR gives one. */
	readonly user?: string;
	readonly version: string;
}

/** Where the CLI keeps each actor's claim token; the token is never printed or put on a command line. */
export interface HolderTokens {
	tokenFor(actor: string): Promise<Outcome<string>>;
	/** The actor's token if it ever claimed; null otherwise. Creates nothing. */
	existingToken(actor: string): Promise<Outcome<string | null>>;
}

/** The person's default browser. */
export interface Browser {
	/** Asks the system to open `url`; false when no browser could be started. */
	open(url: string): Promise<boolean>;
}

const HELP_AFTER = `
Start here:
  cd ~/dev/atlas
  shipfr project add                    register the project in this folder
  shipfr project add --init --key ATL   start a new project in this folder
  shipfr project list                   every registered project
  shipfr project show                   the project you are in
  shipfr project relocate               after moving or renaming the project's folder
  shipfr issue create --title "Add email sign-in" --priority high --labels backend
  shipfr issue list                     the project's issues, by number
  shipfr issue list --status in_progress,review
  shipfr issue ready                    what you can start: ready issues, in order, with what was left out
  shipfr next --claim --actor ship-cl   take the first ready issue and claim it in one step
  shipfr issue show ATL-42              one issue: fields, body and problems
  shipfr issue edit ATL-42 --status in_progress
  shipfr issue edit ATL-42 --priority high --assignee dana --due 2026-12-15
  shipfr issue edit ATL-42 --clear assignee,due
  shipfr issue edit ATL-42 --add-label ux --remove-label backend --estimate "2 days"
  shipfr issue edit ATL-42 --body-file notes.md      or --body-file - < notes.md
  shipfr issue edit ATL-42 --add-doc docs/import/recovery.md   link a document; issue show lists it
  shipfr issue block ATL-42 --type decision --reason "Which provider?" --next "Dana picks one" --owner dana
  shipfr issue unblock ATL-42
  shipfr issue list --blocked
  shipfr issue dep add ATL-42 ATL-31    ATL-42 waits on ATL-31; issue show lists both ways
  shipfr issue dep remove ATL-42 ATL-31
  shipfr issue create --title "Share a trip" --ac "The link opens it" --ac "Revoking works"
  shipfr issue ac check ATL-42 AC-2     check acceptance criterion AC-2 (issue show lists them)
  shipfr issue ac add ATL-42 "A revoked link says so"   also uncheck, remove; issue dod for Definition of Done
  shipfr issue claim ATL-42 --actor ship-cl   claim it for an hour; others get a conflict
  shipfr issue renew ATL-42 --for 2h    renew your claim; release ends it, revoke takes it back
  shipfr workflow show                  the project's workflow: its states, transitions and gates
  shipfr workflow use software          switch workflow (or simple, or a file in .shipfr/workflows/)
  shipfr workflow use software --map todo=ready   moving issues in states it lacks
  shipfr workflow validate delivery.md  check a workflow file without choosing it
  shipfr doc mount docs                 mount the docs folder where it is (also . or README.md)
  shipfr doc list                       the project's documents, by path
  shipfr doc show docs/guide.md         one document: title, linked issues and body
  shipfr search import recovery         issues and documents with those words (or ATL-42, or a path)
  shipfr search login --all             in every project
  shipfr index status                   how current the search index is; index rebuild builds it again
  shipfr open                           open ShipFR in your browser (starts the service)
  shipfr open --no-browser              print a one-time sign-in link instead
  shipfr service start                  run the local service; commands then go through it
  shipfr service status                 whether it runs, where, and since when
  shipfr service stop
  shipfr mcp start --actor ship-cl      serve MCP on stdio for a coding agent (in its MCP config)

In scripts, every command takes --json and prints one envelope on stdout:
  shipfr project show --project ATL --json | jq -r .data.path
  rev=$(shipfr issue show ATL-42 --json | jq -r .data.issue.revision)
  shipfr issue edit ATL-42 --status done --expected-revision "$rev"
  shipfr issue create --title "Fix login" --idempotency-key "$(uuidgen)"   safe to run again

Exit codes: 0 ok, 1 internal, 2 usage, 3 not found, 4 ambiguous or conflict,
5 validation or newer schema, 6 store or I/O.`;

/** Runs one `shipfr` command and returns its exit code. */
export async function runCli(io: CliIo): Promise<number> {
	// `mcp start` owns stdout for the protocol, so even its usage errors go to stderr as text.
	const mcp = isMcp(io.argv);
	const json = wantsJson(io.argv) && !mcp;
	const colour = !json && io.stdout.isTTY === true && (io.env.NO_COLOR ?? "") === "";
	const width = !json && io.stdout.isTTY === true ? io.stdout.columns : undefined;
	const ctx: human.HumanContext = {
		style: createStyle(colour),
		home: io.env.HOME,
		...(width === undefined ? {} : { width }),
	};
	let exitCode = EXIT_OK;
	let ran: CommandName = "shipfr";

	/** Prints an outcome as an envelope (--json) or as text, and sets the exit code from its error category. */
	const report = <T>(
		command: CommandName,
		outcome: Outcome<T>,
		render: (value: T, here: human.HumanContext) => string,
	): void => {
		ran = command;
		if (outcome.ok) {
			if (json) {
				const envelope: SuccessEnvelope<T> = {
					schema_version: ENVELOPE_VERSION,
					ok: true,
					command,
					data: outcome.value,
					meta:
						outcome.worktree === undefined
							? { warnings: outcome.warnings }
							: { warnings: outcome.warnings, worktree: outcome.worktree },
				};
				io.stdout.write(`${JSON.stringify(envelope, null, 2)}\n`);
			} else {
				io.stdout.write(
					render(
						outcome.value,
						outcome.worktree === undefined ? ctx : { ...ctx, worktree: outcome.worktree },
					),
				);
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

	/** A flag's whole number; undefined when it wasn't given, null (after reporting it) when it isn't one. */
	const wholeNumber = (text: string | undefined, flag: string): number | undefined | null => {
		if (text === undefined) return undefined;
		if (!/^\d{1,9}$/.test(text)) {
			usage(`${flag} takes a whole number, such as ${flag} 20.`);
			return null;
		}
		return Number(text);
	};

	/** A list's `--limit` and `--cursor`, as the API takes them; null (after reporting it) when the limit isn't a number. */
	const pageOf = (options: {
		readonly limit?: string;
		readonly cursor?: string;
	}): { limit?: number; cursor?: string } | null => {
		const limit = wholeNumber(options.limit, "--limit");
		if (limit === null) return null;
		return {
			...(limit === undefined ? {} : { limit }),
			...(options.cursor === undefined ? {} : { cursor: options.cursor }),
		};
	};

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
			report("project.add", outcome, (value, here) => human.addResult(value, here));
		});

	project
		.command("relocate [path]")
		.description(
			"after moving or renaming a project's folder: point its registration at the folder (default: here)",
		)
		.action(async (path: string | undefined, _options: unknown, command: Command) => {
			ran = "project.relocate";
			const { project: flag } = command.optsWithGlobals<{ project?: string }>();
			if (flag !== undefined) {
				return usage("project relocate takes a path, not --project.");
			}
			const outcome = await io.api.relocateProject({
				cwd: io.cwd,
				...(path === undefined ? {} : { path }),
			});
			report("project.relocate", outcome, (value, here) => human.relocateResult(value, here));
		});

	project
		.command("list")
		.description("every registered project with its key, name and path")
		.action(async () => {
			report("project.list", await io.api.listProjects(), (value, here) =>
				human.projectList(value, here),
			);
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
			report("project.show", outcome, (value, here) => human.projectDetail(value, here));
		});

	project
		.command("reset-claims")
		.description(
			"end every claim in the project at once (a new claim epoch): agents that held one must claim again",
		)
		.option(
			"--actor <name>",
			"who resets them, as recorded (default: SHIPFR_ACTOR, else your user name)",
		)
		.action(async (_options: unknown, command: Command) => {
			ran = "project.reset-claims";
			const options = command.optsWithGlobals<ClaimOptions>();
			const actor = actorOf(options);
			if (actor === null) return usage(NO_ACTOR);
			const outcome = await io.api.resetClaims({ scope: scopeOf(io.cwd, options.project), actor });
			report("project.reset-claims", outcome, (value, here) => human.claimsReset(value, here));
		});

	const issue = program
		.command("issue")
		.description("create, list, read and edit a project's issues");

	issue
		.command("list")
		.description("the project's issues by readable number, with their problems")
		.option(
			"--status <status>",
			"keep these statuses, states of the project's workflow (todo, in_progress, review, done, canceled unless it has another; or their labels); repeat or separate with commas",
			(value: string, previous: string[]) => [...previous, value],
			[] as string[],
		)
		.option("--blocked", "keep only blocked issues")
		.option("--limit <n>", `show at most this many issues (1 to ${LIST_PAGE_MAX}); default all`)
		.option("--cursor <c>", "go on from an earlier page: its next cursor, with the same filters")
		.action(async (_options: unknown, command: Command) => {
			ran = "issue.list";
			const {
				project: chosen,
				status,
				blocked,
				...paging
			} = command.optsWithGlobals<{
				project?: string;
				status: string[];
				blocked?: true;
				limit?: string;
				cursor?: string;
			}>();
			const page = pageOf(paging);
			if (page === null) return;
			const outcome = await io.api.listIssues({
				scope: scopeOf(io.cwd, chosen),
				...(status.length === 0 ? {} : { status }),
				...(blocked === true ? { blocked: true } : {}),
				...page,
			});
			report("issue.list", outcome, (value, here) => human.issueList(value, here));
		});

	issue
		.command("ready")
		.description(
			"the issues free to take, in order: valid, in an unstarted state (todo, or ready), not blocked, no prerequisite left and no live claim",
		)
		.option(
			"--limit <n>",
			`show at most this many issues (1 to ${READY_PAGE_MAX}); default ${READY_PAGE_DEFAULT}`,
		)
		.option("--cursor <c>", "go on from an earlier page: its next cursor")
		.action(async (_options: unknown, command: Command) => {
			ran = "issue.ready";
			const { project: chosen, ...paging } = command.optsWithGlobals<{
				project?: string;
				limit?: string;
				cursor?: string;
			}>();
			const page = pageOf(paging);
			if (page === null) return;
			const outcome = await io.api.readyIssues({ scope: scopeOf(io.cwd, chosen), ...page });
			report("issue.ready", outcome, (value, here) => human.readyList(value, here));
		});

	issue
		.command("show <ref>")
		.description(
			"one issue by readable ID (ATL-42) or UID: its fields, body, revision and problems",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			ran = "issue.show";
			const { project: chosen } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await io.api.showIssue({ scope: scopeOf(io.cwd, chosen), ref });
			report("issue.show", outcome, (value, here) => human.issueShow(value, here));
		});

	const collect = (value: string, previous: string[]): string[] => [...previous, value];
	issue
		.command("create")
		.description(
			"create an issue with the next readable ID: .shipfr/issues/<id>-<slug>.md, in the workflow's first state (todo) unless given",
		)
		.option("--title <title>", "the title (required)")
		.option(
			"--status <status>",
			"a state of the project's workflow (shipfr workflow show), by slug or label; its first state by default",
		)
		.option("--priority <priority>", "urgent, high, medium or low")
		.option("--assignee <name>", "the person or agent the issue is assigned to")
		.option("--labels <labels>", "labels, separated with commas")
		.option(
			"--estimate <estimate>",
			'a number and a unit: points, hours or days, such as "3 points"',
		)
		.option("--due <date>", "the due date, YYYY-MM-DD")
		.option("--body-file <path>", "the body: this file's text, or standard input with -")
		.option(
			"--ac <text>",
			"an acceptance criterion, one line; repeat for more (written as AC-1, AC-2, ...)",
			collect,
			[] as string[],
		)
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.action(async (_options: unknown, command: Command) => {
			ran = "issue.create";
			const options = command.optsWithGlobals<CreateOptions>();
			if (options.title === undefined) {
				return usage('issue create needs --title, such as --title "Add email sign-in".');
			}
			let labels: string[] | undefined;
			if (options.labels !== undefined) {
				if (options.labels.trim() === "") {
					return usage("Give at least one label with --labels, or leave it out.");
				}
				const list = labelList([options.labels], "--labels");
				if (typeof list === "string") return usage(list);
				labels = list;
			}
			let estimate: { value: number; unit: string } | undefined;
			if (options.estimate !== undefined) {
				const parsed = parseEstimate(options.estimate);
				if (typeof parsed === "string") return usage(parsed);
				estimate = parsed;
			}
			let body: string | undefined;
			if (options.bodyFile !== undefined) {
				const read = await readBody(io, "issue create --title T", options.bodyFile);
				if (!read.ok) return fail("issue.create", read.error);
				body = read.body;
			}
			const outcome = await io.api.createIssue({
				scope: scopeOf(io.cwd, options.project),
				title: options.title,
				...(options.status === undefined ? {} : { status: options.status }),
				...(options.priority === undefined ? {} : { priority: options.priority }),
				...(options.assignee === undefined ? {} : { assignee: options.assignee }),
				...(labels === undefined ? {} : { labels }),
				...(estimate === undefined ? {} : { estimate }),
				...(options.due === undefined ? {} : { due: options.due }),
				...(body === undefined ? {} : { body }),
				...(options.ac.length === 0 ? {} : { acceptance_criteria: options.ac }),
				...keyOf(options),
			});
			report("issue.create", keyedHint(outcome, options), (value, here) =>
				human.issueCreate(value, here),
			);
		});

	issue
		.command("edit <ref>")
		.description(
			"change an issue by readable ID or UID, several fields in one write; only the changed values' bytes are written",
		)
		.option("--title <title>", "the new title")
		.option(
			"--status <status>",
			"the new status: a state of the project's workflow (shipfr workflow show), by slug or label",
		)
		.option("--priority <priority>", "the new priority: urgent, high, medium or low")
		.option("--assignee <name>", "the person or agent the issue is assigned to")
		.option(
			"--add-label <labels>",
			"add labels at the end; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--remove-label <labels>",
			"remove labels; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option("--labels <labels>", "replace the whole list of labels, separated with commas")
		.option(
			"--add-doc <path>",
			"link a document by its path from doc list (relative to the project root); repeat for more",
			collect,
			[] as string[],
		)
		.option(
			"--remove-doc <path>",
			"remove a link to a document, even one that no longer resolves; repeat for more",
			collect,
			[] as string[],
		)
		.option(
			"--estimate <estimate>",
			'a number and a unit: points, hours or days, such as "3 points"',
		)
		.option("--due <date>", "the due date, YYYY-MM-DD")
		.option(
			"--body-file <path>",
			"replace the body with this file's text, or standard input with -",
		)
		.option(
			"--clear <fields>",
			"clear priority, assignee, labels, documents, estimate or due (the file gets null); repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--expected-revision <revision>",
			"edit only if the file still has this revision (as issue show prints it); alone, only check it",
		)
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.option(
			"--actor <name>",
			"whose claim the edit is made under (default: SHIPFR_ACTOR, else your user name); on a claimed issue only the holder may change the status",
		)
		.option(
			"--check",
			"with --status, only check the move against the workflow and write nothing (as issue move --check)",
		)
		.option(
			"--override",
			"with --status and --reason, skip the workflow's transition and gates (never the claim, the revision or the file's checks)",
		)
		.option("--reason <text>", "why you override, one line; recorded in the result and the event")
		.action(async (ref: string, _options: unknown, command: Command) => {
			ran = "issue.edit";
			const options = command.optsWithGlobals<EditOptions>();
			const fields = editFields(options);
			if (typeof fields === "string") return usage(fields);
			const moveOptions = moveOptionsOf(options, "issue edit ATL-42 --status review");
			if (typeof moveOptions === "string") return usage(moveOptions);
			let body: string | undefined;
			if (options.bodyFile !== undefined) {
				const read = await readBody(io, `issue edit ${ref}`, options.bodyFile);
				if (!read.ok) return fail("issue.edit", read.error);
				body = read.body;
			}
			// With only --expected-revision it checks the revision and changes nothing (which also clears an
			// interrupted write's block, SHIP-67).
			const none = Object.keys(fields).length === 0 && body === undefined;
			if (none && options.expectedRevision === undefined) {
				return usage(
					"issue edit needs a change: --title, --status, --priority, --assignee, --add-label, --remove-label, --labels, --add-doc, --remove-doc, --estimate, --due, --body-file or --clear, such as --status in_progress; or only --expected-revision to check it.",
				);
			}
			// A new body may check or uncheck a criterion, which the holder's claim protects (ADR 0012).
			const holder = await editHolder(fields, options, body !== undefined);
			if (holder !== null && !holder.ok) return fail("issue.edit", holder.error);
			const outcome = await io.api.editIssue({
				scope: scopeOf(io.cwd, options.project),
				ref,
				...(holder === null ? {} : holder.value),
				...fields,
				...(body === undefined ? {} : { body }),
				...moveOptions,
				...(options.expectedRevision === undefined
					? {}
					: { expected_revision: options.expectedRevision }),
				...keyOf(options),
			});
			report("issue.edit", keyedHint(outcome, options), (value, here) =>
				// A plain status change prints as any edit; a check or an override says what it did.
				value.move === undefined || (!value.move.check && value.move.override === null)
					? human.issueEdit(value, here)
					: human.issueMove(value, here),
			);
		});

	// Moves (SHIP-82, ADR 0012 Moves and gates): the status only, through the same edit and the same rule.
	issue
		.command("move <ref>")
		.description(
			"move an issue to another state of its workflow; a refused move lists every reason and writes nothing",
		)
		.option(
			"--to <state>",
			"the state to move to, by slug or label (shipfr workflow show lists them)",
		)
		.option(
			"--check",
			"only check the move and write nothing: the same reasons, or that it can move",
		)
		.option(
			"--override",
			"with --reason, skip the workflow's transition and gates (never the claim, the revision or the file's checks)",
		)
		.option("--reason <text>", "why you override, one line; recorded in the result and the event")
		.option(
			"--expected-revision <revision>",
			"move only if the file still has this revision (as issue show prints it)",
		)
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.option(
			"--actor <name>",
			"whose claim the move is made under (default: SHIPFR_ACTOR, else your user name); a gate may need your live claim",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			ran = "issue.move";
			const options = command.optsWithGlobals<MoveOptions>();
			if (options.to === undefined) {
				return usage("issue move needs --to, such as --to in_progress.");
			}
			const moveOptions = moveOptionsOf(options, "issue move ATL-42 --to review");
			if (typeof moveOptions === "string") return usage(moveOptions);
			const holder = await editHolder({ status: options.to }, options);
			if (holder !== null && !holder.ok) return fail("issue.move", holder.error);
			const outcome = await io.api.editIssue({
				scope: scopeOf(io.cwd, options.project),
				ref,
				...(holder === null ? {} : holder.value),
				status: options.to,
				...moveOptions,
				...(options.expectedRevision === undefined
					? {}
					: { expected_revision: options.expectedRevision }),
				...keyOf(options),
			});
			report("issue.move", keyedHint(outcome, options), (value, here) =>
				human.issueMove(value, here),
			);
		});

	// Blocks (SHIP-83, ADR 0012): the blocked keys only, through the same edit, so the status is kept.
	const BLOCK_WRITE_OPTIONS = [
		[
			"--expected-revision <revision>",
			"write only if the file still has this revision (as issue show prints it)",
		],
		[
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		],
		[
			"--actor <name>",
			"whose claim it is done under (default: SHIPFR_ACTOR, else your user name); on a claimed issue only the holder may",
		],
	] as const;
	const writeBlock = async (
		name: "issue.block" | "issue.unblock",
		ref: string,
		fields: EditFields,
		options: BlockOptions,
	): Promise<void> => {
		const holder = await editHolder(fields, options);
		if (holder !== null && !holder.ok) return fail(name, holder.error);
		const outcome = await io.api.editIssue({
			scope: scopeOf(io.cwd, options.project),
			ref,
			...(holder === null ? {} : holder.value),
			...fields,
			...(options.expectedRevision === undefined
				? {}
				: { expected_revision: options.expectedRevision }),
			...keyOf(options),
		});
		report(name, keyedHint(outcome, options), (value, here) =>
			human.issueBlock(value, name === "issue.block", here),
		);
	};
	const blockCommand = issue
		.command("block <ref>")
		.description(
			"mark an issue blocked, keeping its status: why (--type), a note (--reason), what unblocks it (--next) and who acts (--owner)",
		)
		.option("--type <type>", "prerequisite, decision, environment, external or conflict (required)")
		.option("--reason <note>", "why it is blocked, one line (required)")
		.option("--next <action>", "what unblocks it, one line (required)")
		.option("--owner <name>", "who acts next, a person or an agent");
	for (const [flags, text] of BLOCK_WRITE_OPTIONS) blockCommand.option(flags, text);
	blockCommand.action(async (ref: string, _options: unknown, command: Command) => {
		ran = "issue.block";
		const options = command.optsWithGlobals<BlockOptions>();
		const missing = (
			[
				["--type", options.type],
				["--reason", options.reason],
				["--next", options.next],
			] as const
		)
			.filter(([, value]) => value === undefined)
			.map(([name]) => name);
		if (missing.length > 0) {
			return usage(
				`issue block needs ${missing.join(", ")}: such as --type decision --reason "Which provider sends email?" --next "Dana picks one".`,
			);
		}
		const fields: EditFields = {
			blocked: true,
			blocked_type: options.type ?? null,
			blocked_reason: options.reason ?? null,
			blocked_next_action: options.next ?? null,
			...(options.owner === undefined ? {} : { blocked_owner: options.owner }),
		};
		await writeBlock("issue.block", ref, fields, options);
	});
	const unblockCommand = issue
		.command("unblock <ref>")
		.description(
			"clear an issue's block, keeping its status: blocked becomes false, its type, note, owner and next action null",
		);
	for (const [flags, text] of BLOCK_WRITE_OPTIONS) unblockCommand.option(flags, text);
	unblockCommand.action(async (ref: string, _options: unknown, command: Command) => {
		ran = "issue.unblock";
		const options = command.optsWithGlobals<BlockOptions>();
		await writeBlock("issue.unblock", ref, { blocked: false }, options);
	});
	// Dependencies (SHIP-76, SHIP-77, ADR 0001): only `blocked_by`, through the same edit; not claim-protected.
	const dep = issue
		.command("dep")
		.description("say which issues an issue waits on, in the same project (blocked_by)");
	const writeDep = async (
		name: "issue.dep.add" | "issue.dep.remove",
		ref: string,
		on: readonly string[],
		options: DepOptions,
	): Promise<void> => {
		const outcome = await io.api.editIssue({
			scope: scopeOf(io.cwd, options.project),
			ref,
			...(name === "issue.dep.add" ? { add_blocked_by: on } : { remove_blocked_by: on }),
			...(options.expectedRevision === undefined
				? {}
				: { expected_revision: options.expectedRevision }),
			...keyOf(options),
		});
		report(name, keyedHint(outcome, options), (value, here) =>
			human.issueDep(value, name === "issue.dep.add", here),
		);
	};
	const DEP_WRITE_OPTIONS = BLOCK_WRITE_OPTIONS.slice(0, 2);
	const depAdd = dep
		.command("add <ref> <on...>")
		.description(
			"record that <ref> waits on each issue named (readable IDs or UIDs); a cycle or another project's issue is refused",
		);
	for (const [flags, text] of DEP_WRITE_OPTIONS) depAdd.option(flags, text);
	depAdd.action(async (ref: string, on: string[], _options: unknown, command: Command) => {
		ran = "issue.dep.add";
		await writeDep("issue.dep.add", ref, on, command.optsWithGlobals<DepOptions>());
	});
	const depRemove = dep
		.command("remove <ref> <on...>")
		.description(
			"<ref> no longer waits on each issue named (readable IDs, or UIDs as stored, so a broken entry can go)",
		);
	for (const [flags, text] of DEP_WRITE_OPTIONS) depRemove.option(flags, text);
	depRemove.action(async (ref: string, on: string[], _options: unknown, command: Command) => {
		ran = "issue.dep.remove";
		await writeDep("issue.dep.remove", ref, on, command.optsWithGlobals<DepOptions>());
	});
	// Acceptance criteria and Definition of Done (SHIP-84, ADR 0012): items in the body, through the same edit.
	const writeCriteria = async (
		name: CommandName,
		ref: string,
		criteria: {
			section: CriteriaSection;
			action: CriteriaAction;
			ids?: string[];
			texts?: string[];
		},
		options: BlockOptions,
	): Promise<void> => {
		// Checking and unchecking go under the actor's claim; adding and removing need none.
		const checks = criteria.action === "check" || criteria.action === "uncheck";
		const holder = await editHolder({}, options, checks);
		if (holder !== null && !holder.ok) return fail(name, holder.error);
		const outcome = await io.api.editIssue({
			scope: scopeOf(io.cwd, options.project),
			ref,
			...(holder === null ? {} : holder.value),
			criteria,
			...(options.expectedRevision === undefined
				? {}
				: { expected_revision: options.expectedRevision }),
			...keyOf(options),
		});
		report(name, keyedHint(outcome, options), (value, here) => human.issueCriteria(value, here));
	};
	for (const [kind, section, what] of [
		["ac", "acceptance_criteria", "acceptance criteria"],
		["dod", "definition_of_done", "Definition of Done items"],
	] as const) {
		const prefix = CRITERIA_PREFIX[section];
		const group = issue
			.command(kind)
			.description(
				`add, check, uncheck or remove an issue's ${what} (${prefix}-1, ${prefix}-2, ...); issue show lists them`,
			);
		const add = group
			.command("add <ref> <texts...>")
			.description(
				`add ${what}, one per argument, numbered after the highest ${prefix} ID (removed ones included)`,
			);
		for (const [flags, text] of BLOCK_WRITE_OPTIONS.slice(0, 2)) add.option(flags, text);
		add.action(async (ref: string, texts: string[], _options: unknown, command: Command) => {
			const name: CommandName = `issue.${kind}.add`;
			ran = name;
			await writeCriteria(
				name,
				ref,
				{ section, action: "add", texts },
				command.optsWithGlobals<BlockOptions>(),
			);
		});
		for (const [action, description] of [
			["check", `check ${what} by ID (${prefix}-2, or 2): checked is self-reported, not evidence`],
			["uncheck", `uncheck ${what} by ID`],
			["remove", `remove ${what} by ID: the text is struck through and the ID is never reused`],
		] as const) {
			const sub = group.command(`${action} <ref> <ids...>`).description(description);
			const options = action === "remove" ? BLOCK_WRITE_OPTIONS.slice(0, 2) : BLOCK_WRITE_OPTIONS;
			for (const [flags, text] of options) sub.option(flags, text);
			sub.action(async (ref: string, ids: string[], _options: unknown, command: Command) => {
				const name: CommandName = `issue.${kind}.${action}`;
				ran = name;
				// A bare number is the section's ID: `2` is AC-2 under `issue ac`.
				const named = ids.map((id) => (/^\d+$/.test(id.trim()) ? `${prefix}-${id.trim()}` : id));
				await writeCriteria(
					name,
					ref,
					{ section, action, ids: named },
					command.optsWithGlobals<BlockOptions>(),
				);
			});
		}
	}
	// Documentation (SHIP-13.2, ADR 0010): mounts in the descriptor; documents stay where they are and are only read.
	const doc = program
		.command("doc")
		.description("mount a project's documentation where it is, and read it");

	doc
		.command("list")
		.description("the project's mounts and every document under them, by path")
		.option("--mount <key>", "only this mount's documents")
		.option("--limit <n>", `show at most this many documents (1 to ${LIST_PAGE_MAX}); default all`)
		.option("--cursor <c>", "go on from an earlier page: its next cursor, with the same mount")
		.action(async (_options: unknown, command: Command) => {
			ran = "doc.list";
			const {
				project: chosen,
				mount,
				...paging
			} = command.optsWithGlobals<{
				project?: string;
				mount?: string;
				limit?: string;
				cursor?: string;
			}>();
			const page = pageOf(paging);
			if (page === null) return;
			const outcome = await io.api.listDocs({
				scope: scopeOf(io.cwd, chosen),
				...(mount === undefined ? {} : { mount }),
				...page,
			});
			report("doc.list", outcome, (value, here) => human.docList(value, here));
		});

	doc
		.command("show <path>")
		.description("one document by its path from the project root, as doc list shows it")
		.action(async (path: string, _options: unknown, command: Command) => {
			ran = "doc.show";
			const { project: chosen } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await io.api.showDoc({ scope: scopeOf(io.cwd, chosen), path });
			report("doc.show", outcome, (value, here) => human.docShow(value, here));
		});

	doc
		.command("mount <path>")
		.description(
			"mount a folder, the project root (.) or a Markdown file, relative to the project root, in .shipfr/project.md",
		)
		.option("--key <key>", "the mount's key (default: from the path, such as docs or readme)")
		.option(
			"--exclude <pattern>",
			"leave out matching paths, relative to the mount (* ? and **); repeat for more",
			collect,
			[] as string[],
		)
		.option("--landing <path>", "the mount's landing page, a document relative to the mount")
		.option(
			"--expected-revision <revision>",
			"write only if the descriptor still has this revision",
		)
		.option(
			"--idempotency-key <key>",
			"run it again safely with the same key: it is applied at most once",
		)
		.action(async (path: string, _options: unknown, command: Command) => {
			ran = "doc.mount";
			const options = command.optsWithGlobals<MountOptions>();
			const outcome = await io.api.mountDocs({
				scope: scopeOf(io.cwd, options.project),
				path,
				...(options.key === undefined ? {} : { key: options.key }),
				...(options.exclude.length === 0 ? {} : { exclude: options.exclude }),
				...(options.landing === undefined ? {} : { landing: options.landing }),
				...(options.expectedRevision === undefined
					? {}
					: { expected_revision: options.expectedRevision }),
				...keyOf(options),
			});
			report("doc.mount", keyedHint(outcome, options), (value, here) =>
				human.docMount(value, here),
			);
		});

	doc
		.command("unmount <key>")
		.description("remove a mount from .shipfr/project.md; its files are not touched")
		.option(
			"--expected-revision <revision>",
			"write only if the descriptor still has this revision",
		)
		.option(
			"--idempotency-key <key>",
			"run it again safely with the same key: it is applied at most once",
		)
		.action(async (key: string, _options: unknown, command: Command) => {
			ran = "doc.unmount";
			const options = command.optsWithGlobals<Omit<MountOptions, "exclude">>();
			const outcome = await io.api.unmountDocs({
				scope: scopeOf(io.cwd, options.project),
				key,
				...(options.expectedRevision === undefined
					? {}
					: { expected_revision: options.expectedRevision }),
				...keyOf(options),
			});
			report("doc.unmount", keyedHint(outcome, options), (value, here) =>
				human.docMount(value, here),
			);
		});

	// Workflows (SHIP-79 to SHIP-81, ADR 0012): the project's states, from a preset or a file in .shipfr/workflows/.
	// A workflow file is read as data; nothing it names is ever run (SHIP-106).
	const workflow = program
		.command("workflow")
		.description("the project's workflow: its states, categories, transitions and gates");

	workflow
		.command("show")
		.description("the project's workflow and its states, in workflow order")
		.action(async (_options: unknown, command: Command) => {
			ran = "workflow.show";
			const { project: chosen } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await io.api.showWorkflow({ scope: scopeOf(io.cwd, chosen) });
			report("workflow.show", outcome, (value, here) => human.workflowShow(value, here));
		});

	workflow
		.command("validate [workflow]")
		.description(
			"check the project's workflow, or simple, software or a file in .shipfr/workflows/ (such as delivery.md), without choosing it",
		)
		.action(async (name: string | undefined, _options: unknown, command: Command) => {
			ran = "workflow.validate";
			const { project: chosen } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await io.api.validateWorkflow({
				scope: scopeOf(io.cwd, chosen),
				...(name === undefined ? {} : { workflow: name }),
			});
			report("workflow.validate", outcome, (value, here) => human.workflowValidate(value, here));
		});

	workflow
		.command("use <workflow>")
		.description(
			"choose the project's workflow: simple, software or a file in .shipfr/workflows/ (such as delivery.md); writes only .shipfr/project.md",
		)
		.option(
			"--map <old=new>",
			"move issues in a status the new workflow lacks to one of its states, such as --map todo=ready; repeat for more",
			collect,
			[] as string[],
		)
		.option(
			"--expected-revision <revision>",
			"write only if the descriptor still has this revision",
		)
		.option(
			"--idempotency-key <key>",
			"run it again safely with the same key: it is applied at most once",
		)
		.option(
			"--actor <name>",
			"whose claims moving issues with --map is done under (default: SHIPFR_ACTOR, else your user name)",
		)
		.action(async (name: string, _options: unknown, command: Command) => {
			ran = "workflow.use";
			const options = command.optsWithGlobals<WorkflowUseOptions>();
			const map: Record<string, string> = {};
			for (const pair of options.map) {
				const at = pair.indexOf("=");
				const from = at === -1 ? "" : pair.slice(0, at).trim();
				const to = at === -1 ? "" : pair.slice(at + 1).trim();
				if (from === "" || to === "") {
					return usage(
						`--map ${pair}: give the old status and a new state, such as --map todo=ready.`,
					);
				}
				if (Object.hasOwn(map, from)) return usage(`--map names ${from} twice.`);
				map[from] = to;
			}
			const mapped = Object.keys(map).length > 0;
			const holder = mapped ? await editHolder({ status: "" }, options) : null;
			if (holder !== null && !holder.ok) return fail("workflow.use", holder.error);
			const outcome = await io.api.useWorkflow({
				scope: scopeOf(io.cwd, options.project),
				workflow: name,
				...(mapped ? { map } : {}),
				...(holder === null ? {} : holder.value),
				...(options.expectedRevision === undefined
					? {}
					: { expected_revision: options.expectedRevision }),
				...keyOf(options),
			});
			report("workflow.use", keyedHint(outcome, options), (value, here) =>
				human.workflowUse(value, here),
			);
		});

	// Claims (SHIP-37, SHIP-38): a lease on an issue for one holder. The CLI's holder is the actor: its commands share
	// one token, kept in the data folder and never shown, so each agent on the CLI needs its own actor.
	const holderOf = async (
		command: CommandName,
		options: ClaimOptions,
	): Promise<{ token: string; actor: string; via: string } | null> => {
		const actor = actorOf(options);
		if (actor === null) {
			usage(NO_ACTOR);
			return null;
		}
		const token = await io.holders.tokenFor(actor);
		if (!token.ok) {
			fail(command, token.error);
			return null;
		}
		return { token: token.value, actor, via: "cli" };
	};
	/**
	 * The claim an edit is made under (SHIP-39): the actor's own token, sent only when the edit sets a field a claim
	 * protects (or `fenced` says it may check or uncheck a criterion, ADR 0012) and the actor has claimed before; never
	 * created by an edit.
	 */
	const editHolder = async (
		fields: Readonly<Record<string, unknown>>,
		options: { readonly actor?: string },
		fenced = false,
	): Promise<Outcome<{ holder: ClaimHolder } | { actor: string }> | null> => {
		if (!fenced && !CLAIM_PROTECTED_FIELDS.some((field) => fields[field] !== undefined))
			return null;
		const actor = actorOf(options);
		if (actor === null) return null;
		const token = await io.holders.existingToken(actor);
		if (!token.ok) return token;
		// An actor that never claimed has no token: it is named only, for the command a refusal's hint gives.
		return {
			ok: true,
			value:
				token.value === null ? { actor } : { holder: { token: token.value, actor, via: "cli" } },
			warnings: [],
		};
	};
	const actorOf = (options: { readonly actor?: string }): string | null =>
		options.actor ?? nonEmpty(io.env.SHIPFR_ACTOR) ?? nonEmpty(io.user) ?? null;
	const leaseOf = (options: ClaimOptions): { lease_minutes?: number } | string => {
		if (options.for === undefined) return {};
		const minutes = parseLease(options.for);
		return minutes === undefined
			? `"${options.for}" is not a lease length: give minutes or hours, such as 30m, 90m or 2h (1 minute to 24 hours).`
			: { lease_minutes: minutes };
	};
	const ACTOR_OPTION = [
		"--actor <name>",
		"who holds the claim, as shown (default: SHIPFR_ACTOR, else your user name); commands by one actor share its claims",
	] as const;
	const LEASE_OPTION = [
		"--for <length>",
		"how long the lease lasts from now, such as 30m or 2h (default 60m; at most 24h)",
	] as const;

	for (const asked of ["claim", "renew"] as const) {
		issue
			.command(`${asked} <ref>`)
			.description(
				asked === "claim"
					? "claim an issue: a lease that tells others you are working on it (a claim you hold is renewed)"
					: "renew your claim on an issue before its lease ends",
			)
			.option(...LEASE_OPTION)
			.option(...ACTOR_OPTION)
			.action(async (ref: string, _options: unknown, command: Command) => {
				const name: CommandName = asked === "claim" ? "issue.claim" : "issue.renew";
				ran = name;
				const options = command.optsWithGlobals<ClaimOptions>();
				const lease = leaseOf(options);
				if (typeof lease === "string") return usage(lease);
				const holder = await holderOf(name, options);
				if (holder === null) return;
				const input = { scope: scopeOf(io.cwd, options.project), ref, holder, ...lease };
				const outcome =
					asked === "claim" ? await io.api.claimIssue(input) : await io.api.renewClaim(input);
				report(name, outcome, (value, here) => human.issueClaim(value, asked, here));
			});
	}

	issue
		.command("release <ref>")
		.description("end your claim on an issue, so others can take it")
		.option(...ACTOR_OPTION)
		.action(async (ref: string, _options: unknown, command: Command) => {
			ran = "issue.release";
			const options = command.optsWithGlobals<ClaimOptions>();
			const holder = await holderOf("issue.release", options);
			if (holder === null) return;
			const outcome = await io.api.releaseClaim({
				scope: scopeOf(io.cwd, options.project),
				ref,
				holder,
			});
			report("issue.release", outcome, (value, here) => human.issueClaim(value, "release", here));
		});

	issue
		.command("revoke <ref>")
		.description(
			"end anyone's claim on an issue: take it back from an agent that stopped or is stuck",
		)
		.option(
			"--actor <name>",
			"who revokes it, as recorded (default: SHIPFR_ACTOR, else your user name)",
		)
		.action(async (ref: string, _options: unknown, command: Command) => {
			ran = "issue.revoke";
			const options = command.optsWithGlobals<ClaimOptions>();
			const actor = actorOf(options);
			if (actor === null) return usage(NO_ACTOR);
			const outcome = await io.api.revokeClaim({
				scope: scopeOf(io.cwd, options.project),
				ref,
				actor,
			});
			report("issue.revoke", outcome, (value, here) => human.issueClaim(value, "revoke", here));
		});

	// Next (ADR 0013): the first ready issue; with --claim, picked and claimed in one step, so two agents never get
	// the same one. `shipfr next` is the same command.
	const next = (parent: Command, name: string): void => {
		parent
			.command(name)
			.description(
				"the next issue to start: the first of issue ready; with --claim, claim it in the same step so no one else gets it",
			)
			.option("--claim", "claim it for you in the same step (the status is unchanged)")
			.option(...LEASE_OPTION)
			.option(...ACTOR_OPTION)
			.option(
				"--idempotency-key <key>",
				"with --claim, claim at most once: running it again with the same key returns the same issue",
			)
			.action(async (_options: unknown, command: Command) => {
				ran = "issue.next";
				const options = command.optsWithGlobals<
					ClaimOptions & { claim?: boolean; idempotencyKey?: string }
				>();
				const lease = leaseOf(options);
				if (typeof lease === "string") return usage(lease);
				let holder: ClaimHolder | undefined;
				if (options.claim === true) {
					const made = await holderOf("issue.next", options);
					if (made === null) return;
					holder = made;
				}
				const outcome = await io.api.nextIssue({
					scope: scopeOf(io.cwd, options.project),
					...(options.claim === true ? { claim: true } : {}),
					...(holder === undefined ? {} : { holder }),
					...lease,
					...keyOf(options),
				});
				report("issue.next", outcome, (value, here) => human.nextIssue(value, here));
			});
	};
	next(issue, "next");
	next(program, "next");

	program
		.command("search <query...>")
		.description(
			"find issues and documents by their words, an ID (ATL-42) or a path, in the project you are in (or every project outside one)",
		)
		.option("--all", "search every registered project")
		.option("--limit <n>", "how many hits to show (1 to 100, default 20)")
		.option("--offset <n>", "skip this many hits, for the next page")
		.action(async (words: string[], _options: unknown, command: Command) => {
			ran = "search";
			const options = command.optsWithGlobals<{
				project?: string;
				all?: boolean;
				limit?: string;
				offset?: string;
			}>();
			const limit = wholeNumber(options.limit, "--limit");
			const offset = wholeNumber(options.offset, "--offset");
			if (limit === null || offset === null) return;
			const outcome = await io.api.search({
				scope: scopeOf(io.cwd, options.project),
				query: words.join(" "),
				...(options.all === true ? { all: true } : {}),
				...(limit === undefined ? {} : { limit }),
				...(offset === undefined ? {} : { offset }),
			});
			report("search", outcome, (value, here) => human.searchResult(value, here));
		});

	const index = program
		.command("index")
		.description("the search index: a copy of the projects' text that ShipFR can always rebuild");

	index
		.command("status")
		.description("how current the search index is for each project (or --project's)")
		.action(async (_options: unknown, command: Command) => {
			ran = "index.status";
			const { project: chosen } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await io.api.indexStatus({ scope: scopeOf(io.cwd, chosen) });
			report("index.status", outcome, (value, here) => human.indexStatus(value, here));
		});

	index
		.command("rebuild")
		.description("empty the search index (or --project's part) and build it again from the files")
		.action(async (_options: unknown, command: Command) => {
			ran = "index.rebuild";
			const { project: chosen } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await io.api.rebuildIndex({ scope: scopeOf(io.cwd, chosen) });
			report("index.rebuild", outcome, (value, here) => human.indexRebuild(value, here));
		});

	program
		.command("workspace")
		.description("the data folder, the registry and how many projects it holds")
		.action(async () => {
			report("workspace", await io.api.workspace(), (value, here) => human.workspace(value, here));
		});

	program
		.command("open")
		.description(
			"open ShipFR in your browser, signed in, on the project you are in (starts the service if needed)",
		)
		.option("--no-browser", "print the one-time sign-in link instead of opening a browser")
		.action(async (_options: unknown, command: Command) => {
			ran = "open";
			const options = command.optsWithGlobals<{ browser: boolean; project?: string }>();
			const outcome = await io.service.open({ scope: scopeOf(io.cwd, options.project) });
			if (!outcome.ok || !options.browser) {
				return report("open", outcome, (value, here) => human.webOpen(value, here));
			}
			const opened = await io.browser.open(outcome.value.url);
			report(
				"open",
				{
					ok: true,
					value: { ...outcome.value, opened },
					warnings: opened
						? outcome.warnings
						: [
								...outcome.warnings,
								{
									code: "browser.open_failed",
									severity: "warning",
									message: "No browser could be started; open the link above yourself.",
								},
							],
				},
				(value, here) => human.webOpen(value, here),
			);
		});

	const service = program
		.command("service")
		.description("run the local ShipFR service that commands, agents and the browser share");

	service
		.command("start")
		.description(
			"start the service in the background (one per user and data folder), or report the one running",
		)
		.option("--port <port>", "the loopback port to listen on (default: a free one the OS picks)")
		.option("--foreground", "run the service in this terminal until it stops")
		.action(async (_options: unknown, command: Command) => {
			ran = "service.start";
			const options = command.optsWithGlobals<{
				port?: string;
				foreground?: true;
				project?: string;
			}>();
			if (options.project !== undefined) return usage("service start takes no --project.");
			let port: number | undefined;
			if (options.port !== undefined) {
				port = parsePort(options.port);
				if (port === undefined) {
					return usage("--port needs a whole number from 1 to 65535, such as --port 4310.");
				}
			}
			const input = port === undefined ? {} : { port };
			const outcome = await (options.foreground === true
				? io.service.serve(input)
				: io.service.start(input));
			report("service.start", outcome, (value, here) => human.serviceStart(value, here));
		});

	service
		.command("status")
		.description("whether the service runs, its pid, address, version and uptime")
		.action(async (_options: unknown, command: Command) => {
			ran = "service.status";
			if (command.optsWithGlobals<{ project?: string }>().project !== undefined) {
				return usage("service status takes no --project.");
			}
			report("service.status", await io.service.status(), (value) =>
				human.serviceStatus(value, ctx),
			);
		});

	service
		.command("stop")
		.description("stop the service; commands then run in-process again")
		.action(async (_options: unknown, command: Command) => {
			ran = "service.stop";
			if (command.optsWithGlobals<{ project?: string }>().project !== undefined) {
				return usage("service stop takes no --project.");
			}
			report("service.stop", await io.service.stop(), (value, here) =>
				human.serviceStop(value, here),
			);
		});

	program
		.command("mcp")
		.description("serve ShipFR to coding agents over the Model Context Protocol")
		.command("start")
		.description(
			"serve MCP on standard input and output, through the local service (started when none runs)",
		)
		.option(
			"--actor <name>",
			"who this agent's claims are shown as (default: SHIPFR_ACTOR, else your user name), such as ship-cl",
		)
		.action(async (_options: unknown, command: Command) => {
			if (wantsJson(io.argv)) {
				return usage("mcp start speaks MCP on stdout and takes no --json.");
			}
			if (command.optsWithGlobals<{ project?: string }>().project !== undefined) {
				return usage(
					"mcp start takes no --project: it serves the folder it runs in, and each tool takes a project.",
				);
			}
			const actor = actorOf(command.optsWithGlobals<ClaimOptions>());
			if (actor === null) return usage(NO_ACTOR);
			const outcome = await io.mcp.serve({ actor });
			if (!outcome.ok) return fail(ran, outcome.error);
			exitCode = EXIT_OK;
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

interface CreateOptions {
	readonly project?: string;
	readonly title?: string;
	readonly status?: string;
	readonly priority?: string;
	readonly assignee?: string;
	readonly labels?: string;
	readonly estimate?: string;
	readonly due?: string;
	readonly bodyFile?: string;
	readonly ac: string[];
	readonly idempotencyKey?: string;
}

interface EditOptions extends MoveFlags {
	readonly project?: string;
	readonly title?: string;
	readonly status?: string;
	readonly priority?: string;
	readonly assignee?: string;
	readonly addLabel: string[];
	readonly removeLabel: string[];
	readonly labels?: string;
	readonly addDoc: string[];
	readonly removeDoc: string[];
	readonly estimate?: string;
	readonly due?: string;
	readonly bodyFile?: string;
	readonly clear: string[];
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

interface MoveFlags {
	readonly check?: boolean;
	readonly override?: boolean;
	readonly reason?: string;
}

interface MoveOptions extends MoveFlags {
	readonly project?: string;
	readonly to?: string;
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

/** `--check`, and `--override` with its `--reason`, as the edit takes them; a usage message when they don't fit. */
function moveOptionsOf(
	options: MoveFlags,
	example: string,
): { check?: true; override?: { reason: string } } | string {
	if (options.override === true && options.reason === undefined) {
		return `--override needs --reason saying why, such as ${example} --override --reason "Reviewed in the meeting".`;
	}
	if (options.reason !== undefined && options.override !== true) {
		return "--reason goes with --override: it says why the workflow's rules are skipped.";
	}
	return {
		...(options.check === true ? { check: true as const } : {}),
		...(options.override === true && options.reason !== undefined
			? { override: { reason: options.reason } }
			: {}),
	};
}

interface BlockOptions {
	readonly project?: string;
	readonly type?: string;
	readonly reason?: string;
	readonly next?: string;
	readonly owner?: string;
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

interface DepOptions {
	readonly project?: string;
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
}

interface MountOptions {
	readonly project?: string;
	readonly key?: string;
	readonly exclude: string[];
	readonly landing?: string;
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
}

interface WorkflowUseOptions {
	readonly project?: string;
	readonly map: string[];
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

interface ClaimOptions {
	readonly project?: string;
	readonly actor?: string;
	readonly for?: string;
}

const NO_ACTOR =
	"No actor for the claim: give --actor <name> or set SHIPFR_ACTOR, such as --actor ship-cl.";

function nonEmpty(value: string | undefined): string | undefined {
	return value === undefined || value === "" ? undefined : value;
}

/** A lease length: `30m`, `2h`, or a bare number of minutes. */
function parseLease(text: string): number | undefined {
	const match = /^(\d{1,5})\s*(m|min|minutes?|h|hours?)?$/i.exec(text.trim());
	if (match === null) return undefined;
	const value = Number(match[1]);
	return (match[2] ?? "m").toLowerCase().startsWith("h") ? value * 60 : value;
}

/** The idempotency key a write was given, as its input field. */
function keyOf(options: { readonly idempotencyKey?: string }): { idempotency_key?: string } {
	return options.idempotencyKey === undefined ? {} : { idempotency_key: options.idempotencyKey };
}

/**
 * A keyed write whose answer was lost can simply be run again: the key applies it at most once. The CLI doesn't
 * resend it itself; the hint says so.
 */
function keyedHint<T>(
	outcome: Outcome<T>,
	options: { readonly idempotencyKey?: string },
): Outcome<T> {
	if (outcome.ok || options.idempotencyKey === undefined) return outcome;
	if (outcome.error.code !== "service.unavailable" || outcome.error.details?.sent !== true) {
		return outcome;
	}
	return {
		ok: false,
		error: {
			...outcome.error,
			hint: "Run the same command again with the same --idempotency-key: it is applied at most once, and a repeat prints the first result.",
		},
	};
}

type EditFields = Omit<EditIssueInput, "scope" | "ref" | "expected_revision" | "body">;

/**
 * The fields `--clear` may name. The title and status are required, so they can only be changed; the blocked keys
 * change only with `issue block` and `unblock`, and dependencies only with `issue dep`.
 */
type Clearable = Exclude<
	EditableField,
	| "title"
	| "status"
	| "body"
	| "blocked_by"
	| "blocked"
	| "blocked_type"
	| "blocked_reason"
	| "blocked_owner"
	| "blocked_next_action"
>;
const CLEARABLE: readonly Clearable[] = [
	"priority",
	"assignee",
	"labels",
	"documents",
	"estimate",
	"due",
];

/** The options that set each clearable field, for the set-and-clear usage error. */
const SETS: Readonly<Record<Clearable, (options: EditOptions) => boolean>> = {
	priority: (o) => o.priority !== undefined,
	assignee: (o) => o.assignee !== undefined,
	labels: (o) => o.labels !== undefined || o.addLabel.length > 0 || o.removeLabel.length > 0,
	documents: (o) => o.addDoc.length > 0 || o.removeDoc.length > 0,
	estimate: (o) => o.estimate !== undefined,
	due: (o) => o.due !== undefined,
};

/**
 * The edit's fields from the options, or a usage message. Only the command line's own syntax is checked here; the
 * values' rules (a label given twice, one both added and removed, a unit) are core's.
 */
function editFields(options: EditOptions): EditFields | string {
	const cleared = parseClear(options.clear);
	if (typeof cleared === "string") return cleared;
	const both = cleared.find((field) => SETS[field](options));
	if (both !== undefined) {
		return both === "labels"
			? "Set the labels or clear them, not both."
			: both === "documents"
				? "Link or unlink documents, or clear them, not both."
				: `Set --${both} or clear it, not both.`;
	}
	const add = labelList(options.addLabel, "--add-label");
	if (typeof add === "string") return add;
	const remove = labelList(options.removeLabel, "--remove-label");
	if (typeof remove === "string") return remove;
	let labels: string[] | undefined;
	if (options.labels !== undefined) {
		if (options.labels.trim() === "") {
			return "Give at least one label with --labels, or clear them with --clear labels.";
		}
		const list = labelList([options.labels], "--labels");
		if (typeof list === "string") return list;
		labels = list;
	}
	let estimate: { value: number; unit: string } | undefined;
	if (options.estimate !== undefined) {
		const parsed = parseEstimate(options.estimate);
		if (typeof parsed === "string") return parsed;
		estimate = parsed;
	}
	const fields: { -readonly [K in keyof EditFields]: EditFields[K] } = {};
	if (options.title !== undefined) fields.title = options.title;
	if (options.status !== undefined) fields.status = options.status;
	if (options.priority !== undefined) fields.priority = options.priority;
	if (options.assignee !== undefined) fields.assignee = options.assignee;
	if (labels !== undefined) fields.labels = labels;
	if (add.length > 0) fields.add_labels = add;
	if (remove.length > 0) fields.remove_labels = remove;
	// Paths are passed as given (a file name may hold a comma); core checks each.
	if (options.addDoc.length > 0) fields.add_documents = options.addDoc;
	if (options.removeDoc.length > 0) fields.remove_documents = options.removeDoc;
	if (estimate !== undefined) fields.estimate = estimate;
	if (options.due !== undefined) fields.due = options.due;
	for (const field of cleared) fields[field] = null;
	return fields;
}

/** The labels named by each option, comma-separated or repeated, with spaces around each name trimmed. */
function labelList(values: readonly string[], option: string): string[] | string {
	const labels: string[] = [];
	for (const name of values.flatMap((value) => value.split(",")).map((word) => word.trim())) {
		if (name === "")
			return `${option} needs label names, separated with commas, none of them empty.`;
		labels.push(name);
	}
	return labels;
}

const ESTIMATE = /^(\d+(?:\.\d+)?)\s*([A-Za-z]+)$/;

/** `3 points`, `3points`, `2.5 hours`, `1 day`: a decimal number and a word. The unit and the number's range are core's. */
function parseEstimate(text: string): { value: number; unit: string } | string {
	const match = ESTIMATE.exec(text.trim());
	if (match === null) {
		return `"${text}" is not an estimate: give a number and a unit, such as "3 points", "2.5 hours" or "1 day".`;
	}
	return { value: Number(match[1]), unit: match[2] ?? "" };
}

/** The fields named by each `--clear`, comma-separated or repeated, or a usage message. */
function parseClear(values: readonly string[]): Clearable[] | string {
	const fields: Clearable[] = [];
	for (const word of values.flatMap((value) => value.split(","))) {
		const name = word.trim().toLowerCase();
		if (name === "title" || name === "status") {
			return `An issue's ${name} can't be cleared; give a new one with --${name}.`;
		}
		if (name === "body") {
			return "The body can't be cleared with --clear; give an empty file with --body-file.";
		}
		const field = CLEARABLE.find((f) => f === name);
		if (field === undefined) {
			return `"${word.trim()}" can't be cleared: use ${CLEARABLE.join(", ")}.`;
		}
		if (!fields.includes(field)) fields.push(field);
	}
	return fields;
}

/** The most a body can be: issue files are read up to 1 MiB. */
const MAX_BODY_BYTES = 1024 * 1024;

/**
 * The text of `--body-file`: a file, or standard input for `-` (refused when it is a terminal, so the CLI never
 * waits for typed input). It must be UTF-8; a leading byte order mark is dropped.
 */
async function readBody(
	io: CliIo,
	/** The command as the hint shows it, such as `issue edit ATL-42`. */
	shown: string,
	path: string,
): Promise<{ ok: true; body: string } | { ok: false; error: ShipfrError }> {
	const bad = (message: string, hint?: string): { ok: false; error: ShipfrError } => ({
		ok: false,
		error: {
			code: "invalid_input",
			message,
			...(hint === undefined ? {} : { hint }),
			details: { field: "body", path },
		},
	});
	const from = path === "-" ? "standard input" : path;
	if (path === "-" && io.stdin.isTTY === true) {
		return bad(
			"--body-file - reads the body from standard input, which is a terminal here.",
			`Pipe or redirect the body: shipfr ${shown} --body-file - < notes.md`,
		);
	}
	let bytes: Uint8Array;
	try {
		bytes = path === "-" ? await io.stdin.readAll() : await io.readFile(path);
	} catch (error) {
		return bad(
			`Can't read the body from ${from}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	if (bytes.length > MAX_BODY_BYTES) {
		return bad(
			`The body in ${from} is larger than ${MAX_BODY_BYTES} bytes, the most an issue file can hold.`,
		);
	}
	try {
		return { ok: true, body: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
	} catch {
		return bad(`The body in ${from} is not valid UTF-8 text.`);
	}
}

/** A TCP port from 1 to 65535, written as plain digits. */
function parsePort(text: string): number | undefined {
	if (!/^\d{1,5}$/.test(text)) return undefined;
	const port = Number(text);
	return port >= 1 && port <= 65535 ? port : undefined;
}

function scopeOf(cwd: string, project: string | undefined): { cwd: string; project?: string } {
	return project === undefined ? { cwd } : { cwd, project };
}

/** `shipfr mcp ...`: the first word that isn't an option is `mcp`. */
function isMcp(argv: readonly string[]): boolean {
	const end = argv.indexOf("--");
	const args = end === -1 ? argv : argv.slice(0, end);
	const words = args.filter((arg, i) => !arg.startsWith("-") && args[i - 1] !== "--project");
	return words[0] === "mcp";
}

/** `--json` anywhere before a `--` separator. */
function wantsJson(argv: readonly string[]): boolean {
	const end = argv.indexOf("--");
	return (end === -1 ? argv : argv.slice(0, end)).includes("--json");
}

/** The command a failed parse was for, as far as the arguments name one. */
function commandOf(argv: readonly string[]): CommandName {
	const takesValue = new Set([
		"--project",
		"--key",
		"--name",
		"--title",
		"--status",
		"--priority",
		"--assignee",
		"--due",
		"--add-label",
		"--remove-label",
		"--labels",
		"--estimate",
		"--body-file",
		"--clear",
		"--expected-revision",
		"--idempotency-key",
		"--port",
		"--actor",
		"--for",
		"--type",
		"--reason",
		"--next",
		"--owner",
		"--limit",
		"--offset",
		"--cursor",
		"--map",
	]);
	const words = argv.filter((arg, i) => !arg.startsWith("-") && !takesValue.has(argv[i - 1] ?? ""));
	if (words[0] === "workspace") return "workspace";
	if (words[0] === "open") return "open";
	if (words[0] === "search") return "search";
	if (words[0] === "next") return "issue.next";
	if (words[0] === "index") {
		if (words[1] === "status") return "index.status";
		if (words[1] === "rebuild") return "index.rebuild";
	}
	if (words[0] === "project") {
		if (words[1] === "add") return "project.add";
		if (words[1] === "relocate") return "project.relocate";
		if (words[1] === "list") return "project.list";
		if (words[1] === "show") return "project.show";
		if (words[1] === "reset-claims") return "project.reset-claims";
	}
	if (words[0] === "service") {
		if (words[1] === "start") return "service.start";
		if (words[1] === "status") return "service.status";
		if (words[1] === "stop") return "service.stop";
	}
	if (words[0] === "workflow") {
		if (words[1] === "show") return "workflow.show";
		if (words[1] === "use") return "workflow.use";
		if (words[1] === "validate") return "workflow.validate";
	}
	if (words[0] === "issue") {
		if (words[1] === "list") return "issue.list";
		if (words[1] === "ready") return "issue.ready";
		if (words[1] === "next") return "issue.next";
		if (words[1] === "show") return "issue.show";
		if (words[1] === "edit") return "issue.edit";
		if (words[1] === "block") return "issue.block";
		if (words[1] === "unblock") return "issue.unblock";
		if (words[1] === "dep" && words[2] === "add") return "issue.dep.add";
		if (words[1] === "dep" && words[2] === "remove") return "issue.dep.remove";
		if (words[1] === "create") return "issue.create";
		if (words[1] === "claim") return "issue.claim";
		if (words[1] === "renew") return "issue.renew";
		if (words[1] === "release") return "issue.release";
		if (words[1] === "revoke") return "issue.revoke";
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
