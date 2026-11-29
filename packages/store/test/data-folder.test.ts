import { describe, expect, it } from "vitest";
import { resolveDataFolder } from "../src/index.ts";

const home = "/home/dana";

describe("resolveDataFolder", () => {
	it("uses SHIPFR_HOME on every platform", () => {
		for (const platform of ["darwin", "linux", "win32"] as const) {
			expect(resolveDataFolder({ env: { SHIPFR_HOME: "/tmp/sf" }, platform, home })).toBe(
				"/tmp/sf",
			);
		}
	});

	it("ignores an empty SHIPFR_HOME", () => {
		expect(resolveDataFolder({ env: { SHIPFR_HOME: "" }, platform: "linux", home })).toBe(
			"/home/dana/.local/share/shipfr",
		);
	});

	it("uses Application Support on macOS", () => {
		expect(resolveDataFolder({ env: {}, platform: "darwin", home: "/Users/dana" })).toBe(
			"/Users/dana/Library/Application Support/shipfr",
		);
	});

	it("uses XDG_DATA_HOME on Linux, or ~/.local/share", () => {
		expect(resolveDataFolder({ env: { XDG_DATA_HOME: "/xdg" }, platform: "linux", home })).toBe(
			"/xdg/shipfr",
		);
		expect(resolveDataFolder({ env: {}, platform: "linux", home })).toBe(
			"/home/dana/.local/share/shipfr",
		);
		expect(
			resolveDataFolder({ env: { XDG_DATA_HOME: "relative" }, platform: "freebsd", home }),
		).toBe("/home/dana/.local/share/shipfr");
	});

	it("uses LOCALAPPDATA on Windows", () => {
		expect(
			resolveDataFolder({
				env: { LOCALAPPDATA: "C:\\Users\\dana\\AppData\\Local" },
				platform: "win32",
				home: "C:\\Users\\dana",
			}),
		).toBe("C:\\Users\\dana\\AppData\\Local\\shipfr");
		expect(resolveDataFolder({ env: {}, platform: "win32", home: "C:\\Users\\dana" })).toBe(
			"C:\\Users\\dana\\AppData\\Local\\shipfr",
		);
	});
});
