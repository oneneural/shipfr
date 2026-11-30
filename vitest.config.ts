import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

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

export default defineConfig({
	test: {
		projects: Object.entries(projects).map(([name, root]) => ({
			extends: true,
			test: { name, root: here(root), include: ["test/**/*.test.ts"] },
		})),
	},
});
