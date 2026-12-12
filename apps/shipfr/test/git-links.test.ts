import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { ActivityList, Envelope, GitLinkAdd, GitLinkList, IssueShow } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { failed, machine, success } from "./harness.ts";
import { bin, shipfr } from "./service-harness.ts";

// SHIP-331.1, ADR 0028: Git links recorded as told, one file each in .shipfr/git-links/, from the CLI and MCP, read
// by issue show and issue links, offline, outside Git and with no git on PATH. SHIP-331.2: read from a checkout.

const LINKS = ".shipfr/git-links";

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

async function atlas() {
	const m = machine();
	const project = m.project("atlas");
	expect((await m.run(["project", "add"], project)).code).toBe(0);
	const link = (args: readonly string[], stdin?: string) =>
		m.run(["issue", "link", ...args, "--actor", "dana", "--json"], project, undefined, stdin);
	return { m, project, link };
}

describe("issue link", () => {
	it("records a pull request, a branch and a commit as files, and leaves the issue file alone", async () => {
		const { m, project, link } = await atlas();
		const issueFile = join(project, ".shipfr/issues/ATL-42-add-email-sign-in.md");
		const before = readFileSync(issueFile);
		const pr = success<GitLinkAdd>(
			await link(["ATL-42", "--pr", "https://github.com/acme/atlas/pull/812?tab=files"]),
		);
		expect(pr.data.link).toMatchObject({
			id: "ATL-42-g1",
			file: `${LINKS}/ATL-42-g1.md`,
			kind: "pull_request",
			url: "https://github.com/acme/atlas/pull/812",
			number: 812,
			remote: "github.com/acme/atlas",
			source: "told",
			actor: "dana",
			via: "cli",
		});
		success<GitLinkAdd>(
			await link([
				"ATL-42",
				"--branch",
				"atl-42-sign-in",
				"--path",
				"src/auth.ts",
				"--note",
				"WIP",
			]),
		);
		success<GitLinkAdd>(
			await link(["ATL-42", "--commit", "3310ADC9E1F0", "--body-file", "-"], "Squashed.\n"),
		);
		expect(readdirSync(join(project, LINKS)).sort()).toStrictEqual([
			"ATL-42-g1.md",
			"ATL-42-g2.md",
			"ATL-42-g3.md",
		]);
		expect(readFileSync(join(project, LINKS, "ATL-42-g3.md"), "utf8")).toMatch(
			/^---\nschema_version: 1\nuid: "[0-9a-f-]+"\nid: "ATL-42-g3"\nproject_uid: "[0-9a-f-]+"\nissue_uid: "[0-9a-f-]+"\nkind: commit\ncommit: "3310adc9e1f0"\nsource: told\nactor: "dana"\nvia: "cli"\ncreated_at: "[0-9T:-]+Z"\n---\nSquashed\.\n$/,
		);
		expect(readFileSync(issueFile)).toStrictEqual(before);

		const shown = success<IssueShow>(await m.run(["issue", "show", "ATL-42", "--json"], project));
		expect(shown.data.git_links?.current.map((l) => l.id)).toStrictEqual([
			"ATL-42-g1",
			"ATL-42-g2",
			"ATL-42-g3",
		]);
		expect(shown.data.git_links?.records).toBe(3);
		const human = await m.run(["issue", "show", "ATL-42"], project);
		expect(human.stdout).toContain("Git links  3  (a branch is not proof of merge)\n");
		expect(human.stdout).toContain(
			"  ATL-42-g1  PR #812 https://github.com/acme/atlas/pull/812  state not told  told by dana (cli)\n",
		);
		expect(human.stdout).toContain("    1 changed path: src/auth.ts\n    WIP\n");
		const listed = success<GitLinkList>(
			await m.run(["issue", "links", "ATL-42", "--json"], project),
		);
		expect(listed.data.records.map((l) => l.kind)).toStrictEqual([
			"pull_request",
			"branch",
			"commit",
		]);
	});

	it("refuses a URL with a password, a bad branch and a bad commit, writing nothing", async () => {
		const { project, link } = await atlas();
		const cases: [string[], string][] = [
			[["--pr", "https://dana:secret@github.com/acme/atlas/pull/1"], "url"],
			[["--pr", "http://github.com/acme/atlas/pull/1"], "url"],
			[["--branch", "two words"], "branch"],
			[["--commit", "not-hex"], "commit"],
		];
		for (const [args, field] of cases) {
			const run = await link(["ATL-42", ...args]);
			expect(run.code).toBe(2);
			expect(failed(run).error).toMatchObject({ code: "invalid_input", details: { field } });
			expect(run.stdout).not.toContain("secret");
		}
		expect(existsSync(join(project, LINKS))).toBe(false);
	});

	it("keeps every link when writers link one issue at once, and the activity names each", async () => {
		const { m, project, link } = await atlas();
		const runs = await Promise.all(
			Array.from({ length: 5 }, (_, i) => link(["ATL-42", "--branch", `writer-${i + 1}`])),
		);
		expect(runs.map((run) => run.code)).toStrictEqual([0, 0, 0, 0, 0]);
		expect(runs.map((run) => success<GitLinkAdd>(run).data.link.id).sort()).toStrictEqual([
			"ATL-42-g1",
			"ATL-42-g2",
			"ATL-42-g3",
			"ATL-42-g4",
			"ATL-42-g5",
		]);
		const activity = success<ActivityList>(
			await m.run(["activity", "--kind", "git_link.added", "--json"], project),
		);
		expect(activity.data.entries).toHaveLength(5);
		expect(activity.data.entries[0]).toMatchObject({
			kind: "git_link.added",
			actor: "dana",
			issue: { id: "ATL-42" },
			git_link: { kind: "branch" },
		});
		const text = await m.run(["activity"], project);
		expect(text.stdout).toMatch(/dana +linked branch writer-\d to ATL-42/);
	});
});

describe("offline and without Git", () => {
	it("records and reads links with no git on PATH, in a folder outside any repository", () => {
		const m = machine();
		const project = m.project("atlas");
		const empty = join(m.root, "no-git-here");
		mkdirSync(empty);
		const env = { PATH: empty, SHIPFR_ACTOR: "dana" };
		const addedProject = shipfr(["project", "add", "--json"], project, m, env);
		expect(addedProject.code, `DIAG stdout=${addedProject.stdout} stderr=${addedProject.stderr}`).toBe(0);
		const added = shipfr(
			[
				"issue",
				"link",
				"ATL-42",
				"--pr",
				"https://gitlab.com/acme/atlas/-/merge_requests/7",
				"--json",
			],
			project,
			m,
			env,
		);
		expect(added.code, `DIAG stdout=${added.stdout} stderr=${added.stderr}`).toBe(0);
		expect((JSON.parse(added.stdout) as Envelope<GitLinkAdd>).ok).toBe(true);
		const shown = shipfr(["issue", "show", "ATL-42"], project, m, env);
		expect(shown.code).toBe(0);
		expect(shown.stdout).toContain(
			"ATL-42-g1  PR #7 https://gitlab.com/acme/atlas/-/merge_requests/7",
		);
	});
});

describe("MCP issue_link and issue_links", () => {
	it("records a link attributed to the session and lists it, as the CLI reads it", async () => {
		const m = machine();
		const project = m.project("atlas");
		expect(shipfr(["project", "add"], project, m, { SHIPFR_ACTOR: "dana" }).code).toBe(0);
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start", "--actor", "ship-cl"],
			cwd: project,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
			}),
			stderr: "pipe",
		});
		const client = new Client({ name: "claude-code", version: "0" });
		await client.connect(transport);
		agents.push(client);
		const call = async <T>(name: string, args: Record<string, unknown>): Promise<Envelope<T>> =>
			(await client.callTool({ name, arguments: args }))
				.structuredContent as unknown as Envelope<T>;

		const added = await call<GitLinkAdd>("issue_link", {
			ref: "ATL-42",
			kind: "branch",
			branch: "atl-42-sign-in",
			paths: ["src/auth.ts"],
		});
		expect(added).toMatchObject({
			ok: true,
			command: "issue.link",
			data: {
				link: {
					id: "ATL-42-g1",
					actor: "ship-cl",
					via: "mcp claude-code",
					branch: "atl-42-sign-in",
				},
			},
		});
		const refused = await call("issue_link", {
			ref: "ATL-42",
			kind: "pull_request",
			url: "https://user:pw@github.com/a/b/pull/1",
		});
		expect(refused).toMatchObject({
			ok: false,
			error: { code: "invalid_input", details: { field: "url" } },
		});
		const listed = await call<GitLinkList>("issue_links", { ref: "ATL-42" });
		expect(listed.ok && listed.data.current.map((l) => l.id)).toStrictEqual(["ATL-42-g1"]);
		const shown = await call<IssueShow>("issue_show", { ref: "ATL-42" });
		expect(shown.ok && shown.data.git_links?.records).toBe(1);
		const cli = shipfr(["issue", "links", "ATL-42", "--json"], project, m);
		expect((JSON.parse(cli.stdout) as Envelope<GitLinkList>).ok).toBe(true);
	});
});

/** A code repository outside the project, on a branch with two commits past main, as a clone leaves origin. */
function codeRepository(m: ReturnType<typeof machine>): { code: string; head: string } {
	const code = join(m.root, "code");
	mkdirSync(code);
	const git = (...args: string[]): string => {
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
			{
				cwd: code,
				env: { PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
				encoding: "utf8",
			},
		);
		if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
		return run.stdout.trim();
	};
	git("init", "-q", "-b", "main");
	writeFileSync(join(code, "README.md"), "x");
	git("add", "-A");
	git("commit", "-q", "-m", "start");
	git("remote", "add", "origin", "git@github.com:acme/atlas.git");
	git("update-ref", "refs/remotes/origin/main", "main");
	git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
	git("switch", "-q", "-c", "atl-42-sign-in");
	mkdirSync(join(code, "src"));
	for (const name of ["auth.ts", "session.ts"]) {
		writeFileSync(join(code, "src", name), name);
		git("add", "-A");
		git("commit", "-q", "-m", `Add ${name}`);
	}
	return { code, head: git("rev-parse", "HEAD") };
}

describe("issue link --checkout (SHIP-331.2)", () => {
	it("records the checkout's branch, head, origin, base and changed paths, warning of a dirty work tree", async () => {
		const m = machine();
		const project = m.project("atlas");
		expect((await m.run(["project", "add"], project)).code).toBe(0);
		const { code, head } = codeRepository(m);
		writeFileSync(join(code, "notes.txt"), "not committed");
		// In-process runs get PATH only when asked: Git is found through it.
		const env = { PATH: process.env.PATH ?? "", SHIPFR_ACTOR: "dana" };
		const link = (args: readonly string[]) =>
			m.runWith(env, ["issue", "link", "ATL-42", "--project", "ATL", ...args], code);
		const added = success<GitLinkAdd>(await link(["--checkout", "--json"]));
		expect(added.data.link).toMatchObject({
			id: "ATL-42-g1",
			kind: "branch",
			branch: "atl-42-sign-in",
			head,
			base: "origin/main",
			remote: "github.com/acme/atlas",
			paths: ["src/auth.ts", "src/session.ts"],
			source: "checkout",
			actor: "dana",
		});
		expect(added.meta.warnings.map((w) => w.code)).toStrictEqual(["git_link.dirty"]);
		const text = await link(["--checkout", "--base", "main"]);
		expect(text.code).toBe(0);
		// The same branch again, with another base: a change of its link (SHIP-331.3).
		expect(text.stdout).toContain(
			`Changed branch atl-42-sign-in at ${head.slice(0, 12)} on ATL-42  ATL-42-g2`,
		);
		expect(text.stdout).toMatch(/Base +main\n/);
		expect(text.stdout).toMatch(
			/Paths +2 changed paths since main: src\/auth\.ts, src\/session\.ts\n/,
		);
		expect(text.stderr).toContain("warning: The work tree");
		// The project folder is in no work tree: refused, nothing written.
		const outside = await m.runWith(
			env,
			["issue", "link", "ATL-42", "--checkout", "--json"],
			project,
		);
		expect(outside.code).toBe(2);
		expect(failed(outside).error).toMatchObject({
			code: "git_link.no_checkout",
			details: { reason: "not_a_work_tree" },
		});
		// A told short commit the repository has is stored in full.
		const told = success<GitLinkAdd>(await link(["--commit", head.slice(0, 7), "--json"]));
		expect(told.data.link).toMatchObject({
			commit: head,
			subject: "Add session.ts",
			paths: ["src/session.ts"],
			source: "told",
		});
		expect(readdirSync(join(project, LINKS)).sort()).toStrictEqual([
			"ATL-42-g1.md",
			"ATL-42-g2.md",
			"ATL-42-g3.md",
		]);
	});

	it("refuses --checkout with no git on PATH, writing nothing, while told links still work", () => {
		const m = machine();
		const project = m.project("atlas");
		const empty = join(m.root, "no-git-here");
		mkdirSync(empty);
		const env = { PATH: empty, SHIPFR_ACTOR: "dana" };
		const addedProject = shipfr(["project", "add", "--json"], project, m, env);
		expect(addedProject.code, `DIAG stdout=${addedProject.stdout} stderr=${addedProject.stderr}`).toBe(0);
		const refused = shipfr(["issue", "link", "ATL-42", "--checkout", "--json"], project, m, env);
		expect(refused.code).toBe(2);
		expect(JSON.parse(refused.stdout) as Envelope<GitLinkAdd>).toMatchObject({
			ok: false,
			error: { code: "git_link.no_checkout", details: { reason: "git_unavailable" } },
		});
		expect(existsSync(join(project, LINKS))).toBe(false);
		const told = shipfr(
			["issue", "link", "ATL-42", "--commit", "3310adc", "--json"],
			project,
			m,
			env,
		);
		expect(told.code, `DIAG stdout=${told.stdout} stderr=${told.stderr}`).toBe(0);
		expect(readFileSync(join(project, LINKS, "ATL-42-g1.md"), "utf8")).toContain(
			'commit: "3310adc"\n',
		);
	});

	it("reads the MCP session's folder with checkout: true", async () => {
		const m = machine();
		const project = m.project("atlas");
		expect(shipfr(["project", "add"], project, m, { SHIPFR_ACTOR: "dana" }).code).toBe(0);
		const { code, head } = codeRepository(m);
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start", "--actor", "ship-cl"],
			cwd: code,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
			}),
			stderr: "pipe",
		});
		const client = new Client({ name: "claude-code", version: "0" });
		await client.connect(transport);
		agents.push(client);
		const added = (
			await client.callTool({
				name: "issue_link",
				arguments: { project: "ATL", ref: "ATL-42", checkout: true, base: "main" },
			})
		).structuredContent as unknown as Envelope<GitLinkAdd>;
		expect(added).toMatchObject({
			ok: true,
			data: {
				link: {
					kind: "branch",
					branch: "atl-42-sign-in",
					head,
					base: "main",
					paths: ["src/auth.ts", "src/session.ts"],
					source: "checkout",
					actor: "ship-cl",
					via: "mcp claude-code",
				},
			},
		});
	});
});

/** Merges the code repository's branch into main with a merge commit, and moves origin/main to it, as a fetch would. */
function mergeIntoMain(m: ReturnType<typeof machine>, code: string): string {
	const git = (...args: string[]): string => {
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
			{
				cwd: code,
				env: { PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
				encoding: "utf8",
			},
		);
		if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
		return run.stdout.trim();
	};
	git("switch", "-q", "main");
	git("merge", "-q", "--no-ff", "-m", "Merge atl-42-sign-in", "atl-42-sign-in");
	git("update-ref", "refs/remotes/origin/main", "main");
	return git("rev-parse", "HEAD");
}

describe("changes, removal and merged proof (SHIP-331.3)", () => {
	it("records a state, a merge commit and a removal as new records, writes nothing for a repeat, and words the proof", async () => {
		const m = machine();
		const project = m.project("atlas");
		expect((await m.run(["project", "add"], project)).code).toBe(0);
		const { code, head } = codeRepository(m);
		const env = { PATH: process.env.PATH ?? "", SHIPFR_ACTOR: "dana" };
		const inCode = (args: readonly string[], actor = "dana") =>
			m.runWith({ ...env, SHIPFR_ACTOR: actor }, [...args, "--project", "ATL"], code);
		const pr = "https://github.com/acme/atlas/pull/812";
		success<GitLinkAdd>(await inCode(["issue", "link", "ATL-42", "--checkout", "--json"]));
		success<GitLinkAdd>(await inCode(["issue", "link", "ATL-42", "--pr", pr, "--json"]));
		const open = success<GitLinkAdd>(
			await inCode(["issue", "link", "ATL-42", "--pr", pr, "--state", "open", "--json"], "lee"),
		);
		expect(open.data).toMatchObject({
			change: "changed",
			link: { id: "ATL-42-g3", state: "open" },
		});
		const merge = mergeIntoMain(m, code);
		const merged = await inCode(["issue", "link", "ATL-42", "--pr", pr, "--merge-commit", merge]);
		expect(merged.code).toBe(0);
		expect(merged.stdout).toContain(`Changed PR #812 ${pr} on ATL-42  ATL-42-g4\n`);
		expect(merged.stdout).toMatch(/State +merged \(told\)\n/);
		const repeat = success<GitLinkAdd>(
			await inCode(["issue", "link", "ATL-42", "--pr", pr, "--state", "merged", "--json"]),
		);
		expect(repeat.data).toMatchObject({ change: "unchanged", link: { id: "ATL-42-g4" } });
		expect(readdirSync(join(project, LINKS))).toHaveLength(4);

		// One issue's read, from the code repository: local Git places the merge commit and the branch's head.
		const shown = success<IssueShow>(await inCode(["issue", "show", "ATL-42", "--json"]));
		expect(shown.data.git_links?.current.map((l) => [l.id, l.proof])).toStrictEqual([
			["ATL-42-g1", `head ${head.slice(0, 12)} is in local origin/main`],
			[
				"ATL-42-g4",
				`merged (told by dana); merge commit ${merge.slice(0, 12)} is in local origin/main`,
			],
		]);
		const text = await inCode(["issue", "show", "ATL-42"]);
		expect(text.stdout).toContain(
			`  ATL-42-g1  branch atl-42-sign-in at ${head.slice(0, 12)}  github.com/acme/atlas  head ${head.slice(0, 12)} is in local origin/main  checkout by dana (cli)\n`,
		);
		// From the project folder, which is in no repository and binds none, the merge isn't checked.
		const away = success<IssueShow>(
			await m.runWith(env, ["issue", "show", "ATL-42", "--json"], project),
		);
		expect(away.data.git_links?.current[1]?.proof).toBe(
			`merged (told by dana); merge commit ${merge.slice(0, 12)} is not checked (no local repository for it)`,
		);

		const removed = await inCode(["issue", "unlink", "ATL-42", "ATL-42-g4", "--note", "Wrong PR."]);
		expect(removed.code).toBe(0);
		expect(removed.stdout).toContain(`Removed PR #812 ${pr} from ATL-42  ATL-42-g5\n`);
		expect(readFileSync(join(project, LINKS, "ATL-42-g5.md"), "utf8")).toContain(
			"removed: true\nsource: told",
		);
		const again = success<GitLinkAdd>(
			await inCode(["issue", "unlink", "ATL-42", "ATL-42-g2", "--json"]),
		);
		expect(again.data.change).toBe("unchanged");
		const never = await inCode(["issue", "unlink", "ATL-42", "ATL-42-g9", "--json"]);
		expect(failed(never).error.code).toBe("not_found.git_link");
		const listed = success<GitLinkList>(await inCode(["issue", "links", "ATL-42", "--json"]));
		expect(listed.data.current.map((l) => l.id)).toStrictEqual(["ATL-42-g1"]);
		expect(listed.data.records).toHaveLength(5);
		const history = await inCode(["issue", "links", "ATL-42", "--history"]);
		expect(history.stdout).toContain("5 Git link records");
		expect(history.stdout).toContain("open (told)");

		const activity = await m.run(["activity"], project);
		expect(activity.stdout).toMatch(/lee +changed PR #812 \(open, as told\) on ATL-42/);
		expect(activity.stdout).toMatch(/dana +changed PR #812 \(merged, as told\) on ATL-42/);
		expect(activity.stdout).toMatch(/dana +removed PR #812 from ATL-42/);
	});

	it("changes and removes a link from MCP by its ID, and issue_show carries the proof", async () => {
		const m = machine();
		const project = m.project("atlas");
		expect(shipfr(["project", "add"], project, m, { SHIPFR_ACTOR: "dana" }).code).toBe(0);
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start", "--actor", "ship-cl"],
			cwd: project,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
			}),
			stderr: "pipe",
		});
		const client = new Client({ name: "claude-code", version: "0" });
		await client.connect(transport);
		agents.push(client);
		const call = async <T>(name: string, args: Record<string, unknown>): Promise<Envelope<T>> =>
			(await client.callTool({ name, arguments: args }))
				.structuredContent as unknown as Envelope<T>;
		const pr = "https://github.com/acme/atlas/pull/9";
		await call("issue_link", { ref: "ATL-42", kind: "pull_request", url: pr });
		const merged = await call<GitLinkAdd>("issue_link", {
			ref: "ATL-42",
			link: "ATL-42-g1",
			state: "merged",
		});
		expect(merged).toMatchObject({
			ok: true,
			data: { change: "changed", link: { state: "merged", actor: "ship-cl" } },
		});
		const shown = await call<IssueShow>("issue_show", { ref: "ATL-42" });
		expect(shown.ok && shown.data.git_links?.current[0]?.proof).toBe("merged (told by ship-cl)");
		const removed = await call<GitLinkAdd>("issue_link", {
			ref: "ATL-42",
			link: "ATL-42-g2",
			removed: true,
		});
		expect(removed).toMatchObject({
			ok: true,
			data: { change: "removed", link: { id: "ATL-42-g3" } },
		});
		const listed = await call<GitLinkList>("issue_links", { ref: "ATL-42" });
		expect(listed.ok && listed.data.current).toStrictEqual([]);
	});
});
