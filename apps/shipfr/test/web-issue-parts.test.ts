import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page, Route } from "playwright-core";
import { describe, expect, it } from "vitest";
import { filesOf } from "./harness.ts";
import { accessible, openAtlas, openRecord } from "./issue-harness.ts";
import { browser, js, shows, showsLive } from "./web-harness.ts";

// SHIP-433.2: an issue in parts, in a real browser (web-harness.ts) against the built binary and web build, on the page
// and in the pane, in light and dark with axe: the question that waits comes first, its text whole, and the comments
// last; the records are one line each, say what waits in them, and open in place; a link into a folded one opens it; an
// issue with nothing has only its actions; what an agent writes meanwhile moves nothing the person reads. The keys that
// answer are here too: a key chooses, Send names the choice, and nothing else ever sends.

const at = (selector: string): string => `document.querySelector(${JSON.stringify(selector)})`;
const text = (selector: string): string => `(${at(selector)}?.textContent ?? "")`;
const PARTS = [
	"[data-open-issue] :is(h1, h2)",
	'[data-request-state="pending"]',
	"[data-issue-description]",
	'[data-criteria="acceptance_criteria"]',
	'[data-criteria="definition_of_done"]',
	"[data-sub-issues]",
	"[data-agent-work]",
	"[data-records]",
	"[data-comments]",
];
const chosen = `(${at('[data-request-option][aria-pressed="true"]')}?.dataset.requestOption ?? null)`;

/** How long the text waits for the question that goes above it (`QUESTION_MS`, `issue-body.tsx`). */
const LIMIT_MS = 200;

interface Place {
	/** The description's top, in whole pixels. */
	readonly top: number;
	/** Whether the question is drawn too. */
	readonly question: boolean;
}

/**
 * Opens ATL-44 with the answer about its questions held back, and the page's own limit on waiting for it held too, so
 * the machine's speed decides nothing. Every place the description takes is noted as the page changes, before a frame
 * is painted.
 */
async function openWithoutQuestions(
	page: Page,
	address: string,
	from: "its address" | "the list",
): Promise<{
	readonly questions: readonly Route[];
	readonly limitPasses: () => Promise<unknown>;
	readonly places: () => Promise<readonly Place[]>;
}> {
	const questions: Route[] = [];
	await page.route("**/v1/listRequests", async (route) => {
		if (route.request().postData()?.includes("ATL-44") === true) questions.push(route);
		else await route.continue();
	});
	await page.addInitScript({
		content: `(() => {
			const places = [];
			const held = new Map();
			const start = window.setTimeout.bind(window);
			const stop = window.clearTimeout.bind(window);
			Object.assign(window, {
				__places: places,
				__held: held,
				setTimeout: (run, ms, ...given) => {
					if (ms !== ${LIMIT_MS}) return start(run, ms, ...given);
					const id = start(() => {}, 2 ** 30);
					held.set(id, run);
					return id;
				},
				clearTimeout: (id) => {
					held.delete(id);
					stop(id);
				},
			});
			new MutationObserver(() => {
				const description = ${at("[data-issue-description]")};
				if (description === null) return;
				const top = Math.round(description.getBoundingClientRect().top);
				const question = ${at('[data-request-state="pending"]')} !== null;
				const last = places.at(-1);
				if (last?.top !== top || last.question !== question) places.push({ top, question });
			}).observe(document, { subtree: true, childList: true, attributes: true });
		})()`,
	});
	if (from === "the list") {
		await page.goto(`${address}/projects/ATL`);
		await page.click('[data-issue="ATL-44"]');
	} else await page.goto(`${address}/projects/ATL/issues/ATL-44`);
	await expect.poll(() => questions.length, { timeout: 30_000 }).toBeGreaterThan(0);
	// The issue is read: its text waits, or is drawn already.
	await shows(page, `window.__held.size > 0 || ${at("[data-issue-description]")} !== null`);
	return {
		questions,
		limitPasses: () => js(page, "(window.__held.forEach((run) => run()), true)"),
		places: () => js<Place[]>(page, "window.__places"),
	};
}

describe.skipIf(browser === null)("an issue in parts (SHIP-433.2)", () => {
	it.each([
		["page", "light", 1440],
		["page", "dark", 390],
		["pane", "dark", 1440],
		["pane", "light", 390],
	] as const)(
		"puts the question first and the comments last (%s, %s, %i px)",
		async (view, colorScheme, width) => {
			const { page, address } = await openAtlas({ view, colorScheme, width });
			await page.goto(`${address}/projects/ATL/issues/ATL-44`);
			for (const part of PARTS) await page.waitForSelector(part);
			const tops = await js<number[]>(
				page,
				`${JSON.stringify(PARTS)}.map((part) => document.querySelector(part).getBoundingClientRect().top)`,
			);
			expect(tops).toStrictEqual(tops.toSorted((a, b) => a - b));
			expect(await js<string>(page, text('[data-request-state="pending"]'))).toContain(
				"Which one should be the default?",
			);
			// Nothing in it is wider than its column.
			expect(
				await js(
					page,
					`(() => { let e = ${at("[data-issue-body]")}; while (getComputedStyle(e).overflowY !== "auto") e = e.parentElement; return e.scrollWidth <= e.clientWidth; })()`,
				),
			).toBe(true);

			// What waits in a record is on its line while it is folded.
			expect(await js<string>(page, text('[data-record="plan"]'))).toContain("unreviewed");
			expect(
				await js<string>(page, text('[data-record="evidence"] [data-record-warning]')),
			).toContain("1 failed");
			expect(await js(page, `${at("[data-plan-approve]")} === null`)).toBe(true);
			await accessible(page, "folded");

			// Review only opens the plan: approving is under its text.
			await page.click("[data-record-review]");
			await page.waitForSelector("[data-plan-approve]", { state: "visible" });
			expect(await js(page, `${at("[data-plan-confirm]")} === null`)).toBe(true);
			for (const name of ["notes", "git", "evidence"]) await openRecord(page, name);
			await accessible(page, "every record open");

			// However long the issue is, only its own column scrolls: a link to a part never moves the header away.
			for (const part of ["[data-records]", "[data-comments]"]) {
				await js(page, `(${at(part)}.scrollIntoView(), true)`);
				expect(await js(page, "document.scrollingElement.scrollTop"), part).toBe(0);
			}
			expect(await js(page, "document.scrollingElement.scrollHeight <= innerHeight")).toBe(true);
		},
	);

	it.each([
		["page", "its address"],
		["page", "the list"],
		["pane", "its address"],
		["pane", "the list"],
	] as const)(
		"draws the description where it stays, under a question that is read after it (%s, from %s)",
		async (view, from) => {
			const { page, address } = await openAtlas({ view });
			const { questions, places } = await openWithoutQuestions(page, address, from);
			for (const route of questions) await route.continue();
			for (const part of PARTS) await page.waitForSelector(part);
			expect(await places()).toStrictEqual([{ top: expect.any(Number), question: true }]);
		},
	);

	it.each(["is slow", "fails"])(
		"draws the text without the question once its limit passes, when the read %s",
		async (how) => {
			const { page, address } = await openAtlas();
			const { questions, limitPasses, places } = await openWithoutQuestions(
				page,
				address,
				"its address",
			);
			if (how === "fails") await questions[0]?.abort();
			expect(await places()).toStrictEqual([]);
			expect(await js<string>(page, text("[data-issue-page] h1"))).toContain("Expire share links");
			await limitPasses();
			await page.waitForSelector("[data-issue-description]");
			await page.waitForSelector("[data-comments]");
			expect(await places()).toStrictEqual([{ top: expect.any(Number), question: false }]);
			if (how === "fails") return;
			// It still comes under the title once it is read.
			for (const route of questions) await route.continue();
			await page.waitForSelector('[data-request-state="pending"]');
		},
	);

	it("shows only the actions of an issue with nothing in it", async () => {
		const { page, address, as } = await openAtlas({ full: false });
		as("dana", ["issue", "create", "--title", "A new issue"]);
		await page.goto(`${address}/projects/ATL/issues/ATL-44`);
		await page.waitForSelector("[data-comments]");
		await page.waitForSelector("[data-issue-page] [data-edit]");
		for (const part of PARTS.slice(1, 8)) {
			// The description's part is only the place to start one (SHIP-427).
			if (part === "[data-issue-description]") continue;
			expect(await js(page, `${at(part)} === null`), part).toBe(true);
		}
		expect(await js<string>(page, text("[data-issue-body]"))).toMatch(
			/^Add a descriptionAdd a criterionAdd a Definition of Done itemWrite a planAdd a noteWrite a summaryLink a branch, commit or PRComments\s*Comment/,
		);
	});

	it("opens a folded record for a link to a place in it, from the page and from an address", async () => {
		const { page, address } = await openAtlas();
		const issue = `${address}/projects/ATL/issues/ATL-44`;
		const inView = (id: string): string =>
			`(() => { const box = document.getElementById(${JSON.stringify(id)})?.getBoundingClientRect(); return box !== undefined && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight; })()`;
		for (const [hash, record] of [
			["plan-review", "plan"],
			["evidence-AC-3", "evidence"],
			["md-risks", "plan"],
			["md-notes", "notes"],
		] as const) {
			await page.goto("about:blank");
			await page.goto(`${issue}#${hash}`);
			await shows(page, `${at(`[data-record="${record}"]`)}?.dataset.recordOpen === "true"`);
			// A section's own heading is its line; every other place is in view and has focus.
			if (hash !== "md-notes") {
				await shows(page, inView(hash));
				await shows(page, `document.activeElement?.id === "${hash}"`);
			}
		}

		await page.goto("about:blank");
		await page.goto(issue);
		// A criterion's mark leads to its evidence.
		await page.click('[data-evidence-mark="failed"]');
		await shows(page, inView("evidence-AC-3"));
		// A heading's own link is a step Back undoes, and the page stays.
		await openRecord(page, "plan");
		await page.click('[data-record-content="plan"] a[href="#md-risks"]');
		await shows(page, `location.hash === "#md-risks"`);
		await page.goBack();
		await shows(page, `location.hash === "" && document.querySelector("[data-issue-page]")`);
		// The browser's find reaches a record that was opened once.
		await page.click('[data-record-toggle="evidence"]');
		await shows(
			page,
			`${at('[data-record-content="evidence"]')}.getAttribute("hidden") === "until-found"`,
		);
		await js(
			page,
			`${at('[data-record-content="evidence"]')}.dispatchEvent(new Event("beforematch"))`,
		);
		await shows(page, `${at('[data-record="evidence"]')}.dataset.recordOpen === "true"`);
	});

	it("moves nothing the person reads while an agent writes", async () => {
		const { page, address, as } = await openAtlas({ height: 500 });
		await page.goto(`${address}/projects/ATL/issues/ATL-44`);
		await openRecord(page, "plan");
		await page.focus('[data-record-toggle="plan"]');
		await js(page, `${at('[data-record="plan"]')}.scrollIntoView({ block: "start" })`);
		await js(page, "window.__sameDocument = true");
		const top = `Math.round(${at('[data-record="plan"]')}.getBoundingClientRect().top)`;
		await js(page, `${at("[data-plan-approve]")}.__kept = true`);
		const before = await js<number>(page, top);

		// Under what is read, and above it.
		as("agent-1", [
			"issue",
			"evidence",
			"ATL-44",
			"--ac",
			"AC-2",
			"--passed",
			"--source",
			"by hand",
		]);
		as("agent-1", ["issue", "comment", "ATL-44", "The page for an expired link works."]);
		await showsLive(
			page,
			`${text("[data-comments]")}.includes("The page for an expired link works.")`,
		);
		as("agent-1", [
			"execution",
			"progress",
			"ATL-44",
			"--phase",
			"testing",
			"--summary",
			"Two of three pass.\n\nThe third needs an answer.",
		]);
		await showsLive(page, `${text("[data-agent-work]")}.includes("Two of three pass.")`);

		expect(await js(page, `${at('[data-record="plan"]')}.dataset.recordOpen`)).toBe("true");
		expect(await js(page, `document.activeElement?.dataset.recordToggle`)).toBe("plan");
		expect(await js(page, `${at("[data-plan-approve]")}.__kept === true`)).toBe(true);
		expect(await js(page, "window.__sameDocument")).toBe(true);
		expect(Math.abs((await js<number>(page, top)) - before)).toBeLessThanOrEqual(2);
	});

	it("chooses an answer by its number, and sends it only from Send, which names it", async () => {
		const { page, address, atlas } = await openAtlas();
		const requests = join(atlas, ".shipfr", "requests");
		const request = readdirSync(requests).find((name) => name.endsWith(".md")) ?? "";
		const answered = (): boolean =>
			/answered/.test(readFileSync(join(requests, request), "utf8")) ||
			filesOf(requests).length > 1;
		await page.goto(`${address}/projects/ATL/issues/ATL-44`);
		await page.waitForSelector("[data-request-option]");

		// In a field and in a menu a digit is only typed.
		await page.click("[data-edit-title-text]");
		await page.keyboard.type("2");
		expect(await js(page, chosen)).toBeNull();
		await page.keyboard.press("Escape");
		await page.click("[data-issue-page] [data-edit=priority]");
		await page.waitForSelector("[data-priority-option]");
		await page.keyboard.press("2");
		expect(await js(page, chosen)).toBeNull();
		await page.keyboard.press("Escape");
		await shows(page, `${at("[data-priority-option]")} === null`);

		// 2 chooses, Send says what goes, and Esc takes the choice back before it leaves the page.
		await page.focus("[data-issue-page-body]");
		await page.keyboard.press("2");
		await shows(page, `${chosen} === "30d"`);
		await shows(page, `document.activeElement?.textContent.trim() === "Send: After 30 days"`);
		await accessible(page, "a choice");
		await page.keyboard.press("Escape");
		await shows(page, `${chosen} === null`);
		expect(page.url()).toContain("/issues/ATL-44");
		// A number with no option does nothing.
		await page.keyboard.press("9");
		expect(await js(page, chosen)).toBeNull();
		expect(answered()).toBe(false);

		await page.keyboard.press("1");
		await shows(page, `document.activeElement?.textContent.trim() === "Send: After 7 days"`);
		await page.keyboard.press("Enter");
		await shows(page, `${at('[data-request-state="pending"]')} === null`);
		await shows(page, `${at('[data-record="questions"]')} !== null`);
		expect(answered()).toBe(true);
		await openRecord(page, "questions");
		expect(await js<string>(page, text('[data-record="questions"]'))).toContain("After 7 days");
	});

	it("never sends from the list beside the pane, and takes no key where nothing may be written", async () => {
		const { page, address, atlas, as } = await openAtlas({ view: "pane" });
		await page.click('[data-issue="ATL-44"]');
		await page.waitForSelector("[data-request-option]");
		await page.focus('[data-issue="ATL-44"]');
		let sent = 0;
		page.on("request", (request) => {
			if (request.url().includes("answerRequest")) sent += 1;
		});
		await page.keyboard.press("2");
		await shows(page, `${chosen} === "30d"`);
		expect(await js(page, `document.activeElement?.closest("[data-issue]")?.dataset.issue`)).toBe(
			"ATL-44",
		);
		await page.keyboard.press("Enter");
		await page.keyboard.press("Escape");
		await shows(page, `${chosen} === null`);
		await page.keyboard.press("Escape");
		await shows(page, `${at("[data-open-issue]")} === null`);

		// A project with a live claim is never archived.
		as("agent-1", ["issue", "release", "ATL-44"]);
		as("dana", ["project", "archive", "ATL"]);
		await page.goto(`${address}/projects/ATL/issues/ATL-44`);
		await page.waitForSelector("[data-request-state=pending]");
		await page.keyboard.press("2");
		expect(await js(page, chosen)).toBeNull();
		expect(sent).toBe(0);
		expect(existsSync(atlas)).toBe(true);
	});

	it("keeps the page when one record can't be read, and says so on its line", async () => {
		const { page, address, atlas } = await openAtlas();
		const evidence = join(atlas, ".shipfr", "evidence");
		for (const name of readdirSync(evidence)) {
			if (name.endsWith(".md")) writeFileSync(join(evidence, name), "not a record\n");
		}
		await page.goto(`${address}/projects/ATL/issues/ATL-44`);
		await page.waitForSelector('[data-record="evidence"] [data-record-warning]');
		expect(await js<string>(page, text("[data-comments]"))).toContain(
			"Can we keep old links working?",
		);
	});
});
