import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	BindingResult,
	Envelope,
	ExecutionShow,
	ExecutionStart,
	IssueShow,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine, success } from "./harness.ts";
import { bin } from "./service-harness.ts";

// SHIP-335.2, ADR 0030: live attempts in linked worktrees of one bound repository, read from real Git, warn when they
// share a changed path or a work tree, in the CLI and over MCP; an ended attempt never does.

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

/** Atlas, bound to a code repository with two linked worktrees, each a commit past main. */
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
	success<BindingResult>(await m.run(["project", "bind", "--project", "ATL", "--json"], code));
	const tree = (name: string, files: string[]): string => {
		const path = join(m.root, name);
		git("worktree", "add", "-q", "-b", `b-${name}`, path);
		const inTree = gitIn(m, path);
		mkdirSync(join(path, "src"), { recursive: true });
		for (const file of files) writeFileSync(join(path, file), name);
		inTree("add", "-A");
		inTree("commit", "-q", "-m", name);
		return path;
	};
	const run = (actor: string, cwd: string, args: readonly string[]) =>
		m.runWith(
			{ PATH: process.env.PATH ?? "", SHIPFR_ACTOR: actor },
			[...args, "--project", "ATL"],
			cwd,
		);
	return { m, project, tree, run };
}

const codes = (envelope: { meta?: { warnings?: readonly { code: string }[] } }): string[] =>
	(envelope.meta?.warnings ?? []).map((warning) => warning.code);

describe("overlap between live attempts (SHIP-335.2)", () => {
	it("warns both attempts that change one path, and two in one work tree, until one ends", async () => {
		const { m, project, tree, run } = await setup();
		const wt17 = tree("wt17", ["src/auth.ts", "src/shared.ts"]);
		const wt18 = tree("wt18", ["src/shared.ts", "src/dates.ts"]);
		const first = success<ExecutionStart>(
			await run("dana", wt17, ["execution", "start", "ATL-42", "--json"]),
		);
		expect(codes(first)).toStrictEqual([]);
		const second = success<ExecutionStart>(
			await run("eli", wt18, ["execution", "start", "ATL-43", "--json"]),
		);
		expect(second.meta?.warnings).toMatchObject([
			{
				code: "execution.overlap",
				details: {
					execution: { id: "ATL-42-e1" },
					issue: { id: "ATL-42" },
					paths: ["src/shared.ts"],
					count: 1,
				},
			},
		]);
		// The other side hears it on every read.
		const shown = success<ExecutionShow>(
			await run("dana", wt17, ["execution", "show", "ATL-42", "--json"]),
		);
		expect(codes(shown)).toStrictEqual(["execution.overlap"]);
		expect(shown.data.execution.worktree_path).toBe(wt17);
		const text = await run("dana", wt17, ["execution", "show", "ATL-42"]);
		expect(text.stdout).toContain("shares src/shared.ts with ATL-43-e1 (ATL-43)");
		expect(text.stdout).toContain(`${wt17} (this machine)`);
		const list = await run("dana", wt17, ["execution", "list"]);
		expect(list.stdout).toContain("OVERLAPS");
		const issue = success<IssueShow>(
			await run("dana", wt17, ["issue", "show", "ATL-43", "--json"]),
		);
		expect(issue.data.execution?.overlaps.map((o) => o.execution.id)).toStrictEqual(["ATL-42-e1"]);
		expect((await run("dana", wt17, ["issue", "show", "ATL-43"])).stdout).toContain(
			"overlaps ATL-42-e1",
		);
		// The file never holds the machine's path.
		expect(readFileSync(join(project, ".shipfr/executions/ATL-42-e1.md"), "utf8")).not.toContain(
			m.root,
		);

		// A third attempt in wt17 shares its work tree.
		const third = success<ExecutionStart>(
			await run("frank", wt17, ["execution", "start", "ATL-41", "--json"]),
		);
		expect(third.meta?.warnings).toMatchObject([
			{ code: "execution.shared_worktree", details: { execution: { id: "ATL-42-e1" } } },
			{ code: "execution.overlap", details: { execution: { id: "ATL-43-e1" } } },
		]);

		// Ended, the first warns no one.
		expect((await run("dana", wt17, ["issue", "release", "ATL-42"])).code).toBe(0);
		const after = success<ExecutionShow>(
			await run("eli", wt18, ["execution", "show", "ATL-43", "--json"]),
		);
		expect(after.data.execution.overlaps.map((o) => o.execution.id)).toStrictEqual(["ATL-41-e1"]);
		const ended = success<ExecutionShow>(
			await run("dana", wt17, ["execution", "show", "ATL-42-e1", "--json"]),
		);
		expect(ended.data.execution.overlaps).toStrictEqual([]);
		expect(codes(ended)).toStrictEqual([]);
	});

	it("warns over MCP, on the claim that recorded the place and on the other side's read", async () => {
		const { m, project, tree } = await setup();
		const wt17 = tree("wt17", ["src/shared.ts"]);
		const wt18 = tree("wt18", ["src/shared.ts"]);
		const connect = async (actor: string): Promise<Client> => {
			const transport = new StdioClientTransport({
				command: process.execPath,
				args: [bin, "mcp", "start", "--actor", actor],
				cwd: project,
				env: childEnv({
					PATH: process.env.PATH ?? "",
					HOME: m.home,
					SHIPFR_HOME: m.data,
					NO_COLOR: "1",
				}),
				stderr: "pipe",
			});
			const client = new Client({ name: "codex", version: "0" });
			await client.connect(transport);
			agents.push(client);
			return client;
		};
		const call = async (client: Client, name: string, args: Record<string, unknown>) =>
			(await client.callTool({ name, arguments: { project: "ATL", ...args } }))
				.structuredContent as unknown as Envelope<unknown>;
		const dana = await connect("dana");
		const eli = await connect("eli");
		const first = await call(dana, "issue_claim", { ref: "ATL-42", start: true, folder: wt17 });
		expect(first.ok && codes(first)).toStrictEqual([]);
		const second = await call(eli, "issue_claim", { ref: "ATL-43", start: true, folder: wt18 });
		expect(second.ok && second.meta?.warnings).toMatchObject([
			{
				code: "execution.overlap",
				details: { execution: { id: "ATL-42-e1" }, paths: ["src/shared.ts"] },
			},
		]);
		const shown = await call(dana, "execution_show", { ref: "ATL-42" });
		expect(shown.ok && codes(shown)).toStrictEqual(["execution.overlap"]);
	});
});
