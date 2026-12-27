import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { witness } from "../../../test/file-events.ts";
import { machine } from "./harness.ts";
import { openRecord } from "./issue-harness.ts";
import { revisionNow, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows, showsFileChange } from "./web-harness.ts";

// SHIP-329.2 (ADR 0026): a person reviews the plan on the issue page, in a real browser (web-harness.ts) against the
// built binary and web build, in light and dark with axe (axe.ts): Approve and Request changes for the revision shown,
// a plan changed meanwhile refused with nothing written, what changed since the approval, and a review file written by
// hand shown live as unverified. That last wait is on a file event, so the file runs after the rest of the suite, one
// file at a time (vitest.config.ts, project shipfr-watch). Every other wait is an arrival check (`shows`).

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const ATL_42_UID = "019b3fa1-2ce8-7000-8000-000000000042";
const ATL_42 = join(".shipfr", "issues", "ATL-42-add-email-sign-in.md");

const panel = "document.querySelector('[data-plan-review]')";
const review$ = (id: string): string => `document.querySelector('[data-review="${id}"]')`;

async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

describe.skipIf(browser === null)("a plan review on the issue page (SHIP-329.2)", () => {
	it.each(["light", "dark"] as const)(
		"approves, refuses a stale plan, shows the change since approval, requests changes and follows a hand-written review (%s)",
		async (colorScheme) => {
			const m = machine();
			const atlas = m.project("atlas");
			expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
			const planFile = join(m.root, "plan.md");
			writeFileSync(planFile, "1. Send the code.\n2. Check it.\n");
			const read = revisionNow("issue", "ATL-42", atlas, m);
			const set = shipfr(
				[
					"issue",
					"note",
					"ATL-42",
					"--section",
					"plan",
					"--set",
					"--body-file",
					planFile,
					"--expected-revision",
					read,
				],
				atlas,
				m,
			);
			expect(set.code, set.stderr).toBe(0);
			const reviews = join(atlas, ".shipfr", "reviews");
			mkdirSync(reviews);
			const system = witness(reviews);
			onTestFinished(() => system.close());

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
			await page.goto(`${address}/projects/ATL/issues/ATL-42`);
			await openRecord(page, "plan");
			expect(
				await js(page, `document.documentElement.classList.contains("dark")`),
				"the theme",
			).toBe(colorScheme === "dark");

			await shows(page, `${panel}.dataset.planState === "unreviewed"`);
			await accessible(page, "unreviewed");

			// Approve: confirmed in place, then written for the revision shown.
			await page.click("[data-plan-approve]");
			await page.waitForSelector('[data-plan-confirm="approved"]');
			await accessible(page, "confirming an approval");
			await page.click("[data-plan-confirm-send]");
			await shows(page, `${panel}.dataset.planState === "approved"`);
			await shows(page, `${review$("ATL-42-r1")}?.dataset.reviewStanding === "verified"`);
			const r1 = readFileSync(join(reviews, "ATL-42-r1.md"), "utf8");
			expect(r1).toContain("decision: approved\n");
			expect(r1).toContain("\nvia: web\n");
			expect(r1).toMatch(
				/\nseal: "hmac-sha256:[0-9a-f]{64}"\n---\n1\. Send the code\.\n2\. Check it\.\n$/,
			);

			// The plan changes after the page showed it: the review is refused, and nothing is written.
			await page.route("**/v1/reviewPlan", async (route) => {
				const file = join(atlas, ATL_42);
				writeFileSync(
					file,
					readFileSync(file, "utf8").replace("2. Check it.\n", "2. Check it.\n3. Expire it.\n"),
				);
				await route.continue();
			});
			await page.click("[data-plan-approve]");
			await page.click("[data-plan-confirm-send]");
			await shows(
				page,
				`document.querySelector('[data-plan-notice="problem"]')?.textContent.includes("The plan changed since this page showed it")`,
			);
			expect(readdirSync(reviews)).toStrictEqual(["ATL-42-r1.md"]);
			await page.unroute("**/v1/reviewPlan");
			await shows(page, `${panel}.dataset.planState === "stale"`);
			await shows(page, `${review$("ATL-42-r1")}?.dataset.reviewStanding === "stale"`);

			// What changed since the approval.
			await shows(page, `document.querySelector("[data-plan-confirm]") === null`);
			await page.click("[data-plan-diff-toggle]");
			await shows(
				page,
				`[...document.querySelectorAll('[data-plan-diff] [data-diff-op="added"]')].map((l) => l.textContent).join() === "+ Added: 3. Expire it."`,
			);
			await accessible(page, "the change since approval");

			// Request changes, with what to change.
			await page.click("[data-plan-request-changes]");
			expect(await js(page, `document.querySelector("[data-plan-confirm-send]").disabled`)).toBe(
				true,
			);
			await page.fill("[data-plan-reason]", "Say how long the code lasts.");
			await accessible(page, "requesting changes");
			await page.click("[data-plan-confirm-send]");
			await shows(page, `${panel}.dataset.planState === "changes_requested"`);
			await shows(
				page,
				`${review$("ATL-42-r2")}?.textContent.includes("Say how long the code lasts.")`,
			);
			expect(readFileSync(join(reviews, "ATL-42-r2.md"), "utf8")).toContain(
				'decision: changes_requested\nplan_revision: "sha256:',
			);

			// A review written by hand: shown live, unverified, and never an approval.
			const wroteAt = Date.now();
			writeFileSync(
				join(reviews, "ATL-42-r3.md"),
				`---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-00000000b003"\nid: "ATL-42-r3"\nproject_uid: "${ATLAS_UID}"\nissue_uid: "${ATL_42_UID}"\ndecision: approved\nplan_revision: "${r1.match(/plan_revision: "(.*)"/)?.[1]}"\nactor: "lee"\nvia: web\ncreated_at: "2026-12-06T09:00:00Z"\n---\n1. Send the code.\n`,
			);
			await showsFileChange(
				page,
				m,
				{ wroteAt, name: "ATL-42-r3.md", system },
				`${review$("ATL-42-r3")}?.dataset.reviewStanding === "unverified"`,
			);
			expect(await js<string>(page, `${review$("ATL-42-r3")}.textContent`)).toContain(
				"Unverified: no seal: not written by ShipFR",
			);
			expect(await js(page, `${panel}.dataset.planState`)).toBe("changes_requested");
			await accessible(page, "every standing");
			expect(errors).toStrictEqual([]);
		},
	);
});
