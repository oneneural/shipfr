import { afterEach, describe, expect, it } from "vitest";
import {
	createProjectWatching,
	type ProjectWatching,
	type WatchedProject,
	type WatchHint,
	type WatchReconciler,
	type WatchResult,
	type WatchScope,
} from "../src/index.ts";

// SHIP-11.3: the mechanics of watching, with a fake folder watcher and a fake reconciler: hints merged over a short
// wait, one reconcile at a time, retries after a held lock, a failed watcher started again, the watched set kept
// equal to the registry, and the sweep.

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

	async reconcile(entry: WatchedProject, scope: WatchScope): Promise<WatchResult> {
		this.running += 1;
		this.most = Math.max(this.most, this.running);
		this.calls.push({ path: entry.path, scope: scope === "all" ? "all" : [...scope].sort() });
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
}

interface FakeFolders {
	readonly path: string;
	readonly send: (hint: WatchHint) => void;
	isCurrent: boolean;
	closed: boolean;
}

function setup(options: { sweepMs?: number; armGraceMs?: number } = {}) {
	const reconciler = new FakeReconciler();
	const folders: FakeFolders[] = [];
	const lines: string[] = [];
	const watching = createProjectWatching({
		reconciler,
		watchFolders: (path, send) => {
			const f: FakeFolders = { path, send, isCurrent: true, closed: false };
			folders.push(f);
			return {
				current: () => f.isCurrent,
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
		log: (line) => lines.push(line),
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
