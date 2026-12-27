import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	Envelope,
	ExecutionList,
	ExecutionShow,
	ExecutionStart,
	IssueClaim,
	IssueShow,
	ProjectDetail,
} from "@shipfr/contracts";
import { appendEntry, createShipfr, type Ports } from "@shipfr/core";
import {
	createBacklogReader,
	createBundleReader,
	createFileAgents,
	createFileContentStore,
	createFileProjectLocks,
	createFileRegistry,
	createFileRuntimeStore,
	createGitReader,
	createHolderTokens,
	createHomeFolders,
	createReviewSeals,
} from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { bin, shipfr } from "./service-harness.ts";

// SHIP-277.3, ADR 0014: an execution opened by `execution start` or a claim with start, read by `execution list` and
// `execution show`, shown by `issue show` over the CLI and MCP, and ended by a release or revoke. Every MCP client is
// closed, and the service its `mcp start` started is stopped (harness.ts's afterEach).

type M = ReturnType<typeof machine>;

const agents: Client[] = [];
const closers: (() => void)[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
	for (const close of closers.splice(0)) close();
});

async function registered(): Promise<{ m: M; atlas: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	await m.run(["project", "add"], atlas);
	return { m, atlas };
}

/** Runs the built binary as `actor` and parses its envelope. */
function json<T>(args: readonly string[], cwd: string, m: M, actor = "ship-cl"): Envelope<T> {
	const run = shipfr([...args, "--json"], cwd, m, { SHIPFR_ACTOR: actor });
	return JSON.parse(run.stdout) as Envelope<T>;
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

const executions = (atlas: string): string => join(atlas, ".shipfr", "executions");

describe("shipfr execution start, list and show (AC1)", () => {
	it("opens ATL-42-e1 under a claim, reads it back, and shows it on the issue", async () => {
		const { m, atlas } = await registered();
		const started = data(json<ExecutionStart>(["execution", "start", "ATL-42"], atlas, m));
		expect(started).toMatchObject({
			change: "started",
			issue: { id: "ATL-42" },
			claim: { actor: "ship-cl", via: "cli", generation: 1 },
			execution: {
				id: "ATL-42-e1",
				file: ".shipfr/executions/ATL-42-e1.md",
				actor: "ship-cl",
				via: "cli",
				agent: null,
				generation: 1,
				state: "running",
				entries: 0,
			},
		});
		expect(readdirSync(executions(atlas))).toStrictEqual(["ATL-42-e1.md"]);
		const text = readFileSync(join(executions(atlas), "ATL-42-e1.md"), "utf8");
		expect(text).toMatch(/^---\nschema_version: 1\nuid: "[0-9a-f-]{36}"\nid: "ATL-42-e1"\n/);
		expect(text).toContain('actor: "ship-cl"\nvia: "cli"\ngeneration: 1\nstarted_at: "');
		expect(text.endsWith('Z"\n---\n')).toBe(true);

		const again = data(json<ExecutionStart>(["execution", "start", "ATL-42"], atlas, m));
		expect(again).toMatchObject({ change: "unchanged", execution: { id: "ATL-42-e1" } });

		const listed = data(json<ExecutionList>(["execution", "list"], atlas, m));
		expect(listed.executions.map((e) => [e.id, e.state])).toStrictEqual([["ATL-42-e1", "running"]]);
		const shown = data(json<ExecutionShow>(["execution", "show", "atl-42-e1"], atlas, m));
		expect(shown.execution.id).toBe("ATL-42-e1");
		expect(data(json<ExecutionShow>(["execution", "show", "ATL-42"], atlas, m)).execution.id).toBe(
			"ATL-42-e1",
		);

		const issue = data(json<IssueShow>(["issue", "show", "ATL-42"], atlas, m));
		expect(issue.execution).toMatchObject({ id: "ATL-42-e1", state: "running", actor: "ship-cl" });
		const human = shipfr(["issue", "show", "ATL-42"], atlas, m);
		expect(human.stdout).toMatch(/Execution\s+ATL-42-e1 {2}running, last update /);
		const list = shipfr(["execution", "list"], atlas, m);
		expect(list.stdout).toContain("1 execution");
		expect(list.stdout).toMatch(/ATL-42-e1\s+running\s+ship-cl/);

		const other = shipfr(["execution", "start", "ATL-42"], atlas, m, { SHIPFR_ACTOR: "ship-cx" });
		expect(other.code).toBe(4);
		expect(readdirSync(executions(atlas))).toStrictEqual(["ATL-42-e1.md"]);
	});

	it("opens one with issue claim --start and issue next --claim --start", async () => {
		const { m, atlas } = await registered();
		const claimed = data(json<IssueClaim>(["issue", "claim", "ATL-42", "--start"], atlas, m));
		expect(claimed.execution).toMatchObject({ change: "started", execution: { id: "ATL-42-e1" } });
		const next = shipfr(["issue", "next", "--claim", "--start"], atlas, m, {
			SHIPFR_ACTOR: "ship-cx",
		});
		expect(next.code).toBe(0);
		expect(next.stdout).toMatch(/Execution\s+ATL-\d+-e1 {2}started/);
		const refused = shipfr(["issue", "next", "--start"], atlas, m);
		expect(refused.code).toBe(2);
	});
});

describe("ending with the claim (AC2)", () => {
	it("release ends it as released and revoke as revoked, each with an Ended entry", async () => {
		const { m, atlas } = await registered();
		data(json(["execution", "start", "ATL-42"], atlas, m));
		const released = data(json<IssueClaim>(["issue", "release", "ATL-42"], atlas, m));
		expect(released.execution).toMatchObject({
			change: "ended",
			execution: { id: "ATL-42-e1", state: "released" },
		});
		const first = readFileSync(join(executions(atlas), "ATL-42-e1.md"), "utf8");
		expect(first).toMatch(
			/\nended_at: "[^"]+"\noutcome: released\n---\n\n## Ended\n\n- At: \S+\n- Reason: released\n$/,
		);
		expect(data(json<IssueShow>(["issue", "show", "ATL-42"], atlas, m)).execution).toBeNull();

		data(json(["execution", "start", "ATL-42"], atlas, m, "ship-cx"));
		data(json(["issue", "revoke", "ATL-42", "--actor", "dana"], atlas, m));
		const second = readFileSync(join(executions(atlas), "ATL-42-e2.md"), "utf8");
		expect(second).toContain("outcome: revoked\n");
		expect(second).toContain("- Reason: revoked\n- By: dana\n");
		const listed = data(json<ExecutionList>(["execution", "list", "--ended"], atlas, m));
		expect(listed.executions.map((e) => [e.id, e.state])).toStrictEqual([
			["ATL-42-e2", "revoked"],
			["ATL-42-e1", "released"],
		]);
	});

	it("over MCP: issue_claim with start, issue_show's live execution, execution_show, and the release", async () => {
		const { m, atlas } = await registered();
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start", "--actor", "dana"],
			cwd: atlas,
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
		const call = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
			const result = await client.callTool({ name, arguments: args });
			return data(result.structuredContent as unknown as Envelope<T>);
		};
		const claimed = await call<IssueClaim>("issue_claim", { ref: "ATL-42", start: true });
		expect(claimed.execution).toMatchObject({
			change: "started",
			execution: { id: "ATL-42-e1", via: "mcp claude-code", actor: "dana" },
		});
		const issue = await call<IssueShow>("issue_show", { ref: "ATL-42" });
		expect(issue.execution).toMatchObject({ id: "ATL-42-e1", state: "running" });
		expect(typeof issue.execution?.last_update).toBe("string");
		const shown = await call<ExecutionShow>("execution_show", { ref: "ATL-42" });
		expect(shown.execution).toMatchObject({ id: "ATL-42-e1", state: "running", entries: 0 });
		const released = await call<IssueClaim>("issue_release", { ref: "ATL-42" });
		expect(released.execution?.execution.state).toBe("released");
		const listed = await call<ExecutionList>("execution_list", { live: false });
		expect(listed.executions.map((e) => e.id)).toStrictEqual(["ATL-42-e1"]);
		shipfr(["service", "stop"], atlas, m);
	});
});

describe("two writers to one execution (AC3)", () => {
	it("keep every checkpoint: two ShipFR instances append at once through the project lock", async () => {
		const { m, atlas } = await registered();
		const started = data(json<ExecutionStart>(["execution", "start", "ATL-42"], atlas, m));
		// Two writers, each with its own adapters (its own lock handle and runtime.sqlite connection), as two
		// processes would have; both under the claim's holder, as an agent and its helper are.
		const writer = (): { ports: Ports; project: () => Promise<ProjectDetail> } => {
			const runtime = createFileRuntimeStore(m.data);
			closers.push(() => runtime.close());
			const ports: Ports = {
				content: createFileContentStore(),
				seals: createReviewSeals(m.data),
				registry: createFileRegistry(m.data),
				agents: createFileAgents(m.data),
				git: createGitReader({ env: {} }),
				home: createHomeFolders({ env: {}, home: m.home }),
				backlog: createBacklogReader(),
				bundle: createBundleReader(),
				// On a busy machine one append can hold the lock past the 2 s default.
				locks: createFileProjectLocks(m.data, { timeoutMs: 20_000 }),
				runtime,
				index: { open: () => Promise.reject(new Error("unused")) } as unknown as Ports["index"],
				clock: { now: () => new Date() },
				ids: { uuid: () => crypto.randomUUID() },
			};
			const api = createShipfr(ports);
			return {
				ports,
				project: async () => data(toEnvelope(await api.showProject({ cwd: atlas }))),
			};
		};
		// The CLI's token for ship-cl, which `execution start` made and kept in the data folder.
		const token = await createHolderTokens(m.data).existingToken("ship-cl");
		if (!token.ok || token.value === null) throw new Error("no token for ship-cl");
		const holder = { token: token.value, actor: "ship-cl", via: "cli" };
		const [a, b] = [writer(), writer()];
		const projectA = await a.project();
		const projectB = await b.project();
		const post = (w: typeof a, project: ProjectDetail, text: string) =>
			w.ports.locks.withProjectLock(project.uid, () =>
				appendEntry(w.ports, project, {
					ref: "ATL-42",
					holder,
					entry: { kind: "Progress", facts: [], text },
				}),
			);
		// Each writer posts its checkpoints one after another, as an agent does, and the two run at once: each post
		// waits at most for the other writer's one append, so the outcome never depends on how busy the machine is.
		const checkpoints = async (
			w: typeof a,
			project: ProjectDetail,
			name: string,
		): Promise<void> => {
			for (let i = 1; i <= 10; i++) {
				const outcome = await post(w, project, `${name} checkpoint ${i}.`);
				if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
			}
		};
		await Promise.all([checkpoints(a, projectA, "A"), checkpoints(b, projectB, "B")]);
		const text = readFileSync(join(atlas, started.execution.file), "utf8");
		for (let i = 1; i <= 10; i++) {
			expect(text).toContain(`A checkpoint ${i}.`);
			expect(text).toContain(`B checkpoint ${i}.`);
		}
		for (let n = 1; n <= 20; n++) expect(text).toContain(`\n## Progress ${n}\n`);
		const shown = data(
			json<ExecutionShow>(["execution", "show", "ATL-42-e1", "--limit", "50"], atlas, m),
		);
		expect(shown.execution.entries).toBe(20);
		expect(shown.execution.diagnostics).toStrictEqual([]);
		expect(readdirSync(executions(atlas))).toStrictEqual(["ATL-42-e1.md"]);
	});
});

function toEnvelope<T>(
	outcome: { ok: true; value: T } | { ok: false; error: unknown },
): Envelope<T> {
	return (
		outcome.ok
			? { ok: true, command: "project.show", data: outcome.value, meta: { warnings: [] } }
			: { ok: false, command: "project.show", error: outcome.error }
	) as Envelope<T>;
}
