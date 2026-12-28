import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	Envelope,
	ExecutionList,
	ExecutionPost,
	ExecutionResume,
	ExecutionShow,
	IssueShow,
	IssueSubmit,
	ShipfrError,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { shareWith } from "./pulled-controls.ts";
import { bin, shipfr, startService } from "./service-harness.ts";

// SHIP-713, ADR 0014's amendment: the file of a running attempt comes back changed with a real `git pull`. Who may
// resume it and report on it, and who is shown it as its own, is what this computer recorded, over MCP and the CLI.

type M = ReturnType<typeof machine>;

const FILE = "executions/ATL-43-e1.md";

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

/** A new session of an agent profile over MCP, as a client starts it. */
async function session(m: M, cwd: string, agent: string) {
	const client = new Client({ name: "pulled-attempts-test", version: "0" });
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start", "--agent", agent],
			cwd,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
			}),
			stderr: "pipe",
		}),
	);
	agents.push(client);
	const call = async <T>(name: string, args: Record<string, unknown>): Promise<Envelope<T>> =>
		(await client.callTool({ name, arguments: args })).structuredContent as unknown as Envelope<T>;
	return {
		call,
		/** What the server tells an agent to do after a restart: its live attempts, then a resume. */
		live: async () =>
			data(await call<ExecutionList>("execution_list", { live: true, agent })).executions,
		resume: () => call<ExecutionResume>("execution_resume", { ref: "ATL-43-e1" }),
	};
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

function refusal<T>(envelope: Envelope<T>): Pick<ShipfrError, "code" | "details"> {
	if (envelope.ok) throw new Error(`expected a refusal: ${JSON.stringify(envelope.data)}`);
	return envelope.error;
}

/** A command of dana's at the terminal, without an agent profile. */
function dana<T>(m: M, cwd: string, ...args: string[]): Envelope<T> {
	const ran = shipfr([...args, "--json"], cwd, m, { SHIPFR_ACTOR: "dana" });
	return JSON.parse(ran.code === 0 ? ran.stdout : ran.stdout || ran.stderr) as Envelope<T>;
}

async function shared() {
	const m = machine();
	const atlas = m.project("atlas");
	data(dana(m, atlas, "project", "add"));
	for (const name of ["agent-9", "ship-cl"]) data(dana(m, atlas, "agent", "add", name));
	await startService(m);
	return { m, atlas };
}

const progress = ["execution", "progress", "ATL-43", "--summary", "Half done."];

describe("a pull that changes the file of a running attempt", () => {
	it("gives dana's attempt to no agent it names", async () => {
		const { m, atlas } = await shared();
		data(dana(m, atlas, "execution", "start", "ATL-43"));
		const theirs = shareWith(m, atlas);
		const text = theirs.read(FILE);
		theirs.put(FILE, text.replace(/^actor: /m, "agent: agent-9\nactor: "));
		theirs.pull();

		const nine = await session(m, atlas, "agent-9");
		expect(await nine.live()).toStrictEqual([]);
		const refused = refusal(await nine.resume());
		expect(refused).toMatchObject({
			code: "execution.wrong_agent",
			details: { agent: null, actor: "dana" },
		});

		// Dana goes on as before, and hears of the line.
		const mine = data(dana<ExecutionList>(m, atlas, "execution", "list", "--live")).executions;
		const warning = {
			code: "execution.holder_mismatch",
			severity: "warning",
			details: {
				execution: "ATL-43-e1",
				file: `.shipfr/${FILE}`,
				agent: null,
				actor: "dana",
				from_file: { agent: "agent-9", actor: "dana" },
			},
		};
		expect(mine).toMatchObject([
			{ id: "ATL-43-e1", agent: null, actor: "dana", diagnostics: [warning] },
		]);
		const issue = dana<IssueShow>(m, atlas, "issue", "show", "ATL-43");
		expect(data(issue)).toMatchObject({
			claim: { actor: "dana", agent: null, generation: 1 },
			execution: { id: "ATL-43-e1", agent: null, actor: "dana" },
		});
		expect(issue.ok && issue.meta.warnings).toMatchObject([warning]);
		expect(data(dana<ExecutionResume>(m, atlas, "execution", "resume", "ATL-43-e1")).change).toBe(
			"unchanged",
		);
		expect(data(dana<ExecutionPost>(m, atlas, ...progress)).execution).toMatchObject({
			id: "ATL-43-e1",
			agent: null,
		});
	});

	it("takes an agent's attempt from it for no other agent and no person it names", async () => {
		const { m, atlas } = await shared();
		const first = await session(m, atlas, "ship-cl");
		data(await first.call("issue_claim", { ref: "ATL-43", start: true }));
		const theirs = shareWith(m, atlas);
		const text = theirs.read(FILE);
		theirs.put(
			FILE,
			text.replace(/^agent: .*$/m, "agent: agent-9").replace(/^actor: .*$/m, "actor: dana"),
		);
		theirs.pull();

		const nine = await session(m, atlas, "agent-9");
		expect(await nine.live()).toStrictEqual([]);
		expect(refusal(await nine.resume()).code).toBe("execution.wrong_agent");
		expect(refusal(dana<ExecutionResume>(m, atlas, "execution", "resume", "ATL-43-e1")).code).toBe(
			"execution.wrong_agent",
		);

		// A new session of the same profile, after a restart, finds it and takes it over; the old one is out.
		const second = await session(m, atlas, "ship-cl");
		expect(await second.live()).toMatchObject([{ id: "ATL-43-e1", agent: "ship-cl" }]);
		const resumed = data(await second.resume());
		expect(resumed).toMatchObject({
			change: "resumed",
			claim: { agent: "ship-cl", generation: 2 },
		});
		data(await second.call("execution_progress", { ref: "ATL-43", summary: "On." }));
		const shown = data(await second.call<ExecutionShow>("execution_show", { ref: "ATL-43" }));
		expect(shown.execution).toMatchObject({ agent: "ship-cl", state: "running" });
		expect(shown.execution.actor).not.toBe("dana");
	});

	it("ends no agent's attempt: a new session finds it, resumes it and submits it (SHIP-747)", async () => {
		const { m, atlas } = await shared();
		const first = await session(m, atlas, "ship-cl");
		data(await first.call("issue_claim", { ref: "ATL-43", start: true }));
		const theirs = shareWith(m, atlas);
		theirs.put(
			FILE,
			theirs
				.read(FILE)
				.replace(/\n---\n/, '\nended_at: "2026-12-01T08:00:00Z"\noutcome: released\n---\n'),
		);
		theirs.pull();

		const second = await session(m, atlas, "ship-cl");
		const found = await second.live();
		expect(found).toMatchObject([{ id: "ATL-43-e1", state: "running", ended_at: null }]);
		expect(found[0]?.diagnostics.map((one) => one.code)).toContain("execution.state_mismatch");
		expect(data(await second.resume())).toMatchObject({
			change: "resumed",
			execution: { id: "ATL-43-e1", state: "running" },
		});
		data(await second.call("execution_progress", { ref: "ATL-43-e1", summary: "On." }));
		const issue = data(await second.call<IssueShow>("issue_show", { ref: "ATL-43" })).issue;
		const submitted = await second.call<IssueSubmit>("issue_submit", {
			ref: "ATL-43",
			summary: "Done.",
			revision: "abc",
			expected_revision: issue.revision,
		});
		expect(data(submitted)).toMatchObject({
			opened: false,
			execution: { id: "ATL-43-e1", state: "submitted" },
			claim: null,
		});
		expect(submitted.ok && submitted.meta.warnings.map((one) => one.code)).toContain(
			"execution.state_mismatch",
		);
	});
});
