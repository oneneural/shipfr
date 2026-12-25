import type { AgentProfile, Outcome, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import { memoryPorts } from "./memory-ports.ts";

// ADR 0014, SHIP-89: agent profiles are descriptive labels a person keeps per user; the rules are core's.

const NOW = "2026-11-29T12:34:56.789Z";

function setup() {
	const ports = memoryPorts();
	return { ports, api: createShipfr(ports) };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

describe("agent profiles", () => {
	it("adds, lists, shows and removes profiles, in the order they were added", async () => {
		const { ports, api } = setup();
		expect(value(await api.listAgents())).toStrictEqual({ agents: [], path: "/data/agents.json" });
		const cl: AgentProfile = {
			name: "ship-cl",
			client: "claude-code",
			notes: "Executor.\n\tOne task at a time.",
			added_at: NOW,
		};
		expect(
			value(await api.addAgent({ name: "ship-cl", client: "claude-code", notes: cl.notes ?? "" })),
		).toStrictEqual({ change: "added", agent: cl });
		const cx = value(await api.addAgent({ name: "ship-cx" })).agent;
		expect(cx).toStrictEqual({ name: "ship-cx", client: null, notes: null, added_at: NOW });
		expect(value(await api.listAgents()).agents).toStrictEqual([cl, cx]);
		expect(value(await api.showAgent({ name: "ship-cl" }))).toStrictEqual(cl);
		expect(value(await api.removeAgent({ name: "ship-cl" }))).toStrictEqual({
			change: "removed",
			agent: cl,
		});
		expect(value(await api.listAgents()).agents).toStrictEqual([cx]);
		expect(ports.agents.writes).toBe(3);
	});

	it("keeps names unique: a second add is conflict.agent_exists and writes nothing", async () => {
		const { ports, api } = setup();
		value(await api.addAgent({ name: "ship-cl" }));
		const refused = error(await api.addAgent({ name: "ship-cl", client: "codex" }));
		expect(refused).toMatchObject({
			code: "conflict.agent_exists",
			details: { name: "ship-cl", agent: { name: "ship-cl", client: null } },
		});
		expect(refused.hint).toContain("shipfr agent remove ship-cl");
		expect(ports.agents.writes).toBe(1);
	});

	it("answers an unknown name with not_found.agent and the known names", async () => {
		const { ports, api } = setup();
		const none = error(await api.showAgent({ name: "agent-1" }));
		expect(none).toMatchObject({
			code: "not_found.agent",
			details: { name: "agent-1", agents: [] },
		});
		expect(none.hint).toContain("shipfr agent add agent-1");
		value(await api.addAgent({ name: "ship-cx" }));
		value(await api.addAgent({ name: "ship-cd" }));
		const unknown = error(await api.removeAgent({ name: "ship-cl" }));
		expect(unknown).toMatchObject({
			code: "not_found.agent",
			details: { name: "ship-cl", agents: ["ship-cx", "ship-cd"] },
		});
		expect(unknown.hint).toContain("ship-cx, ship-cd");
		expect(ports.agents.writes).toBe(2);
	});

	it.each([
		["", "name"],
		["Ship-cl", "name"],
		["1ship", "name"],
		["-ship", "name"],
		["ship_cl", "name"],
		["ship cl", "name"],
		["a".repeat(33), "name"],
	])("refuses the name %j", async (name, field) => {
		const { ports, api } = setup();
		expect(error(await api.addAgent({ name }))).toMatchObject({
			code: "invalid_input",
			message: expect.stringMatching(/, such as agent-1\.$/),
			details: { field },
		});
		expect(error(await api.showAgent({ name }))).toMatchObject({ code: "invalid_input" });
		expect(error(await api.removeAgent({ name }))).toMatchObject({ code: "invalid_input" });
		expect(ports.agents.writes).toBe(0);
	});

	it("takes names of 1 and 32 characters", async () => {
		const { api } = setup();
		value(await api.addAgent({ name: "a" }));
		value(await api.addAgent({ name: `a${"-9".repeat(15)}b` }));
	});

	it.each([
		[{ client: "" }, "client"],
		[{ client: " codex" }, "client"],
		[{ client: "claude\ncode" }, "client"],
		[{ client: "c".repeat(65) }, "client"],
		[{ notes: "n".repeat(1001) }, "notes"],
		[{ notes: "a\u0000b" }, "notes"],
		[{ notes: "a\u001b[31mred" }, "notes"],
	])("refuses %j", async (extra, field) => {
		const { ports, api } = setup();
		expect(error(await api.addAgent({ name: "ship-cl", ...extra }))).toMatchObject({
			code: "invalid_input",
			details: { field },
		});
		expect(ports.agents.writes).toBe(0);
	});

	it("takes a client of 64 characters and notes of 1,000", async () => {
		const { api } = setup();
		const added = value(
			await api.addAgent({ name: "ship-cl", client: "c".repeat(64), notes: "n".repeat(1000) }),
		);
		expect(added.agent.client).toHaveLength(64);
	});

	it("returns the store's failure, such as a file it can't read, as its error", async () => {
		const { ports, api } = setup();
		const invalid = new PortFailure({ code: "store.agents_invalid", message: "Bad." });
		ports.agents.read = async () => {
			throw invalid;
		};
		ports.agents.update = async () => {
			throw invalid;
		};
		expect(error(await api.listAgents()).code).toBe("store.agents_invalid");
		expect(error(await api.showAgent({ name: "ship-cl" })).code).toBe("store.agents_invalid");
		expect(error(await api.addAgent({ name: "ship-cl" })).code).toBe("store.agents_invalid");
	});
});
