import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { createServiceClient } from "@shipfr/client";
import type { Envelope, IssueDetail, WebOpen } from "@shipfr/contracts";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import {
	type Machine,
	NotThere,
	serviceFiles,
	shipfr,
	startService,
	until,
} from "./service-harness.ts";
import { browser, forgetPlaces, js, shows } from "./web-harness.ts";

// SHIP-149: accessibility in a real browser (web-harness.ts). axe's WCAG 2.2 AA rules over every main screen in light
// and dark, color contrast included (axe.ts); the core actions by keyboard alone with the focus ring in view; motion off
// under reduced motion; and the roles, names, focus return and live announcements a screen reader relies on.
// SHIP-149.3: the same scans over the states that come and go (product brief 19.8): a refusal, a conflict, the
// reconnecting bar and the paused and archived notices.

interface Opened {
	readonly m: ReturnType<typeof machine>;
	readonly atlas: string;
	readonly origin: string;
	readonly page: Page;
	readonly context: BrowserContext;
	readonly errors: string[];
}

/** Atlas with a docs mount (a README with code, a callout and a link), its service, and a page on its issues. */
async function openAtlas(
	options: { colorScheme?: "light" | "dark"; reducedMotion?: "reduce" } = {},
): Promise<Opened> {
	const m = machine();
	const atlas = m.project("atlas");
	mkdirSync(join(atlas, "docs"), { recursive: true });
	writeFileSync(
		join(atlas, "docs", "README.md"),
		"# Docs\n\nStart with the [format](format.md) and `shipfr issue list`.\n\n```ts\nconst trips = 3;\n```\n\n> [!NOTE]\n> IDs are kept on import.\n\n- [ ] A task\n- [x] A done task\n",
	);
	writeFileSync(join(atlas, "docs", "format.md"), "# Format\n\nIDs are kept.\n");
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(shipfr(["doc", "mount", "docs"], atlas, m).code).toBe(0);
	await startService(m);
	const open = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
	) as Envelope<WebOpen>;
	if (!open.ok) throw new Error(JSON.stringify(open.error));
	const context = await (browser as Browser).newContext({
		viewport: { width: 1440, height: 900 },
		colorScheme: options.colorScheme ?? "light",
		reducedMotion: options.reducedMotion ?? "no-preference",
	});
	onTestFinished(() => context.close());
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	await page.goto(open.data.url);
	await page.waitForSelector('[data-issue="ATL-42"]');
	return { m, atlas, origin: new URL(page.url()).origin, page, context, errors };
}

/** Fails with axe's own words, the rule and the elements, when the page has a serious or critical violation. */
async function accessible(page: Page, where: string, except?: string): Promise<void> {
	const found = await axeViolations(page, except);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

const focused = (attribute: string): string =>
	`document.activeElement?.hasAttribute(${JSON.stringify(attribute)})`;

/**
 * The focused element's ring, once its colour transition ends: the design's 2 px outline in the ring colour (DESIGN.md,
 * Do's and Don'ts). Returns what it found, so a failure names the element.
 */
async function ring(page: Page): Promise<string> {
	await page.evaluate(
		"Promise.all((document.activeElement?.getAnimations() ?? []).map((a) => a.finished.catch(() => undefined)))",
	);
	return js<string>(
		page,
		`(() => {
			const e = document.activeElement;
			if (e === null || e === document.body) return "nothing focused";
			const probe = document.createElement("i");
			probe.style.outlineColor = "var(--ring)";
			document.body.append(probe);
			const color = getComputedStyle(probe).outlineColor;
			probe.remove();
			const s = getComputedStyle(e);
			const ok = e.matches(":focus-visible") && s.outlineStyle === "solid" && s.outlineWidth === "2px" && s.outlineColor === color;
			return ok ? "ring" : e.outerHTML.slice(0, 120) + " → " + s.outlineStyle + " " + s.outlineWidth + " " + s.outlineColor;
		})()`,
	);
}

/** The CLI's view of an issue; `NotThere` when there is none, so `until` waits for one just created. */
function show(m: Machine, atlas: string, ref: string): IssueDetail {
	const out = JSON.parse(shipfr(["issue", "show", ref, "--json"], atlas, m).stdout) as Envelope<{
		issue: IssueDetail;
	}>;
	if (!out.ok) {
		const reason = JSON.stringify(out.error);
		throw out.error.code === "not_found.issue" ? new NotThere(reason) : new Error(reason);
	}
	return out.data.issue;
}

/** The status bar's live region: what a screen reader hears about saves. */
const announcedSave = `(document.querySelector("footer [role=status].sr-only")?.textContent ?? "")`;

describe.skipIf(browser === null)("accessibility in a browser (SHIP-149)", () => {
	it.each(["light", "dark"] as const)(
		"has no serious or critical axe violations, color contrast included, on each screen in %s",
		async (colorScheme) => {
			const { page, origin, errors } = await openAtlas({ colorScheme });
			await shows(
				page,
				`document.documentElement.classList.contains("dark") === ${colorScheme === "dark"}`,
			);

			await accessible(page, "issue list");
			await page.keyboard.press("c");
			await page.waitForSelector("[data-create-title]");
			await accessible(page, "create");
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector("[data-quick-create]") === null`);

			await page.keyboard.press("Control+k");
			await shows(page, focused("data-palette-input"));
			await accessible(page, "palette");
			// The palette's settings: the theme's choices.
			await page.keyboard.type("Change theme");
			await page.keyboard.press("Enter");
			await shows(page, `document.querySelector("[data-palette-input]")?.placeholder === "Theme…"`);
			await accessible(page, "palette, theme");
			await page.keyboard.press("Escape");
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector('[role="dialog"]') === null`);

			// The sidebar's theme menu, and the shortcuts reference.
			await page.focus('[aria-label^="Theme:"]');
			await page.keyboard.press("Enter");
			await shows(page, `document.activeElement?.getAttribute("role") === "menuitemradio"`);
			await accessible(page, "theme menu");
			await page.keyboard.press("Escape");
			// The sidebar's Help menu: Keyboard shortcuts, Docs and Send feedback (SHIP-366). The whole page is checked but Base
			// UI's focus guards: the trigger sits on a point axe samples to tell whether a modal is open (12.5% from the left,
			// 87.5% down), where Base UI's backdrop leaves the trigger uncovered, so axe would take the guards around it, the
			// same as the theme menu's, for focusable hidden content.
			await page.focus("[data-help-menu]");
			await page.keyboard.press("Enter");
			await shows(page, `document.activeElement?.closest('[role="menu"]') != null`);
			await accessible(page, "help menu", "[data-base-ui-focus-guard]");
			await page.keyboard.press("Escape");
			await page.keyboard.press("?");
			await page.waitForSelector('[role="dialog"]');
			await accessible(page, "shortcuts");
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector('[role="dialog"]') === null`);

			await page.click('[data-layout="board"]');
			await page.waitForSelector('[data-issue-board] [data-issue="ATL-42"]');
			await accessible(page, "board");
			await page.click('[data-layout="list"]');

			await page.goto(`${origin}/projects/ATL/issues/ATL-42`);
			await page.waitForSelector("[data-issue-page] article");
			await accessible(page, "issue page");
			await page.click('[data-issue-page] [data-edit="status"]');
			await page.waitForSelector("[data-status-option]");
			await accessible(page, "status menu");
			await page.keyboard.press("Escape");

			await page.goto(`${origin}/projects/ATL/docs/docs/README.md`);
			await page.waitForSelector("[data-doc-page] h1");
			await accessible(page, "document page");
			await page.keyboard.press("e");
			await page.waitForSelector(".doc-source .cm-content");
			await accessible(page, "document editor");

			await page.goto(`${origin}/projects`);
			await page.waitForSelector("[data-projects]");
			await accessible(page, "projects page");
			await page.click('[data-project="ATL"] [data-project-actions]');
			await page.waitForSelector('[data-project-archive="archive"]');
			await accessible(page, "project actions");
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector('[role="menu"]') === null`);
			await page.click("[data-new-project-open]");
			await page.waitForSelector("[data-new-project-dialog] input[name=key]");
			await accessible(page, "new project");
			await page.keyboard.press("Escape");

			await page.goto(`${origin}/activity`);
			await page.waitForSelector("[data-activity-entry]");
			await accessible(page, "activity page");
			expect(errors).toStrictEqual([]);
		},
	);

	it("does the core actions by keyboard alone, with the focus ring in view at each step", async () => {
		const { m, atlas, page, errors } = await openAtlas();

		// The palette: ⌘K (Ctrl K here), find an issue by its ID, open it.
		await page.keyboard.press("Control+k");
		await shows(page, focused("data-palette-input"));
		await page.keyboard.type("ATL-43");
		await shows(
			page,
			`document.querySelector('[role="option"][aria-selected="true"]')?.textContent.includes("ATL-43")`,
		);
		await page.keyboard.press("Enter");
		await page.waitForSelector('[data-issue-page="ATL-43"], [data-issue-page] article');
		// Esc goes back to the list with that issue in focus.
		await page.keyboard.press("Escape");
		await shows(page, `document.activeElement?.dataset.issue === "ATL-43"`);
		expect(await ring(page)).toBe("ring");

		// J and K move through the list; Enter opens the issue.
		await page.keyboard.press("k");
		await shows(page, `document.activeElement?.dataset.issue === "ATL-42"`);
		expect(await ring(page)).toBe("ring");
		await page.keyboard.press("j");
		await shows(page, `document.activeElement?.dataset.issue === "ATL-43"`);
		await page.keyboard.press("Enter");
		await page.waitForSelector("[data-issue-page] article");

		// The title: Tab to it, Enter edits, Enter saves.
		for (let i = 0; i < 30 && !(await js<boolean>(page, focused("data-edit-title-text"))); i++) {
			await page.keyboard.press("Tab");
		}
		expect(await js(page, focused("data-edit-title-text"))).toBe(true);
		expect(await ring(page)).toBe("ring");
		await page.keyboard.press("Enter");
		await shows(page, `document.activeElement?.tagName === "INPUT"`);
		await page.keyboard.press("ControlOrMeta+a");
		await page.keyboard.type("Show trip dates in the page header");
		await page.keyboard.press("Enter");
		await until(() => show(m, atlas, "ATL-43").title === "Show trip dates in the page header");
		await shows(page, `${announcedSave} === "Saved"`);

		// The status: S offers the statuses in the palette; typing and Enter pick In Progress, and focus comes back.
		await page.keyboard.press("s");
		await shows(page, focused("data-palette-input"));
		await shows(page, `document.querySelector('[data-palette-item^="choice:status:"]') !== null`);
		await page.keyboard.type("In Progress");
		await page.keyboard.press("Enter");
		await shows(page, `document.querySelector("[data-palette]") === null`);
		await until(() => show(m, atlas, "ATL-43").status === "in_progress");
		await shows(page, focused("data-edit-title-text"));
		expect(await ring(page)).toBe("ring");

		// Back to the list, and C creates an issue from the keyboard.
		await page.keyboard.press("Escape");
		await shows(page, `document.activeElement?.dataset.issue === "ATL-43"`);
		await page.keyboard.press("c");
		await shows(page, focused("data-create-title"));
		await page.keyboard.type("Pack the bags");
		await page.keyboard.press("Enter");
		await until(() => show(m, atlas, "ATL-44").title === "Pack the bags");
		await shows(page, `document.querySelector('[data-issue="ATL-44"]')?.dataset.selected === ""`);

		// The board: Tab to its switch, Enter, then Alt → moves the card a column on.
		for (
			let i = 0;
			i < 40 && (await js(page, `document.activeElement?.dataset.layout`)) !== "board";
			i++
		) {
			await page.keyboard.press("Tab");
		}
		expect(await ring(page)).toBe("ring");
		await page.keyboard.press("Enter");
		await page.waitForSelector('[data-issue-board] [data-issue="ATL-44"]');
		for (
			let i = 0;
			i < 40 && (await js(page, `document.activeElement?.dataset.issue`)) !== "ATL-44";
			i++
		) {
			await page.keyboard.press("Tab");
		}
		expect(await js(page, `document.activeElement?.dataset.issue`)).toBe("ATL-44");
		expect(await ring(page)).toBe("ring");
		await page.keyboard.press("Alt+ArrowRight");
		await until(() => show(m, atlas, "ATL-44").status === "in_progress");
		await shows(page, `document.activeElement?.dataset.issue === "ATL-44"`);

		// Archive the project: G then P to the projects page, Tab to the row's actions, Enter, then Archive.
		await page.keyboard.press("g");
		await page.keyboard.press("p");
		await page.waitForSelector('[data-project="ATL"]');
		await page.focus('[data-project="ATL"] a');
		await page.keyboard.press("Tab");
		await shows(page, focused("data-project-actions"));
		expect(await ring(page)).toBe("ring");
		await page.keyboard.press("Enter");
		await shows(page, `document.querySelector('[data-project-archive="archive"]') !== null`);
		await shows(page, `document.activeElement?.getAttribute("role") === "menuitem"`);
		if ((await js(page, `document.activeElement?.dataset.projectArchive`)) !== "archive") {
			await page.keyboard.press("ArrowDown");
		}
		await page.keyboard.press("Enter");
		await shows(
			page,
			`document.querySelector('[data-project="ATL"]')?.hasAttribute("data-archived") === true`,
		);
		expect(shipfr(["project", "show", "--json"], atlas, m).stdout).toMatch(
			/"archived_at": "\d{4}-/,
		);
		expect(errors).toStrictEqual([]);
	});

	it("turns animations and transitions off under prefers-reduced-motion", async () => {
		const { page } = await openAtlas({ reducedMotion: "reduce" });
		/** Every running animation's and the element's transitions' longest time, in milliseconds. */
		const longest = (selector: string): Promise<number> =>
			js<number>(
				page,
				`(() => {
					const ms = (value) => Math.max(...value.split(",").map((part) => part.trim().endsWith("ms") ? parseFloat(part) : parseFloat(part) * 1000));
					const animations = document.getAnimations().map((a) => a.effect?.getComputedTiming().duration ?? 0).map(Number);
					const elements = [...document.querySelectorAll(${JSON.stringify(selector)})];
					const transitions = elements.map((e) => ms(getComputedStyle(e).transitionDuration));
					return Math.max(0, ...animations, ...transitions);
				})()`,
			);
		// The rows and buttons' hover fades, and the live dot's pulse.
		expect(await longest("[data-issue], button, a")).toBeLessThanOrEqual(0.01);
		expect(
			await js(
				page,
				`document.getAnimations().every((a) => a.effect?.getComputedTiming().iterations !== Infinity || a.playState === "finished")`,
			),
		).toBe(true);
		// A dialog and a menu open at once: nothing animates as they come in.
		await page.keyboard.press("Control+k");
		await shows(page, focused("data-palette-input"));
		expect(await longest('[role="dialog"], [role="dialog"] *')).toBeLessThanOrEqual(0.01);
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector('[role="dialog"]') === null`);
		await page.focus('[aria-label^="Theme:"]');
		await page.keyboard.press("Enter");
		await shows(page, `document.activeElement?.getAttribute("role") === "menuitemradio"`);
		expect(await longest('[role="menu"], [role="menu"] *')).toBeLessThanOrEqual(0.01);
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector('[role="menu"]') === null`);
		// Without the setting, the same menu still moves (the check above isn't vacuous).
		await page.emulateMedia({ reducedMotion: "no-preference" });
		expect(await longest("[data-issue]")).toBeGreaterThan(50);
	});

	it("names dialogs, menus, lists and the editor, gives focus back when a dialog closes, and announces saves and refusals", async () => {
		const { m, atlas, origin, page, errors } = await openAtlas();
		/** The role and accessible name of what `selector` finds, as the accessibility tree has them. */
		const named = async (selector: string): Promise<string> => {
			await page.waitForSelector(selector);
			const [node] = (await page.locator(selector).first().ariaSnapshotJSON({ depth: 0 })) as {
				role?: string;
				name?: string;
			}[];
			return `${node?.role ?? "?"}: ${node?.name ?? ""}`;
		};

		// The lists: each status group is a named list.
		expect(await named('[data-issue-list] section:has([data-issue="ATL-42"]) ul')).toBe(
			"list: To Do",
		);

		// The palette is a named dialog; Esc gives focus back to the row it came from.
		await page.focus('[data-issue="ATL-43"]');
		await page.keyboard.press("Control+k");
		await shows(page, focused("data-palette-input"));
		expect(await named('[role="dialog"]')).toBe("dialog: Command palette");
		expect(await named("[data-palette-input]")).toMatch(/^combobox: /);
		await page.keyboard.press("Escape");
		await shows(page, `document.activeElement?.dataset.issue === "ATL-43"`);

		// The shortcuts reference likewise, once the palette's closing dialog has left the page.
		await shows(page, `document.querySelector('[role="dialog"]') === null`);
		await page.keyboard.press("?");
		expect(await named('[role="dialog"]')).toBe("dialog: Keyboard shortcuts");
		await page.keyboard.press("Escape");
		await shows(page, `document.activeElement?.dataset.issue === "ATL-43"`);

		// A menu: named by its button, and focus goes back to the button when it closes.
		await page.focus('[aria-label^="Theme:"]');
		await page.keyboard.press("Enter");
		expect(await named('[role="menu"]')).toBe("menu: Theme: System");
		await page.keyboard.press("Escape");
		await shows(page, `document.activeElement?.getAttribute("aria-label") === "Theme: System"`);

		// The create row's field is named, and Esc gives focus back to the list.
		await page.focus('[data-issue="ATL-43"]');
		await page.keyboard.press("c");
		expect(await named("[data-create-title]")).toBe("textbox: New issue title");
		await page.keyboard.press("Escape");
		await shows(page, `document.activeElement?.dataset.issue === "ATL-43"`);

		// The issue page's properties say the field and its value.
		await page.goto(`${origin}/projects/ATL/issues/ATL-42`);
		await page.waitForSelector("[data-issue-page] article");
		expect(await named('[data-issue-page] [data-edit="status"]')).toBe("button: Status: To Do");

		// A save, then a refused one, each said once in the status bar's live region.
		await page.click('[data-issue-page] [data-edit="priority"]');
		await page.click('[role="menuitemradio"]:has-text("Low")');
		await until(() => show(m, atlas, "ATL-42").priority === "low");
		await shows(page, `${announcedSave} === "Saved"`);
		await page.route("**/v1/editIssue", (route) =>
			route.fulfill({
				status: 422,
				contentType: "application/json",
				body: JSON.stringify({
					ok: false,
					error: { code: "validation.failed", message: "ATL-42 can't take that priority now." },
				}),
			}),
		);
		await page.click('[data-issue-page] [data-edit="priority"]');
		await page.click('[role="menuitemradio"]:has-text("Medium")');
		await shows(
			page,
			`${announcedSave}.startsWith("Not saved") && ${announcedSave}.includes("ATL-42 can't take that priority now.")`,
		);
		await page.unroute("**/v1/editIssue");

		// The document editor: a named region, and a named text box for the source.
		await page.goto(`${origin}/projects/ATL/docs/docs/README.md`);
		await page.waitForSelector("[data-doc-page] h1");
		await page.keyboard.press("e");
		await page.waitForSelector(".doc-source .cm-content");
		expect(await named('[aria-label^="Editing "]')).toBe("region: Editing docs/README.md");
		expect(await named(".doc-source .cm-content")).toBe("textbox: Source of docs/README.md");
		expect(errors).toStrictEqual([]);
	});
});

function git(m: Machine, cwd: string, ...args: string[]): void {
	const run = spawnSync(
		"git",
		[
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.invalid",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{
			cwd,
			env: { PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
			encoding: "utf8",
		},
	);
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
}

/**
 * How long the paused notice may take to follow a branch switch: no event comes for one, so the page reads the project
 * again every 2 s (web-paused.test.ts), plus that read.
 */
const PAUSE_MS = 5_000;

/** Opens a field's picker on the issue page and clicks one of its options (portalled to the body). */
async function pick(page: Page, field: string, option: string): Promise<void> {
	await page.click(`[data-issue-page] [data-edit="${field}"]`);
	await page.waitForSelector(option);
	await page.click(option);
}

describe.skipIf(browser === null)("accessibility of the passing states (SHIP-149.3)", () => {
	// Each state is reached as its own browser test reaches it (web-views, web-board, web-status, web-doc-edit-live,
	// web-paused, web-archive), on one machine per theme. Changes come through the service, or are read on a timer, so
	// no file event is waited for.
	it.each(["light", "dark"] as const)(
		"has no serious or critical axe violations in refusals, conflicts, the reconnecting bar and the notices, in %s",
		async (colorScheme) => {
			const m = machine();
			const atlas = m.project("atlas");
			mkdirSync(join(atlas, "docs"), { recursive: true });
			writeFileSync(join(atlas, "docs", "guide.md"), "# Guide\n\nOne.\n");
			git(m, atlas, "init", "-q", "-b", "main");
			git(m, atlas, "add", "-A");
			git(m, atlas, "commit", "-q", "-m", "atlas");
			const run = (...args: string[]): void => {
				const out = shipfr(args, atlas, m);
				if (out.code !== 0) throw new Error(`${args.join(" ")}: ${out.stdout}${out.stderr}`);
			};
			run("project", "add");
			run("doc", "mount", "docs");
			run(
				"issue",
				"block",
				"ATL-42",
				"--type",
				"decision",
				"--reason",
				"Which sign-in provider?",
				"--next",
				"Dana picks one",
				"--owner",
				"dana",
			);
			await startService(m);
			const launched = JSON.parse(
				shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
			) as Envelope<WebOpen>;
			if (!launched.ok) throw new Error(JSON.stringify(launched.error));
			const errors: string[] = [];
			/** A signed-in page; one that follows no events (`live: false`) isn't connected and keeps what it read. */
			const open = async (live = true): Promise<Page> => {
				const context = await (browser as Browser).newContext({
					viewport: { width: 1440, height: 900 },
					colorScheme,
				});
				onTestFinished(() => context.close());
				const page = await context.newPage();
				page.on("pageerror", (error) => errors.push(error.message));
				if (!live) await page.route("**/v1/events", (route) => route.abort());
				await page.goto(launched.data.url);
				await page.waitForSelector('[data-issue="ATL-42"]');
				await shows(
					page,
					`document.documentElement.classList.contains("dark") === ${colorScheme === "dark"}`,
				);
				return page;
			};
			const page = await open();
			const origin = new URL(page.url()).origin;

			// The Blocked view's rows: the badge, reason, next action and who is next.
			await page.goto(`${origin}/projects/ATL/blocked`);
			await page.waitForSelector('[data-issue="ATL-42"] [data-block-owner]');
			await accessible(page, "blocked view");

			// A board move refused by another agent's claim: the card stays, and its notice says why.
			expect(shipfr(["issue", "claim", "ATL-43"], atlas, m, { SHIPFR_ACTOR: "agent-a" }).code).toBe(
				0,
			);
			await forgetPlaces(page);
			await page.goto(`${origin}/projects/ATL`);
			await page.click('[data-layout="board"]');
			await page.waitForSelector('[data-issue-board] [data-issue="ATL-43"]');
			await page.focus('[data-issue-board] [data-issue="ATL-43"]');
			await page.keyboard.press("Alt+ArrowRight");
			await shows(
				page,
				`document.querySelector('[data-move-notice="ATL-43"]')?.textContent.includes("holds ATL-43's claim") === true`,
			);
			await accessible(page, "refused board move");
			await page.click('[data-layout="list"]');

			// A page that isn't connected: the status bar reconnects. There a field changed since it read the issue is a
			// conflict, on the page and in the bar's list.
			const offline = await open(false);
			await offline.goto(`${origin}/projects/ATL/issues/ATL-41`);
			await offline.waitForSelector('[data-issue-page] [data-edit="priority"]');
			await shows(
				offline,
				`document.querySelector("footer")?.textContent.includes("Reconnecting…") === true`,
			);
			await accessible(offline, "reconnecting status bar");
			run("issue", "edit", "ATL-41", "--priority", "urgent");
			await pick(offline, "priority", '[data-priority-option="low"]');
			await shows(
				offline,
				`document.querySelector("[data-issue-page] [data-conflict]")?.dataset.conflict === "priority"`,
			);
			await accessible(offline, "issue field conflict");
			await offline.click("footer [data-conflicts]");
			await offline.waitForSelector("[data-conflict-list] [data-conflict-item='ATL-41']");
			await accessible(offline, "conflict list");
			await offline.context().close();

			// A document changed by another client while it is edited: the banner, the comparison, and the refused save.
			await page.goto(`${origin}/projects/ATL/docs/docs/guide.md`);
			await page.waitForSelector("[data-doc-body] h1");
			await page.click("[data-doc-edit]");
			await page.waitForSelector("[data-doc-editor]");
			await shows(page, `document.activeElement?.matches("[data-doc-editor]")`);
			await page.keyboard.press("ControlOrMeta+End");
			await page.keyboard.type("Mine.");
			await shows(page, `document.querySelector("[data-doc-unsaved]") !== null`);
			const record = serviceFiles(m).read();
			if (record === null) throw new Error("no service running");
			const client = createServiceClient({ address: record.address, token: record.token });
			const scope = { cwd: atlas };
			const shown = await client.showDoc({ scope, path: "docs/guide.md" });
			if (!shown.ok) throw new Error(JSON.stringify(shown.error));
			const theirs = await client.updateDoc({
				scope,
				path: "docs/guide.md",
				expected_revision: shown.value.document.revision,
				source: "# Guide\n\nOne.\n\nTheirs.\n",
			});
			if (!theirs.ok) throw new Error(JSON.stringify(theirs.error));
			await page.waitForSelector("[data-text-changed-on-disk]");
			await accessible(page, "document changed on disk");
			await page.click('[data-text-changed-on-disk] button:has-text("Compare")');
			await page.waitForSelector('[data-text-compare="changed"]');
			await accessible(page, "document comparison");
			await page.focus("[data-doc-editor]");
			await page.keyboard.press("ControlOrMeta+s");
			await page.waitForSelector('[data-text-compare="conflict"]');
			await accessible(page, "refused document save");
			await page.click("[data-text-compare] [data-text-take-theirs]");
			await shows(page, `document.querySelector("[data-doc-unsaved]") === null`);
			await page.keyboard.press("Escape");
			await page.waitForSelector("[data-doc-body] h1");

			// The checkout on another branch: the project is paused, and the browser's edit is refused with why.
			git(m, atlas, "switch", "-q", "-c", "feature");
			await page.goto(`${origin}/projects/ATL/issues/ATL-9`);
			await page.waitForSelector('[data-issue-page] [data-edit="priority"]');
			await shows(page, `document.querySelector("[data-paused]") !== null`, PAUSE_MS);
			await accessible(page, "paused notice");
			await pick(page, "priority", '[data-priority-option="low"]');
			await shows(page, `document.querySelector('[data-edit-notice="failed"]') !== null`);
			await accessible(page, "refused edit, paused");
			git(m, atlas, "switch", "-q", "main");
			await shows(page, `document.querySelector("[data-paused]") === null`, PAUSE_MS);

			// Archived: the notice over its screens. A project with a live claim isn't archived, so agent-a lets go first.
			expect(
				shipfr(["issue", "release", "ATL-43"], atlas, m, { SHIPFR_ACTOR: "agent-a" }).code,
			).toBe(0);
			run("project", "archive", "ATL");
			await forgetPlaces(page);
			await page.goto(`${origin}/projects/ATL`);
			await page.waitForSelector("[data-archived-notice]");
			await page.waitForSelector('[data-issue="ATL-42"]');
			await accessible(page, "archived notice");
			expect(errors).toStrictEqual([]);
		},
	);

	it.each(["light", "dark"] as const)(
		"has no serious or critical axe violations in the status bar's agents outside a project, active or not known, in %s",
		async (colorScheme) => {
			const { m, atlas, page, origin, errors } = await openAtlas({ colorScheme });
			const plain = m.project("plain");
			for (const [args, cwd, actor] of [
				[["project", "add", "--init", "--key", "PLN"], plain, undefined],
				[["issue", "create", "--title", "Board polish"], plain, undefined],
				[["issue", "claim", "ATL-42"], atlas, "agent-a"],
				[["issue", "claim", "PLN-1"], plain, "agent-b"],
			] as const) {
				const out = shipfr(args, cwd, m, actor === undefined ? {} : { SHIPFR_ACTOR: actor });
				if (out.code !== 0) throw new Error(`${args.join(" ")}: ${out.stdout}${out.stderr}`);
			}
			const label = `document.querySelector("footer [data-agents]")?.textContent`;
			for (const path of ["/projects", "/activity"]) {
				await page.goto(`${origin}${path}`);
				await shows(page, `${label} === "2 agents active"`);
				await accessible(page, `${path}, the bar's agents active`);
			}

			// A runtime store that can't be read answers an empty list with claims.unavailable: the bar says "Agents"
			// with the reason on hover, never "No agents active".
			await page.route("**/v1/listLiveClaims", (route) =>
				route.fulfill({
					json: {
						ok: true,
						value: { projects: [], holders: [], total: 0 },
						warnings: [
							{
								code: "claims.unavailable",
								severity: "warning",
								message:
									"Claims can't be read, so who is active is not shown: runtime.sqlite is locked.",
							},
						],
					},
				}),
			);
			await page.reload();
			await shows(page, `${label} === "Agents"`);
			expect(await page.getAttribute("footer [data-agents]", "title")).toBe(
				"Who is active isn't known: Claims can't be read, so who is active is not shown: runtime.sqlite is locked.",
			);
			await accessible(page, "the bar's agents not known");
			expect(errors).toStrictEqual([]);
		},
	);
});
