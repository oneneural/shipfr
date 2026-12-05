import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, ProjectList, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-299.1: the command palette in a real browser (web-harness.ts), against the built binary and web build. ⌘K or
// Ctrl+K opens it from any screen with its input focused; typing finds commands, projects and their views, issues by
// ID or title, and documents; it runs the issue's status, priority and assignee edits and New issue through ADR 0020's
// writes, switches the theme and the issue view, and Esc gives focus back. Its writes are ShipFR's own, whose events
// need no file event, so this file runs with the rest of the suite.

/** Atlas on the software workflow with a docs mount, and Studio with one issue. */
async function openBoard(): Promise<{
	m: Machine;
	atlas: string;
	uids: Record<string, string>;
	page: Page;
	errors: string[];
}> {
	const m = machine();
	const atlas = m.project("atlas");
	mkdirSync(join(atlas, "docs"), { recursive: true });
	writeFileSync(join(atlas, "docs", "sessions.md"), "# Sessions\n\nHow sign-in sessions expire.\n");
	const studio = m.folder("dev/studio");
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(shipfr(["doc", "mount", "docs"], atlas, m).code).toBe(0);
	expect(shipfr(["workflow", "use", "software", "--map", "todo=ready"], atlas, m).code).toBe(0);
	expect(
		shipfr(["project", "add", "--init", "--key", "STU", "--name", "Studio"], studio, m).code,
	).toBe(0);
	expect(shipfr(["issue", "create", "--title", "Sketch the sign-in page"], studio, m).code).toBe(0);

	const listed = JSON.parse(
		shipfr(["project", "list", "--json"], atlas, m).stdout,
	) as Envelope<ProjectList>;
	if (!listed.ok) throw new Error(JSON.stringify(listed.error));
	const uids = Object.fromEntries(listed.data.projects.map((p) => [p.key ?? "", p.uid]));

	await startService(m);
	const open = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
	) as Envelope<WebOpen>;
	if (!open.ok) throw new Error(JSON.stringify(open.error));
	const context = await (browser as Browser).newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	await page.goto(open.data.url);
	await page.waitForSelector('[data-issue="ATL-42"]');
	return { m, atlas, uids, page, errors };
}

const INPUT = "[data-palette-input]";

/**
 * Opens the palette with Ctrl+K (⌘K works the same; either is taken on any system). Its input has focus as it opens,
 * not a frame later, so keys typed at once land in it (SHIP-304).
 */
async function openPalette(page: Page): Promise<void> {
	await page.keyboard.press("Control+k");
	expect(await js(page, `document.activeElement?.hasAttribute("data-palette-input")`)).toBe(true);
}

const items = (page: Page): Promise<string[]> =>
	js(
		page,
		`[...document.querySelectorAll("[data-palette-item]")].map((e) => e.dataset.paletteItem)`,
	);

const active = (page: Page): Promise<string | undefined> =>
	js(page, `document.querySelector("[data-palette-item][data-active]")?.dataset.paletteItem`);

/** Types into the palette and waits until `first` is the active (first) result. */
async function find(page: Page, text: string, first: string): Promise<void> {
	await page.fill(INPUT, "");
	await page.type(INPUT, text);
	await shows(
		page,
		`document.querySelector("[data-palette-item][data-active]")?.dataset.paletteItem === ${JSON.stringify(first)}`,
	);
}

const closed = (page: Page): Promise<void> =>
	shows(page, `document.querySelector("[data-palette]") === null`);

const path = (page: Page): string => new URL(page.url()).pathname;

/** A frontmatter key's value in an issue file, without its quotes. */
const field = (file: string, key: string): string | undefined =>
	new RegExp(`^${key}: "?(.*?)"?$`, "m").exec(readFileSync(file, "utf8"))?.[1];

describe.skipIf(browser === null)("the command palette in a browser (SHIP-299.1)", () => {
	it("opens from any screen with its input focused, and Esc gives focus back where it was", async () => {
		const { page, errors } = await openBoard();

		// From a focused row: the palette lists the commands that apply, with their shortcuts.
		await page.focus('[data-issue="ATL-42"]');
		await openPalette(page);
		expect(await items(page)).toEqual(
			expect.arrayContaining([
				"command:issue.status",
				"command:create.issue",
				"command:go.backlog",
				"command:go.search",
				"command:settings.theme",
			]),
		);
		expect(
			await js(
				page,
				`document.querySelector('[data-palette-item="command:go.backlog"] [data-shortcut]')?.dataset.shortcut`,
			),
		).toBe("G then B");
		expect(
			await js(
				page,
				`document.querySelector('[data-palette-item="command:create.issue"] [data-shortcut]')?.dataset.shortcut`,
			),
		).toBe("C");
		// The list's keys stay with the palette: ↓ moves its active item, not the list's selection.
		const first = await active(page);
		await page.keyboard.press("ArrowDown");
		expect(await active(page)).not.toBe(first);
		await page.keyboard.press("Escape");
		await closed(page);
		await shows(page, `document.activeElement?.dataset.issue === "ATL-42"`);
		expect(path(page)).toBe("/projects/ATL");

		// While typing in another input, and on a document: ⌘K still opens it, and Esc puts focus back in the input.
		await page.keyboard.press("/");
		await shows(page, `document.activeElement?.id === "search-input"`);
		await openPalette(page);
		await page.keyboard.press("Escape");
		await closed(page);
		await shows(page, `document.activeElement?.id === "search-input"`);
		await page.goto(new URL("/projects/ATL/docs/docs/sessions.md", page.url()).href);
		await page.waitForSelector("[data-doc-page]");
		await openPalette(page);
		// ⌘K again closes it.
		await page.keyboard.press("Control+k");
		await closed(page);
		expect(errors).toStrictEqual([]);
	});

	it("finds projects, their views, issues by ID or title and documents, and Enter opens the one chosen", async () => {
		const { page, errors, uids } = await openBoard();
		const atlasUid = uids.ATL as string;

		// A project.
		await openPalette(page);
		await find(page, "studio", `project:${uids.STU}`);
		await page.keyboard.press("Enter");
		await closed(page);
		await shows(page, `location.pathname === "/projects/STU"`);

		// Another project's view, by its name and the project's.
		await openPalette(page);
		await find(page, "atlas backlog", `view:${atlasUid}:backlog`);
		await page.keyboard.press("Enter");
		await shows(page, `location.pathname === "/projects/ATL/backlog"`);

		// The project in view's own views are its Go to commands.
		await openPalette(page);
		await find(page, "milestones", "command:go.milestones");
		await page.keyboard.press("Enter");
		await shows(page, `location.pathname === "/projects/ATL/milestones"`);

		// An issue by its ID, exactly: in Go to, first.
		await openPalette(page);
		await find(page, "atl-31", `issue:${atlasUid}:ATL-31`);
		expect(
			await js(page, `document.querySelector("[data-palette-group]")?.dataset.paletteGroup`),
		).toBe("goto");
		await page.keyboard.press("Enter");
		await shows(page, `location.pathname === "/projects/ATL/issues/ATL-31"`);

		// An issue of another project by its title, through search.
		await openPalette(page);
		await page.type(INPUT, "sketch the");
		await shows(page, `document.querySelector('[data-palette-item*="STU-1"]') !== null`);
		await page.click('[data-palette-item*="STU-1"]');
		await shows(page, `location.pathname === "/projects/STU/issues/STU-1"`);

		// A document.
		await openPalette(page);
		await page.type(INPUT, "sessions");
		await shows(page, `document.querySelector('[data-palette-item*="docs/sessions.md"]') !== null`);
		expect(await items(page)).toContain(`hit:${atlasUid}:doc:docs/sessions.md`);
		await page.click(`[data-palette-item="hit:${atlasUid}:doc:docs/sessions.md"]`);
		await shows(page, `location.pathname === "/projects/ATL/docs/docs/sessions.md"`);
		expect(errors).toStrictEqual([]);
	});

	it("changes the open issue's status to a move its workflow allows, its priority and its assignee, and saves", async () => {
		const { atlas, page, errors } = await openBoard();
		const file = join(atlas, ".shipfr", "issues", "ATL-43-show-trip-dates-in-the-header.md");
		await page.goto(new URL("/projects/ATL/issues/ATL-43", page.url()).href);
		await page.waitForSelector('[data-issue-page] [data-edit="status"]');

		// Change status… lists only the moves the software workflow allows from Ready, the current one marked.
		await openPalette(page);
		await find(page, "change status", "command:issue.status");
		await page.keyboard.press("Enter");
		await shows(page, `document.querySelector('[data-palette-item^="choice:status:"]') !== null`);
		expect(await items(page)).toStrictEqual([
			"choice:status:specification",
			"choice:status:ready",
			"choice:status:in_progress",
			"choice:status:canceled",
		]);
		expect(
			await js(
				page,
				`document.querySelector("[data-palette-item][data-current]")?.dataset.paletteItem`,
			),
		).toBe("choice:status:ready");
		// Esc goes back to the commands; Esc again closes.
		await page.keyboard.press("Escape");
		await shows(
			page,
			`document.querySelector('[data-palette-item="command:issue.status"]') !== null`,
		);
		await page.type(INPUT, "status spec");
		await shows(
			page,
			`document.querySelector("[data-palette-item][data-active]")?.textContent.includes("Change status to Specification")`,
		);
		await page.keyboard.press("Enter");
		await closed(page);
		await shows(
			page,
			`document.querySelector('[data-issue-page] [data-edit="status"]')?.dataset.value === "specification"`,
		);
		expect(await waitForField(file, "status", "specification")).toBe(true);

		// Priority, from its list.
		await openPalette(page);
		await find(page, "priority", "command:issue.priority");
		await page.keyboard.press("Enter");
		await find(page, "urgent", "choice:priority:urgent");
		await page.keyboard.press("Enter");
		await closed(page);
		await shows(
			page,
			`document.querySelector('[data-issue-page] [data-edit="priority"]')?.dataset.value === "urgent"`,
		);
		expect(await waitForField(file, "priority", "urgent")).toBe(true);

		// Assignee: a typed name.
		await openPalette(page);
		await find(page, "change assignee", "command:issue.assignee");
		await page.keyboard.press("Enter");
		await page.type(INPUT, "kim");
		await shows(
			page,
			`document.querySelector('[data-palette-item="choice:assignee:kim"]') !== null`,
		);
		await page.keyboard.press("Enter");
		await closed(page);
		expect(await waitForField(file, "assignee", "kim")).toBe(true);
		expect(errors).toStrictEqual([]);
	});

	it("creates an issue from any screen through quick create, and acts on the selected row", async () => {
		const { atlas, page, errors } = await openBoard();

		// From the docs view: New issue goes to the Issues view and opens quick create, its title focused.
		await page.goto(new URL("/projects/ATL/docs", page.url()).href);
		await page.waitForSelector('[data-view="docs"][aria-current="page"]');
		await openPalette(page);
		await find(page, "new issue", "command:create.issue");
		await page.keyboard.press("Enter");
		await shows(page, `location.pathname === "/projects/ATL"`);
		await shows(page, `document.activeElement?.hasAttribute("data-create-title")`);
		await page.keyboard.type("Made from the palette");
		await page.keyboard.press("Enter");
		await shows(
			page,
			`[...document.querySelectorAll("[data-issue]")].some((e) => e.textContent.includes("Made from the palette"))`,
		);
		const created = await js<string>(
			page,
			`[...document.querySelectorAll("[data-issue]")].find((e) => e.textContent.includes("Made from the palette")).dataset.issue`,
		);

		// The created issue is selected: the palette acts on it, and focus goes back to its row.
		await shows(page, `document.activeElement?.dataset.issue === ${JSON.stringify(created)}`);
		await openPalette(page);
		await find(page, "set priority to high", "command:issue.priority:priority:high");
		await page.keyboard.press("Enter");
		await closed(page);
		await shows(page, `document.activeElement?.dataset.issue === ${JSON.stringify(created)}`);
		const file = shipfrFile(atlas, created);
		expect(await waitForField(file, "priority", "high")).toBe(true);
		expect(errors).toStrictEqual([]);
	});

	it("switches the theme and whether issues open as a page or in a pane", async () => {
		const { page, errors } = await openBoard();
		await openPalette(page);
		await find(page, "dark", "command:settings.theme:theme:dark");
		await page.keyboard.press("Enter");
		await closed(page);
		await shows(page, `document.documentElement.classList.contains("dark")`);
		expect(await js(page, `document.cookie.includes("shipfr_theme=dark")`)).toBe(true);
		// The sidebar's menu follows.
		await shows(page, `document.body.innerText.includes("Dark")`);

		await openPalette(page);
		await find(page, "pane", "command:settings.issue-pane");
		await page.keyboard.press("Enter");
		await closed(page);
		expect(await js(page, `document.cookie.includes("shipfr_issue_view=pane")`)).toBe(true);
		await page.click('[data-issue="ATL-42"]');
		await shows(page, `document.querySelector('aside[aria-label="Issue"]') !== null`);
		expect(errors).toStrictEqual([]);
	});
});

/** The file of an issue in Atlas by its ID. */
function shipfrFile(atlas: string, id: string): string {
	const dir = join(atlas, ".shipfr", "issues");
	const name = readdirSync(dir).find((each) => each.startsWith(`${id}-`));
	if (name === undefined) throw new Error(`no file for ${id}`);
	return join(dir, name);
}

/** Waits until the issue file's `key` reads `value`: the write lands just after the page shows it. */
async function waitForField(file: string, key: string, value: string): Promise<boolean> {
	const deadline = Date.now() + 5_000;
	while (Date.now() < deadline) {
		if (field(file, key) === value) return true;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	return field(file, key) === value;
}
