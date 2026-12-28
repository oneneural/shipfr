import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CHILD_ENV, childEnv, fromChildEnv, unmarkedChild } from "../../../test/child-env.ts";
import { PLATFORM_AREAS, PLATFORM_FILES, platformFiles } from "../../../test/platform.ts";
import { type Listed, processesIn, processListing } from "../../../test/processes.ts";
import { program } from "../../../test/program.ts";
import { descendantsOf, isService, servicesIn, setup } from "../../../test/services.ts";
import { skipped, skipReason } from "../../../test/skips.ts";
import { removeFolder, tempRoot } from "../../../test/temp.ts";
import { crashLine, diedAt } from "./crash-point.ts";
import { ending, ranAs, shipfr, traced } from "./service-harness.ts";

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

/**
 * Where a test's title says it is skipped, `skipped(…)`, but the test always runs: a plain `it(`, `test(` or
 * `describe(` (the second Windows run ran two such tests and failed them). The line of each.
 */
function unskipped(source: string): number[] {
	const lines: number[] = [];
	for (const call of source.matchAll(
		/\b(?:it|test|describe)(?:\.(?:only|concurrent|sequential))*\(\s*skipped\(/g,
	)) {
		lines.push(source.slice(0, call.index).split("\n").length);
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

	it("runs no test whose title says it is skipped", () => {
		const running = PLATFORM_FILES.flatMap((file) =>
			unskipped(readFileSync(`${repository}${file}`, "utf8")).map((line) => `${file}:${line}`),
		);
		expect(running).toStrictEqual([]);
	});

	it("finds a test titled skipped that always runs", () => {
		expect(
			unskipped(
				[
					'it.skipIf(WHY !== undefined)(skipped("reads a pipe", WHY), () => {});',
					'it(\n\tskipped("refuses port 1", lowPortWhy()),\n\t() => {},\n);',
					'describe(skipped("on Linux", WHY), () => {});',
					'test.concurrent( skipped("x", WHY), () => {});',
					'const title = skipped("reads a pipe", WHY);',
					"it(title, () => {});",
				].join("\n"),
			),
		).toStrictEqual([2, 6, 7]);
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

	it("lists node processes through PowerShell's CIM, the script encoded and without progress output, and ps elsewhere", () => {
		const [program, args] = processListing("win32");
		expect(program).toBe("powershell.exe");
		expect(args.slice(0, 3)).toStrictEqual(["-NoProfile", "-NonInteractive", "-EncodedCommand"]);
		expect(Buffer.from(args[3] ?? "", "base64").toString("utf16le")).toBe(
			"$ProgressPreference = 'SilentlyContinue'; Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\" | ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, $(if ($_.CreationDate) { [long][math]::Floor($_.CreationDate.ToFileTimeUtc() / 10000) } else { 0 }), $_.CommandLine }",
		);
		expect(processListing("linux")).toStrictEqual([
			"ps",
			["-A", "-ww", "-o", "pid=", "-o", "args="],
		]);
	});

	it("finds this checkout's services in Windows' listing: backslashes, any case, quoted paths, CRLF", () => {
		const listing = [
			'4120 900 13410000000000 "C:\\hostedtoolcache\\windows\\node\\26.13.1\\x64\\node.exe" D:\\a\\shipfr\\shipfr\\apps\\shipfr\\dist\\bin.js service start --foreground',
			'4188 900 13410000000001 "C:\\node.exe" "d:\\A\\shipfr\\shipfr\\apps\\shipfr\\dist\\bin.js" service start --foreground',
			"4200 900 13410000000002 C:\\node.exe D:\\a\\shipfr\\shipfr\\apps\\shipfr\\dist\\bin.js mcp start",
			"4300 900 13410000000003 C:\\node.exe D:\\other\\apps\\shipfr\\dist\\bin.js service start --foreground",
			"4400 900 0 ",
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

	it("reads each process's parent and start from Windows' listing, and only the command line elsewhere", () => {
		expect(
			processesIn("4120 900 13410000000000 C:\\node.exe a.js\r\n4400 900 0 \r\n", "win32"),
		).toStrictEqual([
			{ pid: 4120, parent: 900, started: 13410000000000, command: "C:\\node.exe a.js" },
			{ pid: 4400, parent: 900, started: null, command: "" },
		]);
		expect(processesIn("  77 /usr/bin/node a.js\n", "linux")).toStrictEqual([
			{ pid: 77, parent: null, started: null, command: "/usr/bin/node a.js" },
		]);
	});

	it("finds what the worker started, through processes still running, never a process older than its parent", () => {
		const at = (pid: number, parent: number, started: number): Listed => ({
			pid,
			parent,
			started,
			command: "node",
		});
		const listed = [
			at(10, 1, 100), // the worker
			at(11, 10, 110), // a service it started itself
			at(12, 10, 120), // an MCP server
			at(13, 12, 130), // the service that server started
			at(14, 10, 50), // older than the worker: its parent was an earlier process with the worker's pid
			at(15, 14, 140), // started by that one, so not the worker's either
			at(16, 99, 160), // its parent exited: it can't be traced to the worker
			at(17, 13, 170),
		];
		expect([...descendantsOf(10, listed)].sort()).toStrictEqual([11, 12, 13, 17]);
		expect(descendantsOf(99, listed)).toStrictEqual(new Set([16]));
		expect(descendantsOf(10, [at(10, 11, 100), at(11, 10, 110)])).toStrictEqual(new Set([11]));
	});

	it("knows a crash point's kill: SIGKILL on POSIX, exit code 1 on Windows, after the point's own line", () => {
		const stderr = `warning: something\n${crashLine("renamed")}\n`;
		expect(diedAt({ code: null, signal: "SIGKILL", stderr }, "renamed", "linux")).toBe(true);
		expect(diedAt({ code: 1, signal: null, stderr }, "renamed", "win32")).toBe(true);
		// Another point, a plain failure, or a kill of the other platform's form is not the crash point.
		expect(diedAt({ code: 1, signal: null, stderr }, "temp", "win32")).toBe(false);
		expect(diedAt({ code: 1, signal: null, stderr: "error: failed\n" }, "renamed", "win32")).toBe(
			false,
		);
		expect(diedAt({ code: 1, signal: null, stderr }, "renamed", "linux")).toBe(false);
		expect(diedAt({ code: 0, signal: null, stderr }, "renamed", "win32")).toBe(false);
		expect(diedAt({ code: null, signal: "SIGKILL", stderr: "" }, "renamed", "darwin")).toBe(false);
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
			[CHILD_ENV]: true,
		});
		expect(
			childEnv({ ...env, USERPROFILE: "D:\\u" }, "win32", { systemroot: "C:\\W" }),
		).toMatchObject({
			SystemRoot: "C:\\W",
			USERPROFILE: "D:\\u",
		});
		expect(childEnv({ ...env, SHIPFR_ACTOR: undefined }, "linux", parent)).toStrictEqual({
			...env,
			[CHILD_ENV]: true,
		});
	});

	// SHIP-364.20: restore.test.ts started MCP with HOME but no USERPROFILE, so on Windows the restore went into the
	// runner's own ~\ShipFR. Every worker's setup file now refuses such a start on any system (real-home-guard.ts).
	it("marks childEnv's environment, through a spread, and never a process's variables", () => {
		const made = childEnv({ PATH: "/bin", HOME: "/t/home" }, "linux", {});
		expect(fromChildEnv(made)).toBe(true);
		expect(fromChildEnv({ ...made, SHIPFR_ACTOR: "dana" })).toBe(true);
		expect(fromChildEnv({ PATH: "/bin", HOME: "/t/home" })).toBe(false);
		expect(fromChildEnv({ ...process.env })).toBe(false);
		expect(Object.keys(made)).toStrictEqual(["PATH", "HOME"]);
		expect(JSON.stringify(made)).toBe('{"PATH":"/bin","HOME":"/t/home"}');
	});

	// SHIP-364.20: git-checkout.test.ts's recording Git and open.test.ts's browser were sh scripts, which Windows can't
	// start without a shell. Both forms of a stand-in program run here: Windows' single executable runs on any system.
	for (const form of ["linux", "win32"] as const) {
		// A #! script runs only where the system reads that line; the single executable runs everywhere.
		const why =
			form === "linux" && process.platform === "win32" ? "Windows runs no #! script" : undefined;
		it.skipIf(why !== undefined)(
			skipped(`starts a stand-in program by its path alone, in ${form}'s form`, why),
			async () => {
				const root = tempRoot("shipfr-program-");
				try {
					const log = join(root, "args.txt");
					const script = `process.getBuiltinModule("node:fs").writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));\nprocess.exitCode = 3;`;
					const started = program(join(root, "stand-in"), script, form);
					expect(started).toBe(join(root, form === "win32" ? "stand-in.exe" : "stand-in"));
					const ran = (() => {
						try {
							execFileSync(started, ["-C", "a b", "--x"], {
								env: childEnv({ PATH: process.env.PATH }),
							});
							return 0;
						} catch (error) {
							return (error as { status?: number }).status;
						}
					})();
					expect(ran).toBe(3);
					expect(JSON.parse(readFileSync(log, "utf8"))).toStrictEqual(["-C", "a b", "--x"]);
				} finally {
					await removeFolder(root);
				}
			},
		);
	}

	it("refuses node started with an environment not from childEnv, and lets every other start through", () => {
		const node = "C:\\hostedtoolcache\\windows\\node\\26.13.1\\x64\\node.exe";
		const own = { PATH: "C:\\bin", HOME: "D:\\t\\home" };
		const made = childEnv(own, "win32", {});
		const refused = (call: Parameters<typeof unmarkedChild>[0], args: unknown[]) =>
			unmarkedChild(call, args, node) !== null;
		// The program as execPath or as node by name, with or without arguments before the options.
		expect(refused("spawn", [node, ["bin.js"], { env: own }])).toBe(true);
		expect(refused("spawnSync", [node, { env: own }])).toBe(true);
		expect(refused("execFile", ["/usr/local/bin/node", ["-e", "1"], { env: own }, () => {}])).toBe(
			true,
		);
		expect(refused("execFileSync", ["NODE.EXE", [], { env: { ...process.env } }])).toBe(true);
		expect(refused("fork", ["entry.js", [], { env: own }])).toBe(true);
		expect(unmarkedChild("spawn", [node, [], { env: own }], node)).toContain("childEnv");
		// childEnv's environment, or a copy of it with more variables.
		expect(refused("spawn", [node, ["bin.js"], { env: made }])).toBe(false);
		expect(refused("spawn", [node, ["bin.js"], { env: { ...made, NO_COLOR: "1" } }])).toBe(false);
		expect(refused("fork", ["entry.js", { env: made }])).toBe(false);
		// An empty HOME, for which ShipFR asks the system, only with the stand-in for the account's home (SHIP-646).
		const empty = { ...made, HOME: "" };
		const standIn = {
			NODE_OPTIONS: "--import file:///D:/a/apps/shipfr/test/account-home-preload.ts",
			SHIPFR_TEST_ACCOUNT_HOME: "D:\\t\\account",
		};
		expect(unmarkedChild("spawn", [node, [], { env: empty }], node)).toContain("empty HOME");
		expect(refused("spawn", [node, [], { env: { ...made, USERPROFILE: "" } }])).toBe(true);
		expect(
			refused("spawn", [node, [], { env: { ...empty, SHIPFR_TEST_ACCOUNT_HOME: "D:\\t" } }]),
		).toBe(true);
		expect(refused("spawn", [node, [], { env: { ...empty, ...standIn } }])).toBe(false);
		// The worker's own environment, or a program other than node: Git takes HOME on Windows too.
		expect(refused("spawn", [node, ["bin.js"]])).toBe(false);
		expect(refused("spawn", [node, ["bin.js"], { cwd: "D:\\t" }])).toBe(false);
		expect(refused("spawnSync", ["git", ["status"], { env: own }])).toBe(false);
		expect(refused("execFile", ["C:\\t\\git-recorded.exe", [], { env: own }])).toBe(false);
	});
});

// The second Windows run failed mcp.test.ts in its setup with only "expected null to be +0": a `shipfr` run killed at the
// harness's timeout, its stderr thrown away. A failed run now says how it ended and what it printed.
describe("a run's ending, in a failure's message", () => {
	const add = ["project", "add"];

	it("tells a run killed at the timeout, a signal, one that never started and an exit code apart", () => {
		const timedOut = Object.assign(new Error("spawnSync node ETIMEDOUT"), { code: "ETIMEDOUT" });
		expect(ending(add, { status: null, signal: "SIGTERM", error: timedOut }, 30_004)).toBe(
			"`shipfr project add` was still running after 30000 ms and was killed (SIGTERM)",
		);
		const missing = Object.assign(new Error("spawnSync node ENOENT"), { code: "ENOENT" });
		expect(ending(add, { status: null, signal: null, error: missing }, 3)).toBe(
			"`shipfr project add` could not run: spawnSync node ENOENT",
		);
		expect(ending(add, { status: null, signal: "SIGKILL" }, 812)).toBe(
			"`shipfr project add` was killed by SIGKILL after 812 ms",
		);
		expect(ending(add, { status: 1, signal: null }, 640)).toBe(
			"`shipfr project add` exited 1 after 640 ms",
		);
	});

	it("gives a real run's ending with its stderr and stdout, and still compares as code, stdout and stderr", async () => {
		const root = tempRoot("shipfr-ending-");
		try {
			const entry = join(root, "entry.mjs");
			writeFileSync(
				entry,
				'process.stdout.write("out"); process.stderr.write("why"); process.exit(3);\n',
			);
			const run = shipfr(add, root, { home: root, data: root }, {}, entry);
			expect(run).toStrictEqual({ code: 3, stdout: "out", stderr: "why" });
			expect(ranAs(run)).toMatch(
				/^`shipfr project add` exited 3 after \d+ ms\nstderr: why\nstdout: out$/,
			);
			// A run that never started (here its folder is missing) has no output to show, and says so.
			const nowhere = shipfr(add, join(root, "gone"), { home: root, data: root }, {}, entry);
			expect(nowhere.code).toBeNull();
			expect(ranAs(nowhere)).toMatch(
				/^`shipfr project add` could not run: spawnSync .+ ENOENT\nstderr: \(none\)\nstdout: \(none\)$/,
			);
		} finally {
			await removeFolder(root);
		}
	});
});

// The third Windows run had `shipfr project add` print its result and still run at 30 s (killed, SIGTERM), with nothing
// to say what it was doing. Each run now carries a trace (run-trace.ts) that a run killed at the timeout explains.
describe("a run killed at the timeout, by its trace", () => {
	const cache = { folder: "C:\\Users\\r\\AppData\\Local\\shipfr-cache\\compile", files: 312 };

	it("tells Node's teardown after the exit event, a loop held open and a blocked main thread apart", () => {
		expect(traced("850 drained\n851 exit 0\n", 10_000, cache)).toBe(
			"trace: it reached its exit event at 851 ms (code 0), so Node's own teardown was still running, such as writing its compile cache; its compile cache then held 312 files (C:\\Users\\r\\AppData\\Local\\shipfr-cache\\compile)",
		);
		expect(traced("10004 open ProcessWrap, PipeWrap\n15010 open PipeWrap\n", 10_000, cache)).toBe(
			"trace: it never reached its exit event; its event loop was held open: at 10004 ms ProcessWrap, PipeWrap; at 15010 ms PipeWrap",
		);
		expect(traced("", 10_000, null)).toBe(
			"trace: it never reached its exit event, and nothing ran on its main thread from 10000 ms: a synchronous call blocked it; no compile cache",
		);
		expect(traced("900 drained\n", 10_000, null)).toBe(
			"trace: it never reached its exit event, and nothing ran on its main thread from 10000 ms: a synchronous call blocked it; its event loop drained at 900 ms; no compile cache",
		);
	});

	// Real runs of a stand-in entry that prints as `project add` does and then doesn't end, each killed at 5 s; the trace
	// starts looking at 2 s, after the entry has loaded even on a busy machine.
	const stuck = async (code: string): Promise<string> => {
		const root = tempRoot("shipfr-traced-");
		try {
			const entry = join(root, "entry.mjs");
			writeFileSync(entry, `process.stdout.write("Registered ATL  Atlas\\n");\n${code}\n`);
			const run = shipfr(
				add,
				root,
				{ home: root, data: root },
				{ SHIPFR_TEST_TRACE: "2000" },
				entry,
				5_000,
			);
			expect(run.code).toBeNull();
			expect(run.stdout).toBe("Registered ATL  Atlas\n");
			// The trace has its own pipe: the run's stderr stays the program's.
			expect(run.stderr).toBe("");
			return ranAs(run);
		} finally {
			await removeFolder(root);
		}
	};
	const add = ["project", "add"];

	it("names what holds a run's event loop open", async () => {
		expect(await stuck("setInterval(() => undefined, 1000);")).toMatch(
			/^`shipfr project add` was still running after 5000 ms and was killed \(SIGTERM\)\ntrace: it never reached its exit event; its event loop was held open: at \d+ ms (?:PipeWrap, )*Timeout\nstderr: \(none\)\nstdout: Registered ATL {2}Atlas\n$/,
		);
	});

	it("tells a run that reached its exit event and then didn't end", async () => {
		expect(
			await stuck(
				"process.on('exit', () => { const end = Date.now() + 60_000; while (Date.now() < end); });",
			),
		).toMatch(
			/\ntrace: it reached its exit event at \d+ ms \(code 0\), so Node's own teardown was still running, such as writing its compile cache; its compile cache then held \d+ files \(.+\)\n/,
		);
	});

	it("tells a run whose main thread was blocked", async () => {
		expect(await stuck("const end = Date.now() + 60_000; while (Date.now() < end);")).toMatch(
			/\ntrace: it never reached its exit event, and nothing ran on its main thread from 2000 ms: a synchronous call blocked it; its compile cache then held \d+ files \(.+\)\n/,
		);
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
		const workflow = readFileSync(`${repository}.github/workflows/ci.yml`, "utf8");
		expect(workflow).toContain('ASTRO_TELEMETRY_DISABLED: "1"');
		expect(workflow).toContain(
			"run: pnpm --filter @shipfr/site run sync:reference && pnpm --filter @shipfr/site exec astro build --force",
		);
	});
});

// A pull request reaches Windows or macOS only through a label a maintainer adds (decision-87): the labels CI reads are
// the repo's own, and no workflow gives a pull request's code a write token.
describe("CI's platform labels", () => {
	it("are in labels.yml, and every pull request trigger is pull_request", () => {
		const labels = readFileSync(`${repository}.github/labels.yml`, "utf8");
		const ci = readFileSync(`${repository}.github/workflows/ci.yml`, "utf8");
		for (const label of ["ci: windows", "ci: macos"]) {
			expect(labels).toContain(`- name: "${label}"`);
			expect(ci).toContain(`github.event.label.name == '${label}'`);
			expect(ci).toContain(`contains(github.event.pull_request.labels.*.name, '${label}')`);
		}
		const workflows = join(repository, ".github", "workflows");
		for (const file of readdirSync(workflows)) {
			// Its comments may name it, to say why it isn't used.
			const code = readFileSync(join(workflows, file), "utf8").replace(/^\s*#.*$/gm, "");
			expect(code, file).not.toContain("pull_request_target");
		}
	});
});
