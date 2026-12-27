import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { add, at } from "./fields-harness.ts";
import {
	addPlan,
	inField,
	inForm,
	linkables,
	type NewIssue,
	openForm,
	openList,
	plans,
	property,
	toDescription,
} from "./new-issue-harness.ts";
import { GITHUB_TOKEN } from "./secret-values.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-430.2: a refused create is said at its field, writes nothing and keeps everything typed, in a real browser.

const TITLE = "Leave a shared trip";
const said = `(${at("[data-new-issue-said]")}?.innerText ?? "")`;
const create = (page: Page): Promise<void> => page.keyboard.press("ControlOrMeta+Enter");

/** Fills in a title, a criterion and a description, then `set`; `until` waits for the refusal. */
async function refused(
	atlas: NewIssue,
	set: () => Promise<void>,
	until: () => Promise<void>,
	description = "Why.",
): Promise<void> {
	const { page, files } = atlas;
	const before = files();
	await openForm(page);
	await page.keyboard.type(TITLE);
	await page.click(inForm("[data-new-criterion-add]"));
	await page.keyboard.type("It works");
	await toDescription(page);
	await page.keyboard.insertText(description);
	await set();
	await create(page);
	await until();
	expect(files()).toStrictEqual(before);
	expect(await js(page, `${at(inForm("[data-new-title]"))}.value`)).toBe(TITLE);
	expect(await js(page, `${at(inForm("[data-new-criterion]"))}.value`)).toBe("It works");
}

/** Creates it after all, once what was wrong is put right. */
async function lands({ page, written }: NewIssue): Promise<string> {
	await create(page);
	const file = await written("ATL-44");
	await shows(page, `${at("[data-new-issue-dialog]")} === null`);
	return file;
}

describe.skipIf(browser === null)("a refused create", () => {
	it("asks for a title before anything is sent", async () => {
		const atlas = await openList();
		const { page } = atlas;
		await openForm(page);
		await toDescription(page);
		await create(page);
		await shows(page, `${said}.includes("Nothing was created. See Title.")`);
		await shows(page, inField("[data-new-title]"));
		expect(await js(page, `${at(inForm("[data-new-title]"))}.getAttribute("aria-invalid")`)).toBe(
			"true",
		);
		await page.keyboard.type("Now it has one");
		expect(await lands(atlas)).toContain('title: "Now it has one"');
	});

	it("says a heading that would start a section at the description", async () => {
		const atlas = await openList();
		const { page } = atlas;
		const problem = `(${at(inForm('[data-new-part="Description"] [data-new-problem]'))}?.innerText ?? "")`;
		await refused(
			atlas,
			async () => undefined,
			() => shows(page, `${problem}.includes("Notes")`),
			"Why.\n\n## Notes\n\nLater.",
		);
		await shows(page, `${said}.includes("See Description.")`);
		await shows(page, inField(".cm-content"));
		await page.keyboard.press("ControlOrMeta+a");
		await page.keyboard.insertText("Why.");
		await shows(page, `${problem} === ""`);
		expect(await lands(atlas)).toContain("\n---\n\nWhy.\n\n## Acceptance criteria\n");
	});

	it("says a milestone and an epic removed meanwhile at their lines", async () => {
		const atlas = await openList({}, plans);
		const { page, atlas: folder } = atlas;
		await refused(
			atlas,
			async () => {
				await add(page, "Mile", "milestone");
				await page.keyboard.type("beta");
				await page.keyboard.press("Enter");
				await shows(page, `${property("Milestone")}.includes("Public beta")`);
				rmSync(join(folder, ".shipfr", "milestones"), { recursive: true });
			},
			() => shows(page, `${at(inForm('[data-property="Milestone"] [data-edit-notice]'))} !== null`),
		);
		await shows(page, `${said}.includes("See Milestone.")`);
		await shows(page, inField('[data-edit="milestone"]'));
		await page.keyboard.press("Enter");
		await page.waitForSelector('[data-picker="milestone"]:not([inert])');
		await page.click('[data-picker="milestone"] [data-option=""]');
		await shows(page, `${at(inForm('[data-property="Milestone"]'))} === null`);
		await addPlan(page, "Epi", "epic", "epic-1");
		await shows(page, `${property("Epic")}.includes("Sharing")`);
		rmSync(join(folder, ".shipfr", "epics"), { recursive: true });
		await create(page);
		await shows(page, `${at(inForm('[data-property="Epic"] [data-edit-notice]'))} !== null`);
		await shows(page, `${said}.includes("See Epic.")`);
	});

	it("says a gate's reasons at the status, with no command to override it", async () => {
		const atlas = await openList({}, ({ atlas: folder, as }) => {
			mkdirSync(join(folder, ".shipfr", "workflows"), { recursive: true });
			writeFileSync(join(folder, ".shipfr", "workflows", "gated.md"), GATED);
			as("dana", ["workflow", "use", "gated.md"]);
		});
		const { page } = atlas;
		const notice = `(${at(inForm('[data-property="Status"] [data-edit-notice]'))}?.innerText ?? "")`;
		await refused(
			atlas,
			async () => {
				await page.click(inForm('[data-edit="status"]'));
				await page.click('[data-status-option="review"]');
				await shows(page, `${property("Status")} === "Review"`);
			},
			() => shows(page, `${notice}.includes("Review")`),
		);
		expect(await js<string>(page, notice)).not.toContain("--override");
		await page.click(inForm('[data-edit="status"]'));
		await page.click('[data-status-option="todo"]');
		expect(await lands(atlas)).toContain("status: todo\n");
	});

	it("says an issue it can't find at its line, and one typed but not entered before anything is sent", async () => {
		const atlas = await openList();
		const { page } = atlas;
		const line = `(${at(inForm('[data-property="Related"] [data-link-notice]'))}?.innerText ?? "")`;
		await openForm(page);
		await page.keyboard.type(TITLE);
		await page.click(inForm("[data-add-property]"));
		await page.click('[data-add-property-option="related"]');
		await shows(page, inField("[data-link-add]"));
		await page.keyboard.type("ATL-99");
		await page.keyboard.press("Enter");
		await shows(page, `${line}.includes("ShipFR finds no issue ATL-99.")`);
		await page.focus(inForm("[data-link-add]"));
		await page.keyboard.type("ATL-42");
		await create(page);
		await shows(page, `${line}.includes("Press Enter to add this issue")`);
		await page.keyboard.press("Enter");
		await shows(page, `${property("Related")}.includes("ATL-42")`);
		expect(await lands(atlas)).toContain("related:\n");
	});

	it("creates nothing while a link asked for can't be looked up", async () => {
		const atlas = await openList({}, linkables);
		const { page, files } = atlas;
		const before = files();
		await openForm(page);
		await page.keyboard.type(TITLE);
		await page.click(inForm("[data-add-property]"));
		await page.click('[data-add-property-option="related"]');
		await shows(page, inField("[data-link-add]"));
		let answer = (): void => undefined;
		const held = new Promise<void>((resolve) => {
			answer = resolve;
		});
		await page.route("**/v1/listIssues", async (route) => {
			await held;
			await route.abort("connectionreset");
		});
		await page.keyboard.type("WEB-7");
		await page.keyboard.press("Enter");
		// Create waits for the answer, which never comes.
		await create(page);
		await shows(page, `${at(inForm("[data-new-create]"))}.textContent.startsWith("Creating")`);
		answer();
		const line = `(${at(inForm('[data-property="Related"] [data-link-notice]'))}?.innerText ?? "")`;
		await shows(page, `${line}.includes("couldn't look for WEB-7")`);
		await shows(page, `${at(inForm("[data-new-create]"))}.textContent.startsWith("Create")`);
		expect(files()).toStrictEqual(before);
	});

	it("keeps everything when the project was archived meanwhile, and creates it once it is back", async () => {
		const atlas = await openList();
		const { page, as } = atlas;
		await refused(
			atlas,
			async () => void as("dana", ["project", "archive", "ATL"]),
			() => shows(page, `${at(inForm('[data-create-error="refused"]'))} !== null`),
		);
		expect(await js<string>(page, said)).toContain("archived");
		as("dana", ["project", "unarchive", "ATL"]);
		expect(await lands(atlas)).toContain(TITLE);
	});

	it("keeps everything when the project was unregistered meanwhile", async () => {
		const atlas = await openList();
		const { page, as } = atlas;
		await refused(
			atlas,
			async () => void as("dana", ["project", "unregister", "ATL"]),
			() => shows(page, `${at(inForm('[data-create-error="refused"]'))} !== null`),
		);
	});

	it("refuses text over the limit and keeps it", async () => {
		const atlas = await openList();
		const { page } = atlas;
		const long = "Many words. ".repeat(100_000);
		await refused(
			atlas,
			async () => undefined,
			() => shows(page, `${said} !== ""`),
			long,
		);
	}, 90_000);

	it("asks before a secret is saved: Cancel writes nothing, Save anyway creates one issue", async () => {
		const atlas = await openList();
		const { page, files } = atlas;
		const before = files();
		await openForm(page);
		await page.keyboard.type(TITLE);
		await toDescription(page);
		await page.keyboard.insertText(`The key is ${GITHUB_TOKEN}`);
		await create(page);
		await page.waitForSelector("[data-secret-confirm]");
		await shows(page, inField("[data-secret-cancel]"));
		await page.keyboard.press("Enter");
		await shows(page, `${at("[data-secret-confirm]")} === null`);
		await shows(page, `${said} !== ""`);
		expect(files()).toStrictEqual(before);
		await create(page);
		await page.waitForSelector("[data-secret-save]");
		await page.click("[data-secret-save]");
		expect(await atlas.written("ATL-44")).toContain(GITHUB_TOKEN);
		expect(files()).toHaveLength(before.length + 1);
	});
});

const GATED = `---
schema_version: 1
name: "Gated"
states:
  - slug: todo
    label: "To Do"
    category: unstarted
    next: any
  - slug: in_progress
    label: "In Progress"
    category: started
    next: any
  - slug: review
    label: "Review"
    category: review
    next: any
    requires: [acceptance_criteria]
  - slug: done
    label: "Done"
    category: done
    next: any
---
`;
