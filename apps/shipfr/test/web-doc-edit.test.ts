import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-305.5: a document's Markdown source edited in the browser and saved through `updateDoc` (ADR 0020). The file's
// bytes are exactly what was typed, keeping its BOM and CRLF line endings; the rendered view shows the change; a
// read-only mount shows no Edit and says why; Mod+S saves, leaving with unsaved text asks first, and the app's single
// keys never fire while the editor has focus. In light and dark. Its writes are ShipFR's own, whose events need no
// file event, so this file runs with the rest of the suite (web-doc-edit-live.test.ts covers changes on disk).

const GUIDE = "﻿---\r\ntitle: Guide\r\n---\r\n# Guide\r\n\r\nOne.\r\n";

const editorText = `Array.from(document.querySelectorAll("[data-doc-editor] .cm-line")).map((line) => line.textContent).join("\\n")`;
const saveState = `document.querySelector("[data-doc-save-state]")?.dataset.docSaveState`;
const noLayer = `document.querySelector('[role="dialog"], [role="alertdialog"], [data-quick-create]') === null`;

async function openEditor(page: Page, by: "button" | "key"): Promise<void> {
	if (by === "button") await page.click("[data-doc-edit]");
	else await page.keyboard.press("e");
	await page.waitForSelector("[data-doc-editor]");
	await shows(page, `document.activeElement?.matches("[data-doc-editor]")`);
}

describe.skipIf(browser === null)("editing a document's source in the browser (SHIP-305.5)", () => {
	it("saves exactly what was typed, shows it, asks before dropping unsaved text, and is refused in a read-only mount, in light and dark", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		mkdirSync(join(atlas, "docs"), { recursive: true });
		mkdirSync(join(atlas, "archive"), { recursive: true });
		const guide = join(atlas, "docs", "guide.md");
		writeFileSync(guide, GUIDE);
		writeFileSync(join(atlas, "docs", "other.md"), "# Other\n");
		writeFileSync(join(atlas, "archive", "old.md"), "# Old\n\nKept as it was.\n");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		expect(shipfr(["doc", "mount", "docs"], atlas, m).code).toBe(0);
		expect(shipfr(["doc", "mount", "archive"], atlas, m).code).toBe(0);
		// The mount opts out of ShipFR's writes by hand (ADR 0017): `editable: false`.
		const descriptor = join(atlas, ".shipfr", "project.md");
		const described = readFileSync(descriptor, "utf8");
		expect(described).toContain("    path: archive\n");
		writeFileSync(
			descriptor,
			described.replace("    path: archive\n", "    path: archive\n    editable: false\n"),
		);
		await startService(m);
		const open = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
		) as Envelope<WebOpen>;
		if (!open.ok) throw new Error(JSON.stringify(open.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
		});
		const page = await context.newPage();
		const errors: string[] = [];
		page.on("console", (message) => {
			if (message.type() === "error") errors.push(message.text());
		});
		page.on("pageerror", (error) => errors.push(error.message));
		await page.goto(open.data.url);
		await page.waitForSelector('[data-issue="ATL-42"]');
		const docUrl = (path: string): string => new URL(`/projects/ATL/docs/${path}`, page.url()).href;
		let expected = GUIDE;

		for (const theme of ["light", "dark"] as const) {
			await page.emulateMedia({ colorScheme: theme });
			await page.goto(docUrl("docs/guide.md"));
			await page.waitForSelector("[data-doc-body] h1");
			await shows(
				page,
				theme === "dark"
					? `document.documentElement.classList.contains("dark")`
					: `!document.documentElement.classList.contains("dark")`,
			);

			// Edit opens the source: the frontmatter and the body as they are on disk, CRLF read as LF, no BOM.
			await openEditor(page, theme === "light" ? "button" : "key");
			const shown = expected.replace(/^﻿/, "").replace(/\r\n/g, "\n");
			expect(await js(page, editorText), theme).toBe(shown);
			expect(
				await js(page, `document.querySelector("[data-doc-editing] [data-doc-path]").textContent`),
			).toBe("docs/guide.md");
			expect(await js(page, `document.querySelector("[data-doc-save]").disabled`)).toBe(true);

			// Typed text, with the app's single keys among it: they type, and open nothing.
			await page.keyboard.press("ControlOrMeta+End");
			const line = theme === "light" ? "Two, typed c?jk." : "Three, in the dark.";
			await page.keyboard.type(line);
			await page.keyboard.press("Enter");
			expect(await js(page, noLayer), theme).toBe(true);
			expect(await js(page, editorText)).toBe(`${shown}${line}\n`);
			expect(await js(page, `document.querySelector("[data-doc-unsaved]") !== null`)).toBe(true);

			// Escape with unsaved text asks first; Keep editing keeps it.
			await page.keyboard.press("Escape");
			await page.waitForSelector("[data-doc-discard]");
			await page.click("[data-doc-keep-editing]");
			await shows(page, `document.querySelector("[data-doc-discard]") === null`);
			expect(await js(page, editorText)).toBe(`${shown}${line}\n`);

			// So does a link out of the page: the tree's other document.
			await page.click('[data-doc="docs/other.md"]');
			await page.waitForSelector("[data-doc-discard]");
			await page.click("[data-doc-keep-editing]");
			await shows(page, `document.querySelector("[data-doc-discard]") === null`);
			expect(await js(page, `location.pathname`)).toBe("/projects/ATL/docs/docs/guide.md");

			// Mod+S saves: the file holds exactly what was typed, with its BOM and CRLF kept.
			await page.focus("[data-doc-editor]");
			await page.keyboard.press("ControlOrMeta+s");
			await shows(page, `${saveState} === "saved"`);
			expected = `${expected}${line}\r\n`;
			expect(readFileSync(guide, "utf8"), theme).toBe(expected);
			expect(await js(page, `document.querySelector("[data-doc-unsaved]") === null`)).toBe(true);

			// Leaving with nothing unsaved asks nothing, and the rendered view shows the change.
			await page.keyboard.press("Escape");
			await page.waitForSelector("[data-doc-body] h1");
			await shows(
				page,
				`document.querySelector("[data-doc-body]").textContent.includes(${JSON.stringify(line)})`,
			);

			// Unsaved text dropped on purpose: Cancel, then Discard, writes nothing.
			await openEditor(page, "button");
			await page.keyboard.press("ControlOrMeta+End");
			await page.keyboard.type("Never saved.");
			await page.click("[data-doc-cancel]");
			await page.waitForSelector("[data-doc-discard]");
			await page.click("[data-doc-discard-confirm]");
			await page.waitForSelector("[data-doc-body] h1");
			expect(readFileSync(guide, "utf8")).toBe(expected);

			// A read-only mount: no Edit, and why; E opens nothing.
			await page.goto(docUrl("archive/old.md"));
			await page.waitForSelector("[data-doc-body] h1");
			await page.waitForSelector("[data-doc-read-only]");
			expect(await js(page, `document.querySelector("[data-doc-edit]") === null`)).toBe(true);
			expect(
				await js(page, `document.querySelector("[data-doc-read-only]").dataset.docReadOnly`),
			).toContain("mount `archive` isn't editable");
			await page.keyboard.press("e");
			await new Promise((resolve) => setTimeout(resolve, 200));
			expect(await js(page, `document.querySelector("[data-doc-editor]") === null`)).toBe(true);
		}
		expect(readFileSync(join(atlas, "archive", "old.md"), "utf8")).toBe(
			"# Old\n\nKept as it was.\n",
		);
		expect(errors).toStrictEqual([]);
		await context.close();
	});

	it("saves frontmatter typed by hand, and the page shows the new title", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		mkdirSync(join(atlas, "docs"), { recursive: true });
		const file = join(atlas, "docs", "plan.md");
		writeFileSync(file, "---\ntitle: Plan\n---\n\nThe plan.\n");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		expect(shipfr(["doc", "mount", "docs"], atlas, m).code).toBe(0);
		await startService(m);
		const open = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
		) as Envelope<WebOpen>;
		if (!open.ok) throw new Error(JSON.stringify(open.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1280, height: 800 },
		});
		const page = await context.newPage();
		await page.goto(open.data.url);
		await page.waitForSelector('[data-issue="ATL-42"]');
		await page.goto(new URL("/projects/ATL/docs/docs/plan.md", page.url()).href);
		await page.waitForSelector("[data-doc-body]");
		await openEditor(page, "button");
		// The frontmatter's title line: line 2, after `title: Plan`.
		await page.keyboard.press("ControlOrMeta+Home");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("End");
		await page.keyboard.type(", revised");
		await page.click("[data-doc-preview]");
		await page.waitForSelector("[data-doc-preview-body]");
		expect(
			await js(page, `document.querySelector("[data-doc-preview-body]").textContent.trim()`),
		).toBe("The plan.");
		await page.click("[data-doc-save]");
		await shows(page, `${saveState} === "saved"`);
		expect(readFileSync(file, "utf8")).toBe("---\ntitle: Plan, revised\n---\n\nThe plan.\n");
		await page.click("[data-doc-cancel]");
		await page.waitForSelector("[data-doc-body]");
		await shows(page, `document.title.startsWith("Plan, revised")`);
		await context.close();
	});
});
