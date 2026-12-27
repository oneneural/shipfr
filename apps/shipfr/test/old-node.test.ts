import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { cachedOldNodes, namedImports, reportsNode } from "../scripts/old-node.ts";
import { compileCacheFolder } from "../src/compile-cache.ts";
import { nodeWords, unsupportedNodeLine } from "../src/node-version.ts";
import { machine, VERSION } from "./harness.ts";
import { SUPPORTED_NODES, UNSUPPORTED_NODES } from "./nodes.ts";
import { bin, shipfr } from "./service-harness.ts";

// SHIP-309, SHIP-697: on a Node outside the package's `engines.node`, `shipfr` says which ones it runs on, in one line
// on stderr, before it loads anything that Node can't. The real ones are docs/releasing.md's; here this Node reports
// itself as another.

const { engines } = JSON.parse(
	readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { engines: { node: string } };
const MINIMUM = "24.16.0";
const line = (node: string): string =>
	`error: ShipFR needs Node 24 (24.16.0 or later) or Node 26.1.0 or later, and this is Node ${node}. Install one of these from https://nodejs.org, then run shipfr again.`;

describe("unsupportedNodeLine", () => {
	it.each(UNSUPPORTED_NODES)("refuses Node %s", (node) => {
		expect(unsupportedNodeLine(node, engines.node)).toBe(line(node));
	});

	it.each(SUPPORTED_NODES)("takes Node %s", (node) => {
		expect(unsupportedNodeLine(node, engines.node)).toBeUndefined();
	});

	it("takes any Node when the range or the version can't be read", () => {
		for (const range of ["", "24.16.0", ">=24.16", "^24.16.0 || 26.x", ">=24.16.0 <27"])
			expect(unsupportedNodeLine("18.0.0", range), range).toBeUndefined();
		expect(unsupportedNodeLine("", engines.node)).toBeUndefined();
	});

	it("reads a plain minimum too", () => {
		expect(nodeWords(">=26.1.0")).toBe("Node 26.1.0 or later");
		expect(unsupportedNodeLine("26.0.0", ">=26.1.0")).toContain("needs Node 26.1.0 or later, and");
		expect(unsupportedNodeLine("27.0.0", ">=26.1.0")).toBeUndefined();
	});
});

describe("the binary on a Node it doesn't run on", () => {
	// ShipFR's own compile cache, so the test sees whether the binary made one.
	const on = (node: string) => ({ NODE_COMPILE_CACHE: undefined, NODE_OPTIONS: reportsNode(node) });

	it.each([
		["22.24.0", "--version"],
		["22.24.0", "project list --json"],
		["22.24.0", "mcp start"],
		["22.24.0", "service start --foreground"],
		["25.9.0", "--version"],
		["25.9.0", "mcp start"],
		["26.0.0", "project list --json"],
		["26.0.0", "mcp start"],
	])("prints one line on stderr, nothing on stdout, and exits 1: Node %s, %s", (node, command) => {
		const m = machine();
		expect(shipfr(command.split(" "), m.home, m, on(node))).toStrictEqual({
			code: 1,
			stdout: "",
			stderr: `${line(node)}\n`,
		});
		// It wrote nothing: no data folder, no compile cache.
		expect(existsSync(m.data)).toBe(false);
		const cache = compileCacheFolder({ env: {}, platform: process.platform, home: m.home });
		expect(existsSync(cache ?? "")).toBe(false);
	});

	it.each([MINIMUM, "26.1.0"])("runs on Node %s", (node) => {
		const m = machine();
		const run = shipfr(["--version"], m.home, m, {
			NODE_COMPILE_CACHE: undefined,
			// The same preload, without its refusal to load the rest.
			NODE_OPTIONS: reportsNode(node).replace("%2Fcompose.js", "%2Fnothing.js"),
		});
		expect(run).toStrictEqual({ code: 0, stdout: `${VERSION}\n`, stderr: "" });
	});
});

describe("the entry's imports", () => {
	it("name no export, since one an older Node lacks would fail before the check runs", () => {
		for (const file of ["bin.js", "compile-cache.js", "node-version.js"]) {
			const code = readFileSync(join(dirname(bin), file), "utf8");
			// Its own modules are in the same file once bundled.
			const outside = namedImports(code).filter((found) => !/from "\.\//.test(found));
			expect(outside, file).toStrictEqual([]);
		}
	});

	it("are found on one line or several, and default and namespace imports are let through", () => {
		expect(
			namedImports(
				[
					'import fs from "node:fs";',
					'import * as os from "node:os";',
					'import { a } from "node:module";',
					'import path, { join } from "node:path";',
					'import {\n\tb,\n\tc,\n} from "node:crypto";',
					'const { main } = await import("./compose.js");',
				].join("\n"),
			),
		).toStrictEqual([
			'import { a } from "node:module"',
			'import path, { join } from "node:path"',
			'import { b, c, } from "node:crypto"',
		]);
	});
});

describe("cachedOldNodes", () => {
	it("gives the newest Node of each major the range leaves out in a runner's tool cache", () => {
		const cache = join(machine().root, "tool-cache");
		const put = (version: string): string => {
			const base = join(cache, "node", version, process.arch);
			const path =
				process.platform === "win32" ? join(base, "node.exe") : join(base, "bin", "node");
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, "");
			return path;
		};
		const [old22, , old24, , old25, , old26] = [
			"22.24.0",
			"22.9.0",
			"24.15.0",
			"24.16.0",
			"25.9.0",
			"25.8.2",
			"26.0.0",
			"26.13.1",
		].map(put);
		mkdirSync(join(cache, "node", "20.20.2"), { recursive: true });
		expect(cachedOldNodes(cache, engines.node)).toStrictEqual([
			{ version: "22.24.0", path: old22 },
			{ version: "24.15.0", path: old24 },
			{ version: "25.9.0", path: old25 },
			{ version: "26.0.0", path: old26 },
		]);
		expect(cachedOldNodes(undefined, engines.node)).toStrictEqual([]);
		expect(cachedOldNodes(join(cache, "none"), engines.node)).toStrictEqual([]);
	});
});
