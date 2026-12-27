import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { PROCESS_TIMEOUT } from "../../../test/timeouts.ts";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-433.3: Skip to content, and a sidebar that shows where you are, in a real browser (web-harness.ts) against the
// built binary and web build. The skip link is the first thing Tab reaches on every page and moves focus to the view.
// The project's pages come before its saved views; the current one is brought into view when it isn't, and the list is
// left alone while the person scrolls it. Collapsed, the project's pages stay as icons, each named for a screen reader
// and in a tooltip.

interface Opened {
	readonly page: Page;
	readonly origin: string;
	readonly run: (args: readonly string[]) => void;
}

async function openAtlas(
	options: { height?: number; projects?: number; views?: number; dark?: boolean } = {},
): Promise<Opened> {
	const m = machine();
	const atlas = m.project("atlas");
	const run = (args: readonly string[], cwd = atlas): string => {
		const out = shipfr(args, cwd, m);
		if (out.code !== 0) throw new Error(`${args.join(" ")}: ${out.stdout}${out.stderr}`);
		return out.stdout;
	};
	run(["project", "add"]);
	for (let i = 1; i <= (options.projects ?? 0); i += 1) {
		run(["project", "create", `AA${i}`, "--name", `Aardvark ${i}`], m.home);
	}
	for (let i = 1; i <= (options.views ?? 0); i += 1) {
		run(["view", "save", "--name", `View ${i}`, "--status", "todo"]);
	}
	await startService(m);
	const link = JSON.parse(run(["open", "--no-browser", "--json"])) as Envelope<WebOpen>;
	if (!link.ok) throw new Error(JSON.stringify(link.error));
	const context = await (browser as Browser).newContext({
		viewport: { width: 1280, height: options.height ?? 900 },
		colorScheme: options.dark === true ? "dark" : "light",
	});
	onTestFinished(() => context.close());
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	onTestFinished(() => expect(errors, "page errors").toStrictEqual([]));
	await page.goto(link.data.url);
	await page.waitForSelector('[data-issue="ATL-42"]');
	return { page, origin: new URL(page.url()).origin, run: (args) => void run(args) };
}

const LIST = `document.querySelector("[data-sidebar-scroll]")`;
const entry = `document.querySelector('[data-sidebar-scroll] [data-project-pages] [aria-current="page"]')`;
/** Whether the current entry stands inside the projects list's box. */
const inView = `(() => {
	const box = ${LIST}?.getBoundingClientRect();
	const at = ${entry}?.getBoundingClientRect();
	return box !== undefined && at !== undefined && at.top >= box.top - 1 && at.bottom <= box.bottom + 1;
})()`;

describe.skipIf(browser === null)("the skip link and the sidebar (SHIP-433.3)", () => {
	it(
		"has Skip to content as the first link of every page, seen when focused, moving focus to the view",
		async () => {
			const { page, origin } = await openAtlas();
			for (const path of [
				"/",
				"/projects",
				"/inbox",
				"/projects/ATL",
				"/projects/ATL/epics",
				"/settings",
			]) {
				await page.goto(`${origin}${path}`);
				await page.waitForSelector("main header");
				expect(
					await js(page, `document.querySelector("a[href]").textContent`),
					`${path}: the first link`,
				).toBe("Skip to content");
				await js(page, `document.activeElement?.blur()`);
				await page.keyboard.press("Tab");
				const link = page.locator("[data-skip-link]");
				expect(await js(page, `document.activeElement?.hasAttribute("data-skip-link")`), path).toBe(
					true,
				);
				const box = await link.boundingBox();
				expect(box?.width, `${path}: seen`).toBeGreaterThan(80);
				expect(await link.ariaSnapshot()).toContain('link "Skip to content"');
				await page.keyboard.press("Enter");
				await shows(page, `document.activeElement?.tagName === "MAIN"`);
				expect(new URL(page.url()).hash, `${path}: the address stays`).toBe("");
				// The next Tab is in the view, past the sidebar.
				await page.keyboard.press("Tab");
				expect(
					await js(page, `document.activeElement?.closest("main") !== null`),
					`${path}: Tab goes on in the view`,
				).toBe(true);
			}
		},
		PROCESS_TIMEOUT,
	);

	it(
		"lists the project's pages before its saved views, and brings the current one into view only when it isn't",
		async () => {
			const { page, origin, run } = await openAtlas({ height: 640, projects: 8, views: 3 });
			expect(
				await js<string[]>(
					page,
					`[...document.querySelectorAll("[data-project-pages] a")].map((a) => a.dataset.view ?? a.dataset.savedView)`,
				),
			).toStrictEqual([
				...["overview", "issues", "backlog", "blocked", "milestones", "epics", "changelog"],
				...["docs", "agents", "activity", "view-1", "view-2", "view-3"],
			]);
			// Loaded on the last page, and gone to by a key: in view both times.
			await page.goto(`${origin}/projects/ATL/activity`);
			await page.waitForSelector("main header");
			await shows(page, `${entry}?.dataset.view === "activity" && ${inView}`);
			await page.keyboard.press("g");
			await page.keyboard.press("o");
			await shows(page, `${entry}?.dataset.view === "overview" && ${inView}`);
			// The router puts lists back where they were for a page, a moment after it opens: not this one.
			await new Promise((resolve) => setTimeout(resolve, 300));
			expect(await js(page, inView)).toBe(true);
			// One entry is current, on Issues' own page and under its address.
			expect(
				await js(
					page,
					`document.querySelectorAll('[data-project-pages] [aria-current="page"]').length`,
				),
			).toBe(1);
			await page.goto(`${origin}/projects/ATL/views/view-3`);
			await shows(page, `${entry}?.dataset.savedView === "view-3" && ${inView}`);

			// Scrolled away by the person: neither a live change nor a new entry above it brings the list back.
			await js(page, `${LIST}.scrollTo({ top: 0, behavior: "instant" })`);
			expect(await js(page, inView)).toBe(false);
			run(["release", "create", "0.1.0"]);
			await shows(page, `document.querySelector('[data-view="releases"]') !== null`);
			expect(await js(page, `${LIST}.scrollTop`)).toBe(0);
			// An entry that is in view already: nothing moves.
			await page.click('[data-view="overview"]').catch(() => undefined);
			await shows(page, `${entry}?.dataset.view === "overview"`);
			const top = await js<number>(page, `${LIST}.scrollTop`);
			await page.click('[data-view="issues"]');
			await shows(page, `${entry}?.dataset.view === "issues" && ${inView}`);
			expect(Math.abs((await js<number>(page, `${LIST}.scrollTop`)) - top)).toBeLessThan(40);
		},
		PROCESS_TIMEOUT,
	);

	it.each([false, true])(
		"keeps the project's pages as named icons when collapsed, with the current one marked (dark: %s)",
		async (dark) => {
			const { page, origin } = await openAtlas({ projects: 1, views: 1, dark });
			await page.keyboard.press("[");
			await shows(page, `document.querySelector('nav[aria-label="Workspace"]').offsetWidth === 56`);
			// A screen reader hears each page's name, and which one is open.
			const tree = await page.locator("[data-project-pages]").ariaSnapshot();
			for (const name of [
				"Overview",
				"Issues",
				"Backlog",
				"Blocked",
				"Milestones",
				"Epics",
				"Docs",
				"Agents",
				"Activity",
			]) {
				expect(tree).toContain(`link "${name}"`);
			}
			expect(await js(page, `${entry}.dataset.view`)).toBe("issues");
			// Under the project's key, which stands where its folder was.
			expect(
				await js(
					page,
					`[...document.querySelectorAll("[data-rail-key]")].filter((key) => key.offsetWidth > 0).map((key) => key.textContent).sort()`,
				),
			).toStrictEqual(["AA1", "ATL"]);
			// Nothing in the rail is wider than it.
			expect(await js(page, `${LIST}.scrollWidth <= ${LIST}.clientWidth`)).toBe(true);
			// The tooltip names it, from the keyboard too.
			await page.focus('[data-view="epics"]');
			await page.keyboard.press("Shift+Tab");
			await shows(
				page,
				`[...document.querySelectorAll("[data-side]")].some((tip) => tip.textContent.startsWith("Milestones"))`,
			);
			await page.click('[data-view="milestones"]');
			await shows(
				page,
				`location.pathname === "/projects/ATL/milestones" && ${entry}?.dataset.view === "milestones"`,
			);
			// A saved view has no icon of its own there but while it is open.
			expect(await js(page, `document.querySelector("[data-saved-view]").offsetWidth`)).toBe(0);
			await page.goto(`${origin}/projects/ATL/views/view-1`);
			await shows(page, `${entry}?.dataset.savedView === "view-1" && ${entry}.offsetWidth > 0`);
			const found = await axeViolations(page);
			expect(found.map((v) => `${v.rule}: ${v.targets.join(", ")}`)).toStrictEqual([]);
		},
		PROCESS_TIMEOUT,
	);
});
