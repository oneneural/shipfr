// The bundle's build target, from the shipped package's `engines.node` (ADR 0002), so the two can't drift: pack.ts
// passes it to rolldown, which then lowers any syntax newer than that Node. The APIs the bundle calls are proven on
// the minimum by the smoke test (docs/releasing.md).

export type NodeTarget =
	| { readonly ok: true; readonly target: string; readonly minimum: string }
	| { readonly ok: false; readonly reason: string };

const VERSION = String.raw`(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)`;
const RANGE = new RegExp(String.raw`^(?:\^${VERSION} \|\| )*>=${VERSION}$`);

/**
 * The oldest Node in the range, as rolldown's `nodeX.Y.Z`. The range is `>=X.Y.Z`, with any older majors it also takes
 * before it, oldest first, each as `^X.Y.Z`: the one form the entry's check can read too (src/node-version.ts).
 */
export function bundleTarget(range: string): NodeTarget {
	const versions = range.match(/\d+\.\d+\.\d+/g) ?? [];
	const majors = versions.map((version) => Number.parseInt(version, 10));
	const [minimum] = versions;
	if (
		minimum === undefined ||
		!RANGE.test(range) ||
		majors.some((major, at) => at > 0 && major <= (majors[at - 1] ?? 0))
	) {
		return {
			ok: false,
			reason: `engines.node ${JSON.stringify(range)} is neither a plain minimum such as ">=26.1.0" nor older majors before one, such as "^24.16.0 || >=26.1.0"`,
		};
	}
	return { ok: true, target: `node${minimum}`, minimum };
}
