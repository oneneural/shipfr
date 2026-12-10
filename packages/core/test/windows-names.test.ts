import { describe, expect, it } from "vitest";
import { windowsMadeProblem, windowsNameProblem } from "../src/doc-paths.ts";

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
		"COM\u00b9",
		"com\u00b2.md",
		"COM\u00b3",
		"lpt\u00b9.txt",
		"LPT\u00b2",
		"Lpt\u00b3",
		"CONIN$",
		"conout$.md",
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
		"conin",
		"conout.md",
		"com\u2074",
	])("accepts %j", (name) => {
		expect(windowsNameProblem(name)).toBeNull();
	});
});

describe("windowsMadeProblem", () => {
	const there = (folders: readonly string[]) => async (folder: string) => folders.includes(folder);

	it("names the first folder it makes that Windows can't hold, and the file's own name", async () => {
		expect(await windowsMadeProblem("docs/con/a.md", there(["docs"]))).toContain("`con`");
		expect(await windowsMadeProblem("docs/x./nul.md", there(["docs"]))).toContain("`x.`");
		expect(await windowsMadeProblem("docs/guides/nul.md", there(["docs"]))).toContain("`nul.md`");
		expect(await windowsMadeProblem("docs/guides/setup.md", there([]))).toBeNull();
	});

	it("leaves a folder already there as it is, and checks every folder below the first it makes", async () => {
		expect(await windowsMadeProblem("Notes: inbox/a.md", there(["Notes: inbox"]))).toBeNull();
		expect(await windowsMadeProblem("a./b?/c.md", there(["a.", "a./b?"]))).toBeNull();
		expect(await windowsMadeProblem("a./b?/c.md", there(["a."]))).toContain("`b?`");
		// Once one folder is missing, every folder below it is made too, whatever the check would say of it.
		expect(await windowsMadeProblem("new/con/c.md", there(["new/con"]))).toContain("`con`");
	});
});
