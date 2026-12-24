import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createServiceClient } from "@shipfr/client";
import type { Envelope, IssueEdit, IssueList, ServiceEvent } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { bin, serviceFiles, shipfr, startService, until } from "./service-harness.ts";
import { tilded } from "./tilde.ts";

// SHIP-12.4, ADR 0008: every Git worktree of a registered project works on the registered checkout's queue, and a
// branch switch on that checkout pauses writes and claims. Real temporary repositories, a temporary HOME, and the
// built binary run from each folder, as a person or an agent runs it.

type M = ReturnType<typeof machine>;

const ISSUES = [".shipfr", "issues"];
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Git in the machine's temporary HOME, with no system configuration. */
function git(m: M, cwd: string, ...args: string[]): string {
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
			cwd,
			env: { PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
			encoding: "utf8",
		},
	);
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
	return run.stdout.trim();
}

/** Atlas in a repository on main, registered there, with a second worktree `wt-b` on `feat-b`. */
function repository(nested = false) {
	const m = machine();
	const repo = m.project("atlas");
	git(m, repo, "init", "-q", "-b", "main");
	git(m, repo, "add", "-A");
	git(m, repo, "commit", "-q", "-m", "atlas");
	expect(shipfr(["project", "add"], repo, m).code).toBe(0);
	const wt = nested ? join(repo, ".claude", "worktrees", "wt-b") : join(m.home, "dev", "wt-b");
	git(m, repo, "worktree", "add", "-q", wt, "-b", "feat-b");
	return { m, repo, wt };
}

function json<T>(args: readonly string[], cwd: string, m: M): Envelope<T> {
	return JSON.parse(shipfr([...args, "--json"], cwd, m).stdout) as Envelope<T>;
}

function ok<T>(envelope: Envelope<T>): Extract<Envelope<T>, { ok: true }> {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope;
}

const issueNames = (root: string): string[] =>
	existsSync(join(root, ...ISSUES)) ? readdirSync(join(root, ...ISSUES)).sort() : [];

describe("from a second worktree of a registered project", () => {
	it("records the repository and home branch when the project is added", () => {
		const { m, repo } = repository();
		expect(m.registry()).toMatchObject({
			projects: [
				{ path: repo, git: { common_dir: join(repo, ".git"), branch: "refs/heads/main" } },
			],
		});
	});

	it("runs every issue command on the registered checkout's queue, and says which worktree it ran in", () => {
		const { m, repo, wt } = repository();
		const list = ok(json<IssueList>(["issue", "list"], wt, m));
		expect(list.meta).toStrictEqual({ warnings: [], worktree: wt });
		expect(list.data.project.path).toBe(repo);

		const text = shipfr(["issue", "list"], wt, m);
		expect(text.code).toBe(0);
		expect(text.stdout.split("\n")[0]).toBe(
			`ATL  Atlas  ${tilded("dev", "atlas")}  (from worktree ${tilded("dev", "wt-b")})`,
		);

		expect(ok(json(["issue", "show", "ATL-42"], wt, m)).meta.worktree).toBe(wt);
		expect(ok(json(["project", "show"], wt, m))).toMatchObject({
			meta: { worktree: wt },
			data: { path: repo, git: { home_branch: "refs/heads/main" } },
		});

		const created = ok(json(["issue", "create", "--title", "From the worktree"], wt, m));
		expect(created.meta.worktree).toBe(wt);
		expect(issueNames(repo)).toContain("ATL-44-from-the-worktree.md");
		expect(issueNames(wt)).not.toContain("ATL-44-from-the-worktree.md");

		expect(
			ok(json(["issue", "edit", "ATL-44", "--status", "in_progress"], wt, m)).meta.worktree,
		).toBe(wt);
		expect(readFileSync(join(repo, ...ISSUES, "ATL-44-from-the-worktree.md"), "utf8")).toContain(
			"status: in_progress",
		);

		for (const args of [
			["issue", "claim", "ATL-44", "--actor", "agent-b"],
			["issue", "renew", "ATL-44", "--actor", "agent-b"],
			["issue", "release", "ATL-44", "--actor", "agent-b"],
			["issue", "claim", "ATL-44", "--actor", "agent-b"],
			["issue", "revoke", "ATL-44", "--actor", "dana"],
		]) {
			expect(ok(json(args, wt, m)).meta.worktree).toBe(wt);
		}
		// The registered checkout itself names no worktree.
		expect(ok(json(["issue", "list"], repo, m)).meta).toStrictEqual({ warnings: [] });
	});

	it("finds the project in a worktree whose branch has no `.shipfr/`", () => {
		const { m, repo, wt } = repository();
		git(m, wt, "rm", "-q", "-r", ".shipfr");
		git(m, wt, "commit", "-q", "-m", "no shipfr here");
		const list = ok(json<IssueList>(["issue", "list"], wt, m));
		expect(list.meta.worktree).toBe(wt);
		expect(list.data.project.path).toBe(repo);
	});

	it("names a nested linked worktree without its own descriptor", () => {
		const { m, repo, wt } = repository(true);
		git(m, wt, "rm", "-q", "-r", ".shipfr");
		git(m, wt, "commit", "-q", "-m", "no shipfr here");
		const cwd = join(wt, "src");

		const text = shipfr(["issue", "list"], cwd, m);
		expect(text.code).toBe(0);
		const list = ok(json<IssueList>(["issue", "list"], cwd, m));
		expect(list.data.project.path).toBe(repo);
		expect(list.meta.worktree).toBe(wt);
		expect(text.stdout.split("\n")[0]).toBe(
			`ATL  Atlas  ${tilded("dev", "atlas")}  (from worktree ${tilded("dev", "atlas", ".claude", "worktrees", "wt-b")})`,
		);
	});

	it("is seen at once from the other worktree, on the service's event stream and over MCP", async () => {
		const { m, repo, wt } = repository();
		await startService(m);
		const record = serviceFiles(m).read();
		if (record === null) throw new Error("no service");
		const events: ServiceEvent[] = [];
		const controller = new AbortController();
		cleanups.push(() => controller.abort());
		void createServiceClient({ address: record.address, token: record.token }).subscribe({
			onEvent: (event) => events.push(event),
			signal: controller.signal,
			retryMs: 50,
		});
		await until(() => events.some((e) => e.type !== "change"));

		const edited = ok(json<IssueEdit>(["issue", "edit", "ATL-42", "--status", "review"], wt, m));
		expect(edited.meta.worktree).toBe(wt);
		await until(() => events.some((e) => e.type === "change" && e.issue?.id === "ATL-42"));
		const seen = ok(json<IssueList>(["issue", "list"], repo, m));
		expect(seen.data.issues.find((i) => i.id === "ATL-42")?.status).toBe("review");

		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start", "--actor", "agent-b"],
			cwd: wt,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
			}),
			stderr: "pipe",
		});
		const client = new Client({ name: "shipfr-test", version: "0" });
		await client.connect(transport);
		cleanups.push(() => client.close());
		const result = await client.callTool({ name: "issue_list", arguments: {} });
		const envelope = result.structuredContent as unknown as Envelope<IssueList>;
		expect(ok(envelope).meta.worktree).toBe(wt);
		expect(ok(envelope).data.issues.find((i) => i.id === "ATL-42")?.status).toBe("review");
	});
});

describe("a branch switch on the registered checkout", () => {
	it("pauses writes and claims with a recovery error, keeps reads working, and clears on switching back", () => {
		const { m, repo, wt } = repository();
		git(m, repo, "switch", "-q", "-c", "feature-x");
		const file = join(repo, ...ISSUES, "ATL-42-add-email-sign-in.md");
		const before = readFileSync(file);

		for (const cwd of [wt, repo]) {
			const edit = shipfr(["issue", "edit", "ATL-42", "--status", "done", "--json"], cwd, m);
			expect(edit.code).toBe(4);
			const envelope = JSON.parse(edit.stdout) as Envelope<unknown>;
			expect(envelope).toMatchObject({
				ok: false,
				error: {
					code: "conflict.branch_switched",
					category: "recovery_required",
					retryable: false,
					details: {
						registered_path: repo,
						home_branch: "refs/heads/main",
						current_branch: "refs/heads/feature-x",
						head: null,
					},
				},
			});
			expect(envelope.ok ? "" : envelope.error.hint).toContain(`git -C ${repo} switch main`);
			expect(shipfr(["issue", "create", "--title", "No"], cwd, m).code).toBe(4);
			expect(shipfr(["issue", "claim", "ATL-42", "--actor", "a"], cwd, m).code).toBe(4);
		}
		expect(readFileSync(file).equals(before)).toBe(true);
		expect(issueNames(repo)).toHaveLength(5);

		const text = shipfr(["issue", "edit", "ATL-42", "--status", "done"], wt, m);
		expect(text.stderr).toContain("is paused");
		expect(text.stderr).toContain(`hint: To resume, run \`git -C ${repo} switch main\``);

		const read = shipfr(["issue", "list"], wt, m);
		expect(read.code).toBe(0);
		expect(read.stderr).toContain("is on feature-x, not its home branch main");
		expect(ok(json(["issue", "show", "ATL-42"], wt, m)).meta.warnings).toMatchObject([
			{ code: "project.branch_switched", severity: "warning" },
		]);

		git(m, repo, "switch", "-q", "main");
		expect(shipfr(["issue", "edit", "ATL-42", "--status", "done"], wt, m).code).toBe(0);
		expect(ok(json(["issue", "list"], wt, m)).meta.warnings).toStrictEqual([]);
	});

	it("is ended by accepting the new branch with project relocate in the registered checkout", () => {
		const { m, repo, wt } = repository();
		git(m, repo, "switch", "-q", "-c", "release");
		const accepted = shipfr(["project", "relocate"], repo, m);
		expect(accepted).toMatchObject({ code: 0, stderr: "" });
		expect(accepted.stdout).toContain("Home branch  release");
		expect(accepted.stdout).toContain("Was          main");
		expect(m.registry()).toMatchObject({ projects: [{ git: { branch: "refs/heads/release" } }] });
		expect(shipfr(["issue", "edit", "ATL-42", "--status", "done"], wt, m).code).toBe(0);
	});

	it("is a pause on a detached HEAD too, which relocate refuses to accept", () => {
		const { m, repo, wt } = repository();
		git(m, repo, "switch", "-q", "--detach");
		const edit = json(["issue", "edit", "ATL-42", "--status", "done"], wt, m);
		expect(edit).toMatchObject({
			ok: false,
			error: { code: "conflict.branch_switched", details: { current_branch: null } },
		});
		expect(shipfr(["project", "relocate"], repo, m).code).toBe(4);
	});

	it("changes nothing when the switch happens in another worktree", () => {
		const { m, wt } = repository();
		git(m, wt, "switch", "-q", "-c", "feat-c");
		expect(shipfr(["issue", "edit", "ATL-42", "--status", "done"], wt, m).code).toBe(0);
		expect(ok(json(["issue", "list"], wt, m)).meta.warnings).toStrictEqual([]);
	});

	it("refuses writes when Git can no longer be run, and still reads with a warning", () => {
		const { m, repo } = repository();
		const noGit = { PATH: join(m.root, "no-bin") };
		const edit = shipfr(["issue", "edit", "ATL-42", "--status", "done", "--json"], repo, m, noGit);
		expect(edit.code).toBe(6);
		expect(JSON.parse(edit.stdout)).toMatchObject({ error: { code: "store.git_unavailable" } });
		const list = shipfr(["issue", "list"], repo, m, noGit);
		expect(list.code).toBe(0);
		expect(list.stderr).toContain("project.git_unavailable");
	});
});

describe("a project without Git", () => {
	it("behaves as before: no Git record, no pause, copies are still copies", () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		expect(m.registry()).toMatchObject({ projects: [{ path: atlas }] });
		expect(JSON.stringify(m.registry())).not.toContain('"git"');
		expect(ok(json(["issue", "list"], atlas, m)).meta).toStrictEqual({ warnings: [] });
		expect(shipfr(["issue", "edit", "ATL-42", "--status", "done"], atlas, m).code).toBe(0);
	});
});
