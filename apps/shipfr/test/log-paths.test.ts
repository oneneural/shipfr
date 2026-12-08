import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// SHIP-346.5, ADR 0033 (private logs): every line ShipFR logs goes through one funnel (src/log-funnel.ts). This fails
// on a new direct write to the process's stderr or stdout, which is service.log in a background service and the MCP
// client's log in `shipfr mcp start`, or to a file by appending. Biome's `noConsole` already refuses `console.`. The
// CLI (packages/cli) writes its output to the streams it is given; that is output, not a log, and stays out of this.

const root = fileURLToPath(new URL("../../../", import.meta.url));
const SOURCES = [
	"packages/contracts/src",
	"packages/markdown/src",
	"packages/core/src",
	"packages/store/src",
	"packages/service/src",
	"packages/client/src",
	"packages/mcp/src",
	"apps/shipfr/src",
];

/** A write that bypasses the funnel. */
const DIRECT = /process\.std(?:err|out)|std(?:err|out)\.write\(|appendFile(?:Sync)?\(|console\./g;

/** The writes allowed, by file and count: each is where the funnel is made, or the streams handed to the app. */
const ALLOWED: Readonly<Record<string, number>> = {
	// The funnel over the process's stderr, and the streams `main` gets.
	"apps/shipfr/src/bin.ts": 4,
	// The funnel over the stderr a test passes, when `bin.ts` made none.
	"apps/shipfr/src/compose.ts": 1,
};

function sources(folder: string): string[] {
	return readdirSync(folder, { withFileTypes: true, recursive: true })
		.filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
		.map((entry) => join(entry.parentPath, entry.name));
}

describe("the log funnel's guard", () => {
	it("finds no write to stderr, stdout or an appended file outside the funnel", () => {
		const found: Record<string, number> = {};
		for (const folder of SOURCES) {
			for (const file of sources(join(root, folder))) {
				const count = readFileSync(file, "utf8").match(DIRECT)?.length ?? 0;
				if (count > 0) found[relative(root, file)] = count;
			}
		}
		expect(found).toStrictEqual(ALLOWED);
	});
});
