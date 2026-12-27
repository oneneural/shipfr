// Home's part of the benchmark (SHIP-410.2): Home over five projects, two of them of 800 issues, 720 Done, with their
// executions and requests, beside the same projects with their open issues alone, timed in the installed Google Chrome.
// `pnpm bench` runs it last. Alone, for a quick look:
//
//   node apps/shipfr/scripts/bench-home.ts [--runs 15] [--start-runs 5] [--port 4500] [--bin <bin.js>] [--json]
//                                          [--mbps <n> --latency <ms>] [--network]
//
// Each home is a HOME and a service of its own, and they take turns, so load falls on both alike. A page is timed warm,
// and as the first one after the service starts, when nothing it read before is kept; beside Home, a project of ten
// issues, which shows what every page pays. --mbps and --latency slow Chrome's network, and --network opens the pages at
// this machine's own network address, as another machine would (docs/performance.md).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { type Browser, chromium } from "playwright-core";
import { DEFAULT_SEED, DEV_BIN, writeHomeProjects } from "./bench-fixture.ts";
import { at, clocked, still } from "./bench-long-list.ts";

type Page = "Home" | "A small project";
type Which = "all" | "open";

/** One page load, in ms from the navigation's start but for `busy`; `kB` is what the answers were on the wire. */
export interface PageLoad {
	/** The first call to the service left: the page, its script and the first drawing are before it. */
	readonly asked: number;
	/** The last answer the page needs to be whole arrived. */
	readonly answered: number;
	/** The first frame painted with the page whole: Home's three counts, or the project's rows. */
	readonly shown: number;
	/** The main thread's busy time until the page was still. */
	readonly busy: number;
	readonly kB: number;
}

export interface HomeRow {
	readonly page: Page;
	readonly when: "warm" | "first after a start";
	readonly issues: Which;
	readonly loads: readonly PageLoad[];
}

export interface HomeOptions {
	readonly bin: string;
	readonly port: number;
	readonly runs: number;
	readonly startRuns: number;
	/** Chrome's network slowed to this. */
	readonly slow?: { readonly mbps: number; readonly latency: number };
	/** Open the pages at this machine's own network address. */
	readonly network?: boolean;
	readonly progress: (text: string) => void;
}

const PAGES: Readonly<Record<Page, { readonly path: string; readonly whole: string }>> = {
	Home: { path: "/", whole: `document.querySelectorAll("[data-section-count]").length === 3` },
	"A small project": {
		path: "/projects/FIV",
		whole: `document.querySelector("[data-issue]") !== null`,
	},
};

interface Home {
	readonly address: () => string;
	readonly start: () => void;
	readonly remove: () => void;
}

/** A new temporary HOME with the projects registered, its service not started. */
function makeHome(which: Which, port: number, options: HomeOptions): Home {
	const home = mkdtempSync(join(tmpdir(), "shipfr-bench-home-"));
	const data = join(home, ".shipfr-data");
	const env: NodeJS.ProcessEnv = {
		...Object.fromEntries(
			Object.entries(process.env).filter(([key]) => !key.startsWith("SHIPFR_")),
		),
		HOME: home,
		SHIPFR_HOME: data,
	};
	const run = (...args: string[]) =>
		spawnSync(process.execPath, [options.bin, ...args], { cwd: home, env, encoding: "utf8" });
	const shipfr = (...args: string[]): void => {
		const { status, stdout, stderr } = run(...args);
		if (status !== 0) throw new Error(`shipfr ${args.join(" ")} failed:\n${stdout}${stderr}`);
	};
	const projects = writeHomeProjects(join(home, "ShipFR"), DEFAULT_SEED, which === "open");
	for (const { path } of projects) shipfr("project", "add", path);
	if (options.network === true) shipfr("service", "set", "--network");
	// The search index, as anyone who has searched or opened an issue has.
	shipfr("search", "cache", "--all");
	const own = Object.values(networkInterfaces())
		.flat()
		.find((each) => each !== undefined && !each.internal && each.family === "IPv4")?.address;
	return {
		address: () => {
			const { address } = JSON.parse(readFileSync(join(data, "service/service.json"), "utf8")) as {
				address: string;
			};
			return options.network === true ? `http://${own}:${new URL(address).port}` : address;
		},
		start: () => {
			run("service", "stop");
			shipfr("service", "start", "--port", String(port));
		},
		remove: () => {
			run("service", "stop");
			rmSync(home, { recursive: true, force: true });
		},
	};
}

/** One load in a new browser profile, so nothing is cached. */
async function load(
	browser: Browser,
	address: string,
	page: Page,
	slow: HomeOptions["slow"],
): Promise<PageLoad> {
	const { path, whole } = PAGES[page];
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	try {
		const tab = await context.newPage();
		const cdp = await context.newCDPSession(tab);
		await cdp.send("Performance.enable");
		if (slow !== undefined) {
			const bytes = (slow.mbps * 1e6) / 8;
			await cdp.send("Network.enable");
			await cdp.send("Network.emulateNetworkConditions", {
				offline: false,
				latency: slow.latency,
				downloadThroughput: bytes,
				uploadThroughput: bytes,
			});
		}
		await tab.addInitScript(`(() => {
			globalThis.timedLoad = new Promise((resolve) => {
				const look = () => requestAnimationFrame(() => {
					if (!(${whole})) return look();
					const calls = performance.getEntriesByType("resource").filter((each) => each.name.includes("/v1/"));
					const { port1, port2 } = new MessageChannel();
					port1.onmessage = () => resolve({
						asked: Math.min(...calls.map((each) => each.startTime)),
						answered: Math.max(...calls.map((each) => each.responseEnd)),
						shown: performance.now(),
						kB: calls.reduce((sum, each) => sum + each.transferSize, 0) / 1000,
					});
					port2.postMessage(null);
				});
				look();
			});
		})()`);
		await tab.goto(`${address}${path}`, { waitUntil: "commit" });
		const timed = await clocked<Omit<PageLoad, "busy">>(tab, "globalThis.timedLoad", page);
		return { ...timed, busy: await still(cdp) };
	} finally {
		await context.close();
	}
}

/** Times both pages over both homes, which it writes, starts and removes. */
export async function measureHome(browser: Browser, options: HomeOptions): Promise<HomeRow[]> {
	const { runs, startRuns, slow, progress } = options;
	const rows = new Map<string, Omit<HomeRow, "loads"> & { loads: PageLoad[] }>();
	const homes = new Map<Which, Home>();
	const time = async (page: Page, when: HomeRow["when"], issues: Which): Promise<void> => {
		const key = `${page} ${when} ${issues}`;
		const row = rows.get(key) ?? { page, when, issues, loads: [] };
		rows.set(key, row);
		row.loads.push(await load(browser, (homes.get(issues) as Home).address(), page, slow));
	};
	const pages = Object.keys(PAGES) as Page[];
	const both = ["all", "open"] as const;
	try {
		both.forEach((which, index) => {
			homes.set(which, makeHome(which, options.port + index, options));
		});
		progress("  Home: the first page after a start");
		for (let run = 0; run < startRuns; run++) {
			for (const page of pages) {
				for (const which of both) {
					homes.get(which)?.start();
					await time(page, "first after a start", which);
				}
			}
		}
		progress("  Home: warm");
		if (startRuns === 0) for (const which of both) homes.get(which)?.start();
		for (const which of both)
			await load(browser, (homes.get(which) as Home).address(), "Home", slow);
		for (let run = 0; run < runs; run++) {
			for (const page of pages) for (const which of both) await time(page, "warm", which);
		}
	} finally {
		for (const home of homes.values()) home.remove();
	}
	return [...rows.values()];
}

/** The rows as a Markdown table, p50 / p95. */
export function homeReport(rows: readonly HomeRow[]): string[] {
	const show = (row: HomeRow, of: keyof PageLoad): string => {
		const samples = row.loads.map((each) => each[of]);
		return `${at(samples, 0.5).toFixed(0)} / ${at(samples, 0.95).toFixed(0)}`;
	};
	return [
		"| In the browser, ms | Asks the service | Has every answer | Shown | Busy | Answers, kB |",
		"| --- | ---: | ---: | ---: | ---: | ---: |",
		...rows.map(
			(row) =>
				`| ${row.page}, ${row.when}, ${row.issues === "all" ? "every issue" : "open ones alone"} | ${show(row, "asked")} | ${show(row, "answered")} | ${show(row, "shown")} | ${show(row, "busy")} | ${at(
					row.loads.map((each) => each.kB),
					0.5,
				).toFixed(0)} |`,
		),
	];
}

async function main(): Promise<void> {
	const { values } = parseArgs({
		options: {
			runs: { type: "string", default: "15" },
			"start-runs": { type: "string", default: "5" },
			port: { type: "string", default: "4500" },
			bin: { type: "string" },
			mbps: { type: "string" },
			latency: { type: "string", default: "0" },
			network: { type: "boolean", default: false },
			json: { type: "boolean", default: false },
		},
	});
	const path = process.env.SHIPFR_BENCH_CHROME;
	const browser = await chromium.launch(
		path === undefined ? { channel: "chrome" } : { executablePath: path },
	);
	try {
		const rows = await measureHome(browser, {
			bin: values.bin === undefined ? DEV_BIN : resolve(values.bin),
			port: Number(values.port),
			runs: Number(values.runs),
			startRuns: Number(values["start-runs"]),
			...(values.mbps === undefined
				? {}
				: { slow: { mbps: Number(values.mbps), latency: Number(values.latency) } }),
			network: values.network,
			progress: (text) => process.stderr.write(`${text}\n`),
		});
		process.stdout.write(
			values.json ? `${JSON.stringify(rows, null, "\t")}\n` : `${homeReport(rows).join("\n")}\n`,
		);
	} finally {
		await browser.close();
	}
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	await main();
}
