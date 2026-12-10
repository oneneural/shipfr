import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { spawns } from "../../../test/timeouts.ts";
import { underFile } from "../src/home.ts";
import { createHomeFolders } from "../src/index.ts";
import { snapshot, tempFolder } from "./temp.ts";

// The home's adapter (ADR 0016): where it is by default and by SHIPFR_PROJECTS_HOME, what is in it, its Git state,
// and making a project folder in it. Reads never create it.

const homeIn = (user: string, env: Record<string, string> = {}) =>
	createHomeFolders({
		env: { PATH: process.env.PATH ?? "", HOME: user, GIT_CONFIG_NOSYSTEM: "1", ...env },
		home: user,
	});

function git(user: string, cwd: string, ...args: string[]): void {
	const run = spawnSync(
		"git",
		[
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.invalid",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{
			cwd,
			env: childEnv({ PATH: process.env.PATH, HOME: user, GIT_CONFIG_NOSYSTEM: "1" }),
			encoding: "utf8",
		},
	);
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
}

describe("the home's inputs", () => {
	it("defaults to ShipFR in the user's home, and takes SHIPFR_PROJECTS_HOME when it is set and not empty", () => {
		// The fallback is a path on this machine, so it joins with this system's separator.
		expect(homeIn("/home/dana")).toMatchObject({
			override: null,
			fallback: join("/home/dana", "ShipFR"),
		});
		expect(homeIn("/home/dana", { SHIPFR_PROJECTS_HOME: "" }).override).toBeNull();
		expect(homeIn("/home/dana", { SHIPFR_PROJECTS_HOME: "rel" }).override).toBe("rel");
	});
});

describe("listing the home", () => {
	it("says it is missing or not a folder, and creates nothing", async () => {
		const user = tempFolder();
		const home = homeIn(user);
		expect(await home.list(join(user, "ShipFR"))).toStrictEqual({
			kind: "missing",
			real: join(user, "ShipFR"),
		});
		writeFileSync(join(user, "file"), "x\n");
		expect(await home.list(join(user, "file"))).toMatchObject({ kind: "not_a_folder" });
		expect(readdirSync(user)).toStrictEqual(["file"]);
	});

	it("lists the folders in it, sorted, with linked folders, without files or names starting with a dot", async () => {
		const user = tempFolder();
		const path = join(user, "ShipFR");
		for (const name of ["shipfr", "atlas", ".git", ".hidden"])
			mkdirSync(join(path, name), { recursive: true });
		writeFileSync(join(path, "README.md"), "# Home\n");
		mkdirSync(join(user, "elsewhere"));
		symlinkSync(join(user, "elsewhere"), join(path, "linked"));
		symlinkSync(join(user, "nowhere"), join(path, "dangling"));
		expect(await homeIn(user).list(path)).toStrictEqual({
			kind: "read",
			real: path,
			folders: ["atlas", "linked", "shipfr"],
		});
	});
});

describe("the home's Git state", () => {
	it("is none outside Git and for a missing home", spawns, async () => {
		const user = tempFolder();
		mkdirSync(join(user, "ShipFR"));
		const none = { state: "none", branch: null, uncommitted: null };
		expect(await homeIn(user).status(join(user, "ShipFR"))).toStrictEqual(none);
		expect(await homeIn(user).status(join(user, "missing"))).toStrictEqual(none);
	});

	it(
		"is the branch and the uncommitted paths under the home, a rename counting once",
		spawns,
		async () => {
			const user = tempFolder();
			const path = join(user, "ShipFR");
			mkdirSync(join(path, "atlas", ".shipfr"), { recursive: true });
			git(user, path, "init", "-q", "-b", "main");
			expect(await homeIn(user).status(path)).toStrictEqual({
				state: "repository",
				branch: "refs/heads/main",
				uncommitted: 0,
			});
			writeFileSync(join(path, "atlas", ".shipfr", "project.md"), "---\n---\n");
			writeFileSync(join(path, "a.md"), "a\n");
			git(user, path, "add", "-A");
			git(user, path, "commit", "-q", "-m", "home");
			renameSync(join(path, "a.md"), join(path, "b.md"));
			git(user, path, "add", "-A");
			writeFileSync(join(path, "c.md"), "c\n");
			writeFileSync(join(path, "atlas", ".shipfr", "project.md"), "---\nkey: ATL\n---\n");
			expect(await homeIn(user).status(path)).toStrictEqual({
				state: "repository",
				branch: "refs/heads/main",
				uncommitted: 3,
			});
			git(user, path, "checkout", "-q", "--detach");
			expect((await homeIn(user).status(path)).branch).toBeNull();
		},
	);

	it(
		"is unavailable on Windows for a home too long for Git to enter, before Git runs (ADR 0036)",
		spawns,
		async () => {
			const user = tempFolder();
			let deep = user;
			while (deep.length <= 247) deep = join(deep, "h".repeat(40));
			mkdirSync(deep, { recursive: true });
			// Git answers none for this folder outside a repository; on Windows it is refused before it runs. Only a host
			// that isn't Windows can run Git there: on Windows the real Git can't enter it either, so it is unavailable.
			const env = childEnv({ PATH: process.env.PATH, HOME: user, GIT_CONFIG_NOSYSTEM: "1" });
			if (process.platform !== "win32") {
				expect(
					await createHomeFolders({ env, home: user, platform: "linux" }).status(deep),
				).toStrictEqual({
					state: "none",
					branch: null,
					uncommitted: null,
				});
			}
			const home = createHomeFolders({ env, home: user, platform: "win32" });
			expect(await home.status(deep)).toStrictEqual({
				state: "unavailable",
				branch: null,
				uncommitted: null,
			});
			expect(await home.status(join(deep, "gone"))).toStrictEqual({
				state: "none",
				branch: null,
				uncommitted: null,
			});
		},
	);

	it("is unavailable when Git can't be run", spawns, async () => {
		const user = tempFolder();
		const home = createHomeFolders({ env: {}, home: user, command: join(user, "no-git") });
		expect(await home.status(user)).toStrictEqual({
			state: "unavailable",
			branch: null,
			uncommitted: null,
		});
	});
});

describe("locating a new home", () => {
	it("resolves a relative path from the folder given, with its parent's real path", async () => {
		const user = tempFolder();
		mkdirSync(join(user, "real"));
		symlinkSync(join(user, "real"), join(user, "link"));
		const home = homeIn(user);
		expect(await home.locate(join(user, "link"), "projects")).toStrictEqual({
			path: join(user, "real", "projects"),
			kind: "missing",
		});
		expect(await home.locate(user, "real")).toStrictEqual({
			path: join(user, "real"),
			kind: "folder",
		});
		writeFileSync(join(user, "file"), "x\n");
		expect(await home.locate("/", join(user, "file"))).toStrictEqual({
			path: join(user, "file"),
			kind: "not_a_folder",
		});
		// Under a file, however deep (Windows answers ENOENT there, not ENOTDIR); under a missing folder, missing.
		expect((await home.locate(user, "file/inside")).kind).toBe("not_a_folder");
		expect((await home.locate(user, "file/inside/deeper")).kind).toBe("not_a_folder");
		expect((await home.locate(user, "gone/inside")).kind).toBe("missing");
	});

	it("tells a path under a file from a missing one by the nearest ancestor there", async () => {
		const user = tempFolder();
		writeFileSync(join(user, "file"), "x\n");
		mkdirSync(join(user, "folder"));
		expect(await underFile(join(user, "file", "inside"))).toBe(true);
		expect(await underFile(join(user, "file", "inside", "deeper"))).toBe(true);
		expect(await underFile(join(user, "folder", "inside"))).toBe(false);
		expect(await underFile(join(user, "gone", "inside", "deeper"))).toBe(false);
	});
});

describe("making a project folder", () => {
	it("makes the home, the folder and the folders inside it, or nothing when the folder is there", async () => {
		const user = tempFolder();
		const home = homeIn(user);
		const path = join(user, "ShipFR");
		expect(await home.makeProjectFolder(path, "atlas", ["docs", "decisions", ".shipfr"])).toBe(
			"created",
		);
		expect(readdirSync(join(path, "atlas")).sort()).toStrictEqual([".shipfr", "decisions", "docs"]);

		const before = snapshot(path);
		expect(await home.makeProjectFolder(path, "atlas", ["docs"])).toBe("exists");
		writeFileSync(join(path, "notes"), "x\n");
		expect(await home.makeProjectFolder(path, "notes", ["docs"])).toBe("exists");
		expect(Object.keys(snapshot(path)).sort()).toStrictEqual(
			[...Object.keys(before), "./notes"].sort(),
		);

		await home.discardProjectFolder(path, "atlas", ["docs", "decisions", ".shipfr"]);
		expect(existsSync(join(path, "atlas"))).toBe(false);
	});

	it("discards only what is still empty", async () => {
		const user = tempFolder();
		const home = homeIn(user);
		expect(await home.makeProjectFolder(user, "atlas", ["docs", ".shipfr"])).toBe("created");
		writeFileSync(join(user, "atlas", "docs", "keep.md"), "x\n");
		await home.discardProjectFolder(user, "atlas", ["docs", ".shipfr"]);
		expect(readdirSync(join(user, "atlas"))).toStrictEqual(["docs"]);
	});
});
