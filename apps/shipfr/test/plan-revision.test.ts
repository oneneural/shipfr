import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Envelope, IssueContext, IssueEdit, IssueShow } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine, revisionIn, success } from "./harness.ts";
import { bin, startService } from "./service-harness.ts";

// SHIP-329.1 (ADR 0026): the plan's revision, from the CLI and MCP, the binary as people and agents run it.

type M = ReturnType<typeof machine>;

const ATL_42 = join(".shipfr", "issues", "ATL-42-add-email-sign-in.md");

/** A plan text's revision by ADR 0026's rule, worked out here independently of ShipFR. */
const sha = (text: string): string =>
	`sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
const short = (revision: string): string => revision.slice(0, "sha256:".length + 12);

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

async function registered(): Promise<{ m: M; atlas: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	return { m, atlas };
}

describe("the plan's revision from the CLI", () => {
	it("issue show, issue note and context show it, and only a real edit of the plan changes it", async () => {
		const { m, atlas } = await registered();
		const file = join(atlas, ATL_42);

		const none = await m.run(["issue", "show", "ATL-42"], atlas);
		expect(none.code, none.stderr).toBe(0);
		expect(none.stdout).toMatch(/\nPlan +none\n/);
		expect(
			success<IssueShow>(await m.run(["issue", "show", "ATL-42", "--json"], atlas)).data.issue.plan,
		).toBeNull();

		const read = await revisionIn(m, "issue", "ATL-42", atlas);
		const set = await m.run(
			[
				"issue",
				"note",
				"ATL-42",
				"--section",
				"plan",
				"--set",
				"--body-file",
				"-",
				"--expected-revision",
				read,
			],
			atlas,
			undefined,
			"1. Send the code.\n2. Check it.\n",
		);
		expect(set.code, set.stderr).toBe(0);
		const first = sha("1. Send the code.\n2. Check it.");
		expect(set.stdout).toMatch(new RegExp(`\\nPlan +${short(first)}\\n`));

		const shown = success<IssueShow>(
			await m.run(["issue", "show", "ATL-42", "--json"], atlas),
		).data;
		const line = readFileSync(file, "utf8").split("\n").indexOf("## Plan") + 1;
		expect(shown.issue.plan).toEqual({ revision: first, section: "Plan", line });
		const text = await m.run(["issue", "show", "ATL-42"], atlas);
		expect(text.stdout).toMatch(
			new RegExp(`\\nPlan +${short(first)}  \\(## Plan, line ${line}\\)\\n`),
		);

		// A note elsewhere answers the plan's revision in --json, unchanged, and doesn't print it.
		const noted = await m.run(
			["issue", "note", "ATL-42", "--body-file", "-", "--actor", "dana", "--json"],
			atlas,
			undefined,
			"Elsewhere.\n",
		);
		expect(success<IssueEdit>(noted).data.section?.plan_revision).toBe(first);
		const notedText = await m.run(
			["issue", "note", "ATL-42", "--body-file", "-", "--actor", "dana"],
			atlas,
			undefined,
			"Again.\n",
		);
		expect(notedText.stdout).not.toMatch(/\nPlan /);

		// The context pack names it, in both forms.
		const pack = success<IssueContext>(await m.run(["context", "ATL-42", "--json"], atlas)).data;
		expect(pack.markdown).toContain(`\n- Plan: ${first}\n`);
		const json = success<IssueContext>(
			await m.run(["context", "ATL-42", "--json", "--format", "json"], atlas),
		).data;
		expect(json.sections?.issue.plan_revision).toBe(first);

		// By hand: CRLF line endings and blank lines around the plan keep it; a changed word doesn't.
		const lf = readFileSync(file, "utf8");
		writeFileSync(
			file,
			lf.replace("2. Check it.\n", "2. Check it.\n\n\n").replaceAll("\n", "\r\n"),
		);
		const kept = success<IssueShow>(await m.run(["issue", "show", "ATL-42", "--json"], atlas)).data;
		expect(kept.issue.plan?.revision).toBe(first);
		writeFileSync(file, lf.replace("Check it.", "Check it twice."));
		const changed = success<IssueShow>(
			await m.run(["issue", "show", "ATL-42", "--json"], atlas),
		).data;
		expect(changed.issue.plan?.revision).toBe(sha("1. Send the code.\n2. Check it twice."));
	});
});

async function mcp(m: M, cwd: string, actor: string): Promise<Client> {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [bin, "mcp", "start", "--actor", actor],
		cwd,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: m.home,
			SHIPFR_HOME: m.data,
			NO_COLOR: "1",
		}),
		stderr: "pipe",
	});
	const client = new Client({ name: actor, version: "0" });
	await client.connect(transport);
	agents.push(client);
	return client;
}

async function tool<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
	const result = await client.callTool({ name, arguments: args });
	const envelope = result.structuredContent as unknown as Envelope<T>;
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

describe("the plan's revision from MCP", () => {
	it("issue_show, issue_section and issue_context give it through the service", async () => {
		const { m, atlas } = await registered();
		await startService(m);
		const agent = await mcp(m, atlas, "ship-cl52");

		expect((await tool<IssueShow>(agent, "issue_show", { ref: "ATL-42" })).issue.plan).toBeNull();
		const appended = await tool<IssueEdit>(agent, "issue_section", {
			ref: "ATL-42",
			section: "plan",
			mode: "append",
			text: "Do the thing.",
		});
		const entry = appended.section?.entry ?? "";
		expect(entry).toMatch(/^\d{4}-\d{2}-\d{2} ship-cl52: Do the thing\.$/);
		expect(appended.section?.plan_revision).toBe(sha(entry));

		const shown = await tool<IssueShow>(agent, "issue_show", { ref: "ATL-42" });
		expect(shown.issue.plan).toMatchObject({ revision: sha(entry), section: "Plan" });
		const pack = await tool<IssueContext>(agent, "issue_context", { ref: "ATL-42" });
		expect(pack.markdown).toContain(`\n- Plan: ${sha(entry)}\n`);
	});
});
