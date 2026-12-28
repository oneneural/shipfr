/// <reference types="vitest/config" />
import { fileURLToPath } from "node:url";
import { getViteConfig } from "astro/config";
import { processProject } from "../../test/timeouts.ts";
import { testWorkers } from "../../test/workers.ts";

// The site's Vitest project, `site` in the root vitest.config.ts. Its tests run in Astro's own Vite setup, so a unit
// test can render a component with Astro's container API (test/coming-soon.test.ts). A file-based project inherits
// nothing from the root config, so the home guard is named here; the root's globalSetup runs once for every project.
// Every browser test starts Chrome, so it takes the settings of the app's projects (`processProject`, test/timeouts.ts), and
// the root's cap on workers (test/workers.ts), since Vitest refuses projects of one group whose caps differ.
export default getViteConfig(
	{
		test: {
			name: "site",
			...testWorkers(),
			include: ["test/**/*.test.ts"],
			setupFiles: [fileURLToPath(new URL("../../test/real-home-guard.ts", import.meta.url))],
			...processProject,
		},
	},
	{ root: fileURLToPath(new URL(".", import.meta.url)), logLevel: "error" },
);
