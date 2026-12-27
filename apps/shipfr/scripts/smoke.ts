// Installs a shipfr tarball the way a person would and runs the Read journey, the service and MCP on it:
// `pnpm release:smoke [path/to/shipfr-<version>.tgz]` (default: the one `pnpm release:pack` wrote).
// Needs only Node and npm, so it also checks a tarball downloaded from a release. Everything happens in a new
// temporary folder: npm prefix, npm cache, HOME and SHIPFR_HOME. The registry is a dead local address and npm runs
// offline, so the install fails if it needs anything beyond the tarball. The whole run, the journey helper at its end
// included (journey.ts), happens with outbound network denied but loopback (SHIP-13.7): it runs itself again inside
// macOS's sandbox-exec, or on Linux in a network namespace of its own (unshare) where only loopback is up and the
// local resolvers' sockets are hidden. On Windows, run as an administrator, Windows Firewall blocks outbound
// connections for the programs the run starts (windowsSandbox below); Windows' own forms of the POSIX-only checks are
// marked where they are.
import { type SpawnSyncReturns, spawn, spawnSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { lookup } from "node:dns/promises";
import {
	appendFileSync,
	closeSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { type AddressInfo, connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, relative, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { compileCacheFolder } from "../src/compile-cache.ts";
import { nodeWords, unsupportedNodeLine } from "../src/node-version.ts";
import { installedLayout, npmCommand, runnable, system32, windowsEnv } from "./installed.ts";
import { PACKAGE_NAME } from "./npm-package.ts";
import { offlineNpmEnv, packedTarball } from "./offline-install.ts";
import { cachedOldNodes, reportsNode } from "./old-node.ts";
import { turn } from "./turn.ts";

const windows = process.platform === "win32";
// The service's port in the smoke test, kept for it in the workspace's test/ports.ts (no other test binds it).
// SHIPFR_SMOKE_PORT moves it, so two checkouts can run the smoke test at once. On Windows, without it, the first port
// from 4390 that Windows hasn't reserved (Hyper-V and others exclude ranges, where a bind fails with EACCES).
const SERVICE_PORT = process.env.SHIPFR_SMOKE_PORT ?? (windows ? windowsPort(4390) : "4390");
const app = fileURLToPath(new URL("..", import.meta.url));

// Outbound network denied, loopback allowed: the profile sandbox-exec runs the smoke test under on macOS.
const DENY_NETWORK =
	'(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))';
// Set in the run inside the sandbox to how the network is denied; "none" when it couldn't be (Linux without unshare).
const DENIED = "SHIPFR_SMOKE_NETWORK_DENIED";
// On Linux, the folders of local resolvers' Unix sockets (systemd-resolved, nscd). A network namespace doesn't cut a
// Unix socket, so a name lookup through one would reach the daemon in the host's namespace and go out from there. The
// smoke test hides each that exists under an empty tmpfs in a mount namespace of its own (SHIP-319).
const RESOLVER_SOCKETS = ["/run/systemd/resolve", "/run/nscd"];
// Brings loopback up, hides the resolver sockets, then runs the smoke test: the shell inside unshare.
const LINUX_SANDBOX = [
	"ip link set lo up || exit 1",
	`for dir in ${RESOLVER_SOCKETS.join(" ")}; do`,
	'\tif [ -d "$dir" ] && ! mount -t tmpfs -o mode=0755 tmpfs "$dir"; then',
	'\t\techo "smoke: FAILED: could not hide $dir in the sandbox" >&2; exit 1',
	"\tfi",
	"done",
	'exec "$@"',
].join("\n");

/** Runs this script again with outbound network denied and exits with its code, unless this is that run. */
function denyNetwork(): string {
	const inside = process.env[DENIED];
	if (inside !== undefined) return inside;
	const self = [process.execPath, fileURLToPath(import.meta.url), ...process.argv.slice(2)];
	if (windows) return windowsSandbox(self);
	let wrapper: { how: string; command: string; args: string[] } | undefined;
	if (process.platform === "darwin")
		wrapper = {
			how: "sandbox-exec",
			command: "/usr/bin/sandbox-exec",
			args: ["-p", DENY_NETWORK, ...self],
		};
	else if (
		process.platform === "linux" &&
		spawnSync("unshare", ["--user", "--map-root-user", "--net", "--mount", "true"]).status === 0
	)
		wrapper = {
			how: "unshare",
			command: "unshare",
			args: [
				"--user",
				"--map-root-user",
				"--net",
				"--mount",
				"sh",
				"-c",
				LINUX_SANDBOX,
				"sh",
				...self,
			],
		};
	if (wrapper === undefined) {
		process.stdout.write(
			`smoke: outbound network NOT denied: no sandbox on ${process.platform} (on Linux, unshare needs unprivileged user namespaces)\n`,
		);
		return "none";
	}
	const inner = spawnSync(wrapper.command, wrapper.args, {
		stdio: "inherit",
		env: { ...process.env, [DENIED]: wrapper.how },
	});
	if (inner.error !== undefined) {
		process.stderr.write(
			`smoke: FAILED: could not run ${wrapper.command}: ${inner.error.message}\n`,
		);
		process.exit(1);
	}
	process.exit(inner.status ?? 1);
}

/** The first line a program said, or its exit, for a message. */
function firstLine(run: {
	error?: Error;
	status: number | null;
	stdout?: string;
	stderr?: string;
}): string {
	return (
		`${run.error?.message ?? ""}\n${run.stdout ?? ""}\n${run.stderr ?? ""}`
			.split(/\r?\n/)
			.map((line) => line.trim())
			.find((line) => line !== "") ?? `exit ${run.status}`
	);
}

/**
 * Windows' netsh with these arguments, bounded. They go on its command line as its documentation writes them, a value
 * with a space quoted after its `=` (`program="C:\Program Files\…"`), not as Node would quote the whole argument.
 */
function netsh(args: readonly string[]): SpawnSyncReturns<string> {
	const line = args
		.map((arg) => (arg.includes(" ") ? arg.replace(/^([^=]+=)?(.*)$/, '$1"$2"') : arg))
		.join(" ");
	return spawnSync(join(system32(), "netsh.exe"), [line], {
		encoding: "utf8",
		timeout: 30_000,
		windowsHide: true,
		windowsVerbatimArguments: true,
		stdio: ["ignore", "pipe", "pipe"],
	});
}

/** `name` in a folder on the caller's PATH, or null. */
function onWindowsPath(name: string): string | null {
	for (const folder of (process.env.PATH ?? "").split(delimiter)) {
		if (folder !== "" && existsSync(join(folder, name))) return join(folder, name);
	}
	return null;
}

/**
 * The programs a run on Windows starts that could open a connection: the Node running this script (npm, the shim's
 * node, the service, MCP, journey.ts and first-run.ts all run that same file), Chrome (first-run.ts's browser) and Git
 * for Windows' git.exe, its HTTP helpers and ssh.exe.
 */
function windowsPrograms(): string[] {
	const programs = [process.execPath];
	const chrome =
		process.env.SHIPFR_TEST_CHROME ??
		["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]
			.map((name) => process.env[name])
			.filter((folder): folder is string => folder !== undefined && folder !== "")
			.map((folder) => join(folder, "Google", "Chrome", "Application", "chrome.exe"))
			.find((file) => existsSync(file));
	if (chrome !== undefined) programs.push(chrome);
	const git = onWindowsPath("git.exe");
	if (git !== null) {
		programs.push(git);
		const gitRoot = [dirname(dirname(git)), dirname(dirname(dirname(git)))].find((folder) =>
			existsSync(join(folder, "cmd", "git.exe")),
		);
		const parts = [
			["cmd", "git.exe"],
			["mingw64", "bin", "git.exe"],
			["mingw64", "libexec", "git-core", "git.exe"],
			["mingw64", "libexec", "git-core", "git-remote-http.exe"],
			["mingw64", "libexec", "git-core", "git-remote-https.exe"],
			["usr", "bin", "ssh.exe"],
		];
		if (gitRoot !== undefined)
			for (const part of parts) {
				const file = join(gitRoot, ...part);
				if (existsSync(file)) programs.push(file);
			}
	}
	return [...new Set(programs)];
}

/**
 * Windows: with Windows Firewall on, adds an outbound block rule for each program the run starts (windowsPrograms), runs
 * this script again, removes the rules whatever happened, and exits with the run's code. The Windows Filtering Platform
 * refuses a blocked program's connection whatever the program does, and Windows Firewall exempts loopback, so the
 * service, MCP and Chrome still reach 127.0.0.1. Names are the gap: Windows resolves them in its DNS Client service, not
 * in the program, so a lookup can still be answered (blocking that service would cut the runner's own connection to
 * GitHub too); the run checks that Node can't send a DNS query itself, and the last line says so. Needs an
 * administrator; it never turns the firewall on, and without either it says the network is NOT denied.
 */
function windowsSandbox(self: readonly string[]): string {
	const notDenied = (why: string): string => {
		process.stdout.write(`smoke: outbound network NOT denied: ${why}\n`);
		return "none";
	};
	const state = netsh(["advfirewall", "show", "currentprofile", "state"]);
	if (state.status !== 0)
		return notDenied(`netsh can't read Windows Firewall's state (${firstLine(state)})`);
	if (!/^State\s+ON\b/im.test(state.stdout))
		return notDenied(
			"Windows Firewall is off for the current network profile (an administrator turns it on with `netsh advfirewall set allprofiles state on`)",
		);
	const rule = `shipfr-smoke-${process.pid}`;
	const remove = (): void => {
		const removed = netsh(["advfirewall", "firewall", "delete", "rule", `name=${rule}`]);
		if (removed.status !== 0)
			process.stderr.write(
				`smoke: could not remove the firewall rules ${rule} (${firstLine(removed)}); remove them with \`netsh advfirewall firewall delete rule name=${rule}\`\n`,
			);
	};
	const programs = windowsPrograms();
	for (const program of programs) {
		const added = netsh([
			"advfirewall",
			"firewall",
			"add",
			"rule",
			`name=${rule}`,
			"dir=out",
			"action=block",
			`program=${program}`,
			"enable=yes",
			"profile=any",
		]);
		if (added.status !== 0) {
			if (program !== programs[0]) remove();
			return notDenied(
				`Windows Firewall took no rule for ${program} (${firstLine(added)}): run it as an administrator`,
			);
		}
	}
	const names = [...new Set(programs.map((program) => basename(program)))].join(", ");
	const how = `windows-firewall: ${names} blocked outbound, loopback exempt; name lookups by Windows' DNS Client service not blocked`;
	let inner: ReturnType<typeof spawnSync>;
	try {
		inner = spawnSync(self[0] as string, self.slice(1), {
			stdio: "inherit",
			env: { ...process.env, [DENIED]: how },
			timeout: 40 * 60_000,
		});
	} finally {
		remove();
	}
	if (inner.error !== undefined) {
		process.stderr.write(
			`smoke: FAILED: the run inside the firewall rules: ${inner.error.message}\n`,
		);
		process.exit(1);
	}
	process.exit(inner.status ?? 1);
}

/** The first port from `start` (not the dead registry's) outside the ranges Windows excludes, as netsh lists them. */
function windowsPort(start: number): string {
	const shown = netsh(["interface", "ipv4", "show", "excludedportrange", "protocol=tcp"]);
	const ranges = [...(shown.stdout ?? "").matchAll(/^\s*(\d+)\s+(\d+)/gm)].map(
		(match) => [Number(match[1]), Number(match[2])] as const,
	);
	for (let port = start; port < start + 1000; port += 1) {
		if (port !== 4399 && !ranges.some(([low, high]) => port >= low && port <= high))
			return String(port);
	}
	return String(start);
}

/** What a DNS query for example.com that Node sends itself, over UDP to 1.1.1.1:53, gets within 2 s. */
function directDnsQuery(): Promise<string> {
	return new Promise((done) => {
		const socket = createSocket("udp4");
		let finished = false;
		const finish = (result: string): void => {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			socket.close();
			done(result);
		};
		const timer = setTimeout(() => finish("no answer in 2 s"), 2000);
		// The header (an ID, recursion desired, one question), then example.com, type A, class IN.
		const query = Buffer.concat([
			Buffer.from([0x53, 0x4d, 0x01, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0, 7]),
			Buffer.from("example"),
			Buffer.from([3]),
			Buffer.from("com"),
			Buffer.from([0, 0, 1, 0, 1]),
		]);
		socket.once("message", () => finish("answered"));
		socket.once("error", (error: NodeJS.ErrnoException) => finish(String(error.code)));
		socket.send(query, 53, "1.1.1.1", (error) => {
			if (error !== null && error !== undefined)
				finish(String((error as NodeJS.ErrnoException).code));
		});
	});
}

const denied = denyNetwork();
const fixture = join(app, "test", "fixtures", "atlas");

interface Run {
	readonly label: string;
	readonly code: number | null;
	readonly stdout: string;
	readonly stderr: string;
}

interface Envelope {
	readonly ok: boolean;
	readonly command: string;
	readonly data?: Record<string, unknown>;
	readonly error?: {
		readonly code: string;
		readonly message?: string;
		readonly details?: Record<string, unknown>;
	};
	readonly meta?: {
		readonly warnings?: readonly { readonly code: string }[];
		readonly worktree?: string;
	};
}

let passed = 0;
/** Set when the first run passed without Chrome, so the last line says so too. */
let firstRunWarning = "";
let kept = "";
/** The service this script started, stopped if a check fails. */
let servicePid: number | undefined;

function fail(message: string, run?: Run): never {
	if (servicePid !== undefined) stopService(servicePid);
	const detail =
		run === undefined
			? ""
			: `\n  $ ${run.label}\n  exit ${run.code}\n  stdout:\n${indent(run.stdout)}\n  stderr:\n${indent(run.stderr)}`;
	const where = kept === "" ? "" : `\n  temporary files kept in ${kept}`;
	process.stderr.write(`smoke: FAILED: ${message}${detail}${where}\n`);
	process.exit(1);
}

function indent(text: string): string {
	return text
		.split("\n")
		.map((line) => `    ${line}`)
		.join("\n");
}

function check(condition: boolean, message: string, run?: Run): void {
	if (!condition) fail(message, run);
	passed += 1;
	process.stdout.write(`  ok  ${message}\n`);
}

function findTarball(): string {
	try {
		return packedTarball(app, process.argv[2]);
	} catch (error) {
		return fail((error as Error).message);
	}
}

const tarball = findTarball();
if (!existsSync(tarball)) fail(`no tarball at ${tarball}`);
const version = /^shipfr-(.+)\.tgz$/.exec(basename(tarball))?.[1];
if (version === undefined) fail(`${basename(tarball)} is not named shipfr-<version>.tgz`);

// On Windows the native realpath, which gives the long form of an 8.3 name (RUNNER~1) as ShipFR records it.
const made = mkdtempSync(join(tmpdir(), "shipfr-smoke-"));
const root = windows ? realpathSync.native(made) : realpathSync(made);
kept = root;
const home = join(root, "home");
const prefix = join(root, "prefix");
const data = join(root, "shipfr-data");
mkdirSync(home);
mkdirSync(prefix);

// Only what npm and shipfr need, so nothing comes from the caller's npm config, pnpm's script variables or HOME.
const path = `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`;
const npmEnv = offlineNpmEnv(root, home, prefix, path);
const shipfrEnv: Record<string, string> = {
	PATH: path,
	HOME: home,
	SHIPFR_HOME: data,
	NO_COLOR: "1",
	...windowsEnv(root, home),
};
const { bin, modules } = installedLayout(prefix);
let installedRun: ReturnType<typeof runnable> | undefined;
/** The program and leading arguments that run the installed shipfr (installed.ts), read once it is installed. */
function launcher(): ReturnType<typeof runnable> {
	installedRun ??= runnable(bin);
	return installedRun;
}
/** `~` and these folders under it, as shipfr shows a path in the home (`\` on Windows). */
const underHome = (...parts: string[]): string => ["~", ...parts].join(sep);

function npm(args: readonly string[], cwd = root, env = npmEnv): Run {
	const command = npmCommand();
	const result = spawnSync(command.file, [...command.args, ...args], {
		cwd,
		env,
		encoding: "utf8",
		timeout: 300_000,
	});
	return {
		label: `npm ${args.join(" ")}`,
		code: result.status,
		stdout: result.stdout,
		stderr: result.stderr,
	};
}

function shipfr(
	args: readonly string[],
	cwd: string,
	input?: string,
	env: Record<string, string> = shipfrEnv,
): Run {
	const result = spawnSync(launcher().file, [...launcher().args, ...args], {
		cwd,
		env,
		encoding: "utf8",
		timeout: 120_000,
		...(input === undefined ? {} : { input }),
	});
	return {
		label: `shipfr ${args.join(" ")}`,
		code: result.status,
		stdout: result.stdout,
		stderr: result.stderr,
	};
}

/**
 * Windows: `shipfr.cmd args` through cmd.exe, as a person's shell starts it. Each argument with more than a path's
 * characters is quoted, which cmd.exe leaves alone and Node unquotes; none here holds a quote, `%` or `!`.
 */
function cmdShim(args: readonly string[], cwd: string): Run {
	const quote = (arg: string): string => {
		if (/["%!]/.test(arg)) fail(`cmdShim can't pass ${arg} through cmd.exe as it is`);
		return /^[\w.:\\/-]+$/.test(arg) ? arg : `"${arg.replace(/(\\+)$/, "$1$1")}"`;
	};
	const line = [bin, ...args].map(quote).join(" ");
	const result = spawnSync(
		process.env.ComSpec ?? join(system32(), "cmd.exe"),
		["/d", "/s", "/c", `"${line}"`],
		{
			cwd,
			env: shipfrEnv,
			encoding: "utf8",
			timeout: 120_000,
			windowsHide: true,
			windowsVerbatimArguments: true,
		},
	);
	return {
		label: `cmd.exe /d /s /c "shipfr.cmd ${args.join(" ")}"`,
		code: result.status,
		stdout: result.stdout ?? "",
		stderr: result.stderr ?? result.error?.message ?? "",
	};
}

/** Runs `shipfr` without waiting for it, so several can run at once. */
function shipfrAsync(
	args: readonly string[],
	cwd: string,
	env: Record<string, string> = shipfrEnv,
): Promise<Run> {
	return new Promise((done) => {
		const child = spawn(launcher().file, [...launcher().args, ...args], { cwd, env });
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
			stderr += chunk;
		});
		child.on("close", (code) => done({ label: `shipfr ${args.join(" ")}`, code, stdout, stderr }));
	});
}

/**
 * Windows: runs `shipfr args` with its standard output a pipe this script closes at once, its standard error into
 * `errFile` and its exit code into `codeFile`, as `sh -c '{ shipfr args 2>err; echo $? >code; } | :'` does.
 */
async function closedPipe(
	args: readonly string[],
	cwd: string,
	errFile: string,
	codeFile: string,
): Promise<{ status: number }> {
	const err = openSync(errFile, "w");
	const child = spawn(launcher().file, [...launcher().args, ...args], {
		cwd,
		env: shipfrEnv,
		stdio: ["ignore", "pipe", err],
	});
	closeSync(err);
	child.stdout?.destroy();
	const code = await new Promise<number | string | null>((done) => {
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			done("killed after 60 s");
		}, 60_000);
		child.once("close", (exit) => {
			clearTimeout(timer);
			done(exit);
		});
	});
	writeFileSync(codeFile, `${code}\n`);
	return { status: 0 };
}

function envelopeOf(run: Run): Envelope | undefined {
	try {
		return JSON.parse(run.stdout) as Envelope;
	} catch {
		return undefined;
	}
}

/**
 * `rounds` times, two actors claim ATL-41 at the same moment from two processes: exactly one gets it and the other
 * gets `conflict.claim_held` naming the winner (exit 4). The winner releases it before the next round.
 */
async function claimRace(cwd: string, rounds: number, how: string): Promise<void> {
	const actors = ["racer-a", "racer-b"] as const;
	const wins = { "racer-a": 0, "racer-b": 0 };
	for (let round = 1; round <= rounds; round += 1) {
		const runs = await Promise.all(
			actors.map((actor) =>
				turn(
					() => shipfrAsync(["issue", "claim", "ATL-41", "--actor", actor, "--json"], cwd),
					(run) => envelopeOf(run)?.error?.code,
				),
			),
		);
		const won = runs.findIndex(
			(run) => run.code === 0 && envelopeOf(run)?.data?.change === "claimed",
		);
		const winner = actors[won];
		const lost = runs[1 - won];
		const lostError = lost === undefined ? undefined : envelopeOf(lost)?.error;
		if (
			winner === undefined ||
			lost === undefined ||
			lost.code !== 4 ||
			lostError?.code !== "conflict.claim_held" ||
			lostError.details?.actor !== winner
		)
			fail(
				`claim race (${how}), round ${round}: not one winner and one claim_held`,
				lost ?? runs[0],
			);
		wins[winner] += 1;
		const release = shipfr(["issue", "release", "ATL-41", "--actor", winner], cwd);
		if (release.code !== 0) fail(`claim race (${how}), round ${round}: release`, release);
	}
	check(
		true,
		`claim race (${how}): ${rounds} of ${rounds} rounds give one owner and one claim_held naming it (racer-a won ${wins["racer-a"]}, racer-b ${wins["racer-b"]})`,
	);
}

/**
 * MCP elicitation (ADR 0029, call 3): a second `mcp start`, as a client that declares elicitation, asks on ATL-44; the
 * question comes to it as an `elicitation/create` form, the person's answer goes back, and the same `issue_ask` call
 * returns the request answered, recorded on disk as that person's from that client.
 */
async function elicitedAnswer(work: string, env: Record<string, string>): Promise<void> {
	const person = spawn(
		launcher().file,
		[...launcher().args, "mcp", "start", "--actor", "smoke-agent"],
		{
			cwd: work,
			env,
			stdio: ["pipe", "pipe", "pipe"],
		},
	);
	let out = "";
	let err = "";
	person.stdout.on("data", (chunk: Buffer) => {
		out += chunk.toString("utf8");
	});
	person.stderr.on("data", (chunk: Buffer) => {
		err += chunk.toString("utf8");
	});
	const exited = new Promise<number | null>((done) => person.once("exit", (code) => done(code)));
	const failWith = (message: string): never => {
		person.kill("SIGKILL");
		return fail(`${message}\n  mcp stdout:\n${indent(out)}\n  mcp stderr:\n${indent(err)}`);
	};
	const send = (message: Record<string, unknown>): void => {
		person.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
	};
	const waitFor = async (
		found: (message: Record<string, unknown>) => boolean,
		what: string,
	): Promise<Record<string, unknown>> => {
		const deadline = Date.now() + 20_000;
		for (;;) {
			const messages = out
				.split("\n")
				.filter((line) => line !== "")
				.map((line) => JSON.parse(line) as Record<string, unknown>);
			const message = messages.find(found);
			if (message !== undefined) return message;
			if (Date.now() > deadline) failWith(`no ${what} in 20 s`);
			await new Promise((done) => setTimeout(done, 25));
		}
	};
	send({
		id: 1,
		method: "initialize",
		params: {
			protocolVersion: "2025-11-25",
			capabilities: { elicitation: {} },
			clientInfo: { name: "smoke-person", version: "0" },
		},
	});
	await waitFor((message) => message.id === 1 && message.result !== undefined, "initialize answer");
	send({ method: "notifications/initialized" });
	send({
		id: 2,
		method: "tools/call",
		params: {
			name: "issue_ask",
			arguments: { ref: "ATL-44", kind: "question", title: "Which port should the docs use?" },
		},
	});
	const form = await waitFor((message) => message.method === "elicitation/create", "form");
	const message = (form.params as { message?: string } | undefined)?.message ?? "";
	send({
		id: form.id,
		result: { action: "accept", content: { answer: "The one the service picks." } },
	});
	const answered = await waitFor(
		(reply) => reply.id === 2 && reply.result !== undefined,
		"issue_ask answer",
	);
	const envelope = (answered.result as { structuredContent?: Envelope }).structuredContent;
	const request = envelope?.data?.request as { id?: string; state?: string } | undefined;
	const shown = json(["request", "show", request?.id ?? "ATL-44-q1"], work, "request.show", true);
	const resolution = (shown.data?.request as { resolution?: Record<string, unknown> } | undefined)
		?.resolution;
	check(
		envelope?.ok === true &&
			message.includes("smoke-agent asks on ATL-44") &&
			request?.state === "answered" &&
			resolution?.via === "elicitation smoke-person" &&
			resolution.body === "The one the service picks." &&
			resolution.fault === null,
		"issue_ask over MCP elicitation shows the person the form, and records their answer as theirs (via elicitation smoke-person)",
	);
	person.stdin.end();
	const code = await Promise.race([
		exited,
		new Promise<"timeout">((done) => setTimeout(() => done("timeout"), 5_000)),
	]);
	if (code === "timeout") person.kill("SIGKILL");
	check(code === 0, `the elicitation client's mcp start exits 0 when its stdin closes (${code})`);
}

/**
 * Starts `shipfr args` and SIGKILLs it the moment its own temporary file (`.<file>.<pid>.<hex>.tmp`) appears in
 * `folder`, polling between turns of the event loop. Reports whether the kill landed and whether that temporary
 * file was still there afterwards (killed before the rename or link).
 */
async function killAtTemp(
	args: readonly string[],
	cwd: string,
	folder: string,
): Promise<{ killed: boolean; beforeRename: boolean }> {
	const child = spawn(launcher().file, [...launcher().args, ...args], {
		cwd,
		env: shipfrEnv,
		stdio: "ignore",
	});
	let closed = false;
	// Windows reports no signal for a process it terminated, so there the kill landing is TerminateProcess succeeding.
	let sent = false;
	const exited = new Promise<void>((done) =>
		child.on("close", () => {
			closed = true;
			done();
		}),
	);
	const mark = `.${child.pid}.`;
	const own = (name: string): boolean =>
		name.startsWith(".") && name.includes(mark) && name.endsWith(".tmp");
	const deadline = Date.now() + 5000;
	while (!closed && Date.now() < deadline) {
		if (readdirSync(folder).some(own)) {
			sent = child.kill("SIGKILL");
			break;
		}
		await new Promise((next) => setImmediate(next));
	}
	if (!closed && Date.now() >= deadline) child.kill("SIGKILL");
	await exited;
	return {
		killed: child.signalCode === "SIGKILL" || (windows && sent && child.exitCode !== 0),
		beforeRename: readdirSync(folder).some(own),
	};
}

/** Runs a command with `--json` and checks the envelope's shape before returning it. */
function json(
	args: readonly string[],
	cwd: string,
	command: string,
	ok: boolean,
	env: Record<string, string> = shipfrEnv,
): Envelope {
	const run = shipfr([...args, "--json"], cwd, undefined, env);
	let envelope: Envelope;
	try {
		envelope = JSON.parse(run.stdout) as Envelope;
	} catch {
		fail(`${run.label} printed JSON`, run);
	}
	check(
		envelope.command === command && envelope.ok === ok && run.stderr === "",
		`${run.label}: ${command} envelope, ok ${ok}, nothing on stderr`,
		run,
	);
	return envelope;
}

/** Stops the service this script started: asks it, then kills that pid if it is still there. */
function stopService(pid: number): void {
	shipfr(["service", "stop"], home);
	try {
		process.kill(pid, 0);
		process.kill(pid, "SIGKILL");
	} catch {
		// Already gone.
	}
}

/** The events of an SSE body in order (comments and `retry:` skipped), null once it ends. */
function sseEvents(response: Response): { next(): Promise<Record<string, unknown> | null> } {
	const reader = response.body?.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	return {
		async next() {
			for (;;) {
				const at = buffer.indexOf("\n\n");
				if (at >= 0) {
					const frame = buffer.slice(0, at);
					buffer = buffer.slice(at + 2);
					const data = frame.split("\n").find((line) => line.startsWith("data: "));
					if (data !== undefined) return JSON.parse(data.slice(6)) as Record<string, unknown>;
					continue;
				}
				const chunk = await reader?.read();
				if (chunk === undefined || chunk.done) return null;
				buffer += decoder.decode(chunk.value, { stream: true });
			}
		},
	};
}

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** Every file under `folder` with its bytes and mtime, sorted by path. */
function treeState(folder: string): [string, { bytes: string; mtime: number; mode: number }][] {
	return (readdirSync(folder, { recursive: true }) as string[])
		.sort()
		.filter((name) => statSync(join(folder, name)).isFile())
		.map((name) => [name, fileState(join(folder, name))]);
}

let ownSid: string | undefined;
/**
 * Windows: who the ACL of `path` lets in besides its owner, SYSTEM and Administrators (by SID, from `icacls /save`,
 * entries that only pass on to new children left out); none for a private file. ADR 0036 call 9: the data folder's ACL,
 * which everything in it inherits.
 */
function windowsOthers(path: string): string[] {
	const tool = (name: string, args: readonly string[]) =>
		spawnSync(join(system32(), name), args, {
			encoding: "utf8",
			timeout: 30_000,
			windowsHide: true,
			stdio: ["ignore", "pipe", "pipe"],
		});
	ownSid ??=
		/"(S-1-[\d-]+)"\s*$/m.exec(tool("whoami.exe", ["/user", "/fo", "csv", "/nh"]).stdout)?.[1] ??
		"";
	if (ownSid === "") return ["whoami named no SID for this user"];
	const saved = join(root, "acl.txt");
	rmSync(saved, { force: true });
	const ran = tool("icacls.exe", [path, "/save", saved]);
	if (ran.status !== 0 || !existsSync(saved)) return [`icacls: ${firstLine(ran)}`];
	const bytes = readFileSync(saved);
	const text =
		[bytes.toString("utf16le"), bytes.toString("utf8")].find((t) => t.includes("D:")) ?? "";
	const dacl = /D:[^\r\n]*/.exec(text)?.[0] ?? "";
	if (dacl === "" || dacl.includes("NO_ACCESS_CONTROL"))
		return [`no ACL in icacls' answer (${dacl || "none"})`];
	const allowed = new Set(["SY", "BA", "S-1-5-18", "S-1-5-32-544", ownSid]);
	// SDDL writes the built-in Administrator (a runner's user) as LA.
	if (ownSid.endsWith("-500")) allowed.add("LA");
	return [...dacl.matchAll(/\(([^)]*)\)/g)]
		.map((match) => (match[1] ?? "").split(";"))
		.filter((ace) => ace[0] === "A" && !(ace[1] ?? "").includes("IO"))
		.map((ace) => ace[5] ?? "")
		.filter((sid) => !allowed.has(sid));
}

/** Only its owner can read `path`: its POSIX mode is `mode`, or on Windows its ACL lets in no one else (windowsOthers). */
function ownerOnly(path: string, mode: number): boolean {
	return windows ? windowsOthers(path).length === 0 : (statSync(path).mode & 0o777) === mode;
}

function fileState(file: string): { bytes: string; mtime: number; mode: number } {
	const stat = statSync(file);
	return { bytes: readFileSync(file, "latin1"), mtime: stat.mtimeMs, mode: stat.mode & 0o7777 };
}

process.stdout.write(`Smoke test of ${tarball}\n  in ${root}\n`);
if (windows && process.env.SHIPFR_SMOKE_PORT === undefined)
	process.stdout.write(`  service port ${SERVICE_PORT}, outside the ports Windows excludes\n`);

try {
	// The network: denied for this whole run, loopback aside. A connection to TEST-NET-1 (an address no host has, so
	// nothing is reached if the sandbox let it through) and a DNS lookup fail at once.
	if (denied !== "none") {
		const tcp = await new Promise<string>((done) => {
			const socket = connect({ host: "192.0.2.1", port: 80 });
			const timer = setTimeout(() => {
				socket.destroy();
				done("no answer in 2 s");
			}, 2000);
			socket.once("connect", () => {
				clearTimeout(timer);
				socket.destroy();
				done("connected");
			});
			socket.once("error", (error: NodeJS.ErrnoException) => {
				clearTimeout(timer);
				done(String(error.code));
			});
		});
		// A blocked program's connection fails with WSAEACCES on Windows.
		check(
			tcp === "EPERM" || tcp === "ENETUNREACH" || (windows && tcp === "EACCES"),
			`outbound network denied (${denied}): a connection to 192.0.2.1:80 fails at once (${tcp})`,
		);
		const name = await lookup("example.com").then(
			() => "resolved",
			(error: NodeJS.ErrnoException) => String(error.code),
		);
		if (windows) {
			// Windows' DNS Client service resolves names for every program, outside the firewall rule (windowsSandbox):
			// what this Node can't do is ask a resolver itself.
			const query = await directDnsQuery();
			check(
				query !== "answered",
				`a DNS query sent straight to 1.1.1.1:53 gets no answer (${query})`,
			);
			process.stdout.write(
				`  --  a DNS lookup of example.com through Windows' DNS Client service: ${name} (not covered by the firewall rule)\n`,
			);
		} else check(name !== "resolved", `a DNS lookup of example.com fails (${name})`);
	}

	// Install: from the tarball alone, offline, into the temporary prefix.
	const install = npm(["install", "--global", tarball]);
	check(
		install.code === 0,
		"npm install --global <tarball> works offline with no registry",
		install,
	);
	const installed = readdirSync(modules).flatMap((name) =>
		name.startsWith("@") ? readdirSync(join(modules, name)).map((n) => `${name}/${n}`) : [name],
	);
	check(
		installed.length === 1 && installed[0] === PACKAGE_NAME,
		`the global prefix holds only ${PACKAGE_NAME} (${installed.join(", ")})`,
	);
	const pkg = join(modules, ...PACKAGE_NAME.split("/"));
	check(!existsSync(join(pkg, "node_modules")), "shipfr installed with no dependencies");
	const manifest = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")) as Record<
		string,
		unknown
	>;
	check(
		manifest.name === PACKAGE_NAME &&
			manifest.private === undefined &&
			JSON.stringify(manifest.publishConfig) === '{"access":"public"}' &&
			JSON.stringify(manifest.bin) === '{"shipfr":"./dist/bin.js"}',
		`its manifest is ${PACKAGE_NAME}, public, with the shipfr command`,
	);

	// npm would publish it as it is (ADR 0036): a dry run, offline, with the flags the Release's publish job passes.
	const publish = npm(["publish", tarball, "--dry-run", "--tag", "latest", "--access", "public"]);
	check(
		publish.code === 0 &&
			publish.stdout.includes(`+ ${PACKAGE_NAME}@${version}`) &&
			publish.stderr.includes("with tag latest and public access (dry-run)"),
		"npm publish --dry-run --tag latest --access public passes on it",
		publish,
	);

	// SHIP-309, SHIP-697: on a Node outside engines.node, one line on stderr says which one to install and nothing goes to
	// stdout, before anything is written. This Node reports itself as each, so no other is downloaded; the rest of the
	// run shows this Node itself is let through.
	const range = (manifest.engines as { node?: string } | undefined)?.node ?? "";
	const nodes = nodeWords(range);
	check(
		nodes !== undefined,
		`its engines.node is ${range}: ${nodes ?? "a range the entry can't read"}`,
	);
	const cacheRoot = compileCacheFolder({ env: {}, platform: process.platform, home }) ?? "";
	const refusedOn = (node: string, how: string, run: (args: readonly string[]) => Run): void => {
		for (const args of [["--version"], ["project", "list", "--json"], ["mcp", "start"]]) {
			const old = run(args);
			check(
				old.code === 1 &&
					old.stdout === "" &&
					old.stderr === `${unsupportedNodeLine(node, range)}\n` &&
					!existsSync(data) &&
					!existsSync(cacheRoot),
				`shipfr ${args.join(" ")} on Node ${node} (${how}) names ${nodes} in one line on stderr, exit 1, and writes nothing`,
				old,
			);
		}
	};
	for (const node of ["22.0.0", "25.9.0", "26.0.0"]) {
		const env = { ...shipfrEnv, NODE_OPTIONS: reportsNode(node) };
		refusedOn(node, "as this Node reports itself", (args) => shipfr(args, home, "", env));
	}
	// A GitHub runner's tool cache holds real ones: run each on the installed entry.
	const oldNodes = cachedOldNodes(process.env.RUNNER_TOOL_CACHE, range);
	for (const { version: node, path: file } of oldNodes) {
		refusedOn(node, "a real one", (args) => {
			const command = [join(pkg, "dist", "bin.js"), ...args];
			const ran = spawnSync(file, command, {
				cwd: home,
				env: shipfrEnv,
				encoding: "utf8",
				timeout: 120_000,
				input: "",
			});
			return {
				label: `${file} ${command.join(" ")}`,
				code: ran.status,
				stdout: ran.stdout,
				stderr: ran.stderr,
			};
		});
	}
	if (oldNodes.length === 0) {
		process.stdout.write(
			"  --  no real unsupported Node to run it on (RUNNER_TOOL_CACHE holds none)\n",
		);
	}

	// --version
	const versionRun = shipfr(["--version"], home);
	check(
		versionRun.code === 0 && versionRun.stdout === `${version}\n`,
		`shipfr --version prints ${version}`,
		versionRun,
	);
	// Windows: the rest runs the node and JS file npm's shim names (installed.ts); here the shim itself, as cmd.exe and
	// PowerShell start it when a person types `shipfr`.
	if (windows) {
		const viaShim = cmdShim(["--version"], home);
		check(
			viaShim.code === 0 && viaShim.stdout.trim() === version,
			`shipfr.cmd --version, through cmd.exe, prints ${version}`,
			viaShim,
		);
	}
	// SHIP-148.4: the entry turns on Node's compile cache in the platform's cache folder, and a warm start prints the same.
	const cache = join(cacheRoot, version);
	const cached = existsSync(cache)
		? readdirSync(cache).flatMap((node) => readdirSync(join(cache, node)))
		: [];
	const warmRun = shipfr(["--version"], home);
	check(
		cached.length > 0 &&
			warmRun.code === 0 &&
			warmRun.stdout === `${version}\n` &&
			warmRun.stderr === "",
		`shipfr keeps its compile cache in ${relative(home, cache)}, and a warm start prints the same`,
		warmRun,
	);

	// project add: an existing project, and a new one with --init.
	const atlas = join(home, "dev", "atlas");
	cpSync(fixture, atlas, { recursive: true });
	const add = shipfr(["project", "add"], atlas);
	check(
		add.code === 0 && add.stdout.startsWith("Registered ATL  Atlas"),
		"project add registers Atlas",
		add,
	);
	json(["project", "add"], atlas, "project.add", true);

	const broken = join(home, "dev", "broken");
	mkdirSync(broken, { recursive: true });
	const init = shipfr(["project", "add", "--init", "--key", "BRK"], broken);
	check(
		init.code === 0 && init.stdout.includes("registered BRK"),
		"project add --init creates and registers BRK",
		init,
	);

	// project list and show
	const list = shipfr(["project", "list"], home);
	check(
		list.code === 0 && list.stdout.includes("ATL") && list.stdout.includes("BRK"),
		"project list shows both",
		list,
	);
	const listed = json(["project", "list"], home, "project.list", true);
	check(JSON.stringify(listed.data).includes('"key":"BRK"'), "project list --json includes BRK");
	const show = shipfr(["project", "show"], atlas);
	check(
		show.code === 0 && /Issues\s+5\b/.test(show.stdout),
		"project show counts Atlas's 5 issues",
		show,
	);
	json(["project", "show"], atlas, "project.show", true);

	// issue list and show
	const issues = shipfr(["issue", "list"], atlas);
	check(
		issues.code === 0 && issues.stdout.includes("5 issues"),
		"issue list lists 5 issues",
		issues,
	);
	json(["issue", "list"], atlas, "issue.list", true);
	// Ready work (SHIP-273.3, ADR 0013): ATL-43 alone; ATL-42 is blocked and the rest are started or finished.
	const readyText = shipfr(["issue", "ready"], atlas);
	check(
		readyText.code === 0 &&
			/ATL-43\s+To Do/.test(readyText.stdout) &&
			readyText.stdout.includes("1 ready. Left out: 3 not in a ready state, 1 blocked"),
		"issue ready lists ATL-43 and what it left out",
		readyText,
	);
	const readyJson = json(["issue", "ready", "--limit", "5"], atlas, "issue.ready", true);
	const readyRows = (readyJson.data?.issues ?? []) as { id: string; revision: string }[];
	check(
		readyRows.length === 1 &&
			readyRows[0]?.id === "ATL-43" &&
			readyRows[0].revision.startsWith("sha256:") &&
			!JSON.stringify(readyRows).includes("body"),
		`issue ready --json gives ATL-43's bounded row (${readyRows.map((row) => row.id).join(", ")})`,
	);
	// Next (SHIP-273.4): the first ready issue, looked at, then taken with a claim in one step and let go.
	const nextJson = json(["next"], atlas, "issue.next", true);
	check(
		(nextJson.data?.issue as { id?: string } | undefined)?.id === "ATL-43" &&
			nextJson.data?.claim === null,
		"next --json gives ATL-43 and claims nothing",
	);
	const nextClaim = json(
		["issue", "next", "--claim", "--for", "5m", "--actor", "smoke-next"],
		atlas,
		"issue.next",
		true,
	);
	const nextNone = shipfr(["next", "--claim", "--actor", "smoke-other", "--json"], atlas);
	check(
		(nextClaim.data?.claim as { actor?: string } | undefined)?.actor === "smoke-next" &&
			nextNone.code === 3 &&
			nextNone.stdout.includes('"code": "ready.none"'),
		"next --claim takes ATL-43, and a second actor's gets ready.none (exit 3)",
		nextNone,
	);
	json(["issue", "release", "ATL-43", "--actor", "smoke-next"], atlas, "issue.release", true);
	const issue = shipfr(["issue", "show", "ATL-42"], atlas);
	check(
		issue.code === 0 && issue.stdout.startsWith("ATL-42  Add email sign-in"),
		"issue show ATL-42",
		issue,
	);
	json(["issue", "show", "ATL-42"], atlas, "issue.show", true);

	// issue edit --status: only the status value changes, and the mode stays.
	const file42 = join(atlas, ".shipfr", "issues", "ATL-42-add-email-sign-in.md");
	const before = fileState(file42);
	const edit = shipfr(["issue", "edit", "ATL-42", "--status", "in_progress"], atlas);
	check(
		edit.code === 0 && edit.stdout.includes("To Do -> In Progress"),
		"issue edit sets In Progress",
		edit,
	);
	const after = fileState(file42);
	check(
		after.bytes === before.bytes.replace("status: todo", "status: in_progress") &&
			after.mode === before.mode,
		"only the status value changed; the mode is kept",
	);
	const edited = json(["issue", "edit", "ATL-42", "--status", "review"], atlas, "issue.edit", true);
	check(edited.data?.change === "replaced", "issue edit --json reports the change");

	// SHIP-357.8: export site loads its renderer from the installed static/ folder and writes pages, no server needed.
	const siteFolder = join(home, "atlas-site");
	const site = json(
		["export", "site", "--all-issues", "--output", siteFolder],
		atlas,
		"export.site",
		true,
	);
	check(
		existsSync(join(siteFolder, "issues", "ATL-42.html")) &&
			readFileSync(join(siteFolder, "index.html"), "utf8").includes("Content-Security-Policy") &&
			site.data?.output === siteFolder,
		"export site writes the pages with the installed renderer",
	);

	// One edit of several fields: only those values change (missing keys get one line each), the name stays.
	const file41 = join(atlas, ".shipfr", "issues", "ATL-41-plan-the-trip-page.md");
	const before41 = fileState(file41);
	const fields = shipfr(
		[
			"issue",
			"edit",
			"ATL-41",
			"--title",
			"Plan the trip page: dates #2",
			"--priority",
			"urgent",
			"--assignee",
			"dana",
			"--due",
			"2026-12-31",
		],
		atlas,
	);
	check(
		fields.code === 0 &&
			fields.stdout.includes("Priority  Medium -> Urgent") &&
			fields.stdout.includes("Due       (none) -> 2026-12-31"),
		"issue edit sets the title, priority, assignee and due in one edit",
		fields,
	);
	const after41 = fileState(file41);
	check(
		after41.bytes ===
			before41.bytes
				.replace('title: "Plan the trip page"', 'title: "Plan the trip page: dates #2"')
				.replace("priority: medium", "priority: urgent")
				.replace("  unit: days\n---", '  unit: days\nassignee: dana\ndue: "2026-12-31"\n---') &&
			after41.mode === before41.mode,
		"only those values changed, two lines were inserted, and the mode is kept",
	);
	check(
		readdirSync(dirname(file41)).includes("ATL-41-plan-the-trip-page.md"),
		"the file keeps its name after a title change",
	);

	// Clearing writes null in place of each value: no line is removed.
	const cleared = json(
		["issue", "edit", "ATL-41", "--clear", "assignee,due"],
		atlas,
		"issue.edit",
		true,
	);
	const changes = JSON.stringify(cleared.data?.changes);
	check(
		changes ===
			'[{"field":"assignee","previous":"dana","value":null},{"field":"due","previous":"2026-12-31","value":null}]',
		"issue edit --clear --json reports both fields cleared",
	);
	const clearedFile = fileState(file41);
	check(
		clearedFile.bytes ===
			after41.bytes
				.replace("assignee: dana", "assignee: null")
				.replace('due: "2026-12-31"', "due: null") &&
			clearedFile.bytes.split("\n").length === after41.bytes.split("\n").length,
		"the clear wrote null in place of each value and kept every line",
	);
	const clearTitle = shipfr(["issue", "edit", "ATL-41", "--clear", "title"], atlas);
	check(clearTitle.code === 2, "clearing the title is a usage error, exit 2", clearTitle);
	check(fileState(file41).bytes === clearedFile.bytes, "the refused clear left the file untouched");

	// Labels on a block list: a removed item's line goes, a new one is one line after the last item.
	const beforeLabels = fileState(file42);
	const labels = shipfr(
		["issue", "edit", "ATL-42", "--add-label", "ux", "--remove-label", "backend"],
		atlas,
	);
	check(
		labels.code === 0 && labels.stdout.includes("Labels    backend, security -> security, ux"),
		"issue edit adds and removes labels",
		labels,
	);
	check(
		fileState(file42).bytes ===
			beforeLabels.bytes
				.replace("  - backend\n", "")
				.replace("  - security\n", "  - security\n  - ux\n"),
		"only the two item lines changed",
	);

	// The estimate: only the nested value and unit change, the block form stays.
	const beforeEstimate = fileState(file41);
	const estimate = shipfr(["issue", "edit", "ATL-41", "--estimate", "2 hours"], atlas);
	check(
		estimate.code === 0 && estimate.stdout.includes("Estimate  1.5 days -> 2 hours"),
		"issue edit sets the estimate",
		estimate,
	);
	check(
		fileState(file41).bytes ===
			beforeEstimate.bytes.replace("  value: 1.5\n  unit: days\n", "  value: 2\n  unit: hours\n"),
		"only the estimate's value and unit changed",
	);
	const estimated = fileState(file41);
	const zero = shipfr(["issue", "edit", "ATL-41", "--estimate", "0 points"], atlas);
	check(zero.code === 2, "an estimate of 0 is refused, exit 2", zero);
	check(
		fileState(file41).bytes === estimated.bytes,
		"the refused estimate left the file untouched",
	);

	// The body from standard input: every frontmatter byte stays.
	const file43 = join(atlas, ".shipfr", "issues", "ATL-43-show-trip-dates-in-the-header.md");
	const beforeBody = fileState(file43);
	const newBody = "## Notes\n\nShow the start and end dates.\n";
	// Without the revision read, a new body is refused and nothing is written (ADR 0035).
	const blind = shipfr(["issue", "edit", "ATL-43", "--body-file", "-", "--json"], atlas, newBody);
	const blindEnvelope = JSON.parse(blind.stdout || "{}") as Envelope;
	check(
		blind.code === 2 &&
			blindEnvelope.error?.details?.reason === "revision_required" &&
			fileState(file43).bytes === beforeBody.bytes,
		"issue edit --body-file - without --expected-revision is refused, exit 2, writing nothing",
		blind,
	);
	const before43 = json(["issue", "show", "ATL-43"], atlas, "issue.show", true);
	const readRevision = String(
		(before43.data?.issue as { revision?: unknown } | undefined)?.revision,
	);
	const body = shipfr(
		["issue", "edit", "ATL-43", "--body-file", "-", "--expected-revision", readRevision, "--json"],
		atlas,
		newBody,
	);
	const bodyEnvelope = JSON.parse(body.stdout || "{}") as Envelope;
	check(
		body.code === 0 &&
			JSON.stringify(bodyEnvelope.data?.changes).includes('"field":"body"') &&
			fileState(file43).bytes === `${beforeBody.bytes}${newBody}`,
		"issue edit --body-file - replaces the body and keeps the frontmatter bytes",
		body,
	);

	// A stale --expected-revision: exit 4, the file untouched.
	const shown = json(["issue", "show", "ATL-43"], atlas, "issue.show", true);
	const revision = (shown.data?.issue as { revision?: unknown } | undefined)?.revision;
	check(
		typeof revision === "string" && revision.startsWith("sha256:"),
		"issue show --json gives the revision",
	);
	appendFileSync(file43, "\nEdited in another editor.\n");
	const changed = fileState(file43);
	const stale = shipfr(
		["issue", "edit", "ATL-43", "--status", "done", "--expected-revision", String(revision)],
		atlas,
	);
	check(
		stale.code === 4 && stale.stderr.includes("sha256:"),
		"a stale --expected-revision exits 4",
		stale,
	);
	const staleJson = shipfr(
		[
			"issue",
			"edit",
			"ATL-43",
			"--status",
			"done",
			"--expected-revision",
			String(revision),
			"--json",
		],
		atlas,
	);
	const staleEnvelope = JSON.parse(staleJson.stdout) as Envelope;
	check(
		staleJson.code === 4 && staleEnvelope.error?.code === "conflict.stale_revision",
		"--json reports conflict.stale_revision, exit 4",
		staleJson,
	);
	const unchanged = fileState(file43);
	check(
		unchanged.bytes === changed.bytes && unchanged.mtime === changed.mtime,
		"the stale edit left the file untouched",
	);

	// Dependencies (SHIP-271.3, ADR 0001): only blocked_by changes, a cycle is refused, and the entry comes off again.
	const beforeDep = fileState(file41);
	const depAdded = shipfr(["issue", "dep", "add", "ATL-41", "ATL-43"], atlas);
	check(
		depAdded.code === 0 && depAdded.stdout.includes("ATL-41 now waits on ATL-43."),
		"issue dep add records that ATL-41 waits on ATL-43",
		depAdded,
	);
	const close41 = beforeDep.bytes.indexOf("\n---\n", 4) + 1;
	check(
		fileState(file41).bytes ===
			`${beforeDep.bytes.slice(0, close41)}blocked_by: [019b3fa1-2ce8-7000-8000-000000000043]\n${beforeDep.bytes.slice(close41)}`,
		"only a blocked_by line with ATL-43's UID was added",
	);
	const blocks = shipfr(["issue", "show", "ATL-43"], atlas);
	check(
		blocks.code === 0 && /\nBlocks +ATL-41 {2}/.test(blocks.stdout),
		"issue show ATL-43 lists ATL-41 under Blocks",
		blocks,
	);
	const beforeCycle = fileState(file43);
	const cycle = shipfr(["issue", "dep", "add", "ATL-43", "ATL-41", "--json"], atlas);
	const cycleEnvelope = JSON.parse(cycle.stdout) as Envelope;
	check(
		cycle.code === 4 &&
			cycleEnvelope.error?.code === "dependency.cycle" &&
			(cycleEnvelope.error?.message ?? "").includes("ATL-43 → ATL-41 → ATL-43"),
		"a dependency that would close a cycle is refused with its path, exit 4",
		cycle,
	);
	check(fileState(file43).bytes === beforeCycle.bytes, "the refused cycle wrote nothing");
	const depRemoved = shipfr(["issue", "dep", "remove", "ATL-41", "ATL-43"], atlas);
	check(
		depRemoved.code === 0 && depRemoved.stdout.includes("ATL-41 no longer waits on ATL-43."),
		"issue dep remove takes the dependency off",
		depRemoved,
	);
	check(
		fileState(file41).bytes ===
			`${beforeDep.bytes.slice(0, close41)}blocked_by: null\n${beforeDep.bytes.slice(close41)}`,
		"the last entry's removal left blocked_by: null",
	);

	// Blocks (SHIP-271.2, ADR 0012): block and unblock write only the blocked keys, and the status stays.
	const blockKeys = /^blocked(_type|_reason|_owner|_next_action)?:/;
	const unblockedLines = (bytes: string): string =>
		bytes
			.split("\n")
			.filter((line) => !blockKeys.test(line))
			.join("\n");
	const beforeBlock = fileState(file41).bytes;
	const blocked = shipfr(
		[
			"issue",
			"block",
			"ATL-41",
			"--type",
			"decision",
			"--reason",
			"Which map provider?",
			"--next",
			"Dana picks one",
		],
		atlas,
	);
	const blockedBytes = fileState(file41).bytes;
	check(
		blocked.code === 0 &&
			blockedBytes.includes("\nblocked: true\n") &&
			blockedBytes.includes("\nblocked_type: decision\n") &&
			unblockedLines(blockedBytes) === unblockedLines(beforeBlock),
		"issue block writes only the blocked keys, and ATL-41 keeps its status",
		blocked,
	);
	const blockedList = json(["issue", "list", "--blocked"], atlas, "issue.list", true);
	const blockedRows = (blockedList.data?.issues ?? []) as { id: string; blocked: boolean }[];
	check(
		blockedRows.some((row) => row.id === "ATL-41") && blockedRows.every((row) => row.blocked),
		`issue list --blocked lists ATL-41 and only blocked issues (${blockedRows.map((row) => row.id).join(", ")})`,
	);
	const unblocked = shipfr(["issue", "unblock", "ATL-41"], atlas);
	const unblockedBytes = fileState(file41).bytes;
	check(
		unblocked.code === 0 &&
			unblockedBytes.includes("\nblocked: false\n") &&
			unblockedLines(unblockedBytes) === unblockedLines(beforeBlock),
		"issue unblock clears it, the status still the same",
		unblocked,
	);

	// Workflows (SHIP-271.4, ADR 0012): no workflow key is the simple preset; switching with unmapped statuses writes nothing.
	const shownWorkflow = json(["workflow", "show"], atlas, "workflow.show", true);
	const workflowData = shownWorkflow.data as
		| { source: string; states: { slug: string }[] }
		| undefined;
	check(
		workflowData?.source === "preset" &&
			workflowData.states.map((s) => s.slug).join(",") === "todo,in_progress,review,done,canceled",
		"workflow show gives the simple preset's five states",
	);
	const workflowDescriptor = join(atlas, ".shipfr", "project.md");
	const beforeWorkflow = fileState(workflowDescriptor);
	const unmapped = shipfr(["workflow", "use", "software", "--json"], atlas);
	check(
		unmapped.code === 4 &&
			(JSON.parse(unmapped.stdout) as Envelope).error?.code === "workflow.unmapped_status",
		"workflow use software is refused while issues have statuses it lacks, exit 4",
		unmapped,
	);
	check(
		fileState(workflowDescriptor).bytes === beforeWorkflow.bytes,
		"the refused workflow switch wrote nothing",
	);

	// Moves (SHIP-271.6, ADR 0012): a project on the software preset; a refused move lists every reason and writes
	// nothing, --check answers the same, an allowed move writes the status line, and a person's override is recorded.
	const moves = join(home, "dev", "moves");
	mkdirSync(moves, { recursive: true });
	check(
		shipfr(["project", "add", "--init", "--key", "MOV", "--name", "Moves"], moves).code === 0 &&
			shipfr(["workflow", "use", "software"], moves).code === 0 &&
			shipfr(["issue", "create", "--title", "Move me"], moves).code === 0,
		"a new project on the software preset with one issue in Triage",
	);
	const moveFile = join(moves, ".shipfr", "issues", "MOV-1-move-me.md");
	const beforeMove = fileState(moveFile);
	const refusedMove = shipfr(["issue", "move", "MOV-1", "--to", "in_progress", "--json"], moves);
	const refusedEnvelope = JSON.parse(refusedMove.stdout) as Envelope;
	const reasonCodes = (
		(refusedEnvelope.error?.details?.reasons as { code: string }[] | undefined) ?? []
	).map((r) => r.code);
	check(
		refusedMove.code === 5 &&
			refusedEnvelope.error?.code === "workflow.transition_refused" &&
			reasonCodes.join(",") === "transition,claim" &&
			fileState(moveFile).bytes === beforeMove.bytes,
		"issue move Triage to In Progress is workflow.transition_refused with both reasons (transition, claim), exit 5, nothing written",
		refusedMove,
	);
	const checkedMove = shipfr(
		["issue", "move", "MOV-1", "--to", "in_progress", "--check", "--json"],
		moves,
	);
	check(
		JSON.stringify((JSON.parse(checkedMove.stdout) as Envelope).error) ===
			JSON.stringify(refusedEnvelope.error),
		"issue move --check gives the same refusal",
		checkedMove,
	);
	const allowedMove = shipfr(["issue", "move", "MOV-1", "--to", "ready"], moves);
	check(
		allowedMove.code === 0 &&
			allowedMove.stdout.includes("Moved from Triage to Ready.") &&
			fileState(moveFile).bytes === beforeMove.bytes.replace("status: triage\n", "status: ready\n"),
		"issue move Triage to Ready writes only the status line",
		allowedMove,
	);
	const overrideMove = shipfr(
		["issue", "move", "MOV-1", "--to", "done", "--override", "--reason", "Shipped by hand"],
		moves,
	);
	check(
		overrideMove.code === 0 &&
			overrideMove.stdout.includes("skipping the workflow's rules") &&
			overrideMove.stdout.includes("Override  Shipped by hand") &&
			!fileState(moveFile).bytes.includes("Shipped by hand"),
		"a person's --override --reason moves Ready to Done, recorded in the result and not in the file",
		overrideMove,
	);

	// Acceptance criteria (SHIP-271.5, ADR 0012): items added to the body, one box character checked, IDs kept.
	const beforeCriteria = fileState(file43);
	const acAdded = shipfr(["issue", "ac", "add", "ATL-43", "Dates show", "Zones are right"], atlas);
	const section = "\n## Acceptance criteria\n\n- [ ] AC-1 Dates show\n- [ ] AC-2 Zones are right\n";
	check(
		acAdded.code === 0 && fileState(file43).bytes === `${beforeCriteria.bytes}${section}`,
		"issue ac add appends the section with AC-1 and AC-2 and changes nothing else",
		acAdded,
	);
	const acChecked = shipfr(["issue", "ac", "check", "ATL-43", "AC-2"], atlas);
	check(
		acChecked.code === 0 &&
			acChecked.stdout.includes("1/2 checked (self-reported)") &&
			fileState(file43).bytes ===
				`${beforeCriteria.bytes}${section.replace("- [ ] AC-2", "- [x] AC-2")}`,
		"issue ac check AC-2 changes one character and shows the progress",
		acChecked,
	);
	shipfr(["issue", "ac", "remove", "ATL-43", "AC-1"], atlas);
	const acRemoved = shipfr(["issue", "ac", "check", "ATL-43", "AC-1", "--json"], atlas);
	const acRemovedEnvelope = JSON.parse(acRemoved.stdout) as Envelope;
	check(
		acRemoved.code === 3 &&
			acRemovedEnvelope.error?.code === "not_found.criterion" &&
			acRemovedEnvelope.error.details?.reason === "removed" &&
			fileState(file43).bytes.includes("- [ ] AC-1 ~~Dates show~~\n"),
		"a removed item is struck through, and checking it is not_found.criterion (removed), exit 3",
		acRemoved,
	);

	// Claims (SHIP-12.5): one owner, a conflict naming them for a second actor, shown, then released.
	const claimed = json(
		["issue", "claim", "ATL-41", "--actor", "smoke-one"],
		atlas,
		"issue.claim",
		true,
	);
	check(
		claimed.data?.change === "claimed" &&
			(claimed.data?.claim as { actor?: unknown } | null)?.actor === "smoke-one",
		"issue claim gives smoke-one the claim",
	);
	const held = shipfr(["issue", "claim", "ATL-41", "--actor", "smoke-two"], atlas);
	check(
		held.code === 4 && held.stderr.includes("claimed by smoke-one"),
		"a second actor's claim exits 4 naming the owner",
		held,
	);
	const claimShown = shipfr(["issue", "show", "ATL-41"], atlas);
	check(
		claimShown.code === 0 && /Claimed by\s+smoke-one \(cli\)/.test(claimShown.stdout),
		"issue show names the owner",
		claimShown,
	);
	// Claim holders in lists (SHIP-260): the row's marker and the Claimed section, and `claim` on the JSON row.
	const listOwners = shipfr(["issue", "list"], atlas);
	check(
		listOwners.code === 0 &&
			/ATL-41\b.*claimed by smoke-one/.test(listOwners.stdout) &&
			/\nClaimed\n.*ATL-41\s+smoke-one \(cli\)/.test(listOwners.stdout),
		"issue list marks ATL-41 claimed by smoke-one and lists it under Claimed",
		listOwners,
	);
	const listOwnerRows = (json(["issue", "list"], atlas, "issue.list", true).data?.issues ?? []) as {
		id: string;
		claim: { actor?: string } | null;
	}[];
	check(
		listOwnerRows.length > 1 &&
			listOwnerRows.every((row) =>
				row.id === "ATL-41" ? row.claim?.actor === "smoke-one" : row.claim === null,
			),
		"issue list --json has smoke-one's claim on ATL-41's row and none on the others",
	);
	const released = json(
		["issue", "release", "ATL-41", "--actor", "smoke-one"],
		atlas,
		"issue.release",
		true,
	);
	check(released.data?.change === "released", "issue release ends the claim");

	// Fencing (SHIP-12.6): only the holder changes the status of a claimed issue; a reset ends every claim.
	json(["issue", "claim", "ATL-41", "--actor", "smoke-one"], atlas, "issue.claim", true);
	const fenced = shipfr(
		["issue", "edit", "ATL-41", "--status", "review", "--actor", "smoke-two"],
		atlas,
	);
	check(
		fenced.code === 4 && fenced.stderr.includes("claimed by smoke-one"),
		"another actor's status change on a claimed issue exits 4 naming the owner",
		fenced,
	);
	const retitled = shipfr(
		["issue", "edit", "ATL-41", "--title", "Retitled while claimed", "--actor", "smoke-two"],
		atlas,
	);
	check(retitled.code === 0, "another actor may still change the title", retitled);
	const ownStatus = shipfr(
		["issue", "edit", "ATL-41", "--status", "review", "--actor", "smoke-one"],
		atlas,
	);
	check(ownStatus.code === 0, "the holder changes the status", ownStatus);
	const reset = json(
		["project", "reset-claims", "--actor", "smoke-admin"],
		atlas,
		"project.reset-claims",
		true,
	);
	check(
		reset.data?.ended === 1 && reset.data?.epoch === 2,
		"project reset-claims ends the live claim, epoch 2",
	);
	const afterReset = shipfr(["issue", "renew", "ATL-41", "--actor", "smoke-one", "--json"], atlas);
	const afterResetEnvelope = JSON.parse(afterReset.stdout) as Envelope;
	check(
		afterReset.code === 4 &&
			afterResetEnvelope.error?.code === "conflict.claim_lost" &&
			(afterResetEnvelope.error?.details as { reason?: unknown } | undefined)?.reason === "reset",
		"the old holder's renewal says the claims were reset, exit 4",
		afterReset,
	);
	const freeStatus = shipfr(
		["issue", "edit", "ATL-41", "--status", "in_progress", "--actor", "smoke-two"],
		atlas,
	);
	check(
		freeStatus.code === 0,
		"after the reset anyone who never held it changes the status",
		freeStatus,
	);

	// A stale owner (SHIP-12.6): a person takes the issue back and gives it to another actor; the first holder's
	// status change is then refused as superseded, with what it sent, and nothing is written.
	const firstOwner = json(
		["issue", "claim", "ATL-41", "--actor", "smoke-one"],
		atlas,
		"issue.claim",
		true,
	);
	const firstGeneration = (firstOwner.data?.claim as { generation?: number } | null)?.generation;
	const revoked = json(
		["issue", "revoke", "ATL-41", "--actor", "smoke-admin"],
		atlas,
		"issue.revoke",
		true,
	);
	const secondOwner = json(
		["issue", "claim", "ATL-41", "--actor", "smoke-two"],
		atlas,
		"issue.claim",
		true,
	);
	const secondGeneration = (secondOwner.data?.claim as { generation?: number } | null)?.generation;
	check(
		typeof firstGeneration === "number" &&
			revoked.data?.change === "revoked" &&
			secondGeneration === firstGeneration + 1,
		"a person revokes smoke-one's claim and smoke-two claims it, one generation later",
	);
	const beforeStale = fileState(file41);
	const staleOwner = shipfr(
		["issue", "edit", "ATL-41", "--status", "done", "--actor", "smoke-one", "--json"],
		atlas,
	);
	const staleError = (JSON.parse(staleOwner.stdout) as Envelope).error;
	const staleDetails = staleError?.details as
		| {
				reason?: unknown;
				generation?: unknown;
				your_generation?: unknown;
				submitted?: { status?: unknown };
		  }
		| undefined;
	check(
		staleOwner.code === 4 &&
			staleError?.code === "conflict.claim_lost" &&
			staleDetails?.reason === "superseded" &&
			staleDetails.generation === secondGeneration &&
			staleDetails.your_generation === firstGeneration &&
			staleDetails.submitted?.status === "done" &&
			JSON.stringify(fileState(file41)) === JSON.stringify(beforeStale),
		"the stale owner's status change: conflict.claim_lost superseded, its values given back, the file untouched, exit 4",
		staleOwner,
	);
	const newOwnerEdit = shipfr(
		["issue", "edit", "ATL-41", "--status", "done", "--actor", "smoke-two"],
		atlas,
	);
	check(newOwnerEdit.code === 0, "the new owner changes the status", newOwnerEdit);
	json(["issue", "release", "ATL-41", "--actor", "smoke-two"], atlas, "issue.release", true);

	// A claim race (SHIP-12.5): two processes claim at the same moment, in-process; one wins and the other is told
	// who holds it.
	await claimRace(atlas, 10, "in-process");

	// A malformed file: shown with its diagnostic, never written.
	const file1 = join(broken, ".shipfr", "issues", "BRK-1-broken.md");
	mkdirSync(dirname(file1), { recursive: true });
	writeFileSync(
		file1,
		'---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-00000000b001"\nid: BRK-1\ntitle: "Unclosed\nstatus: todo\n---\n',
	);
	const malformed = fileState(file1);
	const showBroken = shipfr(["issue", "show", "BRK-1"], broken);
	check(
		showBroken.code === 0 && showBroken.stdout.includes("(malformed.yaml)"),
		"issue show reports the malformed file's diagnostic",
		showBroken,
	);
	const shownBroken = json(["issue", "show", "BRK-1"], broken, "issue.show", true);
	check(
		JSON.stringify(shownBroken.data).includes('"malformed.yaml"'),
		"issue show --json includes malformed.yaml",
	);
	const editBroken = shipfr(["issue", "edit", "BRK-1", "--status", "done"], broken);
	check(editBroken.code === 5, "issue edit refuses the malformed file, exit 5", editBroken);
	const editBrokenJson = shipfr(["issue", "edit", "BRK-1", "--status", "done", "--json"], broken);
	const brokenEnvelope = JSON.parse(editBrokenJson.stdout) as Envelope;
	check(
		editBrokenJson.code === 5 && brokenEnvelope.error?.code === "validation.failed",
		"--json reports validation.failed, exit 5",
		editBrokenJson,
	);
	const untouched = fileState(file1);
	check(
		untouched.bytes === malformed.bytes && untouched.mtime === malformed.mtime,
		"the malformed file is untouched",
	);

	// A moved project: commands in the new folder point at relocate, which writes only the registry.
	const work = join(home, "work", "atlas");
	mkdirSync(dirname(work), { recursive: true });
	renameSync(atlas, work);
	const beforeRelocate = treeState(work);
	const movedList = shipfr(["issue", "list", "--json"], work);
	const movedEnvelope = JSON.parse(movedList.stdout) as Envelope;
	check(
		movedList.code === 4 &&
			movedEnvelope.error?.code === "conflict.project_moved" &&
			movedList.stdout.includes("shipfr project relocate"),
		"issue list in the moved folder: conflict.project_moved naming project relocate, exit 4",
		movedList,
	);
	const relocated = json(["project", "relocate"], work, "project.relocate", true);
	check(
		relocated.data?.previous_path === atlas &&
			(relocated.data?.project as { path?: string } | undefined)?.path === work,
		"project relocate --json reports the old and the new path",
	);
	const relocatedList = shipfr(["issue", "list"], work);
	check(
		relocatedList.code === 0 && relocatedList.stdout.includes("5 issues"),
		"issue list works in the moved folder after relocating",
		relocatedList,
	);
	check(
		JSON.stringify(treeState(work)) === JSON.stringify(beforeRelocate),
		"relocating changed no byte or mtime in the project",
	);

	// Documentation (SHIP-13.2, ADR 0010): mounted where it is with one descriptor item, read in place, never written.
	mkdirSync(join(work, "docs"));
	writeFileSync(
		join(work, "docs", "guide.md"),
		"---\ntitle: The guide\n---\nHow to plan a trip.\n",
	);
	writeFileSync(join(work, "docs", "draft.md"), "# Draft\n");
	const descriptorFile = join(work, ".shipfr", "project.md");
	const descriptorBefore = readFileSync(descriptorFile, "utf8");
	const docsBefore = treeState(join(work, "docs"));
	const mounted = json(["doc", "mount", "docs", "--exclude", "draft.md"], work, "doc.mount", true);
	check(
		(mounted.data?.mount as { key?: string } | undefined)?.key === "docs" &&
			readFileSync(descriptorFile, "utf8") ===
				descriptorBefore.replace(
					"\n---\n",
					"\ndocumentation:\n  - key: docs\n    path: docs\n    exclude:\n      - draft.md\n---\n",
				),
		"doc mount adds one item to documentation and nothing else",
	);
	const docList = json(["doc", "list"], work, "doc.list", true);
	const docPaths = (
		(docList.data?.documents as { path: string; title: string }[] | undefined) ?? []
	).map((d) => `${d.path} ${d.title}`);
	check(
		JSON.stringify(docPaths) === JSON.stringify(["docs/guide.md The guide"]),
		`doc list gives the one document, titled, without the excluded draft (${docPaths.join(", ")})`,
	);
	const docShow = json(["doc", "show", "docs/guide.md"], work, "doc.show", true);
	check(
		(docShow.data?.document as { body?: string } | undefined)?.body === "How to plan a trip.\n",
		"doc show gives the document's body",
	);
	const refusedDoc = shipfr(["doc", "show", "../secret.md", "--json"], work);
	check(
		refusedDoc.code === 3 &&
			(JSON.parse(refusedDoc.stdout) as Envelope).error?.code === "not_found.document" &&
			refusedDoc.stdout.includes('"reason": "path_form"'),
		"doc show ../secret.md: not_found.document (path_form), exit 3",
		refusedDoc,
	);

	// Links (SHIP-13.4, ADR 0010): an issue links a document by its path; the document lists the issue, derived.
	const linkedIds = (): string[] =>
		(
			(json(["doc", "show", "docs/guide.md"], work, "doc.show", true).data?.linked_issues as
				| { id: string }[]
				| undefined) ?? []
		).map((issue) => issue.id);
	const linkedEdit = json(
		["issue", "edit", "ATL-42", "--add-doc", "docs/guide.md"],
		work,
		"issue.edit",
		true,
	);
	const linkedShow = json(["issue", "show", "ATL-42"], work, "issue.show", true);
	const shownLinks = (linkedShow.data?.documents as
		| { path: string; resolved: boolean; title: string }[]
		| undefined) ?? [{ path: "", resolved: false, title: "" }];
	check(
		(linkedEdit.data?.changes as { field: string }[] | undefined)?.[0]?.field === "documents" &&
			shownLinks.length === 1 &&
			shownLinks[0]?.resolved === true &&
			shownLinks[0]?.title === "The guide",
		"issue edit --add-doc links the document, and issue show lists it with its title",
	);
	check(
		JSON.stringify(linkedIds()) === JSON.stringify(["ATL-42"]),
		"doc show lists the issue that links to the document",
	);
	const refusedLink = shipfr(
		["issue", "edit", "ATL-42", "--add-doc", "docs/draft.md", "--json"],
		work,
	);
	check(
		refusedLink.code === 3 && refusedLink.stdout.includes('"reason": "excluded"'),
		"issue edit --add-doc of an excluded file: not_found.document (excluded), exit 3",
		refusedLink,
	);

	// Search (SHIP-13.3, ADR 0011): issues and mounted documents, through index.sqlite, which proves the installed
	// Node's SQLite has FTS5; the index is a copy that can be deleted with nothing lost.
	// A live claim on ATL-42 while the index goes, to show deleting and rebuilding it leaves claims alone.
	json(["issue", "claim", "ATL-42", "--actor", "smoke-one"], work, "issue.claim", true);
	const claimOf = (): string =>
		JSON.stringify(json(["issue", "show", "ATL-42"], work, "issue.show", true).data?.claim ?? null);
	const claimBeforeIndex = claimOf();
	const projectBeforeSearch = JSON.stringify(treeState(work));
	const hitsOf = (envelope: Envelope): string[] =>
		(
			(envelope.data?.hits as
				| { kind: string; id?: string; path?: string; match: string }[]
				| undefined) ?? []
		).map((h) => `${h.kind === "issue" ? h.id : h.path} ${h.match}`);
	const found = json(["search", "plan", "trip"], work, "search", true);
	check(
		hitsOf(found).includes("docs/guide.md text") && found.data?.index === "file",
		`search finds the mounted document by its words (${hitsOf(found).join(", ")})`,
	);
	if (windows) {
		const spaced = cmdShim(["search", "plan trip", "--json"], work);
		check(
			spaced.code === 0 && spaced.stdout.includes('"path": "docs/guide.md"'),
			'shipfr.cmd search "plan trip" --json, through cmd.exe, finds the document: a quoted argument reaches shipfr whole',
			spaced,
		);
	}
	const byId = json(["search", "atl-42"], work, "search", true);
	check(
		hitsOf(byId)[0] === "ATL-42 id",
		`search puts the exact ID first (${hitsOf(byId).join(", ")})`,
	);
	const byPath = json(["search", "docs/guide.md"], work, "search", true);
	check(
		hitsOf(byPath)[0] === "docs/guide.md path",
		`search puts the exact document path first (${hitsOf(byPath).join(", ")})`,
	);
	check(
		hitsOf(json(["search", "Draft"], work, "search", true)).length === 0,
		"search never finds the excluded draft",
	);
	const indexFile = join(data, "index.sqlite");
	check(
		existsSync(indexFile) && ownerOnly(indexFile, 0o600),
		windows
			? "search made index.sqlite, readable only by its owner (its ACL)"
			: "search made index.sqlite with mode 0600",
	);
	const indexStatus = json(["index", "status", "--project", work], work, "index.status", true);
	const searched = (indexStatus.data?.projects as { state: string }[] | undefined) ?? [];
	check(
		indexStatus.data?.fts5 === true && searched.length === 1 && searched[0]?.state === "fresh",
		"index status: FTS5 present, the searched project fresh",
	);
	rmSync(indexFile);
	check(
		JSON.stringify(hitsOf(json(["search", "plan", "trip"], work, "search", true))) ===
			JSON.stringify(hitsOf(found)),
		"search gives the same hits with index.sqlite deleted",
	);
	json(["index", "rebuild"], work, "index.rebuild", true);
	check(
		JSON.stringify(treeState(work)) === projectBeforeSearch,
		"search and index rebuild changed no byte or mtime in the project",
	);
	check(
		JSON.stringify(linkedIds()) === JSON.stringify(["ATL-42"]),
		"doc show lists the same linked issue after index.sqlite was deleted and rebuilt",
	);
	check(
		claimBeforeIndex.includes('"actor":"smoke-one"') && claimOf() === claimBeforeIndex,
		"smoke-one's claim on ATL-42 is the same after index.sqlite was deleted and rebuilt",
	);
	json(["issue", "release", "ATL-42", "--actor", "smoke-one"], work, "issue.release", true);
	json(["issue", "edit", "ATL-42", "--remove-doc", "docs/guide.md"], work, "issue.edit", true);
	check(linkedIds().length === 0, "issue edit --remove-doc unlinks it, and doc show lists none");

	json(["doc", "unmount", "docs"], work, "doc.unmount", true);
	check(
		readFileSync(descriptorFile, "utf8") === descriptorBefore &&
			JSON.stringify(treeState(join(work, "docs"))) === JSON.stringify(docsBefore),
		"doc unmount of the last mount gives back the descriptor as it was before the mount, and no file under docs/ changed",
	);

	// Git worktrees (ADR 0008): a second worktree reaches the registered checkout's queue, and a branch switch there
	// pauses writes until it switches back. Proves the installed file can ask Git.
	const gitEnv = { ...shipfrEnv, GIT_CONFIG_NOSYSTEM: "1" };
	const git = (cwd: string, ...args: string[]): Run => {
		const result = spawnSync(
			"git",
			[
				"-c",
				"user.name=smoke",
				"-c",
				"user.email=smoke@example.invalid",
				"-c",
				"commit.gpgsign=false",
				...args,
			],
			{ cwd, env: gitEnv, encoding: "utf8" },
		);
		return {
			label: `git ${args.join(" ")}`,
			code: result.status,
			stdout: result.stdout,
			stderr: result.stderr,
		};
	};
	const repo = join(home, "dev", "worktrees");
	mkdirSync(repo, { recursive: true });
	check(
		git(repo, "init", "-q", "-b", "main").code === 0,
		"git init a repository for the worktree journey",
	);
	const addRepo = shipfr(["project", "add", "--init", "--key", "WTS", "--name", "Worktrees"], repo);
	check(addRepo.code === 0, "project add --init in the repository", addRepo);
	check(
		shipfr(["issue", "create", "--title", "Shared queue"], repo).code === 0,
		"issue create there",
	);
	check(
		git(repo, "add", "-A").code === 0 && git(repo, "commit", "-q", "-m", "wts").code === 0,
		"commit it",
	);
	const linked = join(home, "dev", "worktrees-b");
	check(git(repo, "worktree", "add", "-q", linked, "-b", "feat-b").code === 0, "git worktree add");
	const fromLinked = json(["issue", "list"], linked, "issue.list", true);
	check(
		(fromLinked.data?.project as { path?: string } | undefined)?.path === repo &&
			JSON.stringify(fromLinked).includes(`"worktree":${JSON.stringify(linked)}`),
		"issue list in the second worktree reads the registered checkout's queue and names the worktree",
	);
	// One queue: what one worktree writes, the other reads at once, claims included.
	const wtsFile = join(repo, ".shipfr", "issues", "WTS-1-shared-queue.md");
	const shownIn = (cwd: string): Envelope =>
		json(["issue", "show", "WTS-1"], cwd, "issue.show", true);
	const issueOf = (envelope: Envelope): Record<string, unknown> | undefined =>
		envelope.data?.issue as Record<string, unknown> | undefined;
	json(["issue", "edit", "WTS-1", "--status", "in_progress"], linked, "issue.edit", true);
	check(
		issueOf(shownIn(repo))?.status === "in_progress",
		"an edit from the second worktree is read at once in the registered checkout",
	);
	json(["issue", "edit", "WTS-1", "--priority", "high"], repo, "issue.edit", true);
	const seenInLinked = shownIn(linked);
	check(
		issueOf(seenInLinked)?.priority === "high" && seenInLinked.meta?.worktree === linked,
		"an edit in the registered checkout is read at once from the second worktree",
	);
	json(["issue", "claim", "WTS-1", "--actor", "wt-agent"], linked, "issue.claim", true);
	check(
		(shownIn(repo).data?.claim as { actor?: unknown } | null)?.actor === "wt-agent",
		"a claim from the second worktree shows as the owner in the registered checkout",
	);
	json(["issue", "release", "WTS-1", "--actor", "wt-agent"], linked, "issue.release", true);

	// A switch on the registered checkout pauses writes from every worktree; both still read the one queue.
	check(
		git(repo, "switch", "-q", "-c", "feature-x").code === 0,
		"git switch on the registered checkout",
	);
	const pausedReads = [repo, linked].map((cwd) => json(["issue", "list"], cwd, "issue.list", true));
	const idsOf = (envelope: Envelope): string =>
		JSON.stringify(
			((envelope.data?.issues as { id?: string }[] | undefined) ?? []).map((row) => row.id),
		);
	check(
		pausedReads.every(
			(envelope) =>
				envelope.meta?.warnings?.some((w) => w.code === "project.branch_switched") === true,
		) &&
			idsOf(pausedReads[0] as Envelope) === idsOf(pausedReads[1] as Envelope) &&
			pausedReads[1]?.meta?.worktree === linked,
		"while it is on another branch, both worktrees read the same queue with project.branch_switched",
	);
	const beforePause = fileState(wtsFile);
	for (const [cwd, where] of [
		[linked, "the second worktree"],
		[repo, "the registered checkout"],
	] as const) {
		const paused = shipfr(["issue", "edit", "WTS-1", "--status", "done", "--json"], cwd);
		check(
			paused.code === 4 &&
				envelopeOf(paused)?.error?.code === "conflict.branch_switched" &&
				JSON.stringify(fileState(wtsFile)) === JSON.stringify(beforePause),
			`an edit from ${where} while it is on another branch: conflict.branch_switched, exit 4, the file untouched`,
			paused,
		);
	}
	check(git(repo, "switch", "-q", "main").code === 0, "git switch back");
	const resumed = shipfr(["issue", "edit", "WTS-1", "--status", "done"], linked);
	check(resumed.code === 0, "the edit works again from the second worktree", resumed);
	const createdInLinked = json(
		["issue", "create", "--title", "From the second worktree"],
		linked,
		"issue.create",
		true,
	);
	const createdId = issueOf(createdInLinked)?.id;
	check(
		typeof createdId === "string" &&
			idsOf(json(["issue", "list"], repo, "issue.list", true)).includes(`"${createdId}"`),
		"an issue created from the second worktree after the switch back is in the registered checkout's list",
	);
	// A switch in the second worktree changes nothing: same queue, writes go on.
	check(
		git(linked, "switch", "-q", "-c", "feat-c").code === 0,
		"git switch in the second worktree",
	);
	const afterOwnSwitch = json(["issue", "list"], linked, "issue.list", true);
	const ownSwitchEdit = shipfr(["issue", "edit", "WTS-1", "--status", "review"], linked);
	check(
		(afterOwnSwitch.data?.project as { path?: string } | undefined)?.path === repo &&
			(afterOwnSwitch.meta?.warnings ?? []).length === 0 &&
			ownSwitchEdit.code === 0 &&
			readFileSync(wtsFile, "utf8").includes("\nstatus: review\n"),
		"after a switch in the second worktree it still reads and writes the registered checkout's queue",
		ownSwitchEdit,
	);

	// A reader that stops at once (`| :`): no stack trace, and the command's own exit code. Windows has no sh: there the
	// pipe shipfr writes its list into is closed before it writes (EPIPE), as when the reader has gone.
	const piped = windows
		? await closedPipe(["issue", "list"], work, join(root, "pipe.err"), join(root, "pipe.code"))
		: spawnSync(
				"sh",
				[
					"-c",
					'{ "$0" issue list 2>"$1"; echo $? >"$2"; } | :',
					bin,
					join(root, "pipe.err"),
					join(root, "pipe.code"),
				],
				{ cwd: work, env: shipfrEnv, encoding: "utf8" },
			);
	const pipeErr = readFileSync(join(root, "pipe.err"), "utf8");
	const pipeCode = readFileSync(join(root, "pipe.code"), "utf8").trim();
	check(
		piped.status === 0 && pipeCode === "0" && pipeErr === "",
		`issue list into a closed pipe exits 0 with nothing on stderr (exit ${pipeCode}${pipeErr === "" ? "" : `, stderr: ${pipeErr}`})`,
	);

	// A value YAML 1.1 reads as a boolean is written double-quoted.
	const file43moved = join(work, ".shipfr", "issues", basename(file43));
	const beforeNo = fileState(file43moved);
	const no = shipfr(["issue", "edit", "ATL-43", "--assignee", "no"], work);
	check(
		no.code === 0 &&
			fileState(file43moved).bytes ===
				// The first "\n---\n" is the closing delimiter: the opening one starts the file.
				beforeNo.bytes.replace("\n---\n", '\nassignee: "no"\n---\n'),
		'issue edit --assignee no writes assignee: "no" as one inserted line',
		no,
	);

	// issue create: the next ID beside the malformed BRK-1, every field, the body from standard input.
	const createJson = shipfr(
		[
			"issue",
			"create",
			"--title",
			"Ship the first build",
			"--status",
			"review",
			"--priority",
			"high",
			"--assignee",
			"dana",
			"--labels",
			"release,no",
			"--estimate",
			"2 days",
			"--due",
			"2026-12-15",
			"--body-file",
			"-",
			"--json",
		],
		broken,
		"## Goal\n\nShip it.\n",
	);
	const createEnvelope = JSON.parse(createJson.stdout) as Envelope;
	const createdIssue = createEnvelope.data?.issue as Record<string, unknown> | undefined;
	const newFile = join(broken, ".shipfr", "issues", "BRK-2-ship-the-first-build.md");
	check(
		createJson.code === 0 &&
			createEnvelope.command === "issue.create" &&
			createdIssue?.id === "BRK-2" &&
			existsSync(newFile),
		"issue create --json writes BRK-2-ship-the-first-build.md, counting the malformed BRK-1",
		createJson,
	);
	check(
		readFileSync(newFile, "utf8").includes('labels:\n  - release\n  - "no"\n') &&
			!readFileSync(newFile, "utf8").includes("\r"),
		"the new file has LF newlines and a block list with a YAML 1.1 boolean quoted",
	);
	const shownNew = json(["issue", "show", "BRK-2"], broken, "issue.show", true);
	check(
		JSON.stringify(shownNew.data?.issue) === JSON.stringify(createdIssue) &&
			createdIssue?.status === "review" &&
			createdIssue?.body === "## Goal\n\nShip it.\n" &&
			createdIssue?.valid === true,
		"issue show reads the new issue back exactly as issue create reported it",
	);
	const plainCreate = shipfr(["issue", "create", "--title", "Pack the bags"], work);
	check(
		plainCreate.code === 0 &&
			plainCreate.stdout.includes("Created ATL-44  Pack the bags") &&
			plainCreate.stdout.includes("Revision  sha256:"),
		"issue create prints the new ID, title and revision",
		plainCreate,
	);
	const beforeBad = treeState(work);
	const badCreate = shipfr(["issue", "create", "--title", "Bad", "--due", "2026-02-30"], work);
	check(
		badCreate.code === 2 && JSON.stringify(treeState(work)) === JSON.stringify(beforeBad),
		"issue create with an invalid --due exits 2 and creates nothing",
		badCreate,
	);
	// SHIP-12.2: a keyed create run twice makes one issue; node:sqlite loads from the bundle with nothing on stderr.
	const keyedArgs = ["issue", "create", "--title", "Fold the map", "--idempotency-key", "smoke-1"];
	const keyedFirst = json(keyedArgs, work, "issue.create", true);
	const keyedAgain = json(keyedArgs, work, "issue.create", true);
	const keyedIssues = readdirSync(join(work, ".shipfr", "issues")).filter((name) =>
		name.endsWith("-fold-the-map.md"),
	);
	check(
		keyedIssues.length === 1 &&
			JSON.stringify(keyedAgain.data) === JSON.stringify(keyedFirst.data) &&
			ownerOnly(join(data, "runtime.sqlite"), 0o600),
		`issue create with the same --idempotency-key twice makes one issue and the same result; runtime.sqlite is ${windows ? "readable only by its owner (its ACL)" : "0600"}`,
	);

	// SHIP-12.3: a keyed write killed mid-way (SIGKILL the moment its temporary file appears, so between the write
	// and the rename or just after) and run again gives one consistent file and one receipt: a third run replays it.
	// The exact kill points are in apps/shipfr/test/crash.test.ts, through a test-only entry this tarball lacks.
	const workIssues = join(work, ".shipfr", "issues");
	const statuses = ["todo", "in_progress", "review", "done"];
	let status = String(issueOf(json(["issue", "show", "ATL-9"], work, "issue.show", true))?.status);
	let killedWrites = 0;
	let beforeRename = 0;
	const attempts = 7;
	for (let attempt = 1; attempt <= attempts; attempt += 1) {
		const creating = attempt > 5;
		const key = `smoke-kill-${attempt}`;
		status = statuses[(statuses.indexOf(status) + 1) % statuses.length] ?? "todo";
		const args = creating
			? ["issue", "create", "--title", `Killed create ${attempt}`, "--idempotency-key", key]
			: ["issue", "edit", "ATL-9", "--status", status, "--idempotency-key", key];
		const command = creating ? "issue.create" : "issue.edit";
		const kill = await killAtTemp(args, work, workIssues);
		if (kill.killed) killedWrites += 1;
		if (kill.beforeRename) beforeRename += 1;
		const retried = json(args, work, command, true);
		const replayed = json(args, work, command, true);
		const shown = issueOf(
			json(
				["issue", "show", creating ? String(issueOf(retried)?.id) : "ATL-9"],
				work,
				"issue.show",
				true,
			),
		);
		const leftovers = readdirSync(workIssues).filter((name) => name.endsWith(".tmp"));
		const created = readdirSync(workIssues).filter((name) =>
			name.endsWith(`-killed-create-${attempt}.md`),
		);
		check(
			(creating ? created.length === 1 : shown?.status === status) &&
				leftovers.length === 0 &&
				replayed.meta?.warnings?.some((w) => w.code === "idempotency.replayed") === true &&
				JSON.stringify(replayed.data) === JSON.stringify(retried.data),
			`${command} ${key}, ${kill.killed ? "killed" : "not killed (it finished first)"}${kill.beforeRename ? " before the rename" : ""}: the retry gives one consistent file, no temporary file, and a third run replays it (one receipt)`,
		);
	}
	process.stdout.write(
		`      ${killedWrites} of ${attempts} writes killed, ${beforeRename} of them before the rename or link\n`,
	);

	// The local service: started from the installed binary, a read and an edit through it, then stopped.
	const serviceFolder = join(data, "service");
	const notYet = json(["service", "status"], work, "service.status", true);
	check(notYet.data?.running === false, "service status: not running before a start");
	const started = json(["service", "start", "--port", SERVICE_PORT], work, "service.start", true);
	const startedStatus = started.data?.status as Record<string, unknown> | undefined;
	servicePid = typeof startedStatus?.pid === "number" ? startedStatus.pid : undefined;
	check(
		started.data?.outcome === "started" &&
			startedStatus?.address === `http://127.0.0.1:${SERVICE_PORT}` &&
			servicePid !== undefined &&
			isAlive(servicePid),
		`service start runs one background service at http://127.0.0.1:${SERVICE_PORT}`,
	);
	const again = json(["service", "start"], work, "service.start", true);
	check(
		again.data?.outcome === "already_running" &&
			(again.data?.status as Record<string, unknown> | undefined)?.pid === servicePid,
		"a second service start reports the running one",
	);
	const running = json(["service", "status"], work, "service.status", true);
	check(
		running.data?.running === true &&
			running.data?.version === version &&
			running.data?.pid === servicePid &&
			typeof running.data?.uptime_seconds === "number",
		"service status: running, with its pid, version and uptime",
	);
	check(
		ownerOnly(serviceFolder, 0o700) &&
			ownerOnly(join(serviceFolder, "service.json"), 0o600) &&
			ownerOnly(join(serviceFolder, "service.lock"), 0o600),
		windows
			? "the service's folder, record and lock are readable only by their owner (their ACLs)"
			: "the service's folder is 0700 and its record and lock are 0600",
	);
	const requestsBefore = running.data?.requests as number;
	const throughService = json(["issue", "list"], work, "issue.list", true);
	check(
		((throughService.data?.issues as unknown[] | undefined) ?? []).length > 0,
		"issue list works through the service",
	);
	const file44 = join(work, ".shipfr", "issues", "ATL-44-pack-the-bags.md");
	json(["issue", "edit", "ATL-44", "--status", "in_progress"], work, "issue.edit", true);
	check(
		readFileSync(file44, "utf8").includes("\nstatus: in_progress\n"),
		"issue edit works through the service and writes the file",
	);
	const counted = json(["service", "status"], work, "service.status", true);
	check(
		(counted.data?.requests as number) - requestsBefore === 3,
		"the service answered the list and the edit (and the status call before them)",
	);
	// The same claim race, through the service.
	await claimRace(work, 5, "through the service");
	// Diagnostics (ADR 0033): one 0600 file from the installed package, through the service, never over one.
	const diagnosticsFile = join(home, "smoke-diagnostics.json");
	const diagnostics = json(["diagnostics", "--output", diagnosticsFile], work, "diagnostics", true);
	const bundle = JSON.parse(readFileSync(diagnosticsFile, "utf8")) as {
		format?: string;
		shipfr?: { install?: string };
		service?: { running?: boolean };
	};
	check(
		diagnostics.data?.path === diagnosticsFile &&
			ownerOnly(diagnosticsFile, 0o600) &&
			bundle.format === "shipfr-diagnostics" &&
			bundle.shipfr?.install === "package" &&
			bundle.service?.running === true,
		windows
			? "diagnostics writes one file only its owner can read through the service, as the installed package"
			: "diagnostics writes one 0600 file through the service, as the installed package",
	);
	const refused = json(["diagnostics", "--output", diagnosticsFile], work, "diagnostics", false);
	check(refused.error?.code === "diagnostics.exists", "diagnostics never writes over a file");
	// Doctor (ADR 0034): the installed binary checks itself in its own process, beside the running service, and
	// changes nothing; a fail is exit 5 with the whole report in details.
	const doctorRun = shipfr(["doctor", "--json"], work);
	const doctorEnvelope = JSON.parse(doctorRun.stdout || "{}") as Envelope;
	const doctorReport = (
		doctorEnvelope.ok ? doctorEnvelope.data : doctorEnvelope.error?.details?.report
	) as { ran_in?: string; checks?: { group: string; name: string; status: string }[] } | undefined;
	const doctorChecks = doctorReport?.checks ?? [];
	check(
		doctorEnvelope.command === "doctor" &&
			doctorReport?.ran_in === "cli" &&
			(doctorEnvelope.ok
				? doctorRun.code === 0
				: doctorRun.code === 5 && doctorEnvelope.error?.code === "doctor.problems_found") &&
			doctorChecks.some((c) => c.group === "service" && c.status === "ok") &&
			doctorChecks.some((c) => c.name === "state" && c.status === "ok"),
		"doctor runs in the CLI's process beside the service, finding the project and the service",
		doctorRun,
	);
	const evRecord = JSON.parse(readFileSync(join(serviceFolder, "service.json"), "utf8")) as {
		address: string;
		token: string;
	};
	// A call to the service goes straight to it when Node is told to use the environment's proxy (SHIP-513).
	let proxied = 0;
	const standIn = createServer((socket) => {
		proxied += 1;
		socket.resume(); // Read to its end, or the socket stays open and so does the stand-in.
		socket.on("error", () => undefined).end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
	});
	await new Promise<void>((done) => standIn.listen(0, "127.0.0.1", done));
	const proxy = `http://127.0.0.1:${(standIn.address() as AddressInfo).port}`;
	for (const proxyEnv of [
		{ NODE_USE_ENV_PROXY: "1", HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy },
		{ NODE_USE_ENV_PROXY: "1", http_proxy: proxy, no_proxy: "example.com" },
		{ NODE_OPTIONS: "--use-env-proxy", HTTP_PROXY: proxy },
	]) {
		// First that the stand-in sees a call which does go there: Node's own fetch, told to use it the same way.
		const seen = await new Promise<number>((done) => {
			const script = `fetch("${evRecord.address}/").catch(() => {}).finally(() => process.exit())`;
			const env = { ...shipfrEnv, ...proxyEnv };
			spawn(process.execPath, ["-e", script], { env, stdio: "ignore" }).on("close", () =>
				done(proxied),
			);
		});
		proxied = 0;
		const run = await shipfrAsync(["issue", "list", "--json"], work, { ...shipfrEnv, ...proxyEnv });
		check(
			seen > 0 && run.code === 0 && envelopeOf(run)?.ok === true && proxied === 0,
			`a command reaches the service, and nothing the proxy that ${Object.keys(proxyEnv).join(", ")} name`,
			run,
		);
	}
	await new Promise((done) => standIn.close(done));
	// The event stream: an edit through the service arrives as one event, and the stop ends the stream.
	const evStream = await fetch(`${evRecord.address}/v1/events`, {
		headers: { authorization: `Bearer ${evRecord.token}` },
	});
	check(
		evStream.status === 200 &&
			(evStream.headers.get("content-type") ?? "").startsWith("text/event-stream"),
		"GET /v1/events with the token opens an event stream",
	);
	// Without the token the stream is the browser's: refused from another site's page (ADR 0023), and a wrong token is 401.
	const evRefused = await fetch(`${evRecord.address}/v1/events`, {
		headers: { "sec-fetch-site": "cross-site" },
	});
	await evRefused.body?.cancel();
	const evWrong = await fetch(`${evRecord.address}/v1/events`, {
		headers: { authorization: "Bearer wrong" },
	});
	await evWrong.body?.cancel();
	check(
		evRefused.status === 403 && evWrong.status === 401,
		"the event stream is refused to another site's page (403) and to a wrong token (401)",
	);
	const evEvents = sseEvents(evStream);
	const evReady = await evEvents.next();
	check(evReady?.type === "ready", "the stream starts with ready");
	json(["issue", "edit", "ATL-44", "--priority", "high"], work, "issue.edit", true);
	const evChanged = await evEvents.next();
	check(
		evChanged?.type === "change" &&
			evChanged.kind === "issue.edited" &&
			(evChanged.issue as Record<string, unknown> | undefined)?.id === "ATL-44" &&
			JSON.stringify(evChanged.fields) === '["priority"]' &&
			evChanged.origin === "shipfr",
		"an issue edit through the service arrives as one issue.edited event, from shipfr",
	);
	// An edit made outside ShipFR (a plain append, as an editor saves) arrives as one external event.
	appendFileSync(file44, "\nA line written outside ShipFR.\n");
	const evOutside = await Promise.race([
		evEvents.next(),
		new Promise<null>((done) => setTimeout(() => done(null), 5000)),
	]);
	check(
		evOutside?.type === "change" &&
			evOutside.kind === "issue.edited" &&
			evOutside.origin === "external" &&
			(evOutside.issue as Record<string, unknown> | undefined)?.file ===
				"ATL-44-pack-the-bags.md" &&
			evOutside.fields === null,
		"an edit made outside ShipFR arrives as one external issue.edited event",
	);
	// SHIP-13.12: a mount through the service is one project.edited; then a document edited outside ShipFR arrives as
	// one document.changed, as its folder is now watched.
	json(["doc", "mount", "docs"], work, "doc.mount", true);
	const evMounted = await evEvents.next();
	check(
		evMounted?.type === "change" &&
			evMounted.kind === "project.edited" &&
			evMounted.origin === "shipfr" &&
			JSON.stringify(evMounted.fields) === '["documentation"]',
		"a doc mount through the service arrives as one project.edited event",
	);
	appendFileSync(join(work, "docs", "guide.md"), "\nA line written outside ShipFR.\n");
	const evDocument = await Promise.race([
		evEvents.next(),
		new Promise<null>((done) => setTimeout(() => done(null), 5000)),
	]);
	check(
		evDocument?.type === "change" &&
			evDocument.kind === "document.changed" &&
			evDocument.origin === "external" &&
			JSON.stringify(evDocument.document) ===
				'{"path":"docs/guide.md","mount":"docs","previous_path":null}' &&
			typeof evDocument.revision === "string",
		"a mounted document edited outside ShipFR arrives as one document.changed event",
	);
	const stopped = json(["service", "stop"], work, "service.stop", true);
	check(
		stopped.data?.outcome === "stopped" && servicePid !== undefined && !isAlive(servicePid),
		"service stop stops it, and its process has exited when the command returns",
	);
	const evLast = await evEvents.next();
	const evEnd = await evEvents.next();
	check(
		evLast?.type === "stopped" && evLast.reason === "asked" && evEnd === null,
		"the stop ends the open stream with stopped",
	);
	servicePid = undefined;
	const afterStop = json(["service", "status"], work, "service.status", true);
	check(
		afterStop.data?.running === false &&
			!existsSync(join(serviceFolder, "service.json")) &&
			!existsSync(join(serviceFolder, "service.lock")),
		"after the stop: not running, and no record or lock left",
	);
	const inProcess = shipfr(["issue", "show", "ATL-44"], work);
	check(
		inProcess.code === 0 && inProcess.stdout.includes("In Progress"),
		"commands run in-process again once it has stopped",
		inProcess,
	);

	// MCP: `shipfr mcp start` from the installed binary, driven by hand-written JSON-RPC lines as an agent's client
	// sends them. It starts the service, answers over stdio only, and exits 0 when its stdin closes.
	const mcp = spawn(launcher().file, [...launcher().args, "mcp", "start"], {
		cwd: work,
		env: { ...shipfrEnv, SHIPFR_SERVICE_PORT: SERVICE_PORT },
		stdio: ["pipe", "pipe", "pipe"],
	});
	let mcpOut = "";
	let mcpErr = "";
	mcp.stdout.on("data", (chunk: Buffer) => {
		mcpOut += chunk.toString("utf8");
	});
	mcp.stderr.on("data", (chunk: Buffer) => {
		mcpErr += chunk.toString("utf8");
	});
	const mcpExit = new Promise<number | null>((done) => mcp.once("exit", (code) => done(code)));
	const mcpFail = (message: string): never => {
		mcp.kill("SIGKILL");
		return fail(`${message}\n  mcp stdout:\n${indent(mcpOut)}\n  mcp stderr:\n${indent(mcpErr)}`);
	};
	// Only whole lines: a long answer (tools/list) can arrive in several chunks, and its last line isn't one until its
	// newline does.
	const lines = (): Record<string, unknown>[] =>
		mcpOut
			.split("\n")
			.slice(0, -1)
			.filter((line) => line !== "")
			.map((line) => {
				try {
					return JSON.parse(line) as Record<string, unknown>;
				} catch {
					return mcpFail(`mcp start wrote a line that is not JSON: ${line}`);
				}
			});
	let nextId = 0;
	const rpc = async (method: string, params: unknown): Promise<Record<string, unknown>> => {
		nextId += 1;
		const id = nextId;
		mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
		const deadline = Date.now() + 20_000;
		for (;;) {
			const answer = lines().find((message) => message.id === id);
			if (answer !== undefined) {
				const result = answer.result as Record<string, unknown> | undefined;
				if (result === undefined) mcpFail(`${method} answered an error: ${JSON.stringify(answer)}`);
				return result as Record<string, unknown>;
			}
			if (Date.now() > deadline) mcpFail(`no answer to ${method} in 20 s`);
			await new Promise((done) => setTimeout(done, 25));
		}
	};
	const tool = async (name: string, args: Record<string, unknown>): Promise<Envelope> => {
		const result = await rpc("tools/call", { name, arguments: args });
		const envelope = result.structuredContent as Envelope;
		const text = (result.content as { text?: string }[] | undefined)?.[0]?.text ?? "";
		if (JSON.stringify(JSON.parse(text)) !== JSON.stringify(envelope))
			mcpFail(`${name}: the text block is not the envelope`);
		return envelope;
	};

	const handshake = await rpc("initialize", {
		protocolVersion: "2025-11-25",
		capabilities: {},
		clientInfo: { name: "smoke", version: "0" },
	});
	const serverInfo = handshake.serverInfo as Record<string, unknown> | undefined;
	check(
		handshake.protocolVersion === "2025-11-25" &&
			serverInfo?.name === "shipfr" &&
			serverInfo.version === version,
		`mcp start: initialize negotiates 2025-11-25 with shipfr ${version}`,
	);
	mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
	const toolList = await rpc("tools/list", {});
	const toolNames = ((toolList.tools as { name: string }[] | undefined) ?? []).map((t) => t.name);
	check(
		JSON.stringify(toolNames.sort()) ===
			JSON.stringify([
				"activity_list",
				"backup_create",
				"backup_list",
				"backup_restore",
				"control_ack",
				"control_list",
				"cycle_create",
				"cycle_edit",
				"cycle_list",
				"cycle_show",
				"doc_append",
				"doc_create",
				"doc_links",
				"doc_list",
				"doc_mount",
				"doc_rename",
				"doc_show",
				"doc_unmount",
				"doc_update",
				"epic_create",
				"epic_edit",
				"epic_list",
				"epic_show",
				"execution_cancel",
				"execution_handoff",
				"execution_list",
				"execution_progress",
				"execution_resume",
				"execution_retry",
				"execution_show",
				"health_check",
				"issue_ask",
				"issue_block",
				"issue_bulk_edit",
				"issue_claim",
				"issue_comment",
				"issue_comments",
				"issue_context",
				"issue_create",
				"issue_criteria",
				"issue_dep_add",
				"issue_dep_remove",
				"issue_edit",
				"issue_evidence",
				"issue_link",
				"issue_links",
				"issue_list",
				"issue_move",
				"issue_next",
				"issue_rank",
				"issue_ready",
				"issue_release",
				"issue_renew",
				"issue_section",
				"issue_show",
				"issue_submit",
				"issue_unblock",
				"milestone_create",
				"milestone_edit",
				"milestone_list",
				"milestone_rank",
				"milestone_show",
				"project_list",
				"project_show",
				"project_upgrade",
				"release_create",
				"release_edit",
				"release_list",
				"release_show",
				"request_answer",
				"request_list",
				"request_show",
				"request_withdraw",
				"search",
				"server_info",
				"settings_show",
				"view_list",
				"workflow_show",
			]),
		`tools/list gives every tool (${toolNames.join(", ")})`,
	);
	const mcpHealth = await tool("health_check", {});
	check(
		mcpHealth.ok &&
			mcpHealth.command === "doctor" &&
			(mcpHealth.data as { ran_in?: string } | undefined)?.ran_in !== undefined,
		"health_check over MCP answers the doctor report, ok",
	);
	const mcpList = await tool("issue_list", {});
	const mcpRows = (mcpList.data?.issues as { id: string; revision: string }[] | undefined) ?? [];
	check(
		mcpList.ok &&
			mcpList.command === "issue.list" &&
			mcpRows.some((row) => row.id === "ATL-44" && row.revision.startsWith("sha256:")),
		"issue_list over MCP lists ATL-44 with its revision",
	);
	const mcpReady = await tool("issue_ready", { limit: 3 });
	check(
		mcpReady.ok &&
			mcpReady.command === "issue.ready" &&
			Array.isArray(mcpReady.data?.issues) &&
			typeof mcpReady.data?.ready === "number",
		`issue_ready over MCP answers the issue.ready envelope (${String(mcpReady.data?.ready)} ready)`,
	);
	const mcpShown = await tool("issue_show", { ref: "ATL-44" });
	const read = (mcpShown.data?.issue as { revision?: string } | undefined)?.revision;
	const mcpEdit = await tool("issue_edit", {
		ref: "ATL-44",
		expected_revision: read,
		status: "review",
	});
	check(
		mcpEdit.ok &&
			mcpEdit.command === "issue.edit" &&
			readFileSync(file44, "utf8").includes("\nstatus: review\n"),
		"issue_edit over MCP with the revision it read writes the file",
	);
	const staleEdit = await tool("issue_edit", {
		ref: "ATL-44",
		expected_revision: read,
		status: "done",
	});
	check(
		!staleEdit.ok &&
			staleEdit.error?.code === "conflict.stale_revision" &&
			staleEdit.error.details?.current_revision === mcpEdit.data?.revision &&
			readFileSync(file44, "utf8").includes("\nstatus: review\n"),
		"an edit with the old revision is conflict.stale_revision with the current one, and writes nothing",
	);
	const criteria = await tool("issue_criteria", {
		ref: "ATL-44",
		section: "acceptance_criteria",
		action: "add",
		texts: ["Agents check this"],
		expected_revision: mcpEdit.data?.revision,
	});
	check(
		criteria.ok &&
			criteria.command === "issue.ac.add" &&
			readFileSync(file44, "utf8").includes("\n- [ ] AC-1 Agents check this\n"),
		"issue_criteria over MCP adds an acceptance criterion",
	);
	await elicitedAnswer(work, { ...shipfrEnv, SHIPFR_SERVICE_PORT: SERVICE_PORT });
	check(
		lines().every((message) => message.jsonrpc === "2.0") && lines().length === nextId,
		`stdout carried only the ${nextId} JSON-RPC answers`,
	);
	const viaMcp = json(["service", "status"], work, "service.status", true);
	servicePid = typeof viaMcp.data?.pid === "number" ? viaMcp.data.pid : undefined;
	check(
		viaMcp.data?.running === true &&
			viaMcp.data?.address === `http://127.0.0.1:${SERVICE_PORT}` &&
			mcpErr.includes("started the ShipFR service"),
		"mcp start started the service, and said so on stderr",
	);
	mcp.stdin.end();
	const exitCode = await Promise.race([
		mcpExit,
		new Promise<"timeout">((done) => setTimeout(() => done("timeout"), 5_000)),
	]);
	check(
		exitCode === 0 && servicePid !== undefined && isAlive(servicePid),
		`mcp start exits 0 when its stdin closes (${exitCode}), and the service keeps running`,
	);
	if (exitCode === "timeout") mcp.kill("SIGKILL");
	const mcpStopped = json(["service", "stop"], work, "service.stop", true);
	check(
		mcpStopped.data?.outcome === "stopped" &&
			servicePid !== undefined &&
			!isAlive(servicePid) &&
			!existsSync(join(serviceFolder, "service.json")) &&
			!existsSync(join(serviceFolder, "service.lock")),
		"service stop stops the service mcp start started, leaving no record or lock",
	);
	servicePid = undefined;

	// The web app: `shipfr open --no-browser` starts the service and prints the board's address; a browser loads the
	// app there and calls the API with no sign-in, no cookie and no token (ADR 0023). An old sign-in link redirects.
	shipfrEnv.SHIPFR_SERVICE_PORT = SERVICE_PORT;
	const opened = json(["open", "--no-browser"], work, "open", true);
	delete shipfrEnv.SHIPFR_SERVICE_PORT;
	const address = `http://127.0.0.1:${SERVICE_PORT}`;
	const board = typeof opened.data?.url === "string" ? opened.data.url : "";
	const project = opened.data?.project as Record<string, unknown> | null | undefined;
	check(
		opened.data?.started === true &&
			opened.data.opened === false &&
			opened.data.address === address &&
			project?.key === "ATL" &&
			board === `${address}/projects/ATL` &&
			!("expires_at" in opened.data),
		"open --no-browser starts the service and answers the project's page, with no code",
	);
	const webStatus = json(["service", "status"], work, "service.status", true);
	servicePid = typeof webStatus.data?.pid === "number" ? webStatus.data.pid : undefined;
	// Each request on a connection of its own: earlier services here had the same port, and a kept-alive
	// connection to one of them would be reset.
	const fresh = { connection: "close" };
	const old = await fetch(`${address}/signin?code=${"c".repeat(43)}&to=%2Fprojects%2FATL`, {
		redirect: "manual",
		headers: fresh,
	});
	await old.body?.cancel();
	check(
		old.status === 303 &&
			old.headers.get("location") === "/projects/ATL" &&
			old.headers.get("set-cookie") === null,
		"an old sign-in link answers 303 to its page, setting no cookie",
	);
	const page = await fetch(board, { headers: fresh });
	const html = await page.text();
	const script = /<script type="module" crossorigin src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
	check(
		page.status === 200 &&
			(page.headers.get("content-security-policy") ?? "").includes("default-src 'self'") &&
			script !== undefined,
		"the app's page loads, with its content security policy",
	);
	const asset = await fetch(`${address}${script}`, { headers: fresh });
	await asset.body?.cancel();
	check(
		asset.status === 200 &&
			(asset.headers.get("content-type") ?? "").startsWith("text/javascript") &&
			(asset.headers.get("cache-control") ?? "").includes("immutable"),
		"its script loads from the installed web/ folder",
	);
	const fromPage = (origin: string): Promise<Response> =>
		fetch(`${address}/v1/listProjects`, {
			method: "POST",
			headers: {
				...fresh,
				"content-type": "application/json",
				origin,
				"sec-fetch-site": "same-origin",
			},
			body: "{}",
		});
	const listedWeb = (await (await fromPage(address)).json()) as {
		ok: boolean;
		value?: { projects?: { key: string | null }[] };
	};
	check(
		listedWeb.ok && (listedWeb.value?.projects ?? []).some((p) => p.key === "ATL"),
		"the app's API call, with no token or cookie, lists the projects",
	);
	// The project's issues, as the issue list and its open detail read them (SHIP-11.5), and a link to one issue.
	const fromApp = async (path: string, body: unknown): Promise<Record<string, unknown>> =>
		(await (
			await fetch(`${address}${path}`, {
				method: "POST",
				headers: {
					...fresh,
					"content-type": "application/json",
					origin: address,
					"sec-fetch-site": "same-origin",
				},
				body: JSON.stringify(body),
			})
		).json()) as Record<string, unknown>;
	const scope = { cwd: "/", project: "ATL" };
	const issuesWeb = (await fromApp("/v1/listIssues", { scope })) as {
		ok: boolean;
		value?: { issues?: { id: string | null; updated_at?: unknown }[] };
	};
	const firstIssue = issuesWeb.value?.issues?.find((issue) => issue.id !== null);
	check(
		issuesWeb.ok &&
			firstIssue?.id != null &&
			typeof firstIssue.updated_at === "string" &&
			!Number.isNaN(Date.parse(firstIssue.updated_at)),
		"the app's call lists the project's issues, each with when its file last changed",
	);
	const issueId = firstIssue?.id ?? "";
	const shownWeb = (await fromApp("/v1/showIssue", { scope, ref: issueId })) as {
		ok: boolean;
		value?: { issue?: { id?: string; body?: unknown } };
	};
	check(
		shownWeb.ok &&
			shownWeb.value?.issue?.id === issueId &&
			typeof shownWeb.value.issue.body === "string",
		`the app's call shows ${issueId} with its body`,
	);
	const issuePage = await fetch(`${address}/projects/ATL/issues/${issueId}`, { headers: fresh });
	check(
		issuePage.status === 200 && (await issuePage.text()) === html,
		`a link to /projects/ATL/issues/${issueId} loads the app's page`,
	);
	// A document page (SHIP-13.5): with the docs mounted (above, for the event stream) and linked to ATL-42, its URL
	// loads the app's page under the same content security policy, which allows nothing from elsewhere; the installed
	// script carries the docs view; and the app's calls read the document with its linked issue and refuse a path
	// outside the mount.
	json(["issue", "edit", "ATL-42", "--add-doc", "docs/guide.md"], work, "issue.edit", true);
	const csp = page.headers.get("content-security-policy") ?? "";
	const docPage = await fetch(`${address}/projects/ATL/docs/docs/guide.md`, { headers: fresh });
	check(
		docPage.status === 200 &&
			(await docPage.text()) === html &&
			docPage.headers.get("content-security-policy") === csp &&
			csp.includes("img-src 'self' data:") &&
			csp.includes("connect-src 'self'") &&
			!/https?:|\*/.test(csp),
		"a link to /projects/ATL/docs/docs/guide.md loads the app's page, with its content security policy (nothing from elsewhere)",
	);
	// The docs view is a chunk of its own (SHIP-148), which the entry script names.
	const appScript = await (await fetch(`${address}${script}`, { headers: fresh })).text();
	const docsChunk = /project-docs-[\w-]+\.js/.exec(appScript)?.[0];
	const docsScript =
		docsChunk === undefined
			? ""
			: await (await fetch(`${address}/assets/${docsChunk}`, { headers: fresh })).text();
	check(
		docsScript.includes("Mounted files") && docsScript.includes("Linked from"),
		"the installed web app has the docs view (the mounted-files tree and what links to a document), in a chunk its script names",
	);
	const docWeb = (await fromApp("/v1/showDoc", { scope, path: "docs/guide.md" })) as {
		ok: boolean;
		value?: { document?: { title?: string }; linked_issues?: { id: string | null }[] };
	};
	check(
		docWeb.ok &&
			docWeb.value?.document?.title === "The guide" &&
			(docWeb.value.linked_issues ?? []).some((issue) => issue.id === "ATL-42"),
		"the app's call shows the document with ATL-42 linked",
	);
	const outsideWeb = (await fromApp("/v1/showDoc", { scope, path: "docs/../../secret.md" })) as {
		ok: boolean;
		error?: { code?: string };
	};
	check(
		!outsideWeb.ok && outsideWeb.error?.code === "not_found.document",
		"the app's call for a path outside the mount is not_found.document",
	);
	const foreign = await fromPage("http://evil.example");
	await foreign.body?.cancel();
	const stopFromPage = await fetch(`${address}/v1/service/stop`, {
		method: "POST",
		headers: { ...fresh, "content-type": "application/json", origin: address },
		body: "{}",
	});
	await stopFromPage.body?.cancel();
	check(
		foreign.status === 403 && stopFromPage.status === 401,
		"the API refuses another site's page (403), and a page can't stop the service without the token (401)",
	);
	const webStopped = json(["service", "stop"], work, "service.stop", true);
	check(
		webStopped.data?.outcome === "stopped" && servicePid !== undefined && !isAlive(servicePid),
		"service stop stops the service open started",
	);
	servicePid = undefined;

	// The journey helper (scripts/journey.ts) against the installed binary: two MCP agents racing
	// for a claim, a stale edit, the service killed mid-write and recovered, the search index deleted and rebuilt, an
	// agent refused Review until it checks its acceptance criteria, two launchers racing through the launch recipe in a
	// Git repository, the loser making no worktree, and doc-1's M2 loop: mcp doctor, two agents under profiles racing
	// for one issue (the loser refused before any work), the context pack, progress, a handoff, a reconnect that
	// resumes by the handle, a submit refused until every criterion and Definition of Done item is checked, and the
	// submit.
	const helper = (args: readonly string[], env: Record<string, string>, steps: number): void => {
		const journey = spawnSync(
			process.execPath,
			[join(app, "scripts", "journey.ts"), "--bin", bin, ...args],
			{ cwd: home, env, encoding: "utf8", timeout: 300_000 },
		);
		process.stdout.write(`\n${indent(journey.stdout.trimEnd())}\n\n`);
		check(
			journey.status === 0 && journey.stdout.includes(`PASS: ${steps} of ${steps} steps`),
			`the journey helper ${args.join(" ")} passes its ${steps === 1 ? "step" : `${steps} steps`} against the installed binary`,
			{
				label: `node apps/shipfr/scripts/journey.ts ${args.join(" ")}`,
				code: journey.status,
				stdout: journey.stdout,
				stderr: journey.stderr,
			},
		);
	};
	helper(
		["--rounds", "6", "--writes", "10"],
		{ ...shipfrEnv, SHIPFR_SERVICE_PORT: SERVICE_PORT },
		7,
	);

	// The M2 loop again in a project outside any Git repository, with no git to run (SHIP-109): PATH holds only the
	// installed shipfr and node. On Windows, Node's own folder (node.exe and npm, a link would be another program to the
	// firewall) and System32, whose netstat, tasklist and whoami the service's owner check runs.
	const noGit = join(root, "no-git-path");
	mkdirSync(noGit);
	if (!windows) symlinkSync(process.execPath, join(noGit, "node"));
	helper(
		["--without-git"],
		{
			...shipfrEnv,
			PATH: windows
				? [dirname(bin), dirname(process.execPath), system32()].join(delimiter)
				: `${dirname(bin)}:${noGit}`,
			SHIPFR_SERVICE_PORT: SERVICE_PORT,
		},
		1,
	);

	// SHIP-282.3: a project in the ShipFR home (ADR 0016), here the temporary HOME's ShipFR: made with its mounts,
	// working at once, listed by `home` and placed by `project list`.
	const homeProject = join(home, "ShipFR", "home-project");
	const made = shipfr(["project", "create", "HOM", "--name", "Home project"], home);
	check(
		made.code === 0 &&
			made.stdout.startsWith(
				`Created HOM  Home project in ${underHome("ShipFR", "home-project")}`,
			) &&
			existsSync(join(homeProject, "docs")) &&
			existsSync(join(homeProject, "decisions")),
		"project create makes HOM in the home with its docs and decisions folders",
		made,
	);
	const homeIssue = shipfr(["issue", "create", "--title", "First"], homeProject);
	check(
		homeIssue.code === 0 && homeIssue.stdout.includes("\nCreated HOM-1  First\n"),
		"issue create works in the new home project at once",
		homeIssue,
	);
	const shownHome = json(["home"], home, "home.show", true);
	check(
		JSON.stringify(shownHome.data).includes('"folder":"home-project"') &&
			JSON.stringify(shownHome.data).includes('"state":"registered"'),
		"home lists HOM as registered",
	);
	const placed = json(["project", "list"], home, "project.list", true);
	check(
		JSON.stringify(placed.data).includes('"key":"HOM"') &&
			JSON.stringify(placed.data).includes('"location":"home"') &&
			JSON.stringify(placed.data).includes('"location":"folder"'),
		"project list places HOM in the home and Atlas in a folder",
	);

	// SHIP-282.4: HOM binds a code repository outside the home, so a command in a second worktree of that repository
	// reaches HOM with no --project, naming the route.
	const code = join(home, "dev", "home-code");
	mkdirSync(code, { recursive: true });
	writeFileSync(join(code, "README.md"), "# Code\n");
	check(
		git(code, "init", "-q", "-b", "main").code === 0 &&
			git(code, "remote", "add", "origin", "git@github.com:example/home-code.git").code === 0 &&
			git(code, "add", "-A").code === 0 &&
			git(code, "commit", "-q", "-m", "code").code === 0,
		"git init a code repository with an origin for the binding",
	);
	const descriptor = join(homeProject, ".shipfr", "project.md");
	const bound = json(["project", "bind", "--project", "HOM"], code, "project.bind", true);
	check(
		bound.data?.change === "bound" &&
			readFileSync(descriptor, "utf8").includes(
				"repositories:\n  - key: home-code\n    remote: github.com/example/home-code\n",
			),
		"project bind records the repository in HOM's descriptor, its remote normalized",
	);
	const codeWt = join(home, "dev", "home-code-wt");
	check(
		git(code, "worktree", "add", "-q", codeWt, "-b", "feat-home").code === 0,
		"git worktree add a second worktree of the bound repository",
	);
	const fromCodeWt = json(["issue", "list"], codeWt, "issue.list", true);
	const binding = (fromCodeWt.meta as { binding?: { key?: string; root?: string } } | undefined)
		?.binding;
	check(
		(fromCodeWt.data?.project as { key?: string } | undefined)?.key === "HOM" &&
			binding?.key === "home-code" &&
			binding.root === codeWt &&
			JSON.stringify(fromCodeWt.data).includes('"id":"HOM-1"'),
		"issue list in the bound repository's worktree reaches HOM through the binding (meta.binding names it)",
	);
	const shownBound = shipfr(["project", "show"], codeWt);
	check(
		shownBound.code === 0 &&
			shownBound.stdout.includes(
				`Reached     through bound repository home-code, ${underHome("dev", "home-code-wt")}\n`,
			) &&
			shownBound.stdout.includes(
				`home-code  github.com/example/home-code  whole repository  bound here, ${underHome("dev", "home-code")}\n`,
			),
		"project show from the worktree says how it was reached and lists the repository, bound here",
		shownBound,
	);

	// SHIP-282.5, SHIP-282.6, SHIP-282.8: a child with a dotted ID, a milestone with its progress, a note on an issue.
	const child = shipfr(["issue", "create", "--title", "A part", "--parent", "HOM-1"], codeWt);
	check(
		child.code === 0 && child.stdout.includes("Created HOM-1.1  A part"),
		"issue create --parent HOM-1 makes HOM-1.1",
		child,
	);
	const children = json(["issue", "list", "--parent", "HOM-1"], homeProject, "issue.list", true);
	check(
		JSON.stringify(
			(children.data?.issues as readonly { id: string }[] | undefined)?.map((issue) => issue.id),
		) === '["HOM-1.1"]' &&
			(children.data?.parent_filter as { id?: string } | undefined)?.id === "HOM-1",
		"issue list --parent HOM-1 keeps HOM-1.1 alone",
	);
	json(["milestone", "create", "--title", "First release"], homeProject, "milestone.create", true);
	json(
		["issue", "edit", "HOM-1.1", "--milestone", "m-1", "--status", "done"],
		homeProject,
		"issue.edit",
		true,
	);
	json(["issue", "edit", "HOM-1", "--milestone", "m-1"], homeProject, "issue.edit", true);
	const milestones = shipfr(["milestone", "list"], homeProject);
	check(
		milestones.code === 0 && /m-1\s+open\s+1\/2 done\s+.*First release/.test(milestones.stdout),
		"milestone list shows m-1 with 1/2 done",
		milestones,
	);
	// SHIP-347.1: milestones keep a manual order.
	json(["milestone", "create", "--title", "Second release"], homeProject, "milestone.create", true);
	json(["milestone", "rank", "m-2", "--before", "m-1"], homeProject, "milestone.rank", true);
	const orderedMilestones = json(["milestone", "list"], homeProject, "milestone.list", true);
	check(
		JSON.stringify(
			(orderedMilestones.data?.milestones as readonly { id: string }[] | undefined)?.map(
				(milestone) => milestone.id,
			),
		) === '["m-2","m-1"]',
		"milestone rank m-2 --before m-1 puts m-2 first in milestone list",
	);
	const noted = shipfr(
		["issue", "note", "HOM-1", "--body-file", "-", "--actor", "smoke"],
		homeProject,
		"Bound and split.\n",
	);
	const hom1 = readFileSync(
		join(
			homeProject,
			".shipfr",
			"issues",
			readdirSync(join(homeProject, ".shipfr", "issues")).find((f) => f.startsWith("HOM-1-")) ??
				"HOM-1",
		),
		"utf8",
	);
	check(
		noted.code === 0 && /\n## Notes\n+\d{4}-\d{2}-\d{2} smoke: Bound and split\.\n/.test(hom1),
		"issue note appends a dated entry under a new ## Notes section",
		noted,
	);

	// SHIP-282.9, SHIP-282.10: the synthetic Backlog.md fixture imported into a new home project: a dry run, the import
	// of what it reported, and a check that finds no difference; the source is never written.
	const madeImp = shipfr(["project", "create", "IMP", "--name", "Imported"], home);
	check(madeImp.code === 0, "project create IMP in the home for the import", madeImp);
	const impProject = join(home, "ShipFR", "imported");
	const backlog = join(home, "backlog");
	cpSync(join(app, "test", "fixtures", "backlog-project"), backlog, { recursive: true });
	const sourceBefore = treeState(backlog);
	const importArgs = ["import", "backlog-md", backlog, "--project", "IMP"];
	const dry = json([...importArgs, "--dry-run"], home, "import.backlog-md", true);
	const dryReport = dry.data as {
		source?: { revision?: string };
		files?: readonly unknown[];
		valid?: boolean;
		empty_target?: boolean;
	};
	check(
		dryReport.valid === true &&
			dryReport.empty_target === true &&
			typeof dryReport.source?.revision === "string" &&
			(dryReport.files?.length ?? 0) > 0,
		`import backlog --dry-run plans ${dryReport.files?.length} files for the empty IMP, every record valid`,
	);
	const applied = json(
		[...importArgs, "--apply", "--source-revision", dryReport.source?.revision ?? ""],
		home,
		"import.backlog-md",
		true,
	);
	check(
		applied.data?.written === dryReport.files?.length && applied.data?.resumed === false,
		`import backlog --apply writes the ${dryReport.files?.length} planned files`,
	);
	const imported = shipfr(["issue", "list"], impProject);
	check(
		imported.code === 0 &&
			imported.stdout.includes("IMP-1.1") &&
			imported.stdout.includes("8 issues"),
		"the imported project lists its 8 issues, a dotted subtask among them",
		imported,
	);
	const verified = json([...importArgs, "--verify"], home, "import.backlog-md", true);
	const verify = verified.data as {
		equal?: boolean;
		differences?: readonly unknown[];
		counts?: readonly { kind: string; compared: number; differing: number }[];
	};
	check(
		verify.equal === true &&
			verify.differences?.length === 0 &&
			(verify.counts ?? []).every((count) => count.differing === 0) &&
			(verify.counts ?? []).reduce((sum, count) => sum + count.compared, 0) === 16,
		"import backlog --verify compares 16 records with zero differences",
	);
	check(
		JSON.stringify(treeState(backlog)) === JSON.stringify(sourceBefore),
		"the Backlog.md source is byte for byte as it was",
	);

	// SHIP-345.7 (ADR 0032): IMP backed up with a live claim, then restored on a second machine (its own HOME and
	// SHIPFR_HOME, in the same sandbox) with the same files and IDs, no claim live, and a verify that finds nothing lost.
	json(["issue", "claim", "IMP-1", "--actor", "smoke"], impProject, "issue.claim", true);
	const backedUp = json(["backup", "create", "--project", "IMP"], home, "backup.create", true)
		.data as { path?: string; files?: number };
	const backupFile = backedUp.path ?? "";
	check(
		backupFile.startsWith(join(data, "backups", "IMP-")) &&
			backupFile.endsWith(".zip") &&
			ownerOnly(backupFile, 0o600),
		"backup create writes IMP's backup into the data folder's backups/, readable only by its owner",
	);
	const listedBackups = json(["backup", "list"], home, "backup.list", true);
	check(JSON.stringify(listedBackups.data).includes(basename(backupFile)), "backup list lists it");
	const homeB = join(root, "home-b");
	mkdirSync(homeB);
	const dataB = join(root, "shipfr-data-b");
	const envB = {
		...shipfrEnv,
		HOME: homeB,
		SHIPFR_HOME: dataB,
		...(windows ? { USERPROFILE: homeB } : {}),
	};
	const restoreDry = json(
		["backup", "restore", backupFile, "--dry-run"],
		homeB,
		"backup.restore",
		true,
		envB,
	).data as { links?: { missing?: readonly unknown[] }; registration?: string };
	check(
		restoreDry.registration === "would_register" &&
			restoreDry.links?.missing?.length === 0 &&
			!existsSync(join(homeB, "ShipFR")) &&
			!existsSync(dataB),
		"backup restore --dry-run on the second machine would register IMP, loses no link and writes nothing",
	);
	const restoredB = json(["backup", "restore", backupFile], homeB, "backup.restore", true, envB)
		.data as {
		target?: string;
		ok?: boolean;
		runtime?: { claims?: number; live_claims?: number };
		index?: { entries?: number } | null;
	};
	const impB = join(homeB, "ShipFR", "imported");
	const contentOf = (folder: string): string =>
		JSON.stringify(treeState(join(folder, ".shipfr")).map(([name, state]) => [name, state.bytes]));
	check(
		restoredB.target === impB &&
			restoredB.ok === true &&
			restoredB.runtime?.claims === 1 &&
			restoredB.runtime.live_claims === 0 &&
			(restoredB.index?.entries ?? 0) > 0 &&
			contentOf(impB) === contentOf(impProject),
		"backup restore on the second machine gives IMP's files byte for byte, its claim carried and none live, the index built",
	);
	const issueIds = (env: Record<string, string>, cwd: string): string =>
		JSON.stringify(
			(
				json(["issue", "list"], cwd, "issue.list", true, env).data?.issues as
					| readonly { id: string; uid: string }[]
					| undefined
			)?.map((issue) => `${issue.id} ${issue.uid}`),
		);
	const claimB = json(["issue", "show", "IMP-1"], impB, "issue.show", true, envB);
	check(
		issueIds(envB, impB) === issueIds(shipfrEnv, impProject) && claimB.data?.claim === null,
		"the restored IMP has the same issue IDs and UIDs, and IMP-1 is unclaimed there",
	);
	const verifiedB = json(
		["backup", "restore", backupFile, "--verify"],
		homeB,
		"backup.restore",
		true,
		envB,
	).data as {
		ok?: boolean;
		files?: { missing?: readonly unknown[]; changed?: readonly unknown[] };
	};
	check(
		verifiedB.ok === true &&
			verifiedB.files?.missing?.length === 0 &&
			verifiedB.files.changed?.length === 0,
		"backup restore --verify finds nothing lost",
	);
	const upgradeB = json(["project", "upgrade", "--dry-run"], impB, "project.upgrade", true, envB);
	check(
		(upgradeB.data as { up_to_date?: boolean } | undefined)?.up_to_date === true,
		"project upgrade --dry-run on the restored IMP finds it at the newest format",
	);

	// The move from a tarball install (ADR 0036): every release before the beta installed as the package `shipfr`, and
	// it and @oneneural/shipfr both own the `shipfr` command. On a prefix, HOME and SHIPFR_HOME of its own: the old
	// package, made here from this one with the name every tarball had (`shipfr`, private), so no registry is needed;
	// the new one refused beside it; `npm uninstall -g shipfr`; then the new one, which finds the old one's project.
	const moved = join(root, "moved");
	const movedHome = join(moved, "home");
	const movedPrefix = join(moved, "prefix");
	mkdirSync(movedHome, { recursive: true });
	mkdirSync(movedPrefix);
	const movedNpm = offlineNpmEnv(moved, movedHome, movedPrefix, path);
	const movedEnv = {
		...shipfrEnv,
		HOME: movedHome,
		SHIPFR_HOME: join(moved, "shipfr-data"),
		...(windows ? { USERPROFILE: movedHome } : {}),
	};
	const movedLayout = installedLayout(movedPrefix);
	const movedShipfr = (args: readonly string[], cwd: string): Run => {
		const command = runnable(movedLayout.bin);
		const result = spawnSync(command.file, [...command.args, ...args], {
			cwd,
			env: movedEnv,
			encoding: "utf8",
			timeout: 120_000,
		});
		return {
			label: `shipfr ${args.join(" ")}`,
			code: result.status,
			stdout: result.stdout,
			stderr: result.stderr,
		};
	};
	/** The packages in the moved prefix, and the one its `shipfr` command runs from (the JS file npm's shim names). */
	const movedState = (): { packages: string; command: string } => {
		const packages = existsSync(movedLayout.modules)
			? readdirSync(movedLayout.modules).flatMap((name) =>
					name.startsWith("@")
						? readdirSync(join(movedLayout.modules, name)).map((n) => `${name}/${n}`)
						: [name],
				)
			: [];
		let command = "none";
		if (existsSync(movedLayout.bin)) {
			const file = windows
				? (runnable(movedLayout.bin).args[0] ?? "")
				: realpathSync(movedLayout.bin);
			command = relative(movedLayout.modules, file).split(sep).slice(0, -2).join("/");
		}
		return { packages: packages.join(", "), command };
	};
	const oldPackage = join(moved, "old-package");
	cpSync(pkg, oldPackage, { recursive: true });
	const { publishConfig: _scoped, ...unscoped } = manifest;
	writeFileSync(
		join(oldPackage, "package.json"),
		`${JSON.stringify({ ...unscoped, name: "shipfr", private: true }, null, "\t")}\n`,
	);
	const oldPack = npm(["pack", "--pack-destination", moved], oldPackage, movedNpm);
	const oldTarball = join(moved, `shipfr-${version}.tgz`);
	check(
		oldPack.code === 0 && existsSync(oldTarball),
		"the old package, shipfr, packs from the installed one, offline",
		oldPack,
	);
	const oldInstall = npm(["install", "--global", oldTarball], moved, movedNpm);
	check(
		oldInstall.code === 0 &&
			movedState().packages === "shipfr" &&
			movedState().command === "shipfr",
		"a tarball install of the old package gives the shipfr command from shipfr",
		oldInstall,
	);
	const movedWork = join(moved, "work");
	mkdirSync(movedWork);
	const oldProject = movedShipfr(
		["project", "add", "--init", "--key", "MVD", "--name", "Moved"],
		movedWork,
	);
	check(oldProject.code === 0, "the old install registers a project, MVD", oldProject);
	const newRefused = npm(["install", "--global", tarball], moved, movedNpm);
	check(
		newRefused.code !== 0 &&
			newRefused.stderr.includes("EEXIST") &&
			movedState().packages === "shipfr" &&
			movedState().command === "shipfr",
		`npm refuses ${PACKAGE_NAME} beside it (EEXIST on the shipfr command), and the old one stays`,
		newRefused,
	);
	const uninstall = npm(["uninstall", "--global", "shipfr"], moved, movedNpm);
	check(
		uninstall.code === 0 && movedState().packages === "" && movedState().command === "none",
		"npm uninstall -g shipfr removes the old package and its command",
		uninstall,
	);
	const newInstall = npm(["install", "--global", tarball], moved, movedNpm);
	check(
		newInstall.code === 0 &&
			movedState().packages === PACKAGE_NAME &&
			movedState().command === PACKAGE_NAME,
		`then ${PACKAGE_NAME} installs, and the shipfr command runs from it (${movedState().command})`,
		newInstall,
	);
	const movedVersion = movedShipfr(["--version"], movedHome);
	const movedProjects = movedShipfr(["project", "list"], movedHome);
	check(
		movedVersion.stdout === `${version}\n` &&
			movedProjects.code === 0 &&
			movedProjects.stdout.includes("MVD"),
		"the moved install prints its version and lists the project the old one registered",
		movedProjects,
	);

	// A stranger's first run (scripts/first-run.ts, ADR 0034): the same tarball installed again on a machine of its own
	// (prefix, HOME, SHIPFR_HOME), then bare `shipfr`, completion in bash, zsh and fish, doctor with a planted problem
	// and its fix, the web's first run in Chrome (add a folder, mount docs), a Markdown backlog imported, a copy
	// forked, and a site exported and opened from file://. It takes this run's service port, so none runs here first.
	const stillRunning = shipfr(["service", "stop"], home);
	check(stillRunning.code === 0, "no service of this run holds the port", stillRunning);
	const firstRun = spawnSync(
		process.execPath,
		[join(app, "scripts", "first-run.ts"), tarball, "--port", SERVICE_PORT],
		{ cwd: root, env: process.env, encoding: "utf8", timeout: 300_000 },
	);
	process.stdout.write(`\n${indent(firstRun.stdout.trimEnd())}\n\n`);
	check(
		firstRun.status === 0 && firstRun.stdout.includes("First run passed:"),
		"a stranger's first run passes, end to end, on the installed tarball",
		{
			label: `node apps/shipfr/scripts/first-run.ts ${tarball} --port ${SERVICE_PORT}`,
			code: firstRun.status,
			stdout: firstRun.stdout,
			stderr: firstRun.stderr,
		},
	);
	// Outside CI a machine without Chrome passes with the browser parts done through the CLI: say so where it shows.
	const browserSkipped = /browser parts skipped: (.*)\)$/m.exec(firstRun.stdout)?.[1];
	if (browserSkipped !== undefined) {
		firstRunWarning = `the first run's browser parts were skipped (${browserSkipped})`;
		process.stdout.write(`smoke: WARNING: ${firstRunWarning}\n`);
	}
} finally {
	// Windows may still hold a file a process that just exited had open: retry for a moment.
	rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

process.stdout.write(
	`Smoke test passed: ${passed} checks on shipfr ${version}, outbound network ${denied === "none" ? "NOT denied" : `denied (${denied})`}${firstRunWarning === "" ? "" : `; WARNING: ${firstRunWarning}`}\n`,
);
