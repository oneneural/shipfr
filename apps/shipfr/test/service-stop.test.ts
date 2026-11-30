import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { API_ROUTES, type ShipfrApi } from "@shipfr/contracts";
import { createServiceFiles } from "@shipfr/store";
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
});
