import { defineConfig } from "vitest/config";

// One test run across the workspace. Each package becomes a named project when it lands.
export default defineConfig({
	test: {
		passWithNoTests: true,
	},
});
