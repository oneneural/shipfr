import type { CheckedFile, CheckedFileState, ProjectCheck } from "@shipfr/contracts";
import { count, diagnosticLines, type HumanContext, tilde } from "./format.ts";
import { plain } from "./restore.ts";

// Human output of `shipfr project check` (ADR 0037): the folder and its counts, then every file with a diagnostic,
// invalid files first, each diagnostic under its file, errors first. A file with none isn't listed. Paths and messages
// come from files another tool may have written, so no control character in them reaches the terminal.

/** Invalid files first, then newer ones, then valid ones with a warning or a note. */
const ORDER: Readonly<Record<CheckedFileState, number>> = { invalid: 0, newer: 1, valid: 2 };

/** The check, whatever its outcome: one with an error prints it before the error. */
export function projectCheck(check: ProjectCheck, ctx: HumanContext): string {
	const { style } = ctx;
	const { counts } = check;
	const states = [
		`${counts.valid} valid`,
		...(counts.newer > 0 ? [`${counts.newer} newer`] : []),
		...(counts.invalid > 0 ? [`${counts.invalid} invalid`] : []),
	];
	const severities = [
		count(counts.errors, "error"),
		count(counts.warnings, "warning"),
		count(counts.notes, "note"),
	];
	const lines = [
		`Checked ${plain(tilde(check.root, ctx.home))}: ${count(counts.files, "file")} (${states.join(", ")}); ${severities.join(", ")}.`,
	];
	const shown = check.files
		.filter((file) => file.diagnostics.length > 0)
		.sort((a, b) => ORDER[a.state] - ORDER[b.state]);
	const paint: Readonly<Record<CheckedFileState, (text: string) => string>> = {
		invalid: style.error,
		newer: style.warning,
		valid: style.ok,
	};
	for (const file of shown) {
		lines.push(
			"",
			`${paint[file.state](file.state.padEnd(7))}  ${plain(file.path)}  ${style.dim(`(${file.kind})`)}`,
			diagnosticLines(safe(file), ctx),
		);
	}
	// With an error, the error that follows says how many and that nothing was changed.
	if (counts.errors === 0) lines.push("", "No errors; nothing was changed.");
	return `${lines.join("\n")}\n`;
}

/** The file's diagnostics with their messages safe to print. */
function safe(file: CheckedFile): CheckedFile["diagnostics"] {
	return file.diagnostics.map((d) => ({ ...d, message: plain(d.message) }));
}
