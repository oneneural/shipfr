import { format } from "node:util";
import type { LogCode, LogSink } from "@shipfr/contracts";
import { crashText, logLine } from "@shipfr/core";

/**
 * Which log a process writes (ADR 0033): `service` for `shipfr service start --foreground` (its stderr is service.log
 * when started in the background), `mcp` for `shipfr mcp start` (its stderr is the MCP client's log), and `cli` for
 * every other command, whose stderr is the person's terminal.
 */
export type LogMode = "service" | "mcp" | "cli";

/** The process's log mode, from its arguments: the command's words, flags and their values aside. */
export function logModeOf(argv: readonly string[]): LogMode {
	const words = argv.filter((arg) => !arg.startsWith("-"));
	if (words[0] === "mcp" && words[1] === "start") return "mcp";
	if (words[0] === "service" && words[1] === "start" && argv.includes("--foreground")) {
		return "service";
	}
	return "cli";
}

/**
 * The one funnel every line ShipFR logs goes through (ADR 0033, private logs): `service.log`, which is the service's
 * stderr, and MCP's lines to its client's stderr. Each line is core's `logLine`: the code, then the message with every
 * secret and every credential this process holds masked, escaped to one line, at most 500 characters of message.
 * Nothing else in the app writes a log line (`test/log-paths.test.ts`).
 */
export interface LogFunnel {
	/** The process's log mode: which form `line` and `crash` write. */
	readonly mode: LogMode;
	/** A line for the service's log: `<ISO time> <code>: <message>`. */
	readonly service: LogSink;
	/** A line for MCP's client: `shipfr <code>: <message>`, so the client's log says where it came from. */
	readonly mcp: LogSink;
	/** A line in this process's own form: MCP's under `mcp start`, the service's otherwise. */
	readonly line: LogSink;
	/** A live credential this process holds (the service token, a holder token), masked in every later line. */
	hold(credential: string): void;
	/**
	 * An uncaught exception or unhandled rejection, as one `crash` line in the process's form, written at once (the
	 * process exits next). It never throws: if the error can't be described, the line says only what happened.
	 */
	crash(kind: "uncaughtException" | "unhandledRejection", error: unknown): void;
}

export interface LogFunnelOptions {
	readonly mode?: LogMode;
	readonly now?: () => Date;
	/**
	 * Writes a crash line synchronously, before the process exits: a pipe's stream writes later on macOS, and the line
	 * would be lost. `write` when left out.
	 */
	readonly writeSync?: (text: string) => unknown;
}

/** A funnel writing each line, with its newline, through `write` (the process's stderr). */
export function createLogFunnel(
	write: (text: string) => unknown,
	options: LogFunnelOptions = {},
): LogFunnel {
	const mode = options.mode ?? "cli";
	const now = options.now ?? (() => new Date());
	const credentials = new Set<string>();
	const emitWith =
		(out: (text: string) => unknown) =>
		(text: string): void => {
			try {
				out(`${text}\n`);
			} catch {
				// A closed stderr loses the line; logging never fails what it describes.
			}
		};
	const emit = emitWith(write);
	const line = (code: LogCode, message: string, error: unknown): string =>
		logLine(code, message, {
			credentials: [...credentials],
			...(error === undefined ? {} : { error }),
		});
	const serviceForm = (text: string): string => `${now().toISOString()} ${text}`;
	const mcpForm = (text: string): string => `shipfr ${text}`;
	const ownForm = mode === "mcp" ? mcpForm : serviceForm;
	const service: LogSink = (code, message, error) => emit(serviceForm(line(code, message, error)));
	const mcp: LogSink = (code, message, error) => emit(mcpForm(line(code, message, error)));
	return {
		mode,
		service,
		mcp,
		line: mode === "mcp" ? mcp : service,
		hold: (credential) => {
			credentials.add(credential);
		},
		crash: (kind, error) => {
			const emitNow = emitWith(options.writeSync ?? write);
			try {
				emitNow(ownForm(line("crash", crashText(kind, error), undefined)));
			} catch {
				// The error defeated its own description (a throwing getter): say what happened, nothing of it.
				const what = kind === "uncaughtException" ? "uncaught exception" : "unhandled rejection";
				emitNow(ownForm(`crash: ${what} (the error could not be described)`));
			}
		},
	};
}

/** The console's writing methods: a library's default logging (a server's failed response, a deprecation). */
const CONSOLE_METHODS = ["error", "warn", "info", "log", "debug", "trace"] as const;

type ConsoleLike = Record<(typeof CONSOLE_METHODS)[number], (...args: unknown[]) => void>;

/**
 * Sends every console call through the funnel as one `console` line (ADR 0033), so no library's default logging
 * reaches service.log or MCP's client by itself: the first error among the arguments is said as the funnel says
 * errors (a parser's message left out), the rest formatted as the console would.
 */
export function routeConsole(target: ConsoleLike, sink: LogSink): void {
	for (const method of CONSOLE_METHODS) {
		target[method] = (...args: unknown[]): void => {
			const error = args.find((arg) => arg instanceof Error);
			const rest = args.filter((arg) => arg !== error);
			const text = rest.length === 0 ? "" : format(...rest);
			// A call such as `error("failed:", e)`: the funnel puts its own colon before the error.
			sink("console", error === undefined ? text : text.replace(/:\s*$/, ""), error);
		};
	}
}

/**
 * The CLI's output in a process whose stderr is a log (the service's): each line through the funnel, so an
 * `error: <message>` that carries a store's message is masked and bounded like every other line.
 */
export function funnelledOutput(sink: LogSink): { write(text: string): boolean } {
	return {
		write: (text) => {
			for (const each of text.split("\n")) if (each.trim() !== "") sink("service", each);
			return true;
		},
	};
}
