import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ATL_43, addByMouse as add, at, focused, holds, open, UID_41 } from "./fields-harness.ts";
import { accessible } from "./issue-harness.ts";
import { browser, shows } from "./web-harness.ts";

// SHIP-430.1: an edit the service refused only because it couldn't check who called (SHIP-564) keeps what was typed,
// to send again.

const line = (label: string): string => `[data-properties] [data-property="${label}"]`;
const text = (selector: string): string => `(${at(selector)}?.textContent ?? "")`;

describe.skipIf(browser === null)("an edit refused only for now (SHIP-430.1, SHIP-564)", () => {
	const UNCHECKED =
		"ShipFR couldn't check who is calling, so it refused the call. Nothing was read or changed.";
	const kept = (label: string): string => text(`${line(label)} [data-kept]`);

	it("keeps what was typed beside the service's own words, and sends it again when asked", async () => {
		const { page, atlas } = await open("page");
		const file = join(atlas, ATL_43);
		const before = readFileSync(file, "utf8");
		await page.clock.install();
		await page.route("**/v1/editIssue", (route) =>
			route.fulfill({
				status: 403,
				contentType: "application/json",
				body: JSON.stringify({
					ok: false,
					error: {
						code: "service.refused",
						message: UNCHECKED,
						details: { reason: "owner_unchecked" },
					},
				}),
			}),
		);
		await add(page, "blocked");
		await page.selectOption('[data-picker="blocked"] select', "external");
		await page.fill('[data-picker="blocked"] [data-field="reason"] input', "The API is down");
		await page.fill('[data-picker="blocked"] [data-field="next"] input', "Wait for them");
		await page.keyboard.press("Enter");
		await shows(
			page,
			`${text(`${line("Blocked")} [data-edit-notice]`)}.includes(${JSON.stringify(UNCHECKED)})`,
		);
		// Another field and a link refused after it leave it there, and so does the time a notice stays.
		await add(page, "due");
		await page.fill('[data-picker="due"] input', "2026-12-31");
		await page.keyboard.press("Enter");
		await shows(page, `${kept("Due")}.includes("2026-12-31")`);
		await add(page, "waits");
		await page.keyboard.type("ATL-41");
		await page.keyboard.press("Enter");
		await shows(
			page,
			`${text(`${line("Waits on")} [data-link-notice]`)}.includes(${JSON.stringify(UNCHECKED)})`,
		);
		await shows(page, `${kept("Waits on")}.includes("ATL-41")`);
		await page.clock.fastForward(9_000);
		await shows(
			page,
			`["The API is down", "Wait for them"].every((part) => ${kept("Blocked")}.includes(part))`,
		);
		await shows(page, `${kept("Due")} !== "" && ${kept("Waits on")} !== ""`);
		expect(readFileSync(file, "utf8")).toBe(before);

		for (const colorScheme of ["light", "dark"] as const) {
			await page.emulateMedia({ colorScheme });
			await shows(
				page,
				`document.documentElement.classList.contains("dark") === ${colorScheme === "dark"}`,
			);
			await shows(page, `!document.getAnimations().some((each) => each instanceof CSSTransition)`);
			await accessible(page, `kept, ${colorScheme}`);
		}

		// Going elsewhere would drop it, so the page asks first, as for any text not saved.
		await page.click(
			'[data-issue-page] a[href^="/projects/ATL?"], [data-issue-page] a[href="/projects/ATL"]',
		);
		await page.waitForSelector("[data-unsaved-leave]");
		await page.keyboard.press("Escape");

		await page.unroute("**/v1/editIssue");
		for (const label of ["Blocked", "Due", "Waits on"]) {
			await page.focus(`${line(label)} [data-try-again]`);
			await page.keyboard.press("Enter");
			await shows(page, `${at(`${line(label)} [data-kept]`)} === null`);
			await shows(page, focused(`${line(label)} [data-edit]`));
		}
		await holds(file, 'blocked_reason: "The API is down"');
		await holds(file, "2026-12-31");
		await holds(file, UID_41);
	});
});
