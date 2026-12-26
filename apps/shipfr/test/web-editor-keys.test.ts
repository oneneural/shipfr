import type { Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { ARRIVAL_MS } from "../../../test/file-events.ts";
import { hash, random, samples } from "../../../test/markdown-samples.ts";
import { editDoc, headOf, load, projectWith, put, textOf } from "./editor-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-224.1: the Markdown editor with real keys in Chrome. Chrome changes the page and the editor reads the page back
// into the text, so every expected text is worked out here from the cursor's place. The rules of each key are tested
// one by one in apps/web/test/editor-editing.test.ts.

const DOC = { "a.md": "# A\n" };
const characters = new Intl.Segmenter("en", { granularity: "grapheme" });

/** A place a cursor can be: never inside one drawn character, such as an emoji of several parts. */
function between(text: string, at: number): number {
	const line = text.lastIndexOf("\n", at - 1) + 1;
	for (const { index, segment } of characters.segment(text.slice(line, line + 2_000))) {
		const start = line + index;
		if (start < at && start + segment.length > at)
			return segment === "\r\n" ? start : start + segment.length;
	}
	return at;
}

/** Keys, and the exact text they leave. A key's name is pressed, anything else is typed. */
const STORIES: readonly (readonly [
	name: string,
	start: string,
	at: number,
	keys: readonly string[],
	end: string,
])[] = [
	[
		"a document from nothing",
		"",
		0,
		[
			"# Goal",
			"Enter",
			"One line.",
			"Enter",
			"- [ ] first",
			"Enter",
			"second",
			"Enter",
			"Enter",
			"End.",
		],
		"# Goal\n\nOne line.\n\n- [ ] first\n- [ ] second\n\nEnd.",
	],
	["Shift+Enter breaks the line", "one\n", 3, ["Shift+Enter", "two"], "one\\\ntwo\n"],
	["Tab nests an item", "- a\n- b\n  - c\n", 6, ["Tab"], "- a\n  - b\n    - c\n"],
	["Shift+Tab brings it back", "- a\n  - b\n", 8, ["Shift+Tab"], "- a\n- b\n"],
	["Enter in a CRLF file", "- a\r\n- b\r\n", 3, ["Enter", "x"], "- a\r\n- x\r\n- b\r\n"],
	["Backspace takes a heading's mark", "a\n\n## B\n", 6, ["Backspace"], "a\n\nB\n"],
	["Backspace joins paragraphs", "one\n\ntwo\n", 5, ["Backspace"], "onetwo\n"],
	["two Enters end a quote", "", 0, ["> said", "Enter", "Enter", "after"], "> said\n\nafter"],
	["a fence closes itself", "", 0, ["```ts", "Enter", "let a;"], "```ts\nlet a;\n```"],
	[
		"Control+Enter checks an item",
		"- [ ] a\n- [ ] b\n",
		6,
		["Control+Enter"],
		"- [x] a\n- [ ] b\n",
	],
	["undo and redo", "one\n", 3, ["wait", " two", "Control+z", "Control+Shift+Z"], "one two\n"],
	["Home stops after the mark", "- abc\n", 5, ["Home", "X"], "- Xabc\n"],
	["Left from an item's start", "ab\n- cd\n", 5, ["ArrowLeft", "X"], "abX\n- cd\n"],
	["Down passes the space between blocks", "ab\n\ncd\n", 0, ["ArrowDown", "X"], "ab\n\nXcd\n"],
	["Alt+Up moves a line in a CRLF file", "a\r\nb\r\n", 3, ["Alt+ArrowUp"], "b\r\na\r\n"],
	["select all and type", "# A\n\n- b\n", 6, ["Control+a", "x"], "x"],
	["Control+Backspace takes a word", "- one two\n", 9, ["Control+Backspace"], "- one \n"],
];

const PRESSED = /^(?:(?:Control|Shift|Alt)\+)*(?:Enter|Tab|Backspace|Home|Arrow\w+|[a-zA-Z])$/;

async function keys(page: Page, all: readonly string[]): Promise<void> {
	for (const key of all) {
		if (key === "wait") {
			await new Promise((resolve) => setTimeout(resolve, 600));
			continue;
		}
		if (PRESSED.test(key) && key.length > 1 && !/^[a-z]+$/.test(key))
			await page.keyboard.press(key);
		else await page.keyboard.type(key);
	}
}

describe.skipIf(browser === null)("the Markdown editor with real keys (SHIP-224.1)", () => {
	it("types and deletes only what is typed, in the conformance files and the hard cases", async () => {
		const { page, context, url } = await projectWith(DOC);
		const errors: string[] = [];
		page.on("pageerror", (error) => errors.push(error.message));
		await editDoc(page, url("a.md"));
		const all = samples().filter(({ text }) => text.length < 20_000);
		// Every hard case, and a sample of the corpus, whose files are much alike.
		const files = all.filter(({ name }, at) => name.startsWith("case:") || at % 12 === 0);
		const wrong: string[] = [];
		for (const { name, text } of files) {
			await load(page, text);
			const rnd = random(hash(name));
			const body = /^---\r?\n[\s\S]*?\n---\r?\n/.exec(text)?.[0].length ?? 0;
			for (let count = 0; count < 2; count++) {
				const now = await textOf(page);
				await put(page, between(now, body + rnd.int(now.length - body + 1)));
				const at = await headOf(page);
				const word = rnd.pick(["x", "word", "é", "a b", "日本"]);
				await page.keyboard.type(word);
				const typed = now.slice(0, at) + word + now.slice(at);
				if ((await textOf(page)) !== typed)
					wrong.push(`${name}: typed ${word} at ${JSON.stringify(now.slice(at - 20, at + 20))}`);
				if (word.length === 1) continue;
				await page.keyboard.press("Backspace");
				if ((await textOf(page)) !== now.slice(0, at) + word.slice(0, -1) + now.slice(at))
					wrong.push(`${name}: Backspace at ${JSON.stringify(now.slice(at - 20, at + 20))}`);
			}
		}
		expect(files.length).toBeGreaterThan(50);
		expect(wrong).toEqual([]);
		expect(errors).toEqual([]);
		await context.close();
	});

	it("keeps Markdown in shape with Enter, Tab, Backspace and the arrows, and composes text from an input method", async () => {
		const { page, context, url } = await projectWith(DOC);
		await editDoc(page, url("a.md"));
		const seen: Record<string, string> = {};
		for (const [name, start, at, pressed] of STORIES) {
			await load(page, start);
			await put(page, at);
			await keys(page, pressed);
			seen[name] = await textOf(page);
		}
		expect(seen).toEqual(Object.fromEntries(STORIES.map(([name, , , , end]) => [name, end])));

		// An input method, through Chrome's own calls: the text changes under the cursor until it is chosen.
		const session = await context.newCDPSession(page);
		const composed: Record<string, string> = {};
		const wanted: Record<string, string> = {};
		for (const [name, start, at] of [
			["in a paragraph", "one two\n", 4],
			["at a heading's start", "## Title\n", 3],
			["at a list item's start", "- item\n", 2],
			["in an empty checklist item", "- [ ] \n", 6],
			["at the end of bold text", "a **bold** b\n", 8],
			["after bold text", "a **bold** b\n", 10],
			["before a link", "a [link](https://a.b) c\n", 2],
			["in code", "```ts\nlet a\n```\n", 11],
			["before a CRLF", "one\r\ntwo\r\n", 3],
			["in an empty document", "", 0],
		] as const) {
			await load(page, start);
			await put(page, at);
			const from = await headOf(page);
			for (const text of ["に", "にほ", "にほん", "日本"])
				await session.send("Input.imeSetComposition", {
					text,
					selectionStart: text.length,
					selectionEnd: text.length,
				});
			await session.send("Input.insertText", { text: "日本" });
			await shows(page, `!document.querySelector("[data-doc-editor]").cmTile.root.view.composing`);
			await page.keyboard.type("x");
			composed[name] = await textOf(page);
			wanted[name] = `${start.slice(0, from)}日本x${start.slice(from)}`;
		}
		expect(composed).toEqual(wanted);
		await context.close();
	});

	it("finds text that is off screen and marks that are hidden, goes to a line, and gives a screen reader its headings, lists and checkboxes", async () => {
		const long = `# Top\n\n${"Some **bold** line.\n\n".repeat(400)}The needle at the end.\n`;
		const { page, context, url } = await projectWith({ "long.md": long });
		await editDoc(page, url("long.md"));
		const selected = `(() => { const { state } = document.querySelector("[data-doc-editor]").cmTile.root.view; const { from, to } = state.selection.main; return state.sliceDoc(from, to); })()`;
		const inView = (words: string): string =>
			`Array.from(document.querySelectorAll("[data-doc-editor] .cm-line")).some((line) => line.textContent.includes(${JSON.stringify(words)}) && line.getBoundingClientRect().top > 0 && line.getBoundingClientRect().bottom < innerHeight)`;
		const count = `document.querySelector("[data-editor-find] [role=status]")?.textContent`;

		await page.keyboard.press("ControlOrMeta+f");
		await shows(page, `document.activeElement?.closest("[data-editor-find]") !== null`);
		await page.keyboard.type("the NEEDLE");
		await shows(page, `${count} === "1 of 1"`);
		await shows(page, inView("The needle at the end."));
		expect(await js(page, selected)).toBe("The needle");

		// A mark, hidden everywhere: its match shows it.
		await page.keyboard.press("ControlOrMeta+a");
		await page.keyboard.type("**bold");
		await shows(page, `/^\\d+ of 400$/.test(${count})`);
		await shows(page, inView("Some **bold** line."));
		await page.keyboard.press("Enter");
		await page.keyboard.press("Shift+Enter");
		expect(await js(page, selected)).toBe("**bold");
		// Words as they are shown, with hidden marks between them.
		await page.keyboard.press("ControlOrMeta+a");
		await page.keyboard.type("bold line");
		await shows(page, `/ of 400$/.test(${count})`);
		expect(await js(page, selected)).toBe("bold** line");

		// A line by its number, as a broken link or a problem names it; Enter goes on there.
		await page.keyboard.press("ControlOrMeta+a");
		await page.keyboard.type(":803");
		await shows(page, inView("The needle at the end."));
		await page.keyboard.press("Enter");
		await shows(page, `document.activeElement?.matches("[data-doc-editor]")`);
		await page.keyboard.type("X");
		expect(await textOf(page)).toBe(long.replace("The needle", "XThe needle"));

		// Escape closes the bar first, and the editor only after it.
		await page.keyboard.press("ControlOrMeta+f");
		await page.waitForSelector("[data-editor-find]");
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector("[data-editor-find]") === null`);
		await shows(page, `document.activeElement?.matches("[data-doc-editor]")`);

		await load(
			page,
			"## Goal\n\nSome **bold**, a [link](https://a.b).\n\n- one\n  - nested\n- [x] a **done** one\n\n> quoted\n\n---\n\nend\n",
		);
		await put(page, (await textOf(page)).length);
		const session = await context.newCDPSession(page);
		const tree = async (): Promise<string> => {
			const { nodes } = await session.send("Accessibility.getFullAXTree");
			return nodes
				.filter(({ ignored }) => !ignored)
				.map(({ role, name, properties }) => {
					const more = (properties ?? [])
						.filter(({ name }) => name === "level" || name === "checked")
						.map(({ name, value }) => ` ${name} ${String(value.value)}`);
					return `${String(role?.value)} "${String(name?.value ?? "")}"${more.join("")}`;
				})
				.join("\n");
		};
		// Chrome works the tree out after the page has changed.
		await expect.poll(tree, { timeout: ARRIVAL_MS }).toMatch(/^heading "Goal" level 2/m);
		const told = await tree();
		expect(told).toMatch(/^textbox "Source of docs\/long\.md"/m);
		expect(told).toMatch(/^list /m);
		expect(told).toMatch(/^listitem .* level 2/m);
		expect(told).toMatch(/^checkbox "a done one".*checked true/m);
		expect(told).toMatch(/^strong /m);
		expect(told).toMatch(/^link "link"/m);
		expect(told).toMatch(/^blockquote /m);
		expect(told).not.toMatch(/\*\*|## |\]\(/);

		// A click checks a box: one character.
		await page.click("[data-doc-editor] input[type=checkbox]");
		expect(await textOf(page)).toContain("- [ ] a **done** one\n");
		await context.close();
	});
});
