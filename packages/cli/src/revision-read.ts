import type { CommandName } from "@shipfr/contracts";
import * as human from "./human.ts";
import type { Runner } from "./runner.ts";

// A write that speaks for a text its caller has read (ADR 0017, ADR 0029): a new whole body, a review, an answer, a
// withdrawal. The CLI never fills in the revision itself: the caller names the one it read, or a person confirms what
// the terminal has just shown.

/** Why each such write needs the revision that was read. */
const WHY = {
	"doc.update": "Setting the whole body replaces text you must have read",
	"doc.review": "A review says that you have read the document's text",
	"request.answer": "An answer counts for the request as you read it",
	"request.withdraw": "A withdrawal counts for the request as you read it",
} as const satisfies Partial<Record<CommandName, string>>;

/**
 * Refuses a write that names no revision, before anything is read or written: the same words and details as core's
 * refusal of an issue's whole body, and a hint with the command that shows the text and this command again with the
 * option. The revision itself is left out, so nobody sends one of a text they haven't read.
 */
export function revisionNeeded(
	cli: Runner,
	command: keyof typeof WHY,
	/** The document's path or record ID, or the request's ID, as given. */
	ref: string,
	project: string | undefined,
): void {
	const doc = command === "doc.update" || command === "doc.review";
	const field = doc ? "expected_revision" : "request_revision";
	const scoped = project === undefined ? "" : ` --project ${human.shWord(project)}`;
	const show = `shipfr ${doc ? "doc" : "request"} show ${human.shWord(ref)}${scoped}`;
	const act =
		command === "doc.update"
			? "if its text isn't the one you started from, make your change to that text. Then send"
			: "then, if you still mean it, send";
	cli.fail(command, {
		code: "invalid_input",
		message: `${WHY[command]}, so it needs the revision you read (${field}). Nothing was written.`,
		hint: `Read it with \`${show}\`; ${act} the revision it shows: \`${again(cli.io.argv)}\`.`,
		details: { field, reason: "revision_required" },
	});
}

/** The longest argument the hint repeats; a longer one, or one of several lines, is shown as `'…'`. */
const SHOWN_ARGUMENT = 80;

/** The command that ran, with `--expected-revision <revision>` added before any `--`. */
function again(argv: readonly string[]): string {
	const words = argv.map((argument) => {
		if (argument.length <= SHOWN_ARGUMENT && !/\p{Cc}/u.test(argument))
			return human.shWord(argument);
		const flag = /^--[a-z-]+=/.exec(argument)?.[0] ?? "";
		return `${flag}'…'`;
	});
	const end = argv.indexOf("--");
	words.splice(end === -1 ? words.length : end, 0, "--expected-revision <revision>");
	return `shipfr ${words.join(" ")}`;
}

/** Whether a person runs the command: a terminal on standard input and output, and no `--json` (ADR 0026). */
export function inTerminal({ json, io }: Runner): boolean {
	return (
		!json && io.stdin.isTTY === true && io.stdout.isTTY === true && io.stdin.readLine !== undefined
	);
}

/**
 * Whether a person runs this command (ADR 0026): a terminal on standard input and output, and no `--json`. A write made
 * so is recorded with `via: terminal`, a person's surface.
 */
export function personAt({ json, io }: Runner): boolean {
	return !json && io.stdin.isTTY === true && io.stdout.isTTY === true;
}

/** Shows `text`, asks `question` and waits for yes; anything else is reported and nothing is written. */
export async function confirmed(
	cli: Runner,
	command: CommandName,
	text: string,
	question: string,
): Promise<boolean> {
	cli.io.stdout.write(`${text}\n${question} Type yes to confirm: `);
	const answer = (await cli.io.stdin.readLine?.()) ?? null;
	if (answer !== null && /^\s*y(es)?\s*$/i.test(answer)) return true;
	cli.fail(command, {
		code: "invalid_input",
		message: "Not confirmed, so nothing was written.",
		hint: "Run it again and type yes to confirm.",
		details: { field: "confirmation" },
	});
	return false;
}
