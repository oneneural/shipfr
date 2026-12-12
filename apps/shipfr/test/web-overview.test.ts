import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-299.5: a project's goals, status and recent progress on its Overview, in a real browser (web-harness.ts),
// against the built binary and web build. Goals are its open milestones, Status its issues' counts by state with blocked
// and claimed, Recent progress the issues done last and the other latest changes; each opens what it names, the page
// follows the CLI's changes live, and all of it works from the keyboard. Every change after the service starts is
// ShipFR's own, so no test waits for a file event.

interface Opened {
	readonly m: Machine;
	readonly atlas: string;
	readonly openAt: (path: string) => Promise<Page>;
	readonly run: (folder: string, args: readonly string[], env?: Record<string, string>) => string;
}

/**
 * Atlas (the fixture: ATL-43 To Do, ATL-42 To Do and blocked, ATL-31 In Progress, ATL-9 Review, ATL-41 Done), with
 * m-1 Email sign-in (open, due 2026-12-20, ATL-42 and ATL-41 under it), m-2 Trip page (marked done) and ATL-31 claimed
 * by dana; and Studio, in the home, with no milestone and no issue.
 */
async function openAtlas(): Promise<Opened> {
	const m = machine();
	const run = (
		folder: string,
		args: readonly string[],
		env: Record<string, string> = {},
	): string => {
		const out = shipfr(args, folder, m, env);
		if (out.code !== 0) throw new Error(`${args.join(" ")}: ${out.stdout}${out.stderr}`);
		return out.stdout;
	};
	const atlas = m.project("atlas");
	run(atlas, ["project", "add"]);
	run(atlas, ["milestone", "create", "--title", "Email sign-in", "--due", "2026-12-20"]);
	run(atlas, ["milestone", "create", "--title", "Trip page", "--status", "done"]);
	run(atlas, ["issue", "edit", "ATL-42", "--milestone", "m-1"]);
	run(atlas, ["issue", "edit", "ATL-41", "--milestone", "m-1"]);
	run(atlas, ["issue", "claim", "ATL-31"], { SHIPFR_ACTOR: "dana" });
	run(m.home, ["project", "create", "STU", "--name", "Studio"]);
	await startService(m);
	const openAt = async (path: string): Promise<Page> => {
		const link = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], m.home, m).stdout,
		) as Envelope<WebOpen>;
		if (!link.ok) throw new Error(JSON.stringify(link.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
		});
		onTestFinished(() => context.close());
		const page = await context.newPage();
		await page.goto(link.data.url);
		await page.waitForSelector("[data-view-title]");
		await page.goto(`${new URL(page.url()).origin}${path}`);
		return page;
	};
	return { m, atlas, openAt, run };
}

const goals = `[...document.querySelectorAll("[data-goal]")].map((row) => row.dataset.goal)`;
const progressRows = (kind: string): string =>
	`[...document.querySelectorAll('[data-progress="${kind}"] [data-progress-row]')].map((row) => row.dataset.progressRow)`;
const counts = `Object.fromEntries([...document.querySelectorAll("[data-status-count]")].map((each) => [each.dataset.statusCount, Number(each.querySelector("[data-count]").textContent)]))`;
const listRows = `[...document.querySelectorAll("[data-issue-list] [data-issue]")].map((row) => row.dataset.issue)`;
const focused = `(document.activeElement?.dataset?.statusCount ?? document.activeElement?.dataset?.goal ?? document.activeElement?.dataset?.progressRow ?? null)`;

describe.skipIf(browser === null)(
	"the project overview's goals, status and progress (SHIP-299.5)",
	() => {
		it("shows the open milestones, the counts by state, blocked and claimed, and the latest progress", async () => {
			const w = await openAtlas();
			const page = await w.openAt("/projects/ATL/overview");
			await shows(page, `document.querySelectorAll("[data-goal]").length > 0`);
			// m-2 is marked done, so only m-1 is a goal: its progress (ATL-41 done of two) and due date.
			expect(await js(page, goals)).toStrictEqual(["m-1"]);
			expect(await js(page, `document.querySelector('[data-goal="m-1"]').textContent`)).toContain(
				"Email sign-in",
			);
			expect(
				await js(
					page,
					`document.querySelector('[data-goal="m-1"] [data-milestone-progress]').dataset.milestoneProgress`,
				),
			).toBe("1/2");
			expect(
				await js(page, `document.querySelector('[data-goal="m-1"] [data-goal-due]').textContent`),
			).toBe("Due 2026-12-20");
			await shows(page, `document.querySelector("[data-status-counts]") !== null`);
			expect(await js(page, counts)).toStrictEqual({
				todo: 2,
				in_progress: 1,
				review: 1,
				done: 1,
				canceled: 0,
				blocked: 1,
				claimed: 1,
			});
			// The issues done last, then the rest: ATL-41 is the one done; the edits and the claim's write came last.
			expect(await js(page, progressRows("done"))).toStrictEqual(["ATL-41"]);
			const changed = await js<string[]>(page, progressRows("changed"));
			expect(changed).toHaveLength(4);
			expect(changed[0]).toBe("ATL-42");
			// Each opens what it names.
			await page.click('[data-goal="m-1"]');
			await page.waitForURL(/\/projects\/ATL\/milestones\/m-1$/);
			await page.goBack();
			await page.click('[data-progress-row="ATL-41"]');
			await page.waitForURL(/\/projects\/ATL\/issues\/ATL-41$/);
			await page.goBack();
			await page.click('[data-status-count="todo"]');
			await page.waitForURL(/\/projects\/ATL\?state=todo$/);
			await shows(page, `${listRows}.length === 2`);
			expect((await js<string[]>(page, listRows)).sort()).toStrictEqual(["ATL-42", "ATL-43"]);
			await page.goBack();
			await page.click('[data-status-count="blocked"]');
			await page.waitForURL(/\/projects\/ATL\/blocked$/);
			await shows(page, `JSON.stringify(${listRows}) === '["ATL-42"]'`);
			await page.goBack();
			await page.click('[data-status-count="claimed"]');
			await page.waitForURL(/\/projects\/ATL\?claimed=yes$/);
			await shows(page, `JSON.stringify(${listRows}) === '["ATL-31"]'`);
			expect(
				await js(
					page,
					`[...document.querySelectorAll("[data-filter-chip]")].map((each) => each.textContent)`,
				),
			).toStrictEqual(["Claimed"]);
		});

		it("says plainly when a project has no milestones and no issues", async () => {
			const w = await openAtlas();
			const page = await w.openAt("/projects/STU/overview");
			await shows(page, `document.querySelector("[data-goals-empty]") !== null`);
			expect(await js(page, `document.querySelector("[data-goals-empty]").textContent`)).toContain(
				"No milestones yet",
			);
			// The progress is the project's issues, a read of its own that can land after the milestones (SHIP-364.19).
			await shows(page, `document.querySelector("[data-progress-empty]") !== null`);
			// Once m-1 is done in Atlas, it has milestones but none open, and says that.
			w.run(w.atlas, ["milestone", "edit", "m-1", "--status", "done"]);
			await page.goto(new URL("/projects/ATL/overview", page.url()).href);
			await shows(
				page,
				`document.querySelector("[data-goals-empty]")?.textContent.includes("All 2 are marked done") === true`,
			);
		});

		it("follows the CLI's changes without a reload: a move and a new milestone", async () => {
			const w = await openAtlas();
			const page = await w.openAt("/projects/ATL/overview");
			await shows(page, `document.querySelector("[data-status-counts]") !== null`);
			// A mark on this page: still there at the end means no reload.
			await js(page, "window.kept = true");
			w.run(w.atlas, ["issue", "move", "ATL-43", "--to", "done"]);
			await shows(page, `JSON.stringify(${progressRows("done")}) === '["ATL-43","ATL-41"]'`);
			expect(await js(page, counts)).toMatchObject({ todo: 1, done: 2 });
			w.run(w.atlas, ["milestone", "create", "--title", "Offline trips", "--due", "2027-01-15"]);
			await shows(page, `JSON.stringify(${goals}) === '["m-1","m-3"]'`);
			w.run(w.atlas, ["issue", "release", "ATL-31"], { SHIPFR_ACTOR: "dana" });
			await shows(page, `${counts}.claimed === 0`);
			// The same page all along: no reload.
			expect(await js(page, `window.kept === true`)).toBe(true);
		});

		it("works from the keyboard: G then O opens it, Tab reaches each count and row, Enter opens it", async () => {
			const w = await openAtlas();
			const page = await w.openAt("/projects/ATL");
			await page.waitForSelector("[data-issue-list] [data-issue]");
			await page.keyboard.press("g");
			await page.keyboard.press("o");
			await page.waitForURL(/\/projects\/ATL\/overview$/);
			await shows(
				page,
				`document.querySelector("[data-status-counts]") !== null && document.querySelector("[data-goal]") !== null`,
			);
			/** Tabs until `target` has focus, at most 80 times; what had focus on the way. */
			const tabTo = async (target: string): Promise<string[]> => {
				const seen: string[] = [];
				for (let n = 0; n < 80; n += 1) {
					await page.keyboard.press("Tab");
					const at = await js<string | null>(page, focused);
					if (at !== null) seen.push(at);
					if (at === target) return seen;
				}
				throw new Error(`Tab never reached ${target}: ${seen.join(", ")}`);
			};
			// Goals, then the counts in workflow order, then the progress rows.
			const seen = await tabTo("claimed");
			expect(seen).toStrictEqual([
				"m-1",
				"todo",
				"in_progress",
				"review",
				"done",
				"canceled",
				"blocked",
				"claimed",
			]);
			expect(await js(page, `getComputedStyle(document.activeElement).outlineStyle`)).toBe("solid");
			await page.keyboard.press("Enter");
			await page.waitForURL(/\/projects\/ATL\?claimed=yes$/);
			await shows(page, `JSON.stringify(${listRows}) === '["ATL-31"]'`);
			await page.keyboard.press("g");
			await page.keyboard.press("o");
			await page.waitForURL(/\/projects\/ATL\/overview$/);
			await shows(page, `document.querySelector("[data-progress-row]") !== null`);
			await tabTo("ATL-41");
			await page.keyboard.press("Enter");
			await page.waitForURL(/\/projects\/ATL\/issues\/ATL-41$/);
		});
	},
);
