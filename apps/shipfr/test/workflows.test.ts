import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Envelope, IssueList, WorkflowUse, WorkflowView } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { bin, shipfr } from "./service-harness.ts";

// SHIP-271.4 (SHIP-79 to SHIP-81, SHIP-106, ADR 0012): workflow show, use and validate from a project folder and
// over MCP, the binary as people run it; nothing a workflow file names is ever run.

type M = ReturnType<typeof machine>;

const DESCRIPTOR = join(".shipfr", "project.md");
const ATL_42 = join(".shipfr", "issues", "ATL-42-add-email-sign-in.md");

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
): { code: number; envelope: Envelope<T>; stderr: string } {
	const run = shipfr([...args, "--json"], w.atlas, w.m, { SHIPFR_ACTOR: "dana" });
	return {
		code: run.code ?? -1,
		envelope: JSON.parse(run.stdout) as Envelope<T>,
		stderr: run.stderr,
	};
}

function human(w: { m: M; atlas: string }, args: readonly string[], code = 0): string {
	const run = shipfr(args, w.atlas, w.m, { SHIPFR_ACTOR: "dana" });
	expect(run.code, run.stderr).toBe(code);
	return run.stdout + run.stderr;
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

function workflowFile(w: { atlas: string }, name: string, text: string): void {
	mkdirSync(join(w.atlas, ".shipfr", "workflows"), { recursive: true });
	writeFileSync(join(w.atlas, ".shipfr", "workflows", name), text);
}

/** A workflow with keys that look like hooks; the command is a JSON string, which YAML reads, a Windows path in it too. */
const DELIVERY = (hook: string) => `---
schema_version: 1
name: "Atlas delivery"
states:
  - slug: triage
    label: "Triage"
    category: backlog
    next: [ready, canceled]
    on_enter: ${JSON.stringify(hook)}
  - slug: ready
    label: "Ready"
    category: unstarted
    next: [in_progress, triage, canceled]
  - slug: in_progress
    label: "In Progress"
    category: started
    next: [review, ready, canceled]
    requires: [claim, prerequisites]
  - slug: review
    label: "Review"
    category: review
    next: [done, in_progress, canceled]
  - slug: done
    label: "Done"
    category: done
    next: [ready]
  - slug: canceled
    label: "Canceled"
    category: canceled
    next: [triage]
hooks:
  after_move: ${JSON.stringify(hook)}
definition_of_done:
  - "Tests cover the change"
---

For people only.
`;

describe("workflow show, use and validate from a project folder", () => {
	it("shows the simple preset for a project without a workflow key, as in v0.5.0", async () => {
		const w = await registered();
		const shown = data(cli<WorkflowView>(w, ["workflow", "show"]).envelope);
		expect(shown).toMatchObject({ workflow: null, source: "preset", valid: true, name: "Simple" });
		expect(shown.states.map((s) => s.slug)).toStrictEqual([
			"todo",
			"in_progress",
			"review",
			"done",
			"canceled",
		]);
		const text = human(w, ["workflow", "show"]);
		expect(text).toContain("Workflow  Simple");
		expect(text).toContain("the simple preset (no workflow in .shipfr/project.md)");
		expect(text).toMatch(/#\s+STATE\s+LABEL\s+CATEGORY\s+NEXT\s+REQUIRES/);
		expect(text).toMatch(/2\s+in_progress\s+In Progress\s+started\s+any\s+-/);
	});

	it("refuses to switch while issues have statuses the new workflow lacks, then maps them", async () => {
		const w = await registered();
		const before = readFileSync(join(w.atlas, DESCRIPTOR), "utf8");
		const refused = cli<WorkflowUse>(w, ["workflow", "use", "software"]);
		expect(refused.code).toBe(4);
		expect(refused.envelope.ok === false && refused.envelope.error.code).toBe(
			"workflow.unmapped_status",
		);
		const said = human(w, ["workflow", "use", "software"], 4);
		expect(said).toContain("issues have statuses that Software doesn't have (todo)");
		expect(said).toMatch(/ATL-42\s+todo\s+Add email sign-in/);
		expect(said).toContain("--map todo=<state>");
		expect(readFileSync(join(w.atlas, DESCRIPTOR), "utf8")).toBe(before);

		const issue = readFileSync(join(w.atlas, ATL_42), "utf8");
		const used = data(
			cli<WorkflowUse>(w, ["workflow", "use", "software", "--map", "todo=ready"]).envelope,
		);
		expect(used.change).toBe("switched");
		expect(used.moved.map((m) => [m.id, m.from, m.to])).toStrictEqual([
			["ATL-42", "todo", "ready"],
			["ATL-43", "todo", "ready"],
		]);
		// Only the workflow line in the descriptor, only the status line in each moved issue.
		expect(readFileSync(join(w.atlas, DESCRIPTOR), "utf8")).toBe(
			before.replace('    team: "platform"\n---', '    team: "platform"\nworkflow: software\n---'),
		);
		expect(readFileSync(join(w.atlas, ATL_42), "utf8")).toBe(
			issue.replace("status: todo", "status: ready"),
		);

		// Lists show the states' labels; statuses are checked against the new workflow.
		const list = human(w, ["issue", "list"]);
		expect(list).toMatch(/ATL-42\s+Ready\s+/);
		expect(list).toMatch(/ATL-41\s+Done\s+/);
		const json = data(cli<IssueList>(w, ["issue", "list", "--status", "ready"]).envelope);
		expect(json.issues.map((i) => i.id)).toStrictEqual(["ATL-42", "ATL-43"]);
		expect(json.states.map((s) => s.label)).toContain("Validation");
		const bad = cli(w, ["issue", "edit", "ATL-42", "--status", "todo"]);
		expect(bad.code).toBe(2);
		expect(bad.envelope.ok === false && bad.envelope.error.message).toContain(
			'"todo" is not a status. Use one of triage, specification, ready,',
		);
		const created = cli<{ issue: { status: string } }>(w, ["issue", "create", "--title", "Plan"]);
		expect(data(created.envelope).issue.status).toBe("triage");

		// Again: nothing to do.
		const again = data(cli<WorkflowUse>(w, ["workflow", "use", "software"]).envelope);
		expect(again.change).toBe("unchanged");
		expect(human(w, ["workflow", "use", "software"])).toContain(
			"The project already uses software; nothing written.",
		);
	});

	it("validates a bad file with ADR 0012's diagnostics, and refuses issue writes while it is chosen", async () => {
		const w = await registered();
		workflowFile(
			w,
			"bad.md",
			"---\nschema_version: 1\nname: Bad\nstates:\n  - slug: todo\n    label: To Do\n    category: someday\n    next: [nowhere]\n---\n",
		);
		const checked = cli<WorkflowView>(w, ["workflow", "validate", "bad.md"]);
		expect(checked.code).toBe(5);
		const text = human(w, ["workflow", "validate", "bad.md"], 5);
		expect(text).toContain(".shipfr/workflows/bad.md is not a valid workflow.");
		expect(text).toContain(
			"State 1 (`todo`): `next` names `nowhere`, which is not a state of this workflow. (validation.bad_value)",
		);
		expect(text).toContain("(validation.bad_value)");

		// Chosen by hand, the workflow is invalid: reads work, issue writes are refused, descriptor writes work.
		const descriptor = join(w.atlas, DESCRIPTOR);
		writeFileSync(
			descriptor,
			readFileSync(descriptor, "utf8").replace("\n---\n", "\nworkflow: bad.md\n---\n"),
		);
		expect(data(cli<IssueList>(w, ["issue", "list"]).envelope).total).toBe(5);
		const refused = cli(w, ["issue", "edit", "ATL-42", "--title", "New"]);
		expect(refused.code).toBe(5);
		expect(refused.envelope.ok === false && refused.envelope.error.code).toBe("workflow.invalid");
		expect(human(w, ["workflow", "show"])).toContain(
			"The workflow is invalid: ShipFR writes no issue until it is fixed.",
		);
		expect(cli(w, ["workflow", "validate"]).code).toBe(5);
		expect(data(cli<WorkflowUse>(w, ["workflow", "use", "simple"]).envelope).change).toBe(
			"switched",
		);
		expect(cli(w, ["issue", "edit", "ATL-42", "--title", "New"]).code).toBe(0);
	});

	it("replaces a workflow written as a list, and says which line to edit when it can't (SHIP-272)", async () => {
		const w = await registered();
		const descriptor = join(w.atlas, DESCRIPTOR);
		const original = readFileSync(descriptor, "utf8");
		const written = (value: string): string =>
			original.replace("\n---\n", `\nworkflow:${value}\n---\n`);

		writeFileSync(descriptor, written("\n  - simple\n  - software"));
		expect(human(w, ["workflow", "show"])).toContain("The workflow is invalid");
		expect(data(cli<WorkflowUse>(w, ["workflow", "use", "simple"]).envelope).change).toBe(
			"switched",
		);
		expect(readFileSync(descriptor, "utf8")).toBe(written(" simple"));

		writeFileSync(descriptor, written("\n  - simple # the old one\n  - software"));
		const line = written("").split("\n").indexOf("workflow:") + 1;
		const refused = cli(w, ["workflow", "use", "simple"]);
		expect(refused.code).toBe(5);
		expect(refused.envelope.ok === false && refused.envelope.error).toMatchObject({
			code: "edit.refused",
			hint: `In .shipfr/project.md, replace \`workflow:\` on line ${line} and every line indented under it with the one line \`workflow: simple\`; no issue needs to move.`,
			details: { line },
		});
		expect(readFileSync(descriptor, "utf8")).toBe(
			written("\n  - simple # the old one\n  - software"),
		);
	});

	it("keeps hook-like keys as unknown keys and never runs them (SHIP-106)", async () => {
		const w = await registered();
		const marker = join(w.m.root, "ran");
		// A command every shell runs, cmd and PowerShell too, so the marker would show it ran.
		const hook = `echo ran > ${marker}`;
		workflowFile(w, "delivery.md", DELIVERY(hook));
		const before = readFileSync(join(w.atlas, ".shipfr", "workflows", "delivery.md"), "utf8");
		const valid = data(cli<WorkflowView>(w, ["workflow", "validate", "delivery.md"]).envelope);
		expect(valid.diagnostics.map((d) => [d.code, d.severity, d.key])).toStrictEqual([
			["metadata.unknown_key", "note", "states"],
			["metadata.unknown_key", "note", "hooks"],
		]);
		data(
			cli(w, ["workflow", "use", "delivery.md", "--map", "todo=triage", "--map", "review=ready"])
				.envelope,
		);
		const shown = data(cli<WorkflowView>(w, ["workflow", "show"]).envelope);
		expect(shown).toMatchObject({
			source: "file",
			file: ".shipfr/workflows/delivery.md",
			valid: true,
		});
		expect(shown.revision).toMatch(/^sha256:[0-9a-f]{64}$/);
		expect(shown.definition_of_done).toStrictEqual(["Tests cover the change"]);
		data(cli(w, ["issue", "create", "--title", "Plan"]).envelope);
		data(cli(w, ["issue", "edit", "ATL-42", "--status", "Ready"]).envelope);
		data(cli(w, ["issue", "list"]).envelope);
		expect(existsSync(marker)).toBe(false);
		expect(readFileSync(join(w.atlas, ".shipfr", "workflows", "delivery.md"), "utf8")).toBe(before);
	});
});

describe("workflow_show over MCP", () => {
	it("lists the states with their categories, transitions and gates, and the file's revision", async () => {
		const w = await registered();
		workflowFile(w, "delivery.md", DELIVERY("true"));
		data(
			cli(w, ["workflow", "use", "delivery.md", "--map", "todo=triage", "--map", "review=ready"])
				.envelope,
		);
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start", "--actor", "agent"],
			cwd: w.atlas,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: w.m.home,
				SHIPFR_HOME: w.m.data,
				NO_COLOR: "1",
			}),
			stderr: "pipe",
		});
		const client = new Client({ name: "agent", version: "0" });
		await client.connect(transport);
		agents.push(client);
		const result = await client.callTool({ name: "workflow_show", arguments: {} });
		const envelope = result.structuredContent as unknown as Envelope<WorkflowView>;
		expect(envelope.ok && envelope.command).toBe("workflow.show");
		const shown = data(envelope);
		expect(shown.revision).toMatch(/^sha256:/);
		expect(shown.states[2]).toStrictEqual({
			slug: "in_progress",
			label: "In Progress",
			category: "started",
			order: 3,
			next: ["review", "ready", "canceled"],
			requires: ["claim", "prerequisites"],
		});
		expect(shown.definition_of_done).toStrictEqual(["Tests cover the change"]);
		const listed = await client.callTool({ name: "issue_list", arguments: { status: ["Triage"] } });
		const issues = data(listed.structuredContent as unknown as Envelope<IssueList>);
		expect(issues.issues.map((i) => i.id)).toStrictEqual(["ATL-42", "ATL-43"]);
		expect(issues.states).toHaveLength(6);
		shipfr(["service", "stop"], w.atlas, w.m);
	});
});
