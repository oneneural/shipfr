import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";
import type { InlineConfig } from "vitest/node";
import { platformFiles } from "./test/platform.ts";
import { TimedSequencer } from "./test/shards.ts";
import { SkipReport } from "./test/skips.ts";
import { POLL_MS, processProject, WINDOWS_TEST_TIMEOUT } from "./test/timeouts.ts";
import { testWorkers } from "./test/workers.ts";

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

// One test run across the workspace, each package (and app) a named project.
const projects = {
	contracts: "packages/contracts",
	markdown: "packages/markdown",
	core: "packages/core",
	store: "packages/store",
	service: "packages/service",
	client: "packages/client",
	mcp: "packages/mcp",
	cli: "packages/cli",
	shipfr: "apps/shipfr",
	web: "apps/web",
};

// Tests that wait for file events (test/file-events.ts) run after everything else, one file at a time: the rest of the
// suite's writes make a busy macOS fseventsd slow or drop events. Each is its own project, in a group of its own.
const fileEvents = {
	store: { name: "store-watch", files: ["test/watch.test.ts"] },
	shipfr: {
		name: "shipfr-watch",
		files: [
			"test/activity.test.ts",
			"test/events.test.ts",
			"test/external-edits.test.ts",
			"test/external-doc-edits.test.ts",
			"test/long-path-watch.test.ts",
			"test/web-issues.test.ts",
			"test/web-issue-page.test.ts",
			"test/web-issue-comments.test.ts",
			"test/web-plan-review.test.ts",
			"test/web-evidence.test.ts",
			"test/web-git-links.test.ts",
			"test/web-doc-live.test.ts",
			"test/web-doc-edit-live.test.ts",
			"test/web-workflow-live.test.ts",
			"test/web-milestone-live.test.ts",
			"test/web-import-live.test.ts",
			"test/web-broken-links.test.ts",
		],
	},
} as const;

// Every test of the app starts processes (the binary, the service, Chrome), so its projects take `processProject`: the
// process allowance for tests and hooks, and an arrival check's limit for `expect.poll`. The packages keep Vitest's
// defaults and mark their own process tests (test/timeouts.ts). The site's project is its own config file,
// apps/site/vitest.config.ts, which runs its tests in Astro's Vite setup.

// SHIPFR_TEST_WORKERS caps the run's workers on a shared machine (test/workers.ts).
const maxWorkers = testWorkers();

// SHIPFR_TEST_SUITE=platform runs only the platform suite (test/platform.ts): each project keeps its settings and runs
// its platform files, and the site, which has none, stays out. Unset, every test runs.
const suite = process.env.SHIPFR_TEST_SUITE?.trim() ?? "";
if (suite !== "" && suite !== "platform") {
	throw new Error(
		`SHIPFR_TEST_SUITE is ${JSON.stringify(suite)}: platform, or unset for every test.`,
	);
}
const platform = suite === "platform";
const included = (root: string, files: readonly string[]): string[] =>
	platform ? files.filter((file) => platformFiles(root).includes(file)) : [...files];

// SHIPFR_TEST_REPORT=<folder> also writes the run's JSON report and its skips with their reasons there, for a run on a
// machine nobody can look at (.github/workflows/check.yml and ci.yml). Unset, only the console report.
const reportFolder = process.env.SHIPFR_TEST_REPORT?.trim() ?? "";
const reporters: Pick<InlineConfig, "reporters"> =
	reportFolder === ""
		? {}
		: {
				reporters: [
					"default",
					["json", { outputFile: join(resolve(reportFolder), "vitest.json") }],
					new SkipReport(here("."), join(resolve(reportFolder), "skips.json")),
				],
			};

// On Windows a test without its own timeout gets more than Vitest's 5 s: a runner's file work there is at times several
// times slower, with no race (test/timeouts.ts). The app's process allowance still wins for its tests.
const windows = process.platform === "win32" ? { testTimeout: WINDOWS_TEST_TIMEOUT } : {};

export default defineConfig({
	test: {
		...windows,
		...maxWorkers,
		...reporters,
		expect: { poll: { timeout: POLL_MS } },
		// At the end of the run: fails it, naming the test, if a ShipFR service it started still runs (SHIP-280), or if a
		// test reached the real ShipFR home, which the setup file refuses in every worker (SHIP-282.3). Then: the run's
		// one compile cache for the processes tests start (SHIP-389), and the folder for Windows' stand-in programs
		// (test/program.ts).
		globalSetup: [
			here("test/services.ts"),
			here("test/real-home.ts"),
			here("test/compile-cache.ts"),
			here("test/program.ts"),
		],
		setupFiles: [here("test/real-home-guard.ts")],
		// `--shard=<i>/<n>` splits the files by their time in CI, not their count, and every run starts the longest files
		// first (test/shards.ts, test/durations.json).
		sequence: { sequencer: TimedSequencer },
		projects: [
			...Object.entries(projects)
				.filter(([, root]) => !platform || platformFiles(root).length > 0)
				.map(([name, root]) => ({
					extends: true,
					test: {
						name,
						root: here(root),
						include: platform ? platformFiles(root) : ["test/**/*.test.ts"],
						exclude: [
							...configDefaults.exclude,
							...(name in fileEvents ? fileEvents[name as keyof typeof fileEvents].files : []),
						],
						...(name === "shipfr" ? processProject : {}),
					},
				})),
			...(platform ? [] : [here("apps/site/vitest.config.ts")]),
			...Object.entries(fileEvents).map(([package_, { name, files }], index) => ({
				extends: true,
				test: {
					name,
					root: here(projects[package_ as keyof typeof fileEvents]),
					include: included(projects[package_ as keyof typeof fileEvents], files),
					fileParallelism: false,
					sequence: { groupOrder: index + 1 },
					...(package_ === "shipfr" ? processProject : {}),
				},
			})),
		],
	},
});
