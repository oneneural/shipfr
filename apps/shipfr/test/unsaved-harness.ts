import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, IssueList, RequestShow } from "@shipfr/contracts";
import type { Browser, BrowserContext, Dialog, Page } from "playwright-core";
import { expect, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { serviceFiles, shipfr } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-517: text typed and not saved outlives the service that served the page. Each page types, the service goes away
// (an agent's first call replaces an older one, or `service stop` by hand), and the text is still there: it can be
// copied, and saved once a service answers at the same address. Leaving it asks first, always. The older service is
// this build with an older version written in its record, which is all a client judges it by (older-service.test.ts).
// Every wait is an arrival check (`shows`).

export type M = ReturnType<typeof machine>;

export const editorText = `Array.from(document.querySelectorAll("[data-doc-editor] .cm-line")).map((line) => line.textContent).join("\\n")`;
export const docState = `document.querySelector("[data-doc-save-state]")?.dataset.docSaveState`;
export const notice = `document.querySelector("[data-service-notice]")`;
export const noticeKind = `(${notice}?.dataset.serviceNotice ?? "none")`;
export const value = (selector: string): string => `document.querySelector('${selector}')?.value`;
export const answerField = '[data-request="ATL-42-q1"] [data-request-answer]';

export const GUIDE = "# Guide\n\nOne.\n";
export const TYPED = {
	doc: "Two, never saved.",
	answer: "After five minutes, and say so.",
	title: "Flag a stale index",
} as const;

export const recordOf = (m: M): Record<string, unknown> & { pid: number; version: string } =>
	JSON.parse(readFileSync(serviceFiles(m).record, "utf8"));

/** Makes the running service pass for an older release, which the next agent's call replaces (SHIP-421). */
export function older(m: M): number {
	const record = recordOf(m);
	writeFileSync(serviceFiles(m).record, JSON.stringify({ ...record, version: "0.0.1-old" }));
	return record.pid;
}

export function data<T>(run: { stdout: string }): T {
	const envelope = JSON.parse(run.stdout) as Envelope<T>;
	if (!envelope.ok) throw new Error(run.stdout);
	return envelope.data;
}

/** A project with a document and a question to answer. */
export function project(): { m: M; atlas: string; guide: string } {
	const m = machine();
	const atlas = m.project("atlas");
	mkdirSync(join(atlas, "docs"), { recursive: true });
	const guide = join(atlas, "docs", "guide.md");
	writeFileSync(guide, GUIDE);
	writeFileSync(join(atlas, "docs", "other.md"), "# Other\n");
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(shipfr(["doc", "mount", "docs"], atlas, m).code).toBe(0);
	const asked = shipfr(["issue", "ask", "ATL-42", "When is an index stale?"], atlas, m, {
		SHIPFR_ACTOR: "claude-1",
	});
	expect(asked.code, asked.stderr).toBe(0);
	return { m, atlas, guide };
}

export async function pagesOf(scheme: "light" | "dark" = "light"): Promise<BrowserContext> {
	const context = await (browser as Browser).newContext({
		viewport: { width: 1440, height: 900 },
		colorScheme: scheme,
		permissions: ["clipboard-read", "clipboard-write"],
	});
	onTestFinished(() => context.close());
	return context;
}

async function open(context: BrowserContext, url: string): Promise<Page> {
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	onTestFinished(() => expect(errors, `errors on ${url}`).toStrictEqual([]));
	await page.goto(url);
	await shows(page, `document.querySelector("footer")?.textContent.includes("Live") === true`);
	return page;
}

export async function typeInDoc(context: BrowserContext, address: string): Promise<Page> {
	const page = await open(context, `${address}/projects/ATL/docs/docs/guide.md`);
	await page.waitForSelector("[data-doc-body] h1");
	await page.click("[data-doc-edit]");
	await page.waitForSelector("[data-doc-editor]");
	await shows(page, `document.activeElement?.matches("[data-doc-editor]")`);
	await page.keyboard.press("ControlOrMeta+End");
	await page.keyboard.type(TYPED.doc);
	await shows(page, `document.querySelector("[data-doc-unsaved]") !== null`);
	return page;
}

export async function typeAnswer(context: BrowserContext, address: string): Promise<Page> {
	const page = await open(context, `${address}/inbox`);
	await page.fill(answerField, TYPED.answer);
	return page;
}

export async function typeTitle(context: BrowserContext, address: string): Promise<Page> {
	const page = await open(context, `${address}/projects/ATL`);
	await page.waitForSelector('[data-issue="ATL-42"]');
	await page.keyboard.press("c");
	await page.fill("[data-create-title]", TYPED.title);
	return page;
}

/** The question the browser asks as `leave` runs in the page, answered with staying; null when it asks none. */
export async function asksOn(page: Page, leave: string): Promise<string | null> {
	const asked = new Promise<Dialog>((resolve) => page.once("dialog", resolve));
	await js(page, `void setTimeout(() => { ${leave} }, 0)`);
	const dialog = await Promise.race([
		asked,
		new Promise<null>((resolve) => setTimeout(() => resolve(null), 10_000)),
	]);
	await dialog?.dismiss();
	return dialog?.type() ?? null;
}

export async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	expect(
		found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`),
		where,
	).toStrictEqual([]);
}

/** Every text still on its page, as it was typed. */
export async function kept(doc: Page, answer: Page, title: Page): Promise<void> {
	expect(await js(doc, editorText)).toBe(`${GUIDE}${TYPED.doc}`);
	expect(await js(answer, value(answerField))).toBe(TYPED.answer);
	expect(await js(title, value("[data-create-title]"))).toBe(TYPED.title);
}

/** Saves each text from its page, and finds it in the project's files. */
export async function saves(
	{ m, atlas, guide }: { m: M; atlas: string; guide: string },
	doc: Page,
	answer: Page,
	title: Page,
): Promise<void> {
	await doc.focus("[data-doc-editor]");
	await doc.keyboard.press("ControlOrMeta+s");
	await shows(doc, `${docState} === "saved"`);
	expect(readFileSync(guide, "utf8")).toBe(`${GUIDE}${TYPED.doc}`);

	await answer.focus(answerField);
	await answer.keyboard.press("ControlOrMeta+Enter");
	await shows(answer, `document.querySelector('${answerField}') === null`);
	const shown = data<RequestShow>(shipfr(["request", "show", "ATL-42-q1", "--json"], atlas, m));
	expect(shown.request.resolution?.body?.trim()).toBe(TYPED.answer);

	await title.focus("[data-create-title]");
	await title.keyboard.press("Enter");
	await shows(title, `${value("[data-create-title]")} !== ${JSON.stringify(TYPED.title)}`);
	const { issues } = data<IssueList>(shipfr(["issue", "list", "--json"], atlas, m));
	expect(issues.filter((issue) => issue.title === TYPED.title)).toHaveLength(1);
}
