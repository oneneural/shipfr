import type { WebOpen } from "@shipfr/contracts";
import type { Browser } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine, success } from "./harness.ts";
import { reviewed, shareReviews } from "./pulled-reviews.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-710, ADR 0026's amendment: what a person sees on the issue's page when a real `git pull` took away the changes they
// asked for there. The page says which review is missing, and one Approve decides again.

const PANEL = "document.querySelector('[data-plan-review]')";
const NOTICE = `${PANEL}?.querySelector('[data-plan-notice="missing"]')`;

describe.skipIf(browser === null)("a review a pull took away, on the issue's page", () => {
	it.each(["light", "dark"] as const)("is named, and decided again (%s)", async (colorScheme) => {
		const m = machine();
		const atlas = m.project("atlas");
		await reviewed(m, atlas);
		const { address } = await startService(m);
		const open = success<WebOpen>({
			...shipfr(["open", "--no-browser", "--json"], atlas, m),
			code: 0,
		}).data;
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
			colorScheme,
		});
		onTestFinished(() => context.close());
		const page = await context.newPage();
		const state = (is: string) => shows(page, `${PANEL}?.dataset.planState === "${is}"`);
		const load = async (): Promise<void> => {
			await page.goto(`${address}/projects/ATL/issues/ATL-41`);
			await shows(page, `document.querySelector("[data-record-review], [data-plan-review]")`);
		};
		await page.goto(open.url);
		await load();
		await page.click("[data-record-review]");
		await state("unreviewed");
		await page.click("[data-plan-approve]");
		await page.click("[data-plan-confirm-send]");
		await state("approved");
		await page.click("[data-plan-request-changes]");
		await page.fill("[data-plan-reason]", "Keep the old table");
		await page.click("[data-plan-confirm-send]");
		await state("changes_requested");

		const theirs = shareReviews(m, atlas);
		theirs.remove("reviews/ATL-41-r2.md");
		theirs.pull();
		await load();
		// The record's line says it, and asks for a review.
		await shows(page, `document.querySelector("[data-record-review]")`);
		expect(await js<string>(page, "document.body.innerText")).toContain(
			"1 review missing or altered",
		);
		await page.click("[data-record-review]");
		await state("changes_requested");
		await shows(page, NOTICE);
		const notice = await js<string>(page, `${NOTICE}.textContent`);
		expect(notice).toMatch(
			/requested changes to the plan \(ATL-41-r2\), and the file of that review is missing here\. The plan stays at changes requested until a person decides again\. Decide again with Approve or Request changes\./,
		);
		const found = await axeViolations(page);
		expect(
			found.map((v) => `${v.impact} ${v.rule}: ${v.targets.join(", ")}`),
			"a missing review",
		).toStrictEqual([]);

		await page.click("[data-plan-approve]");
		await page.click("[data-plan-confirm-send]");
		await state("approved");
		expect(await js<boolean>(page, `${NOTICE} == null`)).toBe(true);
	});
});
