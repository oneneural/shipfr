import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentProfile } from "@shipfr/contracts";
import { type AgentsDecision, errorText } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { createFileAgents } from "../src/index.ts";
import { failing } from "./failing-ops.ts";
import { QUEUED_LOCK, queues } from "./queued.ts";
import { snapshot, tempFolder } from "./temp.ts";

const profile = (name: string, extra: Partial<AgentProfile> = {}): AgentProfile => ({
	name,
	client: null,
	notes: null,
	added_at: "2026-12-03T09:00:00.000Z",
	...extra,
});
const add = (agent: AgentProfile) => (): AgentsDecision => ({ kind: "add", agent });
const remove = (agent: AgentProfile) => (): AgentsDecision => ({ kind: "remove", agent });

describe("reading agent profiles (ADR 0014)", () => {
	it("is empty and creates nothing when the data folder doesn't exist", async () => {
		const data = join(tempFolder(), "data");
		const agents = createFileAgents(data);
		expect(await agents.read()).toStrictEqual({ exists: false, agents: [] });
		expect(agents.path).toBe(join(data, "agents.json"));
		expect(existsSync(data)).toBe(false);
	});

	it.each([
		["not JSON", "{"],
		["not an object", "[]"],
		["no schema_version", '{"agents":[]}'],
		["a newer schema_version", '{"schema_version":2,"agents":[]}'],
		["agents not a list", '{"schema_version":1,"agents":{}}'],
		["a bad name", '{"schema_version":1,"agents":[{"name":"Ship CL","added_at":"t"}]}'],
		["no added_at", '{"schema_version":1,"agents":[{"name":"ship-cl"}]}'],
		[
			"a client that isn't text",
			'{"schema_version":1,"agents":[{"name":"a","client":1,"added_at":"t"}]}',
		],
		[
			"a name twice",
			'{"schema_version":1,"agents":[{"name":"a","added_at":"t"},{"name":"a","added_at":"t"}]}',
		],
	])("reports %s as agents_invalid and never overwrites it", async (_why, text) => {
		const data = tempFolder();
		writeFileSync(join(data, "agents.json"), text);
		const before = snapshot(data);
		const agents = createFileAgents(data);
		await expect(agents.read()).rejects.toMatchObject({
			error: { code: "store.agents_invalid", details: { path: join(data, "agents.json") } },
		});
		await expect(agents.update(add(profile("ship-cl")))).rejects.toMatchObject({
			error: { code: "store.agents_invalid" },
		});
		expect(snapshot(data)["./agents.json"]).toBe(before["./agents.json"]);
		expect(existsSync(join(data, "agents.lock"))).toBe(false);
	});
});

describe("agent profiles that aren't JSON", () => {
	it("keep the parser's error as the cause, so a log line never quotes the file (ADR 0033)", async () => {
		const data = tempFolder();
		writeFileSync(join(data, "agents.json"), '{"schema_version": 1, "agents": [planted');
		const failure = await createFileAgents(data)
			.read()
			.then(
				() => undefined,
				(error: unknown) => error,
			);
		expect((failure as Error).cause).toBeInstanceOf(SyntaxError);
		expect(errorText(failure)).toBe("(PortFailure, store.agents_invalid; SyntaxError)");
		// The person's message names the position, never the parser's quote of the text (review r2).
		expect((failure as Error).message).toContain("are not valid JSON at line 1, column 34.");
		expect((failure as Error).message).not.toContain("planted");
	});
});

describe("adding and removing agent profiles", () => {
	it("creates the data folder and agents.json on the first add, without the values left out", async () => {
		const data = join(tempFolder(), "nested", "data");
		const agents = createFileAgents(data);
		const cl = profile("ship-cl", { client: "claude-code", notes: "Executor.\nOne task." });
		expect(await agents.update(add(cl))).toStrictEqual({ kind: "add", agent: cl });
		await agents.update(add(profile("ship-cx")));
		expect(JSON.parse(readFileSync(join(data, "agents.json"), "utf8"))).toStrictEqual({
			schema_version: 1,
			agents: [
				{
					name: "ship-cl",
					client: "claude-code",
					notes: "Executor.\nOne task.",
					added_at: cl.added_at,
				},
				{ name: "ship-cx", added_at: cl.added_at },
			],
		});
		expect(await agents.read()).toStrictEqual({
			exists: true,
			agents: [cl, profile("ship-cx")],
		});
		expect(Object.keys(snapshot(data)).sort()).toStrictEqual([".", "./agents.json"]);
	});

	it("writes nothing when core refuses, and hands core the profiles under the lock", async () => {
		const data = tempFolder();
		const agents = createFileAgents(data);
		await agents.update(() => ({
			kind: "refuse",
			error: { code: "conflict.agent_exists", message: "x" },
		}));
		expect(existsSync(join(data, "agents.json"))).toBe(false);
		await agents.update(add(profile("ship-cl")));
		await agents.update((current) => {
			expect(current.agents).toStrictEqual([profile("ship-cl")]);
			expect(existsSync(join(data, "agents.lock"))).toBe(true);
			return { kind: "refuse", error: { code: "conflict.agent_exists", message: "x" } };
		});
	});

	it("removes only that profile, keeping keys it doesn't know and every other entry", async () => {
		const data = tempFolder();
		writeFileSync(
			join(data, "agents.json"),
			JSON.stringify({
				schema_version: 1,
				preferences: { colour: "blue" },
				agents: [
					{ name: "ship-cl", added_at: "t", future: true },
					{ name: "ship-cx", added_at: "t", future: 2 },
				],
			}),
		);
		const agents = createFileAgents(data);
		await agents.update(remove(profile("ship-cl", { added_at: "t" })));
		await agents.update(add(profile("ship-cd")));
		expect(JSON.parse(readFileSync(join(data, "agents.json"), "utf8"))).toStrictEqual({
			schema_version: 1,
			preferences: { colour: "blue" },
			agents: [
				{ name: "ship-cx", added_at: "t", future: 2 },
				{ name: "ship-cd", added_at: "2026-12-03T09:00:00.000Z" },
			],
		});
	});

	it("keeps every one of concurrent adds", queues, async () => {
		const data = tempFolder();
		const names = ["a", "b", "c", "d", "e"];
		await Promise.all(
			names.map((n) => createFileAgents(data, { lock: QUEUED_LOCK }).update(add(profile(n)))),
		);
		const { agents } = await createFileAgents(data).read();
		expect(agents.map((a) => a.name).sort()).toStrictEqual(names);
	});

	it("reports a failed write as io.failure and leaves the file as it was", async () => {
		const data = tempFolder();
		await createFileAgents(data).update(add(profile("ship-cl")));
		const before = snapshot(data);
		await expect(
			createFileAgents(data, { fileOps: failing("rename") }).update(add(profile("ship-cx"))),
		).rejects.toMatchObject({ error: { code: "io.failure" } });
		// The file is untouched, and no temporary file or lock is left (the folder's own time changes).
		const after = snapshot(data);
		expect(after["./agents.json"]).toBe(before["./agents.json"]);
		expect(Object.keys(after).sort()).toStrictEqual([".", "./agents.json"]);
	});
});
