import type { LogCode, LogSink } from "@shipfr/contracts";
import { crashText, logLine } from "@shipfr/core";

/**
 * The one funnel every line ShipFR logs goes through (ADR 0033, private logs): `service.log`, which is the service's
 * stderr, and MCP's lines to its client's stderr. Each line is core's `logLine`: the code, then the message with every
 * secret and every credential this process holds masked, escaped to one line, at most 500 characters of message.
 * Nothing else in the app writes a log line (`test/log-paths.test.ts`).
 */
export interface LogFunnel {
	/** A line for the service's log: `<ISO time> <code>: <message>`. */
	readonly service: LogSink;
	/** A line for MCP's client: `shipfr <code>: <message>`, so the client's log says where it came from. */
	readonly mcp: LogSink;
	/** A live credential this process holds (the service token, a holder token), masked in every later line. */
	hold(credential: string): void;
	/** An uncaught exception or unhandled rejection, as one `crash` line in the service's form. */
	crash(kind: "uncaughtException" | "unhandledRejection", error: unknown): void;
}

/** A funnel writing each line, with its newline, through `write` (the process's stderr). */
export function createLogFunnel(
	write: (text: string) => unknown,
	now: () => Date = () => new Date(),
): LogFunnel {
	const credentials = new Set<string>();
	const emit = (text: string): void => {
		try {
			write(`${text}\n`);
		} catch {
			// A closed stderr loses the line; logging never fails what it describes.
		}
	};
	const line = (code: LogCode, message: string, error: unknown): string =>
		logLine(code, message, {
			credentials: [...credentials],
			...(error === undefined ? {} : { error }),
		});
	const service: LogSink = (code, message, error) =>
		emit(`${now().toISOString()} ${line(code, message, error)}`);
	return {
		service,
		mcp: (code, message, error) => emit(`shipfr ${line(code, message, error)}`),
		hold: (credential) => {
			credentials.add(credential);
		},
		crash: (kind, error) => service("crash", crashText(kind, error)),
	};
}
