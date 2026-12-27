import type { BrowserContext, Page } from "playwright-core";
import { afterEach, describe, expect, it } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { editDoc, load, projectWith, put, textOf } from "./editor-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-224.2: formatting in the Markdown editor with real keys in Chrome: the shortcuts, the toolbar, the menu of
// blocks, a link's field and diagrams. What each command writes is tested one by one in
// apps/web/test/editor-inline.test.ts and editor-blocks.test.ts, and on every sample in editor-commands.ts.

const BAR = '[role="toolbar"][aria-label="Formatting"]';
const MENU = '[role="listbox"][aria-label="Blocks"]';
const FIELD = 'input[aria-label="Link address"]';
const NOTE = "[data-doc-editor-note], .lv-note";
const present = (selector: string): string =>
	`document.querySelector(${JSON.stringify(selector)}) !== null`;
const absent = (selector: string): string =>
	`document.querySelector(${JSON.stringify(selector)}) === null`;
const inText = `document.activeElement?.matches("[data-doc-editor]")`;

/** Loads a text in which `|` is the cursor, or two of them a selection. */
async function write(page: Page, text: string): Promise<void> {
	const from = text.indexOf("|");
	const last = text.lastIndexOf("|");
	await load(page, text.replaceAll("|", ""));
	await put(page, from, last === from ? from : last - 1);
}

/** A key as another keyboard sends it: the character it types there, and its place. */
async function pressAt(
	page: Page,
	key: string,
	code: string,
	modifiers: Record<string, boolean>,
): Promise<boolean> {
	return page.evaluate(
		`!document.activeElement.dispatchEvent(new KeyboardEvent("keydown", ${JSON.stringify({ key, code, bubbles: true, cancelable: true, ...modifiers })}))`,
	);
}

const DRAWN = `document.querySelectorAll(".lv-diagram svg").length`;

describe.skipIf(browser === null)("formatting in the Markdown editor (SHIP-224.2)", () => {
	let context: BrowserContext | null = null;
	const errors: string[] = [];
	/** A page with an empty document in the editor. The harness stops a test's service after it, so each has its own. */
	async function writing(): Promise<{ page: Page; context: BrowserContext }> {
		const project = await projectWith({ "a.md": "# A\n" });
		context = project.context;
		project.page.on("pageerror", (error) => errors.push(error.message));
		await editDoc(project.page, project.url("a.md"));
		return project;
	}
	afterEach(async () => {
		await context?.close();
		context = null;
		expect(errors.splice(0)).toEqual([]);
	});

	it("formats with each shortcut, and one undo gives the text back", async () => {
		const { page } = await writing();
		const seen: Record<string, string> = {};
		const wanted: Record<string, string> = {};
		for (const [key, before, after] of [
			["Control+b", "a |b| c\n", "a **b** c\n"],
			["Control+i", "a |b| c\n", "a *b* c\n"],
			["Control+Shift+X", "a |b| c\n", "a ~~b~~ c\n"],
			["Control+e", "a |b| c\n", "a `b` c\n"],
			["Control+Shift+Digit7", "a|\n", "- [ ] a\n"],
			["Control+Shift+Digit8", "a|\r\nb\r\n", "- a\r\n  b\r\n"],
			["Control+Shift+Digit9", "a|\n", "1. a\n"],
			["Control+Shift+Backslash", "a|\n", "```\na\n```\n"],
			["Control+Shift+Enter", "- [ ] a|\n  - [ ] b\n", "- [x] a\n  - [x] b\n"],
		] as const) {
			await write(page, before);
			await page.keyboard.press(key);
			seen[key] = await textOf(page);
			wanted[key] = after;
			await page.keyboard.press("Control+z");
			seen[`${key} undone`] = await textOf(page);
			wanted[`${key} undone`] = before.replaceAll("|", "");
		}
		expect(seen).toEqual(wanted);
	});

	it("knows the digits by their place on other keyboards, and never takes AltGr", async () => {
		const { page } = await writing();
		const mod = { ctrlKey: true, shiftKey: true };
		for (const [name, key, code] of [
			["German", "(", "Digit8"],
			["French", "8", "Digit8"],
			["US", "*", "Digit8"],
		] as const) {
			await write(page, "a|\n");
			expect(await pressAt(page, key, code, mod), name).toBe(true);
			expect(await textOf(page), name).toBe("- a\n");
		}
		await write(page, "a|\n");
		await pressAt(page, "'", "Backslash", mod);
		expect(await textOf(page)).toBe("```\na\n```\n");
		// AltGr arrives as Ctrl and Alt on Windows: € on a German keyboard, a backslash, a brace.
		await write(page, "a |b| c\n");
		for (const [key, code] of [
			["€", "KeyE"],
			["e", "KeyE"],
			["\\", "Minus"],
			["{", "Digit7"],
			["[", "Digit8"],
		] as const)
			for (const shiftKey of [false, true])
				await pressAt(page, key, code, { ctrlKey: true, altKey: true, shiftKey });
		expect(await textOf(page)).toBe("a b c\n");
	});

	it("bold with nothing selected leaves nothing until something is typed", async () => {
		const { page } = await writing();
		await write(page, "a |\n");
		await page.keyboard.press("Control+b");
		expect(await js(page, `document.querySelectorAll(".lv-mark").length`)).toBe(2);
		expect(await textOf(page)).toBe("a \n");
		await page.keyboard.press("ArrowLeft");
		expect(await textOf(page)).toBe("a \n");
		await write(page, "a |\n");
		await page.keyboard.press("Control+b");
		await page.keyboard.type("bc");
		await page.keyboard.press("Control+b");
		await page.keyboard.type(" d");
		expect(await textOf(page)).toBe("a **bc** d\n");
	});

	it("shows a toolbar on a selection, that Tab, the arrows and Enter work, and Escape closes before it leaves", async () => {
		const { page } = await writing();
		await write(page, "one |two| three\n");
		await shows(page, present(BAR));
		await page.keyboard.press("Tab");
		await shows(page, `document.activeElement?.getAttribute("aria-label") === "Bold"`);
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("Enter");
		expect(await textOf(page)).toBe("one *two* three\n");
		await shows(page, inText);
		await shows(
			page,
			`document.querySelector('${BAR} [data-format="italic"]').ariaPressed === "true"`,
		);
		await page.keyboard.press("Alt+F10");
		await page.keyboard.press("End");
		await shows(page, `document.activeElement?.getAttribute("aria-label") === "Quote"`);
		// The app's own single keys (E, B) stay out of it.
		await page.keyboard.press("e");
		await page.keyboard.press("Escape");
		await shows(page, absent(BAR));
		await shows(page, inText);
		expect(await textOf(page)).toBe("one *two* three\n");
		// It comes back with the next selection; then Escape in the text closes it, and only the next one leaves.
		await write(page, "one |two| three\n");
		await shows(page, present(BAR));
		await page.keyboard.press("Escape");
		await shows(page, absent(BAR));
		expect(await js(page, present("[data-doc-editor]"))).toBe(true);
		expect(await js(page, absent('[role="alertdialog"]'))).toBe(true);
		await page.keyboard.press("Escape");
		await shows(
			page,
			`document.querySelector('[role="alertdialog"]')?.contains(document.activeElement)`,
		);
		await page.keyboard.press("Escape");
		await shows(page, absent('[role="alertdialog"]'));
		await page.focus("[data-doc-editor]");
	});

	it("waits for the pointer, and stays away from code and frontmatter", async () => {
		const { page } = await writing();
		await write(page, "some words to pick\n|");
		const line = await page.locator(".cm-line").first().boundingBox();
		if (line === null) throw new Error("no line");
		await page.mouse.move(line.x + 2, line.y + 13);
		await page.mouse.down();
		await page.mouse.move(line.x + 80, line.y + 13, { steps: 4 });
		expect(await js(page, absent(BAR))).toBe(true);
		await page.mouse.up();
		await shows(page, present(BAR));
		for (const text of ["```\n|code|\n```\n", "---\n|title: a|\n---\n", "a|  |b\n"]) {
			await write(page, text);
			expect(await js(page, absent(BAR)), text).toBe(true);
		}
		// In a table it is there for the text of a cell.
		await load(page, "| a | b |\n| - | - |\n| c | d |\n");
		await put(page, 2, 3);
		await shows(page, present(BAR));
	});

	it("keeps Tab for lists: with text selected in one it indents", async () => {
		const { page } = await writing();
		await write(page, "- a\n- |b|\n");
		await page.keyboard.press("Tab");
		expect(await textOf(page)).toBe("- a\n  - b\n");
		expect(await js(page, inText)).toBe(true);
	});

	it("says why a command isn't there, on its button and when its key is pressed", async () => {
		const { page } = await writing();
		await write(page, "a|(b)|c\n");
		await shows(
			page,
			`document.querySelector('${BAR} [data-format="bold"]').ariaDisabled === "true"`,
		);
		expect(await js(page, `document.querySelector('${BAR} [data-format="bold"]').ariaLabel`)).toBe(
			"Bold, Markdown can't write it here",
		);
		await page.keyboard.press("Control+b");
		await shows(page, `document.querySelector('${NOTE}').textContent !== ""`);
		expect(await textOf(page)).toBe("a(b)c\n");
		await write(page, "```\nco|de\n```\n");
		await page.keyboard.press("Control+e");
		expect(await js(page, `document.querySelector('${NOTE}').textContent`)).toBe(
			"Code: not in code",
		);
		await page.keyboard.type("x");
		await shows(page, `document.querySelector('${NOTE}').textContent === ""`);
	});

	it("opens a menu of blocks with a slash, by keyboard alone, as one change to undo", async () => {
		const { page } = await writing();
		const seen: Record<string, string> = {};
		const wanted: Record<string, string> = {};
		for (const [name, before, typed, after] of [
			["heading 2", "|", "h2", "## x"],
			["a list from text", "some |", "bul", "- some x"],
			["numbers", "|", "num", "1. x"],
			["a checklist by another word", "|", "todo", "- [ ] x"],
			["a quote", "|", "quote", "> x"],
			["code", "|", "code", "```\nx\n```"],
			["a divider", "a\n|", "div", "a\n\n---\n\nx"],
			["a diagram", "|", "mermaid", "```mermaid\nx\n```"],
			["a table", "|", "tab", "| x |  |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |"],
		] as const) {
			await write(page, before);
			await page.keyboard.type(`/${typed}`);
			await shows(page, `document.querySelectorAll('${MENU} [role="option"]').length === 1`);
			await page.keyboard.press("Enter");
			await shows(page, absent(MENU));
			await page.keyboard.type("x");
			seen[name] = await textOf(page);
			wanted[name] = after;
		}
		expect(seen).toEqual(wanted);
		await write(page, "a\n\n|\n");
		await page.keyboard.type("/");
		await page.keyboard.press("ArrowUp");
		await shows(
			page,
			`document.querySelector('${MENU} [aria-selected="true"]').textContent.includes("Diagram")`,
		);
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Tab");
		expect(await textOf(page)).toBe("a\n\n## \n");
		await page.keyboard.press("Control+z");
		expect(await textOf(page)).toBe("a\n\n/\n");
		expect(await js(page, absent(MENU))).toBe(true);
	});

	it("leaves a slash in ordinary writing alone, so Enter after it is a new line", async () => {
		const { page } = await writing();
		for (const [typed, open] of [
			["and / or", false],
			["1 / 2", false],
			["2026/12/26", false],
			["src/table", false],
			["//", false],
			["/xyz", false],
			["/table of contents", false],
			["see /co", true],
		] as const) {
			await write(page, "|");
			await page.keyboard.type(typed);
			expect(await js(page, present(MENU)), typed).toBe(open);
			if (open) continue;
			await page.keyboard.press("Enter");
			await page.keyboard.type("x");
			expect(await textOf(page), typed).toBe(`${typed}\n\nx`);
		}
		for (const text of ["`a |b`", "[a |b](https://a.b)", "```\n|\n```", "---\n|\n---\n"]) {
			await write(page, text);
			await page.keyboard.type("/");
			expect(await js(page, absent(MENU)), text).toBe(true);
		}
		// Escape leaves the slash as it is, and this one opens the menu no more.
		await write(page, "|");
		await page.keyboard.type("/");
		await shows(page, present(MENU));
		await page.keyboard.press("Escape");
		await page.keyboard.type("table");
		expect(await js(page, absent(MENU))).toBe(true);
		await page.keyboard.press("Enter");
		expect(await textOf(page)).toBe("/table\n\n");
		expect(await js(page, present("[data-doc-editor]"))).toBe(true);
	});

	it("gives a link its address in a small field, and leaves Mod+K to the palette elsewhere", async () => {
		const { page } = await writing();
		await write(page, "see |this page| now\n");
		await page.keyboard.press("Control+k");
		await shows(page, `document.activeElement?.matches('${FIELD}')`);
		await page.keyboard.type("https://a.b/c d");
		expect(await textOf(page)).toBe("see this page now\n");
		await page.keyboard.press("Enter");
		await shows(page, inText);
		expect(await textOf(page)).toBe("see [this page](<https://a.b/c d>) now\n");
		// In the link the field has its address; Escape writes nothing, an empty one takes the link away.
		await page.keyboard.press("Control+k");
		await shows(page, `document.querySelector('${FIELD}')?.value === "https://a.b/c d"`);
		await shows(page, `document.activeElement?.matches('${FIELD}')`);
		await page.keyboard.type("nothing");
		await page.keyboard.press("Escape");
		await shows(page, `${absent(FIELD)} && ${inText}`);
		expect(await textOf(page)).toBe("see [this page](<https://a.b/c d>) now\n");
		await page.keyboard.press("Control+k");
		await shows(page, `document.activeElement?.matches('${FIELD}')`);
		await page.keyboard.press("Backspace");
		await page.keyboard.press("Enter");
		await shows(page, inText);
		expect(await textOf(page)).toBe("see this page now\n");
		await write(page, "se|e\n");
		await page.keyboard.press("Control+k");
		await shows(page, `document.activeElement?.getAttribute("role") === "combobox"`);
		expect(await js(page, `document.activeElement.closest('[role="dialog"]').innerText`)).toContain(
			"Toggle, or a link on selected text",
		);
		await page.keyboard.press("Escape");
		await shows(page, inText);
	});

	it("opens and formats nothing in the middle of an input method's words", async () => {
		const { page, context } = await writing();
		const session = await context.newCDPSession(page);
		const compose = (text: string): Promise<unknown> =>
			session.send("Input.imeSetComposition", {
				text,
				selectionStart: text.length,
				selectionEnd: text.length,
			});
		await write(page, "a |\n");
		await compose("/");
		expect(await js(page, absent(MENU))).toBe(true);
		await session.send("Input.insertText", { text: "・" });
		expect(await textOf(page)).toBe("a ・\n");
		expect(await js(page, absent(MENU))).toBe(true);
		// Bold pressed before it: its marks go around the words once they are chosen.
		await write(page, "a |\n");
		await page.keyboard.press("Control+b");
		for (const text of ["に", "にほ", "にほん"]) await compose(text);
		expect(await textOf(page)).toBe("a にほん\n");
		await session.send("Input.insertText", { text: "日本" });
		await shows(
			page,
			`document.querySelector("[data-doc-editor]").cmTile.root.view.state.doc.toString() === "a **日本**\\n"`,
		);
		await session.detach();
	});

	it("draws a diagram while the cursor is outside it, says why it can't, and keeps the line being written in place", async () => {
		const { page } = await writing();
		const good = "```mermaid\nflowchart LR\n  A[Book] --> B[Go]\n```\n";
		await write(page, `top\n\n${good}\nen|d\n`);
		await shows(page, `${DRAWN} === 1`);
		// Into it from the keyboard: its source shows, and out of it the drawing is back.
		await put(page, "top\n\n```mermaid\nflow".length);
		await shows(page, `${DRAWN} === 0`);
		expect(await js(page, `document.querySelector(".cm-content").innerText`)).toContain("A[Book]");
		await put(page, 0);
		await shows(page, `${DRAWN} === 1`);
		// Typing elsewhere draws nothing again.
		await js(page, `document.querySelector(".lv-diagram").dataset.same = "yes"`);
		await put(page, 3);
		await page.keyboard.type(" text");
		expect(await js(page, `document.querySelector(".lv-diagram").dataset.same`)).toBe("yes");
		// A click on it goes to the source.
		await page.locator(".lv-diagram").click();
		await shows(page, `${DRAWN} === 0`);

		await write(page, "a|\n\n```mermaid\nflowchart LR\n  A[ --> \n```\n");
		await shows(page, present(".lv-diagram-failed"));
		expect(await js(page, `document.querySelector(".lv-diagram-failed").innerText`)).toMatch(
			/^Couldn't draw this diagram\n.+/,
		);
		expect(await js(page, `document.querySelector(".cm-content").innerText`)).toContain("A[ -->");

		// A drawing that arrives above the line being written doesn't move it on the screen.
		const other = good.replace("Book", "Another");
		const above = `${"Some text.\n\n".repeat(40)}`;
		const text = `${above}${other}\nlast\n`;
		// In one step, from the text's arrival on: each frame's place of its line, until the drawing is there.
		const places = await js<number[]>(
			page,
			`new Promise((resolve) => {
				const view = document.querySelector("[data-doc-editor]").cmTile.root.view;
				view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: ${JSON.stringify(text)} }, selection: { anchor: 0 } });
				view.focus();
				view.dispatch({ selection: { anchor: ${text.length - 1} }, userEvent: "select.pointer", scrollIntoView: true });
				const places = [];
				const drawnAtFirst = ${DRAWN};
				let left = 5;
				const look = () => {
					places.push(view.coordsAtPos(view.state.selection.main.head).top);
					if (${DRAWN} === 1) left -= 1;
					if (left > 0 && places.length < 2_000) requestAnimationFrame(look);
					else resolve(drawnAtFirst === 0 ? places : []);
				};
				look();
			})`,
		);
		await shows(page, `${DRAWN} === 1`);
		expect(places.length).toBeGreaterThan(5);
		expect(Math.max(...places) - Math.min(...places)).toBeLessThanOrEqual(1);
	});

	it("names its toolbar, menu and field for a screen reader, with no axe violations in either theme", async () => {
		const { page } = await writing();
		await write(page, "one |two| three\n");
		await shows(page, present(BAR));
		expect(await page.locator(BAR).ariaSnapshot()).toBe(
			[
				'- toolbar "Formatting":',
				...["Bold", "Italic", "Strikethrough", "Code"].map((name) => `  - button "${name}"`),
				'  - button "Link"',
				...["Heading 1", "Heading 2", "Heading 3"].map((name) => `  - button "${name}"`),
				...["Bulleted list", "Numbered list", "Checklist", "Quote"].map(
					(name) => `  - button "${name}"`,
				),
			].join("\n"),
		);
		expect(
			await js(
				page,
				`document.querySelector('${BAR} [data-format="bold"]').getAttribute("aria-keyshortcuts")`,
			),
		).toBe("Control+B");
		for (const scheme of ["light", "dark"] as const) {
			await page.emulateMedia({ colorScheme: scheme });
			await write(page, "one |two| three\n");
			await shows(page, present(BAR));
			expect(await axeViolations(page), `toolbar, ${scheme}`).toEqual([]);
			await page.keyboard.press("Control+k");
			await shows(page, `document.activeElement?.matches('${FIELD}')`);
			expect(await axeViolations(page), `link, ${scheme}`).toEqual([]);
			await page.keyboard.press("Escape");
			await write(page, "|");
			await page.keyboard.type("/");
			await shows(page, present(MENU));
			expect(await axeViolations(page), `menu, ${scheme}`).toEqual([]);
		}
		// The menu's choice is the text box's active one, though the focus stays in the text.
		expect(
			await js(
				page,
				`document.getElementById(document.activeElement.getAttribute("aria-activedescendant")).innerText`,
			),
		).toContain("Heading 1");
	});
});
