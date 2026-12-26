import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Envelope, IssueShow, WebOpen } from "@shipfr/contracts";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { witness } from "../../../test/file-events.ts";
import { machine } from "./harness.ts";
import { backToList, tabTo } from "./issue-harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, mcpCall, shows, showsFileChange, showsLive } from "./web-harness.ts";

// SHIP-11.8: opening an issue shows it as a full page (the default, decision-23), in a real browser (web-harness.ts)
// against the built binary and web build. Back, Esc, the button and the breadcrumb return to the list as it was;
// the page follows changes from the CLI, MCP and an editor. The pane beside the list is web-issues.test.ts.
// Its live test waits for file events, so the file runs after the rest of the suite, one file at a time
// (vitest.config.ts, project shipfr-watch). Every live wait, for a change made outside the page, is the 2 s speed
// budget (SHIP-11, `showsLive`); an editor's change may take the documented 5 s when the system was late with it
// (web-harness `showsFileChange`). A wait after the page's own click, key or load is an arrival check (`shows`).

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";

/** An issue file in Atlas, To Do, with `body`. */
function issueFile(n: number, title: string, body: string): string {
	return `---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000${n}"
id: "ATL-${n}"
project_uid: "${ATLAS_UID}"
title: "${title}"
status: todo
created_at: "2026-11-29T10:05:00Z"
---
${body}
`;
}

/** Long enough that the page's body scrolls at the test's window height. */
const LONG_BODY = Array.from(
	{ length: 60 },
	(_, i) => `Paragraph ${i + 1} of a long description.`,
).join("\n\n");

const UNSAFE_BODY = `Raw HTML: <script>window.ran = 1</script> <img src="x" onerror="window.ran = 2">

![tracker](https://example.com/pixel.png)

[docs](https://shipfr.dev/docs) [bad](javascript:window.ran=3) [encoded](jav&#x61;script:window.ran=4)`;

/** Records each pushState and replaceState the app makes in `window.__history`. */
const HISTORY_HOOK = `(() => {
	window.__history = [];
	for (const kind of ["pushState", "replaceState"]) {
		const call = history[kind].bind(history);
		history[kind] = (state, title, url) => {
			window.__history.push(kind + " " + String(url));
			return call(state, title, url);
		};
	}
})()`;

const page$ = "document.querySelector('[data-issue-page]')";
const list$ = "document.querySelector('[data-issue-list]')";
const pageTitle = `${page$}?.querySelector("h1")?.textContent`;

/**
 * A machine with Atlas plus `extra` more issues (30, so the list scrolls), one of them long and one with an unsafe
 * body, its service, and a page open at `viewport` with no `shipfr_issue_view` cookie: the default view.
 */
async function openBoard(
	extra = 30,
	viewport: { width: number; height: number } = { width: 1440, height: 600 },
): Promise<{
	m: Machine;
	atlas: string;
	address: string;
	context: BrowserContext;
	page: Page;
	requests: string[];
	problems: string[];
}> {
	const m = machine();
	const atlas = m.project("atlas");
	const issues = join(atlas, ".shipfr/issues");
	for (let n = 100; n < 100 + extra; n += 1) {
		const body = n === 100 ? LONG_BODY : n === 101 ? UNSAFE_BODY : `Issue ${n}.`;
		const title = n === 101 ? "Render untrusted Markdown safely" : `Extra issue ${n}`;
		writeFileSync(join(issues, `ATL-${n}-extra.md`), issueFile(n, title, body));
	}
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	const { address } = await startService(m);
	const open = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
	) as Envelope<WebOpen>;
	if (!open.ok) throw new Error(JSON.stringify(open.error));

	const context = await (browser as Browser).newContext({ viewport });
	// Every history entry the app adds or replaces, so a test can tell the page never navigated on its own.
	await context.addInitScript(HISTORY_HOOK);
	const page = await context.newPage();
	const requests: string[] = [];
	const problems: string[] = [];
	page.on("request", (request) => requests.push(request.url()));
	page.on("console", (message) => {
		if (/Content Security Policy|Refused to/i.test(message.text())) problems.push(message.text());
	});
	page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
	await page.goto(open.data.url);
	await page.waitForSelector('[data-issue="ATL-42"]');
	return { m, atlas, address, context, page, requests, problems };
}

/** The list scrolled to its end; returns where it stopped. */
async function scrollListToEnd(page: Page): Promise<number> {
	expect(await js(page, `${list$}.scrollHeight > ${list$}.clientHeight + 200`)).toBe(true);
	await js(page, `${list$}.scrollTop = ${list$}.scrollHeight`);
	const top = await js<number>(page, `${list$}.scrollTop`);
	expect(top).toBeGreaterThan(200);
	return top;
}

/** Clicks `key`'s row and waits for its full page. */
async function openByClick(page: Page, address: string, key: string): Promise<void> {
	await page.click(`[data-issue="${key}"]`);
	await page.waitForURL(`${address}/projects/ATL/issues/${key}`);
	await page.waitForSelector("[data-issue-page] article");
}

/** Back on the list: no page, `key`'s row focused and selected, and the list where it was. */
async function backOnList(page: Page, address: string, key: string, top: number): Promise<void> {
	await page.waitForURL(`${address}/projects/ATL`);
	await shows(page, `${page$} === null`);
	await shows(page, `document.activeElement?.dataset.issue === "${key}"`);
	expect(await js(page, `document.querySelector("[data-selected]")?.dataset.issue ?? null`)).toBe(
		key,
	);
	expect(await js(page, `${list$}.scrollTop`)).toBe(top);
	expect(await js(page, `getComputedStyle(${list$}).visibility`)).toBe("visible");
	expect(await js(page, "document.title")).toBe("ShipFR");
}

describe.skipIf(browser === null)("an issue as a full page (SHIP-11.8)", () => {
	it("opens an issue as a full page, and Esc, the button, Back and the breadcrumb return to the list as it was", async () => {
		const { address, context, page, problems } = await openBoard();
		const top = await scrollListToEnd(page);

		// A click on a row far down the list opens the issue as a full page at its URL, over the list.
		await openByClick(page, address, "ATL-41");
		expect(await js(page, pageTitle)).toBe("Plan the trip page");
		expect(await js(page, `${page$}.querySelector("[data-issue-id]").textContent`)).toBe("ATL-41");
		const rail = await js<string>(
			page,
			`${page$}.querySelector('[aria-label="Properties"]').textContent`,
		);
		for (const part of ["Status", "Done", "Priority", "Assignee"]) expect(rail).toContain(part);
		// At 1440 px the rail is beside the body, not in it.
		expect(
			await js(page, `${page$}.querySelector('article [aria-label="Properties"]')`),
		).toBeNull();
		expect(await js(page, `document.querySelector('aside[aria-label="Issue"]')`)).toBeNull();
		expect(
			await js(page, `document.querySelector("[data-issue-list-layer]").hasAttribute("inert")`),
		).toBe(true);
		expect(await js(page, `getComputedStyle(${list$}).visibility`)).toBe("hidden");
		expect(await js(page, `document.activeElement?.closest("[data-issue-page]") !== null`)).toBe(
			true,
		);
		expect(await js(page, "document.title")).toBe("ATL-41 Plan the trip page · ShipFR");
		expect(
			await js(
				page,
				`[...document.querySelectorAll('[data-issue-page] nav[aria-label="Breadcrumb"] li')].map((li) => li.textContent)`,
			),
		).toStrictEqual(["Atlas", "/Issues", "/ATL-41"]);

		// Esc.
		await page.keyboard.press("Escape");
		await backOnList(page, address, "ATL-41", top);

		// The menu.
		await openByClick(page, address, "ATL-41");
		await backToList(page);
		await backOnList(page, address, "ATL-41", top);

		// The browser's Back; then Forward opens the page again.
		await openByClick(page, address, "ATL-41");
		await page.goBack();
		await backOnList(page, address, "ATL-41", top);
		await page.goForward();
		await page.waitForSelector("[data-issue-page] article");

		// The breadcrumb, from the page Forward brought back.
		await page.click('[data-issue-page] nav[aria-label="Breadcrumb"] a:has-text("Issues")');
		await backOnList(page, address, "ATL-41", top);

		// Another row, by keyboard from where the list is: the selection moves and Enter opens its page.
		await page.keyboard.press("Home");
		for (let presses = 0; presses < 3; presses += 1) await page.keyboard.press("ArrowDown");
		await shows(page, `document.activeElement?.dataset.issue === "ATL-101"`);
		const top101 = await js<number>(page, `${list$}.scrollTop`);
		await page.keyboard.press("Enter");
		await page.waitForURL(`${address}/projects/ATL/issues/ATL-101`);
		await page.waitForSelector("[data-issue-page] article");
		// Its body is rendered safely: nothing ran, no image loaded, only the https link is a link.
		await shows(page, `${page$}.querySelector("article").textContent.includes("Raw HTML")`);
		expect(await js(page, "window.ran ?? null")).toBeNull();
		expect(await js(page, "document.images.length")).toBe(0);
		expect(
			await js(page, `[...${page$}.querySelectorAll("article a")].map((a) => [a.href, a.rel])`),
		).toStrictEqual([["https://shipfr.dev/docs", "noopener noreferrer"]]);
		await page.keyboard.press("Escape");
		await backOnList(page, address, "ATL-101", top101);

		// A reload on the page keeps it; Esc then still returns to the list, with the row selected.
		await openByClick(page, address, "ATL-43");
		await page.reload();
		await page.waitForSelector("[data-issue-page] article");
		// Until the issue loads after a reload, the heading shows its ID; wait for the title.
		await shows(page, `${pageTitle} === "Show trip dates in the header"`);
		await page.keyboard.press("Escape");
		await page.waitForURL(`${address}/projects/ATL`);
		await shows(page, `document.activeElement?.dataset.issue === "ATL-43"`);

		// A link from elsewhere (no list before it): Esc goes to the list, with that issue selected.
		await page.goto(`${address}/projects/ATL/issues/ATL-9`);
		await page.waitForSelector("[data-issue-page] article");
		await page.keyboard.press("Escape");
		await page.waitForURL(`${address}/projects/ATL`);
		await shows(page, `document.activeElement?.dataset.issue === "ATL-9"`);
		expect(await js(page, `document.querySelector("[data-selected]")?.dataset.issue ?? null`)).toBe(
			"ATL-9",
		);

		// Where the two don't fit side by side, the properties come under the title, before the body.
		await page.setViewportSize({ width: 1000, height: 600 });
		await page.goto(`${address}/projects/ATL/issues/ATL-42`);
		await page.waitForSelector("[data-issue-page] article");
		await shows(page, `${page$}.querySelector('article [aria-label="Properties"]') !== null`);
		// The body comes with the issue's read, after the properties the list already had.
		await shows(page, `${page$}.querySelector("article").textContent.includes("Goal")`);
		expect(
			await js(
				page,
				`(() => { const a = ${page$}.querySelector("article"); const h = a.querySelector("h1"), r = a.querySelector('[aria-label="Properties"]'); return Boolean(h.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING) && a.textContent.indexOf("Properties") < a.textContent.indexOf("Goal"); })()`,
			),
		).toBe(true);

		expect(problems).toStrictEqual([]);
		await context.close();
	}, 90_000);

	it("keeps the list where it is when it moves and a row opens before the next frame (SHIP-13.13)", async () => {
		const { address, context, page, problems } = await openBoard();
		const end = await scrollListToEnd(page);
		// The router hears that scroll (its event comes with the next frame), then a visit to ATL-41 and back.
		const frame = "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))";
		await js(page, frame);
		await openByClick(page, address, "ATL-41");
		await page.keyboard.press("Escape");
		await backOnList(page, address, "ATL-41", end);

		// Home moves the list to its top rows, and a row opens in the same task, before any scroll event: fast keys.
		const moved = await js<number>(
			page,
			`(() => {
				document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
				const top = ${list$}.scrollTop;
				document.querySelector('[data-issue="ATL-101"]').click();
				return top;
			})()`,
		);
		expect(moved).toBeLessThan(end);
		await page.waitForURL(`${address}/projects/ATL/issues/ATL-101`);
		await page.waitForSelector("[data-issue-page] article");
		await js(page, frame);
		// Under the page the list stays where it was left, and it is there again on return.
		expect(await js(page, `${list$}.scrollTop`)).toBe(moved);
		await page.keyboard.press("Escape");
		await backOnList(page, address, "ATL-101", moved);
		await js(page, frame);
		expect(await js(page, `${list$}.scrollTop`)).toBe(moved);

		expect(problems).toStrictEqual([]);
		await context.close();
	});

	it("keeps the list where it was when the issue's row is out of view, and Back, Esc or the button return (SHIP-310)", async () => {
		// The report's steps: a project of 60 issues at 1280x700, the list scrolled 900 px, the issue at the top opened as
		// a full page (here from the palette, which leaves the list as it is), then Back.
		const { address, context, page, problems } = await openBoard(55, { width: 1280, height: 700 });
		const frame = "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))";
		const rowInView = (key: string): string =>
			`(() => { const r = document.querySelector('[data-issue="${key}"]').getBoundingClientRect(), l = ${list$}.getBoundingClientRect(); return r.top >= l.top && r.bottom <= l.bottom; })()`;
		expect(await js(page, `${list$}.querySelectorAll("[data-issue]").length`)).toBe(60);
		expect(await js(page, `${list$}.scrollHeight - ${list$}.clientHeight`)).toBeGreaterThan(900);
		await js(page, `${list$}.scrollTop = 900`);
		await js(page, frame);
		expect(await js(page, rowInView("ATL-42"))).toBe(false);
		const fromPalette = async (): Promise<void> => {
			await page.keyboard.press("Control+k");
			await page.keyboard.type("atl-42");
			await shows(
				page,
				`document.querySelector("[data-palette-item][data-active]")?.dataset.paletteItem === "issue:${ATLAS_UID}:ATL-42"`,
			);
			await page.keyboard.press("Enter");
			await page.waitForURL(`${address}/projects/ATL/issues/ATL-42`);
			await page.waitForSelector("[data-issue-page] article");
			expect(await js(page, `${list$}.scrollTop`)).toBe(900);
		};

		// The browser's Back; then Forward and Back again.
		await fromPalette();
		await page.goBack();
		await backOnList(page, address, "ATL-42", 900);
		await page.goForward();
		await page.waitForSelector("[data-issue-page] article");
		await page.goBack();
		await backOnList(page, address, "ATL-42", 900);
		await js(page, frame);
		expect(await js(page, `${list$}.scrollTop`)).toBe(900);

		// Esc, and the menu.
		await fromPalette();
		await page.keyboard.press("Escape");
		await backOnList(page, address, "ATL-42", 900);
		await fromPalette();
		await backToList(page);
		await backOnList(page, address, "ATL-42", 900);

		// A page loaded at its URL has no place in the list to keep: Esc shows its row.
		await page.goto(`${address}/projects/ATL/issues/ATL-154`);
		await page.waitForSelector("[data-issue-page] article");
		await page.keyboard.press("Escape");
		await page.waitForURL(`${address}/projects/ATL`);
		await shows(page, `document.activeElement?.dataset.issue === "ATL-154"`);
		expect(await js(page, `${list$}.scrollTop`)).toBeGreaterThan(900);
		expect(await js(page, rowInView("ATL-154"))).toBe(true);

		expect(problems).toStrictEqual([]);
		await context.close();
	}, 90_000);

	it("works by keyboard: Enter opens, the keys scroll the page and leave the list, and Tab reaches the way back", async () => {
		const { address, context, page, requests, problems } = await openBoard();

		await page.keyboard.press("ArrowDown");
		await shows(page, `document.activeElement?.dataset.issue === "ATL-42"`);
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		await shows(page, `document.activeElement?.dataset.issue === "ATL-100"`);
		await page.keyboard.press("Enter");
		await page.waitForURL(`${address}/projects/ATL/issues/ATL-100`);
		await page.waitForSelector("[data-issue-page] article");
		await shows(page, `${page$}.textContent.includes("Paragraph 60")`);

		// The keys scroll the page's body, and the arrows leave the list: the selection stays.
		const body = `${page$}.querySelector("[data-issue-page-body]")`;
		expect(await js(page, `${body}.scrollHeight > ${body}.clientHeight`)).toBe(true);
		expect(await js(page, `document.activeElement === ${body}`)).toBe(true);
		await page.keyboard.press("PageDown");
		await shows(page, `${body}.scrollTop > 0`);
		await page.keyboard.press("End");
		await shows(page, `${body}.scrollTop + ${body}.clientHeight >= ${body}.scrollHeight - 2`);
		await page.keyboard.press("ArrowDown");
		expect(await js(page, "location.pathname")).toBe("/projects/ATL/issues/ATL-100");
		expect(await js(page, `document.querySelector("[data-selected]")?.dataset.issue ?? null`)).toBe(
			"ATL-100",
		);

		// Shift+Tab from the body reaches the page's menu, with a visible focus ring; Back to issues in it returns.
		await page.keyboard.press("Shift+Tab");
		expect(await js(page, `document.activeElement.hasAttribute("data-issue-menu")`)).toBe(true);
		expect(
			await js(
				page,
				`(() => { const s = getComputedStyle(document.activeElement); return s.outlineStyle + " " + s.outlineWidth; })()`,
			),
		).toBe("solid 2px");
		await page.keyboard.press("Enter");
		await page.waitForSelector('[role="menuitem"][data-issue-back]');
		await tabTo(page, '[role="menuitem"][data-issue-back]', "ArrowDown");
		await page.keyboard.press("Enter");
		await page.waitForURL(`${address}/projects/ATL`);
		await shows(page, `document.activeElement?.dataset.issue === "ATL-100"`);

		expect(requests.filter((url) => !url.startsWith(`${address}/`))).toStrictEqual([]);
		expect(problems).toStrictEqual([]);
		await context.close();
	});

	it("never changes the open issue on its own: repeated status and title edits and the list's keys leave the URL and history alone", async () => {
		const { m, atlas, context, page, address, problems } = await openBoard();
		await openByClick(page, address, "ATL-9");
		await js(page, "window.__notReloaded = true");
		const length = await js<number>(page, "history.length");
		const calls = await js<string[]>(page, "window.__history");

		// Each edit moves ATL-9 to another status group (so the list regroups and renumbers its rows) and renames it.
		const edits: [string, string][] = [
			["in-progress", "Write the README by hand check"],
			["todo", "Write the README"],
			["done", "Write the README again"],
			["review", "Write the README once more"],
			["in-progress", "Write the README, last time"],
		];
		for (const [status, title] of edits) {
			expect(
				shipfr(["issue", "edit", "ATL-9", "--status", status, "--title", title], atlas, m).code,
			).toBe(0);
			await showsLive(page, `${pageTitle} === ${JSON.stringify(title)}`);
			// The keys that move the list's selection (and, in the pane, the open issue) do nothing to the page.
			for (const key of ["ArrowUp", "k", "ArrowDown", "j", "Home", "End"])
				await page.keyboard.press(key);
			await new Promise((resolve) => setTimeout(resolve, 300));
			expect(await js(page, "location.pathname")).toBe("/projects/ATL/issues/ATL-9");
			expect(await js(page, "history.length")).toBe(length);
			expect(await js(page, "window.__history")).toStrictEqual(calls);
			expect(await js(page, "document.title")).toBe(`ATL-9 ${title} · ShipFR`);
		}
		expect(await js(page, "window.__notReloaded === true")).toBe(true);

		// Esc still returns to the list, with ATL-9 selected in its new group.
		await page.keyboard.press("Escape");
		await page.waitForURL(`${address}/projects/ATL`);
		await shows(page, `document.activeElement?.dataset.issue === "ATL-9"`);
		expect(problems).toStrictEqual([]);
		await context.close();
	});

	it("follows changes from the CLI, MCP and an editor on the open page within two seconds, and says when it is gone", async () => {
		const { m, atlas, context, page, address, problems } = await openBoard();
		const file = join(atlas, ".shipfr/issues/ATL-42-add-email-sign-in.md");
		// Started well before the editor's changes, so its stream is running by then.
		const system = witness(dirname(file));
		onTestFinished(() => system.close());
		await openByClick(page, address, "ATL-42");
		await js(page, "window.__notReloaded = true");

		// The CLI.
		expect(
			shipfr(
				[
					"issue",
					"edit",
					"ATL-42",
					"--status",
					"review",
					"--title",
					"Add email and passkey sign-in",
				],
				atlas,
				m,
			).code,
		).toBe(0);
		await showsLive(page, `${pageTitle} === "Add email and passkey sign-in"`);
		await showsLive(
			page,
			`${page$}.querySelector('[aria-label="Properties"]').textContent.includes("Review")`,
		);
		expect(await js(page, "document.title")).toBe("ATL-42 Add email and passkey sign-in · ShipFR");

		// MCP.
		const shown = JSON.parse(
			shipfr(["issue", "show", "ATL-42", "--json"], atlas, m).stdout,
		) as Envelope<IssueShow>;
		if (!shown.ok) throw new Error(JSON.stringify(shown.error));
		const result = (await mcpCall(m, atlas, "issue_edit", {
			ref: "ATL-42",
			expected_revision: shown.data.issue.revision,
			title: "Sign in with email",
		})) as { isError?: boolean };
		expect(result.isError).toBeUndefined();
		await showsLive(page, `${pageTitle} === "Sign in with email"`);

		// An editor's save to the body.
		let wroteAt = Date.now();
		writeFileSync(
			file,
			readFileSync(file, "utf8").replace("and a one-time code.", "and a magic link."),
		);
		await showsFileChange(
			page,
			m,
			{ wroteAt, name: basename(file), system },
			`${page$}.querySelector("article").textContent.includes("a magic link.")`,
		);

		// A delete: the page says the issue is gone, and the way back still works.
		wroteAt = Date.now();
		rmSync(file);
		await showsFileChange(
			page,
			m,
			{ wroteAt, name: basename(file), system },
			`${page$}?.textContent.includes("ATL-42 is no longer in Atlas")`,
		);
		expect(await js(page, "window.__notReloaded === true")).toBe(true);
		await backToList(page);
		await page.waitForURL(`${address}/projects/ATL`);
		await showsLive(page, `!document.querySelector('[data-issue="ATL-42"]')`);

		expect(problems).toStrictEqual([]);
		await context.close();
	});
});
