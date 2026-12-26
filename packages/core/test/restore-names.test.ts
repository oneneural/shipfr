import { describe, expect, it } from "vitest";
import type { CheckedBackup } from "../src/backup-check.ts";
import type { HeldNames } from "../src/ports.ts";
import { namesNotHeld } from "../src/restore-names.ts";

// SHIP-498: which of a backup's names the system a restore writes to can't hold.

const LINUX: HeldNames = { windows: false, tellsApart: { case: true, normalization: true } };
const WINDOWS: HeldNames = { windows: true, tellsApart: { case: false, normalization: true } };
const MAC: HeldNames = { windows: false, tellsApart: { case: false, normalization: null } };

const backup = (
	files: readonly string[],
	folders: readonly string[] = [],
	collisions: CheckedBackup["collisions"] = [],
) =>
	({ files: files.map((path) => ({ path })), folders, collisions }) as unknown as Parameters<
		typeof namesNotHeld
	>[0];

describe("the names of a backup its restore can't hold", () => {
	it("is none on a system that holds any name", () => {
		const every = backup(["docs/a:b.md", "docs/aux.md", "docs/x ."], ["c:"]);
		expect(namesNotHeld(every, LINUX)).toEqual({ windows: [], collisions: [], unsure: [] });
	});

	it("names on Windows each file, and once each folder with all it holds, in path order", () => {
		const { windows } = namesNotHeld(
			backup(
				["z/nul", "docs/ok.md", "docs/a:b.md", "docs/con/x.md", "docs/con/y:z.md", "end./f.md"],
				["docs", "docs/con", "docs/q?"],
			),
			WINDOWS,
		);
		expect(windows.map((each) => each.path)).toEqual([
			"docs/a:b.md",
			"docs/con/",
			"docs/q?/",
			"end./",
			"z/nul",
		]);
		expect(windows[0]?.why).toContain("`:`");
	});

	it("tells the pairs the disk holds as one from those only writing would tell", () => {
		const cased = { kind: "case", paths: ["docs/A.md", "docs/a.md"] } as const;
		const formed = { kind: "normalization", paths: ["docs/\u00e9.md", "docs/e\u0301.md"] } as const;
		const both = backup([], [], [cased, formed]);
		expect(namesNotHeld(both, LINUX)).toMatchObject({ collisions: [], unsure: [] });
		expect(namesNotHeld(both, WINDOWS)).toMatchObject({ collisions: [cased], unsure: [] });
		expect(namesNotHeld(both, MAC)).toMatchObject({ collisions: [cased], unsure: [formed] });
	});
});
