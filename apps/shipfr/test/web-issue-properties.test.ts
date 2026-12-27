import type { Page, Route } from "playwright-core";
import { describe, expect, it } from "vitest";
import { accessible, openAtlas, tabTo } from "./issue-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-433.2: an issue's properties, in a real browser (web-harness.ts) against the built binary and web build. While an
// epic, a cycle or a release is still being read nothing false is said of it; one the project really lacks is named so.
// Empty ones wait under Add property. Beside a narrow page, and in the pane, three are under the title and the rest open
// from Properties, but a block and a refused edit show without opening it.

const at = (selector: string): string => `document.querySelector(${JSON.stringify(selector)})`;
const text = (selector: string): string => `(${at(selector)}?.textContent ?? "")`;
const value = (label: string): string => text(`[data-property="${label}"] dd`);

/** Holds every answer to `calls` until `release` is called. */
async function held(
	page: Page,
	calls: readonly string[],
): Promise<{ release: () => Promise<void> }> {
	const waiting: Route[] = [];
	let open = false;
	for (const call of calls) {
		await page.route(`**/v1/${call}`, async (route) => {
			if (open) await route.continue();
			else waiting.push(route);
		});
	}
	return {
		release: async () => {
			open = true;
			for (const route of waiting.splice(0)) await route.continue();
		},
	};
}

describe.skipIf(browser === null)("an issue's properties (SHIP-433.2)", () => {
	it.each(["page", "pane"] as const)("say nothing false while they are read (%s)", async (view) => {
		const { page, address, as } = await openAtlas({ full: false, view });
		as("dana", ["epic", "create", "--title", "Sharing"]);
		as("dana", [
			"cycle",
			"create",
			"--starts",
			"2026-12-01",
			"--ends",
			"2026-12-14",
			"--title",
			"Early December",
		]);
		as("dana", ["release", "create", "1.2.0"]);
		as("dana", [
			"issue",
			"edit",
			"ATL-42",
			"--epic",
			"epic-1",
			"--cycle",
			"cycle-1",
			"--release",
			"release-1",
		]);
		await page.goto("about:blank");
		const gate = await held(page, ["showIssue", "listEpics", "listCycles", "listReleases"]);
		await page.goto(`${address}/projects/ATL/issues/ATL-42`);
		await page.waitForSelector("[data-open-issue]");
		if (view === "pane") {
			await shows(page, `${at("[data-properties-open]")}?.disabled === false`);
			await page.click("[data-properties-open]");
		}
		await page.waitForSelector("[data-properties]");
		await shows(page, `${at("[data-properties] [data-reading]")} !== null`);
		const properties = await js<string>(page, text("[data-properties]"));
		expect(properties).not.toMatch(/not an?|isn't|none|unknown/i);
		await accessible(page, "reading");

		await gate.release();
		await shows(page, `${value("Epic")}.includes("Sharing")`);
		await shows(page, `${value("Cycle")}.includes("Early December")`);
		await shows(page, `${value("Release")}.includes("1.2.0")`);
		expect(await js(page, `${at("[data-properties] [data-reading]")} === null`)).toBe(true);
	});

	it("offers the empty ones under Add property, by keyboard, and links the others", async () => {
		const { page, address, as } = await openAtlas({ full: false });
		as("dana", ["epic", "create", "--title", "Sharing"]);
		await page.goto(`${address}/projects/ATL/issues/ATL-43`);
		await page.waitForSelector("[data-add-property]");
		// No line for a property it doesn't have, and none offered that the project doesn't have.
		for (const label of ["Epic", "Cycle", "Release", "Delegate", "Related"]) {
			expect(await js(page, `${at(`[data-property="${label}"]`)} === null`), label).toBe(true);
		}
		await tabTo(page, "[data-add-property]");
		await page.keyboard.press("Enter");
		await page.waitForSelector("[data-add-property-option]");
		expect(await js(page, `${at('[data-add-property-option="cycle"]')} === null`)).toBe(true);

		// Its picker opens at once; Esc gives the line up again, with focus where it was.
		await page.click('[data-add-property-option="epic"]');
		await page.waitForSelector('[data-epic-option="epic-1"]');
		await page.keyboard.press("Escape");
		await shows(page, `${at('[data-property="Epic"]')} === null`);
		await shows(page, `document.activeElement?.hasAttribute("data-add-property")`);
		await page.click("[data-add-property]");
		await page.click('[data-add-property-option="epic"]');
		await page.click('[data-epic-option="epic-1"]');
		await shows(page, `${at('[data-epic-link="epic-1"]')} !== null`);

		await page.click("[data-add-property]");
		await page.click('[data-add-property-option="related"]');
		await shows(page, `document.activeElement?.tagName === "INPUT"`);
		await page.keyboard.type("ATL-42");
		await page.keyboard.press("Enter");
		await shows(page, `${value("Related")}.includes("ATL-42")`);
		await accessible(page, "with its properties set");
		await page.click('[data-epic-link="epic-1"]');
		await shows(page, `location.pathname.includes("/epics/")`);
	});

	it("keeps every letter typed as a picker opens, and Tab goes on while one closes", async () => {
		const { page, address, as } = await openAtlas({ full: false, view: "pane" });
		as("dana", ["issue", "edit", "ATL-43", "--add-label", "mobile"]);
		await page.goto(`${address}/projects/ATL/issues/ATL-43`);
		await shows(page, `${at("[data-properties-open]")}?.disabled === false`);
		await page.click("[data-properties-open]");
		await page.waitForSelector("[data-properties] [data-add-property]");
		const property = (field: string): string => `[data-properties] [data-edit="${field}"]`;
		const focused = (selector: string): Promise<boolean> =>
			js<boolean>(page, `document.activeElement?.matches(${JSON.stringify(selector)}) === true`);
		/** Keys as fast as they can be sent, none waiting for the page. */
		const keys = async (...pressed: readonly string[]): Promise<void> => {
			await Promise.all(pressed.map((key) => page.keyboard.press(key)));
		};

		// The field has focus by the end of the key that opens it, not a frame later.
		await page.focus(property("assignee"));
		await keys("Enter", "s", "a", "m");
		expect(await js(page, `${at('[data-picker="assignee"] input')}?.value`)).toBe("sam");
		// Esc, then Tab before the picker has faded: the next property, and Properties stays open.
		await keys("Escape", "Tab");
		expect(await focused(property("labels"))).toBe(true);
		await shows(page, `${at("[data-picker]")} === null`);
		expect(await focused(property("labels"))).toBe(true);

		// The same from a menu, from a choice, and from Labels, whose picker holds more to go through.
		await page.focus(property("priority"));
		await keys("Enter");
		await page.waitForSelector('[data-priority-option="low"]');
		await keys("Escape", "Tab");
		expect(await focused(property("assignee"))).toBe(true);
		await shows(page, `${at('[role="menu"]')} === null`);
		await keys("Enter", "s", "a", "m", "Enter", "Tab");
		expect(await focused(property("labels"))).toBe(true);
		await shows(page, `${text(property("assignee"))} === "sam"`);
		await keys("Enter", "Escape", "Tab");
		expect(await focused("[data-properties] [data-add-property]")).toBe(true);

		// Add property opens its line's picker in the key that chose it.
		await keys("Enter");
		await page.waitForSelector('[data-add-property-option="delegate"]');
		await page.keyboard.type("Del");
		await shows(
			page,
			`${at('[data-add-property-option="delegate"]')}?.hasAttribute("data-highlighted") === true`,
		);
		await keys("Enter", "a", "g", "e", "n", "t", "-", "2");
		expect(await js(page, `${at('[data-picker="delegate"] input')}?.value`)).toBe("agent-2");
		await keys("Enter");
		await shows(page, `${text(property("delegate"))}.includes("agent-2")`);
		expect(await js(page, `${at("[data-properties]")} !== null`)).toBe(true);
	});

	it("takes a menu's choice typed before the page draws its next frame (SHIP-736)", async () => {
		const { page, address } = await openAtlas({ full: false });
		await page.goto(`${address}/projects/ATL/issues/ATL-43`);
		await page.waitForSelector("[data-properties] [data-add-property]");
		// A busy page's next frame comes late: here, not before the choice is made.
		await js(
			page,
			`(() => {
				const real = window.requestAnimationFrame.bind(window), cancel = window.cancelAnimationFrame.bind(window);
				let held = null, last = 1e6;
				window.requestAnimationFrame = (frame) => held === null ? real(frame) : (held.set(++last, frame), last);
				window.cancelAnimationFrame = (id) => { if (held?.delete(id) !== true) cancel(id); };
				window.holdFrames = () => { held = new Map(); };
				window.letFramesGo = () => { const frames = [...held.values()]; held = null; frames.forEach(real); };
			})()`,
		);
		const choose = async (button: string, typed: string, option: string): Promise<void> => {
			await tabTo(page, button);
			await js(page, "holdFrames()");
			await page.keyboard.press("Enter");
			await page.waitForSelector(option);
			await page.keyboard.type(typed);
			await shows(page, `${at(option)}?.hasAttribute("data-highlighted") === true`);
			// What is marked has the focus, so Enter is its own.
			expect(await js(page, `document.activeElement === ${at(option)}`)).toBe(true);
			await page.keyboard.press("Enter");
			await js(page, "letFramesGo()");
		};
		await choose("[data-add-property]", "Par", '[data-add-property-option="parent"]');
		await page.waitForSelector('[data-picker="parent"]:not([inert])');
		await page.keyboard.press("Escape");
		await shows(page, `${at("[data-picker]")} === null`);
		// Every menu is the same one: the priority's too.
		await choose('[data-properties] [data-edit="priority"]', "Lo", '[data-priority-option="low"]');
		await shows(page, `${at('[data-properties] [data-edit="priority"]')}?.dataset.value === "low"`);
	});

	it.each(["light", "dark"] as const)(
		"puts three under the title of a narrow page, and never hides a block (%s)",
		async (colorScheme) => {
			const { page, address, as } = await openAtlas({ full: false, width: 390, colorScheme });
			as("dana", [
				"issue",
				"block",
				"ATL-43",
				"--type",
				"decision",
				"--reason",
				"Legal hasn't answered",
				"--next",
				"Ask them again",
			]);
			await page.goto(`${address}/projects/ATL/issues/ATL-43`);
			await page.waitForSelector("[data-property-chips] [data-edit=status]");
			await shows(page, `${text("[data-property-blocked]")}.includes("Legal hasn't answered")`);
			await accessible(page, "narrow");
			await page.click("[data-properties-open]");
			await page.waitForSelector("[data-properties]");
			await shows(page, `${at("[data-property-blocked]")} === null`);
			expect(await js<string>(page, value("Next action"))).toBe("Ask them again");
			await accessible(page, "every property");
			expect(await js(page, "document.documentElement.scrollWidth <= innerWidth")).toBe(true);
			await page.keyboard.press("Escape");
			await shows(page, `${at("[data-properties]")} === null`);
			await shows(page, `document.activeElement?.hasAttribute("data-properties-open")`);
		},
	);
});
