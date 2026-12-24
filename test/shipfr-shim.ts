import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

// A test that needs `shipfr` on PATH writes it here, as an install leaves it: an sh script on macOS and Linux, and on
// Windows `shipfr.cmd`, as npm writes. There a client and `shipfr mcp doctor` start it with `cmd /c shipfr` (ADR 0036,
// call 11), which finds only a name with an extension from PATHEXT, never an extensionless script (SHIP-364.24). A
// stand-in for a program ShipFR starts by its path, without a shell, is `program`'s (test/program.ts).

/**
 * Writes a `shipfr` in `folder` that runs `entry` with this node, the arguments it was given and `env` added to its
 * environment, and answers its path. No value may hold a quote, or on Windows a `%`.
 */
export function shipfrShim(
	folder: string,
	entry: string,
	env: Readonly<Record<string, string>> = {},
): string {
	const windows = process.platform === "win32";
	const path = join(folder, windows ? "shipfr.cmd" : "shipfr");
	const variables = Object.entries(env);
	const lines = windows
		? [
				"@echo off",
				...variables.map(([name, value]) => `set "${name}=${value}"`),
				`"${process.execPath}" "${entry}" %*`,
				"",
			].join("\r\n")
		: [
				"#!/bin/sh",
				...variables.map(([name, value]) => `export ${name}='${value}'`),
				`exec "${process.execPath}" "${entry}" "$@"`,
				"",
			].join("\n");
	writeFileSync(path, lines);
	chmodSync(path, 0o755);
	return path;
}
