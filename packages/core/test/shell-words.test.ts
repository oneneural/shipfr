import { describe, expect, it } from "vitest";
import { fixShellOf, quotedWord, shellWord } from "../src/index.ts";

// SHIP-364.14: a path in a fix doctor prints is one word of the shell a person pastes it in (ADR 0036): sh on macOS
// and Linux, PowerShell on Windows. Windows runs each form in PowerShell itself (apps/shipfr doctor.test.ts).

describe("the shell a fix is written for", () => {
	it("is PowerShell on Windows and sh elsewhere", () => {
		expect(fixShellOf("win32")).toBe("powershell");
		expect(fixShellOf("linux")).toBe("sh");
		expect(fixShellOf("darwin")).toBe("sh");
	});
});

describe("a path as a PowerShell word", () => {
	it("stays bare when it is a usual Windows path, which cmd takes bare too", () => {
		for (const path of [
			"C:\\Users\\dana\\dev\\atlas",
			"C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\x",
			"\\\\server\\share\\atlas",
			"D:/work/atlas-2",
		]) {
			expect(shellWord(path, "powershell")).toBe(path);
		}
	});

	it("is double-quoted, as PowerShell and cmd both read it, when it holds a space or a sign PowerShell reads", () => {
		for (const path of [
			"C:\\Users\\dana\\my dev\\atlas",
			"C:\\Program Files (x86)\\atlas",
			"C:\\work\\a,b",
			"C:\\work\\a;b",
			"C:\\work\\a&b",
			"C:\\work\\@atlas",
			"C:\\work\\#1",
			"C:\\work\\{x}",
			"C:\\Users\\o'neil\\atlas",
			"-atlas",
		]) {
			expect(shellWord(path, "powershell")).toBe(`"${path}"`);
		}
	});

	it("is single-quoted, each single quote twice, when it holds what PowerShell expands in double quotes", () => {
		expect(shellWord("C:\\Users\\dana $x\\atlas", "powershell")).toBe(
			"'C:\\Users\\dana $x\\atlas'",
		);
		expect(shellWord("C:\\work\\a`b", "powershell")).toBe("'C:\\work\\a`b'");
		expect(shellWord("C:\\Users\\o'neil $x", "powershell")).toBe("'C:\\Users\\o''neil $x'");
		// PowerShell takes the curly quotes as quotes too.
		expect(shellWord("C:\\w\\\u201Cx\u201D", "powershell")).toBe("'C:\\w\\\u201Cx\u201D'");
		expect(shellWord("C:\\w $\\\u2019x", "powershell")).toBe("'C:\\w $\\\u2019\u2019x'");
	});

	it("is always quoted by quotedWord, as the icacls fix gives its folder", () => {
		expect(quotedWord("C:\\Users\\dana\\AppData\\Local\\shipfr", "powershell")).toBe(
			'"C:\\Users\\dana\\AppData\\Local\\shipfr"',
		);
		expect(quotedWord("C:\\Users\\$dana\\shipfr", "powershell")).toBe("'C:\\Users\\$dana\\shipfr'");
	});
});

describe("a path as an sh word", () => {
	it("stays bare when plain, else is single-quoted with a ' written '\\''", () => {
		expect(shellWord("/home/dana/dev/atlas", "sh")).toBe("/home/dana/dev/atlas");
		expect(shellWord("/home/dana/my dev", "sh")).toBe("'/home/dana/my dev'");
		expect(shellWord("/home/o'neil", "sh")).toBe("'/home/o'\\''neil'");
		expect(shellWord("/home/$x", "sh")).toBe("'/home/$x'");
		expect(quotedWord("/home/dana", "sh")).toBe("'/home/dana'");
	});
});
