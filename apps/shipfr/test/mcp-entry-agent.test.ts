import { describe, expect, it } from "vitest";
import { entryAgent, startOptions } from "../src/mcp-entry-agent.ts";

// SHIP-402: the agent profile `shipfr mcp start` works under when a client starts an entry, by each client's rules.

/** `${text}`, as a client's file writes a variable. */
const ref = (text: string) => `\${${text}}`;

const start = (...flags: string[]) => ({ command: "shipfr", args: ["mcp", "start", ...flags] });

describe("the agent an MCP client's entry starts under", () => {
	it("is the entry's --agent, in either spelling, the last one given, through cmd /c too", () => {
		const claude1 = { name: "claude-1", text: "claude-1", from: "args" };
		for (const args of [
			["mcp", "start", "--agent", "claude-1"],
			["mcp", "start", "--read-only", "--agent=claude-1"],
			["mcp", "start", "--agent", "ship-cl", "--agent", "claude-1"],
			["mcp", "start", "--actor", "--agent", "--agent", "claude-1"],
			["/d", "/c", "shipfr", "mcp", "start", "--agent", "claude-1"],
		]) {
			for (const client of ["claude-code", "codex"] as const) {
				const entry = { command: "shipfr", args, env: { SHIPFR_AGENT: "other" } };
				expect(entryAgent(client, entry, { SHIPFR_AGENT: "shell" }), args.join(" ")).toStrictEqual(
					claude1,
				);
			}
		}
	});

	it("takes nothing before mcp start, or another option's value, for the entry's --agent", () => {
		expect(entryAgent("codex", start("--actor", "--agent"), {})).toBeNull();
		expect(
			entryAgent("codex", { command: "x", args: ["--agent", "a", "mcp", "start"] }, {}),
		).toBeNull();
		expect(entryAgent("codex", start("--", "--agent", "a"), {})).toBeNull();
	});

	it("is SHIPFR_AGENT in the entry's env when it has no --agent, an empty one meaning none", () => {
		for (const client of ["claude-code", "codex"] as const) {
			const env = { SHIPFR_AGENT: "shell" };
			expect(
				entryAgent(client, { ...start(), env: { SHIPFR_AGENT: "claude-1" } }, env),
			).toStrictEqual({ name: "claude-1", text: "claude-1", from: "env" });
			expect(entryAgent(client, { ...start(), env: { SHIPFR_AGENT: "" } }, env)).toBeNull();
		}
	});

	it("is the client's own SHIPFR_AGENT otherwise, which Codex passes on only when env_vars lists it", () => {
		const env = { SHIPFR_AGENT: "shell" };
		const shell = { name: "shell", text: "shell", from: "client" };
		expect(entryAgent("claude-code", start(), env)).toStrictEqual(shell);
		expect(entryAgent("claude-code", start(), {})).toBeNull();
		expect(entryAgent("codex", start(), env)).toBeNull();
		expect(entryAgent("codex", { ...start(), env_vars: ["SHIPFR_AGENT"] }, env)).toStrictEqual(
			shell,
		);
		expect(
			entryAgent("codex", { ...start(), env_vars: [{ name: "SHIPFR_AGENT" }] }, env),
		).toStrictEqual(shell);
	});

	it("keeps the file's text beside the name, which can hold a value of the shell", () => {
		const text = (flags: string[], env: Record<string, string>) =>
			entryAgent("claude-code", start(...flags), env)?.text;
		const env = { ME: "claude-1", FLAG: "--agent=claude-1", WORD: "--agent" };
		expect(text(["--agent", ref("ME")], env)).toBe(ref("ME"));
		expect(text([`--agent=a-${ref("ME")}`], env)).toBe(`a-${ref("ME")}`);
		expect(text([ref("FLAG")], env)).toBe(ref("FLAG"));
		expect(text([ref("WORD"), ref("ME")], env)).toBe(ref("ME"));
		expect(
			entryAgent("claude-code", { ...start(), env: { SHIPFR_AGENT: ref("ME") } }, env),
		).toStrictEqual({ name: "claude-1", text: ref("ME"), from: "env" });
	});

	it("expands variables, with their defaults, as Claude Code does, and never for Codex", () => {
		const read = (text: string, env: Record<string, string>) =>
			entryAgent("claude-code", start("--agent", text), env)?.name;
		expect(read(ref("ME:-claude-1"), {})).toBe("claude-1");
		expect(read(ref("ME:-claude-1"), { ME: "ship-cl" })).toBe("ship-cl");
		expect(read(`ship-${ref("ME")}`, { ME: "cl" })).toBe("ship-cl");
		// Claude Code starts an entry whose variable isn't set with the text as it is.
		expect(read(ref("ME"), {})).toBe(ref("ME"));
		expect(read(ref("constructor"), {})).toBe(ref("constructor"));
		expect(
			entryAgent("claude-code", { ...start(), env: { SHIPFR_AGENT: ref("ME:-") } }, {}),
		).toBeNull();
		expect(entryAgent("codex", start("--agent", ref("ME")), { ME: "x" })?.name).toBe(ref("ME"));
	});
});

describe("whether an MCP client's entry is read-only", () => {
	it("is by --read-only anywhere the CLI takes it, and when in doubt, but not as another option's value", () => {
		const reads = [
			["mcp", "start", "--read-only"],
			["--read-only", "mcp", "start"],
			["mcp", "start", "--agent", "a", "--read-only"],
			["mcp", "start", "--read-only=1"],
			["mcp", "start", "--", "--read-only"],
			["-c", "shipfr mcp start --read-only"],
		];
		const writes = [
			["mcp", "start"],
			["mcp", "start", "--actor", "--read-only"],
			["mcp", "start", "--agent=--read-only"],
			["mcp", "start", "--read-only-ish"],
		];
		expect(reads.filter((args) => !startOptions(args).readOnly)).toStrictEqual([]);
		expect(writes.filter((args) => startOptions(args).readOnly)).toStrictEqual([]);
	});
});
