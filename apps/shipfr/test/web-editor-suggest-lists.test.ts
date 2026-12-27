import type { BrowserContext, Page } from "playwright-core";
import { afterEach, describe, expect, it } from "vitest";
import { type EditedProject, editDoc, load, projectWith, put, textOf } from "./editor-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-431: issues, records and documents offered while a person types, with real keys in Chrome. What matches, its
// order and the link that is written are tested in apps/web/test/suggestions.test.ts, and where the menu opens in
// editor-suggest.test.ts.

const LIST = "#lv-suggest";

const DOCS = {
	"a.md": "# A\n",
	"guide.md": "# The guide\n",
	"old/guide.md": "# Old guide\n",
	"plan.md": "# Trip plan\n",
	"x#y.md": "# Hashed\n",
	"d4.md": "---\nid: decision-4\nstatus: accepted\n---\n\n# Keep <b>bold</b> trips\n",
	"win.md": "# Windows\r\n\r\nSee .\r\n\r\n| a | b |\r\n| - | - |\r\n| 1 | 2 |\r\n",
};

const options = `[...document.querySelectorAll('${LIST} [role="option"]')].map((each) => each.textContent)`;
const isOpen = `document.querySelector('${LIST} [role="option"]') !== null`;
const isClosed = `document.querySelector(".lv-suggest") === null`;
const active = `document.getElementById(document.activeElement?.getAttribute("aria-activedescendant") ?? "")?.textContent ?? null`;

async function write(page: Page, text: string): Promise<void> {
	await load(page, text.replace("¦", ""));
	await put(page, text.indexOf("¦"));
}

describe.skipIf(browser === null)(
	"the lists behind the editor's menu, composition and its place (SHIP-431)",
	() => {
		let context: BrowserContext | null = null;
		const errors: string[] = [];
		async function writing(path = "a.md"): Promise<EditedProject> {
			const project = await projectWith(DOCS);
			context = project.context;
			project.page.on("pageerror", (error) => errors.push(error.message));
			project.page.on("console", (line) => {
				if (line.type() === "error" && !line.text().startsWith("Failed to load"))
					errors.push(line.text());
			});
			await editDoc(project.page, project.url(path));
			return project;
		}
		afterEach(async () => {
			await context?.close();
			context = null;
			expect(errors.splice(0)).toEqual([]);
		});

		it("reads each list once, when a menu opens, and fills it only where the person still is", async () => {
			const { page, url } = await writing();
			const asked: string[] = [];
			const origins = new Set<string>();
			let go = (): void => {};
			const held = new Promise<void>((resolve) => {
				go = resolve;
			});
			page.on("request", (request) => {
				if (/^https?:/.test(request.url())) origins.add(new URL(request.url()).origin);
				if (request.url().endsWith("/v1/listIssues")) asked.push(request.url());
			});
			await page.route("**/v1/listIssues", async (route) => {
				await held;
				await route.continue();
			});
			// A page loaded at the editor has no list of issues.
			await page.goto(`${url("a.md")}?`);
			await page.waitForSelector("[data-doc-edit]");
			await page.keyboard.press("e");
			await page.waitForSelector("[data-doc-editor]");
			const before = asked.length;
			await write(page, "¦");
			await page.keyboard.type("@email");
			await shows(
				page,
				`document.querySelector(".lv-suggest-note")?.textContent.startsWith("Loading ")`,
			);
			await page.keyboard.press("Enter");
			expect(await textOf(page)).toBe("@email\n\n");
			go();
			await page.waitForTimeout(500);
			expect(await js(page, isClosed)).toBe(true);
			expect(await textOf(page)).toBe("@email\n\n");
			await page.keyboard.type("@email");
			await shows(page, `${active} === "ATL-42 Add email sign-in In Progress"`);
			expect(asked.length - before).toBeLessThanOrEqual(1);
			// Nothing is asked of anyone but this page's own service.
			expect([...origins]).toEqual([new URL(page.url()).origin]);
		});

		it("says when a list can't be read, and the next menu asks again", async () => {
			const { page, url } = await writing();
			await page.route("**/v1/listIssues", (route) =>
				route.fulfill({
					status: 500,
					json: { ok: false, error: { code: "internal", message: "No." }, warnings: [] },
				}),
			);
			await page.goto(`${url("a.md")}?`);
			await page.waitForSelector("[data-doc-edit]");
			await page.keyboard.press("e");
			await page.waitForSelector("[data-doc-editor]");
			await write(page, "¦");
			await page.keyboard.type("@trip");
			await shows(
				page,
				`document.querySelector(".lv-suggest-note")?.textContent === "The project's issues couldn't be read"`,
			);
			// What there is can be chosen.
			expect(await js(page, `${options}[0]`)).toBe("Trip plan docs/plan.md");
			await page.unroute("**/v1/listIssues");
			await page.keyboard.press("Escape");
			await write(page, "¦");
			await page.keyboard.type("@email");
			await shows(page, `${active} === "ATL-42 Add email sign-in In Progress"`);
		});

		it("says that ShipFR is away when it has no list, and offers what it has read", async () => {
			const { page, url, stop } = await writing();
			// The page reads both lists as it loads: this one fails, so there is none when the service goes.
			await page.route("**/v1/listIssues", (route) =>
				route.fulfill({
					status: 500,
					json: { ok: false, error: { code: "internal", message: "No." }, warnings: [] },
				}),
			);
			await page.goto(`${url("a.md")}?`);
			await page.waitForSelector("[data-doc-edit]");
			await page.keyboard.press("e");
			await page.waitForSelector("[data-doc-editor]");
			stop();
			await write(page, "¦");
			await page.keyboard.type("@trip");
			await shows(
				page,
				`document.querySelector(".lv-suggest-note")?.textContent === "ShipFR isn't answering, so its issues can't be read"`,
			);
			await shows(page, `${options}[0] === "Trip plan docs/plan.md"`);
			await page.keyboard.press("Enter");
			expect(await textOf(page)).toBe("[[plan]]");
		});

		it("hides while an input method composes, and shows what was composed after", async () => {
			const { page, context } = await writing();
			const session = await context.newCDPSession(page);
			await write(page, "¦");
			await page.keyboard.type("@");
			await shows(page, isOpen);
			for (const text of ["t", "tr", "tri"])
				await session.send("Input.imeSetComposition", {
					text,
					selectionStart: text.length,
					selectionEnd: text.length,
				});
			await shows(page, isClosed);
			await session.send("Input.insertText", { text: "trip" });
			await shows(page, `${options}.includes("Trip plan docs/plan.md")`);
			expect(await textOf(page)).toBe("@trip");
		});

		it("stays inside a narrow window, at each of its edges", async () => {
			const { page } = await writing();
			await page.setViewportSize({ width: 390, height: 700 });
			for (const text of ["¦", `${"word ".repeat(7)}¦`, `${"line\n\n".repeat(30)}¦`]) {
				await write(page, text);
				await page.keyboard.type("@trip");
				await shows(page, isOpen);
				const box = await page.locator(".lv-suggest").boundingBox();
				if (box === null) throw new Error("no menu");
				expect(box.x).toBeGreaterThanOrEqual(7);
				expect(box.x + box.width).toBeLessThanOrEqual(383);
				expect(box.y).toBeGreaterThanOrEqual(7);
				expect(box.y + box.height).toBeLessThanOrEqual(693);
			}
		});
	},
);
