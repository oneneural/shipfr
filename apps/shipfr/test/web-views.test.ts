import type { Envelope, IssueList, ViewList, ViewShow, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { PROCESS_TIMEOUT } from "../../../test/timeouts.ts";
import { machine } from "./harness.ts";
import { localDate } from "./noon-zone.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows, showsLive } from "./web-harness.ts";

// ADR 0031: saved views in a real browser (web-harness.ts) against the built binary and web build. A view saved from
// the CLI is in the sidebar and lists the same issues as `issue list --view`; a change to its filter or layout offers
// Save changes and Save as new view, each written to the view's file; Save view in the filter bar saves the page's
// filter; the palette goes to a view by its name; a rename from the CLI shows live; Remove deletes only its file; and
// axe finds nothing in light, dark and at 820 px. Every wait is an arrival check (`shows`) except the CLI's change,
// which is the live budget (`showsLive`).

type M = ReturnType<typeof machine>;

async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

function data<T>(m: M, cwd: string, args: readonly string[]): T {
	const run = shipfr([...args, "--json"], cwd, m);
	const envelope = JSON.parse(run.stdout) as Envelope<T>;
	if (!envelope.ok) throw new Error(run.stdout);
	return envelope.data;
}

/** A project with view-1 (to do, by priority) saved from the CLI, and the service with a page open. */
async function setup(
	colorScheme: "light" | "dark",
	width = 1440,
): Promise<{ m: M; atlas: string; address: string; page: Page }> {
	const m = machine();
	const atlas = m.project("atlas");
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	const saved = shipfr(
		["view", "save", "--name", "Todo work", "--status", "todo", "--sort", "priority"],
		atlas,
		m,
	);
	expect(saved.code, saved.stderr).toBe(0);
	const { address } = await startService(m);
	const open = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
	) as Envelope<WebOpen>;
	if (!open.ok) throw new Error(JSON.stringify(open.error));
	const context = await (browser as Browser).newContext({
		viewport: { width, height: 900 },
		colorScheme,
	});
	onTestFinished(() => context.close());
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	onTestFinished(() => expect(errors, "page errors").toStrictEqual([]));
	await page.goto(open.data.url);
	await page.waitForSelector('[data-issue="ATL-42"]');
	return { m, atlas, address, page };
}

/** The issue rows the page shows, in order. */
const rows = (page: Page): Promise<string[]> =>
	js<string[]>(
		page,
		`[...document.querySelectorAll("[data-issue]")].map((row) => row.dataset.issue)`,
	);

/** view-1 as the CLI shows it. */
const viewOne = (m: M, atlas: string): ViewShow["view"] =>
	data<ViewShow>(m, atlas, ["view", "show", "view-1"]).view;

const cliIds = (m: M, atlas: string, view: string): (string | null)[] =>
	data<IssueList>(m, atlas, ["issue", "list", "--view", view]).issues.map((issue) => issue.id);

describe.skipIf(browser === null)("saved views in the browser (ADR 0031)", () => {
	it.each(["light", "dark"] as const)(
		"opens a saved view from the sidebar, saves a change, saves a new one, and removes one (%s)",
		async (colorScheme) => {
			const { m, atlas, address, page } = await setup(colorScheme);

			// The sidebar lists view-1 under the project; it opens with the CLI's issues, in its order.
			await page.click('[data-saved-view="view-1"]');
			await page.waitForURL(`${address}/projects/ATL/views/view-1`);
			await shows(page, `document.querySelector('[data-view-title="saved"]') !== null`);
			await shows(page, `document.querySelector('[data-issue="ATL-9"]') === null`);
			expect(await rows(page)).toStrictEqual(cliIds(m, atlas, "view-1"));
			expect(await js(page, `document.querySelector('[data-filter-chip="state"]') !== null`)).toBe(
				true,
			);
			expect(
				await js(page, `document.querySelector('[data-saved-view="view-1"]').ariaCurrent`),
			).toBe("page");
			await accessible(page, "a saved view");

			// Taking its state filter away changes it: Save as new view saves the page as view-2 and opens it.
			await page.click('[data-filter-chip="state"] button');
			await shows(page, `document.querySelector("[data-view-save-changes]") !== null`);
			await accessible(page, "a changed saved view");
			await page.click("[data-view-save-new]");
			await page.waitForSelector("[data-view-dialog] [data-view-name]");
			await accessible(page, "the save-as dialog");
			await page.fill("[data-view-dialog] [data-view-name]", "Everything by priority");
			await page.click("[data-view-submit]");
			await page.waitForURL(`${address}/projects/ATL/views/view-2`);
			const second = data<ViewShow>(m, atlas, ["view", "show", "view-2"]).view;
			expect(second).toMatchObject({
				name: "Everything by priority",
				query: null,
				sort: "priority",
			});
			expect(data<ViewShow>(m, atlas, ["view", "show", "view-1"]).view.query).toStrictEqual({
				status: ["todo"],
			});
			await shows(page, `document.querySelector("[data-view-save-changes]") === null`);
			// The list groups by status, so across statuses the same issues, each group in the view's order.
			expect((await rows(page)).sort()).toStrictEqual(cliIds(m, atlas, "view-2").sort());

			// view-1 shown as a board, then Save changes: its layout is written, and the page shows it as saved.
			await page.click('[data-saved-view="view-1"]');
			await page.waitForURL(`${address}/projects/ATL/views/view-1`);
			await page.click('[data-layout-switch] [data-layout="board"]');
			await shows(page, `document.querySelector("[data-view-save-changes]") !== null`);
			await page.click("[data-view-save-changes]");
			await shows(page, `document.querySelector("[data-view-save-changes]") === null`);
			expect(page.url()).toBe(`${address}/projects/ATL/views/view-1`);
			expect(data<ViewShow>(m, atlas, ["view", "show", "view-1"]).view).toMatchObject({
				layout: "board",
				query: { status: ["todo"] },
			});
			await shows(
				page,
				`document.querySelector('[data-layout-switch] [data-layout="board"]')?.ariaPressed === "true"`,
			);
			await accessible(page, "a saved view as a board");

			// Save view on the project's issues saves its filter: the same issues as issue list --view.
			await page.goto(`${address}/projects/ATL?priority=high,urgent`);
			await page.waitForSelector("[data-save-view]");
			await page.click("[data-save-view]");
			await page.fill("[data-view-dialog] [data-view-name]", "Hot");
			await page.click("[data-view-submit]");
			await page.waitForURL(`${address}/projects/ATL/views/view-3`);
			expect(data<ViewShow>(m, atlas, ["view", "show", "view-3"]).view.query).toStrictEqual({
				priority: ["high", "urgent"],
			});
			await shows(page, `document.querySelector('[data-view-title="saved"]') !== null`);
			expect((await rows(page)).sort()).toStrictEqual(cliIds(m, atlas, "view-3").sort());

			// The palette goes to a view by its name.
			await page.keyboard.press("Control+k");
			await page.type("[data-palette-input]", "everything by");
			await shows(
				page,
				`document.querySelector("[data-palette-item][data-active]")?.dataset.paletteItem?.startsWith("saved-view:")`,
			);
			await page.keyboard.press("Enter");
			await page.waitForURL(`${address}/projects/ATL/views/view-2`);

			// A rename from the CLI shows in the sidebar live.
			await page.evaluate("window.__sameDocument = true");
			const renamed = shipfr(["view", "edit", "view-3", "--name", "Urgent and high"], atlas, m);
			expect(renamed.code, renamed.stderr).toBe(0);
			await showsLive(
				page,
				`document.querySelector('[data-saved-view="view-3"]')?.textContent === "Urgent and high"`,
			);
			expect(await js<boolean>(page, "window.__sameDocument === true")).toBe(true);

			// Remove, from the view's menu: only its file goes, and the page goes back to the issues.
			await page.click("[data-view-menu]");
			await page.click("[data-view-remove]");
			await page.waitForSelector("[data-view-remove-dialog]");
			await accessible(page, "the remove dialog");
			await page.click("[data-view-remove-confirm]");
			await page.waitForURL(`${address}/projects/ATL`);
			const left = data<ViewList>(m, atlas, ["view", "list"]).views.map((view) => view.id);
			expect(left).toStrictEqual(["view-1", "view-3"]);
			await shows(page, `document.querySelector('[data-saved-view="view-2"]') === null`);

			// A view the URL names but the project lacks says so.
			await page.goto(`${address}/projects/ATL/views/view-2`);
			await shows(page, `document.querySelector("[data-no-such-view]") !== null`);
		},
		2 * PROCESS_TIMEOUT,
	);

	it(
		"refuses Save changes and Remove over a change made elsewhere, and lists views naming records as the CLI does",
		async () => {
			const { m, atlas, address, page } = await setup("light");
			const label = (name: string): string =>
				`document.querySelector('[data-saved-view="view-1"]')?.textContent === ${JSON.stringify(name)}`;
			const refusal = `document.querySelector("[data-view-refusal]")?.textContent ?? ""`;
			await page.click('[data-saved-view="view-1"]');
			await page.waitForURL(`${address}/projects/ATL/views/view-1`);
			await shows(page, `document.querySelector('[data-view-title="saved"]') !== null`);

			// The page changes the view; meanwhile the CLI changes it too, and the page reads it again (its name).
			await page.click('[data-filter-chip="state"] button');
			await shows(page, `document.querySelector("[data-view-save-changes]") !== null`);
			const elsewhere = shipfr(
				["view", "edit", "view-1", "--label", "web", "--name", "Todo web work"],
				atlas,
				m,
			);
			expect(elsewhere.code, elsewhere.stderr).toBe(0);
			await showsLive(page, label("Todo web work"));
			// Save changes goes under the revision the page's change started from, so it is refused, not written over.
			await page.click("[data-view-save-changes]");
			await shows(page, `(${refusal}).includes("changed elsewhere")`);
			expect(data<ViewShow>(m, atlas, ["view", "show", "view-1"]).view.query).toStrictEqual({
				status: ["todo"],
				label: ["web"],
			});
			await accessible(page, "a save refused as stale");
			// Show as saved: the view as it is now, with the CLI's label.
			await page.click("[data-view-reload]");
			await page.waitForURL(`${address}/projects/ATL/views/view-1`);
			await shows(
				page,
				`document.querySelector('[data-filter-chip="labels"]') !== null && document.querySelector("[data-view-save-changes]") === null`,
			);

			// Remove, the same way: changed elsewhere since the page's change started, the file stays.
			await page.click('[data-filter-chip="labels"] button');
			await shows(page, `document.querySelector("[data-view-save-changes]") !== null`);
			expect(shipfr(["view", "edit", "view-1", "--name", "Todo, web"], atlas, m).code).toBe(0);
			await showsLive(page, label("Todo, web"));
			await page.click("[data-view-menu]");
			await page.click("[data-view-remove]");
			await page.click("[data-view-remove-confirm]");
			await shows(page, `(${refusal}).includes("changed elsewhere")`);
			expect(data<ViewList>(m, atlas, ["view", "list"]).views.map((view) => view.id)).toStrictEqual(
				["view-1"],
			);

			// A view naming an epic by its UID, and one naming the current cycle, list what issue list --view lists.
			const epic = data<{ epic: { uid: string } }>(m, atlas, [
				"epic",
				"create",
				"--title",
				"Sign in",
			]);
			expect(shipfr(["issue", "edit", "ATL-42", "--epic", "epic-1"], atlas, m).code).toBe(0);
			// Days to spare on both sides, so the cycle is current whatever day it is to the service.
			const [starts, ends] = [localDate(-3), localDate(3)];
			expect(shipfr(["cycle", "create", "--starts", starts, "--ends", ends], atlas, m).code).toBe(
				0,
			);
			expect(shipfr(["issue", "edit", "ATL-9", "--cycle", "current"], atlas, m).code).toBe(0);
			expect(
				shipfr(["view", "save", "--name", "By UID", "--epic", epic.epic.uid], atlas, m).code,
			).toBe(0);
			expect(shipfr(["view", "save", "--name", "Now", "--cycle", "current"], atlas, m).code).toBe(
				0,
			);
			for (const [view, issue] of [
				["view-2", "ATL-42"],
				["view-3", "ATL-9"],
			] as const) {
				const expected = cliIds(m, atlas, view);
				expect(expected, view).toContain(issue);
				await page.goto(`${address}/projects/ATL/views/${view}`);
				await shows(page, `document.querySelector('[data-issue="${issue}"]') !== null`);
				expect((await rows(page)).sort(), view).toStrictEqual([...expected].sort());
			}
			await accessible(page, "a view naming the current cycle");
		},
		2 * PROCESS_TIMEOUT,
	);

	it(
		"keeps the page's changes savable after its own rename, but not after a change made elsewhere",
		async () => {
			const { m, atlas, address, page } = await setup("dark");
			const named = (name: string): string =>
				`document.querySelector('[data-saved-view="view-1"]')?.textContent === ${JSON.stringify(name)}`;
			const rename = async (name: string): Promise<void> => {
				await page.click("[data-view-menu]");
				await page.click("[data-view-rename]");
				await page.fill("[data-view-dialog] [data-view-name]", name);
				await page.click("[data-view-submit]");
				await shows(page, named(name));
			};
			await page.goto(`${address}/projects/ATL/views/view-1`);
			await shows(page, `document.querySelector('[data-view-title="saved"]') !== null`);

			// Change the board, rename the view from the page, then save the change: it lands with the new name.
			await page.click('[data-layout-switch] [data-layout="board"]');
			await shows(page, `document.querySelector("[data-view-save-changes]") !== null`);
			await rename("Todo board");
			await page.click("[data-view-save-changes]");
			await shows(page, `document.querySelector("[data-view-save-changes]") === null`);
			expect(viewOne(m, atlas)).toMatchObject({ name: "Todo board", layout: "board" });
			expect(await js(page, `document.querySelector("[data-view-refusal]") === null`)).toBe(true);

			// Change it again; the CLI changes it meanwhile; a rename from the page doesn't make that change its own.
			await page.click('[data-layout-switch] [data-layout="list"]');
			await shows(page, `document.querySelector("[data-view-save-changes]") !== null`);
			const elsewhere = shipfr(
				["view", "edit", "view-1", "--label", "web", "--name", "Todo board, web"],
				atlas,
				m,
			);
			expect(elsewhere.code, elsewhere.stderr).toBe(0);
			await showsLive(page, named("Todo board, web"));
			await rename("Todo, web");
			await page.click("[data-view-save-changes]");
			await shows(
				page,
				`(document.querySelector("[data-view-refusal]")?.textContent ?? "").includes("changed elsewhere")`,
			);
			expect(viewOne(m, atlas)).toMatchObject({
				name: "Todo, web",
				layout: "board",
				query: { status: ["todo"], label: ["web"] },
			});
			await accessible(page, "a save refused after a change elsewhere, in dark");
		},
		PROCESS_TIMEOUT,
	);

	it(
		"fits at 820 px, opens an issue over the view and goes back to it",
		async () => {
			const { address, page } = await setup("light", 820);
			await page.goto(`${address}/projects/ATL/views/view-1`);
			await shows(page, `document.querySelector('[data-view-title="saved"]') !== null`);
			await page.waitForSelector('[data-issue="ATL-42"]');
			await accessible(page, "a saved view at 820 px");
			expect(
				await js(page, "document.documentElement.scrollWidth <= window.innerWidth"),
				"no sideways scroll",
			).toBe(true);
			await page.click('[data-issue="ATL-42"]');
			await page.waitForURL(`${address}/projects/ATL/views/view-1/issues/ATL-42`);
			await page.waitForSelector("[data-open-issue]");
			await page.keyboard.press("Escape");
			await page.waitForURL(`${address}/projects/ATL/views/view-1`);
		},
		PROCESS_TIMEOUT,
	);
});
