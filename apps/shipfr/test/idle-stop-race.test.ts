import { rmSync } from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import type { Outcome, ServiceStart, ShipfrApi } from "@shipfr/contracts";
import { API_ROUTES } from "@shipfr/contracts";
import { type RunServiceResult, runService } from "@shipfr/service";
import { createServiceFiles, type ServiceFiles } from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import { bindTestPort, portRefused, portUnavailable } from "../../../test/ports.ts";
import { tempRoot } from "../../../test/temp.ts";
import { mcpApi } from "../src/mcp-api.ts";
import { routedApi } from "../src/routed-api.ts";
import type { LocalServiceControl } from "../src/service-control.ts";

// SHIP-326: a request that reaches the service just as it stops for being idle. The service has accepted its
// connection but not read the request when the stop sweeps its idle connections, so the client's `fetch` fails with
// UND_ERR_SOCKET. The CLI must run the call in-process and MCP send it to a new service, each exactly once.

const VERSION = "0.0.0-race";
type Started = Extract<RunServiceResult, { kind: "started" }>;

const made: string[] = [];
const services: Started[] = [];
const relays: Server[] = [];

afterEach(async () => {
	for (const service of services.splice(0)) {
		service.stop("asked");
		await service.stopped;
	}
	for (const relay of relays.splice(0)) await new Promise((resolve) => relay.close(resolve));
	for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function serviceFiles(): ServiceFiles {
	const root = tempRoot("shipfr-race-");
	made.push(root);
	return createServiceFiles(join(root, "data"));
}

/** An api whose every method answers with its name and where it ran, counting the calls in `ran`. */
function counting(where: string, ran: string[]): ShipfrApi {
	return Object.fromEntries(
		Object.keys(API_ROUTES).map((name) => [
			name,
			async () => {
				ran.push(`${where} ${name}`);
				return { ok: true, value: `${name} ${where}`, warnings: [] };
			},
		]),
	) as unknown as ShipfrApi;
}

async function serve(files: ServiceFiles, api: ShipfrApi): Promise<Started> {
	const result = await bindTestPort(async (port) => {
		const run = await runService({
			api,
			files,
			port,
			idleMs: 60_000,
			version: VERSION,
			pid: process.pid,
		});
		return run.kind === "failed" &&
			(portUnavailable(run.error.details?.reason) || portRefused(run.error.message))
			? undefined
			: run;
	});
	if (result.kind !== "started") throw new Error(`the service didn't start: ${result.kind}`);
	services.push(result);
	return result;
}

/**
 * A relay in front of the service that holds the first request: it connects to the service (which accepts the
 * connection) and keeps the client's bytes until the service closes that connection, then closes the client's, as
 * the stop's sweep does to a connection whose request it hasn't read. `held` resolves once the request is held.
 */
async function holdingRelay(target: string): Promise<{ address: string; held: Promise<void> }> {
	const upstreamPort = Number(new URL(target).port);
	let markHeld = (): void => undefined;
	const held = new Promise<void>((resolve) => {
		markHeld = resolve;
	});
	let first = true;
	const relay = await bindTestPort(
		(port) =>
			new Promise<Server | undefined>((resolve, reject) => {
				const server = createServer((client: Socket) => {
					const holding = first;
					first = false;
					const upstream = createConnection({ host: "127.0.0.1", port: upstreamPort });
					if (!holding) {
						client.pipe(upstream).pipe(client);
						upstream.on("error", () => client.destroy());
						client.on("error", () => upstream.destroy());
						return;
					}
					let connected = false;
					let gotRequest = false;
					const check = (): void => {
						if (connected && gotRequest) markHeld();
					};
					upstream.once("connect", () => {
						connected = true;
						check();
					});
					client.once("data", () => {
						gotRequest = true;
						check();
					});
					upstream.on("error", () => client.destroy());
					upstream.once("close", () => client.destroy());
					client.on("error", () => upstream.destroy());
				});
				server.once("error", (error: NodeJS.ErrnoException) =>
					error.code === "EADDRINUSE" ? resolve(undefined) : reject(error),
				);
				server.listen(port, "127.0.0.1", () => resolve(server));
			}),
	);
	relays.push(relay);
	const { port } = relay.address() as { port: number };
	return { address: `http://127.0.0.1:${port}`, held };
}

/** Points the service's record at the relay, so clients that read it connect through the relay. */
async function throughRelay(files: ServiceFiles): Promise<{ held: Promise<void> }> {
	const { record } = await files.read();
	if (record === null) throw new Error("no record");
	const relay = await holdingRelay(record.address);
	await files.writeRecord({ ...record, address: relay.address });
	return { held: relay.held };
}

const edit = { scope: { cwd: "/dev/atlas" }, ref: "ATL-1", title: "Raced" } as const;

describe("a call that reaches the service as it stops for being idle", () => {
	it("runs in-process in the CLI, once, never failing with UND_ERR_SOCKET", async () => {
		const files = serviceFiles();
		const ran: string[] = [];
		const service = await serve(files, counting("service", ran));
		const { held } = await throughRelay(files);
		const api = routedApi(counting("in-process", ran), files, VERSION);

		const call = api.editIssue(edit);
		await held;
		service.stop("idle");
		const outcome = await call;

		expect(outcome).toStrictEqual({ ok: true, value: "editIssue in-process", warnings: [] });
		expect(ran).toStrictEqual(["in-process editIssue"]);
		await service.stopped;
	});

	it("is sent once more by MCP, to a new service, and runs there once", async () => {
		const files = serviceFiles();
		const ran: string[] = [];
		const old = await serve(files, counting("old", ran));
		const { held } = await throughRelay(files);
		const control = {
			// As `shipfr service start` does: wait for the stopping service to let go of its lock, then start one.
			start: async (): Promise<Outcome<ServiceStart>> => {
				await old.stopped;
				const fresh = await serve(files, counting("new", ran));
				return {
					ok: true,
					value: { outcome: "started", status: fresh.status },
					warnings: [],
				} as Outcome<ServiceStart>;
			},
		} as unknown as LocalServiceControl;
		const mcp = mcpApi({
			files,
			version: VERSION,
			control,
			askedBy: "a test",
			log: () => undefined,
		});

		const call = mcp.api.editIssue(edit);
		await held;
		old.stop("idle");
		const outcome = await call;

		expect(outcome).toStrictEqual({ ok: true, value: "editIssue new", warnings: [] });
		expect(ran).toStrictEqual(["new editIssue"]);
	});
});
