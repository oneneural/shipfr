import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, platform } from "node:os";
import { join } from "node:path";
import type { Envelope } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { DEAD_PORT } from "../../../test/ports.ts";
import { skipped } from "../../../test/skips.ts";
import { machine } from "./harness.ts";
import { alive, ranAs, serviceFiles, shipfr, startService, until } from "./service-harness.ts";

// SHIP-399 through the built binary: the computer's name changed (macOS changes it by itself) while a lock was left
// behind. A name can't be changed in a test, so the lock's is: the name it was written under is no longer this one's.

type M = ReturnType<typeof machine>;
type Json = Record<string, unknown>;

const OLD_NAME = `${hostname()}-before`;
const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const ISSUE = ".shipfr/issues/ATL-42-add-email-sign-in.md";

/** Why a lock can't show here that its computer was renamed or restarted; undefined where it can. */
const noProof =
	platform() === "win32"
		? "a renamed Windows computer's lock is refused, not broken (ADR 0036)"
		: undefined;

function deadPid(): number {
	const run = spawnSync(process.execPath, ["-p", "process.pid"], { env: childEnv({}) });
	return Number(run.stdout.toString());
}

const lockPath = (m: M): string => join(m.data, "service", "service.lock");
const recordPath = (m: M): string => join(m.data, "service", "service.json");
const json = (path: string): Json => JSON.parse(readFileSync(path, "utf8")) as Json;
const write = (path: string, value: Json): void =>
	writeFileSync(path, `${JSON.stringify(value)}\n`, { mode: 0o600 });

/** A service killed as a shutdown does while it stops: its record already removed, its lock left. */
async function killedWhileStopping(m: M): Promise<Json> {
	const { pid } = await startService(m);
	process.kill(pid, "SIGKILL");
	await until(() => !alive(pid));
	rmSync(recordPath(m));
	return json(lockPath(m));
}

/** Writes a lock from before SHIP-399 under another name, as in the report: a dead pid, and no record. */
function reported(m: M): { pid: number; bytes: string } {
	const pid = deadPid();
	mkdirSync(join(m.data, "service"), { recursive: true, mode: 0o700 });
	write(lockPath(m), {
		session: "s-old",
		pid,
		host: OLD_NAME,
		started_at: "2026-12-20T10:00:00.000Z",
	});
	return { pid, bytes: readFileSync(lockPath(m), "utf8") };
}

function errorOf(stdout: string): { code: string; message: string; hint: string; details: Json } {
	const envelope = JSON.parse(stdout) as Envelope<unknown>;
	if (envelope.ok) throw new Error(`expected a failure: ${stdout}`);
	return envelope.error as unknown as ReturnType<typeof errorOf>;
}

describe("a lock left by a computer that has another name now", () => {
	it("written by an older ShipFR is refused by status, start and open: who wrote it, and the one file to delete", () => {
		const m = machine();
		const { pid, bytes } = reported(m);
		for (const args of [
			["service", "status"],
			["service", "start"],
			["service", "stop"],
			["open", "--no-browser"],
		]) {
			const run = shipfr([...args, "--json"], m.home, m);
			expect(run.code, ranAs(run)).toBe(6);
			const error = errorOf(run.stdout);
			expect(error.code).toBe("service.unavailable");
			expect(error.message).toBe(
				`The service lock was written by process ${pid} on "${OLD_NAME}", and this computer is "${hostname()}", so ShipFR can't tell whether that process still runs.`,
			);
			expect(error.hint).toBe(
				`If "${OLD_NAME}" is this computer's earlier name and no ShipFR service is running, or none runs on that computer, delete ${lockPath(m)}, then try again.`,
			);
			expect(error.details).toStrictEqual({ pid, host: OLD_NAME, lock: lockPath(m) });
			expect(readFileSync(lockPath(m), "utf8")).toBe(bytes);
		}
	});

	it.skipIf(noProof !== undefined)(
		skipped("is broken by the next start, with no file removed by hand", noProof),
		async () => {
			const m = machine();
			const lock = await killedWhileStopping(m);
			write(lockPath(m), { ...lock, host: OLD_NAME });
			const status = shipfr(["service", "status"], m.home, m);
			expect(status.code, ranAs(status)).toBe(0);
			expect(status.stdout).toContain("The ShipFR service is not running.");
			const { pid } = await startService(m);
			expect(json(lockPath(m))).toMatchObject({ pid, host: hostname() });
		},
	);

	it.skipIf(noProof !== undefined)(
		skipped("and restarted since is broken though another process has its pid now", noProof),
		async () => {
			const m = machine();
			const lock = await killedWhileStopping(m);
			const earlier = { ...(lock.machine as Json), boot: "00000000-0000-4000-8000-000000000001" };
			write(lockPath(m), { ...lock, host: OLD_NAME, pid: process.pid, machine: earlier });
			const status = shipfr(["service", "status"], m.home, m);
			expect(status.code, ranAs(status)).toBe(0);
			const { pid } = await startService(m);
			const opened = shipfr(["open", "--no-browser"], m.home, m);
			expect(opened.code, ranAs(opened)).toBe(0);
			expect(json(lockPath(m))).toMatchObject({ pid });
		},
	);

	it.skipIf(platform() !== "linux")(
		skipped(
			"of a WSL2 distribution or a container is broken after a restart, its process table another one",
			platform() === "linux" ? undefined : "only Linux has process tables",
		),
		async () => {
			const m = machine();
			const lock = await killedWhileStopping(m);
			const boot = "00000000-0000-4000-8000-000000000001";
			for (const id of [(lock.machine as Json).id, null]) {
				const its = { ...(lock.machine as Json), id, boot, pids: "pid:[4026532255]" };
				write(lockPath(m), { ...lock, machine: its });
				const status = shipfr(["service", "status"], m.home, m);
				expect(status.code, ranAs(status)).toBe(0);
			}
			const { pid } = await startService(m);
			expect(json(lockPath(m))).toMatchObject({ pid });
		},
	);

	it("is found, never doubled, while its service runs on under the new name", async () => {
		for (const older of [false, true]) {
			const m = machine();
			const { pid } = await startService(m);
			for (const path of [lockPath(m), recordPath(m)]) {
				const { machine: its, ...rest } = json(path);
				write(path, {
					...rest,
					host: OLD_NAME,
					...(older || its === undefined ? {} : { machine: its }),
				});
			}
			const start = shipfr(["service", "start", "--json"], m.home, m);
			expect(start.code, ranAs(start)).toBe(0);
			expect(JSON.parse(start.stdout)).toMatchObject({
				data: { outcome: "already_running", status: { pid } },
			});
			const stop = shipfr(["service", "stop"], m.home, m);
			expect(stop.code, ranAs(stop)).toBe(0);
			expect(alive(pid)).toBe(false);
			expect(existsSync(lockPath(m))).toBe(false);
		}
	});

	it("stays private: its computer's ids are in no answer, log or diagnostics file", async () => {
		const m = machine();
		const { pid } = await startService(m);
		const its = json(lockPath(m)).machine as Record<string, string | null> | undefined;
		// Windows writes none.
		expect(its === undefined).toBe(platform() === "win32");
		const ids = Object.values(its ?? {}).filter((part) => part !== null);
		const said = [
			shipfr(["service", "status", "--json"], m.home, m).stdout,
			readFileSync(serviceFiles(m).log, "utf8"),
			readFileSync(recordPath(m), "utf8"),
		];
		const out = join(m.home, "diagnostics.json");
		const run = shipfr(["diagnostics", "--output", out, "--json"], m.home, m);
		expect(run.code, ranAs(run)).toBe(0);
		said.push(run.stdout, readFileSync(out, "utf8"));
		process.kill(pid, "SIGKILL");
		await until(() => !alive(pid));
		rmSync(recordPath(m));
		// A refusal about that very lock, as from another container.
		write(lockPath(m), {
			...json(lockPath(m)),
			host: OLD_NAME,
			machine: { ...its, id: "f".repeat(32) },
		});
		said.push(shipfr(["service", "status", "--json"], m.home, m).stdout);
		for (const text of said) {
			for (const id of [...ids, "f".repeat(32)]) expect(text).not.toContain(id);
			expect(text).not.toContain('"machine"');
		}
	});
});

describe("a service on another computer that shares the data folder", () => {
	it("keeps its files, though nothing answers at its address here", async () => {
		const m = machine();
		await killedWhileStopping(m);
		const lock = { ...json(lockPath(m)), pid: deadPid(), host: OLD_NAME };
		// One of this version, whose lock names its computer, and one from before.
		const theirs = { ...lock, machine: { id: "f".repeat(32), boot: null, pids: null, net: null } };
		const NAMES = /and this computer is /;
		for (const [its, says] of [
			// Windows doesn't know its own id, so it can't tell theirs from it.
			[theirs, platform() === "win32" ? NAMES : /another computer by its machine id/],
			[{ ...lock, machine: undefined }, NAMES],
		] as const) {
			write(lockPath(m), its);
			write(recordPath(m), {
				...its,
				machine: undefined,
				schema_version: 1,
				address: `http://127.0.0.1:${DEAD_PORT}`,
				port: DEAD_PORT,
				token: "theirs",
				read_token: "theirs-too",
				version: "0.13.0",
			});
			const before = [lockPath(m), recordPath(m)].map((path) => readFileSync(path, "utf8"));
			for (const args of [["status"], ["start"], ["stop"]]) {
				const run = shipfr(["service", ...args, "--json"], m.home, m);
				expect(run.code, ranAs(run)).toBe(6);
				const error = errorOf(run.stdout);
				expect(error.message).toMatch(says);
				expect(error.hint).toContain(`delete ${lockPath(m)} and ${recordPath(m)}, then`);
				const after = [lockPath(m), recordPath(m)].map((path) => readFileSync(path, "utf8"));
				expect(after).toStrictEqual(before);
			}
		}
	});
});

describe("a project lock left under another name", () => {
	const holder = (m: M, more: Json): { path: string; bytes: string; pid: number } => {
		const path = join(m.data, "locks", `${ATLAS_UID}.lock`);
		mkdirSync(join(m.data, "locks"), { recursive: true, mode: 0o700 });
		const pid = deadPid();
		const created_at = "2026-12-20T10:00:00.000Z";
		write(path, { pid, host: OLD_NAME, created_at, token: "left", ...more });
		return { path, bytes: readFileSync(path, "utf8"), pid };
	};
	const edit = ["issue", "edit", "ATL-42", "--status", "review"];

	it.skipIf(noProof !== undefined)(skipped("is broken by the next write", noProof), async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		// Its computer, as the service of this one names it.
		const { machine: its } = await killedWhileStopping(m);
		const { path } = holder(m, { machine: its });
		const run = shipfr(edit, atlas, m);
		expect(run.code, ranAs(run)).toBe(0);
		expect(readFileSync(join(atlas, ISSUE), "utf8")).toContain("status: review");
		expect(existsSync(path)).toBe(false);
	});

	it("written by an older ShipFR is refused: who wrote it and how to go on, nothing written", () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const before = readFileSync(join(atlas, ISSUE));
		const { path, bytes, pid } = holder(m, {});
		const run = shipfr([...edit, "--json"], atlas, m);
		expect(run.code, ranAs(run)).toBe(6);
		const error = errorOf(run.stdout);
		expect(error).toMatchObject({ code: "store.locked", details: { path, pid, host: OLD_NAME } });
		expect(error.message).toBe(
			`${path} was written at 2026-12-20T10:00:00.000Z by process ${pid} on "${OLD_NAME}", and this computer is "${hostname()}", so ShipFR can't tell whether that process still runs.`,
		);
		expect(error.hint).toBe(
			`If "${OLD_NAME}" is this computer's earlier name and no ShipFR process is running, or none runs on that computer, delete the lock file, then try again.`,
		);
		expect(readFileSync(path, "utf8")).toBe(bytes);
		expect(readFileSync(join(atlas, ISSUE))).toStrictEqual(before);
	});
});
