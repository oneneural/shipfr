import { describe, expect, it } from "vitest";
import { type Attribution, mayWithdraw, whoIsWho } from "../src/who.ts";

// SHIP-650, SHIP-567: who is who when agents and their person share one login name. An agent's profile or MCP session is
// compared with its like; the name alone never makes an agent the person, or another agent.

const S1 = "019b3fa1-2ce8-7000-8000-000000000a01";
const S2 = "019b3fa1-2ce8-7000-8000-000000000a02";
const by = (via: string | null, extra: Partial<Attribution> = {}): Attribution => ({
	actor: "dana",
	agent: null,
	session: null,
	via,
	...extra,
});
const claude = by("mcp claude-code", { agent: "claude-1", session: S1 });
const codex = by("mcp codex", { agent: "codex-1", session: S2 });
const plain = by("mcp claude-code", { session: S1 });

describe("whoIsWho", () => {
	it.each([
		["one profile, a new session", claude, { ...claude, session: S2 }, "same"],
		["one profile under two names", claude, { ...claude, actor: "agent-1" }, "same"],
		["two profiles under one name", claude, codex, "other"],
		["one session with no profile", plain, { ...plain }, "same"],
		["two sessions with no profile", plain, { ...plain, session: S2 }, "other_session"],
		["no profile, a session one record lacks", plain, by("mcp"), "other_session"],
		["a profile and none, two sessions", claude, { ...plain, session: S2 }, "name_only"],
		["an agent and the page", claude, by("web"), "other"],
		["an agent with no profile and a terminal", plain, by("terminal"), "other"],
		["an agent and its client's form", claude, by("elicitation claude-code"), "other"],
		["an agent and the plain CLI", claude, by("cli"), "name_only"],
		["the plain CLI twice", by("cli"), by("cli"), "same"],
		["the page and a terminal", by("web"), by("terminal"), "same"],
		["the plain CLI and the page", by("cli"), by("web"), "name_only"],
		["two names on the plain CLI", by("cli"), by("cli", { actor: "ci" }), "other"],
		["two names over MCP", plain, by("mcp", { actor: "agent-1", session: S2 }), "other"],
		["no name in either", by("cli", { actor: null }), by("cli", { actor: null }), "other"],
	] as const)("%s", (_name, a, b, answer) => {
		expect(whoIsWho(a, b)).toBe(answer);
		expect(whoIsWho(b, a)).toBe(answer);
	});
});

describe("agents on the plain CLI, each with a name of its own and no profile", () => {
	const executor = by("cli", { actor: "executor-1" });
	const coordinator = by("cli", { actor: "coordinator-1" });

	it("are two: one observes the other's work, and each withdraws only its own", () => {
		expect(whoIsWho(executor, coordinator)).toBe("other");
		for (const [one, two] of [
			[executor, coordinator],
			[coordinator, executor],
		] as const) {
			expect(mayWithdraw(one, { ...one })).toBe(true);
			expect(mayWithdraw(one, two)).toBe(false);
		}
	});
});
