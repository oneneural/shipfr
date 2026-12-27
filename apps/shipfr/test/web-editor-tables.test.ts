import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { afterEach, describe, expect, it } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { ARRIVAL_MS } from "../../../test/file-events.ts";
import { editDoc, headOf, load, projectWith, put, textOf } from "./editor-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-224.3: tables in the Markdown editor with real keys in Chrome. What each command writes is tested one by one in
// apps/web/test/editor-tables.test.ts, and on every sample in editor-bytes.ts and editor-commands.ts.

const MENU = '[role="menu"][aria-label="Table"]';
const BUTTON = ".lv-table-button";
const NOTE = "[data-doc-editor-note], .lv-note";
const T = "| a | b |\n| - | - |\n| 1 | 2 |\n";
/** Tables written every way at once: none of it may change but the cell that is typed in. */
const STYLES =
	"# Styles\n\n|a|  b   |\n|:-|--:|\n|1|2|\n||x  |\n\nc | d\n-- | --\n3 | 4\n\n> | q | r |\n> |---|---|\n> | 5 | 6 |\n\n- item\n\n  |\tk\t| v |\n  |---|---|\n  | 7 | `x \\| y` |\n\nLast.\n";
const crlf = (text: string): string => text.replaceAll("\n", "\r\n");

/** Loads a text in which `¦` is the cursor, or two of them a selection. */
async function write(page: Page, text: string): Promise<void> {
	const from = text.indexOf("¦");
	const last = text.lastIndexOf("¦");
	await load(page, text.replaceAll("¦", ""));
	await put(page, from, last === from ? from : last - 1);
}

/** The text with the cursor in it, as `write` takes it. */
async function told(page: Page): Promise<string> {
	const [text, head] = [await textOf(page), await headOf(page)];
	return `${text.slice(0, head)}¦${text.slice(head)}`;
}

/** Presses each key in turn; a word in quotes is typed. */
async function keys(page: Page, pressed: string): Promise<void> {
	for (const key of pressed.match(/"[^"]*"|\S+/g) ?? [])
		if (key.startsWith('"')) await page.keyboard.type(key.slice(1, -1));
		else await page.keyboard.press(key);
}

const STORIES: readonly (readonly [name: string, from: string, pressed: string, to: string])[] = [
	["types in a cell", T.replace("1", "1¦"), '"23"', T.replace("1", "123¦")],
	["types where there is no space", "|a|b|\n|-|-|\n|¦||\n", '"one"', "|a|b|\n|-|-|\n|one¦||\n"],
	["types at a pipe", "|a|b|\n|-|-|\n|1¦|2|\n", '"23"', "|a|b|\n|-|-|\n|123¦|2|\n"],
	["types in a short row", "|a|b|\n|-|-|\n|1|\n¦", 'ArrowUp End Tab "x"', "|a|b|\n|-|-|\n|1|x¦|\n"],
	["escapes a pipe", T.replace("1", "1¦"), '"|x"', T.replace("1", "1\\|x¦")],
	["escapes a pipe in code", T.replace("1", "`1¦`"), '"|"', T.replace("1", "`1\\|¦`")],
	["takes an escaped pipe whole", T.replace("1", "1\\|¦"), "Backspace", T.replace("1", "1¦")],
	["goes to the next cells with Tab", T.replace("a", "a¦"), "Tab Tab", T.replace("1", "1¦")],
	["goes back with Shift+Tab", T.replace("1", "1¦"), "Shift+Tab", T.replace("b", "b¦")],
	["adds a row with Tab in the last cell", T.replace("2", "2¦"), 'Tab "x"', `${T}| x¦ |  |\n`],
	["goes down with Enter", T.replace("b", "b¦"), "Enter", T.replace("2", "2¦")],
	["adds a row with Enter", T.replace("2", "2¦"), 'Enter "x"', `${T}|  | x¦ |\n`],
	["leaves with a second Enter", T.replace("2", "2¦"), 'Enter Enter "x"', `${T}\nx¦\n`],
	[
		"leaves a row of the file's",
		`${T}|  | ¦ |\n`.replace(" ¦ ", " ¦"),
		"Enter",
		`${T}|  | |\n\n¦\n`,
	],
	["leaves with Mod+Enter", T.replace("a", "a¦"), 'Control+Enter "x"', `${T}\nx¦`],
	["keeps the column up and down", T.replace("b", "b¦"), "ArrowDown", T.replace("2", "2¦")],
	["goes over a pipe", T.replace("1", "1¦"), 'ArrowRight "x"', T.replace("2", "x¦2")],
	["makes words bold", T.replace("1", "¦one¦"), "Control+b", T.replace("1", "**one¦**")],
	[
		"makes bold in each cell",
		T.replace("1 | 2", "¦1 | 2¦"),
		"Control+b",
		T.replace("1 | 2", "**1** | **2¦**"),
	],
	[
		"turns bold on where nothing is",
		"| a | b |\n| - | - |\n| ¦ | 2 |\n",
		'Control+b "x"',
		T.replace("1", "**x¦**"),
	],
	["refuses a new line", T.replace("1", "1¦"), "Shift+Enter", T.replace("1", "1¦")],
	[
		"selects from above and deletes",
		`up¦\n\n${T}`,
		"Shift+ArrowDown Delete",
		`up¦\n\n${T.replace("a", "")}`,
	],
	["deletes everything", `up\n\n¦${T}`, "Control+a Delete", "¦"],
	[
		"goes into the last cell with Backspace, and joins nothing to it",
		`${T}\n¦x\n`,
		"Backspace",
		`${T.replace("2", "2¦")}\nx\n`,
	],
];

describe.skipIf(browser === null)("tables in the Markdown editor (SHIP-224.3)", () => {
	let context: BrowserContext | null = null;
	const errors: string[] = [];
	async function writing(): Promise<{ page: Page; context: BrowserContext }> {
		const project = await projectWith({ "a.md": "# A\n" });
		context = project.context;
		project.page.on("pageerror", (error) => errors.push(error.message));
		// The editor catches what its own parts throw, and says it only here.
		project.page.on("console", (line) => {
			if (line.type() === "error" && !line.text().startsWith("Failed to load"))
				errors.push(line.text());
		});
		await editDoc(project.page, project.url("a.md"));
		return project;
	}
	afterEach(async () => {
		await context?.close();
		context = null;
		expect(errors.splice(0)).toEqual([]);
	});

	it("types, moves, adds rows and formats in cells, with LF and CRLF", async () => {
		const { page } = await writing();
		const seen: Record<string, string> = {};
		const wanted: Record<string, string> = {};
		for (const [ending, as] of [
			["LF", (text: string) => text],
			["CRLF", crlf],
		] as const)
			for (const [name, from, pressed, to] of STORIES) {
				await write(page, as(from));
				await keys(page, pressed);
				seen[`${name}, ${ending}`] = await told(page);
				wanted[`${name}, ${ending}`] = as(to);
			}
		expect(seen).toEqual(wanted);
	});

	it("composes in a filled cell, at its end, in an empty one and where there is no space, and undoes to the same bytes", async () => {
		const { page, context } = await writing();
		const session = await context.newCDPSession(page);
		const seen: Record<string, string> = {};
		const wanted: Record<string, string> = {};
		for (const [name, start, end] of [
			["in a word", T.replace("1", "on¦e"), T.replace("1", "on日本x¦e")],
			["at a cell's end", T.replace("1", "one¦"), T.replace("1", "one日本x¦")],
			["at a cell's start", T.replace("1", "¦one"), T.replace("1", "日本x¦one")],
			["in the last cell", T.replace("2", "2¦"), T.replace("2", "2日本x¦")],
			["at the end of bold", T.replace("1", "**b¦**"), T.replace("1", "**b日本x¦**")],
			["in an empty cell", "| a | b |\n| - | - |\n| ¦ | 2 |\n", T.replace("1", "日本x¦")],
			["with no space at all", "|a|b|\n|-|-|\n|¦||\n", "|a|b|\n|-|-|\n|日本x¦||\n"],
			["in the last with no space", "|a|b|\n|-|-|\n|1|¦|\n", "|a|b|\n|-|-|\n|1|日本x¦|\n"],
			["in one space", "|a|b|\n|-|-|\n|1| ¦|\n", "|a|b|\n|-|-|\n|1|日本x¦ |\n"],
			["in a cell the row is short of", "|a|b|\n|-|-|\n|1|¦\n", "|a|b|\n|-|-|\n|1|日本x¦|\n"],
			["at the end with no space", "|a|b|\n|-|-|\n|1¦|2|\n", "|a|b|\n|-|-|\n|1日本x¦|2|\n"],
			["before a CRLF", crlf("a | b\n-- | --\n1 | 2¦\n"), crlf("a | b\n-- | --\n1 | 2日本x¦\n")],
		] as const) {
			await write(page, start);
			// Undo joins what comes within half a second of it to the text that was just loaded.
			await page.waitForTimeout(550);
			for (const text of ["に", "にほ", "にほん", "日本"])
				await session.send("Input.imeSetComposition", {
					text,
					selectionStart: text.length,
					selectionEnd: text.length,
				});
			await session.send("Input.insertText", { text: "日本" });
			await shows(page, `!document.querySelector("[data-doc-editor]").cmTile.root.view.composing`);
			await page.keyboard.type("x");
			seen[name] = await told(page);
			wanted[name] = end;
			for (let press = 0; press < 3 && (await textOf(page)) !== start.replace("¦", ""); press++)
				await page.keyboard.press("Control+z");
			seen[`${name}, undone`] = await textOf(page);
			wanted[`${name}, undone`] = start.replace("¦", "");
		}
		expect(seen).toEqual(wanted);
	});

	it("adds and deletes rows and columns from the menu, by keyboard and by mouse, each one undo", async () => {
		const { page } = await writing();
		const chosen = `document.activeElement?.closest('${MENU}') && document.activeElement.firstChild.textContent`;
		const choose = async (label: string, by: "keys" | "mouse"): Promise<void> => {
			if (by === "keys") await page.keyboard.press("Alt+F10");
			else await page.click(BUTTON);
			await shows(page, `${chosen} === "Add row above"`);
			if (by === "mouse") return page.click(`${MENU} [role="menuitem"]:has-text("${label}")`);
			for (let press = 0; press < 7 && (await js(page, chosen)) !== label; press++)
				await page.keyboard.press("ArrowDown");
			await page.keyboard.press("Enter");
		};
		const seen: Record<string, string> = {};
		const wanted: Record<string, string> = {};
		for (const by of ["keys", "mouse"] as const)
			for (const [label, after] of [
				["Add row above", "| a | b |\n| - | - |\n|  |  |\n| 1 | 2 |\n"],
				["Add row below", `${T}|  |  |\n`],
				["Add column before", "|  | a | b |\n| --- | - | - |\n|  | 1 | 2 |\n"],
				["Add column after", "| a |  | b |\n| - | --- | - |\n| 1 |  | 2 |\n"],
				["Delete row", "| a | b |\n| - | - |\n"],
				["Delete column", "| b |\n| - |\n| 2 |\n"],
				["Delete table", ""],
			] as const) {
				await write(page, `up\n\n${T.replace("1", "1¦")}\nlast\n`);
				await choose(label, by);
				await shows(page, `document.querySelector('${MENU}') === null`);
				await shows(page, `document.activeElement?.matches("[data-doc-editor]")`);
				seen[`${label} by ${by}`] = (await textOf(page)).replace(/\n{2,}/g, "\n\n");
				wanted[`${label} by ${by}`] = `up\n\n${after}${after === "" ? "" : "\n"}last\n`;
				await page.keyboard.press("Control+z");
				seen[`${label} by ${by}, undone`] = await textOf(page);
				wanted[`${label} by ${by}, undone`] = `up\n\n${T}\nlast\n`;
			}
		expect(seen).toEqual(wanted);

		// The header can't go alone, and the menu says why. Escape gives the text its cursor back.
		await write(page, T.replace("a", "a¦"));
		await page.keyboard.press("Alt+F10");
		await page.waitForSelector(MENU);
		expect(await js(page, `document.querySelector('${MENU}').innerText`)).toContain(
			"a table needs its header",
		);
		expect(await axeViolations(page)).toEqual([]);
		await page.keyboard.press("Escape");
		await page.keyboard.type("x");
		expect(await told(page)).toBe(T.replace("a", "ax¦"));
	});

	it("cuts, copies and pastes across cells and rows without breaking the table", async () => {
		const { page, context } = await writing();
		await context.grantPermissions(["clipboard-read", "clipboard-write"]);
		const long = `${T}| 3 | 4 |\n`;
		await write(page, long.replace("1 | 2", "¦1 | 2¦"));
		await page.keyboard.press("Control+c");
		await put(page, long.indexOf("3"));
		await page.keyboard.press("Control+v");
		expect(await textOf(page)).toBe(`${long}| 1 | 2 |\n`);
		// Text with line breaks and pipes, from outside.
		await page.evaluate(`navigator.clipboard.writeText("one\\ntwo | three\\n")`);
		await write(page, T.replace("1", "¦1¦"));
		await page.keyboard.press("Control+v");
		expect(await textOf(page)).toBe(T.replace("1", "one two \\| three"));
		// From the words above into the last row: whole rows go, and the last keeps its cells.
		await write(page, `u¦p\n\n${long.replace("3", "3¦")}`);
		await page.keyboard.press("Control+x");
		expect(await textOf(page)).toBe("u\n\n|  |  |\n| - | - |\n|  | 4 |\n");
		// Rows with more columns than there are: nothing changes, and the reason is said.
		await page.evaluate(`navigator.clipboard.writeText("| 5 | 6 | 7 |\\n")`);
		await write(page, T.replace("1", "1¦"));
		await page.keyboard.press("Control+v");
		await shows(
			page,
			`document.querySelector('${NOTE}').textContent === "These rows have more columns than the table"`,
		);
		expect(await textOf(page)).toBe(T);
	});

	it("changes on disk only the cells that were typed in, whatever the tables' style", async () => {
		const files = { "lf.md": STYLES, "crlf.md": crlf(STYLES), "bare.md": crlf(STYLES).trimEnd() };
		const project = await projectWith(files);
		context = project.context;
		const { page, folder, url } = project;
		for (const [name, before] of Object.entries(files)) {
			await editDoc(page, url(name));
			let expected = before;
			for (const place of ["|1", "||x", "3 ", "4", "> | 5", "\tk", "| 7", "x \\| y"]) {
				const now = await textOf(page);
				await put(page, now.indexOf(place) + place.trimEnd().length);
				await page.keyboard.type("Word|");
				expected = expected.replace(
					place,
					`${place.trimEnd()}Word\\|${place.endsWith(" ") ? " " : ""}`,
				);
			}
			await page.keyboard.press("ControlOrMeta+s");
			await shows(
				page,
				`document.querySelector("[data-doc-save-state]")?.dataset.docSaveState === "saved"`,
			);
			expect(readFileSync(join(folder, name), "utf8"), name).toBe(expected);
		}
	});

	it("is a table to a screen reader, with its rows, header cells and cells, and says where the cursor is", async () => {
		const { page, context } = await writing();
		await write(page, "| Name | Count |\n| --- | --: |\n| Pears¦ | 12 |\n| **Apples** |  |\n");
		const session = await context.newCDPSession(page);
		const tree = async (): Promise<string> => {
			const { nodes } = await session.send("Accessibility.getFullAXTree");
			return nodes
				.filter(({ ignored }) => !ignored)
				.map(({ role, name }) => `${String(role?.value)} "${String(name?.value ?? "")}"`)
				.join("\n");
		};
		await expect.poll(tree, { timeout: ARRIVAL_MS }).toMatch(/^table /m);
		const roles = await tree();
		expect(roles.match(/^row /gm)).toHaveLength(3);
		expect(roles.match(/^columnheader /gm)).toHaveLength(2);
		expect(roles.match(/^(?:grid)?cell /gm)).toHaveLength(4);
		expect(roles).toMatch(/^columnheader "Name ?"/m);
		expect(roles).toMatch(/^(?:grid)?cell "12 ?"/m);
		expect(roles).not.toMatch(/\||---/);
		const said = `Array.from(document.querySelectorAll(".cm-announced")).map((each) => each.textContent).join(" ")`;
		await page.keyboard.press("Tab");
		await shows(page, `${said}.includes("Count, row 1 of 2")`);
		await page.keyboard.press("ArrowDown");
		await shows(page, `${said}.includes("Count, row 2 of 2, empty")`);
		await page.keyboard.press("Shift+Enter");
		await shows(page, `document.querySelector('${NOTE}').textContent !== ""`);
	});

	it("scrolls a wide table by itself, with its button off the text, on a phone too", async () => {
		const { page } = await writing();
		const wider = "document.scrollingElement.scrollWidth - innerWidth";
		const columns = Array.from({ length: 14 }, (_, at) => `column ${at}`);
		const row = (cells: readonly string[]): string => `| ${cells.join(" | ")} |\n`;
		const wide =
			row(columns) +
			row(columns.map(() => "---")) +
			row(columns.map((_, at) => `some words ${at}`));
		for (const width of [1280, 390]) {
			await page.setViewportSize({ width, height: 800 });
			await load(page, "No table.\n");
			const bare = await js(page, wider);
			for (const [before, prefix] of [
				["", ""],
				["- item\n\n", "  "],
				["", "> "],
			] as const) {
				const text = before + wide.replace(/^/gm, prefix).trimEnd();
				await load(page, "No table.\n");
				await load(page, `${text}\n`);
				await put(page, text.indexOf("some words 0"));
				const at = `(() => {
					const button = document.querySelector("${BUTTON}").getBoundingClientRect();
					const cells = Array.from(document.querySelectorAll(".lv-td")).map((cell) => cell.getBoundingClientRect());
					const wrapper = document.querySelector(".lv-table");
					const box = wrapper.getBoundingClientRect();
					return {
						shown: button.width >= 24 && button.height >= 24 && button.left >= 0 && button.right <= innerWidth,
						covers: cells.some((cell) => Math.max(cell.left + 8, box.left) < button.right && Math.min(cell.right, box.right) > button.left && cell.right > box.left && cell.top < button.bottom && cell.bottom > button.top),
						scrolls: wrapper.scrollWidth > wrapper.clientWidth,
						page: ${wider} === ${bare},
						moved: wrapper.scrollLeft > 0,
					};
				})()`;
				const still = { shown: true, covers: false, scrolls: true, page: true, moved: false };
				await shows(page, `!document.querySelector("${BUTTON}").hidden`);
				expect(await js(page, at), `${width} ${prefix}`).toEqual(still);
				await put(page, text.indexOf("some words 13"));
				await shows(page, `document.querySelector(".lv-table").scrollLeft > 0`);
				// The cursor is drawn over the text, and goes along: the cell's text starts there.
				await shows(
					page,
					`Math.abs(document.querySelector(".cm-cursor-primary").getBoundingClientRect().left - Array.from(document.querySelectorAll(".lv-td")).findLast((cell) => cell.textContent.startsWith("some words 13")).getBoundingClientRect().left - 8) < 2`,
				);
				expect(await js(page, at), `${width} ${prefix} scrolled`).toEqual({
					...still,
					moved: true,
				});
			}
		}
	});
});
