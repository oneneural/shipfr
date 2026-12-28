import { Client, InMemoryTransport, withInputRequired } from "@modelcontextprotocol/client";
import type { ServerContext } from "@modelcontextprotocol/server";
import type {
	AnswerRequestInput,
	Outcome,
	ProjectRef,
	RequestAsk,
	RequestView,
	ShipfrApi,
	ShipfrError,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { answerOf, askStateCodec, requestForm } from "../src/elicit.ts";
import { runMcpServer } from "../src/index.ts";

// ADR 0029, call 3: issue_ask on a client that declares elicitation shows the person a form, in both protocol eras,
// and records an accepted form as the person's answer; every other outcome leaves the request pending in the inbox.

const PROJECT: ProjectRef = {
	uid: "019b0000-0000-7000-8000-000000000001",
	key: "ATL",
	name: "Atlas",
	path: "/dev/atlas",
	state: "ok",
};
const ISSUE = { uid: "019b0000-0000-7000-8000-000000000002", id: "ATL-42" };

function requestView(kind: "decision" | "question"): RequestView {
	return {
		id: "ATL-42-q1",
		uid: "019b0000-0000-7000-8000-000000000003",
		file: ".shipfr/requests/ATL-42-q1.md",
		issue: ISSUE,
		kind,
		title: kind === "decision" ? "How long should a session last?" : "Which screenshots go in?",
		options:
			kind === "decision"
				? [
						{ key: "1d", label: "One day", description: null },
						{ key: "1w", label: "One week", description: null },
					]
				: [],
		answer_by: "person",
		to: null,
		execution: null,
		actor: "claude-1",
		agent: null,
		via: "mcp claude-code",
		session: "s-1",
		created_at: "2026-12-07T10:00:00.000Z",
		body: "Sign-in today lasts an hour.",
		state: "pending",
		resolution: null,
		valid: true,
		revision: "sha256:aaaa",
		diagnostics: [],
	};
}

interface Fake {
	readonly api: ShipfrApi;
	readonly asks: unknown[];
	readonly answers: AnswerRequestInput[];
	request: RequestView;
	/** What the next `answerRequest` refuses with, as if the web had answered first or the file changed. */
	refuse?: { readonly error: ShipfrError; readonly now: RequestView };
}

const ok = <T>(value: T): Outcome<T> => ({ ok: true, value, warnings: [] });

/** A ShipfrApi with the three request calls `issue_ask` makes; anything else fails the test. */
function fake(kind: "decision" | "question"): Fake {
	const state: Fake = { api: {} as ShipfrApi, asks: [], answers: [], request: requestView(kind) };
	const receipts = new Map<string, Outcome<RequestAsk>>();
	const handlers: Partial<Record<keyof ShipfrApi, (input: never) => Promise<unknown>>> = {
		// As core: a call sent again with its idempotency key gets the first call's answer, as the request was then.
		askRequest: async (input: { readonly idempotency_key?: string }) => {
			state.asks.push(input);
			const key = input.idempotency_key;
			const replayed = key === undefined ? undefined : receipts.get(key);
			if (replayed !== undefined) return replayed;
			const asked = ok({ project: PROJECT, issue: ISSUE, request: state.request });
			if (key !== undefined) receipts.set(key, asked);
			return asked;
		},
		showRequest: async () => ok({ project: PROJECT, request: state.request }),
		answerRequest: async (input: AnswerRequestInput) => {
			state.answers.push(input);
			if (state.refuse !== undefined) {
				state.request = state.refuse.now;
				return { ok: false, error: state.refuse.error };
			}
			state.request = {
				...state.request,
				state: "answered",
				revision: "sha256:bbbb",
				resolution: {
					id: "ATL-42-q1-resolution",
					uid: "019b0000-0000-7000-8000-000000000004",
					file: ".shipfr/requests/ATL-42-q1-resolution.md",
					outcome: "answered",
					option: input.option ?? null,
					actor: input.author?.actor ?? null,
					agent: null,
					via: input.author?.via ?? null,
					session: null,
					created_at: "2026-12-07T10:01:00.000Z",
					request_revision: input.request_revision,
					body: input.body ?? "",
					verified: true,
					fault: null,
				} as unknown as RequestView["resolution"],
			};
			return ok({ project: PROJECT, issue: ISSUE, request: state.request });
		},
	};
	(state as { api: ShipfrApi }).api = new Proxy({} as ShipfrApi, {
		get: (_, name) =>
			handlers[name as keyof ShipfrApi] ??
			(async () => {
				throw new Error(`issue_ask called ${String(name)}`);
			}),
	});
	return state;
}

const open: { close(): Promise<void> }[] = [];
/** Each connection its own MCP session, as `shipfr mcp start` gives each process one. */
let sessions = 0;
afterEach(async () => {
	for (const item of open.splice(0)) await item.close();
});

type Era = "2026-07-28" | "2025-11-25";
type FormAnswer =
	| { readonly action: "accept"; readonly content: Record<string, unknown> }
	| { readonly action: "decline" | "cancel" }
	| "never";

/** A client of `era` that declares elicitation (unless `capable` is false) and answers every form with `answer`. */
async function connect(
	api: ShipfrApi,
	era: Era,
	answer: FormAnswer,
	options: {
		readonly capable?: boolean;
		readonly manual?: boolean;
		readonly timeoutMs?: number;
	} = {},
): Promise<{ client: Client; forms: { message: string; requestedSchema: unknown }[] }> {
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	const server = runMcpServer({
		api,
		cwd: "/dev/atlas",
		version: "1.2.3",
		transport: serverSide,
		holder: { token: "t".repeat(43), actor: "claude-1", session: `s-${++sessions}` },
		user: "dana",
		...(options.timeoutMs === undefined ? {} : { elicitTimeoutMs: options.timeoutMs }),
	});
	open.push(server);
	const client = new Client(
		{ name: "claude-code", version: "0" },
		{
			...(era === "2026-07-28"
				? { versionNegotiation: { mode: { pin: "2026-07-28" } } }
				: { supportedProtocolVersions: [era] }),
			...(options.capable === false ? {} : { capabilities: { elicitation: {} } }),
			...(options.manual === true ? { inputRequired: { autoFulfill: false } } : {}),
		},
	);
	const forms: { message: string; requestedSchema: unknown }[] = [];
	if (options.capable !== false) {
		client.setRequestHandler("elicitation/create", async (request) => {
			const params = request.params as { message: string; requestedSchema: unknown };
			forms.push({ message: params.message, requestedSchema: params.requestedSchema });
			if (answer === "never") return new Promise<never>(() => undefined);
			// A test's answer may break the form's schema on purpose (an unknown option).
			return answer as never;
		});
	}
	await client.connect(clientSide);
	open.push(client);
	return { client, forms };
}

async function ask(client: Client, args: Record<string, unknown> = {}) {
	if (args.kind === "decision") {
		args = {
			...args,
			options: [
				{ key: "1d", label: "One day" },
				{ key: "1w", label: "One week" },
			],
		};
	}
	const result = await client.callTool({
		name: "issue_ask",
		arguments: {
			ref: "ATL-42",
			kind: "question",
			title: "How long should a session last?",
			...args,
		},
	});
	return {
		envelope: result.structuredContent as {
			ok: boolean;
			data?: { request: RequestView };
			meta?: { warnings: { code: string; message: string }[] };
			error?: { code: string };
		},
		isError: result.isError,
	};
}

describe.each(["2026-07-28", "2025-11-25"] as const)("issue_ask with elicitation, %s", (era) => {
	it("shows a decision's options in a form and records the choice as the person's, via elicitation <client>", async () => {
		const f = fake("decision");
		const { client, forms } = await connect(f.api, era, {
			action: "accept",
			content: { option: "1w", note: "As the docs say." },
		});
		const { envelope } = await ask(client, { kind: "decision" });
		expect(forms).toHaveLength(1);
		expect(forms[0]?.message).toContain(
			"claude-1 asks on ATL-42 (ATL-42-q1): How long should a session last?",
		);
		expect(forms[0]?.message).toContain("Sign-in today lasts an hour.");
		expect(forms[0]?.requestedSchema).toMatchObject({
			properties: {
				option: {
					oneOf: [
						{ const: "1d", title: "One day" },
						{ const: "1w", title: "One week" },
					],
				},
			},
			required: ["option"],
		});
		// Asked once: the retry carries the sealed state and reads the request instead of asking again.
		expect(f.asks).toHaveLength(1);
		expect(f.answers).toStrictEqual([
			{
				scope: { cwd: "/dev/atlas", project: PROJECT.uid },
				id: requestView("decision").uid,
				request_revision: "sha256:aaaa",
				option: "1w",
				body: "As the docs say.",
				author: { actor: "dana", via: "elicitation claude-code" },
			},
		]);
		expect(envelope.ok).toBe(true);
		expect(envelope.data?.request.state).toBe("answered");
		expect(envelope.meta?.warnings).toStrictEqual([]);
	});

	it("takes a question's text", async () => {
		const f = fake("question");
		const { client } = await connect(f.api, era, {
			action: "accept",
			content: { answer: "  The sign-in page and the board.  " },
		});
		const { envelope } = await ask(client);
		expect(f.answers[0]).toMatchObject({ body: "The sign-in page and the board." });
		expect(f.answers[0]?.option).toBeUndefined();
		expect(envelope.data?.request.state).toBe("answered");
	});

	it.each([
		[{ action: "decline" } as const, "the form was declined"],
		[{ action: "cancel" } as const, "the form was cancelled"],
		// A 2025 client's SDK refuses to send an answer outside the form's schema; a 2026 one sends it, and ShipFR refuses.
		[
			{ action: "accept", content: { option: "1y" } } as const,
			/named none of the options|got no answer/,
		],
	])("leaves the request pending in the inbox when %j", async (answer, why) => {
		const f = fake("decision");
		const { client } = await connect(f.api, era, answer);
		const { envelope, isError } = await ask(client, { kind: "decision" });
		expect(isError).toBeUndefined();
		expect(f.answers).toStrictEqual([]);
		expect(envelope.data?.request).toMatchObject({ id: "ATL-42-q1", state: "pending" });
		expect(envelope.meta?.warnings.map(({ code }) => code)).toStrictEqual([
			"request.waits_in_inbox",
		]);
		expect(envelope.meta?.warnings[0]?.message).toMatch(why);
	});

	it("reports the answer given first elsewhere, and doesn't record the inline one", async () => {
		const f = fake("decision");
		f.refuse = {
			error: { code: "request.resolved", message: "ATL-42-q1 was answered first." },
			now: {
				...requestView("decision"),
				state: "answered",
				resolution: { actor: "dana", via: "web" } as RequestView["resolution"],
			},
		};
		const { client } = await connect(f.api, era, { action: "accept", content: { option: "1d" } });
		const { envelope, isError } = await ask(client, { kind: "decision" });
		expect(isError).toBeUndefined();
		expect(envelope.data?.request.state).toBe("answered");
		expect(envelope.meta?.warnings).toStrictEqual([
			{
				code: "request.inline_answer_not_recorded",
				severity: "warning",
				message:
					"ATL-42-q1 was resolved first by dana (web), so the answer given in the form was not recorded.",
			},
		]);
	});

	it("says a request edited since the form showed it waits in the inbox", async () => {
		const f = fake("question");
		f.refuse = {
			error: { code: "conflict.stale_revision", message: "It changed." },
			now: { ...requestView("question"), revision: "sha256:cccc" },
		};
		const { client } = await connect(f.api, era, {
			action: "accept",
			content: { answer: "Both." },
		});
		const { envelope } = await ask(client);
		expect(envelope.data?.request).toMatchObject({ state: "pending", revision: "sha256:cccc" });
		expect(envelope.meta?.warnings[0]?.code).toBe("request.inline_answer_not_recorded");
		expect(envelope.meta?.warnings[0]?.message).toContain(
			"waits for a person, in the web inbox or `shipfr request answer ATL-42-q1` in a terminal",
		);
	});

	it("returns the pending request at once to a client without the capability", async () => {
		const f = fake("decision");
		const { client, forms } = await connect(f.api, era, "never", { capable: false });
		const { envelope } = await ask(client, { kind: "decision" });
		expect(forms).toStrictEqual([]);
		expect(f.answers).toStrictEqual([]);
		expect(envelope.data?.request.state).toBe("pending");
		expect(envelope.meta?.warnings).toStrictEqual([]);
	});

	it("shows no form for a request answered since, when the ask is sent again with its key", async () => {
		const f = fake("decision");
		const before = await connect(f.api, era, "never", { capable: false });
		const key = { kind: "decision", idempotency_key: "ask-1" };
		expect((await ask(before.client, key)).envelope.data?.request.state).toBe("pending");
		// A person answers (an earlier form, the web, a terminal); the agent's client sends the ask again with its key.
		f.request = { ...f.request, state: "answered", revision: "sha256:bbbb" };
		const { client, forms } = await connect(f.api, era, "never");
		const { envelope } = await ask(client, key);
		expect(f.asks).toHaveLength(2);
		expect(forms).toStrictEqual([]);
		expect(f.answers).toStrictEqual([]);
		expect(envelope.data?.request).toMatchObject({ state: "answered", revision: "sha256:bbbb" });
		expect(envelope.meta?.warnings).toStrictEqual([]);
	});
});

describe("issue_ask's form on a 2025 connection", () => {
	it("returns the pending request with its ID when the form times out", async () => {
		const f = fake("question");
		const { client, forms } = await connect(f.api, "2025-11-25", "never", { timeoutMs: 200 });
		const { envelope, isError } = await ask(client);
		expect(forms).toHaveLength(1);
		expect(isError).toBeUndefined();
		expect(envelope.data?.request).toMatchObject({ id: "ATL-42-q1", state: "pending" });
		expect(envelope.meta?.warnings[0]).toMatchObject({ code: "request.waits_in_inbox" });
		expect(envelope.meta?.warnings[0]?.message).toContain("timed out");
	});
});

describe("issue_ask's requestState on 2026-07-28", () => {
	const callTool = (client: Client, params: Record<string, unknown>) =>
		client.request(
			{
				method: "tools/call",
				params: {
					name: "issue_ask",
					arguments: { ref: "ATL-42", kind: "question", title: "T" },
					...params,
				},
			},
			withInputRequired(z.looseObject({})),
			{ allowInputRequired: true },
		);

	it("is sealed: a tampered state is refused before the tool runs, and nothing is answered", async () => {
		const f = fake("decision");
		const { client } = await connect(f.api, "2026-07-28", "never", { manual: true });
		const first = (await callTool(client, {})) as { resultType?: string; requestState?: string };
		expect(first.resultType).toBe("input_required");
		const state = first.requestState as string;
		expect(state.startsWith("v1.")).toBe(true);
		// The payload is readable but not forgeable: changing the revision breaks the MAC.
		const [version, body, mac] = state.split(".");
		const payload = JSON.parse(Buffer.from(body as string, "base64url").toString("utf8"));
		payload.p.revision = "sha256:ffff";
		const tampered = `${version}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${mac}`;
		const answer = { answer: { action: "accept", content: { option: "1d" } } };
		await expect(
			callTool(client, { inputResponses: answer, requestState: tampered }),
		).rejects.toThrow(/Invalid or expired requestState/);
		expect(f.answers).toStrictEqual([]);
		// The genuine state still answers it.
		const done = (await callTool(client, { inputResponses: answer, requestState: state })) as {
			structuredContent?: { data?: { request: RequestView } };
		};
		expect(done.structuredContent?.data?.request.state).toBe("answered");
		expect(f.answers).toHaveLength(1);
	});

	it("is bound to the tool that showed the form: another tool's state is refused, and nothing is asked", async () => {
		const f = fake("question");
		const { client } = await connect(f.api, "2026-07-28", "never", { manual: true });
		// Sealed with this process's key and this session, as a real state is, but minted for another tool.
		const ctx = { mcpReq: { method: "tools/call" } } as unknown as ServerContext;
		const foreign = await askStateCodec(`s-${sessions}`).mint(
			{
				tool: "issue_other",
				project: PROJECT.uid,
				request: "019b0000-0000-7000-8000-000000000003",
				revision: "sha256:aaaa",
			},
			ctx,
		);
		const refused = (await callTool(client, {
			inputResponses: { answer: { action: "accept", content: { answer: "Both." } } },
			requestState: foreign,
		})) as { isError?: boolean; structuredContent?: { error?: unknown } };
		expect(refused.isError).toBe(true);
		expect(refused.structuredContent?.error).toMatchObject({
			code: "invalid_input",
			details: { field: "requestState" },
		});
		expect(f.answers).toStrictEqual([]);
		expect(f.asks).toStrictEqual([]);
	});

	it("from another connection is refused: a reconnect leaves the request pending", async () => {
		const f = fake("question");
		const first = await connect(f.api, "2026-07-28", "never", { manual: true });
		const shown = (await callTool(first.client, {})) as { requestState?: string };
		await first.client.close();
		const second = await connect(f.api, "2026-07-28", "never", { manual: true });
		// Another session's state is bound to that session: refused, and the request is untouched.
		await expect(
			callTool(second.client, {
				inputResponses: { answer: { action: "accept", content: { answer: "Both." } } },
				requestState: shown.requestState,
			}),
		).rejects.toThrow(/Invalid or expired requestState/);
		expect(f.answers).toStrictEqual([]);
		expect(f.request.state).toBe("pending");
	});
});

describe("the form", () => {
	it("shows the person what can't be seen in a request, and keeps the option's key", () => {
		const asked = requestView("decision");
		const form = requestForm({
			...asked,
			title: "Drop\u200b it?",
			body: "Now\u202e.\nनमस्ते क्\u200dष",
			options: [{ key: "1d", label: "One\u00ad day", description: null }],
		});
		expect(form.message).toContain("Drop\\u200b it?\n\nNow\\u202e.\nनमस्ते क्\u200dष");
		expect(JSON.stringify(form.requestedSchema)).toContain(
			JSON.stringify([{ const: "1d", title: "One\\u00ad day" }]),
		);
	});

	it("keeps a long context short, and reads only a known option or some text", () => {
		const long = { ...requestView("question"), body: "x".repeat(3000) };
		expect(requestForm(long).message.length).toBeLessThan(2200);
		expect(requestForm(long).message).toContain("`shipfr request show ATL-42-q1` shows them all.");
		const decision = requestView("decision");
		expect(answerOf(decision, { option: "1d" })).toStrictEqual({ option: "1d" });
		expect(answerOf(decision, { option: "1d", note: " " })).toStrictEqual({ option: "1d" });
		expect(answerOf(decision, { option: "2d" })).toBeNull();
		expect(answerOf(requestView("question"), { answer: "   " })).toBeNull();
		expect(answerOf(requestView("question"), undefined)).toBeNull();
	});
});
