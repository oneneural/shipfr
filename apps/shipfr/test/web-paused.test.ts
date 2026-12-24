import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { shellPath } from "./tilde.ts";
import { browser, js, PANE_COOKIE, shows } from "./web-harness.ts";

// SHIP-289.8: whether an issue opens as a full page or in a pane beside the list, chosen in the issues' Display menu
// by keyboard or mouse, applied at once and kept across a reload in the `shipfr_issue_view` cookie; and the notice on
// a project paused because its registered checkout switched branch (ADR 0008), which appears and clears without a
// reload, while the browser's own writes say why they were refused.

/**
 * How long the notice may take to follow a branch switch: no event comes for one, so the page reads the project again
 * every 2 s (`PAUSE_POLL_MS`), plus that read.
 */
const PAUSE_MS = 5_000;

const pane$ = `document.querySelector('aside[aria-label="Issue"]')`;
const page$ = "document.querySelector('[data-issue-page]')";
const notice$ = "document.querySelector('[data-paused]')";
const viewCookie = `(document.cookie.match(/(?:^|; )shipfr_issue_view=([^;]*)/)?.[1] ?? "")`;
const checked = `[...document.querySelectorAll('[data-issue-view]')].map((item) => item.dataset.issueView + ":" + item.getAttribute("aria-checked"))`;
const highlighted = `(document.querySelector('[role="menuitemradio"][data-highlighted]')?.textContent ?? "")`;

function git(m: Machine, cwd: string, ...args: string[]): void {
	const run = spawnSync(
		"git",
		[
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.invalid",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{
			cwd,
			env: { PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
			encoding: "utf8",
		},
	);
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
}

/** Atlas, registered on `main` of a new repository when `inGit`, its service, and a browser open on it. */
async function openBoard(
	options: { inGit?: boolean; pane?: boolean } = {},
): Promise<{ m: Machine; atlas: string; context: BrowserContext; page: Page; problems: string[] }> {
	const m = machine();
	const atlas = m.project("atlas");
	if (options.inGit === true) {
		git(m, atlas, "init", "-q", "-b", "main");
		git(m, atlas, "add", "-A");
		git(m, atlas, "commit", "-q", "-m", "atlas");
	}
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	await startService(m);
	const open = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
	) as Envelope<WebOpen>;
	if (!open.ok) throw new Error(JSON.stringify(open.error));
	const context = await (browser as Browser).newContext({ viewport: { width: 1440, height: 800 } });
	if (options.pane === true) await context.addCookies([PANE_COOKIE]);
	const page = await context.newPage();
	const problems: string[] = [];
	page.on("console", (message) => {
		if (/Content Security Policy|Refused to/i.test(message.text())) problems.push(message.text());
	});
	page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
	await page.goto(open.data.url);
	await page.waitForSelector('[data-issue="ATL-42"]');
	return { m, atlas, context, page, problems };
}

/** Opens Display from the keyboard and picks `label` among the ways to open issues with the arrows and Enter. */
async function pickByKeyboard(
	page: Page,
	label: "Full page" | "Pane beside the list",
): Promise<void> {
	await page.focus("[data-issue-sort]");
	await page.keyboard.press("Enter");
	await shows(page, `document.activeElement?.getAttribute("role") === "menuitemradio"`);
	// The ways to open issues are the menu's last group, the pane last.
	await page.keyboard.press("End");
	await shows(page, `${highlighted} === "Pane beside the list"`);
	if (label === "Full page") {
		await page.keyboard.press("ArrowUp");
		await shows(page, `${highlighted} === "Full page"`);
	}
	await page.keyboard.press("Enter");
	// The choice closes the menu.
	await shows(page, `!document.querySelector('[role="menuitemradio"]')`);
}

describe.skipIf(browser === null)(
	"page or pane, and a paused project, in a browser (SHIP-289.8)",
	() => {
		it("chooses the full page or the pane by keyboard and mouse, at once, kept across a reload", async () => {
			const { context, page, problems } = await openBoard();
			try {
				// The full page is the default: no cookie, and Display says so.
				expect(await js(page, viewCookie)).toBe("");
				await page.click("[data-issue-sort]");
				await page.waitForSelector("[data-issue-view]");
				expect(await js(page, checked)).toStrictEqual(["page:true", "pane:false"]);
				await page.keyboard.press("Escape");
				await shows(page, `!document.querySelector('[role="menuitemradio"]')`);

				// The pane, by keyboard: focus goes back to Display, and the next issue opens beside the list.
				await js(page, "window.__notReloaded = true");
				await pickByKeyboard(page, "Pane beside the list");
				expect(await js(page, viewCookie)).toBe("pane");
				expect(await js(page, `document.activeElement?.hasAttribute("data-issue-sort")`)).toBe(
					true,
				);
				await page.click('[data-issue="ATL-42"]');
				await shows(page, `${pane$} !== null && ${page$} === null`);
				expect(await js(page, "window.__notReloaded")).toBe(true);

				// Kept across a reload.
				await page.reload();
				await shows(page, `${pane$} !== null && ${page$} === null`);
				await page.click("[data-issue-sort]");
				await page.waitForSelector("[data-issue-view]");
				expect(await js(page, checked)).toStrictEqual(["page:false", "pane:true"]);

				// The full page, by mouse, with ATL-42 open in the pane: the page takes the list's place at once.
				await page.click('[data-issue-view="page"]');
				await shows(page, `${page$} !== null && ${pane$} === null`);
				await shows(page, `!document.querySelector('[role="menuitemradio"]')`);
				expect(await js(page, `${page$}.querySelector("h1")?.textContent`)).toBe(
					"Add email sign-in",
				);
				expect(await js(page, viewCookie)).toBe("");
				// Focus is on the page, so its keys reach it (SHIP-11.8), not on the hidden list.
				expect(
					await js(page, `document.activeElement?.closest("[data-issue-page]") !== null`),
				).toBe(true);

				// Kept across a reload too.
				await page.reload();
				await shows(page, `${page$} !== null && ${pane$} === null`);
				expect(problems).toStrictEqual([]);
			} finally {
				await context.close();
			}
		});

		it("keeps a pane chosen before the setting existed", async () => {
			const { context, page } = await openBoard({ pane: true });
			try {
				await page.click("[data-issue-sort]");
				await page.waitForSelector("[data-issue-view]");
				expect(await js(page, checked)).toStrictEqual(["page:false", "pane:true"]);
				await page.keyboard.press("Escape");
				await page.click('[data-issue="ATL-42"]');
				await shows(page, `${pane$} !== null`);
			} finally {
				await context.close();
			}
		});

		it("shows a paused project's notice when its checkout switches branch, refuses edits with the reason, and clears it on the way back", async () => {
			const { m, atlas, context, page, problems } = await openBoard({ inGit: true, pane: true });
			const file = join(atlas, ".shipfr/issues", "ATL-42-add-email-sign-in.md");
			try {
				await page.click('[data-issue="ATL-42"]');
				await page.waitForSelector(`aside[aria-label="Issue"] [data-edit="priority"]`);
				await js(page, "window.__notReloaded = true");
				// Live: no notice, beyond a poll.
				await new Promise((resolve) => setTimeout(resolve, 2_500));
				expect(await js(page, `${notice$} === null`)).toBe(true);

				// A branch with the same files: no file changes, so only the page's own reads see it.
				git(m, atlas, "switch", "-q", "-c", "feature");
				await shows(page, `${notice$} !== null`, PAUSE_MS);
				const text = await js<string>(page, `${notice$}.textContent`);
				expect(text).toContain("Atlas is paused.");
				expect(text).toContain(`${atlas} is on feature, not its home branch main`);
				expect(
					await js(page, `${notice$}.querySelector("[data-paused-resume] code")?.textContent`),
				).toBe(`$ git -C ${shellPath(atlas)} switch main`);
				expect(text).toContain("shipfr project relocate");
				// On every screen of the project, not only its issues.
				await page.click('a[href="/projects/ATL/docs"]');
				await shows(page, `location.pathname === "/projects/ATL/docs" && ${notice$} !== null`);
				await page.goBack();
				await page.waitForSelector(`aside[aria-label="Issue"] [data-edit="priority"]`);

				// The browser's write is refused (ATL-42 is High: the person picks Low), and says why; nothing is written.
				const before = readFileSync(file, "utf8");
				await page.click(`aside[aria-label="Issue"] [data-edit="priority"]`);
				await page.waitForSelector('[data-priority-option="low"]');
				await page.click('[data-priority-option="low"]');
				await shows(page, `document.querySelector('[data-edit-notice="failed"]') !== null`);
				const refusal = await js<string>(
					page,
					`document.querySelector('[data-edit-notice="failed"]').textContent`,
				);
				expect(refusal).toContain("ATL is paused");
				expect(refusal).toContain("Nothing was changed");
				expect(readFileSync(file, "utf8")).toBe(before);

				// Back on main: the notice goes, and the same edit saves.
				git(m, atlas, "switch", "-q", "main");
				await shows(page, `${notice$} === null`, PAUSE_MS);
				await page.click(`aside[aria-label="Issue"] [data-edit="priority"]`);
				await page.waitForSelector('[data-priority-option="low"]');
				await page.click('[data-priority-option="low"]');
				const deadline = Date.now() + 5_000;
				while (!/^priority: low$/m.test(readFileSync(file, "utf8")) && Date.now() < deadline) {
					await new Promise((resolve) => setTimeout(resolve, 50));
				}
				expect(readFileSync(file, "utf8")).toMatch(/^priority: low$/m);
				expect(await js(page, "window.__notReloaded")).toBe(true);
				expect(problems).toStrictEqual([]);
			} finally {
				await context.close();
			}
		});

		it("shows no notice and reads nothing on a timer for a project outside Git", async () => {
			const { context, page } = await openBoard();
			try {
				const reads: string[] = [];
				page.on("request", (request) => {
					if (request.url().endsWith("/v1/showProject")) reads.push(request.url());
				});
				await new Promise((resolve) => setTimeout(resolve, 4_500));
				expect(await js(page, `${notice$} === null`)).toBe(true);
				expect(reads).toStrictEqual([]);
			} finally {
				await context.close();
			}
		});
	},
);
