import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	Envelope,
	IssueContext,
	McpEntry,
	RequestAsk,
	RequestResolve,
	RequestShow,
	RequestView,
	WebOpen,
} from "@shipfr/contracts";
import type { Browser } from "playwright-core";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { main } from "../src/compose.ts";
import { failed, machine, success } from "./harness.ts";
import { bin, shipfr, startService } from "./service-harness.ts";
import { browser, shows } from "./web-harness.ts";

// SHIP-560 (ADR 0029, "When a resolution counts"): the entry `mcp setup` writes names no actor, so its agent asks under
// the person's own user name. The person answers on the page and in a terminal all the same, the agent reads the answer
// as the person's, and an agent's own routes (MCP, the CLI without a terminal) stay shut.

type M = ReturnType<typeof machine>;
type Asker = { readonly name: string; readonly setup: readonly string[]; readonly extra: string[] };

const user = userInfo().username;

/** How the agent's server is started: the entry as `mcp setup` writes it, and a control that names an actor. */
const ASKERS: readonly Asker[] = [
	{ name: "the entry as setup writes it", setup: [], extra: [] },
	{ name: "the entry with --agent", setup: ["--agent", "claude-1"], extra: [] },
	{ name: "an entry that names an actor", setup: [], extra: ["--actor", "agent-1"] },
];

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

/** A project, its service, and an agent connected through the entry `mcp setup --write` put in `.mcp.json`. */
async function connected(asker: Asker) {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	expect((await m.run(["agent", "add", "claude-1"], atlas)).code).toBe(0);
	const setup = await m.run(["mcp", "setup", "claude-code", ...asker.setup, "--write"], atlas);
	expect(setup.code, setup.stderr).toBe(0);
	const { address } = await startService(m);
	const written = JSON.parse(readFileSync(join(atlas, ".mcp.json"), "utf8")) as {
		mcpServers: { shipfr: McpEntry };
	};
	const { command, args } = written.mcpServers.shipfr;
	expect(command).toBe("shipfr");
	const client = new Client({ name: "claude-code", version: "0" });
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [bin, ...args, ...asker.extra],
			cwd: atlas,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
			}),
			stderr: "pipe",
		}),
	);
	agents.push(client);
	return { m, atlas, address, client };
}

async function tool<T>(client: Client, name: string, args: Record<string, unknown>) {
	const result = await client.callTool({ name, arguments: args });
	return result.structuredContent as unknown as Envelope<T>;
}

async function ask(client: Client, title: string, extra: object = {}): Promise<RequestView> {
	const asked = await tool<RequestAsk>(client, "issue_ask", {
		ref: "ATL-42",
		kind: "question",
		title,
		...extra,
	});
	if (!asked.ok) throw new Error(JSON.stringify(asked.error));
	return asked.data.request;
}

/** `shipfr <args>` in-process as from a terminal where the person types yes. */
async function inTerminal(
	m: M,
	args: readonly string[],
	cwd: string,
	env: Readonly<Record<string, string>> = {},
) {
	let stdout = "";
	let stderr = "";
	const code = await main({
		argv: args,
		cwd,
		env: { HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1", ...env },
		platform: process.platform,
		home: m.home,
		user,
		stdin: {
			isTTY: true,
			async *[Symbol.asyncIterator]() {
				yield "yes\n";
			},
		},
		stdout: { write: (text: string) => (stdout += text), isTTY: true },
		stderr: { write: (text: string) => (stderr += text), isTTY: true },
	});
	return { code, stdout, stderr };
}

async function answerAsPage(address: string, request: RequestView, body: string) {
	const response = await fetch(`${address}/v1/answerRequest`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin: address,
			"sec-fetch-site": "same-origin",
		},
		body: JSON.stringify({
			scope: { cwd: "/", project: "ATL" },
			id: request.id,
			request_revision: request.revision,
			body,
		}),
	});
	return (await response.json()) as { ok: boolean };
}

describe("a person answers the agent mcp setup connected", () => {
	it.each(ASKERS)("on the page and in a terminal: $name", async (asker) => {
		const { m, atlas, address, client } = await connected(asker);
		const own = asker.extra.length === 0;
		const onPage = await ask(client, "Which provider?");
		const inShell = await ask(client, "Which region?");
		expect(onPage).toMatchObject({
			actor: own ? user : "agent-1",
			agent: asker.setup.length === 0 ? null : "claude-1",
			answer_by: "person",
		});

		expect(await answerAsPage(address, onPage, "Provider A.")).toMatchObject({ ok: true });
		const typed = await inTerminal(
			m,
			["request", "answer", inShell.id, "--text", "Europe."],
			atlas,
		);
		expect(typed.code, typed.stderr).toBe(0);
		expect(typed.stdout).toContain(`${user} (terminal)${own ? ", a person's answer" : ""}\n`);

		// The same session reads both, and its context pack says whose they are.
		for (const [request, via, body] of [
			[onPage, "web", "Provider A."],
			[inShell, "terminal", "Europe."],
		] as const) {
			const read = await tool<RequestShow>(client, "request_show", { id: request.id });
			expect(read).toMatchObject({
				ok: true,
				data: {
					request: {
						state: "answered",
						resolution: { actor: user, agent: null, via, body, counts: true },
					},
				},
			});
		}
		const pack = await tool<IssueContext>(client, "issue_context", { ref: "ATL-42" });
		if (!pack.ok) throw new Error(JSON.stringify(pack.error));
		const whose = own ? ", a person's answer," : "";
		expect(pack.data.markdown).toContain(`- State: answered: by ${user} (web)${whose} at `);
		expect(pack.data.markdown).toContain(`- State: answered: by ${user} (terminal)${whose} at `);
	});

	it("in a terminal whose launcher set SHIPFR_AGENT or SHIPFR_ACTOR to the asker's", async () => {
		const { m, atlas, client } = await connected(ASKERS[1] as Asker);
		// The asker's profile in the shell: an answer never carries it, so it is the person's.
		const first = await ask(client, "Which provider?");
		const env = { SHIPFR_AGENT: "claude-1" };
		const byProfile = await inTerminal(
			m,
			["request", "answer", first.id, "--text", "A"],
			atlas,
			env,
		);
		expect(byProfile.code, byProfile.stderr).toBe(0);
		// The asker's name in the shell: a terminal answer all the same, as a plan's approval is.
		const asked = success<RequestAsk>(
			await m.runWith(
				{ SHIPFR_ACTOR: "agent-1" },
				["issue", "ask", "ATL-42", "Which region?", "--json"],
				atlas,
			),
		).data.request;
		const byName = await inTerminal(m, ["request", "answer", asked.id, "--text", "B"], atlas, {
			SHIPFR_ACTOR: "agent-1",
		});
		expect(byName.code, byName.stderr).toBe(0);
		for (const [id, actor] of [
			[first.id, user],
			[asked.id, "agent-1"],
		] as const) {
			const read = await tool<RequestShow>(client, "request_show", { id });
			expect(read).toMatchObject({
				data: {
					request: {
						state: "answered",
						resolution: { actor, agent: null, via: "terminal", counts: true },
					},
				},
			});
		}
	});
});

describe("an agent's own routes to a person's request stay shut", () => {
	it.each(ASKERS)("$name", async (asker) => {
		const { m, atlas, client } = await connected(asker);
		const request = await ask(client, "Which provider?");
		const actor = request.actor as string;

		const mcp = await tool<RequestResolve>(client, "request_answer", {
			id: request.id,
			request_revision: request.revision,
			body: "A",
		});
		expect(mcp).toMatchObject({ ok: false, error: { code: "request.own_request" } });
		if (!mcp.ok) {
			expect(mcp.error.hint).toContain("the web inbox (`shipfr open`)");
			expect(mcp.error.hint).toContain(`\`shipfr request answer ${request.id}\` in a terminal`);
		}

		const named = ["--expected-revision", request.revision ?? ""];
		const answer = ["request", "answer", request.id, "--text", "A", ...named];
		// Without a terminal: under the asker's name, with --json and without; and under another name.
		const own = await m.runWith({ SHIPFR_ACTOR: actor }, [...answer, "--json"], atlas);
		expect(failed(own).error.code).toBe("request.own_request");
		const plain = await m.runWith({ SHIPFR_ACTOR: actor }, answer, atlas);
		expect(plain.code).toBe(5);
		expect(plain.stderr).toContain(`${actor} asked ${request.id}`);
		expect(plain.stderr).toContain("in a terminal, without --json");
		const other = await m.run([...answer, "--actor", "x", "--json"], atlas);
		expect(failed(other).error.code).toBe("request.person_required");
		// --json in a terminal is a program's answer too.
		const json = await inTerminal(m, [...answer, "--json"], atlas, { SHIPFR_ACTOR: actor });
		expect(json.code).toBe(5);
		expect(json.stdout).toContain('"request.own_request"');

		const read = await tool<RequestShow>(client, "request_show", { id: request.id });
		expect(read).toMatchObject({ data: { request: { state: "pending", resolution: null } } });
	});
});

describe.skipIf(browser === null)("the inbox answers the agent mcp setup connected", () => {
	it.each(["light", "dark"] as const)(
		"on the page, and says who asked and who answered (%s)",
		async (colorScheme) => {
			const { m, atlas, address, client } = await connected(ASKERS[0] as Asker);
			const request = await ask(client, "Which provider?");
			const open = JSON.parse(
				shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
			) as Envelope<WebOpen>;
			if (!open.ok) throw new Error(JSON.stringify(open.error));
			const context = await (browser as Browser).newContext({ colorScheme });
			onTestFinished(() => context.close());
			const page = await context.newPage();
			await page.goto(open.data.url);
			await page.waitForSelector('[data-issue="ATL-42"]');
			await page.goto(`${address}/inbox`);
			const card = `document.querySelector('[data-request="${request.id}"]')`;
			await shows(page, `${card}?.textContent.includes(${JSON.stringify(`${user} through MCP`)})`);
			await page.fill(`[data-request="${request.id}"] [data-request-answer]`, "Provider A.");
			await page.click(`[data-request="${request.id}"] [data-request-send]`);
			await shows(page, `!${card}`);
			await page.click('[data-inbox-choice="tab:resolved"]');
			await shows(
				page,
				`${card}?.textContent.includes(${JSON.stringify(`Answered by ${user}, a person, in the web`)})`,
			);
			const read = await tool<RequestShow>(client, "request_show", { id: request.id });
			expect(read).toMatchObject({
				data: { request: { state: "answered", resolution: { via: "web", body: "Provider A." } } },
			});
		},
	);
});
