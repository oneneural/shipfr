import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { type FullIssue, openAtlas, openRecord } from "./issue-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-566: what a person sends from an issue's page is about what they read, in a real browser (web-harness.ts)
// against the built binary and web build. The page follows its files live, so a plan, a question, a criterion or an
// attempt can change under an open form: the form then says so and sends nothing, and what was typed is kept.

const at = (selector: string): string => `document.querySelector(${JSON.stringify(selector)})`;
const text = (selector: string): string => `(${at(selector)}?.textContent ?? "")`;

/** Counts the page's calls to `call`. */
function calls(page: Page, call: string): () => number {
	let count = 0;
	page.on("request", (request) => {
		if (request.url().endsWith(`/v1/${call}`)) count += 1;
	});
	return () => count;
}

/** Changes ATL-44's file as an editor would. */
function change({ atlas }: FullIssue, from: string, to: string): void {
	const folder = join(atlas, ".shipfr", "issues");
	const name = readdirSync(folder).find((each) => each.startsWith("ATL-44-")) ?? "";
	const before = readFileSync(join(folder, name), "utf8");
	expect(before).toContain(from);
	writeFileSync(join(folder, name), before.replace(from, to));
}

describe.skipIf(browser === null)("a form sends only what was read (SHIP-566)", () => {
	it("drops an approval when the plan changes under it, and keeps what was typed of a change request", async () => {
		const issue = await openAtlas();
		const { page, address } = issue;
		const sent = calls(page, "reviewPlan");
		await page.goto(`${address}/projects/ATL/issues/ATL-44`);
		await openRecord(page, "plan");
		await page.click("[data-plan-approve]");
		await page.waitForSelector('[data-plan-confirm="approved"]');
		change(issue, "2. Say why a link no longer opens.", "2. Delete every old link.");
		await shows(page, `${at("[data-plan-confirm]")} === null`);
		await shows(
			page,
			`${text('[data-plan-notice="problem"]')}.includes("The plan changed since this page showed it")`,
		);
		expect(await js<string>(page, text('[data-record-content="plan"]'))).toContain(
			"Delete every old link.",
		);

		await page.click("[data-plan-request-changes]");
		await page.fill("[data-plan-reason]", "Keep the old ones.");
		change(issue, "2. Delete every old link.", "2. Delete most old links.");
		await shows(page, `${at("[data-plan-confirm]")} === null`);
		await page.click("[data-plan-request-changes]");
		expect(await js(page, `${at("[data-plan-reason]")}.value`)).toBe("Keep the old ones.");
		expect(sent()).toBe(0);
		await page.click("[data-plan-confirm-send]");
		await shows(page, `${text('[data-record="plan"]')}.includes("Keep the old ones.")`);
		expect(sent()).toBe(1);
	});

	it("drops a chosen answer when the question changes under it", async () => {
		const { page, address, atlas } = await openAtlas();
		const sent = calls(page, "answerRequest");
		const folder = join(atlas, ".shipfr", "requests");
		const file = join(folder, readdirSync(folder).find((name) => name.endsWith(".md")) ?? "");
		await page.goto(`${address}/projects/ATL/issues/ATL-44`);
		await page.waitForSelector("[data-request-option]");
		await page.keyboard.press("2");
		await shows(page, `${at("[data-request-send]")} !== null`);
		writeFileSync(
			file,
			readFileSync(file, "utf8").replace("A shorter time is safer.", "A longer time is safer."),
		);
		await shows(
			page,
			`${text("[data-request-state=pending]")}.includes("A longer time is safer.")`,
		);
		await shows(page, `${at("[data-request-send]")} === null`);
		await shows(page, `${at("[data-request-problem]")} !== null`);
		// Focus stays in the card, so the keyboard goes on from the question.
		await shows(page, `document.activeElement?.closest("[data-request]") !== null`);
		await page.keyboard.press("Enter");
		expect(sent()).toBe(0);
	});

	it("drops the criteria picked for an observation when their words change", async () => {
		const issue = await openAtlas();
		const { page, address } = issue;
		const sent = calls(page, "addEvidence");
		await page.goto(`${address}/projects/ATL/issues/ATL-44`);
		await openRecord(page, "evidence");
		await page.click("[data-evidence-observe]");
		await page.check('[data-evidence-pick="AC-2"]');
		await page.check('[data-evidence-pick="AC-3"]');
		await page.fill("[data-evidence-source]", "Opened an old link");
		change(
			issue,
			"AC-2: A link stops working when its time is up",
			"AC-2: A link never stops working",
		);
		await shows(
			page,
			`${text('[data-evidence-notice="problem"]')}.includes("AC-2 changed since you opened this")`,
		);
		expect(await js(page, `${at('[data-evidence-pick="AC-2"]')}.checked`)).toBe(false);
		expect(await js(page, `${at('[data-evidence-pick="AC-3"]')}.checked`)).toBe(true);
		expect(await js(page, `${at("[data-evidence-source]")}.value`)).toBe("Opened an old link");
		expect(sent()).toBe(0);
		await page.click("[data-evidence-send]");
		await shows(page, `${at("[data-evidence-form]")} === null`);
		expect(sent()).toBe(1);
	});
});
