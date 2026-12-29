import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { spawns } from "../../../test/timeouts.ts";
import { gitEnv } from "../src/git.ts";
import { createGitReader, createHomeFolders } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// SHIP-507, ADR 0028: what Git tells ShipFR is the same whatever the person's Git settings are, says so when the clone
// was made with a depth or a filter and can't know, and never reaches a remote. Real Git, in a temporary HOME.

function scratch() {
	const root = tempFolder();
	const home = join(root, "home");
	mkdirSync(home);
	const env = childEnv({ PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" });
	const git = (cwd: string, ...args: string[]): string => {
		const who = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
		const quiet = ["-c", "commit.gpgsign=false", "-c", "protocol.file.allow=always"];
		const run = spawnSync("git", [...who, ...quiet, ...args], { cwd, env, encoding: "utf8" });
		if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
		return run.stdout.trim();
	};
	const repo = (name: string): string => {
		const path = join(root, name);
		mkdirSync(path);
		git(path, "init", "-q", "-b", "main");
		// What a host such as GitHub allows: a clone with a filter, and a commit asked for by its ID.
		git(path, "config", "uploadpack.allowFilter", "true");
		git(path, "config", "uploadpack.allowAnySHA1InWant", "true");
		return path;
	};
	const commit = (path: string, files: Record<string, string>, message: string): string => {
		for (const [name, text] of Object.entries(files)) {
			mkdirSync(join(path, name, ".."), { recursive: true });
			writeFileSync(join(path, name), text);
		}
		git(path, "add", "-A");
		git(path, "commit", "-q", "--allow-empty", "-m", message);
		return git(path, "rev-parse", "HEAD");
	};
	/** A setting of the person's own, for every repository. */
	const setting = (name: string, value: string): void => {
		git(root, "config", "--file", join(home, ".gitconfig"), name, value);
	};
	const started = join(root, "started");
	/** A clone whose remote notes each time its `upload-pack` is started. */
	const clone = (from: string, name: string, ...args: string[]): string => {
		const path = join(root, name);
		const pack = join(root, "upload-pack.sh").replaceAll("\\", "/");
		const note = started.replaceAll("\\", "/");
		writeFileSync(pack, `echo started >> '${note}'\nexec git upload-pack "$@"\n`);
		git(root, "clone", "-q", "-u", `sh '${pack}'`, ...args, pathToFileURL(from).href, path);
		git(path, "config", "remote.origin.uploadpack", `sh '${pack}'`);
		expect(existsSync(started)).toBe(true);
		rmSync(started);
		return path;
	};
	const fetches = (): number =>
		existsSync(started) ? readFileSync(started, "utf8").trim().split("\n").length : 0;
	return {
		root,
		home,
		env,
		git,
		repo,
		commit,
		setting,
		clone,
		fetches,
		reader: createGitReader({ env }),
	};
}

describe("the person's Git settings", spawns, () => {
	it("change no path of a branch or a commit, asked from a subfolder", async () => {
		const s = scratch();
		const sub = s.repo("sub");
		s.commit(sub, { "s.txt": "1" }, "sub");
		const repo = s.repo("repo");
		s.commit(
			repo,
			{ "packages/app/a.txt": "1\n2\n3\n4\n5\n", "docs/d.md": "1", "z.txt": "1" },
			"start",
		);
		s.git(repo, "submodule", "add", "-q", pathToFileURL(sub).href, "lib");
		s.commit(repo, {}, "lib");
		s.git(repo, "switch", "-q", "-c", "feat");
		s.git(repo, "mv", "docs/d.md", "docs/é.md");
		s.commit(join(repo, "lib"), { "s.txt": "2" }, "newer lib");
		const head = s.commit(repo, { "packages/app/a.txt": "2", "z.txt": "2" }, "Change it");
		const paths = ["docs/d.md", "docs/é.md", "lib", "packages/app/a.txt", "z.txt"];
		const folder = join(repo, "packages/app");
		const read = async () => {
			const checkout = await s.reader.checkout(folder, "main");
			const commit = await s.reader.commit(folder, head);
			return { checkout, commit };
		};
		const plain = await read();
		expect(plain.checkout).toMatchObject({
			branch: "feat",
			head,
			base: "main",
			paths,
			dirty: false,
		});
		expect(plain.commit).toStrictEqual({
			kind: "commit",
			commit: head,
			subject: "Change it",
			paths,
		});

		const order = join(s.root, "order");
		writeFileSync(order, "z.txt\n");
		for (const [name, value] of [
			["diff.relative", "true"],
			["diff.orderFile", order],
			["diff.renames", "copies"],
			["diff.ignoreSubmodules", "all"],
			["submodule.lib.ignore", "all"],
			["diff.noprefix", "true"],
			["diff.external", "no-such-program"],
			["diff.submodule", "log"],
			["core.quotePath", "true"],
			["core.pager", "no-such-program"],
			["color.ui", "always"],
			["color.diff", "always"],
			["log.showSignature", "true"],
			["log.diffMerges", "off"],
			["status.branch", "true"],
			["status.short", "true"],
			["status.relativePaths", "true"],
			["core.fsmonitor", "no-such-program"],
			["core.hooksPath", s.root],
			["alias.diff-tree", "!no-such-program"],
			["alias.merge-base", "!no-such-program"],
		] as const) {
			s.setting(name, value);
		}
		expect(await read()).toStrictEqual(plain);
		// An order file that isn't there makes `git diff` fail.
		s.setting("diff.orderFile", join(s.root, "gone"));
		expect(await read()).toStrictEqual(plain);
	});

	it("neither replace refs nor grafts change a subject, a path or what is merged", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		const first = s.commit(repo, { "a.txt": "1" }, "first");
		const second = s.commit(repo, { "b.txt": "2" }, "second");
		const third = s.commit(repo, { "c.txt": "3" }, "third");
		s.git(repo, "replace", third, first);
		// A graft that takes the second commit's parent away.
		writeFileSync(join(repo, ".git", "info", "grafts"), `${second}\n`);
		expect(await s.reader.commit(repo, third)).toStrictEqual({
			kind: "commit",
			commit: third,
			subject: "third",
			paths: ["c.txt"],
		});
		expect(await s.reader.commit(repo, second)).toMatchObject({ paths: ["b.txt"] });
		expect(await s.reader.places(repo, [{ commit: first, base: "main" }])).toStrictEqual({
			kind: "places",
			places: [{ status: "in_base", base: "main" }],
		});
		// The hint Git gives about grafts never stands for why it failed.
		s.git(repo, "switch", "-q", "--orphan", "other");
		s.commit(repo, { "d.txt": "4" }, "other");
		const read = await s.reader.checkout(repo, "main");
		expect(read).toMatchObject({ diffFailed: "no merge base with main", paths: null });
	});

	it("a short ID that also fits a file names the commit, whatever core.disambiguate says", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		const id = s.commit(repo, { "a.txt": "1" }, "first");
		let text = "";
		for (let i = 0; ; i += 1) {
			text = `file ${i}`;
			const blob = createHash("sha1").update(`blob ${text.length}\0${text}`).digest("hex");
			if (blob.startsWith(id.slice(0, 4))) break;
		}
		writeFileSync(join(repo, "same.txt"), text);
		s.git(repo, "add", "-A");
		s.setting("core.disambiguate", "blob");
		expect(await s.reader.places(repo, [{ commit: id.slice(0, 4), base: null }])).toStrictEqual({
			kind: "places",
			places: [{ status: "in_base", base: "main" }],
		});
	});

	it("no GIT_ variable of the caller reaches Git, in any case", () => {
		const env = gitEnv({ PATH: "/bin", GIT_DIR: "/x", git_dir: "/x", Git_Allow_Protocol: "file" });
		expect(env).toStrictEqual({
			PATH: "/bin",
			LC_ALL: "C",
			GIT_NO_LAZY_FETCH: "1",
			GIT_ALLOW_PROTOCOL: "none",
			GIT_NO_REPLACE_OBJECTS: "1",
			GIT_GRAFT_FILE: "/dev/null",
		});
	});
});

describe("a clone made with a depth", spawns, () => {
	/** `main` with four commits; the last changes one file. */
	const four = (s: ReturnType<typeof scratch>) => {
		const repo = s.repo("repo");
		const ids = [
			s.commit(repo, { "a.txt": "1", "b.txt": "1" }, "one"),
			s.commit(repo, { "c.txt": "1" }, "two"),
			s.commit(repo, { "d.txt": "1" }, "three"),
			s.commit(repo, { "a.txt": "2" }, "four"),
		] as const;
		return { repo, ids };
	};

	it("tells a commit's paths when its parent is there, else its ID and subject and that the history is cut", async () => {
		const s = scratch();
		const { repo, ids } = four(s);
		const clone = s.clone(repo, "clone", "--depth", "2");
		expect(await s.reader.commit(clone, ids[3])).toStrictEqual({
			kind: "commit",
			commit: ids[3],
			subject: "four",
			paths: ["a.txt"],
		});
		expect(await s.reader.commit(clone, ids[2])).toMatchObject({
			kind: "commit",
			commit: ids[2],
			subject: "three",
			paths: null,
			gap: { kind: "shallow" },
		});
		expect(await s.reader.commit(clone, ids[0])).toMatchObject({
			kind: "none",
			gap: { kind: "shallow" },
		});
		// The first commit of all has no parent to miss.
		const whole = s.clone(repo, "whole", "--depth", "9");
		expect(await s.reader.commit(whole, ids[0])).toMatchObject({ paths: ["a.txt", "b.txt"] });
		expect(s.fetches()).toBe(0);
	});

	it("says a commit isn't merged only when the cut history can't hold it", async () => {
		const s = scratch();
		const { repo, ids } = four(s);
		const clone = s.clone(repo, "clone", "--depth", "1");
		// Older commits, fetched on their own: they are in main, and this clone can't see it.
		s.git(clone, "fetch", "-q", "--depth", "1", "origin", ids[1]);
		s.git(clone, "switch", "-q", "-c", "feat");
		const mine = s.commit(clone, { "e.txt": "1" }, "mine");
		const ask = (commit: string) => ({ commit, base: null });
		expect(await s.reader.places(clone, [ids[3], ids[1], mine].map(ask))).toStrictEqual({
			kind: "places",
			places: [
				{ status: "in_base", base: "origin/main" },
				{ status: "unknown", base: "origin/main" },
				// Made on top of where the history is cut, so nothing older can hold it.
				{ status: "not_in_base", base: "origin/main" },
			],
		});
	});

	it("never takes a list of cuts it can't read for a whole history", async () => {
		const s = scratch();
		const { repo, ids } = four(s);
		s.git(repo, "switch", "-q", "-c", "feat");
		const mine = s.commit(repo, { "e.txt": "1" }, "mine");
		// A folder in the file's place, which Git reads over and nobody can read.
		mkdirSync(join(repo, ".git", "shallow"));
		const read = await s.reader.places(repo, [{ commit: mine, base: "main" }]);
		expect(read).toMatchObject({ kind: "unavailable" });
		expect(read.kind === "unavailable" && read.message).toContain("shallow can't be read");
		expect(await s.reader.places(repo, [{ commit: ids[0], base: "main" }])).toMatchObject({
			places: [{ status: "in_base" }],
		});
	});

	it("tells a branch's paths when the merge base is sure, else the branch and its head alone", async () => {
		const s = scratch();
		const { repo } = four(s);
		const clone = s.clone(repo, "clone", "--depth", "1");
		s.git(clone, "switch", "-q", "-c", "feat");
		const head = s.commit(clone, { "e.txt": "1" }, "mine");
		expect(await s.reader.checkout(clone, null)).toMatchObject({
			branch: "feat",
			head,
			base: "origin/main",
			paths: ["e.txt"],
		});
		// main went on, and its new tip was fetched alone: what the two share isn't here.
		s.commit(repo, { "f.txt": "1" }, "five");
		s.commit(repo, { "g.txt": "1" }, "six");
		s.git(clone, "fetch", "-q", "--depth", "1", "origin", "+main:refs/remotes/origin/main");
		const cut = await s.reader.checkout(clone, null);
		expect(cut).toMatchObject({ branch: "feat", head, base: null, paths: null, gap: "shallow" });
	});

	it("trusts no merge base that a nearer one could hide behind", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		s.commit(repo, { "a.txt": "1" }, "one");
		s.git(repo, "switch", "-q", "-c", "feat");
		s.commit(repo, { "b.txt": "1" }, "b");
		const merged = s.commit(repo, { "c.txt": "1" }, "c");
		s.commit(repo, { "d.txt": "1" }, "d");
		s.git(repo, "switch", "-q", "main");
		s.commit(repo, { "m.txt": "1" }, "m");
		s.git(repo, "merge", "-q", "--no-ff", merged, "-m", "Merge feat so far");
		s.git(repo, "switch", "-q", "feat");
		expect(await s.reader.checkout(repo, "main")).toMatchObject({ paths: ["d.txt"] });
		// Cut the merge from feat's side: the nearest commit both still show is the first, not the one merged.
		const second = s.git(repo, "rev-parse", "main^2");
		s.git(repo, "switch", "-q", "main");
		const tree = s.git(repo, "rev-parse", "main^{tree}");
		const side = s.git(repo, "commit-tree", tree, "-p", second, "-m", "side");
		const tip = s.git(repo, "commit-tree", tree, "-p", "main^1", "-p", side, "-m", "tip");
		s.git(repo, "update-ref", "refs/heads/trunk", tip);
		s.git(repo, "switch", "-q", "feat");
		writeFileSync(join(repo, ".git", "shallow"), `${side}\n`);
		expect(s.git(repo, "merge-base", "trunk", "feat")).toBe(s.git(repo, "rev-parse", "feat~3"));
		expect(await s.reader.checkout(repo, "trunk")).toMatchObject({ paths: null, gap: "shallow" });
	});
});

describe("a clone made with a filter", spawns, () => {
	it("fetches nothing for a commit it lacks, and says how the clone was made", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		s.commit(repo, { "a.txt": "1" }, "one");
		const clone = s.clone(repo, "clone", "--filter=blob:none");
		// Made after the clone, so the remote could give it.
		const later = s.commit(repo, { "b.txt": "1" }, "two");
		// Allowed by the person for every protocol, and refused all the same.
		s.setting("protocol.allow", "always");
		s.setting("protocol.file.allow", "always");
		expect(await s.reader.commit(clone, later)).toMatchObject({
			kind: "none",
			gap: { kind: "partial" },
		});
		expect(await s.reader.places(clone, [{ commit: later, base: null }])).toStrictEqual({
			kind: "places",
			places: [{ status: "not_found" }],
		});
		expect(await s.reader.checkout(clone, later)).toStrictEqual({
			kind: "no_such_base",
			base: later,
		});
		expect(await s.reader.inspect(clone)).toMatchObject({ branch: "refs/heads/main" });
		expect(s.fetches()).toBe(0);
	});

	it("starts no program for a remote reached through ssh or a helper", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		s.commit(repo, { "a.txt": "1" }, "one");
		const clone = s.clone(repo, "clone", "--filter=blob:none");
		const script = join(s.root, "note.sh").replaceAll("\\", "/");
		writeFileSync(
			script,
			`echo started >> '${join(s.root, "started").replaceAll("\\", "/")}'\nexit 1\n`,
		);
		const note = `sh ${script}`;
		s.setting("core.sshCommand", note);
		s.setting("protocol.allow", "always");
		const lacks = "0123456789abcdef0123456789abcdef01234567";
		for (const url of ["ssh://git@example.invalid/acme/atlas.git", `ext::${note}`]) {
			s.git(clone, "config", "remote.origin.url", url);
			// Git itself would start it.
			spawnSync("git", ["cat-file", "-e", lacks], { cwd: clone, env: s.env });
			expect(s.fetches(), url).toBeGreaterThan(0);
			rmSync(join(s.root, "started"));
			expect(await s.reader.commit(clone, lacks)).toMatchObject({ gap: { kind: "partial" } });
			await s.reader.places(clone, [{ commit: lacks, base: null }]);
			expect(s.fetches(), url).toBe(0);
		}
	});

	it("tells what it has of a commit whose folders it lacks, and of a branch", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		s.commit(repo, { "a.txt": "1" }, "one");
		s.git(repo, "switch", "-q", "-c", "feat");
		const head = s.commit(repo, { "b.txt": "1" }, "two");
		const clone = s.clone(repo, "clone", "--filter=tree:0", "--no-checkout");
		expect(await s.reader.commit(clone, head)).toMatchObject({
			commit: head,
			subject: "two",
			paths: null,
			gap: { kind: "partial" },
		});
		expect(await s.reader.checkout(clone, "origin/main")).toMatchObject({ kind: "unavailable" });
		// With HEAD's own folders here, only those of the base are missing.
		s.git(clone, "reset", "-q", "--mixed");
		rmSync(join(s.root, "started"), { force: true });
		expect(await s.reader.checkout(clone, "origin/main")).toMatchObject({
			branch: "feat",
			head,
			paths: null,
			gap: "partial",
		});
		expect(s.fetches()).toBe(0);
	});

	it("reads the home's Git state without comparing files it lacks", async () => {
		const s = scratch();
		const repo = s.repo("repo");
		const lines = Array.from({ length: 200 }, (_, i) => `line ${i}`);
		s.commit(repo, { "long.txt": lines.join("\n") }, "one");
		const clone = s.clone(repo, "clone", "--filter=blob:none", "--no-checkout");
		// Moved with a change, so telling that it moved needs the old file, which isn't here.
		s.git(clone, "read-tree", "HEAD");
		writeFileSync(join(clone, "moved.txt"), lines.slice(1).join("\n"));
		s.git(clone, "add", "moved.txt");
		s.git(clone, "rm", "-q", "--cached", "long.txt");
		// An older Git may have fetched for these commands themselves.
		rmSync(join(s.root, "started"), { force: true });
		const home = createHomeFolders({ env: s.env, home: s.home });
		expect(await home.status(clone)).toStrictEqual({
			state: "repository",
			branch: "refs/heads/main",
			uncommitted: 2,
		});
		expect(await s.reader.checkout(clone, null)).toMatchObject({ dirty: true });
		expect(s.fetches()).toBe(0);
	});
});
