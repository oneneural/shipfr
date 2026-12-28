// What the tests and the smoke test share to show what `shipfr` says on a Node the package doesn't run on (SHIP-309,
// SHIP-697), without downloading one: a preload that has this Node report another version, and the Nodes a GitHub runner
// already holds.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { unsupportedNodeLine } from "../src/node-version.ts";

/**
 * `NODE_OPTIONS` that make a process report itself as Node `version`, and fail if it then loads the rest of shipfr
 * (`compose.js`), which such a Node can't link.
 */
export function reportsNode(version: string): string {
	const preload = `import { registerHooks } from "node:module";
Object.defineProperty(process, "versions", { value: { ...process.versions, node: ${JSON.stringify(version)} } });
Object.defineProperty(process, "version", { value: ${JSON.stringify(`v${version}`)} });
registerHooks({
	resolve(specifier, context, next) {
		if (specifier.endsWith("/compose.js")) throw new Error("compose.js was loaded on Node ${version}");
		return next(specifier, context);
	},
});`;
	return `--import=data:text/javascript,${encodeURIComponent(preload)}`;
}

/** A Node on this machine that the package doesn't run on. */
export interface OldNode {
	readonly version: string;
	readonly path: string;
}

/**
 * The newest Node of each major that `range` (`engines.node`) leaves out, in a runner's tool cache
 * (`RUNNER_TOOL_CACHE`, laid out as `node/<version>/<arch>/`); none without one.
 */
export function cachedOldNodes(toolCache: string | undefined, range: string): OldNode[] {
	const folder = join(toolCache ?? "", "node");
	if (toolCache === undefined || toolCache === "" || !existsSync(folder)) return [];
	const order = (a: string, b: string): number => a.localeCompare(b, "en", { numeric: true });
	const newest = new Map<string, OldNode>();
	for (const version of readdirSync(folder)
		.filter((name) => /^\d+\.\d+\.\d+$/.test(name))
		.sort(order)) {
		const base = join(folder, version, process.arch);
		const path = process.platform === "win32" ? join(base, "node.exe") : join(base, "bin", "node");
		if (unsupportedNodeLine(version, range) !== undefined && existsSync(path))
			newest.set(version.split(".")[0] ?? "", { version, path });
	}
	return [...newest.values()];
}

/** The static imports in an ES module's code that name an export (`import { x } from "node:y"`). */
export function namedImports(code: string): string[] {
	return [...code.matchAll(/^import\s[^;"']*\{[^}]*\}\s*from\s*["'][^"']+["']/gm)].map(([line]) =>
		line.replace(/\s+/g, " "),
	);
}
