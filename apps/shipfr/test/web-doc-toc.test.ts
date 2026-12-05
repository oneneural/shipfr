import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-305.2: a long document's table of contents and section links, in a real browser (web-harness.ts) against the
// built binary and web build. The table of contents sits beside the text, or above it in a narrow window; it marks
// the current section as the text scrolls, and choosing an entry scrolls there and puts it in the URL's hash. A link to
// `other.md#section` opens that document at the section, `#section` scrolls within the document, and a section that
// names no heading opens the top, with no error. Nothing here waits for a file event.

/** Enough paragraphs that each section is taller than the window, so scrolling to it moves the text. */
const FILLER = Array.from(
	{ length: 10 },
	(_, i) =>
		`Paragraph ${i + 1}. An import that stops part way through keeps every batch it finished, and the next run starts from the batch after the last one it recorded, so nothing is imported twice and nothing is lost.`,
).join("\n\n");

const GUIDE = `# Guide

How to set up and use Atlas.

## Install

${FILLER}

### macOS

${FILLER}

### Linux

${FILLER}

## Use

See [the Linux setup](#linux), or [a section that isn't here](#no-such-section).

${FILLER}

## FAQ

${FILLER}

## Changelog

Short.
`;

const OTHER = `# Other

Read [the Linux setup](guide.md#linux), or [a missing section](guide.md#nope).
`;

const ENTRIES = ["install", "macos", "linux", "use", "faq", "changelog"];

/** Atlas with two documents, signed in in a window of `width` in `scheme`. */
async function signedIn(width: number, scheme: "light" | "dark" = "light"): Promise<Page> {
	const m = machine();
	const atlas = m.project("atlas");
	mkdirSync(join(atlas, "docs"), { recursive: true });
	writeFileSync(join(atlas, "docs", "guide.md"), GUIDE);
	writeFileSync(join(atlas, "docs", "other.md"), OTHER);
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(shipfr(["doc", "mount", "docs"], atlas, m).code).toBe(0);
	await startService(m);
	const open = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
	) as Envelope<WebOpen>;
	if (!open.ok) throw new Error(JSON.stringify(open.error));
	const context = await (browser as Browser).newContext({
		viewport: { width, height: 800 },
		colorScheme: scheme,
	});
	const page = await context.newPage();
	await page.goto(open.data.url);
	await page.waitForSelector("[data-issue]");
	return page;
}

/** Opens a URL of the app, keeping the sign-in, and waits for the document's text. */
async function visit(page: Page, path: string): Promise<void> {
	await page.goto(new URL(path, page.url()).href);
	await page.waitForSelector("[data-doc-body] article h1");
}

const docPath = (page: Page): Promise<string | undefined> =>
	js(page, `document.querySelector("[data-doc-page]")?.dataset.docPage`);

const hash = (page: Page): string => decodeURIComponent(new URL(page.url()).hash);

/** The box that scrolls the text: the text itself beside the rail, else the area holding the rail and the text. */
const SCROLLER = `(() => { const body = document.querySelector("[data-doc-body]"); return body === null ? null : body.scrollHeight > body.clientHeight ? body : body.parentElement; })()`;

/** How far a heading's top is below the top of the scrolling box, in CSS pixels. */
const below = (page: Page, slug: string): Promise<number> =>
	js(
		page,
		`document.getElementById("md-${slug}").getBoundingClientRect().top - ${SCROLLER}.getBoundingClientRect().top`,
	);

/** Whether a heading is at the top of the scrolling box, where scrolling to it puts it (16 px below, `scroll-mt-4`). */
const atTop = (slug: string): string =>
	`(() => { const s = ${SCROLLER}; const h = document.getElementById("md-${slug}"); if (s === null || h === null) return false; const d = h.getBoundingClientRect().top - s.getBoundingClientRect().top; return d >= 0 && d <= 24; })()`;

const currentEntry = (page: Page): Promise<string | null> =>
	js(
		page,
		`document.querySelector('[data-toc-entry][aria-current="location"]')?.dataset.tocEntry ?? null`,
	);

const isCurrent = (slug: string): string =>
	`document.querySelector('[data-toc-entry="${slug}"]')?.getAttribute("aria-current") === "location"`;

describe.skipIf(browser === null)(
	"a document's table of contents and section links (SHIP-305.2)",
	() => {
		for (const scheme of ["light", "dark"] as const) {
			it(`lists the headings nested beside the text, marks the current section, and scrolls to an entry, in ${scheme}`, async () => {
				const page = await signedIn(1280, scheme);
				await visit(page, "/projects/ATL/docs/docs/guide.md");
				expect(await js(page, `document.documentElement.classList.contains("dark")`)).toBe(
					scheme === "dark",
				);

				// AC-1: beside the text, the headings but the title, nested by level.
				await page.waitForSelector('[data-toc="beside"]');
				expect(await js(page, `document.querySelector('[data-toc="stacked"]') === null`)).toBe(
					true,
				);
				expect(await js(page, `document.querySelector('[data-toc] h2')?.textContent`)).toBe(
					"On this page",
				);
				expect(
					await js(
						page,
						`[...document.querySelectorAll("[data-toc-entry]")].map((a) => a.dataset.tocEntry)`,
					),
				).toStrictEqual(ENTRIES);
				expect(
					await js(
						page,
						`[...document.querySelectorAll("[data-toc-entry]")].map((a) => a.closest("ul").closest("li")?.querySelector("a").dataset.tocEntry ?? null)`,
					),
				).toStrictEqual([null, "install", "install", null, null, null]);
				// Every entry is a link to its section's page, so a new tab or a copied link opens it there.
				expect(
					await js(page, `document.querySelector('[data-toc-entry="faq"]').getAttribute("href")`),
				).toBe("/projects/ATL/docs/docs/guide.md#faq");
				// Above the first section, none is current.
				expect(await currentEntry(page)).toBeNull();

				// Choosing an entry scrolls to its heading and puts it in the URL's hash.
				await page.click('[data-toc-entry="linux"]');
				await shows(page, atTop("linux"));
				expect(hash(page)).toBe("#linux");
				await shows(page, isCurrent("linux"));
				expect(await docPath(page)).toBe("docs/guide.md");

				// The current one is marked by more than its colour: a bar in the accent, and the text in full colour.
				const style = await js<{ bar: string; text: string; other: string; weight: string }>(
					page,
					`(() => { const c = getComputedStyle(document.querySelector('[data-toc-entry="linux"]')); const o = getComputedStyle(document.querySelector('[data-toc-entry="faq"]')); return { bar: c.borderLeftColor, text: c.color, other: o.color, weight: c.fontWeight }; })()`,
				);
				expect(style.bar).not.toBe("rgba(0, 0, 0, 0)");
				expect(style.text).not.toBe(style.other);
				expect(Number(style.weight)).toBeGreaterThanOrEqual(500);

				// Scrolling the text moves the mark, without changing the URL.
				await js(
					page,
					`${SCROLLER}.scrollTop += document.getElementById("md-use").getBoundingClientRect().top - ${SCROLLER}.getBoundingClientRect().top - 8`,
				);
				await shows(page, isCurrent("use"));
				await js(page, `${SCROLLER}.scrollTop = 0`);
				await shows(page, `document.querySelector('[data-toc-entry][aria-current]') === null`);
				expect(hash(page)).toBe("#linux");

				// A reload, or a shared link, opens at the section in the URL.
				await page.reload();
				await page.waitForSelector('[data-toc="beside"]');
				await shows(page, atTop("linux"));
				await shows(page, isCurrent("linux"));

				// The last section can't reach the top; chosen, it is still the one marked.
				await page.click('[data-toc-entry="changelog"]');
				expect(hash(page)).toBe("#changelog");
				await shows(page, isCurrent("changelog"));

				// Keyboard: an entry takes focus like any link, and Enter goes to its section.
				await page.focus('[data-toc-entry="faq"]');
				expect(await js(page, `document.activeElement?.dataset.tocEntry`)).toBe("faq");
				await page.keyboard.press("Enter");
				await shows(page, atTop("faq"));
				expect(hash(page)).toBe("#faq");
				await shows(page, isCurrent("faq"));
				// Focus moves to the section, so the next Tab goes on from there.
				expect(await js(page, `document.activeElement?.id`)).toBe("md-faq");

				// Back returns to the section before.
				await page.goBack();
				await shows(page, `location.hash === "#changelog"`);
				await shows(page, isCurrent("changelog"));
			});
		}

		it("opens other.md#section at the section, scrolls to #section in place, and opens an unknown section at the top", async () => {
			const page = await signedIn(1280);

			// AC-2: a link to a section of another document opens it there.
			await visit(page, "/projects/ATL/docs/docs/other.md");
			// A short document has no table of contents.
			expect(await js(page, `document.querySelector("[data-toc]") === null`)).toBe(true);
			await page.click('[data-doc-body] a:has-text("the Linux setup")');
			await shows(
				page,
				`document.querySelector("[data-doc-page]")?.dataset.docPage === "docs/guide.md"`,
			);
			expect(new URL(page.url()).pathname).toBe("/projects/ATL/docs/docs/guide.md");
			expect(hash(page)).toBe("#linux");
			await shows(page, atTop("linux"));
			await shows(page, isCurrent("linux"));

			// #section scrolls within the document.
			await js(page, `document.getElementById("md-use").scrollIntoView({ block: "start" })`);
			await page.click('[data-doc-body] a:has-text("the Linux setup")');
			await shows(page, atTop("linux"));
			expect(hash(page)).toBe("#linux");
			await js(page, `document.getElementById("md-use").scrollIntoView({ block: "start" })`);
			const before = await below(page, "use");
			// One that names no heading changes the hash, and nothing else: no error, no scroll.
			await page.click('[data-doc-body] a:has-text("a section that isn\'t here")');
			await shows(page, `location.hash === "#no-such-section"`);
			expect(await below(page, "use")).toBe(before);
			expect(
				await js(page, `document.querySelector('[role="alert"], [data-doc-notice]') === null`),
			).toBe(true);

			// A heading's own anchor links to its section too.
			expect(
				await js(
					page,
					`document.querySelector("#md-faq [data-heading-anchor]").getAttribute("href")`,
				),
			).toBe("/projects/ATL/docs/docs/guide.md#faq");
			await page.hover("#md-faq");
			await page.click("#md-faq [data-heading-anchor]");
			await shows(page, atTop("faq"));
			expect(hash(page)).toBe("#faq");

			// A link to a section another document lacks opens that document at its top, with no error.
			await visit(page, "/projects/ATL/docs/docs/other.md");
			await page.click('[data-doc-body] a:has-text("a missing section")');
			await shows(
				page,
				`document.querySelector("[data-doc-page]")?.dataset.docPage === "docs/guide.md"`,
			);
			await page.waitForSelector('[data-toc="beside"]');
			expect(hash(page)).toBe("#nope");
			expect(await js(page, `${SCROLLER}.scrollTop`)).toBe(0);
			expect(
				await js(page, `document.querySelector('[role="alert"], [data-doc-notice]') === null`),
			).toBe(true);
			// So does a URL naming one.
			await visit(page, "/projects/ATL/docs/docs/guide.md#nope");
			await page.waitForSelector('[data-toc="beside"]');
			expect(await js(page, `${SCROLLER}.scrollTop`)).toBe(0);
		});

		for (const scheme of ["light", "dark"] as const) {
			it(`puts the table of contents above the text in a narrow window, the first few with a button for the rest, in ${scheme}`, async () => {
				const page = await signedIn(900, scheme);
				await visit(page, "/projects/ATL/docs/docs/guide.md");

				// AC-1: below 960 px it sits above the text.
				await page.waitForSelector('[data-toc="stacked"]');
				expect(await js(page, `document.querySelector('[data-toc="beside"]') === null`)).toBe(true);
				expect(
					await js(
						page,
						`document.querySelector('[data-toc="stacked"]').getBoundingClientRect().bottom <= document.querySelector("[data-doc-body] article").getBoundingClientRect().top`,
					),
				).toBe(true);
				expect(
					await js(
						page,
						`[...document.querySelectorAll("[data-toc-entry]")].map((a) => a.dataset.tocEntry)`,
					),
				).toStrictEqual(ENTRIES.slice(0, 5));
				await page.click("[data-more-toc]");
				expect(
					await js(
						page,
						`[...document.querySelectorAll("[data-toc-entry]")].map((a) => a.dataset.tocEntry)`,
					),
				).toStrictEqual(ENTRIES);
				// Nothing scrolls sideways.
				expect(
					await js(
						page,
						`document.documentElement.scrollWidth <= document.documentElement.clientWidth`,
					),
				).toBe(true);

				// Choosing an entry scrolls the page to it and marks it.
				await page.click('[data-toc-entry="use"]');
				await shows(page, atTop("use"));
				expect(hash(page)).toBe("#use");
				await shows(page, isCurrent("use"));
			});
		}
	},
);
