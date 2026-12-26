import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { openAtlas } from "./issue-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-433.2: J, K and two buttons open the next and the previous issue of the list the person came from, in a real
// browser (web-harness.ts) against the built binary and web build: over the list as it is filtered, sorted and grouped,
// or the board's columns; from Home, My work, search and an epic's page, whose issues go with the history entry as
// references only. Back and Esc go where they did, a held key is one step, both ends stop and say so, and an issue whose
// status changes on the way keeps its place.

const place = `(document.querySelector("[data-issue-place]")?.textContent ?? null)`;
const said = `(document.querySelector("[data-walk-said]")?.textContent ?? "")`;
const rows = `[...document.querySelectorAll("[data-issue-list] [data-issue]")].map((row) => row.dataset.issue)`;

/** Waits until the issue `ref` is the one open. */
async function opened(page: Page, ref: string): Promise<void> {
	await shows(
		page,
		`location.pathname.endsWith("/issues/${ref}") && document.querySelector("[data-open-issue]")`,
	);
}

describe.skipIf(browser === null)("next and previous issue (SHIP-433.2)", () => {
	it("walks the list as it is shown, and Back and Esc still go to it", async () => {
		const { page, address, as } = await openAtlas({ full: false });
		as("dana", ["issue", "edit", "ATL-9", "--priority", "urgent"]);
		await page.goto(`${address}/projects/ATL?sort=priority`);
		await page.waitForSelector('[data-issue="ATL-42"]');
		const order = await js<string[]>(page, rows);
		expect(order).toHaveLength(5);
		await page.click(`[data-issue="${order[0]}"]`);
		await shows(page, `${place} === "1 of 5"`);

		// The start stops and says so, with its button dimmed but reachable.
		await page.keyboard.press("k");
		await shows(page, `${said} === "This is the first issue of the list"`);
		await opened(page, order[0] ?? "");
		expect(
			await js(
				page,
				`document.querySelector('[data-issue-step="previous"]').getAttribute("aria-disabled")`,
			),
		).toBe("true");

		await page.keyboard.press("j");
		await opened(page, order[1] ?? "");
		await shows(page, `document.activeElement?.hasAttribute("data-issue-page-body")`);
		await page.click('[data-issue-step="next"]');
		await opened(page, order[2] ?? "");
		await shows(page, `document.activeElement?.dataset.issueStep === "next"`);
		await shows(page, `${place} === "3 of 5"`);
		// The arrows scroll the page.
		await page.keyboard.press("ArrowDown");
		await opened(page, order[2] ?? "");
		await page.reload();
		await shows(page, `${place} === "3 of 5"`);

		// The steps took this entry's place, so one Esc is at the list.
		await page.keyboard.press("Escape");
		await shows(
			page,
			`location.pathname === "/projects/ATL" && location.search.includes("sort=priority")`,
		);
		await page.goForward();
		await opened(page, order[2] ?? "");

		// A held key is one step.
		await page.keyboard.down("j");
		await opened(page, order[3] ?? "");
		for (let i = 0; i < 5; i += 1) await page.keyboard.down("j");
		await page.keyboard.up("j");
		await opened(page, order[3] ?? "");
		await page.keyboard.press("j");
		await opened(page, order[4] ?? "");
		await page.keyboard.press("j");
		await shows(page, `${said} === "This is the last issue of the list"`);
	});

	it("keeps the place of an issue whose status changes on the way", async () => {
		const { page, as } = await openAtlas({ full: false });
		const order = await js<string[]>(page, rows);
		await page.click(`[data-issue="${order[0]}"]`);
		await shows(page, `${place} === "1 of 5"`);
		as("dana", ["issue", "move", order[0] ?? "", "--to", "canceled"]);
		await shows(
			page,
			`document.querySelector('[data-issue-page] [data-edit="status"]')?.dataset.value === "canceled"`,
		);
		await page.keyboard.press("j");
		await opened(page, order[1] ?? "");
		await page.keyboard.press("k");
		await opened(page, order[0] ?? "");
	});

	it("walks what Home, search and an epic's page show, and goes back to them", async () => {
		const { page, address, as } = await openAtlas({ full: false });
		as("dana", ["epic", "create", "--title", "Sharing"]);
		for (const ref of ["ATL-43", "ATL-42", "ATL-9"])
			as("dana", ["issue", "edit", ref, "--epic", "epic-1"]);
		await page.goto(`${address}/projects/ATL/epics/epic-1`);
		await page.waitForSelector("[data-epic-issue]");
		const inEpic = await js<string[]>(
			page,
			`[...document.querySelectorAll("[data-epic-issue]")].map((row) => row.dataset.epicIssue)`,
		);
		expect(inEpic).toHaveLength(3);
		await page.click(`[data-epic-issue="${inEpic[1]}"]`);
		await shows(page, `${place} === "2 of 3"`);
		// Only references go with the entry.
		expect(await js<string>(page, "JSON.stringify(history.state)")).not.toContain("email sign-in");
		await page.keyboard.press("j");
		await opened(page, inEpic[2] ?? "");
		await page.goBack();
		await shows(page, `location.pathname === "/projects/ATL/epics/epic-1"`);

		const issueLinks = `[...new Set([...document.querySelectorAll('main a[href*="/issues/"]')].map((a) => a.getAttribute("href").split("/").pop()))]`;
		await page.goto(`${address}/`);
		await page.waitForSelector("[data-ready]");
		const home = await js<string[]>(page, issueLinks);
		await page.click("[data-ready]");
		await shows(page, `${place} !== null`);
		const first = home.findIndex((ref) => page.url().endsWith(`/${ref}`));
		expect(await js(page, place)).toBe(`${first + 1} of ${home.length}`);

		await page.goto(`${address}/search?q=sign-in`);
		await page.waitForSelector("[data-hit]");
		const hits = await js<number>(
			page,
			`[...document.querySelectorAll('[data-hit][href*="/issues/"]')].filter((a) => !a.hash).length`,
		);
		await page.click('[data-hit][href*="/issues/"]');
		await shows(page, `${place} === "1 of ${hits}"`);

		// A plain address has no list before it: the project's own.
		await page.goto("about:blank");
		await page.goto(`${address}/projects/ATL/issues/ATL-42`);
		await shows(page, `/ of 5$/.test(${place})`);
	});

	it("moves the pane with the list's selection, by its buttons too", async () => {
		const { page } = await openAtlas({ full: false, view: "pane" });
		const order = await js<string[]>(page, rows);
		await page.click(`[data-issue="${order[0]}"]`);
		await opened(page, order[0] ?? "");
		await page.click('[data-issue-step="next"]');
		await opened(page, order[1] ?? "");
		await shows(page, `document.activeElement?.dataset.issueStep === "next"`);
		await page.focus(`[data-issue="${order[1]}"]`);
		await page.keyboard.press("j");
		await opened(page, order[2] ?? "");
	});

	it("walks a list of 800", async () => {
		const { page, atlas, address } = await openAtlas({ full: false });
		for (let n = 1000; n < 1795; n += 1) {
			writeFileSync(
				join(atlas, ".shipfr", "issues", `ATL-${n}-extra.md`),
				`---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-00000000${n}"\nid: "ATL-${n}"\nproject_uid: "019b3fa1-2ce8-7000-8000-000000000001"\ntitle: "Extra ${n}"\nstatus: todo\ncreated_at: "2026-11-29T10:05:00Z"\n---\nIssue ${n}.\n`,
			);
		}
		await page.goto("about:blank");
		await page.goto(`${address}/projects/ATL`);
		await shows(page, `${rows}.length === 800`, 30_000);
		const order = await js<string[]>(page, rows);
		await page.goto(`${address}/projects/ATL/issues/${order[600]}`);
		await shows(page, `${place} === "601 of 800"`, 30_000);
		await page.keyboard.press("j");
		await opened(page, order[601] ?? "");
		await page.keyboard.press("k");
		await opened(page, order[600] ?? "");
	});
});
