import { writeFileSync } from "node:fs";
import type { Envelope, IssueShow } from "@shipfr/contracts";
import type { Page } from "playwright-core";
import { BODY, issueFile } from "./description-harness.ts";
import { type Look, openAtlas, openRecord } from "./issue-harness.ts";
import { js, shows } from "./web-harness.ts";

// An issue's criteria, plan, notes and summary written on its page (SHIP-429): ATL-42's file, CRLF with a BOM and no
// final line break, and the editor of each record.

export type RecordName = "plan" | "notes" | "summary";

export const record = (name: RecordName): string => `[data-record="${name}"]`;
export const editorOf = (name: RecordName): string => `${record(name)} [data-record-editor]`;
export const textOf = (name: RecordName): string =>
	`document.querySelector('${editorOf(name)}')?.cmTile.root.view.state.doc.toString()`;
export const stateOf = (name: RecordName): string =>
	`document.querySelector('${record(name)} [data-record-state]')?.dataset.recordState`;
export const refusedOf = (name: RecordName): string =>
	`document.querySelector('${record(name)} [data-record-refused]')?.textContent`;
export const readingOf = (name: RecordName): string =>
	`document.querySelector('${editorOf(name)}') === null`;

/** ATL-42 open with `body`, before anything is written on it. */
export async function openWritten(look: Look = {}, body = BODY) {
	const at = await openAtlas({ full: false, ...look });
	const file = issueFile(at.atlas);
	const before = file.body(body);
	await at.page.goto(`${at.address}/projects/ATL/issues/ATL-42`);
	await at.page.waitForSelector("[data-description-text]");
	await shows(at.page, `document.querySelector("[data-description-edit]") !== null`);
	const show = (): IssueShow => {
		const read = JSON.parse(
			at.as("dana", ["issue", "show", "ATL-42", "--json"]).stdout,
		) as Envelope<IssueShow>;
		if (!read.ok) throw new Error(JSON.stringify(read.error));
		return read.data;
	};
	/** An agent's write to one section, as `issue note` makes it. */
	const agent = (text: string, section?: string, set = false): void => {
		const path = `${at.m.root}/agent.md`;
		writeFileSync(path, text);
		at.as("agent-1", [
			"issue",
			"note",
			"ATL-42",
			"--body-file",
			path,
			...(section === undefined ? [] : ["--section", section]),
			...(set ? ["--set", "--expected-revision", show().issue.revision ?? ""] : []),
		]);
	};
	return { ...at, file, before, show, agent };
}

export const hasFocus = (page: Page, selector: string): Promise<void> =>
	shows(page, `document.activeElement?.matches(${JSON.stringify(selector)})`);

/** Opens a record and its editor. */
export async function edit(page: Page, name: RecordName): Promise<void> {
	await openRecord(page, name);
	await page.click(`[data-record-edit="${name}"]`);
	await hasFocus(page, editorOf(name));
}

export const save = async (page: Page, name: RecordName): Promise<void> => {
	await page.focus(editorOf(name));
	await page.keyboard.press("ControlOrMeta+s");
};

/** The keys of the edits the page sends from now on; `lose` says which answers, counted from 1, never arrive. */
export async function editsSent(page: Page, lose: (n: number) => boolean): Promise<string[]> {
	const keys: string[] = [];
	await page.route("**/v1/editIssue", async (route) => {
		keys.push((route.request().postDataJSON() as { idempotency_key: string }).idempotency_key);
		if (!lose(keys.length)) return route.continue();
		await route.fetch();
		return route.abort("connectionreset");
	});
	return keys;
}

/** What the activity log says of each edit, newest first. */
export function edits(as: (actor: string, args: readonly string[]) => { stdout: string }) {
	const { data } = JSON.parse(
		as("dana", ["activity", "--kind", "issue.edited", "--json"]).stdout,
	) as { data: { entries: readonly { via: string | null; actor: string | null }[] } };
	return data.entries;
}

export const text = (page: Page, selector: string): Promise<string | null> =>
	js(page, `document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
