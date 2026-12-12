import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { ActivityEntry, ActivityList, Envelope } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { bin, shipfr, startService, until } from "./service-harness.ts";

// SHIP-314.3, ADR 0024: changes made from the terminal with no service, through MCP, and outside ShipFR while the
// service runs are kept in the machine's activity log, read back the same by `shipfr activity --json` and MCP's
// activity_list, before and after the service restarts.
// The outside edit waits for a file event (an arrival check, service-harness `until`), so this file runs with the
// watch tests, after the rest and one file at a time (vitest.config.ts, project shipfr-watch).

type M = ReturnType<typeof machine>;

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

function cli<T>(args: readonly string[], cwd: string, m: M, actor = "ship-cl"): T {
	const run = shipfr([...args, "--json"], cwd, m, { SHIPFR_ACTOR: actor });
	return data(JSON.parse(run.stdout) as Envelope<T>);
}

async function agent(m: M, cwd: string) {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [bin, "mcp", "start", "--actor", "dana"],
		cwd,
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
	return async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
		const result = await client.callTool({ name, arguments: args });
		return data(result.structuredContent as unknown as Envelope<T>);
	};
}

/** Each entry as who, what and which item, newest first. */
const lines = (list: ActivityList): string[] =>
	list.entries.map(
		(e: ActivityEntry) =>
			`${e.actor ?? e.origin} ${e.kind} ${e.issue?.id ?? e.document?.path ?? ""}${e.move === null ? "" : ` ${e.move.from}>${e.move.to}`}`,
	);

describe("shipfr activity and MCP activity_list (AC-2, AC-4)", () => {
	it("keep the terminal's, an agent's and an outside change, the same over both, across a service restart", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		cli(["project", "add"], atlas, m, "dana");

		// No service runs: the CLI writes in its own process and records each change itself.
		cli(["issue", "move", "ATL-43", "--to", "in_progress"], atlas, m);
		cli(["issue", "edit", "ATL-9", "--title", "Write the project README"], atlas, m);

		// An agent through MCP: `mcp start` starts the service, which records what it writes and what it watches.
		const call = await agent(m, atlas);
		await call("issue_comment", { ref: "ATL-43", body: "Started on the header." });
		const file = join(atlas, ".shipfr", "issues", "ATL-41-plan-the-trip-page.md");
		writeFileSync(file, readFileSync(file, "utf8").replace('title: "', 'title: "Draft: '));
		let seen: string[] = [];
		await until(() => {
			seen = lines(cli<ActivityList>(["activity"], atlas, m));
			return seen.length === 5;
		}).catch(() => {
			throw new Error(seen.join("\n"));
		});

		const expected = [
			"external issue.edited ATL-41",
			"dana comment.added ATL-43",
			"ship-cl issue.edited ATL-9",
			"ship-cl issue.moved ATL-43 todo>in_progress",
			"dana project.added ",
		];
		const viaMcp = await call<ActivityList>("activity_list", {});
		const viaCli = cli<ActivityList>(["activity"], atlas, m);
		expect(lines(viaCli)).toStrictEqual(expected);
		expect(viaCli).toStrictEqual(viaMcp);
		expect(viaCli.entries[2]).toMatchObject({
			fields: ["title"],
			issue: { title: "Write the project README" },
		});
		expect(viaCli.retention).toStrictEqual({
			days: 90,
			entries: 100_000,
			recording: true,
			kinds: null,
		});

		// The same entries after the service stops (read in the CLI's process) and after it starts again.
		await agents.splice(0)[0]?.close();
		shipfr(["service", "stop"], atlas, m);
		expect(cli<ActivityList>(["activity"], atlas, m)).toStrictEqual(viaMcp);
		await startService(m);
		const restarted = cli<ActivityList>(["activity"], atlas, m);
		expect(restarted).toStrictEqual(viaMcp);

		// Filters and paging, the same over both.
		const byDana = cli<ActivityList>(
			["activity", "--actor", "DANA", "--kind", "comment.added"],
			atlas,
			m,
		);
		expect(lines(byDana)).toStrictEqual(["dana comment.added ATL-43"]);
		const first = cli<ActivityList>(["activity", "--limit", "2"], atlas, m);
		expect(lines(first)).toStrictEqual(expected.slice(0, 2));
		const next = cli<ActivityList>(
			["activity", "--limit", "2", "--cursor", String(first.next_cursor)],
			atlas,
			m,
		);
		expect(lines(next)).toStrictEqual(expected.slice(2, 4));
		const again = await agent(m, atlas);
		expect(await again("activity_list", { limit: 2, cursor: first.next_cursor })).toStrictEqual(
			next,
		);
		shipfr(["service", "stop"], atlas, m);
	});
});
