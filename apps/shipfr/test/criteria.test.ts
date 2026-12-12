import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Envelope, IssueCreate, IssueEdit, IssueShow } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { bin, shipfr, startService } from "./service-harness.ts";

// SHIP-271.5 (SHIP-84, ADR 0012 Acceptance criteria and Definition of Done): criteria from the CLI and MCP, the
// binary as people run it.

type M = ReturnType<typeof machine>;
type W = { m: M; atlas: string };

const ATL_43 = join(".shipfr", "issues", "ATL-43-show-trip-dates-in-the-header.md");
const DELIVERY = fileURLToPath(
	new URL(
		"../../../packages/markdown/test/fixtures/format-v1-workflows/delivery.md",
		import.meta.url,
	),
);

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

async function registered(): Promise<W> {
	const m = machine();
	const atlas = m.project("atlas");
	await m.run(["project", "add"], atlas);
	return { m, atlas };
}

function cli<T>(
	w: W,
	args: readonly string[],
	actor = "dana",
): { code: number; envelope: Envelope<T> } {
	const run = shipfr([...args, "--json"], w.atlas, w.m, { SHIPFR_ACTOR: actor });
	return { code: run.code ?? -1, envelope: JSON.parse(run.stdout) as Envelope<T> };
}

function human(w: W, args: readonly string[]): string {
	const run = shipfr(args, w.atlas, w.m, { SHIPFR_ACTOR: "dana" });
	expect(run.code, run.stderr).toBe(0);
	return run.stdout;
}

async function mcp(w: W, actor: string): Promise<Client> {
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

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

function errorOf(envelope: Envelope<unknown>) {
	if (envelope.ok) throw new Error(`expected a failure: ${JSON.stringify(envelope.data)}`);
	return envelope.error;
}

describe("acceptance criteria from a project folder", () => {
	it("adds, checks, unchecks and removes, changing only those bytes", async () => {
		const w = await registered();
		const file = join(w.atlas, ATL_43);
		const before = readFileSync(file, "utf8");

		const added = cli<IssueEdit>(w, [
			"issue",
			"ac",
			"add",
			"ATL-43",
			"Dates show in the header",
			"Times use the trip's zone",
		]);
		expect(added.code).toBe(0);
		expect(added.envelope.command).toBe("issue.ac.add");
		const section =
			"\n## Acceptance criteria\n\n- [ ] AC-1 Dates show in the header\n- [ ] AC-2 Times use the trip's zone\n";
		expect(readFileSync(file, "utf8")).toBe(`${before}${section}`);

		const checked = cli<IssueEdit>(w, ["issue", "ac", "check", "ATL-43", "2"]);
		expect(checked.envelope.command).toBe("issue.ac.check");
		expect(data(checked.envelope).criteria?.list).toMatchObject({ checked: 1, total: 2 });
		// The issue's progress in the same answer agrees with the list (SHIP-288).
		expect(data(checked.envelope).issue.criteria_progress?.acceptance_criteria).toStrictEqual({
			checked: 1,
			total: 2,
		});
		const withCheck = readFileSync(file, "utf8");
		expect(withCheck).toBe(`${before}${section.replace("- [ ] AC-2", "- [x] AC-2")}`);
		expect(human(w, ["issue", "ac", "check", "ATL-43", "AC-2"])).toContain(
			"ATL-43 AC-2 already checked; nothing to change.\nNothing written.",
		);
		expect(readFileSync(file, "utf8")).toBe(withCheck);

		const unchecked = cli<IssueEdit>(w, ["issue", "ac", "uncheck", "ATL-43", "AC-2"]);
		expect(data(unchecked.envelope).issue.criteria_progress?.acceptance_criteria).toStrictEqual({
			checked: 0,
			total: 2,
		});
		expect(readFileSync(file, "utf8")).toBe(`${before}${section}`);
		expect(human(w, ["issue", "ac", "remove", "ATL-43", "AC-1"])).toContain(
			"ATL-43 AC-1 removed (struck through).",
		);
		expect(readFileSync(file, "utf8")).toBe(
			`${before}${section.replace("AC-1 Dates show in the header", "AC-1 ~~Dates show in the header~~")}`,
		);

		// A removed or missing ID is not_found.criterion with the reason; an ID is never given again.
		const removed = cli(w, ["issue", "ac", "check", "ATL-43", "AC-1"]);
		expect(removed.code).toBe(3);
		expect(errorOf(removed.envelope)).toMatchObject({
			code: "not_found.criterion",
			details: { reason: "removed" },
		});
		const missing = cli(w, ["issue", "ac", "uncheck", "ATL-43", "AC-7"]);
		expect(errorOf(missing.envelope)).toMatchObject({
			code: "not_found.criterion",
			details: { reason: "missing" },
		});
		const other = cli(w, ["issue", "ac", "check", "ATL-43", "DOD-1"]);
		expect(other.code).toBe(2);
		cli(w, ["issue", "ac", "add", "ATL-43", "Again"]);
		expect(readFileSync(file, "utf8")).toContain("zone\n- [ ] AC-3 Again\n");

		// Definition of Done goes in its own section, after the acceptance criteria.
		const done = cli<IssueEdit>(w, ["issue", "dod", "add", "ATL-43", "Docs updated"]);
		expect(done.envelope.command).toBe("issue.dod.add");
		expect(readFileSync(file, "utf8")).toContain(
			"- [ ] AC-3 Again\n\n## Definition of Done\n\n- [ ] DOD-1 Docs updated\n",
		);

		const show = human(w, ["issue", "show", "ATL-43"]);
		expect(show).toContain("Acceptance criteria  0/2 checked (self-reported)\n");
		expect(show).toContain("  [ ] AC-1  ~~Dates show in the header~~ (removed)\n");
		expect(show).toContain(
			"Definition of Done  0/1 checked (self-reported)\n  [ ] DOD-1  Docs updated\n",
		);
		const shown = data(cli<IssueShow>(w, ["issue", "show", "ATL-43"]).envelope).issue;
		expect(shown.criteria?.checked_is_self_reported).toBe(true);
		expect(
			shown.criteria?.acceptance_criteria.items.map((item) => [
				item.id,
				item.checked,
				item.removed,
			]),
		).toStrictEqual([
			["AC-1", false, true],
			["AC-2", false, false],
			["AC-3", false, false],
		]);
	});

	it("creates an issue with --ac, and notes ID-less items in ADR 0001's example", async () => {
		const w = await registered();
		const created = data(
			cli<IssueCreate>(w, [
				"issue",
				"create",
				"--title",
				"Share a trip",
				"--ac",
				"Opens",
				"--ac",
				"Revokes",
			]).envelope,
		);
		const text = readFileSync(join(w.atlas, created.issue.file), "utf8");
		expect(
			text.endsWith("---\n\n## Acceptance criteria\n\n- [ ] AC-1 Opens\n- [ ] AC-2 Revokes\n"),
		).toBe(true);
		const notes = data(cli<IssueShow>(w, ["issue", "show", "ATL-42"]).envelope).issue.diagnostics;
		expect(
			notes.filter((d) => d.code === "criteria.missing_id").map((d) => [d.severity, d.line]),
		).toStrictEqual([
			["note", 35],
			["note", 36],
		]);
	});

	it("gives a new issue the Definition of Done of the project's workflow file", async () => {
		const w = await registered();
		const descriptor = join(w.atlas, ".shipfr", "project.md");
		writeFileSync(
			descriptor,
			readFileSync(descriptor, "utf8").replace("\n---\n", "\nworkflow: delivery.md\n---\n"),
		);
		mkdirSync(join(w.atlas, ".shipfr", "workflows"));
		copyFileSync(DELIVERY, join(w.atlas, ".shipfr", "workflows", "delivery.md"));
		const created = data(
			cli<IssueCreate>(w, ["issue", "create", "--title", "Remind", "--ac", "Emails go out"])
				.envelope,
		);
		expect(created.issue.body).toBe(
			"\n## Acceptance criteria\n\n- [ ] AC-1 Emails go out\n\n## Definition of Done\n\n- [ ] DOD-1 Tests cover the change\n- [ ] DOD-2 The docs the change affects are updated\n",
		);
		expect(created.issue.criteria?.definition_of_done).toMatchObject({ checked: 0, total: 2 });
	});
});

describe("on a claimed issue only the live holder checks or unchecks", () => {
	it("from MCP and the CLI, by command or by a body edit; adding and removing stay open", async () => {
		const w = await registered();
		await startService(w.m);
		const file = join(w.atlas, ATL_43);
		expect(cli(w, ["issue", "ac", "add", "ATL-43", "One", "Two"]).code).toBe(0);
		const a = await mcp(w, "agent-a");
		const b = await mcp(w, "agent-b");
		data(await tool(a, "issue_claim", { ref: "ATL-43" }));
		const revision = async (): Promise<string> =>
			data(await tool<IssueShow>(a, "issue_show", { ref: "ATL-43" })).issue.revision ?? "";
		const check = async (client: Client, action: string, ids: string[]) =>
			tool<IssueEdit>(client, "issue_criteria", {
				ref: "ATL-43",
				section: "acceptance_criteria",
				action,
				ids,
				expected_revision: await revision(),
			});
		const before = readFileSync(file, "utf8");

		// Another MCP session and a CLI actor are refused, by command and by a body that flips a box.
		const other = await check(b, "check", ["AC-1"]);
		expect(other.command).toBe("issue.ac.check");
		expect(errorOf(other)).toMatchObject({
			code: "conflict.claim_held",
			details: { actor: "agent-a", fields: ["acceptance_criteria"] },
		});
		expect(cli(w, ["issue", "ac", "check", "ATL-43", "AC-1"], "agent-c").code).toBe(4);
		const body = data(await tool<IssueShow>(a, "issue_show", { ref: "ATL-43" })).issue.body ?? "";
		const flipped = body.replace("- [ ] AC-1", "- [x] AC-1");
		expect(
			errorOf(
				await tool(b, "issue_edit", {
					ref: "ATL-43",
					body: flipped,
					expected_revision: await revision(),
				}),
			).code,
		).toBe("conflict.claim_held");
		const bodyFile = join(w.m.home, "flipped.md");
		writeFileSync(bodyFile, flipped);
		const edit = ["issue", "edit", "ATL-43", "--body-file", bodyFile];
		expect(cli(w, [...edit, "--expected-revision", await revision()], "agent-c").code).toBe(4);
		expect(readFileSync(file, "utf8")).toBe(before);

		// Adding and removing stay open to anyone.
		data(
			await tool(b, "issue_criteria", {
				ref: "ATL-43",
				section: "acceptance_criteria",
				action: "add",
				texts: ["Three"],
				expected_revision: await revision(),
			}),
		);
		expect(cli(w, ["issue", "ac", "remove", "ATL-43", "AC-3"], "agent-c").code).toBe(0);

		// The holder checks over MCP, and by a body edit.
		const checked = data(await check(a, "check", ["AC-1"]));
		expect(checked.criteria?.changed.map((item) => item.id)).toStrictEqual(["AC-1"]);
		// The issue's progress in the same answer agrees with the list (SHIP-288).
		expect(checked.criteria?.list).toMatchObject({ checked: 1, total: 2 });
		expect(checked.issue.criteria_progress?.acceptance_criteria).toStrictEqual({
			checked: 1,
			total: 2,
		});
		const now = data(await tool<IssueShow>(a, "issue_show", { ref: "ATL-43" })).issue.body ?? "";
		data(
			await tool(a, "issue_edit", {
				ref: "ATL-43",
				body: now.replace("- [ ] AC-2", "- [x] AC-2"),
				expected_revision: await revision(),
			}),
		);
		expect(readFileSync(file, "utf8")).toContain(
			"- [x] AC-1 One\n- [x] AC-2 Two\n- [ ] AC-3 ~~Three~~\n",
		);
		data(await tool(a, "issue_release", { ref: "ATL-43" }));

		// A CLI actor that holds the claim unchecks; the MCP session, whose claim it released, can't.
		expect(cli(w, ["issue", "claim", "ATL-43"], "agent-c").code).toBe(0);
		expect(errorOf(await check(a, "uncheck", ["AC-1"])).code).toBe("conflict.claim_lost");
		expect(cli(w, ["issue", "ac", "uncheck", "ATL-43", "AC-1", "AC-2"], "agent-c").code).toBe(0);
		expect(readFileSync(file, "utf8")).toContain("- [ ] AC-1 One\n- [ ] AC-2 Two\n");
	});
});
