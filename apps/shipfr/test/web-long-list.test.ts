import { join } from "node:path";
import type { IssueList, SuccessEnvelope } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { ARRIVAL_MS } from "../../../test/file-events.ts";
import { DEFAULT_SEED, LONG, LONG_MILESTONE, writeLongProjects } from "../scripts/bench-fixture.ts";
import { machine } from "./harness.ts";
import { type Machine, serviceFiles, shipfr, startService } from "./service-harness.ts";
import { browser, js, screenReaderBrowser, shows } from "./web-harness.ts";

// SHIP-410.1: a list or board of 800 issues, 720 of them Done, draws the rows in view first and the rest a moment later,
// and in the list the browser skips the ones out of view (`content-visibility`). Whatever a person or a screen reader does with a short list
// works on one this long: find in page, the keys, picking, dragging, undo, the scroll and a link to an issue far down.

const DONE = LONG.issues - LONG.open;

async function openLong(
	options: { path?: string; board?: boolean; reader?: boolean } = {},
): Promise<{ m: Machine; page: Page; errors: string[] }> {
	const m = machine();
	const { all } = writeLongProjects(join(m.home, "projects"), DEFAULT_SEED);
	const added = shipfr(["project", "add", all.path], m.home, m);
	expect(added.code, added.stderr).toBe(0);
	await startService(m);
	const address = serviceFiles(m).read()?.address ?? "";
	const chrome = options.reader === true ? await screenReaderBrowser() : (browser as Browser);
	const context = await chrome.newContext({ viewport: { width: 1440, height: 900 } });
	onTestFinished(() => (chrome === browser ? context.close() : chrome.close()));
	if (options.board === true)
		await context.addCookies([{ name: "shipfr_issues_layout", value: "board", url: address }]);
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") errors.push(message.text());
	});
	await page.goto(`${address}/projects/LNG${options.path ?? ""}`);
	await page.waitForSelector("[data-issue]", { state: "attached" });
	return { m, page, errors };
}

/** Waits until all of the list's rows are in, `count` of them: the first ones show a moment before the rest. */
const everyRow = (page: Page, count: number = LONG.issues): Promise<void> =>
	shows(page, `document.querySelectorAll("[data-issue-list] [data-issue]").length === ${count}`);
const focused = `(document.activeElement?.dataset.issue ?? null)`;
/** The refs of a group's rows or a column's cards, in order. */
const refsIn = (page: Page, within: string): Promise<string[]> =>
	js(
		page,
		`[...document.querySelectorAll('${within} [data-issue]')].map((row) => row.dataset.issue)`,
	);
const UNDO_NOTICE = `document.querySelector("[data-undo-notice]") !== null`;
const DONE_ROWS = '[aria-labelledby="group-done"]';
const DONE_CARDS = '[data-column="done"]';
/** Whether the row is wholly inside what scrolls it. */
const inView = (ref: string): string => `(() => {
	const row = document.querySelector('[data-issue="${ref}"]');
	const box = row.getBoundingClientRect();
	const around = (row.closest("[data-column-cards]") ?? row.closest("[data-issue-list]")).getBoundingClientRect();
	return box.top >= around.top && box.bottom <= around.bottom + 1;
})()`;

/** Waits until a screen reader gets every issue's row as a link with its name, and answers those names. */
async function issueNames(page: Page): Promise<string[]> {
	const cdp = await page.context().newCDPSession(page);
	const names = async (): Promise<string[]> => {
		const { nodes } = await cdp.send("Accessibility.getFullAXTree");
		return nodes
			.filter((node) => node.role?.value === "link" && node.ignored !== true)
			.map((node) => String(node.name?.value ?? ""))
			.filter((name) => / LNG-\d+ /.test(name));
	};
	let found = await names();
	// Chrome fills its tree a moment after the page.
	const deadline = Date.now() + ARRIVAL_MS;
	while (found.length < LONG.issues && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 200));
		found = await names();
	}
	expect(found).toHaveLength(LONG.issues);
	return found;
}

describe.skipIf(browser === null)("a list of 800 issues", () => {
	it("holds every row for find in page and screen readers, though the ones out of view aren't drawn", async () => {
		const { page, errors } = await openLong({ reader: true });
		await everyRow(page);
		const done = await refsIn(page, DONE_ROWS);
		expect(done).toHaveLength(DONE);
		// Not the last: `window.find` puts its selection past the end of the list for that one.
		const far = done.at(-3) as string;
		const title = await js<string>(
			page,
			`document.querySelector('[data-issue="${far}"] .truncate:not(.font-mono)').textContent`,
		);
		// Out of view, the browser skips its contents.
		expect(
			await js(
				page,
				`document.querySelector('[data-issue="${far}"]').checkVisibility({ contentVisibilityAuto: true })`,
			),
		).toBe(false);
		const names = await issueNames(page);
		expect(names.some((name) => name.startsWith(`Done ${far} ${title} `))).toBe(true);
		// The browser's own search finds it and brings it into view.
		expect(await js(page, `window.find(${JSON.stringify(title)})`)).toBe(true);
		await shows(page, inView(far));
		expect(errors).toStrictEqual([]);
	});

	it("takes keys as soon as it shows, picks, moves, undoes and drags far down", async () => {
		const { page, errors } = await openLong();
		// Before the rest of the rows are in: End goes to the last all the same.
		await page.keyboard.press("End");
		await everyRow(page);
		const done = await refsIn(page, DONE_ROWS);
		const [third, second, last] = done.slice(-3) as [string, string, string];
		await shows(page, `${focused} === "${last}"`);
		expect(await js(page, inView(last))).toBe(true);
		await page.keyboard.press("ArrowUp");
		expect(await js(page, focused)).toBe(second);

		// Picking from the keyboard, a range with it.
		await page.keyboard.press("x");
		await page.keyboard.press("Shift+ArrowUp");
		await shows(page, `document.querySelectorAll("[data-picked]").length === 2`);
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelectorAll("[data-picked]").length === 0`);

		// Alt and an arrow moves the row in its group, and undo puts it back, with focus on it both times.
		expect(await js(page, focused)).toBe(third);
		await page.keyboard.press("Alt+ArrowDown");
		const tail = (refs: string[]): Promise<void> =>
			shows(
				page,
				`[...document.querySelectorAll('${DONE_ROWS} [data-issue]')].slice(-3).map((row) => row.dataset.issue).join() === "${refs.join()}"`,
			);
		await tail([second, third, last]);
		await page.keyboard.press("ControlOrMeta+z");
		await tail([third, second, last]);
		await shows(page, `${focused} === "${third}"`);

		// Dragged to the end of its group, once the undo's notice is in: it moves the rows down.
		await shows(page, UNDO_NOTICE);
		const from = await page.locator(`[data-issue="${third}"]`).boundingBox();
		const to = await page.locator(`[data-issue="${last}"]`).boundingBox();
		if (from === null || to === null) throw new Error("no rows");
		await page.mouse.move(from.x + 200, from.y + 18);
		await page.mouse.down();
		await page.mouse.move(from.x + 200, to.y + 30, { steps: 8 });
		await shows(page, `document.querySelector('[data-row="${last}"]').dataset.drop === "after"`);
		await page.mouse.up();
		await tail([second, last, third]);
		expect(errors).toStrictEqual([]);
	});

	it("keeps its place under an issue, and a link to an issue far down comes back to its row", async () => {
		const { page, errors } = await openLong({ path: "/issues/LNG-1" });
		// Loaded at the issue's address: closing it brings its row, far down among the Done ones, into view.
		await page.keyboard.press("Escape");
		await shows(page, `${focused} === "LNG-1"`);
		await everyRow(page);
		expect(await js(page, inView("LNG-1"))).toBe(true);

		// Scrolled somewhere else, an issue opened from there and closed leaves the list where it was.
		const scroller = `document.querySelector("[data-issue-list]")`;
		await js(page, `${scroller}.scrollTop = 9000`);
		const row = await js<string>(
			page,
			`[...document.querySelectorAll("[data-issue]")].find((row) => row.getBoundingClientRect().top > 400).dataset.issue`,
		);
		await page.click(`[data-issue="${row}"]`);
		await page.waitForURL(`**/issues/${row}`);
		await page.keyboard.press("Escape");
		await shows(page, `${focused} === "${row}"`);
		expect(await js(page, `${scroller}.scrollTop`)).toBe(9000);
		expect(errors).toStrictEqual([]);
	});

	it("fills again when a filter is cleared, and keeps the selected row", async () => {
		const { m, page, errors } = await openLong({ path: `?milestone=${LONG_MILESTONE.id}` });
		await page.waitForSelector("[data-filter-clear]");
		const listed = shipfr(
			["issue", "list", "--project", "LNG", "--milestone", LONG_MILESTONE.id, "--json"],
			m.home,
			m,
		);
		expect(listed.code, listed.stderr).toBe(0);
		const kept = (JSON.parse(listed.stdout) as SuccessEnvelope<IssueList>).data.issues.length;
		expect(kept).toBeLessThan(LONG.issues / 2);
		// Every row, so the last one read is the one End goes to.
		await everyRow(page, kept);
		const shown = await refsIn(page, "[data-issue-list]");
		await page.keyboard.press("End");
		const last = shown.at(-1) as string;
		await shows(page, `${focused} === "${last}"`);
		await page.click("[data-filter-clear]");
		await everyRow(page);
		expect(await js(page, `document.querySelector("[data-selected]").dataset.issue`)).toBe(last);
		expect(errors).toStrictEqual([]);
	});
});

describe.skipIf(browser === null)("a board of 800 issues", () => {
	it("holds every card, and takes keys, a drag and undo far down a column", async () => {
		const { page, errors } = await openLong({ board: true });
		await everyRow(page);
		const done = await refsIn(page, DONE_CARDS);
		expect(done).toHaveLength(DONE);
		await issueNames(page);
		const last = done.at(-1) as string;
		await page.focus(`[data-issue="${done[0]}"]`);
		await page.keyboard.press("End");
		await shows(page, `${focused} === "${last}"`);
		expect(await js(page, inView(last))).toBe(true);

		// Up in its column from the keyboard, then back with undo.
		const before = done.at(-2) as string;
		const tail = (refs: string[]): Promise<void> =>
			shows(
				page,
				`[...document.querySelectorAll('${DONE_CARDS} [data-issue]')].slice(-2).map((card) => card.dataset.issue).join() === "${refs.join()}"`,
			);
		await page.keyboard.press("Alt+ArrowUp");
		await tail([last, before]);
		await page.keyboard.press("ControlOrMeta+z");
		await tail([before, last]);

		// A card dragged over the one above it lands there.
		await shows(page, UNDO_NOTICE);
		const from = await page.locator(`[data-issue="${last}"]`).boundingBox();
		const to = await page.locator(`[data-issue="${before}"]`).boundingBox();
		if (from === null || to === null) throw new Error("no cards");
		await page.mouse.move(from.x + 100, from.y + 12);
		await page.mouse.down();
		await page.mouse.move(from.x + 100, to.y + 8, { steps: 8 });
		await page.mouse.up();
		await tail([last, before]);
		expect(errors).toStrictEqual([]);
	});
});
