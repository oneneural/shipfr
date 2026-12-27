import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { js, shows } from "./web-harness.ts";

// The comment field in the browser tests (SHIP-428): the field, its editor, and the comments' files on disk.

export const FIELD = "[data-comment-field]";
export const EDITOR = "[data-comment-editor]";
const VIEW = `document.querySelector("${EDITOR}").cmTile.root.view`;
export const TEXT = `${VIEW}.state.doc.toString()`;
export const HEAD = `${VIEW}.state.selection.main.head`;
export const SAID = `document.querySelector("[data-comment-state]")?.textContent`;
export const PROBLEM = `document.querySelector("[data-comment-problem]")?.textContent`;
export const COUNT = `document.querySelector("[data-comments-count]")?.textContent`;
/** What the field holds, in the editor or, before it has loaded, in the text box. */
export const HELD = `(document.querySelector("${EDITOR}") === null ? document.querySelector("[data-comment-text]")?.value : ${TEXT})`;

export const ids = (page: Page): Promise<string[]> =>
	js(page, `[...document.querySelectorAll("[data-comment]")].map((c) => c.dataset.comment)`);

/** Every comment file of the project, by name: its frontmatter as text, and its body. */
export function commentFiles(atlas: string): Record<string, { head: string; body: string }> {
	const folder = join(atlas, ".shipfr", "comments");
	if (!existsSync(folder)) return {};
	return Object.fromEntries(
		readdirSync(folder)
			.sort()
			.map((name) => {
				const [, head = "", body = ""] =
					/^---\n([\s\S]*?\n)---\n([\s\S]*)$/.exec(readFileSync(join(folder, name), "utf8")) ?? [];
				return [name, { head, body }];
			}),
	);
}

export const bodies = (atlas: string): string[] =>
	Object.values(commentFiles(atlas)).map(({ body }) => body);

export async function openIssue(page: Page, address: string, id = "ATL-42"): Promise<void> {
	await page.goto(`${address}/projects/ATL/issues/${id}`);
	await page.waitForSelector(FIELD);
}

/** The editor has loaded, and has the focus. */
export const writing = (page: Page): Promise<void> =>
	shows(page, `document.activeElement?.matches("${EDITOR}")`);

/** Opens the field with its key and types in it. */
export async function write(page: Page, text: string): Promise<void> {
	await page.keyboard.press("m");
	await writing(page);
	await page.keyboard.type(text);
}

export const send = (page: Page): Promise<void> => page.keyboard.press("ControlOrMeta+Enter");
export const sent = (page: Page): Promise<void> => shows(page, `${SAID} === "Comment sent"`);
