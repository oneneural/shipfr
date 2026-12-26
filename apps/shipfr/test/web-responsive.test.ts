import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, ConsoleMessage, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, PANE_COOKIE, shows } from "./web-harness.ts";

// SHIP-299.6: every screen works in a smaller window. In a real browser (web-harness.ts), against the built binary and
// web build: at 1280 and 768 px the issue list, the issue open in the pane beside it and the list's shortcut bar fit
// without wrapping, overflowing or scrolling the page sideways; and the sidebar collapses by hand with `[`, a key in
// the shortcut map and its reference, and stays collapsed after a reload.

interface Opened {
	readonly page: Page;
	readonly origin: string;
	readonly errors: () => string[];
}

/** Atlas with a long title, labels and an assignee, so a narrow list has columns to drop and a title to keep. */
async function openAtlas(width: number, pane: boolean): Promise<Opened> {
	const m = machine();
	const atlas = m.project("atlas");
	const run = (...args: string[]): void => {
		const out = shipfr(args, atlas, m);
		if (out.code !== 0) throw new Error(`${args.join(" ")}: ${out.stdout}${out.stderr}`);
	};
	run("project", "add");
	run(
		"issue",
		"create",
		"--title",
		"Keep every screen usable in half a laptop screen, beside the editor, without clipping",
		"--labels",
		"web,layout,design",
		"--assignee",
		"someone-with-a-long-name",
	);
	run("issue", "edit", "ATL-42", "--add-label", "auth", "--add-label", "backend");
	await startService(m);
	const launched = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
	) as Envelope<WebOpen>;
	if (!launched.ok) throw new Error(JSON.stringify(launched.error));
	const context = await (browser as Browser).newContext({ viewport: { width, height: 860 } });
	onTestFinished(() => context.close());
	if (pane) await context.addCookies([PANE_COOKIE]);
	const page = await context.newPage();
	const logged: string[] = [];
	page.on("console", (message: ConsoleMessage) => {
		if (message.type() === "error") logged.push(message.text());
	});
	page.on("pageerror", (error) => logged.push(error.message));
	await page.goto(launched.data.url);
	await page.waitForSelector('[data-issue="ATL-42"]');
	await page.evaluate("document.fonts.ready");
	return { page, origin: new URL(page.url()).origin, errors: () => [...logged] };
}

/** What overflows on the page: a sideways page scroll, the list or a row wider than its box, overlapping header controls. */
const OVERFLOW = `(() => {
	const problems = [];
	const page = document.scrollingElement;
	if (page.scrollWidth > window.innerWidth) problems.push("the page scrolls sideways: " + page.scrollWidth);
	const list = document.querySelector("[data-issue-list]");
	if (list && list.scrollWidth > list.clientWidth) problems.push("the list is wider than its box");
	for (const row of document.querySelectorAll("[data-issue-list] [data-issue]")) {
		if (row.scrollWidth > row.clientWidth) problems.push("row " + row.dataset.issue + " overflows");
	}
	const controls = document.querySelector("main header") ? [...document.querySelectorAll("main header nav, main header [data-header-controls] > *, main header [data-new-issue]")].map((c) => c.getBoundingClientRect()).filter((r) => r.width > 0) : [];
	if (controls.length < 4) problems.push("the header shows " + controls.length + " controls");
	for (let i = 0; i < controls.length; i++) {
		for (let j = i + 1; j < controls.length; j++) {
			const a = controls[i], b = controls[j];
			if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)
				problems.push("header controls " + i + " and " + j + " overlap");
		}
	}
	return problems;
})()`;

/** The shortcut bar: on one line, nothing cut off, every shown hint one line high; and what it shows. */
const BAR = `(() => {
	const bar = document.querySelector("[data-key-hints]");
	if (!bar || bar.getBoundingClientRect().width === 0) return null;
	const hints = [...bar.querySelectorAll("[data-hint]")];
	return {
		cutOff: bar.scrollWidth > bar.clientWidth,
		wrapped: hints.filter((h) => h.getBoundingClientRect().height > 24).map((h) => h.dataset.hint),
		outside: hints.filter((h) => h.getBoundingClientRect().right > bar.getBoundingClientRect().right).map((h) => h.dataset.hint),
		labels: bar.dataset.hintLabels !== undefined,
		shown: hints.map((h) => h.dataset.hint),
	};
})()`;

interface Bar {
	readonly cutOff: boolean;
	readonly wrapped: string[];
	readonly outside: string[];
	readonly labels: boolean;
	readonly shown: string[];
}

/** Which of the list's columns show, from its heading row. */
const COLUMNS = `[...document.querySelector("[data-issue-list] > div").children].filter((c) => c.getBoundingClientRect().width > 0).map((c) => c.textContent)`;

describe.skipIf(browser === null)("in a smaller window (SHIP-299.6)", () => {
	it("fits the list and its shortcut bar on one line at 1280 px, every column shown", async () => {
		const { page, errors } = await openAtlas(1280, false);
		expect(await js<string[]>(page, OVERFLOW)).toStrictEqual([]);
		expect(await js<string[]>(page, COLUMNS)).toStrictEqual([
			"",
			"Issue",
			"Title",
			"Pri.",
			"Labels",
			"Assignee",
			"Updated",
		]);
		const bar = await js<Bar>(page, BAR);
		expect(bar).toMatchObject({ cutOff: false, wrapped: [], outside: [], labels: true });
		expect(bar.shown).toStrictEqual([
			"move",
			"open",
			"select",
			"reorder",
			"filter",
			"create",
			"reference",
		]);
		expect(errors()).toStrictEqual([]);
	});

	it("keeps the bar on one line beside an open issue at 1280 px, dropping hints before any label (SHIP-303)", async () => {
		const { page, errors } = await openAtlas(1280, true);
		await page.click('[data-issue="ATL-42"]');
		await page.waitForSelector('aside[aria-label="Issue"]');
		await shows(page, `document.querySelector('[data-hint="close"]') !== null`);
		expect(await js<string[]>(page, OVERFLOW)).toStrictEqual([]);
		// The pane sits beside the list, which drops Labels and Assignee before the title truncates.
		expect(
			await js<boolean>(
				page,
				`document.querySelector('aside[aria-label="Issue"]').getBoundingClientRect().left >= document.querySelector("[data-issue-list]").getBoundingClientRect().right - 1`,
			),
		).toBe(true);
		expect(await js<string[]>(page, COLUMNS)).toStrictEqual([
			"",
			"Issue",
			"Title",
			"Pri.",
			"Updated",
		]);
		const bar = await js<Bar>(page, BAR);
		expect(bar).toMatchObject({ cutOff: false, wrapped: [], outside: [], labels: true });
		// Open issue, Close and Shortcuts always stay; Select and Reorder, the hints worth least, have gone.
		expect(bar.shown).toEqual(expect.arrayContaining(["open", "close", "reference"]));
		expect(bar.shown).not.toContain("select");
		expect(bar.shown).not.toContain("reorder");
		expect(errors()).toStrictEqual([]);
	});

	it("fits the list, the bar and the header at 768 px, the open issue over the whole list", async () => {
		const { page, errors } = await openAtlas(768, true);
		expect(await js<string[]>(page, OVERFLOW)).toStrictEqual([]);
		// Under 560 px of list the rows fold onto two lines, with no column to head (SHIP-433.1).
		expect(await js<string[]>(page, COLUMNS)).toStrictEqual([]);
		const bar = await js<Bar>(page, BAR);
		expect(bar).toMatchObject({ cutOff: false, wrapped: [], outside: [], labels: true });
		expect(bar.shown).toEqual(expect.arrayContaining(["open", "reference"]));

		await page.click('[data-issue="ATL-42"]');
		await page.waitForSelector('aside[aria-label="Issue"]');
		await shows(page, `document.querySelector('[data-hint="close"]') !== null`);
		expect(await js<string[]>(page, OVERFLOW)).toStrictEqual([]);
		// Too narrow for both: the pane covers the whole list rather than squeezing it or cutting rows off.
		expect(
			await js<number[]>(
				page,
				`[document.querySelector('aside[aria-label="Issue"]'), document.querySelector('section[aria-label$=" issues"]')].map((e) => Math.round(e.getBoundingClientRect().width))`,
			),
		).toSatisfy(([pane, list]: number[]) => pane !== undefined && pane === list);
		expect(await js<Bar>(page, BAR)).toMatchObject({ cutOff: false, wrapped: [], outside: [] });
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector('aside[aria-label="Issue"]') === null`);
		expect(errors()).toStrictEqual([]);
	});

	it("collapses the sidebar with [ and its button, keeps the choice across a reload, and lists the key in the reference", async () => {
		const { page, origin, errors } = await openAtlas(1280, false);
		const sidebar = `document.querySelector('nav[aria-label="Workspace"]')`;
		const state = `${sidebar}.dataset.sidebar + " " + Math.round(${sidebar}.getBoundingClientRect().width)`;
		expect(await js<string>(page, state)).toBe("open 240");
		await page.keyboard.press("[");
		await shows(page, `${state} === "collapsed 56"`);
		expect(await js<string[]>(page, OVERFLOW)).toStrictEqual([]);
		// Remembered like the theme: a reload, or another port of the service, opens it collapsed.
		await page.reload();
		await page.waitForSelector('[data-issue="ATL-42"]');
		expect(await js<string>(page, state)).toBe("collapsed 56");
		expect(await js<string>(page, `document.cookie`)).toContain("shipfr_sidebar=collapsed");
		await page.click("[data-sidebar-toggle]");
		await shows(page, `${state} === "open 240"`);
		await page.click("[data-sidebar-toggle]");
		await shows(page, `${state} === "collapsed 56"`);
		await page.keyboard.press("[");
		await shows(page, `${state} === "open 240"`);
		expect(await js<string>(page, `document.cookie`)).not.toContain("shipfr_sidebar=");

		// The shortcut map's entry, in the reference (?) and in the palette.
		await page.keyboard.press("?");
		await shows(
			page,
			`document.querySelector('[role="dialog"]')?.textContent.includes("Toggle the sidebar")`,
		);
		await page.keyboard.press("Escape");
		await page.keyboard.press("Meta+k");
		await page.keyboard.type("sidebar");
		await shows(
			page,
			`document.querySelector('[role="dialog"]')?.textContent.includes("Toggle the sidebar")`,
		);
		await page.keyboard.press("Enter");
		await shows(page, `${state} === "collapsed 56"`);

		// Under 768 px the sidebar is the rail whatever the choice.
		await page.goto(`${origin}/projects/ATL`);
		await page.waitForSelector('[data-issue="ATL-42"]');
		await page.keyboard.press("[");
		await shows(page, `${state} === "open 240"`);
		await page.setViewportSize({ width: 700, height: 860 });
		await shows(page, `${state} === "open 56"`);
		expect(await js<string[]>(page, OVERFLOW)).toStrictEqual([]);
		expect(errors()).toStrictEqual([]);
	});
});
