import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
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

// Every test of the app starts processes (the binary, the service, Chrome), so its tests and hooks get the process
// allowance; the packages keep Vitest's defaults and mark their own process tests (test/timeouts.ts).
const processes = { testTimeout: PROCESS_TIMEOUT, hookTimeout: PROCESS_TIMEOUT };

export default defineConfig({
	test: {
		projects: Object.entries(projects).map(([name, root]) => ({
			extends: true,
			test: {
				name,
				root: here(root),
				include: ["test/**/*.test.ts"],
				...(name === "shipfr" ? processes : {}),
			},
		})),
	},
});
