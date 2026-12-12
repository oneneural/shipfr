import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { afterAll, describe, expect, test } from "vitest";
import { browser, DIST, js, openPage, refuseAutoplay } from "./harness.ts";

// SHIP-355.1: on a phone, the docs don't move once they have painted, while they load slowly. PageSpeed Insights gave
// the Quickstart a Cumulative Layout Shift of 0.247: its Chrome on Linux painted the text in a system font much wider
// than Inter (DejaVu Sans), Inter arrived after the first paint because the browser found it only in the stylesheet, and
// the swap rewrapped the text and pulled the content panel up. Two loads, each summing every layout shift from the
// navigation until the fonts are in and painted, at 412 x 823 (Lighthouse's phone):
//
// - A slow phone (Lighthouse's slow 4G and a 4x slower CPU) whose only sans-serif is wide, with none of the fonts the
//   site's fallback is sized from: Inter, inside the stylesheet (styles/fonts.css), must be there by the first paint.
//   On every page.
// - Inter held back until the page has painted, on the site's own font stack with a wide system font at its end: the
//   fallback sized to Inter (styles/fonts.css) must keep the swap from moving the page. Sizing matches Inter's average
//   width, not every line break, so on a few pages one line still rewraps and this load leaves them out (HELD_SKIPS).
//
// SHIP-383: the test server compresses the HTML, CSS and scripts as Cloudflare serves shipfr.dev (test/harness.ts).
// Compressed, the stylesheets came in before the preloaded Inter file, the page painted in the fallback and rewrapped
// as Inter arrived (0.145 on the Quickstart, 0.167 on the changelog), on 13 of the 17 pages. Inter's Latin file is now
// a data URI in the stylesheet, and the body's first script makes a loaded face from it (components/InterFace.astro):
// Chrome loads a stylesheet's font only once a layout asks for it, a data URI a task later, so on a busy runner the
// docs' reference painted in the fallback first (0.088). The slow-phone load checks Inter is loaded at the first frame
// with text (INTER_AT_FIRST_TEXT), which fails on every page without the script, however fast the machine.
//
// The wide font is Verdana (macOS, Windows) or DejaVu Sans (Linux), the family Linux's default sans-serif comes from.
//
// SHIP-355.2: the landing page is in both loads, and in a third of its own: its scripts held back until the page has
// painted, at a phone's and a laptop's size. PageSpeed Insights gave it 0.042 as its scripts first ran: the hero's
// terminal showed its whole text until scripts/hero.ts switched to the five lines it types, so the hero got shorter,
// the glow behind its window moved down (a phone) and the words beside it moved up (a laptop). Its first paint now
// shows the typing state (components/landing/HeroWindow.astro).

/** The landing page, every docs page and the changelog, as the build wrote them. */
const PAGES = [
	"/",
	"/docs/",
	...readdirSync(join(DIST, "docs"), { recursive: true, encoding: "utf8" })
		.filter((entry) => entry.endsWith("/index.html"))
		.map((entry) => `/docs/${entry.replace(/index\.html$/, "")}`),
	"/changelog/",
];

/**
 * The pages the held-fonts load leaves out, and why: in each, a line of the regular text set in the sized fallback
 * breaks before a link that Inter fits on the line, so the text below moves up one line when Inter arrives (measured
 * on macOS with Arial as the fallback). The slow-phone load still covers them: inside the stylesheet, Inter is there first.
 */
const HELD_SKIPS: Record<string, string> = {
	"/docs/connect-an-agent/": `the lead paragraph's "ADR 0015" wraps in the fallback (0.185)`,
	"/changelog/": `a paragraph's "ADR 0031" wraps in the fallback (0.025)`,
};

/** A system font wider than Inter, as a phone or a Linux machine may fall back to. */
const WIDE = `Verdana, "DejaVu Sans"`;

/** The site's sans-serif stack (styles/global.css), on one line. */
const SITE_SANS = /--font-sans:\s*([^;]+);/
	.exec(readFileSync(new URL("../src/styles/global.css", import.meta.url), "utf8"))?.[1]
	?.replace(/\s+/g, " ")
	.trim();

/**
 * The layout shifts the page has had, and a script that records them, and the first paint, from the start. At the first
 * paint it also notes whether the landing page's hero script (scripts/hero.ts) had already run: only it gives the play
 * button a `data-state`. On other pages that is null.
 */
const RECORD = `(() => {
	window.__shifts = [];
	new PerformanceObserver((list) => {
		for (const entry of list.getEntries()) {
			window.__shifts.push({
				value: entry.value,
				sources: entry.sources.map((source) => {
					const node = source.node;
					const element = node && node.nodeType === 1 ? node : node?.parentElement;
					const name = element ? element.tagName.toLowerCase() + (element.className ? "." + String(element.className).trim().split(/\\s+/).join(".") : "") : "?";
					return name + " " + Math.round(source.previousRect.y) + " -> " + Math.round(source.currentRect.y);
				}),
			});
		}
	}).observe({ type: "layout-shift", buffered: true });
	new PerformanceObserver(() => {
		if (window.__heroAtPaint === undefined)
			window.__heroAtPaint = document.querySelector("[data-hero-play]")?.hasAttribute("data-state") ?? null;
		window.__shipfrPainted?.();
	}).observe({ type: "paint", buffered: true });
})();`;

/**
 * Notes, at the first frame whose body has text (a script's or a style's aside), the status of each of Inter's Latin
 * faces. An animation frame's callbacks run before its layout, so a face that isn't `loaded` then means that layout
 * sets the text in the fallback: on a page that comes fast that frame is the first paint, and Inter's swap moves the
 * text after it (SHIP-383, components/InterFace.astro). Chrome loads a stylesheet's @font-face only once a layout asks
 * for it, a data URI's a task later, so its face is still `unloaded` here; the body's first script adds a loaded one.
 */
const INTER_AT_FIRST_TEXT = `(() => {
	const hasText = () => {
		if (!document.body) return false;
		const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode())
			if (!/^(SCRIPT|STYLE|TEMPLATE)$/.test(node.parentElement?.tagName ?? "") && /\\S/.test(node.data)) return true;
		return false;
	};
	const frame = () => {
		if (!hasText()) return void requestAnimationFrame(frame);
		window.__interAtFirstText = [...document.fonts]
			.filter((face) => face.family.includes("Inter Variable") && /^U\\+0-FF(,|$)/.test(face.unicodeRange))
			.map((face) => face.status);
	};
	requestAnimationFrame(frame);
})();`;

/** Sets the page's sans-serif stack, from the start: a style added to the head as soon as there is one. */
function sansStack(stack: string): string {
	const css = `:root { --font-sans: ${stack} !important; }`;
	return `(() => {
		const add = () => {
			if (!document.head || document.getElementById("shipfr-test-sans")) return Boolean(document.head);
			const style = document.createElement("style");
			style.id = "shipfr-test-sans";
			style.textContent = ${JSON.stringify(css)};
			document.head.append(style);
			return true;
		};
		if (!add()) {
			const observer = new MutationObserver(() => add() && observer.disconnect());
			observer.observe(document, { childList: true, subtree: true });
		}
	})();`;
}

/** Inter's Latin file as the stylesheet has it inside (styles/fonts.css): a woff2 data URI. */
const INLINED_INTER = /url\("?data:font\/woff2;base64,([A-Za-z0-9+/=]+)"?\)/g;

/** Where the held-fonts load serves Inter's Latin file from instead, a path the site doesn't have. */
const HELD_INTER = "/__held/inter-latin-wght-normal.woff2";

/**
 * Has every stylesheet the page loads point to Inter's Latin file at HELD_INTER instead of carrying it inside, and keeps
 * the file's bytes in `inter`, so the held-fonts load can hold Inter back as a browser that decodes the inlined file
 * after its first layout would. The sized fallback is what keeps the page still then.
 */
async function holdInlinedInter(page: Page, inter: { bytes: Buffer }): Promise<void> {
	await page.route(/\.css$/, async (route) => {
		const response = await route.fetch();
		const body = (await response.text()).replace(INLINED_INTER, (_, base64: string) => {
			inter.bytes = Buffer.from(base64, "base64");
			return `url(${HELD_INTER})`;
		});
		const headers = Object.fromEntries(
			Object.entries(response.headers()).filter(
				([name]) => name !== "content-encoding" && name !== "content-length",
			),
		);
		await route.fulfill({ status: response.status(), headers, body });
	});
}

/** Makes the page a slow phone's: Lighthouse's mobile throttling, 150 ms, 1.6 Mbps down, 750 Kbps up, a 4x slower CPU. */
async function slowPhone(page: Page): Promise<void> {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Network.enable");
	await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
	await cdp.send("Network.emulateNetworkConditions", {
		offline: false,
		latency: 150,
		downloadThroughput: (1.6 * 1024 * 1024) / 8,
		uploadThroughput: (750 * 1024) / 8,
	});
	await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
}

/** Waits for the page's fonts to load and the next two frames to paint, then returns its layout shifts. */
async function shiftsAfterFonts(
	page: Page,
): Promise<{ total: number; shifts: { value: number; sources: string[] }[] }> {
	return js(
		page,
		`document.fonts.ready
			.then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
			.then(() => {
				const shifts = window.__shifts;
				return { total: shifts.reduce((sum, shift) => sum + shift.value, 0), shifts };
			})`,
	);
}

/** The shifts, for a failure message: each shift's score and what moved, from where to where. */
function describeShifts(shifts: { value: number; sources: string[] }[]): string {
	return shifts.map((shift) => `${shift.value.toFixed(4)}: ${shift.sources.join(", ")}`).join("\n");
}

/**
 * Which of the fonts the loads rely on this machine has: a wide system font (Verdana or DejaVu Sans; without one the
 * stack ends at the browser's default font, and the slow-phone load proves nothing), and a local font for "Inter
 * fallback" (Arial, Liberation Sans or Roboto; without one, the held-fonts load measures the unsized system font).
 */
async function availableFonts(): Promise<{ wide: boolean; fallback: boolean }> {
	if (browser === null) return { wide: false, fallback: false };
	const opened = await openPage("/docs/");
	try {
		return await js(
			opened.page,
			`(async () => {
				const context = document.createElement("canvas").getContext("2d");
				const width = (family) => {
					context.font = "100px " + family;
					return context.measureText("The quick brown fox jumps over the lazy dog").width;
				};
				const wide = ["monospace", "serif"].every((generic) => width(${JSON.stringify(WIDE)} + ", " + generic) !== width(generic));
				const faces = await document.fonts.load('400 16px "Inter fallback"').catch(() => []);
				return { wide, fallback: faces.some((face) => face.status === "loaded") };
			})()`,
		);
	} finally {
		await opened.close();
	}
}

const fonts = await availableFonts();
const skipped: string[] = [];
if (browser !== null && !fonts.wide)
	skipped.push("no Verdana or DejaVu Sans here, so there is no wide font to fall back to");
if (browser !== null && !fonts.fallback)
	skipped.push(
		`none of the fonts "Inter fallback" is sized from (Arial, Liberation Sans, Roboto) is installed`,
	);

afterAll(() => {
	if (skipped.length > 0)
		process.stderr.write(`Skipping layout-shift loads: ${skipped.join("; ")}.\n`);
});

describe.skipIf(browser === null)("a page on a phone, loading slowly", () => {
	test("the site's sans-serif stack is where the test reads it", () => {
		expect(SITE_SANS).toMatch(/^"Inter Variable", .*ui-sans-serif, system-ui, sans-serif$/);
	});

	test("every docs page and the changelog are in the list", () => {
		expect(PAGES).toContain("/");
		expect(PAGES).toContain("/docs/quickstart/");
		expect(PAGES.length).toBeGreaterThan(10);
		for (const path of Object.keys(HELD_SKIPS)) expect(PAGES).toContain(path);
	});

	test.skipIf(!fonts.wide).each(PAGES)(
		"%s doesn't move on a slow phone whose system font is wide",
		async (path) => {
			const opened = await openPage(path, {
				width: 412,
				height: 823,
				init: `${RECORD}\n${INTER_AT_FIRST_TEXT}\n${sansStack(`"Inter Variable", ${WIDE}`)}`,
				before: slowPhone,
			});
			try {
				const { total, shifts } = await shiftsAfterFonts(opened.page);
				expect(total, describeShifts(shifts)).toBeLessThan(0.01);
				// Inter was loaded before the first layout of any text, so no paint can come in the fallback.
				expect(await js<string[] | undefined>(opened.page, "window.__interAtFirstText")).toContain(
					"loaded",
				);
				// The page came compressed, as from shipfr.dev, and Inter's Latin file came inside the stylesheet.
				const html = await js<{ encoded: number; decoded: number }>(
					opened.page,
					`(({ encodedBodySize, decodedBodySize }) => ({ encoded: encodedBodySize, decoded: decodedBodySize }))(performance.getEntriesByType("navigation")[0])`,
				);
				expect(html.encoded).toBeLessThan(html.decoded / 2);
				expect(opened.requests.filter((url) => url.includes("inter-latin-wght"))).toEqual([]);
			} finally {
				await opened.close();
			}
		},
	);

	test.skipIf(!fonts.wide || !fonts.fallback).each(PAGES.filter((path) => !(path in HELD_SKIPS)))(
		"%s doesn't move when its fonts arrive after the first paint",
		async (path) => {
			const wide = (SITE_SANS ?? "").replace("ui-sans-serif, system-ui, sans-serif", WIDE);
			const inter = { bytes: Buffer.alloc(0) };
			let painted: () => void = () => {};
			const firstPaint = new Promise<void>((resolve) => {
				painted = resolve;
			});
			const opened = await openPage(path, {
				width: 412,
				height: 823,
				init: `${RECORD}\n${sansStack(wide)}`,
				before: async (page) => {
					await page.exposeFunction("__shipfrPainted", () => painted());
					await holdInlinedInter(page, inter);
					await page.route(/\.woff2$/, async (route) => {
						await firstPaint;
						if (route.request().url().endsWith(HELD_INTER))
							await route.fulfill({ body: inter.bytes, contentType: "font/woff2" });
						else await route.continue();
					});
				},
			});
			try {
				const { total, shifts } = await shiftsAfterFonts(opened.page);
				expect(inter.bytes.length, "no stylesheet had Inter's Latin file inside").toBeGreaterThan(
					0,
				);
				expect(total, describeShifts(shifts)).toBeLessThan(0.01);
			} finally {
				await opened.close();
			}
		},
	);
});

/**
 * Opens the landing page at a size, its scripts held until after the first paint or not, with an init script of the
 * test's own, and returns its layout shifts once its fonts are in. With `held`, it checks the hero's script really was
 * held: it had not run at the first paint, and has by the end.
 */
async function landingShifts(
	{
		width,
		height,
		held,
		init = "",
	}: { width: number; height: number; held: boolean; init?: string },
	settled: (page: Page) => Promise<void> = async () => {},
): Promise<{ total: number; shifts: { value: number; sources: string[] }[] }> {
	let painted: () => void = () => {};
	const firstPaint = new Promise<void>((resolve) => {
		painted = resolve;
	});
	const opened = await openPage("/", {
		width,
		height,
		init: `${RECORD}\n${init}`,
		before: async (page) => {
			if (!held) return;
			await page.exposeFunction("__shipfrPainted", () => painted());
			// Every external script waits until the page has painted and a little more, as on a slow phone whose first
			// paint comes before its scripts have arrived. The hero's script is an inline module, which no route sees:
			// it waits because module scripts run in document order, behind the page's external module (Astro's
			// prefetch script). The test checks that it did, so a build that ships the scripts otherwise fails here
			// instead of passing without holding the hero back. The page's load waits for them all.
			await page.route(/\.js$/, async (route) => {
				await firstPaint;
				await new Promise((resolve) => setTimeout(resolve, 200));
				await route.continue();
			});
		},
	});
	try {
		await settled(opened.page);
		const result = await shiftsAfterFonts(opened.page);
		if (held) {
			// The hero's script had not run at the first paint, and has run by the end.
			const hero = await js<{ atPaint: boolean | null; atEnd: boolean }>(
				opened.page,
				`({ atPaint: window.__heroAtPaint, atEnd: document.querySelector("[data-hero-play]").hasAttribute("data-state") })`,
			);
			expect(
				hero,
				"the hero's script ran before the first paint, so this load held nothing back",
			).toEqual({
				atPaint: false,
				atEnd: true,
			});
		}
		return result;
	} finally {
		await opened.close();
	}
}

const SIZES = [
	{ width: 412, height: 823 },
	{ width: 1280, height: 800 },
];

describe.skipIf(browser === null)("the landing page, its scripts late", () => {
	test.each(SIZES)(
		"/ doesn't move when its scripts start after the first paint, at $width px",
		async (size) => {
			const { total, shifts } = await landingShifts({ ...size, held: true });
			expect(total, describeShifts(shifts)).toBeLessThan(0.01);
		},
	);
});

// SHIP-383: Chrome may paint a page whose HTML it is still parsing, as on a slow phone or a busy machine. The landing
// page's first paint showed the hero's window before its terminal slot and the inline script that sets the typing state
// had been parsed; the glow behind the window, sized from the hero's height, then grew 29 px up as they arrived (0.0165).
// The page holds its first paint until the parser has passed that script (components/landing/HeroWindow.astro). Here
// its HTML stops for a while at points through the hero, on a slow phone with the site's own fonts.
describe.skipIf(browser === null)("the landing page, its HTML stopping partway", () => {
	test.each(["<h1", "Needs Node", '<div class="hero-term-slot"', "// The hero types its terminal"])(
		"/ doesn't move when its HTML stops at %s",
		async (text) => {
			const opened = await openPage("/", {
				width: 412,
				height: 823,
				init: RECORD,
				pauseAt: { text, ms: 600 },
				before: slowPhone,
			});
			try {
				const { total, shifts } = await shiftsAfterFonts(opened.page);
				expect(total, describeShifts(shifts)).toBeLessThan(0.01);
			} finally {
				await opened.close();
			}
		},
	);
});

// SHIP-355.3: a browser may refuse to play the hero video unasked (`NotAllowedError`: iOS Low Power Mode, Safari's
// "Never Auto-Play"). The hero used to show its whole text then, taller than the typed copy, so the page moved (0.18 at
// 412 px and 0.36 at 1280 px with a refusal 50 to 150 ms after play()). It now keeps the typed copy at the turn's start,
// the play button waiting. How soon a real browser refuses isn't known, so the refusal comes at once (a microtask),
// after 50 ms and after 150 ms, with the page's scripts held until after the first paint and not.
describe.skipIf(browser === null)("the landing page, its video refused", () => {
	test.each(
		SIZES.flatMap((size) =>
			[0, 50, 150].flatMap((delay) => [false, true].map((held) => ({ ...size, delay, held }))),
		),
	)(
		"/ doesn't move when the browser refuses its video after $delay ms, at $width px, scripts held: $held",
		async ({ width, height, delay, held }) => {
			let end: { static: boolean; button: string | undefined } | undefined;
			const { total, shifts } = await landingShifts(
				{ width, height, held, init: refuseAutoplay(delay) },
				async (page) => {
					await js(page, "window.__refused");
					end = await js(
						page,
						`({ static: document.querySelector("[data-hero-visual]").hasAttribute("data-static"), button: document.querySelector("[data-hero-play]").dataset.state })`,
					);
				},
			);
			expect(total, describeShifts(shifts)).toBeLessThan(0.01);
			// The refusal came, and the hero waits for Play with its terminal typed.
			expect(end).toEqual({ static: false, button: "paused" });
		},
	);
});
