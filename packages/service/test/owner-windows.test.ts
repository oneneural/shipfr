import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { isAbsolute, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bindTestPort } from "../../../test/ports.ts";
import { skipped } from "../../../test/skips.ts";

// SHIP-364.6's spike (ADR 0036, call 4): can `netstat -ano` and `tasklist` tell a second Windows user's connection from
// the owner's, within the owner check's 2 s? It makes a second local user on the runner (`net user`, which needs an
// administrator: the runner's own user is one), starts a process as that user (`Start-Process -Credential`, else a
// scheduled task) that connects to a listener here, and looks up both ends the way the owner check would. It writes
// what it found, the method and the timings, to `owner-windows-spike.json` in SHIPFR_TEST_REPORT's folder.

const BUDGET_MS = 2000;

function why(): string | undefined {
	if (process.platform !== "win32")
		return "the second user is a Windows account made with net user";
	return undefined;
}
const skip = why();

interface Ran {
	readonly code: number | string;
	readonly stdout: string;
	readonly stderr: string;
	readonly ms: number;
}

function run(
	file: string,
	args: readonly string[],
	env: NodeJS.ProcessEnv = process.env,
	timeout = 30_000,
): Promise<Ran> {
	const start = performance.now();
	return new Promise((resolve) => {
		execFile(
			file,
			args,
			{ env, timeout, encoding: "utf8", windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
			(error, stdout, stderr) => {
				const code = error === null ? 0 : ((error as { code?: number | string }).code ?? "error");
				resolve({ code, stdout, stderr, ms: Math.round(performance.now() - start) });
			},
		);
	});
}

/** The PID netstat gives the TCP socket whose local end is `local` and remote end `remote` (`127.0.0.1:4300`). */
function netstatPid(text: string, local: string, remote: string): number | undefined {
	for (const line of text.split(/\r?\n/)) {
		const [proto, from, to, ...rest] = line.trim().split(/\s+/);
		if (proto !== "TCP" || from !== local || to !== remote) continue;
		const pid = rest.at(-1);
		if (pid !== undefined && /^\d+$/.test(pid)) return Number(pid);
	}
	return undefined;
}

/** Whether `tasklist /fo csv /nh` lists the process `pid` (its second column). */
function listed(text: string, pid: number): boolean {
	return text.split(/\r?\n/).some((line) => line.split('","')[1] === String(pid));
}

/** One lookup as the owner check would make it: netstat for the peer's PID, then tasklist by that PID and the owner. */
async function lookUp(
	peerPort: number,
	servicePort: number,
	owner: string,
): Promise<Record<string, unknown> & { pid?: number; owner: boolean; ms: number }> {
	const start = performance.now();
	const netstat = await run("netstat", ["-ano", "-p", "TCP"]);
	const pid = netstatPid(netstat.stdout, `127.0.0.1:${peerPort}`, `127.0.0.1:${servicePort}`);
	if (pid === undefined) {
		return {
			owner: false,
			ms: Math.round(performance.now() - start),
			netstat: { code: netstat.code, ms: netstat.ms, rows: netstat.stdout.split("\n").length },
		};
	}
	const tasklist = await run("tasklist", [
		"/fi",
		`PID eq ${pid}`,
		"/fi",
		`USERNAME eq ${owner}`,
		"/fo",
		"csv",
		"/nh",
	]);
	return {
		pid,
		owner: listed(tasklist.stdout, pid),
		ms: Math.round(performance.now() - start),
		netstat: { code: netstat.code, ms: netstat.ms, rows: netstat.stdout.split("\n").length },
		tasklist: {
			code: tasklist.code,
			ms: tasklist.ms,
			stdout: tasklist.stdout.trim().slice(0, 400),
		},
	};
}

// The second user's process: connect to the listener and hold the connection open.
const HOLD = (port: number): string =>
	`$c = [Net.Sockets.TcpClient]::new('127.0.0.1', ${port}); Start-Sleep -Seconds 40; $c.Close()`;

// Starts HOLD as the second user and prints `method=<A|B>` (and why A failed). The password comes in SPIKE_PW.
const START_AS_SECOND = `
$ErrorActionPreference = 'Stop'
$ps = Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'
$account = "$env:COMPUTERNAME\\$env:SPIKE_USER"
$secure = ConvertTo-SecureString $env:SPIKE_PW -AsPlainText -Force
try {
  try { Start-Service seclogon } catch { "seclogon=$($_.Exception.Message)" }
  $cred = [pscredential]::new($account, $secure)
  $p = Start-Process -FilePath $ps -ArgumentList @('-NoProfile', '-NonInteractive', '-Command', $env:SPIKE_HOLD) -Credential $cred -WorkingDirectory $env:SystemRoot -WindowStyle Hidden -PassThru
  "method=A pid=$($p.Id)"
} catch {
  "a_failed=$($_.Exception.Message)"
  # Batch logon (a scheduled task with a password) is granted to Performance Log Users by default.
  Add-LocalGroupMember -SID 'S-1-5-32-559' -Member $env:SPIKE_USER
  $action = New-ScheduledTaskAction -Execute $ps -Argument "-NoProfile -NonInteractive -Command $env:SPIKE_HOLD"
  Register-ScheduledTask -TaskName $env:SPIKE_TASK -Action $action -User $account -Password $env:SPIKE_PW -RunLevel Limited -Force | Out-Null
  Start-ScheduledTask -TaskName $env:SPIKE_TASK
  "method=B"
}
`;

describe("the owner check's spike on Windows (SHIP-364.6, ADR 0036 call 4)", () => {
	const user = `shipfrspk${randomBytes(3).toString("hex")}`;
	const task = `ShipFR spike ${user}`;
	const report: Record<string, unknown> = { user };
	const servers: Server[] = [];
	const sockets: Socket[] = [];

	afterAll(async () => {
		for (const socket of sockets) socket.destroy();
		for (const server of servers) await new Promise((resolve) => server.close(resolve));
		if (skip !== undefined) return;
		const folder = process.env.SHIPFR_TEST_REPORT?.trim() ?? "";
		if (folder === "") return;
		const at = isAbsolute(folder) ? folder : join(import.meta.dirname, "..", "..", "..", folder);
		mkdirSync(at, { recursive: true });
		writeFileSync(join(at, "owner-windows-spike.json"), `${JSON.stringify(report, null, 2)}\n`);
	}, 60_000);

	it.skipIf(skip !== undefined)(
		skipped("tells a second user's connection from the owner's within 2 s", skip),
		{ timeout: 90_000 },
		async () => {
			const owner = `${process.env.USERDOMAIN ?? ""}\\${process.env.USERNAME ?? ""}`;
			report.owner = owner;
			report.whoami = (await run("whoami", [])).stdout.trim();

			// The listener, and each connection's peer port as it arrives.
			const arrived: Socket[] = [];
			let notify = (): void => undefined;
			const { server, port } = await bindTestPort(
				(candidate) =>
					new Promise<{ server: Server; port: number } | undefined>((resolve, reject) => {
						const listener = createServer((socket) => {
							arrived.push(socket);
							sockets.push(socket);
							notify();
						});
						listener.once("error", (error: NodeJS.ErrnoException) =>
							error.code === "EADDRINUSE" ? resolve(undefined) : reject(error),
						);
						listener.listen(candidate, "127.0.0.1", () =>
							resolve({ server: listener, port: candidate }),
						);
					}),
			);
			servers.push(server);
			const next = (): Promise<Socket> =>
				new Promise((resolve, reject) => {
					const count = arrived.length;
					const timer = setTimeout(() => reject(new Error("no connection within 45 s")), 45_000);
					notify = () => {
						if (arrived.length > count) {
							clearTimeout(timer);
							resolve(arrived[arrived.length - 1] as Socket);
						}
					};
				});

			// The owner's own connection.
			const ownerArrives = next();
			const mine = createConnection(port, "127.0.0.1");
			sockets.push(mine);
			const ownerSide = await ownerArrives;
			const ownerLookup = await lookUp(ownerSide.remotePort ?? 0, port, owner);
			report.ownerLookup = ownerLookup;

			// The second user, and its connection. The user and the task go in the finally, whatever happened; the
			// password is never written to the report (each output is scrubbed of it too).
			const password = `Sp1!${randomBytes(12).toString("base64url")}`;
			const scrub = (text: string): string => text.split(password).join("<password>");
			let otherLookup: Awaited<ReturnType<typeof lookUp>> | undefined;
			try {
				report.netUserAdd = (await run("net", ["user", user, password, "/add"])).code;
				const otherArrives = next();
				const started = await run(
					"powershell.exe",
					["-NoProfile", "-NonInteractive", "-Command", START_AS_SECOND],
					{
						...process.env,
						SPIKE_USER: user,
						SPIKE_PW: password,
						SPIKE_TASK: task,
						SPIKE_HOLD: HOLD(port),
					},
					60_000,
				);
				report.start = {
					code: started.code,
					ms: started.ms,
					stdout: scrub(started.stdout.trim()),
					stderr: scrub(started.stderr.trim()).slice(0, 2000),
				};
				const otherSide = await otherArrives;
				otherLookup = await lookUp(otherSide.remotePort ?? 0, port, owner);
				report.otherLookup = otherLookup;
				if (otherLookup.pid !== undefined) {
					// The same PID without the user filter: proves the PID was right and only the user differs.
					const any = await run("tasklist", [
						"/fi",
						`PID eq ${otherLookup.pid}`,
						"/v",
						"/fo",
						"csv",
						"/nh",
					]);
					report.otherProcess = scrub(any.stdout.trim()).slice(0, 600);
				}
			} finally {
				report.cleanup = {
					task: (await run("schtasks", ["/delete", "/tn", task, "/f"])).code,
					user: (await run("net", ["user", user, "/delete"])).code,
				};
			}

			expect(ownerLookup).toMatchObject({ pid: process.pid, owner: true });
			if (otherLookup === undefined) throw new Error("the second user's connection never arrived");
			expect(otherLookup.pid).toBeTypeOf("number");
			expect(otherLookup.pid).not.toBe(process.pid);
			expect(otherLookup.owner).toBe(false);
			expect(report.otherProcess).toContain(`"${otherLookup.pid}"`);
			expect(ownerLookup.ms).toBeLessThan(BUDGET_MS);
			expect(otherLookup.ms).toBeLessThan(BUDGET_MS);
		},
	);
});
