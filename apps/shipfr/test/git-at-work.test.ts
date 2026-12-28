import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import process from "node:process";
import type { Envelope } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine, NO_GIT_MAINTENANCE } from "./harness.ts";
import { bin, shipfr, until } from "./service-harness.ts";

// SHIP-714, ADR 0008: Git changes a checkout's files first and HEAD last. While it is still at work in the registered
// checkout, a write waits for it or is refused as retryable, and never lands in the other commit's files. A real Git
// runs in temporary repositories; a smudge filter that waits for a sign plays a file that is slow to check out (Git
// LFS), and an editor that waits for one plays an open commit message.

type M = ReturnType<typeof machine>;

interface Finished {
	readonly code: number | null;
	readonly output: string;
}

const running = new Set<ChildProcess>();

afterEach(async () => {
	for (const child of running) {
		child.kill("SIGKILL");
		await new Promise((resolve) => child.once("close", resolve));
	}
});

const slashes = (path: string): string => path.replaceAll("\\", "/");

function gitArgs(args: readonly string[]): string[] {
	const settings = ["user.name=t", "user.email=t@example.invalid", "commit.gpgsign=false"];
	return [...settings.flatMap((set) => ["-c", set]), ...NO_GIT_MAINTENANCE, ...args];
}

function gitEnv(m: M, more: Readonly<Record<string, string>> = {}): Record<string, string> {
	return childEnv({ PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1", ...more });
}

function git(m: M, cwd: string, ...args: string[]): string {
	const run = spawnSync("git", gitArgs(args), { cwd, env: gitEnv(m), encoding: "utf8" });
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
	return run.stdout.trim();
}

function start(
	program: string,
	args: readonly string[],
	cwd: string,
	env: Record<string, string>,
): Promise<Finished> {
	const child = spawn(program, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
	running.add(child);
	let output = "";
	child.stdout.on("data", (data) => {
		output += data;
	});
	child.stderr.on("data", (data) => {
		output += data;
	});
	return new Promise((resolve, reject) => {
		child.once("error", reject);
		child.once("close", (code) => {
			running.delete(child);
			resolve({ code, output });
		});
	});
}

/**
 * Atlas in a clone on `main`, registered there, with ATL-42 claimed and an attempt on it. What is under `.assets/`
 * (before `.shipfr/` in Git's order) or `media/` (after it) goes through a filter that waits while `hold` is on.
 */
function atlas() {
	const m = machine();
	const repo = m.project("atlas");
	const signs = join(m.home, "signs");
	mkdirSync(signs);
	const sign = (name: string): string => join(signs, name);
	const waiting = (name: string, last: string): string => {
		const path = sign(`${name}.sh`);
		// At most 45 s, so a test that failed leaves nothing waiting.
		const wait = `n=0; while [ -e "${slashes(sign("hold"))}" ] && [ $n -lt 900 ]; do sleep 0.05; n=$((n+1)); done`;
		writeFileSync(path, `#!/bin/sh\n: > "${slashes(sign("started"))}"\n${wait}\n${last}\n`);
		return `sh "${slashes(path)}"`;
	};
	const filter = waiting("filter", "cat");
	const editor = waiting("editor", 'echo message > "$1"');
	git(m, repo, "init", "-q", "-b", "main");
	git(m, repo, "config", "core.autocrlf", "false");
	writeFileSync(join(repo, ".gitattributes"), ".assets/* filter=slow\nmedia/* filter=slow\n");
	for (const folder of [".assets", "media"]) {
		mkdirSync(join(repo, folder));
		writeFileSync(join(repo, folder, "film.bin"), "one\n");
	}
	expect(shipfr(["project", "add"], repo, m).code).toBe(0);
	git(m, repo, "add", "-A");
	git(m, repo, "commit", "-q", "-m", "atlas");
	const hub = join(m.home, "hub.git");
	git(m, m.home, "clone", "-q", "--bare", repo, hub);
	git(m, repo, "remote", "add", "origin", hub);
	git(m, repo, "fetch", "-q");
	git(m, repo, "branch", "-q", "-u", "origin/main");
	for (const side of ["smudge", "clean"]) git(m, repo, "config", `filter.slow.${side}`, "cat");
	return {
		m,
		repo,
		editor,
		lock: join(repo, ".git", "index.lock"),
		file: (...path: string[]): string => readFileSync(join(repo, ...path), "utf8"),
		/** Commits a change in a second clone and pushes it. */
		push(change: (clone: string) => void): void {
			const clone = join(m.home, "ben");
			git(m, m.home, "clone", "-q", hub, clone);
			change(clone);
			git(m, clone, "commit", "-q", "-a", "-m", "by Ben");
			git(m, clone, "push", "-q");
		},
		/** Runs Git until its filter (`side`) or its editor waits; `done` lets it go on and gives its end. */
		async during(side: "smudge" | "clean" | "editor", cwd: string, ...args: string[]) {
			if (side !== "editor") git(m, repo, "config", `filter.slow.${side}`, filter);
			rmSync(sign("started"), { force: true });
			writeFileSync(sign("hold"), "");
			const ended = start("git", gitArgs(args), cwd, gitEnv(m, { GIT_EDITOR: editor }));
			await until(() => existsSync(sign("started")), 30_000);
			return {
				done(): Promise<Finished> {
					rmSync(sign("hold"));
					return ended;
				},
			};
		},
	};
}

function json(m: M, cwd: string, ...args: string[]): Envelope<{ issue: { id: string } }> {
	return JSON.parse(shipfr([...args, "--json"], cwd, m).stdout);
}

/** `shipfr` started beside the test, which goes on meanwhile. */
function beside(m: M, cwd: string, ...args: string[]): Promise<Finished> {
	const env = { PATH: process.env.PATH, HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1" };
	return start(process.execPath, [bin, ...args, "--json"], cwd, childEnv(env));
}

const PROGRESS = ["execution", "progress", "ATL-42", "--actor", "a", "--summary"];
const names = (repo: string, folder: string): string[] =>
	existsSync(join(repo, ".shipfr", folder)) ? readdirSync(join(repo, ".shipfr", folder)) : [];

/** Git ended well: what it says on the way, such as `Updating files`, is no error. */
const CLEAN = { code: 0, output: expect.not.stringMatching(/error|fatal|conflict/i) };

const BUSY = {
	ok: false,
	error: { code: "store.git_busy", category: "store_unavailable", retryable: true },
};

describe("a write while Git is still checking files out in the registered checkout", () => {
	it("is refused during `git pull --rebase`, and lands once the pull is done", async () => {
		const t = atlas();
		t.push((clone) => writeFileSync(join(clone, "media", "film.bin"), "two\n"));
		expect(json(t.m, t.repo, "issue", "claim", "ATL-42", "--actor", "a", "--start").ok).toBe(true);
		expect(json(t.m, t.repo, ...PROGRESS, "First half").ok).toBe(true);
		git(t.m, t.repo, "add", "-A");
		git(t.m, t.repo, "commit", "-q", "-m", "work on ATL-42");

		const pull = await t.during("smudge", t.repo, "pull", "-q", "--rebase");
		// Git is still on main, over the pulled commit's files: the attempt isn't among them.
		expect(git(t.m, t.repo, "symbolic-ref", "HEAD")).toBe("refs/heads/main");
		expect(names(t.repo, "executions")).toStrictEqual([]);
		const refused = json(t.m, t.repo, ...PROGRESS, "Second half");
		expect(refused).toMatchObject(BUSY);
		expect(refused.ok ? "" : refused.error.message).toContain(t.lock);
		expect(names(t.repo, "executions")).toStrictEqual([]);
		// The claim is only in the runtime store: it can be kept meanwhile.
		expect(json(t.m, t.repo, "issue", "renew", "ATL-42", "--actor", "a").ok).toBe(true);
		expect(await pull.done()).toMatchObject(CLEAN);

		expect(json(t.m, t.repo, ...PROGRESS, "Second half").ok).toBe(true);
		const [attempt = ""] = names(t.repo, "executions");
		const text = t.file(".shipfr", "executions", attempt);
		expect(text).toContain("First half");
		expect(text).toContain("Second half");
	});

	it("is refused during `git switch`, whatever it writes, and nothing lands on the other branch", async () => {
		const t = atlas();
		git(t.m, t.repo, "switch", "-q", "-c", "other");
		writeFileSync(join(t.repo, "media", "film.bin"), "two\n");
		git(t.m, t.repo, "commit", "-q", "-a", "-m", "a film");
		git(t.m, t.repo, "switch", "-q", "main");
		expect(json(t.m, t.repo, "issue", "claim", "ATL-42", "--actor", "a", "--start").ok).toBe(true);
		git(t.m, t.repo, "add", "-A");
		git(t.m, t.repo, "commit", "-q", "-m", "work on ATL-42");

		const change = await t.during("smudge", t.repo, "switch", "-q", "other");
		for (const args of [
			[...PROGRESS, "Half"],
			["issue", "edit", "ATL-42", "--priority", "high"],
			["issue", "edit", "ATL-42", "--priority", "high", "--dry-run"],
			["issue", "create", "--title", "Three"],
			["issue", "claim", "ATL-43", "--actor", "b"],
		]) {
			expect(json(t.m, t.repo, ...args), args.join(" ")).toMatchObject(BUSY);
		}
		expect(await change.done()).toMatchObject(CLEAN);
		expect(git(t.m, t.repo, "status", "--short", "-uall")).toBe("");
		expect(json(t.m, t.repo, "issue", "create", "--title", "Three")).toMatchObject({
			error: { code: "conflict.branch_switched" },
		});
		git(t.m, t.repo, "switch", "-q", "main");
		expect(json(t.m, t.repo, ...PROGRESS, "Half").ok).toBe(true);
	});

	it("is never lost in a plain `git pull` that hasn't come to its file yet", async () => {
		const t = atlas();
		const issue = join(".shipfr", "issues", "ATL-42-add-email-sign-in.md");
		t.push((clone) => {
			writeFileSync(join(clone, ".assets", "film.bin"), "two\n");
			const text = readFileSync(join(clone, issue), "utf8");
			writeFileSync(join(clone, issue), text.replace(/^title: .*$/m, 'title: "By Ben"'));
		});
		const pull = await t.during("smudge", t.repo, "pull", "-q");
		const edit = ["issue", "edit", "ATL-42", "--priority", "urgent"];
		expect(json(t.m, t.repo, ...edit)).toMatchObject(BUSY);
		expect(await pull.done()).toMatchObject(CLEAN);
		expect(json(t.m, t.repo, ...edit).ok).toBe(true);
		expect(t.file(issue)).toMatch(/^title: "By Ben"$/m);
		expect(t.file(issue)).toMatch(/^priority: urgent$/m);
	});

	it("waits for a Git that is soon done, and then writes", async () => {
		const t = atlas();
		const issue = join(".shipfr", "issues", "ATL-42-add-email-sign-in.md");
		t.push((clone) => writeFileSync(join(clone, ".assets", "film.bin"), "two\n"));
		const pull = await t.during("smudge", t.repo, "pull", "-q");
		const edit = beside(t.m, t.repo, "issue", "edit", "ATL-42", "--priority", "urgent");
		await new Promise((resolve) => setTimeout(resolve, 1000));
		expect(t.file(issue)).not.toMatch(/^priority: urgent$/m);
		expect((await pull.done()).code).toBe(0);
		expect(JSON.parse((await edit).output)).toMatchObject({ ok: true });
		expect(t.file(issue)).toMatch(/^priority: urgent$/m);
	});

	it("is refused in a linked worktree by that worktree's own lock, and not by another's", async () => {
		const t = atlas();
		const linked = join(t.m.home, "dev", "linked");
		git(t.m, t.repo, "worktree", "add", "-q", linked, "-b", "queue");
		git(t.m, t.repo, "branch", "-q", "other");
		expect(shipfr(["project", "relocate"], linked, t.m).code).toBe(0);
		const edit = (priority: string) =>
			json(t.m, linked, "issue", "edit", "ATL-42", "--priority", priority);
		writeFileSync(t.lock, "");
		expect(edit("high").ok).toBe(true);
		rmSync(t.lock);
		const own = join(t.repo, ".git", "worktrees", "linked", "index.lock");
		writeFileSync(own, "");
		const refused = edit("low");
		expect(refused).toMatchObject(BUSY);
		expect(refused.ok ? "" : refused.error.message).toContain(own);
	});
});

describe("a write beside a Git that changes no file", () => {
	it("isn't held up by an open commit message", async () => {
		const t = atlas();
		writeFileSync(join(t.repo, "media", "film.bin"), "two\n");
		for (const args of [
			["commit", "-a"],
			["commit", "--amend", "media/film.bin"],
			["commit", "--amend"],
		]) {
			const commit = await t.during("editor", t.repo, ...args);
			const edit = json(t.m, t.repo, "issue", "create", "--title", args.join(" "));
			expect(edit, args.join(" ")).toMatchObject({ ok: true });
			expect((await commit.done()).code).toBe(0);
		}
	});

	it("waits for a `git add` that takes a moment", async () => {
		const t = atlas();
		writeFileSync(join(t.repo, "media", "film.bin"), "two\n");
		const add = await t.during("clean", t.repo, "add", "media/film.bin");
		const edit = beside(t.m, t.repo, "issue", "edit", "ATL-42", "--priority", "urgent");
		await new Promise((resolve) => setTimeout(resolve, 500));
		expect((await add.done()).code).toBe(0);
		expect(JSON.parse((await edit).output)).toMatchObject({ ok: true });
	});
});

describe("a lock that a stopped Git left behind", () => {
	it("refuses writes at once, naming the file and what to do, and is never deleted by ShipFR", () => {
		const t = atlas();
		writeFileSync(t.lock, "");
		const then = new Date(Date.now() - 3 * 60_000);
		utimesSync(t.lock, then, then);
		const refused = shipfr(["issue", "edit", "ATL-42", "--priority", "high"], t.repo, t.m);
		expect(refused.code).toBe(6);
		expect(refused.stderr).toContain(`${t.lock} has been there for 3 minutes`);
		expect(refused.stderr).toContain(`delete ${t.lock}`);
		expect(existsSync(t.lock)).toBe(true);
		rmSync(t.lock);
		expect(json(t.m, t.repo, "issue", "edit", "ATL-42", "--priority", "high").ok).toBe(true);
	});
});

describe("a command that writes a project's files without its lock, while Git is at work there", () => {
	it("doesn't fork a copy, and does once Git is done", () => {
		const t = atlas();
		const copy = join(t.m.home, "copy");
		cpSync(t.repo, copy, { recursive: true });
		const lock = join(copy, ".git", "index.lock");
		const before = readFileSync(join(copy, ".shipfr", "project.md"), "utf8");
		const fork = () => json(t.m, copy, "project", "add", "--fork", "--name", "Atlas copy");
		writeFileSync(lock, "");
		expect(fork()).toMatchObject(BUSY);
		expect(readFileSync(join(copy, ".shipfr", "project.md"), "utf8")).toBe(before);
		rmSync(lock);
		expect(fork().ok).toBe(true);
		expect(readFileSync(join(copy, ".shipfr", "project.md"), "utf8")).not.toBe(before);
	});

	it("doesn't restore a backup into the checkout, and does once Git is done", () => {
		const t = atlas();
		const zip = join(t.m.home, "atlas.zip");
		expect(json(t.m, t.repo, "backup", "create", "--output", zip).ok).toBe(true);
		const other = machine();
		const repo = join(other.home, "work");
		mkdirSync(repo);
		git(other, repo, "init", "-q", "-b", "main");
		const lock = join(repo, ".git", "index.lock");
		const into = join(repo, "restored");
		const restore = () => json(other, repo, "backup", "restore", zip, "--into", into);
		writeFileSync(lock, "");
		expect(restore()).toMatchObject(BUSY);
		expect(readdirSync(repo)).toStrictEqual([".git"]);
		rmSync(lock);
		expect(restore().ok).toBe(true);
		expect(existsSync(join(into, ".shipfr", "project.md"))).toBe(true);
	});
});
