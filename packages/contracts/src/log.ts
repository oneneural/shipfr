/**
 * Where a log line comes from (ADR 0033, private logs): the line's code, written before its message.
 *
 * - `service`: the service's start, stop and failures to listen, settle or watch.
 * - `owner`: an owner check that failed, once per cause.
 * - `watch`: a watcher that failed, was started again or missed a change.
 * - `settle`: interrupted writes settled as the service starts.
 * - `activity`: a change the activity log couldn't record.
 * - `busy`: a file that kept the service from answering, and when it was done with it.
 * - `mcp`: the MCP server's lines to its client's stderr.
 * - `crash`: an uncaught exception or unhandled rejection, just before the process exits.
 * - `console`: a library's console output in the service or MCP process, which would otherwise bypass the funnel.
 * - `warning`: a warning Node emits there (a deprecation, an experimental feature), likewise.
 */
export const LOG_CODES = [
	"service",
	"owner",
	"watch",
	"settle",
	"activity",
	"busy",
	"mcp",
	"crash",
	"console",
	"warning",
] as const;

export type LogCode = (typeof LOG_CODES)[number];

/**
 * One line for a log, through the one funnel (ADR 0033): a code and a short message ShipFR wrote, never a request or
 * response body, a document's text, a context pack or a search query. A failure passes its error, not the error's
 * text: the funnel says what may be said of it (a parser's message, which can quote the file, is left out). The funnel
 * masks every secret, keeps the line to one line and to 500 characters of message.
 */
export type LogSink = (code: LogCode, message: string, error?: unknown) => void;
