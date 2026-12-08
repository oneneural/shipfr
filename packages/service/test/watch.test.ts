import { afterEach, describe, expect, it } from "vitest";
import {
	createProjectWatching,
	type DocumentsWatchHint,
	type ProjectWatching,
	type WatchedProject,
	type WatchHint,
	type WatchMount,
	type WatchReconciler,
	type WatchResult,
	type WatchScope,
} from "../src/index.ts";
import { logLines } from "./log-lines.ts";

// SHIP-11.3: the mechanics of watching, with a fake folder watcher and a fake reconciler: hints merged over a short
// wait, one reconcile at a time, retries after a held lock, a failed watcher started again, the watched set kept
// equal to the registry, and the sweep. SHIP-13.11: the stat checks that find what the system's file events dropped.

const A: WatchedProject = { uid: "a", path: "/dev/a", added_at: "2026-11-01T00:00:00Z" };
const B: WatchedProject = { uid: "b", path: "/dev/b", added_at: "2026-11-01T00:00:00Z" };

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => boolean, ms = 2000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) throw new Error("timed out");
		await sleep(5);
	}
}

class FakeReconciler implements WatchReconciler {
	entries: WatchedProject[] = [A];
	readonly calls: { path: string; scope: WatchScope }[] = [];
	readonly forgotten: string[] = [];
	readonly listeners: (() => void)[] = [];
	/** The results to give, in order; then `reconciled`. */
	readonly results: WatchResult[] = [];
	/** While set, each reconcile waits for it. */
	gate: Promise<void> | undefined;
	running = 0;
	most = 0;

	async projects(): Promise<readonly WatchedProject[]> {
		return [...this.entries];
	}

	/** The paths of the reconciles that compared documents too, in order. */
	readonly documentRuns: string[] = [];
	readonly mounts = new Map<string, readonly WatchMount[]>();
	readonly mountListeners: ((uid: string) => void)[] = [];

	async reconcile(
		entry: WatchedProject,
		scope: WatchScope,
		options?: { readonly documents?: boolean },
	): Promise<WatchResult> {
		this.running += 1;
		this.most = Math.max(this.most, this.running);
		this.calls.push({ path: entry.path, scope: scope === "all" ? "all" : [...scope].sort() });
		if (options?.documents === true) this.documentRuns.push(entry.path);
		try {
			await this.gate;
			return this.results.shift() ?? { kind: "reconciled", published: 0 };
		} finally {
			this.running -= 1;
		}
	}

	forget(projectUid: string): void {
		this.forgotten.push(projectUid);
	}

	onProjectsChanged(listener: () => void): void {
		this.listeners.push(listener);
	}

	watchMounts(uid: string): readonly WatchMount[] {
		return this.mounts.get(uid) ?? [];
	}

	onMountsChanged(listener: (uid: string) => void): void {
		this.mountListeners.push(listener);
	}
}

interface FakeFolders {
	readonly path: string;
	readonly send: (hint: WatchHint) => void;
	isCurrent: boolean;
	closed: boolean;
	/** What the next `check()` finds (then nothing), and how many checks ran. */
	found: WatchHint | null;
	checks: number;
	/** What the next `checkDocuments()` finds (then nothing). */
	foundDocuments: DocumentsWatchHint | null;
	/** The mounts it was started with, then each set `mounts()` gave it. */
	readonly mounts: (readonly WatchMount[])[];
	/** The mount folders it reports, and how many of them it watches. */
	count: { total: number; watched: number };
}

function setup(
	options: {
		sweepMs?: number;
		armGraceMs?: number;
		checkMs?: number;
		fastCheckMs?: number;
		fastForMs?: number;
		armFastForMs?: number;
		eventLatencyMs?: number;
		onArmLook?: (path: string) => void;
	} = {},
) {
	const reconciler = new FakeReconciler();
	const folders: FakeFolders[] = [];
	const lines: string[] = [];
	const watching = createProjectWatching({
		reconciler,
		watchFolders: (path, send, mounts) => {
			const f: FakeFolders = {
				path,
				send,
				isCurrent: true,
				closed: false,
				found: null,
				checks: 0,
				foundDocuments: null,
				mounts: [mounts],
				count: { total: 0, watched: 0 },
			};
			folders.push(f);
			return {
				current: () => f.isCurrent,
				check: () => {
					f.checks += 1;
					const found = f.found;
					f.found = null;
					return found;
				},
				checkDocuments: () => {
					const found = f.foundDocuments;
					f.foundDocuments = null;
					return found;
				},
				mounts: (next) => {
					f.mounts.push(next);
				},
				folders: () => f.count,
				close: () => {
					f.closed = true;
				},
			};
		},
		debounceMs: 30,
		maxWaitMs: 120,
		rearmMs: 40,
		armGraceMs: options.armGraceMs ?? 60_000,
		sweepMs: options.sweepMs ?? 60_000,
		checkMs: options.checkMs ?? 60_000,
		fastCheckMs: options.fastCheckMs ?? 60_000,
		fastForMs: options.fastForMs ?? 60_000,
		armFastForMs: options.armFastForMs ?? 0,
		...(options.eventLatencyMs === undefined ? {} : { eventLatencyMs: options.eventLatencyMs }),
		log: logLines(lines).log,
		...(options.onArmLook === undefined ? {} : { onArmLook: options.onArmLook }),
	});
	opened.push(watching);
	const live = (path: string): FakeFolders | undefined =>
		folders.findLast((f) => f.path === path && !f.closed);
	return { reconciler, folders, lines, watching, live };
}

const opened: ProjectWatching[] = [];
afterEach(async () => {
	for (const watching of opened.splice(0)) await watching.close();
});

describe("project watching", () => {
	it("starts a watcher per registered project and records each baseline before start resolves", async () => {
		const { reconciler, watching, live } = setup();
		reconciler.entries = [A, B];
		await watching.start();
		expect(reconciler.calls).toStrictEqual([
			{ path: "/dev/a", scope: "all" },
			{ path: "/dev/b", scope: "all" },
		]);
		expect(live("/dev/a")).toBeDefined();
		expect(live("/dev/b")).toBeDefined();
	});

	it("merges hints that come close together into one reconcile of the names they gave", async () => {
		const { reconciler, watching, live } = setup();
		await watching.start();
		reconciler.calls.length = 0;
		const f = live("/dev/a");
		f?.send({ kind: "names", names: ["ATL-2.md"] });
		f?.send({ kind: "names", names: ["ATL-1.md"] });
		f?.send({ kind: "names", names: ["ATL-2.md"] });
		await until(() => reconciler.calls.length === 1);
		await sleep(80);
		expect(reconciler.calls).toStrictEqual([{ path: "/dev/a", scope: ["ATL-1.md", "ATL-2.md"] }]);
	});

	it("turns any `all` hint into a reconcile of every file", async () => {
		const { reconciler, watching, live } = setup();
		await watching.start();
		reconciler.calls.length = 0;
		live("/dev/a")?.send({ kind: "names", names: ["ATL-1.md"] });
		live("/dev/a")?.send({ kind: "all", reason: "unnamed" });
		await until(() => reconciler.calls.length === 1);
		expect(reconciler.calls[0]?.scope).toBe("all");
	});

	it("still reconciles within the longest wait while hints keep coming", async () => {
		const { reconciler, watching, live } = setup();
		await watching.start();
		reconciler.calls.length = 0;
		const started = Date.now();
		while (reconciler.calls.length === 0 && Date.now() - started < 1000) {
			live("/dev/a")?.send({ kind: "names", names: ["ATL-1.md"] });
			await sleep(10);
		}
		expect(reconciler.calls.length).toBe(1);
		expect(Date.now() - started).toBeLessThan(300);
	});

	it("runs one reconcile at a time, and one more for the hints that came meanwhile", async () => {
		const { reconciler, watching, live } = setup();
		await watching.start();
		reconciler.calls.length = 0;
		let open = (): void => undefined;
		reconciler.gate = new Promise((resolve) => {
			open = resolve;
		});
		live("/dev/a")?.send({ kind: "names", names: ["ATL-1.md"] });
		await until(() => reconciler.calls.length === 1);
		live("/dev/a")?.send({ kind: "names", names: ["ATL-2.md"] });
		live("/dev/a")?.send({ kind: "names", names: ["ATL-3.md"] });
		await sleep(200);
		expect(reconciler.calls).toHaveLength(1);
		reconciler.gate = undefined;
		open();
		await until(() => reconciler.calls.length === 2);
		expect(reconciler.calls[1]?.scope).toStrictEqual(["ATL-2.md", "ATL-3.md"]);
		expect(reconciler.most).toBe(1);
	});

	it("tries again after a held lock, with the same names", async () => {
		const { reconciler, watching, live } = setup();
		await watching.start();
		reconciler.calls.length = 0;
		reconciler.results.push({ kind: "locked" });
		live("/dev/a")?.send({ kind: "names", names: ["ATL-1.md"] });
		await until(() => reconciler.calls.length === 2);
		expect(reconciler.calls.map((c) => c.scope)).toStrictEqual([["ATL-1.md"], ["ATL-1.md"]]);
	});

	it("logs a reconcile that failed, and carries on", async () => {
		const { reconciler, watching, live, lines } = setup();
		await watching.start();
		reconciler.results.push({ kind: "failed", message: "EACCES" });
		live("/dev/a")?.send({ kind: "names", names: ["ATL-1.md"] });
		await until(() => lines.length === 1);
		expect(lines[0]).toBe("watch: /dev/a: EACCES");
		live("/dev/a")?.send({ kind: "names", names: ["ATL-2.md"] });
		await until(() => reconciler.calls.length === 3);
	});

	it("closes a watcher that failed, starts a new one, and reconciles every file", async () => {
		const { reconciler, watching, folders, live, lines } = setup();
		await watching.start();
		reconciler.calls.length = 0;
		const first = live("/dev/a");
		first?.send({ kind: "failed", message: "EMFILE" });
		expect(first?.closed).toBe(true);
		expect(lines).toStrictEqual(["watch: /dev/a: EMFILE; watching again in 40 ms"]);
		await until(() => reconciler.calls.length === 1);
		expect(reconciler.calls).toStrictEqual([{ path: "/dev/a", scope: "all" }]);
		expect(folders.filter((f) => f.path === "/dev/a")).toHaveLength(2);
		expect(live("/dev/a")).not.toBe(first);
	});

	it("follows the registry when told: watches a new project, moves a relocated one, drops a removed one", async () => {
		const { reconciler, watching, folders, live } = setup();
		reconciler.entries = [A, B];
		await watching.start();
		reconciler.calls.length = 0;
		const oldA = live("/dev/a");
		const C = { uid: "c", path: "/dev/c", added_at: A.added_at };
		reconciler.entries = [{ ...A, path: "/dev/a-moved" }, C];
		for (const listener of reconciler.listeners) listener();
		await watching.settled();
		expect(reconciler.calls).toStrictEqual([
			{ path: "/dev/a-moved", scope: "all" },
			{ path: "/dev/c", scope: "all" },
		]);
		expect(oldA?.closed).toBe(true);
		expect(live("/dev/a-moved")).toBeDefined();
		expect(folders.find((f) => f.path === "/dev/b")?.closed).toBe(true);
		expect(reconciler.forgotten).toStrictEqual(["b"]);
		// A hint from the old folder's watcher, sent late, is ignored.
		oldA?.send({ kind: "names", names: ["ATL-1.md"] });
		await sleep(80);
		expect(reconciler.calls).toHaveLength(2);
	});

	it("looks at every file once more just after a watcher starts", async () => {
		const { reconciler, watching } = setup({ armGraceMs: 50 });
		await watching.start();
		await until(() => reconciler.calls.length === 2);
		expect(reconciler.calls.map((c) => c.scope)).toStrictEqual(["all", "all"]);
	});

	it("tells a test when that look has run: after its reconcile, once each time a watcher starts", async () => {
		const looks: string[] = [];
		const { reconciler, watching, live } = setup({
			armGraceMs: 50,
			onArmLook: (path) => looks.push(path),
		});
		let open: () => void = () => undefined;
		reconciler.gate = new Promise((resolve) => {
			open = resolve;
		});
		const started = watching.start();
		// The start's own look isn't the one after the watcher started.
		await until(() => reconciler.calls.length === 1);
		open();
		await started;
		expect(looks).toStrictEqual([]);
		// The look after the start: held in its reconcile, so heard only once that ends.
		reconciler.gate = new Promise((resolve) => {
			open = resolve;
		});
		await until(() => reconciler.calls.length === 2);
		await sleep(30);
		expect(looks).toStrictEqual([]);
		open();
		await until(() => looks.length === 1);
		expect(looks).toStrictEqual(["/dev/a"]);
		// A hint's reconcile is not that look.
		live("/dev/a")?.send({ kind: "names", names: ["ATL-1.md"] });
		await until(() => reconciler.calls.length === 3);
		await sleep(30);
		expect(looks).toHaveLength(1);
		// A watcher started again after it failed brings its own look.
		live("/dev/a")?.send({ kind: "failed", message: "EMFILE" });
		await until(() => looks.length === 2);
		await sleep(100);
		expect(looks).toStrictEqual(["/dev/a", "/dev/a"]);
	});

	it("sweeps: re-reads the registry, restarts a watcher that is no longer current, and reconciles every file", async () => {
		const { reconciler, watching, live } = setup({ sweepMs: 100 });
		await watching.start();
		reconciler.calls.length = 0;
		const first = live("/dev/a");
		if (first !== undefined) first.isCurrent = false;
		await until(() => reconciler.calls.length >= 1);
		expect(reconciler.calls[0]).toStrictEqual({ path: "/dev/a", scope: "all" });
		expect(first?.closed).toBe(true);
		expect(live("/dev/a")).not.toBe(first);
		reconciler.entries = [A, B];
		await until(() => reconciler.calls.some((c) => c.path === "/dev/b"));
	});

	it("on close stops every watcher and timer, and waits for a reconcile in progress", async () => {
		const { reconciler, watching, folders, live } = setup({ sweepMs: 50 });
		await watching.start();
		reconciler.calls.length = 0;
		let open = (): void => undefined;
		reconciler.gate = new Promise((resolve) => {
			open = resolve;
		});
		live("/dev/a")?.send({ kind: "names", names: ["ATL-1.md"] });
		await until(() => reconciler.calls.length === 1);
		let closed = false;
		const closing = watching.close().then(() => {
			closed = true;
		});
		await sleep(30);
		expect(closed).toBe(false);
		reconciler.gate = undefined;
		open();
		await closing;
		expect(folders.every((f) => f.closed)).toBe(true);
		await sleep(150);
		expect(reconciler.calls).toHaveLength(1);
	});
});

describe("checks for dropped file events", () => {
	it("checks every watched project at the check interval, and reconciles the names a check found", async () => {
		const { reconciler, watching, live } = setup({ checkMs: 100, fastCheckMs: 100 });
		reconciler.entries = [A, B];
		await watching.start();
		reconciler.calls.length = 0;
		const a = live("/dev/a");
		if (a !== undefined) a.found = { kind: "names", names: ["ATL-1.md"] };
		await until(() => reconciler.calls.length === 1);
		expect(reconciler.calls).toStrictEqual([{ path: "/dev/a", scope: ["ATL-1.md"] }]);
		await until(() => (live("/dev/b")?.checks ?? 0) >= 2);
	});

	it("checks faster after a check finds a change no event announced, and slows down again", async () => {
		const { reconciler, watching, live, lines } = setup({
			checkMs: 400,
			fastCheckMs: 40,
			fastForMs: 300,
		});
		await watching.start();
		const a = live("/dev/a");
		if (a === undefined) throw new Error("not watched");
		await until(() => a.checks === 1, 1000);
		a.found = { kind: "names", names: ["ATL-1.md"] };
		await until(() => a.checks === 2, 1000);
		await sleep(200);
		// About five checks in 200 ms at 40 ms, not none at 400 ms.
		expect(a.checks).toBeGreaterThanOrEqual(4);
		expect(lines).toStrictEqual(["watch: a change came with no file event; checking every 40 ms"]);
		await sleep(400);
		const slow = a.checks;
		await sleep(300);
		expect(a.checks - slow).toBeLessThanOrEqual(1);
		expect(reconciler.calls.at(-1)).toStrictEqual({ path: "/dev/a", scope: ["ATL-1.md"] });
	});

	it("doesn't count a change the watcher announced since the last check, nor the descriptor it announced", async () => {
		const { watching, live, lines } = setup({ checkMs: 100, fastCheckMs: 10 });
		await watching.start();
		const a = live("/dev/a");
		if (a === undefined) throw new Error("not watched");
		a.send({ kind: "names", names: ["ATL-1.md"] });
		a.found = { kind: "names", names: ["ATL-1.md"] };
		await until(() => a.checks === 1, 1000);
		a.send({ kind: "names", names: [] });
		a.found = { kind: "names", names: [] };
		await until(() => a.checks === 2, 1000);
		a.send({ kind: "all", reason: "unnamed" });
		a.found = { kind: "all", reason: "issues_folder" };
		await until(() => a.checks === 3, 1000);
		await sleep(150);
		expect(lines).toStrictEqual([]);
		expect(a.checks).toBeLessThanOrEqual(5);
	});

	it("counts a name the watcher didn't announce, and `all` from a check", async () => {
		for (const found of [
			{ kind: "names", names: ["ATL-1.md", "ATL-2.md"] },
			{ kind: "names", names: [] },
			{ kind: "all", reason: "issues_folder" },
		] as const) {
			const { watching, live, lines } = setup({ checkMs: 50, fastCheckMs: 10 });
			await watching.start();
			const a = live("/dev/a");
			if (a === undefined) throw new Error("not watched");
			a.send({ kind: "names", names: ["ATL-1.md"] });
			a.found = found;
			await until(() => lines.length === 1, 1000);
			await watching.close();
		}
	});

	it("checks every project once, shortly after any watcher starts or stops, without counting what it finds", async () => {
		const { reconciler, watching, live, lines } = setup({ armGraceMs: 50 });
		// O is never touched: its checks show each watcher change elsewhere reached every project.
		const O: WatchedProject = { uid: "o", path: "/dev/o", added_at: A.added_at };
		reconciler.entries = [A, B, O];
		await watching.start();
		const o = live("/dev/o");
		if (o === undefined) throw new Error("not watched");
		// The start's watchers: one check of each, 50 ms after the last one started.
		await until(() => o.checks === 1, 1000);
		await sleep(100);
		expect(o.checks).toBe(1);

		const C: WatchedProject = { uid: "c", path: "/dev/c", added_at: A.added_at };
		const told = (): void => {
			for (const listener of reconciler.listeners) listener();
		};
		const sources: [string, () => void][] = [
			[
				"a project added",
				() => {
					reconciler.entries = [A, B, O, C];
					told();
				},
			],
			[
				"a project relocated",
				() => {
					reconciler.entries = [A, { ...B, path: "/dev/b-moved" }, O, C];
					told();
				},
			],
			[
				"a project removed",
				() => {
					reconciler.entries = [A, { ...B, path: "/dev/b-moved" }, O];
					told();
				},
			],
			["a watcher failed", () => live("/dev/a")?.send({ kind: "failed", message: "EMFILE" })],
			[
				"the store watching issues/ again",
				() => live("/dev/a")?.send({ kind: "all", reason: "issues_folder" }),
			],
		];
		for (const [source, change] of sources) {
			const before = o.checks;
			change();
			await until(() => o.checks > before, 1000).catch(() => {
				throw new Error(`no check after ${source}`);
			});
			// The failed watcher is started again 40 ms later, which is a change of its own.
			await sleep(150);
		}

		// What these checks find is reconciled, but turns on no faster checks.
		o.found = { kind: "names", names: ["O-7.md"] };
		reconciler.calls.length = 0;
		live("/dev/a")?.send({ kind: "all", reason: "issues_folder" });
		await until(() => reconciler.calls.some((c) => c.path === "/dev/o"), 1000);
		expect(reconciler.calls).toContainEqual({ path: "/dev/o", scope: ["O-7.md"] });
		expect(lines.filter((line) => line.includes("no file event"))).toStrictEqual([]);
	});

	it("merges the checks for several watcher changes close together into one", async () => {
		const { reconciler, watching, live } = setup({ armGraceMs: 80 });
		reconciler.entries = [A];
		await watching.start();
		const a = live("/dev/a");
		if (a === undefined) throw new Error("not watched");
		await until(() => a.checks === 1, 1000);
		for (const n of [1, 2, 3]) {
			reconciler.entries = [A, { uid: `n${n}`, path: `/dev/n${n}`, added_at: A.added_at }];
			for (const listener of reconciler.listeners) listener();
			await watching.settled();
			await sleep(20);
		}
		await sleep(200);
		expect(a.checks).toBe(2);
	});

	it("checks nothing after close", async () => {
		const { watching, folders } = setup({ checkMs: 20, armGraceMs: 20 });
		await watching.start();
		await watching.close();
		const counts = folders.map((f) => f.checks);
		await sleep(100);
		expect(folders.map((f) => f.checks)).toStrictEqual(counts);
	});
});

// SHIP-13.12: the folders of each project's mounted documents, by the same rules.
describe("watching mounted documents", () => {
	const MOUNT: WatchMount = { path: "docs", filter: { excluded: () => false, wanted: () => true } };

	it("starts a project's watcher with its mounts as last seen", async () => {
		const { reconciler, watching, live } = setup();
		reconciler.mounts.set("a", [MOUNT]);
		await watching.start();
		expect(live("/dev/a")?.mounts).toStrictEqual([[MOUNT]]);
	});

	// SHIP-148.2: a start waits for the documents too, so one edited once it answered is reported.
	it("takes every project's documents before the start resolves, then compares them again at the full look", async () => {
		const { reconciler, watching } = setup({ armGraceMs: 30 });
		reconciler.entries = [A, B];
		await watching.start();
		expect([...reconciler.documentRuns].sort()).toStrictEqual(["/dev/a", "/dev/b"]);
		await until(() => reconciler.documentRuns.length === 4);
		expect([...reconciler.documentRuns.slice(2)].sort()).toStrictEqual(["/dev/a", "/dev/b"]);
	});

	it("reconciles documents for a document hint, merged with issue hints into one reconcile", async () => {
		const { reconciler, watching, live } = setup();
		await watching.start();
		const a = live("/dev/a");
		if (a === undefined) throw new Error("not watched");
		const before = reconciler.calls.length;
		a.send({ kind: "documents", paths: ["docs/guide.md"], unwatched: [] });
		a.send({ kind: "names", names: ["ATL-1.md"] });
		await until(() => reconciler.calls.length === before + 1);
		await sleep(60);
		expect(reconciler.calls.slice(before)).toStrictEqual([{ path: "/dev/a", scope: ["ATL-1.md"] }]);
		expect(reconciler.documentRuns.at(-1)).toBe("/dev/a");
	});

	it("gives the folder watcher the mounts a reconcile returns, and checks every project after", async () => {
		const { reconciler, watching, live } = setup({ armGraceMs: 30 });
		await watching.start();
		const a = live("/dev/a");
		if (a === undefined) throw new Error("not watched");
		await sleep(80);
		const checks = a.checks;
		reconciler.results.push({ kind: "reconciled", published: 0, mounts: [MOUNT] });
		a.send({ kind: "documents", paths: ["docs/a.md"], unwatched: [] });
		await until(() => a.mounts.length === 2);
		expect(a.mounts[1]).toStrictEqual([MOUNT]);
		await until(() => a.checks > checks, 1000);
		// The same watcher: only its mount folders follow.
		expect(live("/dev/a")).toBe(a);
	});

	it("judges a change too young for its event at the next check, by the events heard meanwhile (SHIP-282.10)", async () => {
		const { reconciler, watching, live, lines } = setup({
			checkMs: 150,
			fastCheckMs: 150,
			eventLatencyMs: 10_000,
		});
		await watching.start();
		const a = live("/dev/a");
		if (a === undefined) throw new Error("not watched");
		await until(() => a.checks === 1, 1000);
		reconciler.calls.length = 0;
		// Found just after the write, its event still on the way: looked at at once, judged later.
		a.found = { kind: "names", names: ["ATL-1.md"], changedAt: Date.now() };
		a.foundDocuments = {
			kind: "documents",
			paths: ["docs/a.md"],
			unwatched: [],
			changedAt: Date.now(),
		};
		await until(() => a.checks === 2, 1000);
		// The events come late, before the next check: nothing was missed.
		a.send({ kind: "names", names: ["ATL-1.md"] });
		a.send({ kind: "documents", paths: ["docs/a.md"], unwatched: [] });
		await until(() => reconciler.calls.length >= 1, 1000);
		expect(reconciler.calls[0]).toMatchObject({ path: "/dev/a", scope: ["ATL-1.md"] });
		await until(() => a.checks === 4, 1000);
		expect(lines).toStrictEqual([]);

		// Of two names found, the one heard before the check is not judged again.
		const before = a.checks;
		a.send({ kind: "names", names: ["ATL-3.md"] });
		a.found = { kind: "names", names: ["ATL-3.md", "ATL-4.md"], changedAt: Date.now() };
		await until(() => a.checks === before + 1, 1000);
		a.send({ kind: "names", names: ["ATL-4.md"] });
		await until(() => a.checks === before + 3, 1000);
		expect(lines).toStrictEqual([]);

		// No event by the next check: missed after all.
		const now = a.checks;
		a.found = { kind: "names", names: ["ATL-2.md"], changedAt: Date.now() };
		await until(() => a.checks === now + 1, 1000);
		expect(lines).toStrictEqual([]);
		await until(() => a.checks === now + 2, 1000);
		expect(lines).toStrictEqual(["watch: a change came with no file event; checking every 150 ms"]);
	});

	it("counts an older change no event announced at once", async () => {
		const { watching, live, lines } = setup({
			checkMs: 150,
			fastCheckMs: 150,
			eventLatencyMs: 1_000,
		});
		await watching.start();
		const a = live("/dev/a");
		if (a === undefined) throw new Error("not watched");
		await until(() => a.checks === 1, 1000);
		a.found = { kind: "names", names: ["ATL-1.md"], changedAt: Date.now() - 5_000 };
		await until(() => a.checks === 2, 1000);
		expect(lines).toStrictEqual(["watch: a change came with no file event; checking every 150 ms"]);
	});

	it("settles only once a mount's documents are compared and its folders followed", async () => {
		const { reconciler, watching, live } = setup();
		await watching.start();
		const a = live("/dev/a");
		if (a === undefined) throw new Error("not watched");
		// The start compared them once.
		expect(reconciler.documentRuns).toStrictEqual(["/dev/a"]);
		reconciler.results.push({ kind: "reconciled", published: 0, mounts: [MOUNT] });
		for (const listener of reconciler.mountListeners) listener("a");
		await watching.settled();
		expect(reconciler.documentRuns).toStrictEqual(["/dev/a", "/dev/a"]);
		expect(a.mounts.at(-1)).toStrictEqual([MOUNT]);
	});

	it("reconciles documents of a project the service mounted in, and only that one", async () => {
		const { reconciler, watching } = setup({ armGraceMs: 30 });
		reconciler.entries = [A, B];
		await watching.start();
		// The documents compared twice each: at the start, and at the full look after each watcher starts.
		await until(() => reconciler.documentRuns.length === 4);
		const runs = reconciler.documentRuns.length;
		for (const listener of reconciler.mountListeners) listener("b");
		await until(() => reconciler.documentRuns.length === runs + 1);
		expect(reconciler.documentRuns.slice(runs)).toStrictEqual(["/dev/b"]);
	});

	it("checks faster after a document check finds a change no event announced", async () => {
		const { watching, live, lines } = setup({ checkMs: 400, fastCheckMs: 40, fastForMs: 300 });
		await watching.start();
		const a = live("/dev/a");
		if (a === undefined) throw new Error("not watched");
		await until(() => a.checks === 1, 1000);
		a.foundDocuments = { kind: "documents", paths: ["docs/guide.md"], unwatched: [] };
		await until(() => a.checks === 2, 1000);
		await sleep(200);
		expect(a.checks).toBeGreaterThanOrEqual(4);
		expect(lines).toStrictEqual(["watch: a change came with no file event; checking every 40 ms"]);
	});

	it("doesn't count a document the watcher announced, one beyond the cap, or a changed set of folders", async () => {
		const { watching, live, lines } = setup({ checkMs: 100, fastCheckMs: 20, fastForMs: 300 });
		await watching.start();
		const a = live("/dev/a");
		if (a === undefined) throw new Error("not watched");
		await until(() => a.checks === 1, 1000);
		a.send({ kind: "documents", paths: ["docs/heard.md"], unwatched: [] });
		a.foundDocuments = { kind: "documents", paths: ["docs/heard.md"], unwatched: [] };
		await until(() => a.checks === 2, 1000);
		a.foundDocuments = { kind: "documents", paths: ["deep/x.md"], unwatched: ["deep/x.md"] };
		await until(() => a.checks === 3, 1000);
		a.foundDocuments = { kind: "documents", paths: "all", reason: "folders" };
		await until(() => a.checks === 4, 1000);
		await sleep(150);
		// Still every 100 ms: about one more check, not seven at 20 ms.
		expect(a.checks).toBeLessThanOrEqual(6);
		expect(lines).toStrictEqual([]);
	});

	it("checks every project shortly after the store follows a mount's folders", async () => {
		const { reconciler, watching, live } = setup({ armGraceMs: 30 });
		reconciler.entries = [A, B];
		await watching.start();
		const a = live("/dev/a");
		const b = live("/dev/b");
		if (a === undefined || b === undefined) throw new Error("not watched");
		await sleep(80);
		const checks = b.checks;
		a.send({ kind: "documents", paths: "all", reason: "folders" });
		await until(() => b.checks > checks, 1000);
	});

	it("says once when a project's mounts hold more folders than are watched", async () => {
		const { reconciler, watching, live, lines } = setup();
		await watching.start();
		const a = live("/dev/a");
		if (a === undefined) throw new Error("not watched");
		a.count = { total: 300, watched: 256 };
		reconciler.results.push({ kind: "reconciled", published: 0, mounts: [MOUNT] });
		a.send({ kind: "documents", paths: "all", reason: "unnamed" });
		await until(() => a.mounts.length === 2);
		reconciler.results.push({ kind: "reconciled", published: 0, mounts: [MOUNT] });
		a.send({ kind: "documents", paths: "all", reason: "unnamed" });
		await until(() => a.mounts.length === 3);
		expect(lines).toStrictEqual([
			"watch: /dev/a: 300 mount folders, watching 256; the rest are checked every 60000 ms",
		]);
	});

	it("checks every fast interval for a while after any watcher starts or stops, then slows down", async () => {
		const { reconciler, watching, live, lines } = setup({
			checkMs: 400,
			fastCheckMs: 40,
			armFastForMs: 300,
		});
		await watching.start();
		const a = live("/dev/a");
		if (a === undefined) throw new Error("not watched");
		// Started with its watcher: fast for 300 ms.
		await sleep(250);
		expect(a.checks).toBeGreaterThanOrEqual(3);
		await sleep(200);
		const slow = a.checks;
		await sleep(300);
		expect(a.checks - slow).toBeLessThanOrEqual(1);

		// A mount folder's watcher started: fast again, at once, not after the slow wait.
		reconciler.results.push({ kind: "reconciled", published: 0, mounts: [MOUNT] });
		a.send({ kind: "documents", paths: "all", reason: "unnamed" });
		await until(() => a.mounts.length === 2);
		const before = a.checks;
		await sleep(200);
		expect(a.checks - before).toBeGreaterThanOrEqual(2);
		// Not a dropped event: nothing logged.
		expect(lines).toStrictEqual([]);
	});
});
