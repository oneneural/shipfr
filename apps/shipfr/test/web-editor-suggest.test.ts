import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { afterEach, describe, expect, it } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import {
	BODY,
	editing,
	issueFile,
	openIssue,
	READING,
	STATE,
	TEXT,
} from "./description-harness.ts";
import {
	type EditedProject,
	editDoc,
	headOf,
	load,
	projectWith,
	put,
	textOf,
} from "./editor-harness.ts";
import { openAtlas } from "./issue-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-431: issues, records and documents offered while a person types, with real keys in Chrome. What matches, its
// order and the link that is written are tested in apps/web/test/suggestions.test.ts, and where the menu opens in
// editor-suggest.test.ts.

const LIST = "#lv-suggest";
const NOTE = ".lv-note";
const T = "| a | b |\n| - | - |\n| ¦ | 2 |\n";

const DOCS = {
	"a.md": "# A\n",
	"guide.md": "# The guide\n",
	"old/guide.md": "# Old guide\n",
	"plan.md": "# Trip plan\n",
	"x#y.md": "# Hashed\n",
	"d4.md": "---\nid: decision-4\nstatus: accepted\n---\n\n# Keep <b>bold</b> trips\n",
	"win.md": "# Windows\r\n\r\nSee .\r\n\r\n| a | b |\r\n| - | - |\r\n| 1 | 2 |\r\n",
};

const isOpen = `document.querySelector('${LIST} [role="option"]') !== null`;
const isClosed = `document.querySelector(".lv-suggest") === null`;
const active = `document.getElementById(document.activeElement?.getAttribute("aria-activedescendant") ?? "")?.textContent ?? null`;

async function write(page: Page, text: string): Promise<void> {
	await load(page, text.replace("¦", ""));
	await put(page, text.indexOf("¦"));
}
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
	["an issue by its ID", "see ¦.", '"ATL-4" ArrowDown ArrowDown Enter', "see ATL-42¦."],
	["an issue by its ID, from below", "¦", '"atl-4" ArrowUp Tab', "ATL-43¦"],
	["a record by its ID", "¦", '"Decision-4" ArrowDown Enter', "decision-4¦"],
	["an issue by its title", "see ¦", '"@email" Enter', "see ATL-42¦"],
	["a record by its title", "¦", '"@keep" Tab', "decision-4¦"],
	["a document by its title", "¦", '"@trip plan" Enter', "[[plan]]¦"],
	["a document by a wiki link", "¦", '"[[trip" Enter', "[[plan]]¦"],
	["a name two documents have", "¦", '"[[old" Enter', "[[docs/old/guide.md]]¦"],
	["a record by a wiki link", "¦", '"[[keep" Enter', "[[decision-4]]¦"],
	["a link closed already", "¦]]", '"[[trip" Enter', "[[plan]]¦"],
	["an issue in a cell", T, '"@email" Enter', T.replace("¦", "ATL-42¦")],
	["a document in a cell", T, '"[[trip" Tab', T.replace("¦", "[[plan]]¦")],
	["an ID typed out, then Enter", "¦", '"ATL-42" Enter "x"', "ATL-42\n\nx¦"],
	["an ID typed out in a list, then Tab", "- a\n- ¦", '"ATL-42" Tab', "- a\n  - ATL-42¦"],
	["an @ alone, then Enter", "a ¦", '"@" Enter', "a @\n\n¦"],
	["a word that matches nothing", "¦", '"@nobody" Enter', "@nobody\n\n¦"],
	["a match in the middle of a word", "¦", '"@mail" Enter', "@mail\n\n¦"],
	["a match only in a folder's name", "¦", '"@docs" Enter', "@docs\n\n¦"],
	["a link typed out by hand", "¦", '"[[plan]]" Enter', "[[plan]]\n\n¦"],
	["an e-mail address", "¦", '"me@email" Enter', "me@email\n\n¦"],
	["a test in shell", "¦", '"[[ -f plan ]]" Enter', "[[ -f plan ]]\n\n¦"],
	["Escape, then more letters", "¦", '"@tri" Escape "p" Enter', "@trip\n\n¦"],
];

describe.skipIf(browser === null)("naming issues and documents in the editor (SHIP-431)", () => {
	let context: BrowserContext | null = null;
	const errors: string[] = [];
	async function writing(path = "a.md"): Promise<EditedProject> {
		const project = await projectWith(DOCS);
		context = project.context;
		project.page.on("pageerror", (error) => errors.push(error.message));
		project.page.on("console", (line) => {
			if (line.type() === "error" && !line.text().startsWith("Failed to load"))
				errors.push(line.text());
		});
		await editDoc(project.page, project.url(path));
		return project;
	}
	afterEach(async () => {
		await context?.close();
		context = null;
		expect(errors.splice(0)).toEqual([]);
	});

	it("writes the plain reference for what is chosen, and leaves ordinary writing alone", async () => {
		const { page } = await writing();
		// The lists are read when the first menu opens: every story after it has them.
		await write(page, "¦");
		await page.keyboard.type("@email");
		await shows(page, `${active} === "ATL-42 Add email sign-in In Progress"`);
		const seen: Record<string, string> = {};
		const wanted: Record<string, string> = {};
		for (const [name, from, pressed, to] of STORIES) {
			await write(page, from);
			await keys(page, pressed);
			seen[name] = await told(page);
			wanted[name] = to;
		}
		expect(seen).toEqual(wanted);
	});

	it("changes only those bytes in a file with CRLF, and one undo takes them back", async () => {
		const { page, folder } = await writing("win.md");
		const file = join(folder, "win.md");
		const text = await textOf(page);
		await put(page, text.indexOf("See ") + 4);
		await page.keyboard.type("@email");
		await shows(page, isOpen);
		await page.keyboard.press("Enter");
		await put(page, (await textOf(page)).indexOf("| 1") + 3);
		await keys(page, '" [[trip"');
		await shows(page, isOpen);
		await page.keyboard.press("Enter");
		await page.keyboard.press("Control+s");
		await shows(page, `document.querySelector("[data-doc-unsaved]") === null`);
		const wanted = DOCS["win.md"]
			.replace("See .", "See ATL-42.")
			.replace("| 1 |", "| 1 [[plan]] |");
		expect(readFileSync(file, "utf8")).toBe(wanted);
		await page.keyboard.press("Control+z");
		expect(await textOf(page)).toBe(
			wanted.replaceAll("\r\n", "\n").replace("1 [[plan]]", "1 [[trip"),
		);
		expect(await js(page, isClosed)).toBe(true);
	});

	it("closes with Escape and stays in the editor, and a click or a tap chooses", async () => {
		const { page } = await writing();
		await write(page, "¦");
		await page.keyboard.type("@trip");
		await shows(page, isOpen);
		await page.keyboard.press("Escape");
		await shows(page, isClosed);
		expect(await js(page, `document.activeElement?.matches("[data-doc-editor]")`)).toBe(true);
		expect(await textOf(page)).toBe("@trip");
		await write(page, "¦");
		await page.keyboard.type("ATL-4");
		await shows(page, isOpen);
		// A pointer that rests on a row takes no key's place.
		await page.hover(`${LIST} [role="option"]:nth-child(2)`);
		expect(await js(page, active)).toBeNull();
		await page.click(`${LIST} [role="option"]:nth-child(2)`);
		expect(await told(page)).toBe("ATL-42¦");
		await page.keyboard.type(" ok");
		expect(await textOf(page)).toBe("ATL-42 ok");
	});

	it("says why a document can't be named", async () => {
		const { page } = await writing();
		await write(page, "¦");
		await page.keyboard.type("[[hashed");
		await shows(page, `${active} === "Hashed a wiki link can't hold its path"`);
		await page.keyboard.press("Enter");
		await shows(page, `document.querySelector("${NOTE}").textContent.startsWith("Hashed: ")`);
		expect(await textOf(page)).toBe("[[hashed");
	});

	it("is a listbox to a screen reader, says its count once, and shows a title as text", async () => {
		const { page } = await writing();
		await page.evaluate(`{
			window.said = [];
			new MutationObserver(() => {
				const text = document.querySelector(".cm-announced")?.textContent;
				if (text) window.said.push(text);
			}).observe(document.querySelector(".cm-announced"), { childList: true });
		}`);
		await write(page, "¦");
		await page.keyboard.type("@");
		await shows(
			page,
			`window.said.some((text) => /^\\d+ matches, Down Arrow to choose$/.test(text))`,
		);
		await page.keyboard.type("keep");
		await shows(page, `${active} === "decision-4 Keep <b>bold</b> trips accepted"`);
		expect(await js(page, `document.querySelector("${LIST} b")`)).toBeNull();
		await shows(page, `window.said.includes("1 match")`);
		expect(await axeViolations(page)).toEqual([]);
		await page.keyboard.type("xy");
		await shows(page, `window.said.includes("No match")`);
		await page.keyboard.type("z");
		await page.waitForTimeout(700);
		expect(await js(page, `window.said.filter((text) => text === "No match").length`)).toBe(1);
		const attributes = `["aria-controls", "aria-activedescendant"].map((name) => document.activeElement.getAttribute(name))`;
		expect(await js(page, attributes)).toEqual([null, null]);
	});

	it.each(["page", "pane"] as const)(
		"offers them in an issue's description on the %s, where Escape closes only the menu",
		async (view) => {
			const { atlas, address, page } = await openAtlas({ view, full: false });
			const file = issueFile(atlas);
			const before = file.body(BODY);
			await openIssue(page, address);
			await page.keyboard.press("e");
			await editing(page);
			// Hard against a word nothing is offered, so a space goes in first.
			await page.keyboard.type(" ");
			await page.keyboard.press("ArrowLeft");
			await page.keyboard.type("@readme");
			await shows(page, `(${active})?.startsWith("ATL-9 ")`);
			const box = await page.locator(".lv-suggest").boundingBox();
			const size = page.viewportSize();
			if (box === null || size === null) throw new Error("no menu");
			expect(box.x).toBeGreaterThanOrEqual(7);
			expect(box.x + box.width).toBeLessThanOrEqual(size.width - 7);
			await page.keyboard.press("Escape");
			await shows(page, isClosed);
			expect(await js(page, READING)).toBe(false);
			expect(await js(page, `${TEXT}.startsWith("@readme Anyone")`)).toBe(true);
			for (let n = 0; n < "@readme".length; n++) await page.keyboard.press("Backspace");
			await page.keyboard.type("@readme");
			await shows(page, `(${active})?.startsWith("ATL-9 ")`);
			await page.keyboard.press("Enter");
			await page.keyboard.press("ControlOrMeta+s");
			await shows(page, `${STATE} === "saved"`);
			expect(file.read()).toBe(before.replace("Anyone with", "ATL-9 Anyone with"));
		},
	);
});
