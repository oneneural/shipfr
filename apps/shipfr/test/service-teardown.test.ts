import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import {
	alive,
	end,
	type Listed,
	NO_PROCESS,
	noted,
	processesNow,
	stillRuns,
} from "../../../test/processes.ts";
import { stopServices } from "../../../test/services.ts";
import { skipped } from "../../../test/skips.ts";
import { removeFolder } from "../../../test/temp.ts";
import { clear, machine } from "./harness.ts";
import { bin, killService, serviceFiles, startService } from "./service-harness.ts";

// The teardown every test machine gets (test/services.ts): it stops a service that no lock names yet, such as the
// second of two starts at once (two MCP servers connecting together) still booting when the test ends. Stopped by the
// lock's name alone, the first would leave the lock free for it, and it would run on after the run.

/** Runs `service start --foreground` for the machine, detached, as a background start does. */
function bootService(m: ReturnType<typeof machine>) {
	const child = spawn(process.execPath, [bin, "service", "start", "--foreground"], {
		cwd: m.home,
		env: childEnv({ PATH: process.env.PATH, HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1" }),
		detached: true,
		stdio: "ignore",
	});
	const exited = new Promise<void>((resolve) => {
		child.once("exit", () => resolve());
	});
	if (child.pid === undefined) throw new Error("the service start didn't spawn");
	return { pid: child.pid, exited };
}

const children: ChildProcess[] = [];
afterEach(() => {
	for (const child of children.splice(0)) child.kill("SIGKILL");
});

/**
 * Runs `script` in a node process, in `cwd`, until it ends or the test does. It is up when this resolves: `spawn` comes
 * before it has loaded, and on Windows before it holds its folder.
 */
async function run(script: string, cwd?: string): Promise<ChildProcess & { pid: number }> {
	const child = spawn(process.execPath, ["-e", `console.log("up"); ${script}`], {
		cwd,
		env: childEnv({}),
		stdio: ["ignore", "pipe", "ignore"],
	});
	children.push(child);
	await once(child.stdout, "data");
	return child as ChildProcess & { pid: number };
}
const FOREVER = "setInterval(() => {}, 1000)";

describe("a process a test noted by its id (SHIP-739, SHIP-748)", () => {
	it("is ended while it runs, and a process that has its id later is left alone", async () => {
		const first = noted((await run(FOREVER)).pid);
		// Windows takes a process's start from a clock that moves every 16 ms.
		await sleep(50);
		const other = await run(FOREVER);
		// What the system does once the first has ended: its id is the other's.
		const reused = { ...first, pid: other.pid };
		expect([stillRuns(first), stillRuns(reused)]).toStrictEqual([true, false]);
		await end(reused);
		await end(reused, { ask: true });
		expect([alive(first.pid), alive(other.pid)]).toStrictEqual([true, true]);
		await end(first);
		await end(noted(other.pid));
		expect([alive(first.pid), alive(other.pid)]).toStrictEqual([false, false]);
	});

	it("is told on Windows by a start no later than the note, faked here", () => {
		const at = Date.parse("2026-12-28T08:00:00Z");
		const note = { pid: process.pid, at, start: null };
		const listed = (started: number | null) => ({
			platform: "win32" as const,
			list: (): Listed[] => [{ pid: process.pid, parent: 1, started, command: "node" }],
		});
		const since1601 = at + 11_644_473_600_000;
		expect(stillRuns(note, listed(since1601 - 1))).toBe(true);
		expect(stillRuns(note, listed(since1601 + 1))).toBe(false);
		// Not known, or in no listing: nothing is ended on a guess.
		expect(stillRuns(note, listed(null))).toBe(false);
		expect(stillRuns(note, { platform: "win32", list: () => [] })).toBe(false);
	});

	it("is left alone when Windows' process list can't be read, faked here", async () => {
		const child = await run(FOREVER);
		const list = (): Listed[] => {
			throw new Error("PowerShell didn't answer");
		};
		await end(noted(child.pid), { platform: "win32", list });
		expect(alive(child.pid)).toBe(true);
	});

	it("is never NO_PROCESS, which no system gives out", async () => {
		expect(alive(NO_PROCESS)).toBe(false);
		await end(noted(NO_PROCESS));
	});
});

describe("stopping a test machine's services", () => {
	it("leaves another machine's service alone when a lock left here names its pid", async () => {
		const [m, other] = [machine(), machine()];
		const { pid } = await startService(other);
		const { folder, lock } = serviceFiles(m);
		mkdirSync(folder, { recursive: true });
		const started_at = "2026-12-20T10:00:00.000Z";
		writeFileSync(lock, JSON.stringify({ session: "s", pid, host: hostname(), started_at }));
		await stopServices(m.data);
		expect(alive(pid)).toBe(true);
		await stopServices(other.data);
		expect(alive(pid)).toBe(false);
	});

	it("leaves a killed service's files with an id no process has", async () => {
		const m = machine();
		const service = await startService(m);
		const { lock, record } = serviceFiles(m);
		const files = [lock, record].map((path) => readFileSync(path, "utf8"));
		await killService(m, service);
		expect(alive(service.pid)).toBe(false);
		expect([lock, record].map((path) => readFileSync(path, "utf8"))).toStrictEqual(
			files.map((text) => text.replace(`"pid":${service.pid}`, `"pid":${NO_PROCESS}`)),
		);
	});

	it("stops a service start that no lock names yet", async () => {
		const m = machine();
		const booting = bootService(m);
		// Spawned just now, it hasn't taken the lock: nothing in the data folder names it.
		await stopServices(m.data);
		expect(alive(booting.pid)).toBe(false);
		await booting.exited;
	});

	it("stops the service the lock names and a second start beside it", async () => {
		const m = machine();
		const running = await startService(m);
		const booting = bootService(m);
		await stopServices(m.data);
		expect(alive(running.pid)).toBe(false);
		expect(alive(booting.pid)).toBe(false);
		await booting.exited;
	});

	// Review r1 of SHIP-364.12: on Windows each read of the process list is a PowerShell process, so a file's afterAll
	// over 30 machines must read it once, not once a machine.
	it("stops the services of several machines with one read of the process list", async () => {
		const machines = [machine(), machine()];
		const booting = machines.map((m) => bootService(m));
		let reads = 0;
		const list = (): Listed[] => {
			reads += 1;
			return processesNow();
		};
		await clear(
			machines.map((m) => m.root),
			{ list },
		);
		expect(reads).toBe(1);
		for (const { pid } of booting) expect(alive(pid)).toBe(false);
		await Promise.all(booting.map(({ exited }) => exited));
	});

	it("reads the process list once for 30 machines with Windows' rules, faked here", async () => {
		const roots = Array.from({ length: 30 }, () => machine().root);
		let reads = 0;
		await clear(roots, {
			platform: "win32",
			list: () => {
				reads += 1;
				return [];
			},
		});
		expect(reads).toBe(1);
	});
});

describe("removing a temporary folder (SHIP-745)", () => {
	const refusal = (code: string): Error => Object.assign(new Error(`${code}: refused`), { code });

	it("waits on Windows until the folder is let go, with the thread free for what holds it, faked here", async () => {
		let held = true;
		let tries = 0;
		// Work of this very process has a file open there: it ends only if the wait lets it run.
		setTimeout(() => {
			held = false;
		}, 100);
		const remove = (): void => {
			tries += 1;
			if (held) throw refusal("EPERM");
		};
		await removeFolder("folder", { platform: "win32", remove });
		expect(tries).toBeGreaterThan(1);
	});

	it("fails with the system's error when a folder is never let go, or was refused for another reason", async () => {
		for (const [platform, code, most] of [
			["win32", "EPERM", Number.POSITIVE_INFINITY],
			["win32", "EINVAL", 1],
			["linux", "EPERM", 1],
		] as const) {
			let tries = 0;
			const remove = (): void => {
				tries += 1;
				throw refusal(code);
			};
			await expect(removeFolder("folder", { ms: 200, platform, remove })).rejects.toThrow(code);
			if (most === 1) expect(tries).toBe(1);
			else expect(tries).toBeGreaterThan(1);
		}
	});

	const why = process.platform === "win32" ? undefined : "only Windows keeps a folder in use";
	it.skipIf(why !== undefined)(
		skipped("fails while a program runs in it, and waits for one that is ending", why),
		async () => {
			const folder = join(machine().root, "held");
			mkdirSync(folder);
			const holder = await run(FOREVER, folder);
			await expect(removeFolder(folder, { ms: 500 })).rejects.toThrow(/EPERM|EBUSY|EACCES/);
			// Its first try, made at once, finds the folder held.
			const removed = removeFolder(folder);
			expect(existsSync(folder)).toBe(true);
			await end(noted(holder.pid));
			await removed;
			expect(existsSync(folder)).toBe(false);
		},
	);
});
