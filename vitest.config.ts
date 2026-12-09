import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";
import { PROCESS_TIMEOUT } from "./test/timeouts.ts";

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

// Every test of the app starts processes (the binary, the service, Chrome), so its tests and hooks get the process
// allowance; the packages keep Vitest's defaults and mark their own process tests (test/timeouts.ts). The site's
// project is its own config file, apps/site/vitest.config.ts, which runs its tests in Astro's Vite setup.
const processes = { testTimeout: PROCESS_TIMEOUT, hookTimeout: PROCESS_TIMEOUT };

// On a machine others share, SHIPFR_TEST_WORKERS caps the run's workers, as a number or a share of the cores (`8`,
// `40%`), so two checkouts' runs fit in its memory side by side (docs/releasing.md). Unset, Vitest picks.
const workers = process.env.SHIPFR_TEST_WORKERS?.trim() ?? "";
const maxWorkers =
	workers === "" ? {} : { maxWorkers: /^\d+$/.test(workers) ? Number(workers) : workers };

export default defineConfig({
	test: {
		...maxWorkers,
		// At the end of the run: fails it, naming the test, if a ShipFR service it started still runs (SHIP-280), or if a
		// test reached the real ShipFR home, which the setup file refuses in every worker (SHIP-282.3).
		globalSetup: [here("test/services.ts"), here("test/real-home.ts")],
		setupFiles: [here("test/real-home-guard.ts")],
		projects: [
			...Object.entries(projects).map(([name, root]) => ({
				extends: true,
				test: {
					name,
					root: here(root),
					include: ["test/**/*.test.ts"],
					exclude: [
						...configDefaults.exclude,
						...(name in fileEvents ? fileEvents[name as keyof typeof fileEvents].files : []),
					],
					...(name === "shipfr" ? processes : {}),
				},
			})),
			here("apps/site/vitest.config.ts"),
			...Object.entries(fileEvents).map(([package_, { name, files }], index) => ({
				extends: true,
				test: {
					name,
					root: here(projects[package_ as keyof typeof fileEvents]),
					include: [...files],
					fileParallelism: false,
					sequence: { groupOrder: index + 1 },
					...(package_ === "shipfr" ? processes : {}),
				},
			})),
		],
	},
});
