import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { openAtlas, openRecord } from "./issue-harness.ts";
import { type DrawnItem, drawnItems, MIXED_LISTS } from "./list-marks.ts";
import { browser, PANE_COOKIE } from "./web-harness.ts";

// SHIP-581: in a list with checkboxes and plain items, each plain item shows its bullet, or its number, wherever ShipFR
// draws Markdown: a document as it is read and in Preview, an issue's description, criteria, plan, notes and comments,
// on its page and in the pane, and the exported site. Measured in a real browser (web-harness.ts), against the built
// binary and web build.

/** `MIXED_LISTS` with a pair of criteria around a plain item, in every part of an issue. */
const ISSUE = `${MIXED_LISTS}
## Acceptance criteria

- [ ] AC-1 Dates show in the header
- A plain item
- [x] AC-2 Dates use the trip's time zone

## Plan

${MIXED_LISTS}
## Notes

${MIXED_LISTS}`;

/** Each item of `MIXED_LISTS` and its marker: a plain item has one, and one with a checkbox has none on the board. */
const MARKERS: readonly (readonly [text: string, marker: string | null])[] = [
	["Box one", null],
	["Plain one", "•"],
	["Plain in plain", "•"],
	["Box in plain", null],
	["Box two", null],
	["Plain in box", "•"],
	["Plain deeper", "•"],
	["Box first", null],
	["Number two", "2."],
	["Box in number", null],
	["Plain in number", "•"],
	["Number three", "3."],
	["Ordinary", "•"],
];

/** The items in a list of plain items only, whose text starts 22 px in. In a list with checkboxes it starts at 24. */
const ORDINARY = new Set(["Plain in box", "Plain deeper", "Ordinary"]);

const EXPECTED: readonly DrawnItem[] = MARKERS.map(([text, marker]) => ({
	text,
	marker,
	box: marker === null,
	left: ORDINARY.has(text) ? 22 : 24,
}));

/** The lists under `selector` as they are drawn, each place to the nearest px. */
async function drawn(page: Page, selector: string): Promise<DrawnItem[]> {
	await page.waitForSelector(`${selector} li`);
	const items = await drawnItems(page, selector);
	return items.map((item) => ({ ...item, left: Math.round(item.left) }));
}

describe.skipIf(browser === null)("a list with checkboxes and plain items (SHIP-581)", () => {
	it("shows each plain item's bullet or number in a document, in Preview and in every part of an issue", async () => {
		const { m, atlas, address, context, page, as } = await openAtlas({ full: false });
		mkdirSync(join(atlas, "docs"));
		writeFileSync(join(atlas, "docs", "lists.md"), MIXED_LISTS);
		as("dana", ["doc", "mount", "docs"]);
		const body = join(m.root, "lists.md");
		writeFileSync(body, ISSUE);
		as("dana", ["issue", "create", "--title", "Mixed lists", "--body-file", body]);
		as("dana", ["issue", "comment", "ATL-44", `Mixed.\n\n${MIXED_LISTS}`]);

		await page.goto(`${address}/projects/ATL/docs/docs/lists.md`);
		expect(await drawn(page, "[data-doc-body]"), "read mode").toStrictEqual(EXPECTED);
		await page.click("[data-doc-edit]");
		await page.waitForSelector("[data-doc-editor]");
		await page.click("[data-doc-preview]");
		expect(await drawn(page, "[data-doc-preview-body]"), "Preview").toStrictEqual(EXPECTED);

		for (const view of ["page", "pane"] as const) {
			if (view === "pane") await context.addCookies([PANE_COOKIE]);
			await page.goto(`${address}/projects/ATL/issues/ATL-44`);
			await page.waitForSelector("[data-issue-description]");
			expect(await page.locator("[data-issue-page]").count(), view).toBe(view === "page" ? 1 : 0);
			expect(await drawn(page, "[data-issue-description]"), `description, ${view}`).toStrictEqual(
				EXPECTED,
			);
			expect(
				await drawn(page, '[data-criteria="acceptance_criteria"]'),
				`criteria, ${view}`,
			).toStrictEqual([
				{ text: "AC-1", marker: null, box: true, left: 24 },
				{ text: "A plain item", marker: "•", box: false, left: 24 },
				{ text: "AC-2", marker: null, box: true, left: 24 },
			]);
			for (const record of ["plan", "notes"]) {
				await openRecord(page, record);
				expect(
					await drawn(page, `[data-record-content="${record}"]`),
					`${record}, ${view}`,
				).toStrictEqual(EXPECTED);
			}
			expect(await drawn(page, "[data-comment-body]"), `comment, ${view}`).toStrictEqual(EXPECTED);
		}
	});

	it("shows them on the exported site too, and no marker beside a checkbox", async () => {
		const { m, atlas, page, as } = await openAtlas({ full: false });
		const text = `${MIXED_LISTS}\nAnd one with blank lines.\n\n- [ ] Box apart\n\n- Plain apart\n`;
		mkdirSync(join(atlas, "docs"));
		writeFileSync(join(atlas, "docs", "lists.md"), text);
		as("dana", ["doc", "mount", "docs"]);
		const body = join(m.root, "lists.md");
		writeFileSync(body, text);
		as("dana", ["issue", "create", "--title", "Mixed lists", "--body-file", body]);
		const site = join(m.root, "site");
		as("dana", ["export", "site", "--all-issues", "--docs", "docs/lists.md", "--output", site]);
		for (const path of ["docs/docs/lists.html", "issues/ATL-44.html"]) {
			await page.goto(pathToFileURL(join(site, path)).href);
			const items = await drawn(page, ".body");
			// The site's nested bullets are the browser's own: a disc, a circle, then a square. An item with a checkbox
			// has none, in a list with blank lines between its items too.
			expect(
				items.map(({ text, marker, box }) => [text, marker, box]),
				path,
			).toStrictEqual([
				["Box one", null, true],
				["Plain one", "•", false],
				["Plain in plain", "◦", false],
				["Box in plain", null, true],
				["Box two", null, true],
				["Plain in box", "◦", false],
				["Plain deeper", "■", false],
				["Box first", null, true],
				["Number two", "2.", false],
				["Box in number", null, true],
				["Plain in number", "◦", false],
				["Number three", "3.", false],
				["Ordinary", "•", false],
				["Box apart", null, true],
				["Plain apart", "•", false],
			]);
			// A plain item stands where it does in a list with no checkbox.
			const ordinary = items.find((item) => item.text === "Ordinary")?.left;
			expect(ordinary, path).toBeGreaterThan(15);
			expect(new Set(items.filter((item) => !item.box).map((item) => item.left)), path).toEqual(
				new Set([ordinary]),
			);
		}
	});
});
