import { readFileSync } from "node:fs";
import type { Page } from "playwright-core";
import { describe, expect, test } from "vitest";
import { browser, js, openPage } from "./harness.ts";

// SHIP-355.1: on a phone, the page doesn't move once it has painted, while it loads slowly. PageSpeed Insights gave the
// Quickstart a Cumulative Layout Shift of 0.247: its Chrome on Linux painted the text in a system font much wider than
// Inter (DejaVu Sans), Inter arrived after the first paint because the browser found it only in the stylesheet, and the
// swap rewrapped the text and pulled the content panel up. Two loads, each summing every layout shift from the
// navigation until the fonts are in and painted, at 412 x 823 (Lighthouse's phone):
//
// - a slow phone (Lighthouse's slow 4G and a 4x slower CPU) whose only sans-serif is wide, with none of the fonts the
//   site's fallback is sized from: the preloaded fonts must be there by the first paint (components/FontPreloads.astro);
// - fonts held back until the page has painted, on the site's own font stack with a wide system font at its end: the
//   fallback sized to Inter (styles/fonts.css) must keep the swap from moving the page.
//
// The wide font is Verdana (macOS, Windows) or DejaVu Sans (Linux), the family Linux's default sans-serif comes from.

const PAGES = ["/docs/quickstart/", "/docs/", "/"];

/** A system font wider than Inter, as a phone or a Linux machine may fall back to. */
const WIDE = `Verdana, "DejaVu Sans"`;

/** The site's sans-serif stack (styles/global.css), on one line. */
const SITE_SANS = /--font-sans:\s*([^;]+);/
	.exec(readFileSync(new URL("../src/styles/global.css", import.meta.url), "utf8"))?.[1]
	?.replace(/\s+/g, " ")
	.trim();

/** The layout shifts the page has had, and a script that records them, and the first paint, from the start. */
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
	new PerformanceObserver(() => window.__shipfrPainted?.()).observe({ type: "paint", buffered: true });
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

describe.skipIf(browser === null)("a page on a phone, loading slowly", () => {
	test("the site's sans-serif stack is where the test reads it", () => {
		expect(SITE_SANS).toMatch(/^"Inter Variable", .*ui-sans-serif, system-ui, sans-serif$/);
	});

	test.each(PAGES)("%s doesn't move on a slow phone whose system font is wide", async (path) => {
		const opened = await openPage(path, {
			width: 412,
			height: 823,
			init: `${RECORD}\n${sansStack(`"Inter Variable", ${WIDE}`)}`,
			before: async (page) => {
				const cdp = await page.context().newCDPSession(page);
				await cdp.send("Network.enable");
				await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
				// Lighthouse's mobile throttling: 150 ms, 1.6 Mbps down, 750 Kbps up, and a 4x slower CPU.
				await cdp.send("Network.emulateNetworkConditions", {
					offline: false,
					latency: 150,
					downloadThroughput: (1.6 * 1024 * 1024) / 8,
					uploadThroughput: (750 * 1024) / 8,
				});
				await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
			},
		});
		try {
			const { total, shifts } = await shiftsAfterFonts(opened.page);
			expect(total, describeShifts(shifts)).toBeLessThan(0.01);
		} finally {
			await opened.close();
		}
	});

	test.each(PAGES)("%s doesn't move when its fonts arrive after the first paint", async (path) => {
		const wide = (SITE_SANS ?? "").replace("ui-sans-serif, system-ui, sans-serif", WIDE);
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
				await page.route(/\.woff2$/, async (route) => {
					await firstPaint;
					await route.continue();
				});
			},
		});
		try {
			const { total, shifts } = await shiftsAfterFonts(opened.page);
			expect(total, describeShifts(shifts)).toBeLessThan(0.01);
		} finally {
			await opened.close();
		}
	});
});
