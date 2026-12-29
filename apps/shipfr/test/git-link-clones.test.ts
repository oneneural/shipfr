import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Envelope, GitLinkAdd, GitLinkList, HomeInfo } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { spawns } from "../../../test/timeouts.ts";
import { machine, NO_GIT_MAINTENANCE } from "./harness.ts";
import { ranAs, shipfr } from "./service-harness.ts";

// SHIP-507, ADR 0028, through the built CLI: a link records the files a commit or a branch really changed, says what a
// clone made with a depth or a filter can't know, and no command that reads Git starts the remote's upload-pack.

function setUp() {
	const m = machine();
	const project = m.project("atlas");
	const git = (cwd: string, ...args: string[]): string => {
		const who = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
		const quiet = ["-c", "commit.gpgsign=false", "-c", "protocol.file.allow=always"];
		const run = spawnSync("git", [...who, ...quiet, ...NO_GIT_MAINTENANCE, ...args], {
			cwd,
			env: childEnv({ PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" }),
			encoding: "utf8",
		});
		if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
		return run.stdout.trim();
	};
	const commit = (cwd: string, files: readonly string[], message: string): string => {
		for (const file of files) {
			mkdirSync(join(cwd, file, ".."), { recursive: true });
			writeFileSync(join(cwd, file), message);
		}
		git(cwd, "add", "-A");
		git(cwd, "commit", "-q", "-m", message);
		return git(cwd, "rev-parse", "HEAD");
	};
	const code = join(m.root, "code");
	mkdirSync(code);
	git(code, "init", "-q", "-b", "main");
	git(code, "config", "uploadpack.allowFilter", "true");
	git(code, "config", "uploadpack.allowAnySHA1InWant", "true");
	const started = join(m.root, "started");
	const clone = (name: string, ...args: string[]): string => {
		const path = join(m.root, name);
		const pack = join(m.root, "upload-pack.sh").replaceAll("\\", "/");
		writeFileSync(
			pack,
			`echo started >> '${started.replaceAll("\\", "/")}'\nexec git upload-pack "$@"\n`,
		);
		git(m.root, "clone", "-q", "-u", `sh '${pack}'`, ...args, pathToFileURL(code).href, path);
		git(path, "config", "remote.origin.uploadpack", `sh '${pack}'`);
		// The remote notes each start: this one was the clone's.
		expect(existsSync(started)).toBe(true);
		rmSync(started);
		return path;
	};
	const run = (cwd: string, ...args: string[]): string => {
		const ran = shipfr(args, cwd, m, {
			SHIPFR_ACTOR: "dana",
			GIT_CONFIG_NOSYSTEM: "1",
			// The clones stand in for the home too, whose Git state `home` shows.
			SHIPFR_PROJECTS_HOME: cwd,
		});
		expect(ran.code, ranAs(ran)).toBe(0);
		return ran.stdout;
	};
	const answer = <T>(cwd: string, ...args: string[]) => {
		const envelope = JSON.parse(run(cwd, ...args, "--project", "ATL", "--json")) as Envelope<T>;
		if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
		return envelope;
	};
	run(project, "project", "add");
	return { m, git, commit, code, clone, run, answer, reached: () => existsSync(started) };
}

const CUT = "the local clone's history is cut; run `git fetch --unshallow` there to bring the rest";

describe("a Git link", spawns, () => {
	it("records every file a branch changed from a subfolder, with diff.relative on", () => {
		const s = setUp();
		s.commit(s.code, ["packages/app/a.txt", "docs/d.md", "top.txt"], "start");
		s.git(s.code, "switch", "-q", "-c", "feat");
		s.commit(s.code, ["packages/app/a.txt", "docs/d.md", "top.txt"], "change");
		s.git(s.code, "config", "diff.relative", "true");
		const added = s.answer<GitLinkAdd>(
			join(s.code, "packages/app"),
			...["issue", "link", "ATL-42", "--checkout", "--base", "main"],
		);
		expect(added.data.link.paths).toStrictEqual(["docs/d.md", "packages/app/a.txt", "top.txt"]);
	});

	it("says what a clone made with a depth can't know, and records what it can", () => {
		const s = setUp();
		s.commit(s.code, ["a.txt", "b.txt"], "one");
		const older = s.commit(s.code, ["c.txt"], "two");
		const parent = s.commit(s.code, ["d.txt"], "three");
		const last = s.commit(s.code, ["docs/d.md"], "four");
		const clone = s.clone("shallow", "--depth", "2");
		const link = (...args: string[]) =>
			s.answer<GitLinkAdd>(clone, "issue", "link", "ATL-42", ...args);

		const whole = link("--commit", last);
		expect(whole.data.link).toMatchObject({ subject: "four", paths: ["docs/d.md"] });
		expect(whole.meta.warnings).toStrictEqual([]);
		const cut = link("--commit", parent);
		expect(cut.data.link).toMatchObject({ commit: parent, subject: "three", paths: [] });
		expect(cut.meta.warnings).toMatchObject([{ code: "git_link.incomplete" }]);
		expect(cut.meta.warnings[0]?.message).toContain(CUT);

		// An older commit, in main and fetched on its own: this clone can't see that it is merged.
		s.git(clone, "fetch", "-q", "--depth", "1", "origin", older);
		link("--commit", older);
		const listed = s.answer<GitLinkList>(clone, "issue", "links", "ATL-42");
		expect(listed.data.current.map((one) => one.proof)).toStrictEqual([
			"in local origin/main",
			"in local origin/main",
			`not checked (${CUT})`,
		]);

		// A branch whose base went on past what the clone holds: the branch and its head are still linked.
		s.git(clone, "switch", "-q", "-c", "feat");
		const head = s.commit(clone, ["mine.txt"], "mine");
		s.commit(s.code, ["e.txt"], "five");
		s.commit(s.code, ["f.txt"], "six");
		s.git(clone, "fetch", "-q", "--depth", "1", "origin", "+main:refs/remotes/origin/main");
		const branch = link("--checkout");
		expect(branch.data.link).toMatchObject({ branch: "feat", head, base: null, paths: [] });
		expect(branch.meta.warnings).toMatchObject([{ code: "git_link.incomplete" }]);

		// What the warning says to run is enough: the same command then records the files.
		s.git(clone, "fetch", "-q", "--unshallow");
		expect(link("--checkout").data.link.paths).toStrictEqual(["mine.txt"]);
		expect(link("--commit", parent).data.link.paths).toStrictEqual(["d.txt"]);
	});

	it("reaches no remote from a clone made with a filter, whatever reads Git, and says what is missing", () => {
		const s = setUp();
		s.commit(s.code, ["a.txt"], "one");
		const clone = s.clone("partial", "--filter=blob:none");
		// The remote has this one, and would give it.
		const later = s.commit(s.code, ["b.txt"], "two");
		const added = s.answer<GitLinkAdd>(clone, "issue", "link", "ATL-42", "--commit", later);
		expect(added.data.link).toMatchObject({ commit: later, subject: null, paths: [] });
		expect(added.meta.warnings).toMatchObject([{ code: "git_link.incomplete" }]);
		expect(added.meta.warnings[0]?.message).toContain(`git fetch origin ${later}`);
		s.git(clone, "switch", "-q", "-c", "feat");
		s.commit(clone, ["mine.txt"], "mine");
		const branch = s.answer<GitLinkAdd>(clone, "issue", "link", "ATL-42", "--checkout");
		expect(branch.data.link.paths).toStrictEqual(["mine.txt"]);
		const listed = s.answer<GitLinkList>(clone, "issue", "links", "ATL-42");
		expect(listed.data.current[0]?.proof).toBe("not found locally");
		for (const command of [
			["issue", "show", "ATL-42"],
			["issue", "context", "ATL-42"],
			["issue", "claim", "ATL-42"],
			["execution", "start", "ATL-42"],
			["issue", "submit", "ATL-42", "--summary", "Done."],
			["project", "show"],
		]) {
			if (command[1] === "show" && command[0] === "project") s.run(clone, ...command, "ATL");
			else s.run(clone, ...command, "--project", "ATL");
			expect(s.reached(), command.join(" ")).toBe(false);
		}
		const home = JSON.parse(s.run(clone, "home", "--json")) as Envelope<HomeInfo>;
		expect(home.ok && home.data.git).toMatchObject({ branch: "refs/heads/feat" });
		expect(s.reached()).toBe(false);
	});
});
