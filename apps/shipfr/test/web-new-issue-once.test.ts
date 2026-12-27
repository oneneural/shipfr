import type { IssueList } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { at } from "./fields-harness.ts";
import {
	FORM,
	inField,
	inForm,
	loseCreates,
	type NewIssue,
	openForm,
	openList,
} from "./new-issue-harness.ts";
import { shipfr } from "./service-harness.ts";
import { data } from "./unsaved-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-430.2: one draft makes one issue, in a real browser: two quick presses, Enter held down, a lost answer, and a key
// whose write stopped half way.

const gone = `${at("[data-new-issue-dialog]")} === null`;
const error = (kind: string): string => `${at(`[data-create-error="${kind}"]`)} !== null`;
const titles = ({ m, atlas }: NewIssue, starts: string): string[] =>
	data<IssueList>(shipfr(["issue", "list", "--json"], atlas, m))
		.issues.map(({ title }) => title ?? "")
		.filter((title) => title.startsWith(starts))
		.sort();
const keys = (sent: readonly { readonly key: string }[]): number =>
	new Set(sent.map(({ key }) => key)).size;

describe.skipIf(browser === null)("one draft makes one issue", () => {
	it("for two quick presses, by key and by mouse, and for a key held down", async () => {
		const atlas = await openList();
		const { page, written } = atlas;
		const sent = await loseCreates(page, () => false);
		await openForm(page);
		await page.keyboard.type("Twice by key");
		await js(
			page,
			`(() => {
				const field = document.querySelector("${inForm("[data-new-title]")}");
				const press = (repeat) => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true, repeat }));
				press(false); press(false); press(true); press(true);
			})()`,
		);
		await written("ATL-44");
		await shows(page, gone);
		await openForm(page);
		await page.keyboard.type("Twice by mouse");
		await page.dblclick(inForm("[data-new-create]"));
		await written("ATL-45");
		await shows(page, gone);
		expect(titles(atlas, "Twice")).toStrictEqual(["Twice by key", "Twice by mouse"]);
		expect(sent).toHaveLength(2);
	});

	it("when the answer was lost and the same is sent again", async () => {
		const atlas = await openList();
		const { page } = atlas;
		let losing = true;
		const sent = await loseCreates(page, () => losing);
		await openForm(page);
		await page.keyboard.type("Lost and found");
		await page.keyboard.press("ControlOrMeta+Enter");
		await shows(page, error("unsure"));
		expect(await js(page, `${at(inForm("[data-new-title]"))}.value`)).toBe("Lost and found");
		losing = false;
		await page.keyboard.press("ControlOrMeta+Enter");
		await shows(page, gone);
		await shows(page, `${at('[data-issue="ATL-44"]')}?.dataset.selected === ""`);
		expect(titles(atlas, "Lost")).toStrictEqual(["Lost and found"]);
		expect(keys(sent)).toBe(1);
	});

	it("when the lost draft was changed: says which issue it made, and makes this one only when asked", async () => {
		const atlas = await openList();
		const { page } = atlas;
		let losing = true;
		await loseCreates(page, () => losing);
		// The row's own lost create goes along to the form, so it isn't made again there.
		await page.keyboard.press("c");
		await page.waitForSelector("[data-create-title]");
		await page.keyboard.type("Changed");
		await page.keyboard.press("Enter");
		await shows(page, error("unsure"));
		losing = false;
		await page.focus("[data-create-title]");
		await page.keyboard.press("Shift+Enter");
		await page.waitForSelector(FORM);
		await page.keyboard.type(" since");
		await page.keyboard.press("ControlOrMeta+Enter");
		await shows(page, error("earlier"));
		await shows(page, `${at(inForm("[data-create-look]"))}?.textContent === "Open ATL-44"`);
		expect(titles(atlas, "Changed")).toStrictEqual(["Changed"]);
		// Focus is on the link, so a stray Enter makes no second issue.
		await shows(page, inField("[data-create-look]"));
		await page.click(inForm("[data-create-again]"));
		await shows(page, gone);
		expect(titles(atlas, "Changed")).toStrictEqual(["Changed", "Changed since"]);
	});

	it.each(["row", "form"] as const)(
		"and isn't stuck on a key whose write stopped half way (%s)",
		async (from) => {
			const atlas = await openList();
			const { page } = atlas;
			let stopped = true;
			await page.route("**/v1/createIssue", (route) =>
				stopped
					? route.fulfill({
							status: 409,
							contentType: "application/json",
							headers: { "ShipFR-API-Version": "1.6" },
							body: JSON.stringify({
								ok: false,
								error: { code: "conflict.idempotency_pending", message: "Stopped." },
							}),
						})
					: route.continue(),
			);
			if (from === "row") {
				await page.keyboard.press("c");
				await page.waitForSelector("[data-create-title]");
			} else await openForm(page);
			const send = from === "row" ? "Enter" : "ControlOrMeta+Enter";
			await page.keyboard.type("Stopped half way");
			await page.keyboard.press(send);
			await shows(page, error("unsure"));
			await shows(page, `${at("[data-create-look]")}?.target === "_blank"`);
			stopped = false;
			await page.click("[data-create-again]");
			await shows(page, `${at('[data-issue="ATL-44"]')}?.dataset.selected === ""`);
			expect(titles(atlas, "Stopped")).toStrictEqual(["Stopped half way"]);
		},
	);
});
