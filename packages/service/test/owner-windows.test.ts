import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { isAbsolute, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bindTestPort } from "../../../test/ports.ts";
import { skipped } from "../../../test/skips.ts";

// SHIP-364.6's spike (ADR 0036, call 4): can `netstat -ano` and `tasklist` tell a second Windows user's connection from
// the owner's, within the owner check's 2 s? It makes a second local user on the runner (`New-LocalUser`, which needs
// an administrator: the runner's own user is one), starts a process as that user (`Start-Process -Credential`, else a
// scheduled task) that connects to a listener here, and looks up both ends the way the owner check would.
//
// It writes `owner-windows-spike.json` in SHIPFR_TEST_REPORT's folder after every step, so a run that stops anywhere
// still says how far it got. Every process it starts has its standard input closed (nothing can wait on a prompt), a
// hard time limit after which its whole tree is killed (`taskkill /T /F`), and its output pipes let go, so no
// grandchild holding them can keep the test or the worker alive. The second user's process and the user itself are
// removed in a `finally`. The password never reaches the report.

const BUDGET_MS = 2000;
/** The whole test's bound: the sum of its steps' own limits stays below it. */
const TEST_MS = 240_000;

const skip =
	process.platform === "win32"
		? undefined
		: "the second user is a Windows account made with New-LocalUser";

interface Ran {
	readonly code: number | string;
	readonly stdout: string;
	readonly stderr: string;
	readonly ms: number;
}

/** Every process the spike started, in order: its PID, program, and how it ended, for the report. */
const ledger: { pid: number | undefined; file: string; ended?: number | string }[] = [];

/** Kills `pid` and every process it started. */
function killTree(pid: number | undefined): void {
	if (pid === undefined) return;
	spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
		stdio: "ignore",
		windowsHide: true,
		timeout: 10_000,
	});
}

/**
 * Runs `file` with standard input closed, and answers by `timeoutMs` whatever happens: past it the process tree is
 * killed and the answer is `timeout`. It answers when the process exits, not when its pipes close, since a grandchild
 * may keep them open; what was read by then is what it said.
 */
function run(
	file: string,
	args: readonly string[],
	{ env = process.env, timeoutMs = 20_000 }: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<Ran> {
	const start = performance.now();
	return new Promise((resolve) => {
		let stdout = "";
		let stderr = "";
		let done = false;
		const child = spawn(file, args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
		const entry: (typeof ledger)[number] = { pid: child.pid, file };
		ledger.push(entry);
		const finish = (code: number | string): void => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			clearTimeout(grace);
			child.stdout?.destroy();
			child.stderr?.destroy();
			entry.ended = code;
			resolve({ code, stdout, stderr, ms: Math.round(performance.now() - start) });
		};
		const timer = setTimeout(() => {
			killTree(child.pid);
			finish("timeout");
		}, timeoutMs);
		let grace: NodeJS.Timeout | undefined;
		child.stdout?.setEncoding("utf8").on("data", (text: string) => {
			stdout += text;
		});
		child.stderr?.setEncoding("utf8").on("data", (text: string) => {
			stderr += text;
		});
		child.once("error", (error: NodeJS.ErrnoException) => finish(error.code ?? "error"));
		child.once("close", (code) => finish(code ?? "killed"));
		// The process is gone but something still holds its pipes: answer soon with what was read.
		child.once("exit", (code) => {
			grace = setTimeout(() => finish(code ?? "killed"), 2000);
		});
	});
}

/** PowerShell running `script`, non-interactive, nothing to confirm. */
function powershell(script: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<Ran> {
	// The workflow's step runs in PowerShell 7, whose PSModulePath Windows PowerShell 5.1 would inherit and then fail
	// to load its own modules (ConvertTo-SecureString, New-LocalUser, Start-Process): without it, 5.1 uses its own.
	const own = Object.fromEntries(
		Object.entries(env).filter(([name]) => name.toLowerCase() !== "psmodulepath"),
	);
	return run(
		"powershell.exe",
		[
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			`$ErrorActionPreference = 'Stop'; $ConfirmPreference = 'None'; $ProgressPreference = 'SilentlyContinue'; ${script}`,
		],
		{ env: own, timeoutMs },
	);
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

interface Lookup {
	readonly pid?: number;
	readonly owner: boolean;
	readonly ms: number;
	readonly [fact: string]: unknown;
}

/** One lookup as the owner check would make it: netstat for the peer's PID, then tasklist by that PID and the owner. */
async function lookUp(peerPort: number, servicePort: number, owner: string): Promise<Lookup> {
	const start = performance.now();
	const netstat = await run("netstat", ["-ano", "-p", "TCP"], { timeoutMs: 10_000 });
	const pid = netstatPid(netstat.stdout, `127.0.0.1:${peerPort}`, `127.0.0.1:${servicePort}`);
	const rows = { code: netstat.code, ms: netstat.ms, rows: netstat.stdout.split("\n").length };
	if (pid === undefined) {
		return { owner: false, ms: Math.round(performance.now() - start), netstat: rows };
	}
	const tasklist = await run(
		"tasklist",
		["/fi", `PID eq ${pid}`, "/fi", `USERNAME eq ${owner}`, "/fo", "csv", "/nh"],
		{ timeoutMs: 10_000 },
	);
	return {
		pid,
		owner: listed(tasklist.stdout, pid),
		ms: Math.round(performance.now() - start),
		netstat: rows,
		tasklist: {
			code: tasklist.code,
			ms: tasklist.ms,
			stdout: tasklist.stdout.trim().slice(0, 400),
		},
	};
}

/** The second user's process: connect to the listener and hold the connection open a while. */
const HOLD = (port: number): string =>
	`$c = [Net.Sockets.TcpClient]::new('127.0.0.1', ${port}); Start-Sleep -Seconds 25; $c.Close()`;

describe("the owner check's spike on Windows (SHIP-364.6, ADR 0036 call 4)", () => {
	const user = `shipfrspk${randomBytes(3).toString("hex")}`;
	const task = `ShipFR spike ${user}`;
	const report: Record<string, unknown> = { user, steps: [] };
	const servers: Server[] = [];
	const sockets: Socket[] = [];

	/** Writes the report as it stands, so a run that stops anywhere leaves what it found. */
	const save = (): void => {
		const folder = process.env.SHIPFR_TEST_REPORT?.trim() ?? "";
		if (folder === "") return;
		const at = isAbsolute(folder) ? folder : join(import.meta.dirname, "..", "..", "..", folder);
		mkdirSync(at, { recursive: true });
		writeFileSync(join(at, "owner-windows-spike.json"), `${JSON.stringify(report, null, 2)}\n`);
	};
	/** Records one step's facts and saves. */
	const note = (step: string, facts: unknown): void => {
		report[step] = facts;
		(report.steps as string[]).push(step);
		save();
	};

	afterAll(async () => {
		for (const socket of sockets) socket.destroy();
		// Not awaited: a connection nobody here holds must not keep the hook waiting.
		for (const server of servers) server.close();
		if (skip !== undefined) return;
		await new Promise<void>((resolve) => setImmediate(resolve));
		// What still keeps this worker's event loop alive once the file is done: a run that never ends says why here.
		note("afterAll", {
			resources: process.getActiveResourcesInfo(),
			ledger,
			at: new Date().toISOString(),
		});
	});

	it.skipIf(skip !== undefined)(
		skipped("tells a second user's connection from the owner's within 2 s", skip),
		{ timeout: TEST_MS },
		async () => {
			const owner = `${process.env.USERDOMAIN ?? ""}\\${process.env.USERNAME ?? ""}`;
			note("owner", owner);
			note("whoami", (await run("whoami", [], { timeoutMs: 10_000 })).stdout.trim());

			// The listener, and each connection as it arrives.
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
			note("port", port);
			/** The next connection to arrive, or undefined after `ms`. */
			const next = (ms: number): Promise<Socket | undefined> =>
				new Promise((resolve) => {
					const count = arrived.length;
					const timer = setTimeout(() => resolve(undefined), ms);
					notify = () => {
						if (arrived.length > count) {
							clearTimeout(timer);
							resolve(arrived[arrived.length - 1]);
						}
					};
				});

			// The owner's own connection.
			const ownerArrives = next(10_000);
			const mine = createConnection(port, "127.0.0.1");
			sockets.push(mine);
			const ownerSide = await ownerArrives;
			if (ownerSide === undefined) throw new Error("the owner's own connection never arrived");
			const ownerLookup = await lookUp(ownerSide.remotePort ?? 0, port, owner);
			note("ownerLookup", ownerLookup);

			// The second user. 14 characters at most: `net user` asks to confirm a longer one, and New-LocalUser keeps the
			// same limit clear of any prompt. Upper, lower, digit and symbol, for the password policy.
			const password = `Sp1!${randomBytes(8).toString("base64url").slice(0, 10)}`;
			const scrub = (text: string): string =>
				text.split(password).join("<password>").slice(0, 2000);
			const said = (ran: Ran): Record<string, unknown> => ({
				code: ran.code,
				ms: ran.ms,
				stdout: scrub(ran.stdout.trim()),
				stderr: scrub(ran.stderr.trim()),
			});
			const env = {
				...process.env,
				SPIKE_USER: user,
				SPIKE_PW: password,
				SPIKE_TASK: task,
				SPIKE_HOLD: HOLD(port),
			};
			const account = "$env:COMPUTERNAME + '\\' + $env:SPIKE_USER";
			// .NET alone, so no module has to load for it.
			const secure = "([System.Net.NetworkCredential]::new('', $env:SPIKE_PW).SecurePassword)";
			const ps = "(Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe')";
			let holder: number | undefined;
			let otherLookup: Lookup | undefined;
			try {
				note(
					"powershell",
					said(await powershell(`"$($PSVersionTable.PSVersion) | $env:PSModulePath"`, env, 15_000)),
				);
				const made = await powershell(
					`New-LocalUser -Name $env:SPIKE_USER -Password ${secure} -AccountNeverExpires -PasswordNeverExpires | Out-Null; 'made'`,
					env,
					20_000,
				);
				note("createUser", said(made));
				if (made.code !== 0) {
					// No prompt at 14 characters, and standard input is closed anyway.
					note(
						"createUserNet",
						said(await run("net", ["user", user, password, "/add"], { timeoutMs: 20_000 })),
					);
				}
				// Secondary Logon, which Start-Process -Credential needs: started without waiting on it.
				note(
					"seclogonConfig",
					said(
						await run("sc.exe", ["config", "seclogon", "start=", "demand"], { timeoutMs: 10_000 }),
					),
				);
				note(
					"seclogonStart",
					said(await run("sc.exe", ["start", "seclogon"], { timeoutMs: 10_000 })),
				);
				const otherArrives = next(75_000);
				const a = await powershell(
					`$cred = [pscredential]::new(${account}, ${secure}); $p = Start-Process -FilePath ${ps} -ArgumentList @('-NoProfile', '-NonInteractive', '-Command', $env:SPIKE_HOLD) -Credential $cred -WorkingDirectory $env:SystemRoot -WindowStyle Hidden -PassThru; "pid=$($p.Id)"`,
					env,
					25_000,
				);
				note("methodA", said(a));
				holder = Number(/pid=(\d+)/.exec(a.stdout)?.[1] ?? Number.NaN) || undefined;
				if (holder === undefined) {
					// Batch logon (a scheduled task with a password) is granted to Performance Log Users by default.
					const b = await powershell(
						`Add-LocalGroupMember -SID 'S-1-5-32-559' -Member $env:SPIKE_USER; $action = New-ScheduledTaskAction -Execute ${ps} -Argument ('-NoProfile -NonInteractive -Command ' + $env:SPIKE_HOLD); Register-ScheduledTask -TaskName $env:SPIKE_TASK -Action $action -User (${account}) -Password $env:SPIKE_PW -RunLevel Limited -Force | Out-Null; Start-ScheduledTask -TaskName $env:SPIKE_TASK; 'started'`,
						env,
						25_000,
					);
					note("methodB", said(b));
				}
				const otherSide = await otherArrives;
				note("otherArrived", otherSide !== undefined);
				if (otherSide !== undefined) {
					otherLookup = await lookUp(otherSide.remotePort ?? 0, port, owner);
					note("otherLookup", otherLookup);
					if (otherLookup.pid !== undefined) {
						// The same PID without the user filter: proves the PID was right and only the user differs.
						const any = await run(
							"tasklist",
							["/fi", `PID eq ${otherLookup.pid}`, "/v", "/fo", "csv", "/nh"],
							{ timeoutMs: 10_000 },
						);
						note("otherProcess", scrub(any.stdout.trim()).slice(0, 600));
					}
				}
			} finally {
				note("bodyEnd", { holder, other: otherLookup?.pid, at: new Date().toISOString() });
				killTree(holder);
				killTree(otherLookup?.pid);
				// Whether each process the spike started, or the second user's, still runs after the kills.
				const pids = [
					...new Set(
						[...ledger.map((started) => started.pid), holder, otherLookup?.pid].filter(
							(pid): pid is number => pid !== undefined,
						),
					),
				];
				const listing = await run("tasklist", ["/fo", "csv", "/nh"], { timeoutMs: 10_000 });
				note(
					"stillRunning",
					pids.filter((pid) => listed(listing.stdout, pid)),
				);
				const removed = await powershell(
					"Remove-LocalUser -Name $env:SPIKE_USER; 'removed'",
					env,
					15_000,
				);
				note("cleanup", {
					task: (await run("schtasks", ["/delete", "/tn", task, "/f"], { timeoutMs: 15_000 })).code,
					user: removed.code,
					...(removed.code === 0
						? {}
						: {
								userNet: (await run("net", ["user", user, "/delete"], { timeoutMs: 15_000 })).code,
							}),
				});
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
