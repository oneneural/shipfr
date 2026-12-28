import {
	appendFileSync,
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { expectPrivate, NO_MODE_TO_LOOSEN } from "../../../test/private.ts";
import { NO_PROCESS } from "../../../test/processes.ts";
import { skipped } from "../../../test/skips.ts";
import { type FileOps, nodeFileOps } from "../src/file-ops.ts";
import {
	createLiveCredentials,
	createServiceFiles,
	HANDOVER_MS,
	NO_STOP,
	nodeFolderGuard,
	type ServiceFilesState,
	type ServiceHandover,
	type ServiceLock,
	type ServiceRecord,
	STALE_LOCKS_FILE,
	serviceLockFor,
	staleFiles,
	stoppedCleanly,
} from "../src/index.ts";
import { failing, type Step } from "./failing-ops.ts";
import { tempFolder } from "./temp.ts";

const mode = (path: string): number => statSync(path).mode & 0o777;

const lockOf = (session: string, pid = process.pid): ServiceLock => ({
	session,
	pid,
	host: hostname(),
	started_at: "2026-11-30T10:00:00.000Z",
});

const recordOf = (lock: ServiceLock, port = 4301): ServiceRecord => ({
	...lock,
	schema_version: 1,
	address: `http://127.0.0.1:${port}`,
	port,
	token: "t0ken",
	version: "0.2.0-pre.1",
});

describe("the service files", () => {
	it("read as nothing, and create nothing, when the data folder doesn't exist", async () => {
		const data = join(tempFolder(), "data");
		const files = createServiceFiles(data);
		expect(await files.read()).toStrictEqual({
			record: null,
			lock: null,
			lockDead: false,
			lockBroken: false,
			lockStarting: false,
		});
		expect(existsSync(data)).toBe(false);
		expect(files.recordPath).toBe(join(data, "service", "service.json"));
		expect(files.lockPath).toBe(join(data, "service", "service.lock"));
		expect(files.logPath).toBe(join(data, "service", "service.log"));
	});

	it("claim the lock in a 0700 folder with a 0600 file, even with umask 0, and write a 0600 record", async () => {
		const data = join(tempFolder(), "data");
		const files = createServiceFiles(data);
		const before = process.umask(0);
		try {
			expect(await files.claim(lockOf("s1"))).toStrictEqual({ claimed: true });
			await files.writeRecord(recordOf(lockOf("s1")));
			await (await files.openLog()).close();
		} finally {
			process.umask(before);
		}
		await expectPrivate(data, 0o700, nodeFolderGuard.read);
		await expectPrivate(files.folder, 0o700, nodeFolderGuard.read);
		await expectPrivate(files.lockPath, 0o600, nodeFolderGuard.read);
		await expectPrivate(files.recordPath, 0o600, nodeFolderGuard.read);
		await expectPrivate(files.logPath, 0o600, nodeFolderGuard.read);
		const state = await files.read();
		expect(state.lock).toStrictEqual(lockOf("s1"));
		expect(state.record).toStrictEqual(recordOf(lockOf("s1")));
		expect(state.lockDead).toBe(false);
		expect(readdirSync(files.folder).sort()).toStrictEqual([
			"service.json",
			"service.lock",
			"service.log",
		]);
	});

	it("read how a service was started, and as not told what isn't whole (SHIP-421)", async () => {
		const files = createServiceFiles(tempFolder());
		const lock = lockOf("s1");
		await files.claim(lock);
		const started = { background: true, idle_ms: 5, projects_home: null, home: "/home/dana" };
		const record: ServiceRecord = { ...recordOf(lock), api_version: "1.2", started };
		await files.writeRecord(record);
		expect((await files.read()).record).toStrictEqual(record);
		for (const broken of [{ background: "true" }, { idle_ms: null }, { home: undefined }]) {
			const text = JSON.stringify({
				...record,
				api_version: 1,
				started: { ...started, ...broken },
			});
			writeFileSync(files.recordPath, text, { mode: 0o600 });
			expect((await files.read()).record).toStrictEqual(recordOf(lock));
		}
	});

	it("let one process at a time replace a service, and forget a note its writer died with (SHIP-421)", async () => {
		const data = join(tempFolder(), "data");
		const files = createServiceFiles(data);
		const path = join(files.folder, "replacing.json");
		const note = (session: string): ServiceHandover => ({
			schema_version: 1,
			session,
			pid: 7,
			version: "0.2.0",
			port: 4301,
			started: { background: true, idle_ms: 5, projects_home: null, home: "/home/dana" },
			asked_by: "shipfr open",
			at: "2026-11-30T10:00:00.000Z",
		});
		expect(await files.readHandover()).toBeNull();
		expect(
			await Promise.all([files.claimHandover(note("s1")), files.claimHandover(note("s2"))]),
		).toContain(true);
		await expectPrivate(path, 0o600, nodeFolderGuard.read);
		const held = await files.readHandover();
		expect(held).toStrictEqual(note(held?.session ?? "?"));
		expect(await files.claimHandover(note("s3"))).toBe(false);
		await files.removeHandover("s3");
		expect(await files.readHandover()).toStrictEqual(held);

		const past = new Date(Date.now() - HANDOVER_MS - 1_000);
		utimesSync(path, past, past);
		expect(await files.readHandover()).toBeNull();
		expect(await files.claimHandover(note("s3"))).toBe(true);
		await files.removeHandover("s3");
		expect(existsSync(path)).toBe(false);
	});

	it("believe a busy note only of the service that holds the lock (SHIP-707)", async () => {
		const files = createServiceFiles(join(tempFolder(), "data"));
		expect(await files.readBusy()).toBeNull();
		await files.claim(lockOf("s1"));
		const note = {
			schema_version: 1,
			session: "s1",
			project: "/home/dana/atlas",
			file: "docs/a.md",
			since: "2026-12-27T10:00:00.000Z",
		};
		const write = (text: string) => writeFileSync(files.busyPath, text);
		write(JSON.stringify(note));
		expect(await files.readBusy()).toStrictEqual(note);
		const refused = [
			"",
			"{",
			JSON.stringify({ ...note, session: "s0" }),
			JSON.stringify({ ...note, file: 7 }),
			JSON.stringify({ ...note, schema_version: 2 }),
		];
		for (const text of refused) {
			write(text);
			expect(await files.readBusy(), text).toBeNull();
		}
		write(JSON.stringify(note));
		await files.releaseLock("s1");
		expect(await files.readBusy()).toBeNull();
		// The service that left it was killed: its lock names a process that is gone.
		await files.claim(lockOf("s1", NO_PROCESS));
		expect(await files.readBusy()).toBeNull();
	});

	it("read a record's read token (ADR 0035), and an older record without one as it was", async () => {
		const data = tempFolder();
		const files = createServiceFiles(data);
		const lock = lockOf("s1");
		await files.claim(lock);
		const record: ServiceRecord = { ...recordOf(lock), read_token: "r3ad-t0ken" };
		await files.writeRecord(record);
		await expectPrivate(files.recordPath, 0o600, nodeFolderGuard.read);
		expect((await files.read()).record).toStrictEqual(record);
		// An older service's record, written before the read token: it still reads, with no read token.
		const older = { ...recordOf(lock) } as Record<string, unknown>;
		writeFileSync(files.recordPath, `${JSON.stringify(older)}\n`, { mode: 0o600 });
		const read = (await files.read()).record;
		expect(read).toStrictEqual(recordOf(lock));
		expect(read !== null && "read_token" in read).toBe(false);
		// One whose read token isn't a string reads as the older one: never a full record with a bad token.
		writeFileSync(files.recordPath, JSON.stringify({ ...older, read_token: 7 }), { mode: 0o600 });
		expect((await files.read()).record).toStrictEqual(recordOf(lock));
	});

	it.skipIf(NO_MODE_TO_LOOSEN !== undefined)(
		skipped(
			"make a looser service folder private again, leaving the data folder's own mode alone",
			NO_MODE_TO_LOOSEN,
		),
		async () => {
			const data = join(tempFolder(), "data");
			mkdirSync(join(data, "service"), { recursive: true });
			chmodSync(data, 0o755);
			chmodSync(join(data, "service"), 0o755);
			const files = createServiceFiles(data);
			await files.claim(lockOf("s1"));
			expect(mode(files.folder)).toBe(0o700);
			expect(mode(data)).toBe(0o755);
		},
	);

	it("refuse a service folder that is a link, or a file", async () => {
		const root = tempFolder();
		const data = join(root, "data");
		mkdirSync(join(root, "elsewhere"));
		mkdirSync(data);
		symlinkSync(join(root, "elsewhere"), join(data, "service"));
		await expect(createServiceFiles(data).claim(lockOf("s1"))).rejects.toMatchObject({
			error: { code: "io.failure" },
		});
		expect(readdirSync(join(root, "elsewhere"))).toStrictEqual([]);

		const data2 = join(root, "data2");
		mkdirSync(data2);
		writeFileSync(join(data2, "service"), "");
		await expect(createServiceFiles(data2).claim(lockOf("s1"))).rejects.toMatchObject({
			error: { code: "io.failure" },
		});
	});

	it("refuse a second claim while a live holder has the lock", async () => {
		const files = createServiceFiles(join(tempFolder(), "data"));
		await files.claim(lockOf("s1"));
		expect(await files.claim(lockOf("s2"))).toStrictEqual({
			claimed: false,
			holder: lockOf("s1"),
		});
	});

	// SHIP-364.8 (ADR 0036): on Windows a lock a stopping service is deleting refuses a start's create with EPERM until
	// its last handle closes. That is tried again for a moment, then counted as held, never io.failure.
	it("take the lock after a create Windows refuses as held, and count it held once the bound runs out", async () => {
		const refusing = (times: number): FileOps => {
			let tries = 0;
			return {
				...nodeFileOps,
				open: async (path, flags, mode) => {
					tries += 1;
					if (tries <= times)
						throw Object.assign(new Error("EPERM: operation not permitted, open"), {
							code: "EPERM",
						});
					return nodeFileOps.open(path, flags, mode);
				},
			};
		};
		const later = createServiceFiles(join(tempFolder(), "data"), {
			fileOps: refusing(3),
			platform: "win32",
		});
		expect(await later.claim(lockOf("s1"))).toStrictEqual({ claimed: true });
		expect((await later.read()).lock).toStrictEqual(lockOf("s1"));
		const never = createServiceFiles(join(tempFolder(), "data"), {
			fileOps: refusing(Number.POSITIVE_INFINITY),
			platform: "win32",
			heldBoundMs: 0,
		});
		expect(await never.claim(lockOf("s2"))).toStrictEqual({ claimed: false, holder: null });
		const posix = createServiceFiles(join(tempFolder(), "data"), {
			fileOps: refusing(Number.POSITIVE_INFINITY),
			platform: "linux",
		});
		await expect(posix.claim(lockOf("s3"))).rejects.toMatchObject({
			error: { code: "io.failure", details: { errno: "EPERM" } },
		});
	});

	// SHIP-757: a stop calls off every start that is under way, and a start in the background never makes its folder.
	it("mark each stop as another one, and write nothing without a service folder", async () => {
		const data = join(tempFolder(), "data");
		const files = createServiceFiles(data);
		expect([await files.stopMark(), await files.markStop()]).toStrictEqual([null, true]);
		expect(existsSync(data)).toBe(false);
		mkdirSync(files.folder, { recursive: true });
		const marks = [await files.stopMark()];
		for (let stop = 0; stop < 2; stop += 1) {
			expect(await files.markStop()).toBe(true);
			marks.push(await files.stopMark());
			expect(await files.stopMark()).toBe(marks.at(-1));
		}
		expect(marks[0]).toBe(NO_STOP);
		expect(new Set(marks).size).toBe(3);
		expect(readdirSync(files.folder)).toStrictEqual(["stop.json"]);
		await expectPrivate(join(files.folder, "stop.json"), 0o600, nodeFolderGuard.read);
	});

	it("give a start in the background the lock only while nothing called it off", async () => {
		const files = createServiceFiles(join(tempFolder(), "data"));
		mkdirSync(files.folder, { recursive: true });
		expect(await files.claim(lockOf("s1"), NO_STOP)).toStrictEqual({ claimed: true });
		await files.releaseLock("s1");
		await files.markStop();
		const off = { claimed: false, holder: null, calledOff: "stopped" };
		expect(await files.claim(lockOf("s2"), NO_STOP)).toStrictEqual(off);
		const mark = (await files.stopMark()) ?? "";
		// One in the foreground reads no mark, and one that began after the stop has read this one.
		for (const after of [undefined, mark]) {
			expect(await files.claim(lockOf("s3"), after)).toStrictEqual({ claimed: true });
			await files.releaseLock("s3");
		}
		await files.markStop();
		expect(await files.claim(lockOf("s4"), mark)).toStrictEqual(off);
		expect(existsSync(files.lockPath)).toBe(false);
		rmSync(files.dataFolder, { recursive: true });
		expect(await files.claim(lockOf("s5"), mark)).toMatchObject({ calledOff: "folder_removed" });
		expect(existsSync(files.dataFolder)).toBe(false);
	});

	it("take the lock back when the stop, or the folder's removal, comes just as it is made", async () => {
		const at = (meanwhile: (data: string) => Promise<unknown>) => {
			const data = join(tempFolder(), "data");
			const files = createServiceFiles(data, {
				fileOps: {
					...nodeFileOps,
					open: async (path, flags, mode) => {
						if (path.endsWith("service.lock")) await meanwhile(data);
						return nodeFileOps.open(path, flags, mode);
					},
				},
			});
			mkdirSync(files.folder, { recursive: true });
			return files;
		};
		const stopped = at((data) => createServiceFiles(data).markStop());
		expect(await stopped.claim(lockOf("s1"), NO_STOP)).toMatchObject({ calledOff: "stopped" });
		expect(readdirSync(stopped.folder)).toStrictEqual(["stop.json"]);
		const removed = at(async (data) => rmSync(data, { recursive: true }));
		expect(await removed.claim(lockOf("s1"), NO_STOP)).toMatchObject({
			calledOff: "folder_removed",
		});
		expect(existsSync(removed.dataFolder)).toBe(false);
	});

	it("start on with a stop mark that can't be read, and say when one can't be written", async () => {
		const files = createServiceFiles(join(tempFolder(), "data"));
		const path = join(files.folder, "stop.json");
		mkdirSync(path, { recursive: true });
		const mark = (await files.stopMark()) ?? "";
		expect(await files.markStop()).toBe(false);
		expect(await files.claim(lockOf("s1"), mark)).toStrictEqual({ claimed: true });
		await files.releaseLock("s1");
		rmSync(path, { recursive: true });
		for (const text of ["", "{", '{"stop":7}']) {
			writeFileSync(path, text);
			expect(await files.stopMark()).toBe(mark);
		}
		expect(await files.markStop()).toBe(true);
		expect(await files.claim(lockOf("s2"), mark)).toMatchObject({ calledOff: "stopped" });
		const full = createServiceFiles(files.dataFolder, { fileOps: failing("writeFile") });
		const last = await files.stopMark();
		expect(await full.markStop()).toBe(false);
		expect(await files.stopMark()).toBe(last);
	});

	it("break a lock whose holder on this host is gone", async () => {
		const files = createServiceFiles(join(tempFolder(), "data"));
		await files.claim(lockOf("s1", NO_PROCESS));
		expect((await files.read()).lockDead).toBe(true);
		expect(await files.claim(lockOf("s2"))).toStrictEqual({ claimed: true });
		expect((await files.read()).lock?.session).toBe("s2");
	});

	it("keep a lock held on another host, which can't be checked", async () => {
		const files = createServiceFiles(join(tempFolder(), "data"));
		mkdirSync(files.folder, { recursive: true });
		writeFileSync(
			files.lockPath,
			JSON.stringify({ ...lockOf("s1", NO_PROCESS), host: "another-host" }),
		);
		expect((await files.read()).lockDead).toBe(false);
		expect((await files.claim(lockOf("s2"))).claimed).toBe(false);
	});

	it("read an unreadable lock as starting, and break it only once it is a few seconds old", async () => {
		const files = createServiceFiles(join(tempFolder(), "data"));
		await files.claim(lockOf("s1"));
		for (const text of ["", '{"session":"s1","pi']) {
			writeFileSync(files.lockPath, text);
			expect(await files.read()).toMatchObject({
				lock: null,
				lockStarting: true,
				lockBroken: false,
			});
			expect(staleFiles(await files.examine(), { unreachable: true }).lock).toBe(false);
			expect((await files.claim(lockOf("s2"))).claimed).toBe(false);
		}
		const old = new Date(Date.now() - 60_000);
		utimesSync(files.lockPath, old, old);
		expect(await files.read()).toMatchObject({ lock: null, lockStarting: false, lockBroken: true });
		expect(await files.claim(lockOf("s2"))).toStrictEqual({ claimed: true });
	});

	it("remove the record and the lock only for their own session", async () => {
		const files = createServiceFiles(join(tempFolder(), "data"));
		await files.claim(lockOf("s1"));
		await files.writeRecord(recordOf(lockOf("s1")));
		await files.removeRecord("other");
		await files.releaseLock("other");
		expect(existsSync(files.recordPath) && existsSync(files.lockPath)).toBe(true);
		await files.removeRecord("s1");
		expect(existsSync(files.recordPath)).toBe(false);
		await files.releaseLock("s1");
		expect(existsSync(files.lockPath)).toBe(false);
	});

	it.each<Step>(["open", "writeFile", "chmod", "sync", "close", "rename"])(
		"leave no record and no temporary file when %s fails",
		async (step) => {
			const data = join(tempFolder(), "data");
			const files = createServiceFiles(data, { fileOps: failing(step) });
			await files.claim(lockOf("s1"));
			await expect(files.writeRecord(recordOf(lockOf("s1")))).rejects.toMatchObject({
				error: { code: "io.failure" },
			});
			expect(readdirSync(files.folder)).toStrictEqual(["service.lock"]);
		},
	);

	it("give the log's last lines", async () => {
		const files = createServiceFiles(join(tempFolder(), "data"));
		expect(await files.readLogTail(3)).toBe("");
		const log = await files.openLog();
		await log.writeFile("one\ntwo\nthree\nfour\n");
		await log.close();
		expect(await files.readLogTail(2)).toBe("three\nfour");
	});

	it("empty the log for a new service, private whatever its mode was, and keep every writer's lines whole", async () => {
		const files = createServiceFiles(join(tempFolder(), "data"));
		const last = await files.openLog();
		await last.writeFile("the last service's line\n");
		await last.close();
		if (NO_MODE_TO_LOOSEN === undefined) chmodSync(files.logPath, 0o644);

		const log = await files.openLog();
		await log.writeFile("started\n");
		// Another program's line, then the service's next: neither lands on the other.
		appendFileSync(files.logPath, "a line of another program's, longer than the next\n");
		await log.writeFile("settled\n");
		await log.close();
		expect(readFileSync(files.logPath, "utf8")).toBe(
			"started\na line of another program's, longer than the next\nsettled\n",
		);
		await expectPrivate(files.logPath, 0o600, nodeFolderGuard.read);
	});

	it("keep the log of a service that holds the lock when a second start opens it", async () => {
		const files = createServiceFiles(join(tempFolder(), "data"));
		const first = await files.openLog();
		expect(await files.claim(lockOf("s1"))).toStrictEqual({ claimed: true });
		await first.writeFile("the first start's line\n");
		const second = await files.openLog();
		await second.writeFile("the second start's line\n");
		await first.writeFile("the first start's next line\n");
		await Promise.all([first.close(), second.close()]);
		expect(readFileSync(files.logPath, "utf8")).toBe(
			"the first start's line\nthe second start's line\nthe first start's next line\n",
		);

		// Once that service has let go of its lock, the next start has a log of its own.
		await files.releaseLock("s1");
		await (await files.openLog()).close();
		expect(readFileSync(files.logPath, "utf8")).toBe("");
	});

	it("empty the log a killed service left, so it never grows from one start to the next", async () => {
		const files = createServiceFiles(join(tempFolder(), "data"));
		for (const session of ["s1", "s2", "s3"]) {
			// As a start does it: what the last one left goes first.
			await files.removeStale({ unreachable: false });
			const log = await files.openLog();
			expect(readFileSync(files.logPath, "utf8")).toBe("");
			await log.writeFile(`${session} started\n`);
			await log.close();
			// Its service takes the lock and is killed: the lock stays.
			expect(await files.claim(lockOf(session, NO_PROCESS))).toStrictEqual({ claimed: true });
			expect(existsSync(files.lockPath)).toBe(true);
		}
		expect(readFileSync(files.logPath, "utf8")).toBe("s3 started\n");
	});

	it("name the lock this process takes", () => {
		const at = new Date("2026-11-30T10:00:00Z");
		expect(serviceLockFor("s1", 42, at)).toStrictEqual({
			session: "s1",
			pid: 42,
			host: hostname(),
			started_at: "2026-11-30T10:00:00.000Z",
		});
	});
});

describe("stale service files", () => {
	const state = (over: Partial<Parameters<typeof staleFiles>[0]>) => ({
		record: null,
		lock: null,
		lockDead: false,
		lockBroken: false,
		lockStarting: false,
		answersHere: true,
		...over,
	});
	const live = lockOf("s1");

	it("are none for a live service, reachable or starting", () => {
		expect(
			staleFiles(state({ lock: live, record: recordOf(live) }), { unreachable: false }),
		).toStrictEqual({
			lock: false,
			record: false,
		});
		expect(staleFiles(state({ lock: live }), { unreachable: true })).toStrictEqual({
			lock: false,
			record: false,
		});
	});

	it("are both files when the holder is gone", () => {
		expect(
			staleFiles(state({ lock: live, lockDead: true, record: recordOf(live) }), {
				unreachable: false,
			}),
		).toStrictEqual({ lock: true, record: true });
	});

	it("are both files when nothing answers at the record's address (a reused pid)", () => {
		expect(
			staleFiles(state({ lock: live, record: recordOf(live) }), { unreachable: true }),
		).toStrictEqual({
			lock: true,
			record: true,
		});
	});

	it("are none when nothing answers here but the service wouldn't answer here", () => {
		expect(
			staleFiles(state({ lock: live, record: recordOf(live), answersHere: false }), {
				unreachable: true,
			}),
		).toStrictEqual({ lock: false, record: false });
	});

	it("are a record with no lock, or another session's", () => {
		expect(staleFiles(state({ record: recordOf(live) }), { unreachable: false })).toStrictEqual({
			lock: false,
			record: true,
		});
		expect(
			staleFiles(state({ lock: lockOf("s2"), record: recordOf(live) }), { unreachable: false }),
		).toStrictEqual({ lock: false, record: true });
	});

	it("are removed by removeStale, which leaves a live service's files", async () => {
		const files = createServiceFiles(join(tempFolder(), "data"));
		await files.claim(lockOf("s1"));
		await files.writeRecord(recordOf(lockOf("s1")));
		expect(await files.removeStale({ unreachable: false })).toBe(false);
		expect(existsSync(files.lockPath) && existsSync(files.recordPath)).toBe(true);
		expect(await files.removeStale({ unreachable: true })).toBe(true);
		expect(readdirSync(files.folder)).toStrictEqual([STALE_LOCKS_FILE]);
	});

	it("are removed when their holder died", async () => {
		const files = createServiceFiles(join(tempFolder(), "data"));
		const dead = lockOf("s1", NO_PROCESS);
		await files.claim(dead);
		await files.writeRecord(recordOf(dead));
		expect(await files.removeStale({ unreachable: false })).toBe(true);
		expect(readdirSync(files.folder)).toStrictEqual([STALE_LOCKS_FILE]);
	});
});

// SHIP-326: a client cut off with no answer runs its call another way only after a clean stop.
describe("a service that stopped cleanly", () => {
	const state = (over: Partial<ServiceFilesState>): ServiceFilesState => ({
		record: null,
		lock: null,
		lockDead: false,
		lockBroken: false,
		lockStarting: false,
		...over,
	});
	const mine = lockOf("s1");
	const next = lockOf("s2");

	it("is one whose record is gone and whose lock it still holds, or has released", () => {
		expect(stoppedCleanly(state({ lock: mine }), "s1")).toBe(true);
		expect(stoppedCleanly(state({}), "s1")).toBe(true);
	});

	it("is not one whose record is still there, live or crashed", () => {
		expect(stoppedCleanly(state({ lock: mine, record: recordOf(mine) }), "s1")).toBe(false);
		expect(
			stoppedCleanly(state({ lock: mine, lockDead: true, record: recordOf(mine) }), "s1"),
		).toBe(false);
	});

	it("is not one that crashed after its stop began: its lock's process is gone", () => {
		expect(stoppedCleanly(state({ lock: mine, lockDead: true }), "s1")).toBe(false);
	});

	it("can't be told once another service starts", () => {
		expect(stoppedCleanly(state({ lock: next }), "s1")).toBe(false);
		expect(stoppedCleanly(state({ lock: next, record: recordOf(next) }), "s1")).toBe(false);
		expect(stoppedCleanly(state({ lockStarting: true }), "s1")).toBe(false);
		expect(stoppedCleanly(state({ lockBroken: true }), "s1")).toBe(false);
	});
});

describe("the live credentials (ADR 0033)", () => {
	it("are the running service's token while its record holds one, and none without a record", async () => {
		const data = tempFolder();
		const credentials = createLiveCredentials(data);
		expect(credentials.live()).toStrictEqual([]);
		const files = createServiceFiles(data);
		const lock = lockOf("s1");
		await files.claim(lock);
		await files.writeRecord(recordOf(lock));
		expect(credentials.live()).toStrictEqual(["t0ken"]);
		await files.writeRecord({ ...recordOf(lock), token: "an0ther-t0ken" });
		expect(credentials.live()).toStrictEqual(["an0ther-t0ken"]);
		await files.removeRecord("s1");
		expect(credentials.live()).toStrictEqual([]);
	});

	it("are both tokens while the record holds a read token (ADR 0035), and the token alone in an older record", async () => {
		const data = tempFolder();
		const credentials = createLiveCredentials(data);
		const files = createServiceFiles(data);
		const lock = lockOf("s1");
		await files.claim(lock);
		await files.writeRecord({ ...recordOf(lock), read_token: "r3ad-t0ken" });
		expect(credentials.live()).toStrictEqual(["t0ken", "r3ad-t0ken"]);
		await files.writeRecord({ ...recordOf(lock), token: "an0ther-t0ken" });
		expect(credentials.live()).toStrictEqual(["an0ther-t0ken"]);
		writeFileSync(
			files.recordPath,
			JSON.stringify({ ...recordOf(lock), token: "third-t0ken", read_token: "" }),
		);
		expect(credentials.live()).toStrictEqual(["third-t0ken"]);
	});

	it("are none when the record can't be read as one", () => {
		const data = tempFolder();
		mkdirSync(join(data, "service"), { recursive: true });
		writeFileSync(join(data, "service", "service.json"), "{not json");
		expect(createLiveCredentials(data).live()).toStrictEqual([]);
		writeFileSync(join(data, "service", "service.json"), JSON.stringify({ token: 7 }));
		expect(createLiveCredentials(data).live()).toStrictEqual([]);
	});
});
