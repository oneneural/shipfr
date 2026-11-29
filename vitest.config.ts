import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

// One test run across the workspace, each package a named project.
export default defineConfig({
	test: {
		projects: ["markdown"].map((name) => ({
			extends: true,
			test: { name, root: here(`packages/${name}`), include: ["test/**/*.test.ts"] },
		})),
	},
});
