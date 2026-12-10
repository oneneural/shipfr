import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { PLATFORM_AREAS, PLATFORM_FILES, platformFiles } from "../../../test/platform.ts";
import { isService, processListing, servicesIn, setup } from "../../../test/services.ts";
import { skipped, skipReason } from "../../../test/skips.ts";

// SHIP-364.2, ADR 0036: the platform suite holds the tests of the seven areas, and every skip in it says why, so a run
// on a machine nobody can look at (windows-latest) shows what it didn't test and the reason.

const repository = fileURLToPath(new URL("../../../", import.meta.url));

/** Where a skip in `source` doesn't put `skipped(…)` in its title: the line of each. */
function silentSkips(source: string): number[] {
	const lines: number[] = [];
	for (const call of source.matchAll(/\.(skipIf|runIf|skip|todo)\(/g)) {
		let at = (call.index ?? 0) + call[0].length;
		// skipIf(condition)(title, …) and runIf(condition)(title, …): past the condition first.
		if (call[1] === "skipIf" || call[1] === "runIf") {
			at = closing(source, at) + 1;
			if (source[at] !== "(") continue;
			at += 1;
		}
		if (!/^\s*skipped\(/.test(source.slice(at))) {
			lines.push(source.slice(0, call.index).split("\n").length);
		}
	}
	return lines;
}

/** The index of the parenthesis that closes the one opened just before `from`. */
function closing(source: string, from: number): number {
	let depth = 1;
	for (let at = from; at < source.length; at += 1) {
		if (source[at] === "(") depth += 1;
		if (source[at] === ")") depth -= 1;
		if (depth === 0) return at;
	}
	return source.length;
}

describe("the platform suite", () => {
	it("covers the seven areas, each with tests that exist", () => {
		expect(PLATFORM_AREAS.map(({ area }) => area)).toStrictEqual([
			"locking",
			"atomic replace",
			"paths",
			"watching",
			"IPC",
			"the service",
			"the owner check",
		]);
		for (const file of PLATFORM_FILES) {
			expect(file).toMatch(/^(packages|apps)\/[a-z-]+\/test\/[a-z0-9.-]+\.test\.ts$/);
			expect(existsSync(`${repository}${file}`), file).toBe(true);
		}
		expect(new Set(PLATFORM_FILES).size).toBe(PLATFORM_FILES.length);
	});

	it("gives each package its own files, relative to it", () => {
		expect(platformFiles("packages/client")).toStrictEqual([
			"test/client.test.ts",
			"test/subscribe.test.ts",
		]);
		expect(platformFiles("packages/core")).toStrictEqual([
			"test/scope-paths.test.ts",
			"test/windows-names.test.ts",
		]);
		expect(platformFiles("packages/stor")).toStrictEqual([]);
	});

	it("names the reason of every skip in its files", () => {
		const silent = PLATFORM_FILES.flatMap((file) =>
			silentSkips(readFileSync(`${repository}${file}`, "utf8")).map((line) => `${file}:${line}`),
		);
		expect(silent).toStrictEqual([]);
	});

	it("finds a skip that names no reason", () => {
		expect(
			silentSkips(
				[
					'it.skipIf(process.platform === "win32")("reads a pipe", () => {});',
					'it.skipIf(f(a, b))(skipped("reads a pipe", WHY), () => {});',
					'describe.runIf(ok)(\n\tskipped("on Linux", WHY),\n\t() => {},\n);',
					'it.skip("later", () => {});',
					'it.todo(skipped("later", "not built yet"));',
				].join("\n"),
			),
		).toStrictEqual([1, 7]);
	});
});

describe("a skip's reason", () => {
	it("is in its title when it is skipped, and only then", () => {
		expect(skipped("reads a pipe", "Windows has no FIFOs (mkfifo)")).toBe(
			"reads a pipe (skipped: Windows has no FIFOs (mkfifo))",
		);
		expect(skipped("reads a pipe", undefined)).toBe("reads a pipe");
	});

	it("is read back from the test's name, its suite's, or Vitest's note", () => {
		expect(
			skipReason("store > reads a pipe (skipped: Windows has no FIFOs (mkfifo))", undefined),
		).toBe("Windows has no FIFOs (mkfifo)");
		expect(
			skipReason("a second user (skipped: curl is not installed) > is refused", undefined),
		).toBe("curl is not installed");
		expect(skipReason("reads a pipe (skipped: one)", "the note")).toBe("the note");
		expect(skipReason("reads a pipe", undefined)).toBeNull();
		expect(skipReason("reads a pipe", "")).toBeNull();
	});
});

// Review r1 of the first Windows workflow: the run's setup listed processes with `ps`, which Windows doesn't have, so
// Vitest would have stopped before any test on the paid runner. What the setup and the spawn helpers do on Windows is
// checked here, with the platform faked, so a setup failure shows on Linux first.
describe("the tests' setup on Windows, faked here", () => {
	const app = "D:\\a\\shipfr\\shipfr\\apps\\shipfr";

	it("lists node processes through PowerShell's CIM, the script encoded, and ps elsewhere", () => {
		const [program, args] = processListing("win32");
		expect(program).toBe("powershell.exe");
		expect(args.slice(0, 3)).toStrictEqual(["-NoProfile", "-NonInteractive", "-EncodedCommand"]);
		expect(Buffer.from(args[3] ?? "", "base64").toString("utf16le")).toBe(
			"Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\" | ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.CommandLine }",
		);
		expect(processListing("linux")).toStrictEqual([
			"ps",
			["-A", "-ww", "-o", "pid=", "-o", "args="],
		]);
	});

	it("finds this checkout's services in Windows' listing: backslashes, any case, quoted paths, CRLF", () => {
		const listing = [
			'4120 "C:\\hostedtoolcache\\windows\\node\\26.13.1\\x64\\node.exe" D:\\a\\shipfr\\shipfr\\apps\\shipfr\\dist\\bin.js service start --foreground',
			'4188 "C:\\node.exe" "d:\\A\\shipfr\\shipfr\\apps\\shipfr\\dist\\bin.js" service start --foreground',
			"4200 C:\\node.exe D:\\a\\shipfr\\shipfr\\apps\\shipfr\\dist\\bin.js mcp start",
			"4300 C:\\node.exe D:\\other\\apps\\shipfr\\dist\\bin.js service start --foreground",
			"4400 ",
			"",
		].join("\r\n");
		expect(servicesIn(listing, app, "win32").map((service) => service.pid)).toStrictEqual([
			4120, 4188,
		]);
		expect(
			isService(
				"/usr/bin/node /work/shipfr/apps/shipfr/dist/bin.js service start --foreground",
				"/work/shipfr/apps/shipfr",
				"linux",
			),
		).toBe(true);
		expect(
			isService(
				"/usr/bin/node /work/SHIPFR/apps/shipfr/dist/bin.js service start --foreground",
				"/work/shipfr/apps/shipfr",
				"linux",
			),
		).toBe(false);
	});

	it("starts the run when the process list can't be read, as with no ps, and leaves the end check out", async () => {
		const path = process.env.PATH;
		const log = process.env.SHIPFR_TEST_MACHINE_LOG;
		process.env.PATH = "";
		try {
			const check = setup();
			process.env.PATH = path;
			await expect(check()).resolves.toBeUndefined();
		} finally {
			process.env.PATH = path;
			if (log === undefined) delete process.env.SHIPFR_TEST_MACHINE_LOG;
			else process.env.SHIPFR_TEST_MACHINE_LOG = log;
		}
	});

	it("gives a process what Windows needs, and a home inside the test's HOME", () => {
		const parent = {
			SystemRoot: "C:\\Windows",
			windir: "C:\\Windows",
			SystemDrive: "C:",
			TEMP: "C:\\Users\\runneradmin\\AppData\\Local\\Temp",
			TMP: "C:\\Users\\runneradmin\\AppData\\Local\\Temp",
			ComSpec: "C:\\Windows\\system32\\cmd.exe",
			PATHEXT: ".COM;.EXE;.BAT;.CMD",
			USERPROFILE: "C:\\Users\\runneradmin",
			LOCALAPPDATA: "C:\\Users\\runneradmin\\AppData\\Local",
			GITHUB_TOKEN: "never passed on",
		};
		const env = { PATH: "C:\\bin", HOME: "D:\\t\\home", SHIPFR_HOME: "D:\\t\\data", NO_COLOR: "1" };
		expect(childEnv(env, "win32", parent)).toStrictEqual({
			SystemRoot: "C:\\Windows",
			SystemDrive: "C:",
			windir: "C:\\Windows",
			TEMP: "C:\\Users\\runneradmin\\AppData\\Local\\Temp",
			TMP: "C:\\Users\\runneradmin\\AppData\\Local\\Temp",
			ComSpec: "C:\\Windows\\system32\\cmd.exe",
			PATHEXT: ".COM;.EXE;.BAT;.CMD",
			USERPROFILE: "D:\\t\\home",
			APPDATA: "D:\\t\\home\\AppData\\Roaming",
			LOCALAPPDATA: "D:\\t\\home\\AppData\\Local",
			...env,
		});
		expect(
			childEnv({ ...env, USERPROFILE: "D:\\u" }, "win32", { systemroot: "C:\\W" }),
		).toMatchObject({
			SystemRoot: "C:\\W",
			USERPROFILE: "D:\\u",
		});
		expect(childEnv({ ...env, SHIPFR_ACTOR: undefined }, "linux", parent)).toStrictEqual(env);
	});
});

// The workflow builds the site with the script's own commands, since cmd.exe can't run its POSIX `VAR=value` prefix.
describe("the Windows workflow's site build", () => {
	it("runs the site's build script, its variable in the step's env", () => {
		const script = (
			JSON.parse(readFileSync(`${repository}apps/site/package.json`, "utf8")) as {
				scripts: Record<string, string>;
			}
		).scripts;
		expect(script.build).toBe(
			"pnpm sync:reference && ASTRO_TELEMETRY_DISABLED=1 astro build --force",
		);
		const workflow = readFileSync(`${repository}.github/workflows/platforms.yml`, "utf8");
		expect(workflow).toContain('ASTRO_TELEMETRY_DISABLED: "1"');
		expect(workflow).toContain(
			"run: pnpm --filter @shipfr/site run sync:reference && pnpm --filter @shipfr/site exec astro build --force",
		);
	});
});
