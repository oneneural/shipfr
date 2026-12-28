import {
	type Outcome,
	REQUEST_CLI_WAIT_SECONDS_MAX,
	REQUEST_WAIT_POLL_MS,
	type RequestOptionInput,
	type RequestShow,
	type RequestState,
	type Scope,
} from "@shipfr/contracts";
import type { Command } from "commander";
import { EXIT_WAIT_TIMEOUT } from "../exit-codes.ts";
import * as human from "../human.ts";
import { confirmed, inTerminal, revisionNeeded } from "../revision-read.ts";
import { collect, keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";
import { readBody } from "./issue-input.ts";

interface AskOptions {
	readonly project?: string;
	readonly option: string[];
	readonly describe: string[];
	readonly bodyFile?: string;
	readonly answerBy?: string;
	readonly to?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
	readonly wait?: string;
}

interface AnswerOptions {
	readonly project?: string;
	readonly option?: string;
	readonly text?: string;
	readonly bodyFile?: string;
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

interface WithdrawOptions {
	readonly project?: string;
	readonly reason?: string;
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

const STATES: readonly RequestState[] = ["pending", "answered", "withdrawn"];

/** What `issue ask --help` says a request is (ADR 0029). */
const ASK_HELP = `
The request is one new file in .shipfr/requests/, linked to the issue and to your live execution on it; the issue
file doesn't change. With --option it is a decision, answered by choosing one; without, a question answered in text.

By default only a person answers (--answer-by person): in the web inbox, with \`shipfr request answer\` in a
terminal, or inline in an agent's client that supports MCP elicitation. --answer-by anyone lets any actor answer from
any surface, such as a coordinating agent. An agent can't answer its own request over MCP or without a terminal
(request.own_request); it can withdraw it. Answering never starts or restarts a process: read the answer with
\`shipfr request show <id>\`.

The asker is --actor, else SHIPFR_ACTOR, else your OS user name. An agent that asks without either asks as you, and
you still answer it in the inbox or a terminal. Set SHIPFR_ACTOR to the agent's name to tell the two apart.`;

/** What `request answer --help` and `request withdraw --help` say about a person's answer (ADR 0029). */
const PERSON_HELP = `
In a terminal (standard input and output, without --json) it shows the request and its revision and asks you to
type yes; the answer is then a person's (via terminal). Anywhere else it needs --expected-revision with the revision
you read (\`shipfr request show <id>\` prints it) and is sent as the CLI's (via cli), which only a request with
--answer-by anyone accepts, or the asker's own withdrawal. A request changed since you read it is refused.

The answer is a new file beside the request, sealed with a key in ShipFR's data folder; the first answer wins, and a
later one is refused (request.resolved).`;

const REVISION_HELP =
	"the request's revision you read, from request show (sha256: and 64 hex digits); needed unless you confirm it in a terminal";

// `issue ask` and `request show|list|answer|withdraw` (ADR 0029): a durable question to a person, and its answer, as
// files in `.shipfr/requests/`.
export function registerAsk(cli: Runner, issue: Command): void {
	issue
		.command("ask <ref> <title>")
		.description(
			"ask a person (or anyone) a question on an issue, or for a decision with --option; it waits in the inbox",
		)
		.option(
			"--option <key=label>",
			"an option of a decision, such as --option 5m='After 5 minutes'; repeat for each (2 to 10)",
			collect,
			[],
		)
		.option(
			"--describe <key=text>",
			"a one-line description of an option; repeat for more",
			collect,
			[],
		)
		.option(
			"--body-file <path>",
			"the context for whoever answers: this file's text, or standard input's with -",
		)
		.option("--answer-by <who>", "person (the default) or anyone")
		.option("--to <name>", "who should answer, as a hint for their inbox")
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.option("--actor <name>", "who asks (default: SHIPFR_ACTOR, else your user name)")
		.option(WAIT_FLAG, WAIT_DESCRIPTION)
		.addHelpText("after", ASK_HELP)
		.action(async (ref: string, title: string, _options: unknown, command: Command) => {
			cli.ran = "issue.ask";
			const options = command.optsWithGlobals<AskOptions>();
			const wait = waitSeconds(cli, options.wait);
			if (wait === null) return;
			const parsed = parseOptions(options.option, options.describe);
			if (typeof parsed === "string") return cli.usage(parsed);
			if (
				options.answerBy !== undefined &&
				options.answerBy !== "person" &&
				options.answerBy !== "anyone"
			) {
				return cli.usage("--answer-by takes person or anyone.");
			}
			let body: string | undefined;
			if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, `issue ask ${ref}`, options.bodyFile);
				if (!read.ok) return cli.fail("issue.ask", read.error);
				body = read.body;
			}
			const actor = cli.actorOf(options);
			if (actor === null) {
				return cli.usage(
					"No actor for the request: give --actor <name> or set SHIPFR_ACTOR, such as --actor agent-1.",
				);
			}
			const scope = scopeOf(cli.io.cwd, options.project);
			const asked = await cli.io.api.askRequest({
				scope,
				ref,
				kind: parsed.length > 0 ? "decision" : "question",
				title,
				...(parsed.length > 0 ? { options: parsed } : {}),
				...(body === undefined ? {} : { body }),
				...(options.answerBy === undefined ? {} : { answer_by: options.answerBy }),
				...(options.to === undefined ? {} : { to: options.to }),
				author: { actor, via: "cli" },
				...keyOf(options),
			});
			// With --wait, the request as it is when answered, withdrawn or out of time (ADR 0029).
			let outcome = asked;
			if (asked.ok && wait !== undefined) {
				const { id, uid, file } = asked.value.request;
				const shown = await waitForRequest(cli, scope, id, wait);
				// The request was asked: the error names it, so a retry reads it instead of asking twice.
				if (!shown.ok) {
					return cli.fail("issue.ask", {
						...shown.error,
						message: `Asked ${id} (${file}), but reading it back to wait failed: ${shown.error.message}`,
						hint: `Read it with \`shipfr request show ${id} --wait ${wait}\`; asking again would ask twice.`,
						details: { ...shown.error.details, request: { id, uid, file } },
					});
				}
				outcome = { ...asked, value: { ...asked.value, request: shown.value.request } };
			}
			cli.report("issue.ask", keyedHint(outcome, options), (value, here) =>
				human.requestAsk(value, here),
			);
			if (outcome.ok && wait !== undefined && outcome.value.request.state === "pending") {
				cli.exitCode = EXIT_WAIT_TIMEOUT;
			}
		});
}

const WAIT_FLAG = "--wait <seconds>";
const WAIT_DESCRIPTION = `wait up to this many seconds (at most ${REQUEST_CLI_WAIT_SECONDS_MAX}) for an answer or a withdrawal; exit ${EXIT_WAIT_TIMEOUT} if there is none by then`;

/** `--wait`'s seconds: undefined without it, null after a usage error. */
function waitSeconds(cli: Runner, text: string | undefined): number | undefined | null {
	const seconds = cli.wholeNumber(text, "--wait");
	if (seconds === null || seconds === undefined) return seconds;
	if (seconds > REQUEST_CLI_WAIT_SECONDS_MAX) {
		cli.usage(`--wait takes at most ${REQUEST_CLI_WAIT_SECONDS_MAX} seconds.`);
		return null;
	}
	return seconds;
}

/**
 * Reads a request, then again every `REQUEST_WAIT_POLL_MS` while it is pending, until it is resolved or `seconds`
 * have passed. Each read is a fresh one through the service, so nothing is missed between reads.
 */
async function waitForRequest(
	cli: Runner,
	scope: Scope,
	id: string,
	seconds: number,
): Promise<Outcome<RequestShow>> {
	const until = Date.now() + seconds * 1000;
	let shown = await cli.io.api.showRequest({ scope, id });
	while (shown.ok && shown.value.request.state === "pending" && Date.now() < until) {
		await new Promise((resolve) =>
			setTimeout(resolve, Math.min(REQUEST_WAIT_POLL_MS, until - Date.now())),
		);
		shown = await cli.io.api.showRequest({ scope, id });
	}
	return shown;
}

export function registerRequest(cli: Runner, program: Command): void {
	const request = program
		.command("request")
		.description("see, answer and withdraw the requests agents and people ask on issues");

	request
		.command("show <id>")
		.description("one request (ATL-44-q1) with its state, options and answer")
		.option(WAIT_FLAG, WAIT_DESCRIPTION)
		.action(async (id: string, _options: unknown, command: Command) => {
			cli.ran = "request.show";
			const options = command.optsWithGlobals<{ project?: string; wait?: string }>();
			const wait = waitSeconds(cli, options.wait);
			if (wait === null) return;
			const outcome = await waitForRequest(
				cli,
				scopeOf(cli.io.cwd, options.project),
				id,
				wait ?? 0,
			);
			cli.report("request.show", outcome, (value, here) => human.requestShow(value, here));
			if (outcome.ok && wait !== undefined && outcome.value.request.state === "pending") {
				cli.exitCode = EXIT_WAIT_TIMEOUT;
			}
		});

	request
		.command("list")
		.description("the project's requests, newest first: pending ones unless --state says otherwise")
		.option("--issue <ref>", "only this issue's requests")
		.option(
			"--state <states>",
			"pending, answered, withdrawn or all, comma-separated (default: pending)",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "request.list";
			const options = command.optsWithGlobals<{
				project?: string;
				issue?: string;
				state?: string;
			}>();
			const states = parseStates(options.state);
			if (typeof states === "string") return cli.usage(states);
			const outcome = await cli.io.api.listRequests({
				scope: scopeOf(cli.io.cwd, options.project),
				...(options.issue === undefined ? {} : { issue: options.issue }),
				...(states === null ? {} : { state: states }),
			});
			cli.report("request.list", outcome, (value, here) => human.requestList(value, here));
		});

	request
		.command("answer <id>")
		.description(
			"answer a request: a decision with --option <key>, a question with --text or --body-file; shows it first in a terminal",
		)
		.option("--option <key>", "the option you choose, for a decision")
		.option("--text <answer>", "the answer, for a question; a decision's note")
		.option("--body-file <path>", "the answer from this file, or standard input's with -")
		.option("--expected-revision <revision>", REVISION_HELP)
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.option("--actor <name>", "who answers (default: SHIPFR_ACTOR, else your user name)")
		.addHelpText("after", PERSON_HELP)
		.action(async (id: string, _options: unknown, command: Command) => {
			cli.ran = "request.answer";
			const options = command.optsWithGlobals<AnswerOptions>();
			if (options.text !== undefined && options.bodyFile !== undefined) {
				return cli.usage("Give --text or --body-file, not both.");
			}
			let body = options.text;
			if (options.bodyFile !== undefined) {
				const read = await readBody(cli.io, `request answer ${id}`, options.bodyFile);
				if (!read.ok) return cli.fail("request.answer", read.error);
				body = read.body;
			}
			const actor = cli.actorOf(options);
			if (actor === null) {
				return cli.usage(
					"No actor for the answer: give --actor <name> or set SHIPFR_ACTOR, such as --actor dana.",
				);
			}
			const scope = scopeOf(cli.io.cwd, options.project);
			const shown = await resolving(
				cli,
				"request.answer",
				id,
				options.project,
				options.expectedRevision,
			);
			if (shown === null) return;
			const outcome = await cli.io.api.answerRequest({
				scope,
				id,
				request_revision: shown.revision,
				...(options.option === undefined ? {} : { option: options.option }),
				...(body === undefined ? {} : { body }),
				author: { actor, via: shown.via },
				...keyOf(options),
			});
			cli.report("request.answer", keyedHint(outcome, options), (value, here) =>
				human.requestResolve(value, here),
			);
		});

	request
		.command("withdraw <id>")
		.description("withdraw a request you asked, or dismiss one as a person in a terminal")
		.option("--reason <text>", "why it is withdrawn")
		.option("--expected-revision <revision>", REVISION_HELP)
		.option(
			"--idempotency-key <key>",
			"apply this write at most once: running it again with the same key returns the first result",
		)
		.option("--actor <name>", "who withdraws it (default: SHIPFR_ACTOR, else your user name)")
		.addHelpText("after", PERSON_HELP)
		.action(async (id: string, _options: unknown, command: Command) => {
			cli.ran = "request.withdraw";
			const options = command.optsWithGlobals<WithdrawOptions>();
			const actor = cli.actorOf(options);
			if (actor === null) {
				return cli.usage(
					"No actor for the withdrawal: give --actor <name> or set SHIPFR_ACTOR, such as --actor dana.",
				);
			}
			const scope = scopeOf(cli.io.cwd, options.project);
			const shown = await resolving(
				cli,
				"request.withdraw",
				id,
				options.project,
				options.expectedRevision,
			);
			if (shown === null) return;
			const outcome = await cli.io.api.withdrawRequest({
				scope,
				id,
				request_revision: shown.revision,
				...(options.reason === undefined ? {} : { reason: options.reason }),
				author: { actor, via: shown.via },
				...keyOf(options),
			});
			cli.report("request.withdraw", keyedHint(outcome, options), (value, here) =>
				human.requestResolve(value, here),
			);
		});
}

/**
 * The revision an answer or a withdrawal names, and its surface. With a terminal on standard input and output and
 * without `--json`, a person's turn (ADR 0029): the request is shown, they type yes, and the call carries the terminal
 * mark and the revision shown. Anywhere else it is the CLI's (`cli`), with no question asked and `given`, the revision
 * the caller read, which is never filled in. Null when it failed or wasn't confirmed (already reported).
 */
async function resolving(
	cli: Runner,
	command: "request.answer" | "request.withdraw",
	id: string,
	project: string | undefined,
	given: string | undefined,
): Promise<{ readonly revision: string; readonly via: "terminal" | "cli" } | null> {
	if (!inTerminal(cli)) {
		if (given !== undefined) return { revision: given, via: "cli" };
		revisionNeeded(cli, command, id, project);
		return null;
	}
	const read = await cli.io.api.showRequest({ scope: scopeOf(cli.io.cwd, project), id });
	if (!read.ok) {
		cli.fail(command, read.error);
		return null;
	}
	const { revision, state, file } = read.value.request;
	const verb = command === "request.answer" ? "Answer" : "Withdraw";
	if (revision === null) {
		cli.fail(command, {
			code: "validation.failed",
			message: `${file} can't be read, so it can't be ${verb === "Answer" ? "answered" : "withdrawn"}.`,
			details: { file },
		});
		return null;
	}
	// Nobody confirmed the revision given when it isn't the one shown: it goes without the mark, to be refused as stale.
	if (given !== undefined && given !== revision) return { revision: given, via: "cli" };
	if (state !== "pending") return { revision, via: "terminal" };
	const yes = await confirmed(
		cli,
		command,
		human.requestShow(human.readable(read.value), cli.ctx),
		`${verb} ${read.value.request.id} as shown above?`,
	);
	return yes ? { revision, via: "terminal" } : null;
}

/** `--option key=label` and `--describe key=text` as a decision's options, or a usage message. */
function parseOptions(
	given: readonly string[],
	described: readonly string[],
): RequestOptionInput[] | string {
	const options: { key: string; label: string; description?: string }[] = [];
	for (const entry of given) {
		const at = entry.indexOf("=");
		if (at <= 0 || at === entry.length - 1) {
			return `--option takes key=label, such as --option 5m='After 5 minutes'; found ${JSON.stringify(entry)}.`;
		}
		options.push({ key: entry.slice(0, at).trim(), label: entry.slice(at + 1).trim() });
	}
	for (const entry of described) {
		const at = entry.indexOf("=");
		const key = at <= 0 ? "" : entry.slice(0, at).trim();
		const option = options.find((one) => one.key === key);
		if (option === undefined || at === entry.length - 1) {
			return `--describe takes key=text for one of the --option keys; found ${JSON.stringify(entry)}.`;
		}
		option.description = entry.slice(at + 1).trim();
	}
	return options;
}

/** `--state` as the states to list: pending when left out, every state for `all`; a usage message when unknown. */
function parseStates(given: string | undefined): RequestState[] | null | string {
	if (given === undefined) return ["pending"];
	const names = given
		.split(",")
		.map((name) => name.trim())
		.filter((name) => name !== "");
	if (names.includes("all")) return null;
	const unknown = names.filter((name) => !(STATES as readonly string[]).includes(name));
	if (unknown.length > 0 || names.length === 0) {
		return `--state takes pending, answered, withdrawn or all; found ${JSON.stringify(given)}.`;
	}
	return names as RequestState[];
}
