import { type Outcome, SECRET_WRITE_METHODS, type ShipfrApi } from "@shipfr/contracts";
import { type Command, Option } from "commander";

/**
 * The commands that write text to a project file, which take `--allow-secret` (ADR 0033), by their path of names. A
 * secret their write would add is refused with `content.secret` unless the flag is given.
 */
const SECRET_COMMANDS: ReadonlySet<string> = new Set([
	"project create",
	"project add",
	"issue create",
	"issue edit",
	"issue move",
	"issue bulk",
	"issue block",
	"issue unblock",
	"issue dep add",
	"issue dep remove",
	"issue relate",
	"issue unrelate",
	"issue duplicate",
	"issue ac add",
	"issue ac check",
	"issue ac uncheck",
	"issue ac remove",
	"issue dod add",
	"issue dod check",
	"issue dod uncheck",
	"issue dod remove",
	"issue note",
	"issue comment",
	"issue link",
	"issue unlink",
	"issue approve",
	"issue request-changes",
	"issue evidence",
	"issue ask",
	"issue claim",
	"issue submit",
	"request answer",
	"request withdraw",
	"doc create",
	"doc update",
	"doc append",
	"doc rename",
	"milestone create",
	"milestone edit",
	"epic create",
	"epic edit",
	"cycle create",
	"cycle edit",
	"view save",
	"view edit",
	"release create",
	"release edit",
	"release ship",
	"release rollback",
	"release notes",
	"execution start",
	"execution resume",
	"execution progress",
	"execution handoff",
	"execution cancel",
	"execution retry",
	"control ack",
	"import backlog-md",
	"import bundle",
	"import csv",
	"import json",
	"import markdown",
]);

/** Reads that took the flag once: a script that still gives it runs as before, and the help doesn't name it. */
const STILL_ACCEPTED: ReadonlySet<string> = new Set(["issue plan"]);

const HELP = "write it even though it holds what looks like a secret, such as an API key";

/** A command's path of names below the program: `issue dep add`. */
function pathOf(command: Command): string {
	const names: string[] = [];
	for (let at: Command | null = command; at?.parent != null; at = at.parent)
		names.unshift(at.name());
	return names.join(" ");
}

/** What the command being run has of `--allow-secret`. */
export interface SecretFlag {
	/** Whether the command takes it. */
	readonly taken: boolean;
	/** Whether this run said it. */
	readonly given: boolean;
}

export const NO_SECRET_FLAG: SecretFlag = { taken: false, given: false };

/**
 * Gives each writing command its `--allow-secret` (ADR 0033), and returns what the command being run has of it: read by
 * `allowing`, so every write the command makes carries `allow_secret` when it was said.
 */
export function addSecretFlag(program: Command): () => SecretFlag {
	let flag = NO_SECRET_FLAG;
	const visit = (command: Command): void => {
		const path = pathOf(command);
		if (SECRET_COMMANDS.has(path)) command.option("--allow-secret", HELP);
		if (STILL_ACCEPTED.has(path)) command.addOption(new Option("--allow-secret").hideHelp());
		for (const sub of command.commands) visit(sub);
	};
	visit(program);
	program.hook("preAction", (_program, action) => {
		flag = {
			taken: SECRET_COMMANDS.has(pathOf(action)),
			given: action.opts<{ allowSecret?: boolean }>().allowSecret === true,
		};
	});
	return () => flag;
}

const HINT_ALLOW =
	"Remove it, or run the command again with --allow-secret if it is meant to be there.";
/** For a command that doesn't take the flag: nothing it could be given would write the secret. */
const HINT_REMOVE = "Remove it: this command never puts a secret in a project file.";

/**
 * The API as a command sees it: with `--allow-secret`, each write that takes it carries `allow_secret: true`; a write
 * refused for a secret says how to run it again from the terminal, or, from a command without the flag, only to remove
 * the secret.
 */
export function allowing(api: ShipfrApi, flag: () => SecretFlag): ShipfrApi {
	const wrapped: Record<string, unknown> = {};
	for (const name of SECRET_WRITE_METHODS) {
		const method = api[name] as (input: object) => Promise<Outcome<unknown>>;
		wrapped[name] = async (input: object): Promise<Outcome<unknown>> => {
			const { taken, given } = flag();
			const outcome = await method.call(api, given ? { ...input, allow_secret: true } : input);
			if (outcome.ok || outcome.error.code !== "content.secret") return outcome;
			const hint = taken ? HINT_ALLOW : HINT_REMOVE;
			return { ...outcome, error: { ...outcome.error, hint } };
		};
	}
	return new Proxy(api, {
		get: (target, property, receiver) =>
			typeof property === "string" && Object.hasOwn(wrapped, property)
				? wrapped[property]
				: Reflect.get(target, property, receiver),
	});
}
