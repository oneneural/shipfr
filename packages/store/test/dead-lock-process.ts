// A process of dead-locks.test.ts, run by node itself (never imported by a test but for `Role`): real processes that
// hold locks until they are killed, that meet at the locks a killed one left, or that stop while they break one.
import { closeSync, openSync, unlinkSync } from "node:fs";
import { readFile, unlink } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { withLock } from "../src/lock.ts";
import { createServiceFiles } from "../src/service-files.ts";
import { QUEUED_LOCK } from "./queued.ts";

/** What a process does: its arguments after the script, as JSON. */
export type Role =
	/** Takes the locks `from` to `to` and holds them all until it is killed; says `held`. */
	| { readonly do: "hold"; readonly of: LockKind; readonly dir: string; from: number; to: number }
	/** Takes each lock at its time, `gap` ms apart from `start`, and says what it met. */
	| {
			readonly do: "meet";
			readonly of: LockKind;
			readonly dir: string;
			readonly rounds: number;
			readonly start: number;
			readonly gap: number;
	  }
	/** Breaks the dead lock at `path` and stops for good at `step`, which it says. */
	| { readonly do: "break"; readonly path: string; readonly step: BreakStep };

export type LockKind = "project" | "service";

/** Where a process that breaks a dead lock can be killed: around the second read of the token, and the unlink. */
export type BreakStep = "reading again" | "about to unlink" | "unlinked";

/** What a `meet` process met: the rounds it had, those where another held the lock too, and those that failed. */
export interface Met {
	readonly had: readonly number[];
	readonly together: readonly number[];
	readonly failed: readonly string[];
}

const forever = (): Promise<never> => new Promise(() => {});
const say = (text: string): void => {
	process.stdout.write(`${text}\n`);
};

/** Holds the lock of round `r`: a project's under its write, a service's from its start on. */
async function take(kind: LockKind, dir: string, r: number, work: () => Promise<void>) {
	if (kind === "project")
		return withLock(join(dir, `${r}.lock`), work, { ...QUEUED_LOCK, retryMs: 1 });
	const started_at = new Date().toISOString();
	const lock = { session: `${process.pid}-${r}`, pid: process.pid, host: hostname(), started_at };
	if ((await createServiceFiles(join(dir, String(r))).claim(lock)).claimed) await work();
}

async function meet({ of, dir, rounds, start, gap }: Extract<Role, { do: "meet" }>): Promise<Met> {
	const had: number[] = [];
	const together: number[] = [];
	const failed: string[] = [];
	for (let r = 0; r < rounds; r += 1) {
		await sleep(Math.max(0, start + r * gap - Date.now()));
		// Made under the lock and removed before it is let go, so it is there only while another holds the lock too.
		const inside = join(dir, `${r}.inside`);
		await take(of, dir, r, async () => {
			had.push(r);
			try {
				closeSync(openSync(inside, "wx"));
			} catch {
				together.push(r);
				return;
			}
			// A service keeps its lock, so another that has it too finds the mark whenever it comes.
			if (of === "service") return;
			await sleep(1);
			unlinkSync(inside);
		}).catch((error: unknown) => failed.push(`${r}: ${String(error)}`));
	}
	return { had, together, failed };
}

const role = JSON.parse(process.argv[2] ?? "null") as Role;
if (role.do === "hold") {
	let holding = 0;
	for (let r = role.from; r < role.to; r += 1) {
		void take(role.of, role.dir, r, () => {
			holding += 1;
			if (holding === role.to - role.from) say("held");
			return forever();
		});
	}
	setInterval(() => {}, 1000);
} else if (role.do === "meet") {
	say(JSON.stringify(await meet(role)));
	// The parent kills it once every process has met every round: a service's lock is dead as soon as its process is.
	setInterval(() => {}, 1000);
} else {
	const stop = (): Promise<never> => {
		say(role.step);
		return forever();
	};
	let reads = 0;
	setInterval(() => {}, 1000);
	await withLock(role.path, async () => say("inside"), {
		read: async (path) => {
			reads += 1;
			if (role.step === "reading again" && reads === 2) return stop();
			return readFile(path, "utf8");
		},
		unlink: async (path) => {
			if (role.step === "about to unlink") return stop();
			await unlink(path);
			if (role.step === "unlinked") return stop();
		},
	});
}
