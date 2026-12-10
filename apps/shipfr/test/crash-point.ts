// How a test tells that a process running crash-entry.ts killed itself at the step it named (SHIP-364.12). The entry
// writes one line naming the step to standard error, then kills itself. The kill itself shows differently by platform:
// SIGKILL on macOS and Linux; on Windows, where `process.kill` is TerminateProcess, exit code 1 and no signal, as an
// ordinary failure ends too, so there the line is what tells them apart.

/** The line crash-entry.ts writes to standard error just before it kills itself at `point`. */
export function crashLine(point: string): string {
	return `shipfr test: killed at ${point}`;
}

/** How a process ended, as a child process's `close` event gives it, and what it wrote to standard error. */
export interface Ended {
	readonly code: number | null;
	readonly signal: NodeJS.Signals | null;
	readonly stderr: string;
}

/** Whether a process killed itself at `point`: it named the point last, and ended as a kill does on `platform`. */
export function diedAt(ended: Ended, point: string, platform: NodeJS.Platform): boolean {
	const named = ended.stderr.trimEnd().endsWith(crashLine(point));
	const killed =
		platform === "win32" ? ended.signal === null && ended.code === 1 : ended.signal === "SIGKILL";
	return named && killed;
}
