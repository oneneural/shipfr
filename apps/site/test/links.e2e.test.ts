import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { SITE } from "../src/data/site.ts";
import { browser, DIST, openPage, siteUrl } from "./harness.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));

describe.skipIf(browser === null)("reference and changelog", () => {
	test("renders the CLI, MCP and HTTP reference", async () => {
		const { page, url, close } = await openPage("/docs/reference/cli/");
		try {
			expect(await page.locator("main h3").allTextContents()).toContain("shipfr issue next");
			expect(await page.locator("main h4").allTextContents()).toContain("shipfr issue dep add");
			const next = page.locator(
				"main .sl-heading-wrapper:has(#shipfr-issue-next) + .expressive-code",
			);
			expect(await next.textContent()).toContain("--claim");

			await page.goto(`${url}/docs/reference/mcp-tools/`);
			expect(await page.locator("main").textContent()).toContain("issue_next");
			expect(
				await page.getByRole("link", { name: "Edit this page on GitHub" }).getAttribute("href"),
			).toBe(`${SITE.repo}/edit/main/packages/mcp/docs/tools.md`);

			await page.goto(`${url}/docs/reference/http-api/`);
			expect(await page.locator("main h1").textContent()).toBe("The service's HTTP API");
		} finally {
			await close();
		}
	});

	test.each(["light", "dark"] as const)(
		"shows only released changes in %s mode",
		async (colorScheme) => {
			const source = readFileSync(join(root, "CHANGELOG.md"), "utf8");
			const released = source.match(/^## (?!\[?Unreleased\b)(.+)$/m)?.[1];
			// Each entry's opening words, up to the first character that Markdown or its typography could change (code, a link,
			// emphasis, a quote or a dash): the same on the page as in the source.
			const opening = (section: string): string[] =>
				section
					.split("\n")
					.filter((line) => line.startsWith("- "))
					.map(
						(line) =>
							line
								.slice(2)
								.split(/[^\w ,]/)[0]
								?.trim() ?? "",
					)
					.filter((words) => words.length >= 20);
			const sections = source.split(/^## /m).slice(1);
			const isUnreleased = (section: string): boolean => /^\[?Unreleased\b/.test(section);
			const unreleased = sections.find(isUnreleased) ?? "";
			const firstRelease = sections.find((section) => !isUnreleased(section)) ?? "";
			const { page, close } = await openPage("/changelog/", { width: 320, colorScheme });
			try {
				const headings = await page.locator("main h2").allTextContents();
				expect(headings[0]).toBe(released);
				expect(headings).not.toContain("Unreleased");
				const text = await page.locator("main").textContent();
				expect(opening(firstRelease)[0]).toBeDefined();
				expect(text).toContain(opening(firstRelease)[0]);
				expect(text).toContain("Save the issue lists you look at often");
				for (const words of opening(unreleased)) expect(text).not.toContain(words);
				expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
					320,
				);
				expect(await axeViolations(page)).toEqual([]);
			} finally {
				await close();
			}
		},
	);

	test("every built site link resolves", async () => {
		const origin = await siteUrl();
		const pages = readdirSync(DIST, { recursive: true, encoding: "utf8" }).filter((file) =>
			file.endsWith(".html"),
		);
		const tracked = new Set(
			execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0"),
		);
		const { page, close } = await openPage("/", { javaScript: false });
		type PageLinks = { hrefs: string[]; ids: string[] };
		const entries = new Map<string, PageLinks>();
		const failures: string[] = [];

		try {
			for (const file of pages) {
				const path = `/${file.replace(/(^|\/)index\.html$/, "$1")}`;
				const response = await page.goto(`${origin}${path}`, { waitUntil: "domcontentloaded" });
				expect(response?.ok(), path).toBe(true);
				entries.set(
					path,
					await page.evaluate(() => ({
						hrefs: [...document.querySelectorAll("[href]")].map(
							(element) => element.getAttribute("href") ?? "",
						),
						ids: [...document.querySelectorAll("[id]")].map((element) => element.id),
					})),
				);
			}

			const checked = new Map<string, boolean>();
			for (const [path, { hrefs }] of entries) {
				for (const href of new Set(hrefs)) {
					const url = new URL(href, new URL(path, origin));
					if (url.href.startsWith(`${SITE.repo}/`)) {
						const repoPath = url.pathname.match(
							/^\/oneneural\/shipfr\/(blob|edit|tree)\/main\/(.+)$/,
						);
						if (repoPath === null) continue;
						const target = decodeURIComponent(repoPath[2] ?? "");
						const exists =
							repoPath[1] === "tree"
								? [...tracked].some((file) => file.startsWith(`${target}/`))
								: tracked.has(target);
						if (!exists) failures.push(`${path} -> ${href}`);
					} else if (url.origin === origin || url.origin === SITE.url) {
						const { pathname, hash } = url;
						const html = entries.get(pathname) ?? entries.get(`${pathname}/`);
						if (html !== undefined) {
							if (hash !== "" && !html.ids.includes(decodeURIComponent(hash.slice(1)))) {
								failures.push(`${path} -> ${href}`);
							}
						} else {
							if (!checked.has(pathname)) {
								const response = await page.request.head(new URL(pathname, origin).href);
								checked.set(pathname, response.ok());
							}
							if (!checked.get(pathname)) failures.push(`${path} -> ${href}`);
						}
					}
				}
			}
			expect(failures).toEqual([]);
		} finally {
			await close();
		}
	});
});
