import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, IssueCreate, IssueShow, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine, revisionIn } from "./harness.ts";
import { openRecord } from "./issue-harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-329.4 (ADR 0026, Gates): a workflow whose Done requires `plan_approval` and `observed_evidence`, in a real
// browser (web-harness.ts) against the built binary and web build, in light and dark with axe (axe.ts). A card dragged
// to Done and the issue page's status picker are refused with every reason and nothing is written; then a person's
// approval and observation, both from the page, let the move through. Every wait is an arrival check (`shows`).
// SHIPFR_SHOTS, when set, names a folder for screenshots of each refusal.

const AC1 = "A signed-out visitor opens the link";
const AC2 = "The owner revokes the link";
const REASONS = ["The plan has no approval", "AC-1 has no evidence", "AC-2 has no evidence"];

const GATED = `---
schema_version: 1
name: "Atlas gated"
states:
  - slug: todo
    label: "To Do"
    category: unstarted
    next: any
  - slug: in_progress
    label: "In Progress"
    category: started
    next: any
  - slug: review
    label: "Review"
    category: review
    next: any
  - slug: done
    label: "Done"
    category: done
    next: any
    requires: [plan_approval, observed_evidence]
  - slug: canceled
    label: "Canceled"
    category: canceled
    next: any
---
`;

/** Chrome's own console line for a refusal's HTTP status, which no page code can stop. */
const refusedStatus = (text: string): boolean =>
	/the server responded with a status of 4\d\d/.test(text) || text.includes("ERR_");

function run<T>(m: Machine, cwd: string, args: readonly string[]): T {
	const result = shipfr([...args, "--json"], cwd, m);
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

const moveNotice = (ref: string): string => `document.querySelector('[data-move-notice="${ref}"]')`;
const statusNotice = `document.querySelector('[data-issue-page] [data-edit-notice][data-field="status"]')`;
const statusValue = `document.querySelector('[data-issue-page] [data-edit="status"]')?.dataset.value`;
const criterion$ = (id: string): string =>
	`document.querySelector('[data-evidence-criterion="${id}"]')`;

describe.skipIf(browser === null)("Done's completion gates in the browser (SHIP-329.4)", () => {
	it.each(["light", "dark"] as const)(
		"refuses a drag to Done and the status picker with every reason, then moves once the plan is approved and observed (%s)",
		async (colorScheme) => {
			const m = machine();
			const atlas = m.project("atlas");
			expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
			mkdirSync(join(atlas, ".shipfr", "workflows"), { recursive: true });
			writeFileSync(join(atlas, ".shipfr", "workflows", "gated.md"), GATED);
			run(m, atlas, ["workflow", "use", "gated.md"]);
			const created = run<IssueCreate>(m, atlas, [
				"issue",
				"create",
				"--title",
				"Share a trip by link",
				"--status",
				"in_progress",
				"--ac",
				AC1,
				"--ac",
				AC2,
			]);
			const ref = created.issue.id ?? "";
			const file = join(atlas, created.issue.file);
			const plan = await m.run(
				[
					"issue",
					"note",
					ref,
					"--section",
					"plan",
					"--set",
					"--body-file",
					"-",
					"--expected-revision",
					await revisionIn(m, "issue", ref, atlas),
				],
				atlas,
				undefined,
				"1. Add a share token.\n2. Render the trip read-only.\n",
			);
			expect(plan.code, plan.stderr).toBe(0);
			const before = readFileSync(file, "utf8");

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
			page.on("console", (message) => {
				if (message.type() === "error") errors.push(message.text());
			});
			page.on("pageerror", (error) => errors.push(error.message));
			await page.goto(open.data.url);
			await page.waitForSelector(`[data-issue="${ref}"]`);
			expect(
				await js(page, `document.documentElement.classList.contains("dark")`),
				"the theme",
			).toBe(colorScheme === "dark");

			// The board: dropped on Done, the card goes back and the notice lists every reason.
			await page.click('[data-layout="board"]');
			await page.waitForSelector(`[data-issue-board] [data-issue="${ref}"]`);
			await dragTo(page, ref, "done");
			await shows(page, `${moveNotice(ref)} !== null`);
			const onBoard = await js<string>(page, `${moveNotice(ref)}.textContent`);
			expect(onBoard).toContain(`${ref} can't move from In Progress to Done`);
			for (const reason of REASONS) expect(onBoard).toContain(reason);
			await shows(
				page,
				`document.querySelector('[data-column="in_progress"] [data-issue="${ref}"]') !== null`,
			);
			await accessible(page, "the board's refusal");
			await shot(page, `done-gates-board-${colorScheme}`);
			expect(readFileSync(file, "utf8")).toBe(before);

			// The issue page's status picker: the same reasons.
			await page.goto(`${address}/projects/ATL/issues/${ref}`);
			await page.waitForSelector('[data-issue-page] [data-edit="status"]');
			await page.click('[data-issue-page] [data-edit="status"]');
			await page.waitForSelector('[data-status-option="done"]');
			await page.click('[data-status-option="done"]');
			await shows(page, `${statusNotice}?.dataset.editNotice === "refused"`);
			const onPage = await js<string>(page, `${statusNotice}.textContent`);
			for (const reason of REASONS) expect(onPage).toContain(reason);
			await shows(page, `${statusValue} === "in_progress"`);
			await accessible(page, "the status picker's refusal");
			await shot(page, `done-gates-status-${colorScheme}`);
			expect(readFileSync(file, "utf8")).toBe(before);

			// A person approves the plan and records what they saw for both criteria, from the page.
			await openRecord(page, "plan");
			await page.click("[data-plan-approve]");
			await page.waitForSelector('[data-plan-confirm="approved"]');
			await page.click("[data-plan-confirm-send]");
			await shows(
				page,
				`document.querySelector('[data-plan-review]').dataset.planState === "approved"`,
			);
			await openRecord(page, "evidence");
			await page.click("[data-evidence-observe]");
			await page.waitForSelector("[data-evidence-form]");
			await page.check('[data-evidence-pick="AC-1"]');
			await page.check('[data-evidence-pick="AC-2"]');
			await page.check('[data-evidence-outcome-pick="passed"]');
			await page.fill("[data-evidence-source]", "Opened a link signed out, then revoked it");
			await page.click("[data-evidence-send]");
			await shows(page, `${criterion$("AC-2")}?.dataset.evidenceCurrent === "${ref}-ev1"`);

			// Now Done takes it.
			await page.click('[data-issue-page] [data-edit="status"]');
			await page.waitForSelector('[data-status-option="done"]');
			await page.click('[data-status-option="done"]');
			await shows(page, `${statusValue} === "done"`);
			const shown = run<IssueShow>(m, atlas, ["issue", "show", ref]);
			expect(shown.issue.status).toBe("done");
			await accessible(page, "the issue in Done");
			expect(errors.filter((line) => !refusedStatus(line))).toStrictEqual([]);
		},
	);
});
