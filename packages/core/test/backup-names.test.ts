import { describe, expect, it } from "vitest";
import { BACKUP_NAME_CASES } from "../../../test/backup-names.ts";
import { backupNameProblem, entryNameProblem } from "../src/backup-names.ts";

// SHIP-493: the one rule for the names a restore refuses, which `backup create` asks before it writes one.

describe("the names a restore refuses", () => {
	it.each(BACKUP_NAME_CASES)("$title: $problem", ({ path, problem }) => {
		expect(backupNameProblem("atlas", path)?.problem ?? null).toBe(problem);
	});

	it.each([
		["atlas/", null],
		["p:atlas/", "absolute"],
		["at:las/", null],
		["/atlas/", "absolute"],
		["atlas/../x.md", "dot_segment"],
		["atlas/./x.md", "dot_segment"],
		["atlas//x.md", "empty_segment"],
		["atlas/x\u007f.md", "control_character"],
		["atlas/x\u0085.md", "control_character"],
		["atlas/x\u00a0.md", null],
	] as const)("reads the entry %j as %s", (name, problem) => {
		expect(entryNameProblem(name)?.problem ?? null).toBe(problem);
	});

	it("judges Git's folder in the project, not by the project folder's own name", () => {
		expect(backupNameProblem("git~1", "docs/a.md")).toBeNull();
		for (const path of [".git/config", "a/.GIT/x", "a/.git. /x", "a/.git::$INDEX_ALLOCATION/x"])
			expect(backupNameProblem("atlas", path)?.problem, path).toBe("git_folder");
	});

	it("counts the top folder in the caps", () => {
		const path = `${"d/".repeat(62)}n.md`;
		expect(backupNameProblem("atlas", path)).toBeNull();
		expect(backupNameProblem("atlas", `d/${path}`)?.problem).toBe("name_too_long");
	});
});
