import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Envelope, IssueContext } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { failed, machine, snapshot, success } from "./harness.ts";
import { bin, shipfr, startService } from "./service-harness.ts";

// SHIP-278.3, ADR 0015: `shipfr context <ref>` (and `shipfr issue context`) and MCP `issue_context` give the context
// pack from the files on disk: the ADR's example, byte for byte where the claim is the same; the same bytes in-process,
// through the service and over MCP; budgets refused with their exit codes; and nothing written.

type M = ReturnType<typeof machine>;

const golden = (name: string): string =>
	readFileSync(
		new URL(`../../../packages/markdown/test/fixtures/format-v1-context/${name}`, import.meta.url),
		"utf8",
	);

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

async function registered(): Promise<{ m: M; atlas: string }> {
	const m = machine();
	const atlas = m.project("context", "atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	return { m, atlas };
}

/** A pack's content: from its first section heading to the end. */
function content(markdown: string): string {
	return markdown.slice(markdown.indexOf("\n## Issue\n") + 1);
}

/**
 * The ADR's example as it reads with no claim on ATL-51 and no runtime record of ATL-51-e1: the claim is none and the
 * execution orphaned; every other byte of the content is the ADR's.
 */
function unclaimed(name: string): string {
	return content(golden(name))
		.replace(
			"- Claim: yours, as ship-cl (dana, mcp claude-code), generation 1, until 2026-12-03T14:00:00Z\n",
			"- Claim: none\n",
		)
		.replace(
			"- Submit: to review (Review), refused now: AC-2",
			"- Submit: to review (Review), refused now: it needs your live claim; AC-2",
		)
		.replace(
			"- Execution: ATL-51-e1, running, ship-cl",
			"- Execution: ATL-51-e1, orphaned, ship-cl",
		);
}

describe("shipfr context (in-process)", () => {
	it("prints ADR 0015's pack from the files, the same from issue context, again and as --json", async () => {
		const { m, atlas } = await registered();
		const before = snapshot(atlas);
		const shown = await m.run(["context", "ATL-51"], atlas);
		expect(shown.code).toBe(0);
		expect(content(shown.stdout)).toBe(unclaimed("ATL-51.context.md"));
		expect(shown.stdout).toContain("- Left out: 1\n");
		expect(shown.stderr).toContain("(context.omitted)");
		expect((await m.run(["issue", "context", "atl-51"], atlas)).stdout).toBe(shown.stdout);
		expect((await m.run(["context", "ATL-51"], atlas)).stdout).toBe(shown.stdout);
		const json = success<IssueContext>(await m.run(["context", "ATL-51", "--json"], atlas));
		expect(json.command).toBe("issue.context");
		expect(json.data.markdown).toBe(shown.stdout);
		expect(json.meta.warnings.map((w) => w.code)).toStrictEqual(["context.omitted"]);
		expect(json.meta).not.toHaveProperty("attribution");
		// A read: no project file changed.
		expect(snapshot(atlas)).toStrictEqual(before);
	});

	it("fills a 2048-byte budget by the ADR's order", async () => {
		const { m, atlas } = await registered();
		const small = await m.run(["context", "ATL-51", "--budget", "2048"], atlas);
		expect(small.code).toBe(0);
		expect(content(small.stdout)).toBe(unclaimed("ATL-51.context-2048.md"));
		const json = success<IssueContext>(
			await m.run(["context", "ATL-51", "--budget", "2048", "--json"], atlas),
		);
		expect(json.data.bytes).toBeLessThanOrEqual(2048);
		expect(json.data.omitted.map((o) => [o.ref, o.reason])).toStrictEqual([
			["ATL-51", "budget"],
			["ATL-51-e1 Handoff 1", "budget"],
			["docs/sharing.md", "budget"],
			["docs/email-style.md", "unresolved"],
		]);
	});

	it("gives the structured sections with --format json", async () => {
		const { m, atlas } = await registered();
		const markdown = success<IssueContext>(await m.run(["context", "ATL-51", "--json"], atlas));
		const json = success<IssueContext>(
			await m.run(["context", "ATL-51", "--json", "--format", "json"], atlas),
		);
		expect(json.data.markdown).toBeUndefined();
		expect(json.data.pack_revision).toBe(markdown.data.pack_revision);
		expect(json.data.sections?.issue).toMatchObject({ id: "ATL-51", claim: null });
		expect(json.data.sections?.handoff).toMatchObject({
			execution: "ATL-51-e1",
			state: "orphaned",
		});
		// Without --json, the Markdown form is printed whatever --format says.
		const text = await m.run(["context", "ATL-51", "--format", "json"], atlas);
		expect(text.stdout).toBe(markdown.data.markdown);
	});

	it("refuses a budget out of range or too small for the required parts, and a wrong format", async () => {
		const { m, atlas } = await registered();
		const tiny = await m.run(["context", "ATL-51", "--budget", "100", "--json"], atlas);
		expect(tiny.code).toBe(2);
		expect(failed(tiny).error).toMatchObject({
			code: "invalid_input",
			details: { field: "budget_bytes" },
		});
		const small = await m.run(["context", "ATL-51", "--budget", "1100", "--json"], atlas);
		expect(small.code).toBe(2);
		const refused = failed(small).error;
		expect(refused.code).toBe("context.budget_too_small");
		const required = refused.details.required_bytes as number;
		expect(refused.hint).toContain(`--budget ${required}`);
		const exact = success<IssueContext>(
			await m.run(["context", "ATL-51", "--budget", String(required), "--json"], atlas),
		);
		expect(exact.data.bytes).toBe(required);
		const format = await m.run(["context", "ATL-51", "--format", "yaml", "--json"], atlas);
		expect(format.code).toBe(2);
		expect(failed(format).command).toBe("issue.context");
		expect((await m.run(["context", "ATL-99", "--json"], atlas)).code).toBe(3);
	});

	it("says the claim is yours for the actor that holds it", async () => {
		const { m, atlas } = await registered();
		expect((await m.run(["issue", "claim", "ATL-51", "--actor", "dana"], atlas)).code).toBe(0);
		const mine = await m.run(["context", "ATL-51", "--actor", "dana"], atlas);
		expect(mine.stdout).toMatch(/\n- Claim: yours, as dana \(cli\), generation 1, until \S+\n/);
		expect(mine.stdout).toContain(
			"- Submit: to review (Review), refused now: AC-2, AC-3 and DOD-2 are not checked\n",
		);
		const theirs = await m.run(["context", "ATL-51", "--actor", "ship-cx"], atlas);
		expect(theirs.stdout).toMatch(/\n- Claim: dana \(cli\), generation 1, until \S+\n/);
	});
});

describe("the same pack from every surface", () => {
	it("gives the same bytes in-process, through the service and over MCP, the project's instructions included", async () => {
		const { m, atlas } = await registered();
		// The project's instructions file (SHIP-314.2), the same in every surface's pack.
		writeFileSync(join(atlas, "AGENTS.md"), "# Atlas\n\nWrite tests first.\n");
		const env = { SHIPFR_ACTOR: "dana" };
		expect(shipfr(["issue", "claim", "ATL-51"], atlas, m, env).code).toBe(0);
		const inProcess = shipfr(["context", "ATL-51"], atlas, m, env);
		const inProcessOther = shipfr(["context", "ATL-51"], atlas, m, { SHIPFR_ACTOR: "ship-cx" });
		expect(inProcess.code).toBe(0);
		expect(inProcess.stdout).toContain("- Claim: yours, as dana (cli)");
		expect(inProcess.stdout).toContain("## Project instructions\n\n- Source: AGENTS.md\n");

		const service = await startService(m);
		const through = shipfr(["context", "ATL-51"], atlas, m, env);
		expect(through.stdout).toBe(inProcess.stdout);
		const json = JSON.parse(
			shipfr(["context", "ATL-51", "--json", "--format", "json"], atlas, m, env).stdout,
		) as Envelope<IssueContext>;
		expect(json.ok && json.data.sections?.issue.claim?.yours).toBe(true);

		// An MCP session holds no claim on ATL-51, so its pack is the one any other caller gets.
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start"],
			cwd: atlas,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
				SHIPFR_SERVICE_PORT: String(service.port),
			}),
			stderr: "pipe",
		});
		const client = new Client({ name: "shipfr-test", version: "0" });
		await client.connect(transport);
		agents.push(client);
		const result = await client.callTool({ name: "issue_context", arguments: { ref: "ATL-51" } });
		const envelope = result.structuredContent as unknown as Envelope<IssueContext>;
		if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
		expect(result.content).toStrictEqual([{ type: "text", text: envelope.data.markdown }]);
		expect(envelope.data.markdown).toBe(inProcessOther.stdout);
		expect(envelope.data.instructions).toStrictEqual({ path: "AGENTS.md", state: "whole" });
		expect(envelope.data.sources[1]).toMatchObject({ kind: "instructions", path: "AGENTS.md" });
		const again = await client.callTool({ name: "issue_context", arguments: { ref: "ATL-51" } });
		expect(again.structuredContent).toStrictEqual(result.structuredContent);
	});
});
