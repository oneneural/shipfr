import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Envelope, ServiceStop } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { alive, noted, stillRuns } from "../../../test/processes.ts";
import { machine } from "./harness.ts";
import {
	bin,
	type Ran,
	ranAs,
	serviceFiles,
	shipfr,
	startService,
	track,
	until,
} from "./service-harness.ts";

// SHIP-757: once `shipfr service stop` has said that the service stopped, no start that was under way brings one back,
// wherever in its boot the stop finds it. The start is held at that moment by a preload (hold-at-preload.ts) that says
// when it is there and waits for a word to go on.

type M = ReturnType<typeof machine>;

const PRELOAD = new URL("./hold-at-preload.ts", import.meta.url).href;
/** Long enough for a process to start on a loaded machine; every wait is for a sign. */
const ARRIVES_MS = 30_000;

/** The moments of a background service's boot: before ShipFR's code, before its first look, right before its lock. */
const MOMENTS = ["start", "read:service.lock:1", "create:service.lock:1"] as const;

const clients: Client[] = [];
const goes: (() => void)[] = [];
afterEach(async () => {
	for (const go of goes.splice(0)) go();
	for (const client of clients.splice(0)) await client.close().catch(() => undefined);
});

const json = <T>(run: { stdout: string }): Envelope<T> => JSON.parse(run.stdout) as Envelope<T>;
const log = (m: M): string => readFileSync(serviceFiles(m).log, "utf8");

/** What holds the first `shipfr` process with `word` in its command line at `moment`, and lets it go on. */
function holding(m: M, word: string, moment: string, name = word) {
	const base = join(m.root, `hold-${name.replaceAll("-", "")}`);
	const go = (): void => writeFileSync(`${base}.go`, "");
	goes.push(go);
	return {
		env: {
			NODE_OPTIONS: `--import ${PRELOAD}`,
			TEST_HOLD: base,
			TEST_HOLD_AT: `${word}@${moment}`,
		},
		/** The held process, once it is there. */
		async held() {
			await until(
				() => existsSync(`${base}.at`) && readFileSync(`${base}.at`, "utf8") !== "",
				ARRIVES_MS,
			);
			const pid = Number(readFileSync(`${base}.at`, "utf8"));
			track(pid, m);
			return noted(pid);
		},
		go,
	};
}

/** Runs the built `shipfr` beside the test; `done` is how it ended. */
function launch(args: readonly string[], m: M, env: Record<string, string> = {}): Promise<Ran> {
	const child = spawn(process.execPath, [bin, ...args], {
		cwd: m.home,
		env: childEnv({
			PATH: process.env.PATH,
			HOME: m.home,
			SHIPFR_HOME: m.data,
			NO_COLOR: "1",
			...env,
		}),
		stdio: ["ignore", "pipe", "pipe"],
	});
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (chunk) => {
		stdout += chunk;
	});
	child.stderr.on("data", (chunk) => {
		stderr += chunk;
	});
	return new Promise((done) => {
		child.once("close", (code) => done({ code, stdout, stderr }));
	});
}

/** A `service start` whose service is held at `moment` of its boot. */
async function lateStart(m: M, moment: string, args: readonly string[] = []) {
	const hold = holding(m, "--foreground", moment);
	const answer = launch(["service", "start", ...args, "--json"], m, hold.env);
	return { answer, late: await hold.held(), go: hold.go };
}

function stop(m: M): ServiceStop {
	const run = shipfr(["service", "stop", "--json"], m.home, m);
	expect(run.code, ranAs(run)).toBe(0);
	const envelope = json<ServiceStop>(run);
	if (!envelope.ok) throw new Error(ranAs(run));
	return envelope.data;
}

/** Waits until the late start has gone, or runs the service after all: which of the two. */
async function outcomeOf(m: M, late: ReturnType<typeof noted>): Promise<"gone" | "runs"> {
	const runs = (): boolean => serviceFiles(m).read()?.pid === late.pid;
	await until(() => runs() || !alive(late.pid) || !stillRuns(late), ARRIVES_MS);
	return runs() ? "runs" : "gone";
}

const STOPPED = "`shipfr service stop` was run while the service was starting";

describe.each(MOMENTS)("a start in the background that is at %s", (moment) => {
	it("gives up when the service another start made is stopped, and its log says why", async () => {
		const m = machine();
		const { late, go } = await lateStart(m, moment);
		const other = await startService(m);
		expect(other.pid).not.toBe(late.pid);
		expect(stop(m)).toMatchObject({ outcome: "stopped", pid: other.pid });
		go();
		expect(await outcomeOf(m, late)).toBe("gone");
		expect(log(m)).toContain(STOPPED);
		expect(existsSync(serviceFiles(m).lock)).toBe(false);
	});

	it("gives up when a stop finds none running yet, and its starter says why", async () => {
		const m = machine();
		const { answer, late, go } = await lateStart(m, moment);
		expect(stop(m)).toMatchObject({ outcome: "not_running" });
		go();
		expect(await outcomeOf(m, late)).toBe("gone");
		const run = await answer;
		expect(run.code, ranAs(run)).not.toBe(0);
		expect(json(run)).toMatchObject({
			ok: false,
			error: {
				code: "service.start_failed",
				message: expect.stringContaining(STOPPED),
				details: { reason: "stopped" },
			},
		});
	});

	it("gives up when its folder is removed, and doesn't make it again", async () => {
		const m = machine();
		const { answer, late, go } = await lateStart(m, moment);
		// Windows removes no folder a process works in, and the data folder is the service's.
		const removed = process.platform === "win32" ? serviceFiles(m).folder : m.data;
		rmSync(removed, { recursive: true });
		go();
		expect(await outcomeOf(m, late)).toBe("gone");
		const run = await answer;
		expect(json(run)).toMatchObject({
			ok: false,
			error: {
				code: "service.start_failed",
				message: expect.stringContaining("was removed while the service was starting"),
				details: { reason: "folder_removed" },
			},
		});
		expect(existsSync(removed)).toBe(false);
	});
});

describe("a stop that meets a start at its lock", () => {
	it("answers that none runs when the start gives the lock back while the stop waits for it", async () => {
		const m = machine();
		// It has the lock and is about to look for a stop once more.
		const { answer, late, go } = await lateStart(m, "read:stop.json:2");
		expect(existsSync(serviceFiles(m).lock)).toBe(true);
		// The stop has marked, has seen the lock, and is about to look again.
		const waiting = holding(m, "stop", "read:service.lock:2");
		const stopping = launch(["service", "stop", "--json"], m, waiting.env);
		await waiting.held();
		go();
		expect(await outcomeOf(m, late)).toBe("gone");
		waiting.go();
		const run = await stopping;
		expect(run.code, ranAs(run)).toBe(0);
		expect(json(run)).toMatchObject({ ok: true, data: { outcome: "not_running" } });
		expect(json(await answer)).toMatchObject({ error: { details: { reason: "stopped" } } });
		expect(existsSync(serviceFiles(m).lock)).toBe(false);
	});

	it("waits for a start that had looked before the stop was asked for, and stops its service", async () => {
		const m = machine();
		const { late, go } = await lateStart(m, "rename:service.json:1");
		const waiting = holding(m, "stop", "read:service.lock:2");
		const stopping = launch(["service", "stop", "--json"], m, waiting.env);
		await waiting.held();
		waiting.go();
		go();
		const run = await stopping;
		expect(run.code, ranAs(run)).toBe(0);
		expect(json(run)).toMatchObject({ ok: true, data: { outcome: "stopped", pid: late.pid } });
		expect(stillRuns(late)).toBe(false);
	});

	it("stops the service when it can't leave its mark, and says that a start under way may bring it back", async () => {
		const m = machine();
		mkdirSync(join(serviceFiles(m).folder, "stop.json"), { recursive: true });
		const service = await startService(m);
		const run = shipfr(["service", "stop", "--json"], m.home, m);
		expect(run.code, ranAs(run)).toBe(0);
		expect(json(run)).toMatchObject({
			ok: true,
			data: { outcome: "stopped", pid: service.pid },
			meta: { warnings: [{ code: "service.stop_not_marked" }] },
		});
		expect(alive(service.pid)).toBe(false);
		const again = shipfr(["service", "stop"], m.home, m);
		expect(again.code, ranAs(again)).toBe(0);
		expect(again.stderr).toContain("may bring the service back");
	});
});

describe("a replacement at an upgrade", () => {
	it("is called off by a person's stop, and brings neither service back", async () => {
		const m = machine();
		const old = await startService(m);
		const { record } = serviceFiles(m);
		writeFileSync(record, JSON.stringify({ ...serviceFiles(m).read(), version: "0.0.1-old" }));
		const { answer, late, go } = await lateStart(m, "create:service.lock:1");
		expect(alive(old.pid)).toBe(false);
		expect(stop(m)).toMatchObject({ outcome: "not_running" });
		go();
		expect(await outcomeOf(m, late)).toBe("gone");
		expect(json(await answer)).toMatchObject({ error: { details: { reason: "stopped" } } });
		expect(serviceFiles(m).read()).toBeNull();
	});
});

describe("what still starts after a stop", () => {
	it("one asked for after it, while the late one is still held", async () => {
		const m = machine();
		const { late, go } = await lateStart(m, "create:service.lock:1");
		stop(m);
		const after = await startService(m);
		go();
		expect(await outcomeOf(m, late)).toBe("gone");
		expect(serviceFiles(m).read()?.pid).toBe(after.pid);
		expect(alive(after.pid)).toBe(true);
	});

	it("one in the foreground that was under way", async () => {
		const m = machine();
		mkdirSync(serviceFiles(m).folder, { recursive: true });
		const hold = holding(m, "--foreground", "create:service.lock:1");
		const ended = launch(["service", "start", "--foreground"], m, hold.env);
		const late = await hold.held();
		stop(m);
		hold.go();
		expect(await outcomeOf(m, late)).toBe("runs");
		// Run beside the test, which has to be told that its own child has ended before the stop can see it gone.
		const run = await launch(["service", "stop", "--json"], m);
		expect(json(run)).toMatchObject({ ok: true, data: { outcome: "stopped", pid: late.pid } });
		expect((await ended).code).toBe(0);
	});

	it("an agent's next call, whether the session's own start was called off or is still held", async () => {
		for (const stillHeld of [false, true]) {
			const m = machine();
			const project = m.project("atlas");
			expect(shipfr(["project", "add"], project, m).code).toBe(0);
			const hold = holding(m, "--foreground", "create:service.lock:1");
			const client = new Client({ name: "shipfr-test", version: "0" });
			clients.push(client);
			// The session starts the service at once, before any call.
			await client.connect(
				new StdioClientTransport({
					command: process.execPath,
					args: [bin, "mcp", "start", "--actor", "agent-1"],
					cwd: project,
					env: childEnv({
						PATH: process.env.PATH ?? "",
						HOME: m.home,
						SHIPFR_HOME: m.data,
						NO_COLOR: "1",
						...hold.env,
					}),
					stderr: "ignore",
				}),
			);
			const call = async () =>
				(await client.callTool({ name: "project_show", arguments: {} }))
					.structuredContent as unknown as Envelope<unknown>;
			const late = await hold.held();
			stop(m);
			if (!stillHeld) {
				hold.go();
				expect(await outcomeOf(m, late)).toBe("gone");
			}
			expect(await call()).toMatchObject({ ok: true });
			const service = serviceFiles(m).read();
			expect(service?.pid).not.toBe(late.pid);
			track(service?.pid ?? 0, m);
			hold.go();
			expect(await outcomeOf(m, late)).toBe("gone");
		}
	});
});
