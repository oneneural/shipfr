import { rmSync } from "node:fs";
import { Worker } from "node:worker_threads";
import type { LogSink } from "@shipfr/contracts";

/**
 * Which file the service works on, kept where a thread of its own can read it (SHIP-707). The service runs every
 * project on one thread, so while it is on one file nothing else of it runs: only another thread can say which.
 */
export interface StallWatch {
	/**
	 * The service works on the text of `file` in the project at `root` from here on, until the next call or until its
	 * thread goes on to other work; null: on no file. Called for every file read, so it only writes to memory.
	 */
	readonly working: (root: string, file: string | null) => void;
	/** Starts the thread, once the service of `session` holds its lock. A thread that can't start is only logged. */
	start(session: string): void;
	/** Ends the thread and removes its note. Never fails. */
	close(): Promise<void>;
}

export interface StallWatchOptions {
	/** The thread's module (`apps/shipfr/src/stall-watch.ts`, as built). */
	readonly module: URL;
	/** Where it writes its note, `ServiceFiles.busyPath`. */
	readonly notePath: string;
	readonly log: LogSink;
	/** How long the service may be on one file before the thread says so. Default 2 s. */
	readonly limitMs?: number;
}

/** What the thread is started with. */
export interface StallWatchData {
	/** Laid out as `STALL` says. */
	readonly shared: SharedArrayBuffer;
	readonly session: string;
	readonly notePath: string;
	readonly limitMs: number;
}

const STALL_LIMIT_MS = 2_000;

/** The numbers at the start of the shared memory, then the text: the project's folder and the file, one after the other. */
export const STALL = {
	/** Another number for each file; 0 while on none. */
	mark: 0,
	rootBytes: 1,
	fileBytes: 2,
	/**
	 * 1 while the thread sleeps until it is woken: the service has read nothing for a while. Only the thread writes it:
	 * were it reset here, a thread that falls asleep between two files right then would never be woken again.
	 */
	asleep: 3,
	/** Where the text starts, in bytes. */
	text: 16,
} as const;

/** The most bytes of a folder or a file name kept: longer than any system's path. */
const NAME_MAX = 8 * 1024;

const UNNAMED = "the log won't name a file that keeps the service busy";

export function createStallWatch(options: StallWatchOptions): StallWatch {
	const shared = new SharedArrayBuffer(STALL.text + 2 * NAME_MAX);
	const numbers = new Int32Array(shared, 0, 4);
	const text = Buffer.from(shared, STALL.text);
	let marks = 0;
	/** The folder whose name is in the memory already: most files are of the same project as the one before. */
	let rootNow: string | undefined;
	let rootBytes = 0;
	let clearing = false;
	let thread: Worker | undefined;

	const clear = (): void => {
		clearing = false;
		Atomics.store(numbers, STALL.mark, 0);
	};
	return {
		working(root, file) {
			if (thread === undefined) return;
			// On none while the names change, so the thread never reads half of each.
			Atomics.store(numbers, STALL.mark, 0);
			if (file === null) return;
			if (root !== rootNow) {
				rootNow = root;
				rootBytes = text.write(root, 0, NAME_MAX);
				numbers[STALL.rootBytes] = rootBytes;
			}
			numbers[STALL.fileBytes] = text.write(file, rootBytes, NAME_MAX);
			marks = (marks % 0x7fff_ffff) + 1;
			Atomics.store(numbers, STALL.mark, marks);
			// Work on a file is synchronous, so it is over when the next microtask runs. Never `setImmediate`: one in each
			// turn that reads a file keeps the loop from waiting, and a long list takes longer.
			if (!clearing) {
				clearing = true;
				queueMicrotask(clear);
			}
			// Waking it takes longer than all the rest: only when it sleeps, not in each of a list's many turns.
			if (Atomics.load(numbers, STALL.asleep) === 1) Atomics.notify(numbers, STALL.mark);
		},
		start(session) {
			// One a killed service left: this one holds the lock now.
			removeNote(options.notePath);
			const data: StallWatchData = {
				shared,
				session,
				notePath: options.notePath,
				limitMs: options.limitMs ?? STALL_LIMIT_MS,
			};
			try {
				thread = new Worker(options.module, { workerData: data, env: {} });
			} catch (error) {
				options.log("busy", UNNAMED, error);
				return;
			}
			thread.on("error", (error) => {
				thread = undefined;
				options.log("busy", UNNAMED, error);
			});
			// It never keeps a stopped service's process.
			thread.unref();
		},
		async close() {
			const ending = thread;
			thread = undefined;
			await ending?.terminate().catch(() => undefined);
			if (ending !== undefined) removeNote(options.notePath);
		},
	};
}

function removeNote(path: string): void {
	try {
		rmSync(path, { force: true });
	} catch {
		// It names its service's session, so nobody believes it once that service is gone.
	}
}
