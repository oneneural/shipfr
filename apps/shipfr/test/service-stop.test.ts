import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { API_ROUTES, type ShipfrApi } from "@shipfr/contracts";
import { createServiceFiles, createServiceSettings } from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import { testPorts } from "../../../test/ports.ts";
import { createServiceControl } from "../src/service-control.ts";

const made: string[] = [];
afterEach(() => {
	for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const api = Object.fromEntries(
	Object.keys(API_ROUTES).map((name) => [
		name,
		async () => ({ ok: true, value: name, warnings: [] }),
	]),
) as unknown as ShipfrApi;

describe("service stop", () => {
	it("waits for the service's pid to exit after its lock is released, before answering", async () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "shipfr-stop-")));
		made.push(root);
		const files = createServiceFiles(join(root, "data"));
		// The service runs in this process, so its pid lives on; the check says it runs for five more polls.
		let checks = 0;
		const control = createServiceControl({
			files,
			settings: createServiceSettings(files.dataFolder),
			version: "0.0.0-test",
			env: {},
			pid: process.pid,
			serving: () => ({ api }),
			log: () => undefined,
			alive: () => {
				checks += 1;
				return checks <= 5;
			},
		});
		let served: Awaited<ReturnType<typeof control.serve>> | undefined;
		for (const port of testPorts()) {
			served = await control.serve({ port });
			if (served.ok || !served.error.message.includes("EADDRINUSE")) break;
		}
		expect(served?.ok).toBe(true);
		const started = Date.now();
		const stop = await control.stop();
		expect((await files.read()).lock).toBeNull();
		expect(stop).toMatchObject({ ok: true, value: { outcome: "stopped", pid: process.pid } });
		expect(checks).toBe(6);
		expect(Date.now() - started).toBeGreaterThanOrEqual(5 * 50);
	});

	it("waits for a service whose watchers take longer than 10 s to close, and answers stopped (SHIP-275)", async () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "shipfr-stop-")));
		made.push(root);
		const files = createServiceFiles(join(root, "data"));
		// On a busy macOS closing a file watcher blocks for seconds (ADR 0006): this one's close takes 10.5 s, past
		// the 10 s that `start` waits for a service to answer.
		let closed = false;
		const control = createServiceControl({
			files,
			settings: createServiceSettings(files.dataFolder),
			version: "0.0.0-test",
			env: {},
			pid: process.pid,
			serving: () => ({
				api,
				watching: {
					start: async () => undefined,
					settled: async () => undefined,
					close: async () => {
						await sleep(10_500);
						closed = true;
					},
				},
			}),
			log: () => undefined,
			// The service runs in this process: its pid is gone once its lock is released.
			alive: () => false,
		});
		let served: Awaited<ReturnType<typeof control.serve>> | undefined;
		for (const port of testPorts()) {
			served = await control.serve({ port });
			if (served.ok || !served.error.message.includes("EADDRINUSE")) break;
		}
		expect(served?.ok).toBe(true);
		const stop = await control.stop();
		expect(stop).toMatchObject({ ok: true, value: { outcome: "stopped", pid: process.pid } });
		expect(closed).toBe(true);
		expect((await files.read()).lock).toBeNull();
	});
});
