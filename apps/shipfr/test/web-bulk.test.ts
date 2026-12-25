import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, IssueDetail, WebOpen } from "@shipfr/contracts";
import type { Browser, ConsoleMessage, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, forgetPlaces, js, shows } from "./web-harness.ts";

// SHIP-337.10: picking many issues in the list and the board and changing them together (ADR 0031's bulk edit), in a
// real browser (web-harness.ts) against the built binary and web build. X, Shift and an arrow, Shift-click, the boxes,
// Mod+A and Esc pick; the bar and S, P and A open the palette at the selection's choices; the change applies at once
// with the revisions the page holds, and an issue changed since fails alone, with Retry failed. The epic, cycle and
// release filters are the URL's, IssueQuery's `cycle=current` included.

interface Opened {
	readonly m: Machine;
	readonly atlas: string;
	readonly origin: string;
	readonly page: Page;
	readonly errors: () => string[];
}

/** Atlas, its service and a signed-in page on its issues as the list. */
async function openAtlas(
	options: {
		colorScheme?: "light" | "dark";
		setup?: (run: (...args: string[]) => void) => void;
	} = {},
): Promise<Opened> {
	const m = machine();
	const atlas = m.project("atlas");
	const run = (...args: string[]): void => {
		const out = shipfr(args, atlas, m);
		if (out.code !== 0) throw new Error(`${args.join(" ")}: ${out.stdout}${out.stderr}`);
	};
	run("project", "add");
	options.setup?.(run);
	await startService(m);
	const launched = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
	) as Envelope<WebOpen>;
	if (!launched.ok) throw new Error(JSON.stringify(launched.error));
	const context = await (browser as Browser).newContext({
		viewport: { width: 1440, height: 900 },
		colorScheme: options.colorScheme ?? "light",
	});
	onTestFinished(() => context.close());
	const page = await context.newPage();
	const logged: string[] = [];
	page.on("console", (message: ConsoleMessage) => {
		if (message.type() === "error") logged.push(message.text());
	});
	page.on("pageerror", (error) => logged.push(error.message));
	await page.goto(launched.data.url);
	await page.waitForSelector('[data-issue="ATL-42"]');
	return { m, atlas, origin: new URL(page.url()).origin, page, errors: () => [...logged] };
}

/** The CLI's view of an issue. */
function show(m: Machine, atlas: string, ref: string): IssueDetail {
	const out = JSON.parse(shipfr(["issue", "show", ref, "--json"], atlas, m).stdout) as Envelope<{
		issue: IssueDetail;
	}>;
	if (!out.ok) throw new Error(JSON.stringify(out.error));
	return out.data.issue;
}

const ROWS = `[...document.querySelectorAll("[data-issue-list] [data-issue]")].map((row) => row.dataset.issue)`;
const PICKED = `[...document.querySelectorAll("[data-issue-list] [data-issue][data-picked]")].map((row) => row.dataset.issue)`;
const COUNT = `(document.querySelector("[data-selection-count]")?.textContent ?? null)`;

async function picks(page: Page, refs: readonly string[]): Promise<void> {
	await shows(page, `${PICKED}.join() === ${JSON.stringify(refs.join())}`);
	await shows(
		page,
		refs.length === 0
			? `document.querySelector("[data-selection-bar]") === null`
			: `${COUNT} === ${JSON.stringify(`${refs.length} selected`)}`,
	);
}

/** Fails with axe's own words when the page has a serious or critical violation. */
async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

/** Waits two frames: long enough for a key's palette request to have opened the palette, if it did. */
const settled = `new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`;

/** A day from today, as `YYYY-MM-DD`: the service judges a cycle's phase by its own (real) clock. */
const day = (offset: number): string =>
	new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(browser === null)("picking issues and changing them together (SHIP-337.10)", () => {
	it("picks by keyboard and pointer in the list and the board, and Esc clears", async () => {
		const { page, origin, errors } = await openAtlas();
		const order = await js<string[]>(page, ROWS);
		expect(order.length).toBe(5);

		// X picks the focused row; Shift and ↓ picks on from it, and the bar counts them.
		await page.focus(`[data-issue="${order[0]}"]`);
		await page.keyboard.press("x");
		await picks(page, [order[0] as string]);
		await page.keyboard.press("Shift+ArrowDown");
		await picks(page, order.slice(0, 2));
		expect(await js<string | null>(page, `document.activeElement?.dataset.issue ?? null`)).toBe(
			order[1],
		);
		// Shift-click picks from the anchor to the row, and opens nothing.
		await page.click(`[data-issue="${order[3]}"]`, { modifiers: ["Shift"] });
		await picks(page, order.slice(0, 4));
		expect(new URL(page.url()).pathname).toBe("/projects/ATL");
		// A row's box picks it too.
		await page.click(`[data-row="${order[4]}"] [data-pick]`);
		await picks(page, order);
		await page.click(`[data-row="${order[1]}"] [data-pick]`);
		await picks(page, [order[0], order[2], order[3], order[4]] as string[]);
		// Esc clears; Mod+A picks every issue in view; the bar's Clear clears.
		await page.keyboard.press("Escape");
		await picks(page, []);
		await page.keyboard.press("ControlOrMeta+a");
		await picks(page, order);
		await page.click("[data-selection-clear]");
		await picks(page, []);

		// A filter narrows the selection to what stays in view.
		await page.keyboard.press("ControlOrMeta+a");
		await picks(page, order);
		await page.goto(`${origin}/projects/ATL?state=todo`);
		await page.waitForSelector("[data-issue-filter]");
		const todo = await js<string[]>(page, ROWS);
		await page.keyboard.press("ControlOrMeta+a");
		await picks(page, todo);
		await forgetPlaces(page);
		await page.goto(`${origin}/projects/ATL`);
		await page.waitForSelector('[data-issue="ATL-41"]');

		// The board: X, Shift-click across columns (column by column), Mod+A and Esc.
		await page.click('[data-layout="board"]');
		await page.waitForSelector("[data-issue-board]");
		const cards = await js<string[]>(page, ROWS);
		await page.focus(`[data-issue="${cards[0]}"]`);
		await page.keyboard.press("x");
		await picks(page, [cards[0] as string]);
		await page.click(`[data-issue="${cards[2]}"]`, { modifiers: ["Shift"] });
		await picks(page, cards.slice(0, 3));
		await page.click(`[data-card="${cards[4]}"] [data-pick]`);
		await picks(page, [...cards.slice(0, 3), cards[4] as string]);
		await page.keyboard.press("Escape");
		await picks(page, []);
		await page.focus(`[data-issue="${cards[0]}"]`);
		await page.keyboard.press("ControlOrMeta+a");
		await picks(page, cards);
		await page.keyboard.press("Escape");
		await picks(page, []);
		expect(errors()).toStrictEqual([]);
	});

	it("applies a change at once, and an issue changed since fails alone with Retry failed", async () => {
		const { m, atlas, page, errors } = await openAtlas();
		const stale = "ATL-43";
		let first = true;
		await page.route("**/v1/bulkEditIssues", async (route) => {
			// Between the page's read and its write, another client changes one issue.
			if (first) {
				first = false;
				expect(shipfr(["issue", "edit", stale, "--add-label", "ui"], atlas, m).code).toBe(0);
			}
			await route.continue();
		});
		for (const ref of ["ATL-42", stale, "ATL-9"]) {
			await page.focus(`[data-issue="${ref}"]`);
			await page.keyboard.press("x");
		}
		await shows(page, `${COUNT} === "3 selected"`);
		// P opens the palette at the selection's priorities.
		await page.keyboard.press("p");
		await shows(
			page,
			`document.querySelector('[role="dialog"]')?.textContent.includes("Change priority of 3 issues") === true`,
		);
		await page.keyboard.type("Low");
		await page.keyboard.press("Enter");

		await shows(page, `document.querySelector('[data-bulk-notice="failed"]') !== null`);
		const notice = await js<string>(
			page,
			`document.querySelector("[data-bulk-notice]").textContent`,
		);
		expect(notice).toContain("Set priority to Low: Changed 2 of 3 issues. 1 failed.");
		expect(
			await js<string>(
				page,
				`document.querySelector('[data-bulk-failure="${stale}"]').textContent`,
			),
		).toBe(`${stale} changed since this page read it.`);
		expect(show(m, atlas, "ATL-42").priority).toBe("low");
		expect(show(m, atlas, "ATL-9").priority).toBe("low");
		expect(show(m, atlas, stale).priority).toBeNull();
		expect(show(m, atlas, stale).labels).toContain("ui");
		// The selection stays, so another change can follow.
		await shows(page, `${COUNT} === "3 selected"`);

		// Retry failed reads the project again first; when that read fails, it says so and keeps the issue to retry.
		await page.route("**/v1/listIssues", (route) => route.abort());
		await page.click("[data-bulk-retry]");
		await shows(
			page,
			`document.querySelector('[data-bulk-refused]')?.textContent.includes("couldn't read this project's issues again") === true`,
		);
		expect(
			await js<string | null>(page, `document.querySelector("[data-bulk-failure]")`),
		).toBeNull();
		await page.unroute("**/v1/listIssues");
		await page.click("[data-bulk-retry]");
		await shows(page, `document.querySelector('[data-bulk-notice="done"]') !== null`);
		expect(
			await js<string>(page, `document.querySelector("[data-bulk-notice]").textContent`),
		).toContain("Set priority to Low: Changed 1 issue.");
		expect(show(m, atlas, stale).priority).toBe("low");
		expect(show(m, atlas, stale).labels).toContain("ui");

		// The bar's Status: every picked issue's workflow decides for it; ATL-9 is in Review already. While it is on its
		// way, S opens nothing and the palette offers no change to the selection: it would be dropped.
		let letThrough: () => void = () => undefined;
		const held = new Promise<void>((resolve) => {
			letThrough = resolve;
		});
		await page.route("**/v1/bulkEditIssues", async (route) => {
			await held;
			await route.continue();
		});
		await page.click('[data-selection-field="status"]');
		await shows(
			page,
			`document.querySelector('[role="dialog"]')?.textContent.includes("Change status of 3 issues") === true`,
		);
		await page.keyboard.type("Review");
		await page.keyboard.press("Enter");
		await shows(page, `document.querySelector('[data-bulk-notice="pending"]') !== null`);
		// The notice shows as the palette starts closing; S waits until it has gone, as a person sees it go. Else the
		// check below can find the closing palette, which isn't open (the app's keys pass it by, shortcuts.ts OPEN_LAYER),
		// and S opened nothing (SHIP-382).
		await shows(page, `document.querySelector('[role="dialog"]') === null`);
		await page.focus('[data-issue="ATL-42"]');
		await page.keyboard.press("s");
		await js(page, settled);
		expect(await js<boolean>(page, `document.querySelector('[role="dialog"]') === null`)).toBe(
			true,
		);
		await page.keyboard.press("ControlOrMeta+k");
		await page.waitForSelector('[role="dialog"]');
		await page.keyboard.type("status");
		await js(page, settled);
		expect(
			await js<string>(page, `document.querySelector('[role="dialog"]').textContent`),
		).not.toContain("selected issues");
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector('[role="dialog"]') === null`);
		letThrough();
		await shows(
			page,
			`document.querySelector('[data-bulk-notice="done"]')?.textContent.includes("Change status to Review") === true`,
		);
		expect(
			await js<string>(page, `document.querySelector("[data-bulk-notice]").textContent`),
		).toContain("Changed 2 of 3 issues. 1 already had it.");
		expect(show(m, atlas, "ATL-42").status).toBe("review");
		expect(show(m, atlas, stale).status).toBe("review");
		// The stale item's 409, and the read this test aborted.
		expect(
			errors().filter((each) => !each.includes("409") && !each.includes("net::ERR_FAILED")),
		).toStrictEqual([]);
	});

	it("keeps the epic, cycle and release filters in the URL, with IssueQuery's values", async () => {
		const { m, atlas, page, origin, errors } = await openAtlas({
			setup: (run) => {
				run("epic", "create", "--title", "Sign-in");
				run("cycle", "create", "--starts", day(-3), "--ends", day(3));
				run("release", "create", "0.2.0");
				run(
					"issue",
					"edit",
					"ATL-42",
					"--epic",
					"epic-1",
					"--cycle",
					"cycle-1",
					"--release",
					"0.2.0",
				);
			},
		});
		for (const search of [
			"?epic=epic-1",
			"?cycle=current",
			"?cycle=cycle-1",
			"?release=0.2.0",
			"?release=release-1",
		]) {
			await page.goto(`${origin}/projects/ATL${search}`);
			await shows(page, `${ROWS}.join() === "ATL-42"`);
		}
		await page.goto(`${origin}/projects/ATL?epic=none`);
		await shows(page, `${ROWS}.length === 4 && !${ROWS}.includes("ATL-42")`);
		// Chosen in the filter, the current cycle goes in the URL as `current`.
		await forgetPlaces(page);
		await page.goto(`${origin}/projects/ATL`);
		await page.waitForSelector("[data-issue-filter]");
		await page.click("[data-issue-filter]");
		await page.hover('[data-filter-field="cycles"]');
		await page.click('[data-filter-value="cycles:current"]');
		await shows(page, `location.search === "?cycle=current"`);
		await shows(page, `${ROWS}.join() === "ATL-42"`);

		// Two cycles holding today (an overlap made by hand): `current` names neither, as `issue list --cycle current`
		// fails with cycle.overlap. The list keeps nothing, and the chip and the empty list say why.
		const cycles = join(atlas, ".shipfr", "cycles");
		const first = readFileSync(join(cycles, "cycle-1.md"), "utf8");
		writeFileSync(
			join(cycles, "cycle-2.md"),
			first
				.replace(/^uid: .*$/m, 'uid: "019b3fa1-2ce8-7000-8000-0000000c0002"')
				.replace(/^id: .*$/m, 'id: "cycle-2"'),
		);
		expect(shipfr(["issue", "list", "--cycle", "current", "--json"], atlas, m).code).not.toBe(0);
		await page.goto(`${origin}/projects/ATL?cycle=current`);
		await shows(
			page,
			`document.querySelector("[data-filter-why]")?.textContent === "No cycle is current: cycle-1 and cycle-2 both hold today, as their dates overlap."`,
		);
		expect(await js<string[]>(page, ROWS)).toStrictEqual([]);
		expect(
			await js<string>(page, `document.querySelector('[data-filter-chip="cycles"]').textContent`),
		).toBe("Cycle: Current cycle (cycle-1 and cycle-2 overlap)");
		// None holding today: the same, and it says there is no current cycle.
		rmSync(join(cycles, "cycle-2.md"));
		writeFileSync(
			join(cycles, "cycle-1.md"),
			first
				.replace(/^starts: .*$/m, `starts: "${day(5)}"`)
				.replace(/^ends: .*$/m, `ends: "${day(9)}"`),
		);
		await page.goto(`${origin}/projects/ATL?cycle=current`);
		await shows(
			page,
			`document.querySelector("[data-filter-why]")?.textContent === "No cycle is current: none holds today."`,
		);
		expect(await js<string[]>(page, ROWS)).toStrictEqual([]);
		expect(
			await js<string>(page, `document.querySelector('[data-filter-chip="cycles"]').textContent`),
		).toBe("Cycle: Current cycle (none today)");
		expect(errors()).toStrictEqual([]);
	});

	it("moves focus to the list when a change takes the picked issues out of the filter", async () => {
		const { page, origin, errors } = await openAtlas();
		await page.goto(`${origin}/projects/ATL?state=todo`);
		await page.waitForSelector("[data-issue-filter]");
		const todo = await js<string[]>(page, ROWS);
		const [kept, ...moved] = todo;
		expect(moved.length).toBeGreaterThan(0);
		for (const ref of moved) {
			await page.focus(`[data-issue="${ref}"]`);
			await page.keyboard.press("x");
		}
		await shows(page, `${COUNT} === "${moved.length} selected"`);
		await page.click('[data-selection-field="status"]');
		await page.waitForSelector('[role="dialog"]');
		await page.keyboard.type("Review");
		await page.keyboard.press("Enter");
		// They leave the filter, the selection with them, and the bar: focus goes to the list, not the page.
		await shows(page, `document.querySelector("[data-selection-bar]") === null`);
		await shows(page, `document.activeElement?.dataset.issue === ${JSON.stringify(kept)}`);
		expect(errors()).toStrictEqual([]);
	});

	it.each(["light", "dark"] as const)(
		"has no serious or critical axe violations with a selection, the bar and a failure notice, at 1440 and 820 px, in %s",
		async (colorScheme) => {
			const { m, atlas, page, errors } = await openAtlas({ colorScheme });
			let first = true;
			await page.route("**/v1/bulkEditIssues", async (route) => {
				if (first) {
					first = false;
					expect(shipfr(["issue", "edit", "ATL-43", "--add-label", "ui"], atlas, m).code).toBe(0);
				}
				await route.continue();
			});
			for (const ref of ["ATL-42", "ATL-43"]) {
				await page.focus(`[data-issue="${ref}"]`);
				await page.keyboard.press("x");
			}
			await shows(page, `${COUNT} === "2 selected"`);
			await accessible(page, "list with a selection");
			await page.click('[data-selection-field="priority"]');
			await shows(page, `document.querySelector('[role="dialog"]') !== null`);
			await accessible(page, "palette at the selection's priorities");
			await page.keyboard.type("High");
			await page.keyboard.press("Enter");
			await shows(page, `document.querySelector('[data-bulk-notice="failed"]') !== null`);
			await accessible(page, "failure notice");

			await page.setViewportSize({ width: 820, height: 900 });
			await shows(
				page,
				`(() => { const bar = document.querySelector('[role="toolbar"]'); return bar !== null && bar.scrollWidth <= bar.clientWidth; })()`,
			);
			await accessible(page, "820 px, list");
			await page.click('[data-layout="board"]');
			await page.waitForSelector("[data-issue-board]");
			await shows(page, `${COUNT} === "2 selected"`);
			await accessible(page, "820 px, board");
			expect(errors().filter((each) => !each.includes("409"))).toStrictEqual([]);
		},
	);
});
