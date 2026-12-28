#!/usr/bin/env node
// Tests only, never shipped: `shipfr` as `src/bin.ts` runs it, with the real adapters, except that it kills itself
// (SIGKILL: nothing runs after it, as when the machine loses power or a person kills it) at one step of an issue
// write, named by SHIPFR_TEST_CRASH:
// - `claimed`: just after a claim's runtime transaction (a start's claim and execution row), before any journal entry;
// - `journaled`: just after the journal entry is recorded, before any temporary file;
// - `temp`: once the temporary files are written and flushed, before the rename (an edit) or link (a create);
// - `renamed`: just after that rename or link;
// - `receipt`: after the write and its read-back, just before the entry ends with the receipt.
// - `recording`: just before a claim's runtime transaction (the one that ends a submit's execution, with NTH=2).
// SHIPFR_TEST_CRASH_NTH=N kills it the Nth time it comes to that step instead of the first (a submit writes the issue,
// then its execution, each with every step).
// SHIPFR_TEST_CRASH_FILE=N kills it at the Nth new file's `renamed` instead of the first's (an import writes many).
// Without the variable it is `shipfr`. A service it starts runs this file too, with the same variable. Before each kill
// it names the step on standard error (crash-point.ts), since on Windows a kill ends a process as a failure does.
// SHIPFR_TEST_RESTORE kills a `backup restore` after one of its steps (ADR 0032): `files` (written in the temporary
// folder), `rename`, `runtime`, `registry` or `key` (trusted at the terminal). SHIPFR_TEST_TTY=1 makes standard input
// and output read as a terminal, for a restore that asks to trust its key.
// SHIPFR_TEST_UPGRADE=1 gives `project upgrade` the test-only step (`upgrade-step.ts`, ADR 0032 call 8), and
// SHIPFR_TEST_UPGRADE_KILL=N kills it once it has written N files.
import { writeSync } from "node:fs";
import { homedir } from "node:os";
import process from "node:process";
import type { RuntimeStore } from "@shipfr/core";
import { type FileOps, nodeFileOps } from "@shipfr/store";
import { main } from "../src/compose.ts";
import { crashLine } from "./crash-point.ts";
import { TEST_STEP } from "./upgrade-step.ts";

const at = process.env.SHIPFR_TEST_CRASH ?? "";
const crashNth = Number(process.env.SHIPFR_TEST_CRASH_NTH ?? "1");
const crashFile = Number(process.env.SHIPFR_TEST_CRASH_FILE ?? "1");
const restoreAt = process.env.SHIPFR_TEST_RESTORE ?? "";
const tty = process.env.SHIPFR_TEST_TTY === "1";
const upgrading = process.env.SHIPFR_TEST_UPGRADE === "1";
const upgradeKill = Number(process.env.SHIPFR_TEST_UPGRADE_KILL ?? "0");
const die = (point: string): never => {
	// Written at once, so it is out before the kill.
	writeSync(2, `${crashLine(point)}\n`);
	process.kill(process.pid, "SIGKILL");
	throw new Error("unreachable");
};

/** How often each step was reached. */
const reached = new Map<string, number>();
/** Kills the process at `point` when it is the step named, reached the Nth time. */
const dieAt = (point: string): void => {
	if (at !== point) return;
	const times = (reached.get(point) ?? 0) + 1;
	reached.set(point, times);
	if (times === crashNth) die(point);
};

/** A rename or link puts a write's file in place. */
const place =
	<A extends unknown[]>(call: (...args: A) => Promise<void>) =>
	async (...args: A): Promise<void> => {
		dieAt("temp");
		await call(...args);
		dieAt("renamed");
	};
/** A new file is linked into place; the Nth link is the Nth new file. */
let links = 0;
const linkUntil = async (from: string, to: string): Promise<void> => {
	await nodeFileOps.link(from, to);
	links += 1;
	if (links === crashFile && at === "renamed") die(at);
};
// The store's own calls (on Windows with its held-file retry), so a kill lands where the real binary's write would be.
const fileOps: FileOps = {
	open: nodeFileOps.open,
	unlink: nodeFileOps.unlink,
	rename: crashFile > 1 ? nodeFileOps.rename : place(nodeFileOps.rename),
	link: crashFile > 1 ? linkUntil : place(nodeFileOps.link),
};

const runtime = (store: RuntimeStore): RuntimeStore => ({
	reserveKey: (request) => store.reserveKey(request),
	completeKey: (key, receipt, now) => store.completeKey(key, receipt, now),
	releaseKey: (key) => store.releaseKey(key),
	interruptedWrites: (projectUid) => store.interruptedWrites(projectUid),
	projectsWithOpenWrites: () => store.projectsWithOpenWrites(),
	peekInterruptedWrites: (projectUid) => store.peekInterruptedWrites(projectUid),
	openForks: (folder) => store.openForks(folder),
	blockWrite: (id, revision, now) => store.blockWrite(id, revision, now),
	dropWrite: (id) => store.dropWrite(id),
	readClaim: (key, token) => store.readClaim(key, token),
	readClaims: (projectUid) => store.readClaims(projectUid),
	readAllClaims: (projectUids) => store.readAllClaims(projectUids),
	updateClaim: async (key, token, decide) => {
		dieAt("recording");
		const updated = await store.updateClaim(key, token, decide);
		dieAt("claimed");
		return updated;
	},
	readFence: (key, token) => store.readFence(key, token),
	peekFence: (key, token) => store.peekFence(key, token),
	rotateEpoch: (projectUid, rotation) => store.rotateEpoch(projectUid, rotation),
	readExecutions: (projectUid) => store.readExecutions(projectUid),
	touchExecution: (uid, at) => store.touchExecution(uid, at),
	placeExecution: (uid, place) => store.placeExecution(uid, place),
	readDecisions: (key) => store.readDecisions(key),
	readControls: (key) => store.readControls(key),
	readRunnerCheckins: (projectUid) => store.readRunnerCheckins(projectUid),
	checkInRunner: (projectUid, runner, instance, at) =>
		store.checkInRunner(projectUid, runner, instance, at),
	beginWrite: async (entry) => {
		const id = await store.beginWrite(entry);
		dieAt("journaled");
		return id;
	},
	endWrite: async (id, end, now) => {
		dieAt("receipt");
		await store.endWrite(id, end, now);
	},
});

process.exitCode = await main({
	argv: process.argv.slice(2),
	cwd: process.cwd(),
	env: process.env,
	platform: process.platform,
	home: homedir(),
	stdin: tty ? Object.assign(process.stdin, { isTTY: true }) : process.stdin,
	stdout: tty ? Object.assign(process.stdout, { isTTY: true }) : process.stdout,
	stderr: process.stderr,
	stdio: { input: process.stdin, output: process.stdout },
	execPath: process.execPath,
	entry: process.argv[1] ?? "",
	pid: process.pid,
	onShutdownSignal: (stop) => {
		process.once("SIGTERM", stop);
		process.once("SIGINT", stop);
	},
	...(at === "" ? {} : { fileOps, runtime }),
	...(upgrading
		? {
				upgrade: {
					steps: [TEST_STEP],
					afterFile: (written: number) => {
						if (written === upgradeKill) die(`upgrade file ${written}`);
					},
				},
			}
		: {}),
	...(restoreAt === ""
		? {}
		: {
				restoreStep: (step: string) => {
					if (step === restoreAt) die(`restore ${step}`);
				},
			}),
});
