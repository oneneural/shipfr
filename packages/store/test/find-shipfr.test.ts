import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tempRoot } from "../../../test/temp.ts";
import { findShipfr, leadsToShipfr, ownPathLeadsAlike } from "../src/index.ts";

// `install/path` (ADR 0034) finds `shipfr` as a client starting it does. On Windows a client starts it through
// `cmd /c` (ADR 0036, call 11), which tries each PATHEXT extension and never runs the extensionless sh shim npm writes
// beside shipfr.cmd; npm's and pnpm's .cmd shims name the entry from their own folder (SHIP-364.14). The platform is
// injected, so Windows' lookup is checked on any system.

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A folder of `files`, each executable, in a new temporary root. */
function folder(files: Record<string, string>): { root: string; bin: string } {
	const root = tempRoot("shipfr-find-");
	roots.push(root);
	const bin = join(root, "bin");
	mkdirSync(bin);
	for (const [name, text] of Object.entries(files)) {
		writeFileSync(join(bin, name), text);
		chmodSync(join(bin, name), 0o755);
	}
	return { root, bin };
}

/** This ShipFR's entry, as npm installs it under its prefix: `node_modules/shipfr/dist/bin.js` beside the shims. */
function entryIn(bin: string): string {
	const entry = join(bin, "node_modules", "shipfr", "dist", "bin.js");
	mkdirSync(join(bin, "node_modules", "shipfr", "dist"), { recursive: true });
	writeFileSync(entry, "");
	return entry;
}

const NPM_CMD = [
	"@ECHO off",
	"GOTO start",
	":find_dp0",
	"SET dp0=%~dp0",
	"EXIT /b",
	":start",
	"SETLOCAL",
	"CALL :find_dp0",
	'IF EXIST "%dp0%\\node.exe" (',
	'  SET "_prog=%dp0%\\node.exe"',
	") ELSE (",
	'  SET "_prog=node"',
	"  SET PATHEXT=%PATHEXT:;.JS;=;%",
	")",
	'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\shipfr\\dist\\bin.js" %*',
	"",
].join("\r\n");

const PNPM_CMD = [
	"@SETLOCAL",
	'@IF EXIST "%~dp0\\node.exe" (',
	'  "%~dp0\\node.exe"  "%~dp0\\node_modules\\shipfr\\dist\\bin.js" %*',
	") ELSE (",
	"  @SET PATHEXT=%PATHEXT:;.JS;=;%",
	'  node  "%~dp0\\node_modules\\shipfr\\dist\\bin.js" %*',
	")",
	"",
].join("\r\n");

const SH_SHIM =
	'#!/bin/sh\nbasedir=$(dirname "$0")\nexec node "$basedir/node_modules/shipfr/dist/bin.js" "$@"\n';

describe("findShipfr on Windows", () => {
	it("finds npm's shipfr.cmd as cmd does, never the sh shim beside it, and knows it runs this ShipFR", async () => {
		const { bin } = folder({ shipfr: SH_SHIM, "shipfr.cmd": NPM_CMD });
		const entry = entryIn(bin);
		const found = await findShipfr({ path: bin, entry, version: "1.0.0", platform: "win32" });
		expect(found).toMatchObject({ onPath: join(bin, "shipfr.cmd"), same: true });
		// Elsewhere the sh shim is the one a shell runs.
		const posix = await findShipfr({ path: bin, entry, version: "1.0.0", platform: "linux" });
		expect(posix).toMatchObject({ onPath: join(bin, "shipfr"), same: true });
	});

	it("reads pnpm's shim, and an absolute path in quotes, as wrappers of this ShipFR", async () => {
		const pnpm = folder({ "shipfr.cmd": PNPM_CMD });
		const entry = entryIn(pnpm.bin);
		expect(
			await findShipfr({ path: pnpm.bin, entry, version: "1.0.0", platform: "win32" }),
		).toMatchObject({ same: true });
		const own = folder({ "shipfr.cmd": `@"node" "${entry}" %*\r\n` });
		expect(
			await findShipfr({ path: own.bin, entry, version: "1.0.0", platform: "win32" }),
		).toMatchObject({ onPath: join(own.bin, "shipfr.cmd"), same: true });
		// A shim naming another ShipFR isn't this one.
		const other = folder({ "shipfr.cmd": NPM_CMD });
		entryIn(other.bin);
		expect(
			await findShipfr({ path: other.bin, entry, version: "1.0.0", platform: "win32" }),
		).toMatchObject({ onPath: join(other.bin, "shipfr.cmd"), same: false });
	});

	it("finds none where only the extensionless shim is, as cmd /c finds none", async () => {
		const { bin } = folder({ shipfr: SH_SHIM });
		const found = await findShipfr({
			path: bin,
			entry: entryIn(bin),
			version: "1.0.0",
			platform: "win32",
		});
		expect(found).toMatchObject({ onPath: null, same: false });
	});

	it("takes PATH's folders in order, and in each PATHEXT's order, cmd's own by default", async () => {
		const first = folder({ "shipfr.bat": "@exit /b 0\r\n" });
		const second = folder({ "shipfr.exe": "", "shipfr.cmd": NPM_CMD });
		const path = [first.bin, second.bin].join(delimiter);
		const entry = entryIn(second.bin);
		expect(await findShipfr({ path, entry, version: "1.0.0", platform: "win32" })).toMatchObject({
			onPath: join(first.bin, "shipfr.bat"),
			same: false,
		});
		expect(
			await findShipfr({ path: second.bin, entry, version: "1.0.0", platform: "win32" }),
		).toMatchObject({ onPath: join(second.bin, "shipfr.exe") });
		expect(
			await findShipfr({
				path: second.bin,
				entry,
				version: "1.0.0",
				platform: "win32",
				pathext: ".CMD;.EXE",
			}),
		).toMatchObject({ onPath: join(second.bin, "shipfr.cmd"), same: true });
	});
});

describe("what an entry's command or own PATH leads to", () => {
	it("is the same file as the PATH's shipfr or this one, whatever the path is called", async () => {
		const { root, bin } = folder({ shipfr: SH_SHIM, other: "#!/bin/sh\n" });
		const entry = entryIn(bin);
		symlinkSync(bin, join(root, "link"), "junction");
		mkdirSync(join(root, "shipfr"));
		const repository = join(root, "repository");
		mkdirSync(repository);
		// The same words as the one on the PATH: a script that names this ShipFR is no proof.
		writeFileSync(join(repository, "shipfr"), SH_SHIM.replaceAll("$basedir", bin));
		chmodSync(join(repository, "shipfr"), 0o755);
		const leads = (command: string, cwd: string | null = root) =>
			leadsToShipfr(command, cwd, { path: bin, entry, platform: "linux" });
		const yes = [
			await leads(join(bin, "shipfr")),
			await leads(join(root, "link", "shipfr")),
			await leads("./bin/shipfr"),
			await leads("bin/../bin/shipfr"),
			await leads(join(bin, "shipfr"), null),
		];
		const no = [
			await leads("./shipfr"),
			await leads("./other"),
			await leads("./gone/shipfr"),
			await leads(join(repository, "shipfr")),
			await leads("./shipfr", repository),
			await leads("./bin/shipfr", null),
			await leadsToShipfr("./gone", root, { path: "", entry: undefined }),
		];
		expect({ yes, no }).toStrictEqual({ yes: yes.map(() => true), no: no.map(() => false) });
	});

	it("is the person's shipfr and node, with no relative folder and none of the project's", async () => {
		const { root, bin } = folder({ shipfr: SH_SHIM, node: "#!/bin/sh\n" });
		symlinkSync(bin, join(root, "link"), "junction");
		const only = (name: string, file: string): string => {
			mkdirSync(join(root, name), { recursive: true });
			writeFileSync(join(root, name, file), "#!/bin/sh\n");
			chmodSync(join(root, name, file), 0o755);
			return join(root, name);
		};
		const otherNode = only("other-node", "node");
		const otherShipfr = only("other-shipfr", "shipfr");
		const tools = only("project/tools", "git");
		const ours = { path: bin, entry: undefined, platform: "linux" } as const;
		const alike = (folders: string[], programs: ("node" | "shipfr")[] = ["shipfr", "node"]) =>
			ownPathLeadsAlike(folders.join(delimiter), join(root, "project"), programs, ours);
		const yes = [
			await alike([bin]),
			await alike([join(root, "link")]),
			await alike([root, bin]),
			await alike([bin, otherNode, otherShipfr]),
			await alike([otherShipfr, bin], ["node"]),
		];
		const no = [
			await alike([otherNode, bin]),
			await alike([otherShipfr, bin]),
			await alike([otherNode, bin], ["node"]),
			await alike([root]),
			await alike([tools, bin]),
			await alike([bin, tools]),
			await alike([bin, "bin"]),
			await alike([bin, ""]),
		];
		expect({ yes, no }).toStrictEqual({ yes: yes.map(() => true), no: no.map(() => false) });
	});

	it("adds an extension on Windows as cmd does, and compares names as the file system does", async () => {
		const { root, bin } = folder({ shipfr: SH_SHIM, "shipfr.cmd": NPM_CMD, "shipfr.ps1": "" });
		const leads = (command: string) =>
			leadsToShipfr(command, root, { path: bin, entry: undefined, platform: "win32" });
		expect(await leads(join(bin, "shipfr"))).toBe(true);
		expect(await leads(join(bin, "shipfr.cmd"))).toBe(true);
		expect(await leads(join(bin, "shipfr.ps1"))).toBe(false);
		// Another case is the same file only where the file system says so (Windows, macOS).
		const upper = join(bin, "SHIPFR.CMD");
		expect(await leads(upper)).toBe(existsSync(upper));
	});
});
