import { posix, win32 } from "node:path";
import { describe, expect, it } from "vitest";
import { createMachinePaths } from "../src/index.ts";

// The machine path rules (ADR 0036, call 7), each platform's checked on every system: Node's `win32` and `posix`
// path modules work the same on any host.

describe("machine paths on Windows", () => {
	const paths = createMachinePaths("win32");

	it("resolves a path from a folder to the native form, without a trailing separator", () => {
		expect(paths.resolve("C:\\Users\\dana", "dev\\atlas")).toBe("C:\\Users\\dana\\dev\\atlas");
		expect(paths.resolve("C:\\Users\\dana", "dev/atlas/")).toBe("C:\\Users\\dana\\dev\\atlas");
		expect(paths.resolve("C:\\Users\\dana\\dev", "..\\work")).toBe("C:\\Users\\dana\\work");
		expect(paths.resolve("C:\\Users\\dana", "D:\\atlas")).toBe("D:\\atlas");
		expect(paths.resolve("C:\\Users\\dana", "\\\\server\\share\\atlas")).toBe(
			"\\\\server\\share\\atlas",
		);
		expect(paths.resolve("C:\\Users\\dana", "C:\\")).toBe("C:\\");
	});

	it("names one place by any case, either separator and a trailing separator", () => {
		expect(paths.same("C:\\dev\\atlas", "c:\\dev\\atlas")).toBe(true);
		expect(paths.same("C:\\dev\\atlas", "C:/Dev/Atlas/")).toBe(true);
		expect(paths.same("\\\\server\\share\\atlas", "\\\\SERVER\\share\\Atlas")).toBe(true);
		expect(paths.same("C:\\dev\\atlas", "D:\\dev\\atlas")).toBe(false);
		expect(paths.same("C:\\dev\\atlas", "C:\\dev\\atlas2")).toBe(false);
	});

	it("finds a path inside a folder by the same rules, never a sibling sharing its start", () => {
		expect(paths.inside("C:\\dev\\atlas", "c:\\DEV\\atlas\\src")).toBe(true);
		expect(paths.inside("C:\\dev\\atlas", "C:\\dev\\atlas")).toBe(true);
		expect(paths.inside("C:\\dev\\atlas\\", "C:/dev/atlas/src")).toBe(true);
		expect(paths.inside("C:\\", "C:\\dev")).toBe(true);
		expect(paths.inside("C:\\dev\\atlas", "C:\\dev\\atlas-2")).toBe(false);
		expect(paths.inside("C:\\dev\\atlas", "D:\\dev\\atlas\\src")).toBe(false);
	});

	it("names a drive by this machine's administrative share of it, \\\\localhost\\C$ or \\\\127.0.0.1\\C$", () => {
		expect(paths.same("C:\\dev\\atlas", "\\\\localhost\\C$\\dev\\atlas")).toBe(true);
		expect(paths.same("C:\\dev\\atlas", "\\\\LOCALHOST\\c$\\Dev\\Atlas\\")).toBe(true);
		expect(paths.same("C:\\dev\\atlas", "\\\\127.0.0.1\\C$\\dev\\atlas")).toBe(true);
		expect(paths.same("D:\\work", "//localhost/d$/work")).toBe(true);
		expect(paths.same("\\\\localhost\\C$\\dev", "\\\\127.0.0.1\\c$\\dev")).toBe(true);
		expect(paths.same("C:\\", "\\\\localhost\\C$")).toBe(true);
		expect(paths.same("C:\\", "\\\\localhost\\C$\\")).toBe(true);
		expect(paths.same("C:\\dev\\atlas", "\\\\localhost\\D$\\dev\\atlas")).toBe(false);
		expect(paths.inside("C:\\dev\\atlas", "\\\\localhost\\C$\\dev\\atlas\\src")).toBe(true);
		expect(paths.inside("\\\\127.0.0.1\\C$\\dev\\atlas", "c:\\dev\\atlas\\src")).toBe(true);
		expect(paths.inside("\\\\localhost\\C$", "C:\\dev")).toBe(true);
		expect(paths.inside("C:\\dev\\atlas", "\\\\localhost\\C$\\dev\\atlas-2")).toBe(false);
	});

	it("never takes another machine's share, or another share of this one, for a local drive", () => {
		for (const other of [
			"\\\\server\\C$\\dev\\atlas",
			"\\\\localhost.example\\C$\\dev\\atlas",
			"\\\\127.0.0.2\\C$\\dev\\atlas",
			"\\\\10.0.0.5\\C$\\dev\\atlas",
			"\\\\localhost\\C\\dev\\atlas",
			"\\\\localhost\\CC$\\dev\\atlas",
			"\\\\localhost\\dev\\atlas",
			"\\\\localhost\\C$dev\\atlas",
		]) {
			if (paths.same("C:\\dev\\atlas", other) || paths.inside("C:\\dev", other)) {
				expect.fail(`${other} was taken for C:\\dev\\atlas`);
			}
		}
		expect(paths.same("\\\\server\\C$\\dev\\atlas", "\\\\SERVER\\c$\\dev\\atlas")).toBe(true);
		expect(paths.same("\\\\server\\C$\\dev\\atlas", "\\\\localhost\\C$\\dev\\atlas")).toBe(false);
	});
});

describe("machine paths on macOS and Linux", () => {
	const paths = createMachinePaths("linux");

	it("resolves from a folder, and compares paths exactly, as the system gives real paths in one spelling", () => {
		expect(paths.resolve("/home/dana", "dev/atlas/")).toBe("/home/dana/dev/atlas");
		expect(paths.resolve("/home/dana/dev", "../work")).toBe("/home/dana/work");
		expect(paths.same("/home/dana/atlas", "/home/dana/atlas")).toBe(true);
		expect(paths.same("/home/dana/atlas", "/home/dana/Atlas")).toBe(false);
		expect(paths.inside("/home/dana", "/home/dana/atlas")).toBe(true);
		expect(paths.inside("/", "/home")).toBe(true);
		expect(paths.inside("/home/dana", "/home/danaX")).toBe(false);
		expect(paths.inside("/home/dana", "/home/dana\\x")).toBe(false);
		expect(createMachinePaths("darwin").same("/Users/dana", "/Users/dana")).toBe(true);
	});
});

describe("telling an absolute path", () => {
	it.each([
		// path, on Windows, on macOS and Linux
		["C:\\dev\\atlas", true, false],
		["c:/dev/atlas", true, false],
		["C:\\", true, false],
		["\\\\server\\share\\atlas", true, false],
		["//server/share/atlas", true, true],
		["\\dev\\atlas", true, false],
		["/dev/atlas", true, true],
		["/", true, true],
		["C:", false, false],
		["C:dev\\atlas", false, false],
		["1:\\dev", false, false],
		["dev\\atlas", false, false],
		["dev/atlas", false, false],
		["./atlas", false, false],
		["..\\atlas", false, false],
		["~/atlas", false, false],
		[" /dev/atlas", false, false],
		["", false, false],
	])("%j: %s on Windows, %s on macOS and Linux, as node:path says", (path, windows, other) => {
		expect(createMachinePaths("win32").absolute(path)).toBe(windows);
		expect(win32.isAbsolute(path)).toBe(windows);
		for (const platform of ["linux", "darwin"] as const) {
			expect(createMachinePaths(platform).absolute(path)).toBe(other);
		}
		expect(posix.isAbsolute(path)).toBe(other);
	});
});

describe("joining a project path onto a machine path", () => {
	it("uses each system's separator, never a literal / onto a Windows path", () => {
		const windows = createMachinePaths("win32");
		expect(windows.join("C:\\Users\\dana\\atlas", ".shipfr/issues")).toBe(
			"C:\\Users\\dana\\atlas\\.shipfr\\issues",
		);
		expect(windows.join("C:\\data\\shipfr\\", "backups", "ATL-1.zip")).toBe(
			"C:\\data\\shipfr\\backups\\ATL-1.zip",
		);
		expect(windows.join("\\\\server\\share\\atlas", "docs/a.md")).toBe(
			"\\\\server\\share\\atlas\\docs\\a.md",
		);
		const linux = createMachinePaths("linux");
		expect(linux.join("/home/dana/atlas", ".shipfr/issues")).toBe(
			"/home/dana/atlas/.shipfr/issues",
		);
		expect(linux.join("/home/dana/data/", "backups", "ATL-1.zip")).toBe(
			"/home/dana/data/backups/ATL-1.zip",
		);
	});
});
