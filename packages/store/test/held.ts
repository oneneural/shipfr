import { type FileOps, plainFileOps } from "../src/file-ops.ts";
import { type HeldFileRetry, retryHeldFiles } from "../src/index.ts";

// Another program holding a file on Windows, faked on every system: a rename, link or unlink of the file is refused
// until it is let go, and time moves only while ShipFR waits.

/** A clock that moves only when the retry waits, and the waits it was asked for. */
export function fakeClock(): Required<Pick<HeldFileRetry, "now" | "wait">> & { waits: number[] } {
	let time = 0;
	const waits: number[] = [];
	return {
		now: () => time,
		wait: async (ms) => {
			waits.push(ms);
			time += ms;
		},
		waits,
	};
}

export const refusal = (code: string): Error =>
	Object.assign(new Error(`${code}: operation refused, rename`), { code });

/**
 * The calls a write makes on Windows while another program holds every file `holds` says: the held-file retry over a
 * refusal. `during` is what the program does while ShipFR waits, at its second wait and each one after; it lets go
 * then, unless it answers "held". `disk` has the calls that go through.
 */
export function heldOps(
	holds: (path: string) => boolean,
	during: () => "held" | undefined | Promise<void>,
	disk: FileOps = plainFileOps,
): FileOps {
	const clock = fakeClock();
	let held = true;
	const refused = (...paths: string[]): void => {
		if (held && paths.some(holds)) throw refusal("EBUSY");
	};
	let tries = 0;
	return retryHeldFiles(
		{
			open: disk.open,
			rename: async (from, to) => {
				refused(from, to);
				await disk.rename(from, to);
			},
			link: async (from, to) => {
				refused(to);
				await disk.link(from, to);
			},
			unlink: async (path) => {
				refused(path);
				await disk.unlink(path);
			},
		},
		{
			now: clock.now,
			wait: async (ms) => {
				await clock.wait(ms);
				tries += 1;
				if (tries < 2) return;
				held = (await during()) === "held";
			},
		},
	);
}
