import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { js, shows } from "./web-harness.ts";

// An issue's description in the browser tests (SHIP-427): ATL-42's file with a body of the test's own, and the editor.

export const EDITOR = "[data-description-editor]";
const VIEW = `document.querySelector("${EDITOR}").cmTile.root.view`;
export const TEXT = `${VIEW}.state.doc.toString()`;
export const HEAD = `${VIEW}.state.selection.main.head`;
export const STATE = `document.querySelector("[data-description-state]")?.dataset.descriptionState`;
export const READING = `document.querySelector("${EDITOR}") === null`;
const WHY = "Only what a person writes may change.";

export const crlf = (text: string): string => text.replaceAll("\n", "\r\n");

/** ATL-42's file, given another body; the frontmatter stays the fixture's. */
export function issueFile(atlas: string): {
	path: string;
	read: () => string;
	body: (text: string) => string;
} {
	const folder = join(atlas, ".shipfr", "issues");
	const name = readdirSync(folder).find((each) => each.startsWith("ATL-42"));
	if (name === undefined) throw new Error("The fixture has no ATL-42.");
	const path = join(folder, name);
	const read = (): string => readFileSync(path, "utf8");
	const head = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(read())?.[0] ?? "";
	return {
		path,
		read,
		body(text) {
			const whole = `\uFEFF${crlf(head)}${text}`;
			writeFileSync(path, whole);
			return whole;
		},
	};
}

export const BODY = crlf(`
Anyone with [a link](https://example.com) can **open** a view, see ATL-43.

## Why

${WHY}

\`\`\`md
## Plan
not a plan
\`\`\`

- [ ] Ask support

\`\`\`mermaid
graph LR
  Owner --> Guest
\`\`\`

## Acceptance criteria

- [ ] AC-1: A shared link opens the trip

## Plan

1. First.

## Notes

A note.

## Risks

Old links have no expiry.`);

export async function openIssue(page: Page, address: string): Promise<void> {
	await page.goto(`${address}/projects/ATL/issues/ATL-42`);
	await page.waitForSelector("[data-description-text]");
	await shows(page, `document.querySelector("[data-description-edit]") !== null`);
}

export const editing = (page: Page): Promise<void> =>
	shows(page, `document.activeElement?.matches("${EDITOR}")`);

/** The middle of a word of the description, on the page. */
export async function at(page: Page, word: string): Promise<{ x: number; y: number }> {
	return js(
		page,
		`(() => {
			const walk = document.createTreeWalker(document.querySelector("[data-description-text]"), NodeFilter.SHOW_TEXT);
			for (let node = walk.nextNode(); node !== null; node = walk.nextNode()) {
				const from = node.data.indexOf(${JSON.stringify(word)});
				if (from < 0) continue;
				const range = document.createRange();
				range.setStart(node, from);
				range.setEnd(node, from + ${word.length});
				const box = range.getBoundingClientRect();
				return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
			}
			throw new Error("not drawn: ${word}");
		})()`,
	);
}
