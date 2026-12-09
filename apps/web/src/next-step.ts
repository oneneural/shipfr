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

/** Whether a code span is a `shipfr` command a person can paste and run as it is. */
function isCommand(code: string): boolean {
	return /^shipfr(\s|$)/.test(code) && !/[<>]/.test(code);
}

/** What a refusal says: what happened, and the next step when there is one, kept apart so the page shows each. */
export interface Said {
	readonly message: string;
	readonly hint: string | null;
}
