import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { API_ROUTES, type Outcome, type ServiceStatus, type ShipfrApi } from "@shipfr/contracts";
import { createServiceFiles } from "@shipfr/store";
import { afterAll, describe, expect, it } from "vitest";
import { bindTestPort } from "../../../test/ports.ts";
import { skipped } from "../../../test/skips.ts";
import { removeFolder } from "../../../test/temp.ts";
import { type RunServiceResult, windowsAccount } from "../src/index.ts";
import { onTestPort } from "./listen.ts";

// ADR 0036, call 4-A: on Windows the service tells its owner's connections from another user's with netstat and
// tasklist. This makes a second local user on the machine (`New-LocalUser`, which needs an administrator: a CI
// runner's own user is one), starts a process as them (`Start-Process -Credential`) that asks a running service with
// the token and without, and expects both refused (403, reason owner) while the owner's requests are answered. The
// service asks `whoami` for its own account as it starts (`windowsAccount`), as a user's does. The
// spike that chose 4-A (SHIP-364.6, runs 48664815929 and 48670816267) saw the second user refused in 93 ms and the
// owner let in in 149 ms.
//
// Nothing here may hold the run open (the spike's runs hung after their last step): every process started is kept in
// a ledger by PID; the second user's process makes its two requests, reports and exits by itself; at the end every
// process of the ledger still running, and every process the second user runs, is named in the report and killed by
// PID. `owner-windows.json` in SHIPFR_TEST_REPORT's folder records each step as it happens and what still holds this
// worker when the file ends; a worker still alive a minute after that ends itself, so a hang fails within minutes.

const skip =
	process.platform === "win32"
		? undefined
		: "the second user is a Windows account made with New-LocalUser";

/** The test's bound: every step's own limit fits inside it. */
const TEST_MS = 180_000;
/** How long this worker may outlive the file before it ends itself. */
const WORKER_GRACE_MS = 60_000;

interface Ran {
	readonly code: number | string;
	readonly stdout: string;
	readonly stderr: string;
	readonly ms: number;
}

/** Every process the test started: its PID, program, and how it ended. */
const ledger: { pid: number | undefined; file: string; ended?: number | string }[] = [];

/** Kills `pid` and every process it started. */
function killTree(pid: number): void {
	spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
		stdio: "ignore",
		windowsHide: true,
		timeout: 10_000,
	});
}

/**
 * Runs `file` with standard input closed and answers by `timeoutMs` whatever happens: past it the process tree is
 * killed and the answer is `timeout`. It answers when the process exits (its pipes 2 s later at most), since a process
 * it started may hold them.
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
		let grace: NodeJS.Timeout | undefined;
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
			// Not once it has ended and only its pipes are awaited: another process can have its pid then.
			if (child.pid !== undefined && child.exitCode === null) killTree(child.pid);
			finish("timeout");
		}, timeoutMs);
		child.stdout?.setEncoding("utf8").on("data", (text: string) => {
			stdout += text;
		});
		child.stderr?.setEncoding("utf8").on("data", (text: string) => {
			stderr += text;
		});
		child.once("error", (error: NodeJS.ErrnoException) => finish(error.code ?? "error"));
		child.once("close", (code) => finish(code ?? "killed"));
		child.once("exit", (code) => {
			grace = setTimeout(() => finish(code ?? "killed"), 2000);
		});
	});
}

/**
 * Windows PowerShell running `script`, non-interactive, with nothing to confirm, and without PSModulePath: the
 * workflow's shell is PowerShell 7, whose module path 5.1 would inherit and then fail to load its own modules.
 */
function powershell(script: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<Ran> {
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

/** The PIDs `tasklist /fo csv /nh` lists (its second column). */
function pidsIn(text: string): Set<number> {
	return new Set(
		text
			.split(/\r?\n/)
			.map((line) => Number(line.split('","')[1]))
			.filter((pid) => Number.isInteger(pid) && pid > 0),
	);
}

/**
 * What the second user's process runs: two requests to the service, with the token and without, each on its own
 * connection, then both answers to the report port, and it exits. Its environment is its own user's, so every value is
 * in the text. It is too long for a command line `Start-Process -Credential` takes (CreateProcessWithLogonW's limit is
 * 1,024 characters: run 48684701281 failed with "The parameter is incorrect"), so the process is given `bootstrap`,
 * which reads this from the report port.
 */
function secondUserScript(service: number, report: number, token: string): string {
	const ask = (headers: string): string =>
		`$c = [Net.Sockets.TcpClient]::new('127.0.0.1', ${service}); $c.ReceiveTimeout = 15000; $s = $c.GetStream(); $w = [IO.StreamWriter]::new($s); $w.Write("GET /v1/service HTTP/1.1\`r\`nHost: 127.0.0.1:${service}\`r\`n${headers}Connection: close\`r\`n\`r\`n"); $w.Flush(); $out += [IO.StreamReader]::new($s).ReadToEnd() + "\`n=====\`n"; $c.Close()`;
	const tryAsk = (headers: string): string =>
		`try { ${ask(headers)} } catch { $out += "failed: $($_.Exception.Message)\`n=====\`n" }`;
	return [
		"$out = ''",
		tryAsk(`Authorization: Bearer ${token}\`r\`n`),
		tryAsk(""),
		`$b = [Net.Sockets.TcpClient]::new('127.0.0.1', ${report}); $bw = [IO.StreamWriter]::new($b.GetStream()); $bw.Write($out); $bw.Flush(); $b.Close()`,
	].join("; ");
}

/** The second user's command line: read the script from the report port's first connection, and run it. */
function bootstrap(report: number): string {
	return `$c = [Net.Sockets.TcpClient]::new('127.0.0.1', ${report}); $t = [IO.StreamReader]::new($c.GetStream()).ReadToEnd(); $c.Close(); Invoke-Expression $t`;
}

describe("the owner check on Windows (ADR 0036)", () => {
	const user = `shipfrown${randomBytes(3).toString("hex")}`;
	const report: Record<string, unknown> = { user, steps: [] };
	const servers: Server[] = [];
	const sockets: Socket[] = [];
	const folders: string[] = [];
	const running: Extract<RunServiceResult, { kind: "started" }>[] = [];

	/** Writes the report as it stands, so a run that stops anywhere leaves what it found. */
	const save = (): void => {
		const folder = process.env.SHIPFR_TEST_REPORT?.trim() ?? "";
		if (folder === "") return;
		const at = isAbsolute(folder) ? folder : join(import.meta.dirname, "..", "..", "..", folder);
		mkdirSync(at, { recursive: true });
		writeFileSync(join(at, "owner-windows.json"), `${JSON.stringify(report, null, 2)}\n`);
	};
	const note = (step: string, facts: unknown): void => {
		report[step] = facts;
		(report.steps as string[]).push(step);
		save();
	};

	afterAll(async () => {
		for (const service of running.splice(0)) {
			service.stop("asked");
			await service.stopped;
		}
		for (const socket of sockets) socket.destroy();
		// Not awaited: a connection nobody here holds must not keep the hook waiting.
		for (const server of servers) server.close();
		for (const folder of folders) await removeFolder(folder);
		if (skip !== undefined) return;
		await new Promise<void>((resolve) => setImmediate(resolve));
		note("afterAll", {
			resources: process.getActiveResourcesInfo(),
			ledger,
			at: new Date().toISOString(),
		});
		// A worker still alive a minute after its file has something holding it: it says what, and ends itself, so the
		// run fails now rather than at the workflow's timeout. A worker that exits as it should never gets here.
		setTimeout(() => {
			note("workerStillAlive", {
				resources: process.getActiveResourcesInfo(),
				at: new Date().toISOString(),
			});
			process.kill(process.pid);
		}, WORKER_GRACE_MS).unref();
	});

	it.skipIf(skip !== undefined)(
		skipped(
			"refuses a second user's requests, token or not (403, reason owner), and answers the owner's",
			skip,
		),
		{ timeout: TEST_MS },
		async () => {
			note("owner", await windowsAccount());

			// A running service with the real check; every API method only says it ran.
			const ran: string[] = [];
			const api = Object.fromEntries(
				Object.keys(API_ROUTES).map((name) => [
					name,
					async (): Promise<Outcome<string>> => {
						ran.push(name);
						return { ok: true, value: name, warnings: [] };
					},
				]),
			) as unknown as ShipfrApi;
			const root = mkdtempSync(join(tmpdir(), "shipfr-owner-windows-"));
			folders.push(root);
			const files = createServiceFiles(join(root, "data"));
			const result = await onTestPort({
				api,
				files,
				idleMs: 300_000,
				version: "0.2.0-pre.1",
				pid: process.pid,
			});
			if (result.kind !== "started") throw new Error(result.kind);
			running.push(result);
			expect(result.status.owner_check).toBe("enforced");
			const port = Number(new URL(result.status.address ?? "").port);
			const token = (await files.read()).record?.token ?? "";
			note("service", { port, owner_check: result.status.owner_check });

			// The owner, with the token and without: answered, and the page is the owner's.
			const base = `http://127.0.0.1:${port}/v1/service`;
			const mine = await fetch(base, { headers: { authorization: `Bearer ${token}` } });
			const page = await fetch(base);
			const local = ((await page.json()) as { value: ServiceStatus }).value.local;
			note("ownerAnswers", { token: mine.status, page: page.status, local });
			expect([mine.status, page.status, local]).toStrictEqual([200, 200, true]);
			ran.length = 0;

			// The report port: its first connection is given the script, its second brings what the service answered.
			let script = "";
			let connections = 0;
			let reported = (_text: string): void => undefined;
			const answers = new Promise<string>((resolve) => {
				reported = resolve;
			});
			const { server: back, port: backPort } = await bindTestPort(
				(candidate) =>
					new Promise<{ server: Server; port: number } | undefined>((resolve, reject) => {
						const listener = createServer((socket) => {
							sockets.push(socket);
							connections += 1;
							if (connections === 1) {
								socket.end(script);
								return;
							}
							let text = "";
							socket.setEncoding("utf8");
							socket.on("data", (chunk: string) => {
								text += chunk;
							});
							socket.once("end", () => reported(text));
						});
						listener.once("error", (error: NodeJS.ErrnoException) =>
							error.code === "EADDRINUSE" ? resolve(undefined) : reject(error),
						);
						listener.listen(candidate, "127.0.0.1", () =>
							resolve({ server: listener, port: candidate }),
						);
					}),
			);
			servers.push(back);

			// The second user: a password of 14 characters at most (net user asks to confirm a longer one), with upper,
			// lower, digit and symbol for the password policy. It is never written to the report.
			const password = `Sp1!${randomBytes(8).toString("base64url").slice(0, 10)}`;
			const scrub = (text: string): string =>
				text.split(password).join("<password>").split(token).join("<token>").slice(0, 2000);
			const said = (r: Ran): Record<string, unknown> => ({
				code: r.code,
				ms: r.ms,
				stdout: scrub(r.stdout.trim()),
				stderr: scrub(r.stderr.trim()),
			});
			script = secondUserScript(port, backPort, token);
			note("commandLine", { script: script.length, bootstrap: bootstrap(backPort).length });
			const env = {
				...process.env,
				SHIPFR_OTHER_USER: user,
				SHIPFR_OTHER_PW: password,
				SHIPFR_OTHER_SCRIPT: bootstrap(backPort),
			};
			const secure =
				"([System.Net.NetworkCredential]::new('', $env:SHIPFR_OTHER_PW).SecurePassword)";
			let second: number | undefined;
			let text: string | undefined;
			try {
				const made = await powershell(
					`New-LocalUser -Name $env:SHIPFR_OTHER_USER -Password ${secure} -AccountNeverExpires -PasswordNeverExpires | Out-Null; 'made'`,
					env,
					30_000,
				);
				note("createUser", said(made));
				expect(made.code, JSON.stringify(said(made))).toBe(0);
				// Secondary Logon, which Start-Process -Credential needs: started without waiting on it.
				note("seclogon", said(await run("sc.exe", ["start", "seclogon"], { timeoutMs: 10_000 })));
				// The launcher and the answers are waited for together: the test goes on once the second user has
				// reported, however long the launcher itself takes (the spike's took 20 s), and each is timed.
				const launched = performance.now();
				const [started, answered] = await Promise.all([
					powershell(
						`$cred = [pscredential]::new($env:COMPUTERNAME + '\\' + $env:SHIPFR_OTHER_USER, ${secure}); $p = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe') -ArgumentList @('-NoProfile', '-NonInteractive', '-Command', $env:SHIPFR_OTHER_SCRIPT) -Credential $cred -WorkingDirectory $env:SystemRoot -WindowStyle Hidden -PassThru; "pid=$($p.Id)"`,
						env,
						60_000,
					),
					Promise.race([
						answers.then((said) => ({ said, ms: Math.round(performance.now() - launched) })),
						new Promise<undefined>((resolve) =>
							setTimeout(() => resolve(undefined), 90_000).unref(),
						),
					]),
				]);
				note("startSecond", said(started));
				second = Number(/pid=(\d+)/.exec(started.stdout)?.[1] ?? Number.NaN) || undefined;
				text = answered?.said;
				note("secondAnswers", {
					ms: answered?.ms ?? null,
					text: text === undefined ? null : scrub(text),
				});
			} finally {
				// The second user's process has exited by itself once it reported. Anything left (of the ledger, the
				// second process, or anything else the second user runs, its console host included) is named, then
				// killed by PID, before the user is removed.
				const all = await run("tasklist", ["/fo", "csv", "/nh"], { timeoutMs: 15_000 });
				const theirs = await run(
					"tasklist",
					["/fi", `USERNAME eq ${process.env.COMPUTERNAME ?? ""}\\${user}`, "/fo", "csv", "/nh"],
					{ timeoutMs: 15_000 },
				);
				const listedNow = pidsIn(all.stdout);
				// A process of the ledger that hasn't ended (not the listing itself, which lists itself). The second is among
				// `theirs` while it runs: once it ended, its pid can be another process's.
				const mineLeft = ledger
					.filter((started) => started.ended === undefined)
					.map((started) => started.pid)
					.filter((pid): pid is number => pid !== undefined && listedNow.has(pid));
				const theirsLeft = [...pidsIn(theirs.stdout)];
				for (const pid of new Set([...mineLeft, ...theirsLeft])) killTree(pid);
				const removed = await powershell(
					"Remove-LocalUser -Name $env:SHIPFR_OTHER_USER; 'removed'",
					env,
					20_000,
				);
				note("cleanup", {
					second: second ?? null,
					stillRunning: mineLeft,
					theirs: scrub(theirs.stdout.trim()),
					user: removed.code,
					...(removed.code === 0
						? {}
						: {
								userNet: (await run("net", ["user", user, "/delete"], { timeoutMs: 15_000 })).code,
							}),
				});
			}

			// Both of the second user's requests were refused as another user's, and neither reached the API.
			expect(second, "Start-Process -Credential gave no PID").toBeTypeOf("number");
			expect(text, "the second user's process never reported").toBeTypeOf("string");
			const [withToken = "", without = ""] = (text ?? "").split("\n=====\n");
			for (const answer of [withToken, without]) {
				expect(answer).toMatch(/^HTTP\/1\.1 403 /);
				expect(answer).toContain('"reason":"owner"');
			}
			expect(ran).toStrictEqual([]);
		},
	);
});
