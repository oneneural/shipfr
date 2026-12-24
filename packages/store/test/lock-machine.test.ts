import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, platform } from "node:os";
import { join } from "node:path";
import { PortFailure } from "@shipfr/core";
import { beforeAll, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { PROCESS_TIMEOUT, spawns } from "../../../test/timeouts.ts";
import { plainFileOps } from "../src/file-ops.ts";
import { createFileProjectLocks, createServiceFiles, elsewhere } from "../src/index.ts";
import {
	createMachine,
	type LockMachine,
	localMount,
	type Machine,
	type MachineSystem,
	parseLockMachine,
	platformUuid,
	thisMachine,
} from "../src/machine.ts";
import { tempFolder } from "./temp.ts";

// SHIP-399: a lock left by a process that is gone is broken although the computer's name changed since, and a lock whose
// process may still run never is: another computer's, another container's, a cloned machine's, or one that says too
// little to tell. Every rule holds for the service lock and for a project's.

const UID = "019b3fa1-2ce8-7000-8000-000000000001";
const OLD_NAME = `${hostname()}-before`;
/** The first process table of a Linux boot; a container's or a WSL2 distribution's has another number. */
const FIRST_PIDS = "pid:[4026531836]";
const MINE: LockMachine = { id: "computer-a", boot: "boot-2", pids: FIRST_PIDS, net: "net:[1]" };
/** A container's process table, as the coordinator's `unshare` case showed one. */
const CONTAINER = "pid:[4026533070]";

/** A process that has ended, and one that runs. */
let gone = 0;
const running = process.pid;
beforeAll(async () => {
	const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore", env: childEnv({}) });
	await once(child, "exit");
	gone = child.pid ?? 0;
}, PROCESS_TIMEOUT);

/** This computer as a test says it is, counting what it had to look up. */
function fake(
	machine: LockMachine | null,
	{ ownDisk = true, os = "linux" }: { ownDisk?: boolean; os?: NodeJS.Platform } = {},
): Machine & { loads: () => number } {
	let loads = 0;
	return {
		os,
		known: () => machine,
		load: async () => {
			loads += 1;
			return machine;
		},
		ownDisk: async () => ownDisk,
		loads: () => loads,
	};
}

interface Case {
	readonly name: string;
	readonly lock: {
		readonly host?: string;
		readonly pid?: () => number;
		readonly machine?: LockMachine;
	};
	readonly me?: LockMachine | null;
	readonly ownDisk?: boolean;
	readonly os?: NodeJS.Platform;
	/** Broken; or kept, and what the message says of who wrote it. */
	readonly result: "broken" | RegExp;
}

const HOLDS = /holds|wrote the service lock/;
const NAME = /and this computer is /;
const COMPUTER = /another computer by its machine id/;
const ELSEWHERE = /in another container or sandbox/;

const CASES: readonly Case[] = [
	// The report: the name changed, the process is gone.
	{ name: "renamed, the same boot", lock: { host: OLD_NAME, machine: MINE }, result: "broken" },
	{
		name: "renamed and restarted",
		lock: { host: OLD_NAME, machine: { ...MINE, boot: "boot-1" } },
		result: "broken",
	},
	{
		name: "renamed and restarted, its pid another process's now",
		lock: { host: OLD_NAME, pid: () => running, machine: { ...MINE, boot: "boot-1" } },
		result: "broken",
	},
	{
		name: "restarted under one name, its pid another process's now",
		lock: { pid: () => running, machine: { ...MINE, boot: "boot-1" } },
		result: "broken",
	},
	{
		name: "a renamed and restarted Mac, which has one process table",
		lock: {
			host: OLD_NAME,
			pid: () => running,
			machine: { id: "computer-a", boot: "boot-1", pids: null, net: null },
		},
		me: { ...MINE, pids: null },
		os: "darwin",
		result: "broken",
	},
	{
		name: "a renamed Mac, the same boot",
		lock: { host: OLD_NAME, machine: { ...MINE, pids: null } },
		me: { ...MINE, pids: null },
		os: "darwin",
		result: "broken",
	},
	{ name: "one name, the same boot", lock: { machine: MINE }, result: "broken" },
	// A WSL2 distribution and a container get another process table at each start.
	{
		name: "WSL2's after a restart, its pid another process's now",
		lock: { pid: () => running, machine: { ...MINE, boot: "boot-1", pids: "pid:[4026532255]" } },
		me: { ...MINE, pids: "pid:[4026532281]" },
		result: "broken",
	},
	{
		name: "WSL2's after a restart, without a machine id",
		lock: { machine: { ...MINE, id: null, boot: "boot-1", pids: "pid:[4026532255]" } },
		me: { ...MINE, id: null, pids: "pid:[4026532281]" },
		result: "broken",
	},
	{
		name: "a container's after its computer restarted, under the same name on a network's disk",
		lock: { machine: { ...MINE, boot: "boot-1", pids: CONTAINER } },
		me: { ...MINE, pids: "pid:[4026532281]" },
		ownDisk: false,
		result: "broken",
	},
	{
		name: "a renamed container's after its computer restarted",
		lock: { host: OLD_NAME, machine: { ...MINE, boot: "boot-1", pids: CONTAINER } },
		me: { ...MINE, pids: "pid:[4026532281]" },
		result: "broken",
	},
	// Live, or not known to be gone.
	{
		name: "renamed while it runs",
		lock: { host: OLD_NAME, pid: () => running, machine: MINE },
		result: HOLDS,
	},
	{
		name: "another computer's",
		lock: { host: OLD_NAME, machine: { ...MINE, id: "computer-b", boot: "boot-9" } },
		result: COMPUTER,
	},
	{
		name: "another computer's of the same name",
		lock: { machine: { ...MINE, id: "computer-b", boot: "boot-9" } },
		result: COMPUTER,
	},
	{
		name: "a container's on this kernel, under this name",
		lock: { machine: { ...MINE, pids: CONTAINER } },
		result: ELSEWHERE,
	},
	{
		name: "a container's without a machine id, under this name",
		lock: { machine: { ...MINE, id: null, pids: CONTAINER } },
		result: ELSEWHERE,
	},

	// A container manager mounted a file over the boot id, so neither side takes it for one (`createMachine`).
	{
		name: "a container's whose boot id is masked, with this machine id and this name",
		lock: { machine: { ...MINE, boot: null, pids: CONTAINER } },
		result: ELSEWHERE,
	},
	{
		name: "a container's whose boot id is masked, under another name",
		lock: { host: OLD_NAME, machine: { ...MINE, boot: null, pids: CONTAINER } },
		result: ELSEWHERE,
	},
	{
		name: "this kernel's, seen from a container whose boot id is masked",
		lock: { machine: MINE },
		me: { ...MINE, boot: null, pids: CONTAINER },
		result: ELSEWHERE,
	},
	// gVisor and Kata give a sandbox a kernel, so a boot id, of its own; a folder it shares is 9p, FUSE or virtiofs there.
	{
		name: "a sandboxed kernel's, on a folder it shares",
		lock: { host: OLD_NAME, machine: { ...MINE, boot: "boot-of-its-own", pids: CONTAINER } },
		ownDisk: false,
		result: NAME,
	},
	{
		name: "a container's without a machine id under another name, from another boot",
		lock: { host: OLD_NAME, machine: { ...MINE, id: null, boot: "boot-1", pids: CONTAINER } },
		result: NAME,
	},
	{
		name: "a cloned machine's, on a disk they share",
		lock: { host: OLD_NAME, machine: { ...MINE, boot: "boot-9" } },
		ownDisk: false,
		result: NAME,
	},
	{
		name: "a machine's resumed from the same snapshot, on a disk they share",
		lock: { host: OLD_NAME, machine: MINE },
		ownDisk: false,
		result: NAME,
	},

	// Today's rule where a lock or this computer can't say (old locks, Windows, no machine id): the name and the pid.
	{ name: "an older ShipFR's under another name", lock: { host: OLD_NAME }, result: NAME },
	{ name: "an older ShipFR's under this name", lock: {}, result: "broken" },
	{ name: "an older ShipFR's that runs", lock: { pid: () => running }, result: HOLDS },
	{
		name: "a renamed computer's that can't say what it is",
		lock: { host: OLD_NAME, machine: MINE },
		me: null,
		result: NAME,
	},
	{
		name: "a renamed Windows computer's",
		lock: { host: OLD_NAME },
		me: null,
		os: "win32",
		result: NAME,
	},
	{
		name: "restarted under one name, on a network's disk",
		lock: { machine: { ...MINE, boot: "boot-1" } },
		ownDisk: false,
		result: "broken",
	},
	{
		name: "restarted under one name on a network's disk, its pid in use",
		lock: { pid: () => running, machine: { ...MINE, boot: "boot-1" } },
		ownDisk: false,
		result: HOLDS,
	},
];

async function failureOf(run: Promise<unknown>): Promise<PortFailure> {
	const error = await run.then(
		() => undefined,
		(thrown: unknown) => thrown,
	);
	if (error instanceof PortFailure) return error;
	throw error ?? new Error("expected a failure");
}

describe("a lock's owner, by the computer that wrote it (SHIP-399)", () => {
	it.each(CASES)("a project lock: $name", async ({ lock, me = MINE, ownDisk, os, result }) => {
		const data = join(tempFolder(), "data");
		mkdirSync(join(data, "locks"), { recursive: true });
		const path = join(data, "locks", `${UID}.lock`);
		const pid = (lock.pid ?? (() => gone))();
		const { machine } = lock;
		const host = lock.host ?? hostname();
		const bytes = JSON.stringify({
			pid,
			host,
			created_at: "2026-12-20T10:00:00.000Z",
			token: "theirs",
			...(machine === undefined ? {} : { machine }),
		});
		writeFileSync(path, bytes);
		const locks = createFileProjectLocks(data, {
			timeoutMs: 30,
			retryMs: 10,
			machine: fake(me, { ...(ownDisk === undefined ? {} : { ownDisk }), ...(os ? { os } : {}) }),
		});
		if (result === "broken") {
			expect(await locks.withProjectLock(UID, async () => "written")).toBe("written");
			expect(existsSync(path)).toBe(false);
			return;
		}
		const { error } = await failureOf(locks.withProjectLock(UID, async () => "never"));
		expect(error.message).toMatch(result);
		expect(error.message).toContain(String(pid));
		expect(error.message).toContain(host);
		// The computer's ids stay in the lock.
		expect(error).toMatchObject({ code: "store.locked" });
		expect(error.details).toStrictEqual({ path, pid, host });
		if (result !== HOLDS) {
			expect(error.message).not.toMatch(/holds/);
			expect(error.hint).toMatch(/^If .*, delete the lock file, then try again\.$/);
		}
		expect(readFileSync(path, "utf8")).toBe(bytes);
	});

	it.each(CASES)("the service lock: $name", async ({ lock, me = MINE, ownDisk, os, result }) => {
		const data = join(tempFolder(), "data");
		const files = createServiceFiles(data, {
			machine: fake(me, { ...(ownDisk === undefined ? {} : { ownDisk }), ...(os ? { os } : {}) }),
		});
		mkdirSync(files.folder, { recursive: true });
		const { machine } = lock;
		const bytes = JSON.stringify({
			session: "theirs",
			pid: (lock.pid ?? (() => gone))(),
			host: lock.host ?? hostname(),
			started_at: "2026-12-20T10:00:00.000Z",
			...(machine === undefined ? {} : { machine }),
		});
		writeFileSync(files.lockPath, bytes);
		const seen = await files.examine();
		const mine = { session: "mine", pid: running, host: hostname(), started_at: "now" };
		expect(seen.lockDead).toBe(result === "broken");
		expect(seen.present).toStrictEqual([files.lockPath]);
		// What a client reads, and what a start that lost gets, never carry the computer's ids.
		expect(JSON.stringify(seen)).not.toContain("computer-");
		if (result === "broken") {
			expect(await files.claim(mine)).toStrictEqual({ claimed: true });
			expect((await files.read()).lock).toStrictEqual(mine);
			return;
		}
		const from = seen.lockFrom ?? "here";
		if (from === "here" || seen.lock === null) expect(result).toBe(HOLDS);
		else expect(elsewhere(seen.lock, from, "service").written).toMatch(result);
		const claimed = await files.claim(mine);
		expect(claimed).toStrictEqual({ claimed: false, holder: seen.lock });
		expect(await files.removeStale({ unreachable: false })).toBe(false);
		expect(readFileSync(files.lockPath, "utf8")).toBe(bytes);
	});
});

describe("a service whose record's address answers nothing here", () => {
	const session = "theirs";
	const started_at = "2026-12-20T10:00:00.000Z";
	/** A live lock and its record, and whether `removeStale` takes silence at the address for proof. */
	async function removed(
		lock: { host?: string; machine?: LockMachine },
		over: { me?: LockMachine | null; ownDisk?: boolean } = {},
	): Promise<boolean> {
		const { me = MINE, ownDisk = true } = over;
		const files = createServiceFiles(join(tempFolder(), "data"), {
			machine: fake(me, { ownDisk }),
		});
		mkdirSync(files.folder, { recursive: true });
		const holder = { session, pid: running, host: lock.host ?? hostname(), started_at };
		const { machine } = lock;
		const bytes = JSON.stringify({ ...holder, ...(machine === undefined ? {} : { machine }) });
		writeFileSync(files.lockPath, bytes);
		const address = "http://127.0.0.1:4399";
		const rest = { schema_version: 1, address, port: 4399, token: "t", version: "1" } as const;
		await files.writeRecord({ ...holder, ...rest });
		const record = readFileSync(files.recordPath, "utf8");
		const gone = await files.removeStale({ unreachable: true });
		if (!gone) {
			expect(readFileSync(files.lockPath, "utf8")).toBe(bytes);
			expect(readFileSync(files.recordPath, "utf8")).toBe(record);
		} else expect(existsSync(files.lockPath) || existsSync(files.recordPath)).toBe(false);
		return gone;
	}

	it("is gone when its lock was written here: its pid is another process's now", async () => {
		expect(await removed({ machine: MINE })).toBe(true);
		expect(await removed({ host: OLD_NAME, machine: MINE })).toBe(true);
		expect(await removed({})).toBe(true);
		expect(await removed({}, { me: null })).toBe(true);
	});

	it("is gone in this network and boot whatever its process table: a listener would answer (WSL2, --network=host)", async () => {
		expect(await removed({ machine: { ...MINE, pids: CONTAINER } })).toBe(true);
	});

	it("is gone after a restart, on a disk that isn't its own, though the numbers of its network differ", async () => {
		const earlier = { ...MINE, boot: "boot-1", pids: CONTAINER, net: "net:[2]" };
		expect(await removed({ machine: earlier }, { ownDisk: false })).toBe(true);
	});

	it("keeps its files when it was written elsewhere, where 127.0.0.1 is another place", async () => {
		// Another computer's, one older than SHIP-399, one of this name, and a clone on a shared disk.
		expect(await removed({ host: OLD_NAME, machine: { ...MINE, id: "computer-b" } })).toBe(false);
		expect(await removed({ host: OLD_NAME })).toBe(false);
		expect(await removed({ machine: { ...MINE, id: "computer-b" } })).toBe(false);
		expect(await removed({ host: OLD_NAME, machine: MINE }, { ownDisk: false })).toBe(false);
		// A container's with a network of its own, a sandbox's that has only that, and one whose boot id is masked.
		const other = "net:[2]";
		expect(await removed({ machine: { ...MINE, pids: CONTAINER, net: other } })).toBe(false);
		expect(await removed({ machine: { ...MINE, net: other } })).toBe(false);
		expect(await removed({ machine: { ...MINE, boot: null, pids: CONTAINER } })).toBe(false);
		// One that doesn't say which network, and a clone's of the same snapshot.
		expect(await removed({ machine: { ...MINE, pids: CONTAINER, net: null } })).toBe(false);
		const clone = { host: OLD_NAME, machine: { ...MINE, pids: CONTAINER } };
		expect(await removed(clone, { ownDisk: false })).toBe(false);
	});
});

describe("the computer a lock names", () => {
	it("is written in a project's lock and the service's, the keys an older ShipFR reads unchanged", async () => {
		const data = join(tempFolder(), "data");
		const machine = fake(MINE);
		const path = join(data, "locks", `${UID}.lock`);
		const held = await createFileProjectLocks(data, { machine }).withProjectLock(UID, async () =>
			JSON.parse(readFileSync(path, "utf8")),
		);
		expect(held).toStrictEqual({
			pid: process.pid,
			host: hostname(),
			created_at: expect.any(String),
			token: expect.any(String),
			machine: MINE,
		});
		const files = createServiceFiles(data, { machine });
		const lock = { session: "s1", pid: running, host: hostname(), started_at: "now" };
		await files.claim(lock);
		expect(JSON.parse(readFileSync(files.lockPath, "utf8"))).toStrictEqual({
			...lock,
			machine: MINE,
		});
	});

	it("is only what is known already in an uncontended write, which looks nothing up", async () => {
		const data = join(tempFolder(), "data");
		const machine = fake(null);
		const path = join(data, "locks", `${UID}.lock`);
		const held = await createFileProjectLocks(data, { machine }).withProjectLock(UID, async () =>
			JSON.parse(readFileSync(path, "utf8")),
		);
		expect(Object.keys(held)).toStrictEqual(["pid", "host", "created_at", "token"]);
		expect(machine.loads()).toBe(0);
	});

	it("is asked for only once a holder is gone or has had its wait: a slow answer costs a writer nothing", async () => {
		const data = join(tempFolder(), "data");
		mkdirSync(join(data, "locks"), { recursive: true });
		const path = join(data, "locks", `${UID}.lock`);
		const holder = { pid: running, host: hostname(), created_at: "now", token: "theirs" };
		writeFileSync(path, JSON.stringify({ ...holder, machine: { ...MINE, pids: null } }));
		let clock = 0;
		let tries = 0;
		let loads = 0;
		// macOS' tools, slower than the whole wait, in a process that hasn't asked them yet.
		const mac: Machine = {
			...fake(null, { os: "darwin" }),
			load: async () => {
				loads += 1;
				clock += 5000;
				return { ...MINE, pids: null };
			},
		};
		const locks = createFileProjectLocks(data, {
			timeoutMs: 100,
			retryMs: 0,
			machine: mac,
			now: () => clock,
			open: async (file, flags, mode) => {
				tries += 1;
				clock += 20;
				// The live holder lets go within the wait.
				if (tries === 3) rmSync(path);
				return plainFileOps.open(file, flags, mode);
			},
		});
		expect(await locks.withProjectLock(UID, async () => "written")).toBe("written");
		expect(loads).toBe(0);
		// One that keeps it is judged by all there is to learn before it is reported.
		writeFileSync(
			path,
			JSON.stringify({ ...holder, machine: { ...MINE, boot: "boot-1", pids: null } }),
		);
		tries = 3;
		expect(await locks.withProjectLock(UID, async () => "written")).toBe("written");
		expect(loads).toBe(1);
	});

	it("reads as none when it isn't what a lock writes", () => {
		for (const value of [undefined, null, "x", 7, [], {}, { id: 7, boot: "", pids: null }])
			expect(parseLockMachine(value)).toBeNull();
		expect(parseLockMachine({ id: "a", boot: 3, more: true })).toStrictEqual({
			id: "a",
			boot: null,
			pids: null,
			net: null,
		});
	});
});

const UUID = "0E721767-3282-4502-81A1-499CCFEC0DC0";
const MACHINE_ID = "7d1c0a52f3a94d0c8b1e6a2f90c4b7de";

/** A system with these files, links and tools; anything else fails, as a missing file or tool does. */
function system(
	os: NodeJS.Platform,
	has: Readonly<Record<string, string>>,
	over: Partial<MachineSystem> = {},
): MachineSystem & { ran: string[] } {
	const ran: string[] = [];
	const get = (path: string): string => {
		const text = Object.hasOwn(has, path) ? has[path] : undefined;
		if (text === undefined) throw new Error(`ENOENT: ${path}`);
		return text;
	};
	return {
		os,
		readText: get,
		readLink: get,
		device: () => 1,
		fileSystem: async () => 0xef53,
		realPath: async (path) => path,
		run: async (tool, args) => {
			ran.push([tool, ...args].join(" "));
			return get(tool);
		},
		...over,
		ran,
	};
}

describe("this computer", () => {
	const LINUX = {
		"/etc/machine-id": `${MACHINE_ID}\n`,
		"/proc/sys/kernel/random/boot_id": `${UUID.toLowerCase()}\n`,
		"/proc/self/ns/pid": FIRST_PIDS,
		"/proc/self/ns/net": "net:[4026531840]",
	};
	const MAC = {
		"/usr/sbin/ioreg": `+-o J314sAP  <class IOPlatformExpertDevice>\n    {\n      "IOPlatformUUID" = "${UUID}"\n      "IOPlatformSerialNumber" = "C02XXXXXXXXX"\n    }\n`,
		"/usr/sbin/sysctl": "6F1C6D9E-4F0B-4B57-9C38-2D1B1F1D0A11\n",
		"/sbin/mount":
			"/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)\n/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse)\nmap auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)\n//me@server/My on (it) on /Volumes/My share (smbfs, nodev, nosuid, mounted by me)\n",
	};

	it("is told on Linux by its files, starting nothing, and never by its machine id itself", async () => {
		const linux = system("linux", LINUX);
		const known = createMachine(linux).known();
		expect(known).toStrictEqual({
			id: expect.stringMatching(/^[0-9a-f]{32}$/),
			boot: UUID.toLowerCase(),
			pids: FIRST_PIDS,
			net: "net:[4026531840]",
		});
		expect(JSON.stringify(known)).not.toContain(MACHINE_ID);
		expect(linux.ran).toStrictEqual([]);
	});

	it("says nothing of what it can't read, nor of a boot id mounted over the kernel's", () => {
		expect(createMachine(system("linux", {})).known()).toBeNull();
		for (const id of ["", "uninitialized\n", "0".repeat(32)]) {
			const machine = createMachine(system("linux", { ...LINUX, "/etc/machine-id": id }));
			expect(machine.known()).toMatchObject({ id: null, boot: UUID.toLowerCase() });
		}
		const mounted = system("linux", LINUX, {
			device: (path) => (path.includes("boot_id") ? 2 : 1),
		});
		expect(createMachine(mounted).known()).toMatchObject({ boot: null, pids: FIRST_PIDS });
	});

	it("is told on macOS by its own tools, once, and only when asked to look", async () => {
		const mac = system("darwin", MAC);
		const machine = createMachine(mac);
		expect(machine.known()).toBeNull();
		expect(mac.ran).toStrictEqual([]);
		const [first, second] = await Promise.all([machine.load(), machine.load()]);
		expect(first).toStrictEqual({
			id: expect.stringMatching(/^[0-9a-f]{32}$/),
			boot: "6f1c6d9e-4f0b-4b57-9c38-2d1b1f1d0a11",
			pids: null,
			net: null,
		});
		expect(second).toStrictEqual(first);
		expect(machine.known()).toStrictEqual(first);
		expect(JSON.stringify(first)).not.toContain(UUID.toLowerCase());
		expect(mac.ran).toStrictEqual([
			"/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice",
			"/usr/sbin/sysctl -n kern.bootsessionuuid",
		]);
		// A tool that fails says nothing, and isn't asked again.
		const none = system("darwin", {});
		const unknown = createMachine(none);
		expect(await unknown.load()).toBeNull();
		expect(await unknown.load()).toBeNull();
		expect(none.ran).toHaveLength(2);
	});

	it("says nothing on Windows, where a disk image copies the machine's id", async () => {
		const windows = system("win32", { ...LINUX, ...MAC });
		const machine = createMachine(windows);
		expect(machine.known()).toBeNull();
		expect(await machine.load()).toBeNull();
		expect(await machine.ownDisk("C:\\")).toBe(false);
		expect(windows.ran).toStrictEqual([]);
	});

	it("knows its own disks from a network's, and takes what it can't tell for a network's", async () => {
		const on = (type: number): Promise<boolean> =>
			createMachine(system("linux", {}, { fileSystem: async () => type })).ownDisk("/data");
		expect(await on(0x9123683e)).toBe(true);
		// Node may give the number signed.
		expect(await on(0x9123683e | 0)).toBe(true);
		for (const shared of [0x6969, 0xfe534d42, 0x65735546, 0x01021997, 0x12345678])
			expect(await on(shared)).toBe(false);
		const failing = async (): Promise<number> => Promise.reject(new Error("ENOENT"));
		const missing = createMachine(system("linux", {}, { fileSystem: failing }));
		expect(await missing.ownDisk("/data")).toBe(false);

		const mac = createMachine(system("darwin", MAC));
		expect(await mac.ownDisk("/Users/me/Library")).toBe(true);
		expect(await mac.ownDisk("/System/Volumes/Data/Users/me")).toBe(true);
		expect(await mac.ownDisk("/System/Volumes/Data/home/me")).toBe(false);
		expect(await mac.ownDisk("/Volumes/My share/data")).toBe(false);
		expect(await createMachine(system("darwin", {})).ownDisk("/Users/me")).toBe(false);
		expect(localMount("", "/Users/me")).toBe(false);
		expect(platformUuid('"IOPlatformUUID" = "00000000-0000-0000-0000-000000000000"')).toBeNull();
	});

	// The system itself, so a runner of each says whether its tools and files answer as the tests above assume.
	it("is known on this system, and its temporary folder is on its own disk", spawns, async () => {
		const machine = createMachine();
		const found = await machine.load();
		if (platform() !== "linux" && platform() !== "darwin") {
			expect(found).toBeNull();
			return;
		}
		expect(found).toMatchObject({
			boot: expect.stringMatching(/^[0-9a-f-]{36}$/),
			pids: platform() === "linux" ? expect.stringMatching(/^pid:\[\d+\]$/) : null,
		});
		expect(await createMachine().load()).toStrictEqual(found);
		if (platform() === "darwin") {
			expect(found?.id).toMatch(/^[0-9a-f]{32}$/);
			expect(await machine.ownDisk(tempFolder())).toBe(true);
		}
		expect(thisMachine.os).toBe(platform());
	});
});
