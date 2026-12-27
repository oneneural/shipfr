import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { API_ROUTES, type Outcome, type ServiceStatus, type ShipfrApi } from "@shipfr/contracts";
import { createServiceFiles } from "@shipfr/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindTestPort } from "../../../test/ports.ts";
import { program } from "../../../test/program.ts";
import { skipped } from "../../../test/skips.ts";
import { PROCESS_TIMEOUT, spawns } from "../../../test/timeouts.ts";
import {
	type ConnectionEnds,
	createConnectionEnds,
	createOwnerCheck,
	createServiceApp,
	type LsofResult,
	lsofHolds,
	lsofOwnerCheck,
	netstatPid,
	type OwnerAnswer,
	type OwnerCheck,
	type OwnerConnection,
	type ProcReader,
	procOwnerCheck,
	type RunServiceResult,
	socketUid,
	type ToolResult,
	tasklistHas,
	WINDOWS_TIMEOUT_MS,
	type WindowsToolRunner,
	windowsAccount,
	windowsOwnerCheck,
	windowsTools,
} from "../src/index.ts";
import { onTestPort } from "./listen.ts";
import { logLines } from "./log-lines.ts";

// ADR 0033: only the service's own OS user reaches it from this machine. Linux finds the peer socket's owner in
// /proc/net/tcp or tcp6, macOS asks lsof, and a check that can't tell refuses (fails closed).

const OWNER = 1000;
const OTHER = 101000;
const SERVICE_PORT = 4321; // 10E1
const PEER_PORT = 51234; // C822

const HEAD4 =
	"  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n";
const HEAD6 =
	"  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n";

/** One row of /proc/net/tcp or tcp6, as the kernel prints it; an inode of 0 is a socket no process holds. */
function row(
	sl: number,
	local: string,
	remote: string,
	state: string,
	uid: number,
	inode = 20000 + sl,
): string {
	return `${String(sl).padStart(4)}: ${local} ${remote} ${state} 00000000:00000000 00:00000000 00000000 ${String(uid).padStart(5)}        0 ${inode} 1 0000000000000000 20 4 30 10 -1\n`;
}

const LISTEN = "0A";
const ESTABLISHED = "01";
const FIN_WAIT1 = "04";
const FIN_WAIT2 = "05";
const TIME_WAIT = "06";
const CLOSING = "0B";
const V4 = "0100007F"; // 127.0.0.1 on a little-endian machine
const V6 = "00000000000000000000000001000000"; // ::1
const MAPPED = "0000000000000000FFFF00000100007F"; // ::ffff:127.0.0.1

/** A connection from 127.0.0.1:51234 to the service on 127.0.0.1:4321, as the service's socket sees it. */
const conn4: OwnerConnection = {
	remoteAddress: "127.0.0.1",
	remotePort: PEER_PORT,
	localAddress: "127.0.0.1",
	localPort: SERVICE_PORT,
};
const conn6: OwnerConnection = { ...conn4, remoteAddress: "::1", localAddress: "::1" };

/**
 * A table holding the service's listener and its end of the connection (both the owner's), and the peer's end owned
 * by `peerUid` (none: no row for it).
 */
function table(address: string, peerUid: number | undefined, extra = ""): string {
	const head = address.length === 8 ? HEAD4 : HEAD6;
	const zero = "0".repeat(address.length);
	return (
		head +
		row(0, `${address}:10E1`, `${zero}:0000`, LISTEN, OWNER) +
		row(1, `${address}:10E1`, `${address}:C822`, ESTABLISHED, OWNER) +
		extra +
		(peerUid === undefined
			? ""
			: row(2, `${address}:C822`, `${address}:10E1`, ESTABLISHED, peerUid))
	);
}

/** A reader over fixed texts; a missing one throws as reading a missing file does. */
function reader(files: { tcp?: string; tcp6?: string }, failWith?: string): ProcReader {
	return async (name) => {
		const text = files[name];
		if (failWith !== undefined) throw Object.assign(new Error("read"), { code: failWith });
		if (text === undefined) throw Object.assign(new Error("missing"), { code: "ENOENT" });
		return text;
	};
}

const check = (files: { tcp?: string; tcp6?: string }, options: { littleEndian?: boolean } = {}) =>
	procOwnerCheck(OWNER, { read: reader(files), littleEndian: options.littleEndian ?? true });

describe("the owner check on Linux, from /proc/net/tcp and tcp6", () => {
	it("finds the owner's own connection", async () => {
		expect(await check({ tcp: table(V4, OWNER), tcp6: HEAD6 })(conn4)).toStrictEqual({
			kind: "owner",
		});
	});

	it("finds another user's connection, not the service's own end of it", async () => {
		expect(await check({ tcp: table(V4, OTHER), tcp6: HEAD6 })(conn4)).toStrictEqual({
			kind: "other",
		});
	});

	it("refuses when the connection has no row (it closed, or the table is from somewhere else)", async () => {
		expect(await check({ tcp: table(V4, undefined), tcp6: HEAD6 })(conn4)).toStrictEqual({
			kind: "failed",
			cause: "no socket row for the connection",
		});
		// No tcp6 table at all (IPv6 off): the IPv4 table alone answers.
		expect(await check({ tcp: table(V4, undefined) })(conn4)).toStrictEqual({
			kind: "failed",
			cause: "no socket row for the connection",
		});
	});

	it("reads ::1 in tcp6", async () => {
		expect(await check({ tcp: HEAD4, tcp6: table(V6, OWNER) })(conn6)).toStrictEqual({
			kind: "owner",
		});
		expect(await check({ tcp: HEAD4, tcp6: table(V6, OTHER) })(conn6)).toStrictEqual({
			kind: "other",
		});
	});

	it("finds an IPv4 peer that connected from an IPv6 socket in tcp6, as a mapped address", async () => {
		expect(
			await check({ tcp: table(V4, undefined), tcp6: table(MAPPED, OTHER) })(conn4),
		).toStrictEqual({
			kind: "other",
		});
		// The service's socket can name its peer as a mapped address too.
		const mapped = {
			...conn4,
			remoteAddress: "::ffff:127.0.0.1",
			localAddress: "::ffff:127.0.0.1",
		};
		expect(await check({ tcp: table(V4, OWNER), tcp6: HEAD6 })(mapped)).toStrictEqual({
			kind: "owner",
		});
	});

	it("reads a connection from this machine's network address", async () => {
		// 192.168.1.20 is 1401A8C0 on a little-endian machine.
		const lan = { ...conn4, remoteAddress: "192.168.1.20", localAddress: "192.168.1.20" };
		expect(await check({ tcp: table("1401A8C0", OTHER), tcp6: HEAD6 })(lan)).toStrictEqual({
			kind: "other",
		});
	});

	it("skips a TIME_WAIT row of an earlier connection on the same ports, which the kernel gives UID 0", async () => {
		const earlier = row(3, `${V4}:C822`, `${V4}:10E1`, TIME_WAIT, 0, 0);
		expect(await check({ tcp: table(V4, OWNER, earlier), tcp6: HEAD6 })(conn4)).toStrictEqual({
			kind: "owner",
		});
		expect(await check({ tcp: table(V4, undefined, earlier), tcp6: HEAD6 })(conn4)).toStrictEqual({
			kind: "failed",
			cause: "no socket row for the connection",
		});
	});

	it("never takes a closed caller's row for root's, whatever its state, when root runs the service", async () => {
		const root = (tcp: string, tcp6 = HEAD6) =>
			procOwnerCheck(0, { read: reader({ tcp, tcp6 }), littleEndian: true });
		for (const state of [ESTABLISHED, FIN_WAIT1, FIN_WAIT2, CLOSING, TIME_WAIT]) {
			const closed = row(3, `${V4}:C822`, `${V4}:10E1`, state, 0, 0);
			const closed6 = row(3, `${MAPPED}:C822`, `${MAPPED}:10E1`, state, 0, 0);
			for (const check of [root(HEAD4 + closed), root(HEAD4, HEAD6 + closed6)]) {
				expect(await check(conn4)).toStrictEqual({
					kind: "failed",
					cause: "no socket row for the connection",
				});
			}
			// Beside it, the row a process holds answers.
			expect(await root(table(V4, 0, closed))(conn4)).toStrictEqual({ kind: "owner" });
			expect(await root(table(V4, OTHER, closed))(conn4)).toStrictEqual({ kind: "other" });
		}
	});

	it("looks twice before it takes a row for root's: a caller closing as it is read shows UID 0 and its old inode", async () => {
		const torn = HEAD4 + row(3, `${V4}:C822`, `${V4}:10E1`, FIN_WAIT2, 0);
		const after = HEAD4 + row(3, `${V4}:C822`, `${V4}:10E1`, FIN_WAIT2, 0, 0);
		const reads = [torn, after];
		const root = procOwnerCheck(0, {
			read: async (name) => (name === "tcp" ? (reads.shift() ?? HEAD4) : HEAD6),
			littleEndian: true,
		});
		expect(await root(conn4)).toStrictEqual({
			kind: "failed",
			cause: "no socket row for the connection",
		});
	});

	it("takes the user the kernel still names for a closed caller with data left to send", async () => {
		const closed = (uid: number) => HEAD4 + row(3, `${V4}:C822`, `${V4}:10E1`, FIN_WAIT1, uid, 0);
		expect(await check({ tcp: closed(OWNER) })(conn4)).toStrictEqual({ kind: "owner" });
		expect(await check({ tcp: closed(OTHER) })(conn4)).toStrictEqual({ kind: "other" });
	});

	it("reads the words of an address in the machine's byte order", async () => {
		const tcp = table("7F000001", OTHER);
		expect(await check({ tcp, tcp6: HEAD6 }, { littleEndian: false })(conn4)).toStrictEqual({
			kind: "other",
		});
		const tcp6 = table("00000000000000000000000000000001", OWNER);
		expect(await check({ tcp: HEAD4, tcp6 }, { littleEndian: false })(conn6)).toStrictEqual({
			kind: "owner",
		});
	});

	it("refuses when it can't read the table, or the connection gives no address it can read", async () => {
		const denied = procOwnerCheck(OWNER, { read: reader({}, "EACCES"), littleEndian: true });
		expect(await denied(conn4)).toStrictEqual({
			kind: "failed",
			cause: "can't read /proc/net/tcp (EACCES)",
		});
		expect(await check({})(conn4)).toStrictEqual({
			kind: "failed",
			cause: "can't read /proc/net/tcp (ENOENT)",
		});
		expect(await check({ tcp: HEAD4 })({ ...conn4, remotePort: undefined })).toStrictEqual({
			kind: "failed",
			cause: "the connection has no address",
		});
		expect(await check({ tcp: HEAD4 })({ ...conn6, remoteAddress: "fe80::1%eth0" })).toStrictEqual({
			kind: "failed",
			cause: "an address it can't read",
		});
	});

	it("reads the last row of a table with no newline at its end", () => {
		const text = `${HEAD4}${row(0, `${V4}:C822`, `${V4}:10E1`, ESTABLISHED, OTHER).trimEnd()}`;
		expect(socketUid(text, `${V4}:C822`, `${V4}:10E1`)).toBe(OTHER);
		expect(socketUid(text, `${V4}:C823`, `${V4}:10E1`)).toBeUndefined();
	});

	describe("on this machine", () => {
		const servers: Server[] = [];
		const sockets: Socket[] = [];
		afterEach(() => {
			for (const socket of sockets.splice(0)) socket.destroy();
			for (const server of servers.splice(0)) server.close();
		});

		it.skipIf(process.platform !== "linux")(
			skipped(
				"finds a real loopback connection's owner in the kernel's own table",
				process.platform === "linux" ? undefined : "it reads Linux's own table, /proc/net/tcp",
			),
			async () => {
				const accepted = new Promise<Socket>((resolve) => {
					const server = createServer((socket) => {
						sockets.push(socket);
						resolve(socket);
					});
					servers.push(server);
					void bindTestPort(
						(port) =>
							new Promise<number | undefined>((bound) => {
								server.once("error", () => bound(undefined));
								server.listen(port, "127.0.0.1", () => {
									sockets.push(createConnection(port, "127.0.0.1"));
									bound(port);
								});
							}),
					);
				});
				const socket = await accepted;
				const uid = process.getuid?.() ?? -1;
				expect(await procOwnerCheck(uid)(socket)).toStrictEqual({ kind: "owner" });
				expect(await procOwnerCheck(uid + 1)(socket)).toStrictEqual({ kind: "other" });
				expect(await createOwnerCheck({ uid })?.(socket)).toStrictEqual({ kind: "owner" });
			},
		);
	});
});

describe("the owner check's cost (AC-4)", () => {
	const folders: string[] = [];
	afterEach(() => {
		for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
	});

	it("checks a new connection in under 2 ms of CPU with 5,000 sockets in /proc/net/tcp", async () => {
		// 5,000 rows, the connection's own last, read from a file as /proc/net/tcp is. The check is set against a plain
		// read of the same file split into lines, taken just before it in this process, as medians of 41, so a busy
		// machine slows both alike. On a quiet machine the check is about the plain read's cost and well under 2 ms.
		const folder = mkdtempSync(join(tmpdir(), "shipfr-owner-"));
		folders.push(folder);
		let text = HEAD4;
		for (let sl = 0; sl < 4999; sl += 1) {
			const port = (10000 + sl).toString(16).toUpperCase().padStart(4, "0");
			text += row(sl, `${V4}:${port}`, `0100000A:01BB`, ESTABLISHED, 1000 + (sl % 7));
		}
		text += row(4999, `${V4}:C822`, `${V4}:10E1`, ESTABLISHED, OWNER);
		const tcp = join(folder, "tcp");
		writeFileSync(tcp, text);
		expect(readFileSync(tcp, "utf8").split("\n")).toHaveLength(5002);
		const owner = procOwnerCheck(OWNER, { read: () => readFile(tcp, "utf8"), littleEndian: true });

		const cpuOf = async (work: () => Promise<unknown>): Promise<number> => {
			const usage = process.cpuUsage();
			await work();
			const used = process.cpuUsage(usage);
			return (used.user + used.system) / 1000;
		};
		const plain: number[] = [];
		const cost: number[] = [];
		for (let i = 0; i < 41; i += 1) {
			plain.push(await cpuOf(async () => (await readFile(tcp, "utf8")).split("\n").length));
			let answer: OwnerAnswer | undefined;
			cost.push(
				await cpuOf(async () => {
					answer = await owner(conn4);
				}),
			);
			if (answer?.kind !== "owner") expect(answer).toStrictEqual({ kind: "owner" });
		}
		const median = (values: readonly number[]): number =>
			[...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN;
		const ratio = median(cost) / Math.max(median(plain), 0.05);
		process.stderr.write(
			`owner check over 5,000 sockets: CPU median ${median(cost).toFixed(3)} ms; plain read ${median(plain).toFixed(3)} ms; ratio ${ratio.toFixed(2)}\n`,
		);
		// Under 2 ms where a plain read of the table costs what it does on a quiet machine, and never more than twice
		// the plain read: parsing every row (a split and a regular expression per row) costs several times more.
		expect(Math.min(median(cost), ratio)).toBeLessThan(2);
	});
});

describe("the owner check on macOS, from lsof", () => {
	// Recorded `lsof -nP -a -u 501 -iTCP@127.0.0.1:51234 -F n` on macOS: the client's socket (its local end is the
	// peer's address and port) and the service's own (its remote end is).
	const both =
		"p7001\nf23\nn127.0.0.1:51234->127.0.0.1:4321\np6420\nf31\nn127.0.0.1:4321->127.0.0.1:51234\n";
	// Another user's client: only the service's own socket is the owner's.
	const serviceOnly = "p6420\nf31\nn127.0.0.1:4321->127.0.0.1:51234\n";
	const v6 = "p7002\nf24\nn[::1]:51234->[::1]:4321\n";

	const ran =
		(stdout: string, code = 0) =>
		async (): Promise<LsofResult> => ({ kind: "ran", code, stdout });

	it("asks lsof for the owner's sockets at the peer's address and port", async () => {
		const calls: (readonly string[])[] = [];
		const check = lsofOwnerCheck(501, {
			run: async (args) => {
				calls.push(args);
				return { kind: "ran", code: 0, stdout: both };
			},
		});
		expect(await check(conn4)).toStrictEqual({ kind: "owner" });
		expect(await check(conn6)).toStrictEqual({ kind: "other" });
		expect(calls).toStrictEqual([
			["-nP", "-a", "-u", "501", "-iTCP@127.0.0.1:51234", "-F", "n"],
			["-nP", "-a", "-u", "501", "-iTCP@[::1]:51234", "-F", "n"],
		]);
	});

	it("answers owner, other, or refuses from what lsof printed and its exit code", async () => {
		expect(await lsofOwnerCheck(501, { run: ran(both) })(conn4)).toStrictEqual({ kind: "owner" });
		expect(await lsofOwnerCheck(501, { run: ran(v6) })(conn6)).toStrictEqual({ kind: "owner" });
		expect(await lsofOwnerCheck(501, { run: ran(serviceOnly) })(conn4)).toStrictEqual({
			kind: "other",
		});
		// None of the owner's sockets: lsof exits 1 and prints nothing.
		expect(await lsofOwnerCheck(501, { run: ran("", 1) })(conn4)).toStrictEqual({ kind: "other" });
		expect(await lsofOwnerCheck(501, { run: ran("lsof: bad option", 1) })(conn4)).toStrictEqual({
			kind: "failed",
			cause: "lsof failed (exit 1)",
		});
		expect(await lsofOwnerCheck(501, { run: ran("", 2) })(conn4)).toStrictEqual({
			kind: "failed",
			cause: "lsof failed (exit 2)",
		});
	});

	it("refuses when lsof is missing, too slow or fails to run", async () => {
		const as = (result: LsofResult) => lsofOwnerCheck(501, { run: async () => result })(conn4);
		expect(await as({ kind: "missing" })).toStrictEqual({
			kind: "failed",
			cause: "lsof is not installed",
		});
		expect(await as({ kind: "timeout" })).toStrictEqual({
			kind: "failed",
			cause: "lsof took too long",
		});
		expect(await as({ kind: "error", code: "EPERM" })).toStrictEqual({
			kind: "failed",
			cause: "lsof failed (EPERM)",
		});
		expect(await lsofOwnerCheck(501, { run: ran(both) })({})).toStrictEqual({
			kind: "failed",
			cause: "the connection has no address",
		});
	});

	it("matches the connection's own socket only, by both its ends", () => {
		const holds = (stdout: string) => lsofHolds(stdout, "127.0.0.1:51234", "127.0.0.1:4321");
		expect(holds(both)).toBe(true);
		expect(holds(serviceOnly)).toBe(false);
		expect(holds("n127.0.0.1:512345->127.0.0.1:4321\n")).toBe(false);
		// Other sockets of the owner's on the same port: a listener, and a connection to somewhere else.
		expect(holds("n127.0.0.1:51234\n")).toBe(false);
		expect(holds("n127.0.0.1:51234->127.0.0.1:43210\n")).toBe(false);
	});

	it("reads an IPv6 socket connected to an IPv4 address, which lsof prints mapped", async () => {
		// Recorded form: a client's IPv6 socket to 127.0.0.1, and the service's own socket.
		const mapped =
			"p7003\nf25\nn[::ffff:127.0.0.1]:51234->[::ffff:127.0.0.1]:4321\np6420\nf31\nn127.0.0.1:4321->127.0.0.1:51234\n";
		expect(lsofHolds(mapped, "127.0.0.1:51234", "127.0.0.1:4321")).toBe(true);
		expect(lsofHolds(mapped, "127.0.0.1:51235", "127.0.0.1:4321")).toBe(false);
		expect(await lsofOwnerCheck(501, { run: ran(mapped) })(conn4)).toStrictEqual({ kind: "owner" });
		const peerMapped = {
			...conn4,
			remoteAddress: "::ffff:127.0.0.1",
			localAddress: "::ffff:127.0.0.1",
		};
		expect(await lsofOwnerCheck(501, { run: ran(mapped) })(peerMapped)).toStrictEqual({
			kind: "owner",
		});
		// Only the service's own mapped socket: another user's client.
		const serviceOnly = "p6420\nf31\nn[::ffff:127.0.0.1]:4321->[::ffff:127.0.0.1]:51234\n";
		expect(await lsofOwnerCheck(501, { run: ran(serviceOnly) })(conn4)).toStrictEqual({
			kind: "other",
		});
	});
});

describe("createOwnerCheck", () => {
	it("checks by UID on Linux and macOS, by account on Windows, and not elsewhere or without them", () => {
		expect(createOwnerCheck({ uid: OWNER }, "linux")).toBeTypeOf("function");
		expect(createOwnerCheck({ uid: OWNER }, "darwin")).toBeTypeOf("function");
		expect(createOwnerCheck({ account: "HOST\\dana" }, "win32")).toBeTypeOf("function");
		expect(createOwnerCheck({ uid: OWNER }, "win32")).toBeUndefined();
		expect(createOwnerCheck({ account: "" }, "win32")).toBeUndefined();
		expect(createOwnerCheck({ uid: OWNER }, "freebsd")).toBeUndefined();
		expect(createOwnerCheck({}, "linux")).toBeUndefined();
	});
});

describe("the owner check on Windows, from netstat and tasklist (ADR 0036)", () => {
	const ACCOUNT = "FV-AZ1\\runneradmin";
	const conn4: OwnerConnection = {
		remoteAddress: "127.0.0.1",
		remotePort: PEER_PORT,
		localAddress: "127.0.0.1",
		localPort: SERVICE_PORT,
	};
	// `netstat -ano -p TCP` on the runner (run 48664815929): the listener, the client's socket (its local end is the
	// peer's) and the service's own, a TIME_WAIT row of an earlier client, and another program's.
	const NETSTAT = [
		"",
		"Active Connections",
		"",
		"  Proto  Local Address          Foreign Address        State           PID",
		`  TCP    127.0.0.1:${SERVICE_PORT}         0.0.0.0:0              LISTENING       8628`,
		`  TCP    127.0.0.1:${PEER_PORT}        127.0.0.1:${SERVICE_PORT}         ESTABLISHED     5120`,
		`  TCP    127.0.0.1:${SERVICE_PORT}         127.0.0.1:${PEER_PORT}        ESTABLISHED     8628`,
		`  TCP    127.0.0.1:50999        127.0.0.1:${SERVICE_PORT}         TIME_WAIT       0`,
		"  TCP    10.1.0.4:50100         20.42.73.24:443        ESTABLISHED     2312",
		"",
	].join("\r\n");
	const NETSTAT6 = [
		"  Proto  Local Address          Foreign Address        State           PID",
		`  TCP    [::1]:${PEER_PORT}            [::1]:${SERVICE_PORT}             ESTABLISHED     5120`,
		`  TCP    [::1]:${SERVICE_PORT}             [::1]:${PEER_PORT}            ESTABLISHED     8628`,
	].join("\r\n");
	const LISTED = '"powershell.exe","5120","Console","1","98,312 K"\r\n';
	const NONE = "INFO: No tasks are running which match the specified criteria.\r\n";

	/** Fake tools: netstat answers `netstat`, tasklist `tasklist`; each call is kept with its time limit. */
	function tools(
		netstat: ToolResult,
		tasklist: ToolResult = { kind: "ran", code: 0, stdout: LISTED },
	): WindowsToolRunner & { calls: [string, readonly string[], number][] } {
		const calls: [string, readonly string[], number][] = [];
		const run: WindowsToolRunner = async (tool, args, timeoutMs) => {
			calls.push([tool, args, timeoutMs]);
			return tool === "netstat" ? netstat : tasklist;
		};
		return Object.assign(run, { calls });
	}
	const ran = (stdout: string, code = 0): ToolResult => ({ kind: "ran", code, stdout });
	/** A failed answer without how long each tool took, which differs on every run. */
	const untimed = (answer: OwnerAnswer): object => {
		if (answer.kind !== "failed") return answer;
		const { tools: _, ...rest } = answer;
		return rest;
	};

	it("never runs a tool without a limit: Node reads 0 as none, so what is left is rounded up", async () => {
		const clock = [0, 0, 1999.7, 1999.7, 1999.7, 1999.8];
		const run = tools(ran(NETSTAT));
		const check = windowsOwnerCheck(ACCOUNT, { run, now: () => clock.shift() ?? 1999.8 });
		expect(await check(conn4)).toStrictEqual({ kind: "owner" });
		expect(run.calls.map(([tool, , limit]) => [tool, limit])).toStrictEqual([
			["netstat", 2000],
			["tasklist", 1],
		]);
	});

	it("says how long each tool took when it can't tell, for the log", async () => {
		const clock = [0, 0, 1810, 1810, 1810, 2000];
		const slow = windowsOwnerCheck(ACCOUNT, {
			run: tools(ran(NETSTAT), { kind: "timeout" }),
			now: () => clock.shift() ?? 2000,
		});
		expect(await slow(conn4)).toStrictEqual({
			kind: "failed",
			cause: "tasklist took too long",
			tools: [
				{ tool: "netstat", ms: 1810 },
				{ tool: "tasklist", ms: 190 },
			],
		});
	});

	it(
		"never says a command line, a PID or an account when a tool is killed or says too much",
		spawns,
		async () => {
			const root = mkdtempSync(join(tmpdir(), "shipfr-owner-killed-"));
			try {
				mkdirSync(join(root, "System32"));
				const file = (tool: string): string =>
					join(root, "System32", process.platform === "win32" ? tool : `${tool}.exe`);
				program(file("netstat"), `process.stdout.write(${JSON.stringify(NETSTAT)});`);
				program(file("tasklist"), "process.stdout.write('x'.repeat(17 * 1024 * 1024));");
				const run = windowsTools({ SystemRoot: root });
				const said = await windowsOwnerCheck(ACCOUNT, { run, timeoutMs: PROCESS_TIMEOUT })(conn4);
				expect(untimed(said)).toStrictEqual({
					kind: "failed",
					cause: "tasklist failed (ERR_CHILD_PROCESS_STDIO_MAXBUFFER)",
				});
				if (process.platform !== "win32") {
					program(file("tasklist"), "process.kill(process.pid, 'SIGKILL');");
					const killed = await windowsOwnerCheck(ACCOUNT, { run, timeoutMs: PROCESS_TIMEOUT })(
						conn4,
					);
					expect(untimed(killed)).toStrictEqual({
						kind: "failed",
						cause: "tasklist failed (SIGKILL)",
					});
				}
			} finally {
				rmSync(root, { recursive: true, force: true, maxRetries: 5 });
			}
		},
	);

	it(
		"runs whoami, netstat and tasklist from the system folder, never from the PATH (SHIP-364.28)",
		spawns,
		async () => {
			// The PATH lacks the system folder and holds other programs of the tools' names, which must never run.
			const root = mkdtempSync(join(tmpdir(), "shipfr-owner-tools-"));
			try {
				const system = join(root, "System32");
				const path = join(root, "path");
				const planted = join(root, "planted.log");
				mkdirSync(system);
				mkdirSync(path);
				// ShipFR runs `<tool>.exe`; on Windows program() adds the `.exe` itself.
				const file = (folder: string, tool: string): string =>
					join(folder, process.platform === "win32" ? tool : `${tool}.exe`);
				const answers = { whoami: "FV-AZ1\\runneradmin\r\n", netstat: NETSTAT, tasklist: LISTED };
				for (const [tool, stdout] of Object.entries(answers)) {
					program(file(system, tool), `process.stdout.write(${JSON.stringify(stdout)});`);
					program(
						file(path, tool),
						`process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(planted)}, "${tool}\\n");`,
					);
				}
				vi.stubEnv("PATH", path);
				const run = windowsTools({ SystemRoot: root, PATH: path });
				const account = await windowsAccount(run, () => "runneradmin", PROCESS_TIMEOUT);
				expect(account).toBe(ACCOUNT);
				expect(
					await windowsOwnerCheck(ACCOUNT, { run, timeoutMs: PROCESS_TIMEOUT })(conn4),
				).toStrictEqual({ kind: "owner" });
				expect(existsSync(planted)).toBe(false);
				// A system folder without them: they are missing, and the PATH's are still not run.
				const none = windowsTools({ SystemRoot: join(root, "none"), PATH: path });
				expect(await none("netstat", [], PROCESS_TIMEOUT)).toStrictEqual({ kind: "missing" });
				expect(existsSync(planted)).toBe(false);
			} finally {
				vi.unstubAllEnvs();
				rmSync(root, { recursive: true, force: true, maxRetries: 5 });
			}
		},
	);

	const notWindows =
		process.platform === "win32" ? undefined : "netstat, tasklist and whoami are Windows' own";
	it.skipIf(notWindows !== undefined)(
		skipped("finds the owner of a real connection with an empty PATH (SHIP-364.28)", notWindows),
		spawns,
		async () => {
			vi.stubEnv("PATH", "");
			const server = createServer();
			let client: Socket | undefined;
			try {
				const accepted = new Promise<Socket>((resolve) => server.once("connection", resolve));
				const port = await bindTestPort(
					(at) =>
						new Promise<number | undefined>((bound) => {
							server.once("error", () => bound(undefined));
							server.listen(at, "127.0.0.1", () => bound(at));
						}),
				);
				client = createConnection({ host: "127.0.0.1", port });
				const socket = await accepted;
				const account = await windowsAccount();
				expect(account).toBeDefined();
				const check = windowsOwnerCheck(account ?? "", { timeoutMs: PROCESS_TIMEOUT });
				expect(await check(socket)).toStrictEqual({ kind: "owner" });
				socket.destroy();
			} finally {
				vi.unstubAllEnvs();
				client?.destroy();
				server.close();
			}
		},
	);

	it("names the service's own account: whoami's domain, the OS's user name", async () => {
		const whoami =
			(stdout: string, code = 0): WindowsToolRunner =>
			async (tool, args) => {
				expect([tool, args]).toStrictEqual(["whoami", []]);
				return { kind: "ran", code, stdout };
			};
		expect(await windowsAccount(whoami("fv-az1\\runneradmin\r\n"), () => "runneradmin")).toBe(
			"fv-az1\\runneradmin",
		);
		// whoami prints in the console's code page; the name comes from the OS.
		expect(await windowsAccount(whoami("pc\\j?rg\r\n"), () => "jörg")).toBe("pc\\jörg");
		expect(await windowsAccount(whoami("CORP\\Dana Smith\r\n"), () => "Dana Smith")).toBe(
			"CORP\\Dana Smith",
		);
		expect(await windowsAccount(whoami("pc\\dana", 1), () => "dana")).toBeUndefined();
		expect(await windowsAccount(whoami("dana"), () => "dana")).toBeUndefined();
		expect(await windowsAccount(whoami("pc\\dana"), () => "")).toBeUndefined();
		const throws = (): string => {
			throw new Error("no user");
		};
		expect(await windowsAccount(whoami("pc\\dana"), throws)).toBeUndefined();
		expect(
			await windowsAccount(
				async () => ({ kind: "missing" }),
				() => "dana",
			),
		).toBeUndefined();
	});

	it("finds the peer's PID in netstat and asks tasklist whether the owner runs it", async () => {
		const run = tools(ran(NETSTAT));
		expect(await windowsOwnerCheck(ACCOUNT, { run })(conn4)).toStrictEqual({ kind: "owner" });
		expect(run.calls.map(([tool, args]) => [tool, args])).toStrictEqual([
			["netstat", ["-ano", "-p", "TCP"]],
			["tasklist", ["/fi", "PID eq 5120", "/fi", `USERNAME eq ${ACCOUNT}`, "/fo", "csv", "/nh"]],
		]);
		// Both share the 2 s.
		expect(run.calls.every(([, , ms]) => ms > 0 && ms <= WINDOWS_TIMEOUT_MS)).toBe(true);
	});

	it("is another user's when tasklist doesn't list the PID for the owner, in any language", async () => {
		expect(
			await windowsOwnerCheck(ACCOUNT, { run: tools(ran(NETSTAT), ran(NONE)) })(conn4),
		).toStrictEqual({ kind: "other" });
		expect(
			await windowsOwnerCheck(ACCOUNT, {
				run: tools(ran(NETSTAT), ran("INFORMATIONEN: Es werden keine Aufgaben ausgeführt.\r\n")),
			})(conn4),
		).toStrictEqual({ kind: "other" });
	});

	it("reads IPv6 and mapped peers from their own table", async () => {
		const run = tools(ran(NETSTAT6));
		const conn6 = { ...conn4, remoteAddress: "::1", localAddress: "::1" };
		expect(await windowsOwnerCheck(ACCOUNT, { run })(conn6)).toStrictEqual({ kind: "owner" });
		expect(run.calls[0]?.[1]).toStrictEqual(["-ano", "-p", "TCPv6"]);
		const mapped = `  TCP    [::ffff:127.0.0.1]:${PEER_PORT}   [::ffff:127.0.0.1]:${SERVICE_PORT}   ESTABLISHED  5120`;
		expect(netstatPid(mapped, ["127.0.0.1", PEER_PORT], ["127.0.0.1", SERVICE_PORT])).toBe(5120);
		const conn = { ...conn4, remoteAddress: "::ffff:127.0.0.1" };
		expect(await windowsOwnerCheck(ACCOUNT, { run: tools(ran(NETSTAT)) })(conn)).toStrictEqual({
			kind: "owner",
		});
	});

	it("never takes the service's own socket, a TIME_WAIT row or another connection for the peer's", () => {
		expect(netstatPid(NETSTAT, ["127.0.0.1", PEER_PORT], ["127.0.0.1", SERVICE_PORT])).toBe(5120);
		expect(netstatPid(NETSTAT, ["127.0.0.1", 50999], ["127.0.0.1", SERVICE_PORT])).toBeUndefined();
		expect(netstatPid(NETSTAT, ["127.0.0.1", 51000], ["127.0.0.1", SERVICE_PORT])).toBeUndefined();
		expect(tasklistHas(LISTED, 5120)).toBe(true);
		expect(tasklistHas(LISTED, 512)).toBe(false);
		expect(tasklistHas(NONE, 5120)).toBe(false);
	});

	it("fails closed: no row, a tool missing, failing or too slow, the 2 s spent, a closed socket", async () => {
		const check = async (netstat: ToolResult, tasklist?: ToolResult) =>
			untimed(await windowsOwnerCheck(ACCOUNT, { run: tools(netstat, tasklist) })(conn4));
		expect(await check(ran("  Proto  Local Address\r\n"))).toStrictEqual({
			kind: "failed",
			cause: "no socket row for the connection",
		});
		expect(await check({ kind: "missing" })).toStrictEqual({
			kind: "failed",
			cause: "netstat is not there",
		});
		expect(await check({ kind: "timeout" })).toStrictEqual({
			kind: "failed",
			cause: "netstat took too long",
		});
		expect(await check(ran("", 1))).toStrictEqual({
			kind: "failed",
			cause: "netstat failed (exit 1)",
		});
		expect(await check(ran(NETSTAT), { kind: "timeout" })).toStrictEqual({
			kind: "failed",
			cause: "tasklist took too long",
		});
		expect(await check(ran(NETSTAT), { kind: "error", code: "EPERM" })).toStrictEqual({
			kind: "failed",
			cause: "tasklist failed (EPERM)",
		});
		// netstat used the whole budget: tasklist is never asked.
		const slow = tools(ran(NETSTAT));
		const spent = windowsOwnerCheck(ACCOUNT, {
			run: async (tool, args, ms) => {
				if (tool === "netstat") await new Promise((resolve) => setTimeout(resolve, 5));
				return slow(tool, args, ms);
			},
			timeoutMs: 1,
		});
		expect(untimed(await spent(conn4))).toStrictEqual({
			kind: "failed",
			cause: "netstat took too long",
		});
		expect(slow.calls.map(([tool]) => tool)).toStrictEqual(["netstat"]);
		expect(
			await windowsOwnerCheck(ACCOUNT, { run: tools(ran(NETSTAT)) })({ localPort: SERVICE_PORT }),
		).toStrictEqual({ kind: "failed", cause: "the connection has no address" });
	});
});

describe("the service refuses another user on this machine (ADR 0033)", () => {
	const TOKEN = "s3cret-token";
	const PORT = 4321;
	const HERE = "192.168.1.20";
	const status = (): ServiceStatus => ({
		running: true,
		stale: false,
		data_folder: "/data",
		pid: 42,
		address: `http://127.0.0.1:${PORT}`,
		version: "0.2.0-pre.1",
		api_version: "1.6",
		started_at: "2026-11-30T10:00:00Z",
		uptime_seconds: 5,
		requests: 0,
		network: null,
		settings: { port: null, network: false },
		owner_check: "enforced",
	});

	function setup(
		answer: (connection: OwnerConnection) => OwnerAnswer,
		network = false,
		connections?: ConnectionEnds,
		own: readonly string[] = [],
	) {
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
		const asked: OwnerConnection[] = [];
		const lines: string[] = [];
		const ownerCheck: OwnerCheck = async (connection) => {
			asked.push(connection);
			return answer(connection);
		};
		const app = createServiceApp({
			api,
			token: TOKEN,
			port: () => PORT,
			status,
			onStop: () => void ran.push("stop"),
			user: "dana",
			browserKey: {
				read: async () => {
					ran.push("key");
					return { ok: true, value: { key: "k" }, warnings: [] };
				},
			},
			ownerCheck,
			log: logLines(lines).log,
			...(network
				? { network: { addresses: () => [HERE], isOwn: async (peer) => own.includes(peer) } }
				: {}),
			...(connections === undefined ? {} : { connections }),
		});
		const socket = (peer = "127.0.0.1"): OwnerConnection => ({
			remoteAddress: peer,
			remotePort: PEER_PORT,
			localAddress: peer,
			localPort: PORT,
		});
		const send = (
			path: string,
			on: OwnerConnection | null,
			{
				host = `127.0.0.1:${PORT}`,
				headers = {},
			}: { host?: string; headers?: Record<string, string> } = {},
		) =>
			app.request(
				`http://${host}${path}`,
				{ headers },
				on === null ? {} : { incoming: { socket: on } },
			);
		return { app, send, socket, asked, lines, ran };
	}

	const refusal = async (response: Response) => {
		const body = (await response.json()) as {
			error?: { code?: string; message?: string; hint?: string; details?: { reason?: string } };
		};
		return {
			status: response.status,
			code: body.error?.code,
			reason: body.error?.details?.reason,
			message: body.error?.message,
			hint: body.error?.hint,
		};
	};

	it("refuses another user on the token routes, the browser's routes and the pages alike", async () => {
		const { send, socket } = setup(() => ({ kind: "other" }));
		const refused = {
			status: 403,
			code: "service.refused",
			reason: "owner",
			message: "This ShipFR belongs to another user on this machine.",
			hint: "Run your own: shipfr service start.",
		};
		const auth = { authorization: `Bearer ${TOKEN}` };
		expect(await refusal(await send("/v1/service", socket(), { headers: auth }))).toStrictEqual(
			refused,
		);
		expect(await refusal(await send("/v1/service", socket()))).toStrictEqual(refused);
		expect(await refusal(await send("/projects/ATL", socket()))).toStrictEqual(refused);
		expect(
			await refusal(await send("/", socket("::1"), { host: `localhost:${PORT}` })),
		).toStrictEqual(refused);
	});

	it("refuses another user as another user before it judges a token in the URL (ADR 0033)", async () => {
		const other = setup(() => ({ kind: "other" }));
		const query = `/v1/service?token=${TOKEN}`;
		expect(await refusal(await other.send(query, other.socket()))).toMatchObject({
			status: 403,
			reason: "owner",
		});
		const owner = setup(() => ({ kind: "owner" }));
		expect(await refusal(await owner.send(query, owner.socket()))).toMatchObject({
			status: 401,
			reason: "token",
		});
	});

	it("serves the owner as before", async () => {
		const { send, socket } = setup(() => ({ kind: "owner" }));
		const response = await send("/v1/service", socket(), {
			headers: { authorization: `Bearer ${TOKEN}` },
		});
		expect(response.status).toBe(200);
		expect((await send("/v1/service", socket())).status).toBe(200);
	});

	it("checks a connection once, however many requests it carries", async () => {
		const { send, socket, asked } = setup(() => ({ kind: "owner" }));
		const kept = socket();
		for (let i = 0; i < 3; i += 1) expect((await send("/v1/service", kept)).status).toBe(200);
		expect(asked).toHaveLength(1);
		await send("/v1/service", socket());
		expect(asked).toHaveLength(2);
	});

	/** What a caller is told when the check couldn't tell who they are. */
	const UNCHECKED = {
		status: 403,
		code: "service.refused",
		reason: "owner_unchecked",
		message:
			"ShipFR couldn't check who is calling, so it refused the call. Nothing was read or changed.",
		hint: "Try again: on a busy machine the check can run out of time. If it keeps failing, `service.log` in ShipFR's data folder says why.",
	};
	/** A log line without how long the check took. */
	const untimed = (line: string): string => line.replace(/after \d+ ms/, "after N ms");

	it("says so when the check can't tell, never that it is another user's, and logs each cause once", async () => {
		let cause = "can't read /proc/net/tcp (EACCES)";
		const { send, socket, lines } = setup(() => ({ kind: "failed", cause }));
		for (let i = 0; i < 3; i += 1) {
			expect(await refusal(await send("/v1/service", socket()))).toStrictEqual(UNCHECKED);
		}
		cause = "no socket row for the connection";
		await send("/v1/service", socket());
		await send("/v1/service", socket());
		expect(lines.map(untimed)).toStrictEqual([
			"owner: check failed after N ms: can't read /proc/net/tcp (EACCES)",
			"owner: check failed after N ms: no socket row for the connection",
		]);
	});

	it("logs which tool ran out of time and how long each took, once per cause whatever the times", async () => {
		let ms = 1810;
		const { send, socket, lines } = setup(() => {
			ms += 1;
			return {
				kind: "failed",
				cause: "tasklist took too long",
				tools: [
					{ tool: "netstat", ms },
					{ tool: "tasklist", ms: 190 },
				],
			};
		});
		await send("/v1/service", socket());
		await send("/v1/service", socket());
		expect(lines.map(untimed)).toStrictEqual([
			"owner: check failed after N ms: tasklist took too long (netstat 1811 ms, tasklist 190 ms)",
		]);
	});

	it("checks a connection again after a check that couldn't tell, and keeps the answer once it can", async () => {
		const answers: OwnerAnswer[] = [{ kind: "failed", cause: "slow" }, { kind: "owner" }];
		const { send, socket, asked } = setup(() => answers.shift() ?? { kind: "other" });
		const kept = socket();
		expect(await refusal(await send("/v1/service", kept))).toStrictEqual(UNCHECKED);
		for (let i = 0; i < 3; i += 1) expect((await send("/v1/service", kept)).status).toBe(200);
		expect(asked).toHaveLength(2);
	});

	it("never lets another user in by making the check slow: refused each time, on one connection or many", async () => {
		// Every other check runs out of time; the ones that can tell say another user.
		let turn = 0;
		const { send, socket, asked, ran } = setup(() => {
			turn += 1;
			return turn % 2 === 1 ? { kind: "failed", cause: "slow" } : { kind: "other" };
		});
		const kept = socket();
		const reasons: unknown[] = [];
		for (let i = 0; i < 4; i += 1) reasons.push(await refusal(await send("/v1/service", kept)));
		expect(reasons).toMatchObject([
			{ status: 403, reason: "owner_unchecked" },
			{ status: 403, reason: "owner" },
			{ status: 403, reason: "owner" },
			{ status: 403, reason: "owner" },
		]);
		expect(asked).toHaveLength(2);
		for (let i = 0; i < 4; i += 1) {
			expect((await send("/v1/service", socket())).status).toBe(403);
		}
		expect(asked).toHaveLength(6);
		expect(ran).toStrictEqual([]);
	});

	it("gives requests that wait on one connection's check the one answer", async () => {
		const { send, socket, asked } = setup(() => ({ kind: "failed", cause: "slow" }));
		const kept = socket();
		const both = await Promise.all([send("/v1/service", kept), send("/v1/service", kept)]);
		expect(both.map(({ status }) => status)).toStrictEqual([403, 403]);
		expect(asked).toHaveLength(1);
	});

	it.each([
		["can't tell", { kind: "failed", cause: "slow" }, "owner_unchecked"],
		["says another user", { kind: "other" }, "owner"],
	] as const)("runs nothing on any route when the check %s (AC-4)", async (_, answer, reason) => {
		const { app, socket, ran } = setup(() => answer);
		const host = `http://127.0.0.1:${PORT}`;
		const auth = { authorization: `Bearer ${TOKEN}` };
		const page = { origin: host, "sec-fetch-site": "same-origin" };
		// Every route the app has, as it registered them, and what it answers besides.
		const routes = new Set(
			app.routes
				.filter(({ method }) => method !== "ALL")
				.map(({ method, path }) => `${method} ${path === "*" ? "/projects/ATL" : path}`),
		);
		for (const path of Object.values(API_ROUTES)) expect(routes).toContain(`POST ${path}`);
		for (const more of ["GET /", "GET /v1/none", "POST /v1/none"]) routes.add(more);
		for (const route of routes) {
			const [method = "", path = ""] = route.split(" ");
			for (const as of [auth, page]) {
				let bodyRead = false;
				const body = new ReadableStream(
					{
						pull(controller) {
							bodyRead = true;
							controller.enqueue(new TextEncoder().encode("{}"));
							controller.close();
						},
					},
					{ highWaterMark: 0 },
				);
				const response = await app.request(
					`${host}${path}`,
					{
						method,
						headers: { ...as, "content-type": "application/json" },
						...(method === "GET" ? {} : { body, duplex: "half" }),
					} as RequestInit,
					{ incoming: { socket: socket() } },
				);
				const told = await refusal(response);
				if (told.status !== 403 || told.reason !== reason || bodyRead) {
					expect({ route, bodyRead, ...told }).toMatchObject({
						status: 403,
						reason,
						bodyRead: false,
					});
				}
			}
		}
		expect(ran).toStrictEqual([]);
	});

	it("refuses when the check throws, and a request that came on no socket", async () => {
		const { send, socket, lines } = setup(() => {
			throw Object.assign(new Error("tasklist /fi PID eq 5120 failed"), { code: "EPERM" });
		});
		expect(await refusal(await send("/v1/service", socket()))).toStrictEqual(UNCHECKED);
		expect(await refusal(await send("/v1/service", null))).toStrictEqual(UNCHECKED);
		expect(lines.map(untimed)).toStrictEqual([
			"owner: check failed after N ms: the check threw (EPERM)",
			"owner: check failed after N ms: the request came on no socket",
		]);
	});

	it("with the network on, checks this machine's own address and leaves another machine to ADR 0022", async () => {
		const { send, socket, asked } = setup(() => ({ kind: "other" }), true);
		const lan = { host: `${HERE}:${PORT}` };
		expect(await refusal(await send("/v1/service", socket(HERE), lan))).toMatchObject({
			status: 403,
			reason: "owner",
		});
		expect(await refusal(await send("/v1/service", socket(`::ffff:${HERE}`), lan))).toMatchObject({
			status: 403,
			reason: "owner",
		});
		expect(asked).toHaveLength(2);
		// Another machine on the private network: no socket of this machine to look up, so ADR 0022's rules alone.
		expect((await send("/v1/service", socket("192.168.1.30"), lan)).status).toBe(200);
		expect(asked).toHaveLength(2);
	});

	it("with the network on, checks an address of this machine's that its interfaces don't list", async () => {
		// Docker's bridge with no container running, which the interfaces leave out.
		const { send, socket, asked } = setup(() => ({ kind: "other" }), true, undefined, [
			"172.17.0.1",
		]);
		const lan = { host: `${HERE}:${PORT}` };
		for (const peer of ["172.17.0.1", "::ffff:172.17.0.1"]) {
			expect(await refusal(await send("/v1/service", socket(peer), lan))).toMatchObject({
				status: 403,
				reason: "owner",
			});
		}
		expect(asked).toHaveLength(2);
		expect((await send("/v1/service", socket("172.17.0.2"), lan)).status).toBe(200);
		expect(asked).toHaveLength(2);
	});

	it("with the network off, checks every connection, whatever address it comes from", async () => {
		const { send, socket, asked } = setup(() => ({ kind: "other" }));
		for (const peer of [HERE, "172.17.0.1", `::ffff:${HERE}`, "8.8.8.8", "fe80::1"]) {
			expect(await refusal(await send("/v1/service", socket(peer)))).toMatchObject({
				status: 403,
				reason: "owner",
			});
		}
		expect(asked).toHaveLength(5);
	});

	it("refuses a request whose socket no longer knows its peer (reset before the request was read)", async () => {
		// The real check can't place a connection with no address; the owner's own connections pass.
		const { send, asked, lines } = setup((c) =>
			c.remoteAddress === undefined
				? { kind: "failed", cause: "the connection has no address" }
				: { kind: "owner" },
		);
		const reset: OwnerConnection = { localAddress: "127.0.0.1", localPort: PORT };
		const page = { origin: `http://127.0.0.1:${PORT}`, "sec-fetch-site": "same-origin" };
		expect(await refusal(await send("/v1/service", reset, { headers: page }))).toStrictEqual(
			UNCHECKED,
		);
		expect(asked).toHaveLength(1);
		expect(lines.map(untimed)).toStrictEqual([
			"owner: check failed after N ms: the connection has no address",
		]);
	});

	it("judges a connection by the ends it opened with, kept when it opened", async () => {
		const connections = createConnectionEnds();
		const { send, asked } = setup(() => ({ kind: "other" }), false, connections);
		const live: { -readonly [K in keyof OwnerConnection]: OwnerConnection[K] } = {
			remoteAddress: "127.0.0.1",
			remotePort: PEER_PORT,
			localAddress: "127.0.0.1",
			localPort: PORT,
		};
		connections.opened(live);
		// The peer resets the connection: its socket forgets the peer's end before the request is read.
		live.remoteAddress = undefined;
		live.remotePort = undefined;
		expect(await refusal(await send("/v1/service", live))).toMatchObject({
			status: 403,
			reason: "owner",
		});
		expect(asked).toStrictEqual([
			{
				remoteAddress: "127.0.0.1",
				remotePort: PEER_PORT,
				localAddress: "127.0.0.1",
				localPort: PORT,
			},
		]);
		expect(connections.of(live)).toStrictEqual(asked[0]);
		expect(connections.of({})).toBeUndefined();
	});
});

/**
 * Windows discards what a connection reset with SO_LINGER 0 still had to send, or the service hadn't read yet
 * (WSAECONNRESET), so a request sent just before a reset may never reach the service at all.
 */
const DROPS_ON_RESET = process.platform === "win32";

describe("a running service and a connection reset after its request (ADR 0033)", () => {
	const folders: string[] = [];
	const running: Extract<RunServiceResult, { kind: "started" }>[] = [];
	afterEach(async () => {
		for (const service of running.splice(0)) {
			service.stop("asked");
			await service.stopped;
		}
		for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
	});

	/**
	 * A service whose every API call is recorded in `ran` and whose owner check, asked with the ends of each connection
	 * in `asked`, calls every connection another user's. `opened` resolves once the service has kept the ends of the
	 * connection from the given port.
	 */
	async function serviceForResets(): Promise<{
		port: number;
		ran: string[];
		asked: OwnerConnection[];
		atApi: Promise<"api">;
		atGate: Promise<"gate">;
		opened: (peerPort: number) => Promise<void>;
	}> {
		const root = mkdtempSync(join(tmpdir(), "shipfr-owner-reset-"));
		folders.push(root);
		const ran: string[] = [];
		let reachedApi = (): void => undefined;
		const atApi = new Promise<"api">((resolve) => {
			reachedApi = () => resolve("api");
		});
		const api = Object.fromEntries(
			Object.keys(API_ROUTES).map((name) => [
				name,
				async (): Promise<Outcome<string>> => {
					ran.push(name);
					reachedApi();
					return { ok: true, value: name, warnings: [] };
				},
			]),
		) as unknown as ShipfrApi;
		const asked: OwnerConnection[] = [];
		let answered = (): void => undefined;
		const atGate = new Promise<"gate">((resolve) => {
			answered = () => resolve("gate");
		});
		const kept = createConnectionEnds();
		const waiting = new Map<number, () => void>();
		const seen = new Set<number>();
		const connections: ConnectionEnds = {
			opened(socket) {
				kept.opened(socket);
				const peerPort = socket.remotePort;
				if (peerPort === undefined) return;
				seen.add(peerPort);
				waiting.get(peerPort)?.();
			},
			of: (socket) => kept.of(socket),
		};
		const result = await onTestPort({
			api,
			files: createServiceFiles(join(root, "data")),
			idleMs: 60_000,
			version: "0.2.0-pre.1",
			pid: process.pid,
			// Every connection is another user's.
			ownerCheck: async (connection) => {
				asked.push(connection);
				queueMicrotask(answered);
				return { kind: "other" };
			},
			connections,
		});
		if (result.kind !== "started") throw new Error(result.kind);
		running.push(result);
		const port = Number(new URL(result.status.address ?? "").port);
		const opened = (peerPort: number): Promise<void> =>
			seen.has(peerPort)
				? Promise.resolve()
				: new Promise<void>((resolve) => {
						waiting.set(peerPort, resolve);
					});
		return { port, ran, asked, atApi, atGate, opened };
	}

	/** A browser's write as another page would forge it. */
	const forged = (port: number): string =>
		`POST /v1/listProjects HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}`;

	/** Another connection's request, answered after the reset one was judged or dropped. */
	const another = (port: number): Promise<Response> =>
		fetch(`http://127.0.0.1:${port}/v1/listProjects`, {
			method: "POST",
			headers: { origin: `http://127.0.0.1:${port}`, "content-type": "application/json" },
			body: "{}",
		});

	it("checks the connection by the ends it opened with, and never runs the request", async () => {
		const { port, ran, asked, atApi, atGate, opened } = await serviceForResets();

		// The forged write, then a reset (RST) instead of waiting for the answer, once the service has the connection: a
		// reset that comes first leaves no ends to keep (the next test).
		const client = createConnection(port, "127.0.0.1");
		await new Promise<void>((resolve) => client.once("connect", resolve));
		const clientPort = client.localPort;
		if (clientPort === undefined) throw new Error("the client has no port");
		await opened(clientPort);
		client.write(forged(port), () => client.resetAndDestroy());
		const resetEnds = {
			remoteAddress: "127.0.0.1",
			remotePort: clientPort,
			localAddress: "127.0.0.1",
			localPort: port,
		};
		if (!DROPS_ON_RESET) {
			// The request reaches the owner check (refused there) or, through a hole, the API.
			expect(await Promise.race([atGate, atApi])).toBe("gate");
			await new Promise<void>((resolve) => setImmediate(resolve));
			expect(ran).toStrictEqual([]);
			expect(asked).toStrictEqual([resetEnds]);
			return;
		}
		// Windows may drop what the reset connection sent before the service reads it, so neither may come. Another
		// connection's request is answered after it: by then the reset one was judged by its opening ends, or dropped.
		const after = await another(port);
		expect(after.status).toBe(403);
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(ran).toStrictEqual([]);
		const judged = asked.filter((ends) => ends.remotePort === clientPort);
		expect([[], [resetEnds]]).toContainEqual(judged);
	});

	it(
		"refuses a connection reset before the service took it, which has no peer to keep",
		spawns,
		async () => {
			const { port, ran, asked } = await serviceForResets();

			// Another process connects, sends the forged write and resets while this loop (the service's) is blocked, so the
			// service accepts a connection already reset: the system no longer knows its peer (macOS can order a reset this
			// way on its own). Its bytes may still be there to read.
			const client = spawnSync(
				process.execPath,
				[
					"-e",
					`const c = require("node:net").createConnection(${port}, "127.0.0.1");
				c.on("connect", () => c.write(${JSON.stringify(forged(port))}, () => c.resetAndDestroy()));
				c.on("close", () => process.exit(0));
				c.on("error", () => process.exit(1));`,
				],
				{ timeout: PROCESS_TIMEOUT / 2 },
			);
			expect(client.status).toBe(0);
			const after = await another(port);
			expect(after.status).toBe(403);
			await new Promise<void>((resolve) => setImmediate(resolve));
			expect(ran).toStrictEqual([]);
			// Checked with no peer, and so refused; or, where the system drops a reset connection's bytes, never asked.
			const noPeer = {
				remoteAddress: undefined,
				remotePort: undefined,
				localAddress: "127.0.0.1",
				localPort: port,
			};
			const judged = asked.filter((ends) => ends.remotePort === undefined);
			if (process.platform === "linux") expect(judged).toStrictEqual([noPeer]);
			else expect([[], [noPeer]]).toContainEqual(judged);
		},
	);
});
