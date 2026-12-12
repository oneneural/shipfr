import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { AxeResults } from "axe-core";
import type { Page } from "playwright-core";

// SHIP-149: axe-core's checks in the browser tests. The page's CSP refuses inline scripts and `eval`, but Playwright's
// `evaluate` runs outside it (as the tests' `js` does), so axe goes in with no change to the page. It runs the WCAG 2.0,
// 2.1 and 2.2 A and AA rules, color contrast included, and a test fails on any serious or critical violation.

const source = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

/** The rule sets the app keeps: WCAG 2.2 AA and what it includes. */
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];

/** One violation as a line a failure can print: its impact, rule, help and the elements it found. */
export interface Violation {
	readonly impact: string;
	readonly rule: string;
	readonly help: string;
	readonly targets: readonly string[];
}

/** An animation that ends, so one the check can wait out; a spinner or a pulse never does. */
const ENDS = "(a) => a.effect?.getComputedTiming().iterations !== Infinity";

/**
 * Starts noting whether an animation that ends begins on the page (an element that mounts fading in), and returns the
 * expression that says whether one began or still runs, and stops noting.
 */
const WATCH = `(() => {
	let moved = false;
	const note = (event) => {
		if ((event.target.getAnimations?.() ?? []).some(${ENDS})) moved = true;
	};
	for (const type of ["animationstart", "transitionrun"]) document.addEventListener(type, note, true);
	window.__axeMoved = () => {
		for (const type of ["animationstart", "transitionrun"]) document.removeEventListener(type, note, true);
		return moved || document.getAnimations().some((a) => (${ENDS})(a) && a.playState !== "finished");
	};
})()`;

/**
 * Runs axe over the page as it stands, leaving out only the elements `except` selects, and returns its serious and
 * critical violations. Animations that end are let finish first, so a dialog fading in is checked at its final colours,
 * and the check runs again if one began while it ran: an element that mounted then was read partway through its fade
 * (SHIP-389).
 */
export async function axeViolations(page: Page, except?: string): Promise<Violation[]> {
	if ((await page.evaluate("typeof window.axe")) !== "object") await page.evaluate(source);
	let result: AxeResults;
	for (;;) {
		// Two frames first: a popup that just opened starts its fade a frame later (Base UI's starting style). Until then
		// it is at opacity 0, and axe would miss its colours and the open dialog its focus guards belong to (SHIP-149.3).
		await page.evaluate(
			"new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
		);
		await page.evaluate(
			`Promise.all(document.getAnimations().filter(${ENDS}).map((a) => a.finished.catch(() => undefined)))`,
		);
		await page.evaluate(WATCH);
		result = (await page.evaluate(
			`window.axe.run(${except === undefined ? "document" : `{ exclude: [${JSON.stringify(except)}] }`}, { runOnly: { type: "tag", values: ${JSON.stringify(TAGS)} }, resultTypes: ["violations"] })`,
		)) as AxeResults;
		if (!(await page.evaluate("window.__axeMoved()"))) break;
	}
	return result.violations
		.filter((v) => v.impact === "serious" || v.impact === "critical")
		.map((v) => ({
			impact: v.impact ?? "",
			rule: v.id,
			help: v.help,
			targets: v.nodes.map(
				(node) =>
					`${node.target.join(" ")}${node.failureSummary ? `: ${node.failureSummary.replace(/\s+/g, " ")}` : ""}`,
			),
		}));
}
