import { describe, expect, it } from "vitest";
import { windowsNameProblem, windowsPathProblem } from "../src/doc-paths.ts";

// Names Windows can't hold (ADR 0036): refused when ShipFR makes a file or folder, on every system (SHIP-364.3).

describe("windowsNameProblem", () => {
	it.each([
		"con",
		"CON",
		"Con.md",
		"nul.md",
		"prn",
		"aux.tar.gz",
		"com1",
		"COM9.md",
		"lpt1",
		"LPT9.txt",
	])("refuses the device name %j", (name) => {
		expect(windowsNameProblem(name)).toContain("a name Windows keeps for a device");
	});

	it.each([
		["notes.", "ends in a dot"],
		["notes ", "ends in a space"],
		["a<b", "holds `<`"],
		["a>b", "holds `>`"],
		["a:b", "holds `:`"],
		['a"b', 'holds `"`'],
		["a|b", "holds `|`"],
		["a?b", "holds `?`"],
		["a*b", "holds `*`"],
		["a\u0001b", "control character"],
	])("refuses %j: %s", (name, why) => {
		expect(windowsNameProblem(name)).toContain(why);
	});

	it.each([
		"console.md",
		"connect",
		"null.md",
		"com0",
		"com10",
		"lpt",
		"auxiliary.md",
		".hidden",
		"a.b.md",
		"notes",
		"émigré.md",
	])("accepts %j", (name) => {
		expect(windowsNameProblem(name)).toBeNull();
	});
});

describe("windowsPathProblem", () => {
	it("names the first segment Windows can't hold, and accepts a path of names it can", () => {
		expect(windowsPathProblem("docs/con/a.md")).toContain("`con`");
		expect(windowsPathProblem("docs/x./nul.md")).toContain("`x.`");
		expect(windowsPathProblem("docs/guides/setup.md")).toBeNull();
		expect(windowsPathProblem(".")).toBeNull();
	});
});
