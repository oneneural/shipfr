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
