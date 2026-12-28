import type { IssueClaim, WebOpen } from "@shipfr/contracts";
import type { Browser } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine, success } from "./harness.ts";
import { shareReviews } from "./pulled-reviews.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-749, ADR 0030's amendment: what a person sees on the issue's page when a real `git pull` took away the cancel they
// gave there, or altered it. It still waits, the page says what became of its file, and Withdraw ends it for good.

const C1 = "controls/ATL-43-e1-c1.md";
const ROW = `document.querySelector('[data-control="ATL-43-e1-c1"]')`;
const LINE = `${ROW}?.querySelector("[data-control-missing]")`;

describe.skipIf(browser === null)("a cancel a pull took away, on the issue's page", () => {
	it.each([
		["light", "missing", "is missing here"],
		["dark", "altered", "has been altered"],
	] as const)(
		"still waits, and is withdrawn there (%s, %s)",
		async (colorScheme, problem, words) => {
			const m = machine();
			const atlas = m.project("atlas");
			const run = (...args: string[]) => {
				const ran = shipfr([...args, "--json"], atlas, m, {
					SHIPFR_ACTOR: "claude-1",
					SHIPFR_RUNNER: "herdr",
					SHIPFR_RUNNER_CONTROLS: "cancel,retry",
				});
				return { ...ran, code: ran.code ?? 1 };
			};
			expect(run("project", "add").code).toBe(0);
			const { address } = await startService(m);
			success<IssueClaim>(run("issue", "claim", "ATL-43", "--start"));
			const open = success<WebOpen>(run("open", "--no-browser")).data;
			const context = await (browser as Browser).newContext({
				viewport: { width: 1440, height: 900 },
				colorScheme,
			});
			onTestFinished(() => context.close());
			const page = await context.newPage();
			const state = (is: string) => shows(page, `${ROW}?.dataset.controlState === "${is}"`);
			await page.goto(open.url);
			await page.goto(`${address}/projects/ATL/issues/ATL-43`);
			await page.click('[data-control-button="cancel"]');
			await page.fill('[data-control-form="cancel"] textarea', "It deletes the wrong folder");
			await page.click("[data-control-submit]");
			await state("pending");
			expect(await js<string>(page, `${ROW}.textContent`)).toContain("It deletes the wrong folder");

			const theirs = shareReviews(m, atlas);
			if (problem === "missing") theirs.remove(C1);
			else theirs.put(C1, theirs.read(C1).replace("It deletes the wrong folder", "MADE UP"));
			theirs.pull();
			await page.reload();
			await shows(page, LINE);
			await state("pending");
			expect(await js<string>(page, `${LINE}.textContent`)).toBe(
				`The file of this cancel ${words}, so ShipFR can't say why it was asked. It still asks until it is answered or you withdraw it.`,
			);
			expect(await js<string>(page, `${ROW}.textContent`)).toContain("Asked by");
			const quoted = `${ROW}.querySelector("[data-control-file-text] blockquote")?.textContent ?? null`;
			expect(await js<string | null>(page, quoted)).toBe(problem === "missing" ? null : "MADE UP");
			const found = await axeViolations(page);
			expect(
				found.map((v) => `${v.impact} ${v.rule}: ${v.targets.join(", ")}`),
				"a missing cancel",
			).toStrictEqual([]);

			await page.click(`[data-control="ATL-43-e1-c1"] [data-control-withdraw]`);
			// Withdrawn, one without a file is no longer listed, and another cancel can be asked.
			if (problem === "missing") await shows(page, `${ROW} === null`);
			else await state("withdrawn");
			await shows(page, `document.querySelector('[data-control-button="cancel"]')`);
		},
	);
});
