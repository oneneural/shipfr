import { readdirSync, rmSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { createServiceClient } from "@shipfr/client";
import type { Envelope, MilestoneList, ServiceEvent, WebOpen } from "@shipfr/contracts";
import type { Browser, BrowserContextOptions, ConsoleMessage, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { type Machine, serviceFiles, shipfr, startService, until } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-347.2: the milestones page as the order of work, in a real browser (web-harness.ts), against the built binary and
// web build. Open milestones come first, numbered by their place, with done ones apart; a drag, the keys and the row's
// menu send what `milestone rank` sends. The project has done milestones before, between and after its open ones, so
// every move here proves the row lands where it was put among the rows on screen. No file event is waited for.

/** Chrome's own console line for a refusal's HTTP status, which no page code can stop. */
const refusedStatus = (text: string): boolean =>
	/the server responded with a status of 4\d\d/.test(text) || text.includes("ERR_");

interface Opened {
	readonly m: Machine;
	readonly atlas: string;
	readonly run: (...args: string[]) => void;
	readonly open: (
		options?: BrowserContextOptions & { live?: boolean; path?: string },
	) => Promise<Page>;
	readonly errors: () => string[];
	/** Every milestone as `shipfr milestone list` orders them. */
	readonly cli: () => string;
}

/** m-1 done, m-2 open, m-3 done, m-4 open, m-5 open, m-6 done, m-7 open: open ones are m-2, m-4, m-5, m-7. */
const START = "m-1,m-2,m-3,m-4,m-5,m-6,m-7";
const DONE = ["m-1", "m-3", "m-6"];

async function openAtlas(): Promise<Opened> {
	const m = machine();
	const atlas = m.project("atlas");
	const run = (...args: string[]): void => {
		const out = shipfr(args, atlas, m);
		if (out.code !== 0) throw new Error(`${args.join(" ")}: ${out.stdout}${out.stderr}`);
	};
	run("project", "add");
	await startService(m);
	for (let n = 1; n <= 7; n += 1) {
		const status = DONE.includes(`m-${n}`) ? "done" : "open";
		run("milestone", "create", "--title", `Stage ${n}`, "--status", status);
	}
	const logged: string[] = [];
	const open: Opened["open"] = async ({ live, path = "/milestones", ...options } = {}) => {
		const launched = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
		) as Envelope<WebOpen>;
		if (!launched.ok) throw new Error(JSON.stringify(launched.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
			...options,
		});
		onTestFinished(() => context.close());
		const page = await context.newPage();
		page.on("console", (message: ConsoleMessage) => {
			if (message.type() === "error") logged.push(message.text());
		});
		page.on("pageerror", (error) => logged.push(error.message));
		// A page that follows no events keeps the order and revisions it read, as one would that a change hasn't reached.
		if (live === false) await page.route("**/v1/events", (route) => route.abort());
		await page.goto(`${new URL(launched.data.url).origin}/projects/ATL${path}`);
		if (path === "/milestones") await page.waitForSelector("[data-milestone-row]");
		return page;
	};
	const cli = (): string => {
		const out = JSON.parse(
			shipfr(["milestone", "list", "--json"], atlas, m).stdout,
		) as Envelope<MilestoneList>;
		if (!out.ok) throw new Error(JSON.stringify(out.error));
		return out.data.milestones.map((milestone) => milestone.id).join();
	};
	return { m, atlas, run, open, errors: () => [...logged], cli };
}

const rowsOf = (part: "open" | "done"): string =>
	`[...document.querySelectorAll("[data-milestone-${part}] [data-milestone-row]")].map((row) => row.dataset.milestoneRow).join()`;
const showsOpen = (page: Page, order: string): Promise<void> =>
	shows(page, `${rowsOf("open")} === ${JSON.stringify(order)}`);
const focused = `document.activeElement?.dataset.milestoneRow`;
const announced = `document.querySelector("[data-order-announce]").textContent`;
const notice = `(document.querySelector("[data-order-notice]")?.textContent ?? "")`;
const current = `[...document.querySelectorAll("[data-milestone-current]")].map((mark) => mark.closest("[data-milestone-row]").dataset.milestoneRow).join()`;
const places = `[...document.querySelectorAll("[data-milestone-open] [data-milestone-place]")].map((place) => place.textContent).join()`;

/** Drags the milestone `from` with the mouse to `y` pixels below the top of `over`, in steps, and lets go. */
async function drag(page: Page, from: string, over: string, y: number): Promise<void> {
	const box = async (ref: string) => {
		const found = await page.locator(`[data-milestone-row="${ref}"]`).boundingBox();
		if (found === null) throw new Error(`no row ${ref}`);
		return found;
	};
	const start = await box(from);
	const target = await box(over);
	await page.mouse.move(start.x + 200, start.y + start.height / 2);
	await page.mouse.down();
	await page.mouse.move(start.x + 200, target.y + y, { steps: 8 });
	await page.mouse.up();
}

async function pickMove(page: Page, ref: string, move: string): Promise<void> {
	await page.click(`[data-row="${ref}"] [data-milestone-menu]`);
	await page.click(`[data-milestone-move="${move}"]`);
}

/** The service's change events from now on, as `@shipfr/client` follows them. */
async function changes(m: Machine) {
	const record = serviceFiles(m).read();
	if (record === null) throw new Error("no service running");
	const client = createServiceClient({ address: record.address, token: record.token });
	const events: ServiceEvent[] = [];
	const controller = new AbortController();
	onTestFinished(() => controller.abort());
	void client.subscribe({ onEvent: (event) => events.push(event), signal: controller.signal });
	await until(() => events.some((event) => event.type === "ready"));
	return () =>
		events.filter((e): e is Extract<ServiceEvent, { type: "change" }> => e.type === "change");
}

describe.skipIf(browser === null)("the milestones page as the order of work (SHIP-347.2)", () => {
	it("shows open ones first by place, the current one marked and done ones apart, from one read", async () => {
		const { open, run, errors } = await openAtlas();
		const page = await open();
		await showsOpen(page, "m-2,m-4,m-5,m-7");
		expect(await js<string>(page, rowsOf("done"))).toBe("m-1,m-3,m-6");
		expect(await js<string>(page, places)).toBe("1,2,3,4");
		expect(await js<string>(page, current)).toBe("m-2");

		// The page loads no more than it did: one read of the milestones, and none of a single one.
		const reads: string[] = [];
		page.on("request", (request) => {
			if (/\/v1\/\w*Milestones?$/.test(request.url()))
				reads.push(request.url().replace(/.*\//, ""));
		});
		await page.reload();
		await showsOpen(page, "m-2,m-4,m-5,m-7");
		await page.waitForLoadState("load");
		expect(reads).toStrictEqual(["listMilestones"]);

		// Live: the current one is done, so the next takes its place and its number.
		run("milestone", "edit", "m-2", "--status", "done");
		await showsOpen(page, "m-4,m-5,m-7");
		expect(await js<string>(page, current)).toBe("m-4");
		expect(await js<string>(page, places)).toBe("1,2,3");
		expect(await js<string>(page, rowsOf("done"))).toBe("m-1,m-2,m-3,m-6");

		// More than five done start closed, and open from the keyboard.
		run("milestone", "edit", "m-4", "--status", "done");
		run("milestone", "edit", "m-5", "--status", "done");
		await showsOpen(page, "m-7");
		await page.reload();
		await showsOpen(page, "m-7");
		const toggle = `document.querySelector("[data-done-toggle]")`;
		expect(await js<string>(page, `${toggle}.getAttribute("aria-expanded")`)).toBe("false");
		expect(await js<string>(page, `${toggle}.textContent`)).toBe("Done6");
		expect(await js<string>(page, rowsOf("done"))).toBe("");
		await page.focus("[data-done-toggle]");
		await page.keyboard.press("Enter");
		await shows(page, `${rowsOf("done")} === "m-1,m-2,m-3,m-4,m-5,m-6"`);
		// One open milestone has nowhere to go: no menu.
		expect(
			await js<boolean>(page, `document.querySelector("[data-milestone-menu]") === null`),
		).toBe(true);
		expect(errors()).toStrictEqual([]);
	});

	it("drags a milestone where it is dropped, past done ones, and it stays there: a reload, another browser, the CLI", async () => {
		const { m, open, errors, cli } = await openAtlas();
		const events = await changes(m);
		const first = await open();
		const second = await open();
		expect(cli()).toBe(START);

		// m-7 dropped between m-2 and m-4: before m-4, past the done m-6 it went by.
		await drag(first, "m-7", "m-4", 4);
		await showsOpen(first, "m-2,m-7,m-4,m-5");
		expect(await js<string>(first, announced)).toBe("m-7 moved to 2 of 4 in the order of work.");
		expect(await js<string>(first, focused)).toBe("m-7");
		expect(first.url()).toMatch(/\/milestones$/);
		await until(() => cli() === "m-1,m-2,m-3,m-7,m-4,m-5,m-6");
		await showsOpen(second, "m-2,m-7,m-4,m-5");

		// m-2 dropped between m-4 and m-5: after m-4. The first open one is now m-7.
		await drag(first, "m-2", "m-5", 4);
		await showsOpen(first, "m-7,m-4,m-2,m-5");
		await until(() => cli() === "m-1,m-3,m-7,m-4,m-2,m-5,m-6");
		await showsOpen(second, "m-7,m-4,m-2,m-5");
		expect(await js<string>(second, current)).toBe("m-7");
		await first.reload();
		await showsOpen(first, "m-7,m-4,m-2,m-5");
		expect(await js<string>(first, rowsOf("done"))).toBe("m-1,m-3,m-6");

		// Dropped down among the done ones it is last of the open ones: a drag never marks one done.
		await drag(first, "m-7", "m-3", 20);
		await showsOpen(first, "m-4,m-2,m-5,m-7");
		await until(() => cli() === "m-1,m-3,m-4,m-2,m-5,m-6,m-7");

		// Esc cancels a drag, and a click without one still opens the milestone.
		const sent: string[] = [];
		first.on("request", (request) => {
			if (request.url().endsWith("/v1/rankMilestone")) sent.push(request.url());
		});
		const row = await first.locator('[data-milestone-row="m-5"]').boundingBox();
		if (row === null) throw new Error("no row");
		await first.mouse.move(row.x + 200, row.y + 10);
		await first.mouse.down();
		await first.mouse.move(row.x + 200, row.y - 60, { steps: 6 });
		await shows(first, `document.querySelector("[data-drop]") !== null`);
		await first.keyboard.press("Escape");
		await shows(first, `document.querySelector("[data-drop]") === null`);
		await first.mouse.up();
		await first.click('[data-milestone-row="m-4"]');
		await shows(first, `location.pathname.endsWith("/milestones/m-4")`);
		expect(sent).toStrictEqual([]);

		// Each move changed the project's milestones once, as the local user (ADR 0020).
		await until(() => events().length >= 3);
		expect(
			events().map((e) => [e.kind, e.fields, "actor" in e ? e.actor : undefined]),
		).toStrictEqual(Array(3).fill(["project.edited", ["milestones"], userInfo().username]));
		expect(errors()).toStrictEqual([]);
	});

	it("moves again at once after a move is answered, before the page has drawn the answer (SHIP-487)", async () => {
		const { open, errors, cli } = await openAtlas();
		const page = await open({ live: false });
		let answer = (): void => undefined;
		await page.route("**/v1/rankMilestone", async (route) => {
			const response = await route.fetch();
			await new Promise<void>((resolve) => {
				answer = resolve;
			});
			await route.fulfill({ response });
		});
		// What the query cache tells the page waits for a timer, which comes late on a busy page.
		await js(
			page,
			`(() => {
				const real = window.setTimeout.bind(window);
				let held = null;
				window.setTimeout = (run, ms = 0, ...rest) => held === null || ms > 0 ? real(run, ms, ...rest) : (held.push(run), 0);
				window.holdTimers = () => { held = []; };
				window.letTimersGo = () => { const runs = held; held = null; runs.forEach((run) => real(run)); };
			})()`,
		);
		await page.focus('[data-milestone-row="m-5"]');
		await page.keyboard.press("Alt+ArrowUp");
		await showsOpen(page, "m-2,m-5,m-4,m-7");
		await until(() => cli() === "m-1,m-2,m-3,m-5,m-4,m-6,m-7");
		await js(page, "holdTimers()");
		answer();
		await shows(page, `document.querySelector("[data-save-state]")?.dataset.saveState === "saved"`);
		await page.unroute("**/v1/rankMilestone");
		await page.keyboard.press("Alt+Shift+ArrowDown");
		await js(page, "letTimersGo()");
		await until(() => cli() === "m-1,m-2,m-3,m-4,m-6,m-7,m-5");
		await showsOpen(page, "m-2,m-4,m-7,m-5");
		expect(await js<string>(page, notice)).toBe("");
		expect(errors().filter((text) => !refusedStatus(text))).toStrictEqual([]);
	});

	it("moves with the keys and from the row's menu, and keeps focus", async () => {
		const { open, errors, cli } = await openAtlas();
		const page = await open();
		await page.focus('[data-milestone-row="m-5"]');
		await page.keyboard.press("Alt+ArrowUp");
		await showsOpen(page, "m-2,m-5,m-4,m-7");
		expect(await js<string>(page, focused)).toBe("m-5");
		await page.keyboard.press("Alt+Shift+ArrowDown");
		await showsOpen(page, "m-2,m-4,m-7,m-5");
		// At the bottom already: nothing moves.
		await page.keyboard.press("Alt+ArrowDown");
		await page.keyboard.press("Alt+Shift+ArrowUp");
		await showsOpen(page, "m-5,m-2,m-4,m-7");
		await page.keyboard.press("Alt+ArrowDown");
		await showsOpen(page, "m-2,m-5,m-4,m-7");
		expect(await js<string>(page, announced)).toBe("m-5 moved to 2 of 4 in the order of work.");
		await until(() => cli() === "m-1,m-2,m-5,m-3,m-4,m-6,m-7");
		// The write, its event and the read after it have landed: the row still has focus.
		await page.waitForTimeout(300);
		expect(await js<string>(page, focused)).toBe("m-5");

		// The menu, by keyboard: from the first row there is no way up.
		await page.focus('[data-row="m-2"] [data-milestone-menu]');
		await page.keyboard.press("Enter");
		await page.waitForSelector("[data-milestone-move]");
		expect(
			await js<string>(
				page,
				`[...document.querySelectorAll("[data-milestone-move]")].map((item) => item.dataset.milestoneMove + (item.hasAttribute("data-disabled") ? " off" : "")).join()`,
			),
		).toBe("top off,up off,down,bottom");
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector("[data-milestone-move]") === null`);

		await pickMove(page, "m-2", "bottom");
		await showsOpen(page, "m-5,m-4,m-7,m-2");
		await shows(page, `document.activeElement?.getAttribute("aria-label") === "Move m-2"`);
		await pickMove(page, "m-2", "up");
		await showsOpen(page, "m-5,m-4,m-2,m-7");
		await pickMove(page, "m-7", "top");
		await showsOpen(page, "m-7,m-5,m-4,m-2");
		await pickMove(page, "m-7", "down");
		await showsOpen(page, "m-5,m-7,m-4,m-2");
		await until(
			() =>
				cli()
					.split(",")
					.filter((id) => !DONE.includes(id))
					.join() === "m-5,m-7,m-4,m-2",
		);
		expect(errors()).toStrictEqual([]);
	});

	it("puts a refused move back and says why: moved elsewhere, or its neighbour gone; an archived project offers none", async () => {
		const { atlas, run, open, errors, cli } = await openAtlas();
		const page = await open({ live: false });

		// Moved by the CLI since the page read it: the page's move is not sent over it.
		run("milestone", "rank", "m-5", "--top");
		await page.focus('[data-milestone-row="m-5"]');
		await page.keyboard.press("Alt+ArrowDown");
		await shows(page, `${notice}.includes("m-5 was moved elsewhere since this page showed it")`);
		await showsOpen(page, "m-5,m-2,m-4,m-7");
		expect(await js<string>(page, announced)).toBe("");
		expect(cli()).toBe("m-5,m-1,m-2,m-3,m-4,m-6,m-7");
		await page.click('[data-order-notice] button[aria-label="Dismiss"]');
		await shows(page, `document.querySelector("[data-order-notice]") === null`);
		// The status bar keeps the conflict, and leads to the milestone, not to an issue of that name.
		await page.click("[data-conflicts]");
		await page.waitForSelector("[data-conflict-open]");
		expect(
			await js<string>(page, `document.querySelector("[data-conflict-open]").getAttribute("href")`),
		).toBe("/projects/ATL/milestones/m-5");
		await page.click("[data-conflict-dismiss]");
		await shows(page, `document.querySelector("[data-conflicts]") === null`);

		// Refused by the service: the milestone it would go after is gone.
		const folder = join(atlas, ".shipfr", "milestones");
		const gone = readdirSync(folder).find((name) => name.startsWith("m-4-"));
		if (gone === undefined) throw new Error("no m-4 file");
		rmSync(join(folder, gone));
		await page.focus('[data-milestone-row="m-2"]');
		await page.keyboard.press("Alt+ArrowDown");
		await shows(page, `${notice}.includes("m-2 wasn't moved:")`);
		await showsOpen(page, "m-5,m-2,m-7");
		expect(cli()).toBe("m-5,m-1,m-2,m-3,m-6,m-7");

		// Another field changed under the page: only the revision is stale, so the move goes through.
		run("milestone", "edit", "m-7", "--title", "Stage seven");
		await page.focus('[data-milestone-row="m-7"]');
		await page.keyboard.press("Alt+Shift+ArrowUp");
		await until(() => cli() === "m-7,m-5,m-1,m-2,m-3,m-6");
		await showsOpen(page, "m-7,m-5,m-2");

		run("project", "archive", "ATL");
		const archived = await open();
		await showsOpen(archived, "m-7,m-5,m-2");
		expect(
			await js<boolean>(archived, `document.querySelector("[data-milestone-menu]") === null`),
		).toBe(true);
		await archived.focus('[data-milestone-row="m-5"]');
		await archived.keyboard.press("Alt+ArrowUp");
		await drag(archived, "m-2", "m-7", 4);
		await showsOpen(archived, "m-7,m-5,m-2");
		expect(cli()).toBe("m-7,m-5,m-1,m-2,m-3,m-6");
		expect(errors().filter((line) => !refusedStatus(line))).toStrictEqual([]);
	});

	it("lists milestones in the same order in the filter, the selection's choices and the overview", async () => {
		const { run, open, errors } = await openAtlas();
		run("milestone", "rank", "m-7", "--top");
		run("milestone", "rank", "m-2", "--bottom");
		const work = "m-7,m-4,m-5,m-2";
		const all = `${work},m-1,m-3,m-6`;

		const page = await open({ path: "" });
		await page.waitForSelector('[data-issue="ATL-42"]');
		await page.click("[data-issue-filter]");
		await page.hover('[data-filter-field="milestones"]');
		await page.waitForSelector('[data-filter-value="milestones:m-1"]');
		expect(
			await js<string>(
				page,
				`[...document.querySelectorAll('[data-filter-value^="milestones:m-"]')].map((each) => each.dataset.filterValue.slice(11)).join()`,
			),
		).toBe(all);
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector("[data-filter-field]") === null`);

		await page.focus('[data-issue="ATL-42"]');
		await page.keyboard.press("x");
		await page.keyboard.press("ControlOrMeta+k");
		await page.waitForSelector("[data-palette-input]");
		await page.keyboard.type("Set milestone");
		await page.keyboard.press("Enter");
		const choices = `[...document.querySelectorAll("[data-palette-item]")].flatMap((each) => /milestone:(m-\\d+)$/.exec(each.dataset.paletteItem)?.[1] ?? []).join()`;
		await shows(page, `${choices} === ${JSON.stringify(all)}`);

		const overview = await open({ path: "/overview" });
		await shows(
			overview,
			`[...document.querySelectorAll("[data-goal]")].map((goal) => goal.dataset.goal).join() === ${JSON.stringify(work)}`,
		);
		expect(
			await js<string>(
				overview,
				`[...document.querySelectorAll("[data-milestone-current]")].map((mark) => mark.closest("[data-goal]").dataset.goal).join()`,
			),
		).toBe("m-7");
		expect(errors()).toStrictEqual([]);
	});

	it.each(["light", "dark"] as const)(
		"fits a phone, moves from the menu there, and passes axe at both widths, in %s",
		async (colorScheme) => {
			const { run, open, errors } = await openAtlas();
			run(
				"milestone",
				"edit",
				"m-4",
				"--title",
				"A stage with a title too long for one line of a phone",
			);
			const accessible = async (page: Page, where: string): Promise<void> => {
				const found = await axeViolations(page);
				expect(
					found.map((v) => `${v.impact} ${v.rule} (${v.help}): ${v.targets.join(", ")}`),
					where,
				).toStrictEqual([]);
			};
			const desktop = await open({ colorScheme });
			await accessible(desktop, "desktop");

			const phone = await open({
				colorScheme,
				viewport: { width: 390, height: 844 },
				hasTouch: true,
			});
			await phone.tap('[data-row="m-5"] [data-milestone-menu]');
			await phone.waitForSelector("[data-milestone-move]");
			await accessible(phone, "phone, menu open");
			await phone.tap('[data-milestone-move="top"]');
			await showsOpen(phone, "m-5,m-2,m-4,m-7");
			await accessible(phone, "phone");
			expect(
				await js<string[]>(
					phone,
					`(() => {
						const wide = [...document.querySelectorAll("[data-milestone-list], [data-milestone-row], footer")].filter((each) => each.scrollWidth > each.clientWidth);
						if (document.scrollingElement.scrollWidth > innerWidth) wide.push(document.scrollingElement);
						return wide.map((each) => each.dataset.milestoneRow ?? each.tagName);
					})()`,
				),
			).toStrictEqual([]);
			expect(errors()).toStrictEqual([]);
		},
	);
});
