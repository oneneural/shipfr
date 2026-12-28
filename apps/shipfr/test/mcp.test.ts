import { type ChildProcess, spawn } from "node:child_process";
import { cpSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	CycleCreate,
	CycleEdit,
	CyclePage,
	CycleShow,
	Envelope,
	EpicCreate,
	EpicEdit,
	EpicPage,
	EpicShow,
	IssueBulkEdit,
	IssueCreate,
	IssueEdit,
	IssueList,
	IssueShow,
	MilestoneCreate,
	MilestoneEdit,
	MilestonePage,
	MilestoneShow,
	ProjectDetail,
	ProjectList,
	ReadyList,
	ReleaseCreate,
	ReleaseEdit,
	ReleasePage,
	ReleaseShow,
	SuccessEnvelope,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { bindTestPort, testPorts } from "../../../test/ports.ts";
import { NO_PROCESS } from "../../../test/processes.ts";
import { parentOf, runningServices } from "../../../test/services.ts";
import { machine, snapshot, VERSION } from "./harness.ts";
import { IN_ZONE, localDate } from "./noon-zone.ts";
import { turn } from "./racing.ts";
import {
	alive,
	bin,
	killService,
	type Machine,
	portTaken,
	ranAs,
	serviceFiles,
	shipfr,
	startService,
	track,
	until,
} from "./service-harness.ts";

// SHIP-10.3: `shipfr mcp start` from the built binary, driven by the SDK's own client over stdio, as an agent's MCP
// client runs it. Every service an MCP server starts is stopped after the test (harness.ts's afterEach).

type M = ReturnType<typeof machine>;

interface Agent {
	readonly client: Client;
	readonly transport: StdioClientTransport;
	stderr: string;
}

const agents: Agent[] = [];
const children: ChildProcess[] = [];
/** Every machine an MCP server ran on in this test. */
const machines = new Set<M>();

afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.client.close().catch(() => undefined);
	// Only processes this file spawned, and only if they are still running.
	for (const child of children.splice(0)) {
		if (child.exitCode === null && child.pid !== undefined && alive(child.pid))
			child.kill("SIGKILL");
	}
	// The services they started are stopped by harness.ts's afterEach, which runs after this one.
	machines.clear();
});

/**
 * The port each machine's service binds, so it stays in ShipFR's test range: the port of the service the test
 * started, or a test port for `mcp start` to bind when it starts the service on demand (`retriedIfPortTaken`).
 */
const ports = new Map<string, number>();

function env(m: M, extra: Record<string, string> = {}): Record<string, string> {
	machines.add(m);
	let port = ports.get(m.data);
	if (port === undefined) {
		[port] = testPorts();
		if (port === undefined) throw new Error("no test port");
		ports.set(m.data, port);
	}
	return childEnv({
		PATH: process.env.PATH ?? "",
		HOME: m.home,
		SHIPFR_HOME: m.data,
		NO_COLOR: "1",
		SHIPFR_SERVICE_PORT: String(port),
		...extra,
	});
}

/** Starts `shipfr mcp start` in `cwd` and connects the SDK's client to it. */
async function connect(m: M, cwd: string, extra: Record<string, string> = {}): Promise<Agent> {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [bin, "mcp", "start"],
		cwd,
		env: env(m, extra),
		stderr: "pipe",
	});
	const client = new Client({ name: "shipfr-test", version: "0" });
	const agent: Agent = { client, transport, stderr: "" };
	transport.stderr?.on("data", (chunk: Buffer) => {
		agent.stderr += chunk.toString("utf8");
	});
	await client.connect(transport);
	agents.push(agent);
	return agent;
}

/** Calls a tool and returns its envelope; the text block always holds the same JSON. */
async function call<T = unknown>(
	agent: Agent,
	name: string,
	args: Record<string, unknown> = {},
): Promise<Envelope<T>> {
	const result = await agent.client.callTool({ name, arguments: args });
	const text = (result.content as { type: string; text: string }[])[0]?.text ?? "";
	expect(JSON.parse(text)).toStrictEqual(result.structuredContent);
	const envelope = result.structuredContent as unknown as Envelope<T>;
	expect(result.isError === true).toBe(!envelope.ok);
	return envelope;
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

/**
 * The pid of the machine's running service, once its record is written (`mcp start` starts it in the background),
 * tracked so it is stopped after the test.
 */
async function servicePid(m: Machine): Promise<number> {
	await until(() => serviceFiles(m).read() !== null);
	const record = serviceFiles(m).read();
	if (record === null) throw new Error("no service record");
	track(record.pid, m);
	return record.pid;
}

function cli<T>(args: readonly string[], cwd: string, m: Machine): SuccessEnvelope<T> {
	const run = shipfr([...args, "--json"], cwd, m);
	if (run.code === null) throw new Error(ranAs(run));
	const envelope = JSON.parse(run.stdout) as Envelope<T>;
	if (!envelope.ok) throw new Error(ranAs(run));
	return envelope;
}

/**
 * Runs a test of the on-demand start, and again (3 tries in all) on a new machine and another test port while a
 * service it started found its port taken: `mcp start` binds the one port SHIPFR_SERVICE_PORT names, another suite
 * on the machine may hold it, and the tests that restart the service free that port for a moment in between.
 */
async function retriedIfPortTaken(test: () => Promise<void>): Promise<void> {
	for (let tries = 1; ; tries += 1) {
		const before = new Set(machines);
		try {
			return await test();
		} catch (error) {
			const taken = [...machines].some((m) => !before.has(m) && portTaken(m));
			if (!taken || tries === 3) throw error;
		}
	}
}

/**
 * A registered project whose service the test started itself, through the harness's retry on a taken port; the
 * MCP servers then find it running. Tests of the on-demand start use `registered` and a port of their own.
 */
async function running(
	fixture = "atlas",
	env: Readonly<Record<string, string>> = {},
): Promise<{ m: M; project: string }> {
	const made = registered(fixture);
	ports.set(made.m.data, (await startService(made.m, env)).port);
	return made;
}

function registered(fixture = "atlas"): { m: M; project: string } {
	const m = machine();
	const project = m.project(fixture);
	const add = shipfr(["project", "add"], project, m);
	expect(add.code, `the test's setup, before any MCP server runs: ${ranAs(add)}`).toBe(0);
	return { m, project };
}

describe("shipfr mcp start (AC1)", () => {
	it("initializes, lists every tool and answers a call, starting the service", () =>
		retriedIfPortTaken(async () => {
			const { m, project } = registered();
			const agent = await connect(m, project);
			expect(agent.client.getServerVersion()).toMatchObject({ name: "shipfr", version: VERSION });
			const { tools } = await agent.client.listTools();
			expect(tools.map((t) => t.name).sort()).toStrictEqual([
				"activity_list",
				"backup_create",
				"backup_list",
				"backup_restore",
				"control_ack",
				"control_list",
				"cycle_create",
				"cycle_edit",
				"cycle_list",
				"cycle_show",
				"doc_append",
				"doc_create",
				"doc_links",
				"doc_list",
				"doc_mount",
				"doc_rename",
				"doc_show",
				"doc_unmount",
				"doc_update",
				"epic_create",
				"epic_edit",
				"epic_list",
				"epic_show",
				"execution_cancel",
				"execution_handoff",
				"execution_list",
				"execution_progress",
				"execution_resume",
				"execution_retry",
				"execution_show",
				"health_check",
				"issue_ask",
				"issue_block",
				"issue_bulk_edit",
				"issue_claim",
				"issue_comment",
				"issue_comments",
				"issue_context",
				"issue_create",
				"issue_criteria",
				"issue_dep_add",
				"issue_dep_remove",
				"issue_edit",
				"issue_evidence",
				"issue_link",
				"issue_links",
				"issue_list",
				"issue_move",
				"issue_next",
				"issue_rank",
				"issue_ready",
				"issue_release",
				"issue_renew",
				"issue_section",
				"issue_show",
				"issue_submit",
				"issue_unblock",
				"milestone_create",
				"milestone_edit",
				"milestone_list",
				"milestone_rank",
				"milestone_show",
				"project_list",
				"project_show",
				"project_upgrade",
				"release_create",
				"release_edit",
				"release_list",
				"release_show",
				"request_answer",
				"request_list",
				"request_show",
				"request_withdraw",
				"search",
				"server_info",
				"settings_show",
				"view_list",
				"workflow_show",
			]);
			const listed = data(await call<IssueList>(agent, "issue_list"));
			expect(listed.issues.map((i) => i.id)).toStrictEqual([
				"ATL-9",
				"ATL-31",
				"ATL-41",
				"ATL-42",
				"ATL-43",
			]);
			// SHIP-289.5: the list names each issue's type, milestone and created time.
			expect(listed.issues[0]).toMatchObject({
				type: null,
				milestone_uid: null,
				created_at: "2026-11-02T08:00:00Z",
			});
			// SHIP-273.3: ready work through the service: ATL-43 alone, then nothing once this session claims it.
			const ready = data(await call<ReadyList>(agent, "issue_ready", { limit: 5 }));
			expect(ready.issues.map((i) => i.id)).toStrictEqual(["ATL-43"]);
			expect(ready.excluded).toMatchObject({ state: 3, blocked: 1, claimed: 0 });
			data(await call(agent, "issue_claim", { ref: "ATL-43" }));
			const taken = data(await call<ReadyList>(agent, "issue_ready"));
			expect(taken.issues).toStrictEqual([]);
			expect(taken.excluded.claimed).toBe(1);
			const pid = await servicePid(m);
			const status = cli<{ running: boolean; pid: number; version: string }>(
				["service", "status"],
				m.home,
				m,
			).data;
			expect(status).toMatchObject({ running: true, pid, version: VERSION });
			expect(agent.stderr).toContain(`started the ShipFR service at http://127.0.0.1:`);
		}));

	it("writes only JSON-RPC messages to stdout, logs to stderr, and exits 0 when stdin closes, leaving the service running", () =>
		retriedIfPortTaken(async () => {
			const { m, project } = registered();
			const child = spawn(process.execPath, [bin, "mcp", "start"], {
				cwd: project,
				env: env(m),
				stdio: ["pipe", "pipe", "pipe"],
			});
			children.push(child);
			let stdout = "";
			let stderr = "";
			child.stdout.on("data", (chunk: Buffer) => {
				stdout += chunk.toString("utf8");
			});
			child.stderr.on("data", (chunk: Buffer) => {
				stderr += chunk.toString("utf8");
			});
			const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
			const send = (message: object): void => {
				child.stdin.write(`${JSON.stringify(message)}\n`);
			};
			const answered = (id: number): Promise<void> =>
				until(() => stdout.split("\n").some((line) => line.includes(`"id":${id}`)));
			send({
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: {
					protocolVersion: "2025-11-25",
					capabilities: {},
					clientInfo: { name: "raw", version: "0" },
				},
			});
			await answered(1);
			send({ jsonrpc: "2.0", method: "notifications/initialized" });
			send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
			send({
				jsonrpc: "2.0",
				id: 3,
				method: "tools/call",
				params: { name: "issue_list", arguments: {} },
			});
			await answered(3);
			const lines = stdout.split("\n").filter((line) => line !== "");
			expect(lines.length).toBe(3);
			for (const line of lines) expect(JSON.parse(line)).toMatchObject({ jsonrpc: "2.0" });
			const init = JSON.parse(lines[0] ?? "") as { result: { protocolVersion: string } };
			expect(init.result.protocolVersion).toBe("2025-11-25");
			const listed = JSON.parse(lines[2] ?? "") as {
				result: { structuredContent: { ok: boolean; command: string } };
			};
			expect(listed.result.structuredContent).toMatchObject({ ok: true, command: "issue.list" });
			const pid = await servicePid(m);

			const closing = Date.now();
			child.stdin.end();
			expect(await exited).toBe(0);
			expect(Date.now() - closing).toBeLessThan(2_000);
			expect(stdout.split("\n").filter((line) => line !== "")).toHaveLength(3);
			expect(stderr).toContain("started the ShipFR service");
			// The service is the only process left, and it is no longer the MCP server's child. Its new parent is PID 1,
			// or a subreaper that adopts orphans (systemd --user, some containers and CI runners), so only the server's
			// PID is ruled out. Windows never gives a process a new parent: it still names the server, which has exited.
			expect(alive(pid)).toBe(true);
			const parent = parentOf(pid);
			expect(parent !== null && Number.isInteger(parent) && parent >= 1).toBe(true);
			if (process.platform !== "win32") expect(parent).not.toBe(child.pid);
			else if (child.pid !== undefined) expect(alive(child.pid)).toBe(false);
			expect(cli<{ running: boolean }>(["service", "status"], m.home, m).data.running).toBe(true);
		}));

	it("exits 0 promptly when its client closes the connection", async () => {
		const { m, project } = await running();
		const agent = await connect(m, project);
		data(await call(agent, "project_show"));
		const pid = agent.transport.pid;
		if (pid === null) throw new Error("no pid");
		await servicePid(m);
		// The SDK's close ends the server's stdin, then kills it if it still runs 2 s later (SIGTERM, then SIGKILL), so
		// only its own exit code says it exited by itself. The SDK keeps the process to itself: read it before closing.
		const server = (agent.transport as unknown as { _process?: ChildProcess })._process;
		if (server === undefined)
			throw new Error("the SDK's transport no longer keeps its process as _process");
		const ended = new Promise<string>((resolve) => {
			if (server.exitCode !== null || server.signalCode !== null)
				resolve(`had already ended (code ${server.exitCode}, signal ${server.signalCode})`);
			server.once("exit", (code, signal) => resolve(`exited with code ${code}, signal ${signal}`));
		});
		const closing = Date.now();
		await agent.client.close();
		await until(() => !alive(pid), 2_000).catch(() => undefined);
		const took = Date.now() - closing;
		const how = alive(pid)
			? `still ran ${took} ms after its client closed`
			: `${await ended} ${took} ms after its client closed`;
		const why = `the MCP server (pid ${pid}) ${how}; its stderr:\n${agent.stderr || "(none)"}`;
		expect(alive(pid), why).toBe(false);
		expect(server.exitCode, why).toBe(0);
		expect(took, why).toBeLessThan(2_000);
		expect(cli<{ running: boolean }>(["service", "status"], m.home, m).data.running).toBe(true);
	});

	it("speaks only MCP on stdout for its usage errors too", () => {
		const { m, project } = registered();
		const run = shipfr(["mcp", "start", "--json"], project, m);
		expect(run).toMatchObject({ code: 2, stdout: "" });
		expect(run.stderr).toContain("takes no --json");
	});
});

describe("the same data as the CLI (AC2)", () => {
	it("answers every read tool with the data of the matching --json command, pages joined", async () => {
		const { m, project } = await running();
		const agent = await connect(m, project);
		await servicePid(m);

		const projects: unknown[] = [];
		let cursor: string | undefined;
		do {
			const page = data(
				await call<ProjectList & { next_cursor: string | null; total: number }>(
					agent,
					"project_list",
					{ limit: 1, ...(cursor === undefined ? {} : { cursor }) },
				),
			);
			projects.push(...page.projects);
			cursor = page.next_cursor ?? undefined;
		} while (cursor !== undefined);
		expect(projects).toStrictEqual(cli<ProjectList>(["project", "list"], project, m).data.projects);

		expect(data(await call<ProjectDetail>(agent, "project_show"))).toStrictEqual(
			cli<ProjectDetail>(["project", "show"], project, m).data,
		);

		const rows: unknown[] = [];
		cursor = undefined;
		let page: IssueList & { next_cursor: string | null };
		do {
			page = data(
				await call<IssueList & { next_cursor: string | null }>(agent, "issue_list", {
					limit: 2,
					...(cursor === undefined ? {} : { cursor }),
				}),
			);
			rows.push(...page.issues);
			cursor = page.next_cursor ?? undefined;
		} while (cursor !== undefined);
		const listed = cli<IssueList>(["issue", "list"], project, m).data;
		expect(rows).toStrictEqual(listed.issues);
		expect(page.total).toBe(listed.total);
		for (const row of listed.issues) expect(row.revision).toMatch(/^sha256:[0-9a-f]{64}$/);

		// The CLI pages the same list in the same order, and takes a cursor MCP gave (SHIP-273.2).
		const cliRows: unknown[] = [];
		let next: string | null = null;
		do {
			const cliPage: IssueList = cli<IssueList>(
				["issue", "list", "--limit", "2", ...(next === null ? [] : ["--cursor", next])],
				project,
				m,
			).data;
			cliRows.push(...cliPage.issues);
			next = cliPage.next_cursor;
		} while (next !== null);
		expect(cliRows).toStrictEqual(rows);
		const mcpFirst = data(await call<IssueList>(agent, "issue_list", { limit: 1 }));
		expect(
			cli<IssueList>(["issue", "list", "--cursor", mcpFirst.next_cursor ?? ""], project, m).data
				.issues,
		).toStrictEqual(listed.issues.slice(1));

		const filtered = data(
			await call<IssueList>(agent, "issue_list", { status: ["In Progress", "review"] }),
		);
		expect(filtered).toStrictEqual(
			cli<IssueList>(["issue", "list", "--status", "in_progress,review"], project, m).data,
		);

		expect(data(await call<IssueShow>(agent, "issue_show", { ref: "atl-42" }))).toStrictEqual(
			cli<IssueShow>(["issue", "show", "ATL-42"], project, m).data,
		);
	});

	it("creates an issue with every field, which the CLI then shows as given", async () => {
		const { m, project } = await running();
		const agent = await connect(m, project);
		await servicePid(m);
		const created = data(
			await call<IssueCreate>(agent, "issue_create", {
				title: "Plan the offsite",
				status: "review",
				priority: "high",
				assignee: "dana",
				labels: ["ops", "no"],
				estimate: { value: 2, unit: "day" },
				due: "2026-12-15",
				body: "## Goal\n\nShip it.\n",
			}),
		);
		expect(created.issue).toMatchObject({
			id: "ATL-44",
			title: "Plan the offsite",
			status: "review",
			priority: "high",
			assignee: "dana",
			labels: ["ops", "no"],
			estimate: { value: 2, unit: "days" },
			due: "2026-12-15",
			body: "## Goal\n\nShip it.\n",
			valid: true,
		});
		expect(created.issue.revision).toMatch(/^sha256:/);
		expect(cli<IssueShow>(["issue", "show", "ATL-44"], project, m).data.issue).toStrictEqual(
			created.issue,
		);
	});
});

describe("reads and writes the CLI's issues (AC3)", () => {
	it("reads and edits an issue the CLI created, and the CLI sees the change, byte for byte as its own edit", async () => {
		const { m, project } = await running();
		const createdByCli = cli<IssueCreate>(
			["issue", "create", "--title", "Add a packing list", "--labels", "trip"],
			project,
			m,
		).data.issue;
		// A copy of the project as it is now, edited by the CLI alone, to compare bytes with.
		const twin = machine();
		const copy = join(twin.home, "dev", "atlas");
		cpSync(project, copy, { recursive: true });
		expect(shipfr(["project", "add"], copy, twin).code).toBe(0);

		const agent = await connect(m, project);
		await servicePid(m);
		const shown = data(await call<IssueShow>(agent, "issue_show", { ref: createdByCli.id }));
		expect(shown.issue).toStrictEqual(createdByCli);
		const edited = data(
			await call<IssueEdit>(agent, "issue_edit", {
				ref: "ATL-44",
				expected_revision: shown.issue.revision,
				status: "in_progress",
				assignee: "lee",
				add_labels: ["ux"],
				estimate: { value: 3, unit: "points" },
			}),
		);
		expect(edited).toMatchObject({ change: "replaced", previous_revision: shown.issue.revision });
		expect(edited.issue.revision).toBe(edited.revision);

		const seen = cli<IssueShow>(["issue", "show", "ATL-44"], project, m).data.issue;
		expect(seen).toMatchObject({
			status: "in_progress",
			assignee: "lee",
			labels: ["trip", "ux"],
			estimate: { value: 3, unit: "points" },
			revision: edited.revision,
		});
		const twinRun = shipfr(
			[
				"issue",
				"edit",
				"ATL-44",
				"--status",
				"in_progress",
				"--assignee",
				"lee",
				"--add-label",
				"ux",
				"--estimate",
				"3 points",
			],
			copy,
			twin,
		);
		expect(twinRun.code).toBe(0);
		expect(readFileSync(join(project, createdByCli.file))).toStrictEqual(
			readFileSync(join(copy, createdByCli.file)),
		);
	});

	it("refuses a stale expected revision with conflict.stale_revision and the current revision", async () => {
		const { m, project } = await running();
		const agent = await connect(m, project);
		await servicePid(m);
		const old = data(await call<IssueShow>(agent, "issue_show", { ref: "ATL-42" })).issue.revision;
		expect(shipfr(["issue", "edit", "ATL-42", "--priority", "low"], project, m).code).toBe(0);
		const current = cli<IssueShow>(["issue", "show", "ATL-42"], project, m).data.issue.revision;
		const before = snapshot(project);
		const stale = await call(agent, "issue_edit", {
			ref: "ATL-42",
			expected_revision: old,
			status: "done",
		});
		expect(stale.ok).toBe(false);
		if (stale.ok) return;
		expect(stale.error).toMatchObject({
			code: "conflict.stale_revision",
			category: "conflict",
			retryable: false,
			details: { current_revision: current },
		});
		expect(snapshot(project)).toStrictEqual(before);
	});

	it.each([
		[{ priority: "p1" }, "invalid_input"],
		[{ due: "2026-02-30" }, "invalid_input"],
		[{ title: "two\nlines" }, "invalid_input"],
		[{ labels: ["a"], add_labels: ["b"] }, "invalid_input"],
		[{ status: 3 }, "invalid_input"],
	])("refuses %j as %s, writing nothing", async (fields, code) => {
		const { m, project } = await running();
		const agent = await connect(m, project);
		await servicePid(m);
		const revision = data(await call<IssueShow>(agent, "issue_show", { ref: "ATL-42" })).issue
			.revision;
		const before = snapshot(project);
		const refused = await call(agent, "issue_edit", {
			ref: "ATL-42",
			expected_revision: revision,
			...fields,
		});
		expect(refused.ok ? null : refused.error.code).toBe(code);
		expect(snapshot(project)).toStrictEqual(before);
	});

	it("with no values only checks the revision: unchanged, writing nothing (SHIP-12.3)", async () => {
		const { m, project } = await running();
		const agent = await connect(m, project);
		await servicePid(m);
		const revision = data(await call<IssueShow>(agent, "issue_show", { ref: "ATL-42" })).issue
			.revision;
		const before = snapshot(project);
		const checked = data(
			await call<IssueEdit>(agent, "issue_edit", { ref: "ATL-42", expected_revision: revision }),
		);
		expect(checked).toMatchObject({ change: "unchanged", changes: [], revision });
		expect(snapshot(project)).toStrictEqual(before);
	});

	it.each([
		["messy", "MSY-2", "validation.failed"],
		["messy", "MSY-11", "schema.unsupported"],
		["messy", "MSY-4", "identity.ambiguous_id"],
		["edits", "EDT-15", "edit.refused"],
	])("refuses a %s file %s with %s, writing nothing", async (fixture, ref, code) => {
		const { m, project } = await running(fixture);
		const agent = await connect(m, project);
		await servicePid(m);
		// The file's own revision where it has one, so the refusal is about the file and not a stale revision.
		const shown = await call<IssueShow>(agent, "issue_show", { ref });
		const revision = (shown.ok ? shown.data.issue.revision : null) ?? `sha256:${"0".repeat(64)}`;
		const before = snapshot(project);
		const refused = await call(agent, "issue_edit", {
			ref,
			expected_revision: revision,
			status: "done",
		});
		expect(refused.ok ? null : refused.error.code).toBe(code);
		expect(snapshot(project)).toStrictEqual(before);
	});

	it("names another project by key, and answers scope errors with their codes", async () => {
		const { m, project } = await running();
		const elsewhere = m.folder("elsewhere");
		const agent = await connect(m, elsewhere);
		await servicePid(m);
		const none = await call(agent, "issue_list");
		expect(none.ok ? null : none.error.code).toBe("scope.no_project");
		const listed = data(await call<IssueList>(agent, "issue_list", { project: "ATL" }));
		expect(listed.project.path).toBe(project);
		const missing = await call(agent, "issue_show", { project: "NOPE", ref: "ATL-1" });
		expect(missing.ok ? null : missing.error.code).toBe("not_found.project");
	});
});

describe("one service for every agent (AC4)", () => {
	it("uses a service that already runs", async () => {
		const { m, project } = await running();
		const pid = await servicePid(m);
		const before = cli<{ requests: number }>(["service", "status"], m.home, m).data.requests;
		const agent = await connect(m, project);
		data(await call(agent, "project_show"));
		expect(await servicePid(m)).toBe(pid);
		expect(
			cli<{ requests: number }>(["service", "status"], m.home, m).data.requests,
		).toBeGreaterThan(before + 1);
		expect(agent.stderr).not.toContain("started the ShipFR service");
	});

	it("shares one service between two agents, whose racing edits give one success and one conflict", () =>
		retriedIfPortTaken(async () => {
			const { m, project } = registered();
			const [a, b] = await Promise.all([connect(m, project), connect(m, project)]);
			if (a === undefined || b === undefined) throw new Error("no agents");
			await Promise.all([call(a, "project_show"), call(b, "project_show")]);
			const pid = await servicePid(m);
			const pids = runningServices()
				.map((service) => service.pid)
				.filter((p) => serviceFiles(m).read()?.pid === p);
			expect(pids).toStrictEqual([pid]);

			for (let round = 0; round < 10; round += 1) {
				const revision = data(await call<IssueShow>(a, "issue_show", { ref: "ATL-42" })).issue
					.revision;
				const [ra, rb] = await Promise.all([
					turn(() =>
						call<IssueEdit>(a, "issue_edit", {
							ref: "ATL-42",
							expected_revision: revision,
							title: `A ${round}`,
						}),
					),
					turn(() =>
						call<IssueEdit>(b, "issue_edit", {
							ref: "ATL-42",
							expected_revision: revision,
							title: `B ${round}`,
						}),
					),
				]);
				const outcomes = [ra, rb].map((r) => (r.ok ? "ok" : r.error.code)).sort();
				expect(outcomes).toStrictEqual(["conflict.stale_revision", "ok"]);
				const winner = (ra.ok ? ra : rb) as SuccessEnvelope<IssueEdit>;
				const now = cli<IssueShow>(["issue", "show", "ATL-42"], project, m).data.issue;
				expect(now.title).toBe(winner.data.issue.title);
				expect(now.revision).toBe(winner.data.revision);
			}
			expect(await servicePid(m)).toBe(pid);
		}));

	it("starts a new service when the one it used was killed", () =>
		retriedIfPortTaken(async () => {
			const { m, project } = registered();
			const agent = await connect(m, project);
			data(await call(agent, "project_show"));
			const first = await servicePid(m);
			await killService(m, { pid: first });
			data(await call(agent, "issue_list"));
			expect(await servicePid(m)).not.toBe(NO_PROCESS);
		}));

	it("starts the service again after it stopped for being idle", () =>
		retriedIfPortTaken(async () => {
			const { m, project } = registered();
			const agent = await connect(m, project, { SHIPFR_SERVICE_IDLE_MS: "1000" });
			data(await call(agent, "project_show"));
			const first = await servicePid(m);
			const token = serviceFiles(m).read()?.token;
			await until(() => !alive(first) && serviceFiles(m).read() === null, 10_000);
			data(await call(agent, "project_show"));
			await servicePid(m);
			expect(serviceFiles(m).read()?.token).not.toBe(token);
		}));

	it("refuses to use a service of another API major, writing nothing", async () => {
		const { m, project } = await running();
		const files = serviceFiles(m);
		const original = readFileSync(files.record, "utf8");
		writeFileSync(
			files.record,
			original
				.replace(`"version":"${VERSION}"`, '"version":"0.0.1"')
				.replace(/"api_version":"[^"]*"/, '"api_version":"0.9"'),
		);
		expect(readFileSync(files.record, "utf8")).toContain('"api_version":"0.9"');
		const agent = await connect(m, project);
		const before = snapshot(project);
		const refused = await call(agent, "issue_edit", {
			ref: "ATL-42",
			expected_revision: `sha256:${"0".repeat(64)}`,
			status: "done",
		});
		expect(refused.ok ? null : refused.error).toMatchObject({
			code: "service.version_mismatch",
			category: "store_unavailable",
			retryable: false,
		});
		expect(snapshot(project)).toStrictEqual(before);
		writeFileSync(files.record, original);
	});
});

describe("reads never write", () => {
	it("leaves projects and the registry as they were, whatever the read tools are asked", async () => {
		const { m, project } = await running();
		const agent = await connect(m, project);
		data(await call(agent, "project_show"));
		await servicePid(m);
		const before = { project: snapshot(project), registry: readFileSync(m.registryPath) };
		await call(agent, "project_list");
		await call(agent, "project_show", { project: "NOPE" });
		await call(agent, "issue_list", { status: ["todo"] });
		await call(agent, "issue_show", { ref: "ATL-42" });
		await call(agent, "issue_show", { ref: "ATL-999" });
		expect(snapshot(project)).toStrictEqual(before.project);
		expect(readFileSync(m.registryPath)).toStrictEqual(before.registry);
	});
});

/**
 * A proxy in front of the service that forwards every request and, for the next `drop` requests to `route`, lets the
 * service apply it and then cuts the connection instead of answering: a lost answer, as after a reset.
 */
async function lossyProxy(target: string): Promise<{
	address: string;
	port: number;
	/** The route of every request forwarded, in order. */
	forwarded: string[];
	drop(route: string, count: number): void;
	close(): Promise<void>;
}> {
	const forwarded: string[] = [];
	const drops = new Map<string, number>();
	const server = createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", () => {
			const route = request.url ?? "";
			forwarded.push(route);
			void fetch(`${target}${route}`, {
				method: request.method ?? "GET",
				headers: {
					...(request.headers.authorization === undefined
						? {}
						: { authorization: request.headers.authorization }),
					...(request.headers["content-type"] === undefined
						? {}
						: { "content-type": request.headers["content-type"] }),
				},
				...(chunks.length === 0 ? {} : { body: Buffer.concat(chunks) }),
			}).then(async (answer) => {
				const body = await answer.text();
				const left = drops.get(route) ?? 0;
				if (left > 0) {
					drops.set(route, left - 1);
					request.socket.destroy();
					return;
				}
				response.writeHead(answer.status, { "content-type": "application/json" }).end(body);
			});
		});
	});
	const port = await bindTestPort(
		(candidate) =>
			new Promise<number | undefined>((resolve, reject) => {
				server.once("error", (error: NodeJS.ErrnoException) =>
					error.code === "EADDRINUSE" ? resolve(undefined) : reject(error),
				);
				server.listen(candidate, "127.0.0.1", () => resolve(candidate));
			}),
	);
	return {
		address: `http://127.0.0.1:${port}`,
		port,
		forwarded,
		drop: (route, count) => drops.set(route, count),
		close: () =>
			new Promise((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}

describe("safe retries (SHIP-12.2)", () => {
	it("sends a keyed write once more after its answer was lost and applies it once; never an unkeyed one", async () => {
		const { m, project } = await running();
		const agent = await connect(m, project);
		data(await call(agent, "project_show"));
		await servicePid(m);
		const files = serviceFiles(m);
		const original = readFileSync(files.record, "utf8");
		const record = JSON.parse(original) as { address: string };
		const proxy = await lossyProxy(record.address);
		writeFileSync(
			files.record,
			JSON.stringify({ ...record, address: proxy.address, port: proxy.port }),
		);
		const issues = (): string[] => readdirSync(join(project, ".shipfr", "issues"));
		const sends = (): number => proxy.forwarded.filter((r) => r === "/v1/createIssue").length;
		try {
			const before = issues().length;
			proxy.drop("/v1/createIssue", 1);
			const keyed = await call<IssueCreate>(agent, "issue_create", {
				title: "Sent twice, made once",
				idempotency_key: "mcp-retry-1",
			});
			expect(sends()).toBe(2);
			expect(issues()).toHaveLength(before + 1);
			expect(data(keyed).issue.title).toBe("Sent twice, made once");
			expect(keyed.ok ? keyed.meta.warnings.map((w) => w.code) : null).toStrictEqual([
				"idempotency.replayed",
			]);

			proxy.drop("/v1/createIssue", 1);
			const unkeyed = await call(agent, "issue_create", { title: "Sent once" });
			expect(unkeyed.ok ? null : unkeyed.error).toMatchObject({
				code: "service.unavailable",
				details: { sent: true },
			});
			expect(sends()).toBe(3);
			// It was applied: the answer, not the write, was lost.
			expect(issues()).toHaveLength(before + 2);

			proxy.drop("/v1/createIssue", 2);
			const lostTwice = await call(agent, "issue_create", {
				title: "Lost twice",
				idempotency_key: "mcp-retry-2",
			});
			expect(lostTwice.ok ? null : lostTwice.error.code).toBe("service.unavailable");
			expect(sends()).toBe(5);
			expect(issues()).toHaveLength(before + 3);
		} finally {
			writeFileSync(files.record, original);
			await proxy.close();
		}
	});
});

describe("parents and children over MCP (SHIP-282.5)", () => {
	it("creates a child, shows the parent and the children, lists them, and moves the child to the top level", async () => {
		const { m, project } = await running();
		const agent = await connect(m, project);
		await servicePid(m);
		const child = data(
			await call<IssueCreate>(agent, "issue_create", {
				title: "Send the code by email",
				parent: "atl-42",
				type: "task",
			}),
		).issue;
		expect(child).toMatchObject({ id: "ATL-42.1", type: "task", valid: true });

		const parent = data(await call<IssueShow>(agent, "issue_show", { ref: "ATL-42" }));
		expect(parent.children).toStrictEqual([
			{
				uid: child.uid,
				resolved: true,
				id: "ATL-42.1",
				title: "Send the code by email",
				status: "todo",
			},
		]);
		expect(parent.children_progress).toStrictEqual({ done: 0, total: 1 });
		const shown = data(await call<IssueShow>(agent, "issue_show", { ref: "atl-42.1" }));
		expect(shown.parent).toMatchObject({ id: "ATL-42", resolved: true, status: "todo" });
		expect(shown).toStrictEqual(cli<IssueShow>(["issue", "show", "ATL-42.1"], project, m).data);

		const listed = data(await call<IssueList>(agent, "issue_list", { parent: "ATL-42" }));
		expect(listed.issues.map((i) => i.id)).toStrictEqual(["ATL-42.1"]);

		const top = data(
			await call<IssueEdit>(agent, "issue_edit", {
				ref: "ATL-42.1",
				expected_revision: shown.issue.revision,
				parent: null,
			}),
		);
		expect(top.changes).toStrictEqual([
			{ field: "parent_uid", previous: parent.issue.uid, value: null },
		]);
		expect(top.issue.id).toBe("ATL-42.1");
	});
});

describe("milestones over MCP (SHIP-282.6)", () => {
	it("creates a milestone, files an issue under it, lists progress and marks it done, as the CLI sees it", async () => {
		const { m, project } = await running();
		const agent = await connect(m, project);
		await servicePid(m);
		const created = data(
			await call<MilestoneCreate>(agent, "milestone_create", {
				title: "Email sign-in",
				due: "2026-12-20",
			}),
		).milestone;
		expect(created).toMatchObject({ id: "m-1", status: "open", due: "2026-12-20", valid: true });
		expect(readdirSync(join(project, ".shipfr", "milestones"))).toStrictEqual([
			"m-1-email-sign-in.md",
		]);

		const issue = data(await call<IssueShow>(agent, "issue_show", { ref: "ATL-42" })).issue;
		const filed = data(
			await call<IssueEdit>(agent, "issue_edit", {
				ref: "ATL-42",
				expected_revision: issue.revision,
				milestone: "m-1",
			}),
		);
		expect(filed.changes).toStrictEqual([
			{ field: "milestone_uid", previous: null, value: created.uid },
		]);
		const listed = data(await call<IssueList>(agent, "issue_list", { milestone: "M-1" }));
		expect(listed.issues.map((i) => i.id)).toStrictEqual(["ATL-42"]);
		expect(listed.milestone_filter).toStrictEqual({ uid: created.uid, id: "m-1" });

		const page = data(await call<MilestonePage>(agent, "milestone_list"));
		expect(
			page.milestones.map((x) => [x.id, x.status, x.progress.done, x.progress.total]),
		).toStrictEqual([["m-1", "open", 0, 1]]);
		expect(page.next_cursor).toBeNull();

		const done = data(
			await call<MilestoneEdit>(agent, "milestone_edit", {
				ref: "m-1",
				expected_revision: created.revision,
				status: "done",
			}),
		);
		expect(done.changes).toStrictEqual([{ field: "status", previous: "open", value: "done" }]);
		expect(done.milestone.progress).toMatchObject({ done: 0, open: 1, total: 1 });
		const shown = data(await call<MilestoneShow>(agent, "milestone_show", { ref: "m-1" }));
		expect(shown).toStrictEqual(cli<MilestoneShow>(["milestone", "show", "m-1"], project, m).data);
		expect(shown.issues.map((i) => i.id)).toStrictEqual(["ATL-42"]);
	});
});

describe("epics over MCP (ADR 0031)", () => {
	it("creates an epic, puts an issue in it, gives a new child its epic, lists progress and cancels it, as the CLI sees it", async () => {
		const { m, project } = await running();
		const agent = await connect(m, project);
		await servicePid(m);
		const created = data(
			await call<EpicCreate>(agent, "epic_create", { title: "Sign in", due: "2026-12-20" }),
		).epic;
		expect(created).toMatchObject({ id: "epic-1", status: "open", due: "2026-12-20", valid: true });
		expect(readdirSync(join(project, ".shipfr", "epics"))).toStrictEqual(["epic-1-sign-in.md"]);

		const issue = data(await call<IssueShow>(agent, "issue_show", { ref: "ATL-42" })).issue;
		const filed = data(
			await call<IssueEdit>(agent, "issue_edit", {
				ref: "ATL-42",
				expected_revision: issue.revision,
				epic: "epic-1",
			}),
		);
		expect(filed.changes).toStrictEqual([
			{ field: "epic_uid", previous: null, value: created.uid },
		]);
		const child = data(
			await call<IssueCreate>(agent, "issue_create", { title: "Send the code", parent: "ATL-42" }),
		).issue;
		expect(child).toMatchObject({ id: "ATL-42.1", epic_uid: created.uid });
		const loose = data(
			await call<IssueCreate>(agent, "issue_create", {
				title: "Resend the code",
				parent: "ATL-42",
				epic: null,
			}),
		).issue;
		expect(loose).not.toHaveProperty("epic_uid");

		const listed = data(await call<IssueList>(agent, "issue_list", { epic: "EPIC-1" }));
		expect(listed.issues.map((i) => i.id)).toStrictEqual(["ATL-42", "ATL-42.1"]);
		expect(listed.epic_filter).toStrictEqual({ uid: created.uid, id: "epic-1" });

		const page = data(await call<EpicPage>(agent, "epic_list"));
		expect(
			page.epics.map((x) => [x.id, x.status, x.progress.done, x.progress.total]),
		).toStrictEqual([["epic-1", "open", 0, 2]]);
		expect(page.next_cursor).toBeNull();

		const canceled = data(
			await call<EpicEdit>(agent, "epic_edit", {
				ref: "epic-1",
				expected_revision: created.revision,
				status: "canceled",
			}),
		);
		expect(canceled.changes).toStrictEqual([
			{ field: "status", previous: "open", value: "canceled" },
		]);
		const shown = data(await call<EpicShow>(agent, "epic_show", { ref: "epic-1" }));
		expect(shown).toStrictEqual(cli<EpicShow>(["epic", "show", "epic-1"], project, m).data);
		expect(shown.issues.map((i) => i.id)).toStrictEqual(["ATL-42", "ATL-42.1"]);
	});
});

describe("cycles over MCP (ADR 0031)", () => {
	it("creates cycles, puts an issue in the current one, lists phases and edits one, as the CLI sees it", async () => {
		// The service derives each phase from today's date, which can't change here while the test runs.
		const { m, project } = await running("atlas", IN_ZONE);
		const agent = await connect(m, project);
		await servicePid(m);
		const today = localDate(0);
		const created = data(
			await call<CycleCreate>(agent, "cycle_create", {
				starts: localDate(-3),
				ends: localDate(10),
				title: "Launch",
			}),
		).cycle;
		expect(created).toMatchObject({ id: "cycle-1", phase: "current", days: 14, days_left: 11 });
		const next = data(await call<CycleCreate>(agent, "cycle_create", {})).cycle;
		expect(next).toMatchObject({ id: "cycle-2", starts: localDate(11), ends: localDate(24) });
		const clash = await call<CycleCreate>(agent, "cycle_create", {
			starts: localDate(20),
			ends: localDate(30),
		});
		expect(clash.ok).toBe(false);
		expect(clash.ok ? null : clash.error.code).toBe("cycle.overlap");
		expect(readdirSync(join(project, ".shipfr", "cycles")).sort()).toStrictEqual([
			"cycle-1-launch.md",
			"cycle-2.md",
		]);

		const issue = data(await call<IssueShow>(agent, "issue_show", { ref: "ATL-42" })).issue;
		const put = data(
			await call<IssueEdit>(agent, "issue_edit", {
				ref: "ATL-42",
				expected_revision: issue.revision,
				cycle: "current",
			}),
		);
		expect(put.changes).toStrictEqual([{ field: "cycle_uid", previous: null, value: created.uid }]);
		const listed = data(await call<IssueList>(agent, "issue_list", { cycle: "current" }));
		expect(listed.issues.map((i) => i.id)).toStrictEqual(["ATL-42"]);
		expect(listed.cycle_filter).toStrictEqual({ uid: created.uid, id: "cycle-1" });

		const page = data(await call<CyclePage>(agent, "cycle_list"));
		expect(page.today).toBe(today);
		expect(page.cycles.map((c) => [c.id, c.phase, c.progress.total])).toStrictEqual([
			["cycle-1", "current", 1],
			["cycle-2", "upcoming", 0],
		]);
		const edited = data(
			await call<CycleEdit>(agent, "cycle_edit", {
				ref: "cycle-2",
				expected_revision: next.revision,
				title: "Polish",
			}),
		);
		expect(edited.changes).toStrictEqual([{ field: "title", previous: null, value: "Polish" }]);
		const shown = data(await call<CycleShow>(agent, "cycle_show", { ref: "current" }));
		expect(shown).toStrictEqual(cli<CycleShow>(["cycle", "show", "current"], project, m).data);
		expect(shown.issues.map((i) => i.id)).toStrictEqual(["ATL-42"]);
	});
});

describe("releases over MCP (ADR 0031)", () => {
	it("creates a release, plans an issue for it, refuses the ship while it is open, leaves it out and ships, as the CLI sees it", async () => {
		const { m, project } = await running();
		const agent = await connect(m, project);
		await servicePid(m);
		const created = data(
			await call<ReleaseCreate>(agent, "release_create", { version: "0.12.0", due: "2026-12-20" }),
		).release;
		expect(created).toMatchObject({ id: "release-1", version: "0.12.0", status: "planned" });
		expect(readdirSync(join(project, ".shipfr", "releases"))).toStrictEqual([
			"release-1-0-12-0.md",
		]);
		const issue = data(await call<IssueShow>(agent, "issue_show", { ref: "ATL-42" })).issue;
		const filed = data(
			await call<IssueEdit>(agent, "issue_edit", {
				ref: "ATL-42",
				expected_revision: issue.revision,
				release: "0.12.0",
			}),
		);
		expect(filed.changes).toStrictEqual([
			{ field: "release_uid", previous: null, value: created.uid },
		]);
		const listed = data(await call<IssueList>(agent, "issue_list", { release: "0.12.0" }));
		expect(listed.issues.map((i) => i.id)).toStrictEqual(["ATL-42"]);
		expect(listed.release_filter).toStrictEqual({ uid: created.uid, id: "release-1" });

		const refused = await call<ReleaseEdit>(agent, "release_edit", {
			ref: "0.12.0",
			expected_revision: created.revision,
			status: "released",
		});
		if (refused.ok) throw new Error("the ship should be refused");
		expect(refused.error).toMatchObject({
			code: "release.open_issues",
			details: { issues: [{ id: "ATL-42" }] },
		});
		const shipped = data(
			await call<ReleaseEdit>(agent, "release_edit", {
				ref: "0.12.0",
				expected_revision: created.revision,
				status: "released",
				leave_out: true,
			}),
		);
		expect(shipped.ship).toMatchObject({
			shipped: [],
			open: [{ id: "ATL-42", result: "changed", moved_to: null }],
			source_from: "none",
		});
		const page = data(await call<ReleasePage>(agent, "release_list"));
		expect(page.releases.map((r) => [r.id, r.status])).toStrictEqual([["release-1", "released"]]);
		const shown = data(await call<ReleaseShow>(agent, "release_show", { ref: "release-1" }));
		expect(shown).toStrictEqual(cli<ReleaseShow>(["release", "show", "0.12.0"], project, m).data);
	});
});

describe("bulk edits over MCP (ADR 0031, SHIP-337.9)", () => {
	it("previews, applies with the preview's revisions, fails a stale item alone, and a resend applies each once", async () => {
		const { m, project } = await running();
		const agent = await connect(m, project);
		await servicePid(m);
		const before = snapshot(project);
		const preview = data(
			await call<IssueBulkEdit>(agent, "issue_bulk_edit", {
				items: [{ ref: "ATL-42" }, { ref: "ATL-43" }],
				change: { priority: "low" },
				dry_run: true,
			}),
		);
		expect(preview.items.map((item) => [item.ref, item.result])).toStrictEqual([
			["ATL-42", "changed"],
			["ATL-43", "changed"],
		]);
		expect(snapshot(project)).toStrictEqual(before);

		// ATL-43 changes after the preview: it fails alone with its current revision.
		expect(shipfr(["issue", "edit", "ATL-43", "--assignee", "dana"], project, m).code).toBe(0);
		const args = {
			items: preview.items.map((item) => ({ ref: item.ref, expected_revision: item.revision })),
			change: { priority: "low" },
			idempotency_key: "bulk-mcp-1",
		};
		const applied = data(await call<IssueBulkEdit>(agent, "issue_bulk_edit", args));
		expect(
			applied.items.map((item) => [item.ref, item.result, item.error?.code ?? null]),
		).toStrictEqual([
			["ATL-42", "changed", null],
			["ATL-43", "failed", "conflict.stale_revision"],
		]);
		expect(applied.projects).toMatchObject([{ project: { key: "ATL" }, changed: 1, failed: 1 }]);
		expect(cli<IssueShow>(["issue", "show", "ATL-42"], project, m).data.issue.priority).toBe("low");

		// The same call again: ATL-42's edit replays, nothing is written twice.
		const after = snapshot(project);
		const again = data(await call<IssueBulkEdit>(agent, "issue_bulk_edit", args));
		// ATL-42's edit replays from its receipt and says so.
		expect({ ...again.items[0], warnings: [] }).toStrictEqual(applied.items[0]);
		expect(again.items[0]?.warnings.map((warning) => warning.code)).toStrictEqual([
			"idempotency.replayed",
		]);
		expect(snapshot(project)).toStrictEqual(after);

		const tooMany = await call(agent, "issue_bulk_edit", {
			items: Array.from({ length: 501 }, (_, n) => ({
				ref: `ATL-${n + 1}`,
				expected_revision: "sha256:0",
			})),
			change: { priority: "low" },
		});
		expect(tooMany.ok ? null : tooMany.error.code).toBe("limit.exceeded");
	});

	it("lists by the new query fields, as the CLI does", async () => {
		const { m, project } = await running();
		const agent = await connect(m, project);
		await servicePid(m);
		const query = { priority: ["urgent", "high"], sort: "priority", direction: "asc" };
		const listed = data(await call<IssueList>(agent, "issue_list", query));
		const expected = cli<IssueList>(
			["issue", "list", "--priority", "urgent,high", "--sort", "priority", "--direction", "asc"],
			project,
			m,
		).data;
		expect(listed.issues.map((issue) => issue.id)).toStrictEqual(["ATL-42", "ATL-31"]);
		expect(listed.issues.map((issue) => issue.id)).toStrictEqual(
			expected.issues.map((issue) => issue.id),
		);
		expect(listed.sort).toStrictEqual({ key: "priority", direction: "asc" });
	});
});
