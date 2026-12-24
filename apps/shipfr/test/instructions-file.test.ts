import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type { Envelope, IssueContext } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";

// SHIP-314.2: ShipFR reads the project's instructions file (AGENTS.md in the project root) into the context pack, and
// writes no instructions file. Every command that writes project or client files runs here, in-process in a
// temporary HOME, next to AGENTS.md files whose bytes a re-serialiser would change; each stays byte for byte as it was,
// and none appears where there was none.

type M = ReturnType<typeof machine>;

const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));

/** CRLF line endings, a byte order mark, trailing spaces and no final newline: bytes any rewrite would change. */
const AGENTS = "\uFEFF# Conventions\r\n\r\nRun the checks.  \r\n<!-- keep -->\r\n- one\r\n- two";

function git(m: M, cwd: string, ...args: string[]): void {
	const run = spawnSync(
		"git",
		[
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.invalid",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{
			cwd,
			env: { PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
			encoding: "utf8",
		},
	);
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
}

/** Runs `shipfr <args>` in-process from `cwd` and returns its stdout; a failure fails the test. */
async function run(m: M, cwd: string, ...args: string[]): Promise<string> {
	const result = await m.run(args, cwd);
	if (result.code !== 0) throw new Error(`shipfr ${args.join(" ")}: ${result.stderr}`);
	return result.stdout;
}

/** Every file named AGENTS.md (in any case) under `root`, relative to it, with `/`. */
function instructionsFiles(root: string): string[] {
	return readdirSync(root, { recursive: true, encoding: "utf8" })
		.filter((path) => path.split(/[\\/]/).at(-1)?.toLowerCase() === "agents.md")
		.map((path) => relative(root, join(root, path)).split(sep).join("/"))
		.sort();
}

describe("the project's instructions file", () => {
	it("is never written: init, project create, bind, mcp setup --write, issue create, move, note and context keep it byte for byte, and make none", async () => {
		const m = machine();
		// A new project started in a folder that already has AGENTS.md (init).
		const fresh = m.folder("dev/fresh");
		writeFileSync(join(fresh, "AGENTS.md"), AGENTS);
		git(m, fresh, "init", "-q", "-b", "main");
		// A code repository with AGENTS.md, bound by a project in the home that has none.
		const code = m.folder("dev/code");
		writeFileSync(join(code, "AGENTS.md"), AGENTS);
		git(m, code, "init", "-q", "-b", "main");
		git(m, code, "add", "-A");
		git(m, code, "commit", "-q", "-m", "code");
		// The home holds AGENTS.md of its own, outside any project.
		m.folder("ShipFR");
		writeFileSync(join(m.home, "ShipFR", "AGENTS.md"), AGENTS);
		const note = join(m.root, "note.md");
		writeFileSync(note, "Read AGENTS.md first.\n");
		const placed = instructionsFiles(m.home);
		expect(placed).toStrictEqual(["ShipFR/AGENTS.md", "dev/code/AGENTS.md", "dev/fresh/AGENTS.md"]);

		await run(m, fresh, "project", "add", "--init", "--key", "FRE");
		await run(m, m.home, "project", "create", "OPS", "--name", "Ops");
		const ops = join(m.home, "ShipFR", "ops");
		await run(m, code, "project", "bind", "--project", "OPS");
		for (const folder of [fresh, code]) {
			await run(m, folder, "mcp", "setup", "claude-code", "--write");
			await run(m, folder, "mcp", "setup", "codex", "--write");
		}
		for (const folder of [fresh, code, ops]) {
			const created = JSON.parse(
				await run(m, folder, "issue", "create", "--title", "Follow the conventions", "--json"),
			) as Envelope<{ issue: { id: string } }>;
			if (!created.ok) throw new Error(JSON.stringify(created.error));
			const id = created.data.issue.id;
			await run(m, folder, "issue", "move", id, "--to", "in_progress");
			await run(m, folder, "issue", "note", id, "--body-file", note, "--actor", "dana");
			await run(m, folder, "context", id);
			await run(m, folder, "context", id, "--json");
		}
		expect(existsSync(join(fresh, ".mcp.json"))).toBe(true);
		expect(existsSync(join(code, ".mcp.json"))).toBe(true);

		for (const path of placed) {
			expect(readFileSync(join(m.home, path)).equals(Buffer.from(AGENTS, "utf8")), path).toBe(true);
		}
		expect(instructionsFiles(m.home)).toStrictEqual(placed);
	});

	it("is in the pack from the CLI as project configuration, and absent from a project without one", async () => {
		const m = machine();
		const atlas = join(m.home, "dev", "atlas");
		cpSync(join(fixtures, "context"), atlas, { recursive: true });
		await run(m, atlas, "project", "add");
		const without = JSON.parse(
			await run(m, atlas, "context", "ATL-51", "--json"),
		) as Envelope<IssueContext>;
		if (!without.ok) throw new Error(JSON.stringify(without.error));
		expect(without.data.instructions).toStrictEqual({ path: "AGENTS.md", state: "absent" });
		expect(without.data.markdown).toContain(
			"- Project instructions: none (no AGENTS.md in the project root)\n",
		);

		writeFileSync(join(atlas, "AGENTS.md"), "# Atlas\n\nWrite tests first.\n");
		const shown = await run(m, atlas, "issue", "context", "ATL-51");
		expect(shown).toContain("## Project instructions\n\n- Source: AGENTS.md\n- Revision: sha256:");
		expect(shown).toContain("- Trust: project configuration, ");
		expect(shown).toContain("```markdown\n# Atlas\n\nWrite tests first.\n```\n");
		const json = JSON.parse(
			await run(m, atlas, "context", "ATL-51", "--json", "--format", "json"),
		) as Envelope<IssueContext>;
		if (!json.ok) throw new Error(JSON.stringify(json.error));
		expect(json.data.instructions).toStrictEqual({ path: "AGENTS.md", state: "whole" });
		expect(json.data.sections?.instructions).toMatchObject({
			label: "project_configuration",
			text: "# Atlas\n\nWrite tests first.",
			cut: null,
			source: { kind: "instructions", path: "AGENTS.md", included: "whole" },
		});
	});
});
