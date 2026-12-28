import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { removeFolder } from "../../../test/temp.ts";
import { checkReleaseTag, compareVersions, releaseKind } from "../scripts/release-tag.ts";

const script = fileURLToPath(new URL("../scripts/release-tag.ts", import.meta.url));
const { version } = JSON.parse(
	readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };

describe("checkReleaseTag", () => {
	it("accepts exactly v<version>", () => {
		expect(checkReleaseTag("v0.1.0-pre.1", "0.1.0-pre.1")).toEqual({ ok: true });
		expect(checkReleaseTag("v1.2.3", "1.2.3")).toEqual({ ok: true });
	});

	it("accepts the beta's form, 0.<minor>.0-beta.<n> (ADR 0036)", () => {
		expect(checkReleaseTag("v0.13.0-beta.1", "0.13.0-beta.1")).toEqual({ ok: true });
		expect(checkReleaseTag("v0.13.0-beta.12", "0.13.0-beta.12")).toEqual({ ok: true });
		expect(checkReleaseTag("v0.13.0-beta.1", "0.13.0-beta.2")).toMatchObject({ ok: false });
	});

	it.each([
		["another version", "v0.1.0-pre.2"],
		["no v", "0.1.0-pre.1"],
		["an extra suffix", "v0.1.0-pre.1-rc"],
		["a capital V", "V0.1.0-pre.1"],
		["an empty tag", ""],
	])("refuses %s", (_, tag) => {
		const check = checkReleaseTag(tag, "0.1.0-pre.1");
		expect(check.ok).toBe(false);
		expect(check).toMatchObject({ reason: expect.stringContaining("expected v0.1.0-pre.1") });
	});

	it.each(["0.1", "01.0.0", "0.1.0-", "latest"])("refuses the version %s", (bad) => {
		expect(checkReleaseTag(`v${bad}`, bad)).toMatchObject({
			ok: false,
			reason: expect.stringContaining("is not semver"),
		});
	});
});

describe("releaseKind", () => {
	it("makes a -pre.<n> version, or any form but the beta's, a GitHub pre-release", () => {
		expect(releaseKind("0.12.0-pre.2")).toBe("prerelease");
		expect(releaseKind("0.1.0-pre.1")).toBe("prerelease");
		expect(releaseKind("0.13.0-rc.1")).toBe("prerelease");
		expect(releaseKind("0.13.0-beta")).toBe("prerelease");
		expect(releaseKind("latest")).toBe("prerelease");
	});

	it("marks the beta's -beta.<n> and a version without a pre-release part latest", () => {
		expect(releaseKind("0.13.0-beta.1")).toBe("latest");
		expect(releaseKind("1.0.0")).toBe("latest");
	});
});

describe("compareVersions", () => {
	it("orders versions by semver's precedence, both ways round", () => {
		// The pre-release chain is semver.org's own example.
		const ordered = [
			"0.0.2",
			"0.12.0-pre.2",
			"0.13.0-beta.2",
			"0.13.0-beta.10",
			"0.13.0",
			"0.14.0-beta.1",
			"1.0.0-alpha",
			"1.0.0-alpha.1",
			"1.0.0-alpha.beta",
			"1.0.0-beta",
			"1.0.0-beta.2",
			"1.0.0-beta.11",
			"1.0.0-rc.1",
			"1.0.0",
		];
		for (const [i, a] of ordered.entries())
			for (const [j, b] of ordered.entries())
				expect(Math.sign(compareVersions(a, b)), `${a} and ${b}`).toBe(Math.sign(i - j));
	});

	it("ignores build metadata and throws on a version that isn't semver", () => {
		expect(compareVersions("1.0.0+a", "1.0.0+b")).toBe(0);
		expect(() => compareVersions("1.0.0", "latest")).toThrow('"latest" is not semver');
	});
});

/**
 * The script in Git repositories of its own, as a maintainer and the Release workflow run it: `origin`, a bare
 * repository whose `main` holds the script and the package's version, and `work`, a maintainer's clone of it. The
 * script reads the repository it is in, so each checkout runs its own copy. CI's checkout of this one is shallow.
 */
function repositories() {
	const root = mkdtempSync(join(tmpdir(), "release-tag-"));
	onTestFinished(() => removeFolder(root));
	const env = childEnv({
		PATH: process.env.PATH,
		HOME: root,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_AUTHOR_NAME: "Dana",
		GIT_AUTHOR_EMAIL: "dana@example.com",
		GIT_COMMITTER_NAME: "Dana",
		GIT_COMMITTER_EMAIL: "dana@example.com",
	});
	const git = (folder: string, ...args: string[]): string => {
		const result = spawnSync("git", args, { cwd: join(root, folder), env, encoding: "utf8" });
		if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
		return result.stdout.trim();
	};
	/** Commits a change in `work` and answers the commit's ID. */
	const commit = (message: string): string => {
		git("work", "commit", "-q", "--allow-empty", "-m", message);
		return git("work", "rev-parse", "HEAD");
	};
	const url = pathToFileURL(join(root, "origin.git")).href;

	git(".", "init", "-q", "--bare", "-b", "main", "origin.git");
	git(".", "init", "-q", "-b", "main", "work");
	git("work", "remote", "add", "origin", url);
	mkdirSync(join(root, "work/apps/shipfr/scripts"), { recursive: true });
	copyFileSync(script, join(root, "work/apps/shipfr/scripts/release-tag.ts"));
	writeFileSync(
		join(root, "work/apps/shipfr/package.json"),
		JSON.stringify({ type: "module", version }),
	);
	git("work", "add", ".");
	const first = commit("the release");
	git("work", "push", "-q", "-u", "origin", "main");

	return {
		root,
		first,
		commit,
		git,
		/** Runs the script in a checkout, `work` or one `checkout` made. */
		run: (tag: string, more: Record<string, string> = {}, folder = "work") =>
			spawnSync(process.execPath, [join(root, folder, "apps/shipfr/scripts/release-tag.ts"), tag], {
				encoding: "utf8",
				env: childEnv({ ...env, ...more }),
			}),
		/** Pushes the package's tag and checks it out as actions/checkout does, after fetching `refs`. */
		checkout: (refs: readonly string[] = WHOLE_HISTORY): string => {
			git("work", "push", "-q", "origin", tag);
			git(".", "init", "-q", "runner");
			git("runner", "remote", "add", "origin", url);
			git("runner", "fetch", "-q", "--no-tags", ...refs);
			git("runner", "checkout", "-q", "--force", `refs/tags/${tag}`);
			return "runner";
		},
	};
}

const tag = `v${version}`;
/** What actions/checkout fetches with `fetch-depth: 0`, and without it. */
const WHOLE_HISTORY = ["origin", "+refs/heads/*:refs/remotes/origin/*", "+refs/tags/*:refs/tags/*"];
const ONE_COMMIT = ["--depth=1", "origin", `+refs/tags/${tag}:refs/tags/${tag}`];

describe("the release-tag script", () => {
	it("exits 0 for the package's own version on main's head", () => {
		const { first, run } = repositories();
		expect(run(tag)).toMatchObject({
			status: 0,
			stdout: `${tag} matches shipfr ${version}\ncommit ${first} is on origin/main\n`,
			stderr: "",
		});
	});

	it("accepts v0.13.0-beta.11 for this release and refuses the last one's tag", () => {
		const { run } = repositories();
		expect(run("v0.13.0-beta.11")).toMatchObject({ status: 0 });
		expect(run("v0.13.0-beta.10")).toMatchObject({ status: 1 });
	});

	it("exits 1 for any other tag, naming the expected one", () => {
		const result = repositories().run("v9.9.9");
		expect(result.status).toBe(1);
		expect(result.stderr).toContain(`expected v${version}`);
	});

	it("writes the release's kind to GITHUB_OUTPUT, for the Release workflow, only when both checks pass", () => {
		const { root, commit, run } = repositories();
		const output = join(root, "output");
		writeFileSync(output, "earlier=1\n");
		expect(run(tag, { GITHUB_OUTPUT: output })).toMatchObject({ status: 0 });
		const written = `earlier=1\nkind=${releaseKind(version)}\n`;
		expect(readFileSync(output, "utf8")).toBe(written);
		expect(run("v9.9.9", { GITHUB_OUTPUT: output })).toMatchObject({ status: 1 });
		commit("never pushed");
		expect(run(tag, { GITHUB_OUTPUT: output })).toMatchObject({ status: 1 });
		expect(readFileSync(output, "utf8")).toBe(written);
	});
});

describe("the tag's commit", () => {
	const refused = (commit: string) => ({
		status: 1,
		stdout: "",
		stderr: `release-tag: commit ${commit} isn't on origin/main, so it can't be released\n`,
	});
	const passed = (commit: string) => ({
		status: 0,
		stdout: expect.stringContaining(`commit ${commit} is on origin/main\n`),
	});

	it("is refused when it is a branch's head, in the workflow and before the tag is made", () => {
		const { git, commit, run, checkout } = repositories();
		git("work", "switch", "-q", "-c", "release");
		const head = commit("pushed after the merge");
		git("work", "push", "-q", "origin", "release");
		expect(run(tag)).toMatchObject(refused(head));
		git("work", "tag", tag);
		expect(run(tag, {}, checkout())).toMatchObject(refused(head));
	});

	it("is refused when it is on the local main and was never pushed", () => {
		const { git, commit, run, checkout } = repositories();
		const local = commit("local only");
		expect(run(tag)).toMatchObject(refused(local));
		git("work", "tag", tag);
		expect(run(tag, {}, checkout())).toMatchObject(refused(local));
	});

	it("passes on main's head, under an annotated tag too", () => {
		const { first, git, run, checkout } = repositories();
		git("work", "tag", "-a", "-m", "the release", tag);
		expect(git("work", "rev-parse", tag)).not.toBe(first);
		expect(run(tag, {}, checkout())).toMatchObject(passed(first));
	});

	it("passes on an older commit of main, once main has moved on", () => {
		const { first, git, commit, run, checkout } = repositories();
		git("work", "tag", tag);
		commit("the next change");
		git("work", "push", "-q", "origin", "main");
		expect(run(tag, {}, checkout())).toMatchObject(passed(first));
	});

	it("can't be told without main, as in a checkout of one commit", () => {
		const { first, git, run, checkout } = repositories();
		git("work", "tag", tag);
		const result = run(tag, {}, checkout(ONE_COMMIT));
		expect(result).toMatchObject({ status: 1, stdout: "" });
		expect(result.stderr).toMatch(
			new RegExp(`^release-tag: can't tell whether commit ${first} is on origin/main: .+\\n$`),
		);
		expect(result.stderr).toContain("refs/remotes/origin/main");
	});

	it("can't be told when a shallow history has main and not the way to it", () => {
		const { first, git, commit, run, checkout } = repositories();
		git("work", "tag", tag);
		commit("the next change");
		git("work", "push", "-q", "origin", "main");
		const shallow = checkout([...ONE_COMMIT, "+refs/heads/main:refs/remotes/origin/main"]);
		expect(run(tag, {}, shallow)).toMatchObject({
			status: 1,
			stdout: "",
			stderr: `release-tag: can't tell whether commit ${first} is on origin/main: this checkout's history is shallow\n`,
		});
		git("runner", "fetch", "-q", "--unshallow", "origin");
		expect(run(tag, {}, shallow)).toMatchObject(passed(first));
	});

	it("has its whole history in the Release workflow's first job", () => {
		const workflow = readFileSync(
			new URL("../../../.github/workflows/release.yml", import.meta.url),
			"utf8",
		);
		const job = /^ {2}tag:\n(?:(?: {4}.*)?\n)+/m.exec(workflow)?.[0];
		expect(job).toContain("fetch-depth: 0\n");
		expect(job).toContain('release-tag.ts "$GITHUB_REF_NAME"');
	});
});
