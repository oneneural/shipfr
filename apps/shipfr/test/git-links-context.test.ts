import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	ArchiveExport,
	Envelope,
	EvidenceAdd,
	EvidenceList,
	GitLinkAdd,
	IssueContext,
	IssueCreate,
	IssueShow,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine, success } from "./harness.ts";
import { bin } from "./service-harness.ts";

// SHIP-331.5, ADR 0028: an issue's Git links in the context pack, and an evidence record's commit set beside the head
// the issue's branch was linked at, informational only, in the CLI and MCP; the export carries the link files.

type M = ReturnType<typeof machine>;

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

/** A code repository outside the project, on a branch one commit past main, as a clone leaves origin. */
function codeRepository(m: M): { code: string; git: (...args: string[]) => string } {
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
	git("switch", "-q", "-c", "atl-share");
	commit(code, git, "share.ts");
	return { code, git };
}

function commit(code: string, git: (...args: string[]) => string, name: string): string {
	mkdirSync(join(code, "src"), { recursive: true });
	writeFileSync(join(code, "src", name), name);
	git("add", "-A");
	git("commit", "-q", "-m", `Add ${name}`);
	return git("rev-parse", "HEAD");
}

describe("Git links in the context pack and beside evidence (SHIP-331.5)", () => {
	it("shows evidence made at another commit beside the head the branch was linked at, in every CLI read and MCP, and packs the links", async () => {
		const m = machine();
		const project = m.project("atlas");
		expect((await m.run(["project", "add"], project)).code).toBe(0);
		const { code, git } = codeRepository(m);
		const env = { PATH: process.env.PATH ?? "", SHIPFR_ACTOR: "dana" };
		const inCode = (args: readonly string[], actor = "dana") =>
			m.runWith({ ...env, SHIPFR_ACTOR: actor }, [...args, "--project", "ATL"], code);
		// The code repository is bound to the project, so every read finds it whatever its folder.
		expect((await inCode(["project", "bind"])).code).toBe(0);
		const ref = success<IssueCreate>(
			await inCode([
				"issue",
				"create",
				"--title",
				"Share a trip by link",
				"--ac",
				"A signed-out visitor opens the link",
				"--json",
			]),
		).data.issue.id as string;

		// Evidence made at the head the branch link records: the same commit, so nothing more is said.
		const first = git("rev-parse", "HEAD");
		success<GitLinkAdd>(await inCode(["issue", "link", ref, "--checkout", "--json"]));
		const added = success<EvidenceAdd>(
			await inCode(
				[
					"issue",
					"evidence",
					ref,
					"--ac",
					"1",
					"--passed",
					"--source",
					"pnpm test",
					"--commit",
					first.slice(0, 7),
					"--json",
				],
				"ci",
			),
		);
		expect(added.data.evidence.commit_check).toMatchObject({ link: `${ref}-g1`, same: true });
		expect(added.data.criteria[0]?.current).not.toHaveProperty("commit_check");

		// The branch is linked again at a new commit: the record's commit differs from it, worded without an order.
		const second = commit(code, git, "revoke.ts");
		const relinked = success<GitLinkAdd>(
			await inCode(["issue", "link", ref, "--checkout", "--json"]),
		);
		const key = relinked.data.link.repository;
		expect(key).not.toBe(null);
		const note = `made at ${first.slice(0, 7)}; branch atl-share was linked at ${second.slice(0, 7)}`;
		const check = {
			link: `${ref}-g2`,
			against: "linked_head",
			commit: second,
			same: false,
			text: note,
		};

		const listed = success<EvidenceList>(await inCode(["issue", "evidence", ref, "--json"]));
		expect(listed.data.records[0]?.commit_check).toStrictEqual(check);
		expect(listed.data.criteria[0]).toMatchObject({
			current: { id: `${ref}-ev1`, commit_check: check },
			stale: [],
		});
		const text = await inCode(["issue", "evidence", ref]);
		expect(text.stdout).toContain(`  ${note}\n`);
		expect(text.stdout).toContain(`Commit    ${first.slice(0, 7)} (${note})`);
		const shown = await inCode(["issue", "show", ref]);
		expect(shown.stdout).toMatch(new RegExp(`AC-1 .*${ref}-ev1 +ci +${note}`));
		const json = success<IssueShow>(await inCode(["issue", "show", ref, "--json"]));
		expect(json.data.evidence?.criteria[0]?.current?.commit_check).toStrictEqual(check);

		// The pack lists the current link, newest first, with its proof, and the commit under the criterion.
		const pack = await inCode(["context", ref]);
		expect(pack.code, pack.stderr).toBe(0);
		expect(pack.stdout).toContain(
			`## Git links\n\nA branch is not proof of merge: each line says what is known of the link, and what was told is not checked against a Git host.\n\n- ${ref}-g2 branch atl-share (${key}): head ${second.slice(0, 12)} is present locally, not in origin/main\n`,
		);
		expect(pack.stdout).toContain(`  - Commit: ${note} (informational)\n`);
		// The pack never depends on the caller's folder: the same bytes from the project folder.
		const fromProject = await m.runWith(env, ["context", ref], project);
		expect(fromProject.stdout).toBe(pack.stdout);
		const packed = success<IssueContext>(
			await inCode(["context", ref, "--format", "json", "--json"]),
		);
		expect(packed.data.sections?.git_links).toMatchObject([
			{
				id: `${ref}-g2`,
				kind: "branch",
				target: "branch atl-share",
				repository: key,
				remote: "github.com/acme/atlas",
				proof: `head ${second.slice(0, 12)} is present locally, not in origin/main`,
				source: { kind: "git_link", path: `.shipfr/git-links/${ref}-g2.md`, included: "whole" },
			},
		]);

		// MCP reads the same from the session's folder.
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
		const call = async <T>(name: string, args: Record<string, unknown>): Promise<Envelope<T>> =>
			(await client.callTool({ name, arguments: args }))
				.structuredContent as unknown as Envelope<T>;
		const viaShow = await call<IssueShow>("issue_show", { ref, project: "ATL" });
		expect(viaShow.ok && viaShow.data.evidence?.criteria[0]?.current?.commit_check).toStrictEqual(
			check,
		);
		const viaPack = await call<IssueContext>("issue_context", {
			ref,
			project: "ATL",
			format: "json",
		});
		expect(viaPack.ok && viaPack.data.sections?.git_links?.map((l) => l.id)).toStrictEqual([
			`${ref}-g2`,
		]);
		expect(
			viaPack.ok && viaPack.data.sections?.criteria.acceptance_criteria.items[0]?.evidence,
		).toMatchObject({ current: { commit_check: check } });

		// The export carries the link files with a role of their own.
		const target = join(m.root, "atlas.zip");
		const exported = success<ArchiveExport>(
			await m.run(["export", "archive", "--project", "ATL", "--output", target, "--json"]),
		);
		expect(exported.data.counts).toContainEqual({ role: "git_link", files: 2 });
		const human = await m.run(["export", "archive", "--project", "ATL", "--output", `${target}2`]);
		expect(human.stdout).toContain("2 Git links");
	}, 60_000);
});
