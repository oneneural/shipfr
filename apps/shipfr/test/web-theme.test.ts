import { createServer, type Server } from "node:net";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, PANE_COOKIE, shows } from "./web-harness.ts";

// SHIP-11.7: Light, Dark or System in a real browser (web-harness.ts), kept across a reload and opening a
// restarted service (a new port), applied before the first paint within the page's CSP; and no overscroll bounce.

const isDark = "document.documentElement.classList.contains('dark')";
const background = "getComputedStyle(document.body).backgroundColor";
const trigger = '[aria-label^="Theme:"]';

/** `shipfr open` for the machine's running service: the board's address. */
function openLink(m: Machine, cwd: string): string {
	const open = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], cwd, m).stdout,
	) as Envelope<WebOpen>;
	if (!open.ok) throw new Error(JSON.stringify(open.error));
	return open.data.url;
}

/** A machine with Atlas, its service, and a browser open on it with the OS in light mode. */
async function openBoard(viewport = { width: 1440, height: 900 }): Promise<{
	m: Machine;
	atlas: string;
	port: number;
	context: BrowserContext;
	page: Page;
	problems: string[];
}> {
	const m = machine();
	const atlas = m.project("atlas");
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	const { port } = await startService(m);
	const context = await (browser as Browser).newContext({ viewport, colorScheme: "light" });
	// The panel's width and the panes' scrolling belong to the pane view (the switch of SHIP-11.8).
	await context.addCookies([PANE_COOKIE]);
	const page = await context.newPage();
	// Anything the CSP refused, and anything that threw.
	const problems: string[] = [];
	page.on("console", (message) => {
		if (/Content Security Policy|Refused to/i.test(message.text())) problems.push(message.text());
	});
	page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
	await page.goto(openLink(m, atlas));
	await page.waitForSelector('[data-issue="ATL-42"]');
	return { m, atlas, port, context, page, problems };
}

const highlighted = `(document.querySelector('[role="menuitemradio"][data-highlighted]')?.textContent ?? "")`;

/** Opens the theme menu from the keyboard, goes to the first item, steps down to `label` and picks it with Enter. */
async function pickTheme(page: Page, label: "Light" | "Dark" | "System"): Promise<void> {
	await page.focus(trigger);
	await page.keyboard.press("Enter");
	await page.waitForSelector('[role="menuitemradio"]');
	// Keys move the highlight once focus is in the open menu; one pressed while it opens goes to the button.
	await shows(page, `document.activeElement?.getAttribute("role") === "menuitemradio"`);
	await page.keyboard.press("Home");
	await shows(page, `${highlighted} === "Light"`);
	for (const next of ["Dark", "System"]) {
		if ((await js(page, highlighted)) === label) break;
		await page.keyboard.press("ArrowDown");
		await shows(page, `${highlighted} === "${next}"`);
	}
	await page.keyboard.press("Enter");
	await shows(page, `!document.querySelector('[role="menuitemradio"]')`);
	// The menu closes and focus is back on its button, which names the choice.
	expect(await js(page, "document.activeElement.getAttribute('aria-label')")).toBe(
		`Theme: ${label}`,
	);
}

describe.skipIf(browser === null)("the theme and scrolling in a browser (SHIP-11.7)", () => {
	it("offers Light, Dark and System by keyboard, applies a choice at once, and follows the OS on System", async () => {
		const { context, page, problems } = await openBoard();
		await js(page, "window.__notReloaded = true");

		// System by default, following the OS, including a change while the page is open.
		expect(await js(page, `document.querySelector('${trigger}').getAttribute('aria-label')`)).toBe(
			"Theme: System",
		);
		expect(await js(page, isDark)).toBe(false);
		const light = await js<string>(page, background);
		await page.emulateMedia({ colorScheme: "dark" });
		await shows(page, isDark);
		const dark = await js<string>(page, background);
		expect(dark).not.toBe(light);
		await page.emulateMedia({ colorScheme: "light" });
		await shows(page, `!${isDark}`);

		// The menu lists the three, with the current one checked.
		await page.focus(trigger);
		await page.keyboard.press("Enter");
		await shows(page, `document.activeElement?.getAttribute("role") === "menuitemradio"`);
		expect(
			await js(
				page,
				`[...document.querySelectorAll('[role="menuitemradio"]')].map((item) => item.textContent + ":" + item.getAttribute("aria-checked"))`,
			),
		).toStrictEqual(["Light:false", "Dark:false", "System:true"]);
		await page.keyboard.press("Escape");
		await shows(page, `!document.querySelector('[role="menuitemradio"]')`);

		// A key pressed while the menu opens stays with the menu: the issue list doesn't take it and close the menu.
		await page.focus(trigger);
		await page.keyboard.press("Enter");
		await page.keyboard.press("End");
		await shows(page, `document.activeElement?.getAttribute("role") === "menuitemradio"`);
		expect(await js(page, `document.querySelector("[data-issue]:focus")`)).toBeNull();
		await page.keyboard.press("Escape");
		await shows(page, `!document.querySelector('[role="menuitemradio"]')`);

		// Dark applies at once and holds whatever the OS says.
		await pickTheme(page, "Dark");
		expect(await js(page, isDark)).toBe(true);
		expect(await js(page, background)).toBe(dark);
		expect(await js(page, `document.querySelector('meta[name="color-scheme"]').content`)).toBe(
			"dark",
		);
		expect((await context.cookies()).find((c) => c.name === "shipfr_theme")?.value).toBe("dark");
		await page.emulateMedia({ colorScheme: "dark" });
		await page.emulateMedia({ colorScheme: "light" });
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(await js(page, isDark)).toBe(true);

		// Light likewise, with the OS dark.
		await page.emulateMedia({ colorScheme: "dark" });
		await pickTheme(page, "Light");
		expect(await js(page, isDark)).toBe(false);
		expect(await js(page, background)).toBe(light);

		// System again: follows the dark OS at once, and the cookie is gone.
		await pickTheme(page, "System");
		expect(await js(page, isDark)).toBe(true);
		expect((await context.cookies()).some((c) => c.name === "shipfr_theme")).toBe(false);
		await page.emulateMedia({ colorScheme: "light" });
		await shows(page, `!${isDark}`);

		expect(await js(page, "window.__notReloaded === true")).toBe(true);
		expect(problems).toStrictEqual([]);
		await context.close();
	});

	it("keeps the theme and the panel width across a reload and opening a restarted service, from the first paint", async () => {
		const { m, atlas, port, context, page, problems } = await openBoard();
		await pickTheme(page, "Dark");
		const dark = await js<string>(page, background);

		// A wider detail panel, by keyboard on its edge.
		await page.goto(page.url().replace(/\/projects\/.*$/, "/projects/ATL/issues/ATL-42"));
		await page.waitForSelector('aside[aria-label="Issue"] article');
		const panelWidth = `Math.round(document.querySelector('aside[aria-label="Issue"]').getBoundingClientRect().width)`;
		const before = await js<number>(page, panelWidth);
		await page.focus('[role="separator"]');
		for (let presses = 0; presses < 4; presses += 1) await page.keyboard.press("ArrowLeft");
		await shows(page, `${panelWidth} === ${before + 64}`);

		// A reload keeps both.
		await page.reload();
		await page.waitForSelector('aside[aria-label="Issue"] article');
		expect(await js(page, isDark)).toBe(true);
		expect(await js(page, panelWidth)).toBe(before + 64);

		// The first paint: with the app's code refused, the page is already dark, so the theme comes before the app.
		await page.route("**/assets/*.js", (route) => route.abort());
		await page.reload();
		expect(await js(page, "document.getElementById('root').childElementCount")).toBe(0);
		expect(await js(page, isDark)).toBe(true);
		expect(await js(page, background)).toBe(dark);
		await page.unroute("**/assets/*.js");

		// The service restarts on another port (the old one held, so it can't come back there), and `shipfr open`
		// opens it in the same browser again: a new origin, the same choices.
		expect(shipfr(["service", "stop"], atlas, m).code).toBe(0);
		const holder = await hold(port);
		const restarted = await startService(m);
		holder?.close();
		expect(restarted.port).not.toBe(port);
		await page.goto(openLink(m, atlas));
		await page.waitForSelector('[data-issue="ATL-42"]');
		expect(new URL(page.url()).port).toBe(String(restarted.port));
		expect(await js(page, isDark)).toBe(true);
		expect(await js(page, `document.querySelector('${trigger}').getAttribute('aria-label')`)).toBe(
			"Theme: Dark",
		);
		await page.click('[data-issue="ATL-42"]');
		await page.waitForSelector('aside[aria-label="Issue"] article');
		expect(await js(page, panelWidth)).toBe(before + 64);

		// Only the refused app code above failed to load; the CSP refused nothing.
		expect(problems.filter((p) => !p.startsWith("pageerror"))).toStrictEqual([]);
		await context.close();
	});

	it("never bounces or chains past the end of a pane, and the panes still scroll by wheel and keyboard", async () => {
		const { page, problems, context } = await openBoard({ width: 1280, height: 420 });
		await page.click('[data-issue="ATL-42"]');
		await page.waitForSelector('aside[aria-label="Issue"] article');

		// Every scroll container, and the page, stops at its ends; the page keeps the sideways back and forward swipe.
		const scrollers = await js<{ name: string; y: string }[]>(
			page,
			`[document.documentElement, document.body, ...document.querySelectorAll("*")]
				.filter((el, i, all) => all.indexOf(el) === i)
				.filter((el) => el === document.documentElement || el === document.body || /auto|scroll/.test(getComputedStyle(el).overflowY))
				.map((el) => ({ name: el.tagName + (el.getAttribute("aria-label") ? "[" + el.getAttribute("aria-label") + "]" : ""), y: getComputedStyle(el).overscrollBehaviorY }))`,
		);
		expect(scrollers.length).toBeGreaterThanOrEqual(5);
		expect(scrollers.filter((s) => s.y !== "none")).toStrictEqual([]);
		expect(await js(page, "getComputedStyle(document.documentElement).overscrollBehaviorX")).toBe(
			"auto",
		);

		// The wheel scrolls the list to its end, and goes no further: the detail and the page stay put.
		const list = `document.querySelector('[data-issue="ATL-42"]').closest('[class*="overflow-y-auto"]')`;
		const detail = `document.querySelector('aside[aria-label="Issue"] [class*="overflow-y-auto"]')`;
		expect(await js(page, `${list}.scrollHeight > ${list}.clientHeight`)).toBe(true);
		const box = await page.locator('[data-issue="ATL-42"]').boundingBox();
		await page.mouse.move((box?.x ?? 0) + 40, (box?.y ?? 0) + 10);
		await page.mouse.wheel(0, 2_000);
		await shows(
			page,
			`Math.abs(${list}.scrollTop - (${list}.scrollHeight - ${list}.clientHeight)) < 2`,
		);
		await page.mouse.wheel(0, 2_000);
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(await js(page, `${detail}.scrollTop`)).toBe(0);
		expect(await js(page, "document.scrollingElement.scrollTop")).toBe(0);

		// The keyboard scrolls the detail.
		expect(await js(page, `${detail}.scrollHeight > ${detail}.clientHeight`)).toBe(true);
		// Beside the title's own text: a click on that edits it.
		const title = page.locator('aside[aria-label="Issue"] h2').first();
		const { width = 0 } = (await title.boundingBox()) ?? {};
		await title.click({ position: { x: width - 6, y: 10 } });
		await page.keyboard.press("PageDown");
		await shows(page, `${detail}.scrollTop > 0`);

		expect(problems).toStrictEqual([]);
		await context.close();
	});
});

/** Listens on `port` so a service can't bind it; undefined when something else already has it. */
function hold(port: number): Promise<Server | undefined> {
	return new Promise((resolve) => {
		const server = createServer();
		server.once("error", () => resolve(undefined));
		server.listen(port, "127.0.0.1", () => resolve(server));
	});
}
