import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { link, open, rename, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { API_ROUTES, type ShipfrApi } from "@shipfr/contracts";
import { createServiceFiles, createServiceSettings, type FileOps } from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import { testPorts } from "../../../test/ports.ts";
import { createServiceControl } from "../src/service-control.ts";
import { portInUse } from "./service-harness.ts";

const made: string[] = [];
const stops: (() => Promise<unknown>)[] = [];
afterEach(async () => {
	for (const stop of stops.splice(0)) await stop();
	for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const api = Object.fromEntries(
	Object.keys(API_ROUTES).map((name) => [
		name,
		async () => ({ ok: true, value: name, warnings: [] }),
	]),
) as unknown as ShipfrApi;

/** Node's calls, except that writing the service lock waits `ms` after the file was created. */
function slowLockWrite(ms: number): FileOps {
	return {
		rename,
		link,
		unlink,
		async open(path, flags, mode) {
			const handle = await open(path, flags, mode);
			if (!path.endsWith("service.lock")) return handle;
			return {
				chmod: (m) => handle.chmod(m),
				sync: () => handle.sync(),
				close: () => handle.close(),
				async writeFile(data) {
					await sleep(ms);
					await handle.writeFile(data);
				},
			};
		},
	};
}

const controlFor = (data: string, fileOps?: FileOps) =>
	createServiceControl({
		files: createServiceFiles(data, fileOps === undefined ? {} : { fileOps }),
		settings: createServiceSettings(data),
		version: "0.0.0-test",
		env: {},
		pid: process.pid,
		serving: () => ({ api }),
		log: () => undefined,
		// The service runs in this process, so `stop` must not wait for this pid to exit.
		alive: () => false,
	});

describe("two services starting at once", () => {
	it("the second waits while the first's lock is created but not yet written, then gets the first", async () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "shipfr-race-")));
		made.push(root);
		const data = join(root, "data");
		const lockPath = join(data, "service", "service.lock");
		for (const port of testPorts()) {
			const first = controlFor(data, slowLockWrite(1_000));
			const winning = first.serve({ port });
			while (!existsSync(lockPath)) await sleep(5);
			// The second never binds: it finds the lock taken first.
			const lost = await controlFor(data).serve({ port });
			const won = await winning;
			if (!won.ok && portInUse(won.error)) continue;
			stops.push(() => first.stop());

			expect(won).toMatchObject({ ok: true, value: { outcome: "started" } });
			expect(lost).toMatchObject({ ok: true, value: { outcome: "already_running" } });
			if (!won.ok || !lost.ok) return;
			expect(lost.value.status.address).toBe(won.value.status.address);
			return;
		}
		throw new Error("No test port was free.");
	});
});
