import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Envelope, IssueEdit, IssueShow } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { bin, shipfr, startService } from "./service-harness.ts";

// SHIP-271.3 (SHIP-76, SHIP-77, ADR 0001 Dependencies): issue dep add and remove from the CLI and MCP, and issue show
// listing both directions, the binary as people run it.

type M = ReturnType<typeof machine>;

const ISSUES = join(".shipfr", "issues");
const ATL_43 = join(ISSUES, "ATL-43-show-trip-dates-in-the-header.md");
const UID_42 = "019b3fa1-2ce8-7000-8000-000000000042";
const UID_43 = "019b3fa1-2ce8-7000-8000-000000000043";

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

async function registered(): Promise<{ m: M; atlas: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	await m.run(["project", "add"], atlas);
	return { m, atlas };
}

function cli<T>(
	w: { m: M; atlas: string },
	args: readonly string[],
): { code: number; envelope: Envelope<T> } {
	const run = shipfr([...args, "--json"], w.atlas, w.m, { SHIPFR_ACTOR: "dana" });
	return { code: run.code ?? -1, envelope: JSON.parse(run.stdout) as Envelope<T> };
}

function human(w: { m: M; atlas: string }, args: readonly string[]): string {
	const run = shipfr(args, w.atlas, w.m, { SHIPFR_ACTOR: "dana" });
	expect(run.code, run.stderr).toBe(0);
	return run.stdout;
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

function errorOf(envelope: Envelope<unknown>) {
	if (envelope.ok) throw new Error(`expected a failure: ${JSON.stringify(envelope.data)}`);
	return envelope.error;
}

async function mcp(w: { m: M; atlas: string }, actor: string): Promise<Client> {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [bin, "mcp", "start", "--actor", actor],
		cwd: w.atlas,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: w.m.home,
			SHIPFR_HOME: w.m.data,
			NO_COLOR: "1",
		}),
		stderr: "pipe",
	});
	const client = new Client({ name: actor, version: "0" });
	await client.connect(transport);
	agents.push(client);
	return client;
}

async function tool<T>(
	client: Client,
	name: string,
	args: Record<string, unknown>,
): Promise<Envelope<T>> {
	const result = await client.callTool({ name, arguments: args });
	return result.structuredContent as unknown as Envelope<T>;
}

describe("issue dep from a project folder", () => {
	it("adds the UID before the closing ---, refuses a cycle and another project, and removes it", async () => {
		const w = await registered();
		const file = join(w.atlas, ATL_43);
		const before = readFileSync(file, "utf8");
		const close = before.indexOf("\n---\n", 4) + 1;

		const added = cli<IssueEdit>(w, ["issue", "dep", "add", "ATL-43", "atl-42"]);
		expect(added.code).toBe(0);
		expect(added.envelope.command).toBe("issue.dep.add");
		expect(data(added.envelope).dependencies?.changed.map((b) => b.id)).toStrictEqual(["ATL-42"]);
		const after = readFileSync(file, "utf8");
		expect(after).toBe(`${before.slice(0, close)}blocked_by: [${UID_42}]\n${before.slice(close)}`);

		// issue show lists both directions: ATL-42 waits on ATL-31 (the fixture) and blocks ATL-43.
		const show = human(w, ["issue", "show", "ATL-42"]);
		expect(show).toMatch(/\nWaits on +ATL-31 {2}Design the session flow {2}\(In Progress\)\n/);
		expect(show).toMatch(/\nBlocks +ATL-43 {2}Show trip dates in the header {2}\(To Do\)\n/);
		const shown = data(cli<IssueShow>(w, ["issue", "show", "ATL-42"]).envelope);
		expect(shown.blocks).toStrictEqual([
			{
				uid: UID_43,
				resolved: true,
				id: "ATL-43",
				title: "Show trip dates in the header",
				status: "todo",
			},
		]);

		// The same again changes nothing and says so.
		expect(human(w, ["issue", "dep", "add", "ATL-43", "ATL-42"])).toContain(
			"ATL-43 already waits on ATL-42; nothing to change.\nNothing written.\n",
		);

		// ATL-31 waiting on ATL-43 would close ATL-31 → ATL-43 → ATL-42 → ATL-31.
		const atl31 = join(w.atlas, ISSUES, "ATL-31-design-the-session-flow.md");
		const before31 = readFileSync(atl31, "utf8");
		const cycle = cli(w, ["issue", "dep", "add", "ATL-31", "ATL-43"]);
		expect(cycle.code).toBe(4);
		expect(errorOf(cycle.envelope)).toMatchObject({
			code: "dependency.cycle",
			message:
				"ATL-31 can't wait on ATL-43: that would make a cycle, ATL-31 → ATL-43 → ATL-42 → ATL-31. Nothing was written.",
		});
		const self = cli(w, ["issue", "dep", "add", "ATL-31", "ATL-31"]);
		expect(errorOf(self.envelope).code).toBe("dependency.cycle");
		const other = cli(w, ["issue", "dep", "add", "ATL-31", "WEB-1"]);
		expect(other.code).toBe(2);
		expect(errorOf(other.envelope)).toMatchObject({ code: "dependency.cross_project" });
		expect(errorOf(other.envelope).message).toContain("no registered project has the key WEB");
		expect(readFileSync(atl31, "utf8")).toBe(before31);

		const removed = cli<IssueEdit>(w, ["issue", "dep", "remove", "ATL-43", "ATL-42"]);
		expect(removed.code).toBe(0);
		expect(readFileSync(file, "utf8")).toBe(
			`${before.slice(0, close)}blocked_by: null\n${before.slice(close)}`,
		);
		expect(human(w, ["issue", "dep", "remove", "ATL-43", "ATL-42"])).toContain(
			"ATL-43 doesn't wait on ATL-42; nothing to change.",
		);
		expect(human(w, ["issue", "show", "ATL-42"])).not.toContain("Blocks");
	});
});

describe("issue_dep_add and issue_dep_remove over MCP", () => {
	it("change only blocked_by under the revision check, with no claim, and issue_show lists blocks", async () => {
		const w = await registered();
		await startService(w.m);
		const file = join(w.atlas, ATL_43);
		const before = readFileSync(file, "utf8");
		const a = await mcp(w, "agent-a");
		const b = await mcp(w, "agent-b");
		// A claim on the issue doesn't fence its dependencies (decision-28).
		data(await tool(a, "issue_claim", { ref: "ATL-43" }));
		const revision = async (): Promise<string> =>
			data(await tool<IssueShow>(b, "issue_show", { ref: "ATL-43" })).issue.revision ?? "";

		const stale = errorOf(
			await tool(b, "issue_dep_add", {
				ref: "ATL-43",
				on: ["ATL-42"],
				expected_revision: `sha256:${"0".repeat(64)}`,
			}),
		);
		expect(stale.code).toBe("conflict.stale_revision");
		const added = data(
			await tool<IssueEdit>(b, "issue_dep_add", {
				ref: "ATL-43",
				on: ["ATL-42"],
				expected_revision: await revision(),
			}),
		);
		expect(added.changes).toStrictEqual([{ field: "blocked_by", previous: [], value: [UID_42] }]);
		const shown = data(await tool<IssueShow>(b, "issue_show", { ref: "ATL-42" }));
		expect(shown.blocks.map((x) => x.id)).toStrictEqual(["ATL-43"]);
		expect(shown.blockers.map((x) => x.id)).toStrictEqual(["ATL-31"]);

		const cycle = errorOf(
			await tool(b, "issue_dep_add", {
				ref: "ATL-42",
				on: ["ATL-43"],
				expected_revision: shown.issue.revision,
			}),
		);
		expect(cycle).toMatchObject({
			code: "dependency.cycle",
			details: {
				cycle: [
					{ uid: UID_42, id: "ATL-42" },
					{ uid: UID_43, id: "ATL-43" },
					{ uid: UID_42, id: "ATL-42" },
				],
			},
		});

		const removed = data(
			await tool<IssueEdit>(b, "issue_dep_remove", {
				ref: "ATL-43",
				on: [UID_42],
				expected_revision: await revision(),
			}),
		);
		expect(removed.dependencies?.changed.map((x) => x.id)).toStrictEqual(["ATL-42"]);
		const close = before.indexOf("\n---\n", 4) + 1;
		expect(readFileSync(file, "utf8")).toBe(
			`${before.slice(0, close)}blocked_by: null\n${before.slice(close)}`,
		);
	});
});
