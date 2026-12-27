import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { PROCESS_TIMEOUT } from "../../../test/timeouts.ts";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-433.3: the issue list's toolbar at a phone's width (390 px), in a real browser (web-harness.ts) against the built
// binary and web build: one line with Filter, "..." and New issue, and everything else of the wider toolbar in the "..."
// menu, all of it from the keyboard and named for a screen reader. A filter that is on takes its own line.

async function openAtlas(
	path = "/projects/ATL",
	dark = false,
): Promise<{ page: Page; origin: string; run: (args: readonly string[]) => string }> {
	const m = machine();
	const atlas = m.project("atlas");
	const run = (args: readonly string[]): string => {
		const out = shipfr(args, atlas, m);
		if (out.code !== 0) throw new Error(`${args.join(" ")}: ${out.stdout}${out.stderr}`);
		return out.stdout;
	};
	run(["project", "add"]);
	run(["view", "save", "--name", "To do", "--status", "todo"]);
	await startService(m);
	const link = JSON.parse(run(["open", "--no-browser", "--json"])) as Envelope<WebOpen>;
	if (!link.ok) throw new Error(JSON.stringify(link.error));
	const context = await (browser as Browser).newContext({
		viewport: { width: 390, height: 844 },
		colorScheme: dark ? "dark" : "light",
	});
	onTestFinished(() => context.close());
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	onTestFinished(() => expect(errors, "page errors").toStrictEqual([]));
	await page.goto(link.data.url);
	await page.waitForSelector('[data-issue="ATL-42"]');
	const origin = new URL(page.url()).origin;
	if (path !== "/projects/ATL") {
		await page.goto(`${origin}${path}`);
		await page.waitForSelector('[data-issue="ATL-42"]');
	}
	return { page, origin, run };
}

/** The header's height, and what of its controls is seen, in order. */
const TOOLBAR = `(() => {
	const header = document.querySelector("main header");
	const seen = [...header.querySelectorAll("button")].filter((b) => b.closest("[data-filter-chips]") === null && b.getBoundingClientRect().width > 1);
	const tops = seen.map((b) => Math.round(b.getBoundingClientRect().top + b.getBoundingClientRect().height / 2));
	return {
		height: Math.round(header.getBoundingClientRect().height),
		seen: seen.map((b) => (b.getAttribute("aria-label") ?? b.textContent).trim()),
		oneLine: new Set(tops).size === 1,
		cut: document.scrollingElement.scrollWidth > innerWidth || seen.some((b) => b.getBoundingClientRect().right > innerWidth),
	};
})()`;
const menuOpen = `document.querySelector("[data-more-content]") !== null`;
/** Moves to the menu item with this text by typing nothing but arrows. */
async function choose(page: Page, text: string): Promise<void> {
	for (let i = 0; i < 40; i += 1) {
		if (await js(page, `document.activeElement?.textContent.startsWith(${JSON.stringify(text)})`))
			return page.keyboard.press("Enter");
		await page.keyboard.press("ArrowDown");
	}
	throw new Error(`no menu item ${text}`);
}
async function openMore(page: Page): Promise<void> {
	await page.focus("[data-more-menu]");
	await page.keyboard.press("Enter");
	await shows(page, menuOpen);
}

describe.skipIf(browser === null)("the issue list's toolbar at 390 px (SHIP-433.3)", () => {
	it.each([false, true])(
		"is one line: Filter, more options and New issue, the rest in the menu by keyboard (dark: %s)",
		async (dark) => {
			const { page } = await openAtlas("/projects/ATL", dark);
			expect(await js(page, TOOLBAR)).toStrictEqual({
				height: 48,
				seen: ["FilterF", "More options", "New issueC"],
				oneLine: true,
				cut: false,
			});
			await openMore(page);
			// List or Board: a screen reader hears which one is on.
			const tree = await page.locator("[data-more-content]").ariaSnapshot();
			expect(tree).toContain('group "Show issues as"');
			expect(tree).toContain('menuitemradio "List" [checked]');
			expect(tree).toMatch(/menuitemradio "Board"(?! \[checked\])/);
			for (const name of ["Save view", "Priority", "Updated"]) expect(tree).toContain(name);
			const found = await axeViolations(page);
			expect(found.map((v) => `${v.rule}: ${v.targets.join(", ")}`)).toStrictEqual([]);
			await choose(page, "Board");
			await page.waitForSelector("[data-issue-board]");
			await openMore(page);
			expect(await page.locator("[data-more-content]").ariaSnapshot()).toContain(
				'menuitemradio "Board" [checked]',
			);
			await choose(page, "List");
			await page.waitForSelector("[data-issue-list]");
			// Focus is back on the menu's button.
			await shows(page, `document.activeElement?.hasAttribute("data-more-menu")`);

			// Display's order, from the same menu.
			await openMore(page);
			await choose(page, "Updated");
			await page.keyboard.press("Escape");
			await shows(page, `new URLSearchParams(location.search).get("sort") !== null`);

			// A filter that is on is seen, on a line of its own.
			await page.keyboard.press("f");
			await page.waitForSelector('[role="menu"]');
			await page.keyboard.press("Escape");
			const url = new URL(page.url());
			await page.goto(`${url.origin}/projects/ATL?priority=high`);
			await page.waitForSelector("[data-filter-chip]");
			const lines = await js<number[]>(
				page,
				`["[data-issue-filter]", "[data-filter-chip]"].map((s) => document.querySelector(s).getBoundingClientRect().top)`,
			);
			expect(lines[1]).toBeGreaterThan((lines[0] ?? 0) + 20);

			// Save view, whose dialog keeps focus and then opens the view.
			await openMore(page);
			await choose(page, "Save view");
			await page.waitForSelector("[data-view-name]");
			await shows(page, `document.activeElement?.hasAttribute("data-view-name")`);
			await page.keyboard.type("High ones");
			await page.keyboard.press("Enter");
			await shows(page, `location.pathname === "/projects/ATL/views/view-2"`);
		},
		PROCESS_TIMEOUT,
	);

	it(
		"holds a saved view's own actions, and says when its changes aren't saved",
		async () => {
			const { page } = await openAtlas("/projects/ATL/views/view-1");
			expect(await js(page, TOOLBAR)).toMatchObject({ oneLine: true, cut: false });
			await openMore(page);
			expect(await page.locator("[data-more-content]").ariaSnapshot()).toContain("Rename view");
			await choose(page, "Updated");
			await page.keyboard.press("Escape");
			await shows(
				page,
				`document.querySelector("[data-more-menu]").getAttribute("aria-label").includes("unsaved changes")`,
			);
			expect(await js(page, TOOLBAR)).toMatchObject({ oneLine: true, cut: false });
			await openMore(page);
			await choose(page, "Save changes");
			await shows(
				page,
				`document.querySelector("[data-more-menu]").getAttribute("aria-label") === "More options"`,
			);
			await openMore(page);
			await choose(page, "Remove view");
			await page.waitForSelector("[data-view-remove-dialog]");
			await page.keyboard.press("Escape");
		},
		PROCESS_TIMEOUT,
	);

	it(
		"keeps the wider toolbar as it was from 560 px of page up",
		async () => {
			const { page } = await openAtlas();
			await page.setViewportSize({ width: 1440, height: 900 });
			await shows(page, `document.querySelector("[data-layout-switch]").offsetWidth > 0`);
			expect(
				await js(
					page,
					`["[data-more-menu]", "[data-issue-sort]", "[data-save-view]", "[data-issue-filter]"].map((s) => document.querySelector(s).offsetWidth > 0)`,
				),
			).toStrictEqual([false, true, true, true]);
			// The checkbox stands clear of the status icon.
			await page.hover('a[data-issue="ATL-42"]');
			const gap = await js<number>(
				page,
				`(() => {
					const row = document.querySelector('a[data-issue="ATL-42"]');
					const box = row.closest("li").querySelector("[data-pick]").getBoundingClientRect();
					return row.querySelector("svg").getBoundingClientRect().left - box.right;
				})()`,
			);
			expect(gap).toBeGreaterThanOrEqual(6);
		},
		PROCESS_TIMEOUT,
	);
});
