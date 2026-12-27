import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ATL_43, at, edit, holds, open, properties, UID_41, value } from "./fields-harness.ts";
import { accessible } from "./issue-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-430.1: an issue's fields by mouse, and each editor under axe, in both themes, wide and narrow.

describe.skipIf(browser === null)("an issue's fields, by mouse (SHIP-430.1)", () => {
	it("are set by clicks, and a form keeps what is typed when the press is elsewhere", async () => {
		const { page, atlas } = await open("pane");
		const file = join(atlas, ATL_43);
		const pick = async (field: string): Promise<void> => {
			await page.click("[data-properties] [data-add-property]");
			await page.click(`[data-add-property-option="${field}"]`);
			await page.waitForSelector(`[data-picker="${field}"]:not([inert])`);
		};
		await pick("parent");
		await page.click('[data-picker="parent"] [data-option="ATL-41"]');
		await holds(file, UID_41);
		await pick("milestone");
		await page.click('[data-picker="milestone"] [data-option="m-2"]');
		await holds(file, "milestone_uid:");
		await pick("type");
		await page.click('[data-picker="type"] [data-option="chore"]');
		await holds(file, "type: chore\n");

		await pick("blocked");
		await page.selectOption('[data-picker="blocked"] select', "external");
		await page.fill('[data-picker="blocked"] [data-field="reason"] input', "The API is down");
		// Outside the form, and outside Properties: both stay, with what was typed.
		await page.mouse.click(10, 500);
		await page.mouse.click(700, 880);
		await new Promise((resolve) => setTimeout(resolve, 400));
		expect(
			await js(page, `${at('[data-picker="blocked"] [data-field="reason"] input')}?.value`),
		).toBe("The API is down");
		await page.fill('[data-picker="blocked"] [data-field="next"] input', "Wait for them");
		await page.click('[data-picker="blocked"] button[type="submit"]');
		await holds(file, "blocked: true\n");
		// With nothing typed, a press elsewhere closes a form.
		await page.click(edit("blocked"));
		await page.waitForSelector('[data-picker="blocked"]:not([inert])');
		await page.click("[data-properties]", { position: { x: 5, y: 5 } });
		await shows(page, `${at('[data-picker="blocked"]')} === null`);
		await page.click("[data-properties] [data-unblock]");
		await holds(file, "blocked: false\n");
	});

	it.each([
		["light", 1440],
		["dark", 1440],
		["light", 390],
		["dark", 390],
	] as const)("are accessible, each open in turn (%s, %i px)", async (colorScheme, width) => {
		const narrow = width < 700;
		const { page, address } = await open(narrow ? "pane" : "page", { colorScheme, width });
		await page.goto(`${address}/projects/ATL/issues/ATL-42`);
		await properties(page, narrow ? "pane" : "page");
		await shows(page, `${value("Due")} !== ""`);
		await accessible(page, "closed");
		for (const field of ["blocked", "due", "estimate", "waits"]) {
			await page.click(edit(field));
			await page.waitForSelector(`[data-picker="${field}"]:not([inert])`);
			await shows(page, `getComputedStyle(${at(`[data-picker="${field}"]`)}).opacity === "1"`);
			// What is behind the popup was checked closed; the popup covers part of it now.
			await accessible(page, field, "[data-properties]");
			expect(await js(page, "document.documentElement.scrollWidth <= innerWidth"), field).toBe(
				true,
			);
			await page.keyboard.press("Escape");
			await shows(page, `${at(`[data-picker="${field}"]`)} === null`);
		}
		for (const field of ["type", "parent", "milestone"]) {
			await page.click("[data-properties] [data-add-property]");
			await page.click(`[data-add-property-option="${field}"]`);
			await page.waitForSelector(`[data-picker="${field}"]:not([inert])`);
			await shows(page, `getComputedStyle(${at(`[data-picker="${field}"]`)}).opacity === "1"`);
			// What is behind the popup was checked closed; the popup covers part of it now.
			await accessible(page, field, "[data-properties]");
			await page.keyboard.press("Escape");
			await shows(page, `${at(`[data-picker="${field}"]`)} === null`);
		}
	});
});
