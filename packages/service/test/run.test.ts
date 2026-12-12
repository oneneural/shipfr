import { spawn } from "node:child_process";
import { readdirSync, rmSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { API_ROUTES, type ShipfrApi } from "@shipfr/contracts";
import { createServiceFiles, nodeFolderGuard, type ServiceFiles } from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import { excludedPort, lowPortWhy, sharedPorts } from "../../../test/ports.ts";
import { expectPrivate } from "../../../test/private.ts";
import { skipped } from "../../../test/skips.ts";
import { tempRoot } from "../../../test/temp.ts";
import { spawns } from "../../../test/timeouts.ts";
import { portReserved, type RunServiceResult, runService } from "../src/index.ts";
import { onTestPort } from "./listen.ts";
import { logLines } from "./log-lines.ts";

const made: string[] = [];
const running: Extract<RunServiceResult, { kind: "started" }>[] = [];

afterEach(async () => {
	for (const service of running.splice(0)) {
		service.stop("asked");
		await service.stopped;
	}
	for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function files(): ServiceFiles {
	const root = tempRoot("shipfr-service-");
	made.push(root);
	return createServiceFiles(join(root, "data"));
}

const api = Object.fromEntries(
	Object.keys(API_ROUTES).map((name) => [
		name,
		async () => ({ ok: true, value: name, warnings: [] }),
	]),
) as unknown as ShipfrApi;

async function start(
	f: ServiceFiles,
	idleMs = 60_000,
	log: string[] = [],
): Promise<Extract<RunServiceResult, { kind: "started" }>> {
	const result = await onTestPort({
		api,
		files: f,
		idleMs,
		version: "0.2.0-pre.1",
		pid: process.pid,
		log: logLines(log).log,
	});
	if (result.kind !== "started") throw new Error(result.kind);
	running.push(result);
	return result;
}

const post = (address: string, token: string, path: string, headers: Record<string, string> = {}) =>
	fetch(`${address}${path}`, {
		method: "POST",
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers },
		body: "{}",
	});

describe("running the service", () => {
	it("listens on 127.0.0.1, writes its record and lock, and answers with the token", async () => {
		const f = files();
		const log: string[] = [];
		const service = await start(f, 60_000, log);
		const { record, lock } = await f.read();
		expect(record?.address).toBe(service.status.address);
		// On a test port: 4300 to 4389, or the block SHIPFR_TEST_PORTS names (test/ports.ts).
		expect(record?.address).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
		expect(sharedPorts()).toContain(Number(new URL(record?.address ?? "").port));
		expect(lock?.session).toBe(record?.session);
		await expectPrivate(f.recordPath, 0o600, nodeFolderGuard.read);
		await expectPrivate(f.lockPath, 0o600, nodeFolderGuard.read);
		const response = await post(
			service.status.address ?? "",
			record?.token ?? "",
			API_ROUTES.workspace,
		);
		expect(await response.json()).toStrictEqual({ ok: true, value: "workspace", warnings: [] });
		expect(log[0]).toMatch(
			/ started at http:\/\/127\.0\.0\.1:\d+ \(pid \d+, shipfr 0\.2\.0-pre\.1\)$/,
		);
		expect(log.join("\n")).not.toContain(record?.token ?? "?");
	});

	it("can't be reached on any other interface", async () => {
		const service = await start(files());
		const port = Number(new URL(service.status.address ?? "").port);
		const others = Object.values(networkInterfaces())
			.flat()
			.filter((i) => i !== undefined && !i.internal && i.family === "IPv4")
			.map((i) => i?.address ?? "");
		for (const address of others) {
			await expect(fetch(`http://${address}:${port}/v1/service`)).rejects.toThrow();
		}
	});

	it("reports the lock's holder instead of starting a second one", async () => {
		const f = files();
		await start(f);
		const second = await runService({
			api,
			files: f,
			port: 0,
			idleMs: 60_000,
			version: "x",
			pid: process.pid,
		});
		expect(second.kind).toBe("held");
	});

	it("fails to start on a taken port, saying so, never on another port, and releases its lock", async () => {
		const f = files();
		const log: string[] = [];
		const taken = await start(files());
		const port = Number(new URL(taken.status.address ?? "").port);
		for (const network of [false, true]) {
			const result = await runService({
				api,
				files: f,
				port,
				network,
				idleMs: 60_000,
				version: "x",
				pid: 1,
				log: logLines(log).log,
			});
			// A service that started by mistake is stopped, so it can't answer a later test on its port.
			if (result.kind === "started") running.push(result);
			const host = network ? "0.0.0.0" : "127.0.0.1";
			expect(result).toStrictEqual({
				kind: "failed",
				error: {
					code: "service.start_failed",
					message: `Port ${port} is in use by another program, so the service could not listen on ${host}:${port}.`,
					hint: "Stop the program that uses it, or choose another port: `shipfr service set --port <port>`, or `--port <port>` for one start.",
					details: { reason: "port_in_use", port, host },
				},
			});
			expect(readdirSync(f.folder)).toStrictEqual([]);
		}
		// The log keeps Node's own words, EADDRINUSE included.
		expect(log.at(-1)).toMatch(/ could not listen: .*EADDRINUSE/);
	});

	// Windows, and macOS through SO_REUSEADDR, would bind 0.0.0.0 beside a loopback holder (SHIP-385).
	const PROBED = [
		{ os: "win32", name: "Windows" },
		{ os: "darwin", name: "macOS" },
	] as const;

	it.each(PROBED)(
		"on $name, with the network on, finds a port another program holds on loopback alone, before it binds (ADR 0036)",
		async ({ os }) => {
			const f = files();
			const log: string[] = [];
			const taken = await start(files());
			const port = Number(new URL(taken.status.address ?? "").port);
			// The loopback bind first is refused there as here.
			const result = await runService({
				api,
				files: f,
				port,
				network: true,
				idleMs: 60_000,
				version: "x",
				pid: 1,
				platform: os,
				log: logLines(log).log,
			});
			if (result.kind === "started") running.push(result);
			expect(result).toMatchObject({
				kind: "failed",
				error: { details: { reason: "port_in_use", port, host: "0.0.0.0" } },
			});
			expect(readdirSync(f.folder)).toStrictEqual([]);
			// The loopback bind refused it, not the bind on every interface (which Linux would refuse too, Windows and macOS not).
			expect(log.at(-1)).toMatch(
				new RegExp(` could not listen: .*EADDRINUSE.* 127\\.0\\.0\\.1:${port}\\b`),
			);
		},
	);

	it.each(PROBED)(
		"on $name, with the network on, starts on a free port: the loopback bind it tries first is closed before its own",
		async ({ os }) => {
			const f = files();
			const result = await onTestPort({
				api,
				files: f,
				network: true,
				idleMs: 60_000,
				version: "x",
				pid: process.pid,
				platform: os,
			});
			if (result.kind !== "started") throw new Error(result.kind);
			running.push(result);
			const { record } = await f.read();
			const response = await post(
				result.status.address ?? "",
				record?.token ?? "",
				API_ROUTES.workspace,
			);
			expect(response.status).toBe(200);
		},
	);

	// Windows ran this while its title said it was skipped (the second Windows run): the reason went in the title, but
	// the test was a plain `it`. Each skip here is `it.skipIf`, and platform-suite.test.ts finds one that isn't.
	const LOW_PORT = lowPortWhy();
	it.skipIf(LOW_PORT !== undefined)(
		skipped(
			"says a port the system refuses this user is reserved, with its own message and hint (EACCES, ADR 0036)",
			LOW_PORT,
		),
		async () => {
			const f = files();
			const log: string[] = [];
			const result = await runService({
				api,
				files: f,
				port: 1,
				idleMs: 60_000,
				version: "x",
				pid: 1,
				log: logLines(log).log,
			});
			if (result.kind === "started") running.push(result);
			expect(result).toStrictEqual({
				kind: "failed",
				error: {
					code: "service.start_failed",
					message:
						"Port 1 needs privileges this user doesn't have, so the service could not listen on 127.0.0.1:1.",
					hint: "Choose a port from 1024 up: `shipfr service set --port <port>`, or `--port <port>` for one start.",
					details: { reason: "port_reserved", port: 1, host: "127.0.0.1" },
				},
			});
			expect(readdirSync(f.folder)).toStrictEqual([]);
			expect(log.at(-1)).toMatch(/ could not listen: .*EACCES/);
		},
	);

	const EXCLUDED = excludedPort();
	it.skipIf("why" in EXCLUDED)(
		skipped(
			"says a port in one of this Windows' excluded ranges is reserved, with its own message and hint (ADR 0036)",
			"why" in EXCLUDED ? EXCLUDED.why : undefined,
		),
		async () => {
			if (!("port" in EXCLUDED)) return;
			const { port } = EXCLUDED;
			const f = files();
			const log: string[] = [];
			const result = await runService({
				api,
				files: f,
				port,
				idleMs: 60_000,
				version: "x",
				pid: 1,
				log: logLines(log).log,
			});
			if (result.kind === "started") running.push(result);
			expect(result).toStrictEqual({
				kind: "failed",
				error: portReserved(port, "127.0.0.1", "win32"),
			});
			expect(readdirSync(f.folder)).toStrictEqual([]);
			expect(log.at(-1)).toMatch(/ could not listen: .*EACCES/);
		},
	);

	it("on Windows says a refused port is in an excluded range, and how to list them", () => {
		expect(portReserved(50000, "127.0.0.1", "win32")).toStrictEqual({
			code: "service.start_failed",
			message:
				"Windows refused port 50000: it is in a range Windows keeps for itself, or a program holds it alone, so the service could not listen on 127.0.0.1:50000.",
			hint: "Choose a port outside the excluded ranges, which `netsh interface ipv4 show excludedportrange protocol=tcp` lists: `shipfr service set --port <port>`, or `--port <port>` for one start.",
			details: { reason: "port_reserved", port: 50000, host: "127.0.0.1" },
		});
	});

	it("stops on request: removes its record, finishes, closes and releases its lock", async () => {
		const f = files();
		const log: string[] = [];
		const service = await start(f, 60_000, log);
		running.splice(0);
		const { record } = await f.read();
		const response = await post(
			service.status.address ?? "",
			record?.token ?? "",
			"/v1/service/stop",
		);
		expect(response.status).toBe(200);
		await service.stopped;
		expect(readdirSync(f.folder)).toStrictEqual([]);
		await expect(fetch(`${service.status.address}/v1/service`)).rejects.toThrow();
		expect(log.at(-1)).toMatch(/stopped: asked to stop$/);
	});

	it("listens on the local network when asked: every IPv4 interface, answering for the machine's addresses (ADR 0022)", async () => {
		const here = Object.values(networkInterfaces())
			.flat()
			.filter((i) => i !== undefined && !i.internal && i.family === "IPv4")
			.map((i) => i?.address ?? "");
		const f = files();
		const log: string[] = [];
		const result = await onTestPort({
			api,
			files: f,
			network: true,
			settings: { port: 50445, network: true },
			idleMs: 60_000,
			version: "x",
			pid: process.pid,
			log: logLines(log).log,
		});
		if (result.kind !== "started") throw new Error(result.kind);
		running.push(result);
		const { address, network, settings } = result.status;
		const port = Number(new URL(address ?? "").port);
		// Clients on this machine keep using 127.0.0.1.
		expect(address).toBe(`http://127.0.0.1:${port}`);
		expect((await f.read()).record?.address).toBe(address);
		expect(network).toStrictEqual(here.map((host) => `http://${host}:${port}`));
		expect(settings).toStrictEqual({ port: 50445, network: true });
		expect(log[1]).toMatch(
			here.length === 0
				? / listening on the local network \(this machine has no network address yet\)$/
				: new RegExp(` listening on the local network at ${network?.join(", ")}$`),
		);
		const { record } = await f.read();
		for (const base of [address, ...(network ?? [])]) {
			const response = await post(base ?? "", record?.token ?? "", API_ROUTES.workspace, {
				connection: "close",
			});
			expect(await response.json()).toStrictEqual({ ok: true, value: "workspace", warnings: [] });
		}
	});

	it("doesn't stop for idleness while it listens on the network (ADR 0022)", async () => {
		const f = files();
		const log: string[] = [];
		const result = await onTestPort({
			api,
			files: f,
			network: true,
			idleMs: 1,
			version: "x",
			pid: process.pid,
			log: logLines(log).log,
		});
		if (result.kind !== "started") throw new Error(result.kind);
		running.push(result);
		const { record } = await f.read();
		await post(result.status.address ?? "", record?.token ?? "", API_ROUTES.workspace);
		// An idle timer of 1 ms would have stopped it long before this; under load a missed stop only passes late.
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(readdirSync(f.folder).sort()).toStrictEqual(["service.json", "service.lock"]);
		expect(log.join("\n")).not.toContain("stopped");
	});

	it("stops by itself after the idle time, which each request restarts", async () => {
		const f = files();
		const log: string[] = [];
		const service = await start(f, 400, log);
		running.splice(0);
		const { record } = await f.read();
		await new Promise((resolve) => setTimeout(resolve, 250));
		await post(service.status.address ?? "", record?.token ?? "", API_ROUTES.workspace);
		await new Promise((resolve) => setTimeout(resolve, 250));
		expect(readdirSync(f.folder).sort()).toStrictEqual(["service.json", "service.lock"]);
		await service.stopped;
		expect(readdirSync(f.folder)).toStrictEqual([]);
		expect(log.at(-1)).toMatch(/stopped: idle$/);
	});

	it("doesn't stop for idleness while a request is in flight", async () => {
		const f = files();
		let release = (): void => undefined;
		const slow = {
			...api,
			workspace: () =>
				new Promise((resolve) => {
					release = () => resolve({ ok: true, value: "late", warnings: [] });
				}),
		} as unknown as ShipfrApi;
		const result = await onTestPort({
			api: slow,
			files: f,
			idleMs: 150,
			version: "x",
			pid: 1,
		});
		if (result.kind !== "started") throw new Error(result.kind);
		const { record } = await f.read();
		const pending = post(result.status.address ?? "", record?.token ?? "", API_ROUTES.workspace);
		await new Promise((resolve) => setTimeout(resolve, 400));
		expect(readdirSync(f.folder).sort()).toStrictEqual(["service.json", "service.lock"]);
		release();
		expect(await (await pending).json()).toMatchObject({ value: "late" });
		await result.stopped;
		expect(readdirSync(f.folder)).toStrictEqual([]);
	});

	it("stops on the shutdown signal it registered", async () => {
		const f = files();
		let signal = (): void => undefined;
		const result = await onTestPort({
			api,
			files: f,
			idleMs: 60_000,
			version: "x",
			pid: 1,
			onShutdownSignal: (stop) => {
				signal = stop;
			},
		});
		if (result.kind !== "started") throw new Error(result.kind);
		signal();
		await result.stopped;
		expect(readdirSync(f.folder)).toStrictEqual([]);
	});

	it("writes its record only once watching has started, and removes it before watching closes when it stops", async () => {
		const f = files();
		const order: string[] = [];
		let open = (): void => undefined;
		const started = new Promise<void>((resolve) => {
			open = resolve;
		});
		let begun = (): void => undefined;
		const starting = new Promise<void>((resolve) => {
			begun = resolve;
		});
		const watching = {
			start: async () => {
				order.push("start");
				begun();
				await started;
			},
			settled: async () => undefined,
			close: async () => {
				order.push(`close, record ${(await f.read()).record === null ? "gone" : "there"}`);
			},
		};
		const running = onTestPort({
			api,
			files: f,
			idleMs: 60_000,
			version: "0.2.0-pre.1",
			pid: process.pid,
			watching,
		});
		// Wait for watching to begin, not for a length of time: a loaded runner can take longer to listen (SHIP-389).
		await Promise.race([starting, running]);
		expect(order).toStrictEqual(["start"]);
		expect((await f.read()).record).toBeNull();
		open();
		const result = await running;
		if (result.kind !== "started") throw new Error(result.kind);
		expect((await f.read()).record?.address).toBe(result.status.address);
		result.stop("asked");
		await result.stopped;
		// The record goes first, so a client refused for the stop finds no service when it looks again (SHIP-326).
		expect(order).toStrictEqual(["start", "close, record gone"]);
	});

	// SHIP-262: interrupted writes are settled before anyone can find the service, and before watching starts.
	it("settles interrupted writes once it listens, before it watches or writes its record", async () => {
		const f = files();
		const order: string[] = [];
		const result = await onTestPort({
			api,
			files: f,
			idleMs: 60_000,
			version: "0.2.0-pre.1",
			pid: process.pid,
			recover: async () => {
				order.push(`recover, record ${(await f.read()).record === null ? "none" : "there"}`);
			},
			watching: {
				start: async () => {
					order.push("watch");
				},
				settled: async () => undefined,
				close: async () => undefined,
			},
		});
		if (result.kind !== "started") throw new Error(result.kind);
		running.push(result);
		expect(order).toStrictEqual(["recover, record none", "watch"]);
	});

	it("starts even when settling fails, and logs it", async () => {
		const f = files();
		const log: string[] = [];
		const result = await onTestPort({
			api,
			files: f,
			idleMs: 60_000,
			version: "0.2.0-pre.1",
			pid: process.pid,
			log: logLines(log).log,
			recover: () => Promise.reject(new Error("runtime.sqlite is damaged")),
		});
		if (result.kind !== "started") throw new Error(result.kind);
		running.push(result);
		expect((await f.read()).record?.address).toBe(result.status.address);
		expect(log[0]).toMatch(
			/^service: could not settle interrupted writes: runtime\.sqlite is damaged$/,
		);
		expect(log[1]).toMatch(/ started at /);
	});

	// SHIP-13.12: on macOS closing a file watcher blocks the event loop (ADR 0006), so the stop is answered before the
	// watchers close. The client runs in another process, since one here would wait for the same blocked loop.
	it("answers a stop before closing watching, even when closing blocks", spawns, async () => {
		const f = files();
		const watching = {
			start: async () => undefined,
			settled: async () => undefined,
			close: async () => {
				const until = Date.now() + 2500;
				while (Date.now() < until) {
					// As macOS does while it rebuilds the process's FSEvents stream.
				}
			},
		};
		const result = await onTestPort({
			api,
			files: f,
			idleMs: 60_000,
			version: "0.2.0-pre.1",
			pid: process.pid,
			watching,
		});
		if (result.kind !== "started") throw new Error(result.kind);
		const { record } = await f.read();
		const client = [
			"const r = await fetch(process.argv[1] + '/v1/service/stop', { method: 'POST',",
			" headers: { authorization: 'Bearer ' + process.argv[2], 'content-type': 'application/json' },",
			" body: '{}', signal: AbortSignal.timeout(1500) });",
			"process.stdout.write(String(r.status) + ' ' + (await r.text()));",
		].join("");
		const asked = new Promise<{ code: number | null; out: string }>((resolve) => {
			const child = spawn(
				process.execPath,
				["--input-type=module", "-e", client, record?.address ?? "", record?.token ?? ""],
				{ stdio: ["ignore", "pipe", "pipe"] },
			);
			let out = "";
			child.stdout.on("data", (chunk: Buffer) => {
				out += chunk.toString();
			});
			child.once("exit", (code) => resolve({ code, out }));
		});
		const answered = await asked;
		await result.stopped;
		expect(answered.code).toBe(0);
		expect(answered.out).toMatch(/^200 .*"outcome":"stopped"/);
	});

	// SHIP-326: a clean stop runs no call once it begins and never cuts one it ran, so a client cut off by it with no
	// answer knows its call never ran.
	it("refuses a call that arrives once a stop has begun, unrun", async () => {
		const f = files();
		const ran: string[] = [];
		let letClose = (): void => undefined;
		const closing = new Promise<void>((resolve) => {
			letClose = resolve;
		});
		const result = await onTestPort({
			api: {
				...api,
				workspace: async () => {
					ran.push("workspace");
					return api.workspace();
				},
			},
			files: f,
			idleMs: 60_000,
			version: "0.2.0-pre.1",
			pid: process.pid,
			// The stop holds here, still listening, until the test lets it go on.
			watching: {
				start: async () => undefined,
				settled: async () => undefined,
				close: () => closing,
			},
		});
		if (result.kind !== "started") throw new Error(result.kind);
		const { record } = await f.read();
		result.stop("idle");
		const response = await post(
			result.status.address ?? "",
			record?.token ?? "",
			API_ROUTES.workspace,
		);
		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: { code: "service.unavailable", details: { sent: false, reason: "stopping" } },
		});
		expect(ran).toStrictEqual([]);
		// Its status still answers while it stops.
		const status = await fetch(`${result.status.address}/v1/service`, {
			headers: { authorization: `Bearer ${record?.token}` },
		});
		expect(status.status).toBe(200);
		letClose();
		await result.stopped;
	});

	it("waits for the calls in flight to answer before it closes their connections", async () => {
		const f = files();
		const log: string[] = [];
		let entered = (): void => undefined;
		const inCall = new Promise<void>((resolve) => {
			entered = resolve;
		});
		let finish = (): void => undefined;
		const finished = new Promise<void>((resolve) => {
			finish = resolve;
		});
		let waiting = (): void => undefined;
		const stopWaits = new Promise<void>((resolve) => {
			waiting = resolve;
		});
		const result = await onTestPort({
			api: {
				...api,
				workspace: async () => {
					entered();
					await finished;
					return { ok: true, value: "edited", warnings: [] } as never;
				},
			},
			files: f,
			idleMs: 60_000,
			version: "0.2.0-pre.1",
			pid: process.pid,
			log: (code, message) => {
				logLines(log).log(code, message);
				if (message.includes("stopping: waiting")) waiting();
			},
		});
		if (result.kind !== "started") throw new Error(result.kind);
		const { record } = await f.read();
		const answer = post(result.status.address ?? "", record?.token ?? "", API_ROUTES.workspace);
		await inCall;
		result.stop("signal");
		await stopWaits;
		let stopped = false;
		void result.stopped.then(() => {
			stopped = true;
		});
		finish();
		const response = await answer;
		expect(await response.json()).toStrictEqual({ ok: true, value: "edited", warnings: [] });
		await result.stopped;
		expect(stopped).toBe(true);
		expect(log.some((line) => / stopping: waiting for 1 call\(s\) in flight$/.test(line))).toBe(
			true,
		);
		expect(log.at(-1)).toMatch(/ stopped: signal$/);
	});

	it("answers a project add or relocate, and a mount or unmount, only once watching has followed it", async () => {
		const f = files();
		let settledAt = 0;
		const watching = {
			start: async () => undefined,
			settled: async () => {
				await new Promise((resolve) => setTimeout(resolve, 150));
				settledAt = Date.now();
			},
			close: async () => undefined,
		};
		const result = await onTestPort({
			api,
			files: f,
			idleMs: 60_000,
			version: "0.2.0-pre.1",
			pid: process.pid,
			watching,
		});
		if (result.kind !== "started") throw new Error(result.kind);
		running.push(result);
		const { token } = (await f.read()).record ?? { token: "" };
		// SHIP-13.12: a mount or unmount too, so a document edited once it answers is compared with what was there.
		const bodies: [string, unknown][] = [
			["/v1/addProject", { cwd: "/" }],
			["/v1/relocateProject", { cwd: "/" }],
			["/v1/mountDocs", { scope: { cwd: "/" }, path: "docs" }],
			["/v1/unmountDocs", { scope: { cwd: "/" }, key: "docs" }],
		];
		for (const [route, body] of bodies) {
			settledAt = 0;
			const response = await fetch(`${result.status.address}${route}`, {
				method: "POST",
				headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
				body: JSON.stringify(body),
			});
			expect(response.status, route).toBe(200);
			expect(settledAt, route).toBeGreaterThan(0);
		}
		settledAt = 0;
		expect((await post(result.status.address ?? "", token, "/v1/listProjects")).status).toBe(200);
		expect(settledAt).toBe(0);
	});
});
