import type { CheckedFile, ProjectCheck, Severity } from "@shipfr/contracts";
import { count, diagnosticLines, type HumanContext, tilde } from "./format.ts";
import { plain } from "./restore.ts";

// Human output of `shipfr project check` (ADR 0037): the folder and its counts, then every file with a diagnostic,
// by its worst one (files with an error first, then a warning, then only notes), each diagnostic under its file,
// errors first. A file with none isn't listed. Paths and messages come from files another tool may have written, so
// no control character in them reaches the terminal.

/** Each severity's place: a file is listed, and its state painted, by its worst diagnostic. */
const RANK: Readonly<Record<Severity, number>> = { error: 0, warning: 1, note: 2 };

/** The rank of a file's worst diagnostic: a descriptor whose only error is `workflow.invalid` is valid, yet ranks 0. */
function worst(file: CheckedFile): number {
	return Math.min(...file.diagnostics.map((d) => RANK[d.severity]));
}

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
		.sort((a, b) => worst(a) - worst(b));
	const paint = [style.error, style.warning, style.dim] as const;
	for (const file of shown) {
		const painted = paint[worst(file)] ?? style.dim;
		lines.push(
			"",
			`${painted(file.state.padEnd(7))}  ${plain(file.path)}  ${style.dim(`(${file.kind})`)}`,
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
