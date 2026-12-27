import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { at } from "./fields-harness.ts";
import { FORM, inField, inForm, openForm, openList, property } from "./new-issue-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-430.2: where the full create form opens from, what goes along, and where the new issue is seen, in a real browser
// (web-harness.ts) with real keys.

const TITLE = `${at(inForm("[data-new-title]"))}?.value`;
const gone = `${at("[data-new-issue-dialog]")} === null`;
const selected = (id: string): string =>
	`${at(`[data-issue="${id}"]`)}?.dataset.selected === "" && document.activeElement?.dataset.issue === "${id}"`;

describe.skipIf(browser === null)("opening the full create form", () => {
	it("goes on from the quick-create row with its title and status, by Shift+Enter or All fields", async () => {
		const { page, written, files } = await openList();
		const before = files();
		await page.click('[data-create-in="in_progress"]');
		await page.waitForSelector("[data-create-title]");
		await page.keyboard.type("Leave a shared trip");
		await page.keyboard.press("Shift+Enter");
		await page.waitForSelector(FORM);
		await shows(page, `${TITLE} === "Leave a shared trip"`);
		await shows(page, `${property("Status")} === "In Progress"`);
		await shows(page, `${at("[data-quick-create]")} === null`);
		// Focus is after the title, so typing goes on; nothing is written yet.
		await page.keyboard.type(" for good");
		expect(files()).toStrictEqual(before);
		await page.keyboard.press("ControlOrMeta+Enter");
		const file = await written("ATL-44");
		expect(file).toContain('title: "Leave a shared trip for good"\n');
		expect(file).toContain("status: in_progress\n");
		await shows(page, gone);
		await shows(page, selected("ATL-44"));

		await page.keyboard.press("c");
		await page.waitForSelector("[data-create-title]");
		await page.click("[data-create-all-fields]");
		await page.waitForSelector(FORM);
		await shows(page, `${property("Status")} === "To Do"`);
		await shows(page, inField("[data-new-title]"));
	});

	it("opens with Shift+C, says so in the shortcuts, and gives focus back when nothing was typed", async () => {
		const { page } = await openList();
		await page.focus('[data-issue="ATL-43"]');
		await openForm(page);
		await page.keyboard.press("Escape");
		await shows(page, gone);
		await shows(page, `document.activeElement?.dataset.issue === "ATL-43"`);
		await page.keyboard.press("?");
		await shows(page, `document.body.innerText.includes("New issue with all fields")`);
	});

	it("opens from the palette on another screen, and the list then selects the new issue", async () => {
		const { page, address, written } = await openList();
		await page.goto(`${address}/projects/ATL/milestones`);
		await page.waitForSelector("main h1");
		await page.keyboard.press("ControlOrMeta+k");
		await page.waitForSelector('[role="combobox"]');
		await page.keyboard.type("all fields");
		await shows(page, `${at('[data-palette-item="command:create.issue-full"]')} !== null`);
		await page.keyboard.press("Enter");
		await page.waitForSelector(FORM);
		await shows(page, inField("[data-new-title]"));
		await page.keyboard.type("From elsewhere");
		await page.keyboard.press("ControlOrMeta+Enter");
		await written("ATL-44");
		await shows(page, `location.pathname === "/projects/ATL"`);
		await shows(page, selected("ATL-44"));
	});

	it("leaves C, the title and Enter as they are", async () => {
		const { page, written } = await openList();
		await page.keyboard.press("c");
		await page.waitForSelector("[data-create-title]");
		await page.keyboard.type("Quick");
		await page.keyboard.press("Enter");
		await written("ATL-44");
		await shows(page, selected("ATL-44"));
		expect(await js<boolean>(page, gone)).toBe(true);
	});

	it("says what the project's Definition of Done adds, and core adds it", async () => {
		const { page, written } = await openList({}, ({ atlas, as }) => {
			mkdirSync(join(atlas, ".shipfr", "workflows"), { recursive: true });
			writeFileSync(join(atlas, ".shipfr", "workflows", "delivery.md"), WORKFLOW);
			as("dana", ["workflow", "use", "delivery.md"]);
		});
		await openForm(page);
		await shows(
			page,
			`${at(inForm("[data-new-definition] li"))}?.textContent === "The docs are updated"`,
		);
		await page.keyboard.type("Done right");
		await page.keyboard.press("ControlOrMeta+Enter");
		expect(await written("ATL-44")).toContain(
			"## Definition of Done\n\n- [ ] DOD-1 The docs are updated\n",
		);
	});
});

const WORKFLOW = `---
schema_version: 1
name: "Delivery"
states:
  - slug: todo
    label: "To Do"
    category: unstarted
    next: any
  - slug: in_progress
    label: "In Progress"
    category: started
    next: any
  - slug: review
    label: "Review"
    category: review
    next: any
  - slug: done
    label: "Done"
    category: done
    next: any
definition_of_done:
  - "The docs are updated"
---
`;
