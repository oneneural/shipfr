import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	realpathSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { skipped } from "../../../test/skips.ts";
import { spawns } from "../../../test/timeouts.ts";
import { gitCantEnter } from "../src/git.ts";
import { createGitReader } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// SHIP-12.4, ADR 0008: the store asks Git where a folder is. Every repository here is a new temporary one, with a
// temporary HOME so no user configuration is read.

function scratch() {
	const root = tempFolder();
	const home = join(root, "home");
	mkdirSync(home);
	const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
	const git = (cwd: string, ...args: string[]): string => {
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
			{ cwd, env, encoding: "utf8" },
		);
		if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
		return run.stdout.trim();
	};
	const repo = (name: string, ...init: string[]): string => {
		const path = join(root, name);
		mkdirSync(path);
		git(path, "init", "-q", "-b", "main", ...init);
		return path;
	};
	const commit = (path: string): void => {
		writeFileSync(join(path, "a.txt"), `${Math.random()}`);
		git(path, "add", "-A");
		git(path, "commit", "-q", "-m", "a");
	};
	return { root, env, git, repo, commit, reader: createGitReader({ env }) };
}

// Every case runs Git as a child process.
describe("asking Git where a folder is", spawns, () => {
	it("reads the main work tree, a subfolder and a linked worktree of one repository", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		s.commit(repo);
		mkdirSync(join(repo, "src"));
		s.git(repo, "worktree", "add", "-q", "../wt-b", "-b", "feat-b");
		const common = join(repo, ".git");

		expect(await s.reader.inspect(repo)).toStrictEqual({
			kind: "worktree",
			commonDir: common,
			root: repo,
			branch: "refs/heads/main",
			head: null,
		});
		expect(await s.reader.inspect(join(repo, "src"))).toMatchObject({ root: repo });
		expect(await s.reader.inspect(join(s.root, "wt-b"))).toStrictEqual({
			kind: "worktree",
			commonDir: common,
			root: join(s.root, "wt-b"),
			branch: "refs/heads/feat-b",
			head: null,
		});
	});

	it("reads a detached HEAD as its commit, and an unborn branch as its ref", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		expect(await s.reader.inspect(repo)).toMatchObject({ branch: "refs/heads/main", head: null });
		s.commit(repo);
		const sha = s.git(repo, "rev-parse", "HEAD");
		s.git(repo, "switch", "-q", "--detach");
		expect(await s.reader.inspect(repo)).toMatchObject({
			kind: "worktree",
			branch: null,
			head: sha,
		});
	});

	it("reads a reftable repository, whose HEAD file is a stub", async () => {
		const s = scratch();
		const repo = s.repo("repo", "--ref-format=reftable");
		s.commit(repo);
		s.git(repo, "worktree", "add", "-q", "../wt", "-b", "feat");
		expect(await s.reader.inspect(repo)).toMatchObject({ branch: "refs/heads/main" });
		expect(await s.reader.inspect(join(s.root, "wt"))).toMatchObject({
			commonDir: join(repo, ".git"),
			branch: "refs/heads/feat",
		});
	});

	it("reads the linked worktrees of a bare repository, and the bare repository itself as none", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		s.commit(repo);
		s.git(s.root, "clone", "-q", "--bare", repo, "bare.git");
		const bare = join(s.root, "bare.git");
		s.git(bare, "worktree", "add", "-q", "../bare-main", "main");
		expect(await s.reader.inspect(join(s.root, "bare-main"))).toMatchObject({
			kind: "worktree",
			commonDir: bare,
			root: join(s.root, "bare-main"),
			branch: "refs/heads/main",
		});
		expect(await s.reader.inspect(bare)).toStrictEqual({ kind: "none" });
	});

	it("marks HEAD: the same until a switch, a detach or a rename, in each kind of repository (SHIP-401)", async () => {
		const s = scratch();
		for (const [name, init] of [
			["files", []],
			["tables", ["--ref-format=reftable"]],
		] as const) {
			const repo = s.repo(name, ...init);
			mkdirSync(join(repo, "src"));
			const mark = async (folder: string) => {
				const read = await s.reader.headMark(folder);
				if (read === null) throw new Error(`no mark for ${folder}`);
				return read;
			};
			const unborn = await mark(repo);
			expect(unborn.root).toBe(repo);
			expect(await mark(repo)).toStrictEqual(unborn);
			s.git(repo, "symbolic-ref", "HEAD", "refs/heads/other");
			expect(await mark(repo)).not.toStrictEqual(unborn);
			s.git(repo, "symbolic-ref", "HEAD", "refs/heads/main");
			s.commit(repo);
			const wt = join(s.root, `${name}-wt`);
			s.git(repo, "worktree", "add", "-q", wt, "-b", "feat");

			for (const [folder, root] of [
				[repo, repo],
				[join(repo, "src"), repo],
				[wt, wt],
			] as const) {
				const seen = [await mark(folder)];
				expect(seen[0]?.root).toBe(root);
				expect(await mark(folder)).toStrictEqual(seen[0]);
				for (const change of [
					["switch", "-q", "-c", `new-${seen.length}-${root === wt}-${folder === repo}`],
					["switch", "-q", "--detach"],
					["switch", "-q", root === wt ? "feat" : "main"],
					["branch", "-m", root === wt ? "feat" : "main", "renamed"],
					["branch", "-m", "renamed", root === wt ? "feat" : "main"],
				]) {
					s.git(folder, ...change);
					seen.push(await mark(folder));
				}
				// Each one differs from every other: a switch away and back is seen too.
				expect(new Set(seen.map((read) => read.state)).size).toBe(seen.length);
			}
		}
	});

	it("keeps a mark through a commit and a switch in another worktree", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		s.commit(repo);
		s.git(repo, "worktree", "add", "-q", "../wt", "-b", "feat");
		const mark = await s.reader.headMark(repo);
		s.commit(repo);
		s.git(join(s.root, "wt"), "switch", "-q", "-c", "feat-2");
		// The commit replaced the index just now, so only what tells HEAD is compared.
		expect((await s.reader.headMark(repo))?.state).toBe(mark?.state);
		expect((await s.reader.headMark(repo))?.root).toBe(mark?.root);
	});

	it("tells a Git command at work by its lock file, in the main and in a linked work tree (SHIP-714)", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		s.commit(repo);
		const wt = join(s.root, "wt");
		s.git(repo, "worktree", "add", "-q", wt, "-b", "feat");
		const past = new Date(Date.now() - 60_000);
		const future = new Date(Date.now() + 3_600_000);
		for (const [folder, dir, other] of [
			[repo, join(repo, ".git"), wt],
			[wt, join(repo, ".git", "worktrees", "wt"), repo],
		] as const) {
			const lock = async (at: string) => (await s.reader.headMark(at))?.lock;
			for (const name of ["index.lock", "HEAD.lock"]) {
				const path = join(dir, name);
				expect(await lock(folder)).toBeNull();
				writeFileSync(path, "");
				expect(await lock(folder)).toMatchObject({ path, ageMs: expect.any(Number) });
				expect(await lock(other)).toBeNull();
				utimesSync(path, past, past);
				expect((await lock(folder))?.ageMs).toBeGreaterThanOrEqual(59_000);
				// A time in the future: the lock is there, and nobody can say for how long.
				utimesSync(path, future, future);
				expect(await lock(folder)).toStrictEqual({ path, ageMs: null });
				rmSync(path);
			}
			// A filled index.lock is a commit's that waits for its message, once it no longer changes.
			const path = join(dir, "index.lock");
			writeFileSync(path, "DIRC");
			expect(await lock(folder)).toMatchObject({ path });
			for (const time of [past, future]) {
				utimesSync(path, time, time);
				expect(await lock(folder)).toBeNull();
			}
			rmSync(path);
		}
	});

	it("waits for a lock to go, never for one older than its patience, nor for an index from the future (SHIP-714)", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		s.commit(repo);
		// The commit's index is a moment old: waited out, and no lock.
		expect(await s.reader.settled(repo, 60_000)).toMatchObject({ lock: null, recent: false });
		const ahead = new Date(Date.now() + 3_600_000);
		utimesSync(join(repo, ".git", "index"), ahead, ahead);
		expect(await s.reader.settled(repo, 60_000)).toMatchObject({ lock: null, recent: false });
		const lock = join(repo, ".git", "index.lock");
		writeFileSync(lock, "");
		const waiting = s.reader.settled(repo, 60_000);
		rmSync(lock);
		expect(await waiting).toMatchObject({ lock: null });
		writeFileSync(lock, "");
		expect(await s.reader.settled(repo, 30)).toMatchObject({ lock: { path: lock } });
		const past = new Date(Date.now() - 120_000);
		utimesSync(lock, past, past);
		expect(await s.reader.settled(repo, 60_000)).toMatchObject({ lock: { path: lock } });
		rmSync(lock);
	});

	it("gives a mark without a work tree outside Git, and none where the files can't say", async () => {
		const s = scratch();
		const plain = join(s.root, "plain");
		mkdirSync(plain);
		expect(await s.reader.headMark(plain)).toStrictEqual({
			root: null,
			state: "",
			lock: null,
			recent: false,
		});
		expect(await s.reader.headMark(join(s.root, "gone"))).toBeNull();
		mkdirSync(join(plain, ".git"));
		expect(await s.reader.headMark(plain)).toBeNull();
		const odd = join(s.root, "odd");
		mkdirSync(odd);
		writeFileSync(join(odd, ".git"), "not a pointer\n");
		expect(await s.reader.headMark(odd)).toBeNull();
	});

	it("says none outside a repository and for a folder that doesn't exist", async () => {
		const s = scratch();
		const plain = join(s.root, "plain");
		mkdirSync(plain);
		expect(await s.reader.inspect(plain)).toStrictEqual({ kind: "none" });
		expect(await s.reader.inspect(join(s.root, "gone"))).toStrictEqual({ kind: "none" });
	});

	it("reads origin's URL from any worktree, and none without one (ADR 0016)", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		s.commit(repo);
		mkdirSync(join(repo, "src"));
		expect(await s.reader.origin(repo)).toBeNull();
		s.git(repo, "remote", "add", "origin", "git@github.com:example/repo.git");
		s.git(repo, "worktree", "add", "-q", "../wt", "-b", "feat");
		expect(await s.reader.origin(join(repo, "src"))).toBe("git@github.com:example/repo.git");
		expect(await s.reader.origin(join(s.root, "wt"))).toBe("git@github.com:example/repo.git");
		const plain = join(s.root, "plain");
		mkdirSync(plain);
		expect(await s.reader.origin(plain)).toBeNull();
	});

	it("ignores GIT_DIR and every other GIT_ variable in its environment", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		s.commit(repo);
		const other = s.repo("other");
		s.commit(other);
		const reader = createGitReader({
			env: { ...s.env, GIT_DIR: join(other, ".git"), GIT_WORK_TREE: other },
		});
		expect(await reader.inspect(repo)).toMatchObject({ root: repo, commonDir: join(repo, ".git") });
	});

	it("answers real paths through a symbolic link", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		s.commit(repo);
		const link = join(s.root, "link");
		symlinkSync(repo, link);
		expect(await s.reader.inspect(link)).toMatchObject({
			root: realpathSync(repo),
			commonDir: realpathSync(join(repo, ".git")),
		});
	});

	it("is unavailable when no git binary runs", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		const reader = createGitReader({ env: { ...s.env, PATH: join(s.root, "nowhere") } });
		expect(await reader.inspect(repo)).toMatchObject({ kind: "unavailable" });
	});

	it("refuses a folder too long for Git on Windows before Git runs, and runs it elsewhere (ADR 0036)", async () => {
		const s = scratch();
		// A real folder whose path passes 247 characters: Git for Windows changes into -C's folder before it reads
		// core.longpaths, so on win32 the call is refused, naming the path; Linux runs Git as before.
		let deep = s.root;
		while (deep.length <= 247) deep = join(deep, "d".repeat(40));
		mkdirSync(deep, { recursive: true });
		const windows = createGitReader({ env: s.env, platform: "win32" });
		const refused = await windows.inspect(deep);
		expect(refused).toMatchObject({ kind: "unavailable" });
		expect(refused.kind === "unavailable" && refused.message).toContain(deep);
		expect(await windows.checkout(deep, null)).toStrictEqual(refused);
		expect(await windows.origin(deep)).toBeNull();
		// Only a host that isn't Windows can run Git there: on Windows the real Git can't enter it either.
		if (process.platform !== "win32") {
			expect(await createGitReader({ env: s.env, platform: "linux" }).inspect(deep)).toStrictEqual({
				kind: "none",
			});
		}
		// A missing folder is none on every system, long or not.
		expect(await windows.inspect(join(deep, "gone"))).toStrictEqual({ kind: "none" });
	});

	it("allows Git a Windows folder of 247 characters and refuses one of 248", () => {
		const folder = (length: number): string => `C:\\${"a".repeat(length - 3)}`;
		expect(folder(247)).toHaveLength(247);
		expect(gitCantEnter(folder(247), "win32")).toBeNull();
		expect(gitCantEnter(folder(248), "win32")).toContain("248 characters");
		expect(gitCantEnter(folder(300), "linux")).toBeNull();
		expect(gitCantEnter(folder(300), "darwin")).toBeNull();
	});

	const noShell = process.platform === "win32" ? "a fake git is a shell script" : undefined;
	it.skipIf(noShell !== undefined)(
		skipped("reads Git's answers in English whatever the person's language", noShell),
		async () => {
			const s = scratch();
			// A Git that answers in German unless LC_ALL=C: a folder outside a repository is still none, and a missing one
			// is found missing before Git runs.
			const german = join(s.root, "git-de");
			writeFileSync(
				german,
				'#!/bin/sh\nif [ "$LC_ALL" = C ]; then echo "fatal: not a git repository" >&2; else echo "fatal: kein Git-Repository" >&2; fi\nexit 128\n',
			);
			chmodSync(german, 0o755);
			const env = { ...s.env, LANG: "de_DE.UTF-8", LANGUAGE: "de", LC_ALL: "de_DE.UTF-8" };
			const reader = createGitReader({ env, command: german });
			expect(await reader.inspect(s.root)).toStrictEqual({ kind: "none" });
			expect(await reader.inspect(join(s.root, "gone"))).toStrictEqual({ kind: "none" });
		},
	);
});
