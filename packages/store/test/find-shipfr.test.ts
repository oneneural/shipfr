import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tempRoot } from "../../../test/temp.ts";
import { findShipfr } from "../src/index.ts";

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
