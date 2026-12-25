import { readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, IssueList, IssueShow, WebOpen } from "@shipfr/contracts";
import type { Browser, ConsoleMessage, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-289.5: filtering and sorting a project's issues in a real browser (web-harness.ts), against the built binary
// and web build. The filter and the sort are a view of the one issue list the page reads, kept in the URL; a sort other
// than the manual order turns reordering off, and the board still moves cards between columns.

interface Opened {
	readonly m: Machine;
	readonly atlas: string;
	/** A signed-in page on Atlas's issues, as the list, at `search` when given. */
	readonly open: (search?: string) => Promise<Page>;
	readonly errors: () => string[];
	/** A status's issues as `shipfr issue list` orders them. */
	readonly cli: (status: string) => string[];
	readonly status: (ref: string) => string | null;
}

/** An issue file of Atlas by its ID. */
function fileOf(atlas: string, id: string): string {
	const folder = join(atlas, ".shipfr", "issues");
	const name = readdirSync(folder).find((each) => each.startsWith(`${id}-`));
	if (name === undefined) throw new Error(`no file for ${id}`);
	return join(folder, name);
}

/**
 * Atlas with two milestones and issues across labels, priorities, types, assignees and milestones. In the manual
 * order, To Do holds ATL-46, 42, 43, 44 and 45; then ATL-31 In Progress, ATL-9 Review and ATL-41 Done.
 *
 * | Issue  | Priority | Type    | Labels                  | Assignee | Milestone | Created          | Updated    |
 * | ATL-42 | High     | feature | backend, security, auth | ship-cl  | m-1       | 2026-11-29 10:05 | 2026-12-03 |
 * | ATL-43 | Low      | bug     | ui                      |          | m-2       | 2026-11-29 10:06 | 2026-11-01 |
 * | ATL-44 | High     | bug     | ui                      | ship-cl  |           | 2026-11-30       | 2026-12-01 |
 * | ATL-45 | Medium   | feature |                         |          |           | 2026-12-01       | 2026-11-20 |
 * | ATL-46 |          | docs    | docs                    |          |           | 2026-12-02       | 2026-11-15 |
 * | ATL-31 | Urgent   | feature | auth, ui                | dana     | m-1       |                  |            |
 * | ATL-9  |          |         | docs                    |          |           |                  |            |
 * | ATL-41 | Medium   |         |                         |          |           |                  |            |
 */
async function openAtlas(): Promise<Opened> {
	const m = machine();
	const atlas = m.project("atlas");
	const run = (...args: string[]): void => {
		const out = shipfr(args, atlas, m);
		if (out.code !== 0) throw new Error(`${args.join(" ")}: ${out.stdout}${out.stderr}`);
	};
	run("project", "add");
	run("milestone", "create", "--title", "Email sign-in");
	run("milestone", "create", "--title", "Trip sharing");
	run("issue", "edit", "ATL-42", "--milestone", "m-1", "--type", "feature", "--add-label", "auth");
	run(
		"issue",
		"edit",
		"ATL-43",
		"--milestone",
		"m-2",
		"--type",
		"bug",
		"--add-label",
		"ui",
		"--priority",
		"low",
	);
	run(
		"issue",
		"edit",
		"ATL-31",
		"--milestone",
		"m-1",
		"--type",
		"feature",
		"--add-label",
		"auth",
		"--add-label",
		"ui",
	);
	run(
		"issue",
		"create",
		"--title",
		"Fix the header overflow",
		"--type",
		"bug",
		"--priority",
		"high",
		"--labels",
		"ui",
		"--assignee",
		"ship-cl",
	);
	run("issue", "create", "--title", "Add trip export", "--type", "feature", "--priority", "medium");
	run("issue", "create", "--title", "Document the sign-in", "--type", "docs", "--labels", "docs");
	run("issue", "rank", "ATL-46", "--top");
	// Creation times a second apart at most from the CLI; these make the created sort's order plain.
	for (const [id, at] of [
		["ATL-44", "2026-11-30T09:00:00Z"],
		["ATL-45", "2026-12-01T09:00:00Z"],
		["ATL-46", "2026-12-02T09:00:00Z"],
	] as const) {
		const file = fileOf(atlas, id);
		writeFileSync(
			file,
			readFileSync(file, "utf8").replace(/^created_at: .*$/m, `created_at: "${at}"`),
		);
	}
	for (const [id, at] of [
		["ATL-42", "2026-12-03T09:00:00Z"],
		["ATL-43", "2026-11-01T09:00:00Z"],
		["ATL-44", "2026-12-01T09:00:00Z"],
		["ATL-45", "2026-11-20T09:00:00Z"],
		["ATL-46", "2026-11-15T09:00:00Z"],
	] as const) {
		const time = new Date(at);
		utimesSync(fileOf(atlas, id), time, time);
	}
	await startService(m);
	const logged: string[] = [];
	const open = async (search = ""): Promise<Page> => {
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
		await page.waitForSelector('[data-issue="ATL-46"]');
		if (search !== "") {
			await page.goto(`${new URL(page.url()).origin}/projects/ATL${search}`);
			await page.waitForSelector("[data-issue-filter]");
		}
		return page;
	};
	const cli = (status: string): string[] => {
		const out = JSON.parse(
			shipfr(["issue", "list", "--status", status, "--json"], atlas, m).stdout,
		) as Envelope<IssueList>;
		if (!out.ok) throw new Error(JSON.stringify(out.error));
		return out.data.issues.map((issue) => issue.id ?? "");
	};
	const status = (ref: string): string | null => {
		const out = JSON.parse(
			shipfr(["issue", "show", ref, "--json"], atlas, m).stdout,
		) as Envelope<IssueShow>;
		if (!out.ok) throw new Error(JSON.stringify(out.error));
		return out.data.issue.status;
	};
	return { m, atlas, open, errors: () => [...logged], cli, status };
}

const rowsExpression = `[...document.querySelectorAll("[data-issue-list] [data-issue]")].map((row) => row.dataset.issue)`;

/** Waits until the list (or the board) shows exactly `rows`, in order. */
async function showsRows(page: Page, rows: readonly string[]): Promise<void> {
	await shows(page, `${rowsExpression}.join() === ${JSON.stringify(rows.join())}`);
}

/** The To Do column's cards, or the To Do group's rows. */
const todo = (page: Page): Promise<string[]> =>
	js<string[]>(
		page,
		`[...document.querySelectorAll('[data-column="todo"] [data-issue], section[aria-labelledby="group-todo"] [data-issue]')].map((each) => each.dataset.issue)`,
	);

const search = (page: Page): string => new URL(page.url()).search;
const heading = (page: Page): Promise<string> =>
	js<string>(page, `document.querySelector("h1").textContent`);
const announced = `document.querySelector("[data-order-announce]").textContent`;

/** Opens the filter with the mouse and toggles a field's value (`labels:ui`, `types:none`). */
async function pick(page: Page, value: string): Promise<void> {
	const field = value.slice(0, value.indexOf(":"));
	if ((await js<string | null>(page, `document.querySelector("[data-filter-field]")`)) === null)
		await page.click("[data-issue-filter]");
	await page.hover(`[data-filter-field="${field}"]`);
	await page.click(`[data-filter-value="${value}"]`);
}

async function closeMenus(page: Page): Promise<void> {
	await page.keyboard.press("Escape");
	await shows(page, `document.querySelector("[data-filter-field], [data-sort]") === null`);
}

/** Chooses a sort and a direction in the Display menu. */
async function sortBy(page: Page, key: string, direction?: "asc" | "desc"): Promise<void> {
	await page.click("[data-issue-sort]");
	await page.click(`[data-sort="${key}"]`);
	if (direction !== undefined) await page.click(`[data-sort-direction="${direction}"]`);
	await closeMenus(page);
}

describe.skipIf(browser === null)("filtering and sorting in the browser (SHIP-289.5)", () => {
	it("filters by each field, from the keyboard and the mouse, each with its chip", async () => {
		const { open, errors } = await openAtlas();
		const page = await open();
		await showsRows(page, [
			"ATL-46",
			"ATL-42",
			"ATL-43",
			"ATL-44",
			"ATL-45",
			"ATL-31",
			"ATL-9",
			"ATL-41",
		]);

		// The keyboard alone: F, ↓ to Label (past State, Blocked and Claimed), → into its values, ↓ to ui, Space; Esc closes the whole filter.
		await page.keyboard.press("f");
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
		// The menu takes focus a frame after it shows, late enough on a Mac's runner for a press at once to miss it
		// (SHIP-364.31). Then each press waits for the one before it to land, so a lost one is named.
		await shows(page, `document.activeElement?.getAttribute("role") === "menu"`);
		for (const field of ["state", "blocked", "claimed", "labels"]) {
			await page.keyboard.press("ArrowDown");
			await shows(page, `document.activeElement?.dataset.filterField === "${field}"`);
		}
		await page.keyboard.press("ArrowRight");
		await page.waitForSelector("[data-filter-value]");
		const labels = await js<string[]>(
			page,
			`[...document.querySelectorAll("[data-filter-value]")].map((each) => each.dataset.filterValue + " " + each.textContent)`,
		);
		expect(labels).toStrictEqual([
			"labels:none No label2",
			"labels:auth auth2",
			"labels:backend backend1",
			"labels:docs docs2",
			"labels:security security1",
			"labels:ui ui3",
		]);
		// The submenu takes focus on its first value, "none".
		await shows(page, `document.activeElement?.dataset.filterValue === "labels:none"`);
		for (const label of ["auth", "backend", "docs", "security", "ui"]) {
			await page.keyboard.press("ArrowDown");
			await shows(page, `document.activeElement?.dataset.filterValue === "labels:${label}"`);
		}
		await page.keyboard.press(" ");
		await showsRows(page, ["ATL-43", "ATL-44", "ATL-31"]);
		await closeMenus(page);
		expect(search(page)).toBe("?label=ui");
		expect(await heading(page)).toContain("3 of 8 issues");
		expect(
			await js<string[]>(
				page,
				`[...document.querySelectorAll("[data-filter-chip]")].map((each) => each.textContent)`,
			),
		).toStrictEqual(["Label: ui"]);
		await page.click('[aria-label="Remove the filter Label: ui"]');
		await showsRows(page, [
			"ATL-46",
			"ATL-42",
			"ATL-43",
			"ATL-44",
			"ATL-45",
			"ATL-31",
			"ATL-9",
			"ATL-41",
		]);
		expect(search(page)).toBe("");

		// Each field by the mouse, its none choice too; one value at a time.
		const cases: [string, string[], string][] = [
			["labels:none", ["ATL-45", "ATL-41"], "Label: No label"],
			["priorities:urgent", ["ATL-31"], "Priority: Urgent"],
			["priorities:none", ["ATL-46", "ATL-9"], "Priority: No priority"],
			["types:bug", ["ATL-43", "ATL-44"], "Type: bug"],
			["types:none", ["ATL-9", "ATL-41"], "Type: No type"],
			["assignees:ship-cl", ["ATL-42", "ATL-44"], "Assignee: ship-cl"],
			["assignees:none", ["ATL-46", "ATL-43", "ATL-45", "ATL-9", "ATL-41"], "Assignee: Unassigned"],
			["milestones:m-1", ["ATL-42", "ATL-31"], "Milestone: m-1 Email sign-in"],
			[
				"milestones:none",
				["ATL-46", "ATL-44", "ATL-45", "ATL-9", "ATL-41"],
				"Milestone: No milestone",
			],
		];
		for (const [value, rows, chip] of cases) {
			await pick(page, value);
			await showsRows(page, rows);
			await closeMenus(page);
			expect(
				await js<string[]>(
					page,
					`[...document.querySelectorAll("[data-filter-chip]")].map((each) => each.textContent)`,
				),
			).toStrictEqual([chip]);
			await page.click("[data-filter-clear]");
			await shows(page, `${rowsExpression}.length === 8`);
		}
		// State and Blocked are fields like the others.
		await page.click("[data-issue-filter]");
		await page.hover('[data-filter-field="state"]');
		await page.click('[data-filter-state="in_progress"]');
		await showsRows(page, ["ATL-31"]);
		await closeMenus(page);
		await page.click("[data-filter-clear]");
		await page.click("[data-issue-filter]");
		await page.hover('[data-filter-field="blocked"]');
		await page.click('[data-filter-blocked="blocked"]');
		await showsRows(page, ["ATL-42"]);
		await closeMenus(page);
		expect(errors()).toStrictEqual([]);
	});

	it("combines filters: values of one field add up, fields narrow each other, and each chip takes one away", async () => {
		const { open, errors } = await openAtlas();
		const page = await open();
		await pick(page, "types:feature");
		await showsRows(page, ["ATL-42", "ATL-45", "ATL-31"]);
		await pick(page, "types:docs");
		await showsRows(page, ["ATL-46", "ATL-42", "ATL-45", "ATL-31"]);
		await pick(page, "milestones:m-1");
		await showsRows(page, ["ATL-42", "ATL-31"]);
		await pick(page, "labels:ui");
		await showsRows(page, ["ATL-31"]);
		await closeMenus(page);
		expect(search(page)).toBe("?label=ui&type=feature,docs&milestone=m-1");
		expect(await heading(page)).toContain("1 of 8 issues");
		await page.click('[aria-label="Remove the filter Label: ui"]');
		await showsRows(page, ["ATL-42", "ATL-31"]);
		await page.click('[aria-label="Remove the filter Milestone: m-1 Email sign-in"]');
		await showsRows(page, ["ATL-46", "ATL-42", "ATL-45", "ATL-31"]);

		// The board narrows its cards the same way, and keeps its empty columns to drop into.
		await page.click('[data-layout="board"]');
		await page.waitForSelector("[data-issue-board]");
		await shows(page, `${rowsExpression}.join() === "ATL-46,ATL-42,ATL-45,ATL-31"`);
		expect(await heading(page)).toContain("4 of 8 issues");
		expect(
			await js<string[]>(
				page,
				`[...document.querySelectorAll("[data-column]")].map((column) => column.dataset.column)`,
			),
		).toStrictEqual(["todo", "in_progress", "review", "done", "canceled"]);
		await page.click("[data-filter-clear]");
		await shows(page, `${rowsExpression}.length === 8`);
		expect(errors()).toStrictEqual([]);
	});

	it("keeps the filter and the sort in the URL: a reload and a fresh page at the link show the same view", async () => {
		const { open, errors } = await openAtlas();
		const page = await open();
		await pick(page, "types:bug");
		await pick(page, "types:feature");
		await closeMenus(page);
		await sortBy(page, "priority", "asc");
		const view = "?type=bug,feature&sort=priority&dir=asc";
		expect(search(page)).toBe(view);
		const rows = ["ATL-43", "ATL-45", "ATL-42", "ATL-44", "ATL-31"];
		await showsRows(page, rows);

		await page.reload();
		await showsRows(page, rows);
		expect(await heading(page)).toContain("5 of 8 issues");

		// Opening an issue and coming back keeps the view.
		await page.click('[data-issue="ATL-44"]');
		await shows(page, `location.pathname.endsWith("/issues/ATL-44")`);
		expect(search(page)).toBe(view);
		await page.keyboard.press("Escape");
		await showsRows(page, rows);
		expect(search(page)).toBe(view);

		// Someone else's browser, at the shared link.
		const other = await open(view);
		await showsRows(other, rows);
		expect(await heading(other)).toContain("5 of 8 issues");
		expect(
			await js<string[]>(
				other,
				`[...document.querySelectorAll("[data-filter-chip]")].map((each) => each.textContent)`,
			),
		).toStrictEqual(["Type: bug, feature"]);
		expect(await js<string>(other, `document.querySelector("[data-issue-sort]").textContent`)).toBe(
			"Priority",
		);
		// A value the URL names that no issue has still filters, to nothing, and can be taken away.
		const nothing = await open("?label=nope");
		await shows(nothing, `document.body.textContent.includes("No issues match the filter.")`);
		await nothing.click('[aria-label="Remove the filter Label: nope"]');
		await shows(nothing, `${rowsExpression}.length === 8`);
		expect(errors()).toStrictEqual([]);
	});

	it("keeps focus on the filter bar as chips are removed from the keyboard, and on Filter after Clear", async () => {
		const { open, errors } = await openAtlas();
		const page = await open("?label=ui&type=bug&milestone=m-2");
		await showsRows(page, ["ATL-43"]);
		const focused = `(document.activeElement?.closest("[data-filter-chip]")?.dataset.filterChip ?? (document.activeElement?.hasAttribute("data-issue-filter") ? "filter" : document.activeElement?.tagName))`;
		// The middle chip's ×: focus goes to the next chip's ×.
		await page.focus('[data-filter-chip="types"] button');
		await page.keyboard.press("Enter");
		await shows(page, `location.search === "?label=ui&milestone=m-2"`);
		await shows(page, `${focused} === "milestones"`);
		expect(search(page)).toBe("?label=ui&milestone=m-2");
		// The last chip's ×: to the previous chip's.
		await page.keyboard.press("Enter");
		await shows(page, `${focused} === "labels"`);
		expect(search(page)).toBe("?label=ui");
		// The only chip's ×, by Space: to the Filter button, where F's menu opens from.
		await page.keyboard.press(" ");
		await shows(page, `${focused} === "filter"`);
		expect(search(page)).toBe("");
		await page.keyboard.press("Enter");
		await page.waitForSelector("[data-filter-field]");
		await closeMenus(page);

		// A click on a chip's × does the same.
		await page.goto(`${new URL(page.url()).origin}/projects/ATL?label=ui&type=bug`);
		await showsRows(page, ["ATL-43", "ATL-44"]);
		await page.click('[data-filter-chip="labels"] button');
		await shows(page, `${focused} === "types"`);

		// Clear: to the Filter button.
		await page.focus("[data-filter-clear]");
		await page.keyboard.press("Enter");
		await shows(page, `${rowsExpression}.length === 8`);
		await shows(page, `${focused} === "filter"`);
		expect(errors()).toStrictEqual([]);
	});

	it("sorts the list and the board by each field, either way, ties in the manual order", async () => {
		const { open, errors } = await openAtlas();
		const page = await open();
		const orders: [string, "asc" | "desc", string[]][] = [
			["priority", "desc", ["ATL-42", "ATL-44", "ATL-45", "ATL-43", "ATL-46"]],
			["priority", "asc", ["ATL-43", "ATL-45", "ATL-42", "ATL-44", "ATL-46"]],
			["created", "desc", ["ATL-46", "ATL-45", "ATL-44", "ATL-43", "ATL-42"]],
			["created", "asc", ["ATL-42", "ATL-43", "ATL-44", "ATL-45", "ATL-46"]],
			["updated", "desc", ["ATL-42", "ATL-44", "ATL-45", "ATL-46", "ATL-43"]],
			["updated", "asc", ["ATL-43", "ATL-46", "ATL-45", "ATL-44", "ATL-42"]],
			["title", "asc", ["ATL-42", "ATL-45", "ATL-46", "ATL-44", "ATL-43"]],
			["title", "desc", ["ATL-43", "ATL-44", "ATL-46", "ATL-45", "ATL-42"]],
			["id", "asc", ["ATL-42", "ATL-43", "ATL-44", "ATL-45", "ATL-46"]],
			["id", "desc", ["ATL-46", "ATL-45", "ATL-44", "ATL-43", "ATL-42"]],
		];
		for (const layout of ["list", "board"] as const) {
			if (layout === "board") {
				await page.click('[data-layout="board"]');
				await page.waitForSelector("[data-issue-board]");
			}
			for (const [key, direction, rows] of orders) {
				await sortBy(page, key, direction);
				await shows(page, `${JSON.stringify(rows.join())} === (${todoExpression}).join()`);
				expect(search(page)).toContain(`sort=${key}`);
			}
			await sortBy(page, "manual");
			expect(search(page)).toBe("");
			expect(await todo(page)).toStrictEqual(["ATL-46", "ATL-42", "ATL-43", "ATL-44", "ATL-45"]);
		}
		expect(errors()).toStrictEqual([]);
	});

	it("turns reordering off under another sort and says why; status moves on the board still work", async () => {
		const { open, errors, cli, status } = await openAtlas();
		const page = await open();
		await sortBy(page, "title");
		const sorted = ["ATL-42", "ATL-45", "ATL-46", "ATL-44", "ATL-43"];
		await shows(page, `${JSON.stringify(sorted.join())} === (${todoExpression}).join()`);
		await shows(
			page,
			`document.querySelector("[data-reorder-off]")?.textContent.includes("Sorted by Title, so reordering is off.")`,
		);
		// The rows' instructions say so too, for screen readers.
		const hint =
			"Sorted by Title, so reordering is off. Choose Manual order in Display to reorder.";
		expect(await js<string>(page, `document.querySelector("[data-order-hint]").textContent`)).toBe(
			hint,
		);
		expect(
			await js<string>(
				page,
				`document.getElementById(document.querySelector('[data-issue="ATL-45"]').getAttribute("aria-describedby")).textContent`,
			),
		).toBe(hint);
		// The keyboard's move says why and moves nothing; the footer no longer offers it.
		await page.focus('[data-issue="ATL-45"]');
		await page.keyboard.press("Alt+ArrowDown");
		await shows(
			page,
			`${announced} === "Reordering is off while sorted by Title. Choose Manual order to reorder."`,
		);
		expect(await todo(page)).toStrictEqual(sorted);
		expect(await js<string>(page, `document.activeElement.dataset.issue`)).toBe("ATL-45");
		expect(
			await js<string | null>(page, `document.querySelector('[aria-label$=" Up Down"]')`),
		).toBe(null);
		// A drag in the group moves nothing either.
		const from = await page.locator('[data-issue="ATL-42"]').boundingBox();
		const to = await page.locator('[data-issue="ATL-43"]').boundingBox();
		if (from === null || to === null) throw new Error("no rows");
		await page.mouse.move(from.x + 40, from.y + 10);
		await page.mouse.down();
		await page.mouse.move(to.x + 40, to.y + 30, { steps: 10 });
		await page.mouse.up();
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(await todo(page)).toStrictEqual(sorted);
		expect(cli("todo")).toStrictEqual(["ATL-46", "ATL-42", "ATL-43", "ATL-44", "ATL-45"]);

		// On the board, a card still moves to another column, by drag and by Alt and an arrow.
		await page.click('[data-layout="board"]');
		await page.waitForSelector("[data-issue-board]");
		const card = await page.locator('[data-issue="ATL-44"]').boundingBox();
		const column = await page.locator('[data-column="in_progress"]').boundingBox();
		if (card === null || column === null) throw new Error("no card");
		await page.mouse.move(card.x + card.width / 2, card.y + 12);
		await page.mouse.down();
		await page.mouse.move(column.x + column.width / 2, column.y + 300, { steps: 10 });
		await page.mouse.up();
		await shows(
			page,
			`document.querySelector('[data-column="in_progress"] [data-issue="ATL-44"]') !== null`,
		);
		expect(status("ATL-44")).toBe("in_progress");
		await page.focus('[data-issue="ATL-44"]');
		await page.keyboard.press("Alt+ArrowLeft");
		await shows(
			page,
			`document.querySelector('[data-column="todo"] [data-issue="ATL-44"]') !== null`,
		);
		expect(status("ATL-44")).toBe("todo");
		await shows(page, `document.activeElement?.dataset.issue === "ATL-44"`);
		// Alt and ↑ in a column says why, as in the list.
		await page.keyboard.press("Alt+ArrowUp");
		await shows(page, `${announced}.startsWith("Reordering is off")`);
		expect(cli("todo")).toStrictEqual(["ATL-46", "ATL-42", "ATL-43", "ATL-44", "ATL-45"]);

		// Back to the manual order: reordering is on again.
		await page.click('[data-layout="list"]');
		await page.click("text=Use manual order");
		await shows(page, `document.querySelector("[data-reorder-off]") === null`);
		expect(await js<string>(page, `document.querySelector("[data-order-hint]").textContent`)).toBe(
			"Alt with the up or down arrow moves the issue in its group, with Shift to its top or bottom. Or drag it.",
		);
		expect(search(page)).toBe("");
		await page.focus('[data-issue="ATL-42"]');
		await page.keyboard.press("Alt+ArrowDown");
		await shows(
			page,
			`${JSON.stringify("ATL-46,ATL-43,ATL-42,ATL-44,ATL-45")} === (${todoExpression}).join()`,
		);
		await shows(page, `${announced}.startsWith("ATL-42 moved")`);
		expect(errors()).toStrictEqual([]);
	});
});

const todoExpression = `[...document.querySelectorAll('[data-column="todo"] [data-issue], section[aria-labelledby="group-todo"] [data-issue]')].map((each) => each.dataset.issue)`;
