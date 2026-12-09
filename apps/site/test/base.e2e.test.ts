import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { describe, expect, test } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { browser, DIST, js, openPage, serveDist, siteUrl } from "./harness.ts";

// The site's base, in Chrome against the built site (harness.ts). The System, Light and Dark choice is shared
// by the landing pages and the docs and painted before anything else; every page ends with "Ship. For real."; the 404
// page, the sitemap and robots.txt are served; both themes pass axe; and no page asks anything of another origin.

const LIGHT_BACKGROUND = "oklch(0.99 0.003 120)";
const DARK_BACKGROUND = "oklch(0.145 0.01 128)";

/** Opens the visible theme menu and chooses (the docs have a second theme button in the phone menu). */
async function choose(page: Page, choice: "system" | "light" | "dark"): Promise<void> {
	await page.locator("[data-theme-button]:visible").click();
	await page.locator(`[data-theme-option="${choice}"]:visible`).click();
}

/** The theme the page paints in, and the `aria-checked` of every theme menu's row for `choice`. */
async function themeOf(page: Page, choice: string): Promise<{ theme: string; checked: string[] }> {
	return js(
		page,
		`({ theme: document.documentElement.dataset.theme, checked: [...document.querySelectorAll('[data-theme-option="${choice}"]')].map((row) => row.getAttribute("aria-checked")) })`,
	);
}

const backgroundOf = (page: Page): Promise<string> =>
	page.locator("body").evaluate((body) => getComputedStyle(body).backgroundColor);

describe.skipIf(browser === null)("the site's base", () => {
	test("shares the theme between the home page and the docs", async () => {
		const { page, url, pageErrors, close } = await openPage("/", { colorScheme: "light" });
		try {
			await choose(page, "dark");
			expect(await themeOf(page, "dark")).toEqual({ theme: "dark", checked: ["true"] });
			await page.goto(`${url}/docs/`);
			const docs = await themeOf(page, "dark");
			expect(docs.theme).toBe("dark");
			expect(docs.checked.length).toBeGreaterThan(0);
			expect(docs.checked.every((checked) => checked === "true")).toBe(true);
			expect(await backgroundOf(page)).toBe(DARK_BACKGROUND);

			await choose(page, "light");
			await page.goto(`${url}/`);
			expect(await themeOf(page, "light")).toEqual({ theme: "light", checked: ["true"] });
			expect(await backgroundOf(page)).toBe(LIGHT_BACKGROUND);

			// System follows the operating system, live.
			await choose(page, "system");
			await page.emulateMedia({ colorScheme: "dark" });
			await expect.poll(async () => (await themeOf(page, "system")).theme).toBe("dark");
			expect(pageErrors).toEqual([]);
		} finally {
			await close();
		}
	});

	test("never paints the wrong theme", async () => {
		for (const file of ["index.html", "docs/index.html", "404.html"]) {
			const html = readFileSync(join(DIST, file), "utf8");
			const script = html.indexOf("starlight-theme");
			const firstStyle = Math.min(
				...[/<link[^>]+rel="stylesheet"/, /<style[\s>]/]
					.map((pattern) => html.search(pattern))
					.filter((at) => at >= 0),
			);
			expect(script, file).toBeGreaterThan(0);
			expect(script, file).toBeLessThan(firstStyle);
		}
		// Each page is served cut right after the head's theme script, so no stylesheet, module or later script exists:
		// whatever theme the page has, that script set, before anything could paint.
		const cut = async (page: Page): Promise<void> => {
			await page.route(
				(url) => !/\.\w+$/.test(url.pathname) || url.pathname.endsWith(".html"),
				async (route) => {
					const response = await route.fetch();
					const html = await response.text();
					const end =
						html.indexOf("</script>", html.indexOf("starlight-theme")) + "</script>".length;
					await route.fulfill({ response, body: html.slice(0, end) });
				},
			);
		};
		for (const path of ["/", "/docs/", "/docs/quickstart/", "/nope"]) {
			for (const [stored, colorScheme, theme, choice] of [
				["light", "dark", "light", "light"],
				["dark", "light", "dark", "dark"],
				[null, "dark", "dark", "system"],
				[null, "light", "light", "system"],
			] as const) {
				const where = `${path}, stored ${stored}, system ${colorScheme}`;
				const { page, close } = await openPage(path, {
					colorScheme,
					before: cut,
					...(stored === null
						? {}
						: { init: `localStorage.setItem("starlight-theme", "${stored}");` }),
				});
				try {
					expect(
						await js(
							page,
							`document.querySelectorAll('link[rel="stylesheet"], style, script[type="module"]').length`,
						),
						where,
					).toBe(0);
					expect(
						await js(
							page,
							"[document.documentElement.dataset.theme, document.documentElement.dataset.themeChoice]",
						),
						where,
					).toEqual([theme, choice]);
				} finally {
					await close();
				}
			}
		}
	});

	test("renders without JavaScript", async () => {
		for (const [colorScheme, background] of [
			["light", LIGHT_BACKGROUND],
			["dark", DARK_BACKGROUND],
		] as const) {
			for (const path of ["/", "/docs/", "/nope"]) {
				const { page, close } = await openPage(path, { javaScript: false, colorScheme });
				try {
					expect(await backgroundOf(page), `${path} ${colorScheme}`).toBe(background);
					expect(await page.locator("[data-site-footer]").textContent()).toContain(
						"Ship. For real.",
					);
				} finally {
					await close();
				}
			}
		}
		const { page, close } = await openPage("/", { javaScript: false });
		try {
			expect(await page.locator("main").textContent()).toContain(
				"npm install -g @oneneural/shipfr",
			);
		} finally {
			await close();
		}
	});

	test("survives blocked storage", async () => {
		for (const path of ["/", "/docs/"]) {
			const { page, pageErrors, close } = await openPage(path, {
				colorScheme: "light",
				init: `for (const name of ["getItem", "setItem"]) {
					Storage.prototype[name] = () => { throw new DOMException("The storage is blocked.", "SecurityError"); };
				}`,
			});
			try {
				expect(await themeOf(page, "system"), path).toEqual({
					theme: "light",
					checked: expect.arrayContaining(["true"]),
				});
				await choose(page, "dark");
				expect((await themeOf(page, "dark")).theme, path).toBe("dark");
				expect(pageErrors, path).toEqual([]);
			} finally {
				await close();
			}
		}
	});

	test("shows the tagline on every page", async () => {
		for (const path of ["/", "/docs/", "/nope"]) {
			const { page, close } = await openPage(path);
			try {
				expect(await page.locator("[data-site-footer]").textContent(), path).toContain(
					"Ship. For real.",
				);
			} finally {
				await close();
			}
		}
	});

	test("serves the 404 page", async () => {
		const url = await siteUrl();
		const response = await fetch(`${url}/nope`);
		expect(response.status).toBe(404);
		const { page, close } = await openPage("/nope");
		try {
			const links = await js<string[]>(
				page,
				`[...document.querySelectorAll("main a")].map((a) => a.getAttribute("href"))`,
			);
			expect(links).toEqual(expect.arrayContaining(["/", "/docs/"]));
			expect((await page.locator("h1").textContent())?.replace(/\s+/g, " ").trim()).toBe(
				"Ship. For real.",
			);
		} finally {
			await close();
		}
	});

	test("keeps the 404 page out of search", async () => {
		const headOf = (page: Page): Promise<{ canonical: string[]; robots: string[] }> =>
			js(
				page,
				`({
					canonical: [...document.querySelectorAll('link[rel="canonical"]')].map((link) => link.getAttribute("href")),
					robots: [...document.querySelectorAll('meta[name="robots"]')].map((meta) => meta.getAttribute("content")),
				})`,
			);
		for (const [path, head] of [
			["/nope", { canonical: [], robots: ["noindex"] }],
			["/", { canonical: ["https://shipfr.dev/"], robots: [] }],
		] as const) {
			const { page, close } = await openPage(path);
			try {
				expect(await headOf(page), path).toEqual(head);
			} finally {
				await close();
			}
		}
	});

	test("has its sitemap and robots", async () => {
		const served = await serveDist();
		try {
			const sitemap = await fetch(`${served.url}/sitemap-index.xml`);
			expect(sitemap.status).toBe(200);
			expect(await sitemap.text()).toContain("https://shipfr.dev/sitemap-0.xml");
			const robots = await fetch(`${served.url}/robots.txt`);
			expect(robots.status).toBe(200);
			expect(await robots.text()).toContain("Sitemap: https://shipfr.dev/sitemap-index.xml");
		} finally {
			await served.close();
		}
	});

	test("passes axe", async () => {
		for (const path of ["/", "/docs/", "/nope"]) {
			for (const colorScheme of ["light", "dark"] as const) {
				const { page, close } = await openPage(path, { colorScheme });
				try {
					expect(await axeViolations(page), `${path} ${colorScheme}`).toEqual([]);
				} finally {
					await close();
				}
			}
		}
	});

	test("makes no third-party request", async () => {
		for (const path of ["/", "/docs/", "/nope"]) {
			const { page, url, requests, close } = await openPage(path);
			try {
				await page.waitForLoadState("networkidle");
				expect(requests.length).toBeGreaterThan(0);
				expect(
					requests.filter((request) => !request.startsWith(`${url}/`)),
					path,
				).toEqual([]);
			} finally {
				await close();
			}
		}
	});
});
