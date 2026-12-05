import type { Envelope, IssueShow, WebOpen } from "@shipfr/contracts";
import type { Browser, ConsoleMessage, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-289.9 (SHIP-264, ADR 0020): the founder ends a project's claims from its agents view (the status bar's count
// opens it, SHIP-314.1), after a confirmation that
// names how many live claims it ends and whose, in a real browser (web-harness.ts) against the built binary and web
// build. Claims are runtime-store records, not files, so no file event is waited for.

const bar = (selector: string): string => `document.querySelector('footer ${selector}')`;
const agents = `(${bar("[data-agents]")}?.textContent ?? "")`;
const dialog = `document.querySelector("[data-reset-claims]")`;
const phase = `(${dialog}?.dataset.resetClaims ?? null)`;
const message = `(document.querySelector("[data-reset-message]")?.textContent ?? "")`;
const badges = `document.querySelectorAll("[data-claim-badge]").length`;
const focused = (attribute: string): string =>
	`document.activeElement?.hasAttribute("${attribute}") === true`;

/** Chrome's own console line for the refusal and the dropped connection the failure test answers with, which no page code can stop. */
const refusedStatus = (text: string): boolean =>
	/the server responded with a status of 403|net::ERR_CONNECTION_RESET/.test(text);

interface Opened {
	readonly m: Machine;
	readonly atlas: string;
	readonly open: (layout?: "list" | "board") => Promise<Page>;
	readonly errors: () => string[];
	readonly claim: (ref: string, actor: string) => void;
	readonly holder: (ref: string) => string | null;
}

async function openAtlas(): Promise<Opened> {
	const m = machine();
	const atlas = m.project("atlas");
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	await startService(m);
	const logged: string[] = [];
	const open = async (layout: "list" | "board" = "list"): Promise<Page> => {
		const launched = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
		) as Envelope<WebOpen>;
		if (!launched.ok) throw new Error(JSON.stringify(launched.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
		});
		onTestFinished(() => context.close());
		const page = await context.newPage();
		page.on("console", (line: ConsoleMessage) => {
			if (line.type() === "error" && !refusedStatus(line.text())) logged.push(line.text());
		});
		page.on("pageerror", (error) => logged.push(error.message));
		await page.goto(launched.data.url);
		await page.waitForSelector('[data-issue="ATL-43"]');
		if (layout === "board") {
			await page.click('[data-layout="board"]');
			await page.waitForSelector('[data-issue-board] [data-issue="ATL-43"]');
		}
		return page;
	};
	const claim = (ref: string, actor: string): void => {
		expect(shipfr(["issue", "claim", ref], atlas, m, { SHIPFR_ACTOR: actor }).code).toBe(0);
	};
	const holder = (ref: string): string | null => {
		const out = JSON.parse(
			shipfr(["issue", "show", ref, "--json"], atlas, m).stdout,
		) as Envelope<IssueShow>;
		if (!out.ok) throw new Error(JSON.stringify(out.error));
		return out.data.claim?.actor ?? null;
	};
	return { m, atlas, open, errors: () => [...logged], claim, holder };
}

/** Opens the project's agents view from the status bar and asks to reset, by mouse. */
async function askToReset(page: Page): Promise<void> {
	await page.click("footer [data-agents]");
	await page.click("[data-reset-claims-open]");
	await shows(page, `${phase} === "asking"`);
}

/** Presses Tab until the element with `attribute` has focus, as a keyboard user reaches it. */
async function tabTo(page: Page, attribute: string): Promise<void> {
	for (let i = 0; i < 60; i++) {
		if (await js<boolean>(page, focused(attribute))) return;
		await page.keyboard.press("Tab");
	}
	throw new Error(`Tab never reached [${attribute}]`);
}

describe.skipIf(browser === null)(
	"resetting a project's claims in the browser (SHIP-289.9)",
	() => {
		it("names how many claims and whose, starts on Cancel, and ends them live in the list, the board and the bar", async () => {
			const { atlas, m, open, errors, claim, holder } = await openAtlas();
			const list = await open();
			const board = await open("board");
			claim("ATL-42", "agent-a");
			claim("ATL-41", "agent-a");
			claim("ATL-43", "agent-b");
			await shows(list, `${agents} === "2 agents active"`);
			await shows(list, `${badges} === 3`);
			await shows(board, `${badges} === 3`);

			await askToReset(list);
			expect(await js<string>(list, `${dialog}.querySelector("h2")?.textContent`)).toBe(
				"Reset claims in ATL?",
			);
			expect(await js<string>(list, message)).toBe(
				"This ends 3 live claims, held by agent-a (ATL-42, ATL-41) and agent-b (ATL-43). Each must claim again before it can write; its next write answers that the claim was lost.",
			);
			expect(
				await js<string>(list, `document.querySelector("[data-reset-confirm]").textContent`),
			).toBe("Reset 3 claims");
			// Focus starts on Cancel, so a stray Enter ends nothing; Escape cancels too.
			expect(await js<boolean>(list, focused("data-reset-cancel"))).toBe(true);
			await list.keyboard.press("Escape");
			await shows(list, `${dialog} === null`);
			await askToReset(list);
			await list.keyboard.press("Enter");
			await shows(list, `${dialog} === null`);
			expect(holder("ATL-42")).toBe("agent-a");

			// A claim taken while the dialog is open is counted live.
			await askToReset(list);
			claim("ATL-31", "agent-c");
			await shows(list, `${message}.startsWith("This ends 4 live claims")`);
			await list.click("[data-reset-confirm]");
			await shows(list, `${dialog} === null`);
			await shows(list, `${agents} === "No agents active"`);
			await shows(list, `document.querySelector("[data-agents-empty]") !== null`);
			await shows(board, `${badges} === 0`);
			await list.goBack();
			await shows(list, `${badges} === 0`);
			await shows(board, `${agents} === "No agents active"`);
			await shows(list, `${bar("[data-save-state]")}?.textContent.includes("Saved")`, 1_000);
			expect(holder("ATL-42")).toBeNull();

			// The agent that held a claim gets the existing answer on its next write.
			const renew = JSON.parse(
				shipfr(["issue", "renew", "ATL-42", "--json"], atlas, m, { SHIPFR_ACTOR: "agent-a" })
					.stdout,
			) as Envelope<unknown>;
			expect(renew).toMatchObject({
				ok: false,
				error: { code: "conflict.claim_lost", details: { reason: "reset" } },
			});
			const move = shipfr(["issue", "move", "ATL-43", "--to", "review"], atlas, m, {
				SHIPFR_ACTOR: "agent-b",
			});
			expect(move.code).not.toBe(0);
			expect(errors()).toStrictEqual([]);
		});

		it("works from the keyboard, and says there is nothing to reset when no one holds a claim, sending nothing", async () => {
			const { open, errors, claim, holder } = await openAtlas();
			const page = await open();
			const resets: string[] = [];
			page.on("request", (request) => {
				if (request.url().endsWith("/v1/resetClaims")) resets.push(request.url());
			});
			claim("ATL-42", "agent-a");
			await shows(page, `${agents} === "1 agent active"`);

			await page.focus("footer [data-agents]");
			await page.keyboard.press("Enter");
			// The count opens the agents view; Reset claims… is in its header, a Tab away.
			await page.waitForSelector("[data-agents-view]");
			await tabTo(page, "data-reset-claims-open");
			await page.keyboard.press("Enter");
			await shows(page, `${phase} === "asking"`);
			expect(await js<string>(page, message)).toContain(
				"This ends 1 live claim, held by agent-a (ATL-42).",
			);
			await page.keyboard.press("Tab");
			expect(await js<boolean>(page, focused("data-reset-confirm"))).toBe(true);
			await page.keyboard.press("Enter");
			await shows(page, `${dialog} === null`);
			await shows(page, `${agents} === "No agents active"`);
			expect(holder("ATL-42")).toBeNull();
			expect(resets).toHaveLength(1);

			await askToReset(page);
			expect(await js<string>(page, message)).toBe(
				"No one holds a claim in ATL, so there is nothing to reset.",
			);
			expect(
				await js<boolean>(page, `document.querySelector("[data-reset-confirm]") === null`),
			).toBe(true);
			expect(await js<string>(page, `document.activeElement?.textContent`)).toBe("Close");
			await page.keyboard.press("Enter");
			await shows(page, `${dialog} === null`);
			expect(resets).toHaveLength(1);
			expect(errors()).toStrictEqual([]);
		});

		it("says why a reset failed and changes nothing, and never sends again when the answer is lost", async () => {
			const { open, errors, claim, holder } = await openAtlas();
			const page = await open();
			claim("ATL-42", "agent-a");
			await shows(page, `${agents} === "1 agent active"`);

			// A service that refuses, as one without the browser's reset on its list would.
			let sent = 0;
			await page.route("**/v1/resetClaims", async (route) => {
				sent += 1;
				await route.fulfill({
					status: 403,
					contentType: "application/json",
					body: JSON.stringify({
						ok: false,
						error: {
							code: "service.refused",
							message: "POST /v1/resetClaims needs the service token.",
							details: { reason: "token" },
						},
						warnings: [],
					}),
				});
			});
			await askToReset(page);
			await page.click("[data-reset-confirm]");
			await shows(page, `${phase} === "said"`);
			expect(await js<string>(page, `${dialog}.querySelector("h2")?.textContent`)).toBe(
				"Claims not reset",
			);
			expect(await js<string>(page, message)).toBe("POST /v1/resetClaims needs the service token.");
			expect(await js<string>(page, `${bar("[data-save-state]")}?.textContent ?? ""`)).toContain(
				"Not saved",
			);
			await page.keyboard.press("Escape");
			await shows(page, `${dialog} === null`);
			expect(holder("ATL-42")).toBe("agent-a");
			expect(await js<string>(page, agents)).toBe("1 agent active");

			// A lost answer is never sent again: the page says the claims may have been reset.
			await page.unroute("**/v1/resetClaims");
			sent = 0;
			await page.route("**/v1/resetClaims", async (route) => {
				sent += 1;
				await route.abort("connectionreset");
			});
			await askToReset(page);
			await page.click("[data-reset-confirm]");
			await shows(page, `${phase} === "said"`);
			expect(await js<string>(page, message)).toBe(
				"No answer from ShipFR, so the claims may have been reset.",
			);
			expect(sent).toBe(1);
			expect(holder("ATL-42")).toBe("agent-a");
			expect(errors()).toStrictEqual([]);
		});
	},
);
