import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Envelope, IssueContext } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine } from "./harness.ts";
import { bin, shipfr } from "./service-harness.ts";

// SHIP-419, AC-4: a tool opened in an issue's code folder is told only the issue's ID, so `issue_context` has to find
// the project from that folder. Real repositories and one `shipfr mcp start` a folder, started there as a client
// starts it. A folder that reaches no project is refused with the step to take, and is never given one by guess.

type M = ReturnType<typeof machine>;

const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));
const clients: Client[] = [];

afterEach(async () => {
	for (const client of clients.splice(0)) await client.close();
});

function git(m: M, cwd: string, ...args: string[]): void {
	const config = ["user.name=t", "user.email=t@example.invalid", "commit.gpgsign=false"];
	const run = spawnSync("git", [...config.flatMap((one) => ["-c", one]), ...args], {
		cwd,
		env: { PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
		encoding: "utf8",
	});
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
}

function commit(m: M, folder: string): void {
	git(m, folder, "init", "-q", "-b", "main");
	git(m, folder, "add", "-A");
	git(m, folder, "commit", "-q", "-m", "start");
}

/** `issue_context` for ATL-42 from an agent's MCP server started in `cwd`, which names no project. */
async function contextFrom(m: M, cwd: string): Promise<Envelope<IssueContext>> {
	const client = new Client({ name: "shipfr-test", version: "0" });
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start"],
			cwd,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
			}),
			stderr: "pipe",
		}),
	);
	clients.push(client);
	const result = await client.callTool({ name: "issue_context", arguments: { ref: "ATL-42" } });
	return result.structuredContent as unknown as Envelope<IssueContext>;
}

/** Atlas in the home, away from its code, and another project of the machine, so a guess has two to choose from. */
function setup() {
	const m = machine();
	const atlas = join(m.home, "ShipFR", "atlas");
	cpSync(join(fixtures, "atlas"), atlas, { recursive: true });
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(shipfr(["project", "create", "NOT", "--name", "Notes"], m.home, m).code).toBe(0);
	return m;
}

const found = {
	ok: true,
	data: { project: { key: "ATL" }, issue: { id: "ATL-42" } },
};

describe("issue_context from the folder a tool opened in (AC-4)", () => {
	it("finds the project from its bound repository's checkout, a folder in it, and a worktree of it", async () => {
		const m = setup();
		const code = m.folder("dev/code");
		mkdirSync(join(code, "src"));
		writeFileSync(join(code, "src", "app.ts"), "export {};\n");
		commit(m, code);
		const worktree = join(m.home, "dev", "code-atl-42");
		git(m, code, "worktree", "add", "-q", worktree, "-b", "atl-42");
		expect(shipfr(["project", "bind", "--project", "ATL", "--no-remote"], code, m).code).toBe(0);
		const from = [code, join(code, "src"), worktree, join(worktree, "src")];
		for (const answer of await Promise.all(from.map((folder) => contextFrom(m, folder)))) {
			expect(answer).toMatchObject(found);
		}
	});

	it("finds a project whose records live in its code repository, from its root, a folder in it, and a worktree", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		mkdirSync(join(atlas, "src"), { recursive: true });
		writeFileSync(join(atlas, "src", "app.ts"), "export {};\n");
		commit(m, atlas);
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		expect(shipfr(["project", "create", "NOT", "--name", "Notes"], m.home, m).code).toBe(0);
		const worktree = join(m.home, "dev", "atlas-atl-42");
		git(m, atlas, "worktree", "add", "-q", worktree, "-b", "atl-42");
		const from = [atlas, join(atlas, "src"), worktree, join(worktree, "src")];
		for (const answer of await Promise.all(from.map((folder) => contextFrom(m, folder)))) {
			expect(answer).toMatchObject(found);
		}
	});

	it("refuses a folder bound to nothing with the step to take, in Git or out of it, and picks no project", async () => {
		const m = setup();
		const other = m.folder("dev/other");
		writeFileSync(join(other, "README.md"), "# Other\n");
		commit(m, other);
		const plain = m.folder("Downloads");
		const [inGit, outside] = await Promise.all([contextFrom(m, other), contextFrom(m, plain)]);
		for (const [answer, folder, step] of [
			[inGit, other, "shipfr project bind --project <KEY>"],
			[outside, plain, "shipfr project add"],
		] as const) {
			expect(answer).toMatchObject({
				ok: false,
				error: { code: "scope.no_project", details: { cwd: folder } },
			});
			expect(answer).not.toHaveProperty("data");
			if (answer.ok) continue;
			expect(answer.error.hint).toContain(step);
			// The ID's key isn't a reason to choose ATL, and neither project is put forward.
			expect(JSON.stringify(answer.error)).not.toMatch(/ATL|NOT\b|Atlas|Notes/);
		}
	});
});
