import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	BundleImportReport,
	Envelope,
	IssueCreate,
	IssueEdit,
	IssueList,
	IssueShow,
	NextIssue,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { bin, shipfr } from "./service-harness.ts";

// ADR 0029, The agent delegate (calls 7 and 8): from the binary as people and agents run it. The CLI and MCP set and
// clear `delegate` byte for byte, the list and show put it beside the assignee, a claim by another agent says so, and
// issue_next from a session started with --agent skips issues delegated to another profile.

type M = ReturnType<typeof machine>;
type W = { m: M; atlas: string };

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

function cli<T>(w: W, args: readonly string[]): Envelope<T> {
	const run = shipfr([...args, "--json"], w.atlas, w.m, { SHIPFR_ACTOR: "dana" });
	return JSON.parse(run.stdout) as Envelope<T>;
}

function human(w: W, args: readonly string[]): string {
	const run = shipfr(args, w.atlas, w.m, { SHIPFR_ACTOR: "dana" });
	expect(run.code, run.stderr).toBe(0);
	return run.stdout;
}

async function atlas(): Promise<W> {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	const w = { m, atlas };
	data(cli(w, ["agent", "add", "codex"]));
	data(cli(w, ["agent", "add", "ship-cl"]));
	return w;
}

async function session(w: W, agent: string) {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [bin, "mcp", "start", "--agent", agent, "--actor", "dana"],
		cwd: w.atlas,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: w.m.home,
			SHIPFR_HOME: w.m.data,
			NO_COLOR: "1",
		}),
		stderr: "pipe",
	});
	const client = new Client({ name: "claude-code", version: "0" });
	await client.connect(transport);
	agents.push(client);
	return async <T>(name: string, args: Record<string, unknown>): Promise<Envelope<T>> =>
		(await client.callTool({ name, arguments: args })).structuredContent as unknown as Envelope<T>;
}

describe("the delegate from the CLI (ADR 0029)", () => {
	it("sets, clears and sets it again byte for byte, and shows it beside the assignee", async () => {
		const w = await atlas();
		const created = data(
			cli<IssueCreate>(w, [
				"issue",
				"create",
				"--title",
				"Share a trip",
				"--assignee",
				"dana",
				"--delegate",
				"codex",
			]),
		);
		const ref = created.issue.id ?? "";
		const path = join(w.atlas, created.issue.file);
		const first = readFileSync(path, "utf8");
		expect(first).toContain('assignee: "dana"\ndelegate: "codex"\n---\n');

		const cleared = data(cli<IssueEdit>(w, ["issue", "edit", ref, "--no-delegate"]));
		expect(cleared.changes).toStrictEqual([{ field: "delegate", previous: "codex", value: null }]);
		expect(readFileSync(path, "utf8")).toBe(first.replace('delegate: "codex"', "delegate: null"));
		data(cli(w, ["issue", "edit", ref, "--delegate", "codex"]));
		expect(readFileSync(path, "utf8")).toBe(first);
		data(cli(w, ["issue", "edit", ref, "--clear", "delegate"]));
		data(cli(w, ["issue", "edit", ref, "--delegate", "codex"]));
		expect(readFileSync(path, "utf8")).toBe(first);

		const refused = cli(w, ["issue", "edit", ref, "--delegate", "Codex"]);
		expect(refused.ok ? refused : refused.error).toMatchObject({
			code: "invalid_input",
			details: { field: "delegate" },
		});
		expect(readFileSync(path, "utf8")).toBe(first);

		data(cli(w, ["issue", "create", "--title", "Plain one"]));
		const list = human(w, ["issue", "list"]);
		expect(list).toMatch(/\nID +STATUS +PRIORITY +ASSIGNEE +DELEGATE +TITLE\n/);
		expect(list).toMatch(new RegExp(`\\n${ref} +To Do +- +dana +codex +Share a trip\\n`));
		expect(human(w, ["issue", "list", "--delegate", "codex"])).toMatch(
			/\n1 of \d+ issues \(delegated to codex\)\n/,
		);
		const filtered = data(cli<IssueList>(w, ["issue", "list", "--delegate", "codex"]));
		expect(filtered.issues.map((i) => i.id)).toStrictEqual([ref]);
		expect(human(w, ["issue", "show", ref])).toContain("Assignee  dana\nDelegate  codex\n");
	});
});

describe("the delegate over MCP (ADR 0029)", () => {
	it("issue_edit sets and clears it byte for byte, and issue_list filters by it", async () => {
		const w = await atlas();
		const created = data(cli<IssueCreate>(w, ["issue", "create", "--title", "Share a trip"]));
		const ref = created.issue.id ?? "";
		const path = join(w.atlas, created.issue.file);
		const call = await session(w, "ship-cl");
		const shown = async () => data(await call<IssueShow>("issue_show", { ref })).issue;
		const set = data(
			await call<IssueEdit>("issue_edit", {
				ref,
				delegate: "codex",
				expected_revision: (await shown()).revision,
			}),
		);
		expect(set.issue.delegate).toBe("codex");
		const delegated = readFileSync(path, "utf8");
		expect(delegated).toContain('delegate: "codex"\n---\n');
		data(
			await call("issue_edit", {
				ref,
				delegate: null,
				expected_revision: (await shown()).revision,
			}),
		);
		expect(readFileSync(path, "utf8")).toBe(delegated.replace('"codex"', "null"));
		data(
			await call("issue_edit", {
				ref,
				delegate: "codex",
				expected_revision: (await shown()).revision,
			}),
		);
		expect(readFileSync(path, "utf8")).toBe(delegated);
		const listed = data(await call<IssueList>("issue_list", { delegate: ["codex"] }));
		expect(listed.issues.map((i) => [i.id, i.assignee, i.delegate])).toStrictEqual([
			[ref, null, "codex"],
		]);
	});

	it("issue_next from a session with a profile skips issues delegated to another, and a claim says whose it is", async () => {
		const w = await atlas();
		const codexWork = data(
			cli<IssueCreate>(w, [
				"issue",
				"create",
				"--title",
				"Codex's work",
				"--priority",
				"urgent",
				"--assignee",
				"dana",
				"--delegate",
				"codex",
			]),
		).issue.id;
		// Urgent, codex's issue comes first in the ready work: without a profile, the CLI's issue next gives it.
		expect(data(cli<NextIssue>(w, ["issue", "next"])).issue?.id).toBe(codexWork);
		const call = await session(w, "ship-cl");
		const peek = data(await call<NextIssue>("issue_next", {}));
		expect(peek.issue?.id).not.toBe(codexWork);
		const taken = data(
			await call<NextIssue>("issue_next", { claim: true, idempotency_key: "n-1" }),
		);
		expect(taken.issue?.id).toBe(peek.issue?.id);
		// A session started as codex takes it.
		const codex = await session(w, "codex");
		expect(data(await codex<NextIssue>("issue_next", {})).issue?.id).toBe(codexWork);

		// ship-cl claims codex's issue anyway: show and the list say it is not the delegate.
		data(await call("issue_claim", { ref: codexWork }));
		expect(human(w, ["issue", "show", codexWork ?? ""])).toMatch(
			/Claimed by +dana \(mcp claude-code, agent ship-cl\) until .*, not the delegate \(codex\)\n/,
		);
		expect(human(w, ["issue", "list"])).toContain("claimed by dana, not the delegate");
	});
});

describe("the delegate in a bundle (ADR 0029)", () => {
	/** Imports `bundle` into the project at `root`: the config, a dry run, then the apply at their revisions. */
	function load(w: W, root: string, bundle: string): BundleImportReport {
		const at = { ...w, atlas: root };
		data(cli(at, ["import", "bundle", bundle, "--init"]));
		const report = data(cli<BundleImportReport>(at, ["import", "bundle", bundle, "--dry-run"]));
		expect(report.valid).toBe(true);
		data(
			cli(at, [
				"import",
				"bundle",
				bundle,
				"--apply",
				"--source-revision",
				report.source.revision,
				"--config-revision",
				report.config.revision,
			]),
		);
		return report;
	}

	/** A new, empty project in the home, for an import that writes from scratch. */
	async function empty(w: W, key: string, name: string): Promise<string> {
		expect((await w.m.run(["project", "create", key, "--name", name])).code).toBe(0);
		return join(w.m.home, "ShipFR", name.toLowerCase());
	}

	function issueFile(root: string, id: string): string {
		const issues = join(root, ".shipfr", "issues");
		const name = readdirSync(issues).find((file) => file.startsWith(`${id}-`)) ?? "";
		return readFileSync(join(issues, name), "utf8");
	}

	it("exports it in its own slot, imports it as the key, and issue_next still skips it for another profile", async () => {
		const w = await atlas();
		data(
			cli<IssueCreate>(w, [
				"issue",
				"create",
				"--title",
				"Codex's work",
				"--priority",
				"urgent",
				"--assignee",
				"dana",
				"--delegate",
				"codex",
			]),
		);
		mkdirSync(join(w.m.home, "out"));
		const bundle = join(w.m.home, "out", "bundle.jsonl");
		data(cli(w, ["export", "bundle", "--output", bundle]));
		const line = readFileSync(bundle, "utf8")
			.split("\n")
			.find((text) => text.includes('"Codex\'s work"'));
		const record = JSON.parse(line ?? "{}") as Record<string, unknown>;
		expect(record.delegate).toBe("codex");
		expect(record.fields).toBeUndefined();

		const ops = await empty(w, "OPS", "Ops");
		const report = load(w, ops, bundle);
		expect(report.fields).toContainEqual(
			expect.objectContaining({ kind: "issue", from: "delegate", to: "delegate", kept: "exact" }),
		);
		const copy = data(
			cli<IssueList>({ ...w, atlas: ops }, ["issue", "list", "--delegate", "codex"]),
		);
		expect(copy.issues.map((issue) => issue.title)).toStrictEqual(["Codex's work"]);
		const id = copy.issues[0]?.id as string;
		const text = issueFile(ops, id);
		expect(text).toMatch(/^delegate: "codex"$/m);
		expect(text).not.toMatch(/^\s+delegate:/m);

		// Urgent, it comes first in the imported project's ready work: a session started as ship-cl skips it, and one
		// started as codex takes it.
		const call = await session({ ...w, atlas: ops }, "ship-cl");
		expect(data(await call<NextIssue>("issue_next", {})).issue?.id).not.toBe(id);
		const codex = await session({ ...w, atlas: ops }, "codex");
		expect(data(await codex<NextIssue>("issue_next", {})).issue?.id).toBe(id);
	});

	it("keeps a delegate that isn't an agent profile's name in the extension, and a bundle without one imports as before", async () => {
		const w = await atlas();
		mkdirSync(join(w.m.home, "out"));
		const bundle = join(w.m.home, "out", "linear.jsonl");
		writeFileSync(
			bundle,
			[
				'{"shipfr_import":1,"source":{"name":"linear"},"statuses":[{"name":"Todo","category":"unstarted"}]}',
				'{"kind":"issue","id":"a1","title":"Named by the source","status":"Todo","delegate":"Codex Agent"}',
				'{"kind":"issue","id":"a2","title":"No delegate","status":"Todo"}',
				"",
			].join("\n"),
		);
		const lin = await empty(w, "LIN", "Lin");
		const at = { ...w, atlas: lin };
		const report = load(w, lin, bundle);
		expect(report.fields).toContainEqual(
			expect.objectContaining({
				kind: "issue",
				from: "delegate",
				to: "extensions.linear.delegate",
				kept: "extension",
				records: 1,
			}),
		);
		const list = data(cli<IssueList>(at, ["issue", "list"])).issues;
		const named = list.find((issue) => issue.title === "Named by the source");
		const plain = list.find((issue) => issue.title === "No delegate");
		expect(named?.delegate).toBeNull();
		expect(plain?.delegate).toBeNull();
		const text = issueFile(lin, named?.id as string);
		expect(text).not.toMatch(/^delegate:/m);
		expect(text).toContain("Codex Agent");
		expect(issueFile(lin, plain?.id as string)).not.toMatch(/^\s*delegate:/m);
	});
});
