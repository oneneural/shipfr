import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// ADR 0027, append under a heading (SHIP-330.7): "Append here" on a document's heading appends through `appendDoc`
// with the revision the page shows and the heading's line, so two headings with one text are told apart. The file
// keeps its byte order mark, CRLF and missing final newline; a heading in the text is refused in the popover; a
// read-only mount has no control. In light and dark, with axe over the open popover. ShipFR's own writes need no file
// event, so this file runs with the rest of the suite.

const GUIDE =
	"﻿---\r\ntitle: Guide\r\n---\r\n# Guide\r\n\r\n## Linux\r\n\r\nApt.\r\n\r\n## Linux\r\n\r\nDnf.";

/** Chrome's own console line for the refusal's HTTP 400 (the heading in the text), which no page code can stop. */
const refusedStatus = (text: string): boolean =>
	text.includes("the server responded with a status of 400");

const popoverOpen = `document.querySelector("[data-append-popover]") !== null`;
const popoverGone = `document.querySelector("[data-append-popover]") === null`;

/** Opens the append popover of the heading on `line` of the file, by hovering its heading and clicking the control. */
async function openAppend(page: Page, line: number): Promise<void> {
	const control = `[data-append-heading="${line}"]`;
	await page.waitForSelector(control, { state: "attached" });
	await page.hover(`[data-doc-body] :is(h1,h2,h3):has(${control})`);
	await page.click(control);
	await shows(page, popoverOpen);
	await shows(page, `document.activeElement?.matches("[data-append-text]")`);
}

describe.skipIf(browser === null)("appending under a heading in the browser (SHIP-330.7)", () => {
	it("appends under the heading clicked, keeping every other byte, refuses a heading in the text, and offers nothing in a read-only mount, in light and dark", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		mkdirSync(join(atlas, "docs"), { recursive: true });
		mkdirSync(join(atlas, "archive"), { recursive: true });
		const guide = join(atlas, "docs", "guide.md");
		writeFileSync(guide, GUIDE);
		writeFileSync(join(atlas, "archive", "old.md"), "# Old\n\n## Notes\n\nKept.\n");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		expect(shipfr(["doc", "mount", "docs"], atlas, m).code).toBe(0);
		expect(shipfr(["doc", "mount", "archive"], atlas, m).code).toBe(0);
		const descriptor = join(atlas, ".shipfr", "project.md");
		const described = readFileSync(descriptor, "utf8");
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
			if (message.type() === "error" && !refusedStatus(message.text())) errors.push(message.text());
		});
		page.on("pageerror", (error) => errors.push(error.message));
		await page.goto(open.data.url);
		await page.waitForSelector('[data-issue="ATL-42"]');
		const docUrl = (path: string): string => new URL(`/projects/ATL/docs/${path}`, page.url()).href;

		// Light: under the second "Linux" (line 10), at the end of the file, which has no final newline.
		// Dark: under the first (line 6), so the second moves down two lines.
		const steps = [
			{ theme: "light", line: 10, text: "Yum too.\n", after: `${GUIDE}\r\n\r\nYum too.` },
			{
				theme: "dark",
				line: 6,
				text: "Apt-get.",
				after: `${GUIDE.replace("Apt.\r\n", "Apt.\r\n\r\nApt-get.\r\n")}\r\n\r\nYum too.`,
			},
		] as const;
		for (const step of steps) {
			await page.emulateMedia({ colorScheme: step.theme });
			await page.goto(docUrl("docs/guide.md"));
			await page.waitForSelector("[data-doc-body] h1");
			await shows(
				page,
				step.theme === "dark"
					? `document.documentElement.classList.contains("dark")`
					: `!document.documentElement.classList.contains("dark")`,
			);

			// A heading in the text at the section's level is refused in the popover, and nothing is written.
			const before = readFileSync(guide, "utf8");
			await openAppend(page, step.line);
			expect(
				await js(page, `document.querySelector("[data-append-popover]").textContent`),
			).toContain("Append to “Linux”");
			const found = await axeViolations(page);
			expect(
				found.map((v) => `${v.impact} ${v.rule} (${v.help}): ${v.targets.join(", ")}`),
				step.theme,
			).toStrictEqual([]);
			await page.keyboard.type("## Another");
			await page.keyboard.press("ControlOrMeta+Enter");
			await page.waitForSelector("[data-append-refusal]");
			expect(
				await js(page, `document.querySelector("[data-append-refusal]").textContent`),
			).toContain("would end the section");
			expect(readFileSync(guide, "utf8")).toBe(before);

			// The text replaced, then appended: the popover closes and the file holds exactly the text, in place.
			await page.keyboard.press("ControlOrMeta+a");
			await page.keyboard.type(step.text);
			await page.keyboard.press("ControlOrMeta+Enter");
			await shows(page, popoverGone);
			await expect
				.poll(() => readFileSync(guide, "utf8"), { message: "the append in the file" })
				.toBe(step.after);
			await shows(
				page,
				`document.querySelector("[data-doc-body]").textContent.includes(${JSON.stringify(step.text.trim())})`,
			);
			// The revision the page shows is the new one, so the next append needs no reload.
			await shows(page, `document.querySelector('[data-append-heading="4"]') !== null`);

			// Cancel writes nothing.
			await openAppend(page, 4);
			await page.keyboard.type("Never appended.");
			await page.click("[data-append-popover] button:not([data-append-save])");
			await shows(page, popoverGone);
			expect(readFileSync(guide, "utf8")).toBe(step.after);

			// A read-only mount: no control on its headings.
			await page.goto(docUrl("archive/old.md"));
			await page.waitForSelector("[data-doc-read-only]");
			expect(await js(page, `document.querySelectorAll("[data-append-heading]").length`)).toBe(0);
		}
		expect(readFileSync(join(atlas, "archive", "old.md"), "utf8")).toBe(
			"# Old\n\n## Notes\n\nKept.\n",
		);
		expect(errors).toStrictEqual([]);
		await context.close();
	});
});
