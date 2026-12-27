import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-433.1: the look the styleguide's proposals settled, on every page that has it, in a real browser (web-harness.ts)
// against the built binary and web build. One issue row wherever issues are listed (36 px high, 16 px at the sides, 80 px
// for the ID), folded onto two lines under 560 px of list; one bar on the selected row and on the sidebar's current
// entry; one header line a page, a project's page starting with the project's name; a text field's own border.

const LONG =
	"Keep every shared trip readable when the person who opens it has no account and no map";

/** Atlas with a long title that a milestone, an epic, a cycle and a release hold, and a page on it. */
async function openAtlas(): Promise<{ page: Page; origin: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	const run = (...args: string[]): void => {
		const out = shipfr(args, atlas, m);
		if (out.code !== 0) throw new Error(`${args.join(" ")}: ${out.stdout}${out.stderr}`);
	};
	run("project", "add");
	run("milestone", "create", "--title", "Public beta");
	run("epic", "create", "--title", "Sharing");
	run("cycle", "create", "--starts", "2026-12-01", "--ends", "2026-12-14");
	run("release", "create", "0.3.0");
	run("issue", "edit", "ATL-43", "--title", LONG, "--assignee", "dana");
	for (const id of ["ATL-43", "ATL-42"]) {
		run("issue", "edit", id, "--milestone", "m-1", "--epic", "epic-1");
		run("issue", "edit", id, "--cycle", "cycle-1", "--release", "release-1");
	}
	await startService(m);
	const link = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
	) as Envelope<WebOpen>;
	if (!link.ok) throw new Error(JSON.stringify(link.error));
	const context = await (browser as Browser).newContext({ viewport: { width: 1440, height: 900 } });
	onTestFinished(() => context.close());
	const page = await context.newPage();
	await page.goto(link.data.url);
	await page.waitForSelector('[data-issue="ATL-43"]');
	return { page, origin: new URL(page.url()).origin };
}

/** Each page that lists issues, and how it names ATL-43's row. */
const LISTS = [
	["/projects/ATL", '[data-issue="ATL-43"]'],
	["/", '[data-row="ATL-43"]'],
	["/projects/ATL/overview", '[data-progress-row="ATL-43"]'],
	["/projects/ATL/milestones/m-1", '[data-milestone-issue="ATL-43"]'],
	["/projects/ATL/epics/epic-1", '[data-epic-issue="ATL-43"]'],
	["/projects/ATL/cycles/cycle-1", '[data-cycle-issue="ATL-43"]'],
	["/projects/ATL/releases/release-1", '[data-release-issue="ATL-43"]'],
	["/search?q=readable", '[data-hit="ATL-43"]'],
] as const;

/** A row as it is laid out. The search row has its snippet under the title, so its height is its own. */
const row = (selector: string): string => `(() => {
	const row = document.querySelector(${JSON.stringify(selector)});
	const box = (e) => e.getBoundingClientRect();
	const style = getComputedStyle(row);
	const id = [...row.children].find((e) => e.textContent === "ATL-43");
	const title = row.querySelector("[data-row-title]");
	return {
		height: Math.round(box(row).height),
		sides: [style.paddingLeft, style.paddingRight],
		id: Math.round(box(id).width),
		under: box(id).top >= box(title).bottom - 1,
		lines: Math.round(box(title).height / parseFloat(getComputedStyle(title).lineHeight)),
		title: Math.round(box(title).width),
		wide: row.scrollWidth > row.clientWidth,
		page: document.scrollingElement.scrollWidth > innerWidth,
	};
})()`;

interface Row {
	readonly height: number;
	readonly sides: string[];
	readonly id: number;
	readonly under: boolean;
	readonly lines: number;
	readonly title: number;
	readonly wide: boolean;
	readonly page: boolean;
}

describe.skipIf(browser === null)("the approved look (SHIP-433.1)", () => {
	it("lists an issue in one row on every page, folded onto two lines when the list is narrow", async () => {
		const { page, origin } = await openAtlas();
		for (const [path, selector] of LISTS) {
			await page.setViewportSize({ width: 1440, height: 900 });
			await page.goto(origin + path);
			await page.waitForSelector(selector);
			// The issue list's rows start 24 px in, so the checkbox stands clear of the status (SHIP-433.3).
			const sides = [path === "/projects/ATL" ? "24px" : "16px", "16px"];
			const wide = await js<Row>(page, row(selector));
			expect({ path, ...wide }).toMatchObject({
				path,
				sides,
				id: 80,
				under: false,
				lines: 1,
				wide: false,
				page: false,
			});
			if (!path.startsWith("/search"))
				expect({ path, height: wide.height }).toEqual({ path, height: 36 });
			await page.setViewportSize({ width: 390, height: 800 });
			await shows(page, `${row(selector)}.under`);
			const narrow = await js<Row>(page, row(selector));
			expect({ path, ...narrow }).toMatchObject({
				path,
				sides,
				under: true,
				lines: 2,
				wide: false,
				page: false,
			});
			expect(narrow.title).toBeGreaterThan(180);
		}
	});

	it("leaves the assignee's cell empty for no one, and still says so to a screen reader", async () => {
		const { page } = await openAtlas();
		const cell = `[...document.querySelectorAll("[data-issue-list] [data-issue] span")].find((e) => e.textContent === "Unassigned" && e.children.length === 0)`;
		expect(await js(page, `${cell}.getBoundingClientRect().width`)).toBeLessThanOrEqual(1);
		expect(
			await js(
				page,
				`document.querySelector('[data-issue="ATL-43"]').textContent.includes("dana")`,
			),
		).toBe(true);
	});

	it("marks the selected row and the sidebar's one current entry with the bar", async () => {
		const { page, origin } = await openAtlas();
		const bars = (where: string): string =>
			`[...document.querySelectorAll(${JSON.stringify(where)})].filter((e) => { const bar = getComputedStyle(e, "::before"); return bar.content !== "none" && bar.width === "2px" && bar.position === "absolute"; }).map((e) => e.dataset.issue ?? e.dataset.row ?? e.dataset.hit ?? e.textContent.trim())`;
		await page.keyboard.press("j");
		await shows(
			page,
			`document.querySelectorAll("[data-issue-list] [data-selected]").length === 1`,
		);
		expect(await js<string[]>(page, bars("[data-issue-list] [data-issue]"))).toStrictEqual(
			await js<string[]>(
				page,
				`[document.querySelector("[data-issue-list] [data-selected]").dataset.issue]`,
			),
		);
		for (const [path, entry] of [
			["/projects/ATL", /^Issues/],
			["/projects/ATL/overview", /^Overview/],
			["/projects/ATL/cycles/cycle-1", /^Cycles/],
			["/", /^Home/],
			["/activity", /^Activity/],
		] as const) {
			await page.goto(origin + path);
			await page.waitForSelector("main header");
			await shows(page, `${bars("aside a, nav a")}.length > 0`);
			const marked = await js<string[]>(page, bars("aside a, nav a"));
			expect({ path, marked }).toEqual({ path, marked: [expect.stringMatching(entry)] });
		}
		// Collapsed, the page's icon has it still, and the project's own row doesn't (SHIP-433.3).
		await page.setViewportSize({ width: 390, height: 800 });
		await page.goto(`${origin}/projects/ATL/cycles`);
		await page.waitForSelector("main header");
		await shows(page, `${bars("aside a, nav a")}.length > 0`);
		expect(await js<string[]>(page, bars("aside a, nav a"))).toEqual([
			expect.stringMatching(/^Cycles/),
		]);
	});

	it("gives every page one header line, a project's page starting with the project's name", async () => {
		const { page, origin } = await openAtlas();
		const pages: readonly (readonly [string, string])[] = [
			["/", "Workspace / Home"],
			["/inbox", "Workspace / Inbox"],
			["/my-work", "Workspace / My work"],
			["/agents", "Workspace / Agents"],
			["/activity", "Workspace / Activity"],
			["/projects", "Workspace / Projects"],
			["/search", "Workspace / Search"],
			["/settings", "Workspace / Settings"],
			["/projects/ATL/overview", "Atlas / Overview"],
			["/projects/ATL", "Atlas / Issues"],
			["/projects/ATL/backlog", "Atlas / Backlog"],
			["/projects/ATL/blocked", "Atlas / Blocked"],
			["/projects/ATL/milestones", "Atlas / Milestones"],
			["/projects/ATL/milestones/m-1", "Atlas / Milestones / m-1"],
			["/projects/ATL/epics", "Atlas / Epics"],
			["/projects/ATL/epics/epic-1", "Atlas / Epics / epic-1"],
			["/projects/ATL/cycles", "Atlas / Cycles"],
			["/projects/ATL/cycles/cycle-1", "Atlas / Cycles / cycle-1"],
			["/projects/ATL/releases", "Atlas / Releases"],
			["/projects/ATL/releases/release-1", "Atlas / Releases / 0.3.0"],
			["/projects/ATL/changelog", "Atlas / Changelog"],
			["/projects/ATL/docs", "Atlas / Docs"],
			["/projects/ATL/agents", "Atlas / Agents"],
			["/projects/ATL/activity", "Atlas / Activity"],
		];
		const header = `(() => { const h = document.querySelector("main header"); return { height: Math.round(h.getBoundingClientRect().height), text: [...h.querySelectorAll("nav li")].map((li) => li.innerText.replace(/\\s+/g, " ").trim()).join(" ") }; })()`;
		for (const [path, text] of pages) {
			await page.goto(origin + path);
			// A page shows its key until its name arrives. A count or a key may follow the name.
			await shows(
				page,
				`document.querySelector("main header") && ${header}.text.startsWith(${JSON.stringify(text)})`,
			);
			const { height } = await js<{ height: number }>(page, header);
			expect({ path, height }).toEqual({ path, height: 48 });
		}
	});

	it("draws a text field's border from the field token, and a button's from its own", async () => {
		const { page, origin } = await openAtlas();
		await page.goto(`${origin}/activity`);
		await page.waitForSelector("[data-activity-who]");
		const same = (selector: string): string => `(() => {
			const probe = document.body.appendChild(document.createElement("i"));
			probe.style.color = "var(--field)";
			const token = getComputedStyle(probe).color;
			probe.remove();
			return getComputedStyle(document.querySelector(${JSON.stringify(selector)})).borderTopColor === token;
		})()`;
		expect(await js(page, same("[data-activity-who]"))).toBe(true);
		await page.goto(`${origin}/projects/ATL`);
		await page.waitForSelector("[data-new-issue]");
		expect(await js(page, same("[data-new-issue]"))).toBe(false);
	});
});
