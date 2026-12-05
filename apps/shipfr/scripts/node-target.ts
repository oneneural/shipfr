// The bundle's build target, from the shipped package's `engines.node` (ADR 0002), so the two can't drift: pack.ts
// passes it to rolldown, which then lowers any syntax newer than that Node. The APIs the bundle calls are proven on
// the minimum by the smoke test (docs/releasing.md).

export type NodeTarget =
	| { readonly ok: true; readonly target: string; readonly minimum: string }
	| { readonly ok: false; readonly reason: string };

/** `>=X.Y.Z`, and nothing else, becomes rolldown's `nodeX.Y.Z`. */
export function bundleTarget(range: string): NodeTarget {
	const minimum = /^>=((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/.exec(range)?.[1];
	if (minimum === undefined) {
		return {
			ok: false,
			reason: `engines.node ${JSON.stringify(range)} is not a plain minimum such as ">=24.16.0"`,
		};
	}
	return { ok: true, target: `node${minimum}`, minimum };
}
