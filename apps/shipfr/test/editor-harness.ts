import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { expect } from "vitest";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, shows } from "./web-harness.ts";

// The Markdown editor in the browser tests. Its page holds only the lines near the view and none of the hidden marks,
// so a test reads the text from the editor itself.

const VIEW = `document.querySelector("[data-doc-editor]").cmTile.root.view`;

/** The editor's whole text, as an expression for the page. */
export const editorText = `${VIEW}.state.doc.toString()`;

export const textOf = (page: Page): Promise<string> => page.evaluate(editorText);
export const headOf = (page: Page): Promise<number> =>
	page.evaluate(`${VIEW}.state.selection.main.head`);

/** Puts `text` in place of the editor's. Undo joins changes made within half a second: a story that undoes waits first. */
export async function load(page: Page, text: string): Promise<void> {
	await page.evaluate(`{
		const view = ${VIEW};
		view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: ${JSON.stringify(text)} }, selection: { anchor: 0 } });
		view.focus();
	}`);
}

/** Puts the cursor, or a selection, where a click or a drag would. */
export async function put(page: Page, at: number, to = at): Promise<void> {
	await page.evaluate(
		`${VIEW}.dispatch({ selection: { anchor: ${at}, head: ${to} }, userEvent: "select.pointer", scrollIntoView: true })`,
	);
}

export interface EditedProject {
	readonly page: Page;
	readonly context: BrowserContext;
	readonly folder: string;
	readonly url: (path: string) => string;
	/** Stops the service under the page. */
	readonly stop: () => void;
}

/** A project with these files under `docs/`, served, and a signed-in page. */
export async function projectWith(files: Record<string, string | Buffer>): Promise<EditedProject> {
	const m = machine();
	const atlas = m.project("atlas");
	const folder = join(atlas, "docs");
	mkdirSync(folder, { recursive: true });
	for (const [name, bytes] of Object.entries(files)) {
		mkdirSync(dirname(join(folder, name)), { recursive: true });
		writeFileSync(join(folder, name), bytes);
	}
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(shipfr(["doc", "mount", "docs"], atlas, m).code).toBe(0);
	await startService(m);
	const open = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
	) as Envelope<WebOpen>;
	if (!open.ok) throw new Error(JSON.stringify(open.error));
	const context = await (browser as Browser).newContext({ viewport: { width: 1280, height: 900 } });
	const page = await context.newPage();
	page.on("dialog", (dialog) => void dialog.accept());
	await page.goto(open.data.url);
	await page.waitForSelector('[data-issue="ATL-42"]');
	const { origin } = new URL(page.url());
	return {
		page,
		context,
		folder,
		url: (path) => `${origin}/projects/ATL/docs/docs/${path}`,
		stop: () => expect(shipfr(["service", "stop"], atlas, m).code).toBe(0),
	};
}

/** Opens a document in the editor, from the keyboard. */
export async function editDoc(page: Page, url: string): Promise<void> {
	await page.goto(url);
	await page.waitForSelector("[data-doc-edit]");
	await page.keyboard.press("e");
	await page.waitForSelector("[data-doc-editor]");
	await shows(page, `document.activeElement?.matches("[data-doc-editor]")`);
}
