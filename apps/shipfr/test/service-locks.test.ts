import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { isOwnerUnchecked } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { main } from "../src/compose.ts";
import { machine, type Run } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";

// AC4: the service and an in-process CLI never write at the same time: both take the same project lock files.

type Machine = ReturnType<typeof machine>;

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const ISSUE = ".shipfr/issues/ATL-42-add-email-sign-in.md";

/** The two writers of a race, and the status each one's edit sets. */
type Side = "in-process" | "service";
const STATUS: Readonly<Record<Side, string>> = { "in-process": "in_progress", service: "review" };

/** One try of a racing edit: its exit code and how long it took. */
interface Try {
	readonly code: number;
	readonly ms: number;
	/** The service refused it before reading it, since it couldn't check who is calling: it counts no request. */
	readonly unchecked: boolean;
}

/** How often a refused racing edit is sent in all: over 10 s of waiting at 2 s a try for the lock. */
const TURNS = 6;

async function run(
	m: Machine,
	args: readonly string[],
	cwd: string,
	service?: "off",
): Promise<Run> {
	let stdout = "";
	let stderr = "";
	const code = await main({
		argv: args,
		cwd,
		env: { HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1" },
		platform: process.platform,
		home: m.home,
		stdout: { write: (text: string) => (stdout += text), isTTY: false },
		stderr: { write: (text: string) => (stderr += text), isTTY: false },
		...(service === undefined ? {} : { service }),
	});
	return { code, stdout, stderr };
}

const revision = (bytes: Buffer): string =>
	`sha256:${createHash("sha256").update(bytes).digest("hex")}`;

function requests(m: Machine): number {
	return JSON.parse(shipfr(["service", "status", "--json"], m.home, m).stdout).data.requests;
}

describe("the service and an in-process CLI", () => {
	it("share the project lock: an edit through the service waits for an in-process holder, then gives up", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		await startService(m);
		const before = readFileSync(join(atlas, ISSUE));
		const lock = join(m.data, "locks", `${ATLAS_UID}.lock`);
		mkdirSync(join(m.data, "locks"), { recursive: true });
		// This test process holds the lock, as an in-process edit does while it writes.
		writeFileSync(
			lock,
			`${JSON.stringify({ pid: process.pid, host: hostname(), created_at: "2026-11-30T10:00:00.000Z", token: "test" })}\n`,
		);
		const r0 = requests(m);
		const started = Date.now();
		const locked = await run(m, ["issue", "edit", "ATL-42", "--status", "review", "--json"], atlas);
		expect(Date.now() - started).toBeGreaterThanOrEqual(1900);
		expect(locked.code).toBe(6);
		expect(JSON.parse(locked.stdout).error).toMatchObject({
			code: "store.locked",
			retryable: true,
			details: { path: lock, pid: process.pid },
		});
		expect(readFileSync(join(atlas, ISSUE))).toStrictEqual(before);
		// It went through the service (the status call that read r0 counts too).
		expect(requests(m) - r0).toBe(2);

		rmSync(lock);
		const done = await run(m, ["issue", "edit", "ATL-42", "--status", "review"], atlas);
		expect(done.code).toBe(0);
		expect(readFileSync(join(atlas, ISSUE), "utf8")).toContain("status: review");
	});

	it("never both write when they race the same edit: one wins, the other is a stale revision", async ({
		task,
	}) => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const service = await startService(m);
		const path = join(atlas, ISSUE);
		const lock = join(m.data, "locks", `${ATLAS_UID}.lock`);
		const original = readFileSync(path);
		const edited = (status: string): string =>
			original.toString("utf8").replace("status: todo", `status: ${status}`);
		const args = (status: string): string[] => [
			...["issue", "edit", "ATL-42", "--status", status],
			...["--expected-revision", revision(original), "--json"],
		];
		// Each round's tries, kept in the run's report (vitest.json, this test's meta): how long a slow machine held the lock.
		const rounds: Record<Side, Try[]>[] = [];
		Object.assign(task.meta, { lock_races: rounds });

		/**
		 * One side's edit, sent until it gets its turn. A writer waits 2 s for one holder, and a slow machine can hold the
		 * lock for longer (SHIP-407), or take too long to tell the service who is calling (SHIP-746). So a refusal is no
		 * failure of the lock if it is honest: retryable, with nothing of its own written, and either naming this lock and a
		 * process that takes it, or the service's that it couldn't check the caller. The same edit is then sent again, as its
		 * hint says. It waits out its own 2 s each time, so `TURNS` outlast any slow step, but not a lock that is never let go.
		 */
		const turn = async (side: Side, tries: Try[]): Promise<Run> => {
			for (;;) {
				const began = Date.now();
				const ran = await run(
					m,
					args(STATUS[side]),
					atlas,
					side === "in-process" ? "off" : undefined,
				);
				const error = ran.code === 6 ? JSON.parse(ran.stdout).error : undefined;
				const unchecked = side === "service" && error !== undefined && isOwnerUnchecked(error);
				tries.push({ code: ran.code, ms: Date.now() - began, unchecked });
				if (error === undefined || tries.length === TURNS) return ran;
				if (unchecked) expect(error.retryable).toBe(true);
				else {
					expect(error, ran.stdout).toMatchObject({
						code: "store.locked",
						retryable: true,
						details: { path: lock },
					});
					// No pid: the lock was being made or removed when it was last read.
					expect([undefined, process.pid, service.pid]).toContain(error.details.pid);
				}
				expect(readFileSync(path, "utf8")).not.toBe(edited(STATUS[side]));
			}
		};

		const r0 = requests(m);
		for (let round = 0; round < 10; round += 1) {
			writeFileSync(path, original);
			const tries: Record<Side, Try[]> = { "in-process": [], service: [] };
			rounds.push(tries);
			// Both end before either is judged: one still writing here would hold files its folder's removal needs closed.
			const sides = [
				turn("in-process", tries["in-process"]),
				turn("service", tries.service),
			] as const;
			await Promise.allSettled(sides);
			const [local, remote] = await Promise.all(sides);
			const codes = [local.code, remote.code].sort();
			// A refusal's code and message, each try, the lock and the service's log say why on a runner no one can look at.
			const said = (file: string): string =>
				existsSync(file) ? readFileSync(file, "utf8") : "none";
			const why = () =>
				[
					`round ${round}: ${JSON.stringify(tries)}`,
					`in-process: ${local.stdout}`,
					`service: ${remote.stdout}`,
					`lock now: ${said(lock)}`,
					`log: ${said(join(m.data, "service", "service.log"))}`,
				].join("\n");
			expect(codes, codes.join() === "0,4" ? "" : why()).toStrictEqual([0, 4]);
			const loser = local.code === 0 ? remote : local;
			expect(JSON.parse(loser.stdout).error.code).toBe("conflict.stale_revision");
			// The file is exactly the winner's edit of the original: only the status line changed.
			const winner: Side = local.code === 0 ? "in-process" : "service";
			expect(readFileSync(path, "utf8")).toBe(edited(STATUS[winner]));
		}
		// Every try of its side that the service read counts there, and none of the other's (the status call that read r0
		// does too).
		const read = rounds.flatMap(({ service: tries }) =>
			tries.filter(({ unchecked }) => !unchecked),
		);
		expect(requests(m) - r0).toBe(read.length + 1);
	});
});
