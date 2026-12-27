import { describe, expect, it } from "vitest";
import { crlf } from "./description-harness.ts";
import { accessible, openRecord, tabTo } from "./issue-harness.ts";
import {
	edit,
	editorOf,
	edits,
	hasFocus,
	openWritten,
	readingOf,
	refusedOf,
	save,
	stateOf,
	textOf,
} from "./records-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-429 AC-2 and AC-5: a person writes an issue's plan, notes and summary where each stands opened, with real keys,
// against the bytes of the file.

describe.skipIf(browser === null)("records written on the issue page (SHIP-429)", () => {
	it.each(["page", "pane"] as const)(
		"edits the plan and the notes in place, writing only the lines that change, on the %s",
		async (view) => {
			const { page, file, before, as } = await openWritten({ view });
			await openRecord(page, "plan");
			// The keyboard's way: on from the record's line to Edit.
			await page.focus('[data-record-toggle="plan"]');
			await tabTo(page, '[data-record-edit="plan"]');
			await page.keyboard.press("Enter");
			await hasFocus(page, editorOf("plan"));
			expect(await js(page, textOf("plan"))).toBe("1. First.");
			await accessible(page, "the plan's editor");
			await page.keyboard.press("ControlOrMeta+End");
			await page.keyboard.type(" Then more.");
			await page.keyboard.press("ControlOrMeta+s");
			await shows(page, `${stateOf("plan")} === "saved"`);
			const once = before.replace("1. First.", "1. First. Then more.");
			expect(file.read()).toBe(once);
			expect(edits(as)[0]).toMatchObject({ via: "web" });
			// Nothing unsaved: Escape goes back to reading, on the record's line.
			await page.keyboard.press("Escape");
			await shows(page, readingOf("plan"));
			await hasFocus(page, '[data-record-toggle="plan"]');

			await edit(page, "notes");
			await page.keyboard.type("Not ");
			await page.click('[data-record="notes"] [data-record-save]');
			await shows(page, readingOf("notes"));
			expect(file.read()).toBe(once.replace("A note.", "Not A note."));
		},
	);

	it("writes a plan and a summary an issue doesn't have", async () => {
		const { page, file } = await openWritten({}, crlf("Why.\n"));
		await page.click('[data-record-start="plan"]');
		await hasFocus(page, editorOf("plan"));
		await page.keyboard.type("Do it.");
		await page.click("[data-record-save]");
		await shows(page, readingOf("plan"));
		await shows(page, `document.querySelector('[data-record="plan"] [data-plan-review]') !== null`);
		// What is still missing starts from one line, the Git link with it.
		const tops = `[...document.querySelectorAll("[data-record-start], [data-git-link-add]")].map((each) => each.getBoundingClientRect().top)`;
		const [top, ...others] = (await js(page, tops)) as number[];
		expect(others).toEqual([top, top]);
		await page.click('[data-record-start="summary"]');
		await hasFocus(page, editorOf("summary"));
		await page.keyboard.type("Done.");
		await page.click("[data-record-save]");
		await shows(page, readingOf("summary"));
		expect(file.read().endsWith(crlf("Why.\n\n## Plan\n\nDo it.\n\n## Summary\n\nDone.\n"))).toBe(
			true,
		);
	});

	it("says each refusal at the text, with a way on and everything typed kept", async () => {
		const { page, file, before } = await openWritten();
		await edit(page, "plan");
		const refused = async (typed: string, words: readonly string[]): Promise<void> => {
			await page.keyboard.press("ControlOrMeta+a");
			await page.keyboard.press("Delete");
			// Chrome drops one of the line breaks an inserted text starts with.
			const rest = typed.trimStart();
			for (let i = rest.length; i < typed.length; i += 1) await page.keyboard.press("Enter");
			await page.keyboard.insertText(rest);
			await save(page, "plan");
			for (const each of words)
				await shows(page, `${refusedOf("plan")}?.includes(${JSON.stringify(each)})`);
			expect(await js(page, textOf("plan"))).toBe(typed);
			expect(file.read()).toBe(before);
		};
		await refused("", ["The plan is empty", "press Cancel to leave the file as it is"]);
		await accessible(page, "an emptied plan refused");
		await refused("\n\nOne\n\n## Notes\n\nTwo", ["Line 5 of the text", "Use ### or lower"]);
		await refused("One\n\n```\ncode", ["line 3 of the text is never closed", "Close the fence"]);
		// Leaving asks, and only Discard drops it.
		await page.click("[data-record-cancel]");
		await page.waitForSelector('[role="alertdialog"]');
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector('[role="alertdialog"]') === null`);
		expect(await js(page, textOf("plan"))).toContain("```");
	});

	it("E edits the description whatever record is open, and J asks before unsaved text is left", async () => {
		const { page } = await openWritten();
		await edit(page, "plan");
		await page.keyboard.type("Mine. ");
		await page.focus('[data-record-toggle="plan"]');
		await page.keyboard.press("e");
		await hasFocus(page, "[data-description-editor]");
		expect(await js(page, textOf("plan"))).toBe("1. Mine. First.");
		await page.focus('[data-record-toggle="plan"]');
		await page.keyboard.press("j");
		await page.waitForSelector('[role="alertdialog"]');
	});
});
