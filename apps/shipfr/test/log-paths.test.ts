import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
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

/**
 * A write that bypasses the funnel: the process's streams by name or index, file descriptors 1 and 2, the standard
 * stream devices, a warning Node would print, a file opened or streamed for appending, or the console.
 */
const DIRECT = new RegExp(
	[
		String.raw`process\s*(?:\.|\[\s*["'\`])\s*std(?:err|out)`,
		String.raw`std(?:err|out)\s*\.\s*write\s*\(`,
		// The streams taken apart from process, under any name: `const { stderr: e } = process`, or imported.
		String.raw`\{[^}]*\bstd(?:err|out)\b[^}]*\}\s*(?:=\s*(?:globalThis\s*\.\s*)?process\b|from\s*["'](?:node:)?process["'])`,
		String.raw`\bwritev?(?:Sync)?\s*\(\s*[12]\s*[,)]`,
		"/dev/(?:std(?:err|out)|fd/[12]|tty)",
		String.raw`emitWarning\s*\(`,
		"_rawDebug",
		String.raw`appendFile(?:Sync)?\s*\(`,
		String.raw`\bopen(?:Sync)?\s*\([^)]*["'\`]a\+?["'\`]`,
		String.raw`flags\s*:\s*["'\`]a`,
		String.raw`\bconsole\s*(?:\.|\[)`,
	].join("|"),
	"g",
);

/** The writes allowed, by file and count: each is where the funnel is made, or the streams handed to the app. */
const ALLOWED: Readonly<Record<string, number>> = {
	// The funnel over the process's stderr, its synchronous crash write, and the streams `main` gets.
	"apps/shipfr/src/bin.ts": 5,
	// The funnel of the service's watching thread, over the same stderr.
	"apps/shipfr/src/stall-watch.ts": 1,
	// The funnel over the stderr a test passes, when `bin.ts` made none.
	"apps/shipfr/src/compose.ts": 1,
};

function sources(folder: string): string[] {
	return readdirSync(folder, { withFileTypes: true, recursive: true })
		.filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
		.map((entry) => join(entry.parentPath, entry.name));
}

describe("the log funnel's guard", () => {
	it("catches every way around the funnel the reviews found, and the plain ones", () => {
		const bypasses = [
			"process.stderr.write(line)",
			'process["stderr"].write(line)',
			"process['stdout'].write(line)",
			"const { stderr } = process; stderr.write(line)",
			"const { stderr: e } = process; e.write(line)",
			"const { stdout: out, env } = globalThis.process",
			'import { stderr as e } from "node:process"',
			"writev(2, buffers, cb)",
			"fs.writevSync(1, buffers)",
			"writeSync(2, line)",
			"fs.writeSync(1, line)",
			"write(2, buffer, cb)",
			'createWriteStream("/dev/stderr")',
			'openSync("/dev/fd/2", "w")',
			"process.emitWarning(text)",
			"process._rawDebug(text)",
			"appendFileSync(path, text)",
			'await open(path, "a")',
			"openSync(path, 'a+')",
			'createWriteStream(path, { flags: "a" })',
			"console.error(error)",
			'console["log"](text)',
		];
		const missed = bypasses.filter((code) => (code.match(DIRECT)?.length ?? 0) === 0);
		expect(missed).toStrictEqual([]);
		// A plain write of a file isn't one.
		expect(
			[
				'await open(path, "w"); writeSync(fd, bytes); writev(fd, buffers); writeFile(path, text)',
				"const { env, argv } = process; const { stderr } = streams;",
			]
				.join("\n")
				.match(DIRECT),
		).toBeNull();
	});

	it("finds no write to stderr, stdout or an appended file outside the funnel", () => {
		const found: Record<string, number> = {};
		for (const folder of SOURCES) {
			for (const file of sources(join(root, folder))) {
				const count = readFileSync(file, "utf8").match(DIRECT)?.length ?? 0;
				if (count > 0) found[relative(root, file).split(sep).join("/")] = count;
			}
		}
		expect(found).toStrictEqual(ALLOWED);
	});
});
