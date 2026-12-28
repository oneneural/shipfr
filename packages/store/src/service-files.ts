import { randomBytes } from "node:crypto";
import { constants, existsSync, readFileSync, statSync } from "node:fs";
import {
	chmod,
	type FileHandle,
	lstat,
	mkdir,
	open,
	readFile,
	stat,
	unlink,
} from "node:fs/promises";
import { hostname, platform } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { CredentialSource } from "@shipfr/core";
import { replaceFile } from "./atomic.ts";
import {
	type FileOps,
	HELD_FILE_BOUND_MS,
	heldOnWindows,
	nodeFileOps,
	type WriteHandle,
} from "./file-ops.ts";
import { errorCode, ioFailure } from "./io-failure.ts";
import { type JudgedLock, judgeLock, type LockFrom } from "./lock.ts";
import { type LockMachine, type Machine, parseLockMachine, thisMachine } from "./machine.ts";
import { inTurn, isAbandoned, isPrompt, isStillOwn } from "./stale-locks.ts";
import { makeDataFolder } from "./windows-acl.ts";

/** Who holds the service lock: one running service, for its whole life. */
export interface ServiceLock {
	/** A random id for this run of the service, also in its record, so a record and a lock can be matched. */
	readonly session: string;
	readonly pid: number;
	readonly host: string;
	readonly started_at: string;
}

/** How a running service was started, kept in its record so a restart can start the next one alike (SHIP-421). */
export interface ServiceStarted {
	/**
	 * True only for one ShipFR started in the background itself. One run in a terminal or by a supervisor, such as
	 * systemd, is whoever's runs it, and ShipFR never restarts it.
	 */
	readonly background: boolean;
	/** Its idle timeout, from `SHIPFR_SERVICE_IDLE_MS` or the default. */
	readonly idle_ms: number;
	/** The `SHIPFR_PROJECTS_HOME` it was started with; null for none. */
	readonly projects_home: string | null;
	/** The user's home it was started with, which `~/ShipFR` is in: an agent's own may be a sandbox's. */
	readonly home: string;
}

/**
 * `service/replacing.json` (SHIP-421): one ShipFR is replacing an older service with a newer one. Made with O_EXCL before
 * the old one is asked to stop, so one process at a time does it, and read by whichever process starts the next service,
 * which then keeps the old one's port and settings and logs who asked. Removed once that service runs.
 */
export interface ServiceHandover {
	readonly schema_version: 1;
	/** The replaced service's session, pid, release and port. */
	readonly session: string;
	readonly pid: number;
	readonly version: string;
	readonly port: number;
	readonly started: ServiceStarted;
	/** What asked for it, for the log: `shipfr open`, or an agent's `shipfr mcp start` and its actor. */
	readonly asked_by: string;
	readonly at: string;
}

/** `service/service.json`: how a client finds and reaches the running service. Mode 0600: it holds the tokens. */
export interface ServiceRecord extends ServiceLock {
	readonly schema_version: 1;
	/** `http://127.0.0.1:<port>`. */
	readonly address: string;
	readonly port: number;
	/** The per-session bearer token every request must carry. */
	readonly token: string;
	/**
	 * The per-session read token (ADR 0035): a request that carries it may call only the read methods. Absent from a
	 * record an older service wrote, which still reads.
	 */
	readonly read_token?: string;
	/** The shipfr version the service runs. */
	readonly version: string;
	/**
	 * The HTTP API version it serves (SHIP-421). Absent from an older service's record: agent sessions of its release
	 * refuse any other release's service, so ShipFR never replaces it by itself.
	 */
	readonly api_version?: string;
	/** How it was started; absent when it doesn't say, which counts as not ShipFR's own to restart. */
	readonly started?: ServiceStarted;
}

export interface ServiceFilesState {
	readonly record: ServiceRecord | null;
	readonly lock: ServiceLock | null;
	/** The lock's holder is certainly gone (`judgeLock`). */
	readonly lockDead: boolean;
	/** A lock file that can't be read as one and is older than a few seconds: a crash while it was written. */
	readonly lockBroken: boolean;
	/**
	 * A lock file that can't be read as one yet and is younger than that: a service that has just created it and is
	 * writing it, so it is starting.
	 */
	readonly lockStarting: boolean;
}

/** What is there now, with the lock judged by all that can be learned of this computer. */
export interface ExaminedServiceFiles extends ServiceFilesState {
	/** Where the lock was written, as seen from here; null when no lock can be read. */
	readonly lockFrom: LockFrom | null;
	/** The lock's service would answer at its record's address here if it ran (`judgeLock`). */
	readonly answersHere: boolean;
	/** The paths of the lock and the record that exist, readable or not. */
	readonly present: readonly string[];
}

/**
 * `service/busy.json` (SHIP-707): the file a running service has been working on for a while, answering nothing. Written
 * by the service's own watching thread and removed once it goes on; a killed service leaves it, so `readBusy` gives only
 * the one of the service that holds the lock.
 */
interface ServiceBusy {
	readonly schema_version: 1;
	readonly session: string;
	/** The project's folder, and the file in it. */
	readonly project: string;
	readonly file: string;
	readonly since: string;
}

/** Which files are left by a service that no longer runs. */
export interface StaleFiles {
	readonly lock: boolean;
	readonly record: boolean;
}

/** What calls off a start that is under way: `shipfr service stop` was run, or the service's folder was removed. */
export type CalledOff = "stopped" | "folder_removed";

export type ServiceClaim =
	| { readonly claimed: true }
	| { readonly claimed: false; readonly holder: ServiceLock | null }
	| { readonly claimed: false; readonly holder: null; readonly calledOff: CalledOff };

/** The stop mark of a service folder in which nobody has asked for a stop. */
export const NO_STOP = "none";
/** The stop mark when `stop.json` can't be read or holds something else: the same at every look, so a start goes on. */
const UNREADABLE_STOP = "unreadable";

/** The service's files in the data folder: its lock, its record, its log and its notes, all in `service/` (mode 0700). */
export interface ServiceFiles {
	readonly dataFolder: string;
	readonly folder: string;
	readonly recordPath: string;
	readonly lockPath: string;
	readonly logPath: string;
	readonly busyPath: string;
	/** What is there now. Never creates anything, not even the data folder. */
	read(): Promise<ServiceFilesState>;
	/**
	 * The same, for the service's own commands: on macOS it asks the system's tools which computer and boot this is, so a
	 * lock whose pid another process has since got, or from before a rename, is found dead too. `read`, which every
	 * command calls, starts no process.
	 */
	examine(): Promise<ExaminedServiceFiles>;
	/**
	 * Takes the lock for `lock.session` (O_EXCL), breaking one left by a process that is gone. Of several processes that
	 * meet at such a lock one gets it.
	 *
	 * `after` is for a service ShipFR starts in the background: the stop mark its starter read. The lock is then taken only
	 * while nothing has called that start off (SHIP-757), looked at before and after, and the folder, which the starter
	 * made, is never made here. A stop marks first and looks for a lock then, so one of the two always sees the other.
	 */
	claim(lock: ServiceLock, after?: string): Promise<ServiceClaim>;
	/**
	 * Which stop was asked for last (SHIP-757): its random id, `NO_STOP` for none yet, or null with no service folder. Ids
	 * are only compared for being the same, so no clock counts. A start reads it before anything else.
	 */
	stopMark(): Promise<string | null>;
	/**
	 * Marks that a stop is asked for, which calls off every start that is under way. `service stop` does it before it looks
	 * for a service. Writes nothing without a service folder. False when the mark can't be written, so that a start under
	 * way isn't called off: never thrown, since a stop goes on without it.
	 */
	markStop(): Promise<boolean>;
	/** What has called off a start that read `after` as its stop mark, or null when it may go on. */
	calledOff(after: string | null): Promise<CalledOff | null>;
	/** Writes the record atomically, mode 0600. */
	writeRecord(record: ServiceRecord): Promise<void>;
	/** Removes the record, only if it is this session's. */
	removeRecord(session: string): Promise<void>;
	/** Removes the lock, only if it is this session's. */
	releaseLock(session: string): Promise<void>;
	/**
	 * Removes files left by a service that no longer runs. `unreachable` says a client found nothing answering at the
	 * record's address, which proves a live-looking lock stale (its pid was reused) if it was written here, in this
	 * process's network; another computer's service never answers at 127.0.0.1 here. Returns whether anything went.
	 */
	removeStale(options: { readonly unreachable: boolean }): Promise<boolean>;
	/**
	 * Makes the note that this process replaces a service. False when another process's note is there and under
	 * `HANDOVER_MS` old, so that one is doing it.
	 */
	claimHandover(handover: ServiceHandover): Promise<boolean>;
	/** The note of a replacement going on, or null for none, one that can't be read or one older than `HANDOVER_MS`. */
	readHandover(): Promise<ServiceHandover | null>;
	/** Removes the note, only if it is about this session's service. */
	removeHandover(session: string): Promise<void>;
	/** The file the service that holds the lock is busy with, or null for none, or when that service is gone. */
	readBusy(): Promise<ServiceBusy | null>;
	/**
	 * Opens the log for a new service, mode 0600: emptied, unless a service holds the lock, whose lines stay. Every write
	 * goes to its end, so no writer's line lands on another's.
	 */
	openLog(): Promise<FileHandle>;
	/** The log's last lines, or "" when there is none. */
	readLogTail(lines: number): Promise<string>;
}

/** How long a replacement may take: longer than a stop waits for calls in flight (60 s) and a start for its answer. */
export const HANDOVER_MS = 120_000;

/**
 * The service's files under `<data folder>/service/`. The folder is created 0700 and checked on every claim (a
 * folder, not a link, owned by this user); the files are 0600, whatever the data folder's own mode.
 */
export function createServiceFiles(
	dataFolder: string,
	{
		fileOps,
		platform: os = platform(),
		heldBoundMs = HELD_FILE_BOUND_MS,
		machine = thisMachine,
	}: {
		readonly fileOps?: FileOps;
		/** Whose rules: on win32 a lock create refused as held is tried again for a moment. Default: this system's. */
		readonly platform?: NodeJS.Platform;
		/** How long that create is tried again; `HELD_FILE_BOUND_MS` when omitted. */
		readonly heldBoundMs?: number;
		/** This computer, named in the lock and used to judge another's; tests pass their own. */
		readonly machine?: Machine;
	} = {},
): ServiceFiles {
	const ops = fileOps ?? nodeFileOps;
	const folder = join(dataFolder, "service");
	const recordPath = join(folder, "service.json");
	const lockPath = join(folder, "service.lock");
	const logPath = join(folder, "service.log");
	const handoverPath = join(folder, "replacing.json");
	const busyPath = join(folder, "busy.json");
	const stopPath = join(folder, "stop.json");

	const look = async (me: LockMachine | null): Promise<ExaminedServiceFiles> => {
		const recordText = await readText(recordPath);
		const lockText = await readText(lockPath);
		const lock = parseLock(lockText);
		const unreadable = lockText !== null && lock === null;
		const lockBroken = unreadable && (await isAbandoned(lockPath));
		let judged: JudgedLock | null = null;
		if (lock !== null) {
			const its = parseLockMachine(parseJson(lockText)?.machine);
			const holder = { ...lock, ...(its === null ? {} : { machine: its }) };
			judged = await judgeLock(holder, folder, me, machine);
		}
		return {
			record: parseRecord(recordText),
			lock,
			lockDead: judged?.dead === true,
			lockBroken,
			lockStarting: unreadable && !lockBroken,
			lockFrom: judged?.from ?? null,
			answersHere: judged?.answersHere === true,
			present: [
				...(lockText === null ? [] : [lockPath]),
				...(recordText === null ? [] : [recordPath]),
			],
		};
	};
	const examine = async (): Promise<ExaminedServiceFiles> => look(await machine.load());

	const unlinkIf = async (path: string, session: string, parse: typeof parseLock) => {
		const current = parse(await readText(path));
		if (current?.session !== session) return false;
		await unlink(path).catch(() => undefined);
		return true;
	};

	/**
	 * Removes a lock its process left: the one of `session`, or with null one left unwritten. It is read again and removed
	 * in a turn (`inTurn`), so never the lock another start has made in its place. False when nothing was removed: it is
	 * another's by now, another process has the turn, or the system refused.
	 */
	const dropLock = async (session: string | null): Promise<boolean> => {
		const turn = await inTurn(folder, async () => {
			const current = parseLock(await readText(lockPath));
			const same =
				session === null
					? current === null && (await isAbandoned(lockPath))
					: current?.session === session;
			if (!same) return false;
			return unlink(lockPath).then(
				() => true,
				() => false,
			);
		});
		return turn.kind === "had" && turn.value;
	};

	const stopMark = async (): Promise<string | null> => {
		const until = Date.now() + heldBoundMs;
		for (;;) {
			try {
				const stop = parseJson(await readFile(stopPath, "utf8"))?.stop;
				return typeof stop === "string" ? stop : UNREADABLE_STOP;
			} catch (error) {
				if (errorCode(error) === "ENOENT") return existsSync(folder) ? NO_STOP : null;
				// Another stop is replacing it just now, which Windows refuses a reader.
				if (!heldOnWindows(error, os) || Date.now() >= until) return UNREADABLE_STOP;
				await sleep(10);
			}
		}
	};
	const calledOff = async (after: string | null): Promise<CalledOff | null> => {
		const now = await stopMark();
		// The start itself makes a folder that wasn't there.
		if (now === after || (after === null && now === NO_STOP)) return null;
		return now === null || now === NO_STOP ? "folder_removed" : "stopped";
	};

	/** Takes the lock in the folder that is there (`claim`). */
	const take = async (lock: ServiceLock): Promise<ServiceClaim> => {
		const me = await machine.load();
		const written = me === null ? lock : { ...lock, machine: me };
		const until = Date.now() + heldBoundMs;
		for (let attempt = 0; attempt < 5 || Date.now() < until; attempt += 1) {
			const began = Date.now();
			if (await tryCreate(ops, lockPath, written, os, heldBoundMs)) {
				if (isPrompt(began, Date.now())) return { claimed: true };
				// So slow that another start may have taken it for one left unwritten, and removed it.
				const isOwn = async () => parseLock(await readText(lockPath))?.session === lock.session;
				const own = await isStillOwn(folder, isOwn, { until: Date.now() + heldBoundMs });
				if (own === true) return { claimed: true };
				if (own === null) {
					await unlinkIf(lockPath, lock.session, parseLock);
					break;
				}
				continue;
			}
			const state = await examine();
			if (!state.lockDead && !state.lockBroken) return { claimed: false, holder: state.lock };
			// Another start may be removing it: it is looked at again in a moment.
			if (!(await dropLock(state.lock?.session ?? null))) await sleep(10);
		}
		return { claimed: false, holder: (await examine()).lock };
	};

	return {
		dataFolder,
		folder,
		recordPath,
		lockPath,
		logPath,
		busyPath,
		async read() {
			const {
				lockFrom: _from,
				answersHere: _answers,
				present: _present,
				...state
			} = await look(machine.known());
			return state;
		},
		examine,

		async claim(lock, after) {
			if (after === undefined) {
				await ensureFolder(dataFolder, folder);
				return take(lock);
			}
			const off = async (): Promise<ServiceClaim | null> => {
				const why = await calledOff(after);
				return why === null ? null : { claimed: false, holder: null, calledOff: why };
			};
			const before = await off();
			if (before !== null) return before;
			let claim: ServiceClaim;
			try {
				await checkFolder(folder);
				claim = await take(lock);
			} catch (error) {
				// The folder went just now.
				const gone = await off();
				if (gone === null) throw error;
				return gone;
			}
			const since = claim.claimed ? await off() : null;
			if (since === null) return claim;
			await unlinkIf(lockPath, lock.session, parseLock);
			return since;
		},

		stopMark,
		calledOff,

		async markStop() {
			try {
				await checkFolder(folder);
				const stop = {
					schema_version: 1,
					stop: randomBytes(16).toString("hex"),
					at: new Date().toISOString(),
				};
				await replaceFile(stopPath, new TextEncoder().encode(`${JSON.stringify(stop)}\n`), {
					mode: 0o600,
					...(fileOps === undefined ? {} : { ops: fileOps }),
				});
				return true;
			} catch {
				// With no service folder there is no start in the background to call off.
				return !existsSync(folder);
			}
		},

		async writeRecord(record) {
			try {
				await replaceFile(recordPath, new TextEncoder().encode(`${JSON.stringify(record)}\n`), {
					mode: 0o600,
					...(fileOps === undefined ? {} : { ops: fileOps }),
				});
			} catch (error) {
				throw ioFailure("write the service record", recordPath, error);
			}
		},

		async removeRecord(session) {
			await unlinkIf(recordPath, session, parseRecord);
		},

		async releaseLock(session) {
			await unlinkIf(lockPath, session, parseLock);
		},

		async removeStale({ unreachable }) {
			const state = await examine();
			const stale = staleFiles(state, { unreachable });
			let removed = false;
			if (stale.lock) removed = await dropLock(state.lock?.session ?? null);
			if (stale.record && state.record !== null) {
				removed = (await unlinkIf(recordPath, state.record.session, parseRecord)) || removed;
			}
			return removed;
		},

		async claimHandover(handover) {
			await ensureFolder(dataFolder, folder);
			for (let attempt = 0; attempt < 2; attempt += 1) {
				if (await tryCreate(ops, handoverPath, handover, os, heldBoundMs)) return true;
				if (!(await olderThan(handoverPath, HANDOVER_MS))) return false;
				// Left by a process that died while it replaced a service.
				await unlink(handoverPath).catch(() => undefined);
			}
			return false;
		},

		async readHandover() {
			const handover = parseHandover(await readText(handoverPath));
			return handover === null || (await olderThan(handoverPath, HANDOVER_MS)) ? null : handover;
		},

		async removeHandover(session) {
			if (parseHandover(await readText(handoverPath))?.session !== session) return;
			await unlink(handoverPath).catch(() => undefined);
		},

		async readBusy() {
			const busy = parseBusy(await readText(busyPath));
			if (busy === null) return null;
			const { lock, lockDead } = await look(machine.known());
			return lock?.session === busy.session && !lockDead ? busy : null;
		},

		async openLog() {
			await ensureFolder(dataFolder, folder);
			try {
				// A start removes a lock left behind before it opens the log: one still there is that of a service another start
				// has just made, and the log is where that one writes.
				const inUse = existsSync(lockPath);
				// Emptied as it is opened: Windows lets no handle that only appends cut a file.
				const { O_APPEND, O_CREAT, O_TRUNC, O_WRONLY } = constants;
				const flags = O_WRONLY | O_CREAT | O_APPEND | (inUse ? 0 : O_TRUNC);
				const handle = await open(logPath, flags, 0o600);
				// A log that is already there keeps its mode.
				await handle.chmod(0o600);
				return handle;
			} catch (error) {
				throw ioFailure("open the service log", logPath, error);
			}
		},

		async readLogTail(lines) {
			const text = (await readText(logPath)) ?? "";
			return text.trimEnd().split("\n").slice(-lines).join("\n");
		},
	};
}

/**
 * Which files a service that no longer runs left behind. A lock is stale when its holder is gone, when it can't be
 * read (a crash while writing it), or when its record's address answers nothing though its service would answer here
 * (the pid was reused); another computer's or container's address is not this one's. A record is
 * stale when no lock of its session remains: the service writes its lock before its record and removes its record
 * before its lock.
 */
export function staleFiles(
	state: ServiceFilesState & Pick<ExaminedServiceFiles, "answersHere">,
	{ unreachable }: { readonly unreachable: boolean },
): StaleFiles {
	const { lock, record } = state;
	const lockStale =
		(lock !== null && state.lockDead) ||
		(lock === null && state.lockBroken) ||
		(lock !== null && unreachable && state.answersHere && record?.session === lock.session);
	const lockRemains = lock !== null && !lockStale;
	const recordStale = record !== null && !(lockRemains && lock?.session === record.session);
	return { lock: lockStale, record: recordStale };
}

/**
 * Whether the service of `session` stopped cleanly (or is stopping): its record is gone and its lock is still held by
 * a live process or released. A clean stop removes the record first and never cuts a call it ran (SHIP-326), so a
 * client cut off with no answer may then run the call another way. A crash leaves the record, or the lock with a dead
 * process, and a new service's lock hides what happened: false for each.
 */
export function stoppedCleanly(state: ServiceFilesState, session: string): boolean {
	const { record, lock } = state;
	if (record?.session === session) return false;
	return lock === null
		? !state.lockStarting && !state.lockBroken
		: lock.session === session && !state.lockDead;
}

async function ensureFolder(dataFolder: string, folder: string): Promise<void> {
	try {
		await makeDataFolder(dataFolder);
		await mkdir(folder, { mode: 0o700 }).catch((error: unknown) => {
			if (errorCode(error) !== "EEXIST") throw error;
		});
	} catch (error) {
		throw ioFailure("create the service folder", folder, error);
	}
	await checkFolder(folder);
}

/** Refuses a service folder that is a link, a file or another user's, and makes it private again. */
async function checkFolder(folder: string): Promise<void> {
	let info: Awaited<ReturnType<typeof lstat>>;
	try {
		info = await lstat(folder);
	} catch (error) {
		throw ioFailure("check the service folder", folder, error);
	}
	const uid = process.getuid?.();
	if (!info.isDirectory() || (uid !== undefined && info.uid !== uid)) {
		throw ioFailure(
			"use the service folder",
			folder,
			new Error(
				info.isDirectory()
					? "it belongs to another user"
					: "it is not a folder (a link or a file is never followed)",
			),
		);
	}
	if ((info.mode & 0o077) !== 0) {
		try {
			await chmod(folder, 0o700);
		} catch (error) {
			throw ioFailure("make the service folder private", folder, error);
		}
	}
}

/**
 * Creates the lock with O_EXCL, then writes it: a reader can find it empty or half-written for a moment, which `read`
 * reports as `lockStarting`. On Windows a lock a stopping service is deleting refuses the create (`heldOnWindows`)
 * until its last handle closes: that is tried again for up to `boundMs`, then counted as held.
 */
async function tryCreate(
	ops: FileOps,
	path: string,
	content: object,
	os: NodeJS.Platform,
	boundMs: number,
): Promise<boolean> {
	let handle: WriteHandle;
	const until = Date.now() + boundMs;
	let delay = 10;
	for (;;) {
		try {
			handle = await ops.open(path, "wx", 0o600);
			break;
		} catch (error) {
			if (errorCode(error) === "EEXIST") return false;
			if (!heldOnWindows(error, os)) throw ioFailure("create the service lock", path, error);
			if (Date.now() >= until) return false;
			await sleep(delay);
			delay = Math.min(delay * 2, 250);
		}
	}
	try {
		await handle.writeFile(new TextEncoder().encode(`${JSON.stringify(content)}\n`));
		await handle.sync();
	} finally {
		await handle.close();
	}
	return true;
}

async function readText(path: string): Promise<string | null> {
	try {
		return await readFile(path, "utf8");
	} catch {
		return null;
	}
}

async function olderThan(path: string, ms: number): Promise<boolean> {
	try {
		return Date.now() - (await stat(path)).mtimeMs > ms;
	} catch {
		return false;
	}
}

/**
 * ShipFR's own live credentials for the secret detector (ADR 0033): the running service's token and read token (ADR
 * 0035), read from its record when the record changes (by its stats), never logged. No record, or one that can't be
 * read: none.
 */
export function createLiveCredentials(dataFolder: string): CredentialSource {
	const recordPath = join(dataFolder, "service", "service.json");
	let seen: { readonly stats: string; readonly tokens: readonly string[] } | undefined;
	return {
		live(): readonly string[] {
			let stats: string;
			try {
				const info = statSync(recordPath);
				stats = `${info.ino}:${info.size}:${info.mtimeMs}`;
			} catch {
				seen = undefined;
				return [];
			}
			if (seen?.stats === stats) return seen.tokens;
			let record: Record<string, unknown> | null;
			try {
				record = parseJson(readFileSync(recordPath, "utf8"));
			} catch {
				record = null;
			}
			const tokens = [record?.token, record?.read_token].filter(
				(token): token is string => typeof token === "string" && token.length > 0,
			);
			seen = { stats, tokens };
			return seen.tokens;
		},
	};
}

function parseJson(text: string | null): Record<string, unknown> | null {
	if (text === null) return null;
	try {
		const value: unknown = JSON.parse(text);
		return typeof value === "object" && value !== null && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

function parseLock(text: string | null): ServiceLock | null {
	const v = parseJson(text);
	if (
		v === null ||
		typeof v.session !== "string" ||
		typeof v.pid !== "number" ||
		typeof v.host !== "string" ||
		typeof v.started_at !== "string"
	) {
		return null;
	}
	return { session: v.session, pid: v.pid, host: v.host, started_at: v.started_at };
}

function parseRecord(text: string | null): ServiceRecord | null {
	const v = parseJson(text);
	const lock = parseLock(text);
	if (
		v === null ||
		lock === null ||
		v.schema_version !== 1 ||
		typeof v.address !== "string" ||
		typeof v.port !== "number" ||
		typeof v.token !== "string" ||
		typeof v.version !== "string"
	) {
		return null;
	}
	return {
		...lock,
		schema_version: 1,
		address: v.address,
		port: v.port,
		token: v.token,
		...(typeof v.read_token === "string" ? { read_token: v.read_token } : {}),
		version: v.version,
		...(typeof v.api_version === "string" ? { api_version: v.api_version } : {}),
		...startedOf(v.started),
	};
}

/** How the service was started, as `{ started }`, or nothing when that isn't told whole. */
function startedOf(value: unknown): { readonly started?: ServiceStarted } {
	if (typeof value !== "object" || value === null) return {};
	const { background, idle_ms, projects_home, home } = value as Partial<
		Record<keyof ServiceStarted, unknown>
	>;
	if (typeof background !== "boolean" || typeof idle_ms !== "number") return {};
	if (typeof projects_home !== "string" && projects_home !== null) return {};
	if (typeof home !== "string") return {};
	return { started: { background, idle_ms, projects_home, home } };
}

function parseHandover(text: string | null): ServiceHandover | null {
	const v = parseJson(text);
	const { started } = startedOf(v?.started);
	if (
		v === null ||
		started === undefined ||
		v.schema_version !== 1 ||
		typeof v.session !== "string" ||
		typeof v.pid !== "number" ||
		typeof v.version !== "string" ||
		typeof v.port !== "number" ||
		typeof v.asked_by !== "string" ||
		typeof v.at !== "string"
	) {
		return null;
	}
	const { session, pid, version, port, asked_by, at } = v;
	return { schema_version: 1, session, pid, version, port, started, asked_by, at };
}

function parseBusy(text: string | null): ServiceBusy | null {
	const v = parseJson(text);
	if (
		v === null ||
		v.schema_version !== 1 ||
		typeof v.session !== "string" ||
		typeof v.project !== "string" ||
		typeof v.file !== "string" ||
		typeof v.since !== "string"
	) {
		return null;
	}
	const { session, project, file, since } = v;
	return { schema_version: 1, session, project, file, since };
}

/** The lock a service on this host, in this process, takes. */
export function serviceLockFor(session: string, pid: number, startedAt: Date): ServiceLock {
	return { session, pid, host: hostname(), started_at: startedAt.toISOString() };
}
