import type { LogSink } from "@shipfr/contracts";

/**
 * A log sink for the tests that keeps each line as `<code>: <message>`, with an error's message after it: the shape of
 * the app's funnel (ADR 0033) without its masking, which apps/shipfr's tests cover.
 */
export function logLines(lines: string[] = []): { lines: string[]; log: LogSink } {
	return {
		lines,
		log: (code, message, error) => {
			const said =
				error === undefined ? "" : error instanceof Error ? error.message : String(error);
			lines.push(`${code}: ${[message, said].filter((part) => part !== "").join(": ")}`);
		},
	};
}
