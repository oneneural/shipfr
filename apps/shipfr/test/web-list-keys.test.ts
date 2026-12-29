import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, RequestList, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { PROCESS_TIMEOUT } from "../../../test/timeouts.ts";
import { machine } from "./harness.ts";
import { type Machine, startService } from "./service-harness.ts";
import { browser, js, PANE_COOKIE, shows, showsLive } from "./web-harness.ts";

// SHIP-433.3: J, K and Enter in every list, in a real browser (web-harness.ts) against the built binary and web build.
// One table names every list; each is walked with real keys: J and K move focus row by row and stop at the ends, Enter
// opens what the row links to, and going back finds the same row. Then what holds everywhere: no key is taken while the
// person types or a menu or dialog is open, a live update keeps the row or selects the next one, and Enter waits after
// such a move. In the inbox no key answers, approves or withdraws anything.

/** The methods the page may call while keys move about: reads only. */
const WRITE = /\/v1\/(answer|withdraw|review|approve|move|edit|claim|cancel|create|set|resolve)/i;

interface World {
	readonly m: Machine;
	readonly atlas: string;
	readonly address: string;
	/** Runs a command as `actor`, or as dana: in the test's process there is no login name to fall back on. */
	readonly run: (args: readonly string[], actor?: string) => Promise<string>;
	readonly open: (path: string, wait: string) => Promise<Page>;
	/** The page's calls that would change something. */
	readonly writes: () => string[];
}

/**
 * Atlas with at least two rows in every list, and a second project; `more` adds to it before the service starts. The
 * thirty commands run in the test's own process: a process each took most of a test's time, and on a busy machine more
 * than its limit (SHIP-765). One run after the start goes through the service, as the binary's does.
 */
async function world(
	more: (world: Pick<World, "m" | "run">) => Promise<void> = async () => undefined,
): Promise<World> {
	const m = machine();
	const atlas = m.project("atlas");
	const run = async (args: readonly string[], actor = "dana"): Promise<string> => {
		const out = await m.runNow(args, atlas, { SHIPFR_ACTOR: actor });
		if (out.code !== 0) throw new Error(`${args.join(" ")}: ${out.stdout}${out.stderr}`);
		return out.stdout;
	};
	mkdirSync(join(atlas, "docs", "guides"), { recursive: true });
	writeFileSync(join(atlas, "docs", "README.md"), "# Docs\n\nStart here.\n");
	writeFileSync(join(atlas, "docs", "format.md"), "# Format\n\nIDs are kept.\n");
	writeFileSync(join(atlas, "docs", "guides", "install.md"), "# Install\n\nRun it.\n");
	writeFileSync(
		join(atlas, "docs", "decision-1-keep-the-files.md"),
		"---\nid: decision-1\ntitle: Keep the files\nstatus: accepted\n---\nWe keep them.\n",
	);
	await run(["project", "add"]);
	await run(["project", "create", "STU", "--name", "Studio"]);
	await run(["doc", "mount", "docs"]);
	for (const title of ["Trips", "Sign-in", "Search"]) {
		await run(["milestone", "create", "--title", title]);
		await run(["epic", "create", "--title", title]);
	}
	await run(["cycle", "create", "--starts", "2026-01-05", "--ends", "2026-01-18"]);
	await run(["cycle", "create"]);
	for (const version of ["0.1.0", "0.2.0", "0.3.0"]) await run(["release", "create", version]);
	for (const id of ["ATL-31", "ATL-42", "ATL-43"]) {
		await run([
			"issue",
			"edit",
			id,
			"--milestone",
			"m-1",
			"--epic",
			"epic-1",
			"--cycle",
			"cycle-1",
		]);
		await run(["issue", "edit", id, "--release", "0.2.0", "--assignee", "dana"]);
	}
	// The five usual states with a Backlog before them, so the Backlog page has a list.
	mkdirSync(join(atlas, ".shipfr", "workflows"), { recursive: true });
	writeFileSync(join(atlas, ".shipfr", "workflows", "backlog.md"), WORKFLOW);
	await run(["workflow", "use", "backlog.md"]);
	await run(["issue", "create", "--title", "Draw the map", "--status", "backlog"]);
	await run(["issue", "create", "--title", "Pick the tiles", "--status", "backlog"]);
	await run([
		"issue",
		"block",
		"ATL-43",
		"--type",
		"external",
		"--reason",
		"The vendor",
		"--next",
		"They answer",
	]);
	for (const id of ["ATL-41", "ATL-9"]) await run(["issue", "edit", id, "--release", "0.1.0"]);
	await run(["issue", "move", "ATL-9", "--to", "done"]);
	await run(["release", "ship", "0.1.0"]);
	await run(["view", "save", "--name", "High", "--sort", "id"]);
	await run(["issue", "claim", "ATL-31", "--start"], "agent-1");
	await run(["issue", "claim", "ATL-42", "--start"], "agent-2");
	await more({ m, run });
	const { address } = await startService(m);
	const calls: string[] = [];
	const open = async (path: string, wait: string): Promise<Page> => {
		const link = JSON.parse(await run(["open", "--no-browser", "--json"])) as Envelope<WebOpen>;
		if (!link.ok) throw new Error(JSON.stringify(link.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
		});
		onTestFinished(() => context.close());
		const page = await context.newPage();
		const errors: string[] = [];
		page.on("pageerror", (error) => errors.push(error.message));
		onTestFinished(() => expect(errors, "page errors").toStrictEqual([]));
		page.on("request", (request) => {
			if (WRITE.test(new URL(request.url()).pathname)) calls.push(request.url());
		});
		await page.goto(link.data.url);
		await page.waitForSelector('[data-issue="ATL-42"]');
		await page.goto(`${address}${path}`);
		await page.waitForSelector(wait);
		return page;
	};
	return { m, atlas, address, run, open, writes: () => [...calls] };
}

/** The two agents' questions: one with options, one answered in words. */
async function asks({ run }: Pick<World, "run">): Promise<void> {
	const options = ["--option", "a=1 minute", "--option", "b=5 minutes"];
	await run(["issue", "ask", "ATL-42", "When is an index stale?", ...options], "agent-2");
	await run(["issue", "ask", "ATL-31", "Should the session last a week?"], "agent-1");
}

const WORKFLOW = `---
schema_version: 1
name: "Atlas with a backlog"
states:
${[
	["backlog", "Backlog", "backlog"],
	["todo", "To Do", "unstarted"],
	["in_progress", "In Progress", "started"],
	["review", "Review", "review"],
	["done", "Done", "done"],
	["canceled", "Canceled", "canceled"],
]
	.map(
		([slug, label, category]) =>
			`  - slug: ${slug}\n    label: "${label}"\n    category: ${category}\n    next: any`,
	)
	.join("\n")}
---
`;

interface List {
	readonly name: string;
	readonly path: string;
	/** Its rows, in the order shown: the element J and K focus. */
	readonly rows: string;
	/** How many the fixture has, at least: for a list whose rows all come from one read, so are drawn at once. */
	readonly least?: number;
	/**
	 * For a list of several reads: the rows of each part, as many as the fixture has. The walk starts once all are there,
	 * since a part drawn later moves the rows it is counting.
	 */
	readonly parts?: Readonly<Record<string, number>>;
	/** The first row counts as selected before any key: J goes to the second. */
	readonly first?: true;
	/** Opens a project where the person last was in it, as a click does (SHIP-337.12). */
	readonly recovers?: true;
	/** Its place is the open document's, so going back starts from that one. */
	readonly ownPlace?: true;
}

const LISTS: readonly List[] = [
	{
		name: "Home",
		path: "/",
		rows: "[data-section] a[data-row]",
		parts: { '[data-section="recent"] a[data-row]': 7 },
	},
	{
		name: "My work",
		path: "/my-work",
		rows: "[data-section] a[data-row]",
		parts: {
			'[data-section="started"] a[data-row]': 1,
			'[data-section="unstarted"] a[data-row]': 2,
		},
	},
	{
		name: "Projects",
		path: "/projects",
		rows: "li[data-project] > div > a",
		first: true,
		recovers: true,
	},
	{
		name: "Inbox",
		path: "/inbox",
		rows: "article[data-request]",
		parts: { "article[data-request]": 2 },
	},
	{
		name: "every project's agents",
		path: "/agents",
		rows: "a[data-agent-issue], a[data-recent-record]",
		parts: { "a[data-agent-issue]": 2, "a[data-recent-record]": 0 },
	},
	{ name: "every project's activity", path: "/activity", rows: "a[data-activity-item]", least: 5 },
	{
		name: "Overview",
		path: "/projects/ATL/overview",
		rows: "a[data-goal], a[data-progress-row]",
		parts: { "a[data-goal]": 3, "a[data-progress-row]": 7 },
	},
	{ name: "Issues", path: "/projects/ATL", rows: "a[data-issue]", least: 5 },
	{ name: "Backlog", path: "/projects/ATL/backlog", rows: "a[data-issue]" },
	{ name: "Blocked", path: "/projects/ATL/blocked", rows: "a[data-issue]" },
	{ name: "a saved view", path: "/projects/ATL/views/view-1", rows: "a[data-issue]", least: 5 },
	{ name: "Milestones", path: "/projects/ATL/milestones", rows: "a[data-milestone-row]" },
	{ name: "a milestone", path: "/projects/ATL/milestones/m-1", rows: "a[data-milestone-issue]" },
	{ name: "Epics", path: "/projects/ATL/epics", rows: "a[data-epic-row]" },
	{ name: "an epic", path: "/projects/ATL/epics/epic-1", rows: "a[data-epic-issue]" },
	{ name: "Cycles", path: "/projects/ATL/cycles", rows: "a[data-cycle-row]" },
	{ name: "a cycle", path: "/projects/ATL/cycles/cycle-1", rows: "a[data-cycle-issue]" },
	{ name: "Releases", path: "/projects/ATL/releases", rows: "a[data-release-row]" },
	{
		name: "a planned release",
		path: "/projects/ATL/releases/0.2.0",
		rows: "a[data-release-issue]",
	},
	{
		name: "a shipped release",
		path: "/projects/ATL/releases/0.1.0",
		rows: "a[data-shipped-issue]",
	},
	{
		name: "a project's agents",
		path: "/projects/ATL/agents",
		rows: "a[data-agent-issue]",
		parts: { "a[data-agent-issue]": 2 },
	},
	{
		name: "a project's activity",
		path: "/projects/ATL/activity",
		rows: "a[data-activity-item]",
		least: 5,
	},
	{
		name: "Docs",
		path: "/projects/ATL/docs/docs/README.md",
		rows: "[data-decision], [data-tree-row]",
		parts: { "[data-decision]": 1, "[data-tree-row]": 6 },
		ownPlace: true,
	},
];

/** Which row has focus, from 0; -1 for none. */
const at = (rows: string): string =>
	`[...document.querySelectorAll(${JSON.stringify(rows)})].indexOf(document.activeElement)`;
const total = (rows: string): string => `document.querySelectorAll(${JSON.stringify(rows)}).length`;
/** Waits until every row of the list is there: each part's own, or for a list of one read at least its number. */
async function drawn(page: Page, { name, rows, least = 2, parts }: List): Promise<void> {
	const wanted =
		parts === undefined
			? `${total(rows)} >= ${least}`
			: Object.entries(parts)
					.map(([part, count]) => `${total(part)} === ${count}`)
					.join(" && ");
	await shows(page, wanted).catch(async () => {
		const there = await js<number>(page, total(rows));
		throw new Error(`${name}: ${there} rows, and not yet ${wanted}`);
	});
}
/** Where the row with focus goes: its own link, or the one a card opens. */
const target = `(() => {
	const row = document.activeElement;
	const link = row.matches("a") ? row : row.querySelector("a[data-row-open]");
	return link === null ? null : new URL(link.href).pathname;
})()`;
const pathOf = (page: Page): string => new URL(page.url()).pathname;

describe.skipIf(browser === null)("J, K and Enter in every list (SHIP-433.3)", () => {
	it(
		"walks each list, opens the row and finds it again on the way back",
		async () => {
			const w = await world(asks);
			const page = await w.open("/my-work", "main h1");
			// My work asks who the person is before it lists anything.
			await page.click('[data-suggested-name="dana"]');
			await shows(page, `${total("[data-section] a[data-row]")} >= 2`);
			for (const list of LISTS) {
				// A project opens where the person was in it (SHIP-337.12): here each list starts afresh.
				await page.goto("about:blank");
				await page.context().clearCookies({ name: "shipfr_recent_views_sealed" });
				await page.goto(`${w.address}${list.path}`);
				await drawn(page, list);
				/** Waits for focus on the row at `index`: the issue list, which draws in steps, moves it a frame later. */
				const on = (index: number, after: string): Promise<void> =>
					shows(page, `${at(list.rows)} === ${index}`).catch(async () => {
						const now = await js<number>(page, at(list.rows));
						throw new Error(`${list.name}: ${after} went to row ${now}, not ${index}`);
					});
				await page.keyboard.press("j");
				await shows(page, `${at(list.rows)} >= 0`).catch(() => {
					throw new Error(`${list.name}: J selects no row`);
				});
				const from = await js<number>(page, at(list.rows));
				if (list.first === true) expect(from, `${list.name}: J from the first row`).toBe(1);
				if (from + 1 < (await js<number>(page, total(list.rows)))) {
					await page.keyboard.press("j");
					await on(from + 1, "J");
					await page.keyboard.press("k");
				} else {
					await page.keyboard.press("k");
					await on(from - 1, "K");
					await page.keyboard.press("j");
				}
				await on(from, "back");
				// K at the top stays at the top.
				for (let i = 0; i <= from; i += 1) await page.keyboard.press("k");
				await on(0, "K at the top");
				// A folder opens and closes where it stands; the walk goes on to a document.
				while ((await js(page, `document.activeElement.matches("button")`)) === true) {
					await page.keyboard.press("j");
				}
				const chosen = await js<number>(page, at(list.rows));
				const to = await js<string | null>(page, target);
				expect(to, `${list.name}: the row opens something`).not.toBeNull();
				await page.keyboard.press("Enter");
				const there =
					list.recovers === true
						? `location.pathname.startsWith(${JSON.stringify(to)})`
						: `location.pathname === ${JSON.stringify(to)}`;
				await shows(page, there).catch(() => {
					throw new Error(`${list.name}: Enter went to ${pathOf(page)}, not ${to}`);
				});
				if (list.ownPlace === true) continue;
				await page.goBack();
				await shows(page, `${at(list.rows)} === ${chosen}`).catch(async () => {
					throw new Error(
						`${list.name}: back on row ${await js<number>(page, at(list.rows))}, not ${chosen}`,
					);
				});
			}
			expect(w.writes()).toStrictEqual([]);
		},
		PROCESS_TIMEOUT * 2,
	);

	it(
		"takes no key while the person types, or while a menu or a dialog is open",
		async () => {
			const w = await world();
			const page = await w.open("/projects/ATL/activity", "a[data-activity-item]");
			const activity = at("a[data-activity-item]");
			await page.keyboard.press("j");
			expect(await js<number>(page, activity)).toBe(0);
			// Typing in a field.
			await page.focus("[data-activity-who]");
			await page.keyboard.type("jk");
			expect(await js(page, `document.activeElement.value`)).toBe("jk");
			await page.keyboard.press("Escape");

			// A dialog, and its field.
			await page.goto(`${w.address}/projects/ATL/epics`);
			await page.waitForSelector("a[data-epic-row]");
			await page.keyboard.press("j");
			const selected = `document.querySelector("a[data-epic-row][data-selected]")?.dataset.epicRow`;
			const before = await js<string>(page, selected);
			await page.click("[data-new-epic]");
			await page.waitForSelector('[role="dialog"], [role="alertdialog"]');
			await page.keyboard.type("jjk");
			expect(await js(page, selected)).toBe(before);
			expect(pathOf(page)).toBe("/projects/ATL/epics");
			await page.keyboard.press("Escape");

			// A menu: J jumps in it, as a typed letter does, and moves nothing behind it.
			await page.goto(`${w.address}/projects/ATL/milestones`);
			await page.waitForSelector("a[data-milestone-row]");
			await page.keyboard.press("j");
			await page.click("[data-help-menu]");
			await page.waitForSelector('[role="menu"]');
			await page.keyboard.press("j");
			await page.keyboard.press("k");
			expect(
				await js(page, `document.querySelectorAll("a[data-milestone-row]")[0].dataset.selected`),
			).toBe("");
			await page.keyboard.press("Escape");
		},
		PROCESS_TIMEOUT,
	);

	it(
		"keeps the row through a live update, selects the next when it leaves, and opens nothing in that moment",
		async () => {
			const w = await world();
			const rows = "a[data-milestone-issue]";
			const page = await w.open("/projects/ATL/milestones/m-1", rows);
			await shows(page, `${total(rows)} === 3`);
			const ids = await js<string[]>(
				page,
				`[...document.querySelectorAll(${JSON.stringify(rows)})].map((row) => row.dataset.milestoneIssue)`,
			);
			const focused = `(document.activeElement?.dataset?.milestoneIssue ?? null)`;
			await page.keyboard.press("j");
			await page.keyboard.press("j");
			expect(await js(page, focused)).toBe(ids[1]);
			// A row added above or below it leaves it selected, with focus.
			await w.run(["issue", "edit", "ATL-41", "--milestone", "m-1"]);
			await showsLive(page, `${total(rows)} === 4`);
			expect(await js(page, focused)).toBe(ids[1]);

			// The moment its row leaves, Enter is pressed: the next row is selected, and nothing opens.
			await js(
				page,
				`(() => {
					const list = document.querySelector("article");
					const watch = new MutationObserver(() => {
						if (document.querySelector('[data-milestone-issue="${ids[1]}"]') !== null) return;
						watch.disconnect();
						globalThis.pressedOn = document.activeElement?.dataset?.milestoneIssue ?? null;
						document.activeElement.dispatchEvent(
							new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
						);
					});
					watch.observe(list, { childList: true, subtree: true });
				})()`,
			);
			await w.run(["issue", "edit", ids[1] as string, "--no-milestone"]);
			await showsLive(page, `${total(rows)} === 3 && globalThis.pressedOn !== undefined`);
			const next = await js<string>(page, focused);
			expect(next).not.toBe(ids[1]);
			expect(await js(page, "globalThis.pressedOn")).toBe(next);
			expect(
				await js(page, `document.activeElement.matches("[data-selected]")`),
				"the next row shows as selected",
			).toBe(true);
			expect(pathOf(page)).toBe("/projects/ATL/milestones/m-1");
			// Once the person could see it, Enter opens it.
			await new Promise((resolve) => setTimeout(resolve, 900));
			expect(pathOf(page)).toBe("/projects/ATL/milestones/m-1");
			await page.keyboard.press("Enter");
			await shows(page, `location.pathname === "/projects/ATL/issues/${next}"`);
		},
		PROCESS_TIMEOUT,
	);

	it(
		"never answers, approves or withdraws from the inbox with J, K and Enter",
		async () => {
			const w = await world(async ({ m, run }) => {
				const plan = join(m.home, "plan.md");
				writeFileSync(plan, "1. Write it.\n2. Check it.\n");
				await run(["issue", "create", "--title", "Review me"]);
				const created = JSON.parse(await run(["issue", "list", "--json"])) as Envelope<{
					issues: { id: string; title: string }[];
				}>;
				if (!created.ok) throw new Error(JSON.stringify(created.error));
				const review = created.data.issues.find((issue) => issue.title === "Review me")
					?.id as string;
				await run(["issue", "note", review, "--section", "plan", "--body-file", plan]);
				await run(["issue", "move", review, "--to", "review"]);
				await asks({ run });
			});
			const rows = "article[data-inbox-review], article[data-request]";
			const page = await w.open("/inbox", "article[data-request]");
			await shows(page, `${total(rows)} === 3`);
			const card = `document.activeElement?.closest("article")`;

			// Through every card, down and up, Enter on each: only its issue opens.
			for (let i = 0; i < 3; i += 1) {
				await page.goto(`${w.address}/inbox`);
				await shows(page, `${total(rows)} === 3`);
				await page.keyboard.press("j");
				while ((await js<number>(page, at(rows))) !== i) {
					await page.keyboard.press((await js<number>(page, at(rows))) < i ? "j" : "k");
				}
				const to = await js<string>(page, target);
				await page.keyboard.press("Enter");
				await shows(page, `location.pathname === ${JSON.stringify(to)}`);
			}
			// An option chosen with the pointer waits for Send. J and K leave it unsent, and Enter opens the card's issue.
			await page.goto(`${w.address}/inbox`);
			await shows(page, `${total(rows)} === 3`);
			await page.click('[data-request="ATL-42-q1"] [data-request-option="a"]');
			await page.waitForSelector('[data-request="ATL-42-q1"] [data-request-send]');
			await page.keyboard.press("k");
			await page.keyboard.press("j");
			expect(await js(page, `${card}.dataset.request ?? null`)).toBe("ATL-42-q1");
			expect(await js(page, `document.activeElement === ${card}`)).toBe(true);
			await page.keyboard.press("Enter");
			await shows(page, `location.pathname === "/projects/ATL/issues/ATL-42"`);

			expect(w.writes()).toStrictEqual([]);
			const left = JSON.parse(await w.run(["request", "list", "--json"])) as Envelope<RequestList>;
			if (!left.ok) throw new Error(JSON.stringify(left.error));
			expect(left.data.requests.map((request) => [request.id, request.state]).sort()).toStrictEqual(
				[
					["ATL-31-q1", "pending"],
					["ATL-42-q1", "pending"],
				],
			);
		},
		PROCESS_TIMEOUT,
	);

	it(
		"leaves J and K to the open issue in the pane, and to the board on the board",
		async () => {
			const w = await world();
			const page = await w.open("/projects/ATL", 'a[data-issue="ATL-42"]');
			await page.context().addCookies([PANE_COOKIE]);
			await page.reload();
			await page.waitForSelector('a[data-issue="ATL-42"]');
			await page.keyboard.press("j");
			await page.keyboard.press("Enter");
			await page.waitForSelector("[data-open-issue]");
			const opened = pathOf(page);
			await page.keyboard.press("j");
			await shows(page, `location.pathname !== ${JSON.stringify(opened)}`);
			expect(pathOf(page)).toMatch(/^\/projects\/ATL\/issues\//);
			await page.keyboard.press("Escape");
			await shows(page, `location.pathname === "/projects/ATL"`);
			await page.click('[data-layout="board"]');
			await page.waitForSelector("[data-issue-board] [data-issue]");
			await page.keyboard.press("j");
			await shows(page, `document.activeElement?.matches("[data-issue-board] [data-issue]")`);
			const column = `[...document.querySelectorAll("[data-column]")].findIndex((each) => each.contains(document.activeElement))`;
			const was = await js<number>(page, column);
			await page.keyboard.press(was === 0 ? "l" : "h");
			expect(await js<number>(page, column)).not.toBe(was);
		},
		PROCESS_TIMEOUT,
	);
});
