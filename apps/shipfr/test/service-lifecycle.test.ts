import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { nodeFolderGuard, STALE_LOCKS_FILE } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import {
	bindTestPort,
	DEAD_PORT,
	excludedPort,
	lowPortWhy,
	PORT_FLAG_PORTS,
} from "../../../test/ports.ts";
import { expectPrivate } from "../../../test/private.ts";
import { skipped } from "../../../test/skips.ts";
import { portFailure, serviceSpawnOptions } from "../src/service-control.ts";
import { machine, VERSION } from "./harness.ts";
import {
	alive,
	bin,
	portTaken,
	serviceFiles,
	shipfr,
	startService,
	track,
	until,
} from "./service-harness.ts";
import { tilded } from "./tilde.ts";

function deadPid(): number {
	return Number(
		spawnSync(process.execPath, [
			"-e",
			"process.stdout.write(String(process.pid))",
		]).stdout.toString(),
	);
}

describe("shipfr service start, status and stop", () => {
	it("start one service, report it on a second start, show its status, and stop it", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);

		const before = shipfr(["service", "status"], atlas, m);
		expect(before).toStrictEqual({
			code: 0,
			stdout: "The ShipFR service is not running. Commands run in-process.\n",
			stderr: "",
		});
		// No service runs, so it serves no API version (ADR 0035).
		expect(JSON.parse(shipfr(["service", "status", "--json"], atlas, m).stdout)).toMatchObject({
			data: { running: false, version: null, api_version: null },
		});

		// A test of --port itself, on ports no other test uses; the next one when another suite's run of this test
		// holds it.
		const { port, start } = await bindTestPort(async (candidate) => {
			const run = shipfr(["service", "start", "--port", String(candidate)], atlas, m);
			return run.code === 6 && portTaken(m) ? undefined : { port: candidate, start: run };
		}, PORT_FLAG_PORTS);
		expect(start.code).toBe(0);
		expect(start.stderr).toBe("");
		const pid = Number(/\(pid (\d+)\)/.exec(start.stdout)?.[1]);
		track(pid, m);
		expect(start.stdout).toBe(
			`Started the ShipFR service at http://127.0.0.1:${port} (pid ${pid}).\nCommands now go through it; \`shipfr service stop\` stops it.\n`,
		);

		const second = shipfr(["service", "start", "--json"], atlas, m);
		expect(JSON.parse(second.stdout)).toMatchObject({
			ok: true,
			command: "service.start",
			data: { outcome: "already_running", status: { pid, address: `http://127.0.0.1:${port}` } },
		});
		const secondText = shipfr(["service", "start"], atlas, m);
		expect(secondText.stdout).toBe(
			`The ShipFR service is already running at http://127.0.0.1:${port} (pid ${pid}), version ${VERSION}. Nothing changed.\n`,
		);

		const status = JSON.parse(shipfr(["service", "status", "--json"], atlas, m).stdout);
		expect(status).toMatchObject({
			ok: true,
			command: "service.status",
			data: {
				running: true,
				stale: false,
				data_folder: m.data,
				pid,
				address: `http://127.0.0.1:${port}`,
				version: VERSION,
				api_version: "1.3",
			},
		});
		expect(status.data.started_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
		expect(status.data.uptime_seconds).toBeGreaterThanOrEqual(0);
		const statusText = shipfr(["service", "status"], atlas, m).stdout;
		expect(statusText).toMatch(
			new RegExp(
				`^Status       running\nAddress      http://127\\.0\\.0\\.1:${port}\nOwner check  enforced\nPID          ${pid}\nVersion      ${VERSION.replaceAll(".", "\\.")}\nAPI          1\\.3\nStarted      \\S+ \\(up \\d+s\\)\nRequests     \\d+\nData folder  ${tilded("shipfr-data").replaceAll("\\", "\\\\")}\n$`,
			),
		);

		const stop = shipfr(["service", "stop"], atlas, m);
		expect(stop).toStrictEqual({
			code: 0,
			stdout: `Stopped the ShipFR service (pid ${pid}).\n`,
			stderr: "",
		});
		// Stopped means the process has exited (SHIP-11.2): no wait here.
		expect(alive(pid)).toBe(false);
		expect(readdirSync(serviceFiles(m).folder)).toStrictEqual(["service.log"]);
		expect(shipfr(["service", "status"], atlas, m).stdout).toBe(
			"The ShipFR service is not running. Commands run in-process.\n",
		);
		expect(JSON.parse(shipfr(["service", "stop", "--json"], atlas, m).stdout)).toMatchObject({
			ok: true,
			command: "service.stop",
			data: { outcome: "not_running", pid: null, address: null, removed_stale: false },
		});
	});

	it("let the OS pick the port when none is given", async () => {
		const m = machine();
		const start = shipfr(["service", "start", "--json"], m.home, m);
		const data = JSON.parse(start.stdout).data;
		track(data.status.pid, m);
		expect(data.outcome).toBe("started");
		expect(data.status.address).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
		expect(JSON.parse(shipfr(["service", "stop", "--json"], m.home, m).stdout).data.outcome).toBe(
			"stopped",
		);
	});

	it("refuse a port that is taken, starting nothing and leaving no lock or record", async () => {
		const other = machine();
		const taken = await startService(other);
		const m = machine();
		const start = shipfr(["service", "start", "--port", String(taken.port), "--json"], m.home, m);
		expect(start.code).toBe(6);
		const envelope = JSON.parse(start.stdout);
		expect(envelope).toMatchObject({
			ok: false,
			command: "service.start",
			error: { code: "service.start_failed", category: "io_failure" },
		});
		expect(envelope.error.details.log_tail).toContain("EADDRINUSE");
		expect(readdirSync(serviceFiles(m).folder)).toStrictEqual(["service.log"]);
	});

	const LOW_PORT = lowPortWhy();
	it.skipIf(LOW_PORT !== undefined)(
		skipped(
			"refuse a port the system refuses this user with its own message and hint, from the service's log (ADR 0036)",
			LOW_PORT,
		),
		() => {
			const m = machine();
			const start = shipfr(["service", "start", "--port", "1", "--json"], m.home, m);
			expect(start.code).toBe(6);
			const envelope = JSON.parse(start.stdout);
			expect(envelope).toMatchObject({
				ok: false,
				command: "service.start",
				error: {
					code: "service.start_failed",
					message:
						"Port 1 needs privileges this user doesn't have, so the service could not listen on 127.0.0.1:1.",
					hint: "Choose a port from 1024 up: `shipfr service set --port <port>`, or `--port <port>` for one start.",
					details: { reason: "port_reserved", port: 1, host: "127.0.0.1" },
				},
			});
			expect(envelope.error.details.log_tail).toContain("EACCES");
			expect(readdirSync(serviceFiles(m).folder)).toStrictEqual(["service.log"]);
			const text = shipfr(["service", "start", "--port", "1"], m.home, m);
			expect(text.code).toBe(6);
			expect(text.stderr).toContain("error: Port 1 needs privileges this user doesn't have");
		},
	);

	const EXCLUDED = excludedPort();
	it.skipIf("why" in EXCLUDED)(
		skipped(
			"refuse a port in one of this Windows' excluded ranges with its own message and hint, from the service's log (ADR 0036)",
			"why" in EXCLUDED ? EXCLUDED.why : undefined,
		),
		() => {
			if (!("port" in EXCLUDED)) return;
			const { port } = EXCLUDED;
			const m = machine();
			const start = shipfr(["service", "start", "--port", String(port), "--json"], m.home, m);
			expect(start.code).toBe(6);
			const envelope = JSON.parse(start.stdout);
			expect(envelope).toMatchObject({
				ok: false,
				command: "service.start",
				error: {
					code: "service.start_failed",
					message: `Windows refused port ${port}: it is in a range Windows keeps for itself, or a program holds it alone, so the service could not listen on 127.0.0.1:${port}.`,
					hint: "Choose a port outside the excluded ranges, which `netsh interface ipv4 show excludedportrange protocol=tcp` lists: `shipfr service set --port <port>`, or `--port <port>` for one start.",
					details: { reason: "port_reserved", port, host: "127.0.0.1" },
				},
			});
			expect(envelope.error.details.log_tail).toContain("EACCES");
			expect(readdirSync(serviceFiles(m).folder)).toStrictEqual(["service.log"]);
		},
	);

	it("tell a port's failure from the log's failed listen only, never another EACCES or EADDRINUSE in it", () => {
		const line = (text: string): string => `2026-12-10T13:23:18.366Z service: ${text}`;
		expect(
			portFailure(
				line("could not listen: listen EACCES: permission denied 127.0.0.1:1 (Error, EACCES)"),
				1,
				"127.0.0.1",
				"linux",
			)?.details,
		).toStrictEqual({ reason: "port_reserved", port: 1, host: "127.0.0.1" });
		expect(
			portFailure(
				line("could not listen: listen EADDRINUSE: address already in use 0.0.0.0:4941"),
				4941,
				"0.0.0.0",
				"win32",
			)?.details,
		).toStrictEqual({ reason: "port_in_use", port: 4941, host: "0.0.0.0" });
		const opened = [
			line("crash: EACCES: permission denied, open '/data/service/service.json' (Error, EACCES)"),
			line("could not write its record: EADDRINUSE"),
		].join("\n");
		expect(portFailure(opened, 4941, "127.0.0.1", "win32")).toBeNull();
	});

	it("refuse a bad SHIPFR_SERVICE_PORT or SHIPFR_SERVICE_IDLE_MS", () => {
		const m = machine();
		const port = shipfr(["service", "start", "--json"], m.home, m, { SHIPFR_SERVICE_PORT: "http" });
		expect(port.code).toBe(2);
		expect(JSON.parse(port.stdout).error.code).toBe("invalid_input");
		const idle = shipfr(["service", "start", "--foreground", "--json"], m.home, m, {
			SHIPFR_SERVICE_IDLE_MS: "soon",
		});
		expect(idle.code).toBe(2);
		expect(JSON.parse(idle.stdout).error.message).toContain("SHIPFR_SERVICE_IDLE_MS");
	});

	it("keep the files private: service/ 0700, the record, lock and log 0600", async () => {
		const m = machine();
		await startService(m);
		const files = serviceFiles(m);
		// On Windows the data folder's access list, set when the service made it, and inherited by everything inside.
		await expectPrivate(files.folder, 0o700, nodeFolderGuard.read);
		await expectPrivate(m.data, 0o700, nodeFolderGuard.read);
		await expectPrivate(files.record, 0o600, nodeFolderGuard.read);
		await expectPrivate(files.lock, 0o600, nodeFolderGuard.read);
		await expectPrivate(files.log, 0o600, nodeFolderGuard.read);
		expect(readFileSync(files.log, "utf8")).not.toContain(files.read()?.token ?? "?");
	});
});

describe("the service's network boundary", () => {
	it("listens on 127.0.0.1 only and refuses token-only routes without the token, or another origin", async () => {
		const m = machine();
		const service = await startService(m);
		const token = serviceFiles(m).read()?.token ?? "";
		const url = `${service.address}/v1/listBackups`;
		const post = (headers: Record<string, string>) =>
			fetch(url, {
				method: "POST",
				headers: { "content-type": "application/json", ...headers },
				body: "{}",
			});

		expect((await post({ authorization: `Bearer ${token}` })).status).toBe(200);
		// `listBackups` is outside the browser's routes: even the app's own page needs the token for it (ADR 0023).
		const none = await post({ origin: service.address });
		expect(none.status).toBe(401);
		expect(await none.json()).toMatchObject({ ok: false, error: { code: "service.refused" } });
		expect((await post({})).status).toBe(403);
		expect((await post({ authorization: "Bearer wrong" })).status).toBe(401);
		expect(
			(await post({ authorization: `Bearer ${token}`, origin: "https://evil.example" })).status,
		).toBe(403);
		expect(
			(await post({ authorization: `Bearer ${token}`, origin: `http://localhost:${service.port}` }))
				.status,
		).toBe(200);

		// A rebound DNS name: the right socket, a foreign Host header.
		const rebound = await new Promise<number>((resolve, reject) => {
			const curl = spawn("curl", [
				"-s",
				"-o",
				"/dev/null",
				"-w",
				"%{http_code}",
				"-X",
				"POST",
				"-H",
				`Authorization: Bearer ${token}`,
				"-H",
				"Host: evil.example",
				"--data",
				"{}",
				url,
			]);
			let out = "";
			curl.stdout.on("data", (chunk: Buffer) => {
				out += chunk.toString();
			});
			curl.on("error", reject);
			curl.on("close", () => resolve(Number(out)));
		});
		expect(rebound).toBe(403);

		const others = Object.values(networkInterfaces())
			.flat()
			.filter((i) => i !== undefined && !i.internal && i.family === "IPv4")
			.map((i) => i?.address ?? "");
		for (const address of others) {
			await expect(fetch(`http://${address}:${service.port}/v1/service`)).rejects.toThrow();
		}
	});
});

describe("service stop", () => {
	it("returns only once the service's process has exited, readable and --json, ten times in a row", async () => {
		const m = machine();
		for (let round = 0; round < 10; round += 1) {
			const { pid } = await startService(m);
			const json = round % 2 === 1;
			const stop = shipfr(["service", "stop", ...(json ? ["--json"] : [])], m.home, m);
			expect(stop.code).toBe(0);
			expect(alive(pid)).toBe(false);
			if (json) expect(JSON.parse(stop.stdout).data).toMatchObject({ outcome: "stopped", pid });
			else expect(stop.stdout).toBe(`Stopped the ShipFR service (pid ${pid}).\n`);
		}
		// Twenty runs of the binary: room for a loaded machine or CI.
	});
});

describe("a service that went away", () => {
	it("after kill -9: commands run in-process and change nothing in the data folder; the next start cleans up", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		shipfr(["project", "add"], atlas, m);
		const service = await startService(m);
		const inProcess = shipfr(["issue", "list"], atlas, m);
		process.kill(service.pid, "SIGKILL");
		await until(() => !alive(service.pid));
		const files = serviceFiles(m);
		expect(existsSync(files.record) && existsSync(files.lock)).toBe(true);
		const before = readdirSync(files.folder).map((f) => [
			f,
			statSync(`${files.folder}/${f}`).mtimeMs,
		]);

		expect(shipfr(["issue", "list"], atlas, m)).toStrictEqual(inProcess);
		const status = JSON.parse(shipfr(["service", "status", "--json"], atlas, m).stdout);
		expect(status.data).toMatchObject({ running: false, stale: true });
		expect(shipfr(["service", "status"], atlas, m).stdout).toContain("left files behind");
		expect(
			readdirSync(files.folder).map((f) => [f, statSync(`${files.folder}/${f}`).mtimeMs]),
		).toStrictEqual(before);

		const again = await startService(m);
		expect(again.pid).not.toBe(service.pid);
		expect(serviceFiles(m).read()?.pid).toBe(again.pid);
	});

	it("after kill -9: stop removes what it left", async () => {
		const m = machine();
		const service = await startService(m);
		process.kill(service.pid, "SIGKILL");
		await until(() => !alive(service.pid));
		const stop = shipfr(["service", "stop"], m.home, m);
		expect(stop.stdout).toBe(
			"The ShipFR service is not running. Nothing to stop.\nRemoved the files a stopped service left behind.\n",
		);
		expect(readdirSync(serviceFiles(m).folder)).toStrictEqual(["service.log", STALE_LOCKS_FILE]);
	});

	it("a record pointing at a port nothing listens on, from a live pid (a reused pid), runs in-process", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		shipfr(["project", "add"], atlas, m);
		const expected = shipfr(["issue", "list", "--json"], atlas, m);
		const service = await startService(m);
		const files = serviceFiles(m);
		const record = readFileSync(files.record, "utf8");
		const lock = readFileSync(files.lock, "utf8");
		shipfr(["service", "stop"], atlas, m);
		// What a killed service leaves when its pid is reused by a live process: this test's own.
		const port = DEAD_PORT;
		const reused = (text: string) =>
			text
				.replace(`"pid":${service.pid}`, `"pid":${process.pid}`)
				.replaceAll(`:${service.port}`, `:${port}`);
		writeFileSync(files.record, reused(record), { mode: 0o600 });
		writeFileSync(files.lock, reused(lock), { mode: 0o600 });

		expect(shipfr(["issue", "list", "--json"], atlas, m)).toStrictEqual(expected);
		expect(JSON.parse(shipfr(["service", "status", "--json"], atlas, m).stdout).data).toMatchObject(
			{
				running: false,
				stale: true,
			},
		);
		const again = await startService(m);
		expect(serviceFiles(m).read()?.pid).toBe(again.pid);
	});

	it("a record left with a dead pid runs in-process without trying to connect", () => {
		const m = machine();
		const atlas = m.project("atlas");
		shipfr(["project", "add"], atlas, m);
		const expected = shipfr(["issue", "list"], atlas, m);
		const files = serviceFiles(m);
		const pid = deadPid();
		const lock = { session: "s", pid, host: "", started_at: "2026-11-30T10:00:00.000Z" };
		spawnSync("mkdir", ["-m", "700", files.folder]);
		const host = spawnSync("hostname").stdout.toString().trim();
		writeFileSync(files.lock, JSON.stringify({ ...lock, host }), { mode: 0o600 });
		writeFileSync(
			files.record,
			JSON.stringify({
				...lock,
				host,
				schema_version: 1,
				address: `http://127.0.0.1:${DEAD_PORT}`,
				port: DEAD_PORT,
				token: "t",
				version: VERSION,
			}),
			{ mode: 0o600 },
		);
		expect(shipfr(["issue", "list"], atlas, m)).toStrictEqual(expected);
	});

	it("a service of another API major: commands run in-process with a warning", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		shipfr(["project", "add"], atlas, m);
		await startService(m);
		const files = serviceFiles(m);
		writeFileSync(
			files.record,
			readFileSync(files.record, "utf8")
				.replace(`"version":"${VERSION}"`, '"version":"0.0.1-old"')
				.replace(/"api_version":"[^"]*"/, '"api_version":"0.9"'),
		);
		const text = shipfr(["issue", "list"], atlas, m);
		expect(text.code).toBe(0);
		expect(text.stderr).toBe(
			`warning: The running ShipFR service is version 0.0.1-old and this shipfr is ${VERSION}, so this command ran in-process. Restart the service with \`shipfr service stop\` and \`shipfr service start\`. (service.version_mismatch)\n`,
		);
		const json = JSON.parse(shipfr(["issue", "list", "--json"], atlas, m).stdout);
		expect(json.meta.warnings).toStrictEqual([
			expect.objectContaining({ code: "service.version_mismatch", severity: "warning" }),
		]);
	});
});

describe("the idle exit", () => {
	// Long enough that a CLI run inside the window has room on a loaded machine (SHIP-10.4). The checks are placed
	// from this test's own clock, so a slow CLI either still proves both facts or fails saying why.
	const idleMs = 4000;
	const sleep = (ms: number): Promise<void> =>
		new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

	it("stops by itself after the idle time with no request, removing its files; a request restarts the time", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		shipfr(["project", "add"], atlas, m);
		const service = await startService(m, { SHIPFR_SERVICE_IDLE_MS: String(idleMs) });
		// The service armed its idle timer before it answered the start: with no request it stops by started + idleMs.
		const started = Date.now();
		const files = serviceFiles(m);

		await sleep(started + idleMs / 2 - Date.now());
		const asked = Date.now();
		expect(shipfr(["issue", "list"], atlas, m).code).toBe(0);

		// Past the first idle time: alive only because the request reached it and restarted the time.
		await sleep(started + idleMs + 250 - Date.now());
		const checked = Date.now();
		expect(alive(service.pid)).toBe(true);
		expect(existsSync(files.record)).toBe(true);
		// The request came after `asked`, so the restarted timer can't fire before `asked + idleMs`.
		expect(
			checked,
			`the CLI took ${checked - asked} ms; the check came too late to prove the restart`,
		).toBeLessThan(asked + idleMs);

		await until(() => !alive(service.pid), idleMs + 10_000);
		expect(readdirSync(files.folder)).toStrictEqual(["service.log"]);
		expect(readFileSync(files.log, "utf8")).toMatch(/stopped: idle\n$/);
	});
});

// Windows' form of this test is the one after it: a service started with no console window (ADR 0036).
const NO_SESSIONS =
	process.platform === "win32"
		? "Windows has no /bin/sh, process groups or controlling terminals"
		: undefined;

describe("the background service", () => {
	it.skipIf(NO_SESSIONS !== undefined)(
		skipped(
			"has no stdin and its own session, so it outlives the shell that started it",
			NO_SESSIONS,
		),
		async () => {
			const m = machine();
			// A shell that starts the service and exits at once, as a terminal closing would.
			const shell = spawnSync(
				"/bin/sh",
				["-c", `"${process.execPath}" "${bin}" service start --json; exit 0`],
				{
					cwd: m.home,
					env: { PATH: process.env.PATH, HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1" },
					encoding: "utf8",
				},
			);
			const pid = JSON.parse(shell.stdout).data.status.pid as number;
			track(pid, m);
			await new Promise((resolve) => setTimeout(resolve, 300));
			expect(alive(pid)).toBe(true);
			const ps = spawnSync("ps", ["-o", "pid=,pgid=,tty=", "-p", String(pid)], {
				encoding: "utf8",
			}).stdout.trim();
			const [, pgid, tty] = ps.split(/\s+/);
			// Detached: its own process group and no controlling terminal, so a terminal's hangup never reaches it.
			expect(pgid).toBe(String(pid));
			expect(tty).toMatch(/^\?\??$/);
			// Standard input is /dev/null: it holds nothing of the terminal.
			const stdin =
				process.platform === "linux"
					? spawnSync("readlink", [`/proc/${pid}/fd/0`], { encoding: "utf8" }).stdout
					: spawnSync("lsof", ["-p", String(pid), "-a", "-d", "0"], { encoding: "utf8" }).stdout;
			expect(stdin).toMatch(/\/dev\/null/);
			expect(JSON.parse(shipfr(["service", "status", "--json"], m.home, m).stdout).data.pid).toBe(
				pid,
			);
		},
	);

	it("is started in its own session with no stdin, its output to its log, from the data folder, and no window on Windows", () => {
		expect(serviceSpawnOptions(7, "/data", { HOME: "/home/dana" })).toStrictEqual({
			detached: true,
			windowsHide: true,
			stdio: ["ignore", 7, 7],
			cwd: "/data",
			env: { HOME: "/home/dana" },
		});
	});

	it.skipIf(process.platform !== "win32")(
		skipped(
			"on Windows, outlives the command that started it, with no window of its own",
			process.platform === "win32" ? undefined : "Windows' form of the test above",
		),
		async () => {
			const m = machine();
			const pid = JSON.parse(shipfr(["service", "start", "--json"], m.home, m).stdout).data.status
				.pid as number;
			track(pid, m);
			await new Promise((resolve) => setTimeout(resolve, 300));
			expect(alive(pid)).toBe(true);
			// A process with a console window of its own has a main window; a hidden or absent one, none (0).
			const window = spawnSync(
				"powershell.exe",
				["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${pid}).MainWindowHandle`],
				{ encoding: "utf8", windowsHide: true },
			).stdout.trim();
			expect(window).toBe("0");
			expect(JSON.parse(shipfr(["service", "status", "--json"], m.home, m).stdout).data.pid).toBe(
				pid,
			);
		},
	);
});
