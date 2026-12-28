import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Outcome, ServiceSet, ServiceStart, ServiceStatus } from "@shipfr/contracts";
import { SERVICE_STATUS_ROUTE } from "@shipfr/contracts";
import { createServiceFiles, createServiceSettings, serviceLockFor } from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import { bindTestPort } from "../../../test/ports.ts";
import { removeFolder } from "../../../test/temp.ts";
import { createServiceControl } from "../src/service-control.ts";
import { VERSION } from "./harness.ts";

// SHIP-322: after an upgrade, the service an older shipfr started can still be running. One from before SHIP-318
// (0.11.0-pre.5) answers a status with no `network` and no `settings`, and `shipfr service set` read
// `status.settings.network` from it and failed as an internal error. Such a service listens on 127.0.0.1 only, on the
// port in its record.

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** The status a 0.11.0-pre.5 service answers: everything but `network`, `settings`, `owner_check` and `api_version`. */
function olderStatus(
	data: string,
	port: number,
): Omit<ServiceStatus, "network" | "settings" | "owner_check" | "api_version"> {
	return {
		running: true,
		stale: false,
		data_folder: data,
		pid: process.pid,
		address: `http://127.0.0.1:${port}`,
		version: "0.11.0-pre.5",
		started_at: new Date().toISOString(),
		uptime_seconds: 1,
		requests: 0,
	};
}

/** A data folder whose service record and lock name an older service, answering its status on a test port. */
async function olderService(): Promise<{ data: string; port: number }> {
	const data = mkdtempSync(join(tmpdir(), "shipfr-older-"));
	cleanups.push(() => removeFolder(data));
	const token = randomUUID();
	const { server, port } = await bindTestPort(
		(port) =>
			new Promise<{ server: Server; port: number } | undefined>((resolve, reject) => {
				const server = createServer((req, res) => {
					const ours = req.headers.authorization === `Bearer ${token}`;
					const found = req.method === "GET" && req.url === SERVICE_STATUS_ROUTE;
					res.writeHead(ours && found ? 200 : 404, { "content-type": "application/json" });
					res.end(
						JSON.stringify(
							ours && found
								? { ok: true, value: olderStatus(data, port), warnings: [] }
								: { ok: false, error: { code: "service.not_found", message: "Not found." } },
						),
					);
				});
				server.once("error", (error: NodeJS.ErrnoException) =>
					error.code === "EADDRINUSE" ? resolve(undefined) : reject(error),
				);
				server.listen(port, "127.0.0.1", () => resolve({ server, port }));
			}),
	);
	cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
	const files = createServiceFiles(data);
	const lock = serviceLockFor(randomUUID(), process.pid, new Date());
	expect(await files.claim(lock)).toEqual({ claimed: true });
	await files.writeRecord({
		...lock,
		schema_version: 1,
		address: `http://127.0.0.1:${port}`,
		port,
		token,
		version: "0.11.0-pre.5",
	});
	return { data, port };
}

function control(data: string) {
	return createServiceControl({
		files: createServiceFiles(data),
		settings: createServiceSettings(data),
		version: VERSION,
		env: { SHIPFR_HOME: data },
		pid: process.pid,
		serving: () => {
			throw new Error("this test starts no service");
		},
		log: () => {},
	});
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(`${outcome.error.code}: ${outcome.error.message}`);
	return outcome.value;
}

describe("shipfr service set while a service from before SHIP-318 runs (SHIP-322)", () => {
	it("saves the network setting and says the running service needs a restart", async () => {
		const { data } = await olderService();
		const set = await control(data).set({ network: true });
		expect(set).toMatchObject({
			ok: true,
			value: {
				previous: { port: null, network: false },
				settings: { port: null, network: true },
				restart_needed: true,
			} satisfies Partial<ServiceSet>,
			warnings: [{ code: "service.restart_needed" }, { code: "service.port_not_set" }],
		});
		expect(await createServiceSettings(data).read()).toEqual({ port: null, network: true });
	});

	it("compares a port with the one in the running service's record", async () => {
		const { data, port } = await olderService();
		const same = await control(data).set({ port });
		expect(same).toMatchObject({
			ok: true,
			value: { settings: { port, network: false }, restart_needed: false },
			warnings: [],
		});
		const other = await control(data).set({ port: port + 1, network: true });
		expect(other).toMatchObject({
			ok: true,
			value: { settings: { port: port + 1, network: true }, restart_needed: true },
			warnings: [{ code: "service.restart_needed" }],
		});
	});

	it("reports the older service with no network address and the defaults it started with", async () => {
		const { data } = await olderService();
		const start: ServiceStart = value(await control(data).start({}));
		expect(start).toMatchObject({
			outcome: "already_running",
			status: { running: true, network: [], settings: { port: null, network: false } },
		});
	});

	it("reports that an older service checks no connection's owner (ADR 0033) and says no API version (ADR 0035)", async () => {
		const { data } = await olderService();
		expect(value(await control(data).status())).toMatchObject({
			running: true,
			owner_check: "unavailable",
			api_version: null,
		});
	});
});
