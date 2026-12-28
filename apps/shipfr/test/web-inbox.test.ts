import { readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import type { Envelope, RequestAsk, RequestShow, WebOpen } from "@shipfr/contracts";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { PROCESS_TIMEOUT } from "../../../test/timeouts.ts";
import { machine } from "./harness.ts";
import { openRecord } from "./issue-harness.ts";
import { revisionNow, shipfr, startService } from "./service-harness.ts";
import { browser, forgetPlaces, js, PANE_COOKIE, shows, showsLive } from "./web-harness.ts";

// SHIP-333.3 (ADR 0029, call 9): the inbox in a real browser (web-harness.ts) against the built binary and web build.
// Requests asked from the CLI show across projects with who asked, about what and since when; a decision is answered
// with its option and Enter, a question with its text, and one is withdrawn with a reason, each written as the local
// user from the web and read back by the asker; a second page sees an answered request leave live; a plan in review
// links to its review; the issue page's Requests panel answers too; the sidebar's count, G then N and the palette open
// it; and axe finds nothing in light, dark and at 820 px. Every wait is an arrival check (`shows`) except the second
// page's, which is the live budget (`showsLive`), and a 200 ms settle after an Escape in a pane that must change nothing.

type M = ReturnType<typeof machine>;

const request$ = (id: string): string => `document.querySelector('[data-request="${id}"]')`;
const count = "document.querySelector('[data-workspace-link=\"go.inbox\"] [data-workspace-count]')";

async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

function ask(m: M, cwd: string, args: readonly string[], actor = "claude-1"): RequestAsk {
	const run = shipfr(["issue", "ask", ...args, "--json"], cwd, m, { SHIPFR_ACTOR: actor });
	const envelope = JSON.parse(run.stdout) as Envelope<RequestAsk>;
	if (!envelope.ok) throw new Error(run.stdout);
	return envelope.data;
}

function shown(m: M, cwd: string, id: string): RequestShow {
	const run = shipfr(["request", "show", id, "--json"], cwd, m);
	const envelope = JSON.parse(run.stdout) as Envelope<RequestShow>;
	if (!envelope.ok) throw new Error(run.stdout);
	return envelope.data;
}

/** A project with a plan in review (ATL-9) and three requests, and the service with a page signed in. */
async function setup(
	colorScheme: "light" | "dark",
	width = 1440,
): Promise<{ m: M; atlas: string; address: string; context: BrowserContext; page: Page }> {
	const m = machine();
	const atlas = m.project("atlas");
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	const planFile = join(m.root, "plan.md");
	writeFileSync(planFile, "1. Write the install steps.\n2. Check them on a clean machine.\n");
	const set = shipfr(
		[
			"issue",
			"note",
			"ATL-9",
			"--section",
			"plan",
			"--set",
			"--body-file",
			planFile,
			"--expected-revision",
			revisionNow("issue", "ATL-9", atlas, m),
		],
		atlas,
		m,
	);
	expect(set.code, set.stderr).toBe(0);
	ask(m, atlas, [
		"ATL-42",
		"When should Atlas flag a stale index?",
		"--option",
		"1m=After 1 minute",
		"--option",
		"5m=After 5 minutes",
		"--to",
		"dana",
	]);
	const bodyFile = join(m.root, "body.md");
	writeFileSync(bodyFile, "The draft set has a board, a list and a document preview.\n");
	ask(m, atlas, ["ATL-43", "Which screenshots go in the release notes?", "--body-file", bodyFile]);
	ask(m, atlas, ["ATL-31", "Should the session last a week?"]);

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
	return { m, atlas, address, context, page };
}

describe.skipIf(browser === null)("the inbox (SHIP-333.3)", () => {
	it.each(["light", "dark"] as const)(
		"lists, answers, withdraws and follows requests live, with the plans to review (%s)",
		async (colorScheme) => {
			const { m, atlas, address, context, page } = await setup(colorScheme);
			const user = userInfo().username;

			// The sidebar counts what waits; G then N opens the inbox.
			await shows(page, `${count}?.textContent.endsWith("3")`);
			await page.keyboard.press("g");
			await page.keyboard.press("n");
			await page.waitForURL(`${address}/inbox`);
			await shows(
				page,
				`${request$("ATL-42-q1")} && ${request$("ATL-43-q1")} && ${request$("ATL-31-q1")}`,
			);
			expect(
				await js(page, `document.documentElement.classList.contains("dark")`),
				"the theme",
			).toBe(colorScheme === "dark");

			// Each row: what, where, who asked, since when, and who it is for.
			const decision = await js<string>(page, `${request$("ATL-42-q1")}.textContent`);
			expect(decision).toContain("Decision");
			expect(decision).toContain("When should Atlas flag a stale index?");
			expect(decision).toContain("ATL / ATL-42");
			expect(decision).toContain("claude-1");
			expect(decision).toContain("for dana");
			expect(
				await js(page, `${request$("ATL-42-q1")}.querySelector("time").getAttribute("title")`),
			).not.toBe("");
			expect(await js<string>(page, `${request$("ATL-43-q1")}.textContent`)).toContain(
				"The draft set has a board, a list and a document preview.",
			);
			// The plan in review waits for a person.
			await shows(page, `document.querySelector('[data-inbox-review="ATL-9"]')`);
			await accessible(page, "the inbox");

			// For you: only what is addressed to your names.
			// The names you go by, as a build before ADR 0033 kept them in a plain cookie: the next load seals them.
			await context.addCookies([
				{ name: "shipfr_me", value: "dana", domain: "127.0.0.1", path: "/" },
			]);
			await page.reload();
			await shows(page, request$("ATL-43-q1"));
			await page.click('[data-inbox-choice="for:mine"]');
			await page.waitForURL(`${address}/inbox?for=me`);
			await shows(page, `${request$("ATL-42-q1")} && !${request$("ATL-43-q1")}`);
			await page.click('[data-inbox-choice="for:all"]');
			await shows(page, request$("ATL-43-q1"));

			// A second page, to see the answer leave live.
			const other = await context.newPage();
			await other.goto(`${address}/inbox`);
			await other.waitForSelector('[data-request="ATL-42-q1"]');

			// A decision: an option, then Send, which Enter confirms.
			await page.click('[data-request="ATL-42-q1"] [data-request-option="5m"]');
			await shows(
				page,
				`document.activeElement === ${request$("ATL-42-q1")}.querySelector("[data-request-send]")`,
			);
			await accessible(page, "a decision's option chosen");
			await page.keyboard.press("Enter");
			await shows(page, `!${request$("ATL-42-q1")}`);
			await showsLive(other, `!${request$("ATL-42-q1")}`);
			const answered = shown(m, atlas, "ATL-42-q1").request;
			expect(answered.state).toBe("answered");
			expect(answered.resolution).toMatchObject({
				option: "5m",
				option_label: "After 5 minutes",
				actor: user,
				via: "web",
				counts: true,
			});
			const resolutionFile = readFileSync(
				join(atlas, ".shipfr", "requests", "ATL-42-q1-resolution.md"),
				"utf8",
			);
			expect(resolutionFile).toContain('\nvia: "web"\n');
			expect(resolutionFile).toMatch(/\nseal: "hmac-sha256:[0-9a-f]{64}"\n/);

			// A question: its text, sent with the button.
			await page.fill(
				'[data-request="ATL-43-q1"] [data-request-answer]',
				"The board and the list.\nNot the preview.",
			);
			await page.click('[data-request="ATL-43-q1"] [data-request-send]');
			await shows(page, `!${request$("ATL-43-q1")}`);
			expect(shown(m, atlas, "ATL-43-q1").request.resolution).toMatchObject({
				body: "The board and the list.\nNot the preview.",
				actor: user,
				via: "web",
			});

			// Withdraw, from the row's menu, with a reason.
			await page.click('[data-request="ATL-31-q1"] [data-request-menu]');
			await page.click("[data-request-withdraw]");
			await page.fill('[data-request="ATL-31-q1"] [data-request-reason]', "Settled in chat.");
			await accessible(page, "withdrawing");
			await page.click('[data-request="ATL-31-q1"] [data-request-withdraw-send]');
			await shows(page, `!${request$("ATL-31-q1")}`);
			expect(shown(m, atlas, "ATL-31-q1").request).toMatchObject({
				state: "withdrawn",
				resolution: { actor: user, via: "web", body: "Settled in chat." },
			});
			await shows(page, `document.querySelector('[data-inbox-empty="pending"]')`);
			await shows(page, `!${count}`);

			// Resolved: who answered, how and when.
			await page.click('[data-inbox-choice="tab:resolved"]');
			await shows(page, request$("ATL-42-q1"));
			const resolved = await js<string>(page, `${request$("ATL-42-q1")}.textContent`);
			expect(resolved).toContain(`Answered by ${user} in the web`);
			expect(resolved).toContain("After 5 minutes");
			expect(await js<string>(page, `${request$("ATL-31-q1")}.textContent`)).toContain(
				"Settled in chat.",
			);
			await accessible(page, "the resolved tab");

			// The files edited since (a pull does this): each card says so, and today's text of an option isn't the answer.
			for (const [id, from, to] of [
				["ATL-42-q1", "After 5 minutes", "After 5 hours"],
				["ATL-31-q1", "last a week", "last a year"],
			] as const) {
				const file = join(atlas, ".shipfr", "requests", `${id}.md`);
				writeFileSync(file, readFileSync(file, "utf8").replace(from, to));
			}
			const changed = (id: string): string =>
				`${request$(id)}?.querySelector("[data-request-changed]")?.textContent`;
			await shows(
				page,
				`${changed("ATL-42-q1")}?.startsWith("The request changed since it was answered: ")`,
			);
			await shows(
				page,
				`${changed("ATL-31-q1")}?.startsWith("The request changed since it was withdrawn: ")`,
			);
			const edited = await js<string>(page, `${request$("ATL-42-q1")}.textContent`);
			expect(edited).toContain("5m, as it read then");
			expect(edited).not.toContain("After 5");
			await accessible(page, "a request changed since its answer");

			// A request answered elsewhere since: the page refuses to answer it, and nothing is written.
			ask(m, atlas, ["ATL-42", "Is 4660 free on CI?", "--answer-by", "anyone"]);
			await page.click('[data-inbox-choice="tab:pending"]');
			await shows(page, request$("ATL-42-q2"));
			const read = revisionNow("request", "ATL-42-q2", atlas, m);
			let raced = false;
			await page.route("**/v1/answerRequest", async (route) => {
				const run = shipfr(
					[
						"request",
						"answer",
						"ATL-42-q2",
						"--text",
						"Yes",
						"--expected-revision",
						read,
						"--json",
					],
					atlas,
					m,
					{ SHIPFR_ACTOR: "codex-1" },
				);
				expect(run.code, run.stdout).toBe(0);
				raced = true;
				await route.continue();
			});
			await page.fill('[data-request="ATL-42-q2"] [data-request-answer]', "No");
			await page.click('[data-request="ATL-42-q2"] [data-request-send]');
			// The card leaves as codex-1's answer arrives; a notice says why this one wasn't recorded.
			await shows(
				page,
				`document.querySelector('[data-request-refused="ATL-42-q2"]')?.textContent.includes("codex-1 answered it first, so yours wasn't recorded.")`,
			);
			expect(raced).toBe(true);
			await page.unroute("**/v1/answerRequest");
			await shows(page, `!${request$("ATL-42-q2")}`);
			await accessible(page, "an answer someone else beat");
			await page.click("[data-request-refused-dismiss]");
			await shows(page, `!document.querySelector("[data-request-refused]")`);
			expect(shown(m, atlas, "ATL-42-q2").request.resolution).toMatchObject({
				actor: "codex-1",
				body: "Yes",
			});

			// The plan to review opens the issue's plan review.
			await page.click('[data-inbox-review="ATL-9"] [data-inbox-review-open]');
			await page.waitForURL(`${address}/projects/ATL/issues/ATL-9#plan-review`);
			await shows(
				page,
				`document.querySelector('[data-plan-review]')?.dataset.planState === "unreviewed"`,
			);
		},
		// One journey through the whole inbox, two pages and axe takes most of the process allowance alone, and went past
		// it in full runs on a busy machine, so it gets twice that.
		2 * PROCESS_TIMEOUT,
	);

	it("answers from the issue page, opens from the palette, and is accessible at 820 px", async () => {
		const { m, atlas, address, page } = await setup("light", 820);

		// The palette's command.
		await page.keyboard.press("Control+k");
		await page.keyboard.type("inbox");
		await shows(
			page,
			`[...document.querySelectorAll('[role="option"]')].some((o) => o.textContent.includes("Go to Inbox"))`,
		);
		await page.keyboard.press("Enter");
		await page.waitForURL(`${address}/inbox`);
		await shows(page, request$("ATL-42-q1"));
		await accessible(page, "the inbox at 820 px");
		await page.click('[data-request="ATL-42-q1"] [data-request-option="1m"]');
		await accessible(page, "a decision's option chosen at 820 px");

		// For you, with no names chosen: it says so, and "show all requests" shows them.
		await page.goto(`${address}/inbox?for=me`);
		await shows(page, `document.querySelector('[data-inbox-empty="names"]')`);
		await page.click("[data-inbox-show-all]");
		await page.waitForURL(`${address}/inbox`);
		await shows(page, request$("ATL-31-q1"));

		// The issue page: pending first, with the same actions.
		await page.goto(`${address}/projects/ATL/issues/ATL-42`);
		await shows(
			page,
			`document.querySelector('[data-issue-requests] ${'[data-request="ATL-42-q1"]'}')`,
		);
		expect(
			await js<string>(page, `document.querySelector("[data-issue-requests-pending]").textContent`),
		).toBe("1 waiting");
		await accessible(page, "the issue's requests at 820 px");
		await page.click('[data-issue-requests] [data-request-option="1m"]');
		await page.click("[data-issue-requests] [data-request-send]");
		await shows(
			page,
			`${request$("ATL-42-q1")} === null && !document.querySelector("[data-issue-requests-pending]")`,
		);
		// Answered, it is one of the issue's records.
		await openRecord(page, "questions");
		await shows(page, `${request$("ATL-42-q1")}?.dataset.requestState === "answered"`);
		expect(shown(m, atlas, "ATL-42-q1").request.resolution).toMatchObject({
			option: "1m",
			via: "web",
		});
		await accessible(page, "an answered request on the issue page");

		// Where the asker is: a request asked from a claimed start shows its execution waiting on the answer.
		const started = shipfr(["issue", "claim", "ATL-31", "--start", "--json"], atlas, m, {
			SHIPFR_ACTOR: "claude-1",
		});
		expect(started.code, started.stdout).toBe(0);
		const asked = ask(m, atlas, ["ATL-31", "Which session length should the docs give?"]);
		expect(asked.request.execution).not.toBeNull();
		await page.goto(`${address}/projects/ATL/issues/ATL-31`);
		const q2 = `[data-issue-requests] [data-request="${asked.request.id}"]`;
		await shows(
			page,
			`document.querySelector('${q2} [data-request-execution="waiting"]')?.textContent === "Agent waiting"`,
		);

		// Escape keeps a typed answer: it leaves the field, and the issue page stays open.
		await page.fill(`${q2} [data-request-answer]`, "A week, as now.");
		await page.focus(`${q2} [data-request-answer]`);
		await page.keyboard.press("Escape");
		expect(page.url()).toBe(`${address}/projects/ATL/issues/ATL-31`);
		expect(await page.inputValue(`${q2} [data-request-answer]`)).toBe("A week, as now.");
		expect(
			await js(page, `document.activeElement?.matches("[data-request-answer]") ?? false`),
		).toBe(false);

		// In an issue list's pane the list's own Escape closes the pane, so Escape with focus on Send (where the
		// shortcuts aren't held back, unlike in a text field) must keep the draft and the pane.
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.context().addCookies([PANE_COOKIE]);
		await forgetPlaces(page);
		await page.goto(`${address}/projects/ATL`);
		await page.click('[data-issue="ATL-31"]');
		const inPane = `aside[aria-label="Issue"] [data-request="${asked.request.id}"]`;
		await page.waitForSelector(`${inPane} [data-request-answer]`);
		await page.fill(`${inPane} [data-request-answer]`, "Two weeks.");
		await page.focus(`${inPane} [data-request-send]`);
		await page.keyboard.press("Escape");
		await page.waitForTimeout(200);
		expect(await js(page, `document.querySelector('aside[aria-label="Issue"]') !== null`)).toBe(
			true,
		);
		expect(await page.inputValue(`${inPane} [data-request-answer]`)).toBe("Two weeks.");
		await page.context().addCookies([{ ...PANE_COOKIE, value: "page" }]);
		await page.setViewportSize({ width: 820, height: 900 });
		await page.goto(`${address}/projects/ATL/issues/ATL-31`);
		await page.fill(`${q2} [data-request-answer]`, "A week, as now.");

		// The request edited by hand after the page read it: the answer is refused as stale, the card says so inline
		// and reads the request again, and nothing is written.
		const file = join(atlas, ".shipfr", "requests", `${asked.request.id}.md`);
		await page.route("**/v1/answerRequest", async (route) => {
			writeFileSync(file, `${readFileSync(file, "utf8")}\nAlso say how to change it.\n`);
			await route.continue();
		});
		await page.click(`${q2} [data-request-send]`);
		await shows(
			page,
			`document.querySelector('${q2}')?.textContent.includes("The request changed since this page showed it, so nothing was written.")`,
		);
		await page.unroute("**/v1/answerRequest");
		await shows(
			page,
			`document.querySelector('${q2}')?.textContent.includes("Also say how to change it.")`,
		);
		expect(await page.inputValue(`${q2} [data-request-answer]`)).toBe("A week, as now.");
		expect(shown(m, atlas, asked.request.id).request.state).toBe("pending");
		await accessible(page, "an answer refused as stale");

		// Read again, the same answer goes through.
		await page.click(`${q2} [data-request-send]`);
		await shows(page, `document.querySelector('${q2}') === null`);
		expect(shown(m, atlas, asked.request.id).request.resolution).toMatchObject({
			body: "A week, as now.",
			via: "web",
		});
	});

	it("offers no answer or withdrawal on the issue page of a project ShipFR only reads", async () => {
		const { atlas, address, page } = await setup("light");
		// A descriptor from a newer ShipFR: the project is read, never written (`read_only`), as the inbox shows it.
		const descriptor = join(atlas, ".shipfr", "project.md");
		writeFileSync(
			descriptor,
			readFileSync(descriptor, "utf8").replace("schema_version: 1", "schema_version: 2"),
		);
		await page.goto(`${address}/projects/ATL/issues/ATL-43`);
		await shows(page, `${request$("ATL-43-q1")}?.dataset.requestState === "pending"`);
		expect(
			await js(
				page,
				`document.querySelectorAll("[data-issue-requests] [data-request-send], [data-issue-requests] [data-request-menu], [data-issue-requests] [data-request-answer], [data-issue-requests] [data-request-option]").length`,
			),
		).toBe(0);
	});
});
