import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createServiceClient } from "@shipfr/client";
import type {
	Envelope,
	ExecutionList,
	ExecutionResume,
	IssueClaim,
	IssueShow,
	ServerInfo,
	ServiceEvent,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { bin, serviceFiles, shipfr, startService, until } from "./service-harness.ts";

// SHIP-277.6, ADR 0014: an agent whose MCP connection restarts resumes its execution and claim with the execution's
// ID, the old session is fenced out, a clean close keeps a claim that has a live execution, and no holder token
// appears in any output, error, event or log line of the way there. Every MCP client is closed, and the service is
// stopped (service-harness's afterEach).

type M = ReturnType<typeof machine>;

const agents: Client[] = [];
const watchers: AbortController[] = [];
afterEach(async () => {
	for (const watcher of watchers.splice(0)) watcher.abort();
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

/** Everything a test saw: every result, CLI output, stderr line, event and the service's log. */
const seen: string[] = [];
afterEach(() => {
	seen.length = 0;
});

async function registered(): Promise<{ m: M; atlas: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	await m.run(["project", "add"], atlas);
	for (const name of ["ship-cl", "ship-cx"]) {
		expect(shipfr(["agent", "add", name], atlas, m).code).toBe(0);
	}
	return { m, atlas };
}

/** One `shipfr mcp start --agent <agent>` process: its client, its stderr, and a clean close. */
interface Session {
	readonly client: Client;
	readonly stderr: string[];
	/** Closes the connection as a client does on exit, and waits for the process to end. */
	close(): Promise<void>;
}

async function session(m: M, cwd: string, agent: string): Promise<Session> {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [bin, "mcp", "start", "--agent", agent, "--actor", "dana"],
		cwd,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: m.home,
			SHIPFR_HOME: m.data,
			NO_COLOR: "1",
		}),
		stderr: "pipe",
	});
	const stderr: string[] = [];
	transport.stderr?.on("data", (chunk: Buffer) => {
		const text = chunk.toString("utf8");
		stderr.push(text);
		seen.push(text);
	});
	const client = new Client({ name: "claude-code", version: "0" });
	await client.connect(transport);
	agents.push(client);
	let exited = false;
	transport.onclose = () => {
		exited = true;
	};
	return {
		client,
		stderr,
		async close() {
			await client.close();
			await until(() => exited);
		},
	};
}

async function tool<T>(
	s: Session,
	name: string,
	args: Record<string, unknown> = {},
): Promise<Envelope<T>> {
	const result = await s.client.callTool({ name, arguments: args });
	seen.push(JSON.stringify(result));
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

/** `shipfr <args> --json` from the project folder; its output is kept for the token check. */
function json<T>(args: readonly string[], cwd: string, m: M): Envelope<T> {
	const run = shipfr([...args, "--json"], cwd, m, { SHIPFR_ACTOR: "dana" });
	seen.push(run.stdout, run.stderr);
	return JSON.parse(run.stdout) as Envelope<T>;
}

/** The session's ID, from server_info. */
async function sessionId(s: Session): Promise<string> {
	const id = data(await tool<ServerInfo>(s, "server_info")).session.id;
	if (id === null) throw new Error("no session id");
	return id;
}

/** Watches the service's change events. */
async function watch(m: M): Promise<ServiceEvent[]> {
	const record = serviceFiles(m).read();
	if (record === null) throw new Error("no service");
	const events: ServiceEvent[] = [];
	const controller = new AbortController();
	watchers.push(controller);
	void createServiceClient({ address: record.address, token: record.token }).subscribe({
		onEvent: (event) => events.push(event),
		signal: controller.signal,
		retryMs: 50,
	});
	await until(() => events.length > 0);
	return events;
}

/**
 * The SHA-256 of every holder token the runtime store has seen: the claims' holders and every token ever granted a
 * generation, which includes the sessions a resume fenced out.
 */
function storedHolders(m: M): Set<string> {
	const db = new DatabaseSync(join(m.data, "runtime.sqlite"), { readOnly: true });
	try {
		const rows = db
			.prepare("SELECT holder FROM claims UNION SELECT holder FROM claim_holders")
			.all() as { holder: string }[];
		return new Set(rows.map((row) => row.holder));
	} finally {
		db.close();
	}
}

/**
 * Fails if any text holds a claim token: each 43-character run of base64url characters (a token's form) is hashed and
 * compared with the holders the store has seen, so the MCP sessions' tokens, which only their processes know, are
 * checked too, as are the CLI's.
 */
function expectNoToken(m: M, texts: readonly string[]): number {
	const holders = storedHolders(m);
	expect(holders.size).toBeGreaterThan(0);
	const folder = join(m.data, "holders");
	const files = existsSync(folder) ? readdirSync(folder) : [];
	const cliTokens = files.map((name) => readFileSync(join(folder, name), "utf8").trim());
	for (const text of texts) {
		for (const token of cliTokens) expect(text).not.toContain(token);
		for (const run of text.match(/[A-Za-z0-9_-]{43,}/g) ?? []) {
			for (let i = 0; i + 43 <= run.length; i += 1) {
				const digest = createHash("sha256")
					.update(run.slice(i, i + 43))
					.digest("hex");
				expect(holders.has(digest)).toBe(false);
			}
		}
	}
	return holders.size;
}

describe("a restarted MCP session resumes its execution (AC1, AC2, AC3)", () => {
	it("keeps the claim on a clean close, resumes it by its ID, and refuses a wrong or ended handle", async () => {
		const { m, atlas } = await registered();
		await startService(m);
		const events = await watch(m);

		// The first session starts work, then its client restarts: a clean close.
		const first = await session(m, atlas, "ship-cl");
		const firstId = await sessionId(first);
		const started = data(
			await tool<IssueClaim>(first, "issue_claim", { ref: "ATL-42", start: true }),
		);
		expect(started.execution).toMatchObject({ change: "started", execution: { id: "ATL-42-e1" } });
		await first.close();
		const kept = first.stderr.join("");
		expect(kept).toMatch(
			/shipfr mcp: kept the claim on ATL-42 until \S+Z: its execution ATL-42-e1 is live\. A new session resumes it with execution_resume ATL-42-e1\./,
		);
		const held = data(json<IssueShow>(["issue", "show", "ATL-42"], atlas, m));
		expect(held.claim).toMatchObject({ agent: "ship-cl", session: firstId, generation: 1 });
		expect(held.execution).toMatchObject({ id: "ATL-42-e1", state: "running" });

		// The new session finds its live execution and resumes it.
		const second = await session(m, atlas, "ship-cl");
		const secondId = await sessionId(second);
		const live = data(
			await tool<ExecutionList>(second, "execution_list", { live: true, agent: "ship-cl" }),
		);
		expect(live.executions.map((e) => e.id)).toStrictEqual(["ATL-42-e1"]);
		const wrong = errorOf(await tool(second, "execution_resume", { ref: "ATL-42-e9" }));
		expect(wrong).toMatchObject({
			code: "not_found.execution",
			details: { reason: "missing" },
		});
		const resumed = data(
			await tool<ExecutionResume>(second, "execution_resume", { ref: "atl-42-E1" }),
		);
		expect(resumed).toMatchObject({
			change: "resumed",
			issue: { id: "ATL-42" },
			claim: { agent: "ship-cl", session: secondId, generation: 2 },
			execution: { id: "ATL-42-e1", state: "running", session: secondId },
		});
		expect(resumed.entries[0]).toMatchObject({
			kind: "resumed",
			facts: { Session: secondId, Actor: "dana", Via: "mcp claude-code", Generation: "2" },
		});
		const again = data(
			await tool<ExecutionResume>(second, "execution_resume", { ref: "ATL-42-e1" }),
		);
		expect(again.change).toBe("unchanged");
		const file = readFileSync(join(atlas, ".shipfr", "executions", "ATL-42-e1.md"), "utf8");
		expect(file.match(/^## Resumed \d+$/gm)).toStrictEqual(["## Resumed 1"]);
		seen.push(file);
		expect(data(await tool<IssueClaim>(second, "issue_renew", { ref: "ATL-42" })).change).toBe(
			"renewed",
		);

		// Another profile can't take it.
		const other = await session(m, atlas, "ship-cx");
		const refused = errorOf(await tool(other, "execution_resume", { ref: "ATL-42-e1" }));
		expect(refused).toMatchObject({
			code: "execution.wrong_agent",
			details: { agent: "ship-cl" },
		});
		await other.close();

		// Released, it has ended: a resume is refused with its outcome.
		const released = data(await tool<IssueClaim>(second, "issue_release", { ref: "ATL-42" }));
		expect(released.execution).toMatchObject({ change: "ended" });
		const third = await session(m, atlas, "ship-cl");
		const ended = errorOf(await tool(third, "execution_resume", { ref: "ATL-42-e1" }));
		expect(ended).toMatchObject({ code: "execution.ended", details: { outcome: "released" } });
		await second.close();
		await third.close();

		await until(() => events.some((e) => e.type === "change" && e.kind === "execution.updated"));
		const resumedEvents = events.filter(
			(e) => e.type === "change" && (e.kind === "execution.updated" || e.kind === "issue.claimed"),
		);
		expect(resumedEvents.at(-1)).toMatchObject({
			kind: "execution.updated",
			agent: "ship-cl",
			session: secondId,
			execution: { id: "ATL-42-e1" },
		});
		seen.push(JSON.stringify(events), readFileSync(serviceFiles(m).log, "utf8"));
		// Three sessions were granted a generation on the way: each token is checked.
		expect(expectNoToken(m, seen)).toBeGreaterThanOrEqual(2);
	});

	it("fences out the old session while it still runs: its next write is claim_lost, superseded", async () => {
		const { m, atlas } = await registered();
		await startService(m);
		const old = await session(m, atlas, "ship-cl");
		data(await tool<IssueClaim>(old, "issue_claim", { ref: "ATL-42", start: true }));
		const next = await session(m, atlas, "ship-cl");
		const nextId = await sessionId(next);
		data(await tool<ExecutionResume>(next, "execution_resume", { ref: "ATL-42-e1" }));

		const renew = errorOf(await tool(old, "issue_renew", { ref: "ATL-42" }));
		expect(renew).toMatchObject({
			code: "conflict.claim_lost",
			details: { reason: "superseded", execution: "ATL-42-e1", session: nextId },
		});
		const shown = data(await tool<IssueShow>(old, "issue_show", { ref: "ATL-42" }));
		const move = errorOf(
			await tool(old, "issue_move", {
				ref: "ATL-42",
				to: "done",
				expected_revision: shown.issue.revision,
			}),
		);
		expect(move).toMatchObject({
			code: "conflict.claim_lost",
			details: { reason: "superseded", execution: "ATL-42-e1" },
		});

		// The old session closes cleanly: the claim isn't its own any more, so nothing is kept for it, and the new
		// session's claim stands.
		await old.close();
		expect(old.stderr.join("")).not.toContain("kept the claim");
		const after = data(json<IssueShow>(["issue", "show", "ATL-42"], atlas, m));
		expect(after.claim).toMatchObject({ session: nextId, generation: 2 });
		await next.close();
		seen.push(readFileSync(serviceFiles(m).log, "utf8"));
		expectNoToken(m, seen);
	});

	it("releases on a clean close a claim without a live execution", async () => {
		const { m, atlas } = await registered();
		await startService(m);
		const s = await session(m, atlas, "ship-cl");
		data(await tool<IssueClaim>(s, "issue_claim", { ref: "ATL-42" }));
		data(await tool<IssueClaim>(s, "issue_claim", { ref: "ATL-43", start: true }));
		await s.close();
		expect(s.stderr.join("")).not.toContain("kept the claim on ATL-42");
		expect(s.stderr.join("")).toContain("kept the claim on ATL-43");
		expect(data(json<IssueShow>(["issue", "show", "ATL-42"], atlas, m)).claim).toBeNull();
		expect(data(json<IssueShow>(["issue", "show", "ATL-43"], atlas, m)).claim).not.toBeNull();
		expectNoToken(m, seen);
	});
});

describe("shipfr execution resume", () => {
	it("takes over a CLI execution after the actor's token changed, and shows it", async () => {
		const { m, atlas } = await registered();
		data(json(["execution", "start", "ATL-42"], atlas, m));
		// A new machine token for the actor, as after the holders file was lost: the old one is fenced out.
		const folder = join(m.data, "holders");
		for (const name of readdirSync(folder)) rmSync(join(folder, name));
		const resumed = data(json<ExecutionResume>(["execution", "resume", "ATL-42-e1"], atlas, m));
		expect(resumed).toMatchObject({
			change: "resumed",
			claim: { actor: "dana", via: "cli", generation: 2 },
		});
		const human = shipfr(["execution", "resume", "ATL-42-e1"], atlas, m, { SHIPFR_ACTOR: "dana" });
		expect(human.code).toBe(0);
		expect(human.stdout).toContain("ATL-42-e1 is already yours");
		seen.push(human.stdout, human.stderr);
		const stranger = shipfr(["execution", "resume", "ATL-42-e1", "--json"], atlas, m, {
			SHIPFR_ACTOR: "ship-cx",
		});
		expect(stranger.code).toBe(4);
		expect(JSON.parse(stranger.stdout)).toMatchObject({
			ok: false,
			error: { code: "execution.wrong_agent" },
		});
		seen.push(stranger.stdout, stranger.stderr);
		expectNoToken(m, seen);
	});
});
