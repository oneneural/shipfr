import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, IssueCreate, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { openRecord } from "./issue-harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-329.6 (ADR 0026, Reopening): a move out of Done in a real browser (web-harness.ts) against the built binary and
// web build, in light and dark with axe (axe.ts). A card dragged out of Done and the issue page's status picker each
// write a `reopened` review made from the web, and say what the reopen did; the page then lists the reopen among the
// reviews and the evidence as stale. Every wait is an arrival check (`shows`). SHIPFR_SHOTS, when set, names a folder
// for screenshots.

function run<T>(m: Machine, cwd: string, args: readonly string[], actor = "dana"): T {
	const result = shipfr([...args, "--json"], cwd, m, { SHIPFR_ACTOR: actor });
	const envelope = JSON.parse(result.stdout) as Envelope<T>;
	if (!envelope.ok) throw new Error(`shipfr ${args.join(" ")}: ${JSON.stringify(envelope.error)}`);
	return envelope.data;
}

async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

async function shot(page: Page, name: string): Promise<void> {
	const folder = process.env.SHIPFR_SHOTS;
	if (folder === undefined || folder === "") return;
	mkdirSync(folder, { recursive: true });
	await page.screenshot({ path: join(folder, `${name}.png`) });
}

async function boxOf(page: Page, selector: string) {
	const found = await page.locator(selector).first().boundingBox();
	if (found === null) throw new Error(`nothing at ${selector}`);
	return found;
}

/** Holds the card with the mouse and drops it inside the column of `status`, below its header. */
async function dragTo(page: Page, ref: string, status: string): Promise<void> {
	const start = await boxOf(page, `[data-issue="${ref}"]`);
	const column = await boxOf(page, `[data-column="${status}"]`);
	await page.mouse.move(start.x + start.width / 2, start.y + 12);
	await page.mouse.down();
	await page.mouse.move(column.x + column.width / 2, column.y + 300, { steps: 10 });
	await page.mouse.up();
}

const moveNotice = (ref: string): string =>
	`document.querySelector('[data-move-notice="${ref}"] [data-edit-notice]')`;
const statusNotice = `document.querySelector('[data-issue-page] [data-edit-notice][data-field="status"]')`;
const statusValue = `document.querySelector('[data-issue-page] [data-edit="status"]')?.dataset.value`;

describe.skipIf(browser === null)("reopening from the browser (SHIP-329.6)", () => {
	it.each(["light", "dark"] as const)(
		"drags a card out of Done and picks a status out of Done, each saying what the reopen did (%s)",
		async (colorScheme) => {
			const m = machine();
			const atlas = m.project("atlas");
			expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
			const created = run<IssueCreate>(m, atlas, [
				"issue",
				"create",
				"--title",
				"Share a trip by link",
				"--ac",
				"A signed-out visitor opens the link",
				"--ac",
				"The owner revokes the link",
			]);
			const ref = created.issue.id ?? "";
			run(
				m,
				atlas,
				["issue", "evidence", ref, "--ac", "1,2", "--passed", "--source", "ci: run 812"],
				"ci",
			);
			run(m, atlas, ["issue", "move", ref, "--to", "done"]);
			// Evidence counts as stale only when recorded before the reopen's second.
			await new Promise((resolve) => setTimeout(resolve, 1100));
			const reviews = join(atlas, ".shipfr", "reviews");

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
			await page.waitForSelector(`[data-issue="${ref}"]`);
			expect(
				await js(page, `document.documentElement.classList.contains("dark")`),
				"the theme",
			).toBe(colorScheme === "dark");

			// The board: dragged out of Done into In Progress, it stays there and the notice says what the reopen did.
			await page.click('[data-layout="board"]');
			await page.waitForSelector(`[data-issue-board] [data-issue="${ref}"]`);
			await dragTo(page, ref, "in_progress");
			await shows(page, `${moveNotice(ref)}?.dataset.editNotice === "reopened"`);
			const onBoard = await js<string>(page, `${moveNotice(ref)}.textContent`);
			expect(onBoard).toContain(`Reopened ${ref}, moving it to In Progress: ${ref}-r1 records it.`);
			expect(onBoard).toContain(
				`${ref}-ev1 is now stale (reopened) and no longer counts: Done needs new evidence`,
			);
			expect(onBoard).toContain("The issue has no claim, and the reopen takes none");
			expect(onBoard).toContain("No record was edited or deleted");
			expect(onBoard).not.toContain("--override");
			await shows(
				page,
				`document.querySelector('[data-column="in_progress"] [data-issue="${ref}"]') !== null`,
			);
			await accessible(page, "the board's reopen notice");
			await shot(page, `reopen-board-${colorScheme}`);
			const r1 = readFileSync(join(reviews, `${ref}-r1.md`), "utf8");
			expect(r1).toContain("decision: reopened\n");
			expect(r1).toContain("via: web\n");

			// Done again from the CLI; the issue page's status picker reopens it once more.
			run(m, atlas, ["issue", "move", ref, "--to", "done"]);
			await page.goto(`${address}/projects/ATL/issues/${ref}`);
			await page.waitForSelector('[data-issue-page] [data-edit="status"]');
			await shows(page, `${statusValue} === "done"`);
			await page.click('[data-issue-page] [data-edit="status"]');
			await page.waitForSelector('[data-status-option="todo"]');
			await page.click('[data-status-option="todo"]');
			await shows(page, `${statusNotice}?.dataset.editNotice === "reopened"`);
			const onPage = await js<string>(page, `${statusNotice}.textContent`);
			expect(onPage).toContain(`Reopened ${ref}: ${ref}-r2 records it.`);
			expect(onPage).toContain("No record was edited or deleted");
			await shows(page, `${statusValue} === "todo"`);
			await accessible(page, "the status picker's reopen notice");
			await shot(page, `reopen-status-${colorScheme}`);

			// The page lists both reopens among the reviews, verified, and the evidence as stale.
			for (const record of ["plan", "evidence"]) await openRecord(page, record);
			await shows(page, `document.querySelector('[data-review="${ref}-r2"]') !== null`);
			expect(
				await js<string[]>(
					page,
					`[...document.querySelectorAll("[data-review]")].map((e) => e.dataset.review + " " + e.dataset.reviewStanding)`,
				),
			).toStrictEqual([`${ref}-r1 verified`, `${ref}-r2 verified`]);
			expect(
				await js<string>(page, `document.querySelector('[data-review="${ref}-r1"]').textContent`),
			).toContain("ReopenedDone to In Progress");
			expect(
				await js<string[]>(
					page,
					`[...document.querySelectorAll("[data-evidence-criterion]")].map((e) => e.dataset.evidenceCurrent + ":" + (e.querySelector("[data-evidence-stale]")?.dataset.evidenceStale ?? ""))`,
				),
			).toStrictEqual([`:${ref}-ev1`, `:${ref}-ev1`]);
			await page.locator("[data-reviews]").scrollIntoViewIfNeeded();
			await accessible(page, "the reviews and the stale evidence");
			await shot(page, `reopen-reviews-${colorScheme}`);
			expect(errors).toStrictEqual([]);
		},
	);
});
