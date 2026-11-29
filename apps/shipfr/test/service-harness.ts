import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Envelope, ServiceStart, ServiceStatus } from "@shipfr/contracts";
import { afterEach } from "vitest";

// The built `shipfr` binary: the service runs as its own process, as it does for a person.
export const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));

export interface Machine {
	readonly home: string;
	readonly data: string;
}

/** Runs the built binary to completion with the machine's HOME and SHIPFR_HOME. */
export function shipfr(
	args: readonly string[],
	cwd: string,
	m: Machine,
	env: Record<string, string> = {},
): { code: number | null; stdout: string; stderr: string } {
	const result = spawnSync(process.execPath, [bin, ...args], {
		cwd,
		env: { PATH: process.env.PATH, HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1", ...env },
		encoding: "utf8",
		timeout: 30_000,
	});
	return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

// ShipFR's test listeners stay in 4300 to 4398 (4399 is the smoke test's dead registry). Each test worker has its
// own block of the range, so two workers never pick the same port between its probe and the service's bind; a test
// worker runs one test at a time, and a port found taken is skipped.
const FIRST_PORT = 4300;
const PORTS = 99;
const workers = Math.max(1, availableParallelism());
const block = Math.max(1, Math.floor(PORTS / workers));
const start = FIRST_PORT + ((Number(process.env.VITEST_POOL_ID ?? "1") - 1) % workers) * block;
let next = 0;

/** A port in this worker's block of 4300 to 4398 that was free a moment ago. */
export async function freePort(): Promise<number> {
	for (let tries = 0; tries < block; tries += 1) {
		const port = start + next;
		next = (next + 1) % block;
		const free = await new Promise<boolean>((resolve) => {
			const probe = createServer();
			probe.once("error", () => resolve(false));
			probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
		});
		if (free) return port;
	}
	throw new Error(`no free port in ${start} to ${start + block - 1}`);
}

/** The pids of services the tests started, stopped after each test. */
const started: { pid: number; m: Machine }[] = [];

afterEach(() => {
	for (const { pid, m } of started.splice(0)) {
		if (!alive(pid)) continue;
		shipfr(["service", "stop"], m.home, m);
		// Only a pid this test started, and only if asking it to stop didn't work.
		if (alive(pid)) process.kill(pid, "SIGKILL");
	}
});

export function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** Starts the machine's service in the background on a free test port, retrying if another test took the port. */
export async function startService(
	m: Machine,
	env: Record<string, string> = {},
): Promise<ServiceStatus & { pid: number; address: string; port: number }> {
	for (let tries = 0; tries < 5; tries += 1) {
		const port = await freePort();
		const run = shipfr(["service", "start", "--port", String(port), "--json"], m.home, m, env);
		const envelope = JSON.parse(run.stdout) as Envelope<ServiceStart>;
		if (envelope.ok) {
			const { status } = envelope.data;
			if (status.pid === null || status.address === null) throw new Error(run.stdout);
			started.push({ pid: status.pid, m });
			return { ...status, pid: status.pid, address: status.address, port };
		}
		if (envelope.error.code !== "service.start_failed") throw new Error(run.stdout);
	}
	throw new Error("could not start the service");
}

/** Tracks a service pid started some other way, so it is stopped after the test. */
export function track(pid: number, m: Machine): void {
	started.push({ pid, m });
}

export function serviceFiles(m: Machine) {
	const folder = join(m.data, "service");
	const record = join(folder, "service.json");
	return {
		folder,
		record,
		lock: join(folder, "service.lock"),
		log: join(folder, "service.log"),
		read: (): { token: string; address: string; pid: number; version: string } | null =>
			existsSync(record) ? JSON.parse(readFileSync(record, "utf8")) : null,
	};
}

/** Waits until `check` holds, up to `ms`. */
export async function until(check: () => boolean, ms = 10_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) throw new Error("timed out waiting");
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}
