import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { HOSTILE, siteProject } from "./site-fixture.ts";
import { browser } from "./web-harness.ts";

// SHIP-357.8, ADR 0034 (AC-2): the exported site works from file:// in Chrome with no server: search finds a record,
// links and the copied image work, in light and dark, and the page asks for nothing but the site's own files (its
// CSP allows no other, and Playwright's request log shows none). Firefox and Safari are checked by hand.

describe.skipIf(browser === null)("an exported site in Chrome, from file://", () => {
	for (const scheme of ["light", "dark"] as const) {
		it(`searches, follows links and shows images, asking for nothing outside the folder (${scheme})`, async () => {
			const m = machine();
			await siteProject(m);
			const site = join(m.root, "site");
			const run = await m.run([
				"export",
				"site",
				"--project",
				"ATL",
				"--all-issues",
				"--docs",
				"docs/guide.md",
				"--decisions",
				"--comments",
				"--output",
				site,
			]);
			expect(run.code, run.stderr).toBe(0);
			const root = pathToFileURL(site).href;

			const context = await (browser as Browser).newContext({ colorScheme: scheme });
			onTestFinished(() => context.close());
			const page: Page = await context.newPage();
			const requests: string[] = [];
			const problems: string[] = [];
			page.on("request", (request) => requests.push(request.url()));
			page.on("console", (line) => {
				if (line.type() === "error" || line.type() === "warning") problems.push(line.text());
			});
			page.on("pageerror", (error) => problems.push(error.message));
			page.on("dialog", (dialog) => {
				problems.push(`dialog: ${dialog.message()}`);
				void dialog.dismiss();
			});

			// Polled through locators: the page's CSP refuses the eval that waitForFunction needs.
			const status = (text: string) =>
				expect.poll(() => page.locator("#search-status").textContent()).toBe(text);
			const results = (count: number) =>
				expect.poll(() => page.locator("#results li").count()).toBe(count);
			await page.goto(`${root}/index.html`);
			expect(await page.title()).toBe("Atlas");
			const background = await page.evaluate<string>(
				"getComputedStyle(document.documentElement).backgroundColor",
			);
			expect(background).toMatch(scheme === "dark" ? /^oklch\(0\.17 / : /^oklch\(0\.99 /);

			// Search runs from the page's own data: a record by its ID, by its title's words, and none for nonsense.
			await page.fill("#search", "hostile");
			await status("1 page found");
			expect(await page.locator("#results a").allTextContents()).toEqual([`Hostile ${HOSTILE}`]);
			expect(await page.locator("#lists").isHidden()).toBe(true);
			// An ID match ranks before a text match: the decision, then the issue whose body names it.
			await page.fill("#search", "decision-1");
			await results(2);
			expect(await page.locator("#results a").allTextContents()).toEqual([
				"Use links",
				"Sign in with email",
			]);
			await page.fill("#search", "zzzz");
			await status("No pages found");
			await page.fill("#search", "sign in");
			await results(1);

			// A result goes to the issue; its link goes to the guide's section, where the copied image loads.
			await page.click("#results a");
			await page.waitForURL(`${root}/issues/ATL-1.html`);
			expect(await page.locator('a[href="ATL-2.html"]').count()).toBe(1);
			await page.click('a[href="../docs/docs/guide.html#md-install-it"]');
			await page.waitForURL(`${root}/docs/docs/guide.html#md-install-it`);
			const image = 'document.querySelector("img[data-local-image]")';
			await expect
				.poll(() => page.evaluate<number>(`${image}.complete ? ${image}.naturalWidth : 0`))
				.toBe(1);
			expect(await page.locator("[data-image-left-out]").allTextContents()).toEqual(["remote"]);
			expect(await page.locator("[data-left-out]").allTextContents()).toEqual(["the hidden notes"]);
			expect(await page.locator("pre").first().textContent()).toContain("graph TD; A-->B");
			expect(await page.locator("script").count()).toBe(0);

			// The hostile record shows as text: no image is made of it and no dialog opens.
			await page.goto(`${root}/issues/ATL-2.html`);
			expect(await page.locator("h1").textContent()).toContain(HOSTILE);
			expect(await page.locator("img").count()).toBe(0);

			expect(problems).toEqual([]);
			const outside = requests.filter((url) => !url.startsWith(`${root}/`));
			expect(outside).toEqual([]);
			// The one image, shown on the issue and the guide.
			expect([...new Set(requests.filter((url) => url.endsWith(".png")))]).toEqual([
				`${root}/assets/docs/flow.png`,
			]);
		});
	}
});
