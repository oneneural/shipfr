import { CONTROL_STATES, type ControlState } from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import { personAt } from "../revision-read.ts";
import { keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";

interface AskOptions {
	readonly project?: string;
	readonly reason?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

interface AckOptions extends AskOptions {
	readonly accept?: boolean;
	readonly refuse?: boolean;
	readonly withdraw?: boolean;
	readonly runner?: string;
}

const KEY_OPTION = [
	"--idempotency-key <key>",
	"apply this write at most once: running it again with the same key returns the first result",
] as const;

/** What `execution cancel --help` and `execution retry --help` say a control is (ADR 0030). */
const CONTROL_HELP = `
The control is one new file in .shipfr/controls/; the execution file doesn't change. ShipFR never starts, signals or
stops a process: the attempt's runner (a harness such as Herdr, or the agent session itself) reads the control and
acknowledges it with \`shipfr control ack\`. A runner that doesn't list the control's kind can't act on it, and the
control shows as unsupported at once. A retry's ID is the dispatch key of the attempt the runner starts for it.
Asked in a terminal (standard input and output, without --json) it is a person's: only a person withdraws it.`;

// `execution cancel` and `execution retry`, and `control list|show|ack` (ADR 0030): controls a runner acknowledges.
export function registerExecutionControls(cli: Runner, execution: Command): void {
	for (const kind of ["cancel", "retry"] as const) {
		execution
			.command(`${kind} <ref>`)
			.description(
				kind === "cancel"
					? "ask an attempt's runner to stop it: an execution ID (ATL-44-e1), or an issue for its live attempt"
					: "ask an attempt's runner to start it again: an execution ID, or an issue for its live (else latest) attempt",
			)
			.option("--reason <text>", "why, for the runner and the record")
			.option(...KEY_OPTION)
			.option("--actor <name>", "who asks (default: SHIPFR_ACTOR, else your user name)")
			.addHelpText("after", CONTROL_HELP)
			.action(async (ref: string, _options: unknown, command: Command) => {
				const name = `execution.${kind}` as const;
				cli.ran = name;
				const options = command.optsWithGlobals<AskOptions>();
				const actor = cli.actorOf(options);
				if (actor === null) {
					return cli.usage(
						`No actor for the ${kind}: give --actor <name> or set SHIPFR_ACTOR, such as --actor dana.`,
					);
				}
				const input = {
					scope: scopeOf(cli.io.cwd, options.project),
					ref,
					...(options.reason === undefined ? {} : { reason: options.reason }),
					// Asked in a terminal it is a person's, which no agent takes back (ADR 0030).
					author: { actor, via: personAt(cli) ? "terminal" : "cli" },
					...keyOf(options),
				};
				const outcome = await (kind === "cancel"
					? cli.io.api.cancelExecution(input)
					: cli.io.api.retryExecution(input));
				cli.report(name, keyedHint(outcome, options), (value, here) =>
					human.controlCreate(value, here),
				);
			});
	}
}

export function registerControl(cli: Runner, program: Command): void {
	const control = program
		.command("control")
		.description(
			"see and acknowledge the cancels and retries asked of attempts, in .shipfr/controls/ (ADR 0030)",
		);

	control
		.command("list")
		.description(
			"the project's controls, newest first; every state unless --state or --pending says",
		)
		.option("--issue <ref>", "only this issue's controls")
		.option("--execution <ref>", "only this attempt's controls (ATL-44-e1)")
		.option("--pending", "only those waiting on a runner's answer: pending, blocked ones too")
		.option("--state <states>", `${CONTROL_STATES.join(", ")} or all, comma-separated`)
		.option(
			"--runner <name>",
			"check in as this runner: only its attempts' controls, with what it has to answer, start and stop",
		)
		.option("--instance <id>", "the runner's instance, as its attempts name it (needs --runner)")
		.option(
			"--since <time>",
			"count attempts to stop from this time: the checked_in_at of the last answer acted on (needs --runner)",
		)
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "control.list";
			const options = command.optsWithGlobals<{
				project?: string;
				issue?: string;
				execution?: string;
				pending?: boolean;
				state?: string;
				runner?: string;
				instance?: string;
				since?: string;
			}>();
			if (options.instance !== undefined && options.runner === undefined) {
				return cli.usage("--instance goes with --runner: give the runner's name too.");
			}
			if (options.since !== undefined && options.runner === undefined) {
				return cli.usage("--since goes with --runner: give the runner's name too.");
			}
			if (options.pending === true && options.state !== undefined) {
				return cli.usage("Give --pending or --state, not both.");
			}
			const states = options.pending === true ? ["pending" as const] : parseStates(options.state);
			if (typeof states === "string") return cli.usage(states);
			const outcome = await cli.io.api.listControls({
				scope: scopeOf(cli.io.cwd, options.project),
				...(options.issue === undefined ? {} : { issue: options.issue }),
				...(options.execution === undefined ? {} : { execution: options.execution }),
				...(states === null ? {} : { state: states }),
				...(options.runner === undefined ? {} : { runner: options.runner }),
				...(options.instance === undefined ? {} : { instance: options.instance }),
				...(options.since === undefined ? {} : { since: options.since }),
			});
			cli.report("control.list", outcome, (value, here) => human.controlList(value, here));
		});

	control
		.command("show <id>")
		.description("one control (ATL-44-e1-c1) with its state and acknowledgement")
		.action(async (id: string, _options: unknown, command: Command) => {
			cli.ran = "control.show";
			const options = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.showControl({
				scope: scopeOf(cli.io.cwd, options.project),
				id,
			});
			cli.report("control.show", outcome, (value, here) => human.controlShow(value, here));
		});

	control
		.command("ack <id>")
		.description(
			"acknowledge a control as its runner: --accept, or --refuse with --reason; or --withdraw one you asked",
		)
		.option("--accept", "the runner takes it on")
		.option("--refuse", "the runner won't act on it; needs --reason")
		.option("--withdraw", "take it back: its asker, or a person in a terminal")
		.option("--reason <text>", "why; required with --refuse")
		.option("--runner <name>", "the runner answering, such as herdr")
		.option(...KEY_OPTION)
		.option("--actor <name>", "who acknowledges (default: SHIPFR_ACTOR, else your user name)")
		.addHelpText(
			"after",
			"\nThe acknowledgement is a new file beside the control; the first one wins, and a later one is refused (control.acknowledged). Withdrawing in a terminal (standard input and output, without --json) counts as a person's.",
		)
		.action(async (id: string, _options: unknown, command: Command) => {
			cli.ran = "control.ack";
			const options = command.optsWithGlobals<AckOptions>();
			const chosen = [
				...(options.accept === true ? ["accepted" as const] : []),
				...(options.refuse === true ? ["refused" as const] : []),
				...(options.withdraw === true ? ["withdrawn" as const] : []),
			];
			const outcome = chosen[0];
			if (chosen.length !== 1 || outcome === undefined) {
				return cli.usage("Give one of --accept, --refuse or --withdraw.");
			}
			if (outcome === "refused" && (options.reason ?? "").trim() === "") {
				return cli.usage("--refuse needs --reason: say why the runner won't act on it.");
			}
			const actor = cli.actorOf(options);
			if (actor === null) {
				return cli.usage(
					"No actor for the acknowledgement: give --actor <name> or set SHIPFR_ACTOR, such as --actor herdr.",
				);
			}
			const { io } = cli;
			// A withdrawal typed in a terminal is a person's (ADR 0030), as a request's is (ADR 0029).
			const terminal = outcome === "withdrawn" && personAt(cli);
			const answered = await io.api.ackControl({
				scope: scopeOf(io.cwd, options.project),
				id,
				outcome,
				...(options.reason === undefined ? {} : { reason: options.reason }),
				...(options.runner === undefined ? {} : { runner: options.runner }),
				author: { actor, via: terminal ? "terminal" : "cli" },
				...keyOf(options),
			});
			cli.report("control.ack", keyedHint(answered, options), (value, here) =>
				human.controlAck(value, here),
			);
		});
}

/** `--state` as states: null for every state (left out or `all`), or a usage message. */
function parseStates(text: string | undefined): ControlState[] | null | string {
	if (text === undefined || text.trim() === "all") return null;
	const states: ControlState[] = [];
	for (const word of text.split(",").map((one) => one.trim())) {
		if (!CONTROL_STATES.includes(word as ControlState)) {
			return `--state takes ${CONTROL_STATES.join(", ")} or all, comma-separated; found ${JSON.stringify(word)}.`;
		}
		states.push(word as ControlState);
	}
	return states;
}
