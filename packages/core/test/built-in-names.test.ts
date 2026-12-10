import { parseSource } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { pathCleaner } from "../src/diagnostics-paths.ts";
import { shipfrRole } from "../src/export-archive.ts";
import { readOrigin } from "../src/import-apply.ts";
import { readImportConfig } from "../src/import-config.ts";
import { knownKey, suggestColumns } from "../src/import-file.ts";
import { settingValue } from "../src/limits.ts";
import { upgradeErrors } from "../src/upgrade-rules.ts";

// A plain object inherits `constructor`, `toString`, `__proto__` and more, so text a person or a file gives is looked
// up only among a table's own names: each of these is an unknown name, as any other is.

const BUILT_IN = ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"] as const;
const encoder = new TextEncoder();

describe("a name every object inherits is unknown", () => {
	it("as a size unit of a setting", () => {
		for (const name of BUILT_IN) {
			expect(settingValue("document_bytes", `2${name}`)).toBe(
				`"2${name}" is not a size: give bytes, or a number with KiB, MiB or GiB (2MiB, 512KiB, 1GiB)`,
			);
		}
		expect(settingValue("document_bytes", "2MiB")).toBe(2 * 1024 * 1024);
	});

	it("as a folder of .shipfr in an export archive", () => {
		for (const name of BUILT_IN) expect(shipfrRole(`.shipfr/${name}/x.md`)).toBe("other");
		expect(shipfrRole(".shipfr/issues/ATL-1-x.md")).toBe("issue");
	});

	it("as a key line or column of a file import", () => {
		for (const name of BUILT_IN) {
			expect(knownKey(name), name).toBe(false);
			expect(knownKey(name.toUpperCase()), name).toBe(false);
		}
		expect(knownKey("Due date")).toBe(true);
		expect([...suggestColumns("csv", [...BUILT_IN, "Title"])]).toStrictEqual([
			...BUILT_IN.map((name) => [name, "?"]),
			["Title", "title"],
		]);
	});

	it("as a key of an import config file", () => {
		for (const name of ["constructor", "toString"]) {
			const text = `---\nschema_version: 1\nsource: markdown\nnamespace: notes\n${name}: 1\n---\n`;
			const read = readImportConfig(parseSource(encoder.encode(text)), ".shipfr/imports/notes.md");
			if (read.ok) throw new Error(`${name} was taken`);
			const found = read.diagnostics.find((d) => d.key === name);
			expect(found?.line).toBe(5);
			expect(found?.message).toContain(`\`${name}\` is not a key of an import config file`);
		}
	});

	it("as an import namespace in the descriptor's extensions", () => {
		const descriptor = (extensions: string) => ({
			kind: "read" as const,
			modifiedAt: null,
			source: parseSource(encoder.encode(`---\nschema_version: 1\n${extensions}---\nAtlas.\n`)),
		});
		const other = descriptor("extensions:\n  team:\n    lead: asha\n");
		for (const name of BUILT_IN) {
			expect(readOrigin(other, name), name).toStrictEqual({ namespace: false, origin: null });
		}
		// Its own key still counts, whatever its name.
		const own = descriptor("extensions:\n  constructor:\n    note: x\n");
		expect(readOrigin(own, "constructor")).toStrictEqual({ namespace: true, origin: null });
	});

	it("as a folder an upgrade judges", () => {
		const source = parseSource(encoder.encode("---\nschema_version: 1\ntitle: x\n---\n"));
		if (!source.ok) throw new Error("not parsed");
		for (const name of BUILT_IN)
			expect(
				upgradeErrors(`.shipfr/${name}/x.md`, source, {
					uid: "019b3fa1-2ce8-7000-8000-000000000001",
					key: "ATL",
					descriptor: { file: ".shipfr/project.md", revision: null },
				}),
			).toStrictEqual([]);
	});

	it("as a folder in a diagnostics bundle's paths", () => {
		const paths = pathCleaner({
			homes: ["/home/dana"],
			projects: [{ path: "/work/atlas", label: "<ATL>" }],
			dataFolder: "/home/dana/ShipFR",
			keys: ["ATL"],
		});
		for (const name of BUILT_IN) {
			for (const file of ["ATL-7-c1.md", "ATL-7.md", "m-1-launch.md"]) {
				expect(paths.relative(`.shipfr/${name}/${file}`)).toBe(".shipfr/<folder>/<file>.md");
			}
		}
		expect(paths.relative(".shipfr/comments/ATL-7-c1-acme.md")).toBe(
			".shipfr/comments/ATL-7-c1-….md",
		);
	});
});
