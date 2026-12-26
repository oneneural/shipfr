import { spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { program } from "../../../test/program.ts";
import { skipped } from "../../../test/skips.ts";
import { spawns } from "../../../test/timeouts.ts";
import { createGitReader } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// SHIP-492: where a folder is, read right from a Git that doesn't know every option, from a folder whose path holds a
// line break and beside a ref named HEAD. What Git answers is never taken by its place alone.

const NO_LINE_BREAK =
	process.platform === "win32" ? "Windows has no line break in a file name" : undefined;

function scratch() {
	const root = tempFolder();
	const home = join(root, "home");
	mkdirSync(home);
	const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
	const git = (cwd: string, ...args: string[]): string => {
		const who = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
		const run = spawnSync("git", [...who, "-c", "commit.gpgsign=false", ...args], {
			cwd,
			env,
			encoding: "utf8",
		});
		if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
		return run.stdout.trim();
	};
	const repo = (name: string): string => {
		const path = join(root, name);
		mkdirSync(path);
		git(path, "init", "-q", "-b", "main");
		git(path, "commit", "-q", "--allow-empty", "-m", "a");
		return path;
	};
	// Git before 2.31 prints an option of `rev-parse` it doesn't know back, on a line of its own, and exits 0.
	const older = program(
		join(root, "git-older"),
		[
			"const args = process.argv.slice(2);",
			'const unknown = args.filter((arg) => arg.startsWith("--path-format"));',
			'if (args.includes("rev-parse")) for (const arg of unknown) console.log(arg);',
			"const known = args.filter((arg) => !unknown.includes(arg));",
			'const git = process.getBuiltinModule("node:child_process").spawnSync("git", known, { stdio: "inherit" });',
			"process.exitCode = git.status ?? 1;",
		].join("\n"),
	);
	return {
		root,
		git,
		repo,
		readers: [
			["this Git", createGitReader({ env })],
			["a Git before 2.31", createGitReader({ env, command: older })],
		] as const,
		env,
	};
}

describe("where a folder is, whatever Git answers", spawns, () => {
	it("reads a work tree, a subfolder, a linked worktree and a folder reached through a link", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		mkdirSync(join(repo, "src", "deep"), { recursive: true });
		s.git(repo, "worktree", "add", "-q", "../wt", "-b", "feat");
		symlinkSync(join(repo, "src", "deep"), join(s.root, "link"));
		const commonDir = join(repo, ".git");
		const main = { kind: "worktree", commonDir, root: repo, branch: "refs/heads/main", head: null };
		for (const [name, reader] of s.readers) {
			for (const folder of [repo, join(repo, "src", "deep"), join(s.root, "link")]) {
				expect(await reader.inspect(folder), `${name}: ${folder}`).toStrictEqual(main);
			}
			expect(await reader.inspect(join(s.root, "wt")), name).toStrictEqual({
				...main,
				root: join(s.root, "wt"),
				branch: "refs/heads/feat",
			});
			expect(await reader.checkout(join(s.root, "wt"), null), name).toMatchObject({
				kind: "checkout",
				gitDir: join(commonDir, "worktrees", "wt"),
			});
		}
	});

	it("reads a detached HEAD, an unborn branch and no repository", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		const commit = s.git(repo, "rev-parse", "HEAD");
		s.git(repo, "switch", "-q", "--detach");
		const unborn = join(s.root, "unborn");
		mkdirSync(unborn);
		s.git(unborn, "init", "-q", "-b", "main");
		for (const [name, reader] of s.readers) {
			expect(await reader.inspect(repo), name).toMatchObject({ branch: null, head: commit });
			expect(await reader.inspect(unborn), name).toStrictEqual({
				kind: "worktree",
				commonDir: join(unborn, ".git"),
				root: unborn,
				branch: "refs/heads/main",
				head: null,
			});
			expect(await reader.inspect(s.root), name).toStrictEqual({ kind: "none" });
		}
	});

	it.skipIf(NO_LINE_BREAK !== undefined)(
		skipped("reads a path with a line break in it", NO_LINE_BREAK),
		async () => {
			const s = scratch();
			const repo = s.repo("two\nlines");
			mkdirSync(join(repo, "refs"));
			s.git(repo, "worktree", "add", "-q", "../wt", "-b", "feat");
			const main = {
				kind: "worktree",
				commonDir: join(repo, ".git"),
				root: repo,
				branch: "refs/heads/main",
			};
			for (const [name, reader] of s.readers) {
				expect(await reader.inspect(repo), name).toMatchObject(main);
				expect(await reader.inspect(join(repo, "refs")), name).toMatchObject(main);
				expect(await reader.inspect(join(s.root, "wt")), name).toMatchObject({
					...main,
					root: join(s.root, "wt"),
					branch: "refs/heads/feat",
				});
				expect(await reader.checkout(repo, null), name).toMatchObject({ gitDir: main.commonDir });
			}
		},
	);

	it.each(["refs/heads/HEAD", "refs/tags/HEAD", "refs/remotes/HEAD"])(
		"reads the branch beside %s",
		async (ref) => {
			const s = scratch();
			const repo = s.repo("repo");
			s.git(repo, "update-ref", ref, "HEAD");
			const commit = s.git(repo, "rev-parse", "--verify", "-q", "HEAD");
			for (const [name, reader] of s.readers) {
				expect(await reader.inspect(repo), name).toMatchObject({
					root: repo,
					branch: "refs/heads/main",
					head: null,
				});
			}
			s.git(repo, "checkout", "-q", "--detach");
			for (const [name, reader] of s.readers) {
				expect(await reader.inspect(repo), name).toMatchObject({ branch: null, head: commit });
			}
		},
	);

	it("is unavailable, naming what Git said, when an answer is no path", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		const odd = program(join(s.root, "git-odd"), 'console.log("--git-common-dir");');
		const read = await createGitReader({ env: s.env, command: odd }).inspect(repo);
		expect(read).toMatchObject({ kind: "unavailable" });
		expect(read.kind === "unavailable" && read.message).toContain("--git-common-dir");
	});
});
