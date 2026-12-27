import fs from "node:fs";
import { workerData } from "node:worker_threads";
import { STALL, type StallWatchData } from "@shipfr/service/stall";
import { createLogFunnel } from "./log-funnel.ts";

// The thread that says which file keeps the service busy (SHIP-707). The service runs every project on its one thread,
// so while a file holds that thread it answers nobody and can write nothing. This one looks at the memory they share:
// when the service's thread hasn't turned for a while and is on the same file still, it writes a line to the log and a
// note beside the service's record (`busy.json`), which a command that waits reads. It only ever says it: it changes
// nothing of the service, and a line or a note it can't write is left out.

const { shared, session, notePath, limitMs } = workerData as StallWatchData;
/** How often it looks while the service reads files. After some looks without one it sleeps until it is woken. */
const LOOK_MS = 500;
/** Looks in a row, not a clock: a computer that slept shows no gap. */
const LOOKS = Math.ceil(limitMs / LOOK_MS);

const numbers = new Int32Array(shared, 0, 4);
// Its own stream would wait for the service's thread: written at once.
const log = createLogFunnel((text) => fs.writeSync(2, text), { mode: "service" }).service;

/** A note that is there, or that couldn't be removed yet: tried again at the next file. */
let noted = false;
/** Looks in a row at a service that is on no file. */
let idle = 0;

for (;;) {
	const mark = Atomics.load(numbers, STALL.mark);
	if (mark === 0) {
		idle += 1;
		const sleeps = idle > LOOKS;
		// A file named from here on is seen: the wait ends at once when the mark isn't 0 any more.
		if (sleeps) Atomics.store(numbers, STALL.asleep, 1);
		Atomics.wait(numbers, STALL.mark, 0, sleeps ? Number.POSITIVE_INFINITY : LOOK_MS);
		if (sleeps) {
			Atomics.store(numbers, STALL.asleep, 0);
			idle = 0;
		}
		continue;
	}
	idle = 0;
	if (noted) noted = !removed();
	const since = new Date();
	if (!stays(mark, LOOKS)) continue;
	const names = Buffer.from(shared, STALL.text);
	const rootEnd = numbers[STALL.rootBytes] ?? 0;
	const project = names.toString("utf8", 0, rootEnd);
	const file = names.toString("utf8", rootEnd, rootEnd + (numbers[STALL.fileBytes] ?? 0));
	// It went on while the names were read: they may be another file's.
	if (Atomics.load(numbers, STALL.mark) !== mark) continue;
	const seconds = (): number => Math.round((Date.now() - since.getTime()) / 1000);
	const named = `${file} of the project in ${project}`;
	log("busy", `on ${named} for ${seconds()} s, and answering nothing meanwhile`);
	noted = writeNote({ schema_version: 1, session, project, file, since: since.toISOString() });
	while (stays(mark, 1));
	if (noted) noted = !removed();
	log("busy", `done with ${named} after ${seconds()} s`);
}

/** Whether the service is on the same file for so many looks more. */
function stays(mark: number, looks: number): boolean {
	for (let look = 0; look < looks; look += 1) {
		Atomics.wait(numbers, STALL.mark, mark, LOOK_MS);
		if (Atomics.load(numbers, STALL.mark) !== mark) return false;
	}
	return true;
}

function removed(): boolean {
	try {
		fs.rmSync(notePath, { force: true });
		return true;
	} catch {
		return false;
	}
}

/** Whole or not at all, for this user only, like the service's record. Whether it is there. */
function writeNote(note: object): boolean {
	const temp = `${notePath}.tmp`;
	try {
		fs.rmSync(temp, { force: true });
		fs.writeFileSync(temp, `${JSON.stringify(note)}\n`, { mode: 0o600, flag: "wx" });
		fs.renameSync(temp, notePath);
		return true;
	} catch {
		// A full disk or a folder that can't be written: the log has it, or nothing does.
		try {
			fs.rmSync(temp, { force: true });
		} catch {
			// The same.
		}
		return false;
	}
}
