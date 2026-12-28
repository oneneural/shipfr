import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childEnv } from "./child-env.ts";
import { removeFolder } from "./temp.ts";

// A test that stands in for a program ShipFR starts (Git, the person's browser) writes it in JavaScript here. ShipFR
// starts such a program by its path and without a shell, which on Windows runs only an .exe: an sh script fails with
// ENOENT, and a .cmd with EINVAL. So on Windows the stand-in is a Node single executable (`node --build-sea`) that runs
// the script beside it, built once per worker and hard-linked for each program; on macOS and Linux it is the script
// itself, with this node on its #! line. Either way the script runs in node, with the arguments it was given in
// `process.argv.slice(2)` (SHIP-364.20).
//
// The single executable is a copy of node, so it is built once for the run where it can: `setup`, a Vitest globalSetup,
// makes the run's folder for it and removes it at the end. The first worker to need it builds it there.

/** The variable naming the run's folder for the single executable, set by `setup` and read by the workers. */
const PROGRAMS = "SHIPFR_TEST_PROGRAMS";

/** Vitest globalSetup: makes the run's folder for the single executable, and returns its removal. */
export function setup(): () => Promise<void> {
	const folder = mkdtempSync(join(tmpdir(), "shipfr-test-programs-"));
	process.env[PROGRAMS] = folder;
	return async () => {
		delete process.env[PROGRAMS];
		await removeFolder(folder);
	};
}

/** The single executable each program on Windows is a link of, once this worker has found or built it. */
let built: string | undefined;

/**
 * Writes a program at `path` (`path.exe` on Windows) that runs `script` and answers what to start it by. The script takes
 * node's modules from `process.getBuiltinModule`, so it runs alike whether node reads it as CommonJS or as a module.
 * `platform` chooses the form, so a test elsewhere can make Windows' (a single executable runs on any system).
 */
export function program(
	path: string,
	script: string,
	platform: NodeJS.Platform = process.platform,
): string {
	if (platform !== "win32") {
		writeFileSync(path, `#!${process.execPath}\n${script}\n`);
		chmodSync(path, 0o755);
		return path;
	}
	const exe = `${path}.exe`;
	writeFileSync(`${path}.cjs`, `${script}\n`);
	const single = singleExecutable();
	try {
		linkSync(single, exe);
	} catch {
		// Another volume than the worker's temporary folder: a copy runs the same.
		copyFileSync(single, exe);
	}
	return exe;
}

/**
 * The run's single executable: node, running the `.cjs` file named as the executable is (`git.exe` runs `git.cjs`). A
 * worker builds it in a folder of its own and moves it into the run's, unless another worker's got there first.
 */
function singleExecutable(): string {
	if (built !== undefined) return built;
	const run = process.env[PROGRAMS];
	const shared = run === undefined || run === "" ? undefined : join(run, "program.exe");
	if (shared !== undefined && existsSync(shared)) {
		built = shared;
		return shared;
	}
	const folder =
		run === undefined || run === ""
			? mkdtempSync(join(tmpdir(), "shipfr-test-programs-"))
			: join(run, `build-${process.pid}`);
	mkdirSync(folder, { recursive: true });
	const main = join(folder, "main.cjs");
	// A single executable's own `require` loads only node's modules; a file is loaded through createRequire.
	writeFileSync(
		main,
		[
			'const { createRequire } = require("node:module");',
			'createRequire(process.execPath)(process.execPath.replace(/\\.exe$/i, ".cjs"));',
			"",
		].join("\n"),
	);
	const output = join(folder, "program.exe");
	const config = join(folder, "sea.json");
	writeFileSync(
		config,
		JSON.stringify({ main, output, disableExperimentalSEAWarning: true, useCodeCache: false }),
	);
	const sea = spawnSync(process.execPath, ["--build-sea", config], {
		cwd: folder,
		env: childEnv({ PATH: process.env.PATH }),
		encoding: "utf8",
	});
	if (sea.status !== 0) {
		throw new Error(
			`node --build-sea failed (${sea.status ?? sea.signal}): ${sea.stderr || sea.error?.message}`,
		);
	}
	if (shared === undefined) {
		built = output;
		return output;
	}
	try {
		renameSync(output, shared);
	} catch (error) {
		// Another worker's is there already, and may be running: this one stays where it was built.
		if (!existsSync(shared)) throw error;
		built = output;
		return output;
	}
	built = shared;
	return shared;
}
