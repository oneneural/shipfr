import { COMMAND_ARGUMENTS } from "@shipfr/contracts";

/**
 * An error's next step as the page shows it (SHIP-357.12). Every client gives the same words (`NEXT_STEPS` in the
 * contracts, or core's own hint), which mark commands, flags and file names with backticks. The page never shows a
 * backtick: each marked span is inline code, and one that is a whole `shipfr` command can be copied.
 */
export type StepPart =
	| { readonly kind: "text"; readonly text: string }
	/** A backticked span; `command` when it is a `shipfr` command to copy as it is (no `<placeholder>` to fill in). */
	| { readonly kind: "code"; readonly text: string; readonly command: boolean };

/**
 * The hint's text and code, in order. A backtick with no partner stays text, so nothing the service said is lost, and
 * an empty pair (two backticks) shows nothing.
 */
export function stepParts(hint: string): readonly StepPart[] {
	const parts: StepPart[] = [];
	let text = "";
	let at = 0;
	while (at < hint.length) {
		const open = hint.indexOf("`", at);
		const close = open === -1 ? -1 : hint.indexOf("`", open + 1);
		if (close === -1) {
			text += hint.slice(at);
			break;
		}
		text += hint.slice(at, open);
		const code = hint.slice(open + 1, close);
		if (code !== "") {
			if (text !== "") parts.push({ kind: "text", text });
			text = "";
			parts.push({ kind: "code", text: code, command: isCommand(code) });
		}
		at = close + 1;
	}
	if (text !== "") parts.push({ kind: "text", text });
	return parts;
}

/**
 * Characters a command a person may paste never has: a shell would read them as more than ShipFR's arguments (a
 * hint can echo a path or a name someone typed), or they mark a `<placeholder>`.
 */
const UNSAFE = /[;|&$`()<>{}[\]*?!\\\n\r]/;

/** Words that stand for a value to fill in, as a hint writes them (`--key KEY`), never a value to run as it is. */
const PLACEHOLDERS = new Set([
	"KEY",
	"REF",
	"ID",
	"UID",
	"PATH",
	"FILE",
	"FOLDER",
	"DIR",
	"NAME",
	"VALUE",
	"TEXT",
	"URL",
	"BRANCH",
	"VERSION",
	"N",
]);

/**
 * Whether a code span is a whole `shipfr` command a person can paste and run as it is: no shell syntax, no
 * placeholder, and a command of the CLI given all the arguments it needs before its flags (`COMMAND_ARGUMENTS`, kept
 * equal to the CLI's command table). `shipfr issue claim` names a command but can't run without its issue, so it is
 * code to read, not to copy.
 */
function isCommand(code: string): boolean {
	if (UNSAFE.test(code)) return false;
	const words = code.trim().split(/\s+/);
	if (words[0] !== "shipfr" || words.some((word) => PLACEHOLDERS.has(word))) return false;
	const end = words.findIndex((word, index) => index > 0 && word.startsWith("-"));
	const plain = words.slice(1, end === -1 ? undefined : end);
	if (plain.length === 0) return true;
	for (let depth = Math.min(3, plain.length); depth > 0; depth -= 1) {
		const needs = COMMAND_ARGUMENTS[plain.slice(0, depth).join(" ")];
		if (needs !== undefined) return plain.length - depth >= needs;
	}
	return false;
}

/** The words without their backticks, for where code can't show: a tooltip, a screen reader's announcement. */
export function stepText(text: string): string {
	return stepParts(text)
		.map((part) => part.text)
		.join("");
}

/** What a refusal says: what happened, and the next step when there is one, kept apart so the page shows each. */
export interface Said {
	readonly message: string;
	readonly hint: string | null;
}
