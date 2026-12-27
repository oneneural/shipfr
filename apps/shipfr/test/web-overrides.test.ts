import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { openRecord } from "./issue-harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-329.5 (ADR 0026, Overrides): an override made in the terminal is listed on the issue page with its move, reason
// and the reasons it skipped, and the activity page says the move was by override, in a real browser (web-harness.ts)
// against the built binary and web build, in light and dark with axe (axe.ts). Screenshots go to SHIPFR_SHOTS when set.

const review$ = `document.querySelector('[data-review="ATL-42-r1"]')`;

async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

async function shot(page: Page, name: string): Promise<void> {
	const folder = process.env.SHIPFR_SHOTS;
	if (folder === undefined || folder === "") return;
	mkdirSync(folder, { recursive: true });
	await page.screenshot({ path: join(folder, `${name}.png`), fullPage: true });
}

describe.skipIf(browser === null)(
	"an override on the issue page and in activity (SHIP-329.5)",
	() => {
		it.each(["light", "dark"] as const)(
			"lists the override with its move, reason and skipped reasons, and says so in activity (%s)",
			async (colorScheme) => {
				const m = machine();
				const atlas = m.project("atlas");
				expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
				const used = shipfr(["workflow", "use", "software", "--map", "todo=ready"], atlas, m);
				expect(used.code, used.stderr).toBe(0);
				const moved = shipfr(
					["issue", "move", "ATL-42", "--to", "done", "--override", "--reason", "Shipped by hand."],
					atlas,
					m,
					{ SHIPFR_ACTOR: "dana" },
				);
				expect(moved.code, moved.stderr).toBe(0);

				const { address } = await startService(m);
				const open = JSON.parse(
					shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
				) as Envelope<WebOpen>;
				if (!open.ok) throw new Error(JSON.stringify(open.error));
				const context = await (browser as Browser).newContext({
					viewport: { width: 1440, height: 900 },
					colorScheme,
				});
				onTestFinished(() => context.close());
				const page = await context.newPage();
				const errors: string[] = [];
				page.on("pageerror", (error) => errors.push(error.message));
				await page.goto(open.data.url);
				await page.waitForSelector('[data-issue="ATL-42"]');

				// The issue page: the override among the reviews, verified, with what it did and why.
				await page.goto(`${address}/projects/ATL/issues/ATL-42`);
				await openRecord(page, "plan");
				expect(
					await js(page, `document.documentElement.classList.contains("dark")`),
					"the theme",
				).toBe(colorScheme === "dark");
				await shows(page, `${review$}?.dataset.reviewStanding === "verified"`);
				expect(
					await js<string>(page, `${review$}.querySelector("[data-review-move]").textContent`),
				).toBe("Ready to Done");
				const row = await js<string>(page, `${review$}.textContent`);
				expect(row).toContain("Override");
				expect(row).toContain("dana (cli)");
				expect(row).toContain("Shipped by hand.");
				expect(
					await js<string[]>(
						page,
						`[...${review$}.querySelectorAll("[data-review-skipped] li")].map((li) => li.textContent)`,
					),
				).toStrictEqual([
					"Ready can't move to Done: from Ready an issue moves to In Progress, Specification or Canceled",
				]);
				await page.locator("[data-plan-review]").scrollIntoViewIfNeeded();
				await shot(page, `override-issue-${colorScheme}`);
				await accessible(page, "the issue page");

				// The activity page: the move, by override, with the reason and the review.
				await page.goto(`${address}/projects/ATL/activity`);
				await page.waitForSelector('[data-activity-kind="issue.moved"]');
				expect(
					await js<string>(
						page,
						`document.querySelector('[data-activity-kind="issue.moved"]').textContent`,
					),
				).toContain("from Ready to Done by override: Shipped by hand. (ATL-42-r1)");
				await shot(page, `override-activity-${colorScheme}`);
				await accessible(page, "the activity page");
				expect(errors).toStrictEqual([]);
			},
		);
	},
);
