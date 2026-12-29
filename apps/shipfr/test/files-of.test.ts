import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { nodeFileOps } from "@shipfr/store";
import { expect, it } from "vitest";
import { filesOf, machine } from "./harness.ts";

// SHIP-762: what the tests count as a project's files, while a create's temporary names are still beside the issue's.

it("counts a new issue once while ShipFR's temporary names are there, and a second one too", async () => {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	const folder = join(atlas, ".shipfr", "issues");
	const before = filesOf(folder);
	const seen: { all: number; files: number }[] = [];
	const ops = {
		...nodeFileOps,
		async link(from: string, to: string): Promise<void> {
			await nodeFileOps.link(from, to);
			if (to.startsWith(folder) && to.endsWith(".md"))
				seen.push({ all: readdirSync(folder).length, files: filesOf(folder).length });
		},
	};
	for (const title of ["One", "Two"]) {
		expect((await m.run(["issue", "create", "--title", title], atlas, ops)).code).toBe(0);
	}
	expect(seen.map(({ files }) => files - before.length)).toStrictEqual([1, 2]);
	expect(seen.every(({ all, files }) => all > files)).toBe(true);
});

it("leaves out no other hidden file, and answers nothing for a folder that isn't there", () => {
	const folder = join(machine().root, "records");
	expect(filesOf(folder)).toStrictEqual([]);
	mkdirSync(folder);
	const kept = [".DS_Store", ".ATL-1.md.tmp", "ATL-1.md"];
	for (const name of [...kept, ".ATL-2.md.4242.0123abcd.tmp"])
		writeFileSync(join(folder, name), "");
	expect(filesOf(folder)).toStrictEqual([...kept].sort());
});
