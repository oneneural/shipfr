// The long list's part of the benchmark (SHIP-410.1): a project of 800 issues, 720 of them Done, and the same project
// with its open issues alone, timed in the installed Google Chrome: the page's load, opening an issue, applying a
// milestone filter and clearing it, on the list and the board. `pnpm bench` runs it last. Alone, for a quick look:
//
//   node apps/shipfr/scripts/bench-long-list.ts [--runs 15] [--layout list|board] [--port 4500] [--bin <bin.js>] [--json]
//
// Each action is timed inside the page, from the click's own time to the first frame painted with its result, and with
// it how long the browser's main thread was busy until the page went still: work put off until after that frame is in
// the second number, so it can't hide.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { type Browser, type CDPSession, chromium, type Page } from "playwright-core";
import {
	DEFAULT_SEED,
	DEV_BIN,
	type FixtureProject,
	LONG_MILESTONE,
	writeLongProjects,
} from "./bench-fixture.ts";

export interface LongListRow {
	readonly layout: "list" | "board";
	readonly action: string;
	/** Which project: every issue kept, or the open ones alone. */
	readonly issues: "all" | "open";
	/** From the click (or the navigation's start) to the first frame painted with the result, in ms. */
	readonly shown: readonly number[];
	/** The main thread's busy time from the click until the page was still, in ms. */
	readonly busy: readonly number[];
}

/** Until the main thread is quiet: under 2 ms of work in each of three looks 40 ms apart, or for 3 s at most. */
export async function still(cdp: CDPSession): Promise<number> {
	let last = await busyMs(cdp);
	const until = performance.now() + 3000;
	for (let quiet = 0; quiet < 3 && performance.now() < until; ) {
		await new Promise((done) => setTimeout(done, 40));
		const now = await busyMs(cdp);
		quiet = now - last < 2 ? quiet + 1 : 0;
		last = now;
	}
	return last;
}

/** The time the page's main thread has spent in tasks, in ms. */
export async function busyMs(cdp: CDPSession): Promise<number> {
	const { metrics } = await cdp.send("Performance.getMetrics");
	return (metrics.find((metric) => metric.name === "TaskDuration")?.value ?? 0) * 1000;
}

/** How long a page may take to show what a step waits for: far above any measure here. */
const SHOWN_WITHIN_MS = 30_000;

/** What the page's own clock gives for a step. A page that never shows it fails the run, naming the step. */
export async function clocked<T>(page: Page, clock: string, step: string): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			const text = `"${step}" didn't show within ${SHOWN_WITHIN_MS / 1000} s at ${page.url()}: does the script still look for what the page has?`;
			reject(new Error(text));
		}, SHOWN_WITHIN_MS);
	});
	try {
		return await Promise.race([page.evaluate(clock) as Promise<T>, late]);
	} finally {
		clearTimeout(timer);
	}
}

/** Arms the page: its next click starts the clock, which stops at the first frame painted once `done` holds. */
function arm(page: Page, done: string): Promise<unknown> {
	return page.evaluate(`(() => {
		globalThis.timedAction = new Promise((resolve) => {
			window.addEventListener("click", (event) => {
				const look = () => requestAnimationFrame(() => {
					if (!(${done})) return look();
					const { port1, port2 } = new MessageChannel();
					port1.onmessage = () => resolve(performance.now() - event.timeStamp);
					port2.postMessage(null);
				});
				look();
			}, { capture: true, once: true });
		});
	})()`);
}

/** Times the four actions on both projects, `runs` times each, the two projects in turn so load falls on both alike. */
export async function measureLongLists(
	browser: Browser,
	address: string,
	projects: { readonly all: FixtureProject; readonly open: FixtureProject },
	runs: number,
	progress: (text: string) => void,
	layouts: readonly ("list" | "board")[] = ["list", "board"],
): Promise<LongListRow[]> {
	const rows = new Map<string, { row: LongListRow; shown: number[]; busy: number[] }>();
	const add = (
		layout: "list" | "board",
		action: string,
		issues: "all" | "open",
		shown: number,
		busy: number,
	): void => {
		const key = `${layout} ${action} ${issues}`;
		let kept = rows.get(key);
		if (kept === undefined) {
			const samples = { shown: [] as number[], busy: [] as number[] };
			kept = { row: { layout, action, issues, ...samples }, ...samples };
			rows.set(key, kept);
		}
		kept.shown.push(shown);
		kept.busy.push(busy);
	};
	for (const layout of layouts) {
		progress(`  long lists: the ${layout}`);
		// The first round warms the service and Chrome, and isn't counted.
		for (let run = -1; run < runs; run++) {
			for (const issues of ["all", "open"] as const) {
				const note = (action: string, shown: number, busy: number): void => {
					if (run >= 0) add(layout, action, issues, shown, busy);
				};
				await measureOnce(browser, address, projects[issues], layout, note);
			}
		}
	}
	return [...rows.values()].map(({ row }) => row);
}

async function measureOnce(
	browser: Browser,
	address: string,
	project: FixtureProject,
	layout: "list" | "board",
	note: (action: string, shown: number, busy: number) => void,
): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	try {
		const cookies: [string, string][] = [["shipfr_issue_view", "pane"]];
		if (layout === "board") cookies.push(["shipfr_issues_layout", "board"]);
		await context.addCookies(cookies.map(([name, value]) => ({ name, value, url: address })));
		const page = await context.newPage();
		const cdp = await context.newCDPSession(page);
		await cdp.send("Performance.enable");
		// The load: from the navigation's start to the first frame painted with issues in it.
		await page.addInitScript(`(() => {
			globalThis.timedLoad = new Promise((resolve) => {
				const look = () => requestAnimationFrame(() => {
					if (document.querySelector("[data-issue]") === null) return look();
					const { port1, port2 } = new MessageChannel();
					port1.onmessage = () => resolve(performance.now());
					port2.postMessage(null);
				});
				look();
			});
		})()`);
		await page.goto(`${address}/projects/${project.key}`);
		const load = await clocked<number>(page, "globalThis.timedLoad", `Load the page, ${layout}`);
		note("Load the page", load, await still(cdp));

		const timed = async (
			action: string,
			done: string,
			click: () => Promise<unknown>,
		): Promise<void> => {
			await arm(page, done);
			const before = await still(cdp);
			await click();
			const shown = await clocked<number>(page, "globalThis.timedAction", `${action}, ${layout}`);
			note(action, shown, (await still(cdp)) - before);
		};
		// An issue opened beside the list, then closed again (not timed).
		const first = page.locator("[data-issue]").nth(2);
		await timed(
			"Open an issue",
			`document.querySelector("aside[aria-label=Issue] h1, aside[aria-label=Issue] h2") !== null`,
			() => first.click({ position: { x: 150, y: 10 } }),
		);
		await page.keyboard.press("Escape");
		await page.locator("aside[aria-label=Issue]").waitFor({ state: "detached" });
		// The milestone filter, from the menu a person uses.
		await page.locator("[data-issue-filter]").click();
		await page.locator('[data-filter-field="milestones"]').click();
		const item = page.getByRole("menuitemcheckbox", { name: LONG_MILESTONE.title });
		await item.waitFor({ state: "visible" });
		const count = `document.querySelector("[data-view-title]")?.textContent ?? ""`;
		await timed("Filter by a milestone", `(${count}).includes(" of ")`, () => item.click());
		await page.keyboard.press("Escape");
		await page.keyboard.press("Escape");
		await page.locator('[role="menu"]').first().waitFor({ state: "detached" });
		await timed("Clear the filter", `!(${count}).includes(" of ")`, () =>
			page.locator("[data-filter-clear]").click(),
		);
	} finally {
		await context.close();
	}
}

/** The middle and the 95th of the samples. */
export function at(samples: readonly number[], q: number): number {
	const sorted = [...samples].sort((a, b) => a - b);
	return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)] ?? Number.NaN;
}

/** The rows as a Markdown table: each action with every issue kept and with the open ones alone, p50 / p95. */
export function longListReport(rows: readonly LongListRow[]): string[] {
	const show = (samples: readonly number[]): string =>
		`${at(samples, 0.5).toFixed(0)} / ${at(samples, 0.95).toFixed(0)} ms`;
	const out = [
		"| In the browser | Shown, every issue | Shown, open ones alone | Busy, every issue | Busy, open ones alone |",
		"| --- | ---: | ---: | ---: | ---: |",
	];
	for (const row of rows.filter((each) => each.issues === "all")) {
		const open = rows.find(
			(each) => each.issues === "open" && each.layout === row.layout && each.action === row.action,
		);
		if (open === undefined) continue;
		out.push(
			`| ${row.action}, ${row.layout} | ${show(row.shown)} | ${show(open.shown)} | ${show(row.busy)} | ${show(open.busy)} |`,
		);
	}
	return out;
}

/** The long list's measures alone, on a HOME and a service of their own. */
async function main(): Promise<void> {
	const { values } = parseArgs({
		options: {
			runs: { type: "string", default: "15" },
			port: { type: "string", default: "4500" },
			bin: { type: "string" },
			layout: { type: "string" },
			json: { type: "boolean", default: false },
		},
	});
	const layouts = (["list", "board"] as const).filter(
		(each) => values.layout === undefined || each === values.layout,
	);
	const bin = values.bin === undefined ? DEV_BIN : resolve(values.bin);
	const home = mkdtempSync(join(tmpdir(), "shipfr-bench-long-"));
	const env: NodeJS.ProcessEnv = {
		...Object.fromEntries(
			Object.entries(process.env).filter(([key]) => !key.startsWith("SHIPFR_")),
		),
		HOME: home,
		SHIPFR_HOME: join(home, ".shipfr-data"),
	};
	const shipfr = (...args: string[]): void => {
		const { status, stdout, stderr } = spawnSync(process.execPath, [bin, ...args], {
			cwd: home,
			env,
			encoding: "utf8",
		});
		if (status !== 0) throw new Error(`shipfr ${args.join(" ")} failed:\n${stdout}${stderr}`);
	};
	const path = process.env.SHIPFR_BENCH_CHROME;
	const browser = await chromium.launch(
		path === undefined ? { channel: "chrome" } : { executablePath: path },
	);
	try {
		const projects = writeLongProjects(join(home, "ShipFR"), DEFAULT_SEED);
		shipfr("project", "add", projects.all.path);
		shipfr("project", "add", projects.open.path);
		shipfr("service", "start", "--port", values.port);
		const { address } = JSON.parse(
			readFileSync(join(home, ".shipfr-data/service/service.json"), "utf8"),
		) as { address: string };
		const rows = await measureLongLists(
			browser,
			address,
			projects,
			Number(values.runs),
			(text) => process.stderr.write(`${text}\n`),
			layouts,
		);
		process.stdout.write(
			values.json
				? `${JSON.stringify(rows, null, "\t")}\n`
				: `${longListReport(rows).join("\n")}\n`,
		);
	} finally {
		await browser.close();
		spawnSync(process.execPath, [bin, "service", "stop"], { cwd: home, env });
		rmSync(home, { recursive: true, force: true });
	}
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	await main();
}
