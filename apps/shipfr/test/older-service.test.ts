import { spawn, spawnSync } from "node:child_process";
import {
	appendFileSync,
	chmodSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import {
	API_VERSION,
	type Envelope,
	type ServiceStart,
	type ServiceStatus,
	type WebOpen,
} from "@shipfr/contracts";
import type { ServiceHandover, ServiceRecord } from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { bindTestPort } from "../../../test/ports.ts";
import { noted, stillRuns } from "../../../test/processes.ts";
import { skipped } from "../../../test/skips.ts";
import { handoverEnv } from "../src/service-control.ts";
import { machine, snapshot, VERSION } from "./harness.ts";
import {
	alive,
	bin,
	serviceFiles,
	shipfr,
	startLogged,
	startService,
	track,
	until,
} from "./service-harness.ts";

// SHIP-421 (ADR 0004, ADR 0035): this shipfr beside a service of another release. The service is this build's, run by
// its own binary, and its record is rewritten to say another version, which is all a client judges it by.

type M = ReturnType<typeof machine>;
const OLD = "0.0.1-old";

const clients: Client[] = [];
afterEach(async () => {
	for (const client of clients.splice(0)) await client.close().catch(() => undefined);
});

const recordOf = (m: M): ServiceRecord =>
	JSON.parse(readFileSync(serviceFiles(m).record, "utf8")) as ServiceRecord;

/** Makes the running service say it is another release: `change` is laid over its record, undefined removing a key. */
function pretend(m: M, change: Partial<Record<keyof ServiceRecord, unknown>>): ServiceRecord {
	const { record } = serviceFiles(m);
	writeFileSync(record, JSON.stringify({ ...recordOf(m), ...change }));
	return recordOf(m);
}

/** A machine with a registered project and an older service that ShipFR started in the background. */
async function older(
	change: Partial<Record<keyof ServiceRecord, unknown>> = {},
	env: Record<string, string> = {},
) {
	const m = machine();
	const project = m.project("atlas");
	expect(shipfr(["project", "add"], project, m).code).toBe(0);
	const service = await startService(m, env);
	const process = noted(service.pid);
	return { m, project, service, process, old: pretend(m, { version: OLD, ...change }) };
}

/** The running service, tracked so it is stopped after the test. */
function running(m: M): ServiceRecord {
	const record = recordOf(m);
	track(record.pid, m);
	return record;
}

async function connect(
	m: M,
	cwd: string,
	{ args = [], env = {} }: { args?: string[]; env?: Record<string, string> } = {},
): Promise<Client> {
	const client = new Client({ name: "shipfr-test", version: "0" });
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start", "--actor", "agent-1", ...args],
			cwd,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
				...env,
			}),
			stderr: "ignore",
		}),
	);
	clients.push(client);
	return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
	const { structuredContent } = await client.callTool({ name, arguments: args });
	return structuredContent as unknown as Envelope<unknown>;
}

const warningsOf = (envelope: Envelope<unknown>): string[] =>
	envelope.ok ? envelope.meta.warnings.map(({ code, message }) => `${code}: ${message}`) : [];
const json = <T>(run: { stdout: string }): Envelope<T> => JSON.parse(run.stdout) as Envelope<T>;
const start = (m: M) => json<ServiceStart>(shipfr(["service", "start", "--json"], m.home, m));

describe("an agent that finds an older service", () => {
	it("replaces it when no claim is live, keeping its port and settings, not the agent's, and logs who asked", async () => {
		const homes = machine().folder("projects");
		const { m, project, process, old } = await older(
			{},
			{ SHIPFR_SERVICE_IDLE_MS: "1234567", SHIPFR_PROJECTS_HOME: homes },
		);
		const sandbox = m.folder("sandbox");
		const agent = await connect(m, project, {
			env: {
				HOME: sandbox,
				SHIPFR_SERVICE_IDLE_MS: "5000",
				SHIPFR_SERVICE_PORT: "1",
				SHIPFR_PROJECTS_HOME: sandbox,
			},
		});
		const shown = await call(agent, "project_show");
		expect([shown.ok, warningsOf(shown)]).toStrictEqual([true, []]);
		const now = running(m);
		expect(now.version).toBe(VERSION);
		expect(now.token).not.toBe(old.token);
		expect(stillRuns(process)).toBe(false);
		expect(now.port).toBe(old.port);
		expect(now.started).toStrictEqual({
			background: true,
			idle_ms: 1_234_567,
			projects_home: homes,
			home: m.home,
		});
		await startLogged(m, now);
		// Which command replaced it, and not who ran it: the log's lines go into the diagnostics bundle (SHIP-621).
		const log = readFileSync(serviceFiles(m).log, "utf8");
		expect(log).toContain(
			`replaced shipfr ${OLD} (pid ${old.pid}), asked for by shipfr mcp start\n`,
		);
		expect(log).not.toContain("agent-1");
		// A line an older release wrote for the same: it named the session's actor.
		appendFileSync(
			serviceFiles(m).log,
			"2026-11-29T11:00:00.000Z service: replaced shipfr 0.0.1 (pid 4242), asked for by shipfr mcp start (dana-whitfield)\n",
		);
		const bundle = shipfr(["diagnostics", "--output", "-"], project, m).stdout;
		expect(bundle).toContain('replaced shipfr 0.0.1 (pid 4242), asked for by shipfr mcp start"');
		expect(bundle).not.toMatch(/agent-1|dana-whitfield/);
		expect(readdirSync(serviceFiles(m).folder).sort()).toStrictEqual([
			"service.json",
			"service.lock",
			"service.log",
		]);
	});

	it("leaves it while a claim is live, works through it, and says so on its first answer only", async () => {
		const { m, project, old } = await older({ api_version: "1.0" });
		expect(shipfr(["issue", "claim", "ATL-42", "--actor", "agent-2"], project, m).code).toBe(0);
		const agent = await connect(m, project);
		const first = warningsOf(await call(agent, "issue_show", { ref: "ATL-42" }));
		expect(first).toHaveLength(1);
		expect(first[0]).toContain(
			`service.version_mismatch: The running ShipFR service is older: it is version ${OLD} and this shipfr is ${VERSION}. ShipFR doesn't restart it while an agent holds a claim (agent-2).`,
		);
		expect(warningsOf(await call(agent, "issue_show", { ref: "ATL-42" }))).toStrictEqual([]);

		// What it lacks is refused as such, unsent.
		const before = snapshot(project);
		const refused = await call(agent, "milestone_rank", { ref: "ATL-m1", to: "top" });
		expect(refused).toMatchObject({
			ok: false,
			error: {
				code: "service.version_mismatch",
				message: `This needs ShipFR's API 1.1, and the running service (version ${OLD}) serves 1.0, so the call was not sent. Nothing was written.`,
				details: { reason: "older_service", needs: "1.1", supported: "1.0" },
			},
		});
		expect(!refused.ok && refused.error.hint).toContain("agent-2");
		expect(snapshot(project)).toStrictEqual(before);
		expect(recordOf(m).pid).toBe(old.pid);
	});

	it("never replaces one a terminal or a supervisor runs, whatever the claims", async () => {
		const m = machine();
		const project = m.project("atlas");
		expect(shipfr(["project", "add"], project, m).code).toBe(0);
		const child = await bindTestPort(async (port) => {
			const run = spawn(
				process.execPath,
				[bin, "service", "start", "--foreground", "--port", String(port)],
				{
					cwd: m.home,
					env: childEnv({ PATH: process.env.PATH, HOME: m.home, SHIPFR_HOME: m.data }),
					stdio: "ignore",
				},
			);
			await until(() => serviceFiles(m).read() !== null || run.exitCode !== null);
			return run.exitCode === null ? run : undefined;
		});
		try {
			expect(recordOf(m).started?.background).toBe(false);
			// The second has a record that doesn't say how it was started, which counts the same.
			for (const change of [{ version: OLD }, { version: OLD, started: undefined }]) {
				const old = pretend(m, change);
				const agent = await connect(m, project);
				expect(warningsOf(await call(agent, "project_show"))[0]).toContain(
					"ShipFR didn't start it in the background, so it doesn't restart it. Restart it where it runs: its terminal, or the program that started it.",
				);
				const again = start(m);
				expect(again.ok && again.data.outcome).toBe("already_running");
				expect(warningsOf(again)[0]).toContain("Restart it where it runs");
				expect(recordOf(m).pid).toBe(old.pid);
				expect(alive(old.pid)).toBe(true);
			}
		} finally {
			child.kill("SIGTERM");
			await until(() => child.exitCode !== null || child.signalCode !== null);
		}
	});

	it.skipIf(process.platform === "win32")(
		skipped(
			"counts one a systemd unit starts in the background as that unit's",
			process.platform === "win32" ? "systemd and sh are Linux's" : undefined,
		),
		() => {
			for (const [set, background] of [
				["SYSTEMD_EXEC_PID=$$", false],
				// Inherited from the unit a desktop session runs in: a person's own terminal.
				["SYSTEMD_EXEC_PID=1", true],
			] as const) {
				const m = machine();
				const command = `${set} exec "$0" "$@" service start --json`;
				const run = spawnSync("sh", ["-c", command, process.execPath, bin], {
					cwd: m.home,
					env: childEnv({ PATH: process.env.PATH, HOME: m.home, SHIPFR_HOME: m.data }),
					encoding: "utf8",
				});
				expect(json<ServiceStart>(run).ok).toBe(true);
				expect(running(m).started?.background).toBe(background);
			}
		},
	);

	it("leaves a release from before the record said its API, whose own sessions would be cut off", async () => {
		const { m, project, old } = await older({ api_version: undefined });
		const agent = await connect(m, project);
		expect(warningsOf(await call(agent, "project_show"))[0]).toContain(
			"ShipFR doesn't restart it by itself, because agent sessions of that version would be cut off. Run `shipfr service stop`, then `shipfr service start`, to change it.",
		);
		expect(recordOf(m).pid).toBe(old.pid);
	});

	it("read-only, never restarts it, and works", async () => {
		const { m, project, old } = await older();
		const agent = await connect(m, project, { args: ["--read-only"] });
		expect(warningsOf(await call(agent, "project_show"))[0]).toContain(
			"This read-only connection can't restart it. Ask the person you work with to restart it",
		);
		const cli = shipfr(["service", "start", "--json"], project, m, { SHIPFR_READ_ONLY: "1" });
		expect(json<ServiceStart>(cli)).toMatchObject({
			ok: true,
			data: { outcome: "already_running" },
		});
		expect(recordOf(m).pid).toBe(old.pid);
	});

	it("replaces it once for several agents that call at the same moment, and loses none of their calls", async () => {
		const { m, project, process, old } = await older();
		const agents = await Promise.all([1, 2, 3].map(() => connect(m, project)));
		const answers = await Promise.all(
			agents.flatMap((agent) =>
				Array.from({ length: 10 }, () => call(agent, "issue_show", { ref: "ATL-42" })),
			),
		);
		const now = running(m);
		expect(answers.filter(({ ok }) => !ok)).toStrictEqual([]);
		expect([now.version, now.port]).toStrictEqual([VERSION, old.port]);
		expect(stillRuns(process)).toBe(false);
	});
});

describe("a newer service", () => {
	it("is used as it is by MCP and the CLI, with no warning, and never replaced", async () => {
		const { m, project, old } = await older({ version: "99.0.0", api_version: "1.99" });
		const agent = await connect(m, project);
		const shown = await call(agent, "project_show");
		expect([shown.ok, warningsOf(shown)]).toStrictEqual([true, []]);
		const list = shipfr(["issue", "list"], project, m);
		expect([list.code, list.stderr]).toStrictEqual([0, ""]);
		const again = start(m);
		expect([again.ok && again.data.outcome, warningsOf(again)]).toStrictEqual([
			"already_running",
			[],
		]);
		expect(recordOf(m).pid).toBe(old.pid);
	});
});

describe("shipfr's commands and an older service", () => {
	it("service status names both versions, in text and --json (SHIP-417)", async () => {
		const { m, project } = await older();
		const status = json<ServiceStatus>(shipfr(["service", "status", "--json"], project, m));
		expect(status).toMatchObject({
			data: { shipfr: { version: VERSION, api_version: API_VERSION } },
		});
		// Only the record is rewritten here; the service itself still answers this build's version.
		expect(status.ok && status.data.version).toBe(VERSION);
	});

	it("service start replaces it and names both versions", async () => {
		const { m, old } = await older();
		const text = shipfr(["service", "start"], m.home, m);
		const now = running(m);
		expect(text).toStrictEqual({
			code: 0,
			stdout: `Restarted the ShipFR service at ${old.address} (pid ${now.pid}): version ${VERSION} replaced ${OLD}.\n`,
			stderr: "",
		});
		await startLogged(m, now);
		expect(readFileSync(serviceFiles(m).log, "utf8")).toContain(
			`replaced shipfr ${OLD} (pid ${old.pid}), asked for by shipfr service start`,
		);
	});

	it("service start says why it left one, and what changes it, when claims can't be read", async () => {
		const { m, old } = await older();
		for (const name of readdirSync(m.data).filter((file) => file.startsWith("runtime.sqlite"))) {
			chmodSync(join(m.data, name), 0o600);
			writeFileSync(join(m.data, name), "not a database");
		}
		writeFileSync(join(m.data, "runtime.sqlite"), "not a database", { mode: 0o600 });
		const left = start(m);
		expect(left.ok && left.data.outcome).toBe("already_running");
		expect(warningsOf(left)[0]).toContain(
			"ShipFR doesn't restart it, because it can't tell whether an agent holds a claim. Run `shipfr service stop`, then `shipfr service start`, to change it.",
		);
		expect(recordOf(m).pid).toBe(old.pid);
	});

	it("open replaces it, and opens an older one's own board with a warning while a claim is live", async () => {
		const { m, project, old } = await older();
		expect(shipfr(["issue", "claim", "ATL-42", "--actor", "agent-1"], project, m).code).toBe(0);
		const open = () => json<WebOpen>(shipfr(["open", "--no-browser", "--json"], project, m));
		const kept = open();
		expect(kept).toMatchObject({ ok: true, data: { address: old.address, started: false } });
		expect(warningsOf(kept)[0]).toContain("while an agent holds a claim (agent-1)");
		expect(shipfr(["issue", "release", "ATL-42", "--actor", "agent-1"], project, m).code).toBe(0);
		expect(open()).toMatchObject({ ok: true, data: { address: old.address, started: true } });
		expect(running(m).version).toBe(VERSION);
	});

	it("any other command goes through it with a warning, runs here what it lacks, and never replaces it", async () => {
		const { m, project, old } = await older({ api_version: "1.0" });
		const listed = json(shipfr(["issue", "list", "--json"], project, m));
		expect(warningsOf(listed)).toStrictEqual([
			`service.version_mismatch: The running ShipFR service is older: it is version ${OLD} and this shipfr is ${VERSION}. Run \`shipfr service stop\`, then \`shipfr service start\`, to change it.`,
		]);
		const created = json<{ milestone: { id: string } }>(
			shipfr(["milestone", "create", "--title", "One", "--json"], project, m),
		);
		if (!created.ok) throw new Error(created.error.message);
		const ref = created.data.milestone.id;
		const ranked = json(shipfr(["milestone", "rank", ref, "--top", "--json"], project, m));
		expect(ranked.ok).toBe(true);
		expect(warningsOf(ranked)[0]).toContain("this command needs a newer one");
		expect(recordOf(m).pid).toBe(old.pid);
	});
});

describe("a replacement under way", () => {
	const handover = (port: number, m: M): ServiceHandover => ({
		schema_version: 1,
		session: "gone",
		pid: 1,
		version: OLD,
		port,
		started: { background: true, idle_ms: 7_654_321, projects_home: null, home: m.home },
		asked_by: "shipfr open",
		at: new Date().toISOString(),
	});
	const note = (m: M, content: object): void => {
		mkdirSync(serviceFiles(m).folder, { recursive: true, mode: 0o700 });
		writeFileSync(join(serviceFiles(m).folder, "replacing.json"), JSON.stringify(content), {
			mode: 0o600,
		});
	};

	it("is finished by whichever process starts the service next, on another port when the old one is taken", async () => {
		const m = machine();
		const server = createServer();
		const taken = await bindTestPort(
			(port) =>
				new Promise<number | undefined>((resolve) => {
					server.once("error", () => resolve(undefined));
					server.listen(port, "127.0.0.1", () => resolve(port));
				}),
		);
		try {
			// A note of another release may name who asked: the log names the command alone.
			note(m, { ...handover(taken, m), asked_by: "shipfr mcp start (dana-whitfield)" });
			const started = start(m);
			expect(started.ok && started.data.outcome).toBe("started");
			const now = running(m);
			expect(now.port).not.toBe(taken);
			expect(now.started?.idle_ms).toBe(7_654_321);
			// The service answers before it logs who asked and removes the note; its start lines come after both.
			await startLogged(m, now);
			expect(readFileSync(serviceFiles(m).log, "utf8")).toContain(
				"asked for by shipfr mcp start\n",
			);
			expect(readdirSync(serviceFiles(m).folder)).not.toContain("replacing.json");
		} finally {
			await new Promise((resolve) => server.close(resolve));
		}
	});

	it("is ignored when its note is damaged", () => {
		const m = machine();
		note(m, { schema_version: 1, session: "gone", port: "4300" });
		const started = start(m);
		expect(started.ok && started.data.outcome).toBe("started");
		expect(running(m).started?.idle_ms).toBe(1_800_000);
	});
});

describe("the environment of a service that takes over", () => {
	it("has nothing of the agent's own ShipFR variables or home", () => {
		const agent = {
			PATH: "/bin",
			HOME: "/sandbox",
			SHIPFR_ACTOR: "agent-1",
			SHIPFR_HOME: "relative",
			SHIPFR_SERVICE_PORT: "9",
			SHIPFR_READ_ONLY: "1",
		};
		const started = { background: true, idle_ms: 5, projects_home: null, home: "/home/dana" };
		expect(handoverEnv(agent, { started }, "/data", "linux")).toStrictEqual({
			PATH: "/bin",
			HOME: "/home/dana",
			SHIPFR_HOME: expect.stringMatching(/data$/),
			SHIPFR_SERVICE_IDLE_MS: "5",
		});
		expect(
			handoverEnv({ USERPROFILE: "C:\\sandbox" }, { started }, "/data", "win32"),
		).toMatchObject({ USERPROFILE: "/home/dana" });
	});
});
