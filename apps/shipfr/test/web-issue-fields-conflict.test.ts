import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ATL_43, addByMouse as add, at, edit, holds, open, value } from "./fields-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-430.1: a field changed by somebody else while its editor is open is never written over unseen.

const line = (label: string): string => `[data-properties] [data-property="${label}"]`;
const text = (selector: string): string => `(${at(selector)}?.textContent ?? "")`;

describe.skipIf(browser === null)("a field somebody else changed meanwhile (SHIP-430.1)", () => {
	it("is a conflict, for a date, a type and a parent, and Keep mine or Take theirs settles it", async () => {
		const { page, atlas, as } = await open("page");
		const file = join(atlas, ATL_43);
		const conflict = (field: string): string => `[data-properties] [data-conflict="${field}"]`;

		await add(page, "due");
		as("agent-1", ["issue", "edit", "ATL-43", "--due", "2027-03-01"]);
		await shows(page, `${text(edit("due"))} === "2027-03-01"`);
		await page.fill('[data-picker="due"] input', "2026-12-31");
		await page.keyboard.press("Enter");
		await shows(page, `${text(`${conflict("due")} [data-conflict-theirs]`)} === "2027-03-01"`);
		expect(await js(page, text(`${conflict("due")} [data-conflict-yours]`))).toBe("2026-12-31");
		expect(readFileSync(file, "utf8")).toContain('due: "2027-03-01"\n');
		await page.click(`${conflict("due")} [data-keep-mine]`);
		await holds(file, 'due: "2026-12-31"\n');

		await add(page, "type");
		as("agent-1", ["issue", "edit", "ATL-43", "--type", "bug"]);
		await shows(page, `${text(edit("type"))} === "bug"`);
		await page.click('[data-picker="type"] [data-option="chore"]');
		await shows(page, `${text(`${conflict("type")} [data-conflict-theirs]`)} === "bug"`);
		await page.click(`${conflict("type")} [data-take-theirs]`);
		await shows(page, `${at(conflict("type"))} === null`);

		await add(page, "parent");
		as("agent-1", ["issue", "edit", "ATL-43", "--parent", "ATL-41"]);
		await shows(page, `${value("Parent")}.includes("ATL-41")`);
		await page.click('[data-picker="parent"] [data-option="ATL-42"]');
		// Both by name, not by UID.
		await shows(
			page,
			`${text(`${conflict("parent")} [data-conflict-theirs]`)}.startsWith("ATL-41 ")`,
		);
		expect(await js(page, text(`${conflict("parent")} [data-conflict-yours]`))).toBe(
			"ATL-42 Add email sign-in",
		);
		const now = readFileSync(file, "utf8");
		expect(now).toContain("type: bug\n");
		expect(now).toContain('parent_uid: "019b3fa1-2ce8-7000-8000-000000000041"\n');
	});

	it("shows both when one part of a block changed under another", async () => {
		const { page, atlas, as } = await open("page");
		const file = join(atlas, ATL_43);
		const block = (reason: string): void => {
			as("agent-1", [
				...["issue", "block", "ATL-43", "--type", "decision", "--next", "Ask legal"],
				...["--owner", "dana", "--reason", reason],
			]);
		};
		block("No answer");
		await page.waitForSelector(`${line("Next by")} [data-edit]`);
		await page.click(`${line("Next by")} [data-edit]`);
		await page.waitForSelector('[data-picker="blocked"]:not([inert])');
		block("They said no");
		await shows(page, `${value("Blocked")}.includes("They said no")`);
		await page.fill('[data-picker="blocked"] [data-field="owner"] input', "sam");
		await page.keyboard.press("Enter");
		const conflict = '[data-properties] [data-conflict="blocked"]';
		await shows(page, `${text(`${conflict} [data-conflict-theirs]`)}.includes("They said no")`);
		expect(await js(page, text(`${conflict} [data-conflict-theirs]`))).toContain("dana");
		expect(await js(page, text(`${conflict} [data-conflict-yours]`))).toContain("No answer");
		expect(await js(page, text(`${conflict} [data-conflict-yours]`))).toContain("sam");
		const now = readFileSync(file, "utf8");
		expect(now).toMatch(/blocked_reason: "?They said no"?\n/);
		expect(now).toMatch(/blocked_owner: "?dana"?\n/);
	});
});
