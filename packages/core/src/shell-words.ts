// A fix `shipfr doctor` prints is a command a person pastes into their shell (ADR 0034), so a path in it is one word
// of that shell: sh on macOS and Linux, PowerShell on Windows, its default shell (ADR 0036). Windows paths hold `\`,
// which sh's rules would quote, and may hold `$` or `'`, which PowerShell reads in its own way.

/** The shell a printed fix is written for. */
export type FixShell = "sh" | "powershell";

/** The shell of a platform's terminal: PowerShell on Windows, sh elsewhere. */
export function fixShellOf(platform: string): FixShell {
	return platform === "win32" ? "powershell" : "sh";
}

/**
 * `text` as one word of `shell`, as it is when nothing in it is special there.
 * - sh: bare when plain, else single-quoted, a `'` written `'\''`.
 * - PowerShell: bare when only letters, digits and `_ . : \ / ~ -` (a usual Windows path, which cmd takes bare too);
 *   else quoted as `quotedWord` quotes it.
 */
export function shellWord(text: string, shell: FixShell): string {
	if (shell === "sh") {
		return /^[\w@%+=:,./~-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;
	}
	return /^[\w.:\\/~-]+$/.test(text) && !text.startsWith("-") && !text.startsWith("~")
		? text
		: quotedWord(text, shell);
}

/**
 * `text` as one quoted word of `shell`, whatever it holds. sh: single-quoted. PowerShell: double-quoted, which cmd
 * reads too, unless it holds what PowerShell reads in double quotes (`$`, a backtick, its curly double quotes): then
 * single-quoted, each single quote (PowerShell takes the curly ones as single quotes too) written twice.
 */
export function quotedWord(text: string, shell: FixShell): string {
	if (shell === "sh") return `'${text.replaceAll("'", `'\\''`)}'`;
	if (!/[$`"“”„]/.test(text)) return `"${text}"`;
	return `'${text.replace(/['‘’‚‛]/g, (quote) => quote + quote)}'`;
}
