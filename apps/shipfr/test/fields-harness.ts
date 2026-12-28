import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { type FullIssue, openAtlas, tabTo } from "./issue-harness.ts";
import { js, shows } from "./web-harness.ts";

// What the tests of an issue's fields share (SHIP-430.1): the ways a person gets to a field, on the page and in the
// pane, and the issue's file on disk.

export const at = (selector: string): string =>
	`document.querySelector(${JSON.stringify(selector)})`;
export const value = (label: string): string =>
	`(${at(`[data-properties] [data-property="${label}"] dd`)}?.innerText ?? "").trim()`;
export const focused = (selector: string): string =>
	`document.activeElement?.matches(${JSON.stringify(selector)}) === true`;
export const edit = (field: string): string => `[data-properties] [data-edit="${field}"]`;

export const ATL_43 = join(".shipfr", "issues", "ATL-43-show-trip-dates-in-the-header.md");
export const UID_41 = "019b3fa1-2ce8-7000-8000-000000000041";

/** Waits until the file has `text` (or, with `not`, no longer has it), and answers the file. */
export async function holds(path: string, text: string | RegExp, not = false): Promise<string> {
	const deadline = Date.now() + 10_000;
	for (;;) {
		const now = readFileSync(path, "utf8");
		const has = typeof text === "string" ? now.includes(text) : text.test(now);
		if (has !== not) return now;
		if (Date.now() > deadline)
			throw new Error(`${not ? "still has" : "never has"} ${text}:\n${now}`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

export type View = "page" | "pane";

/** ATL-43, which has none of these fields, open with its properties in view. */
export async function open(
	view: View,
	look: Parameters<typeof openAtlas>[0] = {},
): Promise<FullIssue> {
	const atlas = await openAtlas({ full: false, view, ...look });
	atlas.as("dana", ["milestone", "create", "--title", "Alpha"]);
	atlas.as("dana", ["milestone", "edit", "m-1", "--status", "done"]);
	atlas.as("dana", ["milestone", "create", "--title", "Public beta"]);
	await atlas.page.goto(`${atlas.address}/projects/ATL/issues/ATL-43`);
	await properties(atlas.page, view);
	return atlas;
}

export async function properties(page: Page, view: View): Promise<void> {
	if (view === "pane") {
		await shows(page, `${at("[data-properties-open]")}?.disabled === false`);
		await page.focus("[data-properties-open]");
		await page.keyboard.press("Enter");
	}
	await page.waitForSelector("[data-properties] [data-add-property]");
}

/** Where the focus is, which menus and pickers are open, and which lines the properties have (SHIP-736). */
const STATE = `(() => {
	const names = ["data-edit", "data-add-property", "data-add-property-option", "data-picker", "data-property", "data-properties-open", "data-option"];
	const name = (element) => {
		if (element === null) return "nothing";
		const data = names.filter((each) => element.hasAttribute(each)).map((each) => "[" + each + '="' + element.getAttribute(each) + '"]');
		return element.tagName.toLowerCase() + data.join("") + (element.isConnected ? "" : " (gone)");
	};
	const all = (selector) => [...document.querySelectorAll(selector)];
	const within = document.activeElement?.closest("[data-picker], [role=menu], [data-property]") ?? null;
	return [
		"focus: " + name(document.activeElement) + (within === null || within === document.activeElement ? "" : " in " + (within.role === "menu" ? "a menu" : name(within))),
		"menus: " + (all("[role=menu]").map((menu) => (menu.hasAttribute("data-open") ? "open" : "closing") + ", marked " + (name(menu.querySelector("[data-highlighted]")))).join("; ") || "none"),
		"pickers: " + (all("[data-picker]").map((picker) => picker.dataset.picker + (picker.inert ? " (closing)" : "")).join(", ") || "none"),
		"lines: " + (all("[data-properties] [data-property]").map((line) => line.dataset.property).join(", ") || "none"),
	].join("\\n");
})()`;

const state = (page: Page): Promise<string> => js<string>(page, STATE);

/** Waits for `arrival`; when it doesn't come, the failure says what the page showed instead. */
async function arrives(page: Page, what: string, arrival: Promise<unknown>): Promise<void> {
	try {
		await arrival;
	} catch (error) {
		throw new Error(`${what}\n${await state(page)}`, { cause: error });
	}
}

/** Waits until a picker can be used. */
const opens = (page: Page, field: string): Promise<void> =>
	arrives(
		page,
		`The ${field} picker didn't open.`,
		page.waitForSelector(`[data-picker="${field}"]:not([inert])`),
	);

/** Adds an empty property as a person at the keyboard does: Add property, the first letters of its name, Enter. */
export async function add(page: Page, name: string, field: string): Promise<void> {
	await tabTo(page, "[data-add-property]");
	await page.keyboard.press("Enter");
	await page.waitForSelector(`[data-add-property-option="${field}"]`);
	await page.keyboard.type(name);
	await arrives(
		page,
		`"${name}" didn't mark ${field} under Add property.`,
		shows(
			page,
			`${at(`[data-add-property-option="${field}"]`)}?.hasAttribute("data-highlighted") === true`,
		),
	);
	await page.keyboard.press("Enter");
	await opens(page, field);
}

/** Opens a set property's editor from the keyboard. */
export async function change(page: Page, field: string): Promise<void> {
	await tabTo(page, edit(field), "Shift+Tab");
	await page.keyboard.press("Enter");
	await opens(page, field);
}

/** Opens an empty property's editor from Add property. */
export async function addByMouse(page: Page, field: string): Promise<void> {
	await page.click("[data-properties] [data-add-property]");
	await page.click(`[data-add-property-option="${field}"]`);
	await opens(page, field);
}
