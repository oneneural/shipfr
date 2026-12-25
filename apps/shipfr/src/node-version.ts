import fs from "node:fs";

// What `shipfr` says on a Node older than it runs on (SHIP-309), decided before anything else loads: that Node can't
// link the rest of shipfr. So this file, bin.ts and compile-cache.ts, which make up the entry, must parse and link on
// old Nodes themselves. They take Node's modules by default import, which every version has, and never a named one,
// which fails before any code runs where it is missing; the pack fails on one.

/** What the entry reads from the package.json beside `dist/`: the version, and the Nodes it runs on (`engines.node`). */
export interface OwnPackage {
	/** Empty when it can't be read. */
	readonly version: string;
	/** Empty when it can't be read. */
	readonly node: string;
}

export function ownPackage(): OwnPackage {
	try {
		const manifest = JSON.parse(
			fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
		) as { version?: unknown; engines?: { node?: unknown } };
		const node = manifest.engines?.node;
		return {
			version: typeof manifest.version === "string" ? manifest.version : "",
			node: typeof node === "string" ? node : "",
		};
	} catch {
		return { version: "", node: "" };
	}
}

/**
 * The line to print when Node `running` (`process.versions.node`) is older than `range`'s minimum, `>=X.Y.Z` as the
 * pack requires it; undefined when it is new enough, or when either can't be read, so the check never stops a Node it
 * doesn't know.
 */
export function oldNodeLine(running: string, range: string): string | undefined {
	const minimum = /^>=(\d+)\.(\d+)\.(\d+)$/.exec(range);
	const version = /^(\d+)\.(\d+)\.(\d+)/.exec(running);
	if (minimum === null || version === null) return undefined;
	const at = [1, 2, 3].find((part) => version[part] !== minimum[part]);
	if (at === undefined || Number(version[at]) > Number(minimum[at])) return undefined;
	return `error: ShipFR needs Node ${range.slice(2)} or later, and this is Node ${running}. Install a newer Node from https://nodejs.org, then run shipfr again.`;
}
