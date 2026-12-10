import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FORMAT_SCHEMAS, formatSchemaText, PROJECT_FILE_KINDS } from "../src/index.ts";

// ADR 0037: docs/format/schemas/ holds each file kind's JSON Schema, written from the constants by `pnpm docs:schemas`.
// A schema changed in one place only fails here, naming the file.

const FOLDER = new URL("../../../docs/format/schemas/", import.meta.url);

describe("docs/format/schemas", () => {
	it("holds one schema file per file kind, and no other", () => {
		const files = readdirSync(FOLDER).filter((name) => name.endsWith(".json"));
		expect(files.sort()).toStrictEqual(
			PROJECT_FILE_KINDS.map((kind) => `${kind}.schema.json`).sort(),
		);
	});

	it("holds each schema as contracts gives it (run pnpm docs:schemas after changing one)", () => {
		const stale = PROJECT_FILE_KINDS.filter(
			(kind) =>
				readFileSync(new URL(`${kind}.schema.json`, FOLDER), "utf8") !== formatSchemaText(kind),
		).map((kind) => `docs/format/schemas/${kind}.schema.json`);
		expect(stale).toStrictEqual([]);
	});

	it("writes each file as the schema's JSON", () => {
		for (const kind of PROJECT_FILE_KINDS) {
			expect(JSON.parse(formatSchemaText(kind))).toStrictEqual(FORMAT_SCHEMAS[kind]);
			expect(formatSchemaText(kind).endsWith("}\n")).toBe(true);
		}
	});
});
