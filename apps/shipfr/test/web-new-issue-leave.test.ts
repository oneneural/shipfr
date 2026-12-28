import { describe, expect, it } from "vitest";
import { add, at } from "./fields-harness.ts";
import { FORM, inField, inForm, openForm, openList, property } from "./new-issue-harness.ts";
import { accessible, asksOn } from "./unsaved-harness.ts";
import { browser, holdableFrames, js, shows } from "./web-harness.ts";

// SHIP-430.2: leaving the full create form with something in it asks first, whichever way it is left, and the form and
// its question are accessible in both themes.

const gone = `${at("[data-new-issue-dialog]")} === null`;
const asks = `${at("[data-unsaved-leave]")} !== null`;
/** The question is there and its Keep editing has the focus: Enter answers it from then on. */
const asked = `${asks} && ${inField("[data-unsaved-stay]")}`;
const title = `${at(inForm("[data-new-title]"))}?.value`;

describe.skipIf(browser === null)("leaving the full create form", () => {
	it("asks for Esc, Close and Cancel, keeps it all, and drops it only when told to", async () => {
		const { page, files } = await openList();
		const before = files();
		await openForm(page);
		await page.keyboard.type("Half done");
		for (const leave of [
			() => page.keyboard.press("Escape"),
			() => page.click(inForm('[aria-label="Close (Escape)"]')),
			() => page.click(`${FORM} >> text=Cancel`),
		]) {
			await leave();
			await shows(page, asked);
			await page.keyboard.press("Enter");
			await shows(page, `!(${asks})`);
			expect(await js(page, title)).toBe("Half done");
		}
		await page.keyboard.press("Escape");
		await shows(page, asks);
		await page.click("[data-unsaved-drop]");
		await shows(page, gone);
		// The next one starts afresh.
		await openForm(page);
		expect(await js(page, title)).toBe("");
		expect(files()).toStrictEqual(before);
	});

	it("asks when only a property was set, and not for a status", async () => {
		const { page } = await openList();
		await openForm(page);
		await page.click(inForm('[data-edit="status"]'));
		await page.click('[data-status-option="done"]');
		await shows(page, `${property("Status")} === "Done"`);
		await page.keyboard.press("Escape");
		await shows(page, gone);
		await openForm(page);
		await add(page, "Type", "type");
		await page.keyboard.type("bug");
		await page.keyboard.press("Enter");
		await shows(page, `${property("Type")} === "bug"`);
		await page.keyboard.press("Escape");
		await shows(page, asks);
	});

	it("asks for Back and for a reload, and goes with the page it was left for", async () => {
		const { page, address } = await openList();
		await page.goto(`${address}/projects/ATL/milestones`);
		await page.waitForSelector("main h1");
		await page.click('a[href="/projects/ATL"]');
		await page.waitForSelector('[data-issue="ATL-42"]');
		await openForm(page);
		await page.keyboard.type("Half done");
		expect(await asksOn(page, "location.reload()")).toBe("beforeunload");
		await js(page, "history.back()");
		await shows(page, asked);
		await page.keyboard.press("Enter");
		await shows(page, `!(${asks})`);
		expect(await js(page, title)).toBe("Half done");
		await js(page, "history.back()");
		await shows(page, asks);
		await page.click("[data-unsaved-drop]");
		await shows(page, `location.pathname === "/projects/ATL/milestones"`);
		await shows(page, gone);
	});

	it("writes nothing for an Enter before the question's first frame, with Create focused (SHIP-743)", async () => {
		const { page, address, files } = await openList();
		const before = files();
		await page.goto(`${address}/projects/ATL/milestones`);
		await page.waitForSelector("main h1");
		await page.click('a[href="/projects/ATL"]');
		await page.waitForSelector('[data-issue="ATL-42"]');
		await openForm(page);
		await page.keyboard.type("Half done");
		await holdableFrames(page);
		// Back asks the page's own question, and Esc the form's.
		for (const leave of [() => js(page, "history.back()"), () => page.keyboard.press("Escape")]) {
			await page.focus(inForm("[data-new-create]"));
			await js(page, "holdFrames()");
			await leave();
			await shows(page, asks);
			await page.keyboard.press("Enter");
			await js(page, "letFramesGo()");
			// That Enter keeps editing: the question goes, and the focus is on Create again.
			await shows(page, `!(${asks})`);
			await shows(page, inField("[data-new-create]"));
			expect(await js(page, title)).toBe("Half done");
		}
		expect(files()).toStrictEqual(before);
	});

	it.each(["light", "dark"] as const)(
		"passes axe, empty, filled, refused and asked (%s)",
		async (colorScheme) => {
			const { page } = await openList({ colorScheme });
			await page.keyboard.press("c");
			await page.waitForSelector("[data-create-title]");
			await accessible(page, "the row");
			await page.keyboard.press("Shift+Enter");
			await page.waitForSelector(FORM);
			await page.waitForSelector(inForm("[data-add-property]"));
			await accessible(page, "empty");
			await page.keyboard.press("ControlOrMeta+Enter");
			await shows(page, `${at(inForm("[data-new-problem]"))} !== null`);
			await accessible(page, "refused");
			await page.keyboard.type("Half done");
			await page.keyboard.press("Enter");
			await page.waitForSelector(inForm(".cm-editor"));
			await page.click(inForm("[data-new-criterion-add]"));
			await page.keyboard.type("It works");
			await accessible(page, "filled");
			await page.keyboard.press("Escape");
			await shows(page, asks);
			await accessible(page, "asked");
		},
	);
});
