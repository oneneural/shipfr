import { type ExecFileException, execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { endianness, platform, tmpdir, userInfo } from "node:os";
import { windowsTool } from "@shipfr/store";

/**
 * The owner check (ADR 0033): which OS user holds the other end of a connection from this machine. Only the
 * service's own user (the owner) may reach it; another user's connection is refused, token or not. The answer:
 *
 * - `owner`: the connection's other end belongs to the owner;
 * - `other`: it belongs to someone else (on macOS: it isn't among the owner's sockets);
 * - `failed`: the check couldn't tell, so the connection is refused too (fail closed), with the cause for the log and,
 *   where more than one tool was asked, how long each took. The cause is fixed words and a code: no process, account or
 *   command line, and nothing a caller could vary to fill the log, which has each cause once.
 */
export type OwnerAnswer =
	| { readonly kind: "owner" }
	| { readonly kind: "other" }
	| {
			readonly kind: "failed";
			readonly cause: string;
			readonly tools?: readonly { readonly tool: string; readonly ms: number }[];
	  };

/** One connection as the service's socket sees it: the peer is `remote`, the service's end is `local`. */
export interface OwnerConnection {
	readonly remoteAddress?: string | undefined;
	readonly remotePort?: number | undefined;
	readonly localAddress?: string | undefined;
	readonly localPort?: number | undefined;
}

/** Finds who holds the other end of one connection. */
export type OwnerCheck = (connection: OwnerConnection) => Promise<OwnerAnswer>;

/**
 * The ends of each connection, kept when it opens. A socket the peer resets before its request is read forgets its
 * own ends (`getpeername` fails), so the service judges every request by the ends its connection opened with.
 */
export interface ConnectionEnds {
	/** Keeps a new connection's ends: the server's `connection` event calls it. */
	opened(socket: OwnerConnection & object): void;
	/** The ends kept for a socket; none for one `opened` never saw. */
	of(socket: object): OwnerConnection | undefined;
}

export function createConnectionEnds(): ConnectionEnds {
	const kept = new WeakMap<object, OwnerConnection>();
	return {
		opened(socket) {
			kept.set(socket, {
				remoteAddress: socket.remoteAddress,
				remotePort: socket.remotePort,
				localAddress: socket.localAddress,
				localPort: socket.localPort,
			});
		},
		of: (socket) => kept.get(socket),
	};
}

/** How long `lsof` may take before the check gives up and refuses (ADR 0033). */
export const LSOF_TIMEOUT_MS = 2000;

/** How long Windows' `netstat` and `tasklist` may take together before the check gives up and refuses (ADR 0036). */
export const WINDOWS_TIMEOUT_MS = 2000;

/** The service's own OS user: a UID on Linux and macOS, an account (`HOST\dana`, `DOMAIN\dana`) on Windows. */
export interface ServiceOwner {
	readonly uid?: number | undefined;
	readonly account?: string | undefined;
}

/**
 * The owner check for this platform and user: `/proc/net/tcp` on Linux, `lsof` on macOS, `netstat` and `tasklist` on
 * Windows (ADR 0036). None on other systems, or without the owner's UID (or on Windows their account): the service
 * then reports `owner_check: "unavailable"` and serves as before (ADR 0033, call 2).
 */
export function createOwnerCheck(
	owner: ServiceOwner,
	system: NodeJS.Platform = platform(),
): OwnerCheck | undefined {
	if (system === "win32") {
		return owner.account === undefined || owner.account === ""
			? undefined
			: windowsOwnerCheck(owner.account);
	}
	if (owner.uid === undefined) return undefined;
	if (system === "linux") return procOwnerCheck(owner.uid);
	if (system === "darwin") return lsofOwnerCheck(owner.uid);
	return undefined;
}

/** The ends of a connection, checked to be whole: none when the socket can't say (it has closed). */
function endsOf(
	connection: OwnerConnection,
): { peer: string; peerPort: number; service: string; servicePort: number } | undefined {
	const { remoteAddress, remotePort, localAddress, localPort } = connection;
	if (
		remoteAddress === undefined ||
		remotePort === undefined ||
		localAddress === undefined ||
		localPort === undefined
	) {
		return undefined;
	}
	return {
		peer: remoteAddress,
		peerPort: remotePort,
		service: localAddress,
		servicePort: localPort,
	};
}

/** A file of `/proc/net` (`tcp` or `tcp6`), read whole. */
export type ProcReader = (name: "tcp" | "tcp6") => Promise<string>;

/**
 * Linux: the row of `/proc/net/tcp` (an IPv4 peer) or `/proc/net/tcp6` (`::1`, a mapped address, or an IPv4 peer
 * whose client used an IPv6 socket) whose local address is the peer's address and port and whose remote address is
 * the service's: that is the peer's socket, and its `uid` column is its owner. Every row is readable without root.
 */
export function procOwnerCheck(
	ownerUid: number,
	options: { readonly read?: ProcReader; readonly littleEndian?: boolean } = {},
): OwnerCheck {
	const read = options.read ?? ((name) => readFile(`/proc/net/${name}`, "utf8"));
	const little = options.littleEndian ?? endianness() === "LE";
	return async (connection) => {
		const ends = endsOf(connection);
		if (ends === undefined) return { kind: "failed", cause: "the connection has no address" };
		const peer = unmapped(ends.peer);
		const service = unmapped(ends.service);
		const tables: ["tcp" | "tcp6", string, string][] = [];
		const peer4 = ipv4Bytes(peer);
		const service4 = ipv4Bytes(service);
		if (peer4 !== undefined && service4 !== undefined) {
			tables.push(["tcp", word(peer4, little), word(service4, little)]);
			tables.push(["tcp6", hex6(mappedBytes(peer4), little), hex6(mappedBytes(service4), little)]);
		} else {
			const peer6 = ipv6Bytes(peer);
			const service6 = ipv6Bytes(service);
			if (peer6 === undefined || service6 === undefined) {
				return { kind: "failed", cause: "an address it can't read" };
			}
			tables.push(["tcp6", hex6(peer6, little), hex6(service6, little)]);
		}
		const look = async (): Promise<number | OwnerAnswer> => {
			for (const [name, peerHex, serviceHex] of tables) {
				let text: string;
				try {
					text = await read(name);
				} catch (error) {
					// No IPv6 on this machine: no tcp6 table, so no IPv6 socket either.
					if (name === "tcp6" && errorCode(error) === "ENOENT") continue;
					return {
						kind: "failed",
						cause: `can't read /proc/net/${name} (${errorCode(error) ?? "error"})`,
					};
				}
				const uid = socketUid(
					text,
					`${peerHex}:${port4(ends.peerPort)}`,
					`${serviceHex}:${port4(ends.servicePort)}`,
				);
				if (uid !== undefined) return uid;
			}
			return { kind: "failed", cause: "no socket row for the connection" };
		};
		let found = await look();
		// The kernel before 6.17 reads a row's UID and its inode one after the other, so a socket closed in between shows
		// UID 0 beside its old inode. A closed socket has none from then on: root's is believed when a second look agrees.
		if (found === 0 && ownerUid === 0) found = await look();
		if (typeof found !== "number") return found;
		return found === ownerUid ? { kind: "owner" } : { kind: "other" };
	};
}

/**
 * The `uid` column of the row of a `/proc/net/tcp` or `tcp6` text whose local and remote addresses are these
 * (`0100007F:C350`); undefined when there is none. A socket no process holds any more (closed, whatever its state,
 * TIME_WAIT included) has inode 0, and the kernel writes its UID as 0 unless it still knows whose it was: such a row
 * of UID 0 is no one's, never root's, and is skipped. A row is
 * `sl local remote st tx_queue:rx_queue tr:tm->when retrnsmt uid timeout inode ...`. One string search per row found,
 * not a parse of every row, so 5,000 sockets cost one scan of the text.
 */
export function socketUid(text: string, local: string, remote: string): number | undefined {
	const needle = ` ${local} ${remote} `;
	let at = text.indexOf(needle);
	while (at !== -1) {
		const start = at + needle.length;
		const end = text.indexOf("\n", start);
		const [, , , , uid, , inode] = text
			.slice(start, end === -1 ? undefined : end)
			.trim()
			.split(/\s+/);
		const held = Number(inode) > 0;
		if (uid !== undefined && /^\d+$/.test(uid) && (held || Number(uid) !== 0)) return Number(uid);
		at = text.indexOf(needle, start);
	}
	return undefined;
}

/** How `lsof` answered: its output and exit code, or that it isn't there or took too long. */
export type LsofResult =
	| { readonly kind: "ran"; readonly code: number; readonly stdout: string }
	| { readonly kind: "missing" }
	| { readonly kind: "timeout" }
	/** The system error's code or the signal that ended it, never its message, which repeats the command line. */
	| { readonly kind: "error"; readonly code: string };

/** Runs `lsof` with these arguments. */
export type LsofRunner = (args: readonly string[]) => Promise<LsofResult>;

/**
 * macOS: `lsof -nP -a -u <owner> -iTCP@<peer>:<port> -F n` lists the owner's TCP sockets with the peer's address and
 * port at either end. Without root lsof shows only the owner's own processes, so another user's socket is not
 * listed. The service's own socket is listed too (its remote end is the peer), so only a row whose local end is the
 * peer's and whose remote end is the service's counts. Exit 1 with no output means none was found.
 */
export function lsofOwnerCheck(
	ownerUid: number,
	options: { readonly run?: LsofRunner; readonly timeoutMs?: number } = {},
): OwnerCheck {
	const run = options.run ?? runLsof(options.timeoutMs ?? LSOF_TIMEOUT_MS);
	return async (connection) => {
		const ends = endsOf(connection);
		if (ends === undefined) return { kind: "failed", cause: "the connection has no address" };
		const peer = lsofHost(unmapped(ends.peer));
		const service = `${lsofHost(unmapped(ends.service))}:${ends.servicePort}`;
		const result = await run([
			"-nP",
			"-a",
			"-u",
			String(ownerUid),
			`-iTCP@${peer}:${ends.peerPort}`,
			"-F",
			"n",
		]);
		switch (result.kind) {
			case "missing":
				return { kind: "failed", cause: "lsof is not installed" };
			case "timeout":
				return { kind: "failed", cause: "lsof took too long" };
			case "error":
				return { kind: "failed", cause: `lsof failed (${result.code})` };
			default:
				if (lsofHolds(result.stdout, `${peer}:${ends.peerPort}`, service)) return { kind: "owner" };
				if (result.code === 0 || (result.code === 1 && result.stdout.trim() === "")) {
					return { kind: "other" };
				}
				return { kind: "failed", cause: `lsof failed (exit ${result.code})` };
		}
	};
}

/**
 * Whether `lsof -F n` output has the socket whose local end is `local` (`127.0.0.1:51234` or `[::1]:51234`) and whose
 * remote end is `remote`. An IPv6 socket connected to an IPv4 address is printed mapped
 * (`[::ffff:127.0.0.1]:51234`), and is the same end.
 */
export function lsofHolds(stdout: string, local: string, remote: string): boolean {
	return stdout.split("\n").some((line) => {
		if (!line.startsWith("n")) return false;
		const [from = "", to = ""] = line.slice(1).trim().split("->").map(plainEnd);
		return from === local && to === remote;
	});
}

/** An end as lsof prints it, a mapped IPv4 address as the plain one. */
function plainEnd(end: string): string {
	const mapped = /^\[::ffff:(\d+\.\d+\.\d+\.\d+)\](:\d+)$/i.exec(end);
	return mapped === null ? end : `${mapped[1]}${mapped[2]}`;
}

function runLsof(timeoutMs: number): LsofRunner {
	return (args) =>
		new Promise((resolve) => {
			execFile(
				"/usr/sbin/lsof",
				args,
				{ timeout: timeoutMs, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
				(error, stdout) => resolve(ranOf(error, stdout)),
			);
		});
}

/**
 * How a tool `execFile` ran ended. Node's own message is never taken: it repeats the command line, which on Windows
 * names the caller's process and the owner's account. A system error's code comes first, since too much output also
 * counts as killed.
 */
function ranOf(error: ExecFileException | null, stdout: string): LsofResult {
	if (error === null) return { kind: "ran", code: 0, stdout };
	const { code, killed, signal } = error;
	if (code === "ENOENT") return { kind: "missing" };
	if (typeof code === "string") return { kind: "error", code };
	if (killed === true) return { kind: "timeout" };
	if (typeof code === "number") return { kind: "ran", code, stdout };
	return { kind: "error", code: signal ?? "no exit code" };
}

/** How a Windows tool answered: its output and exit code, or that it isn't there or took too long. */
export type ToolResult = LsofResult;

/** Runs Windows' `netstat` or `tasklist` with these arguments, within `timeoutMs`. */
export type WindowsToolRunner = (
	tool: "netstat" | "tasklist" | "whoami",
	args: readonly string[],
	timeoutMs: number,
) => Promise<ToolResult>;

/**
 * Windows (ADR 0036, call 4): `netstat -ano -p TCP` (or `TCPv6`) lists every TCP socket with its process, without
 * administrator rights; the row whose local end is the peer's and whose remote end is the service's is the peer's
 * socket, and its PID the peer's process. `tasklist /fi "PID eq <pid>" /fi "USERNAME eq <owner>"` lists that process
 * only if it runs as the owner: another user's, or one whose user `tasklist` can't read, isn't listed. Both runs share
 * one 2 s deadline; past it, a tool missing or failing, or no row, the check fails closed, saying how long each took.
 */
export function windowsOwnerCheck(
	account: string,
	options: {
		readonly run?: WindowsToolRunner;
		readonly timeoutMs?: number;
		/** Tests only: the clock the deadline and the tools' times are read from, in milliseconds. */
		readonly now?: () => number;
	} = {},
): OwnerCheck {
	const run = options.run ?? windowsTools();
	const budget = options.timeoutMs ?? WINDOWS_TIMEOUT_MS;
	const now = options.now ?? (() => performance.now());
	return async (connection) => {
		const ends = endsOf(connection);
		if (ends === undefined) return { kind: "failed", cause: "the connection has no address" };
		const start = now();
		const tools: { tool: string; ms: number }[] = [];
		const ask = async (
			tool: "netstat" | "tasklist",
			args: readonly string[],
		): Promise<ToolResult> => {
			const asked = now();
			// Rounded up: Node takes whole milliseconds, and 0 as no limit at all.
			const result = await run(tool, args, Math.ceil(budget - (asked - start)));
			tools.push({ tool, ms: Math.round(now() - asked) });
			return result;
		};
		const failed = (cause: string): OwnerAnswer => ({ kind: "failed", cause, tools });
		const peer = unmapped(ends.peer);
		const service = unmapped(ends.service);
		const table = ipv4Bytes(peer) === undefined ? "TCPv6" : "TCP";
		const netstat = await ask("netstat", ["-ano", "-p", table]);
		if (netstat.kind !== "ran" || netstat.code !== 0) return failed(whyNot("netstat", netstat));
		const pid = netstatPid(netstat.stdout, [peer, ends.peerPort], [service, ends.servicePort]);
		if (pid === undefined) return failed("no socket row for the connection");
		if (now() - start >= budget) return failed("netstat took too long");
		const tasklist = await ask("tasklist", [
			"/fi",
			`PID eq ${pid}`,
			"/fi",
			`USERNAME eq ${account}`,
			"/fo",
			"csv",
			"/nh",
		]);
		if (tasklist.kind !== "ran" || tasklist.code !== 0) return failed(whyNot("tasklist", tasklist));
		return tasklistHas(tasklist.stdout, pid) ? { kind: "owner" } : { kind: "other" };
	};
}

/** Why the answer of a tool that didn't run and exit 0 can't be used. */
function whyNot(tool: string, result: ToolResult): string {
	switch (result.kind) {
		case "missing":
			return `${tool} is not there`;
		case "timeout":
			return `${tool} took too long`;
		case "error":
			return `${tool} failed (${result.code})`;
		default:
			return `${tool} failed (exit ${result.code})`;
	}
}

/**
 * The PID of the TCP socket `netstat -ano` lists with this local end and this remote end, each an address and a port;
 * undefined when there is none. An IPv6 address is written in brackets, an IPv4 peer of an IPv6 socket as
 * `[::ffff:127.0.0.1]`. A row of PID 0 (a closed socket the system keeps, TIME_WAIT) is no one's. The state's word is
 * in the system's language, so only the addresses and the PID are read.
 */
export function netstatPid(
	text: string,
	local: readonly [string, number],
	remote: readonly [string, number],
): number | undefined {
	const forms = ([address, port]: readonly [string, number]): string[] =>
		address.includes(":")
			? [`[${address}]:${port}`]
			: [`${address}:${port}`, `[::ffff:${address}]:${port}`];
	const locals = forms(local).map((form) => form.toLowerCase());
	const remotes = forms(remote).map((form) => form.toLowerCase());
	for (const line of text.split(/\r?\n/)) {
		const [proto, from, to, ...rest] = line.trim().split(/\s+/);
		if (proto?.toUpperCase() !== "TCP" || from === undefined || to === undefined) continue;
		if (!locals.includes(from.toLowerCase()) || !remotes.includes(to.toLowerCase())) continue;
		const pid = rest.at(-1);
		if (pid !== undefined && /^\d+$/.test(pid) && pid !== "0") return Number(pid);
	}
	return undefined;
}

/**
 * Whether `tasklist /fo csv /nh` lists the process `pid`: a row whose second column is it. Anything else, the
 * `INFO: No tasks are running…` line in any language included, means it isn't listed.
 */
export function tasklistHas(text: string, pid: number): boolean {
	return text.split(/\r?\n/).some((line) => line.trim().split('","')[1] === String(pid));
}

/**
 * On Windows, the account this process runs as, `<domain>\\<user>` as `tasklist` names it (ADR 0036): the domain (or
 * the computer's name, for a local account) from `whoami`, the user's name from the OS, since `whoami` prints in the
 * console's code page. Undefined when either can't be told: the service then has no owner check, as before.
 */
export async function windowsAccount(
	run: WindowsToolRunner = windowsTools(),
	user: () => string = () => userInfo().username,
	timeoutMs = 10_000,
): Promise<string | undefined> {
	const result = await run("whoami", [], timeoutMs);
	if (result.kind !== "ran" || result.code !== 0) return undefined;
	const domain = /^([^\\\s]+)\\[^\\]+$/.exec(result.stdout.trim())?.[1];
	let name: string;
	try {
		name = user();
	} catch {
		return undefined;
	}
	return domain === undefined || name.trim() === "" ? undefined : `${domain}\\${name}`;
}

/**
 * Windows' own tools, by their full path in the system folder `env` names (this process's environment by default),
 * never from the PATH (`windowsTool`). They run in the system's temporary folder for this user, which no other user
 * can write to.
 */
export function windowsTools(
	env?: Readonly<Record<string, string | undefined>>,
): WindowsToolRunner {
	return (tool, args, timeoutMs) => {
		if (timeoutMs <= 0) return Promise.resolve({ kind: "timeout" });
		return new Promise((resolve) => {
			execFile(
				windowsTool(tool, env),
				args,
				{
					cwd: tmpdir(),
					timeout: timeoutMs,
					windowsHide: true,
					encoding: "utf8",
					maxBuffer: 16 * 1024 * 1024,
				},
				(error, stdout) => resolve(ranOf(error, stdout)),
			);
		});
	};
}

/** An address as lsof writes it: IPv6 in brackets. */
function lsofHost(address: string): string {
	return address.includes(":") ? `[${address}]` : address;
}

/** An IPv4-mapped IPv6 address (`::ffff:127.0.0.1`) as its IPv4 address. */
function unmapped(address: string): string {
	return /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(address) ? address.slice(7) : address;
}

function ipv4Bytes(address: string): number[] | undefined {
	const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
	if (match === null) return undefined;
	const bytes = match.slice(1).map(Number);
	return bytes.every((byte) => byte <= 255) ? bytes : undefined;
}

/** The 16 bytes of an IPv6 address (`::1`, `fe80::1`); undefined for anything else, a zone included. */
function ipv6Bytes(address: string): number[] | undefined {
	if (!/^[0-9a-f:]+$/i.test(address)) return undefined;
	const halves = address.split("::");
	if (halves.length > 2) return undefined;
	const groups = (part: string | undefined): string[] =>
		part === undefined || part === "" ? [] : part.split(":");
	const head = groups(halves[0]);
	const tail = groups(halves[1]);
	const missing = 8 - head.length - tail.length;
	if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined;
	const all = [...head, ...Array<string>(halves.length === 1 ? 0 : missing).fill("0"), ...tail];
	const bytes: number[] = [];
	for (const group of all) {
		if (group.length === 0 || group.length > 4) return undefined;
		const value = Number.parseInt(group, 16);
		bytes.push(value >> 8, value & 0xff);
	}
	return bytes;
}

/** `::ffff:a.b.c.d` as 16 bytes. */
function mappedBytes(ipv4: readonly number[]): number[] {
	return [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, ...ipv4];
}

/**
 * The kernel prints each 32-bit word of an address as `%08X` of its value in host order: on a little-endian machine
 * 127.0.0.1 is `0100007F`.
 */
function word(bytes: readonly number[], little: boolean): string {
	const ordered = little ? [...bytes].reverse() : bytes;
	return ordered
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("")
		.toUpperCase();
}

function hex6(bytes: readonly number[], little: boolean): string {
	let text = "";
	for (let at = 0; at < 16; at += 4) text += word(bytes.slice(at, at + 4), little);
	return text;
}

function port4(port: number): string {
	return port.toString(16).toUpperCase().padStart(4, "0");
}

/** A system error's code, such as `EACCES`; undefined for any other error. */
export function errorCode(error: unknown): string | undefined {
	const code = (error as { code?: unknown } | null)?.code;
	return typeof code === "string" ? code : undefined;
}
