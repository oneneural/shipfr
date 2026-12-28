import {
	CLAIM_PROTECTED_FIELDS,
	type ClaimHolder,
	type CommandName,
	categoryOf,
	ENVELOPE_VERSION,
	type FailureEnvelope,
	isRetryable,
	type Outcome,
	type ShipfrError,
	type SuccessEnvelope,
	visibleText,
	withNextStep,
} from "@shipfr/contracts";
import { EXIT_CODE, EXIT_OK } from "./exit-codes.ts";
import * as human from "./human.ts";
import type { CliIo } from "./io.ts";
import { type ReadOnlyBy, readOnlyFromEnv } from "./read-only.ts";
import { createStyle } from "./style.ts";
import { inColour } from "./terminal.ts";

/**
 * What every command module shares for one run: the process's values, how output is rendered, the command the run
 * is for and its exit code, and the helpers that report an outcome and read the common options.
 */
export interface Runner {
	readonly io: CliIo;
	/** Whether the run prints envelopes (`--json`). */
	readonly json: boolean;
	readonly ctx: human.HumanContext;
	/** The command the run is for, as its envelope names it; a usage error is reported under it. */
	ran: CommandName;
	exitCode: number;
	/**
	 * Whether the run is read-only (ADR 0035), and by what: `--read-only` (set once the command's options are parsed)
	 * or SHIPFR_READ_ONLY alone. The API then goes through the service with its read token.
	 */
	readOnly: ReadOnlyBy;
	/** The hint a usage error gives: the help of the command the arguments reach (ADR 0034). */
	helpHint: () => string;
	/**
	 * Prints an outcome as an envelope (--json) or as text, and sets the exit code from its error category. The text is
	 * made from a copy in which each value is one line (`readable`), unless `as` hands the renderer the value itself:
	 * - `written`: the text is a file's own, for a program that reads it. A pipe gets it byte for byte; at a terminal
	 *   whatever acts there or can't be seen is escaped, a colour like ShipFR's own included.
	 * - `laid_out`: the renderer makes its own readable copy.
	 */
	report<T>(
		command: CommandName,
		outcome: Outcome<T>,
		render: (value: T, here: human.HumanContext) => string,
		as?: "written" | "laid_out",
	): void;
	fail(command: CommandName, error: ShipfrError): void;
	usage(message: string): void;
	/** A flag's whole number; undefined when it wasn't given, null (after reporting it) when it isn't one. */
	wholeNumber(text: string | undefined, flag: string): number | undefined | null;
	/** A list's `--limit` and `--cursor`, as the API takes them; null (after reporting it) when the limit isn't a number. */
	pageOf(options: {
		readonly limit?: string;
		readonly cursor?: string;
	}): { limit?: number; cursor?: string } | null;
	holderOf(
		command: CommandName,
		options: ClaimOptions,
	): Promise<{ token: string; actor: string; via: string } | null>;
	/**
	 * The claim an edit is made under (SHIP-39): the actor's own token, sent only when the edit sets a field a claim
	 * protects (or `fenced` says it may check or uncheck a criterion, ADR 0012) and the actor has claimed before; never
	 * created by an edit. Otherwise the actor alone, so the change says who made it (ADR 0024); null without one.
	 */
	editHolder(
		fields: Readonly<Record<string, unknown>>,
		options: { readonly actor?: string },
		fenced?: boolean,
	): Promise<Outcome<{ holder: ClaimHolder } | { actor: string }> | null>;
	actorOf(options: { readonly actor?: string }): string | null;
	leaseOf(options: ClaimOptions): { lease_minutes?: number } | string;
}

/** The runner for one run of `runCli`; `json` is whether it prints envelopes. */
export function createRunner(io: CliIo, json: boolean): Runner {
	const colour = inColour(io, json);
	const width = !json && io.stdout.isTTY === true ? io.stdout.columns : undefined;
	const timeZone = io.env.TZ;
	const ctx: human.HumanContext = {
		style: createStyle(colour),
		home: io.homes ?? io.env.HOME,
		...(width === undefined ? {} : { width }),
		...(timeZone === undefined || timeZone === "" ? {} : { timeZone }),
	};
	const cli: Runner = {
		io,
		json,
		ctx,
		ran: "shipfr",
		exitCode: EXIT_OK,
		readOnly: readOnlyFromEnv(io.env) ? "env" : null,
		helpHint: () => "Run `shipfr --help`.",
		report<T>(
			command: CommandName,
			outcome: Outcome<T>,
			render: (value: T, here: human.HumanContext) => string,
			as?: "written" | "laid_out",
		): void {
			cli.ran = command;
			if (outcome.ok) {
				if (json) {
					const envelope: SuccessEnvelope<T> = {
						schema_version: ENVELOPE_VERSION,
						ok: true,
						command,
						data: outcome.value,
						meta: {
							warnings: outcome.warnings,
							...(outcome.worktree === undefined ? {} : { worktree: outcome.worktree }),
							...(outcome.binding === undefined ? {} : { binding: outcome.binding }),
							...(outcome.checkout === undefined ? {} : { checkout: outcome.checkout }),
						},
					};
					io.stdout.write(`${JSON.stringify(envelope, null, 2)}\n`);
				} else {
					const text = render(as === undefined ? human.readable(outcome.value) : outcome.value, {
						...ctx,
						...(outcome.worktree === undefined
							? {}
							: { worktree: human.readable(outcome.worktree) }),
						...(outcome.binding === undefined ? {} : { binding: human.readable(outcome.binding) }),
						...(outcome.checkout === undefined
							? {}
							: { checkout: human.readable(outcome.checkout) }),
					});
					io.stdout.write(as === "written" && io.stdout.isTTY === true ? visibleText(text) : text);
					if (outcome.warnings.length > 0) io.stderr.write(human.warnings(outcome.warnings, ctx));
				}
				cli.exitCode = EXIT_OK;
				return;
			}
			cli.fail(command, outcome.error);
		},
		fail(command, failed) {
			// Every error names its next step: core's hint, or the code's own, as MCP and the HTTP API give it (ADR 0034).
			const error = withNextStep(failed);
			const category = categoryOf(error);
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
						retryable: isRetryable(error),
						details: error.details ?? {},
					},
				};
				io.stdout.write(`${JSON.stringify(envelope, null, 2)}\n`);
			} else {
				io.stderr.write(human.failure(error, ctx));
			}
			cli.exitCode = EXIT_CODE[category];
		},
		usage: (message) => cli.fail(cli.ran, { code: "invalid_input", message, hint: cli.helpHint() }),
		wholeNumber(text, flag) {
			if (text === undefined) return undefined;
			if (!/^\d{1,9}$/.test(text)) {
				cli.usage(`${flag} takes a whole number, such as ${flag} 20.`);
				return null;
			}
			return Number(text);
		},
		pageOf(options) {
			const limit = cli.wholeNumber(options.limit, "--limit");
			if (limit === null) return null;
			return {
				...(limit === undefined ? {} : { limit }),
				...(options.cursor === undefined ? {} : { cursor: options.cursor }),
			};
		},
		// Claims (SHIP-37, SHIP-38): a lease on an issue for one holder. The CLI's holder is the actor: its commands
		// share one token, kept in the data folder and never shown, so each agent on the CLI needs its own actor.
		async holderOf(command, options) {
			const actor = cli.actorOf(options);
			if (actor === null) {
				cli.usage(NO_ACTOR);
				return null;
			}
			const token = await io.holders.tokenFor(actor);
			if (!token.ok) {
				cli.fail(command, token.error);
				return null;
			}
			return { token: token.value, actor, via: "cli" };
		},
		async editHolder(fields, options, fenced = false) {
			const actor = cli.actorOf(options);
			if (actor === null) return null;
			// An edit no claim protects names its actor only, so the change and the activity log say who (ADR 0024).
			if (!fenced && !CLAIM_PROTECTED_FIELDS.some((field) => fields[field] !== undefined))
				return { ok: true, value: { actor }, warnings: [] };
			const token = await io.holders.existingToken(actor);
			if (!token.ok) return token;
			// An actor that never claimed has no token: it is named only, for the command a refusal's hint gives.
			return {
				ok: true,
				value:
					token.value === null ? { actor } : { holder: { token: token.value, actor, via: "cli" } },
				warnings: [],
			};
		},
		actorOf: (options) =>
			options.actor ?? nonEmpty(io.env.SHIPFR_ACTOR) ?? nonEmpty(io.user) ?? null,
		leaseOf(options) {
			if (options.for === undefined) return {};
			const minutes = parseLease(options.for);
			return minutes === undefined
				? `"${options.for}" is not a lease length: give minutes or hours, such as 30m, 90m or 2h (1 minute to 24 hours).`
				: { lease_minutes: minutes };
		},
	};
	return cli;
}

/** Collects a repeatable option's values. */
export const collect = (value: string, previous: string[]): string[] => [...previous, value];

export const ACTOR_OPTION = [
	"--actor <name>",
	"who holds the claim, as shown (default: SHIPFR_ACTOR, else your user name); commands by one actor share its claims",
] as const;
export const LEASE_OPTION = [
	"--for <length>",
	"how long the lease lasts from now, such as 30m or 2h (default 60m; at most 24h)",
] as const;

export interface ClaimOptions {
	readonly project?: string;
	readonly actor?: string;
	readonly for?: string;
}

export const NO_ACTOR =
	"No actor for the claim: give --actor <name> or set SHIPFR_ACTOR, such as --actor agent-1.";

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
export function keyOf(options: { readonly idempotencyKey?: string }): { idempotency_key?: string } {
	return options.idempotencyKey === undefined ? {} : { idempotency_key: options.idempotencyKey };
}

/**
 * A keyed write whose answer was lost can simply be run again: the key applies it at most once. The CLI doesn't
 * resend it itself; the hint says so.
 */
export function keyedHint<T>(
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

export function scopeOf(
	cwd: string,
	project: string | undefined,
): { cwd: string; project?: string } {
	return project === undefined ? { cwd } : { cwd, project };
}

/**
 * Who a write names, for its change event and the activity log (ADR 0024): `--actor`, SHIPFR_ACTOR, else the user;
 * none when none is known.
 */
export function byActor(
	cli: Runner,
	options: { readonly actor?: string } = {},
): { actor?: string } {
	const actor = cli.actorOf(options);
	return actor === null ? {} : { actor };
}
