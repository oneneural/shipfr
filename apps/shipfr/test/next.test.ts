import { spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Envelope, IssueShow, NextIssue, Outcome, ReadyList } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine, snapshot, success } from "./harness.ts";
import { turn } from "./racing.ts";
import { bin, serviceFiles, shipfr, startService } from "./service-harness.ts";

// SHIP-273.4: `shipfr issue next` and `next --claim` (ADR 0013): the first ready issue, and taking it with a claim in
// one step, from the built binary, over MCP through the service, and over HTTP. Every service started here is
// stopped after the test (service-harness's afterEach); every MCP client is closed.

type M = ReturnType<typeof machine>;

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

async function registered(): Promise<{ m: M; atlas: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	return { m, atlas };
}

/** A new project `QUE` with `count` ready issues, QUE-1 to QUE-<count>, all of one priority. */
async function queue(count: number): Promise<{ m: M; dir: string }> {
	const m = machine();
	const dir = m.folder("dev/queue");
	expect((await m.run(["project", "add", "--init", "--key", "QUE"], dir)).code).toBe(0);
	for (let n = 1; n <= count; n += 1) await create(m, dir, n);
	return { m, dir };
}

async function create(m: M, dir: string, n: number): Promise<void> {
	expect((await m.run(["issue", "create", "--title", `Task ${n}`], dir)).code).toBe(0);
}

/** The built binary, run to the end as `actor`, with the real clock: its exit code and envelope. */
function cli<T>(
	args: readonly string[],
	cwd: string,
	m: M,
	actor = "ship-cl",
): { code: number | null; envelope: Envelope<T> } {
	const run = shipfr([...args, "--json"], cwd, m, { SHIPFR_ACTOR: actor });
	return { code: run.code, envelope: JSON.parse(run.stdout) as Envelope<T> };
}

/** The built binary in the background, for calls that race: its exit code and envelope. */
function racing(
	args: readonly string[],
	cwd: string,
	m: M,
	actor: string,
): Promise<{ code: number | null; envelope: Envelope<NextIssue> }> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [bin, ...args, "--json"], {
			cwd,
			env: childEnv({
				PATH: process.env.PATH,
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
				SHIPFR_ACTOR: actor,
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
		child.on("error", reject);
		child.on("close", (code) => {
			try {
				resolve({ code, envelope: JSON.parse(stdout) as Envelope<NextIssue> });
			} catch {
				reject(new Error(`no envelope: ${stdout} ${stderr}`));
			}
		});
	});
}

/** Starts `shipfr mcp start` in `cwd` as `actor`. */
async function mcp(m: M, cwd: string, actor: string, name: string): Promise<Client> {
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
	const client = new Client({ name, version: "0" });
	await client.connect(transport);
	agents.push(client);
	return client;
}

async function tool<T = NextIssue>(
	client: Client,
	name: string,
	args: Record<string, unknown>,
): Promise<Envelope<T>> {
	const result = await client.callTool({ name, arguments: args });
	return result.structuredContent as unknown as Envelope<T>;
}

/** POSTs to the running service's HTTP API with its token, as any client may. */
async function http<T>(m: M, method: string, body: unknown): Promise<Outcome<T>> {
	const record = serviceFiles(m).read();
	if (record === null) throw new Error("no service");
	const answer = await fetch(`${record.address}/v1/${method}`, {
		method: "POST",
		headers: { authorization: `Bearer ${record.token}`, "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	return (await answer.json()) as Outcome<T>;
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

/** The error of a failed envelope (CLI, MCP) or outcome (HTTP), in the fields every surface shares. */
interface AnyError {
	readonly code: string;
	readonly message: string;
	readonly hint?: string | null;
	readonly details?: unknown;
}

function errorOf(envelope: Envelope<unknown> | Outcome<unknown>): AnyError {
	if (envelope.ok) throw new Error("expected a failure");
	return envelope.error;
}

/** The issue files' bytes, by name. */
function issueBytes(dir: string): Record<string, string> {
	const folder = join(dir, ".shipfr", "issues");
	return Object.fromEntries(
		readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), "utf8")]),
	);
}

/** Git in the machine's temporary HOME, with no system configuration. */
function git(m: M, cwd: string, ...args: string[]): void {
	const run = spawnSync(
		"git",
		[
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.invalid",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{
			cwd,
			env: { PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
			encoding: "utf8",
		},
	);
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
}

const HOLDER = { token: "h".repeat(43), actor: "ship-http", via: "http test" };

describe("shipfr issue next (AC1)", () => {
	it("prints the first ready issue and writes nothing; --json gives issue ready's first row; next is the same", async () => {
		const { m, atlas } = await registered();
		const before = snapshot(m.home);
		const text = await m.run(["issue", "next"], join(atlas, "src"));
		expect(text.code).toBe(0);
		expect(text.stdout).toContain("Next: ATL-43  Show trip dates in the header\n");
		expect(text.stdout).toContain("Claim it with `shipfr issue next --claim`");
		const next = success<NextIssue>(await m.run(["issue", "next", "--json"], atlas));
		expect(next.command).toBe("issue.next");
		const ready = success<ReadyList>(await m.run(["issue", "ready", "--json"], atlas)).data;
		expect(next.data.issue).toStrictEqual(ready.issues[0]);
		expect(next.data.claim).toBeNull();
		const alias = success<NextIssue>(await m.run(["next", "--json"], atlas));
		expect(alias.command).toBe("issue.next");
		expect(alias.data).toStrictEqual(next.data);
		// Nothing written, not even runtime.sqlite.
		expect(snapshot(m.home)).toStrictEqual(before);
		// The registry and the activity log `project add` started (ADR 0024), both as they were.
		expect(readdirSync(m.data)).toStrictEqual(["activity.sqlite", "config.json"]);
	});
});

describe("next --claim picks and claims in one step (AC2)", () => {
	it("from the CLI, MCP and HTTP: the issue, its revision and the claim, with the status unchanged", async () => {
		const { m, dir } = await queue(3);
		const files = issueBytes(dir);

		const viaCli = cli<NextIssue>(["next", "--claim", "--for", "30m"], dir, m);
		expect(viaCli.code).toBe(0);
		const one = data(viaCli.envelope);
		expect(one.issue).toMatchObject({ id: "QUE-1", status: "todo" });
		expect(one.issue?.revision).toMatch(/^sha256:[0-9a-f]{64}$/);
		expect(one.claim).toMatchObject({ actor: "ship-cl", via: "cli", generation: 1 });
		expect(Date.parse(one.claim?.expires_at ?? "") - Date.parse(one.claim?.claimed_at ?? "")).toBe(
			30 * 60_000,
		);

		await startService(m);
		const agent = await mcp(m, dir, "ship-cx", "agent");
		const two = data(await tool(agent, "issue_next", { claim: true }));
		expect(two.issue?.id).toBe("QUE-2");
		expect(two.claim).toMatchObject({ actor: "ship-cx", via: "mcp agent" });

		const three = await http<NextIssue>(m, "nextIssue", {
			scope: { cwd: dir },
			claim: true,
			holder: HOLDER,
		});
		if (!three.ok) throw new Error(JSON.stringify(three.error));
		expect(three.value.issue?.id).toBe("QUE-3");
		expect(three.value.claim).toMatchObject({ actor: "ship-http", via: "http test" });
		expect(JSON.stringify(three)).not.toContain(HOLDER.token);

		// Each claim is the one issue show gives; no issue file changed, so every status is as it was.
		for (const [ref, claim] of [
			["QUE-1", one.claim],
			["QUE-2", two.claim],
			["QUE-3", three.value.claim],
		] as const) {
			const shown = data(cli<IssueShow>(["issue", "show", ref], dir, m).envelope);
			expect(shown.issue.status).toBe("todo");
			expect(shown.claim).toStrictEqual(claim);
		}
		expect(issueBytes(dir)).toStrictEqual(files);
	});
});

describe("two agents asking at once never get the same issue (AC3)", () => {
	it("two CLI processes without a service, 20 of 20 with two issues ready", async () => {
		const { m, dir } = await queue(40);
		for (let round = 0; round < 20; round += 1) {
			const answers = await Promise.all([
				turn(() => racing(["next", "--claim"], dir, m, "left")),
				turn(() => racing(["next", "--claim"], dir, m, "right")),
			]);
			expect(answers.map((a) => a.code)).toStrictEqual([0, 0]);
			const taken = answers.map((a) => data(a.envelope).issue?.id).sort();
			// The two first ready issues, one each, in order.
			expect(new Set(taken)).toStrictEqual(
				new Set([`QUE-${2 * round + 1}`, `QUE-${2 * round + 2}`]),
			);
		}
		expect(readdirSync(m.data)).not.toContain("service");
	});

	it("two CLI processes without a service, 20 of 20 with one issue ready: one wins, one gets ready.none", async () => {
		const { m, dir } = await queue(0);
		for (let round = 0; round < 20; round += 1) {
			await create(m, dir, round + 1);
			const answers = await Promise.all([
				turn(() => racing(["next", "--claim"], dir, m, "left")),
				turn(() => racing(["next", "--claim"], dir, m, "right")),
			]);
			const won = answers.filter((a) => a.envelope.ok);
			const lost = answers.filter((a) => !a.envelope.ok);
			expect(won).toHaveLength(1);
			expect(lost).toHaveLength(1);
			expect(data((won[0] as (typeof answers)[0]).envelope).issue?.id).toBe(`QUE-${round + 1}`);
			const loser = lost[0] as (typeof answers)[0];
			expect(loser.code).toBe(3);
			expect(errorOf(loser.envelope)).toMatchObject({
				code: "ready.none",
				category: "not_found",
				details: {
					ready: 0,
					excluded: {
						invalid: 0,
						state: 0,
						blocked: 0,
						waiting: 0,
						sub_issues: 0,
						claimed: round + 1,
					},
				},
			});
		}
	});

	it("two MCP agents through one service, 20 of 20 with two issues ready", async () => {
		const { m, dir } = await queue(40);
		await startService(m);
		const one = await mcp(m, dir, "ship-cl", "agent-one");
		const two = await mcp(m, dir, "ship-cx", "agent-two");
		for (let round = 0; round < 20; round += 1) {
			const answers = await Promise.all([
				turn(() => tool(one, "issue_next", { claim: true })),
				turn(() => tool(two, "issue_next", { claim: true })),
			]);
			const taken = answers.map((a) => data(a).issue?.id);
			expect(new Set(taken)).toStrictEqual(
				new Set([`QUE-${2 * round + 1}`, `QUE-${2 * round + 2}`]),
			);
		}
	});

	it("two MCP agents through one service, 20 of 20 with one issue ready: one wins, one gets ready.none", async () => {
		const { m, dir } = await queue(0);
		await startService(m);
		const one = await mcp(m, dir, "ship-cl", "agent-one");
		const two = await mcp(m, dir, "ship-cx", "agent-two");
		for (let round = 0; round < 20; round += 1) {
			await create(m, dir, round + 1);
			const answers = await Promise.all([
				turn(() => tool(one, "issue_next", { claim: true })),
				turn(() => tool(two, "issue_next", { claim: true })),
			]);
			const won = answers.filter((a) => a.ok);
			expect(won).toHaveLength(1);
			expect(data(won[0] as Envelope<NextIssue>).issue?.id).toBe(`QUE-${round + 1}`);
			expect(errorOf(answers.find((a) => !a.ok) as Envelope<NextIssue>)).toMatchObject({
				code: "ready.none",
				details: { ready: 0, excluded: { claimed: round + 1 } },
			});
		}
	});
});

describe("idempotency (AC4)", () => {
	it("a retry with the same key returns the same issue and claims nothing more; other arguments are refused", async () => {
		const { m, dir } = await queue(3);
		const key = ["--idempotency-key", "pick-1"];
		const first = cli<NextIssue>(["next", "--claim", ...key], dir, m);
		expect(first.code).toBe(0);
		const again = cli<NextIssue>(["issue", "next", "--claim", ...key], dir, m);
		expect(again.code).toBe(0);
		expect(data(again.envelope)).toStrictEqual(data(first.envelope));
		expect(again.envelope.ok ? again.envelope.meta.warnings.map((w) => w.code) : []).toContain(
			"idempotency.replayed",
		);
		const ready = data(cli<ReadyList>(["issue", "ready"], dir, m).envelope);
		expect(ready.excluded.claimed).toBe(1);
		expect(ready.issues.map((issue) => issue.id)).toStrictEqual(["QUE-2", "QUE-3"]);

		const reused = cli<NextIssue>(["next", "--claim", "--for", "30m", ...key], dir, m);
		expect(reused.code).toBe(4);
		expect(errorOf(reused.envelope)).toMatchObject({
			code: "conflict.idempotency_reused",
			details: { idempotency_key: "pick-1", operation: "issue.next" },
		});
		expect(data(cli<ReadyList>(["issue", "ready"], dir, m).envelope).excluded.claimed).toBe(1);
	});
});

describe("nothing ready, and a paused project, over CLI, MCP and HTTP (AC5)", () => {
	it("give the same code and hint on every surface", async () => {
		const m = machine();
		const repo = m.project("atlas");
		git(m, repo, "init", "-q", "-b", "main");
		git(m, repo, "add", "-A");
		git(m, repo, "commit", "-q", "-m", "atlas");
		expect(shipfr(["project", "add"], repo, m).code).toBe(0);
		await startService(m);
		const agent = await mcp(m, repo, "ship-cx", "agent");
		const surfaces = async (claim: boolean) => {
			const viaCli = cli<NextIssue>(["next", ...(claim ? ["--claim"] : [])], repo, m, "ship-cl");
			const viaMcp = await tool(agent, "issue_next", claim ? { claim: true } : {});
			const viaHttp = await http<NextIssue>(m, "nextIssue", {
				scope: { cwd: repo },
				...(claim ? { claim: true, holder: HOLDER } : {}),
			});
			return { viaCli, viaMcp, viaHttp };
		};
		const same = (
			answers: Awaited<ReturnType<typeof surfaces>>,
			code: string,
			exit: number,
		): AnyError => {
			const fromCli = errorOf(answers.viaCli.envelope);
			expect(answers.viaCli.code).toBe(exit);
			expect(fromCli.code).toBe(code);
			for (const other of [errorOf(answers.viaMcp), errorOf(answers.viaHttp)]) {
				expect(other.code).toBe(code);
				expect(other.hint).toBe(fromCli.hint);
				expect(other.details).toStrictEqual(fromCli.details);
			}
			return fromCli;
		};

		// Paused: Atlas's checkout is on another branch. Looking still works, with the warning; claiming is refused.
		git(m, repo, "switch", "-q", "-c", "feature-x");
		const looked = await surfaces(false);
		expect(looked.viaCli.code).toBe(0);
		for (const envelope of [looked.viaCli.envelope, looked.viaMcp]) {
			expect(data(envelope).issue?.id).toBe("ATL-43");
			expect(envelope.ok ? envelope.meta.warnings.map((w) => w.code) : []).toContain(
				"project.branch_switched",
			);
		}
		const paused = same(await surfaces(true), "conflict.branch_switched", 4);
		expect(paused.hint).toContain(`git -C ${repo} switch main`);
		expect(data(cli<ReadyList>(["issue", "ready"], repo, m).envelope).excluded.claimed).toBe(0);

		// Back on main, someone takes the one ready issue: nothing is ready for anyone, looking or claiming.
		git(m, repo, "switch", "-q", "main");
		expect(cli(["issue", "claim", "ATL-43"], repo, m, "dana").code).toBe(0);
		for (const claim of [false, true]) {
			const none = same(await surfaces(claim), "ready.none", 3);
			expect(none.message).toBe(
				"Nothing in ATL is ready to start: left out 3 not in a ready state, 1 blocked, 1 claimed.",
			);
			expect(none.hint).toContain("ask again later");
			expect(none.details).toStrictEqual({
				ready: 0,
				excluded: { invalid: 0, state: 3, blocked: 1, waiting: 0, sub_issues: 0, claimed: 1 },
			});
		}
	});
});
