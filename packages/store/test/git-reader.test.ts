import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { spawns } from "../../../test/timeouts.ts";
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
});
