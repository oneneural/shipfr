import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, ConsoleMessage } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { GITHUB_TOKEN } from "./secret-values.ts";
import { shipfr, startService, until } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-346.4, ADR 0033: a write from the web app that would add a secret asks first. Cancel saves nothing; Save
// anyway sends the same write again with allow_secret. In both themes, against the built binary and web build.

/** Chrome's own console line for the refusal's HTTP 422, which no page code can stop. */
const refusedStatus = (text: string): boolean =>
	/the server responded with a status of 422/.test(text);

describe.skipIf(browser === null)("the web app's secret confirmation", () => {
	for (const colorScheme of ["light", "dark"] as const) {
		it(`asks before saving a title with a secret, in the ${colorScheme} theme`, async () => {
			const m = machine();
			const atlas = m.project("atlas");
			expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
			const { address } = await startService(m);
			const launched = JSON.parse(
				shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
			) as Envelope<WebOpen>;
			if (!launched.ok) throw new Error(JSON.stringify(launched.error));
			const context = await (browser as Browser).newContext({
				viewport: { width: 1440, height: 900 },
				colorScheme,
			});
			onTestFinished(() => context.close());
			const page = await context.newPage();
			const errors: string[] = [];
			page.on("console", (message: ConsoleMessage) => {
				if (message.type() === "error" && !refusedStatus(message.text()))
					errors.push(message.text());
			});
			page.on("pageerror", (error) => errors.push(error.message));
			await page.goto(launched.data.url);
			await page.waitForSelector('[data-issue="ATL-43"]');
			await page.goto(`${address}/projects/ATL/issues/ATL-43`);
			await page.waitForSelector("[data-issue-page] [data-edit-title-text]");
			const file = join(atlas, ".shipfr/issues/ATL-43-show-trip-dates-in-the-header.md");
			const before = readFileSync(file);
			const title = `Key ${GITHUB_TOKEN}`;

			// Cancel: nothing is saved, and the dialog says what it found and where, never the value.
			await page.click("[data-issue-page] [data-edit-title-text]");
			await page.fill("[data-issue-page] [data-edit-title]", title);
			await page.keyboard.press("Enter");
			await page.waitForSelector("[data-secret-confirm]");
			const dialog = await js<string>(
				page,
				`document.querySelector("[data-secret-confirm]").textContent`,
			);
			expect(dialog).toContain("This looks like a secret (GitHub token). Save it anyway?");
			expect(dialog).toContain(
				"line 6 of .shipfr/issues/ATL-43-show-trip-dates-in-the-header.md (title)",
			);
			expect(dialog).not.toContain(GITHUB_TOKEN);
			// WCAG 2.2 AA, contrast included, with the dialog open.
			const violations = (await axeViolations(page)).map(
				(v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`,
			);
			expect(violations).toStrictEqual([]);
			// Focus starts on Cancel, so a stray Enter saves nothing.
			expect(
				await js<boolean>(
					page,
					`document.activeElement?.hasAttribute("data-secret-cancel") === true`,
				),
			).toBe(true);
			await page.keyboard.press("Enter");
			await shows(page, `document.querySelector("[data-secret-confirm]") === null`);
			expect(readFileSync(file)).toStrictEqual(before);

			// Save anyway: the same write, allowed, and the activity log says so.
			await page.click("[data-issue-page] [data-edit-title-text]");
			await page.fill("[data-issue-page] [data-edit-title]", title);
			await page.keyboard.press("Enter");
			await page.waitForSelector("[data-secret-confirm]");
			await page.click("[data-secret-save]");
			await until(() => readFileSync(file, "utf8").includes(GITHUB_TOKEN));
			const activity = JSON.parse(shipfr(["activity", "--json"], atlas, m).stdout) as Envelope<{
				entries: { allow_secret: boolean }[];
			}>;
			if (!activity.ok) throw new Error(JSON.stringify(activity.error));
			expect(activity.data.entries[0]?.allow_secret).toBe(true);
			expect(errors).toStrictEqual([]);
		});
	}
});
