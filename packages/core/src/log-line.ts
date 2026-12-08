import type { LogCode } from "@shipfr/contracts";
import { PortFailure } from "./ports.ts";
import { findSecrets } from "./secrets.ts";

/** The most characters (code points) of a message a log line keeps; past it, `…` (ADR 0033). */
export const LOG_MESSAGE_MAX = 500;

/** How much of a message is read at all: the line keeps far less, and the masking stays cheap. */
const LOG_INPUT_MAX = 1_048_576;

/** How many of a crash's stack frames its line names. */
const CRASH_FRAMES = 5;

export interface LogLineOptions {
	/** ShipFR's own live credentials this process holds: the service token, holder tokens. */
	readonly credentials?: readonly string[];
	/** The failure the line is about: said as `errorText` says it, after the message. */
	readonly error?: unknown;
}

/**
 * The one line a log gets for `code` and `message` (ADR 0033, private logs): `<code>: <message>`, with every secret
 * (the patterns and `credentials`) replaced by `[redacted:<pattern>]`, newlines and control characters escaped so it
 * stays one line, and at most `LOG_MESSAGE_MAX` characters of message, then `…`. With `error`, what may be said of it
 * follows the message.
 */
export function logLine(code: LogCode, message: string, options: LogLineOptions = {}): string {
	const text =
		options.error === undefined
			? message
			: message === ""
				? errorText(options.error)
				: `${message}: ${errorText(options.error)}`;
	return `${code}: ${safeLogText(text, options.credentials ?? [])}`;
}

/** `text` masked, escaped and bounded as a log line's message is. */
export function safeLogText(text: string, credentials: readonly string[] = []): string {
	const read = text.length > LOG_INPUT_MAX ? text.slice(0, LOG_INPUT_MAX) : text;
	return bounded(escapeControls(redact(read, credentials)));
}

/**
 * Each secret replaced by `[redacted:<pattern>]`. A private key block with no END line is masked to the end: what
 * follows its header is the key.
 */
function redact(text: string, credentials: readonly string[]): string {
	const matches = findSecrets(text, credentials);
	if (matches.length === 0) return text;
	let out = "";
	let at = 0;
	for (const { pattern, start, end } of matches) {
		out += `${text.slice(at, start)}[redacted:${pattern}]`;
		at = end;
		if (pattern === "private_key" && !text.slice(start, end).includes("-----END ")) {
			at = text.length;
			break;
		}
	}
	return out + text.slice(at);
}

/** Whether a UTF-16 unit is a control (C0, DEL, C1) or line-separator character, which a log line escapes. */
function isControl(unit: number): boolean {
	return unit <= 0x1f || (unit >= 0x7f && unit <= 0x9f) || unit === 0x2028 || unit === 0x2029;
}

const NAMED: Readonly<Record<number, string>> = { 9: "\\t", 10: "\\n", 13: "\\r" };

/** Line breaks, tabs, and every other control or line-separator character, written as escapes. */
function escapeControls(text: string): string {
	let out = "";
	let from = 0;
	for (let i = 0; i < text.length; i++) {
		const unit = text.charCodeAt(i);
		if (!isControl(unit)) continue;
		out += text.slice(from, i) + (NAMED[unit] ?? `\\u${unit.toString(16).padStart(4, "0")}`);
		from = i + 1;
	}
	return from === 0 ? text : out + text.slice(from);
}

function bounded(text: string): string {
	// Code points, so a cut never splits a surrogate pair.
	if (text.length <= LOG_MESSAGE_MAX) return text;
	const points = Array.from(text);
	return points.length <= LOG_MESSAGE_MAX ? text : `${points.slice(0, LOG_MESSAGE_MAX).join("")}…`;
}

/**
 * What a log may say of a failure (ADR 0033, call 6): its message, then its class and code. A parser's error (YAML,
 * JSON, any `SyntaxError` or `*ParseError`) or a schema check's (`ZodError`) loses its message, which can quote what
 * it read: only its code and class are said. So does an error with one in its `cause` chain, which may have put the
 * parser's message in its own. A thrown value that isn't an error is said only when it is a string, number or boolean.
 */
export function errorText(error: unknown): string {
	if (!(error instanceof Error)) {
		const kind = typeof error;
		return kind === "string" || kind === "number" || kind === "boolean"
			? String(error)
			: `a thrown ${error === null ? "null" : kind}`;
	}
	const name = className(error);
	const code = errorCode(error);
	if (isParserError(name)) return code === undefined ? `(${name})` : `${code} (${name})`;
	const tag = code === undefined ? name : `${name}, ${code}`;
	// A wrapper of a parser's error (`is not valid JSON (<the parser's message>)`) quotes it too: only names are said.
	const parser = parserCause(error);
	if (parser !== undefined) return `(${tag}; ${parser})`;
	return error.message === "" ? `(${tag})` : `${error.message} (${tag})`;
}

/**
 * The text for an uncaught exception or unhandled rejection, for the funnel to mask and bound (ADR 0033): what
 * happened, the error's class and code, its first stack frames as `file:line` (before the message, so the 500
 * characters keep them), then its message as `errorText` says it.
 */
export function crashText(
	kind: "uncaughtException" | "unhandledRejection",
	error: unknown,
): string {
	const what = kind === "uncaughtException" ? "uncaught exception" : "unhandled rejection";
	if (!(error instanceof Error)) return `${what}: ${errorText(error)}`;
	const frames = stackFrames(error);
	const where = frames.length === 0 ? "" : ` at ${frames.join(", ")}`;
	return `${what}${where}: ${errorText(error)}`;
}

/** The stack's first frames as `file:line`, the file by its last path part; never the message the stack starts with. */
function stackFrames(error: Error): string[] {
	const stack = typeof error.stack === "string" ? error.stack : "";
	const header = error.message === "" ? error.name : `${error.name}: ${error.message}`;
	const rest = stack.startsWith(header) ? stack.slice(header.length) : stack;
	const frames: string[] = [];
	for (const line of rest.split("\n")) {
		const frame = /^\s+at (?:.*\()?([^\s()]+):(\d+):\d+\)?$/.exec(line);
		if (frame === null) continue;
		const file = frame[1] ?? "";
		frames.push(
			`${file.slice(Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\")) + 1)}:${frame[2]}`,
		);
		if (frames.length === CRASH_FRAMES) break;
	}
	return frames;
}

function className(error: Error): string {
	const ctor = (error.constructor as { name?: unknown } | undefined)?.name;
	if (error.name !== "" && error.name !== "Error") return error.name;
	return typeof ctor === "string" && ctor !== "" ? ctor : "Error";
}

const CODE = /^[A-Za-z0-9_.:-]{1,64}$/;

function errorCode(error: Error): string | undefined {
	if (error instanceof PortFailure) return error.error.code;
	const code = (error as { code?: unknown }).code;
	return typeof code === "string" && CODE.test(code) ? code : undefined;
}

/** How deep a cause chain is followed. */
const CAUSE_DEPTH = 8;

/** The class of a parser's error in `error`'s cause chain, if one is there. */
function parserCause(error: Error): string | undefined {
	let cause: unknown = error.cause;
	for (let depth = 0; depth < CAUSE_DEPTH && cause instanceof Error; depth++) {
		const name = className(cause);
		if (isParserError(name)) return name;
		cause = cause.cause;
	}
	return undefined;
}

function isParserError(name: string): boolean {
	return /(?:Parse|Syntax|Zod)Error$/.test(name) || name.startsWith("YAML");
}
