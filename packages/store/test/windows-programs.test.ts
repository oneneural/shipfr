import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { program } from "../../../test/program.ts";
import { skipped } from "../../../test/skips.ts";
import { spawns } from "../../../test/timeouts.ts";
import { createGitReader, createHomeFolders, windowsTool } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// SHIP-497: Windows looks for a program given by name in the working folder before the PATH, and ShipFR starts Git in
// the root of the project's drive. A harmless git.exe there, which only writes a file, must never run. The drive is a
// temporary folder under a free letter (`subst`), so nothing is put at the root of a real one.

const notWindows =
	process.platform === "win32" ? undefined : "only Windows looks in the working folder first";

/** Gives a free drive letter to `folder` while `use` runs, and answers the drive's root to it. */
async function onDrive(folder: string, use: (root: string) => Promise<void>): Promise<void> {
	const subst = windowsTool("subst");
	for (const letter of "QRSTUVWXYZ") {
		if (existsSync(`${letter}:\\`)) continue;
		if (spawnSync(subst, [`${letter}:`, folder]).status !== 0) continue;
		try {
			await use(`${letter}:\\`);
		} finally {
			spawnSync(subst, [`${letter}:`, "/d"]);
		}
		return;
	}
	throw new Error("no free drive letter");
}

describe("a git.exe at the root of the project's drive", spawns, () => {
	it.skipIf(notWindows !== undefined)(
		skipped("never runs: Git is the one on the PATH", notWindows),
		async () => {
			const folder = tempFolder();
			const ran = join(folder, "planted-git-ran");
			const home = join(folder, "home");
			const repo = join(folder, "work", "atlas");
			mkdirSync(home);
			mkdirSync(repo, { recursive: true });
			const env = { ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_NOSYSTEM: "1" };
			const init = spawnSync("git", ["init", "-q", "-b", "main"], { cwd: repo, env });
			expect(init.status).toBe(0);
			program(
				join(folder, "git"),
				`process.getBuiltinModule("node:fs").writeFileSync(${JSON.stringify(ran)}, "");`,
			);
			await onDrive(folder, async (root) => {
				// The stand-in works: started by name in that folder, as ShipFR started Git before, it is what runs.
				spawnSync("git", ["--version"], { cwd: root, env });
				expect(existsSync(ran), "git by name runs the one in the working folder").toBe(true);
				rmSync(ran);

				const atlas = join(root, "work", "atlas");
				const read = await createGitReader({ env, platform: "win32" }).inspect(atlas);
				expect(existsSync(ran), "asking where a folder is").toBe(false);
				expect(read).toMatchObject({ kind: "worktree", branch: "refs/heads/main" });
				const folders = createHomeFolders({ env, home, platform: "win32" });
				const status = await folders.status(atlas);
				expect(existsSync(ran), "reading the home's status").toBe(false);
				expect(status.state).not.toBe("unavailable");
			});
		},
	);
});
