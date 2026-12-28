import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { program } from "../../../test/program.ts";
import {
	type AclRun,
	type AclTools,
	createHealthFiles,
	daclOf,
	type FolderGuard,
	folderGuardFor,
	makeDataFolder,
	makeDataFolderSync,
	noFolderGuard,
	protectArguments,
	protectCommand,
	savedSddl,
	whoamiSid,
	windowsFolderGuard,
	windowsSystemRoot,
	windowsTool,
} from "../src/index.ts";

// ADR 0036, call 9: on Windows the data folder is private by its access list, set with icacls when ShipFR creates the
// folder and read back by doctor. The tools are faked here; apps/shipfr/test/data-folder-acl.test.ts runs them on
// Windows.

const USER = "S-1-5-21-1111-2222-3333-1001";
const INHERITED_PRIVATE = `D:AI(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;FA;;;${USER})`;
const PROTECTED_PRIVATE = `D:PAI(A;OICI;FA;;;${USER})(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)`;

const folders: string[] = [];
afterEach(() => {
	vi.unstubAllEnvs();
	for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
function temp(): string {
	const root = mkdtempSync(join(tmpdir(), "shipfr-acl-test-"));
	folders.push(root);
	return root;
}

describe("daclOf", () => {
	it("reads the built-in Administrator, which SDDL names LA, as the user it is (run 48684701281)", () => {
		// The CI runner's user is the built-in Administrator: icacls /save writes its SID as `LA`, its domain's -500.
		const admin = "S-1-5-21-3844424287-2097225502-1594716964-500";
		const made = "D:PAI(A;OICI;FA;;;LA)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)";
		const inherited = "D:AI(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;FA;;;LA)";
		expect(daclOf(made, admin)).toStrictEqual({ kind: "private" });
		expect(daclOf(inherited, admin)).toStrictEqual({ kind: "private" });
		// Another account: the Administrator is someone else, named by SID, as are its domain's other aliases.
		const dana = "S-1-5-21-3844424287-2097225502-1594716964-1001";
		expect(daclOf(`${made}(A;;FR;;;LG)(A;;FR;;;DU)`, dana)).toStrictEqual({
			kind: "open",
			others: [
				"S-1-5-21-3844424287-2097225502-1594716964-500",
				"S-1-5-21-3844424287-2097225502-1594716964-501",
				"S-1-5-21-3844424287-2097225502-1594716964-513",
			],
		});
		// A user SID with no domain part: the alias can't be told, so it counts as another account.
		expect(daclOf(made, "S-1-5-18")).toStrictEqual({ kind: "open", others: ["LA"] });
	});

	it("is private with only the user, SYSTEM and Administrators, inherited or not", () => {
		expect(daclOf(INHERITED_PRIVATE, USER)).toStrictEqual({ kind: "private" });
		expect(daclOf(PROTECTED_PRIVATE, USER)).toStrictEqual({ kind: "private" });
		// An inherit-only CREATOR OWNER entry, a deny entry and an audit entry in the SACL let no one else in.
		expect(
			daclOf(`${PROTECTED_PRIVATE}(A;OICIIO;FA;;;CO)(D;;FA;;;WD)S:AI(AU;SA;FA;;;WD)`, USER),
		).toStrictEqual({ kind: "private" });
	});

	it("names every other account an allow entry lets in, by SID", () => {
		expect(daclOf(`${INHERITED_PRIVATE}(A;OICIID;0x1200a9;;;BU)(A;;FR;;;AU)`, USER)).toStrictEqual({
			kind: "open",
			others: ["S-1-5-32-545", "S-1-5-11"],
		});
		expect(
			daclOf(`${PROTECTED_PRIVATE}(A;OICI;FA;;;S-1-5-21-1111-2222-3333-1002)`, USER),
		).toStrictEqual({ kind: "open", others: ["S-1-5-21-1111-2222-3333-1002"] });
		// CREATOR OWNER on the folder itself (not inherit-only), and an inherit-only entry for Users.
		expect(daclOf(`${PROTECTED_PRIVATE}(A;;FA;;;CO)(A;OICIIO;FR;;;BU)`, USER)).toStrictEqual({
			kind: "open",
			others: ["S-1-3-0", "S-1-5-32-545"],
		});
		expect(daclOf("D:NO_ACCESS_CONTROL", USER)).toStrictEqual({
			kind: "open",
			others: ["S-1-1-0"],
		});
	});

	it("is undefined for text with no DACL", () => {
		expect(daclOf("", USER)).toBeUndefined();
		expect(daclOf("O:BAG:SY", USER)).toBeUndefined();
	});
});

describe("the tools' output", () => {
	it("whoamiSid reads the SID of whoami /user /fo csv /nh", () => {
		expect(whoamiSid(`"fv-az1\\runneradmin","${USER}"\r\n`)).toBe(USER);
		expect(whoamiSid("ERROR: access denied\r\n")).toBeUndefined();
	});

	it("savedSddl reads the descriptor icacls /save wrote, UTF-16 or UTF-8", () => {
		const text = `data\r\n${PROTECTED_PRIVATE}\r\n`;
		expect(savedSddl(Buffer.from(text, "utf16le"))).toBe(PROTECTED_PRIVATE);
		expect(savedSddl(Buffer.from(`\uFEFF${text}`, "utf16le"))).toBe(PROTECTED_PRIVATE);
		expect(savedSddl(Buffer.from(text, "utf8"))).toBe(PROTECTED_PRIVATE);
		expect(savedSddl(Buffer.from("data\r\n", "utf8"))).toBeUndefined();
	});

	it("makes a folder private to the user, SYSTEM and Administrators by SID, with nothing inherited", () => {
		expect(protectArguments("C:\\Users\\bob\\ShipFR data", USER)).toStrictEqual([
			"C:\\Users\\bob\\ShipFR data",
			"/inheritance:r",
			"/grant:r",
			`*${USER}:(OI)(CI)F`,
			"*S-1-5-18:(OI)(CI)F",
			"*S-1-5-32-544:(OI)(CI)F",
		]);
		expect(protectCommand("C:\\Users\\bob\\ShipFR data", USER)).toBe(
			`icacls "C:\\Users\\bob\\ShipFR data" /inheritance:r /grant:r "*${USER}:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F"`,
		);
	});

	it("removes every other account's explicit entry, which /grant:r and /inheritance:r both keep (run 48689338509)", () => {
		// An explicit Users entry, as `icacls <folder> /grant *S-1-5-32-545:(OI)(CI)RX` leaves it, and one for Everyone.
		const sddl = `${PROTECTED_PRIVATE}(A;OICI;0x1200a9;;;BU)(A;;FR;;;WD)`;
		const read = daclOf(sddl, USER);
		expect(read).toStrictEqual({ kind: "open", others: ["S-1-5-32-545", "S-1-1-0"] });
		const others = read?.kind === "open" ? read.others : [];
		expect(protectArguments("C:\\data", USER, others)).toStrictEqual([
			"C:\\data",
			"/inheritance:r",
			"/remove:g",
			"*S-1-5-32-545",
			"*S-1-1-0",
			"/grant:r",
			`*${USER}:(OI)(CI)F`,
			"*S-1-5-18:(OI)(CI)F",
			"*S-1-5-32-544:(OI)(CI)F",
		]);
		expect(protectCommand("C:\\data", USER, others)).toBe(
			`icacls "C:\\data" /inheritance:r /remove:g "*S-1-5-32-545" "*S-1-1-0" /grant:r "*${USER}:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F"`,
		);
		// An alias that names no SID icacls takes is left out, not passed on as an invalid one.
		expect(protectArguments("C:\\data", USER, ["LA"])).toStrictEqual(
			protectArguments("C:\\data", USER),
		);
	});
});

/** Fake whoami and icacls: `/save` writes `sddl` (UTF-16, as icacls does) unless `code` says it failed. */
function fakeTools(
	options: { sddl?: string; icacls?: number; whoami?: number } = {},
): AclTools & { calls: string[][] } {
	const calls: string[][] = [];
	const answer = (tool: "icacls" | "whoami", args: readonly string[]): AclRun => {
		calls.push([tool, ...args]);
		if (tool === "whoami") {
			return options.whoami === undefined || options.whoami === 0
				? { code: 0, stdout: `"host\\bob","${USER}"\r\n`, stderr: "" }
				: { code: options.whoami, stdout: "", stderr: "ERROR: no token\r\n" };
		}
		if (options.icacls !== undefined && options.icacls !== 0) {
			return { code: options.icacls, stdout: "", stderr: "C:\\x: Access is denied.\r\n" };
		}
		if (args[1] === "/save") {
			writeFileSync(
				args[2] ?? "",
				Buffer.from(`data\r\n${options.sddl ?? PROTECTED_PRIVATE}\r\n`, "utf16le"),
			);
		}
		return { code: 0, stdout: "processed file: x\r\nSuccessfully processed 1 files", stderr: "" };
	};
	return { calls, run: async (tool, args) => answer(tool, args), runSync: answer };
}

describe("windowsFolderGuard", () => {
	it("protects a folder with the user's SID, asked of whoami once", async () => {
		const tools = fakeTools();
		const guard = windowsFolderGuard(tools);
		await guard.protect("C:\\data");
		guard.protectSync("D:\\other");
		expect(tools.calls).toStrictEqual([
			["whoami", "/user", "/fo", "csv", "/nh"],
			["icacls", ...protectArguments("C:\\data", USER)],
			["icacls", ...protectArguments("D:\\other", USER)],
		]);
	});

	it("throws, saying why, when icacls or whoami fails", async () => {
		await expect(windowsFolderGuard(fakeTools({ icacls: 5 })).protect("C:\\data")).rejects.toThrow(
			"icacls couldn't make C:\\data private (exit 5: C:\\x: Access is denied.)",
		);
		expect(() => windowsFolderGuard(fakeTools({ whoami: 1 })).protectSync("C:\\data")).toThrow(
			"whoami didn't give this user's SID (exit 1: ERROR: no token)",
		);
	});

	it("reads a folder's access list back by SID, leaving no file behind", async () => {
		// A temporary folder of its own: the system's is shared with every other test and ShipFR process.
		const own = temp();
		for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, own);
		expect(tmpdir()).toBe(own);
		expect(await windowsFolderGuard(fakeTools()).read("C:\\data")).toStrictEqual({
			kind: "private",
			user: USER,
		});
		expect(
			await windowsFolderGuard(fakeTools({ sddl: `${INHERITED_PRIVATE}(A;OICIID;RX;;;BU)` })).read(
				"C:\\data",
			),
		).toStrictEqual({ kind: "open", others: ["S-1-5-32-545"], user: USER });
		expect(readdirSync(own)).toStrictEqual([]);
	});

	it("says why an access list can't be read", async () => {
		expect(await windowsFolderGuard(fakeTools({ icacls: 2 })).read("C:\\data")).toStrictEqual({
			kind: "unreadable",
			cause: "icacls failed (exit 2: C:\\x: Access is denied.)",
		});
		expect(await windowsFolderGuard(fakeTools({ whoami: 1 })).read("C:\\data")).toMatchObject({
			kind: "unreadable",
		});
		expect(await windowsFolderGuard(fakeTools({ sddl: "O:BA" })).read("C:\\data")).toStrictEqual({
			kind: "unreadable",
			cause: "icacls gave no access list",
		});
	});

	it("is the guard on Windows only", async () => {
		expect(folderGuardFor("linux")).toBe(noFolderGuard);
		expect(folderGuardFor("darwin")).toBe(noFolderGuard);
		expect(folderGuardFor("win32")).not.toBe(noFolderGuard);
		expect(await noFolderGuard.read("/data")).toBeNull();
	});

	it("runs whoami and icacls from the system folder, never from the PATH (SHIP-364.18)", async () => {
		// A PATH without the system folder (a test's empty one, or a person's) found neither tool: the data folder couldn't
		// be made private and the command failed with io.failure. Stand-ins in a system folder of the test's own record
		// what they ran; the PATH given holds nothing.
		const root = temp();
		const system = join(root, "System32");
		const empty = join(root, "empty");
		mkdirSync(system);
		mkdirSync(empty);
		const log = join(root, "calls.log");
		const standIn = (tool: string, stdout: string): void => {
			// ShipFR runs `<tool>.exe`; on Windows program() adds the `.exe` itself.
			program(
				join(system, process.platform === "win32" ? tool : `${tool}.exe`),
				[
					'const fs = process.getBuiltinModule("node:fs");',
					`fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify([${JSON.stringify(tool)}, ...process.argv.slice(2)]) + "\\n");`,
					`process.stdout.write(${JSON.stringify(stdout)});`,
				].join("\n"),
			);
		};
		standIn("whoami", `"host\\bob","${USER}"\r\n`);
		standIn("icacls", "Successfully processed 1 files\r\n");
		const guard = folderGuardFor("win32", { SystemRoot: root, PATH: empty });
		await guard.protect("C:\\data");
		guard.protectSync("D:\\other");
		const calls = readFileSync(log, "utf8")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line) as string[]);
		expect(calls).toStrictEqual([
			["whoami", "/user", "/fo", "csv", "/nh"],
			["icacls", ...protectArguments("C:\\data", USER)],
			["icacls", ...protectArguments("D:\\other", USER)],
		]);
	});

	it("finds the system root in SystemRoot, else windir, else C:\\Windows", () => {
		expect(windowsSystemRoot({ SystemRoot: "D:\\WinNT", windir: "E:\\Windows" })).toBe("D:\\WinNT");
		expect(windowsSystemRoot({ windir: "E:\\Windows" })).toBe("E:\\Windows");
		expect(windowsSystemRoot({ SystemRoot: "", PATH: "C:\\empty" })).toBe("C:\\Windows");
	});

	it("names a tool by its full path in the system folder", () => {
		expect(windowsTool("netstat", { SystemRoot: "D:\\WinNT" })).toBe(
			join("D:\\WinNT", "System32", "netstat.exe"),
		);
		expect(windowsTool("cmd", {})).toBe(join("C:\\Windows", "System32", "cmd.exe"));
	});
});

/** A guard that records what it protects, and fails when told to. */
function recording(fail = false): FolderGuard & { protected: string[] } {
	const made: string[] = [];
	const protect = (folder: string): void => {
		made.push(folder);
		if (fail) throw new Error("icacls couldn't make it private");
	};
	return {
		protected: made,
		protect: async (folder) => protect(folder),
		protectSync: protect,
		read: async () => null,
	};
}

describe("makeDataFolder", () => {
	it("protects the data folder when it creates it, parents and all, and never one already there", async () => {
		for (const make of [makeDataFolder, makeDataFolderSync]) {
			const data = join(temp(), "a", "b", "shipfr");
			const guard = recording();
			await make(data, guard);
			expect(existsSync(data)).toBe(true);
			await make(data, guard);
			expect(guard.protected).toStrictEqual([data]);
		}
	});

	it("removes the new folder and fails when it can't be made private, so the next write tries again", async () => {
		for (const make of [makeDataFolder, makeDataFolderSync]) {
			const data = join(temp(), "shipfr");
			await expect(async () => make(data, recording(true))).rejects.toThrow(
				"icacls couldn't make it private",
			);
			expect(existsSync(data)).toBe(false);
			const guard = recording();
			await make(data, guard);
			expect(guard.protected).toStrictEqual([data]);
		}
	});

	it("is how every store makes the data folder", () => {
		const src = join(import.meta.dirname, "..", "src");
		const direct = readdirSync(src)
			.filter((name) => name.endsWith(".ts") && name !== "windows-acl.ts")
			.filter((name) =>
				/\bmkdir(?:Sync)?\(\s*dataFolder\b/.test(readFileSync(join(src, name), "utf8")),
			);
		expect(direct).toStrictEqual([]);
	});
});

describe("doctor's look at the data folder (ADR 0036)", () => {
	const open: FolderGuard = {
		...noFolderGuard,
		read: async () => ({ kind: "open", others: ["S-1-5-32-545"], user: USER }),
	};

	it("gives an open access list with the command that makes it private", async () => {
		const data = join(temp(), "shipfr");
		mkdirSync(data);
		expect(await createHealthFiles(data, { guard: open }).inspectFolder()).toMatchObject({
			kind: "folder",
			acl: {
				kind: "open",
				others: ["S-1-5-32-545"],
				fix: protectCommand(data, USER, ["S-1-5-32-545"]),
			},
		});
	});

	it("reads no access list of a missing folder, or where privacy is a mode", async () => {
		const data = join(temp(), "shipfr");
		expect(await createHealthFiles(data, { guard: open }).inspectFolder()).not.toHaveProperty(
			"acl",
		);
		mkdirSync(data);
		expect(
			await createHealthFiles(data, { guard: noFolderGuard }).inspectFolder(),
		).not.toHaveProperty("acl");
	});
});
