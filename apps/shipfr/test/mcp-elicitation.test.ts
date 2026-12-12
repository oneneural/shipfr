import { Client, withInputRequired } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Envelope, Inbox, RequestAsk, RequestShow } from "@shipfr/contracts";
import type { Browser } from "playwright-core";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { bin, shipfr, startService } from "./service-harness.ts";
import { browser, shows } from "./web-harness.ts";

// SHIP-333.4 (ADR 0029, call 3): through the built binary and the service, a client that declares MCP elicitation
// gets issue_ask's question as a form in both protocol eras, and the person's answer is recorded `via: elicitation
// <client>`; a client without it gets the pending request, which the inbox and the web show; an answer given first in
// the web makes the inline one a reported stale answer; and a reconnect mid-form leaves the request pending and
// answerable, refusing the old form's state.

type M = ReturnType<typeof machine>;

/** A Standard Schema that lets any result through: the manual path hands back `input_required` or the tool's result. */
const ANY_RESULT = {
	"~standard": { version: 1, vendor: "test", validate: (value: unknown) => ({ value }) },
} as const;
type Era = "2026-07-28" | "2025-11-25";
type Form = { readonly message: string };
type FormAnswer =
	| { readonly action: "accept"; readonly content: Record<string, unknown> }
	| { readonly action: "decline" | "cancel" };

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

/**
 * `shipfr mcp start` as an agent's client named `name` would run it, on `era`, declaring elicitation when `onForm`
 * answers its forms; `manual` hands a form's `input_required` back to the test instead.
 */
async function connect(
	m: M,
	cwd: string,
	era: Era,
	name: string,
	onForm?: (form: Form) => Promise<FormAnswer>,
	manual = false,
): Promise<Client> {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [bin, "mcp", "start", "--actor", "claude-1"],
		cwd,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: m.home,
			SHIPFR_HOME: m.data,
			NO_COLOR: "1",
		}),
		stderr: "pipe",
	});
	const client = new Client(
		{ name, version: "0" },
		{
			...(era === "2026-07-28"
				? { versionNegotiation: { mode: { pin: "2026-07-28" } } }
				: { supportedProtocolVersions: [era] }),
			...(onForm === undefined && !manual ? {} : { capabilities: { elicitation: {} } }),
			...(manual ? { inputRequired: { autoFulfill: false } } : {}),
		},
	);
	if (onForm !== undefined) {
		client.setRequestHandler(
			"elicitation/create",
			(request) =>
				onForm({ message: (request.params as { message: string }).message }) as Promise<never>,
		);
	}
	await client.connect(transport);
	agents.push(client);
	return client;
}

async function ask(
	client: Client,
	args: Record<string, unknown>,
): Promise<{ data: RequestAsk; warnings: readonly { code: string; message: string }[] }> {
	const result = await client.callTool({ name: "issue_ask", arguments: args });
	const envelope = result.structuredContent as unknown as Envelope<RequestAsk>;
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return {
		data: envelope.data,
		warnings: envelope.meta.warnings,
	};
}

const DECISION = {
	ref: "ATL-42",
	kind: "decision",
	title: "How long should a session last?",
	body: "Sign-in today lasts an hour.",
	options: [
		{ key: "1d", label: "One day" },
		{ key: "1w", label: "One week" },
	],
};

function shown(m: M, cwd: string, id: string): RequestShow {
	const run = shipfr(["request", "show", id, "--json"], cwd, m);
	const envelope = JSON.parse(run.stdout) as Envelope<RequestShow>;
	if (!envelope.ok) throw new Error(run.stdout);
	return envelope.data;
}

/** Answers a request as the web page does: no token, the service's own origin; the service makes it its user's. */
async function answerAsPage(
	address: string,
	id: string,
	revision: string,
	option: string,
): Promise<void> {
	const response = await fetch(`${address}/v1/answerRequest`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin: address,
			"sec-fetch-site": "same-origin",
		},
		body: JSON.stringify({
			scope: { cwd: "/", project: "ATL" },
			id,
			request_revision: revision,
			option,
		}),
	});
	expect(response.status, await response.clone().text()).toBe(200);
}

describe("issue_ask with MCP elicitation, through the service (ADR 0029)", () => {
	it.each([
		["2026-07-28", "claude-code"],
		["2025-11-25", "codex"],
	] as const)(
		"on %s shows the form and records the person's answer via elicitation %s",
		async (era, name) => {
			const m = machine();
			const atlas = m.project("atlas");
			expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
			const { address } = await startService(m);
			const forms: Form[] = [];
			const client = await connect(m, atlas, era, name, async (form) => {
				forms.push(form);
				return { action: "accept", content: { option: "1w", note: "As the docs say." } };
			});
			const { data, warnings } = await ask(client, DECISION);
			expect(forms).toHaveLength(1);
			expect(forms[0]?.message).toContain(
				"claude-1 asks on ATL-42 (ATL-42-q1): How long should a session last?",
			);
			expect(warnings).toStrictEqual([]);
			expect(data.request.state).toBe("answered");
			// On disk, sealed, as a person's answer from that client: the user ShipFR runs as, not the agent.
			const { request } = shown(m, atlas, "ATL-42-q1");
			expect(request.state).toBe("answered");
			expect(request.resolution).toMatchObject({
				outcome: "answered",
				option: "1w",
				body: "As the docs say.",
				via: `elicitation ${name}`,
				agent: null,
				fault: null,
			});
			expect(request.resolution?.actor).not.toBe("claude-1");

			// The web's Resolved tab says where the person answered.
			if (browser === null) return;
			const context = await (browser as Browser).newContext({
				viewport: { width: 1440, height: 900 },
			});
			onTestFinished(() => context.close());
			const page = await context.newPage();
			await page.goto(`${address}/inbox?tab=resolved`);
			await shows(
				page,
				`document.querySelector('[data-request="ATL-42-q1"][data-request-state="answered"]')?.textContent.includes("inline in an agent's client") === true`,
			);
		},
	);

	it.each([
		["2026-07-28", "claude-code"],
		["2025-11-25", "codex"],
	] as const)(
		"on %s shows no form again when an answered ask is sent again with its key",
		async (era, name) => {
			const m = machine();
			const atlas = m.project("atlas");
			expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
			await startService(m);
			const forms: Form[] = [];
			const client = await connect(m, atlas, era, name, async (form) => {
				forms.push(form);
				return { action: "accept", content: { option: "1w" } };
			});
			const keyed = { ...DECISION, idempotency_key: "ask-session-length" };
			expect((await ask(client, keyed)).data.request.state).toBe("answered");
			expect(forms).toHaveLength(1);
			// The client gave up waiting and the agent sends the ask again with its key, as the tool says to: the
			// service replays the first answer (pending then), but the person has answered, so no form shows again.
			const { data, warnings } = await ask(client, keyed);
			expect(forms).toHaveLength(1);
			expect(warnings.map(({ code }) => code)).toStrictEqual(["idempotency.replayed"]);
			expect(data.request).toMatchObject({ id: "ATL-42-q1", state: "answered" });
			expect(data.request.resolution).toMatchObject({ option: "1w", via: `elicitation ${name}` });
			expect(shown(m, atlas, "ATL-42-q1").request.resolution).toMatchObject({ option: "1w" });
		},
	);

	it("gives a client without elicitation the pending request, which the inbox and the web show", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const { address } = await startService(m);
		const client = await connect(m, atlas, "2026-07-28", "plain-client");
		const { data, warnings } = await ask(client, DECISION);
		expect(data.request).toMatchObject({ id: "ATL-42-q1", state: "pending" });
		expect(warnings).toStrictEqual([]);
		const inbox = JSON.parse(shipfr(["inbox", "--json"], atlas, m).stdout) as Envelope<Inbox>;
		if (!inbox.ok) throw new Error(JSON.stringify(inbox.error));
		expect(inbox.data.items.map(({ request }) => request.id)).toStrictEqual(["ATL-42-q1"]);

		if (browser === null) return;
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
		});
		onTestFinished(() => context.close());
		const page = await context.newPage();
		await page.goto(`${address}/inbox`);
		await shows(
			page,
			`document.querySelector('[data-request="ATL-42-q1"]')?.dataset.requestState === "pending"`,
		);
	});

	it("reports an answer given first in the web, and records nothing from the form", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const { address } = await startService(m);
		const client = await connect(m, atlas, "2026-07-28", "claude-code", async () => {
			// While the form is open, the person answers in the web first.
			const { request } = shown(m, atlas, "ATL-42-q1");
			await answerAsPage(address, request.id, request.revision as string, "1d");
			return { action: "accept", content: { option: "1w" } };
		});
		const { data, warnings } = await ask(client, DECISION);
		expect(data.request.state).toBe("answered");
		expect(data.request.resolution).toMatchObject({ option: "1d", via: "web" });
		expect(warnings.map(({ code }) => code)).toStrictEqual(["request.inline_answer_not_recorded"]);
		expect(warnings[0]?.message).toMatch(
			/^ATL-42-q1 was resolved first by .+ \(web\), so the answer given in the form was not recorded\.$/,
		);
		expect(shown(m, atlas, "ATL-42-q1").request.resolution).toMatchObject({
			option: "1d",
			via: "web",
		});
	});

	it("leaves a declined form's request pending, and says it waits in the inbox", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		await startService(m);
		const client = await connect(m, atlas, "2025-11-25", "codex", async () => ({
			action: "decline",
		}));
		const { data, warnings } = await ask(client, DECISION);
		expect(data.request.state).toBe("pending");
		expect(warnings.map(({ code }) => code)).toStrictEqual(["request.waits_in_inbox"]);
		expect(shown(m, atlas, "ATL-42-q1").request).toMatchObject({
			state: "pending",
			resolution: null,
		});
	});

	it("keeps a request pending and answerable across a reconnect mid-form, and refuses the old form's state", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const { address } = await startService(m);
		const toolCall = (client: Client, params: Record<string, unknown>) =>
			client.request(
				{ method: "tools/call", params: { name: "issue_ask", arguments: DECISION, ...params } },
				withInputRequired(ANY_RESULT),
				{ allowInputRequired: true },
			);
		const first = await connect(m, atlas, "2026-07-28", "claude-code", undefined, true);
		const form = (await toolCall(first, {})) as { resultType?: string; requestState?: string };
		expect(form.resultType).toBe("input_required");
		// The connection goes with the form open: the request is already on disk, pending.
		await first.close();
		expect(shown(m, atlas, "ATL-42-q1").request.state).toBe("pending");

		const second = await connect(m, atlas, "2026-07-28", "claude-code", undefined, true);
		await expect(
			toolCall(second, {
				inputResponses: { answer: { action: "accept", content: { option: "1w" } } },
				requestState: form.requestState,
			}),
		).rejects.toThrow(/Invalid or expired requestState/);
		const later = (await second.callTool({ name: "request_show", arguments: { id: "ATL-42-q1" } }))
			.structuredContent as unknown as Envelope<RequestShow>;
		expect(later.ok && later.data.request.state).toBe("pending");
		// Still answerable, from the web.
		const { request } = shown(m, atlas, "ATL-42-q1");
		await answerAsPage(address, request.id, request.revision as string, "1d");
		expect(shown(m, atlas, "ATL-42-q1").request.resolution).toMatchObject({
			option: "1d",
			via: "web",
		});
	});
});
