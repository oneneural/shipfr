import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Envelope, ServiceStart, ServiceStatus } from "@shipfr/contracts";
import { afterEach } from "vitest";
import { bindTestPort } from "../../../test/ports.ts";

// The built `shipfr` binary: the service runs as its own process, as it does for a person.
export const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));

export interface Machine {
	readonly home: string;
	readonly data: string;
}

/** Runs the built binary (or another entry, such as the crash tests') to completion with the machine's HOME and SHIPFR_HOME. */
export function shipfr(
	args: readonly string[],
	cwd: string,
	m: Machine,
	env: Record<string, string> = {},
	entry: string = bin,
): { code: number | null; stdout: string; stderr: string } {
	const result = spawnSync(process.execPath, [entry, ...args], {
		cwd,
		env: { PATH: process.env.PATH, HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1", ...env },
		encoding: "utf8",
		timeout: 30_000,
	});
	return { code: result.status, stdout: result.stdout, stderr: result.stderr };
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

/**
 * Starts the machine's service in the background on a test port (`test/ports.ts`), binding the next port when the
 * service finds one taken.
 */
export async function startService(
	m: Machine,
	env: Record<string, string> = {},
	entry: string = bin,
): Promise<ServiceStatus & { pid: number; address: string; port: number }> {
	return bindTestPort(async (port) => {
		const flag = port === 0 ? [] : ["--port", String(port)];
		const run = shipfr(["service", "start", ...flag, "--json"], m.home, m, env, entry);
		const envelope = JSON.parse(run.stdout) as Envelope<ServiceStart>;
		if (!envelope.ok) {
			if (envelope.error.code === "service.start_failed" && taken(envelope.error.details.log_tail))
				return undefined;
			throw new Error(run.stdout);
		}
		const { status } = envelope.data;
		if (status.pid === null || status.address === null) throw new Error(run.stdout);
		started.push({ pid: status.pid, m });
		const bound = Number(new URL(status.address).port);
		return { ...status, pid: status.pid, address: status.address, port: bound };
	});
}

/** Whether the machine's last service start found its port taken (each start writes its log afresh). */
export function portTaken(m: Machine): boolean {
	const { log } = serviceFiles(m);
	return existsSync(log) && taken(readFileSync(log, "utf8"));
}

function taken(log: unknown): boolean {
	return typeof log === "string" && log.includes("EADDRINUSE");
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

/**
 * Waits until a service this test started has written its start lines to service.log: its own `started at` line and
 * the two lines `service start --foreground` prints. Both come just after the service answers, so `startService` can
 * return first; a test that snapshots the data folder waits for them, or sees them as a write (SHIP-265).
 */
export async function startLogged(
	m: Machine,
	service: { readonly pid: number; readonly address: string },
): Promise<void> {
	const { log } = serviceFiles(m);
	const own = `started at ${service.address} (pid ${service.pid}, `;
	// The foreground's two lines are one write, ending with the second.
	const printed = `${service.address} (pid ${service.pid}).\nCommands now go through it;`;
	await until(() => {
		if (!existsSync(log)) return false;
		const text = readFileSync(log, "utf8");
		return text.includes(own) && text.includes(printed) && text.endsWith("\n");
	});
}

/** Waits until `check` holds, up to `ms`. */
export async function until(check: () => boolean, ms = 10_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) throw new Error("timed out waiting");
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}
