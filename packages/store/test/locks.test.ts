import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { PortFailure } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { holdFile } from "../../../test/held-file.ts";
import { skipped } from "../../../test/skips.ts";
import { spawns } from "../../../test/timeouts.ts";
import { type FileOps, plainFileOps } from "../src/file-ops.ts";
import { createFileProjectLocks } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// SHIP-364.4 (ADR 0036, locking): a project lock left by a process that was killed is broken by the next write; a
// live holder's lock is waited for, then reported as store.locked with its path and hint, the lock left as it was.
// The holders are real processes, killed as a person or the system would (SIGKILL; TerminateProcess on Windows).

const UID = "019b3fa1-2ce8-7000-8000-000000000001";
const HINT = "Try again in a moment. If no ShipFR process is running, delete the lock file.";
const WAIT = { timeoutMs: 100, retryMs: 10 };
const isRoot = process.getuid?.() === 0;

/** A Node process that writes the project lock as its holder, as a ShipFR write does, and keeps running. */
async function holder(lock: string): Promise<ChildProcessWithoutNullStreams> {
	const script = [
		'const { writeFileSync } = require("node:fs");',
		'const { hostname } = require("node:os");',
		"const created_at = new Date().toISOString();",
		'writeFileSync(process.env.LOCK, JSON.stringify({ pid: process.pid, host: hostname(), created_at, token: "child" }));',
		'process.stdout.write("held\\n");',
		"process.stdin.resume();",
		'process.stdin.on("end", () => process.exit(0));',
	].join("\n");
	const child = spawn(process.execPath, ["-e", script], {
		env: childEnv({ PATH: process.env.PATH, LOCK: lock }),
	});
	await new Promise<void>((resolve, reject) => {
		child.stdout.once("data", () => resolve());
		child.once("error", reject);
		child.once("exit", (code) => reject(new Error(`the holder exited (${code})`)));
	});
	return child;
}

/** The pid of a process that has exited (the system may give it to a new process soon after, rarely within a test). */
async function deadPid(): Promise<number> {
	const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
	await once(child, "exit");
	return child.pid ?? 0;
}

function locks(): { data: string; folder: string; lock: string } {
	const data = join(tempFolder(), "data");
	const folder = join(data, "locks");
	mkdirSync(folder, { recursive: true });
	return { data, folder, lock: join(folder, `${UID}.lock`) };
}

async function lockedFailure(run: Promise<unknown>): Promise<PortFailure> {
	try {
		await run;
	} catch (error) {
		if (error instanceof PortFailure) return error;
		throw error;
	}
	throw new Error("expected store.locked");
}

describe("a project lock and its holder", spawns, () => {
	it("waits for a live holder, then store.locked with the path and hint, the lock untouched", async () => {
		const { data, lock } = locks();
		const child = await holder(lock);
		const before = readFileSync(lock);
		let ran = false;
		const failure = await lockedFailure(
			createFileProjectLocks(data, WAIT).withProjectLock(UID, async () => {
				ran = true;
			}),
		);
		expect(failure.error).toMatchObject({
			code: "store.locked",
			hint: HINT,
			details: { path: lock, pid: child.pid, host: hostname() },
		});
		expect(failure.error.message).toMatch(/^Another ShipFR process holds /);
		expect(ran).toBe(false);
		expect(readFileSync(lock).equals(before)).toBe(true);
		const exited = once(child, "exit");
		child.stdin.end();
		await exited;
	});

	it("breaks the lock of a holder that was killed, and the next write runs", async () => {
		const { data, folder, lock } = locks();
		const child = await holder(lock);
		const exited = once(child, "exit");
		child.kill("SIGKILL");
		await exited;
		expect(readdirSync(folder)).toStrictEqual([`${UID}.lock`]);
		const result = await createFileProjectLocks(data, WAIT).withProjectLock(
			UID,
			async () => "written",
		);
		expect(result).toBe("written");
		expect(readdirSync(folder)).toStrictEqual([]);
	});

	it("never breaks another host's lock, even when its pid is gone here", async () => {
		const { data, lock } = locks();
		const theirs = JSON.stringify({
			pid: await deadPid(),
			host: `${hostname()}-elsewhere`,
			created_at: "2026-11-29T12:00:00Z",
			token: "theirs",
		});
		writeFileSync(lock, theirs);
		const failure = await lockedFailure(
			createFileProjectLocks(data, WAIT).withProjectLock(UID, async () => "never"),
		);
		expect(failure.error).toMatchObject({ code: "store.locked", details: { path: lock } });
		expect(readFileSync(lock, "utf8")).toBe(theirs);
	});

	it("never removes the lock another writer made in place of a stale one: one unlink a pass, the holder read again first", async () => {
		const { data, lock } = locks();
		writeFileSync(
			lock,
			JSON.stringify({
				pid: await deadPid(),
				host: hostname(),
				created_at: "2026-11-29T12:00:00Z",
				token: "dead",
			}),
		);
		// Another writer's lock, made while this one's unlink of the stale lock was refused (on Windows, while another
		// program held it): a retried unlink, which doesn't read the token again, would remove it.
		const theirs = JSON.stringify({
			pid: process.pid,
			host: hostname(),
			created_at: "2026-11-29T12:00:01Z",
			token: "theirs",
		});
		const unlinked: string[] = [];
		const unlink = async (path: string): Promise<void> => {
			unlinked.push(readFileSync(path, "utf8"));
			writeFileSync(path, theirs);
			throw Object.assign(new Error("EPERM: operation not permitted, unlink"), { code: "EPERM" });
		};
		const failure = await lockedFailure(
			createFileProjectLocks(data, { ...WAIT, unlink }).withProjectLock(UID, async () => "never"),
		);
		expect(failure.error).toMatchObject({
			code: "store.locked",
			details: { path: lock, pid: process.pid },
		});
		expect(failure.error.message).toMatch(/^Another ShipFR process holds /);
		expect(unlinked).toHaveLength(1);
		expect(JSON.parse(unlinked[0] ?? "{}")).toMatchObject({ token: "dead" });
		expect(readFileSync(lock, "utf8")).toBe(theirs);
	});

	it.skipIf(isRoot)(
		skipped(
			"stops at the deadline with store.locked when a dead holder's lock can't be removed",
			isRoot ? "root removes a file from any folder" : undefined,
		),
		async () => {
			const { data, folder, lock } = locks();
			const stale = JSON.stringify({
				pid: await deadPid(),
				host: hostname(),
				created_at: "2026-11-29T12:00:00Z",
				token: "dead",
			});
			writeFileSync(lock, stale);
			// What keeps the lock: on Windows another program holding it open (the unlink is retried, then refused);
			// elsewhere a folder this user can't remove files from.
			const held = process.platform === "win32" ? await holdFile(lock, "Read") : undefined;
			if (held === undefined) chmodSync(folder, 0o555);
			try {
				const failure = await lockedFailure(
					createFileProjectLocks(data, WAIT).withProjectLock(UID, async () => "never"),
				);
				expect(failure.error).toMatchObject({
					code: "store.locked",
					hint: HINT,
					details: { path: lock },
				});
				expect(failure.error.message).toMatch(
					/^A ShipFR process that no longer runs left .*no longer running\)\.$/,
				);
				expect(readFileSync(lock, "utf8")).toBe(stale);
			} finally {
				if (held === undefined) chmodSync(folder, 0o700);
				await held?.release();
			}
			// Removable again, the next write breaks it.
			expect(
				await createFileProjectLocks(data, WAIT).withProjectLock(UID, async () => "written"),
			).toBe("written");
		},
	);
});

// SHIP-364.8 (ADR 0036): on Windows a lock another writer is deleting stays until its last handle closes, and creating
// it meanwhile gives EPERM (EACCES, or EBUSY while a scanner has it). Two agents taking turns met it in the smoke test's
// no-Git journey as io.failure. It is the lock in flux: waited for within the lock's own deadline, then store.locked.
describe("a project lock refused as held on Windows", () => {
	const refused = (code: string): Error =>
		Object.assign(new Error(`${code}: operation not permitted, open`), { code });

	/** Node's open, except that the first `times` creates of the lock fail with `code`. */
	function refusing(code: string, times: number): { open: FileOps["open"]; tries: () => number } {
		let tries = 0;
		return {
			open: async (path, flags, mode) => {
				tries += 1;
				if (tries <= times) throw refused(code);
				return plainFileOps.open(path, flags, mode);
			},
			tries: () => tries,
		};
	}

	it.each(["EPERM", "EACCES", "EBUSY"])(
		"waits through %s on the create and then runs the write, never io.failure",
		async (code) => {
			const { data, lock } = locks();
			const open = refusing(code, 3);
			const written = await createFileProjectLocks(data, {
				...WAIT,
				open: open.open,
				platform: "win32",
			}).withProjectLock(UID, async () => "written");
			expect(written).toBe("written");
			expect(open.tries()).toBe(4);
			expect(existsSync(lock)).toBe(false);
		},
	);

	it("gives store.locked with the lock's path once the deadline passes, never io.failure", async () => {
		const { data, lock } = locks();
		let ran = false;
		const failure = await lockedFailure(
			createFileProjectLocks(data, {
				...WAIT,
				open: refusing("EPERM", Number.POSITIVE_INFINITY).open,
				platform: "win32",
			}).withProjectLock(UID, async () => {
				ran = true;
			}),
		);
		expect(failure.error).toMatchObject({
			code: "store.locked",
			hint: HINT,
			details: { path: lock },
		});
		expect(ran).toBe(false);
	});

	it("stays io.failure off Windows, where EPERM on a create is a real refusal", async () => {
		const { data, lock } = locks();
		const failure = await lockedFailure(
			createFileProjectLocks(data, {
				...WAIT,
				open: refusing("EPERM", Number.POSITIVE_INFINITY).open,
				platform: "linux",
			}).withProjectLock(UID, async () => "never"),
		);
		expect(failure.error).toMatchObject({
			code: "io.failure",
			details: { path: lock, errno: "EPERM" },
		});
	});
});

// SHIP-364.16: the lock polls and isn't first come, first served, so a writer that takes it again as soon as it lets
// go can keep a waiter out for several of its writes. The wait is for one holder: each time the lock changes hands it
// starts again, up to ten times the timeout in all. Windows' slower writes made two agents' checkpoints fail with
// store.locked though neither held the lock that long (executions.test.ts, run 48976103596).
describe("a lock that changes hands while a writer waits", () => {
	/**
	 * Node's open, except that before each create the lock is written as held by `holderOn(pass)` (a live process,
	 * this one), or removed when that is null, and the fake clock moves 40 ms.
	 */
	function turns(
		lock: string,
		holderOn: (pass: number) => string | null,
	): { open: FileOps["open"]; now: () => number; passes: () => number } {
		let clock = 0;
		let pass = 0;
		return {
			open: async (path, flags, mode) => {
				pass += 1;
				clock += 40;
				const token = holderOn(pass);
				if (token === null) rmSync(lock, { force: true });
				else {
					const created_at = new Date(0).toISOString();
					writeFileSync(
						lock,
						JSON.stringify({ pid: process.pid, host: hostname(), created_at, token }),
					);
				}
				return plainFileOps.open(path, flags, mode);
			},
			now: () => clock,
			passes: () => pass,
		};
	}
	const options = { timeoutMs: 100, retryMs: 0 };

	it("waits out holders that each let go within the timeout, though the wait in all is longer", async () => {
		const { data, lock } = locks();
		// A new holder on every pass for ten passes (400 ms of the fake clock, four times the timeout), then free.
		const open = turns(lock, (pass) => (pass <= 10 ? `writer-${pass}` : null));
		const written = await createFileProjectLocks(data, {
			...options,
			open: open.open,
			now: open.now,
		}).withProjectLock(UID, async () => "written");
		expect(written).toBe("written");
		expect(open.passes()).toBe(11);
		expect(existsSync(lock)).toBe(false);
	});

	it("still gives store.locked when one holder keeps it past the timeout", async () => {
		const { data, lock } = locks();
		const open = turns(lock, () => "one-writer");
		const failure = await lockedFailure(
			createFileProjectLocks(data, { ...options, open: open.open, now: open.now }).withProjectLock(
				UID,
				async () => "never",
			),
		);
		expect(failure.error).toMatchObject({ code: "store.locked", details: { path: lock } });
		expect(failure.error.message).toMatch(/^Another ShipFR process holds /);
		// 40 ms a pass: the third pass reaches 120 ms, past the 100 ms timeout.
		expect(open.passes()).toBe(3);
	});

	it("gives store.locked once ten times the timeout has passed, however often the lock changes hands", async () => {
		const { data, lock } = locks();
		const open = turns(lock, (pass) => `writer-${pass}`);
		const failure = await lockedFailure(
			createFileProjectLocks(data, { ...options, open: open.open, now: open.now }).withProjectLock(
				UID,
				async () => "never",
			),
		);
		expect(failure.error).toMatchObject({ code: "store.locked", details: { path: lock } });
		// 40 ms a pass: the 25th reaches 1000 ms, ten times the timeout.
		expect(open.passes()).toBe(25);
	});
});
