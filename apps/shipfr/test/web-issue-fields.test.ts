import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	ATL_43,
	add,
	at,
	change,
	edit,
	focused,
	holds,
	open,
	UID_41,
	value,
} from "./fields-harness.ts";
import { tabTo } from "./issue-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-430.1: the type, parent, milestone, due date and estimate, set, changed and cleared from the page and the pane, in a
// real browser (web-harness.ts) with real keys, against the issue's file on disk.

describe.skipIf(browser === null)("an issue's fields, by keyboard alone (SHIP-430.1)", () => {
	it.each(["page", "pane"] as const)(
		"sets, changes and clears the type, the parent and the milestone (%s)",
		async (view) => {
			const { page, atlas } = await open(view);
			const file = join(atlas, ATL_43);

			await add(page, "Type", "type");
			await page.keyboard.type("Spike");
			await page.keyboard.press("Enter");
			await holds(file, "type: spike\n");
			await shows(page, `${value("Type")} === "spike"`);
			// Focus is on the line it was set from, and Tab goes on from there.
			await shows(page, focused(edit("type")));
			await change(page, "type");
			await page.keyboard.type("bug");
			await page.keyboard.press("Enter");
			await holds(file, "type: bug\n");
			await change(page, "type");
			await page.keyboard.press("Tab");
			await shows(page, `document.activeElement?.dataset.option === ""`);
			await page.keyboard.press("Enter");
			await holds(file, "type: null\n");
			await shows(page, `${at('[data-properties] [data-property="Type"]')} === null`);
			// The line went, and focus is where it can be added again.
			await shows(page, focused("[data-add-property]"));

			await add(page, "Par", "parent");
			await page.keyboard.type("trip page");
			await shows(
				page,
				`${at('[data-picker="parent"] [aria-selected="true"]')}?.dataset.option === "ATL-41"`,
			);
			await page.keyboard.press("Enter");
			await holds(file, `parent_uid: "${UID_41}"\n`);
			await shows(page, `${value("Parent")}.includes("Plan the trip page")`);
			await shows(page, focused(edit("parent")));
			await change(page, "parent");
			await page.keyboard.type("ATL-42");
			await page.keyboard.press("Enter");
			await holds(file, '000000000042"\n');
			await shows(page, `${value("Parent")}.includes("ATL-42")`);
			await change(page, "parent");
			// Nothing typed: the first is No parent, one arrow away.
			await page.keyboard.press("ArrowDown");
			await page.keyboard.press("Enter");
			await holds(file, "parent_uid: null\n");
			await shows(page, focused("[data-add-property]"));

			await add(page, "Mile", "milestone");
			expect(
				await js<string[]>(
					page,
					`[...document.querySelectorAll('[data-picker="milestone"] [role="option"]')].map((o) => o.dataset.option)`,
				),
			).toStrictEqual(["m-2", "m-1"]);
			await page.keyboard.press("ArrowDown");
			await page.keyboard.press("Enter");
			const set = await holds(file, /milestone_uid: \S+\n/);
			await shows(page, `${value("Milestone")}.startsWith("Public beta")`);
			await change(page, "milestone");
			await page.keyboard.type("alpha");
			await page.keyboard.press("Enter");
			await shows(page, `${value("Milestone")}.includes("Alpha")`);
			await holds(file, set.match(/milestone_uid: \S+\n/)?.[0] ?? "", true);
			await change(page, "milestone");
			await page.keyboard.press("ArrowDown");
			await page.keyboard.press("Enter");
			await holds(file, "milestone_uid: null\n");
			await shows(page, `${at('[data-properties] [data-property="Milestone"]')} === null`);
		},
	);

	it.each(["page", "pane"] as const)(
		"sets, changes and clears the due date and the estimate (%s)",
		async (view) => {
			const { page, atlas } = await open(view);
			const file = join(atlas, ATL_43);

			await add(page, "Due", "due");
			// The 12th of the 12th, which every language types alike, written as the format has it.
			await page.keyboard.type("12122026");
			await page.keyboard.press("Enter");
			await holds(file, 'due: "2026-12-12"\n');
			await shows(page, `${value("Due")} === "2026-12-12"`);
			await shows(page, focused(edit("due")));
			await change(page, "due");
			await page.keyboard.type("01");
			await page.keyboard.press("Enter");
			// The first part is the day or the month, by the browser's language.
			const set = await holds(file, /due: "2026-(01-12|12-01)"\n/);
			// Part of a date is said to be one, and not sent.
			await change(page, "due");
			await page.keyboard.press("Backspace");
			await page.keyboard.press("Enter");
			await shows(page, `${at('[data-picker="due"] [data-field-problem]')} !== null`);
			await page.keyboard.press("Escape");
			await shows(page, `${at('[data-picker="due"]')} === null`);
			expect(readFileSync(file, "utf8")).toBe(set);
			await change(page, "due");
			await tabTo(page, '[data-picker="due"] [data-clear]');
			await page.keyboard.press("Enter");
			await holds(file, "due: null\n");
			await shows(page, focused("[data-add-property]"));

			await add(page, "Est", "estimate");
			await page.keyboard.type("0");
			await page.keyboard.press("Enter");
			await shows(page, `${at('[data-picker="estimate"] [data-field-problem]')} !== null`);
			await page.keyboard.press("Backspace");
			await page.keyboard.type("2.5");
			await page.keyboard.press("Tab");
			await page.keyboard.type("d");
			await page.keyboard.press("Tab");
			await page.keyboard.press("Enter");
			await holds(file, /estimate:[^#]*2\.5[^#]*days/);
			await shows(page, `${value("Estimate")} === "2.5 days"`);
			await change(page, "estimate");
			await page.keyboard.press("Control+a");
			await page.keyboard.type("4");
			await page.keyboard.press("Enter");
			await shows(page, `${value("Estimate")} === "4 days"`);
			await holds(file, /estimate:[^#]*4[^#]*days/);
			await change(page, "estimate");
			await tabTo(page, '[data-picker="estimate"] [data-clear]');
			await page.keyboard.press("Enter");
			await holds(file, "estimate: null\n");
			await shows(page, `${at('[data-properties] [data-property="Estimate"]')} === null`);
		},
	);
});
