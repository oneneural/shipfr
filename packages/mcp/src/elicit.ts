import { randomBytes } from "node:crypto";
import {
	CLIENT_CAPABILITIES_META_KEY,
	createRequestStateCodec,
	type ElicitRequestFormParams,
	type InputRequiredResult,
	type InputResponseView,
	inputRequired,
	inputResponse,
	type McpServer,
	type RequestStateCodec,
	SdkError,
	SdkErrorCode,
	type ServerContext,
} from "@modelcontextprotocol/server";
import type {
	Attribution,
	Diagnostic,
	Outcome,
	RequestAsk,
	RequestView,
	ShipfrApi,
} from "@shipfr/contracts";
import { visibleText } from "@shipfr/contracts";
import { type ToolResult, toolResult } from "./envelope.ts";

/**
 * MCP elicitation for `issue_ask` (ADR 0029, call 3): the request is written first, then a client that declares
 * elicitation gets one form in front of its user, not the model. An accepted form is the person's answer, recorded
 * `via: elicitation <client>`; anything else leaves the request pending in the inbox, the same request every other
 * client shows.
 */

/** What a 2026-07-28 form's `requestState` carries back on the client's retry: which request, at which revision. */
export interface AskState {
	/** The tool that showed the form: a state is good only for the same tool's retry. */
	readonly tool: string;
	/** The project's UID. */
	readonly project: string;
	/** The request's UID. */
	readonly request: string;
	/** The request file's revision when the form was shown: an answer to a request edited since is stale. */
	readonly revision: string;
}

/** The form's one input request's key, in `inputRequests` and `inputResponses`. */
const ANSWER = "answer";

/** How long a minted `requestState` is good for: longer than a person takes with one form. */
const STATE_TTL_SECONDS = 15 * 60;

/** How long a 2025 connection's form waits for its person, by default (the SDK's own shim waits as long). */
export const ELICIT_TIMEOUT_MS = 10 * 60 * 1000;

/** At most this much of a request's context goes into the form's message. */
const MESSAGE_BODY_MAX = 2000;

/**
 * The `requestState` key: random per process. A stdio connection is one process, which serves every round of a form,
 * so a state from another connection (a reconnect) is refused (`-32602`) while its request stays pending.
 */
const STATE_KEY = randomBytes(32);

/**
 * The codec that seals and checks a form's `requestState` (HMAC-SHA256), bound to the method and the MCP session. The
 * SDK checks it before the tool runs, without the tool's name, so the state seals the name of the tool that minted it
 * and a tool refuses a state another tool minted (`stateFor`, `invalid_input`): it is good only for the same tool.
 */
export function askStateCodec(session: string | undefined): RequestStateCodec<AskState> {
	return createRequestStateCodec<AskState>({
		key: STATE_KEY,
		ttlSeconds: STATE_TTL_SECONDS,
		bind: (ctx) => `${ctx.mcpReq.method}\0${session ?? ""}`,
	});
}

/**
 * The round's verified state: undefined on a first call, "foreign" when another tool minted it. The SDK checks the
 * MAC, session and age before the tool runs, but can't see the tool, so the tool checks its own name here.
 */
function stateFor(ctx: ServerContext, tool: string): AskState | "foreign" | undefined {
	const state = ctx.mcpReq.requestState<AskState>();
	if (state === undefined || typeof state !== "object") return undefined;
	return state.tool === tool ? state : "foreign";
}

/** How this connection can show a form: by `inputRequired` (2026-07-28), by `elicitation/create` (2025), or not at all. */
function elicitationOf(server: McpServer, ctx: ServerContext): "modern" | "legacy" | null {
	const version = server.server.getNegotiatedProtocolVersion() ?? "";
	const modern = version >= "2026-07-28";
	const capabilities = modern
		? (ctx.mcpReq.envelope as Record<string, { elicitation?: unknown } | undefined> | undefined)?.[
				CLIENT_CAPABILITIES_META_KEY
			]
		: server.server.getClientCapabilities();
	const declared = capabilities?.elicitation;
	if (declared === undefined || declared === null) return null;
	// Form mode: a client that lists modes must list `form`; an empty object predates the modes and means form.
	const modes = declared as { readonly form?: unknown; readonly url?: unknown };
	if (modes.form === undefined && modes.url !== undefined) return null;
	return modern ? "modern" : "legacy";
}

/** The form for a request: a decision's options as one titled single choice with an optional note, or a question's text. */
export function requestForm(request: RequestView): ElicitRequestFormParams {
	const body = (request.body ?? "").trim();
	const more = body.length - MESSAGE_BODY_MAX;
	const cut = `\n\n(${more} more characters: \`shipfr request show ${request.id}\` shows them all.)`;
	const context =
		body === "" ? "" : `\n\n${more > 0 ? `${body.slice(0, MESSAGE_BODY_MAX)}…${cut}` : body}`;
	const issue = request.issue.id ?? "its issue";
	const asker = request.actor ?? "An agent";
	// A person reads the form and answers it: what can't be seen in the request's texts shows as an escape.
	const message = visibleText(
		`${asker} asks on ${issue} (${request.id}): ${request.title ?? ""}${context}`,
	);
	if (request.kind === "decision") {
		return {
			mode: "form",
			message,
			requestedSchema: {
				type: "object",
				properties: {
					option: {
						type: "string",
						title: "Decision",
						oneOf: request.options.map((option) => ({
							const: option.key,
							title: visibleText(option.label),
						})),
					},
					note: {
						type: "string",
						title: "Note",
						description: "Optional: why, or what to keep in mind.",
					},
				},
				required: ["option"],
			},
		};
	}
	return {
		mode: "form",
		message,
		requestedSchema: {
			type: "object",
			properties: { answer: { type: "string", title: "Answer", minLength: 1 } },
			required: ["answer"],
		},
	};
}

/** An accepted form's content as an answer to the request, or null when it doesn't fit (an unknown option, no text). */
export function answerOf(
	request: RequestView,
	content: Record<string, unknown> | undefined,
): { readonly option?: string; readonly body?: string } | null {
	if (content === undefined) return null;
	if (request.kind === "decision") {
		const option = content.option;
		if (typeof option !== "string" || !request.options.some(({ key }) => key === option))
			return null;
		const note = typeof content.note === "string" ? content.note.trim() : "";
		return note === "" ? { option } : { option, body: note };
	}
	const text = typeof content.answer === "string" ? content.answer.trim() : "";
	return text === "" ? null : { body: text };
}

export interface AskContext {
	readonly api: ShipfrApi;
	readonly server: McpServer;
	readonly ctx: ServerContext;
	/** The tool called (`issue_ask`): its name is sealed in the form's state. */
	readonly tool: string;
	readonly codec: RequestStateCodec<AskState>;
	/** The scope of a call that names no project. */
	readonly cwd: string;
	/** The asker: the session's author, as every write of the session is attributed. */
	readonly author: Attribution;
	/** Who the person at the client is: the user ShipFR runs as, which the service stamps in any case. */
	readonly user: string;
	/** The MCP client's name as it introduced itself; empty when it gave none. */
	readonly client: string;
	readonly timeoutMs: number;
	/** Asks the request as `issue_ask` always has: written first, idempotent by its key. */
	readonly ask: () => Promise<Outcome<RequestAsk>>;
}

/**
 * `issue_ask` with elicitation: the request is asked (or, on a 2026-07-28 retry, read again by its sealed state), then
 * a capable client gets its form and the answer is recorded; a client without the capability, or a form not answered,
 * gets the pending request.
 */
export async function askWithElicitation(
	context: AskContext,
): Promise<ToolResult | InputRequiredResult> {
	const { ctx, api, author } = context;
	const state = stateFor(ctx, context.tool);
	if (state === "foreign") {
		return toolResult(
			"issue.ask",
			{
				ok: false,
				error: {
					code: "invalid_input",
					message: `This form's requestState was made by another tool, not ${context.tool}. Nothing was asked or answered.`,
					hint: `Call ${context.tool} again without requestState: it shows a new form.`,
					details: { field: "requestState" },
				},
			},
			author,
		);
	}
	if (state !== undefined) {
		// The client's retry with the form's answer: the request was written on the first round, so it isn't asked again.
		const shown = await api.showRequest({
			scope: { cwd: context.cwd, project: state.project },
			id: state.request,
		});
		if (!shown.ok) return toolResult("issue.ask", shown, author);
		const asked: RequestAsk = {
			project: shown.value.project,
			issue: { uid: shown.value.request.issue.uid ?? "", id: shown.value.request.issue.id },
			request: shown.value.request,
		};
		return settle(context, asked, state.revision, inputResponse(ctx.mcpReq.inputResponses, ANSWER));
	}

	const first = await context.ask();
	const era = elicitationOf(context.server, ctx);
	if (!first.ok || era === null) return toolResult("issue.ask", first, author);
	// A call sent again with its idempotency key gets the first call's answer, `pending` then, even when a person has
	// answered since (in an earlier form, the web or a terminal): the form shows only a request that is pending now.
	const asked = await asItIsNow(context, first.value, first.warnings);
	if (asked.value.request.state !== "pending") return toolResult("issue.ask", asked, author);
	const { request, project } = asked.value;
	const revision = request.revision;
	if (revision === null || request.uid === null || !request.valid) {
		return toolResult("issue.ask", asked, author);
	}
	const form = requestForm(request);
	if (era === "modern") {
		const requestState = await context.codec.mint(
			{ tool: context.tool, project: project.uid, request: request.uid, revision },
			ctx,
		);
		return inputRequired({
			inputRequests: { [ANSWER]: inputRequired.elicit(form) },
			requestState,
		});
	}
	// A 2025 connection: the form is an `elicitation/create` this call waits on. A form that times out, or a connection
	// that goes, leaves the request pending; the agent still gets it, with its ID.
	let view: InputResponseView;
	try {
		const result = await ctx.mcpReq.elicitInput(form, {
			timeout: context.timeoutMs,
			signal: ctx.mcpReq.signal,
		});
		view = {
			kind: "elicit",
			action: result.action,
			...(result.content === undefined
				? {}
				: { content: result.content as Record<string, unknown> }),
		};
	} catch (error) {
		return pending(context, asked.value, waits(request, notAnsweredReason(error)));
	}
	return settle(context, asked.value, revision, view);
}

/** The asked request as it is now; as it was asked when it can't be read again. */
async function asItIsNow(
	context: AskContext,
	asked: RequestAsk,
	warnings: readonly Diagnostic[],
): Promise<{
	readonly ok: true;
	readonly value: RequestAsk;
	readonly warnings: readonly Diagnostic[];
}> {
	const id = asked.request.uid ?? asked.request.id;
	const now = await context.api.showRequest({
		scope: { cwd: context.cwd, project: asked.project.uid },
		id,
	});
	const request = now.ok ? now.value.request : asked.request;
	return { ok: true, value: { ...asked, request }, warnings };
}

/** Records an accepted form as the person's answer, or returns the request still pending with why. */
async function settle(
	context: AskContext,
	asked: RequestAsk,
	revision: string,
	view: InputResponseView,
): Promise<ToolResult> {
	const { request, project } = asked;
	if (view.kind !== "elicit" || view.action !== "accept") {
		const why =
			view.kind !== "elicit"
				? "the client sent no answer to the form"
				: view.action === "decline"
					? "the form was declined"
					: "the form was cancelled";
		return pending(context, asked, waits(request, why));
	}
	const answer = answerOf(request, view.content);
	if (answer === null) {
		return pending(
			context,
			asked,
			waits(
				request,
				request.kind === "decision"
					? "the form's answer named none of the options"
					: "the form's answer had no text",
			),
		);
	}
	const via = (context.client === "" ? "elicitation" : `elicitation ${context.client}`).slice(
		0,
		100,
	);
	const answered = await context.api.answerRequest({
		scope: { cwd: context.cwd, project: project.uid },
		id: request.uid ?? request.id,
		request_revision: revision,
		...answer,
		author: { actor: context.user, via },
	});
	if (answered.ok) {
		return toolResult(
			"issue.ask",
			{
				ok: true,
				value: { project, issue: asked.issue, request: answered.value.request },
				warnings: answered.warnings,
			},
			context.author,
		);
	}
	const code = answered.error.code;
	if (code !== "request.resolved" && code !== "conflict.stale_revision") {
		return toolResult("issue.ask", answered, context.author);
	}
	// Someone answered first (the web, a terminal), or the request changed since the form showed it: the inline answer
	// isn't recorded, and the agent gets the request as it is now.
	const now = await context.api.showRequest({
		scope: { cwd: context.cwd, project: project.uid },
		id: request.uid ?? request.id,
	});
	const current = now.ok ? now.value.request : request;
	const message =
		code === "request.resolved"
			? `${request.id} was resolved first${resolvedBy(current)}, so the answer given in the form was not recorded.`
			: `${request.id} changed since the form showed it, so the answer given in the form was not recorded; it waits for a person, in the web inbox or \`shipfr request answer ${request.id}\` in a terminal, to be answered as it is now.`;
	return toolResult(
		"issue.ask",
		{
			ok: true,
			value: { project, issue: asked.issue, request: current },
			warnings: [warning("request.inline_answer_not_recorded", message)],
		},
		context.author,
	);
}

function pending(context: AskContext, asked: RequestAsk, why: Diagnostic): ToolResult {
	return toolResult("issue.ask", { ok: true, value: asked, warnings: [why] }, context.author);
}

function waits(request: RequestView, why: string): Diagnostic {
	return warning(
		"request.waits_in_inbox",
		`${request.id} wasn't answered inline (${why}), so it waits for a person, in the web inbox or \`shipfr request answer ${request.id}\` in a terminal: read it later with request_show.`,
	);
}

function resolvedBy(request: RequestView): string {
	const resolution = request.resolution;
	if (resolution === null) return "";
	const who = resolution.actor ?? "someone";
	return resolution.via === null ? ` by ${who}` : ` by ${who} (${resolution.via})`;
}

function notAnsweredReason(error: unknown): string {
	if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout)
		return "the form timed out";
	return `the form got no answer: ${error instanceof Error ? error.message : String(error)}`;
}

function warning(code: Diagnostic["code"], message: string): Diagnostic {
	return { code, severity: "warning", message };
}
