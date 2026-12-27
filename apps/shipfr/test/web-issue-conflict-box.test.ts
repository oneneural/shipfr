import type { Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { addByMouse as add, at, open, type View } from "./fields-harness.ts";
import { accessible } from "./issue-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-735: a field's conflict box is whole wherever the issue is shown: its words, Keep mine and Take theirs.

const LONG = `Waiting for ${"the mail vendor to answer about the limits, and ".repeat(6)}https://example.com/${"status".repeat(20)}`;
const WIDTHS = [1280, 1024, 390] as const;

/** What of the conflict box is cut off: past the box, its scroller or the window, or too wide for its own place. */
const CUT = `(() => {
	const box = document.querySelector("[data-conflict]");
	if (box === null) return ["no box"];
	const cut = [];
	const inside = (part, name, left, right) => {
		const at = part.getBoundingClientRect();
		if (at.width === 0) cut.push(name + " isn't shown");
		if (at.left < left - 0.5 || at.right > right + 0.5) {
			cut.push(name + ": " + at.left + " to " + at.right + ", outside " + left + " to " + right);
		}
		if (part.scrollWidth > part.clientWidth + 1 && part.clientWidth > 0) cut.push(name + " is wider than its place");
	};
	let left = 0;
	let right = innerWidth;
	for (let up = box.parentElement; up !== null; up = up.parentElement) {
		if (getComputedStyle(up).overflowX === "visible") continue;
		const at = up.getBoundingClientRect();
		left = Math.max(left, at.left);
		right = Math.min(right, at.right);
	}
	inside(box, "the box", left, right);
	const own = box.getBoundingClientRect();
	for (const part of box.querySelectorAll("span, dt, dd, button")) {
		inside(part, part.textContent.slice(0, 20), own.left, own.right);
	}
	return cut;
})()`;

/** Fails unless the whole box shows, once the page has taken its new width. */
async function isWhole(page: Page, where: string): Promise<void> {
	await shows(page, `${CUT}.length === 0`).catch(async () =>
		expect(await js<string[]>(page, CUT), where).toStrictEqual([]),
	);
}

/** Every place the box shows in at each width: the page's rail, under the chips, and in Properties. */
async function whole(page: Page, field: string): Promise<void> {
	for (const width of WIDTHS) {
		await page.setViewportSize({ width, height: 900 });
		await shows(page, `innerWidth === ${width} && ${at(`[data-conflict="${field}"]`)} !== null`);
		await isWhole(page, `${field} at ${width} px`);
		if (field === "title" || (await page.locator("[data-properties-open]:visible").count()) === 0) {
			continue;
		}
		await page.click("[data-properties-open]");
		await page.waitForSelector(`[data-properties] [data-conflict="${field}"]`);
		await shows(page, `!document.getAnimations().some((each) => each instanceof CSSTransition)`);
		await isWhole(page, `${field} in Properties at ${width} px`);
		await page.keyboard.press("Escape");
		await shows(page, `${at("[data-properties]")} === null`);
	}
	await page.setViewportSize({ width: 1440, height: 900 });
}

describe.skipIf(browser === null)("a field's conflict box (SHIP-735)", () => {
	it.each([
		["page", "light"],
		["pane", "dark"],
	] as const)(
		"is whole at 1280, 1024 and 390 px, in the %s, %s",
		async (view: View, colorScheme) => {
			const { page, as } = await open(view, { colorScheme });
			const agent = (...args: string[]): void => {
				as("agent-1", ["issue", ...args]);
			};
			const showProperties = async (): Promise<void> => {
				if (view === "page" || (await page.locator("[data-properties]").count()) > 0) return;
				await page.click("[data-properties-open]");
				await page.waitForSelector("[data-properties] [data-add-property]");
			};

			await add(page, "due");
			agent("edit", "ATL-43", "--due", "2027-03-01");
			await page.fill('[data-picker="due"] input', "2026-12-31");
			await page.keyboard.press("Enter");
			await page.waitForSelector('[data-conflict="due"]');
			if (view === "pane") await page.keyboard.press("Escape");
			await whole(page, "due");
			await accessible(page, `due, ${view}, ${colorScheme}`);
			await showProperties();
			await page.click("[data-take-theirs]");

			await add(page, "blocked");
			await page.selectOption('[data-picker="blocked"] select', "external");
			await page.fill('[data-picker="blocked"] [data-field="reason"] input', LONG);
			await page.fill('[data-picker="blocked"] [data-field="next"] input', LONG);
			agent("block", "ATL-43", "--type", "decision", "--reason", LONG, "--next", "Ask legal");
			await page.keyboard.press("Enter");
			await page.waitForSelector('[data-conflict="blocked"]');
			if (view === "pane") await page.keyboard.press("Escape");
			await whole(page, "blocked");
			await page.click("[data-take-theirs]");

			await page.click("[data-edit-title-text]");
			agent("edit", "ATL-43", "--title", "Trip dates in the header, by agent-1");
			await page.fill("[data-edit-title]", `Dates ${"x".repeat(120)}`);
			await page.keyboard.press("Enter");
			await page.waitForSelector('[data-conflict="title"]');
			await whole(page, "title");
		},
	);
});
