import { sep } from "node:path";

/** A path under the test's HOME as ShipFR shows it: `~/dev/atlas`, or `~\dev\atlas` on Windows (SHIP-364.3). */
export function tilded(...parts: readonly string[]): string {
	return ["~", ...parts].join(sep);
}
