import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	BindingResult,
	Envelope,
	ExecutionList,
	ExecutionPost,
	ExecutionShow,
	ExecutionStart,
	IssueClaim,
	IssueContext,
	IssueShow,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { failed, machine, success } from "./harness.ts";
import { bin, shipfr } from "./service-harness.ts";

// SHIP-335.1, ADR 0030: an attempt records what runs it (the `runner` frontmatter mapping) and where it works
// (`## Workspace <n>` entries), read from real Git or told, with no machine path in the file.

type M = ReturnType<typeof machine>;

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

function gitIn(m: M, cwd: string): (...args: string[]) => string {
	return (...args) => {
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
	};
}

/**
 * Atlas, and a code repository bound to it (its registered checkout) on a branch one commit past main, with origin
 * as a clone leaves it.
 */
async function setup() {
	const m = machine();
	const project = m.project("atlas");
	expect((await m.run(["project", "add"], project)).code).toBe(0);
	const code = join(m.root, "code");
	mkdirSync(code);
	const git = gitIn(m, code);
	git("init", "-q", "-b", "main");
	writeFileSync(join(code, "README.md"), "x");
	git("add", "-A");
	git("commit", "-q", "-m", "start");
	git("remote", "add", "origin", "git@github.com:acme/atlas.git");
	git("update-ref", "refs/remotes/origin/main", "main");
	git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
	git("switch", "-q", "-c", "atl-42-sign-in");
	mkdirSync(join(code, "src"));
	writeFileSync(join(code, "src", "auth.ts"), "auth");
	git("add", "-A");
	git("commit", "-q", "-m", "Add auth");
	const bound = success<BindingResult>(
		await m.run(["project", "bind", "--project", "ATL", "--json"], code),
	);
	const key = bound.data.repository.key;
	const env = { PATH: process.env.PATH ?? "", SHIPFR_ACTOR: "dana" };
	const run = (cwd: string, args: readonly string[], more: Record<string, string> = {}) =>
		m.runWith({ ...env, ...more }, [...args, "--project", "ATL"], cwd);
	const file = (n = 1) => readFileSync(join(project, `.shipfr/executions/ATL-42-e${n}.md`), "utf8");
	return { m, project, code, git, key, run, file, head: git("rev-parse", "HEAD") };
}

describe("where an attempt works (SHIP-335.1)", () => {
	it("records the registered checkout as shared, with the runner flags, and no machine path", async () => {
		const { m, code, key, run, file, head } = await setup();
		const started = success<ExecutionStart>(
			await run(code, [
				"execution",
				"start",
				"ATL-42",
				"--runner",
				"herdr",
				"--runner-instance",
				"pane 3",
				"--controls",
				"retry,cancel",
				"--json",
			]),
		);
		expect(started.data.execution).toMatchObject({
			runner: { name: "herdr", instance: "pane 3", controls: ["cancel", "retry"] },
			workspace: {
				n: 1,
				repository: key,
				branch: "atl-42-sign-in",
				head,
				base: "origin/main",
				worktree: "main",
				isolation: "shared",
				source: "checkout",
				paths: ["src/auth.ts"],
				paths_truncated: 0,
			},
		});
		const text = file();
		expect(text).toContain(
			'started_at: "' +
				started.data.execution.started_at +
				'"\nrunner:\n  name: "herdr"\n  instance: "pane 3"\n  controls:\n    - "cancel"\n    - "retry"\n---\n',
		);
		expect(text).toContain(
			`\n## Workspace 1\n\n- At: ${started.data.execution.started_at}\n- Repository: ${key}\n- Branch: atl-42-sign-in\n- Head: ${head}\n- Base: origin/main\n- Worktree: main\n- Isolation: shared\n- Source: checkout\n\n### Paths\n\n- src/auth.ts\n`,
		);
		expect(text).not.toContain(m.root);
		expect(text).not.toContain(realpathSync(m.root));

		const show = await run(code, ["execution", "show", "ATL-42-e1"]);
		expect(show.stdout).toMatch(/Runner +herdr pane 3, acts on cancel and retry\n/);
		expect(show.stdout).toMatch(
			new RegExp(`Workspace +on atl-42-sign-in in worktree main of ${key} \\(shared\\)\\n`),
		);
		const issue = await run(code, ["issue", "show", "ATL-42"]);
		expect(issue.stdout).toContain(
			`ATL-42-e1  running, on atl-42-sign-in in worktree main of ${key} (shared), last update`,
		);
		const list = await run(code, ["execution", "list"]);
		expect(list.stdout).toMatch(/ID +STATE +BY +WHERE +STARTED/);
		expect(list.stdout).toContain(`on atl-42-sign-in in worktree main of ${key} (shared)`);
	});

	it("records a linked worktree by Git's name, a clone by its remote, and the latest place wins", async () => {
		const { m, code, git, key, run, file } = await setup();
		git("worktree", "add", "-q", "-b", "atl-42-wt", join(m.root, "wt17"));
		const wt = join(m.root, "wt17");
		const started = success<ExecutionStart>(
			await run(wt, ["execution", "start", "ATL-42", "--json"]),
		);
		expect(started.data.execution.runner).toBeNull();
		expect(started.data.execution.workspace).toMatchObject({
			repository: key,
			branch: "atl-42-wt",
			worktree: "wt17",
			isolation: "worktree",
			source: "checkout",
		});
		expect(file()).not.toContain("runner:");
		expect(file()).not.toContain(m.root);

		// A clone known only by its origin remote.
		const clone = join(m.root, "clone");
		gitIn(m, m.root)("clone", "-q", code, clone);
		const cloned = gitIn(m, clone);
		cloned("remote", "set-url", "origin", "https://github.com/acme/atlas.git");
		cloned("switch", "-q", "-c", "atl-42-clone");
		const posted = success<ExecutionPost>(
			await run(clone, [
				"execution",
				"progress",
				"ATL-42",
				"--summary",
				"Moved",
				"--checkout",
				"--json",
			]),
		);
		expect(posted.data.entry).toMatchObject({ kind: "progress", n: 1 });
		expect(posted.data.execution.workspace).toMatchObject({
			n: 2,
			repository: key,
			branch: "atl-42-clone",
			worktree: "main",
			isolation: "clone",
		});
		expect(file()).toMatch(
			/\n## Workspace 2\n\n- At: [0-9TZ:-]+\n- Repository: [a-z-]+\n- Branch: atl-42-clone\n/,
		);
		expect(file().indexOf("## Workspace 2")).toBeLessThan(file().indexOf("## Progress 1"));
		expect(file()).not.toContain(m.root);
		const shown = success<ExecutionShow>(
			await run(code, ["execution", "show", "ATL-42", "--json"]),
		);
		expect(shown.data.execution.workspace?.isolation).toBe("clone");
		expect(shown.data.entries.map((e) => `${e.kind} ${e.n}`)).toStrictEqual([
			"progress 1",
			"workspace 2",
			"workspace 1",
		]);
	});

	it("writes no Workspace entry outside a work tree, warns on an asked checkout, and takes a told container", async () => {
		const { m, project, run, file } = await setup();
		const loose = m.folder("loose");
		const started = success<ExecutionStart>(
			await run(loose, ["execution", "start", "ATL-42", "--json"]),
		);
		expect(started.data.execution.workspace).toBeNull();
		expect(file()).not.toContain("## Workspace");
		const asked = success<ExecutionPost>(
			await run(loose, [
				"execution",
				"progress",
				"ATL-42",
				"--summary",
				"Here",
				"--checkout",
				"--json",
			]),
		);
		expect(asked.meta.warnings.map((w) => w.code)).toStrictEqual(["execution.no_checkout"]);
		expect(file()).not.toContain("## Workspace");

		const told = success<ExecutionPost>(
			await run(project, [
				"execution",
				"progress",
				"ATL-42",
				"--summary",
				"In the box",
				"--isolation",
				"container",
				"--branch",
				"atl-42-box",
				"--path",
				"src/box.ts",
				"--json",
			]),
		);
		expect(told.data.execution.workspace).toMatchObject({
			repository: null,
			branch: "atl-42-box",
			isolation: "container",
			source: "told",
			paths: ["src/box.ts"],
		});
		expect(file()).toMatch(
			/\n## Workspace 1\n\n- At: [0-9TZ:-]+\n- Branch: atl-42-box\n- Isolation: container\n- Source: told\n\n### Paths\n\n- src\/box\.ts\n\n## Progress 2\n/,
		);
		const both = await run(project, [
			"execution",
			"progress",
			"ATL-42",
			"--summary",
			"x",
			"--checkout",
			"--isolation",
			"vm",
		]);
		expect(both.code).toBe(2);
		const wrong = failed(
			await run(project, [
				"execution",
				"progress",
				"ATL-42",
				"--summary",
				"x",
				"--repository",
				"nope",
				"--json",
			]),
		);
		expect(wrong.error).toMatchObject({ code: "invalid_input" });
	});

	it("takes the runner from the environment, refuses runner flags without --start, and submits with a place", async () => {
		const { m, code, key, run, file } = await setup();
		const claimed = success<IssueClaim>(
			await run(code, ["issue", "claim", "ATL-42", "--start", "--json"], {
				SHIPFR_RUNNER: "ci",
				SHIPFR_RUNNER_INSTANCE: "job-7",
				SHIPFR_RUNNER_CONTROLS: "cancel",
			}),
		);
		expect(claimed.data.execution?.execution.runner).toStrictEqual({
			name: "ci",
			instance: "job-7",
			controls: ["cancel"],
		});
		expect(file()).toContain(
			'\nrunner:\n  name: "ci"\n  instance: "job-7"\n  controls:\n    - "cancel"\n---\n',
		);
		const without = await run(code, ["issue", "claim", "ATL-43", "--runner", "ci"]);
		expect(without.code).toBe(2);
		const bad = await run(code, [
			"execution",
			"start",
			"ATL-43",
			"--runner",
			"ci",
			"--controls",
			"pause",
		]);
		expect(bad.code).toBe(2);
		const badName = failed(
			await run(code, ["execution", "start", "ATL-43", "--runner", "Not Valid", "--json"]),
		);
		// The environment is checked as mcp start checks it, and the error names the variable.
		const badEnv = await run(code, ["execution", "start", "ATL-43"], {
			SHIPFR_RUNNER: "ci",
			SHIPFR_RUNNER_CONTROLS: "pause",
		});
		expect(badEnv.code).toBe(2);
		expect(badEnv.stderr).toContain("SHIPFR_RUNNER_CONTROLS");
		const badEnvName = await run(code, ["execution", "start", "ATL-43"], {
			SHIPFR_RUNNER: "Not Valid",
		});
		expect(badEnvName.code).toBe(2);
		expect(badEnvName.stderr).toContain("SHIPFR_RUNNER is");
		const mixed = await run(code, [
			"execution",
			"start",
			"ATL-43",
			"--runner",
			"ci",
			"--controls",
			"none,cancel",
		]);
		expect(mixed.code).toBe(2);
		expect(badName.error).toMatchObject({
			code: "invalid_input",
			details: { field: "runner.name" },
		});

		const body = join(m.root, "handoff.md");
		writeFileSync(
			body,
			"Signed in.\n\n### Done\n\n- auth\n\n### Remaining\n\n- none\n\n### Next step\n\nSubmit.\n",
		);
		success(await run(code, ["execution", "handoff", "ATL-42", "--body-file", body, "--json"]));
		const context = await run(code, ["issue", "context", "ATL-42"]);
		expect(context.stdout).toContain(
			`\n- Runner: ci job-7, acts on cancel\n- Workspace: on atl-42-sign-in in worktree main of ${key} (shared)\n`,
		);
		const packed = success<IssueContext>(
			await run(code, ["issue", "context", "ATL-42", "--json", "--format", "json"]),
		);
		expect(packed.data.sections?.handoff).toMatchObject({
			runner: { name: "ci", instance: "job-7", controls: ["cancel"] },
			workspace: { repository: key, isolation: "shared" },
		});

		success(await run(code, ["issue", "submit", "ATL-42", "--summary", "Done", "--json"]));
		const text = file();
		expect(text).toMatch(
			/\n## Workspace 2\n\n[^#]*- Isolation: shared\n- Source: checkout\n\n### Paths\n\n- src\/auth\.ts\n\n## Submitted\n/,
		);
		const list = success<ExecutionList>(await run(code, ["execution", "list", "--json"]));
		expect(list.data.executions[0]?.workspace?.repository).toBe(key);
		const issue = success<IssueShow>(await run(code, ["issue", "show", "ATL-42", "--json"]));
		expect(issue.data.execution).toBeNull();
	});
});

describe("MCP: the session's runner and folder (SHIP-335.1)", () => {
	it("names the client as runner with cancel, and reads the given folder", async () => {
		const { m, project, code, key, file } = await setup();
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
		const client = new Client({ name: "Claude Code", version: "0" });
		await client.connect(transport);
		agents.push(client);
		const claimed = (
			await client.callTool({
				name: "issue_claim",
				arguments: { project: "ATL", ref: "ATL-42", start: true, folder: code },
			})
		).structuredContent as unknown as Envelope<IssueClaim>;
		expect(claimed).toMatchObject({
			ok: true,
			data: {
				execution: {
					execution: {
						runner: { name: "claude-code", instance: null, controls: ["cancel"] },
						workspace: { repository: key, worktree: "main", isolation: "shared" },
					},
				},
			},
		});
		expect(file()).toContain(
			'\nrunner:\n  name: "claude-code"\n  controls:\n    - "cancel"\n---\n',
		);
		expect(file()).not.toContain(code);
		const relative = (
			await client.callTool({
				name: "execution_progress",
				arguments: { project: "ATL", ref: "ATL-42", summary: "x", checkout: true, folder: "code" },
			})
		).structuredContent as unknown as Envelope<ExecutionPost>;
		expect(relative).toMatchObject({ ok: false, error: { code: "invalid_input" } });
	});

	it("takes SHIPFR_RUNNER from the server's environment", async () => {
		const { m, project } = await setup();
		const env = childEnv({
			PATH: process.env.PATH ?? "",
			HOME: m.home,
			SHIPFR_HOME: m.data,
			NO_COLOR: "1",
			SHIPFR_RUNNER: "herdr",
			SHIPFR_RUNNER_CONTROLS: "cancel,retry",
		});
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start", "--actor", "ship-cl"],
			cwd: project,
			env,
			stderr: "pipe",
		});
		const client = new Client({ name: "codex", version: "0" });
		await client.connect(transport);
		agents.push(client);
		const next = (
			await client.callTool({
				name: "issue_next",
				arguments: { project: "ATL", claim: true, start: true },
			})
		).structuredContent as unknown as Envelope<{
			execution: { execution: ExecutionShow["execution"] } | null;
		}>;
		expect(next).toMatchObject({
			ok: true,
			data: {
				execution: { execution: { runner: { name: "herdr", controls: ["cancel", "retry"] } } },
			},
		});
		expect(shipfr(["execution", "list"], project, m).stdout).toContain("ATL-");
	});

	it("refuses to start MCP with a bad runner in the environment, naming the variable", async () => {
		const { m, project } = await setup();
		for (const [env, named] of [
			[{ SHIPFR_RUNNER: "Herdr" }, "SHIPFR_RUNNER is"],
			[{ SHIPFR_RUNNER: "herdr", SHIPFR_RUNNER_CONTROLS: "pause" }, "SHIPFR_RUNNER_CONTROLS"],
		] as const) {
			const out = shipfr(["mcp", "start", "--actor", "ship-cl"], project, m, env);
			expect(out.code).toBe(2);
			expect(out.stderr).toContain(named);
		}
	});
});
