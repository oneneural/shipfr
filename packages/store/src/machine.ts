import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readlinkSync, statSync } from "node:fs";
import { realpath, statfs } from "node:fs/promises";
import { platform } from "node:os";

// Which computer, boot and process table a lock was written in (ADR 0003, SHIP-399). A lock names its owner's pid and
// host name, and the host name changes: macOS renames a Mac by itself. The rules that read this are `judgeLock`'s
// (lock.ts). Nothing here leaves the data folder's lock files: not a log line, an error, the API or diagnostics.

/** Where a lock was written, as far as its writer could tell: a part it couldn't read is null. */
export interface LockMachine {
	/** The computer: a hash of its own id, never the id itself, which machine-id(5) asks to keep to the machine. */
	readonly id: string | null;
	/** This start of the computer: another one means every process of the lock's boot has ended. */
	readonly boot: string | null;
	/** Linux's process table, `pid:[<inode>]`: a pid means nothing in another one (a container, a sandbox). */
	readonly pids: string | null;
	/** Linux's network, `net:[<inode>]`: 127.0.0.1 is another place in another one. */
	readonly net: string | null;
}

/** This computer, as locks name it and are judged against. */
export interface Machine {
	readonly os: NodeJS.Platform;
	/**
	 * What is known without starting a process, or null when nothing is: everything on Linux, and on macOS what `load`
	 * found earlier in this process. Every write's lock asks this.
	 */
	known(): LockMachine | null;
	/** The same, asking macOS' own tools the first time. */
	load(): Promise<LockMachine | null>;
	/**
	 * Whether `folder` is on a disk of this computer's own, so that another computer can reach it only through this
	 * one. False when that can't be told.
	 */
	ownDisk(folder: string): Promise<boolean>;
}

/** What `createMachine` reads the system through; tests pass their own. */
export interface MachineSystem {
	readonly os: NodeJS.Platform;
	/** A file's text, a link's target and the device a path is on. Each throws when it can't. */
	readText(path: string): string;
	readLink(path: string): string;
	device(path: string): number;
	/** The type number of the file system `folder` is on. */
	fileSystem(folder: string): Promise<number>;
	realPath(path: string): Promise<string>;
	/** A system tool's output, by its full path, never through the PATH. */
	run(tool: string, args: readonly string[]): Promise<string>;
}

/** The first process table of every Linux boot (`PROC_PID_INIT_INO`); a container's has another number. */
export const FIRST_PIDS = "pid:[4026531836]";

const BOOT_ID = "/proc/sys/kernel/random/boot_id";

/**
 * Linux file systems on a disk (or in the memory) of one computer. Any other, such as NFS, SMB, 9p, FUSE or a cluster's,
 * may be shared, and is taken to be.
 */
const OWN_FILE_SYSTEMS: ReadonlySet<number> = new Set([
	0xef53, // ext2, ext3, ext4
	0x9123683e, // btrfs
	0x58465342, // xfs
	0x2fc12fc1, // zfs
	0xf2f52010, // f2fs
	0xca451a4e, // bcachefs
	0x794c7630, // overlayfs
	0x01021994, // tmpfs
]);

/** How long one of macOS' tools may take. */
const TOOL_TIMEOUT_MS = 2000;

const nodeSystem: MachineSystem = {
	os: platform(),
	readText: (path) => readFileSync(path, "utf8"),
	readLink: (path) => readlinkSync(path),
	device: (path) => statSync(path).dev,
	fileSystem: async (folder) => (await statfs(folder)).type,
	realPath: (path) => realpath(path),
	run: (tool, args) =>
		new Promise((resolve, reject) => {
			execFile(
				tool,
				args,
				{ cwd: "/", timeout: TOOL_TIMEOUT_MS, encoding: "utf8" },
				(error, stdout) => (error === null ? resolve(stdout) : reject(error)),
			);
		}),
};

/** This computer, read once for the life of the process. Windows has no id a disk image doesn't copy, so none. */
export function createMachine(system: MachineSystem = nodeSystem): Machine {
	const { os } = system;
	let found: LockMachine | null | undefined;
	let loading: Promise<LockMachine | null> | undefined;

	const linux = (): LockMachine =>
		({
			id: hashed(orNull(() => system.readText("/etc/machine-id"))),
			// A container manager may mount a file of its own over the boot id: that says nothing of the kernel's boot.
			boot: orNull(() =>
				system.device(BOOT_ID) === system.device("/proc") ? uuid(system.readText(BOOT_ID)) : null,
			),
			pids: orNull(() => system.readLink("/proc/self/ns/pid")),
			net: orNull(() => system.readLink("/proc/self/ns/net")),
		}) satisfies LockMachine;

	const macos = async (): Promise<LockMachine> => {
		const [registry, boot] = await Promise.all([
			system.run("/usr/sbin/ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"]).catch(() => ""),
			system.run("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"]).catch(() => ""),
		]);
		return { id: hashed(platformUuid(registry)), boot: uuid(boot), pids: null, net: null };
	};

	const machine: Machine = {
		os,
		known() {
			if (found === undefined && os === "linux") found = orNothing(linux());
			return found ?? null;
		},
		async load() {
			if (os !== "darwin" || found !== undefined) return machine.known();
			loading ??= macos().then((read) => {
				found = orNothing(read);
				return found;
			});
			return loading;
		},
		async ownDisk(folder) {
			try {
				if (os === "linux") return OWN_FILE_SYSTEMS.has((await system.fileSystem(folder)) >>> 0);
				if (os === "darwin")
					return localMount(await system.run("/sbin/mount", []), await system.realPath(folder));
			} catch {
				// Can't be told: not known to be its own.
			}
			return false;
		},
	};
	return machine;
}

/** The computer this process runs on. */
export const thisMachine: Machine = createMachine();

/** The `machine` a lock file holds; null for one from before SHIP-399, or one that isn't what a lock writes. */
export function parseLockMachine(value: unknown): LockMachine | null {
	if (typeof value !== "object" || value === null) return null;
	const v = value as Record<string, unknown>;
	const part = (key: keyof LockMachine): string | null => {
		const text = v[key];
		return typeof text === "string" && text !== "" ? text : null;
	};
	return orNothing({ id: part("id"), boot: part("boot"), pids: part("pids"), net: part("net") });
}

/** The Mac's hardware UUID in `ioreg -rd1 -c IOPlatformExpertDevice`'s output. */
export function platformUuid(text: string): string | null {
	return uuid(/"IOPlatformUUID"\s*=\s*"([^"]*)"/.exec(text)?.[1] ?? "");
}

/**
 * Whether the mount holding `path` is `local` in macOS `mount`'s output (`/dev/disk3s5 on /System/Volumes/Data (apfs,
 * local, journaled)`), which a network's or a virtual machine host's folder isn't.
 */
export function localMount(text: string, path: string): boolean {
	let best: { readonly at: string; readonly local: boolean } | undefined;
	for (const line of text.split("\n")) {
		const [, at, options] = /^.*? on (\/.*) \(([^()]*)\)$/.exec(line) ?? [];
		if (at === undefined || options === undefined) continue;
		if (path !== at && !path.startsWith(at === "/" ? at : `${at}/`)) continue;
		if (best !== undefined && best.at.length > at.length) continue;
		best = { at, local: options.split(", ").includes("local") };
	}
	return best?.local === true;
}

function orNull<T>(read: () => T | null): T | null {
	try {
		return read();
	} catch {
		return null;
	}
}

function orNothing(machine: LockMachine): LockMachine | null {
	return Object.values(machine).every((part) => part === null) ? null : machine;
}

/** A UUID or a machine id, lower case; null for anything else, all zeros included. */
function uuid(text: string): string | null {
	const id = text.trim().toLowerCase();
	return /^[0-9a-f]{8}(-?[0-9a-f]{4}){3}-?[0-9a-f]{12}$/.test(id) && /[1-9a-f]/.test(id)
		? id
		: null;
}

function hashed(text: string | null): string | null {
	const id = text === null ? null : uuid(text);
	return id === null
		? null
		: createHash("sha256").update(`shipfr lock machine\n${id}`).digest("hex").slice(0, 32);
}
