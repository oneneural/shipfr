import type { Envelope, IssueList, WebOpen } from "@shipfr/contracts";
import type { Browser, ConsoleMessage, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows, showsLive } from "./web-harness.ts";

// SHIP-289.6: the Backlog and Blocked views in a real browser (web-harness.ts), against the built binary and web build.
// Both are views of the one issue list the page reads, with SHIP-289.5's filter and sort on top, kept in the URL.
// Changes from the CLI go through the service, which streams them, so every live wait is the 2 s budget (`showsLive`).
// A wait after the page's own click, key, load or write is an arrival check (`shows`).

interface Opened {
	readonly m: Machine;
	readonly atlas: string;
	/** A signed-in page at `path` (`/projects/ATL/backlog`). */
	readonly open: (path: string) => Promise<Page>;
	readonly errors: () => string[];
	readonly run: (folder: string, ...args: string[]) => void;
	/** A status's issues as `shipfr issue list` orders them. */
	readonly cli: (status: string) => string[];
}

/**
 * Atlas on the software preset (its To Do mapped to Ready), Studio on the simple preset and Orbit on the software
 * preset with nothing in its backlog. Atlas's issues:
 *
 * | Issue  | Status        | Blocked                                                       | Other         |
 * | ATL-44 | Triage        |                                                               |               |
 * | ATL-45 | Triage        |                                                               | label ui      |
 * | ATL-46 | Specification | decision, "Which map provider?", "Dana picks one", dana       | priority high |
 * | ATL-42 | Ready         | no type, "Waiting for the session design review", no next     | priority high |
 * | ATL-43 | Ready         |                                                               |               |
 * | ATL-31 | In Progress   | external, "Calendar API access", "Ask for a key", no owner    | urgent        |
 * | ATL-9  | Review        |                                                               |               |
 * | ATL-41 | Done          |                                                               |               |
 */
async function openWorkspace(): Promise<Opened> {
	const m = machine();
	const atlas = m.project("atlas");
	const studio = m.folder("dev/studio");
	const orbit = m.folder("dev/orbit");
	const run = (folder: string, ...args: string[]): void => {
		const out = shipfr(args, folder, m);
		if (out.code !== 0) throw new Error(`${args.join(" ")}: ${out.stdout}${out.stderr}`);
	};
	run(atlas, "project", "add");
	run(atlas, "workflow", "use", "software", "--map", "todo=ready");
	run(atlas, "issue", "create", "--title", "Collect trip ideas", "--status", "triage");
	run(atlas, "issue", "create", "--title", "Import trips from a calendar", "--status", "triage");
	run(atlas, "issue", "edit", "ATL-45", "--add-label", "ui");
	run(atlas, "issue", "create", "--title", "Offline maps", "--status", "specification");
	run(atlas, "issue", "edit", "ATL-46", "--priority", "high");
	run(
		atlas,
		"issue",
		"block",
		"ATL-46",
		"--type",
		"decision",
		"--reason",
		"Which map provider?",
		"--next",
		"Dana picks one",
		"--owner",
		"dana",
	);
	run(
		atlas,
		"issue",
		"block",
		"ATL-31",
		"--type",
		"external",
		"--reason",
		"Calendar API access",
		"--next",
		"Ask for a key",
	);
	run(studio, "project", "add", "--init", "--key", "STU", "--name", "Studio");
	run(studio, "issue", "create", "--title", "Sketch the landing page");
	run(orbit, "project", "add", "--init", "--key", "ORB", "--name", "Orbit");
	run(orbit, "workflow", "use", "software", "--map", "todo=ready");
	run(orbit, "issue", "create", "--title", "Launch checklist", "--status", "ready");
	await startService(m);
	const logged: string[] = [];
	const open = async (path: string): Promise<Page> => {
		const launched = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
		) as Envelope<WebOpen>;
		if (!launched.ok) throw new Error(JSON.stringify(launched.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
		});
		onTestFinished(() => context.close());
		const page = await context.newPage();
		page.on("console", (message: ConsoleMessage) => {
			if (message.type() === "error") logged.push(message.text());
		});
		page.on("pageerror", (error) => logged.push(error.message));
		await page.goto(launched.data.url);
		await page.waitForSelector('[data-issue="ATL-42"]');
		await page.goto(`${new URL(page.url()).origin}${path}`);
		await page.waitForSelector("[data-view-title]");
		return page;
	};
	const cli = (status: string): string[] => {
		const out = JSON.parse(
			shipfr(["issue", "list", "--status", status, "--json"], atlas, m).stdout,
		) as Envelope<IssueList>;
		if (!out.ok) throw new Error(JSON.stringify(out.error));
		return out.data.issues.map((issue) => issue.id ?? "");
	};
	return { m, atlas, open, errors: () => [...logged], run, cli };
}

const rows = `[...document.querySelectorAll("[data-issue-list] [data-issue]")].map((row) => row.dataset.issue).join()`;
/** Each group's label and rows: `Triage: ATL-44, ATL-45`. */
const groups = `[...document.querySelectorAll("[data-issue-list] section")].map((s) => s.querySelector("h2").childNodes[1].textContent + ": " + [...s.querySelectorAll("[data-issue]")].map((r) => r.dataset.issue).join(", "))`;
const heading = `document.querySelector("[data-view-title]").textContent`;
const chips = `[...document.querySelectorAll("[data-filter-chip]")].map((each) => each.textContent)`;
/** The sidebar's view links with their counts: `Backlog 3`. */
const sidebar = `[...document.querySelectorAll('nav[aria-label="Workspace"] li li a')].map((a) => a.textContent.trim() + (a.querySelector("[data-view-count]") ? "" : " -"))`;
const count = (view: string): string =>
	`document.querySelector('nav[aria-label="Workspace"] [data-view="${view}"] [data-view-count]')?.textContent ?? null`;
const path = (page: Page): string => {
	const url = new URL(page.url());
	return `${url.pathname}${url.search}`;
};

async function closeMenus(page: Page): Promise<void> {
	await page.keyboard.press("Escape");
	await shows(page, `document.querySelector("[data-filter-field], [data-sort]") === null`);
}

describe.skipIf(browser === null)(
	"the Backlog and Blocked views in the browser (SHIP-289.6)",
	() => {
		it("puts Backlog and Blocked beside Issues with their counts, each its own URL", async () => {
			const { open, errors } = await openWorkspace();
			const page = await open("/projects/ATL");
			await shows(page, `${count("blocked")} === "3"`);
			expect(await js<string[]>(page, sidebar)).toStrictEqual([
				"Overview -",
				"Issues8",
				"Backlog3",
				"Blocked3",
				"Milestones -",
				"Epics -",
				"Changelog -",
				"Docs -",
				"Agents -",
				"Activity -",
			]);
			await page.click('[data-view="backlog"]');
			await shows(page, `location.pathname === "/projects/ATL/backlog"`);
			await shows(page, `${heading} === "Backlog3 issues"`);
			expect(
				await js<string | null>(
					page,
					`document.querySelector('[data-view="backlog"]').ariaCurrent`,
				),
			).toBe("page");
			await page.click('[data-view="blocked"]');
			await shows(page, `location.pathname === "/projects/ATL/blocked"`);
			await shows(page, `${heading} === "Blocked3 issues"`);
			// G then I and G then B go between them.
			await page.keyboard.press("g");
			await page.keyboard.press("i");
			await shows(page, `location.pathname === "/projects/ATL"`);
			await page.keyboard.press("g");
			await page.keyboard.press("b");
			await shows(page, `location.pathname === "/projects/ATL/backlog"`);
			expect(errors()).toStrictEqual([]);
		});

		it("shows the backlog states' issues in manual order, reorderable, with the filter and sort on top in the URL", async () => {
			const { open, errors, cli } = await openWorkspace();
			const page = await open("/projects/ATL/backlog");
			await shows(page, `${rows} === "ATL-44,ATL-45,ATL-46"`);
			expect(await js<string[]>(page, groups)).toStrictEqual([
				"Triage: ATL-44, ATL-45",
				"Specification: ATL-46",
			]);
			// A list: no List and Board switch; the State field offers the backlog's states only.
			expect(await js<unknown>(page, `document.querySelector("[data-layout-switch]")`)).toBe(null);
			await page.click("[data-issue-filter]");
			await page.waitForSelector("[data-filter-field]");
			expect(
				await js<string[]>(
					page,
					`[...document.querySelectorAll("[data-filter-field]")].map((each) => each.textContent)`,
				),
			).toStrictEqual([
				"State",
				"Blocked",
				"Claimed",
				"Label",
				"Priority",
				"Type",
				"Assignee",
				"Milestone",
			]);
			await page.hover('[data-filter-field="state"]');
			await page.waitForSelector("[data-filter-state]");
			expect(
				await js<string[]>(
					page,
					`[...document.querySelectorAll("[data-filter-state]")].map((each) => each.dataset.filterState)`,
				),
			).toStrictEqual(["triage", "specification"]);
			await closeMenus(page);

			// Reorder in a group, as on Issues: the same move as `issue rank`.
			await page.focus('[data-issue="ATL-45"]');
			await page.keyboard.press("Alt+ArrowUp");
			await shows(page, `${rows} === "ATL-45,ATL-44,ATL-46"`);
			await shows(
				page,
				`document.querySelector("[data-order-announce]").textContent.startsWith("ATL-45 moved")`,
			);
			await expect.poll(() => cli("triage")).toStrictEqual(["ATL-45", "ATL-44"]);

			// A filter on top: its chip, never one for the view; the heading counts the view's issues.
			await page.click("[data-issue-filter]");
			await page.hover('[data-filter-field="labels"]');
			await page.click('[data-filter-value="labels:ui"]');
			await shows(page, `${rows} === "ATL-45"`);
			await closeMenus(page);
			expect(path(page)).toBe("/projects/ATL/backlog?label=ui");
			expect(await js<string[]>(page, chips)).toStrictEqual(["Label: ui"]);
			expect(await js<string>(page, heading)).toBe("Backlog1 of 3 issues");
			await page.reload();
			await shows(page, `${rows} === "ATL-45"`);

			// An issue opened from the view opens over it, and Esc returns to the view as it was.
			await page.click('[data-issue="ATL-45"]');
			await shows(page, `location.pathname === "/projects/ATL/backlog/issues/ATL-45"`);
			await page.waitForSelector("[data-issue-page]");
			expect(
				await js<string>(
					page,
					`document.querySelector('nav[aria-label="Breadcrumb"]').textContent`,
				),
			).toContain("Backlog");
			await page.keyboard.press("Escape");
			await shows(page, `location.pathname === "/projects/ATL/backlog"`);
			expect(path(page)).toBe("/projects/ATL/backlog?label=ui");
			await shows(page, `document.activeElement?.dataset.issue === "ATL-45"`);

			// A sort on top, kept in the URL with the filter.
			await page.click("[data-filter-clear]");
			await page.click("[data-issue-sort]");
			await page.click('[data-sort="title"]');
			await closeMenus(page);
			expect(path(page)).toBe("/projects/ATL/backlog?sort=title");
			await shows(page, `${rows} === "ATL-44,ATL-45,ATL-46"`);
			await shows(
				page,
				`document.querySelector("[data-reorder-off]")?.textContent.includes("Sorted by Title")`,
			);
			expect(errors()).toStrictEqual([]);
		});

		it("follows changes live: an issue that moves on leaves the backlog, a new one in it joins", async () => {
			const { atlas, open, errors, run } = await openWorkspace();
			const page = await open("/projects/ATL/backlog");
			await shows(page, `${rows} === "ATL-44,ATL-45,ATL-46"`);
			run(atlas, "issue", "move", "ATL-44", "--to", "specification");
			await showsLive(
				page,
				`${JSON.stringify(["Triage: ATL-45", "Specification: ATL-44, ATL-46"].join())} === (${groups}).join()`,
			);
			run(atlas, "issue", "move", "ATL-44", "--to", "ready");
			await showsLive(page, `${rows} === "ATL-45,ATL-46"`);
			await showsLive(page, `${heading} === "Backlog2 issues"`);
			await showsLive(page, `${count("backlog")} === "2"`);
			run(atlas, "issue", "create", "--title", "Share a trip", "--status", "triage");
			await showsLive(page, `${rows} === "ATL-45,ATL-47,ATL-46"`);
			await showsLive(page, `${count("backlog")} === "3"`);
			// Quick create in the view starts in its first state, and the new issue shows in it.
			await page.keyboard.press("c");
			await page.waitForSelector("[data-create-title]");
			await page.keyboard.type("Pack lists");
			await page.keyboard.press("Enter");
			await shows(page, `${rows} === "ATL-45,ATL-47,ATL-48,ATL-46"`);
			expect(errors()).toStrictEqual([]);
		});

		it("shows every blocked issue grouped by status, with its type, reason, next action and who is next", async () => {
			const { atlas, open, errors, run } = await openWorkspace();
			const page = await open("/projects/ATL/blocked");
			await shows(page, `${rows} === "ATL-46,ATL-42,ATL-31"`);
			expect(await js<string[]>(page, groups)).toStrictEqual([
				"Specification: ATL-46",
				"Ready: ATL-42",
				"In Progress: ATL-31",
			]);
			const detail = (ref: string): Promise<string[]> =>
				js<string[]>(
					page,
					`(() => { const r = document.querySelector('[data-issue="${ref}"]'); return [r.querySelector("[data-blocked-badge]").textContent, ...["reason", "next", "owner"].map((k) => r.querySelector("[data-block-" + k + "]").textContent)]; })()`,
				);
			expect(await detail("ATL-46")).toStrictEqual([
				"Blocked · Decision",
				"Which map provider?",
				"Next: Dana picks one",
				"Next by dana",
			]);
			expect(await detail("ATL-42")).toStrictEqual([
				"Blocked",
				"Waiting for the session design review",
				"Next: not named",
				"Next by no one named",
			]);
			expect(await detail("ATL-31")).toStrictEqual([
				"Blocked · External",
				"Calendar API access",
				"Next: Ask for a key",
				"Next by no one named",
			]);
			// No quick create: a new issue isn't blocked. No Blocked field: it is the view.
			expect(await js<unknown>(page, `document.querySelector("[data-new-issue]")`)).toBe(null);
			await page.keyboard.press("c");
			await page.click("[data-issue-filter]");
			await page.waitForSelector("[data-filter-field]");
			expect(
				await js<string[]>(
					page,
					`[...document.querySelectorAll("[data-filter-field]")].map((each) => each.textContent)`,
				),
			).toStrictEqual(["State", "Claimed", "Label", "Priority", "Type", "Assignee", "Milestone"]);
			expect(await js<unknown>(page, `document.querySelector("[data-quick-create]")`)).toBe(null);
			await page.hover('[data-filter-field="priorities"]');
			await page.click('[data-filter-value="priorities:high"]');
			await shows(page, `${rows} === "ATL-46,ATL-42"`);
			await closeMenus(page);
			expect(path(page)).toBe("/projects/ATL/blocked?priority=high");
			expect(await js<string>(page, heading)).toBe("Blocked2 of 3 issues");
			// A blocked value in the URL is the view's own condition: dropped, never a chip.
			await page.goto(`${new URL(page.url()).origin}/projects/ATL/blocked?blocked=no`);
			await shows(page, `${rows} === "ATL-46,ATL-42,ATL-31"`);
			expect(await js<string[]>(page, chips)).toStrictEqual([]);

			// Live: an issue unblocked leaves, one blocked joins, with its reason.
			run(atlas, "issue", "unblock", "ATL-31");
			await showsLive(page, `${rows} === "ATL-46,ATL-42"`);
			await showsLive(page, `${count("blocked")} === "2"`);
			run(
				atlas,
				"issue",
				"block",
				"ATL-9",
				"--type",
				"conflict",
				"--reason",
				"Two drafts",
				"--next",
				"Merge them",
				"--owner",
				"ship-cl",
			);
			await showsLive(page, `${rows} === "ATL-46,ATL-42,ATL-9"`);
			expect(await detail("ATL-9")).toStrictEqual([
				"Blocked · Conflict",
				"Two drafts",
				"Next: Merge them",
				"Next by ship-cl",
			]);
			await showsLive(page, `${heading} === "Blocked3 issues"`);

			// Opened from the view, Back returns to it.
			await page.click('[data-issue="ATL-46"]');
			await shows(page, `location.pathname === "/projects/ATL/blocked/issues/ATL-46"`);
			await page.click("text=Back to blocked issues");
			await shows(page, `location.pathname === "/projects/ATL/blocked"`);
			await shows(page, `${rows} === "ATL-46,ATL-42,ATL-9"`);
			expect(errors()).toStrictEqual([]);
		});

		it("says what an empty view holds, and that a workflow without a backlog state has no backlog", async () => {
			const { open, errors } = await openWorkspace();
			const page = await open("/projects/STU/backlog");
			await page.waitForSelector("[data-no-backlog]");
			const text = `document.querySelector("main").textContent`;
			expect(await js<string>(page, text)).toContain("This workflow has no backlog");
			expect(await js<string>(page, text)).toContain(
				"To Do, In Progress, Review, Done and Canceled",
			);
			expect(await js<string>(page, heading)).toBe("Backlog");
			await shows(page, `${count("blocked")} === "0"`);
			expect(await js<string | null>(page, count("backlog"))).toBe(null);

			await page.click('[data-view="blocked"]');
			await page.waitForSelector('[data-empty-view="blocked"]');
			expect(await js<string>(page, text)).toContain("No blocked issues");
			expect(await js<string>(page, text)).toContain("shipfr issue block <issue>");

			await page.goto(`${new URL(page.url()).origin}/projects/ORB/backlog`);
			await page.waitForSelector('[data-empty-view="backlog"]');
			expect(await js<string>(page, text)).toContain("The backlog is empty");
			expect(await js<string>(page, text)).toContain("Triage and Specification");
			expect(await js<string>(page, text)).toContain("--status triage");
			expect(errors()).toStrictEqual([]);
		});
	},
);
