import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { machine, VERSION } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, PANE_COOKIE, shows } from "./web-harness.ts";

// SHIP-299.2: the shortcut map in a real browser (web-harness.ts), against the built binary and web build. `?` and
// the sidebar open the reference of every shortcut by group; the G chords reach each view and search; ⌘⇧P switches
// project; S, P and A open the palette at the choices of the selected or open issue (page or pane), which write
// through ADR 0020's edits; B goes back to the issue and view you came from; no key fires while typing, in a menu or
// in a dialog. Its writes are ShipFR's own, whose events need no file event, so this file runs with the rest.

/** Every entry of the map (apps/web `SHORTCUTS`), by group, in the reference's order. */
const MAP: Readonly<Record<string, readonly string[]>> = {
	general: [
		"palette",
		"reference",
		"go.search",
		"go.project",
		"text.edit",
		"back",
		"sidebar.toggle",
	],
	go: [
		"go.home",
		"go.my-work",
		"go.inbox",
		"go.projects",
		"go.overview",
		"go.issues",
		"go.backlog",
		"go.blocked",
		"go.milestones",
		"go.epics",
		"go.cycles",
		"go.releases",
		"go.changelog",
		"go.docs",
		"go.agents",
		"go.activity",
		"settings.open",
	],
	issue: [
		"create.issue",
		"create.issue-full",
		"issue.status",
		"issue.priority",
		"issue.assignee",
		"comment.write",
		"issue.open-default",
		"question.choose",
	],
	list: [
		"list.down",
		"list.up",
		"list.first",
		"list.last",
		"board.left",
		"board.right",
		"list.open",
		"list.close",
		"list.filter",
		"select.toggle",
		"select.down",
		"select.up",
		"select.all",
		"order.up",
		"order.down",
		"order.top",
		"order.bottom",
		"board.move-left",
		"board.move-right",
		"move.undo",
		"move.redo",
	],
	// The document editor's own keys (SHIP-224.2), loaded as the reference opens.
	editor: [
		"bold",
		"italic",
		"strike",
		"code",
		"link",
		"task",
		"bullet",
		"number",
		"block",
		"menu",
		"name",
		"toolbar",
		"check",
		"check.tree",
		"indent",
		"outdent",
		"line.up",
		"line.down",
		"line.delete",
		"find",
		"save",
		"undo",
		"redo",
	],
};

/** Atlas on the software workflow, and Studio with one issue. */
async function openBoard(): Promise<{ m: Machine; atlas: string; page: Page; errors: string[] }> {
	const m = machine();
	const atlas = m.project("atlas");
	const studio = m.folder("dev/studio");
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(shipfr(["workflow", "use", "software", "--map", "todo=ready"], atlas, m).code).toBe(0);
	expect(
		shipfr(["project", "add", "--init", "--key", "STU", "--name", "Studio"], studio, m).code,
	).toBe(0);
	expect(shipfr(["issue", "create", "--title", "Sketch the sign-in page"], studio, m).code).toBe(0);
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
	return { m, atlas, page, errors };
}

const REFERENCE = "[data-shortcut-reference]";
const path = (page: Page): string => new URL(page.url()).pathname;
const focusedIssue = (page: Page): Promise<string | undefined> =>
	js(page, `document.activeElement?.dataset.issue`);
/** Focus is somewhere real: never the page itself, and never an element that went. */
const focusKept = (page: Page): Promise<boolean> =>
	js(
		page,
		`document.activeElement !== null && document.activeElement !== document.body && document.activeElement.isConnected`,
	);

/** The palette is open at the issue's `field` choices, its input focused. */
async function choices(page: Page, field: string): Promise<void> {
	await shows(page, `document.activeElement?.hasAttribute("data-palette-input")`);
	await shows(page, `document.querySelector('[data-palette-item^="choice:${field}:"]') !== null`);
}

/** Types to narrow the palette's choices and picks the first with Enter; the palette closes. */
async function pick(page: Page, text: string): Promise<void> {
	await page.keyboard.type(text);
	await page.keyboard.press("Enter");
	await shows(page, `document.querySelector("[data-palette]") === null`);
}

/** Presses keys in turn, as a person does (G then B). */
async function chord(page: Page, ...keys: string[]): Promise<void> {
	for (const key of keys) await page.keyboard.press(key);
}

/** The issue file's `key`, without quotes, once it reads `value` (the write lands just after the page shows it). */
async function waitForField(
	atlas: string,
	id: string,
	key: string,
	value: string,
): Promise<string> {
	const dir = join(atlas, ".shipfr", "issues");
	const name = readdirSync(dir).find((each) => each.startsWith(`${id}-`));
	if (name === undefined) throw new Error(`no file for ${id}`);
	const read = (): string | undefined =>
		new RegExp(`^${key}: "?(.*?)"?$`, "m").exec(readFileSync(join(dir, name), "utf8"))?.[1];
	const deadline = Date.now() + 5_000;
	while (Date.now() < deadline && read() !== value) {
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	return read() ?? "";
}

describe.skipIf(browser === null)("the shortcut map in a browser (SHIP-299.2)", () => {
	it("lists every shortcut by group in the reference, from ? and the sidebar, and Esc gives focus back", async () => {
		const { page, errors } = await openBoard();
		await page.focus('[data-issue="ATL-42"]');
		await page.keyboard.press("?");
		await page.waitForSelector(`${REFERENCE} [data-shortcut-entry="bold"]`);
		const groups = await js<Record<string, string[]>>(
			page,
			`Object.fromEntries([...document.querySelectorAll("[data-shortcut-group]")].map((g) => [g.dataset.shortcutGroup, [...g.querySelectorAll("[data-shortcut-entry]")].map((e) => e.dataset.shortcutEntry)]))`,
		);
		expect(groups).toStrictEqual(MAP);
		expect(
			await js(page, `document.querySelector('[data-shortcut-group="editor"]').innerText`),
		).toContain("is a link's while text is selected or the cursor is in a link");
		// S, P, A and O are said to act on the open issue, else the selected one.
		expect(
			await js(page, `document.querySelector(${JSON.stringify(REFERENCE)}).innerText`),
		).toContain("S, P, A and O act on the open issue (page or pane), else the selected one.");
		// The keys as words, as the palette shows them: one map.
		expect(
			await js(
				page,
				`[...document.querySelectorAll('[data-shortcut-entry="go.backlog"] [data-shortcut]')].map((e) => e.dataset.shortcut)`,
			),
		).toStrictEqual(["G then B"]);
		expect(
			await js(
				page,
				`[...document.querySelectorAll('[data-shortcut-entry="list.down"] [data-shortcut]')].map((e) => e.dataset.shortcut)`,
			),
		).toStrictEqual(["J", "Down arrow"]);
		// Keys don't reach the list under it.
		await page.keyboard.press("j");
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector(${JSON.stringify(REFERENCE)}) === null`);
		expect(await focusedIssue(page)).toBe("ATL-42");

		// ? again closes it.
		await page.keyboard.press("?");
		await page.waitForSelector(REFERENCE);
		await page.keyboard.press("?");
		await shows(page, `document.querySelector(${JSON.stringify(REFERENCE)}) === null`);

		// The mouse: Keyboard shortcuts in the sidebar's Help menu (SHIP-366). Closing it gives focus back to Help.
		await page.click("[data-help-menu]");
		// Its key is announced through aria-keyshortcuts, as the old sidebar row's was: the ? chip is hidden.
		await page.waitForSelector("[data-open-shortcuts]");
		expect(
			await js(
				page,
				`document.querySelector("[data-open-shortcuts]").getAttribute("aria-keyshortcuts")`,
			),
		).toBe("?");
		await page.click("[data-open-shortcuts]");
		await page.waitForSelector(REFERENCE);
		// Once the menu has faded out, as when a person reads the reference first: its item can't take focus back.
		await shows(page, `document.querySelector("[data-open-shortcuts]") === null`);
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector(${JSON.stringify(REFERENCE)}) === null`);
		await shows(page, `document.activeElement?.hasAttribute("data-help-menu")`);

		// The same menu's Docs and Send feedback: links to a new tab, with no referrer, so this page's address (a project's
		// key, this machine's port) never goes with them; Send feedback is the bug report form with the version filled in.
		await page.click("[data-help-menu]");
		await page.waitForSelector("[data-send-feedback]");
		expect(
			await js(
				page,
				`["[data-help-docs]", "[data-send-feedback]"].map((s) => { const a = document.querySelector(s); return [a.textContent, a.getAttribute("href"), a.target, a.rel]; })`,
			),
		).toStrictEqual([
			["Docs", "https://shipfr.dev/docs/", "_blank", "noopener noreferrer"],
			[
				"Send feedback",
				`https://github.com/oneneural/shipfr/issues/new?template=bug_report.yml&version=${encodeURIComponent(VERSION)}`,
				"_blank",
				"noopener noreferrer",
			],
		]);
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector("[data-send-feedback]") === null`);

		// The palette's command, which shows the same key. Keys typed at once after Ctrl+K reach its input: it has focus
		// as it opens, not a frame later (SHIP-304).
		await page.keyboard.press("Control+k");
		expect(await js(page, `document.activeElement?.hasAttribute("data-palette-input")`)).toBe(true);
		await page.keyboard.type("keyboard shortcuts");
		await shows(
			page,
			`document.querySelector('[data-palette-item="command:reference"][data-active] [data-shortcut]')?.dataset.shortcut === "Question mark"`,
		);
		await page.keyboard.press("Enter");
		await page.waitForSelector(REFERENCE);
		await page.keyboard.press("Escape");
		expect(errors).toStrictEqual([]);
	});

	it("reaches every project view and search with G chords, and switches project with ⌘⇧P", async () => {
		const { page, errors } = await openBoard();
		await page.focus('[data-issue="ATL-42"]');
		const views: readonly [string, string][] = [
			["o", "/projects/ATL/overview"],
			["b", "/projects/ATL/backlog"],
			["x", "/projects/ATL/blocked"],
			["m", "/projects/ATL/milestones"],
			["d", "/projects/ATL/docs"],
			["i", "/projects/ATL"],
		];
		for (const [key, to] of views) {
			await chord(page, "g", key);
			await shows(page, `location.pathname === ${JSON.stringify(to)}`);
			// The row that had focus went with its view: focus is on the new view, never lost.
			await shows(page, `document.activeElement !== document.body`);
			expect(await focusKept(page)).toBe(true);
		}
		await chord(page, "g", "s");
		await shows(page, `location.pathname === "/search"`);
		await shows(page, `document.activeElement?.id === "search-input"`);
		// Typing in the box is typing: G then D types, and goes nowhere.
		await chord(page, "g", "d");
		expect(path(page)).toBe("/search");
		expect(await js(page, `document.activeElement.value`)).toBe("gd");

		// ⌘⇧P (Ctrl+Shift+P) opens Switch project's list, typing included, its input focused: a project is a few keys away.
		await page.keyboard.press("Control+Shift+P");
		await shows(page, `document.activeElement?.hasAttribute("data-palette-input")`);
		await shows(page, `document.querySelector('[data-palette-item^="choice:project:"]') !== null`);
		await page.keyboard.type("studio");
		await page.keyboard.press("Enter");
		await shows(page, `location.pathname === "/projects/STU"`);
		expect(errors).toStrictEqual([]);
	});

	it("opens the selected issue's status, priority and assignee choices with S, P and A, and saves", async () => {
		const { atlas, page, errors } = await openBoard();
		await page.focus('[data-issue="ATL-43"]');
		await page.keyboard.press("s");
		await shows(page, `document.activeElement?.hasAttribute("data-palette-input")`);
		await shows(page, `document.querySelector('[data-palette-item^="choice:status:"]') !== null`);
		expect(
			await js(
				page,
				`[...document.querySelectorAll("[data-palette-item]")].map((e) => e.dataset.paletteItem)`,
			),
		).toStrictEqual([
			"choice:status:specification",
			"choice:status:ready",
			"choice:status:in_progress",
			"choice:status:canceled",
		]);
		// Specification: a move with no gate, so it lands (In Progress needs a claim on this workflow).
		await page.keyboard.type("spec");
		await page.keyboard.press("Enter");
		await shows(page, `document.querySelector("[data-palette]") === null`);
		await shows(page, `document.activeElement?.dataset.issue === "ATL-43"`);
		expect(await waitForField(atlas, "ATL-43", "status", "specification")).toBe("specification");
		// Saved, which rests as All saved after 2 s.
		await shows(page, `/\\bSaved\\b|All saved/.test(document.body.innerText)`);

		await page.keyboard.press("p");
		await shows(page, `document.activeElement?.hasAttribute("data-palette-input")`);
		await shows(
			page,
			`document.querySelector('[data-palette-item="choice:priority:low"]') !== null`,
		);
		await page.keyboard.type("low");
		await page.keyboard.press("Enter");
		expect(await waitForField(atlas, "ATL-43", "priority", "low")).toBe("low");
		await shows(page, `document.activeElement?.dataset.issue === "ATL-43"`);

		await page.keyboard.press("a");
		await shows(page, `document.activeElement?.hasAttribute("data-palette-input")`);
		await shows(page, `document.querySelector('[data-palette-item^="choice:assignee:"]') !== null`);
		await page.keyboard.type("kim");
		await shows(
			page,
			`document.querySelector('[data-palette-item="choice:assignee:kim"]') !== null`,
		);
		await page.keyboard.press("Enter");
		expect(await waitForField(atlas, "ATL-43", "assignee", "kim")).toBe("kim");
		await shows(page, `document.activeElement?.dataset.issue === "ATL-43"`);
		expect(errors).toStrictEqual([]);
	});

	it("opens the palette at the open issue's choices with S, P and A on the page loaded directly, in turn, and saves", async () => {
		const { atlas, page, errors } = await openBoard();
		await page.goto(new URL("/projects/ATL/issues/ATL-43", page.url()).href);
		// As soon as the page shows, whether or not it has read the project's list yet: the key waits for it.
		await page.waitForSelector("[data-issue-page]");
		await page.keyboard.press("s");
		await choices(page, "status");
		expect(
			await js(
				page,
				`[...document.querySelectorAll("[data-palette-item]")].map((e) => e.dataset.paletteItem)`,
			),
		).toStrictEqual([
			"choice:status:specification",
			"choice:status:ready",
			"choice:status:in_progress",
			"choice:status:canceled",
		]);
		await pick(page, "spec");
		expect(await waitForField(atlas, "ATL-43", "status", "specification")).toBe("specification");
		await shows(
			page,
			`document.querySelector('[data-issue-page] [data-edit="status"]')?.dataset.value === "specification"`,
		);

		// Straight after: P sets the priority, A the assignee, each saved.
		await page.keyboard.press("p");
		await choices(page, "priority");
		await pick(page, "Urgent");
		expect(await waitForField(atlas, "ATL-43", "priority", "urgent")).toBe("urgent");
		await page.keyboard.press("a");
		await choices(page, "assignee");
		await page.keyboard.type("kim");
		await shows(
			page,
			`document.querySelector('[data-palette-item="choice:assignee:kim"]') !== null`,
		);
		await page.keyboard.press("Enter");
		expect(await waitForField(atlas, "ATL-43", "assignee", "kim")).toBe("kim");
		// Saved, which rests as All saved after 2 s.
		await shows(page, `/\\bSaved\\b|All saved/.test(document.body.innerText)`);

		// Whatever in the issue has focus, but a text field: a field's button, a task-list box.
		await page.focus('[data-issue-page] [data-edit="priority"]');
		await page.keyboard.press("p");
		await choices(page, "priority");
		await pick(page, "Low");
		expect(await waitForField(atlas, "ATL-43", "priority", "low")).toBe("low");
		await shows(page, `document.activeElement?.dataset.edit === "priority"`);
		expect(errors).toStrictEqual([]);
	});

	it("acts on the issue open in the pane with S, P and A, P right after a status change included", async () => {
		const { m, atlas, page, errors } = await openBoard();
		await page.context().addCookies([PANE_COOKIE]);
		await page.reload();
		await page.waitForSelector('[data-issue="ATL-42"]');
		await page.focus('[data-issue="ATL-42"]');
		await page.keyboard.press("Enter");
		await page.waitForSelector('[data-open-issue] [data-edit="status"]');
		await shows(page, `document.activeElement?.dataset.issue === "ATL-42"`);

		await page.keyboard.press("s");
		await choices(page, "status");
		await pick(page, "Specification");
		await page.keyboard.press("p");
		await choices(page, "priority");
		await pick(page, "Medium");
		await page.keyboard.press("a");
		await choices(page, "assignee");
		await page.keyboard.type("kim");
		await shows(
			page,
			`document.querySelector('[data-palette-item="choice:assignee:kim"]') !== null`,
		);
		await page.keyboard.press("Enter");
		expect(await waitForField(atlas, "ATL-42", "status", "specification")).toBe("specification");
		expect(await waitForField(atlas, "ATL-42", "priority", "medium")).toBe("medium");
		expect(await waitForField(atlas, "ATL-42", "assignee", "kim")).toBe("kim");
		// Focus went back to the row it came from.
		await shows(page, `document.activeElement?.dataset.issue === "ATL-42"`);

		// The row becomes a new element while the palette is open: here a move from the CLI takes it to another group, as
		// an agent's would, or the palette's own edit when its render lands after the next key (SHIP-306.1). Closing the
		// palette still puts focus on the row, never on the page.
		await js(page, `(window.shipfrRow = document.activeElement, true)`);
		await page.keyboard.press("p");
		await choices(page, "priority");
		expect(shipfr(["issue", "move", "ATL-42", "--to", "ready"], atlas, m).code).toBe(0);
		await shows(
			page,
			`!window.shipfrRow.isConnected && document.querySelector('[data-issue="ATL-42"]') !== null`,
		);
		await page.keyboard.press("Escape");
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector("[data-palette]") === null`);
		await shows(page, `document.activeElement?.dataset.issue === "ATL-42"`);

		// A task-list box in the issue has focus: S still opens the issue's status choices.
		await page.focus('[data-open-issue] input[type="checkbox"]');
		await page.keyboard.press("s");
		await choices(page, "status");
		// Esc goes back to the commands, then closes, and focus is back on the box.
		await page.keyboard.press("Escape");
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector("[data-palette]") === null`);
		await shows(page, `document.activeElement?.type === "checkbox"`);
		expect(errors).toStrictEqual([]);
	});

	it("finds a priority by its name when typed in the open issue's priority menu", async () => {
		const { atlas, page, errors } = await openBoard();
		await page.goto(new URL("/projects/ATL/issues/ATL-43", page.url()).href);
		await page.click('[data-issue-page] [data-edit="priority"]');
		await page.waitForSelector('[role="menu"] [data-priority-option="high"]');
		await page.keyboard.type("High");
		await shows(page, `document.activeElement?.dataset.priorityOption === "high"`);
		await page.keyboard.press("Enter");
		expect(await waitForField(atlas, "ATL-43", "priority", "high")).toBe("high");
		expect(errors).toStrictEqual([]);
	});

	it("goes back to the issue and the view you came from with B, focus on it", async () => {
		const { page, errors } = await openBoard();
		await page.focus('[data-issue="ATL-43"]');
		await chord(page, "g", "d");
		await shows(page, `location.pathname === "/projects/ATL/docs"`);
		await page.keyboard.press("b");
		await shows(page, `location.pathname === "/projects/ATL"`);
		await shows(page, `document.activeElement?.dataset.issue === "ATL-43"`);

		// Twice away: back to the milestones, then to the list and its issue.
		await chord(page, "g", "m");
		await shows(page, `location.pathname === "/projects/ATL/milestones"`);
		await chord(page, "g", "o");
		await shows(page, `location.pathname === "/projects/ATL/overview"`);
		await page.keyboard.press("b");
		await shows(page, `location.pathname === "/projects/ATL/milestones"`);
		expect(await focusKept(page)).toBe(true);
		await page.keyboard.press("b");
		await shows(page, `location.pathname === "/projects/ATL"`);
		await shows(page, `document.activeElement?.dataset.issue === "ATL-43"`);
		// Nothing further back: B does nothing.
		await page.keyboard.press("b");
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(path(page)).toBe("/projects/ATL");
		expect(errors).toStrictEqual([]);
	});

	it("fires nothing while typing in a field, in a menu or in a dialog", async () => {
		const { page, errors } = await openBoard();
		// Quick create's title: letters, ? and G chords are text.
		await page.focus('[data-issue="ATL-42"]');
		await page.keyboard.press("c");
		await shows(page, `document.activeElement?.hasAttribute("data-create-title")`);
		await page.keyboard.type("gd?sb");
		expect(path(page)).toBe("/projects/ATL");
		expect(await js(page, `document.querySelector(${JSON.stringify(REFERENCE)}) === null`)).toBe(
			true,
		);
		expect(await js(page, `document.activeElement.value`)).toBe("gd?sb");
		await page.keyboard.press("Escape");

		// The filter menu: S and ? are the menu's (or nothing).
		await page.focus('[data-issue="ATL-42"]');
		await page.keyboard.press("f");
		await page.waitForSelector('[role="menu"]');
		await page.keyboard.press("?");
		await page.keyboard.press("s");
		expect(await js(page, `document.querySelector("[data-palette]") === null`)).toBe(true);
		expect(await js(page, `document.querySelector(${JSON.stringify(REFERENCE)}) === null`)).toBe(
			true,
		);
		await page.keyboard.press("Escape");

		// The palette: typing G then D searches, and goes nowhere.
		await page.keyboard.press("Control+k");
		await shows(page, `document.activeElement?.hasAttribute("data-palette-input")`);
		await chord(page, "g", "d");
		expect(path(page)).toBe("/projects/ATL");
		await page.keyboard.press("Escape");

		// ⌘ with a letter is the browser's: ⌘C or Ctrl+C never creates an issue.
		await page.focus('[data-issue="ATL-42"]');
		await page.keyboard.press("Control+c");
		expect(await js(page, `document.querySelector("[data-create-title]") === null`)).toBe(true);
		expect(errors).toStrictEqual([]);
	});
});
