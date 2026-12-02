import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ARRIVAL_MS, diagnosed, waitsForFileEvents } from "../../../test/file-events.ts";
import {
	createFileContentStore,
	type FolderHint,
	type FolderWatch,
	watchProjectFolders,
} from "../src/index.ts";

// SHIP-11.3: the folder watcher over real folders and `node:fs.watch`. It reports hints; deciding what changed is
// the reconciler's job, so these tests only check that each change is hinted, and nothing is for temporary files.
// Every wait here is an arrival check, not a speed budget (test/file-events.ts): this file runs after the rest of the
// suite, one file at a time (vitest.config.ts, project store-watch).

const made: string[] = [];
const open: FolderWatch[] = [];
afterEach(() => {
	for (const watch of open.splice(0)) watch.close();
	for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function project(withIssues = true): { root: string; issues: string } {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "shipfr-watch-")));
	made.push(root);
	const issues = join(root, ".shipfr", "issues");
	mkdirSync(withIssues ? issues : join(root, ".shipfr"), { recursive: true });
	writeFileSync(join(root, ".shipfr", "project.md"), "---\n---\n");
	return { root, issues };
}

function watching(root: string) {
	const hints: FolderHint[] = [];
	const watch = watchProjectFolders(root, (hint) => hints.push(hint));
	open.push(watch);
	const names = (): string[] => hints.flatMap((h) => (h.kind === "names" ? h.names : []));
	return { hints, names, watch };
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether `check` came to hold within `ms`. */
async function holds(check: () => boolean, ms: number): Promise<boolean> {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) return false;
		await pause(10);
	}
	return true;
}

/**
 * Arrival check. A busy macOS fseventsd can drop a change's event for good (SHIP-265), so this makes the change, and
 * makes it again every 3 s until `check` holds, up to ARRIVAL_MS. A watcher that never reports it fails every time.
 */
function untilMade(change: () => unknown, check: () => boolean, what = "timed out"): Promise<void> {
	return diagnosed(async () => {
		const deadline = Date.now() + ARRIVAL_MS;
		do {
			await change();
			if (await holds(check, Math.min(3_000, deadline - Date.now()))) return;
		} while (Date.now() < deadline);
		throw new Error(what);
	});
}

/**
 * Waits until the events of everything done so far have come, then forgets the hints. FSEvents (macOS) can deliver
 * the setup's own events, from before the watch began, a second or more later when fseventsd is busy, and a late
 * `issues` event makes the watcher start `issues/`'s watcher again, losing what comes with it. Events come in order,
 * so this rewrites `project.md` as it is and waits for its hint, then gives a watcher started again a moment to begin.
 * A write made while a watcher is starting can itself be lost, so it is made again every 3 s, within ARRIVAL_MS.
 */
async function settled(w: ReturnType<typeof watching>, root: string): Promise<void> {
	const descriptor = join(root, ".shipfr", "project.md");
	const hinted = (): boolean => w.hints.some((h) => h.kind === "names" && h.names.length === 0);
	w.hints.length = 0;
	await untilMade(
		() => writeFileSync(descriptor, readFileSync(descriptor)),
		hinted,
		"timed out settling",
	);
	await pause(150);
	w.hints.length = 0;
}

describe("watchProjectFolders", waitsForFileEvents, () => {
	it("hints an atomic write, a plain write, a rename and a delete by file name", async () => {
		const { root, issues } = project();
		const one = join(issues, "ATL-1-one.md");
		const moved = join(issues, "ATL-1-moved.md");
		const w = watching(root);
		await settled(w, root);
		await untilMade(
			() => {
				writeFileSync(join(issues, ".ATL-1-one.md.1.tmp"), "a");
				renameSync(join(issues, ".ATL-1-one.md.1.tmp"), one);
			},
			() => w.names().includes("ATL-1-one.md"),
		);
		w.hints.length = 0;
		await untilMade(
			() => writeFileSync(one, "b"),
			() => w.names().includes("ATL-1-one.md"),
		);
		w.hints.length = 0;
		await untilMade(
			() => {
				if (existsSync(moved)) renameSync(moved, one);
				renameSync(one, moved);
			},
			() => w.names().includes("ATL-1-one.md") && w.names().includes("ATL-1-moved.md"),
		);
		w.hints.length = 0;
		await untilMade(
			async () => {
				if (!existsSync(moved)) {
					writeFileSync(moved, "b");
					await settled(w, root);
				}
				rmSync(moved);
			},
			() => w.names().includes("ATL-1-moved.md"),
		);
		expect(w.watch.current()).toBe(true);
	});

	// SHIP-11.6: on macOS a file that was ever hard-linked gives no event when it is deleted, so ShipFR's own creates
	// must leave a file that never was.
	it("hints the delete of an issue file ShipFR created, by name", async () => {
		const { root, issues } = project();
		const file = join(issues, "ATL-1-one.md");
		const create = (): Promise<unknown> =>
			createFileContentStore().createIssueFile(root, "ATL-1-one.md", {
				fields: [{ key: "title", value: "One", quote: true }],
				body: "",
			});
		await create();
		const w = watching(root);
		await settled(w, root);
		// A delete made again is a new file created by ShipFR, its own events settled, then deleted. A file that gives
		// no event when deleted (SHIP-11.6) still fails every time.
		await untilMade(
			async () => {
				if (!existsSync(file)) {
					await create();
					await settled(w, root);
				}
				rmSync(file);
			},
			() => w.names().includes("ATL-1-one.md"),
		);
	});

	it("hints the delete of a descriptor ShipFR created", async () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "shipfr-watch-")));
		made.push(root);
		mkdirSync(join(root, ".shipfr", "issues"), { recursive: true });
		const descriptor = join(root, ".shipfr", "project.md");
		const create = (): Promise<unknown> =>
			createFileContentStore().createDescriptor(root, [
				{ key: "name", value: "Atlas", quote: true },
			]);
		await create();
		const w = watching(root);
		await settled(w, root);
		await untilMade(
			async () => {
				if (!existsSync(descriptor)) {
					await create();
					await settled(w, root);
				}
				rmSync(descriptor);
			},
			() => w.hints.some((h) => h.kind === "names" && h.names.length === 0),
		);
	});

	it("never hints a temporary file or a name that isn't Markdown", async () => {
		const { root, issues } = project();
		const w = watching(root);
		await settled(w, root);
		await untilMade(
			() => {
				writeFileSync(join(issues, ".ATL-2.md.9.tmp"), "a");
				writeFileSync(join(issues, "notes.txt"), "a");
				writeFileSync(join(issues, "ATL-3-three.md"), "a");
			},
			() => w.names().includes("ATL-3-three.md"),
		);
		await pause(150);
		expect(w.names().filter((name) => name !== "ATL-3-three.md")).toStrictEqual([]);
	});

	it("hints the descriptor as no issue names", async () => {
		const { root } = project();
		const w = watching(root);
		await settled(w, root);
		await untilMade(
			() => writeFileSync(join(root, ".shipfr", "project.md"), "---\nname: x\n---\n"),
			() => w.hints.some((h) => h.kind === "names" && h.names.length === 0),
		);
	});

	it("picks up an issues folder made after it started, and the writes in it", async () => {
		const { root, issues } = project(false);
		const w = watching(root);
		await settled(w, root);
		await untilMade(
			() => {
				rmSync(issues, { recursive: true, force: true });
				mkdirSync(issues);
			},
			() => w.hints.some((h) => h.kind === "all"),
		);
		// A watcher just started can miss its first moments; the service looks at every file once more for that.
		await settled(w, root);
		await untilMade(
			() => writeFileSync(join(issues, "ATL-1-one.md"), "a"),
			() => w.names().includes("ATL-1-one.md"),
		);
		expect(w.watch.current()).toBe(true);
	});

	it("watches an issues folder that was removed and made again", async () => {
		const { root, issues } = project();
		writeFileSync(join(issues, "ATL-1-one.md"), "a");
		const w = watching(root);
		await settled(w, root);
		await untilMade(
			() => {
				rmSync(issues, { recursive: true, force: true });
				mkdirSync(issues);
			},
			() => w.hints.some((h) => h.kind === "all"),
		);
		await settled(w, root);
		await untilMade(
			() => writeFileSync(join(issues, "ATL-2-two.md"), "a"),
			() => w.names().includes("ATL-2-two.md"),
		);
	});

	it("is no longer current once the project folder is moved away", async () => {
		const { root } = project();
		const w = watching(root);
		await settled(w, root);
		expect(w.watch.current()).toBe(true);
		renameSync(root, `${root}-moved`);
		made.push(`${root}-moved`);
		expect(w.watch.current()).toBe(false);
	});

	it("is current while .shipfr is missing, and no longer once it appears", () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "shipfr-watch-")));
		made.push(root);
		const w = watching(root);
		expect(w.watch.current()).toBe(true);
		mkdirSync(join(root, ".shipfr", "issues"), { recursive: true });
		expect(w.watch.current()).toBe(false);
	});

	it("reports nothing after close", async () => {
		const { root, issues } = project();
		const w = watching(root);
		await settled(w, root);
		w.watch.close();
		w.hints.length = 0;
		writeFileSync(join(issues, "ATL-1-one.md"), "a");
		await pause(150);
		expect(w.hints).toStrictEqual([]);
		expect(w.watch.current()).toBe(false);
	});
});
