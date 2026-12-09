import type { Page } from "playwright-core";
import { describe, expect, test } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { browser, js, openPage } from "./harness.ts";

// SHIP-361: the theme is one icon button with a menu (System, Light, Dark), in Chrome against the built site
// (harness.ts), on the landing page and a docs page, on a desktop and a phone: the button shows and names the current
// choice; a click, Enter, Space or Down opens the menu with the current choice checked; a choice applies at once,
// closes it and holds across pages and a reload; the keys follow the menu-button pattern; the menu sits in the viewport
// above the page with focus marks at 3:1 or more; without JavaScript there is no control; axe passes with it open.

const PAGES = ["/", "/docs/quickstart/"] as const;
const WIDTHS = [1280, 390] as const;
const PHONE_HEIGHT = 844;

/** The page's theme control as a person sees it: the visible button, its menu and where focus is. */
interface Control {
	readonly buttons: number;
	readonly label: string | null;
	readonly title: string | null;
	readonly icon: string[];
	readonly expanded: string | null;
	readonly open: boolean;
	readonly rows: string[];
	readonly checked: string[];
	/** "button", a row's choice, or the focused element's tag. */
	readonly focus: string;
	readonly choice: string | undefined;
	readonly theme: string | undefined;
	readonly stored: string | null;
}

const button = (page: Page) => page.locator("[data-theme-button]:visible");

function controlOf(page: Page): Promise<Control> {
	return js(
		page,
		`(() => {
			const shown = (element) => element.checkVisibility();
			const buttons = [...document.querySelectorAll("[data-theme-button]")].filter(shown);
			const button = buttons[0];
			const menu = button?.popoverTargetElement;
			const active = document.activeElement;
			let stored = null;
			try { stored = localStorage.getItem("starlight-theme"); } catch {}
			return {
				buttons: buttons.length,
				label: button?.getAttribute("aria-label") ?? null,
				title: button?.getAttribute("title") ?? null,
				icon: [...(button?.querySelectorAll("[data-icon]") ?? [])].filter(shown).map((icon) => icon.dataset.icon),
				expanded: button?.getAttribute("aria-expanded") ?? null,
				open: menu?.matches(":popover-open") ?? false,
				rows: [...(menu?.querySelectorAll('[role="menuitemradio"]') ?? [])].map((row) => row.textContent.trim()),
				checked: [...(menu?.querySelectorAll('[aria-checked="true"]') ?? [])].map((row) => row.dataset.themeOption),
				focus: active === button ? "button" : (active?.dataset?.themeOption ?? active?.tagName.toLowerCase() ?? "none"),
				choice: document.documentElement.dataset.themeChoice,
				theme: document.documentElement.dataset.theme,
				stored,
			};
		})()`,
	);
}

/** Opens a page with the theme already chosen, as a person who chose it before would find it. */
function openWith(
	path: string,
	width: number,
	stored?: "light" | "dark",
): ReturnType<typeof openPage> {
	return openPage(path, {
		width,
		height: width < 768 ? PHONE_HEIGHT : 800,
		...(stored === undefined
			? {}
			: { init: `localStorage.setItem("starlight-theme", "${stored}");` }),
	});
}

/**
 * Waits until the menu has opened or closed and focus has settled (the browser's toggle event comes a moment after),
 * as a person would before the next step: open, focus is in the menu; closed, focus is somewhere, never lost.
 */
async function menuIs(page: Page, open: boolean): Promise<void> {
	await expect.poll(async () => (await controlOf(page)).open).toBe(open);
	const unsettled = open ? ["button", "body"] : ["body", ...["system", "light", "dark"]];
	await expect.poll(async () => unsettled.includes((await controlOf(page)).focus)).toBe(false);
}

/** The WCAG contrast ratio of two CSS colours, each as the browser paints it (alpha laid over `under`). */
function contrast(page: Page, color: string, against: string, under = "#fff"): Promise<number> {
	return js(
		page,
		`(() => {
			const canvas = document.createElement("canvas");
			canvas.width = canvas.height = 1;
			const context = canvas.getContext("2d", { willReadFrequently: true });
			const paint = (colors) => {
				context.clearRect(0, 0, 1, 1);
				for (const color of colors) {
					context.fillStyle = color;
					context.fillRect(0, 0, 1, 1);
				}
				return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
			};
			const luminance = (rgb) => {
				const [r, g, b] = rgb.map((v) => {
					const c = v / 255;
					return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
				});
				return 0.2126 * r + 0.7152 * g + 0.0722 * b;
			};
			const back = paint([${JSON.stringify(under)}, ${JSON.stringify(against)}]);
			const backColor = "rgb(" + back.join(",") + ")";
			const a = luminance(paint([backColor, ${JSON.stringify(color)}]));
			const b = luminance(back);
			return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
		})()`,
	);
}

describe.skipIf(browser === null)("the theme menu", () => {
	test("is one button that shows and names the current choice", async () => {
		for (const path of PAGES) {
			for (const width of WIDTHS) {
				for (const [stored, label, icon] of [
					[undefined, "Theme: System", "system"],
					["light", "Theme: Light", "light"],
					["dark", "Theme: Dark", "dark"],
				] as const) {
					const where = `${path} at ${width} px, ${label}`;
					const { page, pageErrors, close } = await openWith(path, width, stored);
					try {
						const control = await controlOf(page);
						expect(control.buttons, where).toBe(1);
						expect(await button(page).evaluate((b) => b.closest("header") !== null), where).toBe(
							true,
						);
						expect([control.label, control.title, control.icon], where).toEqual([
							label,
							label,
							[icon],
						]);
						expect(await button(page).getAttribute("aria-haspopup"), where).toBe("menu");
						expect(control.expanded, where).toBe("false");
						// The three buttons and the phone's cycling button are gone.
						expect(
							await page.locator('[role="group"][aria-label="Theme"], [data-theme-cycle]').count(),
							where,
						).toBe(0);
						expect(pageErrors, where).toEqual([]);
					} finally {
						await close();
					}
				}
			}
		}
	});

	test("opens with a click, Enter, Space or Down, and a choice applies, closes and holds", async () => {
		for (const path of PAGES) {
			for (const width of WIDTHS) {
				const where = `${path} at ${width} px`;
				const { page, url, pageErrors, close } = await openWith(path, width);
				try {
					// A click opens it with the current choice checked and focused.
					await button(page).click();
					await menuIs(page, true);
					let control = await controlOf(page);
					expect(control.expanded, where).toBe("true");
					expect(control.rows, where).toEqual(["System", "Light", "Dark"]);
					expect(control.checked, where).toEqual(["system"]);
					expect(control.focus, where).toBe("system");

					// A click on a row applies it at once, stores it and closes the menu.
					await page.locator('[data-theme-option="dark"]:visible').click();
					await menuIs(page, false);
					control = await controlOf(page);
					expect(
						[
							control.choice,
							control.theme,
							control.stored,
							control.label,
							control.expanded,
							control.focus,
						],
						where,
					).toEqual(["dark", "dark", "dark", "Theme: Dark", "false", "button"]);

					// Enter, Space and Down open it from the keyboard, on the current choice; Enter or Space chooses.
					for (const [key, to, theme] of [
						["Enter", "light", "light"],
						["Space", "system", "light"],
						["ArrowDown", "dark", "dark"],
					] as const) {
						await button(page).focus();
						await page.keyboard.press(key);
						await menuIs(page, true);
						control = await controlOf(page);
						expect([control.expanded, control.focus], `${where}, ${key}`).toEqual([
							"true",
							control.checked[0],
						]);
						await page.keyboard.press("Home");
						for (let at = ["system", "light", "dark"].indexOf(to); at > 0; at -= 1) {
							await page.keyboard.press("ArrowDown");
						}
						await page.keyboard.press(key === "Space" ? "Space" : "Enter");
						await menuIs(page, false);
						control = await controlOf(page);
						expect([control.choice, control.theme, control.focus], `${where}, ${key}`).toEqual([
							to,
							theme,
							"button",
						]);
					}

					// It holds after a reload and on the other pages.
					await page.reload();
					control = await controlOf(page);
					expect([control.choice, control.theme, control.label], `${where}, reloaded`).toEqual([
						"dark",
						"dark",
						"Theme: Dark",
					]);
					const other = path === "/" ? "/docs/quickstart/" : "/";
					await page.goto(`${url}${other}`);
					control = await controlOf(page);
					expect([control.choice, control.theme, control.label], `${where}, then ${other}`).toEqual(
						["dark", "dark", "Theme: Dark"],
					);
					await button(page).click();
					await menuIs(page, true);
					expect((await controlOf(page)).checked, `${where}, then ${other}`).toEqual(["dark"]);
					expect(pageErrors, where).toEqual([]);
				} finally {
					await close();
				}
			}
		}
	});

	test("follows the menu-button pattern", async () => {
		for (const path of PAGES) {
			for (const width of WIDTHS) {
				const where = `${path} at ${width} px`;
				const { page, pageErrors, close } = await openWith(path, width, "light");
				try {
					const focus = async (): Promise<string> => (await controlOf(page)).focus;
					await button(page).focus();
					await page.keyboard.press("ArrowDown");
					await menuIs(page, true);
					// Down and Up move and wrap; Home and End jump.
					const moves: string[] = [await focus()];
					for (const key of ["ArrowDown", "ArrowDown", "ArrowUp", "ArrowUp", "End", "Home"]) {
						await page.keyboard.press(key);
						moves.push(await focus());
					}
					expect(moves, where).toEqual([
						"light",
						"dark",
						"system",
						"dark",
						"light",
						"dark",
						"system",
					]);

					// Esc closes it without a choice, and focus goes back to the button.
					await page.keyboard.press("Escape");
					await menuIs(page, false);
					let control = await controlOf(page);
					expect([control.choice, control.expanded, control.focus], `${where}, Esc`).toEqual([
						"light",
						"false",
						"button",
					]);

					// A click outside, on nothing that takes focus, closes it, and focus goes back to the button.
					await button(page).click();
					await menuIs(page, true);
					const box = await page.locator("main").boundingBox();
					if (box === null) throw new Error(`${where}: no main`);
					await page.mouse.click(box.x + 4, box.y + 4);
					await menuIs(page, false);
					control = await controlOf(page);
					expect(
						[control.choice, control.expanded, control.focus],
						`${where}, click outside`,
					).toEqual(["light", "false", "button"]);

					// Tab leaves it for what follows the button, and Shift+Tab for what precedes it; either closes it.
					const after = async (key: string): Promise<string> => {
						await button(page).focus();
						await page.keyboard.press(key);
						return js(page, "document.activeElement.outerHTML.slice(0, 120)");
					};
					for (const key of ["Tab", "Shift+Tab"]) {
						const expected = await after(key);
						await button(page).focus();
						await page.keyboard.press("Enter");
						await menuIs(page, true);
						await page.keyboard.press(key);
						await menuIs(page, false);
						expect(
							await js(page, "document.activeElement.outerHTML.slice(0, 120)"),
							`${where}, ${key}`,
						).toBe(expected);
						expect((await controlOf(page)).expanded, `${where}, ${key}`).toBe("false");
					}

					// A click on another control, the one after the button (GitHub on a desktop, the menu button on a phone),
					// closes the menu and leaves focus on that control: pulling it back would undo the click. The control's own
					// action is held back, so the page stays put.
					await button(page).focus();
					await page.keyboard.press("Tab");
					const neighbour = await js<string>(
						page,
						`(() => {
							const control = document.activeElement;
							control.dataset.neighbour = "";
							const hold = (event) => event.stopImmediatePropagation();
							for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) control.addEventListener(type, hold, true);
							control.addEventListener("click", (event) => { event.preventDefault(); hold(event); }, true);
							return control.outerHTML.slice(0, 120);
						})()`,
					);
					await button(page).click();
					await menuIs(page, true);
					await page.locator("[data-neighbour]").click();
					await menuIs(page, false);
					control = await controlOf(page);
					expect([control.choice, control.expanded], `${where}, click on ${neighbour}`).toEqual([
						"light",
						"false",
					]);
					expect(
						await js(page, "document.activeElement.hasAttribute('data-neighbour')"),
						`${where}, click on ${neighbour}`,
					).toBe(true);
					expect(pageErrors, where).toEqual([]);
				} finally {
					await close();
				}
			}
		}
	});

	test("sits in the viewport above the page, with focus marks at 3:1 or more", async () => {
		for (const path of PAGES) {
			for (const width of WIDTHS) {
				for (const stored of ["light", "dark"] as const) {
					const where = `${path} at ${width} px, ${stored}`;
					const { page, close } = await openWith(path, width, stored);
					try {
						await button(page).focus();
						await page.keyboard.press("ArrowDown");
						await menuIs(page, true);
						const menu = page.locator(`#${await button(page).getAttribute("popovertarget")}`);
						await menu.evaluate((element) =>
							Promise.all(element.getAnimations().map((animation) => animation.finished)),
						);
						const layout = await menu.evaluate((element) => {
							const box = element.getBoundingClientRect();
							const rows = [...element.querySelectorAll("[data-theme-option]")].map((row) => {
								const { left, top, width, height } = row.getBoundingClientRect();
								// What a click at the row's middle would land on: the row itself, so nothing covers it.
								return element.contains(
									document.elementFromPoint(left + width / 2, top + height / 2),
								);
							});
							const anchor = (
								element.ownerDocument.querySelector(`[popovertarget="${element.id}"]`) as Element
							).getBoundingClientRect();
							return {
								box: { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
								viewport: { width: innerWidth, height: innerHeight },
								rows,
								below: box.top >= anchor.bottom,
							};
						});
						expect(layout.box.left, where).toBeGreaterThanOrEqual(0);
						expect(layout.box.top, where).toBeGreaterThanOrEqual(0);
						expect(layout.box.right, where).toBeLessThanOrEqual(layout.viewport.width);
						expect(layout.box.bottom, where).toBeLessThanOrEqual(layout.viewport.height);
						expect(layout.rows, where).toEqual([true, true, true]);
						expect(layout.below, where).toBe(true);

						// The focused row's highlight bar against the menu.
						const highlight = await page.locator("[data-theme-option]:focus").evaluate((row) => {
							const bar = getComputedStyle(row, "::before");
							return {
								bar: bar.backgroundColor,
								width: bar.width,
								row: getComputedStyle(row).backgroundColor,
								menu: getComputedStyle(row.parentElement as Element).backgroundColor,
							};
						});
						expect(highlight.width, where).toBe("2px");
						expect(
							await contrast(page, highlight.bar, highlight.row),
							where,
						).toBeGreaterThanOrEqual(3);
						expect(
							await contrast(page, highlight.bar, highlight.menu),
							where,
						).toBeGreaterThanOrEqual(3);

						// The button's focus ring, back on it after Esc, against the page.
						await page.keyboard.press("Escape");
						await menuIs(page, false);
						const ring = await button(page).evaluate((element) => {
							const style = getComputedStyle(element);
							return {
								visible: element.matches(":focus-visible"),
								style: style.outlineStyle,
								width: style.outlineWidth,
								color: style.outlineColor,
								page: getComputedStyle(document.body).backgroundColor,
							};
						});
						expect([ring.visible, ring.style, ring.width], where).toEqual([true, "solid", "2px"]);
						expect(await contrast(page, ring.color, ring.page), where).toBeGreaterThanOrEqual(3);
					} finally {
						await close();
					}
				}
			}
		}
	});

	test("offers no choice without JavaScript", async () => {
		for (const path of PAGES) {
			for (const width of WIDTHS) {
				for (const colorScheme of ["light", "dark"] as const) {
					const where = `${path} at ${width} px, ${colorScheme}`;
					const { page, close } = await openPage(path, { width, colorScheme, javaScript: false });
					try {
						const shown = await js<number>(
							page,
							`[...document.querySelectorAll("[data-theme-button], [data-theme-menu], [data-theme-option]")].filter((element) => element.checkVisibility()).length`,
						);
						expect(shown, where).toBe(0);
						expect(
							await page.locator("body").evaluate((body) => getComputedStyle(body).colorScheme),
							where,
						).toBe(colorScheme);
					} finally {
						await close();
					}
				}
			}
		}
	});

	test("never shows the menu inline where the browser has no popovers", async () => {
		// Chrome has popovers, so this stands in for a browser without them (iOS Safari 16, Chrome before 114) in the two
		// ways that browser differs. It ignores the popover attribute: with the attribute gone, the site's own CSS still
		// hides the closed menu, JavaScript on or off. It drops the `:popover-open` selector: the stylesheet hides the
		// button under `@supports not selector(:popover-open)`. And its script has no popover methods: nothing throws.
		for (const path of PAGES) {
			for (const width of WIDTHS) {
				for (const javaScript of [true, false]) {
					const where = `${path} at ${width} px, JavaScript ${javaScript ? "on" : "off"}`;
					const { page, pageErrors, close } = await openPage(path, {
						width,
						height: width < 768 ? PHONE_HEIGHT : 800,
						javaScript,
						init: `for (const name of ["showPopover", "hidePopover", "togglePopover"]) delete HTMLElement.prototype[name];`,
					});
					try {
						const shown = await js<number>(
							page,
							`(() => {
								for (const menu of document.querySelectorAll("[data-theme-menu]")) menu.removeAttribute("popover");
								return [...document.querySelectorAll("[data-theme-menu], [data-theme-option]")].filter((element) => element.checkVisibility()).length;
							})()`,
						);
						expect(shown, where).toBe(0);
						const hidden = await js<boolean>(
							page,
							`(() => {
								const rules = (list) => [...list].flatMap((rule) => [rule, ...(rule.cssRules ? rules(rule.cssRules) : [])]);
								const all = [...document.styleSheets].flatMap((sheet) => rules(sheet.cssRules));
								return all.some((rule) => rule instanceof CSSSupportsRule && rule.conditionText === "not selector(:popover-open)" && [...rule.cssRules].some((inner) => inner.selectorText === "[data-theme-button]" && inner.style.display === "none"));
							})()`,
						);
						expect(hidden, where).toBe(true);
						if (javaScript) {
							await button(page).focus();
							await page.keyboard.press("ArrowDown");
							await page.keyboard.press("Escape");
							expect(pageErrors, where).toEqual([]);
						}
					} finally {
						await close();
					}
				}
			}
		}
	});

	test("places itself under the button where the browser has no position-area", async () => {
		// Chrome and Edge 125 to 128 spelled it inset-area, and Safari before 26 had no anchor positioning: there the
		// script places the menu. Here position-area is turned off and reported missing, so only the script places it.
		for (const path of PAGES) {
			for (const width of WIDTHS) {
				const where = `${path} at ${width} px`;
				const { page, pageErrors, close } = await openPage(path, {
					width,
					height: width < 768 ? PHONE_HEIGHT : 800,
					init: `const supports = CSS.supports.bind(CSS);
						CSS.supports = (...args) => (String(args[0]).includes("position-area") ? false : supports(...args));
						document.addEventListener("DOMContentLoaded", () => {
							const style = document.createElement("style");
							style.textContent = "[data-theme-menu] { position-area: none !important; position-try-fallbacks: none !important; }";
							document.head.append(style);
						});`,
				});
				try {
					await button(page).focus();
					await page.keyboard.press("ArrowDown");
					await menuIs(page, true);
					const layout = await js<{
						menu: { left: number; top: number; right: number; bottom: number };
						anchor: { bottom: number; right: number };
						viewport: number;
					}>(
						page,
						`(() => {
							const menu = document.querySelector("[data-theme-menu]:popover-open");
							const anchor = document.querySelector('[popovertarget="' + menu.id + '"]').getBoundingClientRect();
							const box = menu.getBoundingClientRect();
							return {
								menu: { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
								anchor: { bottom: anchor.bottom, right: anchor.right },
								viewport: innerWidth,
							};
						})()`,
					);
					expect(layout.menu.top, where).toBeGreaterThanOrEqual(layout.anchor.bottom);
					expect(layout.menu.top - layout.anchor.bottom, where).toBeLessThanOrEqual(8);
					expect(Math.abs(layout.menu.right - layout.anchor.right), where).toBeLessThanOrEqual(1);
					expect(layout.menu.left, where).toBeGreaterThanOrEqual(0);
					expect(layout.menu.right, where).toBeLessThanOrEqual(layout.viewport);
					expect(pageErrors, where).toEqual([]);
				} finally {
					await close();
				}
			}
		}
	});

	test("passes axe with the menu open", async () => {
		for (const path of PAGES) {
			for (const width of WIDTHS) {
				for (const colorScheme of ["light", "dark"] as const) {
					const where = `${path} at ${width} px, ${colorScheme}`;
					const { page, close } = await openPage(path, {
						width,
						height: width < 768 ? PHONE_HEIGHT : 800,
						colorScheme,
					});
					try {
						await button(page).click();
						await menuIs(page, true);
						expect(await axeViolations(page), where).toEqual([]);
					} finally {
						await close();
					}
				}
			}
		}
	});
});
