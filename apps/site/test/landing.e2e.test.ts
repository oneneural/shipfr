import type { Page } from "playwright-core";
import { describe, expect, test } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { CHAPTERS, HERO } from "../src/data/hero.ts";
import { SITE } from "../src/data/site.ts";
import { FIRST_FRAME_MS } from "../src/lib/first-frame.ts";
import { browser, js, openPage } from "./harness.ts";

// The landing page, in Chrome against the built site (harness.ts): the approved copy in its order and within its rules,
// the install command's copy button, the hero video and its timeline (following the video, under reduced motion, when
// the video fails and when it never loads), the phone's menu and theme button, no sideways scroll at 320 px, axe in both
// themes, no request to another origin, and the page's meta.

const VIDEO = "**/video/*.mp4";

/** Keeps every request for the hero video waiting, so the page sees a video that is still loading. */
const loading = async (page: Page): Promise<void> => {
	await page.route(VIDEO, () => {});
};

/** Answers every request for the hero video with a 404, as a missing or unreachable cut would. */
const missing = async (page: Page): Promise<void> => {
	await page.route(VIDEO, (route) => route.fulfill({ status: 404, body: "" }));
};

/** The text of the first match as a person sees it (its innerText), with runs of white space made one space. */
function textOf(page: Page, selector: string): Promise<string> {
	return js(
		page,
		`document.querySelector(${JSON.stringify(selector)}).innerText.replace(/\\s+/g, " ")`,
	);
}

/** Fails unless every part appears in `text`, each after the one before it. */
function expectInOrder(text: string, parts: readonly string[]): void {
	let from = 0;
	for (const part of parts) {
		const at = text.indexOf(part, from);
		expect(at, `"${part}" after position ${from}`).toBeGreaterThanOrEqual(0);
		from = at + part.length;
	}
}

interface Timeline {
	readonly static: boolean;
	readonly current: number[];
	readonly bars: number[];
	readonly labels: { text: string; visible: boolean }[];
}

/** The timeline's state: static or following, the current chapters, each bar's fill (0 to 1) and each label. */
function timelineOf(page: Page): Promise<Timeline> {
	return js(
		page,
		`(() => {
			const timeline = document.querySelector("[data-timeline]");
			const chapters = [...timeline.querySelectorAll("[data-chapter]")];
			return {
				static: timeline.hasAttribute("data-static"),
				current: chapters.flatMap((chapter, index) => (chapter.getAttribute("aria-current") === "step" ? [index] : [])),
				bars: chapters.map((chapter) => {
					const bar = chapter.querySelector("[data-bar]").getBoundingClientRect();
					return bar.width / chapter.getBoundingClientRect().width;
				}),
				labels: chapters.map((chapter) => {
					const label = chapter.querySelector("[data-label]");
					const box = label.getBoundingClientRect();
					return { text: label.textContent.trim(), visible: box.width > 0 && box.height > 0 && getComputedStyle(label).visibility === "visible" };
				}),
			};
		})()`,
	);
}

/** The poster under the video: the image it shows and whether it loaded and shows. */
function posterOf(page: Page): Promise<{ src: string; loaded: boolean; visible: boolean }> {
	return js(
		page,
		`(() => {
			const img = document.querySelector("[data-hero-poster] img");
			const box = img.getBoundingClientRect();
			return { src: img.currentSrc, loaded: img.complete && img.naturalWidth > 0, visible: box.width > 0 && box.height > 0 && getComputedStyle(img).visibility === "visible" };
		})()`,
	);
}

/** Waits for the phone menu's island to hydrate (Astro drops its `ssr` attribute then). */
async function hydrated(page: Page): Promise<void> {
	await page.waitForSelector("astro-island:not([ssr])", { state: "attached" });
}

describe.skipIf(browser === null)("the landing page", () => {
	test("shows the approved copy in order", async () => {
		const { page, close } = await openPage("/");
		try {
			expect(await textOf(page, "h1")).toBe(SITE.headline);
			const main = await textOf(page, "main");
			expectInOrder(main, [
				"~/projects/atlas $ shipfr",
				SITE.headline,
				SITE.line,
				SITE.kicker,
				`$ ${SITE.install}`,
				"Read the docs",
				SITE.nodeNote,
				...CHAPTERS.flatMap(({ label }) => [label]),
				"It's just a file.",
				"Every issue is a Markdown file with a little front matter, in your project's folder on your disk. Read it, grep it, diff it, commit it. ShipFR adds the queue, the claims and the review on top.",
				"~/ShipFR/atlas/.shipfr/issues/",
				"git diff",
				"any editor",
				".shipfr/issues/ATL-4-fix-timezone-drift-on-overnight-stops.md",
				'id: "ATL-4"',
				'title: "Fix timezone drift on overnight stops"',
				"status: in_progress",
				"priority: urgent",
				"## Acceptance criteria",
				"- [x] AC-1 An overnight stop keeps the timezone of the place you sleep",
				"- [ ] AC-2 Exported trips keep every stop's time unchanged",
				"- [ ] AC-3 A test covers a stop across the date line",
				"01",
				"How it works",
				"One queue for you and your agents. You decide what's next; they claim it, do it and hand it back.",
				"You plan",
				"Write issues in the web app, the CLI or your editor, each with acceptance criteria you can check.",
				'shipfr issue create --title "Fix timezone drift"',
				"An agent claims it",
				"Agents take the next ready issue over MCP. A claim is a lease, so two agents never hold the same issue.",
				"shipfr issue next --claim",
				"You review",
				"Work comes back with its criteria checked and a handoff that says what was done and what's left.",
				"shipfr issue move ATL-4 --to done",
				"Project management grew up for teams of fifty. You are one person with three agents and a deadline.",
				"ShipFR skips the ceremony: issues in Markdown, agents that claim work, and you reviewing what comes back.",
				"02",
				"Three ways in, one queue",
				"The CLI, your agents and the web app read and write the same files, so nothing drifts.",
				"The CLI",
				"Every action from your terminal, with JSON output for scripts.",
				"shipfr issue list",
				"Your coding agents",
				"An MCP server your agents connect to in one command.",
				"shipfr mcp setup claude-code --write",
				"The web app",
				"Lists, boards, docs and review, fast and keyboard-first.",
				"shipfr open",
				"offline",
				"Your machine",
				"Once installed, ShipFR works on your machine without an internet connection.",
				"files",
				"Plain Markdown",
				"Issues, docs and decisions are files on your disk. Keep them in Git and every change is a diff.",
				"no account",
				"Nothing to sign up for",
				"Install it and start. You don't need a ShipFR account.",
				"open source",
				"Yours to keep",
				"ShipFR is free to use locally and open source under AGPL-3.0-or-later.",
				"Ship. For real.",
				`$ ${SITE.install}`,
				"Get started",
			]);
			expect(await textOf(page, "[data-sign-off] h2")).toBe("Ship. For real.");
			expect(
				await page.locator("[data-sign-off] a", { hasText: "Get started" }).getAttribute("href"),
			).toBe("/docs/quickstart/");
		} finally {
			await close();
		}
	});

	test("keeps to the copy rules", async () => {
		const { page, close } = await openPage("/");
		try {
			const text = await textOf(page, "body");
			expect(text.match(/project management/gi)).toHaveLength(1);
			expect(await textOf(page, "[data-brand-statement]")).toMatch(/project management/i);
			expect(text).not.toMatch(/\b(Linear|Jira|Asana|Trello|ClickUp|Backlog\.md)\b/);
			expect(text).not.toMatch(/curl/i);
			expect(text).not.toContain(String.fromCodePoint(0x2014)); // no em dash
		} finally {
			await close();
		}
	});

	test("copies the install command", async () => {
		const { page, url, close } = await openPage("/");
		try {
			await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: url });
			const box = page.locator("[data-hero] [data-copy-box]");
			const status = box.locator("[data-copy-status]");
			expect(await status.getAttribute("role")).toBe("status");
			// The live region is in the accessibility tree before it speaks, or a screen reader may never announce it.
			expect(await box.getByRole("status").count()).toBe(1);
			await js(
				page,
				`(() => {
					const status = document.querySelector("[data-hero] [data-copy-status]");
					window.said = [];
					new MutationObserver(() => window.said.push(status.textContent)).observe(status, { childList: true, characterData: true, subtree: true });
				})()`,
			);
			const button = box.getByRole("button", { name: "Copy the install command" });
			await button.click();
			expect(await js(page, "navigator.clipboard.readText()")).toBe(SITE.install);
			await expect.poll(async () => (await status.textContent())?.trim()).toBe("Copied");
			// A second click clears the region first, so it is announced again.
			await button.click();
			await expect.poll(() => js<string[]>(page, "window.said")).toEqual(["Copied", "", "Copied"]);
			await expect
				.poll(async () => (await status.textContent())?.trim(), { timeout: 3000 })
				.toBe("");
		} finally {
			await close();
		}
	});

	test("says when the clipboard is refused", async () => {
		const { page, close } = await openPage("/", {
			init: `Object.defineProperty(Navigator.prototype, "clipboard", {
				get: () => ({ writeText: () => Promise.reject(new DOMException("Refused.", "NotAllowedError")) }),
			});`,
		});
		try {
			const box = page.locator("[data-hero] [data-copy-box]");
			await box.getByRole("button", { name: "Copy the install command" }).click();
			await expect
				.poll(async () => (await box.locator("[data-copy-status]").textContent())?.trim())
				.toBe("Selected. Copy it with your keyboard.");
			expect(await js(page, "getSelection().toString()")).toBe(SITE.install);
		} finally {
			await close();
		}
	});

	test('shows "Copied" without covering the command or anything else', async () => {
		for (const width of [1280, 1024, 768, 390, 320]) {
			const { page, url, close } = await openPage("/", { width });
			try {
				await page
					.context()
					.grantPermissions(["clipboard-read", "clipboard-write"], { origin: url });
				for (const section of ["[data-hero]", "[data-sign-off]"]) {
					const box = page.locator(`${section} [data-copy-box]`);
					await box.scrollIntoViewIfNeeded();
					await box.getByRole("button", { name: "Copy the install command" }).click();
					await expect
						.poll(async () => (await box.locator("[data-copy-bubble]").textContent())?.trim())
						.toBe("Copied");
					// The bubble's box against every line of text and every link button in the section: the command's
					// words, the headline, the kicker, the Node note, "Read the docs", "Get started".
					const covered = await js<string[]>(
						page,
						`(() => {
							const section = document.querySelector(${JSON.stringify(section)});
							const bubble = section.querySelector("[data-copy-bubble]");
							const b = bubble.getBoundingClientRect();
							const overlaps = (r) => r.width > 0 && r.height > 0 && r.left < b.right && b.left < r.right && r.top < b.bottom && b.top < r.bottom;
							const rects = (element) => {
								if (element.tagName === "A") return [element.getBoundingClientRect()];
								const range = document.createRange();
								range.selectNodeContents(element);
								return [...range.getClientRects()];
							};
							return [...section.querySelectorAll("h1, h2, p, a, code")]
								.filter((element) => !element.contains(bubble) && rects(element).some(overlaps))
								.map((element) => element.textContent.trim().replace(/\\s+/g, " ").slice(0, 40));
						})()`,
					);
					expect(covered, `${section} at ${width} px`).toEqual([]);
				}
			} finally {
				await close();
			}
		}
	});

	test("follows the video", async () => {
		const { page, pageErrors, close } = await openPage("/");
		try {
			// The real cut plays; then it is held at 9 s. The time is stubbed rather than sought: the test server, like
			// Cloudflare's, ignores ranges, so a seek may not take before the whole file is in.
			await expect
				.poll(() => js<number>(page, `document.querySelector("video").readyState`))
				.toBeGreaterThanOrEqual(2);
			expect((await timelineOf(page)).static).toBe(false);
			await js(
				page,
				`(() => {
					const video = document.querySelector("video");
					video.pause();
					Object.defineProperty(video, "currentTime", { get: () => 9, set: () => {}, configurable: true });
					video.dispatchEvent(new Event("timeupdate"));
				})()`,
			);
			const timeline = await timelineOf(page);
			expect(timeline.current).toEqual([1]);
			expect(timeline.bars[0]).toBeCloseTo(1, 2);
			expect(timeline.bars[1]).toBeCloseTo(0.25, 1);
			expect(timeline.bars[2]).toBe(0);
			expect(pageErrors).toEqual([]);
		} finally {
			await close();
		}
	});

	test("stops following when the video fails after it starts", async () => {
		const { page, pageErrors, close } = await openPage("/", {
			before: loading,
			waitUntil: "domcontentloaded",
		});
		try {
			await expect.poll(async () => (await timelineOf(page)).static).toBe(false);
			await js(
				page,
				`(() => { const video = document.querySelector("video"); video.dispatchEvent(new Event("playing")); video.dispatchEvent(new Event("error")); })()`,
			);
			expect((await timelineOf(page)).static).toBe(true);
			expect(await page.getByRole("button", { name: /the video/ }).count()).toBe(0);
			expect(pageErrors).toEqual([]);
		} finally {
			await close();
		}
	});

	test("falls back when the video never loads", async () => {
		for (const width of [1280, 390]) {
			const { page, pageErrors, close } = await openPage("/", {
				width,
				// The cut never answers and never fails, as a browser may do with a server that ignores its range request.
				// The page's clock is Playwright's, so the test moves it on rather than waiting.
				before: async (page) => {
					await page.clock.install();
					await loading(page);
				},
				waitUntil: "domcontentloaded",
			});
			try {
				// Started and waiting for its first frame, the timeline follows, with a Pause button.
				await expect.poll(async () => (await timelineOf(page)).static).toBe(false);
				expect(await page.getByRole("button", { name: "Pause the video" }).count()).toBe(1);
				await page.clock.runFor(FIRST_FRAME_MS);
				// No frame in time: the fallback, as when the cut fails outright.
				const timeline = await timelineOf(page);
				expect(timeline.static, `${width} px`).toBe(true);
				expect(timeline.labels).toEqual(
					CHAPTERS.map(({ label }) => ({ text: label, visible: true })),
				);
				expect(await page.getByRole("button", { name: /the video/ }).count()).toBe(0);
				expect(await js(page, `document.querySelector("video").hasAttribute("data-failed")`)).toBe(
					true,
				);
				const poster = await posterOf(page);
				expect(poster.loaded && poster.visible, `${width} px`).toBe(true);
				expect(pageErrors).toEqual([]);
			} finally {
				await close();
			}
		}
	});

	test("stays still without JavaScript", async () => {
		const { page, requests, close } = await openPage("/", {
			width: 390,
			height: 844,
			javaScript: false,
		});
		try {
			// Nothing plays, so nothing downloads: no first frame covers the poster.
			await page.waitForLoadState("networkidle");
			expect(requests.filter((request) => request.endsWith(".mp4"))).toEqual([]);
			expect((await posterOf(page)).visible).toBe(true);
			// Without scripting, Chrome gives every video its own controls; the video must not cover the poster with them.
			const onTop = await js<string>(
				page,
				`(() => {
					const img = document.querySelector("[data-hero-poster] img");
					img.scrollIntoView({ block: "center" });
					const box = img.getBoundingClientRect();
					const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
					return top === img ? "poster" : top.tagName.toLowerCase();
				})()`,
			);
			expect(onTop).toBe("poster");
			const video = await js<{ autoplay: boolean; paused: boolean }>(
				page,
				`(() => { const video = document.querySelector("video"); return { autoplay: video.hasAttribute("autoplay"), paused: video.paused }; })()`,
			);
			expect(video).toEqual({ autoplay: false, paused: true });
			// The phone's nav still leads everywhere: the menu needs JavaScript, so its links show as a row instead.
			const links = await page.locator("header a:visible").allInnerTexts();
			expect(links.map((link) => link.trim()).filter((link) => link !== "")).toEqual([
				"Docs",
				"Changelog",
				"GitHub",
				"Install",
			]);
			expect(await page.locator("header button:visible").count()).toBe(0);
		} finally {
			await close();
		}
	});

	test("picks the cut for the screen", async () => {
		for (const [width, cut] of [
			[1280, HERO.wide],
			[390, HERO.portrait],
		] as const) {
			const { page, close } = await openPage("/", { width });
			try {
				const video = await js<{
					sources: { src: string; media: string | null }[];
					label: string | null;
				}>(
					page,
					`(() => {
						const video = document.querySelector("video");
						return {
							sources: [...video.querySelectorAll("source")].map((source) => ({ src: source.getAttribute("src"), media: source.getAttribute("media") })),
							label: video.getAttribute("aria-label"),
						};
					})()`,
				);
				expect(video.sources).toEqual([
					{ src: HERO.wide.src, media: "(min-width: 768px)" },
					{ src: HERO.portrait.src, media: null },
				]);
				expect(video.label).toBe(HERO.label);
				const poster = await posterOf(page);
				expect(new URL(poster.src).pathname, `${width} px`).toBe(cut.poster);
				expect(poster.loaded).toBe(true);
			} finally {
				await close();
			}
		}
	});

	test("plays the right cut", async () => {
		for (const [width, cut, size] of [
			[1280, HERO.wide, "1920x1080"],
			[390, HERO.portrait, "1080x1350"],
		] as const) {
			const { page, pageErrors, close } = await openPage("/", { width });
			try {
				// HAVE_CURRENT_DATA (2): the cut's first frame is decoded, so the browser can draw it over the poster.
				await expect
					.poll(() => js<number>(page, `document.querySelector("video").readyState`), {
						timeout: 5000,
					})
					.toBeGreaterThanOrEqual(2);
				const video = await js<{
					src: string;
					size: string;
					muted: boolean;
					loop: boolean;
					paused: boolean;
					time: number;
				}>(
					page,
					`(() => {
						const video = document.querySelector("video");
						return { src: video.currentSrc, size: video.videoWidth + "x" + video.videoHeight, muted: video.muted, loop: video.loop, paused: video.paused, time: video.currentTime };
					})()`,
				);
				expect(video.src.endsWith(cut.src), `${video.src} at ${width} px`).toBe(true);
				// The picture, not only the name: a file holding the other cut has the other size.
				expect(video.size, `${width} px`).toBe(size);
				expect({ muted: video.muted, loop: video.loop, paused: video.paused }).toEqual({
					muted: true,
					loop: true,
					paused: false,
				});
				// It plays: its time moves on.
				await expect
					.poll(() => js<number>(page, `document.querySelector("video").currentTime`))
					.toBeGreaterThan(video.time);
				expect(pageErrors).toEqual([]);
			} finally {
				await close();
			}
		}
	});

	test("respects reduced motion", async () => {
		const { page, pageErrors, close } = await openPage("/", {
			reducedMotion: true,
			before: loading,
			waitUntil: "domcontentloaded",
		});
		try {
			await page.waitForTimeout(1000);
			expect(await js(page, `document.querySelector("video").paused`)).toBe(true);
			expect(await page.getByRole("button", { name: "Play the video" }).isVisible()).toBe(true);
			const timeline = await timelineOf(page);
			expect(timeline.static).toBe(true);
			expect(timeline.labels).toEqual(
				CHAPTERS.map(({ label }) => ({ text: label, visible: true })),
			);
			expect(pageErrors).toEqual([]);
		} finally {
			await close();
		}
	});

	test("keeps the poster when the video fails", async () => {
		for (const width of [1280, 390]) {
			const { page, pageErrors, close } = await openPage("/", { width, before: missing });
			try {
				await expect.poll(async () => (await timelineOf(page)).static).toBe(true);
				const poster = await posterOf(page);
				expect(poster.loaded && poster.visible, `${width} px`).toBe(true);
				const timeline = await timelineOf(page);
				expect(timeline.labels).toEqual(
					CHAPTERS.map(({ label }) => ({ text: label, visible: true })),
				);
				expect(await page.getByRole("button", { name: "Play the video" }).count()).toBe(0);
				expect(pageErrors).toEqual([]);
			} finally {
				await close();
			}
		}
	});

	test("rings the focused play button so it shows on the video band", async () => {
		for (const colorScheme of ["light", "dark"] as const) {
			const { page, close } = await openPage("/", {
				colorScheme,
				reducedMotion: true,
				before: loading,
				waitUntil: "domcontentloaded",
			});
			try {
				const play = page.getByRole("button", { name: "Play the video" });
				await play.waitFor();
				await play.focus();
				// The ring's contrast with the band (near black in both themes, as is what plays on it), as WCAG 1.4.11
				// counts it: at least 3:1.
				const ring = await js<{ visible: boolean; style: string; contrast: number }>(
					page,
					`(() => {
						const button = document.querySelector("[data-hero-play]");
						const rgb = (color) => {
							const context = document.createElement("canvas").getContext("2d");
							context.fillStyle = color;
							context.fillRect(0, 0, 1, 1);
							return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
						};
						const luminance = (color) => {
							const [r, g, b] = rgb(color).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
							return 0.2126 * r + 0.7152 * g + 0.0722 * b;
						};
						const style = getComputedStyle(button);
						const [light, dark] = [luminance(style.outlineColor), luminance(getComputedStyle(document.documentElement).getPropertyValue("--video-band"))].sort((a, b) => b - a);
						return { visible: button.matches(":focus-visible"), style: style.outlineStyle, contrast: (light + 0.05) / (dark + 0.05) };
					})()`,
				);
				expect(ring.visible && ring.style, colorScheme).toBe("solid");
				expect(ring.contrast, colorScheme).toBeGreaterThanOrEqual(3);
			} finally {
				await close();
			}
		}
	});

	test("keeps the visitor's place when Play can't load the video", async () => {
		const { page, pageErrors, close } = await openPage("/", {
			reducedMotion: true,
			before: missing,
		});
		try {
			const play = page.getByRole("button", { name: "Play the video" });
			await play.focus();
			await page.keyboard.press("Enter");
			// No cut loads, so the button goes (pressed, it first turns into Pause while the video tries to load); focus
			// moves to the timeline under it, not to the page's start.
			await expect
				.poll(() => js<boolean>(page, `document.querySelector("[data-hero-play]").hidden`))
				.toBe(true);
			expect(
				await js(
					page,
					`document.activeElement.hasAttribute("data-timeline") ? "timeline" : document.activeElement.outerHTML.slice(0, 80)`,
				),
			).toBe("timeline");
			expect((await timelineOf(page)).static).toBe(true);
			expect(pageErrors).toEqual([]);
		} finally {
			await close();
		}
	});

	test("puts every subheading under its section's heading", async () => {
		const { page, close } = await openPage("/");
		try {
			// An h3 belongs to the h2 before it; that h2 must be in the h3's own section, so the outline doesn't put one
			// section's titles under another's heading.
			const strays = await js<string[]>(
				page,
				`(() => {
					let h2 = null;
					const strays = [];
					for (const heading of document.querySelectorAll("main h2, main h3")) {
						if (heading.tagName === "H2") h2 = heading;
						else if (h2 === null || h2.closest("section") !== heading.closest("section")) strays.push(heading.textContent.trim());
					}
					return strays;
				})()`,
			);
			expect(strays).toEqual([]);
		} finally {
			await close();
		}
	});

	test("gives How it works equal columns", async () => {
		for (const width of [1024, 1280, 1440]) {
			const { page, close } = await openPage("/", { width });
			try {
				const widths = await js<number[]>(
					page,
					`[...[...document.querySelectorAll("main section")].find((section) => section.querySelector("h2")?.textContent.includes("How it works")).querySelectorAll("ol > li")].map((step) => step.getBoundingClientRect().width)`,
				);
				expect(widths, `${width} px`).toHaveLength(3);
				expect(
					Math.max(...widths) - Math.min(...widths),
					`${width} px: ${widths.join(", ")}`,
				).toBeLessThanOrEqual(1);
			} finally {
				await close();
			}
		}
	});

	test("works on a phone", async () => {
		const { page, pageErrors, close } = await openPage("/", { width: 390, height: 844 });
		try {
			await hydrated(page);
			const menu = page.getByRole("button", { name: "Menu" });
			await menu.click();
			const dialog = page.getByRole("dialog");
			await dialog.waitFor({ state: "visible" });
			const links = await dialog.getByRole("link").allInnerTexts();
			expect(links.map((link) => link.trim())).toEqual(["Docs", "Changelog", "GitHub", "Install"]);
			await page.keyboard.press("Escape");
			await dialog.waitFor({ state: "hidden" });
			expect(await js(page, `document.activeElement.getAttribute("aria-label")`)).toBe("Menu");

			const cycle = page.locator("[data-theme-cycle]");
			const choices: string[] = [];
			for (let click = 0; click < 3; click += 1) {
				await cycle.click();
				choices.push(await js(page, "document.documentElement.dataset.themeChoice"));
			}
			expect(choices).toEqual(["light", "dark", "system"]);
			expect(await cycle.getAttribute("aria-label")).toBe("Theme: System");

			const rows = await js<number[]>(
				page,
				`[...document.querySelectorAll("[data-chapter]")].map((chapter) => Math.round(chapter.getBoundingClientRect().top))`,
			);
			expect(new Set(rows).size).toBe(2);
			expect(rows[0]).toBe(rows[1]);
			expect(rows[2]).toBe(rows[3]);

			// Tap targets: 34 px for an icon button, both ways (the copy buttons are what a finger hits, not their box),
			// and 40 px tall for the main buttons.
			for (const [selector, least, square] of [
				["[data-theme-cycle]", 34, true],
				["header button[aria-label='Menu']", 34, true],
				["[data-hero] [data-copy]", 34, true],
				["[data-sign-off] [data-copy]", 34, true],
				["[data-hero] [data-copy-box]", 40, false],
				["[data-hero] a[href='/docs/']", 40, false],
				["[data-sign-off] [data-copy-box]", 40, false],
				["[data-sign-off] a[href='/docs/quickstart/']", 40, false],
			] as const) {
				const box = await page.locator(selector).boundingBox();
				expect(box?.height, selector).toBeGreaterThanOrEqual(least);
				if (square) expect(box?.width, selector).toBeGreaterThanOrEqual(least);
			}
			expect(pageErrors).toEqual([]);
		} finally {
			await close();
		}
	});

	test("no sideways scroll at 320 px", async () => {
		for (const colorScheme of ["light", "dark"] as const) {
			const { page, close } = await openPage("/", { width: 320, height: 640, colorScheme });
			try {
				expect(await js(page, "document.documentElement.scrollWidth")).toBeLessThanOrEqual(320);
			} finally {
				await close();
			}
		}
	});

	test("passes axe in both themes", async () => {
		for (const width of [1280, 390]) {
			for (const colorScheme of ["light", "dark"] as const) {
				const { page, close } = await openPage("/", { width, colorScheme });
				try {
					if (width === 390) await hydrated(page);
					expect(await axeViolations(page), `${width} px ${colorScheme}`).toEqual([]);
				} finally {
					await close();
				}
			}
		}
	});

	test("makes no third-party request", async () => {
		for (const width of [1280, 390]) {
			const { page, url, requests, close } = await openPage("/", { width });
			try {
				await page.waitForLoadState("networkidle");
				expect(requests.length).toBeGreaterThan(0);
				expect(
					requests.filter((request) => !request.startsWith(`${url}/`)),
					`${width} px`,
				).toEqual([]);
			} finally {
				await close();
			}
		}
	});

	test("loads no React on a desktop", async () => {
		const react = /MobileMenu|react|\/client\.[\w-]+\.js/i;
		for (const [width, loads] of [
			[1280, false],
			[390, true],
		] as const) {
			const { page, requests, close } = await openPage("/", { width });
			try {
				await page.waitForLoadState("networkidle");
				expect(
					requests.some((request) => react.test(request)),
					`${width} px`,
				).toBe(loads);
			} finally {
				await close();
			}
		}
	});

	test("has its meta", async () => {
		const { page, close } = await openPage("/");
		try {
			const meta = await js<Record<string, string | null>>(
				page,
				`(() => {
					const content = (selector) => document.querySelector(selector)?.getAttribute("content") ?? null;
					return {
						title: document.title,
						description: content('meta[name="description"]'),
						canonical: document.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? null,
						robots: content('meta[name="robots"]'),
						ogTitle: content('meta[property="og:title"]'),
						ogDescription: content('meta[property="og:description"]'),
						ogUrl: content('meta[property="og:url"]'),
						ogImage: content('meta[property="og:image"]'),
						twitterCard: content('meta[name="twitter:card"]'),
					};
				})()`,
			);
			expect(meta).toEqual({
				title: "ShipFR: Plan, document and ship with your coding agents",
				description: SITE.line,
				canonical: "https://shipfr.dev/",
				robots: null,
				ogTitle: "ShipFR: Plan, document and ship with your coding agents",
				ogDescription: SITE.line,
				ogUrl: "https://shipfr.dev/",
				ogImage: "https://shipfr.dev/og.png",
				twitterCard: "summary_large_image",
			});
			const og = await page.request.get(new URL("/og.png", page.url()).href);
			expect(og.status()).toBe(200);
			const png = await og.body();
			// A PNG's width and height are big-endian at bytes 16 and 20.
			expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
		} finally {
			await close();
		}
	});
});
