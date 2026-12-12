import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createServiceClient } from "@shipfr/client";
import type {
	ClaimsReset,
	Envelope,
	IssueClaim,
	IssueEdit,
	IssueShow,
	ServiceEvent,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import {
	alive,
	bin,
	holdOffIdle,
	serviceFiles,
	shipfr,
	startService,
	until,
} from "./service-harness.ts";

// SHIP-12.6 (SHIP-39, SHIP-40): a stale agent can't change an issue's execution state, and the claim epoch ends
// every claim from before a recovery or a reset. Processes run the built binary, `test/clock-entry.ts` (the real app
// with a clock a test moves through a file, so a lease ends without waiting for it) or `test/crash-entry.ts`. Every
// service started here is stopped after the test (service-harness's afterEach); every MCP client is closed.

type M = ReturnType<typeof machine>;

const clockEntry = fileURLToPath(new URL("./clock-entry.ts", import.meta.url));
const crashEntry = fileURLToPath(new URL("./crash-entry.ts", import.meta.url));
const ATL_42 = join(".shipfr", "issues", "ATL-42-add-email-sign-in.md");
const MINUTE = 60_000;

const agents: Client[] = [];
const watchers: AbortController[] = [];
afterEach(async () => {
	for (const watcher of watchers.splice(0)) watcher.abort();
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

/** Everything a test saw, searched for tokens at the end (AC 5). */
const seen: string[] = [];
afterEach(() => {
	seen.length = 0;
});

interface World {
	readonly m: M;
	readonly atlas: string;
	/** The environment that gives a process the test's clock. */
	readonly env: Record<string, string>;
	/** Moves every clock-entry process's clock by `ms`. */
	move(ms: number): void;
}

async function registered(): Promise<World> {
	const m = machine();
	const atlas = m.project("atlas");
	await m.run(["project", "add"], atlas);
	const file = join(m.root, "clock-offset");
	writeFileSync(file, "0");
	let offset = 0;
	return {
		m,
		atlas,
		env: { SHIPFR_TEST_CLOCK_FILE: file },
		move(ms) {
			offset += ms;
			writeFileSync(file, String(offset));
		},
	};
}

/** Runs `shipfr <args> --json` as `actor` (the clock entry by default), with its exit code and envelope. */
function cli<T>(
	w: World,
	args: readonly string[],
	actor?: string,
	{ entry = clockEntry, env = {} }: { entry?: string; env?: Record<string, string> } = {},
): { code: number; envelope: Envelope<T> } {
	const run = shipfr(
		[...args, "--json"],
		w.atlas,
		w.m,
		{ ...w.env, ...(actor === undefined ? {} : { SHIPFR_ACTOR: actor }), ...env },
		entry,
	);
	seen.push(run.stdout, run.stderr);
	return { code: run.code ?? -1, envelope: JSON.parse(run.stdout) as Envelope<T> };
}

/** `shipfr mcp start` as `actor`, from the clock entry, with the SDK's client named `name`. */
async function mcp(w: World, actor: string, name: string): Promise<Client> {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [clockEntry, "mcp", "start", "--actor", actor],
		cwd: w.atlas,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: w.m.home,
			SHIPFR_HOME: w.m.data,
			NO_COLOR: "1",
			...w.env,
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

function data<T>(envelope: Envelope<T> | { envelope: Envelope<T> }): T {
	const e = "envelope" in envelope ? envelope.envelope : envelope;
	if (!e.ok) throw new Error(JSON.stringify(e.error));
	return e.data;
}

function errorOf(envelope: Envelope<unknown> | { envelope: Envelope<unknown> }) {
	const e = "envelope" in envelope ? envelope.envelope : envelope;
	if (e.ok) throw new Error(`expected a failure: ${JSON.stringify(e.data)}`);
	return e.error;
}

/** Stops the service cleanly and starts it again from the clock entry. */
async function restart(w: World): Promise<void> {
	const stop = shipfr(["service", "stop", "--json"], w.atlas, w.m, w.env, clockEntry);
	expect(stop.code).toBe(0);
	await startService(w.m, w.env, clockEntry);
}

/** The SHA-256 of every holder token the runtime store has seen. */
function storedHolders(m: M): Set<string> {
	const db = new DatabaseSync(join(m.data, "runtime.sqlite"), { readOnly: true });
	try {
		const rows = db.prepare("SELECT holder FROM claim_holders").all() as { holder: string }[];
		return new Set(rows.map((row) => row.holder));
	} finally {
		db.close();
	}
}

/** Fails if any text holds a claim token, the MCP sessions' included (as in claims.test.ts). */
function expectNoToken(m: M, texts: readonly string[]): void {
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
}

/** The project's claim epochs as runtime.sqlite keeps them. */
function epochs(m: M): unknown[] {
	const db = new DatabaseSync(join(m.data, "runtime.sqlite"), { readOnly: true });
	try {
		return db
			.prepare("SELECT epoch, reason, rotated_by FROM claim_epochs")
			.all()
			.map((row) => ({ ...row }));
	} finally {
		db.close();
	}
}

describe("a stale agent can't change the status (AC2, AC3)", () => {
	it("A claims, its lease ends, B claims: A's status change fails with its values back, B's goes through", async () => {
		const w = await registered();
		await startService(w.m, w.env, clockEntry);
		const a = await mcp(w, "agent-a", "agent-a");
		expect(
			data(await tool(a, "issue_claim", { ref: "ATL-42", lease_minutes: 1 })).claim?.generation,
		).toBe(1);
		w.move(2 * MINUTE);
		expect(data(cli<IssueClaim>(w, ["issue", "claim", "ATL-42"], "agent-b")).claim).toMatchObject({
			actor: "agent-b",
			generation: 2,
			epoch: 1,
		});

		const before = readFileSync(join(w.atlas, ATL_42), "utf8");
		const revision = data(await tool<IssueShow>(a, "issue_show", { ref: "ATL-42" })).issue.revision;
		const lost = errorOf(
			await tool(a, "issue_edit", {
				ref: "ATL-42",
				expected_revision: revision,
				status: "done",
				title: "Finished by A",
			}),
		);
		expect(lost.code).toBe("conflict.claim_lost");
		expect(lost.details).toMatchObject({
			reason: "superseded",
			generation: 2,
			your_generation: 1,
			actor: "agent-b",
			submitted: {
				ref: "ATL-42",
				expected_revision: revision,
				status: "done",
				title: "Finished by A",
			},
		});
		expect(lost.hint).toContain('issue_claim with ref "ATL-42"');
		expect(readFileSync(join(w.atlas, ATL_42), "utf8")).toBe(before);

		// B, the holder, changes the status; C, who never claimed, can't, but may change the title.
		const edited = cli<IssueEdit>(
			w,
			["issue", "edit", "ATL-42", "--status", "in_progress"],
			"agent-b",
		);
		expect(edited.code).toBe(0);
		const held = cli(w, ["issue", "edit", "ATL-42", "--status", "done"], "agent-c");
		expect(held.code).toBe(4);
		expect(errorOf(held)).toMatchObject({
			code: "conflict.claim_held",
			details: { actor: "agent-b", submitted: { ref: "ATL-42", status: "done" } },
		});
		expect(errorOf(held).hint).toMatch(
			/claim it with `shipfr issue claim ATL-42 --actor agent-c`\.$/,
		);
		expect(existsSync(join(w.m.data, "holders"))).toBe(true);
		expect(readdirSync(join(w.m.data, "holders"))).toHaveLength(1);
		expect(cli(w, ["issue", "edit", "ATL-42", "--title", "Renamed by C"], "agent-c").code).toBe(0);
		// Once B releases it, the issue is open to anyone again.
		data(cli<IssueClaim>(w, ["issue", "release", "ATL-42"], "agent-b"));
		expect(cli(w, ["issue", "edit", "ATL-42", "--status", "done"], "agent-c").code).toBe(0);
		expect(readFileSync(join(w.atlas, ATL_42), "utf8")).toContain("status: done");

		seen.push(readFileSync(serviceFiles(w.m).log, "utf8"));
		expectNoToken(w.m, seen);
	});

	it("the same with the service stopped and started between each step", async () => {
		const w = await registered();
		await startService(w.m, w.env, clockEntry);
		const a = await mcp(w, "agent-a", "agent-a");
		data(await tool(a, "issue_claim", { ref: "ATL-43", lease_minutes: 1 }));
		await restart(w);
		w.move(2 * MINUTE);
		expect(
			data(cli<IssueClaim>(w, ["issue", "claim", "ATL-43"], "agent-b")).claim?.generation,
		).toBe(2);
		await restart(w);
		const revision = data(await tool<IssueShow>(a, "issue_show", { ref: "ATL-43" })).issue.revision;
		const lost = errorOf(
			await tool(a, "issue_edit", { ref: "ATL-43", expected_revision: revision, status: "done" }),
		);
		expect(lost.details).toMatchObject({ reason: "superseded", generation: 2, your_generation: 1 });
		await restart(w);
		expect(cli(w, ["issue", "edit", "ATL-43", "--status", "review"], "agent-b").code).toBe(0);
		expectNoToken(w.m, seen);
	});
});

describe("the claim epoch (AC4)", () => {
	it("survives a clean restart and the idle exit: claims made before still pass the fence", async () => {
		const w = await registered();
		const service = await startService(w.m, { SHIPFR_SERVICE_IDLE_MS: "5000" });
		// An open event stream holds off the idle exit (events.test.ts), so the claim goes through the service however
		// long the CLI takes to start on a busy machine; the idle exit comes once the stream closes. (A claim that arrived
		// as the service stopped was cut off with UND_ERR_SOCKET, SHIP-325.)
		const stream = await holdOffIdle(w.m);
		expect(
			data(cli<IssueClaim>(w, ["issue", "claim", "ATL-42"], "agent-a", { entry: bin })).claim
				?.epoch,
		).toBe(1);
		expect(alive(service.pid)).toBe(true);
		stream.close();
		await until(() => !alive(service.pid), 30_000);
		expect(readFileSync(serviceFiles(w.m).log, "utf8")).toMatch(/stopped: idle\n/);
		// In-process after the idle exit.
		expect(
			cli(w, ["issue", "edit", "ATL-42", "--status", "in_progress"], "agent-a", { entry: bin })
				.code,
		).toBe(0);
		await startService(w.m);
		const stop = shipfr(["service", "stop", "--json"], w.atlas, w.m);
		expect(stop.code).toBe(0);
		await startService(w.m);
		expect(
			cli(w, ["issue", "edit", "ATL-42", "--status", "review"], "agent-a", { entry: bin }).code,
		).toBe(0);
		expect(
			data(cli<IssueShow>(w, ["issue", "show", "ATL-42"], undefined, { entry: bin })).claim,
		).toMatchObject({
			actor: "agent-a",
			epoch: 1,
		});
		expect(epochs(w.m)).toStrictEqual([]);
	});

	it("moves on after a recovery that found an interrupted write: old claims are refused with reset", async () => {
		const w = await registered();
		data(cli<IssueClaim>(w, ["issue", "claim", "ATL-42"], "agent-a", { entry: bin }));
		data(cli<IssueClaim>(w, ["issue", "claim", "ATL-41"], "agent-b", { entry: bin }));
		// A write killed just after its rename, then the next write to the project settles it.
		const killed = shipfr(
			["issue", "edit", "ATL-43", "--title", "Killed mid-way"],
			w.atlas,
			w.m,
			{ SHIPFR_TEST_CRASH: "renamed" },
			crashEntry,
		);
		expect(killed.code).not.toBe(0);
		expect(epochs(w.m)).toStrictEqual([]);
		expect(
			cli(w, ["issue", "edit", "ATL-43", "--title", "After the crash"], undefined, { entry: bin })
				.code,
		).toBe(0);
		expect(epochs(w.m)).toStrictEqual([{ epoch: 2, reason: "recovery", rotated_by: null }]);

		expect(
			data(cli<IssueShow>(w, ["issue", "show", "ATL-42"], undefined, { entry: bin })).claim,
		).toBeNull();
		const renew = cli(w, ["issue", "renew", "ATL-42"], "agent-a", { entry: bin });
		expect(renew.code).toBe(4);
		const reset = errorOf(renew);
		expect(reset).toMatchObject({
			code: "conflict.claim_lost",
			details: { reason: "reset", epoch: 2 },
		});
		expect(reset.message).toContain("recovered an interrupted write");
		expect(reset.hint).toContain("`shipfr issue claim ATL-42 --actor agent-a`");
		expect(
			errorOf(cli(w, ["issue", "edit", "ATL-42", "--status", "done"], "agent-a", { entry: bin }))
				.details,
		).toMatchObject({ reason: "reset" });
		expect(
			errorOf(cli(w, ["issue", "edit", "ATL-41", "--status", "done"], "agent-b", { entry: bin }))
				.details,
		).toMatchObject({ reason: "reset" });
		// Claiming again gives a new generation in the new epoch, and the fence lets it through.
		expect(
			data(cli<IssueClaim>(w, ["issue", "claim", "ATL-42"], "agent-a", { entry: bin })).claim,
		).toMatchObject({
			generation: 2,
			epoch: 2,
		});
		expect(
			cli(w, ["issue", "edit", "ATL-42", "--status", "done"], "agent-a", { entry: bin }).code,
		).toBe(0);
	});

	it("moves on with project reset-claims, which says how many it ended and tells clients", async () => {
		const w = await registered();
		await startService(w.m);
		const record = serviceFiles(w.m).read();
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

		data(cli<IssueClaim>(w, ["issue", "claim", "ATL-42"], "agent-a", { entry: bin }));
		data(cli<IssueClaim>(w, ["issue", "claim", "ATL-41"], "agent-b", { entry: bin }));
		const reset = data(cli<ClaimsReset>(w, ["project", "reset-claims"], "dana", { entry: bin }));
		expect(reset).toMatchObject({ epoch: 2, ended: 2 });
		expect(epochs(w.m)).toStrictEqual([{ epoch: 2, reason: "reset", rotated_by: "dana" }]);
		await until(() => events.some((e) => e.type === "change" && e.kind === "project.claims_reset"));
		const renew = errorOf(cli(w, ["issue", "renew", "ATL-42"], "agent-a", { entry: bin }));
		expect(renew.details).toMatchObject({ reason: "reset" });
		expect(renew.message).toContain("dana reset the project's claims");
		const human = shipfr(["project", "reset-claims", "--actor", "dana"], w.atlas, w.m);
		expect(human.code).toBe(0);
		expect(human.stdout).toContain("Reset the claims: none was live");
		seen.push(JSON.stringify(events), readFileSync(serviceFiles(w.m).log, "utf8"));
		expectNoToken(w.m, seen);
	});
});

describe("the claim by handle (AC5)", () => {
	it("issue edit takes --actor and no token option", () => {
		const m = machine();
		const help = shipfr(["issue", "edit", "--help"], m.home, m);
		expect(help.code).toBe(0);
		expect(help.stdout).toContain("--actor");
		expect(help.stdout.toLowerCase()).not.toContain("token");
		expect(
			shipfr(["issue", "edit", "ATL-1", "--status", "done", "--token", "x"], m.home, m).code,
		).toBe(2);
		const reset = shipfr(["project", "reset-claims", "--help"], m.home, m);
		expect(reset.stdout.toLowerCase()).not.toContain("token");
	});
});
