import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	Envelope,
	ExecutionList,
	ExecutionShow,
	ExecutionStart,
	IssueClaim,
	NextIssue,
	Outcome,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { diedAt } from "./crash-point.ts";
import { machine } from "./harness.ts";
import { turn } from "./racing.ts";
import { bin, serviceFiles, shipfr, startService } from "./service-harness.ts";

// SHIP-335.3, ADR 0030: a dispatch key makes a start idempotent for the caller that dispatches the work. A resend
// with the same key returns the attempt it started, ended or not, and writes nothing, through the CLI, MCP and the
// service's HTTP API; it holds after a service restart, without runtime.sqlite, and after a start killed at any step
// of its write (test/crash-entry.ts). `retry_of` links a new attempt to the one it retries. Every MCP client is
// closed, and every service started here is stopped (service-harness's afterEach).

type M = ReturnType<typeof machine>;

const entry = fileURLToPath(new URL("./crash-entry.ts", import.meta.url));
const POINTS = ["journaled", "temp", "renamed", "receipt"] as const;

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

/** Runs the built binary as `actor` and parses its envelope. */
function json<T>(args: readonly string[], cwd: string, m: M, actor = "ship-cl"): Envelope<T> {
	const run = shipfr([...args, "--json"], cwd, m, { SHIPFR_ACTOR: actor });
	return JSON.parse(run.stdout) as Envelope<T>;
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

function errorOf(envelope: Envelope<unknown>) {
	if (envelope.ok) throw new Error(`expected a failure: ${JSON.stringify(envelope.data)}`);
	return envelope.error;
}

/** The binary (or `via`) run in the background as `actor`, killed at `crash` when given. */
function background(
	m: M,
	args: readonly string[],
	cwd: string,
	actor: string,
	{ crash, via = bin }: { crash?: string; via?: string } = {},
): Promise<{ code: number; signal: NodeJS.Signals | null; stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [via, ...args], {
			cwd,
			env: childEnv({
				PATH: process.env.PATH,
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
				SHIPFR_ACTOR: actor,
				...(crash === undefined ? {} : { SHIPFR_TEST_CRASH: crash }),
			}),
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.once("error", reject);
		// On close, not exit: the line a killed process ends with may still be in the pipe at its exit.
		child.once("close", (code, signal) => resolve({ code: code ?? -1, signal, stdout, stderr }));
	});
}

const folder = (atlas: string): string => join(atlas, ".shipfr", "executions");
const files = (atlas: string): string[] =>
	existsSync(folder(atlas))
		? readdirSync(folder(atlas))
				.filter((name) => !name.startsWith("."))
				.sort()
		: [];
const fileOf = (atlas: string, name: string): string =>
	readFileSync(join(folder(atlas), name), "utf8");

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
	const client = new Client({ name: "dispatch-test", version: "0" });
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

describe("a dispatch key on the CLI (AC-1, AC-2)", () => {
	it("returns the same attempt on a resend, running or ended, and writes nothing", async () => {
		const { m, atlas } = await registered();
		const first = data(
			json<ExecutionStart>(
				["execution", "start", "ATL-42", "--dispatch-key", "ci:run-7"],
				atlas,
				m,
			),
		);
		expect(first).toMatchObject({
			change: "started",
			execution: { id: "ATL-42-e1", dispatch_key: "ci:run-7", retry_of: null },
		});
		expect(first.dispatched).toBeUndefined();
		expect(fileOf(atlas, "ATL-42-e1.md")).toContain('dispatch_key: "ci:run-7"');
		const before = fileOf(atlas, "ATL-42-e1.md");

		const again = data(
			json<ExecutionStart>(
				["execution", "start", "ATL-42", "--dispatch-key", "ci:run-7"],
				atlas,
				m,
			),
		);
		expect(again).toMatchObject({
			change: "unchanged",
			dispatched: true,
			claim: { actor: "ship-cl" },
			execution: { id: "ATL-42-e1", state: "running", dispatch_key: "ci:run-7" },
		});
		expect(files(atlas)).toEqual(["ATL-42-e1.md"]);
		expect(fileOf(atlas, "ATL-42-e1.md")).toBe(before);

		const human = shipfr(["execution", "start", "ATL-42", "--dispatch-key", "ci:run-7"], atlas, m, {
			SHIPFR_ACTOR: "ship-cl",
		});
		expect(human.code).toBe(0);
		expect(human.stdout).toContain("Already dispatched");
		expect(human.stdout).toContain("ATL-42-e1");

		expect(shipfr(["issue", "release", "ATL-42"], atlas, m, { SHIPFR_ACTOR: "ship-cl" }).code).toBe(
			0,
		);
		const ended = data(
			json<ExecutionStart>(
				["execution", "start", "ATL-42", "--dispatch-key", "ci:run-7"],
				atlas,
				m,
			),
		);
		expect(ended).toMatchObject({
			change: "unchanged",
			dispatched: true,
			claim: null,
			execution: { id: "ATL-42-e1", state: "released" },
		});
		expect(files(atlas)).toEqual(["ATL-42-e1.md"]);
	});

	it("takes the key on claim --start and next --claim --start", async () => {
		const { m, atlas } = await registered();
		const claimed = data(
			json<IssueClaim>(
				["issue", "claim", "ATL-42", "--start", "--dispatch-key", "k-claim"],
				atlas,
				m,
			),
		);
		expect(claimed.execution).toMatchObject({
			change: "started",
			execution: { dispatch_key: "k-claim" },
		});
		const reclaimed = data(
			json<IssueClaim>(
				["issue", "claim", "ATL-42", "--start", "--dispatch-key", "k-claim"],
				atlas,
				m,
			),
		);
		expect(reclaimed).toMatchObject({
			change: "none",
			execution: { change: "unchanged", dispatched: true, execution: { id: "ATL-42-e1" } },
		});

		const next = data(
			json<NextIssue>(
				["issue", "next", "--claim", "--start", "--dispatch-key", "k-next"],
				atlas,
				m,
				"ship-other",
			),
		);
		const id = next.execution?.execution.id;
		expect(id).toBeDefined();
		// Nothing else is ready now: the resend finds its attempt before it picks.
		const resent = data(
			json<NextIssue>(
				["issue", "next", "--claim", "--start", "--dispatch-key", "k-next"],
				atlas,
				m,
				"ship-other",
			),
		);
		expect(resent).toMatchObject({
			execution: { change: "unchanged", dispatched: true, execution: { id } },
		});
		expect(files(atlas)).toHaveLength(2);
	});

	it("refuses a malformed key, and the key without --start", async () => {
		const { m, atlas } = await registered();
		const bad = errorOf(
			json<ExecutionStart>(
				["execution", "start", "ATL-42", "--dispatch-key", "has space"],
				atlas,
				m,
			),
		);
		expect(bad).toMatchObject({ code: "invalid_input", details: { field: "dispatch_key" } });
		const long = errorOf(
			json<ExecutionStart>(
				["execution", "start", "ATL-42", "--dispatch-key", "k".repeat(201)],
				atlas,
				m,
			),
		);
		expect(long.code).toBe("invalid_input");
		const usage = shipfr(["issue", "claim", "ATL-42", "--dispatch-key", "k"], atlas, m, {
			SHIPFR_ACTOR: "ship-cl",
		});
		expect(usage.code).toBe(2);
		expect(usage.stderr).toContain("--dispatch-key");
		expect(files(atlas)).toEqual([]);
	});

	it("links a retry with --retry-of and shows the attempts chain", async () => {
		const { m, atlas } = await registered();
		data(
			json<ExecutionStart>(["execution", "start", "ATL-42", "--dispatch-key", "run-1"], atlas, m),
		);
		expect(shipfr(["issue", "release", "ATL-42"], atlas, m, { SHIPFR_ACTOR: "ship-cl" }).code).toBe(
			0,
		);
		const retry = data(
			json<ExecutionStart>(
				["execution", "start", "ATL-42", "--dispatch-key", "run-2", "--retry-of", "ATL-42-e1"],
				atlas,
				m,
			),
		);
		expect(retry.execution).toMatchObject({
			id: "ATL-42-e2",
			retry_of: "ATL-42-e1",
			dispatch_key: "run-2",
		});

		const shown = data(json<ExecutionShow>(["execution", "show", "ATL-42-e1"], atlas, m));
		expect(shown.attempts.map((attempt) => [attempt.id, attempt.retry_of])).toEqual([
			["ATL-42-e1", null],
			["ATL-42-e2", "ATL-42-e1"],
		]);
		const listed = data(json<ExecutionList>(["execution", "list"], atlas, m));
		expect(listed.executions.find((row) => row.id === "ATL-42-e2")?.retry_of).toBe("ATL-42-e1");

		const human = shipfr(["execution", "show", "ATL-42-e2"], atlas, m);
		expect(human.stdout).toContain("Attempts, oldest first");
		expect(human.stdout).toContain("Retry of");
		expect(shipfr(["execution", "list"], atlas, m).stdout).toContain("RETRY OF");

		const unknown = errorOf(
			json<ExecutionStart>(["execution", "start", "ATL-43", "--retry-of", "ATL-42-e1"], atlas, m),
		);
		expect(unknown).toMatchObject({ code: "invalid_input", details: { field: "retry_of" } });
	});

	it("gives two concurrent starts with one key one attempt", async () => {
		const { m, atlas } = await registered();
		const args = ["execution", "start", "ATL-42", "--dispatch-key", "race", "--json"];
		const runs = await Promise.all([
			turn(() => background(m, args, atlas, "ship-a")),
			turn(() => background(m, args, atlas, "ship-a")),
		]);
		const outcomes = runs.map((run) => data(JSON.parse(run.stdout) as Envelope<ExecutionStart>));
		expect(outcomes.map((outcome) => outcome.execution.id)).toEqual(["ATL-42-e1", "ATL-42-e1"]);
		expect(outcomes.filter((outcome) => outcome.dispatched === true)).toHaveLength(1);
		expect(files(atlas)).toEqual(["ATL-42-e1.md"]);
	});
});

describe("a dispatch key over MCP and HTTP (AC-1)", () => {
	it("returns the same attempt from issue_claim with start", async () => {
		const { m, atlas } = await registered();
		const agent = await mcp(m, atlas, "ship-mcp");
		const first = data(
			await tool<IssueClaim>(agent, "issue_claim", {
				ref: "ATL-42",
				start: true,
				dispatch_key: "mcp-1",
			}),
		);
		expect(first.execution).toMatchObject({
			change: "started",
			execution: { dispatch_key: "mcp-1" },
		});
		const again = data(
			await tool<IssueClaim>(agent, "issue_claim", {
				ref: "ATL-42",
				start: true,
				dispatch_key: "mcp-1",
			}),
		);
		expect(again.execution).toMatchObject({
			change: "unchanged",
			dispatched: true,
			execution: { id: first.execution?.execution.id },
		});
		const bad = errorOf(
			await tool<IssueClaim>(agent, "issue_claim", {
				ref: "ATL-43",
				start: true,
				dispatch_key: "a b",
			}),
		);
		expect(bad.code).toBe("invalid_input");
		expect(files(atlas)).toHaveLength(1);
	});

	it("returns the same attempt from the service's startExecution", async () => {
		const { m, atlas } = await registered();
		const service = await startService(m);
		const token = serviceFiles(m).read()?.token ?? "";
		const holder = { token: randomBytes(32).toString("base64url"), actor: "ci", via: "http" };
		const start = async (): Promise<Outcome<ExecutionStart>> => {
			const response = await fetch(`${service.address}/v1/startExecution`, {
				method: "POST",
				headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
				body: JSON.stringify({
					scope: { cwd: atlas },
					ref: "ATL-42",
					holder,
					dispatch_key: "http-1",
				}),
			});
			return (await response.json()) as Outcome<ExecutionStart>;
		};
		const first = await start();
		expect(first).toMatchObject({ ok: true, value: { change: "started" } });
		const again = await start();
		expect(again).toMatchObject({
			ok: true,
			value: { change: "unchanged", dispatched: true, execution: { id: "ATL-42-e1" } },
		});
		expect(files(atlas)).toEqual(["ATL-42-e1.md"]);
	});
});

describe("a dispatch key across restarts and kills (AC-3)", () => {
	it("holds after a service restart with runtime.sqlite moved aside", async () => {
		const { m, atlas } = await registered();
		await startService(m);
		const first = data(
			json<ExecutionStart>(["execution", "start", "ATL-42", "--dispatch-key", "keep"], atlas, m),
		);
		expect(shipfr(["service", "stop"], atlas, m).code).toBe(0);
		renameSync(join(m.data, "runtime.sqlite"), join(m.data, "runtime.sqlite.aside"));
		await startService(m);
		const again = data(
			json<ExecutionStart>(["execution", "start", "ATL-42", "--dispatch-key", "keep"], atlas, m),
		);
		expect(again).toMatchObject({
			change: "unchanged",
			dispatched: true,
			execution: { id: first.execution.id },
		});
		expect(files(atlas)).toEqual(["ATL-42-e1.md"]);
	});

	for (const point of POINTS) {
		it(`gives one attempt with the key after a start killed at ${point}`, async () => {
			const { m, atlas } = await registered();
			const args = ["execution", "start", "ATL-42", "--dispatch-key", `kill-${point}`, "--json"];
			const killed = await background(m, args, atlas, "ship-k", { crash: point, via: entry });
			expect(diedAt(killed, point, process.platform), killed.stderr).toBe(true);
			const resent = await background(m, args, atlas, "ship-k");
			const outcome = data(JSON.parse(resent.stdout) as Envelope<ExecutionStart>);
			// Killed before its file landed, the attempt the runtime store recorded is ended when the write is settled, so the
			// resend opens the next number; killed after, the resend finds the file. Either way one attempt has the key.
			const name = `${outcome.execution.id}.md`;
			expect(files(atlas)).toEqual([name]);
			expect(fileOf(atlas, name)).toContain(`dispatch_key: "kill-${point}"`);
			const once = data(
				JSON.parse((await background(m, args, atlas, "ship-k")).stdout) as Envelope<ExecutionStart>,
			);
			expect(once).toMatchObject({ dispatched: true, execution: { id: outcome.execution.id } });
			expect(files(atlas)).toEqual([name]);
		});
	}
});
