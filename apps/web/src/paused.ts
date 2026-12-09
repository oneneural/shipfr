import type { Diagnostic, ProjectSummary } from "@shipfr/contracts";
import { isHiddenPath } from "./state.ts";

/**
 * A project is paused while its registered checkout is off its home branch (ADR 0008): reads show that branch's files
 * and carry the warning `project.branch_switched`, and ShipFR's writes and claims are refused. When Git can't tell
 * which branch it is on, reads carry `project.git_unavailable` and writes are refused the same way. The page shows
 * either as a notice (SHIP-289.8), from the warnings of a read of the project.
 */
export interface Pause {
	readonly code: "project.branch_switched" | "project.git_unavailable";
	/** The service's sentence: the registered path, the branch it is on and the home branch, or why Git can't tell. */
	readonly message: string;
}

/**
 * How often the page reads a Git project's state again while it is in view. No event comes when the registered
 * checkout switches branch (the service watches `.shipfr/`, not Git), so the notice follows a switch this way.
 */
export const PAUSE_POLL_MS = 2_000;

/** The pause a read's warnings report, or null when the project is live. */
export function pauseOf(warnings: readonly Diagnostic[]): Pause | null {
	for (const warning of warnings) {
		if (warning.code === "project.branch_switched" || warning.code === "project.git_unavailable") {
			return { code: warning.code, message: warning.message };
		}
	}
	return null;
}

/** `refs/heads/main` as people say it: `main`. Other refs stay as they are. */
export function shortBranch(ref: string): string {
	return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
}

/** A path as a POSIX shell reads it: as it is when it holds only safe characters, otherwise in single quotes. */
export function shellWord(word: string): string {
	return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
}

/** The command that resumes a paused project: switch its registered checkout back to the home branch. */
export function resumeCommand(project: Pick<ProjectSummary, "path" | "git">): string | null {
	if (project.git === null) return null;
	// A page off loopback isn't told the folder (ADR 0034): the command names its placeholder.
	const folder = isHiddenPath(project.path) ? "<folder>" : shellWord(project.path);
	return `git -C ${folder} switch ${shellWord(shortBranch(project.git.home_branch))}`;
}
