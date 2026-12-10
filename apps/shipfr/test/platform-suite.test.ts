import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PLATFORM_AREAS, PLATFORM_FILES, platformFiles } from "../../../test/platform.ts";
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
		expect(platformFiles("packages/core")).toStrictEqual([]);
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
