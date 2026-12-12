import { type ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { skipped } from "../../../test/skips.ts";
import { BROWSER_SPAWN, browserCommand, type Spawn, systemBrowser } from "../src/browser.ts";

// SHIP-364.7, ADR 0036: `shipfr open` opens the default browser on every system, with no shell between ShipFR and the
// link. The command is built per platform, so each system's is checked here on any machine; the real opener starts
// on Windows only (ci.yml's windows job), and the end-to-end runs through `$BROWSER` are in open.test.ts.

/** A link of the kind `shipfr open` gives, with what cmd would read: `&` ends a command, `%` expands, `^` escapes. */
const URL_ = "http://127.0.0.1:4242/projects/ATL?view=board&q=50%25%20done^x";

/** A spawn that records what it was asked and starts nothing: it answers `spawn`, or `error` when `fails`. */
function fakeSpawn(fails = false): {
	start: Spawn;
	calls: { program: string; args: readonly string[]; options: unknown }[];
} {
	const calls: { program: string; args: readonly string[]; options: unknown }[] = [];
	const start: Spawn = (program, args, options) => {
		calls.push({ program, args, options });
		const child = Object.assign(new EventEmitter(), { unref: () => undefined });
		queueMicrotask(() => (fails ? child.emit("error", new Error("ENOENT")) : child.emit("spawn")));
		return child as unknown as ChildProcess;
	};
	return { start, calls };
}

describe("the browser shipfr open starts", () => {
	it("is rundll32's URL handler on Windows, the link one word after it", () => {
		expect(browserCommand("win32", {}, URL_)).toStrictEqual({
			program: "rundll32.exe",
			args: ["url.dll,FileProtocolHandler", URL_],
		});
	});

	it("is open on macOS and xdg-open elsewhere", () => {
		expect(browserCommand("darwin", {}, URL_)).toStrictEqual({ program: "open", args: [URL_] });
		expect(browserCommand("linux", {}, URL_)).toStrictEqual({ program: "xdg-open", args: [URL_] });
		expect(browserCommand("freebsd", {}, URL_)).toStrictEqual({
			program: "xdg-open",
			args: [URL_],
		});
	});

	it("is $BROWSER on every system when set, and the default when it is blank", () => {
		for (const platform of ["win32", "darwin", "linux"] as const) {
			expect(browserCommand(platform, { BROWSER: " firefox " }, URL_)).toStrictEqual({
				program: "firefox",
				args: [URL_],
			});
		}
		expect(browserCommand("win32", { BROWSER: "  " }, URL_).program).toBe("rundll32.exe");
	});

	it("starts detached, with no shell and no console window, the link unchanged", async () => {
		const { start, calls } = fakeSpawn();
		expect(await systemBrowser("win32", {}, start).open(URL_)).toBe(true);
		expect(calls).toStrictEqual([
			{
				program: "rundll32.exe",
				args: ["url.dll,FileProtocolHandler", URL_],
				options: { detached: true, stdio: "ignore", shell: false, windowsHide: true },
			},
		]);
	});

	it("says it couldn't when the program can't start", async () => {
		expect(await systemBrowser("win32", {}, fakeSpawn(true).start).open(URL_)).toBe(false);
		const throws: Spawn = () => {
			throw new Error("EINVAL");
		};
		expect(await systemBrowser("linux", {}, throws).open(URL_)).toBe(false);
	});
});

const notWindows = process.platform === "win32" ? undefined : "rundll32.exe is Windows' own";

describe("on Windows", () => {
	// The opener itself, found without a shell and started hidden, as `shipfr open` starts it. Given no DLL, rundll32
	// opens nothing and exits.
	it.skipIf(notWindows !== undefined)(
		skipped("rundll32.exe starts with no shell and exits", notWindows),
		async () => {
			const { program } = browserCommand("win32", {}, URL_);
			const child = spawn(program, [], { ...BROWSER_SPAWN, detached: false });
			const exited = await new Promise<boolean>((resolve, reject) => {
				child.once("error", reject);
				child.once("exit", () => resolve(true));
			});
			expect(exited).toBe(true);
		},
	);
});
