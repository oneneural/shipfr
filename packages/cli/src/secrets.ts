import { type Outcome, SECRET_WRITE_METHODS, type ShipfrApi } from "@shipfr/contracts";
import type { Command } from "commander";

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
	"issue note",
	"issue comment",
	"issue link",
	"issue unlink",
	"issue plan",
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
]);

const HELP = "write it even though it holds what looks like a secret, such as an API key";

/** A command's path of names below the program: `issue dep add`. */
function pathOf(command: Command): string {
	const names: string[] = [];
	for (let at: Command | null = command; at?.parent != null; at = at.parent)
		names.unshift(at.name());
	return names.join(" ");
}

/**
 * Gives each writing command its `--allow-secret` (ADR 0033), and returns whether the command being run said it:
 * read by `allowing`, so every write the command makes carries `allow_secret`.
 */
export function addSecretFlag(program: Command): () => boolean {
	let allowed = false;
	const visit = (command: Command): void => {
		if (SECRET_COMMANDS.has(pathOf(command))) command.option("--allow-secret", HELP);
		for (const sub of command.commands) visit(sub);
	};
	visit(program);
	program.hook("preAction", (_program, action) => {
		allowed = action.opts<{ allowSecret?: boolean }>().allowSecret === true;
	});
	return () => allowed;
}

/**
 * The API as a command sees it: with `--allow-secret`, each write that takes it carries `allow_secret: true`; a write
 * refused for a secret says how to run it again from the terminal.
 */
export function allowing(api: ShipfrApi, allowed: () => boolean): ShipfrApi {
	const wrapped: Record<string, unknown> = {};
	for (const name of SECRET_WRITE_METHODS) {
		const method = api[name] as (input: object) => Promise<Outcome<unknown>>;
		wrapped[name] = async (input: object): Promise<Outcome<unknown>> => {
			const outcome = await method.call(api, allowed() ? { ...input, allow_secret: true } : input);
			if (outcome.ok || outcome.error.code !== "content.secret") return outcome;
			return {
				...outcome,
				error: {
					...outcome.error,
					hint: "Remove it, or run the command again with --allow-secret if it is meant to be there.",
				},
			};
		};
	}
	return new Proxy(api, {
		get: (target, property, receiver) =>
			typeof property === "string" && Object.hasOwn(wrapped, property)
				? wrapped[property]
				: Reflect.get(target, property, receiver),
	});
}
