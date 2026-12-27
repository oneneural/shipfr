import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createServiceClient } from "@shipfr/client";
import type {
	Envelope,
	IssueClaim,
	IssueList,
	IssueShow,
	LiveClaimList,
	ServiceEvent,
} from "@shipfr/contracts";
import { nodeFolderGuard } from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { expectPrivate } from "../../../test/private.ts";
import { unlistableFolder } from "../../../test/read-only-folder.ts";
import { main } from "../src/compose.ts";
import { machine, snapshot } from "./harness.ts";
import { turn } from "./racing.ts";
import {
	alive,
	bin,
	holdOffIdle,
	serviceFiles,
	shipfr,
	startService,
	until,
} from "./service-harness.ts";

// SHIP-12.5: claims from the built binary and in-process, through the service and over MCP. Every service started
// here is stopped after the test (service-harness's afterEach); every MCP client is closed.

type M = ReturnType<typeof machine>;

const agents: Client[] = [];
const watchers: AbortController[] = [];
afterEach(async () => {
	for (const watcher of watchers.splice(0)) watcher.abort();
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

/** Everything a test saw: every output, envelope and event, searched for tokens at the end. */
const seen: string[] = [];
afterEach(() => {
	seen.length = 0;
});

async function registered(): Promise<{ m: M; atlas: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	await m.run(["project", "add"], atlas);
	return { m, atlas };
}

/** Runs the built binary as `actor` and parses its envelope. */
function json<T>(args: readonly string[], cwd: string, m: M, actor?: string): Envelope<T> {
	const run = shipfr(
		[...args, "--json"],
		cwd,
		m,
		actor === undefined ? {} : { SHIPFR_ACTOR: actor },
	);
	seen.push(run.stdout, run.stderr);
	return JSON.parse(run.stdout) as Envelope<T>;
}

/** The built binary run in the background, for claims that race. */
function racing(
	args: readonly string[],
	cwd: string,
	m: M,
	actor: string,
): Promise<Envelope<IssueClaim>> {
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
		child.on("close", () => {
			seen.push(stdout, stderr);
			try {
				resolve(JSON.parse(stdout) as Envelope<IssueClaim>);
			} catch {
				reject(new Error(`no envelope: ${stdout} ${stderr}`));
			}
		});
	});
}

/** A clock a test moves by hand. */
function handClock(start: string) {
	let now = Date.parse(start);
	return {
		clock: { now: () => new Date(now) },
		set: (iso: string) => {
			now = Date.parse(iso);
		},
		add: (ms: number) => {
			now += ms;
		},
	};
}

/** Runs `shipfr` in-process as `actor`, with the given clock. */
async function at(
	m: M,
	clock: { now(): Date },
	args: readonly string[],
	cwd: string,
	actor: string,
): Promise<{ code: number; envelope: Envelope<IssueClaim> }> {
	let stdout = "";
	let stderr = "";
	const code = await main({
		argv: [...args, "--json"],
		cwd,
		env: { HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1", SHIPFR_ACTOR: actor },
		platform: process.platform,
		home: m.home,
		stdin: {
			isTTY: false,
			async *[Symbol.asyncIterator]() {
				yield "";
			},
		},
		stdout: { write: (text: string) => (stdout += text), isTTY: false },
		stderr: { write: (text: string) => (stderr += text), isTTY: false },
		clock,
	});
	seen.push(stdout, stderr);
	return { code, envelope: JSON.parse(stdout) as Envelope<IssueClaim> };
}

/** Starts `shipfr mcp start` in `cwd` as `actor`, with the SDK's client named `name`. */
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
	transport.stderr?.on("data", (chunk: Buffer) => seen.push(chunk.toString("utf8")));
	const client = new Client({ name, version: "0" });
	await client.connect(transport);
	agents.push(client);
	return client;
}

async function tool<T = IssueClaim>(
	client: Client,
	name: string,
	args: Record<string, unknown>,
): Promise<Envelope<T>> {
	const result = await client.callTool({ name, arguments: args });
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

/** The SHA-256 of every holder token the runtime store has seen. */
function storedHolders(m: M): Set<string> {
	const db = new DatabaseSync(join(m.data, "runtime.sqlite"), { readOnly: true });
	try {
		const rows = db.prepare("SELECT holder FROM claims").all() as { holder: string }[];
		return new Set(rows.map((row) => row.holder));
	} finally {
		db.close();
	}
}

/**
 * Fails if any text holds a claim token: each 43-character run of base64url characters (a token's form) is hashed
 * and compared with the holders the store has seen, so the MCP sessions' tokens, which only their processes know,
 * are checked too, as are the CLI's files.
 */
function expectNoToken(m: M, texts: readonly string[]): void {
	const holders = storedHolders(m);
	expect(holders.size).toBeGreaterThan(0);
	const files = existsSync(join(m.data, "holders")) ? readdirSync(join(m.data, "holders")) : [];
	const cliTokens = files.map((name) => readFileSync(join(m.data, "holders", name), "utf8").trim());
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
}

describe("shipfr issue claim, renew, release and revoke (AC1)", () => {
	it("give one owner, a conflict naming them, and the owner in issue show", async () => {
		const { m, atlas } = await registered();
		const before = snapshot(atlas);

		const claimed = data(json<IssueClaim>(["issue", "claim", "ATL-42"], atlas, m, "ship-cl"));
		expect(claimed).toMatchObject({
			issue: { id: "ATL-42" },
			change: "claimed",
			claim: { actor: "ship-cl", via: "cli", generation: 1 },
		});
		const { claim } = claimed;
		if (claim === null) throw new Error("no claim");
		expect(Date.parse(claim.expires_at) - Date.parse(claim.claimed_at)).toBe(60 * 60_000);

		const held = shipfr(["issue", "claim", "ATL-42"], atlas, m, { SHIPFR_ACTOR: "ship-cx" });
		seen.push(held.stdout, held.stderr);
		expect(held.code).toBe(4);
		expect(held.stderr).toContain("ATL-42 is claimed by ship-cl (cli) until");
		expect(held.stderr).toContain("--actor");
		const heldJson = errorOf(json(["issue", "claim", "ATL-42"], atlas, m, "ship-cx"));
		expect(heldJson).toMatchObject({
			code: "conflict.claim_held",
			details: { actor: "ship-cl", via: "cli", generation: 1, expires_at: claim.expires_at },
		});

		const shown = data(json<IssueShow>(["issue", "show", "ATL-42"], atlas, m));
		expect(shown.claim).toStrictEqual(claim);
		const text = shipfr(["issue", "show", "ATL-42"], atlas, m);
		seen.push(text.stdout);
		expect(text.stdout).toMatch(/Claimed by\s+ship-cl \(cli\) until/);

		const renewed = data(
			json<IssueClaim>(["issue", "renew", "ATL-42", "--for", "2h"], atlas, m, "ship-cl"),
		);
		expect(renewed.change).toBe("renewed");
		expect(renewed.claim?.generation).toBe(1);
		const renewedClaim = renewed.claim;
		if (renewedClaim === null) throw new Error("no claim");
		expect(Date.parse(renewedClaim.expires_at) - Date.parse(renewedClaim.renewed_at)).toBe(
			2 * 60 * 60_000,
		);

		expect(
			data(json<IssueClaim>(["issue", "release", "ATL-42"], atlas, m, "ship-cl")),
		).toMatchObject({ change: "released", claim: null });
		expect(data(json<IssueClaim>(["issue", "release", "ATL-42"], atlas, m, "ship-cl")).change).toBe(
			"none",
		);
		expect(data(json<IssueShow>(["issue", "show", "ATL-42"], atlas, m)).claim).toBeNull();

		const second = data(json<IssueClaim>(["issue", "claim", "ATL-42"], atlas, m, "ship-cx"));
		expect(second.claim).toMatchObject({ actor: "ship-cx", generation: 2 });
		const revoked = data(json<IssueClaim>(["issue", "revoke", "ATL-42"], atlas, m, "dana"));
		expect(revoked).toMatchObject({ change: "revoked", claim: null });
		expect(errorOf(json(["issue", "renew", "ATL-42"], atlas, m, "ship-cx"))).toMatchObject({
			code: "conflict.claim_lost",
			details: { reason: "revoked" },
		});

		// Claims live only in the data folder: the project is byte for byte as it was.
		expect(snapshot(atlas)).toStrictEqual(before);
		const holders = join(m.data, "holders");
		await expectPrivate(holders, 0o700, nodeFolderGuard.read);
		expect(readdirSync(holders)).toHaveLength(2);
		for (const name of readdirSync(holders)) {
			await expectPrivate(join(holders, name), 0o600, nodeFolderGuard.read);
		}
		expectNoToken(m, seen);
	});

	it("never takes a token on the command line", () => {
		const m = machine();
		for (const command of ["claim", "renew", "release", "revoke"]) {
			const help = shipfr(["issue", command, "--help"], m.home, m);
			expect(help.code).toBe(0);
			expect(help.stdout.toLowerCase()).not.toContain("token");
			const refused = shipfr(["issue", command, "ATL-1", "--token", "x"], m.home, m);
			expect(refused.code).toBe(2);
		}
	});
});

describe("a lease against the clock (AC3)", () => {
	it("expires lazily, can then be claimed by another actor, and is never extended by a clock moving back", async () => {
		const { m, atlas } = await registered();
		const { clock, set, add } = handClock("2026-12-02T10:00:00.000Z");

		expect(
			(await at(m, clock, ["issue", "claim", "ATL-42", "--for", "30m"], atlas, "a")).code,
		).toBe(0);
		add(30 * 60_000 - 1);
		expect(
			errorOf((await at(m, clock, ["issue", "claim", "ATL-42"], atlas, "b")).envelope).code,
		).toBe("conflict.claim_held");
		add(1);
		// Exactly at expires_at the lease is over: renewing it is lost, and another actor takes it.
		expect(
			errorOf((await at(m, clock, ["issue", "renew", "ATL-42"], atlas, "a")).envelope),
		).toMatchObject({ code: "conflict.claim_lost", details: { reason: "expired" } });
		expect(
			data((await at(m, clock, ["issue", "claim", "ATL-42"], atlas, "b")).envelope).claim,
		).toMatchObject({ actor: "b", generation: 2 });

		// A jitter of half a second back changes nothing.
		set("2026-12-02T11:00:00.000Z");
		expect((await at(m, clock, ["issue", "claim", "ATL-41"], atlas, "c")).code).toBe(0);
		add(-500);
		expect(
			errorOf((await at(m, clock, ["issue", "claim", "ATL-41"], atlas, "d")).envelope).code,
		).toBe("conflict.claim_held");
		// An hour back: the leases live at the high-water time are over, never lengthened by the hour.
		set("2026-12-02T10:00:00.000Z");
		expect(
			data((await at(m, clock, ["issue", "claim", "ATL-41"], atlas, "d")).envelope).claim,
		).toMatchObject({ actor: "d", generation: 2, expires_at: "2026-12-02T11:00:00.000Z" });
		// c's lease is over; d holds the issue now, and c is told it was superseded (SHIP-12.6).
		expect(
			errorOf((await at(m, clock, ["issue", "renew", "ATL-41"], atlas, "c")).envelope),
		).toMatchObject({
			code: "conflict.claim_lost",
			details: { reason: "superseded", actor: "d", generation: 2, your_generation: 1 },
		});
		expect(
			data((await at(m, clock, ["issue", "release", "ATL-41"], atlas, "d")).envelope).change,
		).toBe("released");
		expect(
			errorOf((await at(m, clock, ["issue", "renew", "ATL-41"], atlas, "c")).envelope),
		).toMatchObject({ code: "conflict.claim_lost", details: { reason: "superseded" } });
		expect(
			errorOf((await at(m, clock, ["issue", "renew", "ATL-41"], atlas, "e")).envelope),
		).toMatchObject({ code: "conflict.claim_lost", details: { reason: "never" } });
	});
});

describe("simultaneous claims give one owner (AC2)", () => {
	it("from two MCP clients, 20 of 20", async () => {
		const { m, atlas } = await registered();
		await startService(m);
		const one = await mcp(m, atlas, "ship-cl", "agent-one");
		const two = await mcp(m, atlas, "ship-cx", "agent-two");
		for (let round = 0; round < 20; round += 1) {
			const answers = await Promise.all([
				turn(() => tool(one, "issue_claim", { ref: "ATL-42" })),
				turn(() => tool(two, "issue_claim", { ref: "ATL-42" })),
			]);
			const won = answers.filter((a) => a.ok);
			const lost = answers.filter((a) => !a.ok);
			expect(won).toHaveLength(1);
			expect(lost).toHaveLength(1);
			const owner = data(won[0] as Envelope<IssueClaim>).claim;
			expect(owner?.generation).toBe(round + 1);
			expect(errorOf(lost[0] as Envelope<unknown>)).toMatchObject({
				code: "conflict.claim_held",
				details: { actor: owner?.actor, via: owner?.via, expires_at: owner?.expires_at },
			});
			const winner = answers[0]?.ok ? one : two;
			expect(data(await tool(winner, "issue_release", { ref: "ATL-42" })).change).toBe("released");
		}
		const shown = data(await tool<IssueShow>(one, "issue_show", { ref: "ATL-42" }));
		expect(shown.claim).toBeNull();
		expectNoToken(m, seen);
	});

	it("from the CLI against MCP, 20 of 20, and from two CLI processes in-process", async () => {
		const { m, atlas } = await registered();
		// No service: two processes claim in-process, racing on runtime.sqlite.
		for (let round = 0; round < 5; round += 1) {
			const answers = await Promise.all([
				turn(() => racing(["issue", "claim", "ATL-41"], atlas, m, "left")),
				turn(() => racing(["issue", "claim", "ATL-41"], atlas, m, "right")),
			]);
			expect(answers.filter((a) => a.ok)).toHaveLength(1);
			const winner = answers[0]?.ok ? "left" : "right";
			expect(errorOf(answers.find((a) => !a.ok) as Envelope<unknown>)).toMatchObject({
				code: "conflict.claim_held",
				details: { actor: winner },
			});
			expect(data(json<IssueClaim>(["issue", "release", "ATL-41"], atlas, m, winner)).change).toBe(
				"released",
			);
		}

		await startService(m);
		const agent = await mcp(m, atlas, "ship-cx", "agent");
		for (let round = 0; round < 20; round += 1) {
			const [cli, viaMcp] = await Promise.all([
				turn(() => racing(["issue", "claim", "ATL-42"], atlas, m, "ship-cl")),
				turn(() => tool(agent, "issue_claim", { ref: "ATL-42" })),
			]);
			expect([cli.ok, viaMcp.ok].filter(Boolean)).toHaveLength(1);
			const loser = cli.ok ? viaMcp : cli;
			expect(errorOf(loser)).toMatchObject({
				code: "conflict.claim_held",
				details: { actor: cli.ok ? "ship-cl" : "ship-cx", via: cli.ok ? "cli" : "mcp agent" },
			});
			if (cli.ok) {
				expect(
					data(json<IssueClaim>(["issue", "release", "ATL-42"], atlas, m, "ship-cl")).change,
				).toBe("released");
			} else {
				expect(data(await tool(agent, "issue_release", { ref: "ATL-42" })).change).toBe("released");
			}
		}
		expectNoToken(m, seen);
	});
});

describe("tokens stay secret (AC4)", () => {
	it("in no output, MCP result, event or the service's log", async () => {
		const { m, atlas } = await registered();
		await startService(m);
		const record = serviceFiles(m).read();
		if (record === null) throw new Error("no service");
		const client = createServiceClient({ address: record.address, token: record.token });
		const events: ServiceEvent[] = [];
		const controller = new AbortController();
		watchers.push(controller);
		void client.subscribe({
			onEvent: (event) => events.push(event),
			signal: controller.signal,
			retryMs: 50,
		});
		await until(() => events.length > 0);

		const agent = await mcp(m, atlas, "ship-cx", "agent");
		const { tools } = await agent.listTools();
		seen.push(JSON.stringify(tools));
		for (const command of ["claim", "renew", "release"]) {
			json(["issue", command, "ATL-42"], atlas, m, "ship-cl");
			await tool(agent, `issue_${command}`, { ref: "ATL-41" });
		}
		json(["issue", "claim", "ATL-43"], atlas, m, "ship-cl");
		await tool(agent, "issue_claim", { ref: "ATL-43" });
		await tool(agent, "issue_claim", { ref: "ATL-9" });
		json(["issue", "claim", "ATL-9"], atlas, m, "ship-cl");
		json(["issue", "revoke", "ATL-9"], atlas, m, "dana");
		await tool(agent, "issue_renew", { ref: "ATL-9" });
		await tool<IssueShow>(agent, "issue_show", { ref: "ATL-43" });
		json(["issue", "show", "ATL-43"], atlas, m);

		await until(() => events.filter((e) => e.type === "change").length >= 8);
		const kinds = events.flatMap((e) => (e.type === "change" ? [e.kind] : []));
		expect(new Set(kinds)).toStrictEqual(
			new Set([
				"issue.claimed",
				"issue.claim_renewed",
				"issue.claim_released",
				"issue.claim_revoked",
			]),
		);
		seen.push(JSON.stringify(events), readFileSync(serviceFiles(m).log, "utf8"));
		expectNoToken(m, seen);
	});
});

describe("claims outlive the service (AC5)", () => {
	it("are honoured in-process and through the service, both ways, across an idle exit and a restart", async () => {
		const { m, atlas } = await registered();
		// In-process first, honoured by the service.
		data(json<IssueClaim>(["issue", "claim", "ATL-42"], atlas, m, "ship-cl"));
		const service = await startService(m, { SHIPFR_SERVICE_IDLE_MS: "5000" });
		// Held off the idle exit until these went through it, however long each CLI takes to start (SHIP-325).
		const stream = await holdOffIdle(m);
		expect(errorOf(json(["issue", "claim", "ATL-42"], atlas, m, "ship-cx")).code).toBe(
			"conflict.claim_held",
		);
		expect(data(json<IssueClaim>(["issue", "renew", "ATL-42"], atlas, m, "ship-cl")).change).toBe(
			"renewed",
		);
		// Through the service, then honoured in-process once it has exited on idle.
		data(json<IssueClaim>(["issue", "claim", "ATL-41"], atlas, m, "ship-cx"));
		expect(alive(service.pid)).toBe(true);
		stream.close();
		await until(() => !alive(service.pid), 30_000);
		expect(serviceFiles(m).read()).toBeNull();
		expect(errorOf(json(["issue", "claim", "ATL-41"], atlas, m, "ship-cl")).details).toMatchObject({
			actor: "ship-cx",
		});
		expect(data(json<IssueShow>(["issue", "show", "ATL-42"], atlas, m)).claim?.actor).toBe(
			"ship-cl",
		);
		// And after a new start.
		await startService(m);
		expect(data(json<IssueClaim>(["issue", "release", "ATL-41"], atlas, m, "ship-cx")).change).toBe(
			"released",
		);
		expect(data(json<IssueClaim>(["issue", "renew", "ATL-42"], atlas, m, "ship-cl")).change).toBe(
			"renewed",
		);
	});
});

describe("who holds each issue in a list (SHIP-260)", () => {
	it("shows in issue list's text and --json and in MCP issue_list, and goes on release", async () => {
		const { m, atlas } = await registered();
		await startService(m);
		const agent = await mcp(m, atlas, "ship-cx", "agent-one");
		const mine = data(json<IssueClaim>(["issue", "claim", "ATL-42"], atlas, m, "ship-cl")).claim;
		const theirs = data(
			await tool(agent, "issue_claim", { ref: "ATL-43", lease_minutes: 30 }),
		).claim;
		if (mine === null || theirs === null) throw new Error("no claim");

		const owners = (list: IssueList) =>
			Object.fromEntries(list.issues.map((issue) => [issue.id, issue.claim]));
		const expected = {
			"ATL-9": null,
			"ATL-31": null,
			"ATL-41": null,
			"ATL-42": mine,
			"ATL-43": theirs,
		};
		expect(owners(data(json<IssueList>(["issue", "list"], atlas, m)))).toStrictEqual(expected);
		expect(owners(data(await tool<IssueList>(agent, "issue_list", {})))).toStrictEqual(expected);
		expect(theirs).toMatchObject({ actor: "ship-cx", via: "mcp agent-one" });

		const text = shipfr(["issue", "list"], atlas, m, { TZ: "UTC" });
		seen.push(text.stdout);
		expect(text.stdout).toMatch(/\nATL-42 .* claimed by ship-cl\n/);
		expect(text.stdout).toMatch(/\nATL-43 .* claimed by ship-cx\n/);
		// The lease end in local time, then the ISO 8601 value (SHIP-261).
		const leaseText = (iso: string): string =>
			`${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC (${iso})`;
		expect(text.stdout).toContain(
			`\nClaimed\nATL-42  ship-cl (cli) until ${leaseText(mine.expires_at)}\nATL-43  ship-cx (mcp agent-one) until ${leaseText(theirs.expires_at)}\n`,
		);

		data(json<IssueClaim>(["issue", "release", "ATL-42"], atlas, m, "ship-cl"));
		expect(owners(data(await tool<IssueList>(agent, "issue_list", {})))).toStrictEqual({
			...expected,
			"ATL-42": null,
		});
		expectNoToken(m, seen);
	});
});

describe("reads with claims present", () => {
	it("issue show and issue list change no byte of the store, beyond SQLite's side files", async () => {
		const { m, atlas } = await registered();
		data(json<IssueClaim>(["issue", "claim", "ATL-42"], atlas, m, "ship-cl"));
		const runtime = join(m.data, "runtime.sqlite");
		// A read-only SQLite connection to a WAL database leaves its -wal and -shm files, which changes the data
		// folder's own entry, and issue show brings the search index's issue rows up to date (SHIP-300.3); nothing else
		// may change.
		const side = (path: string) =>
			path.endsWith("-wal") ||
			path.endsWith("-shm") ||
			path === "./shipfr-data" ||
			path === "./shipfr-data/index.sqlite";
		const without = (shot: Record<string, string>) =>
			Object.fromEntries(Object.entries(shot).filter(([path]) => !side(path)));
		const before = without(snapshot(m.home));
		const names = readdirSync(m.data);
		for (const args of [
			["issue", "show", "ATL-42"],
			["issue", "show", "ATL-41"],
			["issue", "list"],
		]) {
			await m.run(args, atlas);
			await m.run([...args, "--json"], atlas);
		}
		expect(without(snapshot(m.home))).toStrictEqual(before);
		expect(
			readdirSync(m.data)
				.filter((name) => !names.includes(name))
				.sort(),
		).toStrictEqual(
			["index.sqlite", "runtime.sqlite-shm", "runtime.sqlite-wal"].filter(
				(name) => !names.includes(name),
			),
		);
		expect(existsSync(runtime)).toBe(true);
	});
});

/** Atlas and a second project, PLN, with claude-1 holding ATL-42 and PLN-1 and codex-1 holding ATL-43. */
async function heldAcross(): Promise<{ m: M; atlas: string; plain: string }> {
	const { m, atlas } = await registered();
	const plain = m.project("plain");
	data(json(["project", "add", "--init", "--key", "PLN"], plain, m));
	data(json(["issue", "create", "--title", "Board polish"], plain, m));
	data(json<IssueClaim>(["issue", "claim", "ATL-42"], atlas, m, "claude-1"));
	data(json<IssueClaim>(["issue", "claim", "ATL-43"], atlas, m, "codex-1"));
	data(json<IssueClaim>(["issue", "claim", "PLN-1"], plain, m, "claude-1"));
	return { m, atlas, plain };
}

/** What `claim list --all` lists for `heldAcross`: each project's key and holders. */
const ACROSS = [
	["ATL", ["claude-1", "codex-1"]],
	["PLN", ["claude-1"]],
];

const byProject = (list: LiveClaimList) =>
	list.projects.map(({ project, claims }) => [project.key, claims.map(({ claim }) => claim.actor)]);

describe("who is active across the projects (SHIP-337.3)", () => {
	it("claim list --all prints every live holder, claim list the project's, and --all refuses --project", async () => {
		const { m, atlas, plain } = await heldAcross();
		const all = data(json<LiveClaimList>(["claim", "list", "--all"], m.home, m));
		expect(all.holders).toStrictEqual(["claude-1", "codex-1"]);
		expect(all.total).toBe(3);
		expect(byProject(all)).toStrictEqual(ACROSS);
		const text = shipfr(["claim", "list", "--all"], m.home, m);
		seen.push(text.stdout);
		expect(text.code).toBe(0);
		expect(text.stdout).toContain("2 agents active, 3 claims, in 2 projects");
		expect(text.stdout).toMatch(/\nPLN +[0-9a-f-]+ +claude-1 \(cli\) /);

		const here = data(json<LiveClaimList>(["claim", "list"], plain, m));
		expect(here.holders).toStrictEqual(["claude-1"]);
		expect(here.projects.map(({ project }) => project.key)).toStrictEqual(["PLN"]);

		const both = shipfr(["claim", "list", "--all", "--project", "ATL"], m.home, m);
		expect(both.code).toBe(2);
		expect(both.stderr).toContain("Give either --all or --project, not both.");

		data(json<IssueClaim>(["issue", "release", "ATL-42"], atlas, m, "claude-1"));
		data(json<IssueClaim>(["issue", "release", "PLN-1"], plain, m, "claude-1"));
		data(json<IssueClaim>(["issue", "release", "ATL-43"], atlas, m, "codex-1"));
		const none = shipfr(["claim", "list", "--all"], m.home, m);
		expect(none.stdout).toContain(
			"No agents active: no one holds a claim in any registered project.",
		);
		expectNoToken(m, seen);
	});

	// Skipped as root, where mode 000 doesn't stop a read and the test would pass whatever ShipFR read.
	it.skipIf(process.getuid?.() === 0)(
		"claim list --all reads no issue file: it answers the same with every issues folder at mode 000",
		async () => {
			const { m, atlas, plain } = await heldAcross();
			const folders = [join(atlas, ".shipfr", "issues"), join(plain, ".shipfr", "issues")];
			const listable = folders.map(unlistableFolder);
			try {
				const all = data(json<LiveClaimList>(["claim", "list", "--all"], m.home, m));
				expect(all.holders).toStrictEqual(["claude-1", "codex-1"]);
				expect(all.total).toBe(3);
				expect(byProject(all)).toStrictEqual(ACROSS);
			} finally {
				for (const undo of listable) undo();
			}
		},
	);
});
