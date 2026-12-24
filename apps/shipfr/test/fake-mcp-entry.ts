import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

// A stand-in for `shipfr mcp start` that `mcp doctor`'s tests put on PATH: newline-delimited JSON-RPC on stdio,
// answering the handshake, `tools/list` and `server_info` as FAKE_MCP says. `none` lists no tools; `other` names
// another project in `server_info`; `writes` says access write even when started with --read-only; `exits` says why on
// stderr and exits 3; `hangs` never answers, and outlives its closed input; anything else is a server for the project
// FAKE_MCP_UID, read-only when started with --read-only. It writes its arguments to the file FAKE_MCP_ARGS names.

const mode = process.env.FAKE_MCP ?? "ok";
const uid = process.env.FAKE_MCP_UID ?? "";
const kept = process.env.FAKE_MCP_ARGS;

if (kept !== undefined) writeFileSync(kept, `${process.argv.slice(2).join(" ")}\n`);
if (mode === "exits") {
	process.stderr.write("shipfr: something broke\n");
	process.exit(3);
}
if (mode === "hangs") {
	await new Promise((resolve) => setTimeout(resolve, 30_000));
	process.exit(0);
}

interface Request {
	readonly id?: number | string;
	readonly method: string;
	readonly params?: { readonly protocolVersion?: string; readonly cursor?: string };
}

function send(message: unknown): void {
	process.stdout.write(`${JSON.stringify(message)}\n`);
}

const tools =
	mode === "none"
		? []
		: [
				{ name: "project_show", inputSchema: { type: "object" } },
				{ name: "server_info", inputSchema: { type: "object" } },
			];

for await (const line of createInterface({ input: process.stdin })) {
	if (line.trim() === "") continue;
	const request = JSON.parse(line) as Request;
	if (request.id === undefined) continue;
	const { id } = request;
	if (request.method === "initialize") {
		send({
			jsonrpc: "2.0",
			id,
			result: {
				protocolVersion: request.params?.protocolVersion ?? "2025-11-25",
				capabilities: { tools: {} },
				serverInfo: { name: "fake", version: "0" },
			},
		});
	} else if (request.method === "tools/list") {
		// Two pages, so the doctor has to follow the cursor.
		const first = request.params?.cursor === undefined;
		send({
			jsonrpc: "2.0",
			id,
			result:
				first && tools.length > 1
					? { tools: tools.slice(0, 1), nextCursor: "2" }
					: { tools: first ? tools : tools.slice(1) },
		});
	} else if (request.method === "tools/call") {
		const project = {
			uid: mode === "other" ? "another-uid" : uid,
			key: mode === "other" ? "OTH" : "ATL",
		};
		const access = mode !== "writes" && process.argv.includes("--read-only") ? "read" : "write";
		const envelope = { ok: true, data: { project, project_problem: null, access } };
		send({
			jsonrpc: "2.0",
			id,
			result: {
				content: [{ type: "text", text: JSON.stringify(envelope) }],
				structuredContent: envelope,
			},
		});
	} else {
		send({ jsonrpc: "2.0", id, error: { code: -32601, message: `no ${request.method}` } });
	}
}
