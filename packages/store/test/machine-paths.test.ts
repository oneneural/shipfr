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
