import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { expect } from "vitest";
import { at } from "./fields-harness.ts";
import { type FullIssue, type Look, openAtlas, tabTo } from "./issue-harness.ts";
import { shipfr } from "./service-harness.ts";
import { shows } from "./web-harness.ts";

// What the tests of the full create form share (SHIP-430.2): opening it, getting to its fields by keyboard, and the new
// issue's file on disk. The atlas fixture holds ATL-9, 31, 41, 42 and 43, so the next issue is ATL-44.

export const FORM = "[data-new-issue-form]";
export const inForm = (selector: string): string => `${FORM} ${selector}`;
/** A property's line in the form, as it reads. */
export const property = (label: string): string =>
	`(${at(inForm(`[data-property="${label}"] dd`))}?.innerText ?? "").trim()`;
export const inField = (selector: string): string =>
	`document.activeElement?.matches(${JSON.stringify(selector)}) === true`;

export interface NewIssue extends FullIssue {
	/** Every issue file of the project, by name. */
	readonly files: () => string[];
	/** The file whose name starts with `id-`, once it is there. */
	readonly written: (id: string) => Promise<string>;
}

/** The project's list, with nothing open; `before` prepares the project before the page reads it. */
export async function openList(
	look: Look = {},
	before: (atlas: FullIssue) => void = () => undefined,
): Promise<NewIssue> {
	const atlas = await openAtlas({ full: false, ...look });
	before(atlas);
	await atlas.page.goto(`${atlas.address}/projects/ATL`);
	await atlas.page.waitForSelector('[data-issue="ATL-42"]');
	await shows(
		atlas.page,
		`document.querySelector("footer")?.textContent.includes("Live") === true`,
	);
	const folder = join(atlas.atlas, ".shipfr", "issues");
	const files = (): string[] => (existsSync(folder) ? readdirSync(folder).sort() : []);
	return {
		...atlas,
		files,
		written: async (id) => {
			const deadline = Date.now() + 10_000;
			for (;;) {
				const name = files().find((each) => each.startsWith(`${id}-`));
				if (name !== undefined) return readFileSync(join(folder, name), "utf8");
				if (Date.now() > deadline) throw new Error(`no file of ${id}: ${files().join(", ")}`);
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
		},
	};
}

/** Opens the form from the list with its own key. */
export async function openForm(page: Page): Promise<void> {
	await page.keyboard.press("Shift+C");
	await page.waitForSelector(FORM);
	await shows(page, inField("[data-new-title]"));
}

/** Goes to the form's description and waits for the editor there. */
export async function toDescription(page: Page): Promise<void> {
	await page.focus(inForm("[data-new-description]"));
	await page.waitForSelector(inForm(".cm-editor"));
	await shows(page, inField(".cm-content"));
}

/** Adds an epic, a cycle or a release, whose choices are a menu's: by its line's name, and what its choice starts with. */
export async function addPlan(
	page: Page,
	name: string,
	field: "epic" | "cycle" | "release",
	starts: string,
): Promise<void> {
	await openAdd(page, name, field);
	await page.waitForSelector(`[data-${field}-option]`);
	await page.keyboard.type(starts);
	await shows(
		page,
		`document.querySelector("[data-${field}-option][data-highlighted]")?.innerText.startsWith("${starts}")`,
	);
	await page.keyboard.press("Enter");
}

/** Chooses `field` from Add property by keyboard, whatever kind of editor it has. */
export async function openAdd(page: Page, name: string, field: string): Promise<void> {
	await tabTo(page, "[data-add-property]");
	await page.keyboard.press("Enter");
	await page.waitForSelector(`[data-add-property-option="${field}"]`);
	await page.keyboard.type(name);
	await shows(
		page,
		`${at(`[data-add-property-option="${field}"]`)}?.hasAttribute("data-highlighted") === true`,
	);
	await page.keyboard.press("Enter");
}

export const WEB_UID = "019b3fa1-2ce8-7000-8000-000000000200";
export const WEB_7 = "019b3fa1-2ce8-7000-8000-000000000207";

/** Another registered project, WEB, with WEB-7, and a document of Atlas: what an issue can link beyond its own issues. */
export function linkables({ m, atlas, as }: FullIssue): void {
	const web = m.folder(join("dev", "web"));
	mkdirSync(join(web, ".shipfr", "issues"), { recursive: true });
	writeFileSync(
		join(web, ".shipfr", "project.md"),
		`---\nschema_version: 1\nuid: "${WEB_UID}"\nkey: "WEB"\nname: "Atlas web"\n---\n`,
	);
	writeFileSync(
		join(web, ".shipfr", "issues", "WEB-7-sign-in-page.md"),
		`---\nschema_version: 1\nuid: "${WEB_7}"\nid: "WEB-7"\nproject_uid: "${WEB_UID}"\ntitle: "Sign-in page"\nstatus: in_progress\ncreated_at: "2026-11-29T10:00:00Z"\n---\n`,
	);
	expect(shipfr(["project", "add"], web, m).code).toBe(0);
	mkdirSync(join(atlas, "docs"), { recursive: true });
	writeFileSync(join(atlas, "docs", "trips.md"), "# How trips work\n");
	as("dana", ["doc", "mount", "docs"]);
}

/** An epic, a milestone, a cycle (one still to come, which takes issues on any day) and a release, all to choose. */
export function plans({ as }: FullIssue): void {
	as("dana", ["epic", "create", "--title", "Sharing"]);
	as("dana", ["milestone", "create", "--title", "Public beta"]);
	as("dana", ["cycle", "create", "--starts", "2099-11-30", "--ends", "2099-12-13"]);
	as("dana", ["release", "create", "1.0.0"]);
}

/** Loses the answers to the page's creates while `losing` says so; the service still gets each. */
export async function loseCreates(
	page: Page,
	losing: () => boolean,
): Promise<{ readonly key: string; readonly title: string }[]> {
	const sent: { key: string; title: string }[] = [];
	await page.route("**/v1/createIssue", async (route) => {
		const said = route.request().postDataJSON() as { idempotency_key: string; title: string };
		sent.push({ key: said.idempotency_key, title: said.title });
		if (!losing()) return route.continue();
		await route.fetch();
		return route.abort("connectionreset");
	});
	return sent;
}
