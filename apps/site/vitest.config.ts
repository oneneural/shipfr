/// <reference types="vitest/config" />
import { fileURLToPath } from "node:url";
import { getViteConfig } from "astro/config";
import { PROCESS_TIMEOUT } from "../../test/timeouts.ts";
import { testWorkers } from "../../test/workers.ts";

// The site's Vitest project, `site` in the root vitest.config.ts. Its tests run in Astro's own Vite setup, so a unit
// test can render a component with Astro's container API (test/coming-soon.test.ts). A file-based project inherits
// nothing from the root config, so the home guard is named here; the root's globalSetup runs once for every project.
// Every browser test starts Chrome, so its tests and hooks get the process allowance (test/timeouts.ts). It takes the
// root's cap on workers too (test/workers.ts), since Vitest refuses projects of one group whose caps differ.
export default getViteConfig(
	{
		test: {
			name: "site",
			...testWorkers(),
			include: ["test/**/*.test.ts"],
			setupFiles: [fileURLToPath(new URL("../../test/real-home-guard.ts", import.meta.url))],
			testTimeout: PROCESS_TIMEOUT,
			hookTimeout: PROCESS_TIMEOUT,
		},
	},
	{ root: fileURLToPath(new URL(".", import.meta.url)), logLevel: "error" },
);
