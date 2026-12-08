import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser } from "playwright-core";
import { describe, expect, it } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-330.5: archiving a document in the browser (ADR 0027). The rail archives and unarchives it, writing only
// `archived_at`; the tree lists archived documents under an Archived toggle, closed unless one of them is open; search
// marks them and ranks them after the active hits. An archived decision record leaves the Decisions group for the
// toggle. In light and dark, with axe on the document page.

const PLAIN = "# Recovery plan\r\n\r\nNo frontmatter.";
const OLD = '---\ntitle: Recovery runbook\narchived_at: "2026-12-01"\n---\nOld steps.\n';

const KEPT = "---\nid: decision-1\ntitle: Keep the files\nstatus: accepted\n---\nWe keep them.\n";
const DROPPED =
	'---\nid: decision-2\ntitle: Drop the cache\nstatus: accepted\narchived_at: "2026-11-30"\n---\nWe dropped it.\n';

const toggle = `document.querySelector("[data-archived-toggle]")`;
const decisions = `[...document.querySelectorAll("[data-decision]")].map((row) => row.dataset.decision)`;
const archivedRows = `[...document.querySelectorAll("[data-archived-doc]")].map((row) => row.dataset.doc)`;

describe.skipIf(browser === null)("archiving a document in the browser (SHIP-330.5)", () => {
	it("archives from the rail, keeps archived documents under a toggle, and marks them in search, in light and dark", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		mkdirSync(join(atlas, "docs"), { recursive: true });
		const plain = join(atlas, "docs", "plain.md");
		writeFileSync(plain, PLAIN);
		writeFileSync(join(atlas, "docs", "old.md"), OLD);
		writeFileSync(join(atlas, "docs", "guide.md"), "# Guide\n\nRead me.\n");
		writeFileSync(join(atlas, "docs", "decision-1-keep-the-files.md"), KEPT);
		writeFileSync(join(atlas, "docs", "decision-2-drop-the-cache.md"), DROPPED);
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		expect(shipfr(["doc", "mount", "docs"], atlas, m).code).toBe(0);
		await startService(m);
		const open = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
		) as Envelope<WebOpen>;
		if (!open.ok) throw new Error(JSON.stringify(open.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
		});
		const page = await context.newPage();
		const errors: string[] = [];
		page.on("pageerror", (error) => errors.push(error.message));
		await page.goto(open.data.url);
		await page.waitForSelector('[data-issue="ATL-42"]');
		const url = (path: string): string => new URL(path, page.url()).href;

		// Light: the archived documents are out of the tree and the Decisions group, under a closed toggle that counts them.
		await page.emulateMedia({ colorScheme: "light" });
		await page.goto(url("/projects/ATL/docs/docs/plain.md"));
		await page.waitForSelector('[data-property="lifecycle:archived"]');
		await page.waitForSelector("[data-archived-toggle]");
		expect(await js(page, `${toggle}.getAttribute("aria-expanded")`)).toBe("false");
		expect(await js(page, `${toggle}.textContent.trim()`)).toBe("Archived2");
		await shows(page, `document.querySelector("[data-decisions]") !== null`);
		expect(await js(page, decisions)).toStrictEqual(["decision-1"]);
		expect(await js(page, `document.querySelector("[data-decisions] h2").textContent.trim()`)).toBe(
			"Decisions1",
		);
		expect(await js(page, `document.querySelector('[data-doc="docs/old.md"]') === null`)).toBe(
			true,
		);
		expect(await js(page, `document.querySelector('[data-doc="docs/plain.md"]') !== null`)).toBe(
			true,
		);
		expect(await js(page, `document.querySelector("[data-archived]").dataset.archived`)).toBe(
			"none",
		);
		expect(await axeViolations(page)).toStrictEqual([]);

		// Archive: one write of archived_at in a new block, every other byte kept; the open document moves under the
		// toggle, which opens to show it.
		await page.click('[data-archive-document="archive"]');
		await shows(page, `document.querySelector('[data-archive-document="unarchive"]') !== null`);
		const day = await js(page, `document.querySelector("[data-archived]").dataset.archived`);
		expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(readFileSync(plain, "utf8")).toBe(`---\r\narchived_at: "${day}"\r\n---\r\n${PLAIN}`);
		await shows(page, `${toggle}.getAttribute("aria-expanded") === "true"`);
		await shows(
			page,
			`JSON.stringify(${archivedRows}) === '["docs/decision-2-drop-the-cache.md","docs/old.md","docs/plain.md"]'`,
		);
		expect(
			await js(
				page,
				`document.querySelector('[data-archived-doc][data-doc="docs/plain.md"]').getAttribute("aria-current")`,
			),
		).toBe("page");

		// Dark: the toggle closes and opens from the keyboard, and the page passes axe with it open.
		await page.emulateMedia({ colorScheme: "dark" });
		await shows(page, `document.documentElement.classList.contains("dark")`);
		await page.focus("[data-archived-toggle]");
		await page.keyboard.press("ArrowLeft");
		await shows(page, `${toggle}.getAttribute("aria-expanded") === "false"`);
		await page.keyboard.press("ArrowRight");
		await shows(page, `${toggle}.getAttribute("aria-expanded") === "true"`);
		expect(await axeViolations(page)).toStrictEqual([]);

		// Unarchive clears it in place, and it is back in the tree.
		await page.click('[data-archive-document="unarchive"]');
		await shows(page, `document.querySelector('[data-archive-document="archive"]') !== null`);
		expect(readFileSync(plain, "utf8")).toBe(`---\r\narchived_at: null\r\n---\r\n${PLAIN}`);
		await shows(
			page,
			`JSON.stringify(${archivedRows}) === '["docs/decision-2-drop-the-cache.md","docs/old.md"]'`,
		);
		expect(
			await js(
				page,
				`document.querySelector('[data-doc="docs/plain.md"]:not([data-archived-doc])') !== null`,
			),
		).toBe(true);

		// Search: the archived runbook is still found, after the active plan, and marked.
		await page.goto(url("/search?q=recovery&project=ATL"));
		await shows(page, `document.querySelectorAll("[data-hit]").length === 2`);
		expect(
			await js(page, `[...document.querySelectorAll("[data-hit]")].map((hit) => hit.dataset.hit)`),
		).toStrictEqual(["docs/plain.md", "docs/old.md"]);
		expect(
			await js(
				page,
				`document.querySelector('[data-hit="docs/old.md"] [data-hit-archived-document]')?.dataset.hitArchivedDocument`,
			),
		).toBe("2026-12-01");
		expect(
			await js(
				page,
				`document.querySelector('[data-hit="docs/plain.md"] [data-hit-archived-document]') === null`,
			),
		).toBe(true);
		expect(errors).toStrictEqual([]);
		await context.close();
	});
});
