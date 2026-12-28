import { describe, expect, it } from "vitest";
import {
	type DataFolderInput,
	isAbsolutePath,
	resolveDataFolder as located,
} from "../src/index.ts";

const home = "/home/dana";

/** The folder, or the refusal's message. */
function resolveDataFolder(input: DataFolderInput): string {
	const folder = located(input);
	return folder.ok ? folder.value : folder.error.message;
}

describe("isAbsolutePath", () => {
	// One place whatever folder, and on Windows whatever drive, a command runs in. The app's test holds the compile
	// cache's copy of the rule to the same paths.
	it.each([
		["/srv/shipfr", true, false],
		["//srv/shipfr", true, true],
		["C:\\ship", false, true],
		["c:/ship", false, true],
		["\\\\server\\share\\ship", false, true],
		["\\\\?\\C:\\ship", false, true],
		["C:ship", false, false],
		["C:", false, false],
		["\\ship", false, false],
		["~/ship", false, false],
		["~", false, false],
		["ship", false, false],
		["./ship", false, false],
		["../ship", false, false],
		["", false, false],
		[" /ship", false, false],
	])("%j: %s on Linux and macOS, %s on Windows", (path, unix, windows) => {
		expect(isAbsolutePath(path, "linux")).toBe(unix);
		expect(isAbsolutePath(path, "darwin")).toBe(unix);
		expect(isAbsolutePath(path, "win32")).toBe(windows);
	});
});

describe("resolveDataFolder", () => {
	it("uses SHIPFR_HOME on every platform", () => {
		for (const platform of ["darwin", "linux"] as const) {
			expect(resolveDataFolder({ env: { SHIPFR_HOME: "/tmp/sf" }, platform, home })).toBe(
				"/tmp/sf",
			);
		}
		expect(
			resolveDataFolder({ env: { SHIPFR_HOME: "D:\\sf" }, platform: "win32", home: "C:\\d" }),
		).toBe("D:\\sf");
	});

	it("refuses one that isn't an absolute path, and says what to write", () => {
		const input = {
			env: { SHIPFR_HOME: "~/sf" },
			platform: "linux",
			home,
			cwd: "/nowhere",
		} as const;
		expect(located(input)).toStrictEqual({
			ok: false,
			error: {
				code: "invalid_input",
				message: 'SHIPFR_HOME is "~/sf", which is not an absolute path.',
				hint: "Set SHIPFR_HOME to an absolute path, or unset it to use /home/dana/.local/share/shipfr. ShipFR expands no ~: for the folder in your home, write /home/dana/sf.",
				details: { variable: "SHIPFR_HOME", value: "~/sf" },
			},
		});
		const windows = located({
			env: { SHIPFR_HOME: "~\\sf" },
			platform: "win32",
			home: "C:\\Users\\dana",
		});
		expect(windows.ok ? "" : windows.error.hint).toContain("write C:\\Users\\dana\\sf.");
	});

	it("refuses a folder that hangs on a relative home, on none or on a relative LOCALAPPDATA", () => {
		expect(resolveDataFolder({ env: {}, platform: "linux", home: "rel" })).toBe(
			'HOME is "rel", which is not an absolute path.',
		);
		expect(resolveDataFolder({ env: {}, platform: "darwin", home: "" })).toBe(
			"ShipFR has no folder for its data: HOME is not set, and the system knows no home folder for this account.",
		);
		expect(
			resolveDataFolder({ env: { LOCALAPPDATA: "Local" }, platform: "win32", home: "C:\\d" }),
		).toBe('LOCALAPPDATA is "Local", which is not an absolute path.');
		expect(resolveDataFolder({ env: { XDG_DATA_HOME: "/xdg" }, platform: "linux", home: "" })).toBe(
			"/xdg/shipfr",
		);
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
