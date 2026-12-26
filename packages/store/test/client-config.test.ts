import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { McpEntry } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { expectMode } from "../../../test/private.ts";
import {
	type ClientConfigFormat,
	entrySnippet,
	planEntry,
	readClientConfig,
	shownEntry,
	writeClientEntry,
} from "../src/index.ts";
import { snapshot, tempFolder } from "./temp.ts";

// ADR 0015: `mcp setup --write` adds one entry to a client's own file and keeps every other byte. The fixtures are
// what Claude Code 2.1.335 (`claude mcp add --scope project`) and Codex 0.172.0 (`codex mcp add`) wrote themselves.

const fixtures = fileURLToPath(new URL("./fixtures/client-config/", import.meta.url));
const fixture = (name: string): Buffer => readFileSync(join(fixtures, name));

const ENTRY: McpEntry = { command: "shipfr", args: ["mcp", "start"] };

/** A file at `name` in a new folder holding `content`, or no file when content is null. */
function fileWith(content: string | Uint8Array | null, name = "config"): string {
	const path = join(tempFolder(), name);
	if (content !== null) writeFileSync(path, content);
	return path;
}

async function write(
	path: string,
	format: ClientConfigFormat,
	options: { name?: string; entry?: McpEntry; replace?: boolean } = {},
) {
	return writeClientEntry({
		path,
		format,
		name: options.name ?? "shipfr",
		entry: options.entry ?? ENTRY,
		replace: options.replace ?? false,
	});
}

describe("Codex's config.toml", () => {
	it("adds the entry exactly as codex mcp add does, and a second run changes nothing", async () => {
		const path = fileWith(fixture("codex-other.toml"));
		const first = await write(path, "toml");
		expect(first).toMatchObject({ ok: true, value: { change: "added" } });
		expect(readFileSync(path)).toEqual(fixture("codex-both.toml"));
		if (!first.ok) return;
		expect(first.value.lines).toEqual([
			"[mcp_servers.shipfr]",
			'command = "shipfr"',
			'args = ["mcp", "start"]',
		]);
		expect(first.value.previous_revision).toMatch(/^sha256:/);

		const before = snapshot(join(path, ".."));
		const second = await write(path, "toml");
		expect(second).toMatchObject({ ok: true, value: { change: "unchanged", lines: [] } });
		expect(snapshot(join(path, ".."))).toEqual(before);
	});

	it("finds the entry codex mcp add wrote the same, and writes nothing", async () => {
		const path = fileWith(fixture("codex-both.toml"));
		const before = snapshot(join(path, ".."));
		expect(await write(path, "toml")).toMatchObject({ ok: true, value: { change: "unchanged" } });
		expect(snapshot(join(path, ".."))).toEqual(before);
	});

	it("creates a missing file 0600 in a new folder 0700, as Codex does", async () => {
		const path = join(tempFolder(), "codex-home", "config.toml");
		const result = await write(path, "toml");
		expect(result).toMatchObject({ ok: true, value: { change: "added", previous_revision: null } });
		expect(readFileSync(path, "utf8")).toBe(
			'[mcp_servers.shipfr]\ncommand = "shipfr"\nargs = ["mcp", "start"]\n',
		);
		expectMode(path, 0o600);
		expectMode(join(path, ".."), 0o700);
	});

	it("adds a final newline and one blank line before the table, keeping comments and other tables", async () => {
		const text = '# my settings\nmodel = "o3" # inline\n\n[mcp_servers.other]\ncommand = "x"';
		const path = fileWith(text);
		await write(path, "toml");
		expect(readFileSync(path, "utf8")).toBe(
			`${text}\n\n[mcp_servers.shipfr]\ncommand = "shipfr"\nargs = ["mcp", "start"]\n`,
		);
	});

	it("keeps CRLF line endings", async () => {
		const path = fileWith('model = "o3"\r\n');
		await write(path, "toml");
		expect(readFileSync(path, "utf8")).toBe(
			'model = "o3"\r\n\r\n[mcp_servers.shipfr]\r\ncommand = "shipfr"\r\nargs = ["mcp", "start"]\r\n',
		);
	});

	it("refuses another entry of that name without --replace, and replaces only command and args with it", async () => {
		const text =
			'[mcp_servers.shipfr]\ncommand = "/old/shipfr" # pinned\nargs = ["serve"]\nenv = { A = "1" }\n\n[other]\nx = 1\n';
		const path = fileWith(text);
		const refused = await write(path, "toml");
		expect(refused).toMatchObject({
			ok: false,
			error: {
				code: "setup.entry_exists",
				// A word that isn't ShipFR's isn't shown: it can be another tool's key.
				details: { current: { command: "/old/shipfr", args: ["..."] }, wanted: ENTRY },
			},
		});
		expect(readFileSync(path, "utf8")).toBe(text);

		const replaced = await write(path, "toml", { replace: true });
		expect(replaced).toMatchObject({
			ok: true,
			value: {
				change: "replaced",
				lines: ['command = "shipfr"', 'args = ["mcp", "start"]'],
				kept: ["env.A"],
			},
		});
		expect(readFileSync(path, "utf8")).toBe(
			'[mcp_servers.shipfr]\ncommand = "shipfr" # pinned\nargs = ["mcp", "start"]\nenv = { A = "1" }\n\n[other]\nx = 1\n',
		);
	});

	it("never writes an entry it can't add or change as a whole table", async () => {
		for (const [text, replace] of [
			['mcp_servers = { other = { command = "x" } }\n', false],
			['mcp_servers.shipfr.command = "x"\nmcp_servers.shipfr.args = []\n', true],
			['[mcp_servers.shipfr]\ncommand = "x"\nargs = [\n  "a",\n]\n', true],
		] as const) {
			const path = fileWith(text);
			const result = await write(path, "toml", { replace });
			expect(result, text).toMatchObject({
				ok: false,
				error: { code: "setup.config_unsupported" },
			});
			expect(readFileSync(path, "utf8")).toBe(text);
		}
	});

	it("never writes a file that isn't TOML 1.0, and names its line", async () => {
		const text = 'model = "o3"\nmodel = "o4"\n';
		const path = fileWith(text);
		const result = await write(path, "toml");
		expect(result).toMatchObject({
			ok: false,
			error: { code: "setup.config_invalid", details: { path, line: 2 } },
		});
		expect(readFileSync(path, "utf8")).toBe(text);
	});
});

describe("Claude Code's .mcp.json", () => {
	it("adds the entry as the last member, indented as the others, keeping every other byte", async () => {
		const path = fileWith(fixture("claude-code-other.mcp.json"), ".mcp.json");
		const first = await write(path, "json");
		expect(first).toMatchObject({ ok: true, value: { change: "added" } });
		expect(readFileSync(path)).toEqual(fixture("claude-code-added.mcp.json"));
		expect(first.ok && first.value.lines).toEqual([
			'"shipfr": {',
			'  "command": "shipfr",',
			'  "args": [',
			'    "mcp",',
			'    "start"',
			"  ]",
			"}",
		]);
		const before = snapshot(join(path, ".."));
		expect(await write(path, "json")).toMatchObject({ ok: true, value: { change: "unchanged" } });
		expect(snapshot(join(path, ".."))).toEqual(before);
	});

	it("takes the entry claude mcp add wrote, with its type and env, as the same", async () => {
		const path = fileWith(fixture("claude-code-both.mcp.json"), ".mcp.json");
		const before = snapshot(join(path, ".."));
		expect(await write(path, "json")).toMatchObject({ ok: true, value: { change: "unchanged" } });
		expect(snapshot(join(path, ".."))).toEqual(before);
	});

	it("adds mcpServers as the last member when the file has none, with the file's indentation", async () => {
		const path = fileWith('{\n\t"other": true\n}\n', ".mcp.json");
		await write(path, "json");
		expect(readFileSync(path, "utf8")).toBe(
			'{\n\t"other": true,\n\t"mcpServers": {\n\t\t"shipfr": {\n\t\t\t"command": "shipfr",\n\t\t\t"args": [\n\t\t\t\t"mcp",\n\t\t\t\t"start"\n\t\t\t]\n\t\t}\n\t}\n}\n',
		);
	});

	it("writes on one line in an empty or one-line object", async () => {
		const empty = fileWith("{}", ".mcp.json");
		await write(empty, "json");
		expect(readFileSync(empty, "utf8")).toBe(
			'{"mcpServers": {"shipfr": {"command": "shipfr", "args": ["mcp", "start"]}}}',
		);
		const oneLine = fileWith('{"mcpServers": {"a": {"command": "a"}}}\n', ".mcp.json");
		await write(oneLine, "json", { name: "b" });
		expect(readFileSync(oneLine, "utf8")).toBe(
			'{"mcpServers": {"a": {"command": "a"}, "b": {"command": "shipfr", "args": ["mcp", "start"]}}}\n',
		);
	});

	it("creates a missing .mcp.json", async () => {
		const path = join(tempFolder(), ".mcp.json");
		await write(path, "json");
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ mcpServers: { shipfr: ENTRY } });
	});

	it("replaces command and args where they stand, keeping type and env", async () => {
		const text = fixture("claude-code-both.mcp.json").toString("utf8");
		const path = fileWith(text, ".mcp.json");
		const wanted = { command: "shipfr", args: ["mcp", "start", "--agent", "ship-cl"] };
		expect(await write(path, "json", { entry: wanted })).toMatchObject({
			ok: false,
			error: { code: "setup.entry_exists" },
		});
		const result = await write(path, "json", { entry: wanted, replace: true });
		expect(result).toMatchObject({
			ok: true,
			value: {
				change: "replaced",
				lines: ['"command": "shipfr"', '"args": ["mcp", "start", "--agent", "ship-cl"]'],
				kept: ["type"],
			},
		});
		expect(readFileSync(path, "utf8")).toBe(
			text.replace(
				'"start"\n      ],\n      "env"',
				'"start",\n        "--agent",\n        "ship-cl"\n      ],\n      "env"',
			),
		);
	});

	it("never writes a file that isn't JSON, has a duplicate key, or whose mcpServers isn't an object", async () => {
		for (const [text, line] of [
			['{\n  "a": 1,\n  "a": 2\n}', 3],
			['{\n  "a": 1,\n}', 3],
			['{\n  // note\n  "a": 1\n}', 2],
			['{\n  "mcpServers": []\n}', 2],
			["[]", 1],
			["", 1],
		] as const) {
			const path = fileWith(text, ".mcp.json");
			const result = await write(path, "json");
			expect(result, text).toMatchObject({
				ok: false,
				error: { code: "setup.config_invalid", details: { line } },
			});
			expect(readFileSync(path, "utf8")).toBe(text);
		}
	});
});

describe("writing", () => {
	it("writes a symbolic link's target, keeping the link and the target's mode", async () => {
		const folder = tempFolder();
		const target = join(folder, "real.toml");
		writeFileSync(target, 'model = "o3"\n');
		chmodSync(target, 0o640);
		const link = join(folder, "config.toml");
		symlinkSync(target, link);
		await write(link, "toml");
		expect(lstatSync(link).isSymbolicLink()).toBe(true);
		expect(readFileSync(target, "utf8")).toContain("[mcp_servers.shipfr]");
		expectMode(target, 0o640);
	});

	it("writes nothing when another program changed the file meanwhile", async () => {
		const path = fileWith('model = "o3"\n');
		const result = await writeClientEntry({
			path,
			format: "toml",
			name: "shipfr",
			entry: ENTRY,
			replace: false,
			beforeWrite: async () => writeFileSync(path, 'model = "o4"\n'),
		});
		expect(result).toMatchObject({
			ok: false,
			error: { code: "conflict.stale_revision", details: { path } },
		});
		expect(readFileSync(path, "utf8")).toBe('model = "o4"\n');
	});

	it("writes nothing when a missing file appeared meanwhile", async () => {
		const folder = tempFolder();
		const path = join(folder, "config.toml");
		const result = await writeClientEntry({
			path,
			format: "toml",
			name: "shipfr",
			entry: ENTRY,
			replace: false,
			beforeWrite: async () => {
				mkdirSync(folder, { recursive: true });
				writeFileSync(path, "x = 1\n");
			},
		});
		expect(result).toMatchObject({ ok: false, error: { code: "conflict.stale_revision" } });
		expect(readFileSync(path, "utf8")).toBe("x = 1\n");
	});
});

describe("an entry as an answer shows it (SHIP-499)", () => {
	it("keeps ShipFR's words, cmd's and an agent's name, and stands ... for any other", () => {
		const shown: [string, string[], string, string[]][] = [
			[
				"shipfr",
				["mcp", "start", "--agent", "ship-cl"],
				"shipfr",
				["mcp", "start", "--agent", "ship-cl"],
			],
			["cmd", ["/C", "shipfr.cmd", "mcp"], "cmd", ["/C", "shipfr.cmd", "mcp"]],
			["C:\\Users\\Ana B\\npm\\shipfr.cmd", ["mcp"], "C:\\Users\\Ana B\\npm\\shipfr.cmd", ["mcp"]],
			["npx", ["tickets", "--key", "K"], "npx", ["...", "...", "..."]],
			["npx tickets --key K", [], "...", []],
			["KEY=K", ["--agent=K"], "...", ["..."]],
			["KEY=K /usr/bin/shipfr", [], "...", []],
			["shipfr", ["--agent", "a b=K"], "shipfr", ["--agent", "..."]],
		];
		for (const [command, args, showsCommand, showsArgs] of shown) {
			expect(shownEntry({ command, args })).toStrictEqual({
				command: showsCommand,
				args: showsArgs,
			});
		}
	});
});

describe("reading and planning", () => {
	it("reports what the file holds without writing", async () => {
		const missing = await readClientConfig(join(tempFolder(), "none.toml"), "toml");
		expect(missing).toMatchObject({
			ok: true,
			value: { bytes: null, revision: null, value: null },
		});
		const path = fileWith(fixture("codex-other.toml"));
		const read = await readClientConfig(path, "toml");
		expect(read.ok && read.value.revision).toMatch(/^sha256:[0-9a-f]{64}$/);
		if (!read.ok) return;
		expect(planEntry(read.value, "other", ENTRY, false)).toMatchObject({
			ok: false,
			error: { code: "setup.entry_exists" },
		});
		expect(existsSync(path)).toBe(true);
	});

	it("gives the snippet --write adds", () => {
		expect(entrySnippet("toml", "shipfr", ENTRY)).toBe(
			'[mcp_servers.shipfr]\ncommand = "shipfr"\nargs = ["mcp", "start"]\n',
		);
		expect(JSON.parse(`{${entrySnippet("json", "shipfr", ENTRY)}}`)).toEqual({ shipfr: ENTRY });
	});
});
