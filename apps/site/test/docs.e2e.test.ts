import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { describe, expect, test } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { SITE } from "../src/data/site.ts";
import { browser, DIST, js, openPage } from "./harness.ts";

// SHIP-353: the docs, in Chrome against the built site (harness.ts). The Quickstart has the approved layout (header,
// sidebar groups, "On this page", previous and next, the edit link and the tagline), shows the approved commands with
// copy buttons, the docs describe ShipFR in the site's own words, search finds a page by a word in its body, a phone
// folds the sidebar and the table of contents, no docs page scrolls sideways at 320 px, both themes pass axe, and with
// JavaScript off a light system gets light code blocks.

const QUICKSTART = "/docs/quickstart/";

/** The relative luminance (0 black, 1 white) of a CSS colour, as the page paints it. */
async function luminance(page: Page, color: string): Promise<number> {
	return js(
		page,
		`(() => {
			const canvas = document.createElement("canvas");
			canvas.width = canvas.height = 1;
			const context = canvas.getContext("2d");
			context.fillStyle = ${JSON.stringify(color)};
			context.fillRect(0, 0, 1, 1);
			const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map((v) => {
				const c = v / 255;
				return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
			});
			return 0.2126 * r + 0.7152 * g + 0.0722 * b;
		})()`,
	);
}

/** The text of every code block on the page, in order, and whether each has a copy button. */
async function codeBlocks(page: Page): Promise<{ code: string; copy: boolean }[]> {
	return js(
		page,
		`[...document.querySelectorAll("main .expressive-code")].map((block) => ({
			code: block.querySelector("pre")?.textContent ?? "",
			copy: block.querySelector(".copy button") !== null,
		}))`,
	);
}

describe.skipIf(browser === null)("the docs", () => {
	test("has the approved layout", async () => {
		const { page, pageErrors, close } = await openPage(QUICKSTART);
		try {
			const header = page.locator("header.header");
			expect(await header.locator("button[data-open-modal]").isVisible()).toBe(true);
			expect(await header.locator('[role="group"][aria-label="Theme"]').isVisible()).toBe(true);

			const sidebar = page.locator("#starlight__sidebar");
			expect(
				(await sidebar.locator("summary .group-label").allTextContents()).map((label) =>
					label.trim(),
				),
			).toEqual(["getting started", "working with shipfr", "reference", "more"]);
			expect((await sidebar.locator('a[aria-current="page"]').textContent())?.trim()).toBe(
				"Quickstart",
			);

			const headings = (await page.locator("main h2").allTextContents()).map((text) => text.trim());
			// Starlight's own first entry, "Overview", goes to the top of the page; the design lists the sections only.
			const toc = (
				await page.locator('starlight-toc nav a:not([href="#_top"])').allTextContents()
			).map((text) => text.trim());
			expect(await page.locator('starlight-toc nav a[href="#_top"]').isVisible()).toBe(false);
			expect(headings.length).toBeGreaterThan(1);
			expect(toc).toEqual(headings);

			expect(await page.locator('.pagination-links a[rel="prev"]').getAttribute("href")).toBe(
				"/docs/install/",
			);
			expect(await page.locator('.pagination-links a[rel="next"]').getAttribute("href")).toBe(
				"/docs/connect-an-agent/",
			);
			const edit = page.getByRole("link", { name: "Edit this page on GitHub" });
			expect(await edit.getAttribute("href")).toMatch(
				/^https:\/\/github\.com\/oneneural\/shipfr\/edit\/main\/apps\/site\/src\/content\/docs\/docs\/quickstart\.mdx$/,
			);
			expect(await page.locator("[data-site-footer]").textContent()).toContain("Ship. For real.");
			expect(pageErrors).toEqual([]);
		} finally {
			await close();
		}
	});

	test("shows the quickstart commands", async () => {
		const { page, close } = await openPage(QUICKSTART);
		try {
			const blocks = await codeBlocks(page);
			const commands = [
				"npm install -g @oneneural/shipfr",
				"shipfr project create ATL --name Atlas",
				"shipfr project bind --project ATL",
				"shipfr issue create --title",
				"shipfr mcp setup claude-code --write",
				"shipfr open",
			];
			let from = 0;
			for (const command of commands) {
				const at = blocks.findIndex(
					(block, index) => index >= from && block.code.includes(command),
				);
				expect(at, command).toBeGreaterThanOrEqual(from);
				expect(blocks[at]?.copy, command).toBe(true);
				from = at;
			}
		} finally {
			await close();
		}
	});

	test("describes ShipFR in the site's words", async () => {
		// The docs home opens with the landing page's headline and line, word for word, and says the line in its
		// description; no docs page calls ShipFR project management (decision-70).
		const { page, close } = await openPage("/docs/");
		try {
			const lead = await js<string>(
				page,
				`document.querySelector(".sl-markdown-content > p")?.textContent.replace(/\\s+/g, " ").trim() ?? ""`,
			);
			expect(lead).toBe(`${SITE.headline} ${SITE.line}`);
			expect(await page.locator('meta[name="description"]').getAttribute("content")).toBe(
				SITE.line,
			);
		} finally {
			await close();
		}
		const pages = readdirSync(join(DIST, "docs"), { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => join(DIST, "docs", entry.name, "index.html"));
		const saying = [join(DIST, "docs", "index.html"), ...pages].filter((file) =>
			/project\s+management/i.test(readFileSync(file, "utf8")),
		);
		expect(saying).toEqual([]);
	});

	test("finds pages by their words", async () => {
		const { page, pageErrors, close } = await openPage(QUICKSTART);
		try {
			await page.locator("button[data-open-modal]").click();
			// "unclaimed" is only in the body of Claims and leases, never in a title.
			await page.locator("#starlight__search input").fill("unclaimed");
			const first = page.locator("#starlight__search .pagefind-ui__result-link").first();
			await first.waitFor();
			expect(new URL((await first.getAttribute("href")) ?? "", "http://x").pathname).toBe(
				"/docs/claims-and-leases/",
			);
			expect(pageErrors).toEqual([]);
		} finally {
			await close();
		}
	});

	test("folds on a phone", async () => {
		const { page, close } = await openPage(QUICKSTART, { width: 390, height: 844 });
		try {
			const menu = page.locator('button[popovertarget="starlight__sidebar"]');
			expect(await menu.isVisible()).toBe(true);
			expect(await page.locator("#starlight__sidebar").isVisible()).toBe(false);
			await menu.click();
			expect(await page.locator("#starlight__sidebar").isVisible()).toBe(true);
			await page.keyboard.press("Escape");

			const onThisPage = page.locator("mobile-starlight-toc summary");
			expect(await onThisPage.isVisible()).toBe(true);
			expect(await onThisPage.textContent()).toContain("On this page");
			expect(await js(page, `document.querySelector("#starlight__mobile-toc").open`)).toBe(false);
			expect(await page.locator("starlight-toc").isVisible()).toBe(false);
		} finally {
			await close();
		}
	});

	test("no sideways scroll at 320 px", async () => {
		// Every docs page, .md and .mdx alike, with every stylesheet it links loaded: a page left pointing at a code
		// block stylesheet the build no longer writes shows its code unstyled and scrolls sideways.
		const pages = [
			"/docs/",
			...readdirSync(join(DIST, "docs"), { withFileTypes: true })
				.filter(
					(entry) =>
						entry.isDirectory() && existsSync(join(DIST, "docs", entry.name, "index.html")),
				)
				.map((entry) => `/docs/${entry.name}/`),
		];
		expect(pages).toContain(QUICKSTART);
		expect(pages).toContain("/docs/importing/");
		for (const path of pages) {
			const { page, close } = await openPage(path, { width: 320, height: 700 });
			try {
				expect(
					await js<string[]>(
						page,
						`Promise.all([...document.querySelectorAll('link[rel="stylesheet"]')].map((link) => fetch(link.href).then((response) => (response.ok ? null : link.getAttribute("href"))))).then((missing) => missing.filter((href) => href !== null))`,
					),
					path,
				).toEqual([]);
				expect(
					await js<number>(page, "document.documentElement.scrollWidth"),
					path,
				).toBeLessThanOrEqual(320);
			} finally {
				await close();
			}
		}
	});

	test("passes axe", async () => {
		for (const colorScheme of ["light", "dark"] as const) {
			const { page, close } = await openPage(QUICKSTART, { colorScheme });
			try {
				expect(await axeViolations(page), colorScheme).toEqual([]);
			} finally {
				await close();
			}
		}
	});

	test("shows light code blocks on a light system without JavaScript", async () => {
		const quickstart = await openPage(QUICKSTART, { javaScript: false, colorScheme: "light" });
		try {
			const pre = quickstart.page.locator("main .expressive-code pre").first();
			const background = await pre.evaluate((element) => getComputedStyle(element).backgroundColor);
			expect(await luminance(quickstart.page, background)).toBeGreaterThan(0.8);
			const command = await pre
				.locator(".ec-line span")
				.first()
				.evaluate((element) => getComputedStyle(element).color);
			expect(await luminance(quickstart.page, command), command).toBeLessThan(0.35);
		} finally {
			await quickstart.close();
		}
		// The syntax colours (JSON, YAML) are the light theme's too: every token is dark enough to read on it.
		const importing = await openPage("/docs/importing/", {
			javaScript: false,
			colorScheme: "light",
		});
		try {
			const tokens = await js<string[]>(
				importing.page,
				`[...document.querySelectorAll('main .expressive-code pre:not([data-language="sh"]) .ec-line span[style]')].map((span) => getComputedStyle(span).color)`,
			);
			expect(tokens.length).toBeGreaterThan(0);
			for (const color of new Set(tokens)) {
				expect(await luminance(importing.page, color), color).toBeLessThan(0.35);
			}
		} finally {
			await importing.close();
		}
	});
});
