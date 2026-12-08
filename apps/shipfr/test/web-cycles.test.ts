import type { CycleList, Envelope, IssueShow, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { PROCESS_TIMEOUT } from "../../../test/timeouts.ts";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// ADR 0031, "Cycles", in a real browser (web-harness.ts) against the built binary and web build. A project without
// cycles has no Cycles entry and G then C goes nowhere. With one, the Cycles view groups them by today's local date
// (the service's clock, so the dates here come from the real one) with progress and days left; New cycle follows the
// latest one, refuses an overlap with nothing written, and opens the new cycle; Move unfinished reports each issue; an
// issue's Cycle property puts it in a cycle; and axe finds nothing in light and dark.

type M = ReturnType<typeof machine>;

async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

function data<T>(m: M, cwd: string, args: readonly string[]): T {
	const run = shipfr([...args, "--json"], cwd, m, IN_ZONE);
	const envelope = JSON.parse(run.stdout) as Envelope<T>;
	if (!envelope.ok) throw new Error(run.stdout);
	return envelope.data;
}

/**
 * The time zone every process here runs in: the fixed `Etc/GMT` zone where it is about noon as the file loads, so
 * today's date (the service derives each cycle's phase from it) can't change while the test runs.
 */
const OFFSET = 12 - new Date().getUTCHours();
const ZONE = OFFSET >= 0 ? `Etc/GMT-${OFFSET}` : `Etc/GMT+${-OFFSET}`;
const IN_ZONE = { TZ: ZONE };

/** The date `days` from today in `ZONE`. */
function localDate(days: number): string {
	return new Date(Date.now() + OFFSET * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
}

const row = (id: string): string => `document.querySelector('[data-cycle-row="${id}"]')`;

describe.skipIf(browser === null)("cycles in the browser (ADR 0031)", () => {
	it.each(["light", "dark"] as const)(
		"shows no Cycles entry until a cycle exists, then lists, creates and moves unfinished issues (%s)",
		async (colorScheme) => {
			const m = machine();
			const atlas = m.project("atlas");
			expect(shipfr(["project", "add"], atlas, m, IN_ZONE).code).toBe(0);
			const { address } = await startService(m, IN_ZONE);
			const open = JSON.parse(
				shipfr(["open", "--no-browser", "--json"], atlas, m, IN_ZONE).stdout,
			) as Envelope<WebOpen>;
			if (!open.ok) throw new Error(JSON.stringify(open.error));
			const context = await (browser as Browser).newContext({
				viewport: { width: 1440, height: 900 },
				colorScheme,
				timezoneId: ZONE,
			});
			onTestFinished(() => context.close());
			const page = await context.newPage();
			const errors: string[] = [];
			page.on("pageerror", (error) => errors.push(error.message));
			onTestFinished(() => expect(errors, "page errors").toStrictEqual([]));
			await page.goto(open.data.url);
			await page.waitForSelector('[data-issue="ATL-42"]');
			expect(
				await js(page, `document.documentElement.classList.contains("dark")`),
				"the theme",
			).toBe(colorScheme === "dark");

			// No cycles: no Cycles entry, and G then C stays on the issues.
			await shows(page, `document.querySelector('[data-view="epics"]') !== null`);
			expect(await js(page, `document.querySelector('[data-view="cycles"]') === null`)).toBe(true);
			const before = page.url();
			await page.keyboard.press("g");
			await page.keyboard.press("c");
			expect(page.url()).toBe(before);
			expect(await js(page, `document.querySelector('[data-view="cycles"]') === null`)).toBe(true);

			// A past cycle from the CLI, holding ATL-42 (to do) and ATL-41 (done).
			const made = shipfr(
				[
					"cycle",
					"create",
					"--title",
					"Sprint 1",
					"--starts",
					localDate(-14),
					"--ends",
					localDate(-1),
				],
				atlas,
				m,
				IN_ZONE,
			);
			expect(made.code, made.stderr).toBe(0);
			for (const ref of ["ATL-42", "ATL-41"]) {
				const edit = shipfr(["issue", "edit", ref, "--cycle", "cycle-1"], atlas, m, IN_ZONE);
				expect(edit.code, edit.stderr).toBe(0);
			}

			// Now the entry shows, and G then C opens the Cycles view: cycle-1 is past, 1 of its 2 issues done.
			await page.reload();
			await page.waitForSelector('[data-view="cycles"]');
			await page.keyboard.press("g");
			await page.keyboard.press("c");
			await page.waitForURL(`${address}/projects/ATL/cycles`);
			await shows(
				page,
				`${row("cycle-1")}?.querySelector("[data-milestone-progress]")?.dataset.milestoneProgress === "1/2"`,
			);
			expect(
				await js(page, `${row("cycle-1")}.closest("[data-cycle-section]").dataset.cycleSection`),
			).toBe("past");
			expect(await js<string>(page, `${row("cycle-1")}.textContent`)).toContain("Sprint 1");
			await accessible(page, "the cycles list");

			// New cycle: filled in to follow cycle-1 (today, for 14 days), named, then opened as current.
			await page.click("[data-new-cycle]");
			await page.waitForSelector("[data-new-cycle-dialog] input[name=starts]");
			expect(await page.inputValue("[data-new-cycle-dialog] input[name=starts]")).toBe(
				localDate(0),
			);
			expect(await page.inputValue("[data-new-cycle-dialog] input[name=ends]")).toBe(localDate(13));
			await accessible(page, "the new-cycle dialog");
			await page.fill("[data-new-cycle-dialog] input[name=title]", "Sprint 2");
			await page.click("[data-new-cycle-submit]");
			await shows(page, `document.querySelector('[data-cycle-page="cycle-2"]') !== null`);
			const listed = data<CycleList>(m, atlas, ["cycle", "list"]).cycles;
			const current = listed.find((c) => c.id === "cycle-2");
			expect(current).toMatchObject({
				title: "Sprint 2",
				starts: localDate(0),
				ends: localDate(13),
				phase: "current",
				days_left: 14,
			});
			expect(page.url()).toBe(`${address}/projects/ATL/cycles/${current?.uid}`);
			expect(
				await js<string>(
					page,
					`document.querySelector("[data-cycle-page] [data-cycle-when]").textContent`,
				),
			).toContain("14 days left");
			await accessible(page, "a cycle's page");

			// An overlapping cycle is refused in the dialog, and nothing is written.
			await page.goto(`${address}/projects/ATL/cycles`);
			await page.click("[data-new-cycle]");
			await page.waitForSelector("[data-new-cycle-dialog] input[name=starts]");
			await page.fill("[data-new-cycle-dialog] input[name=starts]", localDate(10));
			await page.fill("[data-new-cycle-dialog] input[name=ends]", localDate(20));
			await page.click("[data-new-cycle-submit]");
			await shows(page, `document.querySelector("[data-new-cycle-problem]") !== null`);
			expect(
				await js<string>(page, `document.querySelector("[data-new-cycle-problem]").textContent`),
			).toContain("cycle-2");
			expect(data<CycleList>(m, atlas, ["cycle", "list"]).cycles).toHaveLength(2);
			await accessible(page, "an overlap refused");

			// The suggested dates follow cycle-2: an upcoming cycle-3.
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector("[data-new-cycle-dialog]") === null`);
			await page.click("[data-new-cycle]");
			await page.waitForSelector("[data-new-cycle-dialog] input[name=starts]");
			expect(await page.inputValue("[data-new-cycle-dialog] input[name=starts]")).toBe(
				localDate(14),
			);
			await page.click("[data-new-cycle-submit]");
			await shows(page, `document.querySelector('[data-cycle-page="cycle-3"]') !== null`);
			await page.goto(`${address}/projects/ATL/cycles`);
			await shows(page, `${row("cycle-3")} !== null`);
			expect(
				await js(
					page,
					`[...document.querySelectorAll("[data-cycle-section]")].map((s) => s.dataset.cycleSection)`,
				),
			).toStrictEqual(["current", "upcoming", "past"]);
			expect(
				await js<string>(page, `${row("cycle-3")}.querySelector("[data-cycle-when]").textContent`),
			).toBe("Starts in 14 days");

			// Move unfinished, from cycle-1's page: ATL-42 moves to the next cycle, cycle-2, reported by itself.
			await page.click('[data-cycle-row="cycle-1"]');
			await page.waitForSelector("[data-move-unfinished]");
			await page.click("[data-move-unfinished]");
			await shows(page, `document.querySelector("[data-move-unfinished-result]") !== null`);
			expect(
				await js(
					page,
					`[...document.querySelectorAll("[data-moved-issue]")].map((li) => [li.dataset.movedIssue, li.dataset.movedResult])`,
				),
			).toStrictEqual([["ATL-42", "changed"]]);
			expect(data<IssueShow>(m, atlas, ["issue", "show", "ATL-42"]).issue.cycle_uid).toBe(
				current?.uid,
			);
			expect(data<IssueShow>(m, atlas, ["issue", "show", "ATL-41"]).issue.cycle_uid).toBe(
				listed.find((c) => c.id === "cycle-1")?.uid,
			);
			await accessible(page, "the move-unfinished notice");

			// An issue's Cycle property puts it in cycle-3.
			await page.goto(`${address}/projects/ATL/issues/ATL-43`);
			await page.waitForSelector('[data-issue-page] [data-edit="cycle"]');
			expect(
				await js(
					page,
					`document.querySelector('[data-issue-page] [data-edit="cycle"]').dataset.value`,
				),
			).toBe("");
			await page.click('[data-issue-page] [data-edit="cycle"]');
			await page.click('[data-cycle-option="cycle-3"]');
			await shows(
				page,
				`document.querySelector('[data-issue-page] [data-edit="cycle"]')?.dataset.value === "cycle-3"`,
			);
			await shows(page, `document.querySelector('[data-cycle-link="cycle-3"]') !== null`);
			const third = data<CycleList>(m, atlas, ["cycle", "list"]).cycles.find(
				(c) => c.id === "cycle-3",
			);
			expect(data<IssueShow>(m, atlas, ["issue", "show", "ATL-43"]).issue.cycle_uid).toBe(
				third?.uid,
			);
			await accessible(page, "an issue's Cycle property");

			// The issue list filters by cycle, as the URL names it.
			await page.goto(`${address}/projects/ATL?cycle=cycle-2`);
			await page.waitForSelector('[data-issue="ATL-42"]');
			expect(await js(page, `document.querySelector('[data-issue="ATL-41"]') === null`)).toBe(true);
			expect(await js(page, `document.querySelector('[data-issue="ATL-43"]') === null`)).toBe(true);
		},
		// One long walk through the views, light and dark, each with six axe runs.
		2 * PROCESS_TIMEOUT,
	);
});
