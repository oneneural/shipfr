import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page, Route } from "playwright-core";
import { describe, expect, it } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-13.6: the search view in a real browser (web-harness.ts), against the built binary and web build. `/` and the
// sidebar open it, results come grouped as you type, an exact ID or path comes first and Enter opens it, and the
// status bar shows the index's state. Its live change is a ShipFR write, whose event needs no file event, so this
// file runs with the rest of the suite.

/** Atlas with a docs mount (a path with a space and a folder), and Studio with one issue. */
async function openBoard(
	colorScheme: "light" | "dark" = "light",
): Promise<{ m: Machine; atlas: string; studio: string; page: Page }> {
	const m = machine();
	const atlas = m.project("atlas");
	mkdirSync(join(atlas, "docs", "guides"), { recursive: true });
	writeFileSync(
		join(atlas, "docs", "sessions.md"),
		"# Sessions\n\nHow sign-in sessions expire and refresh.\n",
	);
	writeFileSync(
		join(atlas, "docs", "guides", "recovery notes.md"),
		"# Recovery guide\n\nRecover an interrupted import. The session token is kept.\n",
	);
	const studio = m.folder("dev/studio");
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(shipfr(["doc", "mount", "docs"], atlas, m).code).toBe(0);
	expect(
		shipfr(["project", "add", "--init", "--key", "STU", "--name", "Studio"], studio, m).code,
	).toBe(0);
	expect(shipfr(["issue", "create", "--title", "Sketch the sign-in page"], studio, m).code).toBe(0);

	await startService(m);
	const open = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
	) as Envelope<WebOpen>;
	if (!open.ok) throw new Error(JSON.stringify(open.error));
	const context = await (browser as Browser).newContext({
		viewport: { width: 1440, height: 900 },
		colorScheme,
	});
	const page = await context.newPage();
	await page.goto(open.data.url);
	await page.waitForSelector('[data-issue="ATL-42"]');
	return { m, atlas, studio, page };
}

const path = (page: Page): string => new URL(page.url()).pathname + new URL(page.url()).search;

const hits = (page: Page): Promise<string[]> =>
	js(page, `[...document.querySelectorAll("[data-hit]")].map((a) => a.dataset.hit)`);

const groups = (page: Page): Promise<string[]> =>
	js(page, `[...document.querySelectorAll("[data-group]")].map((g) => g.dataset.group)`);

const active = (page: Page): Promise<string | undefined> =>
	js(page, `document.querySelector("[data-active]")?.dataset.hit`);

const indexState = (page: Page): Promise<string> =>
	js(page, `document.querySelector("[data-index-state]")?.textContent ?? ""`);

const focusedId = (page: Page): Promise<string> => js(page, "document.activeElement?.id ?? ''");

/** Types into the search box once it is there, then waits for the results of exactly that text. */
async function searchFor(page: Page, text: string, first: string): Promise<void> {
	await page.fill("#search-input", "");
	await page.type("#search-input", text);
	await shows(
		page,
		`document.querySelector("[data-hit]")?.dataset.hit === ${JSON.stringify(first)}`,
	);
}

/** Every URL the page went to, client-side ones included, from now on. */
function visits(page: Page): string[] {
	const seen: string[] = [];
	page.on("framenavigated", (frame) => {
		if (frame === page.mainFrame()) seen.push(new URL(frame.url()).pathname);
	});
	return seen;
}

/** Fails with axe's own words, the rule and the elements, when the page has a serious or critical violation. */
async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect.soft(lines, where).toStrictEqual([]);
}

describe.skipIf(browser === null)("search in a browser (SHIP-13.6)", () => {
	it.each(["light", "dark"] as const)(
		"has no serious or critical axe violations, and keeps the scope picker's visible text in its name, in %s (SHIP-334)",
		async (colorScheme) => {
			const { page } = await openBoard(colorScheme);
			const { origin } = new URL(page.url());
			await page.goto(`${origin}/search?project=STU`);
			await page.waitForSelector("#search-input");
			await shows(
				page,
				`document.documentElement.classList.contains("dark") === ${colorScheme === "dark"}`,
			);
			await accessible(page, "nothing typed");

			await page.goto(`${origin}/search?q=session&project=ATL`);
			await shows(page, `document.querySelectorAll("[data-hit]").length === 3`);
			await accessible(page, "results");

			await page.goto(`${origin}/search?q=porcupine`);
			await shows(
				page,
				`document.querySelector('p[role="status"]')?.textContent.includes("No matches for")`,
			);
			await accessible(page, "no matches, all projects");

			// Chrome's own name for the picker, as a screen reader says it: what it is for, then the words on it.
			const allProjects = page.getByRole("button", { name: "Search In All projects", exact: true });
			await allProjects.click();
			await page.waitForSelector('[role="menuitemradio"]');
			await accessible(page, "scope menu");
		},
	);

	it("opens with / or the sidebar in the current scope, and groups results by kind with the project and a snippet", async () => {
		const { page } = await openBoard();
		expect(await indexState(page)).toBe("Index not built");

		// The first search builds the index; while it runs, the status bar says so.
		let release = (): void => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		await page.route("**/v1/search", async (route: Route) => {
			await held;
			await route.continue();
		});

		// AC1: `/` opens the view scoped to the project in view, with the box focused.
		await page.keyboard.press("/");
		await shows(page, `location.pathname === "/search"`);
		expect(path(page)).toBe("/search?project=ATL");
		await shows(page, `document.activeElement?.id === "search-input"`);
		await page.keyboard.type("session");
		await shows(
			page,
			`document.querySelector("[data-index-state]")?.textContent === "Building index…"`,
		);
		release();
		await shows(page, `document.querySelectorAll("[data-hit]").length === 3`);
		await page.unroute("**/v1/search");

		// Grouped by kind: issues, then documents; each with its project and a snippet with the match marked.
		expect(await groups(page)).toStrictEqual(["issue", "document"]);
		expect(await hits(page)).toStrictEqual([
			"ATL-31",
			"docs/sessions.md",
			"docs/guides/recovery notes.md",
		]);
		const row = `document.querySelector('[data-hit="docs/sessions.md"]')`;
		expect(await js(page, `${row}.textContent.includes("ATL")`)).toBe(true);
		expect(await js(page, `${row}.querySelector("[data-snippet]").textContent`)).toContain(
			"sign-in sessions expire",
		);
		expect(
			await js(
				page,
				`[...${row}.querySelectorAll("mark")].map((m) => m.textContent.toLowerCase())`,
			),
		).toContain("sessions");
		// The query is in the URL, so a reload shows the same search.
		await shows(page, `location.search === "?q=session&project=ATL"`);
		// Atlas is indexed now; Studio, not searched yet, is behind by its one file.
		await shows(
			page,
			`document.querySelector("[data-index-state]")?.textContent === "Index 1 file behind"`,
		);

		// `/` while typing types it: a path is typed as it is.
		await page.fill("#search-input", "");
		await page.keyboard.type("docs/sess");
		expect(await js(page, `document.getElementById("search-input").value`)).toBe("docs/sess");
		expect(new URL(page.url()).pathname).toBe("/search");

		// The sidebar's Search opens it too, in the project in view.
		await page.click('nav[aria-label="Workspace"] a[href^="/projects/STU"]');
		// The page first, then its list, so a failure says which didn't come.
		await shows(page, `location.pathname === "/projects/STU"`);
		await page.waitForSelector('[data-issue="STU-1"]');
		await page.click('nav[aria-label="Workspace"] a[aria-keyshortcuts="/"]');
		await shows(page, `location.search === "?project=STU"`);
		await shows(page, `document.activeElement?.id === "search-input"`);

		// The scope menu widens it to every project.
		await page.getByRole("button", { name: "Search In Studio", exact: true }).click();
		await page.click('[role="menuitemradio"]:has-text("All projects")');
		await shows(page, `location.search === ""`);
		await page.type("#search-input", "sign");
		await shows(page, `document.querySelectorAll("[data-hit]").length >= 2`);
		expect(await hits(page)).toEqual(expect.arrayContaining(["ATL-42", "STU-1"]));
		expect(
			await js(page, `document.querySelector('[data-hit="STU-1"]').textContent.includes("STU")`),
		).toBe(true);
		await shows(
			page,
			`document.querySelector("[data-index-state]")?.textContent === "Index up to date"`,
		);
	});

	it("goes where a link clicked just after typing goes, though the search's pause in typing ends before that page renders", async () => {
		const { page: board } = await openBoard();
		// A page whose issues screen hasn't come yet: a click to a project waits for its chunk, with the search still on
		// screen, as on a busy machine.
		const page = await board.context().newPage();
		let release = (): void => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		await page.route("**/assets/project-issues-*.js", async (route: Route) => {
			await held;
			await route.continue();
		});
		await page.goto(`${new URL(board.url()).origin}/search?project=ATL`);
		await page.waitForSelector("#search-input");
		await page.focus("#search-input");
		await page.keyboard.type("docs/sess");
		// Clicked from the page at once (Playwright's click first waits for the link to be ready, which can outlast the
		// pause), so the 120 ms pause in typing ends while that page waits; the search must not take its place.
		await page.evaluate(
			`document.querySelector('nav[aria-label="Workspace"] a[href^="/projects/STU"]').click()`,
		);
		await new Promise((resolve) => setTimeout(resolve, 500));
		release();
		await shows(page, `document.querySelector('[data-issue="STU-1"]') !== null`);
		expect(path(page)).toBe("/projects/STU");
		// The search is still in history behind it.
		await page.goBack();
		await shows(page, `location.pathname === "/search"`);
	});

	it("shows plain snippets with the matched words in bold, a document's heading, and an archived project's hits marked (SHIP-311.1)", async () => {
		const { m, atlas, page } = await openBoard();
		writeFileSync(
			join(atlas, "docs", "runbook.md"),
			"# Runbook\n\nRead this first.\n\n## Restoring a *backup*\n\n- Follow the [walrus](https://example.com) steps, then run `shipfr index rebuild`.\n",
		);
		await page.goto(new URL("/search?q=walrus&project=ATL", page.url()).href);
		await shows(page, `document.querySelectorAll("[data-hit]").length === 1`);
		const row = `document.querySelector('[data-hit="docs/runbook.md"]')`;
		expect(await js(page, `${row}.querySelector("[data-hit-heading]").textContent`)).toBe(
			" › Restoring a backup",
		);
		expect(await js(page, `${row}.querySelector("[data-snippet]").textContent`)).toBe(
			"Follow the walrus steps, then run shipfr index rebuild.",
		);
		expect(
			await js(
				page,
				`[...${row}.querySelectorAll("mark")].map((m) => [m.textContent, Number(getComputedStyle(m).fontWeight) >= 600])`,
			),
		).toStrictEqual([["walrus", true]]);
		expect(await js(page, `${row}.querySelector("[data-hit-archived]") === null`)).toBe(true);

		// Archived, the project's hits are still found by a search of it, and say so.
		expect(shipfr(["project", "archive", "ATL"], atlas, m).code).toBe(0);
		await page.goto(new URL("/search?q=walrus&project=ATL", page.url()).href);
		await shows(page, `document.querySelector("[data-hit-archived]") !== null`);
		expect(await js(page, `${row}.querySelector("[data-hit-archived]").textContent`)).toBe(
			"Archived",
		);
	});

	it("names each issue hit's status as its project's workflow labels it, a backlog state included (SHIP-311.1)", async () => {
		const m = machine();
		const finder = m.project("finder");
		expect(shipfr(["project", "add"], finder, m).code).toBe(0);
		await startService(m);
		const open = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], finder, m).stdout,
		) as Envelope<WebOpen>;
		if (!open.ok) throw new Error(JSON.stringify(open.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
		});
		const page = await context.newPage();
		await page.goto(open.data.url);
		await page.waitForSelector('[data-issue="FND-1"]');
		await page.goto(new URL("/search?q=recovery", page.url()).href);
		await shows(page, `document.querySelectorAll("[data-hit]").length === 7`);
		const status = (id: string): Promise<string> =>
			js(
				page,
				`document.querySelector('[data-hit="${id}"] svg[role="img"]').getAttribute("aria-label")`,
			);
		expect(await status("FND-5")).toBe("Someday maybe");
		expect(await status("FND-1")).toBe("To Do");
	});

	it("narrows a search with filter chips kept in the URL, through reload, Back and a shared link, with counts per kind (SHIP-311.2)", async () => {
		const m = machine();
		const finder = m.project("finder");
		expect(shipfr(["project", "add"], finder, m).code).toBe(0);
		await startService(m);
		const open = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], finder, m).stdout,
		) as Envelope<WebOpen>;
		if (!open.ok) throw new Error(JSON.stringify(open.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
		});
		const page = await context.newPage();
		await page.goto(open.data.url);
		await page.waitForSelector('[data-issue="FND-1"]');
		await page.goto(new URL("/search?q=recovery&project=FND", page.url()).href);
		await shows(page, `document.querySelectorAll("[data-hit]").length === 7`);
		const hits = (): Promise<string[]> =>
			js(page, `[...document.querySelectorAll("[data-hit]")].map((a) => a.dataset.hit)`);
		const search = (): string => new URL(page.url()).search;
		const choose = async (field: string, value: string): Promise<void> => {
			await page.click("[data-search-filter]");
			await page.click(`[data-filter-field="${field}"]`);
			await page.click(`[data-filter-value="${field}:${value}"]`);
			await page.keyboard.press("Escape");
		};

		// Kind, with each kind's count.
		await page.click("[data-search-filter]");
		await page.click('[data-filter-field="kind"]');
		await page.waitForSelector('[data-filter-value="kind:comment"]');
		expect(
			await js(
				page,
				`["issue", "document", "comment"].map((k) => document.querySelector('[data-filter-value="kind:' + k + '"]').textContent)`,
			),
		).toStrictEqual(["Issues5", "Documents2", "Comments0"]);
		await page.click('[data-filter-value="kind:document"]');
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelectorAll("[data-hit]").length === 2`);
		expect(new Set(await hits())).toStrictEqual(new Set(["docs/runbook.md", "docs/guide.md"]));
		expect(search()).toBe("?q=recovery&project=FND&kind=document");
		await page.click('[data-filter-chip="kind"] button');
		await shows(page, `document.querySelectorAll("[data-hit]").length === 7`);

		// A label: issues only, the rest said to be left out.
		await choose("label", "ops");
		await shows(page, `document.querySelectorAll("[data-hit]").length === 3`);
		expect(await hits()).toStrictEqual(["FND-1", "FND-2", "FND-4"]);
		expect(search()).toBe("?q=recovery&project=FND&label=ops");
		expect(await js(page, `document.querySelector('[data-filter-chip="label"]').textContent`)).toBe(
			"Label: ops",
		);
		expect(await js(page, `document.querySelector("[data-search-kinds-left-out]") !== null`)).toBe(
			true,
		);
		expect(
			await js(
				page,
				`document.querySelector('[data-group="issue"] [data-group-count]').textContent`,
			),
		).toBe("3");
		await choose("status", "todo");
		await shows(page, `document.querySelectorAll("[data-hit]").length === 2`);
		expect(search()).toBe("?q=recovery&project=FND&label=ops&status=todo");

		// A reload gives the same; Back undoes one filter at a time.
		await page.reload();
		await shows(page, `document.querySelectorAll("[data-hit]").length === 2`);
		expect(await hits()).toStrictEqual(["FND-1", "FND-2"]);
		await page.goBack();
		await shows(page, `document.querySelectorAll("[data-hit]").length === 3`);
		expect(search()).toBe("?q=recovery&project=FND&label=ops");

		// A shared link with filters and no words lists what they keep.
		const shared = await context.newPage();
		await shared.goto(new URL("/search?project=FND&status=done", page.url()).href);
		await shows(shared, `document.querySelectorAll("[data-hit]").length === 1`);
		expect(await js(shared, `document.querySelector("[data-hit]").dataset.hit`)).toBe("FND-4");
		expect(
			await js(shared, `document.querySelector('[data-filter-chip="status"]').textContent`),
		).toBe("State: Done");
		await context.close();
	});

	it("puts an exact ID or path first and opens it with Enter; ↑ ↓ and Enter work on the results", async () => {
		const { page } = await openBoard();
		const seen = visits(page);

		// AC2: Enter straight after typing an ID, before its results arrive, opens it.
		await page.keyboard.press("/");
		await shows(page, `document.activeElement?.id === "search-input"`);
		await page.keyboard.type("ATL-42");
		await page.keyboard.press("Enter");
		await shows(page, `location.pathname === "/projects/ATL/issues/ATL-42"`);
		await shows(page, `document.title === "ATL-42 Add email sign-in · ShipFR"`);

		// An ID in any case is the first result, in the "Go to" group.
		await page.keyboard.press("/");
		await searchFor(page, "atl-9", "ATL-9");
		expect((await groups(page))[0]).toBe("exact");
		expect(await active(page)).toBe("ATL-9");
		await page.keyboard.press("Enter");
		await shows(page, `location.pathname === "/projects/ATL/issues/ATL-9"`);

		// A document path is first too, and opens its page (SHIP-13.5).
		await page.keyboard.press("/");
		await searchFor(page, "docs/guides/recovery notes.md", "docs/guides/recovery notes.md");
		expect((await groups(page))[0]).toBe("exact");
		const href = "/projects/ATL/docs/docs/guides/recovery%20notes.md";
		expect(await js(page, `document.querySelector("[data-hit]").getAttribute("href")`)).toBe(href);
		await page.keyboard.press("Enter");
		await shows(page, `location.pathname === ${JSON.stringify(href)}`);
		await shows(
			page,
			`document.querySelector("[data-doc-page]")?.dataset.docPage === "docs/guides/recovery notes.md"`,
		);
		expect(seen).toContain(href);

		// ↑ and ↓ move through the results from the box; Enter opens the one chosen.
		await page.goto(new URL("/search?q=session&project=ATL", page.url()).href);
		await shows(page, `document.querySelectorAll("[data-hit]").length === 3`);
		expect(await focusedId(page)).toBe("search-input");
		expect(await active(page)).toBe("ATL-31");
		await page.keyboard.press("ArrowDown");
		expect(await active(page)).toBe("docs/sessions.md");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		expect(await active(page)).toBe("docs/guides/recovery notes.md");
		await page.keyboard.press("ArrowUp");
		await page.keyboard.press("ArrowUp");
		expect(await active(page)).toBe("ATL-31");
		expect(
			await js(
				page,
				`document.getElementById("search-input").getAttribute("aria-activedescendant")`,
			),
		).toBe(await js(page, `document.querySelector("[data-active]").id`));
		await page.keyboard.press("Enter");
		await shows(page, `location.pathname === "/projects/ATL/issues/ATL-31"`);
		// Back returns to the same search.
		await page.goBack();
		await shows(page, `location.search === "?q=session&project=ATL"`);
		await shows(page, `document.querySelectorAll("[data-hit]").length === 3`);
	});

	it("refreshes results live, and says plainly when nothing matches or the search fails", async () => {
		const { m, atlas, page } = await openBoard();
		await page.goto(new URL("/search?q=porcupine", page.url()).href);

		// AC3: no matches says so.
		await shows(
			page,
			`document.querySelector('[role="status"]')?.textContent.includes("No matches for")`,
		);
		expect(await js(page, `document.querySelector('p[role="status"]').textContent`)).toBe(
			"No matches for “porcupine” in all projects.",
		);
		await shows(
			page,
			`document.querySelector("[data-index-state]")?.textContent === "Index up to date"`,
		);

		// A change made through ShipFR shows in the results without a reload.
		await js(page, "window.__notReloaded = true");
		expect(
			shipfr(["issue", "edit", "ATL-43", "--title", "Porcupine sightings"], atlas, m).code,
		).toBe(0);
		await shows(page, `document.querySelector("[data-hit]")?.dataset.hit === "ATL-43"`);
		expect(await js(page, "window.__notReloaded === true")).toBe(true);

		// Off the search view, a change puts the index one file behind until the next search.
		await page.click('nav[aria-label="Workspace"] a[href^="/projects/ATL"]');
		await page.waitForSelector('[data-issue="ATL-42"]');
		expect(
			shipfr(["issue", "edit", "ATL-9", "--title", "Write the README twice"], atlas, m).code,
		).toBe(0);
		await shows(
			page,
			`document.querySelector("[data-index-state]")?.textContent === "Index 1 file behind"`,
		);

		// A failed search says what happened, and Try again runs it again.
		await page.route("**/v1/search", (route: Route) =>
			route.fulfill({
				status: 503,
				contentType: "application/json",
				body: JSON.stringify({
					ok: false,
					error: {
						code: "store.index_unavailable",
						message: "This Node's SQLite has no full-text search (FTS5).",
					},
				}),
			}),
		);
		await page.keyboard.press("/");
		await page.keyboard.type("twice");
		await shows(
			page,
			`document.querySelector('[role="alert"]')?.textContent.includes("Search failed.")`,
		);
		expect(await js(page, `document.querySelector('[role="alert"]').textContent`)).toContain(
			"no full-text search (FTS5)",
		);
		await page.unroute("**/v1/search");
		await page.click("text=Try again");
		await shows(page, `document.querySelector("[data-hit]")?.dataset.hit === "ATL-9"`);
		await shows(
			page,
			`document.querySelector("[data-index-state]")?.textContent === "Index up to date"`,
		);
	});
});
