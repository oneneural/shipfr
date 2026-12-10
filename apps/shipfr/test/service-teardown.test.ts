import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { type Listed, processesNow, stopServices } from "../../../test/services.ts";
import { clear, machine } from "./harness.ts";
import { alive, bin, startService } from "./service-harness.ts";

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

describe("stopping a test machine's services", () => {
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
