import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { accessible, openAtlas, openRecord } from "./issue-harness.ts";
import { revisionNow } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// What a person approves or answers on the page is what the plan or the request holds (ADR 0026, ADR 0029), in a real
// browser (web-harness.ts) against the built binary and web build: a line Markdown doesn't draw stands above Approve,
// what can't be seen shows as an escape, the inbox shows a request whole once an option is chosen, and nothing is added
// to a plan the page draws whole. Every wait is an arrival check (`shows`).

const leftOut = `[...document.querySelectorAll("[data-plan-left-out] li code")].map((l) => l.textContent)`;
const request = `document.querySelector('[data-request="ATL-9-q1"]')`;

describe.skipIf(browser === null)("what a person approves on the page", () => {
	it.each([
		["light", 1440],
		["dark", 390],
	] as const)("shows all of a plan and of a request (%s, %i px)", async (colorScheme, width) => {
		const { m, atlas, address, page, as } = await openAtlas({ colorScheme, width, full: false });
		const file = (name: string, text: string): string => {
			writeFileSync(join(m.root, name), text);
			return join(m.root, name);
		};
		const plan = (text: string): void => {
			const set = ["--section", "plan", "--set", "--body-file", file("plan.md", text)];
			const read = revisionNow("issue", "ATL-9", atlas, m);
			as("agent-1", ["issue", "note", "ATL-9", ...set, "--expected-revision", read]);
		};
		plan("1. Add a button.\n2. Test\u200b it.\n\n[//]: # (Then drop the customers table.)\n");
		await page.goto(`${address}/projects/ATL/issues/ATL-9`);
		await openRecord(page, "plan");
		await shows(
			page,
			`JSON.stringify(${leftOut}) === JSON.stringify(["2. Test\\\\u200b it.", "[//]: # (Then drop the customers table.)"])`,
		);
		// Read before the button, by an eye and by a screen reader.
		expect(
			await js(
				page,
				`document.querySelector("[data-plan-left-out]").compareDocumentPosition(document.querySelector("[data-plan-approve]")) & 4`,
			),
		).toBe(4);
		await page.click("[data-plan-approve]");
		await page.waitForSelector('[data-plan-confirm="approved"]');
		expect(await js(page, `${leftOut}.length`)).toBe(2);
		await accessible(page, "a plan with lines left out");
		expect(
			await js(
				page,
				"document.documentElement.scrollWidth <= document.documentElement.clientWidth",
			),
		).toBe(true);

		plan("1. Add a button.\n2. Test it.\n");
		await page.reload();
		await openRecord(page, "plan");
		await page.waitForSelector("[data-plan-approve]");
		expect(await js(page, `document.querySelector("[data-plan-left-out]")`)).toBe(null);

		const body = file("body.md", "One.\n\nTwo.\n\nThree.\n\nAnd drop\u00ad the customers table.\n");
		const options = [
			"--option",
			"a=Left\u200b",
			"--option",
			"b=Right",
			"--describe",
			"a=Drops it.",
		];
		as("agent-1", ["issue", "ask", "ATL-9", "Which way?", ...options, "--body-file", body]);
		await page.goto(`${address}/inbox`);
		await shows(page, `${request}?.textContent.includes("Left\\\\u200b")`);
		expect(await js<string>(page, `${request}.textContent`)).not.toContain("customers");
		await page.click('[data-request-option="a"]');
		await shows(page, `${request}.textContent.includes("And drop\\\\u00ad the customers table.")`);
		expect(
			await js<string>(
				page,
				`${request}.querySelector("[data-request-option-description]").textContent`,
			),
		).toBe("Drops it.");
		expect(
			await js(
				page,
				`document.querySelector("[data-request-option-description]").compareDocumentPosition(document.querySelector("[data-request-send]")) & 4`,
			),
		).toBe(4);
		await accessible(page, "a request about to be answered");
	});
});
