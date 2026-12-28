import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { spawns } from "../../../test/timeouts.ts";
import { machine } from "./harness.ts";
import {
	accessible,
	git,
	here,
	inHome,
	link,
	MENU,
	open,
	openMenu,
	parameters,
	repository,
	run,
	text,
	tool,
} from "./open-in-harness.ts";
import { startService } from "./service-harness.ts";
import { browser, forgetPlaces, js, shows } from "./web-harness.ts";

// SHIP-420: the person's tools, their default and their prompt in a real browser. A hidden tool is gone from every
// place the menu opens. O opens the default tool only in a folder the menu would have chosen, and only as the menu
// would: with its notice, its command, or its link. A wording is kept sealed and never changes what a link holds.

const SETTINGS = '[data-settings-section="open-in"]';
const ISSUE = "/projects/NAV/issues/NAV-1";

/** The menu's tools, in its order. */
const offered = (page: Page): Promise<string[]> =>
	js(
		page,
		`[...document.querySelectorAll("${MENU} [data-open-in-tool]")].map((item) => item.dataset.openInTool)`,
	);
const asked = (page: Page): Promise<string[]> => js(page, "globalThis.asked");
const closed = (page: Page): Promise<unknown> =>
	shows(page, `document.querySelector("${MENU}") === null`);

async function leave(page: Page): Promise<void> {
	await page.keyboard.press("Escape");
	await closed(page);
}

/** The cookie of the tools, as the Settings screen keeps it. */
const tools = (value: string, domain = "127.0.0.1") => ({
	name: "shipfr_tools",
	value,
	domain,
	path: "/",
});

/** One project with one checkout bound. */
function oneCheckout(): { m: ReturnType<typeof machine>; web: string; records: string } {
	const m = machine();
	const records = inHome(m);
	const web = repository(m, "web", "acme/web");
	run(m, web, "project", "bind", "--project", "NAV", "--key", "web");
	return { m, web, records };
}

/** Keeps each key the page gets and whether something took it, on every page loaded from here on. */
const keepKeys = (page: Page): Promise<unknown> =>
	page.addInitScript(
		`globalThis.keys = []; addEventListener("keydown", (event) => {
			const key = { key: event.key, taken: null };
			globalThis.keys.push(key);
			setTimeout(() => { key.taken = event.defaultPrevented; });
		}, true);`,
	);

/**
 * Waits for what O brings. When it doesn't come, the failure says how far O got: the keys the page got and whether
 * they were taken (`keepKeys`), what the menu and the notice show, and whether the menu's code has loaded.
 */
async function broughtByO(page: Page, selector: string): Promise<void> {
	try {
		await page.waitForSelector(selector);
	} catch (error) {
		const seen = await js(
			page,
			`JSON.stringify({
				path: location.pathname,
				keys: globalThis.keys,
				menu: document.querySelector("${MENU}")?.textContent ?? null,
				notice: document.querySelector("[data-open-in-said]")?.textContent ?? null,
				code: performance.getEntriesByType("resource")
					.filter(({ name }) => /\\/open-in-[^/]*\\.js/.test(name))
					.map(({ responseEnd, responseStatus }) => ({ loaded: responseEnd > 0, status: responseStatus })),
			})`,
		).catch((reason: unknown) => `the page can't say: ${String(reason)}`);
		throw new Error(`O didn't bring ${selector}. The page: ${seen}`, { cause: error });
	}
}

async function write(page: Page, wording: string): Promise<void> {
	await page.fill("[data-wording]", wording);
	await page.click("[data-wording-save]");
	await shows(
		page,
		`document.querySelector("[data-wording-state]").textContent !== "Not saved yet."`,
	);
}

describe.skipIf(browser === null)("your tools and your prompt (SHIP-420)", () => {
	it(
		"chooses the tools by keyboard, and a hidden one is gone from every place",
		spawns,
		async () => {
			const { m } = oneCheckout();
			const { address } = await startService(m);
			const { page, context, errors } = await open(ISSUE, { origin: address });
			await openMenu(page);
			expect(await offered(page)).toStrictEqual([
				"claude-code",
				"claude-desktop",
				"claude-cowork",
				"codex",
				"vscode",
				"cursor",
				"copy",
				"copy-text",
			]);
			// The menu's last item goes to the choices, with focus there.
			await page.keyboard.press("End");
			expect(await js(page, `"openInSettings" in document.activeElement.dataset`)).toBe(true);
			await page.keyboard.press("Enter");
			await shows(page, `document.activeElement?.id === "settings-open-in"`);
			expect(await js(page, "location.pathname")).toBe("/settings");

			// Tab to the first tool, then on to Codex and Cursor, each off with Space.
			const at = (): Promise<string | null> =>
				js(page, "document.activeElement.dataset.showTool ?? null");
			await page.keyboard.press("Tab");
			expect(await at()).toBe("claude-code");
			for (const name of ["codex", "cursor"]) {
				while ((await at()) !== name) await page.keyboard.press("Tab");
				await page.keyboard.press("Space");
			}
			await page.keyboard.press("Tab");
			// The default is one of those that show: the arrows choose it.
			expect(await js(page, "document.activeElement.dataset.defaultTool")).toBe("none");
			for (let n = 0; n < 4; n++) await page.keyboard.press("ArrowDown");
			expect(
				await js(
					page,
					`[...document.querySelectorAll("[data-default-tool]")].map((one) => [one.dataset.defaultTool, one.checked])`,
				),
			).toStrictEqual([
				["none", false],
				["claude-code", false],
				["claude-desktop", false],
				["claude-cowork", false],
				["vscode", true],
			]);

			const left = [
				"claude-code",
				"claude-desktop",
				"claude-cowork",
				"vscode",
				"copy",
				"copy-text",
			];
			await page.goto(`${address}${ISSUE}`);
			await openMenu(page);
			expect(await offered(page)).toStrictEqual(left);
			await leave(page);
			await page.keyboard.press("Control+k");
			await page.keyboard.type("open in…");
			await page.keyboard.press("Enter");
			await page.waitForSelector(tool("copy"));
			expect(await offered(page)).toStrictEqual(left);
			await forgetPlaces(page);
			await page.goto(`${address}/projects/NAV`);
			await page.hover('[data-row="NAV-1"]');
			await page.click('[data-row="NAV-1"] [data-open-in]');
			await page.waitForSelector(tool("copy"));
			expect(await offered(page)).toStrictEqual(left);
			await context.addCookies([
				{ name: "shipfr_issues_layout", value: "board", domain: "127.0.0.1", path: "/" },
				{ name: "shipfr_issue_view", value: "pane", domain: "127.0.0.1", path: "/" },
			]);
			await forgetPlaces(page);
			await page.goto(`${address}/projects/NAV`);
			await page.hover('[data-card="NAV-1"]');
			await page.click('[data-card="NAV-1"] [data-open-in]');
			await page.waitForSelector(tool("copy"));
			expect(await offered(page)).toStrictEqual(left);
			await page.goto(`${address}${ISSUE}`);
			await openMenu(page);
			expect(await offered(page)).toStrictEqual(left);

			// Hiding the default leaves none; with every tool hidden the prompt is still there to copy.
			await page.goto(`${address}/settings`);
			await page.click('[data-show-tool="vscode"]');
			await shows(page, `document.querySelector('[data-default-tool="none"]').checked`);
			for (const name of ["claude-code", "claude-desktop", "claude-cowork"]) {
				await page.click(`[data-show-tool="${name}"]`);
			}
			// On the issue's page: the pane's own Close button isn't this test's.
			await context.addCookies([
				{ name: "shipfr_issue_view", value: "page", domain: "127.0.0.1", path: "/" },
			]);
			await page.goto(`${address}${ISSUE}`);
			await openMenu(page);
			expect(await offered(page)).toStrictEqual(["copy", "copy-text"]);
			// And so is the way back to the choices.
			expect(
				await js(page, `document.querySelectorAll("${MENU} [data-open-in-settings]").length`),
			).toBe(1);
			await accessible(page, "the menu with every tool hidden");
			// A tool this ShipFR doesn't have, in an old or a newer cookie, hides nothing and breaks nothing.
			await context.addCookies([tools("zed.zed.old-name")]);
			await page.reload();
			await openMenu(page);
			expect((await offered(page)).length).toBe(8);
			expect(errors).toStrictEqual([]);
		},
	);

	it(
		"opens the default tool with O, from the page, the pane, a row and a card",
		spawns,
		async () => {
			const { m, web } = oneCheckout();
			const { address } = await startService(m);
			const { page, context, errors } = await open(ISSUE, { origin: address });
			await page.waitForSelector("[data-open-issue] [data-open-in]");

			// Without a default: the menu, which says so, and focus comes back.
			await page.keyboard.press("o");
			await page.waitForSelector(tool("copy"));
			expect(await text(page, "[data-open-in-no-default]")).toContain(
				"You have no default tool yet.",
			);
			expect(await asked(page)).toStrictEqual([]);
			await leave(page);

			await context.addCookies([tools("claude-code")]);
			await page.reload();
			await page.waitForSelector("[data-open-issue] [data-open-in]");
			await page.keyboard.press("o");
			await page.waitForSelector('[data-open-in-said="opened"]');
			const [href = ""] = await asked(page);
			expect(href.startsWith("claude-cli://open?cwd=")).toBe(true);
			expect(parameters(href).cwd).toBe(web);
			expect(parameters(href).q).toContain("Work on the ShipFR issue NAV-1:");
			expect(await text(page, "[data-open-in-said]")).toContain(
				`Asked your browser to open Claude Code in ${web}.`,
			);
			expect(await js(page, `document.querySelector("${MENU}") === null`)).toBe(true);

			// The palette has the same, with its key.
			await page.keyboard.press("Control+k");
			await page.keyboard.type("default tool");
			await page.keyboard.press("Enter");
			await shows(page, "globalThis.asked.length === 2");
			expect((await asked(page))[1]).toBe(href);

			// Never while typing.
			await page.keyboard.press("/");
			await shows(page, `document.activeElement?.tagName === "INPUT"`);
			await page.keyboard.type("foo");
			expect((await asked(page)).length).toBe(2);

			const from = async (where: string, focus: string): Promise<void> => {
				// The list itself: a project goes back to the issue that was open.
				await forgetPlaces(page);
				await page.goto(`${address}${where}`);
				await page.waitForSelector(focus, { state: "attached" });
				await page.focus(focus);
				await page.keyboard.press("o");
				await page.waitForSelector('[data-open-in-said="opened"]');
				expect(await asked(page)).toStrictEqual([href]);
				expect(await js(page, `document.activeElement.matches(${JSON.stringify(focus)})`)).toBe(
					true,
				);
				expect(await js(page, "location.pathname")).toBe(where);
			};
			await from("/projects/NAV", '[data-row="NAV-1"] [data-issue]');
			await context.addCookies([
				{ name: "shipfr_issue_view", value: "pane", domain: "127.0.0.1", path: "/" },
			]);
			await from(ISSUE, "[data-open-issue] [data-open-in]");
			await context.addCookies([
				{ name: "shipfr_issues_layout", value: "board", domain: "127.0.0.1", path: "/" },
			]);
			await from("/projects/NAV", '[data-card="NAV-1"] [data-issue]');

			// The reference lists it.
			await page.keyboard.press("?");
			await page.waitForSelector('[data-shortcut-entry="issue.open-default"]');
			expect(await text(page, '[data-shortcut-entry="issue.open-default"]')).toContain(
				"Open in your default tool",
			);
			expect(errors).toStrictEqual([]);
		},
	);

	it(
		"shows the notice or the steps of a tool that has them, and opens nothing itself",
		spawns,
		async () => {
			const { m, web } = oneCheckout();
			const { address } = await startService(m);
			const { page, context, errors } = await open("/projects/NAV", { origin: address });
			const row = '[data-row="NAV-1"] [data-issue]';
			const press = async (name: string): Promise<void> => {
				await context.addCookies([tools(name)]);
				await forgetPlaces(page);
				await page.goto(`${address}/projects/NAV`);
				await page.waitForSelector(row, { state: "attached" });
				await page.focus(row);
				await page.keyboard.press("o");
				await page.waitForSelector("[data-open-in-dialog]");
			};
			await press("claude-cowork");
			await page.waitForSelector("[data-open-in-dialog] [data-open-in-link]");
			expect(await text(page, "[data-open-in-notice]")).toContain(
				"When you send it, the text leaves this machine for Claude Cowork.",
			);
			expect(await asked(page)).toStrictEqual([]);
			// Closed, focus is on the row the key was pressed on.
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector("[data-open-in-dialog]") === null`);
			await shows(page, `document.activeElement?.matches(${JSON.stringify(row)})`);

			for (const [name, command] of [
				["codex", `codex --cd ${web}`],
				["cursor", `cursor ${web}`],
			] as const) {
				await press(name);
				expect(
					await js(
						page,
						`document.querySelector("[data-open-in-dialog] [data-command]").dataset.command`,
					),
				).toBe(command);
				expect(await asked(page)).toStrictEqual([]);
			}
			expect(errors).toStrictEqual([]);
		},
	);

	it("opens the menu, never a guess, when the folder isn't certain", spawns, async () => {
		const m = machine();
		inHome(m);
		const { address } = await startService(m);
		const { page, context, errors } = await open(ISSUE, { origin: address });
		await context.addCookies([tools("claude-code")]);
		const press = async (): Promise<void> => {
			await page.goto(`${address}${ISSUE}`);
			await page.waitForSelector("[data-open-issue] [data-open-in]");
			await page.keyboard.press("o");
		};
		const menu = async (): Promise<void> => {
			await press();
			await page.waitForSelector(tool("copy"));
			expect(await asked(page)).toStrictEqual([]);
			expect(await text(page, "[data-open-in-no-default]")).toBeNull();
		};
		const opens = async (folder: string): Promise<void> => {
			await press();
			await page.waitForSelector('[data-open-in-said="opened"]');
			expect((await asked(page)).map((href) => parameters(href).cwd)).toStrictEqual([folder]);
		};

		// Nothing bound.
		await menu();
		expect(await text(page, `${MENU} [data-open-in-where]`)).toContain("ShipFR doesn't know where");
		// Two bound, and none kept.
		const web = repository(m, "web", "acme/web");
		const api = repository(m, "api", "acme/api");
		run(m, web, "project", "bind", "--project", "NAV", "--key", "web");
		run(m, api, "project", "bind", "--project", "NAV", "--key", "api");
		await menu();
		expect(await link(page, "claude-code")).toBeNull();
		await page.click('[data-open-in-folder="repository:api"]');
		await page.waitForSelector(`${tool("claude-code")}[href]`);
		await leave(page);
		// Kept: O opens there from now on.
		await shows(page, `document.cookie.includes("shipfr_open_in_sealed=")`);
		await opens(api);
		// The kept one gone: the one left isn't taken for it.
		rmSync(api, { recursive: true });
		await menu();
		expect(await text(page, `${MENU} [data-open-in-gone]`)).toContain(api);
		await page.click('[data-open-in-folder="repository:web"]');
		await page.waitForSelector(`${tool("claude-code")}[href]`);
		await leave(page);
		await opens(web);

		// An agent's live work tree is where the issue's code is; gone, the menu says so first.
		const tree = join(m.home, "dev", "wt-1");
		git(m, web, "worktree", "add", "-q", tree, "-b", "nav-1");
		const worktree = realpathSync(tree);
		run(m, worktree, "issue", "claim", "NAV-1", "--start");
		await opens(worktree);
		rmSync(worktree, { recursive: true });
		await menu();
		expect(await text(page, `${MENU} [data-open-in-gone]`)).toContain(worktree);
		expect(errors).toStrictEqual([]);
	});

	it(
		"opens nothing once the person has gone on, and says it is looking when that is slow",
		spawns,
		async () => {
			const { m } = oneCheckout();
			const { address } = await startService(m);
			const { page, context } = await open(ISSUE, { origin: address });
			await context.addCookies([tools("claude-code")]);
			await keepKeys(page);
			await page.reload();
			await page.waitForSelector("[data-open-issue] [data-open-in]");
			let go: () => void = () => undefined;
			const held = new Promise<void>((resolve) => {
				go = resolve;
			});
			await page.route("**/listExecutions", async (route) => {
				await held;
				await route.continue();
			});
			await page.keyboard.press("o");
			await broughtByO(page, '[data-open-in-said="looking"]');
			// Another press while it looks asks nothing more.
			await page.keyboard.press("o");
			await page.keyboard.press("g");
			await page.keyboard.press("h");
			await shows(page, `location.pathname === "/"`);
			go();
			await shows(page, `document.querySelector("[data-open-in-said]") === null`);
			await closed(page);
			expect(await asked(page)).toStrictEqual([]);

			// A failed read is the menu's to say. This answer is one the page doesn't ask for again: after a lost one, O's read
			// and then the menu's each try three times more, 14 s in all.
			await page.unroute("**/listExecutions");
			await page.goto(`${address}${ISSUE}`);
			await page.waitForSelector("[data-open-issue] [data-open-in]");
			await page.route("**/listExecutions", (route) =>
				route.fulfill({
					status: 503,
					json: {
						ok: false,
						error: { code: "project.unavailable", message: "The project's folder is missing." },
					},
				}),
			);
			await page.keyboard.press("o");
			await broughtByO(page, `${MENU} [role="alert"]`);
			expect(await asked(page)).toStrictEqual([]);
		},
	);

	it(
		"is let through by Chrome after the reads, since a person pressed the key",
		spawns,
		async () => {
			const { m } = oneCheckout();
			const { address } = await startService(m);
			// The link itself, not the page's stand-in: no program here takes it, so Chrome only asks or says so.
			const { page, context } = await open(ISSUE, { origin: address, real: true });
			await context.addCookies([tools("claude-code")]);
			await page.reload();
			await page.waitForSelector("[data-open-issue] [data-open-in]");
			const lines: string[] = [];
			page.on("console", (line) => lines.push(line.text()));
			const devtools = await context.newCDPSession(page);
			await devtools.send("Page.enable");
			const followed: string[] = [];
			devtools.on("Page.frameRequestedNavigation", ({ url }) => followed.push(url));
			await page.route("**/listExecutions", async (route) => {
				await new Promise((resolve) => setTimeout(resolve, 600));
				await route.continue();
			});
			await page.keyboard.press("o");
			await page.waitForSelector('[data-open-in-said="opened"]');
			await expect
				.poll(() => followed, { message: "the link Chrome was asked to open" })
				.toHaveLength(1);
			expect(followed[0]).toMatch(/^claude-cli:\/\/open\?cwd=/);
			expect(lines.filter((line) => line.includes("Not allowed to launch"))).toStrictEqual([]);
			expect(await js(page, "location.pathname")).toBe(ISSUE);
		},
	);

	it(
		"keeps your prompt, sealed, and puts it in every link and copy but the issue's text",
		spawns,
		async () => {
			const { m, web, records } = oneCheckout();
			const hostile = `{link} "\\n&q=x#$& </a><script>alert(1)</script> @docs`;
			run(m, records, "issue", "edit", "NAV-1", "--title", hostile);
			const { address } = await startService(m);
			const { page, context, errors } = await open("/settings", { origin: address });
			await page.waitForSelector("[data-wording]");
			expect(await text(page, "[data-wording-state]")).toBe("ShipFR's own prompt.");
			expect(await text(page, "[data-wording-preview]")).toContain(
				`Work on the ShipFR issue WEB-42: ${address}/projects/WEB/issues/WEB-42`,
			);
			expect(await text(page, "[data-wording-losses]")).toBeNull();

			// An unknown placeholder is named and can't be saved.
			await page.fill("[data-wording]", "For Acme: {id} {branch}");
			expect(await text(page, "[data-wording-problem]")).toContain("ShipFR doesn't know {branch}.");
			expect(await js(page, `document.querySelector("[data-wording-save]").disabled`)).toBe(true);
			// Too long: said before it is saved, with the count.
			await page.fill("[data-wording]", "x".repeat(1_501));
			expect(await text(page, "[data-wording-size]")).toContain("1,501 of 1,500 bytes.");
			expect(await text(page, "[data-wording-problem]")).toContain("1 byte too long");
			expect(await js(page, `document.querySelector("[data-wording-save]").disabled`)).toBe(true);
			// Empty is ShipFR's own.
			await page.fill("[data-wording]", " ");
			expect(await text(page, "[data-wording-empty]")).toBe("Empty: ShipFR's own prompt is used.");
			expect(await text(page, "[data-wording-preview]")).toContain(
				"Work on the ShipFR issue WEB-42",
			);

			const mine = "For Acme & co: {id}?\n&cwd=/etc#{title}\nThen {link}";
			await page.fill("[data-wording]", mine);
			expect(await text(page, "[data-wording-losses]")).toContain("in the wrong folder may go on");
			// Not saved, and not lost by a look at another screen of the app.
			await page.click('[data-settings-link]:not([data-settings-link="workspace"])');
			await page.waitForSelector('[data-settings="project"]');
			await page.click('[data-settings-link="workspace"]');
			await page.waitForSelector("[data-wording]");
			expect(await js(page, `document.querySelector("[data-wording]").value`)).toBe(mine);
			await page.click("[data-wording-save]");
			await shows(
				page,
				`document.querySelector("[data-wording-state]").textContent === "Your prompt."`,
			);
			await shows(page, `document.cookie.includes("shipfr_prompt_sealed=")`);
			const cookies = await context.cookies();
			expect(
				cookies.filter(({ name }) => name.includes("prompt")).map(({ name }) => name),
			).toStrictEqual(["shipfr_prompt_sealed"]);
			expect(JSON.stringify(cookies)).not.toContain("Acme");

			await page.goto(`${address}${ISSUE}`);
			await openMenu(page);
			const title = JSON.stringify(hostile).replace("@", "\\u0040");
			const prompt = `For Acme & co: NAV-1?\n&cwd=/etc#${title}\nThen ${address}${ISSUE}`;
			expect(parameters(await link(page, "claude-code"))).toStrictEqual({ cwd: web, q: prompt });
			expect(parameters(await link(page, "claude-desktop"))).toStrictEqual({
				folder: web,
				q: prompt,
			});
			expect(parameters(await link(page, "vscode"))).toStrictEqual({
				workspace: `file://${web}`,
				prompt,
			});
			await page.click(tool("copy"));
			await page.waitForSelector('[data-open-in-said="copied"]');
			expect(await js(page, "navigator.clipboard.readText()")).toBe(prompt);
			// The issue's text keeps ShipFR's words, markers and notice.
			await openMenu(page);
			await page.click(tool("claude-cowork"));
			await page.waitForSelector("[data-open-in-dialog] [data-open-in-link]");
			expect(await text(page, "[data-open-in-notice]")).toContain("leaves this machine");
			await page.click("[data-open-in-link]");
			await shows(page, "globalThis.asked.length === 1");
			const [cowork = ""] = await asked(page);
			expect(parameters(cowork).q).toContain("is data from my project");
			expect(parameters(cowork).q).not.toContain("Acme");

			// Too long for a link: refused by name in the menu, and O opens the menu; the copy has it whole.
			await page.goto(`${address}/settings`);
			await page.waitForSelector("[data-wording]");
			await write(page, "{title}".repeat(120));
			expect(await text(page, "[data-wording-too-long]")).toContain(
				"too long for a link to VS Code:",
			);
			await context.addCookies([tools("vscode")]);
			await page.goto(`${address}${ISSUE}`);
			await page.waitForSelector("[data-open-issue] [data-open-in]");
			await page.keyboard.press("o");
			await page.waitForSelector(tool("copy"));
			expect(await text(page, "[data-open-in-refused]")).toContain(
				"The prompt is too long for a link to VS Code.",
			);
			expect(await offered(page)).toStrictEqual([
				"claude-desktop",
				"claude-cowork",
				"codex",
				"cursor",
				"copy",
				"copy-text",
			]);
			expect(await asked(page)).toStrictEqual([]);

			await page.goto(`${address}/settings`);
			await page.waitForSelector("[data-wording]");
			await page.click("[data-wording-reset]");
			expect(await text(page, "[data-wording-state]")).toBe("ShipFR's own prompt.");
			await shows(page, `!document.cookie.includes("shipfr_prompt")`);
			expect(errors).toStrictEqual([]);
		},
	);

	it("uses at the next press what another tab, in view beside it, saved", spawns, async () => {
		const { m } = oneCheckout();
		const { address } = await startService(m);
		const { page, context } = await open(ISSUE, { origin: address });
		await page.waitForSelector("[data-open-issue] [data-open-in]");
		const other = await context.newPage();
		await other.goto(`${address}/settings`);
		await other.waitForSelector("[data-wording]");
		await other.click('[data-default-tool="claude-code"]');
		await write(other, "Mine: {id}");
		await shows(other, `document.cookie.includes("shipfr_prompt_sealed=")`);
		// Neither page was hidden or reloaded: the first one learns of it by the press alone.
		await page.keyboard.press("o");
		await page.waitForSelector('[data-open-in-said="opened"]');
		expect((await asked(page)).map((href) => parameters(href).q)).toStrictEqual(["Mine: NAV-1"]);
		await write(other, "Now: {id}");
		const kept = `document.cookie.split("shipfr_prompt_sealed=")[1]`;
		await shows(other, `${kept} !== undefined`);
		await openMenu(page);
		await expect
			.poll(
				async () => {
					await leave(page);
					await openMenu(page);
					return parameters(await link(page, "claude-code")).q;
				},
				{ timeout: 10_000 },
			)
			.toBe("Now: NAV-1");
	});

	it("leaves the board answering with every cookie at its most", spawns, async () => {
		const { m } = oneCheckout();
		const { address } = await startService(m);
		const { page, context } = await open("/settings", { origin: address });
		await page.waitForSelector("[data-wording]");
		// Sealed as the page seals them, with the service's own key, each at its limit.
		await js(
			page,
			`(async () => {
				const { value } = await (await fetch("/v1/web/key")).json();
				const text64 = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
				const raw = Uint8Array.from(atob(value.key.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
				const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
				for (const [name, bytes] of [["shipfr_me_sealed", 2800], ["shipfr_recent_views_sealed", 2800], ["shipfr_open_in_sealed", 2800], ["shipfr_prompt_sealed", 1500]]) {
					const iv = crypto.getRandomValues(new Uint8Array(12));
					const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(name) }, key, new TextEncoder().encode("x".repeat(bytes)));
					document.cookie = name + "=v1." + text64(iv) + "." + text64(new Uint8Array(sealed)) + "; Path=/; SameSite=Strict";
				}
			})()`,
		);
		await context.addCookies([
			tools("claude-desktop.claude-code.claude-cowork.codex.vscode.cursor"),
			{ name: "shipfr_theme", value: "system", domain: "127.0.0.1", path: "/" },
			{ name: "shipfr_issue_view", value: "pane", domain: "127.0.0.1", path: "/" },
			{ name: "shipfr_issues_layout", value: "board", domain: "127.0.0.1", path: "/" },
			{ name: "shipfr_sidebar", value: "collapsed", domain: "127.0.0.1", path: "/" },
		]);
		const held = (await context.cookies()).filter(({ name }) => name.endsWith("_sealed"));
		expect(held.map(({ name }) => name).sort()).toStrictEqual([
			"shipfr_me_sealed",
			"shipfr_open_in_sealed",
			"shipfr_prompt_sealed",
			"shipfr_recent_views_sealed",
		]);
		const devtools = await context.newCDPSession(page);
		await devtools.send("Network.enable");
		const sizes: number[] = [];
		devtools.on("Network.requestWillBeSentExtraInfo", ({ headers }) => {
			// `name: value` and a line's end each, as they are sent.
			sizes.push(
				Object.entries(headers).reduce(
					(sum, [name, value]) => sum + name.length + value.length + 4,
					0,
				),
			);
		});
		const answer = await page.goto(`${address}${ISSUE}`);
		expect(answer?.status()).toBe(200);
		await page.waitForSelector("[data-open-issue] [data-open-in]");
		const most = Math.max(...sizes);
		// The cookies were in it, and Node's bound of 16 KiB leaves room for other programs' on this host.
		expect(most).toBeGreaterThan(13_000);
		expect(most).toBeLessThan(14_800);
	});

	it.each(["light", "dark"] as const)("reads well at 390 px, in %s", spawns, async (scheme) => {
		const { m } = oneCheckout();
		mkdirSync(join(m.home, "dev"), { recursive: true });
		const { address } = await startService(m);
		const { page, errors } = await open("/settings#open-in", {
			origin: address,
			scheme,
			width: 390,
		});
		await page.waitForSelector("[data-wording]");
		await shows(page, `document.activeElement?.id === "settings-open-in"`);
		// Its pane scrolled to it, and the app's frame stayed where it is.
		const placed = `(() => { const top = (at) => document.querySelector(at).getBoundingClientRect().top; return [document.scrollingElement.scrollTop, top("main"), top("#settings-open-in") >= top("[data-settings-pane]") && top("#settings-open-in") < 900]; })()`;
		expect(await js(page, placed)).toStrictEqual([0, 0, true]);
		await page.fill("[data-wording]", `{branch} ${"a-long-word".repeat(20)} {title}`);
		await page.waitForSelector("[data-wording-problem]");
		const [left, right, inner, outer] = await js<number[]>(
			page,
			`(() => { const at = document.querySelector('${SETTINGS}'); const box = at.getBoundingClientRect(); return [box.left, box.right, at.scrollWidth, at.clientWidth]; })()`,
		);
		expect([(left ?? -1) >= 0, (right ?? 999) <= 390]).toStrictEqual([true, true]);
		expect(inner).toBeLessThanOrEqual(outer ?? 0);
		await accessible(page, `the choices with a problem, ${scheme}`);
		await page.fill("[data-wording]", "Do {title}.");
		await page.waitForSelector("[data-wording-losses]");
		await accessible(page, `the choices with a wording, ${scheme}`);
		await page.goto(`${address}${ISSUE}`);
		await page.waitForSelector("[data-open-issue] [data-open-in]");
		await page.keyboard.press("o");
		await page.waitForSelector(tool("copy"));
		await accessible(page, `the menu without a default, ${scheme}`);
		expect(errors).toStrictEqual([]);
	});
});

describe.skipIf(browser === null || here === undefined)(
	"your tools and your prompt, from another machine (SHIP-420)",
	() => {
		it(
			"keeps the tools, says the prompt lasts for the page, and O opens the menu",
			spawns,
			async () => {
				const { m } = oneCheckout();
				run(m, m.home, "service", "set", "--network");
				const { port } = await startService(m);
				const origin = `http://${here}:${port}`;
				const { page, context, errors } = await open("/settings", { origin });
				await page.waitForSelector("[data-wording]");
				expect(await text(page, "[data-wording-memory]")).toContain(
					"Your prompt lasts only until you close or reload this page",
				);
				await page.click('[data-default-tool="claude-code"]');
				await page.click('[data-show-tool="cursor"]');
				await write(page, "Mine: {id}");
				expect((await context.cookies()).map(({ name }) => name)).not.toContain(
					"shipfr_prompt_sealed",
				);
				// In the app it is used; a link by repository could open the home folder, so O opens the menu.
				await page.click('a[href="/projects/NAV"]');
				await page.waitForSelector('[data-row="NAV-1"] [data-issue]', { state: "attached" });
				await page.focus('[data-row="NAV-1"] [data-issue]');
				await page.keyboard.press("o");
				await page.waitForSelector(tool("copy"));
				expect(await asked(page)).toStrictEqual([]);
				expect(parameters(await link(page, "claude-code"))).toStrictEqual({
					repo: "acme/web",
					q: "Mine: NAV-1",
				});
				await page.reload();
				await page.goto(`${origin}/settings`);
				await page.waitForSelector("[data-wording]");
				expect(await text(page, "[data-wording-state]")).toBe("ShipFR's own prompt.");
				expect(
					await js(
						page,
						`[document.querySelector('[data-default-tool="claude-code"]').checked, document.querySelector('[data-show-tool="cursor"]').checked]`,
					),
				).toStrictEqual([true, false]);
				// Claude Code hidden: no tool is left there, only the copies.
				await context.addCookies([tools(".claude-code", here)]);
				await page.goto(`${origin}${ISSUE}`);
				await openMenu(page);
				expect(await offered(page)).toStrictEqual(["copy", "copy-text"]);
				// The settings' health and folders are this machine's only, and the browser logs each refusal.
				expect(errors.filter((line) => !line.includes("403 (Forbidden)"))).toStrictEqual([]);
			},
		);
	},
);
