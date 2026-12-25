import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { describe, expect, test } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { docsFeedback, SITE } from "../src/data/site.ts";
import { browser, builtFiles, DIST, js, openPage } from "./harness.ts";

// SHIP-353: the docs, in Chrome against the built site (harness.ts). The Quickstart has the approved layout (header,
// sidebar groups, "On this page", previous and next, the edit link and the tagline), shows the approved commands with
// copy buttons, the docs describe ShipFR in the site's own words, search finds a page by a word in its body and never
// opens empty, a phone folds the sidebar and the table of contents, no docs page scrolls sideways at 320 px, every page
// passes axe in both themes on a desktop and a phone, and with JavaScript off a light system gets light code blocks.

const QUICKSTART = "/docs/quickstart/";

/** The script that builds the search box, Pagefind's UI, which Starlight's search imports once the page is idle. */
const SEARCH_BOX_SCRIPT = "**/_astro/ui-core.*.js";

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

/** Every docs page the build wrote, the docs home first. */
function docsPages(): string[] {
	return [
		"/docs/",
		...builtFiles("docs")
			.filter((entry) => entry.endsWith("/index.html"))
			.map((entry) => `/docs/${entry.replace(/index\.html$/, "")}`),
	];
}

/**
 * The landmarks that share a role and a name with another (axe's `landmark-unique`, a best practice the shared helper
 * leaves out), each as its role and name. Run after `axeViolations`, which loads axe into the page.
 */
async function duplicateLandmarks(page: Page): Promise<string[]> {
	return js<string[]>(
		page,
		`window.axe.run(document, { runOnly: { type: "rule", values: ["landmark-unique"] }, resultTypes: ["violations"] }).then((result) => result.violations.flatMap((violation) => violation.nodes.map((node) => node.html.slice(0, 120))))`,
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
			expect(await header.locator("[data-theme-button]").isVisible()).toBe(true);

			const sidebar = page.locator("#starlight__sidebar");
			expect(
				(await sidebar.locator("summary .group-label").allTextContents()).map((label) =>
					label.trim(),
				),
			).toEqual(["getting started", "working with shipfr", "reference", "more"]);
			expect(
				await js<number[]>(
					page,
					`[...document.querySelectorAll("#starlight__sidebar details")].map((group) => group.querySelectorAll("a").length)`,
				),
			).not.toContain(0);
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
			const feedback = page.getByRole("link", { name: "Send feedback" });
			expect(await feedback.getAttribute("href")).toBe(docsFeedback(QUICKSTART));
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
		const saying = docsPages().filter((path) =>
			/project\s+management/i.test(readFileSync(join(DIST, path, "index.html"), "utf8")),
		);
		expect(saying).toEqual([]);
	});

	test("finds pages by their words", async () => {
		const { page, pageErrors, close } = await openPage(QUICKSTART);
		try {
			await page.locator("button[data-open-modal]").click();
			// "Collides" is in the body of Claims and leases and on no other page.
			await page.locator("#starlight__search input").fill("collides");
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

	// SHIP-405: Starlight builds the search box when the browser is idle, from a script it fetches then. On a busy machine
	// Chrome may never call a page idle, and the fetch can be slow or fail, so each once left an opened search empty.
	test("search opens in a browser that is never idle", async () => {
		// An idle callback runs at its deadline only, as in a Chrome kept busy: with no deadline it never runs.
		const { page, pageErrors, close } = await openPage(QUICKSTART, {
			init: `window.requestIdleCallback = (callback, options) =>
				options?.timeout ? setTimeout(callback, options.timeout, { didTimeout: true, timeRemaining: () => 0 }) : 0;`,
		});
		try {
			await page.locator("button[data-open-modal]").click();
			await page.locator("#starlight__search input").fill("collides");
			await page.locator("#starlight__search .pagefind-ui__result-link").first().waitFor();
			expect(pageErrors).toEqual([]);
		} finally {
			await close();
		}
	});

	test("search says it is loading, then takes the focus", async () => {
		let arrive = (): void => {};
		const arrived = new Promise<void>((resolve) => {
			arrive = resolve;
		});
		const { page, close } = await openPage(QUICKSTART, {
			before: async (page) => {
				await page.route(SEARCH_BOX_SCRIPT, async (route) => {
					await arrived;
					await route.continue();
				});
			},
		});
		try {
			await page.locator("button[data-open-modal]").click();
			expect(
				await js(
					page,
					`getComputedStyle(document.querySelector("#starlight__search"), "::before").content`,
				),
			).toBe('"Loading search…"');
			arrive();
			await page.locator("#starlight__search input:focus").waitFor();
		} finally {
			arrive();
			await close();
		}
	});

	test.for(["light", "dark"] as const)(
		"search that can't load says so and offers a reload, $0",
		async (colorScheme) => {
			let failing = true;
			const { page, close } = await openPage(QUICKSTART, {
				colorScheme,
				before: async (page) => {
					await page.route(SEARCH_BOX_SCRIPT, (route) =>
						failing ? route.abort() : route.continue(),
					);
				},
			});
			try {
				await page.locator("button[data-open-modal]").click();
				// By role, as a screen reader finds it: an alert is announced when it appears, or when the search opens on it.
				const alert = page.getByRole("dialog").getByRole("alert");
				await alert.waitFor();
				expect(await alert.textContent()).toContain("Search didn't load.");
				expect(await axeViolations(page)).toEqual([]);
				failing = false;
				await alert.getByRole("button", { name: "Reload the page" }).click();
				await page.locator("#starlight__search input").waitFor({ state: "attached" });
				await page.locator("button[data-open-modal]").click();
				await page.locator("#starlight__search input:focus").waitFor();
			} finally {
				await close();
			}
		},
	);

	test("folds on a phone", async () => {
		const { page, close } = await openPage(QUICKSTART, { width: 390, height: 844 });
		try {
			const menu = page.locator('button[popovertarget="starlight__sidebar"]');
			expect(await menu.isVisible()).toBe(true);
			expect(await page.locator("#starlight__sidebar").isVisible()).toBe(false);
			await menu.click();
			expect(await page.locator("#starlight__sidebar").isVisible()).toBe(true);
			// The menu ends with GitHub, which the phone's header leaves out; the theme button stays in the header
			// (SHIP-361), so the menu has none of its own.
			const github = page.locator("#starlight__sidebar").getByRole("link", { name: "GitHub" });
			expect(await github.isVisible()).toBe(true);
			expect(await github.getAttribute("href")).toBe("https://github.com/oneneural/shipfr");
			expect(await page.locator("header.header [data-theme-button]").isVisible()).toBe(true);
			expect(await page.locator("#starlight__sidebar [data-theme-button]").count()).toBe(0);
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
		const pages = docsPages();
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

	// Every docs page, at a desktop's width and a phone's, where a wide table scrolls inside itself and must take the
	// keyboard's focus. Each landmark has its own name, so a screen reader's list of them tells them apart.
	test.for([
		{ width: 1280, colorScheme: "light" },
		{ width: 1280, colorScheme: "dark" },
		{ width: 390, colorScheme: "light" },
		{ width: 390, colorScheme: "dark" },
	] as const)("passes axe at $width px, $colorScheme", async ({ width, colorScheme }) => {
		for (const path of docsPages()) {
			const { page, close } = await openPage(path, { width, height: 844, colorScheme });
			try {
				// Expressive Code makes a code block that scrolls focusable from a ResizeObserver, 250 ms and an idle
				// callback after layout: wait for it to have done so.
				await page.waitForFunction(
					`[...document.querySelectorAll(".expressive-code pre")].every((pre) => pre.scrollWidth <= pre.clientWidth || pre.hasAttribute("tabindex"))`,
				);
				expect(await axeViolations(page), path).toEqual([]);
				expect(await duplicateLandmarks(page), path).toEqual([]);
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
