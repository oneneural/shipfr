import { userInfo } from "node:os";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { ControlShow, Envelope, IssueClaim, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { bin, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows, showsLive } from "./web-harness.ts";

// SHIP-335.6, ADR 0030: a person cancels and retries an agent's attempt from the web, in a real browser
// (web-harness.ts) against the built binary and web build. Cancel from the Agent work panel, written as the local user
// from the web; the runner acknowledges through MCP and releases with the control, and the panel shows it acknowledged
// and then done without a reload. Retry from the palette; the runner starts the next attempt with the control as its
// dispatch key, and the attempts chain shows it as the retry of e1, with e1 kept. A runner that takes cancel only shows
// that it can't retry, and the palette doesn't offer it. axe finds nothing in light, dark and at 820 px. Each wait on
// the runner's write is the live budget (`showsLive`); the others are arrival checks (`shows`).

type M = ReturnType<typeof machine>;

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

/** An MCP session in `cwd` as the runner herdr, which lists `controls`. */
async function runner(m: M, cwd: string, controls: string): Promise<Client> {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [bin, "mcp", "start", "--actor", "claude-1"],
		cwd,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: m.home,
			SHIPFR_HOME: m.data,
			NO_COLOR: "1",
			SHIPFR_RUNNER: "herdr",
			SHIPFR_RUNNER_CONTROLS: controls,
		}),
		stderr: "pipe",
	});
	const client = new Client({ name: "web-controls-test", version: "0" });
	await client.connect(transport);
	agents.push(client);
	return client;
}

async function call<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
	const result = await client.callTool({ name, arguments: args });
	const answer = result.structuredContent as unknown as Envelope<T>;
	if (!answer.ok) throw new Error(JSON.stringify(answer.error));
	return answer.data;
}

async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

const control$ = (id: string): string => `document.querySelector('[data-control="${id}"]')`;
const stateOf = (id: string): string => `${control$(id)}?.dataset.controlState`;
const text = (selector: string): string =>
	`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ""`;

/** A project, the service, and a page signed in at `path`. */
async function setup(
	colorScheme: "light" | "dark",
	width: number,
): Promise<{ m: M; atlas: string; address: string; page: Page }> {
	const m = machine();
	const atlas = m.project("atlas");
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	const { address } = await startService(m);
	const open = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
	) as Envelope<WebOpen>;
	if (!open.ok) throw new Error(JSON.stringify(open.error));
	const context = await (browser as Browser).newContext({
		viewport: { width, height: 900 },
		colorScheme,
	});
	onTestFinished(() => context.close());
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	onTestFinished(() => expect(errors, "page errors").toStrictEqual([]));
	await page.goto(open.data.url);
	await page.waitForSelector('[data-issue="ATL-42"]');
	return { m, atlas, address, page };
}

function shownControl(m: M, atlas: string, id: string): ControlShow {
	const run = shipfr(["control", "show", id, "--json"], atlas, m);
	const envelope = JSON.parse(run.stdout) as Envelope<ControlShow>;
	if (!envelope.ok) throw new Error(run.stdout);
	return envelope.data;
}

describe.skipIf(browser === null)("cancel and retry from the web (SHIP-335.6)", () => {
	it.each(["light", "dark"] as const)(
		"cancels from the panel and retries from the palette, live through the runner's answers (%s)",
		async (colorScheme) => {
			const { m, atlas, address, page } = await setup(colorScheme, 1440);
			const user = userInfo().username;
			// The fixture's ATL-43 is open and not blocked, so its retry can be started.
			const agent = await runner(m, atlas, "cancel,retry");
			await call<IssueClaim>(agent, "issue_claim", { ref: "ATL-43", start: true });

			await page.goto(`${address}/projects/ATL/issues/ATL-43`);
			await shows(page, `document.querySelector('[data-control-button="cancel"]')`);
			await shows(page, `document.querySelector('[data-control-button="retry"]')`);
			expect(await js(page, `document.querySelector("[data-control-unable]")`)).toBeNull();
			await accessible(page, "the Agent work panel with Cancel and Retry");
			// A marker the page keeps until it reloads.
			await js(page, `(window.__notReloaded = true)`);

			// AC-1: cancel from the panel, with a reason.
			await page.click('[data-control-button="cancel"]');
			await shows(page, `document.activeElement?.closest('[data-control-form="cancel"]')`);
			expect(await js<string>(page, text("[data-control-form]"))).toContain(
				"Asks herdr to stop ATL-43-e1.",
			);
			await page.keyboard.type("The tests hang on the port clash.");
			await accessible(page, "the cancel form");
			await page.click("[data-control-submit]");
			await shows(page, `document.querySelector("[data-control-dialog]") === null`);
			await shows(page, `${stateOf("ATL-43-e1-c1")} === "pending"`);
			const pending = await js<string>(page, `${control$("ATL-43-e1-c1")}.textContent`);
			expect(pending).toContain("Cancel");
			expect(pending).toContain("Waiting for the runner");
			expect(pending).toContain(`Asked by ${user} in the web`);
			expect(pending).toContain("The tests hang on the port clash.");
			// One cancel at a time: the button gives way to the open control and its Withdraw.
			expect(await js(page, `document.querySelector('[data-control-button="cancel"]')`)).toBeNull();
			expect(
				await js(
					page,
					`${control$("ATL-43-e1-c1")}.querySelector("[data-control-withdraw]") !== null`,
				),
			).toBe(true);
			expect(shownControl(m, atlas, "ATL-43-e1-c1").control).toMatchObject({
				kind: "cancel",
				actor: user,
				agent: null,
				via: "web",
				reason: "The tests hang on the port clash.",
			});

			// The runner acknowledges through MCP: acknowledged, then done once it releases, without a reload.
			await call(agent, "control_ack", {
				id: "ATL-43-e1-c1",
				outcome: "accepted",
				runner: "herdr",
			});
			await showsLive(page, `${stateOf("ATL-43-e1-c1")} === "accepted"`);
			expect(await js<string>(page, `${control$("ATL-43-e1-c1")}.textContent`)).toContain(
				"Acknowledged by herdr (claude-1 through MCP)",
			);
			expect(
				await js(page, `${control$("ATL-43-e1-c1")}.querySelector("[data-control-withdraw]")`),
			).toBeNull();
			await call(agent, "issue_release", { ref: "ATL-43", control: "ATL-43-e1-c1" });
			await showsLive(page, `${stateOf("ATL-43-e1-c1")} === "done"`);
			await showsLive(page, `document.querySelector('[data-agent-work="released"]')`);
			expect(await js(page, "window.__notReloaded === true"), "no reload").toBe(true);
			// Ended: nothing to cancel, and Retry stays.
			expect(await js(page, `document.querySelector('[data-control-button="cancel"]')`)).toBeNull();
			await shows(page, `document.querySelector('[data-control-button="retry"]')`);
			await accessible(page, "a done cancel");

			// AC-2 and AC-3: retry from the palette, which opens the panel's form at its reason.
			await page.keyboard.press("Control+k");
			await page.type("[data-palette-input]", "retry the agent");
			await shows(
				page,
				`document.querySelector("[data-palette-item][data-active]")?.dataset.paletteItem === "command:issue.retry-attempt"`,
			);
			await page.keyboard.press("Enter");
			await shows(page, `document.activeElement?.closest('[data-control-form="retry"]')`);
			expect(await js<string>(page, text("[data-control-form]"))).toContain(
				"Asks herdr to start ATL-43 again. ATL-43-e1 is kept",
			);
			await page.keyboard.type("Start from main.");
			await page.keyboard.press("Control+Enter");
			await shows(page, `document.querySelector("[data-control-dialog]") === null`);
			await shows(page, `${stateOf("ATL-43-e1-c2")} === "pending"`);
			expect(shownControl(m, atlas, "ATL-43-e1-c2").control).toMatchObject({
				kind: "retry",
				actor: user,
				via: "web",
				reason: "Start from main.",
			});

			// The runner accepts and starts the next attempt with the control as its dispatch key.
			await call(agent, "control_ack", {
				id: "ATL-43-e1-c2",
				outcome: "accepted",
				runner: "herdr",
			});
			await showsLive(page, `${stateOf("ATL-43-e1-c2")} === "accepted"`);
			const next = await call<IssueClaim>(agent, "issue_claim", {
				ref: "ATL-43",
				start: true,
				dispatch_key: "ATL-43-e1-c2",
				retry_of: "ATL-43-e1",
			});
			expect(next.execution?.execution).toMatchObject({ id: "ATL-43-e2", retry_of: "ATL-43-e1" });
			// The panel moves to the new attempt; the chain keeps e1 and names e2 its retry.
			await showsLive(
				page,
				`document.querySelector('[data-attempt="ATL-43-e2"]')?.dataset.attemptRetryOf === "ATL-43-e1"`,
			);
			// The first attempt's own panel lists e2 too, just before the panel moves to it.
			await showsLive(
				page,
				`document.querySelector('[data-attempt="ATL-43-e2"] a')?.getAttribute("aria-current") === "true"`,
			);
			const chain = await js<string>(page, text("[data-attempts]"));
			expect(chain).toContain("ATL-43-e1");
			expect(chain).toContain("retry of ATL-43-e1");
			expect(await js<string>(page, text('[data-attempt="ATL-43-e1"]'))).toContain("Released");
			expect(await js(page, "window.__notReloaded === true"), "no reload").toBe(true);
			expect(shownControl(m, atlas, "ATL-43-e1-c2").control).toMatchObject({
				state: "done",
				retried_by: "ATL-43-e2",
			});
			// e1's record stays, with both its controls.
			await page.click('[data-attempt="ATL-43-e1"] a');
			await page.waitForURL(`${address}/projects/ATL/executions/ATL-43-e1`);
			await shows(
				page,
				`document.querySelector('[data-execution-controls] [data-control="ATL-43-e1-c2"]')?.dataset.controlState === "done"`,
			);
			expect(
				await js(
					page,
					`document.querySelector('[data-execution-controls] [data-control="ATL-43-e1-c1"]')?.dataset.controlState`,
				),
			).toBe("done");
			expect(
				await js<string>(page, text('[data-execution-controls] [data-control="ATL-43-e1-c2"]')),
			).toContain("Started again as ATL-43-e2");
			// Read-only here: Cancel and Retry are asked from the issue's Agent work.
			expect(await js(page, `document.querySelector("[data-control-button]")`)).toBeNull();
			await accessible(page, "e1's record");
			await page.goBack();
			await shows(page, `document.querySelector('[data-attempt="ATL-43-e2"]')`);
			await accessible(page, "the attempts chain");
		},
	);

	it("shows a runner that takes cancel only can't retry, withdraws a cancel, at 820 px", async () => {
		const { m, atlas, address, page } = await setup("light", 820);
		const agent = await runner(m, atlas, "cancel");
		await call(agent, "issue_claim", { ref: "ATL-31", start: true });
		await page.goto(`${address}/projects/ATL/issues/ATL-31`);
		await shows(page, `document.querySelector('[data-control-button="cancel"]')`);
		expect(await js(page, `document.querySelector('[data-control-button="retry"]')`)).toBeNull();
		expect(await js<string>(page, text("[data-control-unable]"))).toBe(
			"Its runner, herdr, can't retry: it acts on cancel only.",
		);
		await accessible(page, "a runner without retry at 820 px");

		// The palette offers Cancel and not Retry.
		await page.keyboard.press("Control+k");
		await page.type("[data-palette-input]", "the agent's attempt");
		await shows(
			page,
			`document.querySelector('[data-palette-item="command:issue.cancel-attempt"]') !== null`,
		);
		expect(
			await js(page, `document.querySelector('[data-palette-item="command:issue.retry-attempt"]')`),
		).toBeNull();
		await page.keyboard.press("Enter");
		await shows(page, `document.activeElement?.closest('[data-control-form="cancel"]')`);
		await accessible(page, "the cancel form at 820 px");
		await page.click("[data-control-submit]");
		await shows(page, `${stateOf("ATL-31-e1-c1")} === "pending"`);

		// Withdrawn by the person before the runner answers: the cancel can be asked again.
		await page.click(`[data-control="ATL-31-e1-c1"] [data-control-withdraw]`);
		await shows(page, `${stateOf("ATL-31-e1-c1")} === "withdrawn"`);
		expect(await js<string>(page, `${control$("ATL-31-e1-c1")}.textContent`)).toContain(
			`Withdrawn by ${userInfo().username} in the web`,
		);
		await shows(page, `document.querySelector('[data-control-button="cancel"]')`);
		expect(shownControl(m, atlas, "ATL-31-e1-c1").control).toMatchObject({
			state: "withdrawn",
			ack: { outcome: "withdrawn", via: "web", actor: userInfo().username },
		});
		await accessible(page, "a withdrawn cancel at 820 px");
	});

	it("offers no retry its issue would block at once, live, and says why, dark at 820 px", async () => {
		const { m, atlas, address, page } = await setup("dark", 820);
		const agent = await runner(m, atlas, "cancel,retry");
		await call(agent, "issue_claim", { ref: "ATL-43", start: true });
		await call(agent, "issue_release", { ref: "ATL-43" });
		await page.goto(`${address}/projects/ATL/issues/ATL-43`);
		await shows(page, `document.querySelector('[data-control-button="retry"]')`);
		const cli = (args: readonly string[]): void => {
			const out = shipfr(args, atlas, m, { SHIPFR_ACTOR: "dana" });
			expect(out.code, `${args.join(" ")}: ${out.stderr}`).toBe(0);
		};
		const unable = `[...document.querySelectorAll("[data-control-unable]")].map((p) => p.textContent).join(" | ")`;

		// Someone else holds the issue's claim: a retry would be blocked at once, so it isn't offered.
		cli(["issue", "claim", "ATL-43"]);
		await showsLive(page, `document.querySelector('[data-control-button="retry"]') === null`);
		expect(await js<string>(page, unable)).toBe(
			"dana holds the issue's claim, so a retry would wait until it ends.",
		);
		await accessible(page, "a retry held by another claim, dark at 820 px");
		await page.keyboard.press("Control+k");
		await page.type("[data-palette-input]", "retry the agent");
		await shows(page, `document.querySelector("[data-palette-item]") !== null`);
		expect(
			await js(page, `document.querySelector('[data-palette-item="command:issue.retry-attempt"]')`),
		).toBeNull();
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector("[data-palette]") === null`);

		// Released: Retry is back.
		cli(["issue", "release", "ATL-43"]);
		await showsLive(page, `document.querySelector('[data-control-button="retry"]')`);
		expect(await js(page, `document.querySelector("[data-control-unable]")`)).toBeNull();

		// Canceled: a retry would wait, so it isn't offered, and nothing was written.
		cli(["issue", "move", "ATL-43", "--to", "canceled"]);
		await showsLive(page, `document.querySelector('[data-control-button="retry"]') === null`);
		expect(await js<string>(page, unable)).toBe(
			"The issue is done or canceled, so a retry would wait: reopen it first.",
		);
		expect(await js(page, `document.querySelector("[data-control]")`)).toBeNull();
		await accessible(page, "a retry on a canceled issue, dark at 820 px");
	});

	it.each(["cancel", "retry"] as const)(
		"asks nothing with an open %s form once another attempt started (SHIP-566)",
		async (kind) => {
			const { m, atlas, address, page } = await setup("light", 1440);
			const agent = await runner(m, atlas, "cancel,retry");
			await call<IssueClaim>(agent, "issue_claim", { ref: "ATL-43", start: true });
			let sent = 0;
			page.on("request", (request) => {
				if (/\/v1\/(cancel|retry)Execution$/.test(request.url())) sent += 1;
			});
			await page.goto(`${address}/projects/ATL/issues/ATL-43`);
			await shows(page, `document.querySelector('[data-control-button="${kind}"]')`);
			await page.click(`[data-control-button="${kind}"]`);
			await shows(page, `document.activeElement?.closest('[data-control-form="${kind}"]')`);
			await page.keyboard.type("Wrong approach here");

			// The attempt the form is about ends, and the runner starts another.
			await call(agent, "issue_release", { ref: "ATL-43" });
			await call<IssueClaim>(agent, "issue_claim", { ref: "ATL-43", start: true });
			await showsLive(
				page,
				`document.querySelector('[data-control-form-problem="moved"]') !== null`,
			);
			expect(await js<string>(page, text("[data-control-dialog]"))).toContain(
				"ATL-43-e2 started since",
			);
			expect(await js(page, `document.querySelector("[data-control-submit]").disabled`)).toBe(true);
			expect(await js(page, `document.querySelector("[data-control-form] textarea").value`)).toBe(
				"Wrong approach here",
			);
			await page.keyboard.press("Control+Enter");
			await page.click('[data-control-form] button:has-text("Close")');
			await shows(page, `document.querySelector("[data-control-dialog]") === null`);

			// Opened again, the form is about the new attempt, and that is the one call the page makes.
			await shows(page, `document.querySelector('[data-control-button="cancel"]')`);
			await page.click('[data-control-button="cancel"]');
			await shows(page, `(${text("[data-control-dialog]")}).includes("ATL-43-e2")`);
			await page.click("[data-control-submit]");
			await shows(page, `${stateOf("ATL-43-e2-c1")} === "pending"`);
			expect(sent).toBe(1);
			expect(shipfr(["control", "list", "--json"], atlas, m).stdout).not.toContain("ATL-43-e1-c1");
		},
	);
});
