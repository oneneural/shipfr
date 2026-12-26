import type { Scope } from "./api.ts";
import type { CommentAuthor } from "./comment.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { ProjectRef } from "./issue.ts";
import type { UnverifiedReason } from "./review.ts";
import type { SecretAllowance } from "./secrets.ts";

/** The folder of request and resolution files, relative to the project root (ADR 0001 reserved it; ADR 0029). */
export const REQUESTS_FOLDER = ".shipfr/requests";

/** The most characters a request's title may have (ADR 0029). */
export const REQUEST_TITLE_MAX = 200;

/** The fewest and most options a decision offers (ADR 0029). */
export const REQUEST_OPTIONS_MIN = 2;
export const REQUEST_OPTIONS_MAX = 10;

/** The most characters an option's key, label and description may have (ADR 0029). */
export const REQUEST_OPTION_KEY_MAX = 32;
export const REQUEST_OPTION_LABEL_MAX = 100;
export const REQUEST_OPTION_DESCRIPTION_MAX = 300;

/** The most characters `to` may have (ADR 0029). */
export const REQUEST_TO_MAX = 100;

/** The most bytes a request's or a resolution's body may have, in UTF-8 (ADR 0029). */
export const REQUEST_BODY_MAX = 16 * 1024;

/**
 * The longest MCP `request_show` waits for an answer, in seconds (ADR 0029): under the 60-second tool timeout several
 * MCP clients have by default, so a wait answers before the client gives up on the call. Call again to wait longer.
 */
export const REQUEST_WAIT_SECONDS_MAX = 50;

/** The longest the CLI's `--wait` waits for an answer, in seconds. */
export const REQUEST_CLI_WAIT_SECONDS_MAX = 3600;

/** A waiting reader reads the request again this often, in milliseconds. */
export const REQUEST_WAIT_POLL_MS = 1000;

/** What a request asks for (ADR 0029): an answer in text, or a choice of one option. */
export type RequestKind = "question" | "decision";

/** Who may answer (ADR 0029): a person (the web, a terminal, MCP elicitation), or anyone through any surface. */
export type RequestAnswerBy = "person" | "anyone";

/** Where a request stands (ADR 0029), derived from its resolution file. */
export type RequestState = "pending" | "answered" | "withdrawn";

/** How a request was resolved (ADR 0029). */
export type ResolutionOutcome = "answered" | "withdrawn";

/**
 * Why a resolution file doesn't resolve its request (ADR 0029), the first that holds:
 * - `invalid`: its file breaks a rule (its diagnostics say which), or names another request.
 * - `no_seal`, `bad_seal`, `no_key`: its seal doesn't check on this machine (ADR 0026).
 * - `own_request`: an answer by the request's own asker: with its agent profile, or with its name from a surface that
 *   isn't a person's.
 * - `not_a_person`: an answer to an `answer_by: person` request, or a withdrawal by someone other than the asker, from
 *   a surface that isn't a person's.
 * - `bad_answer`: a decision's answer naming no option of the request, or a question's answer without text.
 */
export type ResolutionFault =
	| "invalid"
	| UnverifiedReason
	| "own_request"
	| "not_a_person"
	| "bad_answer";

/** One option of a decision. */
export interface RequestOption {
	/** A lowercase letter or digit, then lowercase letters, digits and `-`; unique in the request. */
	readonly key: string;
	readonly label: string;
	readonly description: string | null;
}

/** A request's resolution, as read from `.shipfr/requests/<request ID>-resolution.md`. */
export interface ResolutionView {
	/** `<request ID>-resolution`; from the file name when the frontmatter has no valid one. */
	readonly id: string;
	readonly uid: string | null;
	/** Relative to the project root. */
	readonly file: string;
	readonly outcome: ResolutionOutcome | null;
	/** A decision's chosen option key; null otherwise. */
	readonly option: string | null;
	/**
	 * The chosen option's label, when the request has that option and hasn't changed since it was answered: an edited
	 * label is never shown as what the person chose (`option` keeps the key they chose).
	 */
	readonly option_label: string | null;
	/** The request's revision the answerer was shown. */
	readonly request_revision: string | null;
	/**
	 * The request file changed since it was answered or withdrawn: its revision isn't `request_revision`. The answer
	 * still counts, with the warning `request.changed_since_answer`; read it against what was asked then.
	 */
	readonly request_changed: boolean;
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	readonly session: string | null;
	readonly created_at: string | null;
	/** The answer, a decision's note or a withdrawal's reason; null when empty or the file can't be parsed. */
	readonly body: string | null;
	/** Whether it resolves its request: valid, sealed here and following its outcome's rule. */
	readonly counts: boolean;
	/** Why it doesn't count; null when it does. */
	readonly fault: ResolutionFault | null;
	/** The SHA-256 of the file's bytes; null when it can't be read. */
	readonly revision: string | null;
	readonly diagnostics: readonly Diagnostic[];
}

/** One request, as read from `.shipfr/requests/<issue ID>-q<n>.md`, with its resolution. */
export interface RequestView {
	/** `<issue ID>-q<n>` (`ATL-44-q1`); from the file name when the frontmatter has no valid one. */
	readonly id: string;
	readonly uid: string | null;
	/** Relative to the project root. */
	readonly file: string;
	/** The issue it belongs to: its UID as the file names it, and its readable ID. */
	readonly issue: { readonly uid: string | null; readonly id: string | null };
	readonly kind: RequestKind | null;
	readonly title: string | null;
	/** A decision's options, in order; empty for a question. */
	readonly options: readonly RequestOption[];
	readonly answer_by: RequestAnswerBy | null;
	readonly to: string | null;
	/** The asker's live execution when it asked. */
	readonly execution: string | null;
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	readonly session: string | null;
	readonly created_at: string | null;
	/** The context for whoever answers; empty when there is none; null when the file can't be parsed. */
	readonly body: string | null;
	readonly state: RequestState;
	/** Its resolution file, whether or not it counts; null when there is none. */
	readonly resolution: ResolutionView | null;
	/** Whether the file follows ADR 0029; an invalid request can't be answered. */
	readonly valid: boolean;
	/** The SHA-256 of the file's bytes: the revision an answer names. Null when it can't be read. */
	readonly revision: string | null;
	readonly diagnostics: readonly Diagnostic[];
}

/** Who asks, answers or withdraws (ADR 0029): ADR 0021's attribution. A page's is set by the service. */
export type RequestAuthor = CommentAuthor;

/** An option as an ask gives it. */
export interface RequestOptionInput {
	readonly key: string;
	readonly label: string;
	readonly description?: string;
}

/** Asks a person, or anyone, on an issue (ADR 0029): a new file, never over another, numbered under the lock. */
export interface AskRequestInput extends SecretAllowance {
	readonly scope: Scope;
	/** The issue: a readable ID (any case) or a UID. */
	readonly ref: string;
	readonly kind: RequestKind;
	/** One line, 1 to `REQUEST_TITLE_MAX` characters. */
	readonly title: string;
	/** Context for whoever answers: Markdown, at most `REQUEST_BODY_MAX` bytes. */
	readonly body?: string;
	/** For a decision: `REQUEST_OPTIONS_MIN` to `REQUEST_OPTIONS_MAX`, keys unique. Given for a question is refused. */
	readonly options?: readonly RequestOptionInput[];
	/** `person` when left out. */
	readonly answer_by?: RequestAnswerBy;
	/** Who should answer, in the form of `assignee`. */
	readonly to?: string;
	/** Who asks. Not part of the idempotency comparison. */
	readonly author: RequestAuthor;
	/** Makes the write safe to send again (SHIP-36). */
	readonly idempotency_key?: string;
}

export interface RequestAsk {
	readonly project: ProjectRef;
	readonly issue: { readonly uid: string; readonly id: string | null };
	readonly request: RequestView;
}

/** One request with its resolution; reads only. */
export interface ShowRequestInput {
	readonly scope: Scope;
	/** The request's ID (`ATL-44-q1`, any case) or UID. */
	readonly id: string;
}

export interface RequestShow {
	readonly project: ProjectRef;
	readonly request: RequestView;
}

/** A project's requests, newest first; reads only. */
export interface ListRequestsInput {
	readonly scope: Scope;
	/** Only this issue's: a readable ID (any case) or a UID. */
	readonly issue?: string;
	/** Only requests in these states; every state when left out. */
	readonly state?: readonly RequestState[];
}

export interface RequestList {
	readonly project: ProjectRef;
	/** Newest first, by `created_at`, then by number. */
	readonly requests: readonly RequestView[];
}

/**
 * Answers a request (ADR 0029): a new resolution file under a fixed name, so the first answer wins. A person's
 * surface is needed for an `answer_by: person` request (`request.person_required`), and an asker can't answer its own
 * from any other surface (`request.own_request`).
 */
export interface AnswerRequestInput extends SecretAllowance {
	readonly scope: Scope;
	/** The request's ID (any case) or UID. */
	readonly id: string;
	/**
	 * The request file's revision as the answerer was shown it. Another than the file's now is
	 * `conflict.stale_revision` (`details.field: "request"`), and nothing is written.
	 */
	readonly request_revision: string;
	/** A decision's chosen option key; refused for a question. */
	readonly option?: string;
	/** A question's answer (required), or a decision's note (optional): Markdown, at most `REQUEST_BODY_MAX` bytes. */
	readonly body?: string;
	/**
	 * Who answers, and from which surface: the CLI sends `terminal` from a terminal, else `cli`; MCP sends `mcp` and
	 * its client. A page leaves it out: the service makes it the user it runs as, with `web`. Not part of the
	 * idempotency comparison.
	 */
	readonly author?: RequestAuthor;
	readonly idempotency_key?: string;
}

/** Withdraws a request (ADR 0029): by its asker, or by a person dismissing it from the web or a terminal. */
export interface WithdrawRequestInput extends SecretAllowance {
	readonly scope: Scope;
	/** The request's ID (any case) or UID. */
	readonly id: string;
	/** The request file's revision as the withdrawer was shown it, as for an answer. */
	readonly request_revision: string;
	/** Why: Markdown, at most `REQUEST_BODY_MAX` bytes; optional. */
	readonly reason?: string;
	/** As for an answer. */
	readonly author?: RequestAuthor;
	readonly idempotency_key?: string;
}

export interface RequestResolve {
	readonly project: ProjectRef;
	readonly issue: { readonly uid: string; readonly id: string | null };
	/** The request after it, with its new resolution. */
	readonly request: RequestView;
}

/** How far back the inbox's resolved requests go, in days (ADR 0029, call 9): `shipfr inbox --resolved`, the web's tab. */
export const INBOX_RESOLVED_DAYS = 14;

/**
 * Where a pending request's asker is now (ADR 0029: the inbox shows that its execution ended): `running` or `waiting`
 * while the execution it asked from is live, `ended` once it isn't.
 */
export type InboxExecution = "running" | "waiting" | "ended";

/** One request in the inbox, with its project. */
export interface InboxItem {
	readonly project: ProjectRef;
	readonly request: RequestView;
	/** The asker's execution now, for a pending request that names one; null otherwise. */
	readonly execution: InboxExecution | null;
}

/** `shipfr inbox`: requests across the registered projects (ADR 0029, call 9); reads only. */
export interface Inbox {
	/** Pending ones newest first; with `resolved`, those resolved in the last `INBOX_RESOLVED_DAYS` days, latest first. */
	readonly items: readonly InboxItem[];
	readonly resolved: boolean;
	/** The name `--for` kept requests for; null when every request is shown. */
	readonly for: string | null;
	/** Projects whose requests couldn't be read, with why: never left out silently. */
	readonly unavailable: readonly { readonly project: ProjectRef; readonly message: string }[];
}

/** Whether a request is for one of these names: its `to`, compared trimmed and ignoring case (ADR 0029's "for you"). */
export function requestIsFor(request: Pick<RequestView, "to">, names: readonly string[]): boolean {
	const to = request.to?.trim().toLowerCase() ?? "";
	return to !== "" && names.some((name) => name.trim().toLowerCase() === to);
}

/** Whether a resolved request falls in the inbox's resolved window, measured back from `now` (milliseconds). */
export function resolvedRecently(
	request: Pick<RequestView, "state" | "resolution">,
	now: number,
): boolean {
	if (request.state === "pending") return false;
	const at = Date.parse(request.resolution?.created_at ?? "");
	return Number.isFinite(at) && at >= now - INBOX_RESOLVED_DAYS * 24 * 60 * 60 * 1000;
}

/** When an inbox row's time is: a pending request's ask, else its resolution. */
export function inboxTime(
	request: Pick<RequestView, "state" | "created_at" | "resolution">,
): string {
	return (request.state === "pending" ? request.created_at : request.resolution?.created_at) ?? "";
}

/** Inbox rows in order: the latest time first, then by request ID, so the order is stable. */
export function byInboxTime<T extends { readonly request: RequestView }>(a: T, b: T): number {
	const at = inboxTime(a.request);
	const bt = inboxTime(b.request);
	return at === bt ? a.request.id.localeCompare(b.request.id) : at < bt ? 1 : -1;
}
