import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { program } from "../../../test/program.ts";
import { skipped } from "../../../test/skips.ts";
import { spawns } from "../../../test/timeouts.ts";
import { machine } from "./harness.ts";

// SHIP-492: with a Git that doesn't know every option, `project add` registers the project and every other project
// keeps working; and a registry an earlier ShipFR damaged that way is read, and put right by the next write.

type M = ReturnType<typeof machine>;

/** A folder whose `git` prints `--path-format` back, as Git before 2.31 does, and hands the rest to the real one. */
function olderGit(m: M): string {
	const folder = join(m.root, "older-git");
	mkdirSync(folder);
	program(
		join(folder, "git"),
		[
			"const args = process.argv.slice(2);",
			'const unknown = args.filter((arg) => arg.startsWith("--path-format"));',
			"for (const arg of unknown) console.log(arg);",
			`const env = { ...process.env, PATH: ${JSON.stringify(process.env.PATH)} };`,
			"const known = args.filter((arg) => !unknown.includes(arg));",
			'const { spawnSync } = process.getBuiltinModule("node:child_process");',
			'process.exitCode = spawnSync("git", known, { stdio: "inherit", env }).status ?? 1;',
		].join("\n"),
	);
	return folder;
}

/** What the registry records of Git for the project at `path`. */
function gitOf(m: M, path: string): unknown {
	const { projects } = JSON.parse(readFileSync(join(m.data, "config.json"), "utf8"));
	return projects.find((project: { path: string }) => project.path === path)?.git;
}

function repository(m: M, name: string): string {
	const path = join(m.root, name);
	mkdirSync(path);
	const run = spawnSync("git", ["init", "-q", "-b", "main"], {
		cwd: path,
		encoding: "utf8",
		env: childEnv({ PATH: process.env.PATH, HOME: m.home }),
	});
	expect(run.stderr).toBe("");
	return path;
}

describe("a Git that prints an option it doesn't know back", spawns, () => {
	it("registers a project, and every other project keeps working", async () => {
		const m = machine();
		const path = [olderGit(m), process.env.PATH].join(delimiter);
		const run = (args: readonly string[], cwd: string) => m.runWith({ PATH: path }, args, cwd);
		const good = join(m.root, "good");
		mkdirSync(good);
		expect((await run(["project", "add", "--init", "--key", "GUD"], good)).code).toBe(0);
		const old = repository(m, "old");
		const added = await run(["project", "add", "--init", "--key", "OLD"], old);
		expect(added.code, added.stderr).toBe(0);
		expect(gitOf(m, old)).toStrictEqual({
			common_dir: join(old, ".git"),
			branch: "refs/heads/main",
		});
		for (const cwd of [good, old]) {
			const listed = await run(["issue", "list"], cwd);
			expect(listed.code, listed.stderr).toBe(0);
		}
	});

	it("reads a registry damaged before, and the project's next write puts it right", async () => {
		const m = machine();
		const env = { PATH: process.env.PATH ?? "" };
		const run = (args: readonly string[], cwd: string) => m.runWith(env, args, cwd);
		const good = join(m.root, "good");
		mkdirSync(good);
		expect((await run(["project", "add", "--init", "--key", "GUD"], good)).code).toBe(0);
		const old = repository(m, "old");
		expect((await run(["project", "add", "--init", "--key", "OLD"], old)).code).toBe(0);
		const file = join(m.data, "config.json");
		const registry = JSON.parse(readFileSync(file, "utf8"));
		for (const project of registry.projects) {
			if (project.path === old) {
				project.git = { common_dir: "--path-format=absolute", branch: old };
			}
		}
		writeFileSync(file, `${JSON.stringify(registry, null, 2)}\n`);

		for (const cwd of [good, old]) {
			const listed = await run(["issue", "list"], cwd);
			expect(listed.code, listed.stderr).toBe(0);
		}
		const created = await run(["issue", "create", "--title", "One"], old);
		expect(created.code, created.stderr).toBe(0);
		expect(gitOf(m, old)).toStrictEqual({
			common_dir: join(old, ".git"),
			branch: "refs/heads/main",
		});
	});
});

const NO_LINE_BREAK =
	process.platform === "win32" ? "Windows has no line break in a file name" : undefined;

describe("a repository whose answer isn't three lines", spawns, () => {
	const works = async (m: M, repo: string): Promise<void> => {
		const run = (args: readonly string[]) =>
			m.runWith({ PATH: process.env.PATH ?? "" }, args, repo);
		for (const args of [
			["project", "add", "--init", "--key", "ATL", "--name", "Atlas"],
			["issue", "create", "--title", "One"],
			["issue", "list"],
		]) {
			const ran = await run(args);
			expect(ran.code, ran.stderr).toBe(0);
		}
		expect(gitOf(m, repo)).toStrictEqual({
			common_dir: join(repo, ".git"),
			branch: "refs/heads/main",
		});
	};

	it.skipIf(NO_LINE_BREAK !== undefined)(
		skipped("registers in a folder with a line break in its path", NO_LINE_BREAK),
		async () => {
			const m = machine();
			await works(m, repository(m, "two\nlines"));
		},
	);

	it("registers beside a tag named HEAD", async () => {
		const m = machine();
		const repo = repository(m, "tagged");
		const env = childEnv({ PATH: process.env.PATH, HOME: m.home });
		const who = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
		for (const args of [
			["commit", "-q", "--allow-empty", "-m", "a"],
			["update-ref", "refs/tags/HEAD", "HEAD"],
		]) {
			const ran = spawnSync("git", [...who, ...args], { cwd: repo, encoding: "utf8", env });
			expect(ran.status, ran.stderr).toBe(0);
		}
		await works(m, repo);
	});
});
