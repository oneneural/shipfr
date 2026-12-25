import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { cachedOldNodes, namedImports, reportsNode } from "../scripts/old-node.ts";
import { compileCacheFolder } from "../src/compile-cache.ts";
import { oldNodeLine } from "../src/node-version.ts";
import { machine, VERSION } from "./harness.ts";
import { bin, shipfr } from "./service-harness.ts";

// SHIP-309: on a Node older than the package's `engines.node`, `shipfr` says which one it needs, in one line on stderr,
// before it loads anything that Node can't. The real old Nodes are docs/releasing.md's; here this Node reports itself
// as an older one.

const { engines } = JSON.parse(
	readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { engines: { node: string } };
const MINIMUM = engines.node.slice(2);
const line = (node: string): string =>
	`error: ShipFR needs Node ${MINIMUM} or later, and this is Node ${node}. Install a newer Node from https://nodejs.org, then run shipfr again.`;

describe("oldNodeLine", () => {
	it.each(["16.20.2", "22.24.0", "24.0.0", "24.15.9", "9.99.99"])("refuses Node %s", (node) => {
		expect(oldNodeLine(node, engines.node)).toBe(line(node));
	});

	it.each([
		MINIMUM,
		"24.16.1",
		"24.100.0",
		"26.0.0",
		"100.0.0",
		"27.0.0-nightly2026122512ab34cd56",
	])("takes Node %s", (node) => {
		expect(oldNodeLine(node, engines.node)).toBeUndefined();
	});

	it("takes any Node when the minimum or the version can't be read", () => {
		expect(oldNodeLine("18.0.0", "")).toBeUndefined();
		expect(oldNodeLine("18.0.0", "^24.16.0")).toBeUndefined();
		expect(oldNodeLine("", engines.node)).toBeUndefined();
	});
});

describe("the binary on an older Node", () => {
	// ShipFR's own compile cache, so the test sees whether the binary made one.
	const on = (node: string) => ({ NODE_COMPILE_CACHE: undefined, NODE_OPTIONS: reportsNode(node) });

	it.each(["--version", "project list --json", "mcp start", "service start --foreground"])(
		"prints one line on stderr, nothing on stdout, and exits 1: %s",
		(command) => {
			const m = machine();
			expect(shipfr(command.split(" "), m.home, m, on("22.24.0"))).toStrictEqual({
				code: 1,
				stdout: "",
				stderr: `${line("22.24.0")}\n`,
			});
			// It wrote nothing: no data folder, no compile cache.
			expect(existsSync(m.data)).toBe(false);
			const cache = compileCacheFolder({ env: {}, platform: process.platform, home: m.home });
			expect(existsSync(cache ?? "")).toBe(false);
		},
	);

	it("runs on the minimum", () => {
		const m = machine();
		const run = shipfr(["--version"], m.home, m, {
			NODE_COMPILE_CACHE: undefined,
			// The same preload, without its refusal to load the rest.
			NODE_OPTIONS: reportsNode(MINIMUM).replace("%2Fcompose.js", "%2Fnothing.js"),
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
	it("gives the newest Node of each older major in a runner's tool cache", () => {
		const cache = join(machine().root, "tool-cache");
		const put = (version: string): string => {
			const base = join(cache, "node", version, process.arch);
			const path =
				process.platform === "win32" ? join(base, "node.exe") : join(base, "bin", "node");
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, "");
			return path;
		};
		const [old22, , old24] = ["22.24.0", "22.9.0", "24.15.0", "24.16.0", "26.13.1"].map(put);
		mkdirSync(join(cache, "node", "20.20.2"), { recursive: true });
		expect(cachedOldNodes(cache, "24.16.0")).toStrictEqual([
			{ version: "22.24.0", path: old22 },
			{ version: "24.15.0", path: old24 },
		]);
		expect(cachedOldNodes(undefined, "24.16.0")).toStrictEqual([]);
		expect(cachedOldNodes(join(cache, "none"), "24.16.0")).toStrictEqual([]);
	});
});
