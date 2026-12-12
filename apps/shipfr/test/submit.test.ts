import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	Envelope,
	ExecutionShow,
	IssueShow,
	IssueSubmit,
	MoveReason,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { GITHUB_TOKEN } from "./secret-values.ts";
import { bin, shipfr } from "./service-harness.ts";

// SHIP-277.5, ADR 0014: an agent submits an issue for review under its claim, from a project folder and over MCP. The
// issue moves to review by the workflow's rule, the execution records the summary and revision and ends, and the claim
// is released unless kept. A refusal lists every reason and writes nothing.

type M = ReturnType<typeof machine>;
type W = { m: M; atlas: string };

const ATL_43 = join(".shipfr", "issues", "ATL-43-show-trip-dates-in-the-header.md");
const E1 = join(".shipfr", "executions", "ATL-43-e1.md");

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

async function registered(workflow: "simple" | "software"): Promise<W> {
	const m = machine();
	const atlas = m.project("atlas");
	await m.run(["project", "add"], atlas);
	const w = { m, atlas };
	if (workflow === "software") {
		expect(cli(w, ["workflow", "use", "software", "--map", "todo=ready"]).code).toBe(0);
	}
	return w;
}

/** Runs the built binary as `actor` (ship-cl by default), with `input` on standard input. */
function run(
	w: W,
	args: readonly string[],
	options: { readonly actor?: string; readonly input?: string } = {},
): { code: number | null; stdout: string; stderr: string } {
	const result = spawnSync(process.execPath, [bin, ...args], {
		cwd: w.atlas,
		env: childEnv({
			PATH: process.env.PATH,
			HOME: w.m.home,
			SHIPFR_HOME: w.m.data,
			NO_COLOR: "1",
			SHIPFR_ACTOR: options.actor ?? "ship-cl",
		}),
		encoding: "utf8",
		input: options.input ?? "",
		timeout: 30_000,
	});
	return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

function cli<T>(
	w: W,
	args: readonly string[],
	options: { readonly actor?: string; readonly input?: string } = {},
): { code: number; envelope: Envelope<T> } {
	const ran = run(w, [...args, "--json"], options);
	return { code: ran.code ?? -1, envelope: JSON.parse(ran.stdout) as Envelope<T> };
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

function errorOf(envelope: Envelope<unknown>) {
	if (envelope.ok) throw new Error(`expected a failure: ${JSON.stringify(envelope.data)}`);
	return envelope.error;
}

const read = (w: W, file: string): string => readFileSync(join(w.atlas, file), "utf8");

describe("shipfr issue submit from a project folder", () => {
	it("refuses a summary that holds a secret before the issue moves, writing nothing; --allow-secret submits (ADR 0033)", async () => {
		const w = await registered("simple");
		data(cli(w, ["execution", "start", "ATL-43"]).envelope);
		const issueBefore = read(w, ATL_43);
		const executionBefore = read(w, E1);
		const summary = `Deployed with ${GITHUB_TOKEN}.`;
		const refused = cli(w, ["issue", "submit", "ATL-43", "--summary", summary]);
		expect(refused.code).toBe(5);
		expect(errorOf(refused.envelope)).toMatchObject({
			code: "content.secret",
			details: { field: "summary", pattern: "github_token" },
		});
		expect(JSON.stringify(refused.envelope)).not.toContain(GITHUB_TOKEN);
		expect(read(w, ATL_43)).toBe(issueBefore);
		expect(read(w, E1)).toBe(executionBefore);
		const allowed = data(
			cli<IssueSubmit>(w, ["issue", "submit", "ATL-43", "--summary", summary, "--allow-secret"])
				.envelope,
		);
		expect(allowed.issue.status).not.toBe("todo");
		expect(read(w, ATL_43)).not.toBe(issueBefore);
	});

	it("is refused with every reason and writes nothing, then submits once the criteria are checked (AC1, AC2, AC3)", async () => {
		const w = await registered("software");
		data(cli(w, ["execution", "start", "ATL-43"]).envelope);

		// Ready can't reach a review state: the reason review_state.
		const early = cli<IssueSubmit>(w, ["issue", "submit", "ATL-43", "--summary", "Too early."]);
		expect(early.code).toBe(5);
		expect(early.envelope.command).toBe("issue.submit");
		const noReview = errorOf(early.envelope);
		expect(noReview.code).toBe("workflow.transition_refused");
		expect((noReview.details.reasons as MoveReason[]).map((r) => r.code)).toStrictEqual([
			"review_state",
		]);

		data(cli(w, ["issue", "move", "ATL-43", "--to", "in_progress"]).envelope);
		expect(cli(w, ["issue", "ac", "add", "ATL-43", "Dates show", "Times show"]).code).toBe(0);
		const issueBefore = read(w, ATL_43);
		const executionBefore = read(w, E1);
		const unchecked = errorOf(
			cli(w, [
				"issue",
				"submit",
				"ATL-43",
				"--summary",
				"Dates and times.",
				"--revision",
				"4f2a9c1",
			]).envelope,
		);
		expect(unchecked.details.reasons).toStrictEqual([
			{
				code: "acceptance_criteria",
				message: "AC-1 is not checked",
				id: "AC-1",
				text: "Dates show",
			},
			{
				code: "acceptance_criteria",
				message: "AC-2 is not checked",
				id: "AC-2",
				text: "Times show",
			},
		]);
		const refusedHuman = run(w, ["issue", "submit", "ATL-43", "--summary", "Dates and times."]);
		expect(refusedHuman.code).toBe(5);
		expect(refusedHuman.stderr).toContain(
			"error: ATL-43 can't be submitted from In Progress to Review (workflow.transition_refused)",
		);
		expect(refusedHuman.stderr).toContain("  - AC-1 is not checked");
		expect(read(w, ATL_43)).toBe(issueBefore);
		expect(read(w, E1)).toBe(executionBefore);

		// Someone else can't submit it: the fence comes first.
		const held = errorOf(
			cli(w, ["issue", "submit", "ATL-43", "--summary", "Mine now."], { actor: "ship-cx" })
				.envelope,
		);
		expect(held).toMatchObject({ code: "conflict.claim_held", details: { actor: "ship-cl" } });

		expect(cli(w, ["issue", "ac", "check", "ATL-43", "AC-1", "AC-2"]).code).toBe(0);
		const checked = data(
			cli<IssueSubmit>(w, ["issue", "submit", "ATL-43", "--summary", "x", "--check"]).envelope,
		);
		expect(checked).toMatchObject({ check: true, move: { from: "in_progress", to: "review" } });
		expect(read(w, E1)).toBe(executionBefore);

		const submitted = cli<IssueSubmit>(
			w,
			[
				"issue",
				"submit",
				"ATL-43",
				"--body-file",
				"-",
				"--revision",
				"4f2a9c1",
				"--branch",
				"atl-43-dates",
			],
			{ input: "The header shows the trip's dates and times.\n\n- AC-1 and AC-2 checked.\n" },
		);
		expect(submitted.code).toBe(0);
		expect(submitted.envelope.ok && submitted.envelope.meta.warnings).toStrictEqual([]);
		expect(data(submitted.envelope)).toMatchObject({
			issue: { id: "ATL-43", status: "review" },
			move: { from: "in_progress", to: "review" },
			claim: null,
			execution: { id: "ATL-43-e1", state: "submitted" },
			entry: {
				kind: "submitted",
				facts: { Branch: "atl-43-dates", Revision: "4f2a9c1", To: "review" },
				text: "The header shows the trip's dates and times.\n\n- AC-1 and AC-2 checked.",
			},
		});
		expect(read(w, ATL_43)).toContain("\nstatus: review\n");
		const file = read(w, E1);
		expect(file).toMatch(/\noutcome: submitted\n---\n/);
		expect(file).toMatch(
			/\n## Submitted\n\n- At: \S+Z\n- Branch: atl-43-dates\n- Revision: 4f2a9c1\n- To: review\n\nThe header shows/,
		);
		const shown = data(cli<IssueShow>(w, ["issue", "show", "ATL-43"]).envelope);
		expect(shown.claim).toBeNull();
		const execution = data(cli<ExecutionShow>(w, ["execution", "show", "ATL-43"]).envelope);
		expect(execution.execution).toMatchObject({ state: "submitted", diagnostics: [] });
	});

	it("keeps the claim with --keep-claim, warns without a revision, and prints what it did", async () => {
		const w = await registered("simple");
		data(cli(w, ["execution", "start", "ATL-43"]).envelope);
		const kept = run(w, ["issue", "submit", "ATL-43", "--summary", "Dates show.", "--keep-claim"]);
		expect(kept.code, kept.stderr).toBe(0);
		expect(kept.stdout).toContain("Submitted ATL-43  To Do -> Review");
		expect(kept.stdout).toMatch(/Claim\s+kept by ship-cl/);
		expect(kept.stdout + kept.stderr).toContain("No source revision was given");
		const shown = data(cli<IssueShow>(w, ["issue", "show", "ATL-43"]).envelope);
		expect(shown.issue.status).toBe("review");
		expect(shown.claim).toMatchObject({ actor: "ship-cl" });

		const usage = run(w, ["issue", "submit", "ATL-43"]);
		expect(usage.code).toBe(2);
		expect(usage.stderr).toContain("issue submit needs a summary");
	});
});

describe("over MCP (AC1, AC3)", () => {
	it("issue_submit moves the issue, ends the session's execution and releases its claim", async () => {
		const w = await registered("simple");
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start", "--actor", "dana"],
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
		const call = async <T>(name: string, args: Record<string, unknown>): Promise<Envelope<T>> => {
			const result = await client.callTool({ name, arguments: args });
			return result.structuredContent as unknown as Envelope<T>;
		};

		data(await call("issue_claim", { ref: "ATL-43", start: true }));
		const revision = data(await call<IssueShow>("issue_show", { ref: "ATL-43" })).issue.revision;
		const ask = {
			ref: "ATL-43",
			summary: "The header shows the trip's dates.",
			revision: "4f2a9c1",
			expected_revision: revision,
			idempotency_key: "s-1",
		};
		const submitted = await call<IssueSubmit>("issue_submit", ask);
		expect(data(submitted)).toMatchObject({
			issue: { status: "review" },
			move: { from: "todo", to: "review" },
			claim: null,
			execution: { id: "ATL-43-e1", state: "submitted", via: "mcp claude-code" },
			entry: { facts: { Revision: "4f2a9c1", To: "review" } },
		});
		expect(submitted.ok && submitted.meta.attribution).toMatchObject({ actor: "dana" });
		const again = await call<IssueSubmit>("issue_submit", ask);
		expect(again.ok && again.meta.warnings.map((warning) => warning.code)).toStrictEqual([
			"idempotency.replayed",
		]);
		const shown = data(await call<IssueShow>("issue_show", { ref: "ATL-43" }));
		expect(shown.claim).toBeNull();
		expect(shown.issue.status).toBe("review");
		expect(read(w, E1)).toContain("\n## Submitted\n");
		shipfr(["service", "stop"], w.atlas, w.m);
	});
});
