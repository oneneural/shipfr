import fs from "node:fs";

// What `shipfr` says on a Node it doesn't run on (SHIP-309, SHIP-697), decided before anything else loads: that Node
// can't link the rest of shipfr. So this file, bin.ts and compile-cache.ts, which make up the entry, must parse and
// link on such Nodes themselves. They take Node's modules by default import, which every version has, and never a named
// one, which fails before any code runs where it is missing; the pack fails on one.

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

/** One part of `engines.node`: `>=X.Y.Z`, or `^X.Y.Z` for that major alone. */
interface NodeLine {
	/** Only this major's Nodes, not the ones after it. */
	readonly only: boolean;
	readonly from: readonly [number, number, number];
}

/** The range's parts, as the pack requires them (node-target.ts); undefined when it has any other form. */
function nodeLines(range: string): readonly NodeLine[] | undefined {
	const lines: NodeLine[] = [];
	for (const part of range.split(" || ")) {
		const found = /^(\^|>=)(\d+)\.(\d+)\.(\d+)$/.exec(part);
		if (found === null) return undefined;
		lines.push({
			only: found[1] === "^",
			from: [Number(found[2]), Number(found[3]), Number(found[4])],
		});
	}
	return lines;
}

/** The range in words, as every message and page says it; undefined when it can't be read. */
export function nodeWords(range: string): string | undefined {
	return nodeLines(range)
		?.map(({ only, from }) =>
			only ? `Node ${from[0]} (${from.join(".")} or later)` : `Node ${from.join(".")} or later`,
		)
		.join(" or ");
}

/**
 * The line to print when Node `running` (`process.versions.node`) is outside `range`; undefined when it is inside, or
 * when either can't be read, so the check never stops a Node it doesn't know. A pre-release or a nightly counts as its
 * release. Core's `nodeCheck` judges by the same rule for `shipfr doctor`; a test holds the two together, since the
 * entry can load nothing of core's.
 */
export function unsupportedNodeLine(running: string, range: string): string | undefined {
	const lines = nodeLines(range);
	const version = /^(\d+)\.(\d+)\.(\d+)/.exec(running);
	if (lines === undefined || version === null) return undefined;
	const [major, minor, patch] = [Number(version[1]), Number(version[2]), Number(version[3])];
	const runs = lines.some(
		({ only, from }) =>
			(major === from[0] || (!only && major > from[0])) &&
			(major - from[0] || minor - from[1] || patch - from[2]) >= 0,
	);
	if (runs) return undefined;
	return `error: ShipFR needs ${nodeWords(range)}, and this is Node ${running}. Install one of these from https://nodejs.org, then run shipfr again.`;
}
