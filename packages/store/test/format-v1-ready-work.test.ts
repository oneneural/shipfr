import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createFileRegistry } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// The registry example with an archived project (docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md).
const example = fileURLToPath(
	new URL("./fixtures/format-v1-ready-work/config.json", import.meta.url),
);
const adr = fileURLToPath(
	new URL(
		"../../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md",
		import.meta.url,
	),
);

/** The example the ADR shows after `<!-- fixture: <name> -->`, inside a four-backtick fence. */
function inlineExample(name: string): string {
	const lines = readFileSync(adr, "utf8").split("\n");
	const marker = lines.indexOf(`<!-- fixture: ${name} -->`);
	expect(marker, `the ADR has no example marked ${name}`).toBeGreaterThan(-1);
	expect(lines[marker + 1]).toMatch(/^````\w*$/);
	const end = lines.indexOf("````", marker + 2);
	expect(end).toBeGreaterThan(marker);
	return `${lines.slice(marker + 2, end).join("\n")}\n`;
}

const atlas = {
	uid: "019b3fa1-2ce8-7000-8000-000000000001",
	path: "/Users/dana/dev/atlas",
	added_at: "2026-11-29T12:00:00Z",
	git: { common_dir: "/Users/dana/dev/atlas/.git", branch: "refs/heads/main" },
};
const web = {
	uid: "019b3fa1-2ce8-7000-8000-000000000200",
	path: "/Users/dana/dev/atlas-web",
	added_at: "2026-12-01T09:00:00Z",
};

describe("ADR 0013's registry example", () => {
	it("is byte-equal to the fixture", () => {
		expect(
			Buffer.from(inlineExample("format-v1-ready-work/config.json"), "utf8").equals(
				readFileSync(example),
			),
		).toBe(true);
	});

	it("parses, with archived_at on the second entry", () => {
		expect(JSON.parse(readFileSync(example, "utf8"))).toStrictEqual({
			schema_version: 1,
			projects: [atlas, { ...web, archived_at: "2026-12-03T11:00:00Z" }],
		});
	});

	it("is the bytes ShipFR writes for that registry", () => {
		const parsed: unknown = JSON.parse(readFileSync(example, "utf8"));
		expect(`${JSON.stringify(parsed, null, 2)}\n`).toBe(readFileSync(example, "utf8"));
	});
});

describe("a registry with ADR 0013's archived_at", () => {
	it("reads the entries with archived_at (SHIP-300.7)", async () => {
		const data = tempFolder();
		copyFileSync(example, join(data, "config.json"));
		expect(await createFileRegistry(data).read()).toStrictEqual({
			exists: true,
			entries: [atlas, { ...web, archived_at: "2026-12-03T11:00:00Z" }],
		});
	});

	it("keeps archived_at, byte for byte, when it writes the registry", async () => {
		const data = tempFolder();
		const path = join(data, "config.json");
		copyFileSync(example, path);
		const third = {
			uid: "019b3fa1-2ce8-7000-8000-000000000300",
			path: "/Users/dana/dev/notes",
			added_at: "2026-12-03T12:00:00Z",
		};
		await createFileRegistry(data).update(() => ({ kind: "add", entry: third }));
		const before = readFileSync(example, "utf8");
		const archivedEntry = before.slice(before.lastIndexOf("    {"), before.lastIndexOf("  ]"));
		const after = readFileSync(path, "utf8");
		expect(after).toContain(archivedEntry.replace(/\n$/, ",\n"));
		expect(JSON.parse(after).projects).toStrictEqual([
			atlas,
			{ ...web, archived_at: "2026-12-03T11:00:00Z" },
			third,
		]);
	});
});
