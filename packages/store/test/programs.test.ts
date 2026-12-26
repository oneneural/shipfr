import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import process from "node:process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { spawns } from "../../../test/timeouts.ts";
import { createGitReader, createHomeFolders, findProgram } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// SHIP-497: on Windows a program ShipFR names is found on the PATH and started by its full path, so none in the working
// folder runs. The disk is a list here, so Windows' answers are checked on any system; windows-programs.test.ts plants
// a git.exe on Windows itself.

const GIT = "C:\\Program Files\\Git\\cmd\\git.exe";

function find(name: string, path: string | undefined, files: readonly string[]): string | null {
	const env = path === undefined ? {} : { Path: path };
	return findProgram(name, env, "win32", (file) => files.includes(file));
}

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("finding a program on Windows", () => {
	it("is the first on the PATH, by its full path, whatever case the variable has", () => {
		const path = "C:\\Windows;C:\\Program Files\\Git\\cmd;D:\\tools";
		const files = [GIT, "D:\\tools\\git.exe"];
		expect(find("git", path, files)).toBe(GIT);
		for (const name of ["PATH", "Path", "path"]) {
			expect(findProgram("git", { [name]: path }, "win32", (f) => files.includes(f))).toBe(GIT);
		}
		expect(find("git.exe", path, files)).toBe(GIT);
		expect(find("git", '"C:\\Program Files\\Git\\cmd"', files)).toBe(GIT);
		expect(find("tool", "D:\\tools", ["D:\\tools\\tool.com"])).toBe("D:\\tools\\tool.com");
	});

	it("is on this process's PATH when the environment given has none, as Windows starts it", () => {
		vi.stubEnv("PATH", "C:\\Program Files\\Git\\cmd");
		expect(find("git", undefined, [GIT])).toBe(GIT);
		// One that is there and empty is no PATH to look on.
		expect(find("git", "", [GIT])).toBeNull();
	});

	it("never takes one from a folder that depends on where the process runs", () => {
		// What `.`, an empty entry and the like would reach from the root of D:.
		const files = [
			"git.exe",
			".\\git.exe",
			"\\git.exe",
			"D:git.exe",
			"bin\\git.exe",
			"D:\\git.exe",
		];
		for (const path of [
			"",
			";",
			".",
			".\\",
			"..",
			"bin",
			"\\",
			"\\tools",
			"D:",
			"D:bin",
			undefined,
		]) {
			expect(find("git", path, files), String(path)).toBeNull();
		}
		expect(find("git", `.;;D:;${"C:\\Program Files\\Git\\cmd"}`, [...files, GIT])).toBe(GIT);
	});

	it("takes a path with a drive or a share as it is, and no other path", () => {
		for (const path of [GIT, "C:/tools/firefox.exe", "\\\\server\\tools\\git.exe"]) {
			expect(find(path, "", [])).toBe(path);
		}
		for (const path of [".\\git.exe", "tools\\git", "\\git.exe", "D:git.exe", "tools/git"]) {
			expect(find(path, "D:\\", ["D:\\git.exe", "D:\\tools\\git.exe"]), path).toBeNull();
		}
	});

	it("takes no script, which only a shell starts", () => {
		expect(find("git", "D:\\tools", ["D:\\tools\\git", "D:\\tools\\git.cmd"])).toBeNull();
	});

	it("is the name itself elsewhere, where only the PATH is looked at", () => {
		for (const platform of ["linux", "darwin"] as const) {
			expect(findProgram("git", {}, platform, () => false)).toBe("git");
		}
	});
});

describe("Git that isn't on the PATH on Windows", spawns, () => {
	it("is unavailable, and nothing is started by name", async () => {
		const folder = tempFolder();
		const repo = join(folder, "repo");
		mkdirSync(repo);
		// The PATH of this system finds its git by name, and no `git.exe` in an absolute Windows folder.
		const env = { PATH: process.platform === "win32" ? "." : process.env.PATH };
		expect(await createGitReader({ env, platform: "win32" }).inspect(repo)).toMatchObject({
			kind: "unavailable",
			message: "git can't be run: git is not on the PATH",
		});
		const folders = createHomeFolders({ env, home: folder, platform: "win32" });
		expect(await folders.status(repo)).toMatchObject({ state: "unavailable" });
	});
});

describe("the programs ShipFR starts", () => {
	it("are each started from a known file, by full path on Windows", () => {
		const root = join(import.meta.dirname, "..", "..", "..");
		const starters: string[] = [];
		for (const parent of ["packages", "apps"]) {
			for (const name of readdirSync(join(root, parent))) {
				const source = join(root, parent, name, "src");
				if (!existsSync(source)) continue;
				for (const entry of readdirSync(source, { recursive: true, withFileTypes: true })) {
					if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) continue;
					const path = join(entry.parentPath, entry.name);
					if (/["'](?:node:)?child_process["']/.test(readFileSync(path, "utf8"))) {
						starters.push(relative(root, path).split(sep).join("/"));
					}
				}
			}
		}
		// A file that starts a program finds it with `findProgram`, or `windowsTool` for one of Windows' own, or has its
		// full path already (this node, and macOS' tools, which never run on Windows). Check that, then add it here.
		expect(starters.sort()).toStrictEqual([
			"apps/shipfr/src/browser.ts",
			"apps/shipfr/src/mcp-doctor.ts",
			"apps/shipfr/src/service-control.ts",
			"packages/service/src/owner.ts",
			"packages/store/src/git.ts",
			"packages/store/src/home.ts",
			"packages/store/src/machine.ts",
			"packages/store/src/windows-acl.ts",
		]);
	});
});
