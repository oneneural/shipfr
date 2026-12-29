import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { program } from "../../../test/program.ts";
import { spawns } from "../../../test/timeouts.ts";
import { createGitReader } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// SHIP-331.2, ADR 0028: a checkout capture and a commit read, on new temporary repositories with a temporary HOME.
// Git runs through a wrapper that records each command, so the exact commands are checked: no log, no fetch. The
// wrapper and the slow Git are programs Windows starts without a shell too (test/program.ts).

/** What every call starts with: read-only, whatever the configuration says. */
const READ_ONLY =
	"--no-optional-locks -c core.fsmonitor=false -c core.disambiguate=commit -c advice.graftFileDeprecated=false";

function scratch() {
	const root = tempFolder();
	const home = join(root, "home");
	mkdirSync(home);
	const env = childEnv({ PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" });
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
	const repo = (name: string): string => {
		const path = join(root, name);
		mkdirSync(path);
		git(path, "init", "-q", "-b", "main");
		return path;
	};
	const commit = (path: string, files: Record<string, string>, message: string): string => {
		for (const [name, text] of Object.entries(files)) {
			mkdirSync(join(path, name, ".."), { recursive: true });
			writeFileSync(join(path, name), text);
		}
		git(path, "add", "-A");
		git(path, "commit", "-q", "-m", message);
		return git(path, "rev-parse", "HEAD");
	};
	// A wrapper that records each command's arguments, one line per call, then runs Git.
	const log = join(root, "git-calls.log");
	const wrapper = program(
		join(root, "git-recorded"),
		[
			"const args = process.argv.slice(2);",
			`process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(log)}, \`\${args.join(" ")}\\n\`);`,
			'const git = process.getBuiltinModule("node:child_process").spawnSync("git", args, { stdio: "inherit" });',
			"process.exitCode = git.status ?? 1;",
		].join("\n"),
	);
	const calls = (): string[] => {
		if (!existsSync(log)) return [];
		const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
		writeFileSync(log, "");
		return lines.map((line) => {
			// Each call names its folder with -C, from a short working folder, with long paths on (ADR 0036).
			const call = /^-C \S+ -c core\.longpaths=true (.*)$/.exec(line)?.[1] ?? "";
			expect(call.startsWith(`${READ_ONLY} `)).toBe(true);
			return call.slice(READ_ONLY.length + 1);
		});
	};
	const reader = createGitReader({ env, command: wrapper });
	return { root, env, git, repo, commit, calls, reader };
}

/** A clone's view of origin without reaching it: origin/main and origin's HEAD, as `git clone` leaves them. */
function fakeClone(s: ReturnType<typeof scratch>, repo: string): void {
	s.git(repo, "remote", "add", "origin", "https://dana:secret@github.com/acme/atlas.git");
	s.git(repo, "update-ref", "refs/remotes/origin/main", "main");
	s.git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
}

describe("a checkout capture", spawns, () => {
	it("reads a linked worktree's branch, head, origin, origin's HEAD as base and the paths since the merge base", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		const start = s.commit(repo, { "README.md": "x" }, "start");
		fakeClone(s, repo);
		s.git(repo, "worktree", "add", "-q", "../wt", "-b", "atl-44-share-links");
		const wt = join(s.root, "wt");
		s.commit(wt, { "apps/web/src/share.ts": "a" }, "share");
		const head = s.commit(wt, { "packages/core/src/share-token.ts": "b" }, "token");
		// main moves on: its change is not the branch's.
		s.commit(repo, { "docs/later.md": "c" }, "later");
		s.git(repo, "update-ref", "refs/remotes/origin/main", "main");

		expect(await s.reader.checkout(wt, null)).toStrictEqual({
			kind: "checkout",
			commonDir: join(repo, ".git"),
			// A linked worktree's own Git directory names it (ADR 0030).
			gitDir: join(repo, ".git", "worktrees", "wt"),
			root: wt,
			branch: "atl-44-share-links",
			head,
			origin: "https://dana:secret@github.com/acme/atlas.git",
			base: "origin/main",
			paths: ["apps/web/src/share.ts", "packages/core/src/share-token.ts"],
			dirty: false,
		});
		expect(s.calls()).toStrictEqual([
			"rev-parse --git-common-dir --show-toplevel --symbolic-full-name HEAD",
			"rev-parse --verify -q HEAD",
			"rev-parse --git-dir",
			"config --get remote.origin.url",
			"status --porcelain -z --untracked-files=normal --no-renames",
			"symbolic-ref -q --short refs/remotes/origin/HEAD",
			`merge-base origin/main ${head}`,
			`diff-tree -r --name-only -z --no-renames --ignore-submodules=none ${start} ${head}`,
		]);
	});

	it("compares with the base given, and says a work tree with changes or untracked files is dirty", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		const start = s.commit(repo, { "a.txt": "1" }, "start");
		s.git(repo, "switch", "-q", "-c", "feat");
		const head = s.commit(repo, { "b.txt": "2" }, "feat");
		writeFileSync(join(repo, "untracked.txt"), "u");
		const read = await s.reader.checkout(repo, "main");
		expect(read).toMatchObject({
			// The main work tree's Git directory is the common one.
			gitDir: join(repo, ".git"),
			branch: "feat",
			base: "main",
			paths: ["b.txt"],
			dirty: true,
			origin: null,
		});
		expect(s.calls()).toStrictEqual([
			"rev-parse --git-common-dir --show-toplevel --symbolic-full-name HEAD",
			"rev-parse --verify -q HEAD",
			"rev-parse --git-dir",
			"config --get remote.origin.url",
			"status --porcelain -z --untracked-files=normal --no-renames",
			"rev-parse --verify -q --end-of-options main^{commit}",
			`merge-base main ${head}`,
			`diff-tree -r --name-only -z --no-renames --ignore-submodules=none ${start} ${head}`,
		]);
		// A base Git doesn't have: nothing is fetched.
		expect(await s.reader.checkout(repo, "trunk")).toStrictEqual({
			kind: "no_such_base",
			base: "trunk",
		});
		expect(s.calls().at(-1)).toBe("rev-parse --verify -q --end-of-options trunk^{commit}");
	});

	it("has no base and no paths without origin's HEAD", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		s.commit(repo, { "a.txt": "1" }, "start");
		expect(await s.reader.checkout(repo, null)).toMatchObject({
			branch: "main",
			base: null,
			paths: null,
			dirty: false,
		});
		expect(s.calls().at(-1)).toBe("symbolic-ref -q --short refs/remotes/origin/HEAD");
	});

	it("keeps the read without base and paths when the diff fails: no merge base, or a stale origin HEAD", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		s.commit(repo, { "a.txt": "1" }, "start");
		fakeClone(s, repo);
		s.git(repo, "switch", "-q", "--orphan", "atl-44");
		const head = s.commit(repo, { "b.txt": "2" }, "unrelated");
		const unrelated = await s.reader.checkout(repo, null);
		expect(unrelated).toMatchObject({
			kind: "checkout",
			branch: "atl-44",
			head,
			base: null,
			paths: null,
		});
		expect(unrelated.kind === "checkout" && unrelated.diffFailed).toMatch(/merge base/);
		s.git(repo, "switch", "-q", "main");
		s.git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/gone");
		const stale = await s.reader.checkout(repo, null);
		expect(stale).toMatchObject({ kind: "checkout", branch: "main", base: null, paths: null });
		expect(stale.kind === "checkout" && typeof stale.diffFailed).toBe("string");
	});

	it("reads a detached HEAD as its commit with no branch, and an unborn branch with no head", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		const sha = s.commit(repo, { "a.txt": "1" }, "start");
		s.git(repo, "switch", "-q", "--detach");
		expect(await s.reader.checkout(repo, "main")).toMatchObject({
			branch: null,
			head: sha,
			base: null,
			paths: null,
		});
		expect(s.calls()).toStrictEqual([
			"rev-parse --git-common-dir --show-toplevel --symbolic-full-name HEAD",
			"rev-parse --verify -q HEAD",
			"rev-parse --git-dir",
			"config --get remote.origin.url",
			"status --porcelain -z --untracked-files=normal --no-renames",
		]);

		const unborn = s.repo("unborn");
		expect(await s.reader.checkout(unborn, null)).toMatchObject({
			kind: "checkout",
			branch: "main",
			head: null,
			base: null,
			paths: null,
			dirty: false,
		});
		expect(s.calls()).not.toContain("symbolic-ref -q --short refs/remotes/origin/HEAD");
	});

	it("is none outside a work tree, and unavailable when Git is missing or takes too long", async () => {
		const s = scratch();
		expect(await s.reader.checkout(s.root, null)).toStrictEqual({ kind: "none" });
		const missing = createGitReader({ env: s.env, command: join(s.root, "no-such-git") });
		expect(await missing.checkout(s.root, null)).toMatchObject({ kind: "unavailable" });

		const repo = s.repo("repo");
		s.commit(repo, { "a.txt": "1" }, "start");
		const slow = program(join(s.root, "git-slow"), "setTimeout(() => {}, 30_000);");
		const timed = createGitReader({ env: s.env, command: slow, timeoutMs: 200 });
		expect(await timed.checkout(repo, null)).toStrictEqual({
			kind: "unavailable",
			message: "git took longer than 200 ms",
		});
	});

	it("ignores GIT_DIR in its environment, reading the folder it is given", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		s.commit(repo, { "a.txt": "1" }, "start");
		const other = s.repo("other");
		s.commit(other, { "b.txt": "1" }, "other");
		s.git(other, "switch", "-q", "-c", "elsewhere");
		const reader = createGitReader({ env: { ...s.env, GIT_DIR: join(other, ".git") } });
		expect(await reader.checkout(repo, null)).toMatchObject({ branch: "main", root: repo });
	});
});

describe("a commit read", spawns, () => {
	it("gives a short ID's full ID, subject and paths, a merge's against its first parent, and none for others", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		const root = s.commit(
			repo,
			{ "a.txt": "1", "src/b.ts": "2" },
			"Start the project\n\nWith a body.",
		);
		expect(await s.reader.commit(repo, root.slice(0, 7))).toStrictEqual({
			kind: "commit",
			commit: root,
			subject: "Start the project",
			paths: ["a.txt", "src/b.ts"],
		});
		expect(s.calls()).toStrictEqual([
			`rev-parse --verify -q --end-of-options ${root.slice(0, 7)}^{commit}`,
			`cat-file commit ${root}`,
			`diff-tree -r --name-only -z --no-renames --ignore-submodules=none --no-commit-id --root ${root}`,
		]);

		s.git(repo, "switch", "-q", "-c", "feat");
		s.commit(repo, { "feat.txt": "f" }, "feat");
		s.git(repo, "switch", "-q", "main");
		s.commit(repo, { "main.txt": "m" }, "main");
		s.git(repo, "merge", "-q", "--no-ff", "feat", "-m", "Merge feat");
		const merge = s.git(repo, "rev-parse", "HEAD");
		expect(await s.reader.commit(repo, merge)).toMatchObject({
			subject: "Merge feat",
			paths: ["feat.txt"],
		});

		expect(await s.reader.commit(repo, "0000000")).toStrictEqual({ kind: "none" });
		expect(await s.reader.commit(s.root, root)).toStrictEqual({ kind: "none" });
		expect(await s.reader.commit(repo, "not-hex")).toStrictEqual({ kind: "none" });
	});
});

describe("every command a capture and a commit read run", spawns, () => {
	it("never runs log, fetch, or anything that reaches a remote", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		const sha = s.commit(repo, { "a.txt": "1" }, "start");
		fakeClone(s, repo);
		s.git(repo, "switch", "-q", "-c", "feat");
		s.commit(repo, { "b.txt": "2" }, "feat");
		await s.reader.checkout(repo, null);
		await s.reader.checkout(repo, "main");
		await s.reader.commit(repo, sha);
		const verbs = new Set(s.calls().map((line) => line.split(" ")[0]));
		expect([...verbs].sort()).toStrictEqual([
			"cat-file",
			"config",
			"diff-tree",
			"merge-base",
			"rev-parse",
			"status",
			"symbolic-ref",
		]);
	});
});

describe("where commits are (SHIP-331.3, ADR 0028 call C)", spawns, () => {
	it("asks cat-file once for every commit, then merge-base for each one found, against origin's HEAD or the base given", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		const first = s.commit(repo, { "a.txt": "1" }, "start");
		const second = s.commit(repo, { "b.txt": "2" }, "more");
		fakeClone(s, repo);
		s.git(repo, "switch", "-q", "-c", "feat");
		const feature = s.commit(repo, { "c.txt": "3" }, "feature");
		const unknown = "0123456789abcdef0123456789abcdef01234567";
		s.calls();
		const read = await s.reader.places(repo, [
			{ commit: first.slice(0, 12), base: null },
			{ commit: feature, base: null },
			{ commit: unknown, base: null },
			{ commit: feature, base: "feat" },
			{ commit: second, base: "nope" },
		]);
		expect(read).toStrictEqual({
			kind: "places",
			places: [
				{ status: "in_base", base: "origin/main" },
				{ status: "not_in_base", base: "origin/main" },
				{ status: "not_found" },
				{ status: "in_base", base: "feat" },
				{ status: "base_not_found", base: "nope" },
			],
		});
		// The first two are asked at once: whether the clone's history is cut is the second.
		const calls = s.calls();
		expect([...calls.slice(0, 2).sort(), ...calls.slice(2)]).toStrictEqual([
			"cat-file --batch-check=%(objectname) %(objecttype)",
			"rev-parse --git-common-dir",
			"symbolic-ref -q --short refs/remotes/origin/HEAD",
			`merge-base --is-ancestor ${first} origin/main`,
			`merge-base --is-ancestor ${feature} origin/main`,
			`merge-base --is-ancestor ${feature} feat`,
			`merge-base --is-ancestor ${second} nope`,
		]);
		// Nothing asked, nothing run.
		expect(await s.reader.places(repo, [])).toStrictEqual({ kind: "places", places: [] });
		expect(s.calls()).toStrictEqual([]);
	});

	it("compares with HEAD's branch without origin, and has no base on a detached HEAD", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		const first = s.commit(repo, { "a.txt": "1" }, "start");
		s.calls();
		expect(await s.reader.places(repo, [{ commit: first, base: null }])).toStrictEqual({
			kind: "places",
			places: [{ status: "in_base", base: "main" }],
		});
		// The first two are asked at once: whether the clone's history is cut is the second.
		const calls = s.calls();
		expect([...calls.slice(0, 2).sort(), ...calls.slice(2)]).toStrictEqual([
			"cat-file --batch-check=%(objectname) %(objecttype)",
			"rev-parse --git-common-dir",
			"symbolic-ref -q --short refs/remotes/origin/HEAD",
			"symbolic-ref -q --short HEAD",
			`merge-base --is-ancestor ${first} main`,
		]);
		s.git(repo, "switch", "-q", "--detach");
		expect(await s.reader.places(repo, [{ commit: first, base: null }])).toStrictEqual({
			kind: "places",
			places: [{ status: "no_base" }],
		});
	});

	it("is none outside a repository, and unavailable when Git is missing or takes too long", async () => {
		const s = scratch();
		const ask = [{ commit: "abcdef1", base: null }];
		expect(await s.reader.places(s.root, ask)).toStrictEqual({ kind: "none" });
		const missing = createGitReader({ env: s.env, command: join(s.root, "no-such-git") });
		expect(await missing.places(s.root, ask)).toMatchObject({ kind: "unavailable" });
		const repo = s.repo("repo");
		s.commit(repo, { "a.txt": "1" }, "start");
		const slow = program(join(s.root, "git-slow"), "setTimeout(() => {}, 30_000);");
		const timed = createGitReader({ env: s.env, command: slow, timeoutMs: 200 });
		expect(await timed.places(repo, ask)).toStrictEqual({
			kind: "unavailable",
			message: "git took longer than 200 ms",
		});
	});
});
