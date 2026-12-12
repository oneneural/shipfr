import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Envelope, ServerInfo } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine, snapshot } from "./harness.ts";
import { bin, shipfr, startService } from "./service-harness.ts";

// SHIP-363.3, ADR 0035: `shipfr mcp start --read-only` (or with SHIPFR_READ_ONLY) lists every tool and sends every
// call with the service's read token. Each write tool's call reaches the service and is refused: the result is the
// envelope with access.read_only and isError, and nothing is written. The reads answer, and server_info says read.

type M = ReturnType<typeof machine>;

const clients: Client[] = [];
afterEach(async () => {
	for (const client of clients.splice(0)) await client.close().catch(() => undefined);
});

/** A registered atlas project with a mounted document, its service started by the test. */
async function running(): Promise<{ m: M; project: string }> {
	const m = machine();
	const project = m.project("atlas");
	expect(shipfr(["project", "add"], project, m).code).toBe(0);
	mkdirSync(join(project, "docs"));
	writeFileSync(join(project, "docs", "spec.md"), "---\ntitle: Spec\n---\n# Spec\n\nText.\n");
	expect(shipfr(["doc", "mount", "docs"], project, m).code).toBe(0);
	await startService(m);
	return { m, project };
}

async function connect(
	m: M,
	cwd: string,
	args: readonly string[],
	extra: Record<string, string> = {},
): Promise<Client> {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [bin, "mcp", "start", ...args],
		cwd,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: m.home,
			SHIPFR_HOME: m.data,
			NO_COLOR: "1",
			...extra,
		}),
		stderr: "pipe",
	});
	const client = new Client({ name: "shipfr-test", version: "0" });
	await client.connect(transport);
	clients.push(client);
	return client;
}

async function call(
	client: Client,
	name: string,
	args: Record<string, unknown>,
): Promise<{ envelope: Envelope<unknown>; isError: boolean }> {
	const result = await client.callTool({ name, arguments: args });
	return {
		envelope: result.structuredContent as unknown as Envelope<unknown>,
		isError: result.isError === true,
	};
}

const REVISION = `sha256:${"0".repeat(64)}`;
const UUID = "019b3fa1-2ce8-7000-8000-0000000000aa";

/** Values a key needs to name something real in the project, or to pass its own check. */
const KNOWN: Readonly<Record<string, unknown>> = {
	ref: "ATL-42",
	refs: ["ATL-42"],
	target: "ATL-43",
	path: "docs/spec.md",
	expected_revision: REVISION,
	idempotency_key: UUID,
	key: "docs",
};

/** The two tools that write only in one form (ADR 0035's input-dependent reads), called in it. */
const WRITING_FORM: Readonly<Record<string, Record<string, unknown>>> = {
	issue_next: { claim: true },
	control_list: { runner: "reader" },
};

/** Arguments for a tool: each required property its schema names, filled with a value its check accepts. */
function argsFor(schema: unknown): Record<string, unknown> {
	const s = schema as { properties?: Record<string, unknown>; required?: string[] };
	return Object.fromEntries(
		(s.required ?? []).map((key) => [key, key in KNOWN ? KNOWN[key] : fill(s.properties?.[key])]),
	);
}

function fill(schema: unknown, depth = 0): unknown {
	if (typeof schema !== "object" || schema === null || depth > 6) return "x";
	const s = schema as Record<string, unknown>;
	if ("const" in s) return s.const;
	if (Array.isArray(s.enum)) return s.enum[0];
	const choices = (s.anyOf ?? s.oneOf) as unknown[] | undefined;
	if (Array.isArray(choices)) {
		return fill(
			choices.find((c) => (c as Record<string, unknown>).type !== "null"),
			depth + 1,
		);
	}
	switch (s.type) {
		case "object":
			return argsFor(s);
		case "array":
			return Array.from({ length: typeof s.minItems === "number" ? s.minItems : 1 }, () =>
				fill(s.items, depth + 1),
			);
		case "boolean":
			return true;
		case "integer":
		case "number":
			return typeof s.minimum === "number" ? s.minimum : 1;
		default:
			return s.format === "uuid" ? UUID : "x";
	}
}

describe("a read-only MCP server (AC-1, AC-3)", () => {
	it("lists every tool, and each write tool answers access.read_only with nothing written", async () => {
		const { m, project } = await running();
		const client = await connect(m, project, ["--read-only"]);
		const writer = await connect(m, project, []);
		const { tools } = await client.listTools();
		expect(tools.map((t) => t.name)).toStrictEqual(
			(await writer.listTools()).tools.map((t) => t.name),
		);
		await writer.close();
		const writes = tools.filter((t) => t.annotations?.readOnlyHint !== true);
		expect(writes.length).toBeGreaterThan(40);

		const before = snapshot(project);
		const wrong: string[] = [];
		for (const tool of writes) {
			const { envelope, isError } = await call(client, tool.name, {
				...argsFor(tool.inputSchema),
				...WRITING_FORM[tool.name],
			});
			if (envelope.ok || envelope.error.code !== "access.read_only" || !isError) {
				wrong.push(`${tool.name}: ${JSON.stringify(envelope)}`);
			}
		}
		expect(wrong).toStrictEqual([]);
		expect(snapshot(project)).toStrictEqual(before);
		const claims = JSON.parse(shipfr(["claim", "list", "--json"], project, m).stdout) as {
			data: { total: number };
		};
		expect(claims.data.total).toBe(0);
	});

	it("answers issue_show, doc_show, issue_context and search, and server_info says read", async () => {
		const { m, project } = await running();
		const client = await connect(m, project, ["--read-only"]);
		expect(client.getInstructions()).toContain(
			"This session is read-only: every tool that changes ShipFR is refused with access.read_only.",
		);
		for (const [name, args] of [
			["issue_show", { ref: "ATL-42" }],
			["doc_show", { path: "docs/spec.md" }],
			["issue_context", { ref: "ATL-42" }],
			["search", { query: "email" }],
		] as const) {
			const { envelope } = await call(client, name, args);
			expect([name, envelope.ok]).toStrictEqual([name, true]);
		}
		const info = await call(client, "server_info", {});
		expect(info.envelope.ok && (info.envelope.data as ServerInfo).access).toBe("read");

		// SHIPFR_READ_ONLY in the client's environment does the same; without either, the session writes.
		const byEnv = await connect(m, project, [], { SHIPFR_READ_ONLY: "1" });
		const viaEnv = await call(byEnv, "server_info", {});
		expect(viaEnv.envelope.ok && (viaEnv.envelope.data as ServerInfo).access).toBe("read");
		const writer = await connect(m, project, []);
		const full = await call(writer, "server_info", {});
		expect(full.envelope.ok && (full.envelope.data as ServerInfo).access).toBe("write");
		expect(writer.getInstructions()).not.toContain("read-only");
	});
});
