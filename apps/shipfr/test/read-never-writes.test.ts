import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { machine, snapshot } from "./harness.ts";

// SHIP-45: read commands never change a byte or an mtime, in a project or in the data folder, even when they fail.
const READS: readonly (readonly string[])[] = [
	["project", "list"],
	["project", "show"],
	["project", "show", "--project", "ATL"],
	["project", "show", "--project", "INV"],
	["project", "show", "--project", "NOPE"],
	["project", "show", "dev/invalid"],
	["project", "show", "dev/newer"],
	["project", "show", "dev/plain"],
	["workspace"],
];

describe("read commands never write", () => {
	it("leave every project and the data folder exactly as they were", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const invalid = m.project("invalid");
		const newer = m.project("newer");
		const plain = m.project("plain");
		const gone = m.project("atlas", "gone");
		await m.run(["project", "add"], atlas);
		writeFileSync(
			m.registryPath,
			JSON.stringify({
				schema_version: 1,
				projects: [
					...(m.registry() as { projects: unknown[] }).projects,
					{
						uid: "019b3fa1-2ce8-7000-8000-000000000003",
						path: invalid,
						added_at: "2026-11-01T00:00:00Z",
					},
					{
						uid: "019b3fa1-2ce8-7000-8000-000000000004",
						path: newer,
						added_at: "2026-11-01T00:00:00Z",
					},
					{
						uid: "019b3fa1-2ce8-7000-8000-000000000009",
						path: gone,
						added_at: "2026-11-01T00:00:00Z",
					},
				],
			}),
		);
		rmSync(gone, { recursive: true });
		const before = snapshot(m.home);

		const codes: number[] = [];
		for (const cwd of [atlas, join(atlas, "src"), invalid, newer, plain, m.home]) {
			for (const args of READS) {
				codes.push((await m.run(args, cwd)).code, (await m.run([...args, "--json"], cwd)).code);
			}
		}

		expect(snapshot(m.home)).toStrictEqual(before);
		// The runs include successes and failures (not found, no project), so both paths are covered.
		expect(new Set(codes)).toStrictEqual(new Set([0, 3]));
	});

	it("never create the data folder, the registry or a lock", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const before = snapshot(m.home);
		for (const args of READS) {
			await m.run(args, atlas);
			await m.run([...args, "--json"], atlas);
		}
		expect(snapshot(m.home)).toStrictEqual(before);
		expect(snapshot(m.data)).toStrictEqual({});
	});
});
