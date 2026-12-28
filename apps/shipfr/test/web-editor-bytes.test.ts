import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { editDoc, projectWith, put, textOf } from "./editor-harness.ts";
import { browser, shows } from "./web-harness.ts";

// SHIP-224.1: the whole path of a document's bytes: opened from disk, one word typed with real keys, saved, and the
// file on disk compared byte for byte. Only the word may be new.

const BOM = "\uFEFF";
const RICH =
	"---\ntitle: Guide   # kept\n---\n\n# Guide  \n\nSome **bold** text.  \nNext line.\n\n* star\n\t* tab\n\n1) one\n1) two\n\n| a|b |\n|--|:-:|\n|1|2|\n\n```js\nlet a;\t\n```\n\nLast.\n";
const crlf = (text: string): string => text.replaceAll("\n", "\r\n");
const mixed = RICH.split("\n")
	.map((line, at) => (at % 3 === 0 ? `${line}\r` : line))
	.join("\n");

const FILES: Record<string, string> = {
	"lf.md": RICH,
	"crlf.md": crlf(RICH),
	"mixed.md": mixed,
	"bom.md": BOM + RICH,
	"bom-crlf.md": BOM + crlf(RICH),
	"no-newline.md": crlf(RICH).trimEnd(),
};

describe.skipIf(browser === null)("a document's bytes through the editor (SHIP-224.1)", () => {
	it("one word typed and saved is the only change on disk, with CRLF, mixed endings and a BOM", async () => {
		const { page, context, folder, url } = await projectWith(FILES);
		for (const [name, before] of Object.entries(FILES)) {
			await editDoc(page, url(name));
			// In the middle of a line, of bold text and at the end of a list item: places with marks around them.
			let expected = before;
			for (const place of ["Next", "bold", "star", "Last"]) {
				await put(page, (await textOf(page)).indexOf(place) + place.length);
				await page.keyboard.type("Word");
				expected = expected.replace(place, `${place}Word`);
			}
			await page.keyboard.press("ControlOrMeta+s");
			await shows(
				page,
				`document.querySelector("[data-doc-save-state]")?.dataset.docSaveState === "saved"`,
			);
			expect(readFileSync(join(folder, name)).toString("utf8"), name).toBe(expected);
		}
		await context.close();
	});

	it("a new paragraph takes the file's own line endings", async () => {
		const { page, context, folder, url } = await projectWith({ "crlf.md": "# A\r\n\r\nOne.\r\n" });
		await editDoc(page, url("crlf.md"));
		await put(page, (await textOf(page)).indexOf("One.") + 4);
		await page.keyboard.press("Enter");
		await page.keyboard.type("Two.");
		await page.keyboard.press("ControlOrMeta+s");
		await shows(
			page,
			`document.querySelector("[data-doc-save-state]")?.dataset.docSaveState === "saved"`,
		);
		expect(readFileSync(join(folder, "crlf.md"), "utf8")).toBe("# A\r\n\r\nOne.\r\n\r\nTwo.\r\n");
		await context.close();
	});

	it("emptied, saved, undone and saved, a document has the bytes it started with (SHIP-704)", async () => {
		const files = {
			"lf.md": RICH,
			"crlf.md": crlf(RICH),
			"bom-crlf.md": BOM + crlf(RICH),
			"no-newline.md": crlf(RICH).trimEnd(),
		};
		const { page, context, folder, url } = await projectWith(files);
		for (const [name, before] of Object.entries(files)) {
			const now = (): string => readFileSync(join(folder, name)).toString("utf8");
			await editDoc(page, url(name));
			await page.keyboard.press("ControlOrMeta+a");
			await page.keyboard.press("Delete");
			await page.keyboard.press("ControlOrMeta+s");
			await expect
				.poll(now, { message: `${name} emptied` })
				.toBe(before.startsWith(BOM) ? BOM : "");
			await shows(page, `document.querySelector("[data-doc-unsaved]") === null`);
			await page.keyboard.press("ControlOrMeta+z");
			await page.keyboard.press("ControlOrMeta+s");
			await expect
				.poll(now, { message: `${name} written back` })
				.not.toBe(before.startsWith(BOM) ? BOM : "");
			expect(now(), name).toBe(before);
		}
		await context.close();
	});

	it("text saved with Mod+S while a save is under way is in the file, without another press (SHIP-705)", async () => {
		const { page, context, folder, url } = await projectWith({ "guide.md": "One.\r\n" });
		await editDoc(page, url("guide.md"));
		// The first save's answer waits until the second was asked for.
		let letGo = (): void => undefined;
		const held = new Promise<void>((resolve) => {
			letGo = resolve;
		});
		let sent = 0;
		await page.route("**/v1/updateDoc", async (route) => {
			sent += 1;
			if (sent === 1) await held;
			await route.continue();
		});
		await put(page, 4);
		await page.keyboard.type(" Two.");
		await page.keyboard.press("ControlOrMeta+s");
		await shows(
			page,
			`document.querySelector("[data-doc-save-state]")?.dataset.docSaveState === "saving"`,
		);
		await page.keyboard.type(" Three.");
		await page.keyboard.press("ControlOrMeta+s");
		letGo();
		await expect
			.poll(() => readFileSync(join(folder, "guide.md"), "utf8"), {
				message: "both saves in the file",
			})
			.toBe("One. Two. Three.\r\n");
		await shows(page, `document.querySelector("[data-doc-unsaved]") === null`);
		expect(sent).toBe(2);
		await context.close();
	});
});
