import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Envelope, IssueEdit, IssueList, IssueShow } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { bin, shipfr, startService } from "./service-harness.ts";

// SHIP-271.2 (SHIP-83, ADR 0012 Blocked): issue block and unblock from the CLI and MCP, the binary as people run it.

type M = ReturnType<typeof machine>;

const ATL_43 = join(".shipfr", "issues", "ATL-43-show-trip-dates-in-the-header.md");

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
	actor = "dana",
): { code: number; envelope: Envelope<T> } {
	const run = shipfr([...args, "--json"], w.atlas, w.m, { SHIPFR_ACTOR: actor });
	return { code: run.code ?? -1, envelope: JSON.parse(run.stdout) as Envelope<T> };
}

function human(w: { m: M; atlas: string }, args: readonly string[]): string {
	const run = shipfr(args, w.atlas, w.m, { SHIPFR_ACTOR: "dana" });
	expect(run.code, run.stderr).toBe(0);
	return run.stdout;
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

function data<T>(envelope: Envelope<T> | { envelope: Envelope<T> }): T {
	const e = "envelope" in envelope ? envelope.envelope : envelope;
	if (!e.ok) throw new Error(JSON.stringify(e.error));
	return e.data;
}

function errorOf(envelope: Envelope<unknown> | { envelope: Envelope<unknown> }) {
	const e = "envelope" in envelope ? envelope.envelope : envelope;
	if (e.ok) throw new Error(`expected a failure: ${JSON.stringify(e.data)}`);
	return e.error;
}

describe("issue block and unblock from a project folder", () => {
	it("blocks with the keys inserted before the closing ---, keeps the status, and unblocks to false and null", async () => {
		const w = await registered();
		const file = join(w.atlas, ATL_43);
		const before = readFileSync(file, "utf8");
		const status = /^status: .*$/m.exec(before)?.[0];

		const blocked = cli<IssueEdit>(w, [
			"issue",
			"block",
			"ATL-43",
			"--type",
			"decision",
			"--reason",
			"Which date format?",
			"--next",
			"Dana picks one",
			"--owner",
			"dana",
		]);
		expect(blocked.code).toBe(0);
		expect(blocked.envelope.command).toBe("issue.block");
		const after = readFileSync(file, "utf8");
		const inserted = [
			"blocked: true",
			"blocked_type: decision",
			'blocked_reason: "Which date format?"',
			'blocked_owner: "dana"',
			'blocked_next_action: "Dana picks one"',
			"",
		].join("\n");
		const close = before.indexOf("\n---\n", 4) + 1;
		expect(after).toBe(`${before.slice(0, close)}${inserted}${before.slice(close)}`);
		expect(after).toContain(`${status}\n`);

		// Lists, issue show and the filter show the type, note, owner and next action.
		const list = human(w, ["issue", "list", "--blocked"]);
		expect(list).toContain("ATL-43  Decision: Which date format?");
		expect(list).toContain("Next: Dana picks one by dana");
		expect(list).not.toContain("ATL-41");
		const listed = data(cli<IssueList>(w, ["issue", "list", "--blocked"]).envelope);
		expect(listed.blocked_filter).toBe(true);
		expect(listed.issues.map((issue) => issue.id)).toStrictEqual(["ATL-42", "ATL-43"]);
		const show = human(w, ["issue", "show", "ATL-43"]);
		expect(show).toMatch(/Blocked +Decision: Which date format\?\n/);
		expect(show).toMatch(/Next action +Dana picks one\n/);
		expect(show).toMatch(/Next by +dana\n/);
		// A v1 blocked issue without a type.
		expect(human(w, ["issue", "show", "ATL-42"])).toMatch(
			/Blocked +Type unspecified: Waiting for the session design review\n/,
		);

		const unblocked = cli<IssueEdit>(w, ["issue", "unblock", "ATL-43"]);
		expect(unblocked.code).toBe(0);
		expect(unblocked.envelope.command).toBe("issue.unblock");
		const cleared = readFileSync(file, "utf8");
		expect(cleared).toBe(
			`${before.slice(0, close)}${[
				"blocked: false",
				"blocked_type: null",
				"blocked_reason: null",
				"blocked_owner: null",
				"blocked_next_action: null",
				"",
			].join("\n")}${before.slice(close)}`,
		);
		expect(human(w, ["issue", "unblock", "ATL-43"])).toContain(
			"ATL-43 isn't blocked; nothing written.",
		);
		expect(human(w, ["issue", "show", "ATL-43"])).not.toContain("Blocked");
	});

	it("refuses a type outside the five with invalid_input, and missing options as usage", async () => {
		const w = await registered();
		const before = readFileSync(join(w.atlas, ATL_43), "utf8");
		const bad = cli(w, [
			"issue",
			"block",
			"ATL-43",
			"--type",
			"waiting",
			"--reason",
			"r",
			"--next",
			"n",
		]);
		expect(bad.code).toBe(2);
		expect(errorOf(bad.envelope)).toMatchObject({
			code: "invalid_input",
			details: { allowed: ["prerequisite", "decision", "environment", "external", "conflict"] },
		});
		const missing = cli(w, ["issue", "block", "ATL-43", "--type", "decision"]);
		expect(missing.code).toBe(2);
		expect(errorOf(missing.envelope).message).toContain("--reason, --next");
		expect(readFileSync(join(w.atlas, ATL_43), "utf8")).toBe(before);
	});
});

describe("on a claimed issue only the live holder blocks or unblocks it", () => {
	it("from MCP and the CLI", async () => {
		const w = await registered();
		await startService(w.m);
		const file = join(w.atlas, ATL_43);
		const a = await mcp(w, "agent-a");
		const b = await mcp(w, "agent-b");
		data(await tool(a, "issue_claim", { ref: "ATL-43" }));
		const revision = async (): Promise<string> =>
			data(await tool<IssueShow>(a, "issue_show", { ref: "ATL-43" })).issue.revision ?? "";
		const block = {
			ref: "ATL-43",
			type: "environment",
			reason: "No staging credentials",
			next_action: "Ops issues a key",
		};
		const before = readFileSync(file, "utf8");

		// Another MCP session and a CLI actor are refused; nothing is written.
		const other = errorOf(
			await tool(b, "issue_block", { ...block, expected_revision: await revision() }),
		);
		expect(other).toMatchObject({
			code: "conflict.claim_held",
			details: {
				actor: "agent-a",
				fields: ["blocked", "blocked_type", "blocked_reason", "blocked_next_action"],
			},
		});
		const fromCli = cli(
			w,
			["issue", "block", "ATL-43", "--type", "decision", "--reason", "r", "--next", "n"],
			"agent-c",
		);
		expect(fromCli.code).toBe(4);
		expect(errorOf(fromCli.envelope).code).toBe("conflict.claim_held");
		expect(readFileSync(file, "utf8")).toBe(before);

		// The holder blocks it over MCP, keeping its status.
		const blocked = data(
			await tool<IssueEdit>(a, "issue_block", {
				...block,
				owner: "ops",
				expected_revision: await revision(),
			}),
		);
		expect(blocked.issue).toMatchObject({
			blocked: true,
			blocked_type: "environment",
			blocked_reason: "No staging credentials",
			blocked_owner: "ops",
			blocked_next_action: "Ops issues a key",
			status: blocked.previous_status,
		});
		const listed = data(await tool<IssueList>(a, "issue_list", { blocked: true }));
		expect(listed.issues.map((issue) => issue.id)).toStrictEqual(["ATL-42", "ATL-43"]);

		// Unblocking is fenced too: B and a CLI actor are refused, the holder isn't.
		expect(
			errorOf(
				await tool(b, "issue_unblock", { ref: "ATL-43", expected_revision: await revision() }),
			).code,
		).toBe("conflict.claim_held");
		expect(cli(w, ["issue", "unblock", "ATL-43"], "agent-c").code).toBe(4);
		const unblocked = data(
			await tool<IssueEdit>(a, "issue_unblock", {
				ref: "ATL-43",
				expected_revision: await revision(),
			}),
		);
		expect(unblocked.issue.blocked).toBe(false);
		data(await tool(a, "issue_release", { ref: "ATL-43" }));

		// A CLI actor that holds the claim blocks and unblocks it; the MCP session, whose claim it released, can't.
		expect(cli(w, ["issue", "claim", "ATL-43"], "agent-c").code).toBe(0);
		expect(
			errorOf(await tool(a, "issue_block", { ...block, expected_revision: await revision() })).code,
		).toBe("conflict.claim_lost");
		expect(
			cli(
				w,
				["issue", "block", "ATL-43", "--type", "external", "--reason", "r", "--next", "n"],
				"agent-c",
			).code,
		).toBe(0);
		expect(cli(w, ["issue", "unblock", "ATL-43"], "agent-c").code).toBe(0);
		expect(readFileSync(file, "utf8")).toContain("blocked: false\n");
	});
});
