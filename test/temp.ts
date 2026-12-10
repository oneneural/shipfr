import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A new empty folder in the system's temporary folder, as its real path: what ShipFR records for a folder in it. The
 * native real path, because on Windows the temporary folder can hold an 8.3 short name (`C:\Users\RUNNER~1\...`),
 * which only it expands, as ShipFR's own real path does (SHIP-364.12). The caller removes it.
 */
export function tempRoot(prefix: string): string {
	return realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
}
