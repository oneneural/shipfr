/** What a ShipFR says of itself: its release, and the HTTP API version it has (ADR 0035). */
export interface ShipfrVersions {
	readonly version: string;
	/** Null for a service from before API versions, which promised nothing. */
	readonly api_version: string | null;
}

/**
 * How a running service fits the ShipFR that finds it (ADR 0004, ADR 0035):
 * - `same`: the same release and API;
 * - `newer`: it keeps what it promised this one's API, so this one just uses it;
 * - `older`: this one uses it at the older API, and may restart it when nothing is in the way;
 * - `incompatible`: another API major, or none: nothing is promised, so nothing is sent.
 */
export type ServiceFit = "same" | "newer" | "older" | "incompatible";

/**
 * Judges a running service by its API version, never by its exact release. Within one API major the release says which
 * is older, and the API's minor does between two builds of one release. A release that isn't semver can't be ordered, so
 * its API's minor decides, and at the same one it counts as `newer`: only a service known to be older is ever restarted.
 */
export function serviceFit(mine: ShipfrVersions, running: ShipfrVersions): ServiceFit {
	const [ours, theirs] = [apiParts(mine.api_version), apiParts(running.api_version)];
	if (ours === null || theirs === null || ours.major !== theirs.major) return "incompatible";
	const release = compareReleases(running.version, mine.version);
	const by = release === null || release === 0 ? theirs.minor - ours.minor : release;
	if (by < 0) return "older";
	return by === 0 && running.version === mine.version ? "same" : "newer";
}

/** The API version two ShipFRs of one major share: the lower, which a client says to the service it calls. */
export function sharedApiVersion(mine: string, running: string): string {
	const [ours, theirs] = [apiParts(mine), apiParts(running)];
	return ours !== null && theirs !== null && theirs.minor < ours.minor ? running : mine;
}

function apiParts(
	version: string | null,
): { readonly major: number; readonly minor: number } | null {
	const match = /^(\d+)\.(\d+)$/.exec(version ?? "");
	return match === null ? null : { major: Number(match[1]), minor: Number(match[2]) };
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** Orders two releases as semver does: below 0 when `a` comes first. Null when either isn't semver. */
export function compareReleases(a: string, b: string): number | null {
	const [x, y] = [SEMVER.exec(a), SEMVER.exec(b)];
	if (x === null || y === null) return null;
	for (const at of [1, 2, 3]) {
		const by = Number(x[at]) - Number(y[at]);
		if (by !== 0) return by;
	}
	const [p, q] = [x[4]?.split(".") ?? [], y[4]?.split(".") ?? []];
	// A release without a pre-release part comes after its pre-releases.
	if (p.length === 0 || q.length === 0) return q.length - p.length;
	for (const [at, part] of p.entries()) {
		const other = q[at];
		if (other === undefined) return 1;
		if (part === other) continue;
		const [n, m] = [/^\d+$/.test(part), /^\d+$/.test(other)];
		if (n && m) return Number(part) - Number(other);
		// A number comes before a word.
		if (n !== m) return n ? -1 : 1;
		return part < other ? -1 : 1;
	}
	return p.length - q.length;
}
