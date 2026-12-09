import { API_ACCESS, API_ACCESS_WRITE_WHEN, type ShipfrApi } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { McpSession, Tool } from "../src/tools.ts";
import { TOOLS } from "../src/tools.ts";

// ADR 0035 (AC-3 of SHIP-363.2): a tool's readOnly hint must agree with what the service enforces. Each tool runs
// against an api that records every call: a tool marked readOnly may call only reads, in their reading form, and a
// tool marked a write must call a write method or one of the two reads that write by one key. Each runs twice, with
// no arguments and with every argument its schema names given (each flag true), so a flag that turns a read into a
// write (issue_next's claim) is seen.

type Method = keyof ShipfrApi;
interface Call {
	readonly method: Method;
	readonly input: unknown;
}

/** An api whose every method records its call and fails, so a tool stops at its first answer and writes nothing. */
function recordingApi(calls: Call[]): ShipfrApi {
	return new Proxy({} as ShipfrApi, {
		get: (_target, name) => async (input?: unknown) => {
			calls.push({ method: name as Method, input });
			return { ok: false, error: { code: "internal", message: "recorded" } };
		},
	});
}

const session: McpSession = {
	holder: () => ({
		token: "t".repeat(43),
		actor: "reader",
		via: "mcp test",
		session: "019b3fa1-2ce8-7000-8000-0000000000ab",
	}),
	held: new Map(),
	folders: new Map(),
	connection: () => ({ protocol_version: null, client: null }),
	version: "0.0.0",
	runner: null,
	serviceVersion: async () => null,
};

/** Every property a JSON Schema names, given: each flag true, each string its first allowed value. */
function filled(schema: unknown, depth = 0): unknown {
	if (typeof schema !== "object" || schema === null || depth > 6) return undefined;
	const s = schema as Record<string, unknown>;
	if ("const" in s) return s.const;
	if (Array.isArray(s.enum)) return s.enum[0];
	const choices = (s.anyOf ?? s.oneOf) as unknown[] | undefined;
	if (Array.isArray(choices)) {
		const choice = choices.find((c) => (c as Record<string, unknown>).type !== "null");
		return filled(choice, depth + 1);
	}
	switch (s.type) {
		case "object": {
			const properties = (s.properties ?? {}) as Record<string, unknown>;
			return Object.fromEntries(
				Object.entries(properties).map(([key, value]) => [key, filled(value, depth + 1)]),
			);
		}
		case "array":
			return [filled(s.items, depth + 1)].filter((item) => item !== undefined);
		case "boolean":
			return true;
		case "integer":
		case "number":
			return typeof s.minimum === "number" ? s.minimum : 1;
		case "string":
			return "x";
		default:
			return undefined;
	}
}

/** Whether one recorded call writes, as the service judges a read-only connection's. */
function writes(call: Call): boolean {
	if (API_ACCESS[call.method] === "write") return true;
	const key = API_ACCESS_WRITE_WHEN[call.method];
	if (key === undefined || typeof call.input !== "object" || call.input === null) return false;
	const value = (call.input as Record<string, unknown>)[key];
	return value !== undefined && value !== false && value !== null;
}

async function callsOf(tool: Tool): Promise<Call[]> {
	const calls: Call[] = [];
	const full = filled(z.toJSONSchema(tool.schema, { unrepresentable: "any", io: "input" }));
	for (const args of [{}, full]) {
		try {
			await tool.call(recordingApi(calls), args, "/work/atlas", session);
		} catch {
			// A tool may trip over an argument it never gets unchecked; what it called before counts.
		}
	}
	return calls;
}

describe("each MCP tool's readOnly (ADR 0035)", () => {
	it("agrees with API_ACCESS for every method it calls", async () => {
		const disagreements: string[] = [];
		for (const tool of TOOLS) {
			const calls = await callsOf(tool);
			const methods = [...new Set(calls.map((call) => call.method))];
			for (const method of methods) {
				if (!(method in API_ACCESS)) disagreements.push(`${tool.name} calls ${method}, unclassed`);
			}
			if (calls.length === 0) {
				disagreements.push(`${tool.name} calls no method`);
			} else if (tool.readOnly) {
				const written = calls.filter(writes).map((call) => call.method);
				if (written.length > 0) {
					disagreements.push(`${tool.name} is readOnly but calls ${[...new Set(written)]}`);
				}
			} else if (
				!methods.some(
					(method) => API_ACCESS[method] === "write" || API_ACCESS_WRITE_WHEN[method] !== undefined,
				)
			) {
				disagreements.push(`${tool.name} is a write but calls only reads: ${methods}`);
			}
		}
		expect(disagreements).toStrictEqual([]);
	});

	it("catches a tool whose hint is wrong", async () => {
		const tool = (name: string) => TOOLS.find((t) => t.name === name) as Tool;
		// issue_next writes with claim; issue_show only reads.
		const next = await callsOf(tool("issue_next"));
		expect(next.some(writes)).toBe(true);
		const show = await callsOf(tool("issue_show"));
		expect(show.map((call) => call.method)).toStrictEqual(["showIssue", "showIssue"]);
		expect(show.some(writes)).toBe(false);
	});
});
