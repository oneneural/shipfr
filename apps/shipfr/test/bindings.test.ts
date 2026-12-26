import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	BindingResult,
	Envelope,
	IssueContext,
	IssueList,
	McpDoctor,
	McpSetup,
	ProjectDetail,
	ServerInfo,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { shipfrShim } from "../../../test/shipfr-shim.ts";
import { machine } from "./harness.ts";
import { bin, shipfr, startService } from "./service-harness.ts";
import { tilded, tildedPattern } from "./tilde.ts";
import { CLAUDE_LOCAL } from "./windows-entry.ts";

// SHIP-282.4, ADR 0016: a project in the home binds the code repository it is about, so commands and MCP servers
// started in that repository, any of its worktrees or a folder inside its path_base reach the project. Real
// temporary repositories, a temporary HOME, and the built binary run from each folder, as a person or agent runs it.

type M = ReturnType<typeof machine>;

const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Git in the machine's temporary HOME, with no system configuration. */
function git(m: M, cwd: string, ...args: string[]): string {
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
	return run.stdout.trim();
}

function json<T>(args: readonly string[], cwd: string, m: M, env: Record<string, string> = {}) {
	return JSON.parse(shipfr([...args, "--json"], cwd, m, env).stdout) as Envelope<T>;
}

function ok<T>(envelope: Envelope<T>): Extract<Envelope<T>, { ok: true }> {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope;
}

/**
 * Atlas registered in the home (`~/ShipFR/atlas`, outside any repository), and a code repository `~/dev/code` with
 * an origin, a subfolder `apps/web` and a second worktree `~/dev/code-wt` on `feat-x`.
 */
function setup() {
	const m = machine();
	const atlas = join(m.home, "ShipFR", "atlas");
	cpSync(join(fixtures, "atlas"), atlas, { recursive: true });
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	const code = m.folder("dev/code");
	m.folder("dev/code/apps/web/src");
	writeFileSync(join(code, "README.md"), "# Code\n");
	writeFileSync(join(code, "apps", "web", "src", "app.ts"), "export {};\n");
	git(m, code, "init", "-q", "-b", "main");
	git(m, code, "remote", "add", "origin", "git@github.com:example/code.git");
	git(m, code, "add", "-A");
	git(m, code, "commit", "-q", "-m", "code");
	const wt = join(m.home, "dev", "code-wt");
	git(m, code, "worktree", "add", "-q", wt, "-b", "feat-x");
	return { m, atlas, code, wt };
}

describe("shipfr project bind", () => {
	it("records both halves, and every folder of the repository and its worktrees reaches the project, naming the route", () => {
		const { m, atlas, code, wt } = setup();
		const bound = ok(json<BindingResult>(["project", "bind", "--project", "ATL"], code, m));
		expect(bound.data).toMatchObject({
			change: "bound",
			repository: {
				key: "code",
				remote: "github.com/example/code",
				path_base: null,
				local: { common_dir: join(code, ".git"), path: code },
			},
		});
		const descriptor = readFileSync(join(atlas, ".shipfr", "project.md"), "utf8");
		expect(descriptor).toContain(
			"repositories:\n  - key: code\n    remote: github.com/example/code\n",
		);
		expect(m.registry()).toMatchObject({
			projects: [{ bindings: [{ key: "code", common_dir: join(code, ".git"), path: code }] }],
		});

		for (const [cwd, root] of [
			[code, code],
			[join(code, "apps", "web", "src"), code],
			[wt, wt],
			[join(wt, "apps", "web"), wt],
		] as const) {
			const listed = ok(json<IssueList>(["issue", "list"], cwd, m));
			expect(listed.data.project.key).toBe("ATL");
			expect(listed.meta).toMatchObject({ binding: { key: "code", path_base: null, root } });
			expect(listed.meta).not.toHaveProperty("worktree");
		}
		const human = shipfr(["issue", "list"], join(wt, "apps"), m);
		expect(human.code).toBe(0);
		expect(human.stdout).toContain(`(bound repository code, ${tilded("dev", "code-wt")})`);

		const shown = shipfr(["project", "show"], code, m);
		expect(shown.stdout).toMatch(
			new RegExp(
				`Repositories\\n {2}code +github\\.com/example/code +whole repository +bound here, ${tildedPattern("dev", "code")}\\n`,
			),
		);
		expect(shown.stdout).toContain("Reached");

		// Again changes nothing; unbind removes both halves, and the folder reaches nothing, with the bind hint.
		expect(
			ok(json<BindingResult>(["project", "bind", "--project", "ATL"], code, m)).data.change,
		).toBe("unchanged");
		expect(ok(json<BindingResult>(["project", "unbind", "code"], wt, m)).data.change).toBe(
			"unbound",
		);
		expect(readFileSync(join(atlas, ".shipfr", "project.md"), "utf8")).toContain(
			"repositories: null",
		);
		expect(JSON.stringify(m.registry())).not.toContain("bindings");
		const unbound = json<IssueList>(["issue", "list"], code, m);
		expect(unbound).toMatchObject({ ok: false, error: { code: "scope.no_project" } });
		expect(unbound.ok ? "" : unbound.error.hint).toContain("shipfr project bind --project");
	});

	it("binds a path_base, and lets a repository's own .shipfr/ nearer the folder win", () => {
		const { m, code } = setup();
		ok(
			json<BindingResult>(
				["project", "bind", "--project", "ATL", "--path-base", "apps/web", "--key", "web"],
				code,
				m,
			),
		);
		expect(json<IssueList>(["issue", "list"], code, m)).toMatchObject({
			ok: false,
			error: { code: "scope.no_project" },
		});
		expect(
			ok(json<IssueList>(["issue", "list"], join(code, "apps", "web", "src"), m)).meta,
		).toMatchObject({
			binding: { key: "web", path_base: "apps/web", root: code },
		});

		// A project of the repository's own, registered inside the bound folder, decides there.
		const inner = join(code, "apps", "web", "src");
		expect(shipfr(["project", "add", "--init", "--key", "SRC"], inner, m).code).toBe(0);
		const listed = ok(json<IssueList>(["issue", "list"], inner, m));
		expect(listed.data.project.key).toBe("SRC");
		expect(listed.meta).not.toHaveProperty("binding");
	});

	it("refuses a second project binding the same repository and path_base, and a folder outside Git", () => {
		const { m, code } = setup();
		ok(json<BindingResult>(["project", "bind", "--project", "ATL"], code, m));
		const other = m.folder("ShipFR/other");
		expect(shipfr(["project", "add", "--init", "--key", "OTH"], other, m).code).toBe(0);
		const refused = shipfr(["project", "bind", "--project", "OTH", "--key", "again"], code, m);
		expect(refused.code).toBe(4);
		expect(refused.stderr).toContain("conflict.binding_taken");
		expect(readFileSync(join(other, ".shipfr", "project.md"), "utf8")).not.toContain(
			"repositories",
		);

		const outside = shipfr(["project", "bind", "--project", "ATL", "--json"], m.folder("loose"), m);
		expect(outside.code).toBe(2);
		expect(JSON.parse(outside.stdout)).toMatchObject({
			ok: false,
			error: { code: "binding.not_a_repository" },
		});
	});

	it("tells a second clone the exact command, from its origin", () => {
		const { m, code } = setup();
		ok(json<BindingResult>(["project", "bind", "--project", "ATL"], code, m));
		const clone = join(m.home, "tmp", "code");
		git(m, m.home, "clone", "-q", code, clone);
		git(m, clone, "remote", "set-url", "origin", "https://github.com/example/code.git");
		const failed = json<IssueList>(["issue", "list"], clone, m);
		expect(failed).toMatchObject({
			ok: false,
			error: {
				code: "scope.no_project",
				details: { bind: "shipfr project bind --project ATL --key code" },
			},
		});
	});

	it("puts the repositories in the context pack", () => {
		const { m, code } = setup();
		ok(json<BindingResult>(["project", "bind", "--project", "ATL"], code, m));
		const pack = ok(json<IssueContext>(["issue", "context", "ATL-42"], code, m));
		expect(pack.data.markdown).toContain(`## Repositories\n\n- Source: \`.shipfr/project.md\``);
		expect(pack.data.markdown).toContain(
			`- code: github.com/example/code, whole repository, bound here at ${code}\n`,
		);
	});
});

describe("MCP in a bound repository", () => {
	async function onPath() {
		const s = setup();
		ok(json<BindingResult>(["project", "bind", "--project", "ATL"], s.code, s.m));
		const folder = s.m.folder("bin");
		shipfrShim(folder, bin);
		const service = await startService(s.m);
		const env = {
			PATH: `${folder}${delimiter}${process.env.PATH ?? ""}`,
			SHIPFR_SERVICE_PORT: String(service.port),
			CODEX_HOME: join(s.m.home, "codex-home"),
		};
		return { ...s, env };
	}

	it("mcp start in a worktree reaches the project, and server_info names the route", async () => {
		const { m, code, wt, env } = await onPath();
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start", "--actor", "agent-b"],
			cwd: join(wt, "apps", "web"),
			env: childEnv({ HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1", ...env }),
			stderr: "pipe",
		});
		const client = new Client({ name: "probe", version: "9" });
		await client.connect(transport);
		cleanups.push(() => client.close());
		const list = (await client.callTool({ name: "issue_list", arguments: {} }))
			.structuredContent as unknown as Envelope<IssueList>;
		expect(ok(list).data.project.key).toBe("ATL");
		expect(ok(list).meta).toMatchObject({ binding: { key: "code", root: wt } });
		const info = (await client.callTool({ name: "server_info", arguments: {} }))
			.structuredContent as unknown as Envelope<ServerInfo>;
		expect(ok(info).data.project).toMatchObject({
			key: "ATL",
			route: "binding",
			binding: { key: "code", path_base: null, root: wt },
			worktree: null,
		});
		const shown = (await client.callTool({ name: "project_show", arguments: {} }))
			.structuredContent as unknown as Envelope<ProjectDetail>;
		expect(ok(shown).data.repositories).toStrictEqual([
			{
				key: "code",
				remote: "github.com/example/code",
				path_base: null,
				local: { common_dir: join(code, ".git"), path: code, folder: code },
			},
		]);
	});

	it("mcp setup claude-code --write writes .mcp.json in the bound checkout, and the doctor reports the route", async () => {
		const { m, atlas, code, wt, env } = await onPath();
		const setupRun = shipfr(["mcp", "setup", "claude-code", "--write"], wt, m, env);
		expect(setupRun.code, setupRun.stderr).toBe(0);
		expect(setupRun.stdout).toContain("Written in the bound checkout, not this worktree");
		expect(existsSync(join(code, ".mcp.json"))).toBe(true);
		expect(existsSync(join(wt, ".mcp.json"))).toBe(false);
		expect(existsSync(join(atlas, ".mcp.json"))).toBe(false);
		const setupJson = ok(json<McpSetup>(["mcp", "setup", "claude-code"], code, m, env));
		expect(setupJson.data.config).toMatchObject({ path: join(code, ".mcp.json"), state: "same" });
		expect(setupJson.meta).toMatchObject({ binding: { key: "code", root: code } });

		const doctor = shipfr(["mcp", "doctor", "--json"], join(code, "apps"), m, env);
		expect(doctor.code, doctor.stdout).toBe(0);
		const { data } = ok(JSON.parse(doctor.stdout) as Envelope<McpDoctor>);
		expect(data.project).toMatchObject({
			key: "ATL",
			route: "binding",
			binding: { key: "code", root: code },
		});
		const project = data.checks.find((c) => c.name === "project");
		expect(project?.message).toContain(
			`through the bound repository code, whole repository, bound at ${code}`,
		);
		expect(dirname(join(code, ".mcp.json"))).toBe(code);
	});

	// On Windows the file's `shipfr mcp start` can't start there (npm's shipfr.cmd needs `cmd /c`), so the doctor names
	// the entry it read as one that differs, and the fix is the person's own local entry (ADR 0036, call 11).
	const windows = process.platform === "win32";

	it("mcp doctor --client claude-code reads the repository's .mcp.json, in the checkout and in a worktree once Git brings it (SHIP-284)", async () => {
		const { m, code, wt, env } = await onPath();
		expect(shipfr(["mcp", "setup", "claude-code", "--write"], code, m, env).code).toBe(0);
		const doctor = (cwd: string) => {
			const run = shipfr(["mcp", "doctor", "--client", "claude-code", "--json"], cwd, m, env);
			expect(run.code, run.stdout).toBe(0);
			const envelope = ok(JSON.parse(run.stdout) as Envelope<McpDoctor>);
			return { client: envelope.data.checks.at(-1), warnings: envelope.meta.warnings };
		};

		const inCheckout = doctor(join(code, "apps"));
		const read = windows ? ["mcp.client_entry_differs"] : [];
		expect(inCheckout.warnings.map((w) => w.code)).toStrictEqual(read);
		expect(inCheckout.client).toMatchObject({
			name: "client",
			status: windows ? "warn" : "ok",
			details: { path: join(code, ".mcp.json"), name: "shipfr" },
		});

		// The worktree has no .mcp.json yet: the doctor says where it is and how the worktree gets it.
		const before = doctor(join(wt, "apps", "web"));
		expect(before.warnings.map((w) => w.code)).toStrictEqual(["mcp.client_not_configured"]);
		if (windows) {
			expect(before.client?.hint).toContain(CLAUDE_LOCAL.join(" "));
		} else {
			expect(before.client?.message).toContain(`${join(code, ".mcp.json")}, the bound checkout's`);
			expect(before.client?.hint).toMatch(/^Commit /);
		}

		git(m, code, "add", ".mcp.json");
		git(m, code, "commit", "-q", "-m", "mcp");
		git(m, wt, "merge", "-q", "--ff-only", "main");
		const after = doctor(join(wt, "apps", "web"));
		expect(after.warnings.map((w) => w.code)).toStrictEqual(read);
		expect(after.client).toMatchObject({
			status: windows ? "warn" : "ok",
			details: { path: join(wt, ".mcp.json"), name: "shipfr" },
		});
	});
});
