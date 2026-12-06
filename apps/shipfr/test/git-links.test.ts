import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { ActivityList, Envelope, GitLinkAdd, GitLinkList, IssueShow } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { failed, machine, success } from "./harness.ts";
import { bin, shipfr } from "./service-harness.ts";

// SHIP-331.1, ADR 0028: Git links recorded as told, one file each in .shipfr/git-links/, from the CLI and MCP, read
// by issue show and issue links, offline, outside Git and with no git on PATH.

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
		expect(shipfr(["project", "add"], project, m, env).code).toBe(0);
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
		expect(added.code).toBe(0);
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
			env: { PATH: process.env.PATH ?? "", HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1" },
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
