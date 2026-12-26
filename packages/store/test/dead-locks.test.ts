import { type ChildProcessByStdio, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { ShipfrApi } from "@shipfr/contracts";
import { createShipfr } from "@shipfr/core";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { spawns } from "../../../test/timeouts.ts";
import { type FileOps, plainFileOps } from "../src/file-ops.ts";
import {
	createBacklogReader,
	createBundleReader,
	createFileActivityStore,
	createFileAgents,
	createFileContentStore,
	createFileLimits,
	createFileProjectLocks,
	createFileRegistry,
	createFileRetention,
	createFileRuntimeStore,
	createFileSearchIndex,
	createGitReader,
	createHomeFolders,
	createReviewSeals,
	createSettingsFile,
	STALE_LOCKS_FILE,
} from "../src/index.ts";
import { type LockOptions, withLock } from "../src/lock.ts";
import { inTurn } from "../src/stale-locks.ts";
import type { BreakStep, LockKind, Met, Role } from "./dead-lock-process.ts";
import { tempFolder } from "./temp.ts";

// SHIP-494: a process killed while it held a lock leaves it, and the next writers meet there. Each of them may break
// it, by reading its token and unlinking it by name; between the two, another could have broken it and made its own,
// which the unlink then deleted: two writers held the lock together, and one undid or overwrote the other's write.

const script = fileURLToPath(new URL("./dead-lock-process.ts", import.meta.url));

type Child = ChildProcessByStdio<null, Readable, null>;
const children = new Set<Child>();
afterEach(async () => {
	await Promise.all([...children].map(kill));
});

/** Starts a process of dead-lock-process.ts, and gives it once it has said its first line, with that line. */
async function start(home: string, role: Role): Promise<{ child: Child; said: string }> {
	const child = spawn(process.execPath, [script, JSON.stringify(role)], {
		env: childEnv({ PATH: process.env.PATH, HOME: home }),
		stdio: ["ignore", "pipe", "inherit"],
	});
	children.add(child);
	const said = await new Promise<string>((resolve, reject) => {
		let text = "";
		child.stdout.on("data", (chunk: Buffer) => {
			text += chunk.toString();
			if (text.includes("\n")) resolve(text.slice(0, text.indexOf("\n")));
		});
		child.once("error", reject);
		child.once("exit", (code) => reject(new Error(`the process exited (${code}): ${text}`)));
	});
	return { child, said };
}

/** Kills a process as a person or the system would (SIGKILL; TerminateProcess on Windows) and waits for its end. */
async function kill(child: Child): Promise<void> {
	children.delete(child);
	if (child.exitCode !== null || child.signalCode !== null) return;
	const exited = once(child, "exit");
	child.kill("SIGKILL");
	await exited;
}

/**
 * Leaves `rounds` locks in `dir` whose processes were killed while they held them, then has 4 running processes meet at
 * each, and gives what each met.
 */
async function meetAtDeadLocks(of: LockKind, dir: string, rounds: number): Promise<Met[]> {
	const EACH = 50;
	await Promise.all(
		Array.from({ length: Math.ceil(rounds / EACH) }, async (_, k) => {
			const to = Math.min(rounds, (k + 1) * EACH);
			await kill((await start(dir, { do: "hold", of, dir, from: k * EACH, to })).child);
		}),
	);
	const role = { do: "meet", of, dir, rounds, start: Date.now() + 1000, gap: 6 } as const;
	const met = await Promise.all([1, 2, 3, 4].map(() => start(dir, role)));
	return met.map(({ said }) => JSON.parse(said) as Met);
}

/** The text of a lock whose process is gone. */
async function deadLock(token = "dead"): Promise<string> {
	const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
	await once(child, "exit");
	const created_at = "2026-12-26T00:00:00.000Z";
	return JSON.stringify({ pid: child.pid ?? 0, host: hostname(), created_at, token });
}

/** Lock options that stop a writer the first time it reaches `step` of breaking a dead lock, until `go`. */
function stoppedAt(step: BreakStep) {
	const reached = Promise.withResolvers<void>();
	const go = Promise.withResolvers<void>();
	let done = false;
	const stop = async (): Promise<void> => {
		if (done) return;
		done = true;
		reached.resolve();
		await go.promise;
	};
	let reads = 0;
	const options: LockOptions = {
		timeoutMs: 5000,
		retryMs: 1,
		read: async (path) => {
			reads += 1;
			if (step === "reading again" && reads === 2) await stop();
			return readFile(path, "utf8");
		},
		unlink: async (path) => {
			if (step === "about to unlink") await stop();
			await plainFileOps.unlink(path);
			if (step === "unlinked") await stop();
		},
	};
	return { options, reached: reached.promise, go: go.resolve };
}

/** Lock options that call `enough` once the writer has looked at the lock `passes` times. */
function countingPasses(passes: number, enough: () => void): LockOptions {
	let tries = 0;
	const open: FileOps["open"] = async (path, flags, mode) => {
		tries += 1;
		if (tries === passes) enough();
		return plainFileOps.open(path, flags, mode);
	};
	return { timeoutMs: 5000, retryMs: 1, open };
}

const STEPS: readonly BreakStep[] = ["reading again", "about to unlink", "unlinked"];

describe("the lock of a process that was killed", spawns, () => {
	it("goes to one writer at a time, whoever of 4 running processes meets there: 500 rounds", async () => {
		const dir = tempFolder();
		const met = await meetAtDeadLocks("project", dir, 500);
		for (const { had, together, failed } of met) {
			expect(failed).toStrictEqual([]);
			expect(together).toStrictEqual([]);
			expect(had).toHaveLength(500);
		}
		// Every lock is let go, and what breaking them needed holds nothing.
		expect(readdirSync(dir)).toStrictEqual([STALE_LOCKS_FILE]);
		expect(statSync(join(dir, STALE_LOCKS_FILE)).size).toBe(0);
	});

	it.each(STEPS)("keeps a second writer out while the first is stopped %s", async (step) => {
		const path = join(tempFolder(), "a.lock");
		writeFileSync(path, await deadLock());
		let inside = 0;
		let most = 0;
		const work = async (hold: Promise<unknown>): Promise<void> => {
			inside += 1;
			most = Math.max(most, inside);
			await hold;
			inside -= 1;
		};
		const slow = stoppedAt(step);
		const slowInside = Promise.withResolvers<void>();
		const first = withLock(
			path,
			() => {
				slowInside.resolve();
				return work(Promise.resolve());
			},
			slow.options,
		);
		await slow.reached;
		// The first goes on once the second is at work, or has been kept out for a few passes. A second at work holds the
		// lock until the first is in beside it, or has been kept out for a few passes in its turn.
		const second = withLock(
			path,
			() => {
				slow.go();
				return work(Promise.race([slowInside.promise, new Promise((r) => setTimeout(r, 50))]));
			},
			countingPasses(5, slow.go),
		);
		await Promise.all([first, second]);
		expect(most).toBe(1);
		expect(existsSync(path)).toBe(false);
	});

	it.each(STEPS)("is broken by the next writer when a second is killed %s", async (step) => {
		const dir = tempFolder();
		const path = join(dir, "a.lock");
		writeFileSync(path, await deadLock());
		const { child, said } = await start(dir, { do: "break", path, step });
		expect(said).toBe(step);
		await kill(child);
		expect(await withLock(path, async () => "written", { timeoutMs: 100, retryMs: 5 })).toBe(
			"written",
		);
		expect(existsSync(path)).toBe(false);
		expect(readdirSync(dir)).toStrictEqual([STALE_LOCKS_FILE]);
		expect(statSync(join(dir, STALE_LOCKS_FILE)).size).toBe(0);
	});

	it("stays when its pid is another program's by now, and is never removed", async () => {
		const dir = tempFolder();
		const path = join(dir, "a.lock");
		// A program that isn't ShipFR, running with the pid the lock names.
		const { child } = await start(dir, {
			do: "meet",
			of: "project",
			dir,
			rounds: 0,
			start: 0,
			gap: 0,
		});
		const lock = JSON.stringify({ ...JSON.parse(await deadLock()), pid: child.pid });
		writeFileSync(path, lock);
		await expect(
			withLock(path, async () => "never", { timeoutMs: 50, retryMs: 5 }),
		).rejects.toMatchObject({ error: { code: "store.locked", details: { path, pid: child.pid } } });
		expect(readFileSync(path, "utf8")).toBe(lock);
		expect(readdirSync(dir)).toStrictEqual(["a.lock"]);
	});
});

describe("the turn dead locks are removed in", () => {
	it("is one at a time in one process too, and the next one's once the first is done", async () => {
		const dir = tempFolder();
		const nested = await inTurn(dir, async () => [
			await inTurn(dir, async () => "beside it"),
			await inTurn(dir, async () => "beside it, again"),
		]);
		expect(nested).toStrictEqual({ kind: "had", value: [{ kind: "busy" }, { kind: "busy" }] });
		await expect(
			inTurn(dir, async () => {
				throw new Error("the work's own");
			}),
		).rejects.toThrow("the work's own");
		expect(await inTurn(dir, async () => "after")).toStrictEqual({ kind: "had", value: "after" });
		expect(readdirSync(dir)).toStrictEqual([STALE_LOCKS_FILE]);
		expect(statSync(join(dir, STALE_LOCKS_FILE)).size).toBe(0);
	});

	it("is refused where its file can't be made, and the dead lock then stays, as store.locked", async () => {
		const dir = tempFolder();
		const path = join(dir, "a.lock");
		const lock = await deadLock();
		writeFileSync(path, lock);
		// Something that is no file is in its place.
		mkdirSync(join(dir, STALE_LOCKS_FILE));
		expect(await inTurn(dir, async () => "never")).toStrictEqual({ kind: "refused" });
		await expect(
			withLock(path, async () => "never", { timeoutMs: 50, retryMs: 5 }),
		).rejects.toMatchObject({
			error: {
				code: "store.locked",
				message: expect.stringMatching(/^A ShipFR process that no longer runs left /),
			},
		});
		expect(readFileSync(path, "utf8")).toBe(lock);
	});

	it("isn't taken by a write that finds its lock free, or held by a running process", async () => {
		const dir = tempFolder();
		const path = join(dir, "a.lock");
		await withLock(path, async () => {
			await expect(
				withLock(path, async () => "never", { timeoutMs: 20, retryMs: 5 }),
			).rejects.toMatchObject({ error: { code: "store.locked" } });
		});
		expect(readdirSync(dir)).toStrictEqual([]);
	});
});

// A lock is made, then written: a kill or a full disk between the two leaves one that names nobody.
describe("a lock left unwritten", () => {
	const WAIT = { timeoutMs: 50, retryMs: 5 } as const;
	const WHOLE = JSON.stringify({
		pid: 1,
		host: "h",
		created_at: "2026-12-26T00:00:00Z",
		token: "t",
	});
	const age = (path: string, ms: number): void => {
		const at = new Date(Date.now() - ms);
		utimesSync(path, at, at);
	};

	it.each([
		["empty", ""],
		["cut short", WHOLE.slice(0, 25)],
		["zeroes, as a power cut can leave it", "\0".repeat(WHOLE.length)],
	])("%s, is waited for while it is young and broken once it is over 5 s old", async (_, text) => {
		const path = join(tempFolder(), "a.lock");
		writeFileSync(path, text);
		await expect(withLock(path, async () => "never", WAIT)).rejects.toMatchObject({
			error: { code: "store.locked", details: { path } },
		});
		expect(readFileSync(path, "utf8")).toBe(text);
		age(path, 6000);
		expect(await withLock(path, async () => "written", WAIT)).toBe("written");
		expect(existsSync(path)).toBe(false);
		// Made before the clock was set back.
		writeFileSync(path, text);
		age(path, -3_600_000);
		expect(await withLock(path, async () => "written", WAIT)).toBe("written");
	});

	it("is not one that is whole and names no holder this version knows, however old", async () => {
		const path = join(tempFolder(), "a.lock");
		const text = '{"owner":"a later ShipFR"}';
		writeFileSync(path, text);
		age(path, 86_400_000);
		await expect(withLock(path, async () => "never", WAIT)).rejects.toMatchObject({
			error: { code: "store.locked" },
		});
		expect(readFileSync(path, "utf8")).toBe(text);
	});

	it.each(["writeFile", "close"] as const)(
		"is not left by a full disk that fails the %s: the write is io.failure, and the next one runs",
		async (step) => {
			const dir = tempFolder();
			const path = join(dir, "a.lock");
			const open: FileOps["open"] = async (at, flags, mode) => {
				const handle = await plainFileOps.open(at, flags, mode);
				const full = async (): Promise<never> => {
					if (step === "close") await handle.close();
					throw Object.assign(new Error("ENOSPC: no space left on device, write"), {
						code: "ENOSPC",
					});
				};
				return {
					chmod: (m) => handle.chmod(m),
					sync: () => handle.sync(),
					writeFile: step === "writeFile" ? full : (data) => handle.writeFile(data),
					close: step === "close" ? full : () => handle.close(),
				};
			};
			await expect(withLock(path, async () => "never", { ...WAIT, open })).rejects.toMatchObject({
				error: { code: "io.failure", details: { path, errno: "ENOSPC" } },
			});
			expect(readdirSync(dir)).toStrictEqual([]);
			expect(await withLock(path, async () => "written", WAIT)).toBe("written");
		},
	);

	/** Lock options of a writer stopped between making its lock and writing it, until `go`, `ms` later by its clock. */
	function slowToWrite(ms: number) {
		const made = Promise.withResolvers<void>();
		const go = Promise.withResolvers<void>();
		let slept = 0;
		let first = true;
		const options: LockOptions = {
			timeoutMs: 5000,
			retryMs: 1,
			now: () => Date.now() + slept,
			open: async (path, flags, mode) => {
				const handle = await plainFileOps.open(path, flags, mode);
				if (!first) return handle;
				first = false;
				return {
					chmod: (m) => handle.chmod(m),
					sync: () => handle.sync(),
					close: () => handle.close(),
					writeFile: async (data) => {
						made.resolve();
						await go.promise;
						slept = ms;
						await handle.writeFile(data);
					},
				};
			},
		};
		return { options, made: made.promise, go: go.resolve };
	}

	it("and broken while its writer slept, is that writer's no more: it waits its turn as any other", async () => {
		const path = join(tempFolder(), "a.lock");
		const slow = slowToWrite(6000);
		const order: string[] = [];
		const slept = withLock(path, async () => order.push("the slow one"), slow.options);
		await slow.made;
		age(path, 6000);
		await withLock(
			path,
			async () => {
				order.push("in");
				slow.go();
				// Long enough for the slow one to finish its lock and look at the path.
				await new Promise((r) => setTimeout(r, 50));
				order.push("out");
			},
			WAIT,
		);
		await slept;
		expect(order).toStrictEqual(["in", "out", "the slow one"]);
		expect(existsSync(path)).toBe(false);
	});

	it("and written just before another unlinks it, is never held by both", async () => {
		const path = join(tempFolder(), "a.lock");
		const slow = slowToWrite(6000);
		let inside = 0;
		let most = 0;
		const work = async (): Promise<void> => {
			inside += 1;
			most = Math.max(most, inside);
			await new Promise((r) => setTimeout(r, 50));
			inside -= 1;
		};
		const slept = withLock(path, work, slow.options);
		await slow.made;
		age(path, 6000);
		// The other has found it unwritten twice and is about to unlink it, when the slow one writes it.
		const breaking = stoppedAt("about to unlink");
		const other = withLock(path, work, breaking.options);
		await breaking.reached;
		slow.go();
		await new Promise((r) => setTimeout(r, 30));
		breaking.go();
		await Promise.all([slept, other]);
		expect(most).toBe(1);
		expect(existsSync(path)).toBe(false);
	});

	it("for a while and broken by nobody, is still its writer's", async () => {
		const dir = tempFolder();
		const slow = slowToWrite(6000);
		const slept = withLock(join(dir, "a.lock"), async () => "written", slow.options);
		await slow.made;
		slow.go();
		expect(await slept).toBe("written");
		expect(readdirSync(dir)).toStrictEqual([STALE_LOCKS_FILE]);
	});

	it("and never sure to be its writer's, is given up, and the next write removes it", async () => {
		const dir = tempFolder();
		const path = join(dir, "a.lock");
		mkdirSync(join(dir, STALE_LOCKS_FILE));
		const slow = slowToWrite(6000);
		const slept = withLock(path, async () => "written", { ...slow.options, timeoutMs: 40 });
		await slow.made;
		slow.go();
		expect(await slept).toBe("written");
		expect(existsSync(path)).toBe(false);
	});
});

describe("the service lock of a service that was killed", spawns, () => {
	it("goes to one service, whichever of 4 starts meets there: 200 rounds", async () => {
		const dir = tempFolder();
		const met = await meetAtDeadLocks("service", dir, 200);
		expect(met.flatMap(({ failed }) => failed)).toStrictEqual([]);
		// Every round has one service, and no two.
		const had = met.flatMap(({ had }) => had).sort((a, b) => a - b);
		expect(had).toStrictEqual(Array.from({ length: 200 }, (_, round) => round));
	});
});

describe("two writes that meet at the lock of a killed one", spawns, () => {
	const holder = { token: "h".repeat(43), actor: "agent-1", via: "cli" } as const;

	// Windows deletes no folder while a database in it is open.
	const opened: { close(): void }[] = [];
	afterEach(() => {
		for (const store of opened.splice(0)) store.close();
	});

	/** The API over the real files of `data`, as the app wires it. */
	function api(data: string, home: string, locks: LockOptions = {}, fileOps?: FileOps): ShipfrApi {
		const limits = createFileLimits(data);
		const runtime = createFileRuntimeStore(data);
		const index = createFileSearchIndex(data);
		const activity = createFileActivityStore(data);
		opened.push(runtime, index, activity);
		return createShipfr({
			backlog: createBacklogReader(),
			bundle: createBundleReader(),
			runtime,
			credentials: { live: () => [] },
			limits,
			index,
			activity,
			content: createFileContentStore({ limits, ...(fileOps === undefined ? {} : { fileOps }) }),
			retention: createFileRetention(data),
			settings: createSettingsFile(data),
			seals: createReviewSeals(data),
			registry: createFileRegistry(data),
			agents: createFileAgents(data),
			git: createGitReader({ env: { PATH: process.env.PATH }, platform: process.platform }),
			home: createHomeFolders({ env: {}, home, platform: process.platform }),
			locks: createFileProjectLocks(data, locks),
			clock: { now: () => new Date("2026-12-26T10:00:00.000Z") },
			ids: { uuid: () => randomUUID() },
		});
	}

	/**
	 * A project with ATL-1, claimed by `holder`, and its lock left by a killed process. The first write is stopped just
	 * before it removes that lock, and goes on once the second is about to touch its file, or has been kept out.
	 */
	async function meeting() {
		const [data, root, home] = [tempFolder(), tempFolder(), tempFolder()];
		const scope = { cwd: root };
		const plain = api(data, home);
		const added = await plain.addProject({ cwd: root, init: { key: "ATL", name: "Atlas" } });
		if (!added.ok) throw new Error(added.error.message);
		expect(await plain.createIssue({ scope, title: "Seed" })).toMatchObject({ ok: true });
		expect(await plain.claimIssue({ scope, ref: "ATL-1", holder })).toMatchObject({ ok: true });
		const uid: string = JSON.parse(readFileSync(join(data, "config.json"), "utf8")).projects[0].uid;
		mkdirSync(join(data, "locks"), { recursive: true });
		writeFileSync(join(data, "locks", `${uid}.lock`), await deadLock());

		const slow = stoppedAt("about to unlink");
		const firstDone = Promise.withResolvers<void>();
		let touched = false;
		/** The second write's calls: before its first, the first write runs to its end if the lock lets it. */
		const touch =
			<A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
			async (...args: A): Promise<R> => {
				if (!touched) {
					touched = true;
					slow.go();
					await Promise.race([firstDone.promise, new Promise((r) => setTimeout(r, 300))]);
				}
				return call(...args);
			};
		const second: FileOps = {
			...plainFileOps,
			rename: touch(plainFileOps.rename),
			link: touch(plainFileOps.link),
		};
		return {
			plain,
			scope,
			first: api(data, home, slow.options),
			second: api(data, home, countingPasses(5, slow.go), second),
			reached: slow.reached,
			firstDone: firstDone.resolve,
			issues: () => readdirSync(join(root, ".shipfr", "issues")).filter((f) => !f.startsWith(".")),
			read: (name: string) => readFileSync(join(root, ".shipfr", "issues", name), "utf8"),
		};
	}

	it("gives two new issues an ID each, and ends no claim", async () => {
		const met = await meeting();
		const first = met.first
			.createIssue({ scope: met.scope, title: "From the first" })
			.finally(met.firstDone);
		await met.reached;
		const second = met.second.createIssue({ scope: met.scope, title: "From the second" });
		expect(await first).toMatchObject({ ok: true });
		expect(await second).toMatchObject({ ok: true });
		const ids = met.issues().map((name) => /^ATL-\d+/.exec(name)?.[0]);
		expect(ids.sort()).toStrictEqual(["ATL-1", "ATL-2", "ATL-3"]);
		expect(await met.plain.renewClaim({ scope: met.scope, ref: "ATL-1", holder })).toMatchObject({
			ok: true,
		});
	});

	it("keeps both edits of one issue", async () => {
		const met = await meeting();
		const edit = { scope: met.scope, ref: "ATL-1", holder };
		const first = met.first.editIssue({ ...edit, priority: "high" }).finally(met.firstDone);
		await met.reached;
		const second = met.second.editIssue({ ...edit, title: "Set by the second" });
		expect(await first).toMatchObject({ ok: true });
		expect(await second).toMatchObject({ ok: true });
		const [name = ""] = met.issues();
		expect(met.read(name)).toMatch(/^title: "Set by the second"$/m);
		expect(met.read(name)).toMatch(/^priority: high$/m);
	});
});
