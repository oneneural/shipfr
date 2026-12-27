import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { witness } from "../../../test/file-events.ts";
import { editorText } from "./editor-harness.ts";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows, showsFileChange } from "./web-harness.ts";

// SHIP-305.5 AC-2 and AC-5: the document being edited changes on disk. A change the watcher sees never replaces the
// text the person hasn't saved: the editor says the file changed and offers theirs. A save over a changed file is
// refused and shows theirs beside the person's text, to keep one or the other; a file removed meanwhile keeps the text.
// Each change is made outside ShipFR and reaches the page through a file event, so this file runs in the
// shipfr-watch project (vitest.config.ts), with the live budget of web-harness `showsFileChange`.

const saveState = `document.querySelector("[data-doc-save-state]")?.dataset.docSaveState`;

async function edit(page: Page, url: string, typed: string): Promise<void> {
	await page.goto(url);
	await page.waitForSelector("[data-doc-body] h1");
	await page.click("[data-doc-edit]");
	await page.waitForSelector("[data-doc-editor]");
	await shows(page, `document.activeElement?.matches("[data-doc-editor]")`);
	await page.keyboard.press("ControlOrMeta+End");
	await page.keyboard.type(typed);
	await page.keyboard.press("Enter");
	await shows(page, `document.querySelector("[data-doc-unsaved]") !== null`);
}

describe.skipIf(browser === null)(
	"a document edited in the browser changes on disk (SHIP-305.5)",
	() => {
		it("never replaces unsaved text, refuses a stale save showing theirs, keeps mine or takes theirs, and keeps the text of a removed file, in light and dark", async () => {
			const m = machine();
			const atlas = m.project("atlas");
			const docs = join(atlas, "docs");
			mkdirSync(docs, { recursive: true });
			const file = join(docs, "guide.md");
			writeFileSync(file, "# Guide\n\nOne.\n");
			expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
			expect(shipfr(["doc", "mount", "docs"], atlas, m).code).toBe(0);
			await startService(m);
			const system = witness(docs);
			onTestFinished(() => system.close());
			const open = JSON.parse(
				shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
			) as Envelope<WebOpen>;
			if (!open.ok) throw new Error(JSON.stringify(open.error));
			const context = await (browser as Browser).newContext({
				viewport: { width: 1440, height: 900 },
			});
			const page = await context.newPage();
			await page.goto(open.data.url);
			await page.waitForSelector('[data-issue="ATL-42"]');
			const url = new URL("/projects/ATL/docs/docs/guide.md", page.url()).href;

			for (const theme of ["light", "dark"] as const) {
				await page.emulateMedia({ colorScheme: theme });
				const before = readFileSync(file, "utf8");
				const mine = `Mine, in the ${theme}.`;
				await edit(page, url, mine);

				// Changed on disk while the text is unsaved: the editor says so, and the text stays (AC-5).
				const theirs = `${before}Theirs, by hand in the ${theme}.\n`;
				let wroteAt = Date.now();
				writeFileSync(file, theirs);
				await showsFileChange(
					page,
					m,
					{ wroteAt, name: "guide.md", system },
					`document.querySelector("[data-text-changed-on-disk]") !== null`,
				);
				expect(await js(page, editorText), theme).toBe(`${before}${mine}\n\n`);

				// Saving anyway is refused: nothing is written, and theirs shows beside mine.
				await page.focus("[data-doc-editor]");
				await page.keyboard.press("ControlOrMeta+s");
				await shows(page, `${saveState} === "conflict"`);
				await page.waitForSelector('[data-text-compare="conflict"]');
				expect(readFileSync(file, "utf8")).toBe(theirs);
				expect(
					await js(
						page,
						`Array.from(document.querySelectorAll('[data-text-theirs] [data-diff="theirs"]')).map((line) => line.textContent.trim())`,
					),
				).toStrictEqual([`−Theirs only: Theirs, by hand in the ${theme}.`]);
				expect(
					await js(
						page,
						`Array.from(document.querySelectorAll('[data-text-theirs] [data-diff="mine"]')).map((line) => line.textContent.trim())`,
					),
				).toStrictEqual([
					`+Yours only: ${mine}`,
					// The blank line Enter writes, drawn with a zero-width space.
					"+Yours only: \u200b",
				]);

				if (theme === "light") {
					// Keep mine: written over theirs, exactly as typed.
					await page.click("[data-text-compare] [data-text-keep-mine]");
					await shows(page, `${saveState} === "saved"`);
					expect(readFileSync(file, "utf8")).toBe(`${before}${mine}\n\n`);
				} else {
					// Take theirs: mine is dropped, and the editor holds the file as it is.
					await page.click("[data-text-compare] [data-text-take-theirs]");
					await shows(page, `document.querySelector("[data-doc-unsaved]") === null`);
					expect(await js(page, editorText)).toBe(theirs);
					expect(readFileSync(file, "utf8")).toBe(theirs);
				}
				await page.keyboard.press("Escape");
				await page.waitForSelector("[data-doc-body] h1");

				// With no unsaved text, a change on disk is simply taken.
				await page.click("[data-doc-edit]");
				await page.waitForSelector("[data-doc-editor]");
				const quiet = `${readFileSync(file, "utf8")}Quiet, in the ${theme}.\n`;
				wroteAt = Date.now();
				writeFileSync(file, quiet);
				await showsFileChange(
					page,
					m,
					{ wroteAt, name: "guide.md", system },
					`${editorText} === ${JSON.stringify(quiet)}`,
				);
				expect(
					await js(page, `document.querySelector("[data-text-changed-on-disk]") === null`),
				).toBe(true);
				await page.keyboard.press("Escape");
				await page.waitForSelector("[data-doc-body] h1");
			}

			// Removed while the text is unsaved: the editor keeps it, says so, and saves nothing.
			const kept = "Kept, though the file went.";
			await edit(page, url, kept);
			const wroteAt = Date.now();
			rmSync(file);
			await showsFileChange(
				page,
				m,
				{ wroteAt, name: "guide.md", system },
				`document.querySelector("[data-text-gone]") !== null`,
			);
			expect(await js(page, editorText)).toContain(kept);
			expect(await js(page, `document.querySelector("[data-doc-save]").disabled`)).toBe(true);
			await page.keyboard.press("ControlOrMeta+s");
			await new Promise((resolve) => setTimeout(resolve, 200));
			expect(() => readFileSync(file)).toThrow();
			await context.close();
		});
	},
);
