import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv, SHARED_COMPILE_CACHE } from "./child-env.ts";
import { removeFolder } from "./temp.ts";

// One compile cache for every process the run's tests start (SHIP-389, `childEnv`). A Vitest globalSetup: it makes the
// folder, fills it with one run of the built binary (every command loads the same modules), and removes it at the end.
// Without a build (a package's own tests) the folder starts empty, and the first runs fill it.

const bin = fileURLToPath(new URL("../apps/shipfr/dist/bin.js", import.meta.url));

/** Vitest globalSetup: makes and fills the run's compile cache, and returns its removal. */
export async function setup(): Promise<() => Promise<void>> {
	const folder = mkdtempSync(join(tmpdir(), "shipfr-test-compile-cache-"));
	process.env[SHARED_COMPILE_CACHE] = folder;
	if (existsSync(bin)) {
		const home = mkdtempSync(join(tmpdir(), "shipfr-test-compile-home-"));
		try {
			spawnSync(process.execPath, [bin, "--version"], {
				cwd: home,
				env: childEnv({
					PATH: process.env.PATH,
					HOME: home,
					SHIPFR_HOME: join(home, "data"),
					NO_COLOR: "1",
				}),
				stdio: "ignore",
				timeout: 120_000,
			});
		} finally {
			await removeFolder(home);
		}
	}
	return async () => {
		delete process.env[SHARED_COMPILE_CACHE];
		await removeFolder(folder);
	};
}
