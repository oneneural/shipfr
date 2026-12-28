import { describe, expect, it } from "vitest";
import { crlf } from "./description-harness.ts";
import { accessible } from "./issue-harness.ts";
import { edits, editsSent, hasFocus, openWritten, record, text } from "./records-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-429: a person adds a note to an issue's log, on its page and in the pane: a dated entry with their name, after
// whatever agents wrote meanwhile, once.

const EDITOR = "[data-note-editor]";
const SENT = `document.querySelector("[data-note-state]")?.textContent === "Note added"`;
const entry = (words: string): RegExp =>
	new RegExp(`\\r\\n\\d{4}-\\d{2}-\\d{2} [^:\\r\\n]+: ${words}`);

describe.skipIf(browser === null)("a note added on the issue page (SHIP-429)", () => {
	it.each(["page", "pane"] as const)(
		"goes in as a dated entry after the last one, from the record's line on the %s",
		async (view) => {
			const { page, file, before, as } = await openWritten({ view });
			await page.click("[data-note-add]");
			await hasFocus(page, EDITOR);
			await page.keyboard.type("Checked on a **phone**.");
			await page.keyboard.press("ControlOrMeta+Enter");
			await shows(page, SENT);
			await shows(
				page,
				`document.querySelector('${record("notes")} strong')?.textContent === "phone"`,
			);
			const now = file.read();
			const added = entry("Checked on a \\*\\*phone\\*\\*\\.").exec(now)?.[0] ?? "none";
			expect(now).toBe(before.replace("A note.\r\n", `A note.\r\n${added}\r\n`));
			expect(edits(as)[0]?.via).toBe("web");
			await hasFocus(page, EDITOR);
			await accessible(page, "a note added");
		},
	);

	it("starts the notes of an issue that has none, and Escape in the empty field takes it back", async () => {
		const { page, file } = await openWritten({}, crlf("Why.\n"));
		await page.click('[data-record-start="notes"]');
		await hasFocus(page, EDITOR);
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector('[data-record-start="notes"]') !== null`);
		await page.click('[data-record-start="notes"]');
		await hasFocus(page, EDITOR);
		await page.keyboard.type("First.");
		await page.keyboard.press("ControlOrMeta+Enter");
		await shows(page, SENT);
		expect(file.read()).toMatch(
			/Why\.\r\n\r\n## Notes\r\n\r\n\d{4}-\d{2}-\d{2} [^:]+: First\.\r\n$/,
		);
	});

	it("is there once after a lost answer and two quick presses, and beside an agent's", async () => {
		const { page, file, agent } = await openWritten();
		await page.click("[data-note-add]");
		await hasFocus(page, EDITOR);
		await page.keyboard.type("Mine.");
		agent("Theirs.\n");
		const keys = await editsSent(page, (n) => n === 1);
		await page.keyboard.press("ControlOrMeta+Enter");
		await page.keyboard.press("ControlOrMeta+Enter");
		await shows(page, SENT);
		await page.keyboard.press("ControlOrMeta+Enter");
		expect(keys).toHaveLength(2);
		expect(new Set(keys).size).toBe(1);
		expect(file.read().match(/Mine\.|Theirs\./g)).toEqual(["Theirs.", "Mine."]);
	});

	it("says what is refused with the way out, and keeps the words wherever the person goes", async () => {
		const { page, file, before } = await openWritten();
		await page.click("[data-note-add]");
		await hasFocus(page, EDITOR);
		await page.keyboard.insertText("Words\n\n## A heading");
		await page.keyboard.press("ControlOrMeta+Enter");
		await page.waitForSelector("[data-note-problem]");
		const told = await text(page, "[data-note-problem]");
		expect(told).toContain("Line 3 of the text is a level-1 or level-2 heading");
		expect(told).toContain("Use ### or lower");
		expect(file.read()).toBe(before);
		// Going elsewhere asks nothing, since the note stays: it is there on the way back.
		await page.keyboard.press("Escape");
		await page.keyboard.press("g");
		await page.keyboard.press("o");
		await page.waitForSelector("[data-note-field]", { state: "detached" });
		expect(await js(page, `document.querySelector("[data-unsaved-leave]")`)).toBeNull();
		await page.goBack();
		await page.waitForSelector("[data-note-field]", { state: "visible" });
		await shows(
			page,
			`document.querySelector("[data-note-field]")?.textContent.includes("A heading") || document.querySelector("[data-note-text]")?.value.includes("A heading")`,
		);
	});
});
