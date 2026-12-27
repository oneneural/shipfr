import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { readMcpClient } from "../src/mcp-clients.ts";
import { machine } from "./harness.ts";

// SHIP-499: a client's file holds other servers' settings, and an agent that runs `mcp setup` keeps its answer. So no
// answer holds anything of the file but the names of what ShipFR kept in its own entry, whatever the file's layout.

/** Made up, and in every layout: in a neighbour's env and args, or in what a person added to ShipFR's own entry. */
const KEY = "MADE-UP-KEY-123";
const OWN = '"command": "shipfr", "args": ["mcp", "start"]';
const OTHER_ARGS = '"command": "shipfr", "args": ["mcp", "start", "--read-only"]';
const TICKETS = `"tickets": { "command": "npx", "args": ["tickets-mcp", "--key", "${KEY}"], "env": { "TICKETS_API_KEY": "${KEY}" } }`;
const TICKETS_LINES = `    "tickets": {
      "command": "npx",
      "args": [
        "tickets-mcp"
      ],
      "env": {
        "TICKETS_API_KEY": "${KEY}"
      }
    }`;

const JSON_LAYOUTS: Readonly<Record<string, string>> = {
	"the file on one line": `{ "mcpServers": { ${TICKETS} } }`,
	"the neighbour on one line": `{\n  "mcpServers": {\n    ${TICKETS}\n  }\n}\n`,
	"the neighbour on several lines": `{\n  "mcpServers": {\n${TICKETS_LINES}\n  }\n}\n`,
	tabs: `{\n\t"mcpServers": {\n\t\t${TICKETS}\n\t}\n}\n`,
	CRLF: `{\r\n  "mcpServers": {\r\n    ${TICKETS}\r\n  }\r\n}\r\n`,
	"no servers, a key beside them": `{\n  "note": "${KEY}" }\n`,
	"braces that close on the neighbour's line": `{\n  "mcpServers": {\n    ${TICKETS} } }\n`,
	"ShipFR's entry already there": `{ "mcpServers": { ${TICKETS}, "shipfr": { ${OWN}, "env": { "A": "${KEY}" } } } }`,
	"another entry of ShipFR's, on the neighbour's line": `{ "mcpServers": { ${TICKETS}, "shipfr": { ${OTHER_ARGS} } } }`,
	"another entry of ShipFR's, the neighbour after it": `{\n  "mcpServers": {\n    "shipfr": { ${OTHER_ARGS} }, ${TICKETS}\n  }\n}\n`,
	"ShipFR's entry with an env and more, on one line": `{\n  "mcpServers": {\n    "shipfr": { "note": "${KEY}", ${OTHER_ARGS}, "env": { "A_KEY": "${KEY}" } }\n  }\n}\n`,
	"ShipFR's entry on several lines, the env on the args' last": `{\n  "mcpServers": {\n    "shipfr": {\n      "command": "shipfr",\n      "args": [\n        "mcp"\n      ], "env": { "A_KEY": "${KEY}" }\n    }\n  }\n}\n`,
	"another tool under ShipFR's name": `{ "mcpServers": { "shipfr": { "command": "npx", "args": ["tickets-mcp", "--key=${KEY}", "${KEY}"] } } }`,
	"a command line as the command": `{ "mcpServers": { "shipfr": { "command": "KEY=${KEY} npx tickets-mcp", "args": [] } } }`,
	"a file that doesn't parse": `{ "mcpServers": { ${TICKETS} "shipfr": 1 } }`,
	"a value with no quotes": `{ "mcpServers": { "tickets": ${KEY} } }`,
	"servers that aren't an object": `{ "mcpServers": ["${KEY}"] }`,
	"an entry that isn't an object": `{ "mcpServers": { "shipfr": "${KEY}" } }`,
};

const TOML_TICKETS = `[mcp_servers.tickets]\ncommand = "npx"\nargs = ["tickets-mcp", "--key", "${KEY}"]\nenv = { TICKETS_API_KEY = "${KEY}" }\n`;
const TOML_OTHER = 'command = "shipfr"\nargs = ["mcp", "start", "--read-only"]\n';
const TOML_LAYOUTS: Readonly<Record<string, string>> = {
	"the neighbour before": TOML_TICKETS,
	"the neighbour before, with no last line ending": TOML_TICKETS.trimEnd(),
	CRLF: TOML_TICKETS.replaceAll("\n", "\r\n"),
	"a comment last": `${TOML_TICKETS}# ${KEY}`,
	"the servers in one inline table": `mcp_servers = { tickets = { command = "npx", env = { KEY = "${KEY}" } } }\n`,
	"another entry of ShipFR's, with comments and an env": `[mcp_servers.shipfr] # ${KEY}\n\tcommand = "shipfr" # ${KEY}\n\targs = ["mcp"] # ${KEY}\n\tenv = { A_KEY = "${KEY}" } # ${KEY}\n\n${TOML_TICKETS}`,
	"another entry of ShipFR's, with its env in a table": `${TOML_TICKETS}\n[mcp_servers.shipfr]\nnote = "${KEY}"\n${TOML_OTHER}\n[mcp_servers.shipfr.env]\nA_KEY = "${KEY}"\n`,
	"another entry of ShipFR's, its args on several lines": `[mcp_servers.shipfr]\ncommand = "shipfr"\nargs = [\n  "mcp", # ${KEY}\n]\n`,
	"ShipFR's entry from before SHIP-518": `[mcp_servers.shipfr]\ncommand = "cmd"\nargs = ["/c", "shipfr", "mcp", "start"]\nenv = { A_KEY = "${KEY}" }\n`,
	"another tool under ShipFR's name": `[mcp_servers.shipfr]\ncommand = "npx"\nargs = ["tickets-mcp", "--key=${KEY}", "${KEY}"]\n`,
	"a value with no quotes": `[mcp_servers.tickets]\nenv = { KEY = ${KEY} }\n`,
	"a string that doesn't end": `[mcp_servers.tickets]\ncommand = "${KEY}\n`,
	"a number out of range": `[mcp_servers.tickets]\n"${KEY}" = 99999999999999999999\n`,
};

const CLIENTS = [
	["claude-code", JSON_LAYOUTS],
	["codex", TOML_LAYOUTS],
] as const;

describe.each(CLIENTS)("mcp setup %s", (client, layouts) => {
	it.each(Object.entries(layouts))("shows no value of the file's: %s", async (_name, text) => {
		const m = machine();
		const atlas = m.project("atlas");
		await m.run(["project", "add"], atlas);
		const file =
			client === "codex" ? join(m.home, ".codex", "config.toml") : join(atlas, ".mcp.json");
		mkdirSync(dirname(file), { recursive: true });
		const held = text.split(KEY).length;
		for (const flags of [[], ["--write"], ["--write", "--replace"]]) {
			for (const json of [["--json"], []]) {
				writeFileSync(file, text);
				const run = await m.run(["mcp", "setup", client, ...flags, ...json], atlas);
				const said = [...flags, ...json].join(" ");
				expect(run.stdout + run.stderr, said).not.toContain(KEY);
				// What it doesn't show it doesn't lose either: only another tool's command and args are replaced.
				const kept = readFileSync(file, "utf8").split(KEY).length;
				if (!/npx tickets-mcp|--key=/.test(text)) expect(kept, said).toBe(held);
			}
		}
	});

	it.each(Object.entries(layouts))("nor do doctor and diagnostics: %s", async (_name, text) => {
		const m = machine();
		const atlas = m.project("atlas");
		await m.run(["project", "add"], atlas);
		const file =
			client === "codex" ? join(m.home, ".codex", "config.toml") : join(atlas, ".mcp.json");
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, text);
		// What `mcp doctor --client` prints of the entry, on each system.
		for (const platform of ["linux", "win32"] as const) {
			const folders = { reads: [atlas], written: atlas, checkout: "registered" } as const;
			const read = await readMcpClient(
				{ home: m.home, env: {}, platform, cwd: atlas },
				client,
				client === "codex" ? null : folders,
			);
			expect(JSON.stringify(read), platform).not.toContain(KEY);
		}
		await m.run(["mcp", "setup", client, "--write"], atlas);
		for (const argv of [
			["doctor"],
			["doctor", "--json"],
			["diagnostics"],
			["diagnostics", "--json"],
		]) {
			const run = await m.run(argv, atlas);
			expect(run.stdout + run.stderr, argv.join(" ")).not.toContain(KEY);
		}
	});
});
