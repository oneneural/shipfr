import { describe, expect, it } from "vitest";
import { crlf } from "./description-harness.ts";
import { accessible } from "./issue-harness.ts";
import { edits, editsSent, hasFocus, openWritten, text } from "./records-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-429 AC-1, AC-5 and AC-6: a person adds and removes acceptance criteria and Definition of Done items on the issue
// page and in the pane, with real keys, against the bytes of the file.

const FIELD = (section: string): string => `[data-criteria-add="${section}"] [data-criterion-text]`;
const AC = FIELD("acceptance_criteria");
const item = (id: string): string => `document.querySelector('[data-criterion="${id}"]')`;

describe.skipIf(browser === null)("criteria written on the issue page (SHIP-429)", () => {
	it.each(["page", "pane"] as const)(
		"adds one after another with Enter, each with the next ID, on the %s",
		async (view) => {
			const { page, file, before, as } = await openWritten({ view });
			await page.click('[data-criterion-add="acceptance_criteria"]');
			await hasFocus(page, AC);
			// Typed on without a wait: each is one item, in order.
			await page.keyboard.type("The owner can revoke it");
			await page.keyboard.press("Enter");
			await page.keyboard.type("It works on a phone");
			await page.keyboard.press("Enter");
			await shows(page, `${item("AC-3")} !== null`);
			await hasFocus(page, AC);
			expect(file.read()).toBe(
				before.replace(
					"trip\r\n",
					"trip\r\n- [ ] AC-2 The owner can revoke it\r\n- [ ] AC-3 It works on a phone\r\n",
				),
			);
			expect(await js(page, `document.querySelector(${JSON.stringify(AC)}).value`)).toBe("");
			expect(edits(as).slice(0, 2)).toMatchObject([{ via: "web" }, { via: "web" }]);
			// Escape in the empty field closes it, and the way back is under the focus.
			await page.keyboard.press("Escape");
			await hasFocus(page, '[data-criterion-add="acceptance_criteria"]');
			await shows(page, `document.querySelector("[data-open-issue]") !== null`);
		},
	);

	it("removes one after asking: it stays struck through, and its ID isn't used again", async () => {
		const { page, file, before } = await openWritten();
		await page.hover('[data-criterion="AC-1"]');
		await page.click('[data-criterion="AC-1"] [data-criterion-remove]');
		await page.keyboard.press("Escape");
		await hasFocus(page, '[data-criterion="AC-1"] [data-criterion-remove]');
		expect(file.read()).toBe(before);
		await page.keyboard.press("Enter");
		await hasFocus(page, "[data-criterion-remove-send]");
		await accessible(page, "asking to remove");
		await page.keyboard.press("Enter");
		await shows(page, `${item("AC-1")}?.dataset.removed === "true"`);
		await hasFocus(page, '[data-criterion-add="acceptance_criteria"]');
		const struck = before.replace(
			"A shared link opens the trip",
			"~~A shared link opens the trip~~",
		);
		expect(file.read()).toBe(struck);
		expect(await js(page, `${item("AC-1")}.querySelector("[data-criterion-remove]")`)).toBeNull();
		await page.keyboard.press("Enter");
		await page.keyboard.type("It opens again");
		await page.keyboard.press("Enter");
		await shows(page, `${item("AC-2")} !== null`);
		expect(file.read()).toBe(
			struck.replace("trip~~\r\n", "trip~~\r\n- [ ] AC-2 It opens again\r\n"),
		);
	});

	it("adds the first of each section to an issue that has none", async () => {
		const { page, file } = await openWritten({}, crlf("Why.\n\n## Notes\n\nA note.\n"));
		expect(await js(page, `document.querySelector("[data-criteria]")`)).toBeNull();
		await page.click('[data-criterion-add="acceptance_criteria"]');
		await hasFocus(page, AC);
		await page.keyboard.type("It opens");
		await page.keyboard.press("Enter");
		await shows(page, `${item("AC-1")} !== null`);
		await hasFocus(page, AC);
		await page.click('[data-criterion-add="definition_of_done"]');
		await page.keyboard.type("The docs say so");
		await page.keyboard.press("Enter");
		await shows(page, `${item("DOD-1")} !== null`);
		await accessible(page, "two fields open");
		const now = file.read();
		expect(now).toContain("## Acceptance criteria\r\n\r\n- [ ] AC-1 It opens\r\n");
		expect(now).toContain("## Definition of Done\r\n\r\n- [ ] DOD-1 The docs say so");
		expect(now).toContain("Why.\r\n\r\n## Notes\r\n\r\nA note.\r\n");
		expect(now.replaceAll("\r\n", "")).not.toContain("\n");
	});

	it("adds one for a lost answer and for two quick presses", async () => {
		const { page, file } = await openWritten();
		const keys = await editsSent(page, (n) => n === 1);
		await page.click('[data-criterion-add="acceptance_criteria"]');
		await hasFocus(page, AC);
		await page.keyboard.type("Only once");
		await page.keyboard.press("Enter");
		await page.keyboard.press("Enter");
		await shows(page, `${item("AC-2")} !== null`);
		expect(keys).toHaveLength(2);
		expect(new Set(keys).size).toBe(1);
		await page.unroute("**/v1/editIssue");

		// No answer at all, though it was written: it stays on the page until it is known, and is there once.
		await editsSent(page, () => true);
		await page.keyboard.type("Lost twice");
		await page.keyboard.press("Enter");
		await page.waitForSelector("[data-criterion-problem]");
		expect(await text(page, "[data-criterion-problem]")).toContain("may have been added");
		await accessible(page, "an item that may have been added");
		await page.unroute("**/v1/editIssue");
		await page.click("[data-criterion-again]");
		await shows(page, `document.querySelector("[data-criterion-waiting]") === null`);
		await shows(page, `${item("AC-3")} !== null`);
		expect(file.read().match(/Only once|Lost twice/g)).toEqual(["Only once", "Lost twice"]);
	});

	it("discards the one that may have been added, and adds those behind it", async () => {
		const { page, file } = await openWritten();
		await page.click('[data-criterion-add="acceptance_criteria"]');
		await hasFocus(page, AC);
		await editsSent(page, () => true);
		for (const each of ["Given up", "Behind it"]) {
			await page.keyboard.type(each);
			await page.keyboard.press("Enter");
		}
		await page.keyboard.type("Half a li");
		await page.waitForSelector("[data-criterion-drop]");
		await page.unroute("**/v1/editIssue");
		await page.click("[data-criterion-drop]");
		await shows(page, `document.querySelector("[data-criterion-waiting]") === null`);
		await shows(page, `document.querySelector("[data-criterion-problem]") === null`);
		await shows(page, `${item("AC-3")}?.textContent.includes("Behind it")`);
		expect(await js(page, `document.querySelector(${JSON.stringify(AC)}).value`)).toBe("Half a li");
		expect(file.read().match(/Given up|Behind it|Half a li/g)).toEqual(["Given up", "Behind it"]);
	});

	it("says why one is refused at the field, and keeps its words", async () => {
		const { page, file, before } = await openWritten();
		await page.click('[data-criterion-add="acceptance_criteria"]');
		await hasFocus(page, AC);
		await page.keyboard.type("~~struck~~");
		await page.keyboard.press("Enter");
		await page.waitForSelector("[data-criterion-problem]");
		expect(await text(page, "[data-criterion-problem]")).toContain("would read as a removed item");
		expect(await text(page, "[data-criterion-problem]")).toContain("Write the item without them");
		expect(await js(page, `document.querySelector(${JSON.stringify(AC)}).value`)).toBe(
			"~~struck~~",
		);
		expect(file.read()).toBe(before);
	});

	it("is open on an issue somebody else holds, and offers nothing in an archived project", async () => {
		const { page, as, address } = await openWritten();
		as("agent-1", ["issue", "claim", "ATL-42"]);
		await page.click('[data-criterion-add="acceptance_criteria"]');
		await hasFocus(page, AC);
		await page.keyboard.type("Theirs to tick");
		await page.keyboard.press("Enter");
		await shows(page, `${item("AC-2")} !== null`);
		as("agent-1", ["issue", "release", "ATL-42"]);
		as("dana", ["project", "archive", "ATL"]);
		await page.goto(`${address}/projects/ATL/issues/ATL-42`);
		await page.waitForSelector('[data-criterion="AC-2"]');
		await page.waitForSelector("[data-records]");
		expect(
			await js(
				page,
				`document.querySelectorAll("[data-criterion-add], [data-criterion-remove], [data-record-start], [data-note-add], [data-record-edit], [data-note-field]").length`,
			),
		).toBe(0);
	});
});
