import { execFile } from "node:child_process";
import type { Dirent } from "node:fs";
import { mkdir, readdir, realpath, rmdir, stat } from "node:fs/promises";
import { platform as osPlatform } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { HomeGit } from "@shipfr/contracts";
import type { HomeFolders, HomeListing, HomeTarget } from "@shipfr/core";
import { gitArgs, gitCantEnter, gitEnv, shortCwd } from "./git.ts";
import { errorCode, ioFailure } from "./io-failure.ts";
import { findProgram } from "./programs.ts";

export interface HomeFoldersOptions {
	/** The environment: `SHIPFR_PROJECTS_HOME`, and what Git runs with (every `GIT_*` variable removed). */
	readonly env: Readonly<Record<string, string | undefined>>;
	/** The user's home folder: the default home is `ShipFR` in it. */
	readonly home: string;
	/** How long `git status` may take before the state is `unavailable`. */
	readonly timeoutMs?: number;
	/** The program to run; tests pass another. */
	readonly command?: string;
	/** The system Git runs on: on Windows a home whose path is too long for Git to enter is `unavailable` (ADR 0036). */
	readonly platform?: NodeJS.Platform;
}

/**
 * The home on this machine (ADR 0016). Reads never create it; `makeProjectFolder` makes folders with the person's
 * umask, since the home is their content to share, not private state like the data folder. Git is only read: one
 * `git status`, built as every Git command of the store is (`gitArgs`, `gitEnv`).
 */
export function createHomeFolders({
	env,
	home,
	timeoutMs = 5000,
	command = "git",
	platform = osPlatform(),
}: HomeFoldersOptions): HomeFolders {
	const override = env.SHIPFR_PROJECTS_HOME;
	const clean = gitEnv(env);

	return {
		override: override === undefined || override === "" ? null : override,
		fallback: join(home, "ShipFR"),

		async list(path): Promise<HomeListing> {
			const real = await realOr(path);
			let entries: Dirent[];
			try {
				entries = await readdir(real, { withFileTypes: true });
			} catch (error) {
				const code = errorCode(error);
				if (code === "ENOENT") return { kind: "missing", real };
				if (code === "ENOTDIR") return { kind: "not_a_folder", real };
				return { kind: "unreadable", real, message: (error as Error).message };
			}
			const folders: string[] = [];
			for (const entry of entries) {
				if (entry.name.startsWith(".")) continue;
				if (
					entry.isDirectory() ||
					(entry.isSymbolicLink() && (await isFolder(join(real, entry.name))))
				) {
					folders.push(entry.name);
				}
			}
			return { kind: "read", real, folders: folders.sort() };
		},

		async status(path): Promise<HomeGit> {
			const program = findProgram(command, env, platform);
			if (program === null || gitCantEnter(path, platform) !== null) {
				// Refused before Git runs: it isn't on the PATH, or Git for Windows can't enter a folder this long.
				return (await isFolder(path))
					? { state: "unavailable", branch: null, uncommitted: null }
					: { state: "none", branch: null, uncommitted: null };
			}
			return new Promise((done) => {
				execFile(
					program,
					[
						...gitArgs(path),
						"status",
						"--porcelain=v2",
						"--branch",
						"-z",
						// A moved file counts once when its bytes are the same. Comparing two that differ would read files a
						// clone made with a filter may lack.
						"--find-renames=100%",
						"--",
						".",
					],
					{
						cwd: shortCwd(path),
						env: clean,
						timeout: timeoutMs,
						encoding: "utf8",
						windowsHide: true,
					},
					(error, stdout, stderr) => {
						if (error === null) {
							done(parseStatus(stdout));
							return;
						}
						if (/not a git repository/i.test(String(stderr))) {
							done({ state: "none", branch: null, uncommitted: null });
							return;
						}
						// A missing program, a timeout, or Git refusing the folder (`safe.directory`): Git can't say.
						void isFolder(path).then((there) =>
							done(
								there
									? { state: "unavailable", branch: null, uncommitted: null }
									: { state: "none", branch: null, uncommitted: null },
							),
						);
					},
				);
			});
		},

		async locate(cwd, path): Promise<HomeTarget> {
			const absolute = resolve(cwd, path);
			const parent = dirname(absolute);
			const located =
				parent === absolute ? absolute : join(await realOr(parent), basename(absolute));
			try {
				const info = await stat(located);
				return { path: located, kind: info.isDirectory() ? "folder" : "not_a_folder" };
			} catch (error) {
				// Windows answers ENOENT, not ENOTDIR, for a path under a file: the nearest ancestor there says which.
				if (errorCode(error) === "ENOENT") {
					return { path: located, kind: (await underFile(located)) ? "not_a_folder" : "missing" };
				}
				if (errorCode(error) === "ENOTDIR") return { path: located, kind: "not_a_folder" };
				throw ioFailure("read", located, error);
			}
		},

		async makeProjectFolder(path, folder, inside) {
			try {
				await mkdir(path, { recursive: true });
			} catch (error) {
				throw ioFailure("create the home", path, error);
			}
			const root = join(path, folder);
			try {
				await mkdir(root);
			} catch (error) {
				if (errorCode(error) === "EEXIST") return "exists";
				throw ioFailure("create", root, error);
			}
			for (const name of inside) {
				try {
					await mkdir(join(root, name));
				} catch (error) {
					throw ioFailure("create", join(root, name), error);
				}
			}
			return "created";
		},

		async discardProjectFolder(path, folder, inside) {
			const root = join(path, folder);
			for (const name of inside) await rmdir(join(root, name)).catch(() => undefined);
			await rmdir(root).catch(() => undefined);
		},
	};
}

/**
 * `git status --porcelain=v2 --branch -z`: the `# branch.head` header gives the branch, and every other record is one
 * uncommitted path (a rename's second, NUL-separated field is its old path, not another one).
 */
function parseStatus(stdout: string): HomeGit {
	let branch: string | null = null;
	let uncommitted = 0;
	const fields = stdout.split("\0");
	for (let i = 0; i < fields.length; i += 1) {
		const field = fields[i] ?? "";
		if (field === "") continue;
		if (field.startsWith("# ")) {
			const head = /^# branch\.head (.+)$/.exec(field)?.[1];
			if (head !== undefined && head !== "(detached)") branch = `refs/heads/${head}`;
			continue;
		}
		uncommitted += 1;
		if (field.startsWith("2 ")) i += 1;
	}
	return { state: "repository", branch, uncommitted };
}

async function realOr(path: string): Promise<string> {
	try {
		return await realpath(path);
	} catch {
		return path;
	}
}

/**
 * Whether the nearest ancestor of a missing path that is there is something other than a folder: how a path under a
 * file is told from a missing one on Windows, which answers ENOENT for both.
 */
export async function underFile(path: string): Promise<boolean> {
	for (let at = dirname(path); ; at = dirname(at)) {
		try {
			return !(await stat(at)).isDirectory();
		} catch (error) {
			const code = errorCode(error);
			if (code === "ENOTDIR") return true;
			if (code !== "ENOENT" || dirname(at) === at) return false;
		}
	}
}

async function isFolder(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isDirectory();
	} catch {
		return false;
	}
}
