/**
 * Watching the registered projects' files while the service runs (SHIP-11.3, ADR 0006). This holds only the
 * mechanics: one folder watcher per project, hints merged over a short wait, one reconcile at a time, retries, and
 * a sweep. What counts as a change is the reconciler's rule (core); the folder watcher is the store's. Both are typed
 * here by shape, so the service doesn't import core.
 */

/** A registered project, as the registry has it. */
export interface WatchedProject {
	readonly uid: string;
	readonly path: string;
	readonly added_at: string;
}

/** Which issue files to look at: every file, or these names (none: only the descriptor). */
export type WatchScope = "all" | readonly string[];

export type WatchResult =
	| { readonly kind: "reconciled"; readonly published: number }
	| { readonly kind: "locked" }
	| { readonly kind: "failed"; readonly message: string };

/** Core's reconciler, by shape. */
export interface WatchReconciler {
	projects(): Promise<readonly WatchedProject[]>;
	reconcile(entry: WatchedProject, scope: WatchScope): Promise<WatchResult>;
	forget(projectUid: string): void;
	onProjectsChanged(listener: () => void): void;
}

/** A folder watcher's hint, by shape (the store's `FolderHint`). */
export type WatchHint =
	| { readonly kind: "names"; readonly names: readonly string[] }
	| { readonly kind: "all"; readonly reason: string }
	| { readonly kind: "failed"; readonly message: string };

export interface FolderWatcher {
	current(): boolean;
	close(): void;
}

/** Starts watching one project's folders (the store's `watchProjectFolders`). */
export type WatchFolders = (root: string, onHint: (hint: WatchHint) => void) => FolderWatcher;

export interface ProjectWatchingOptions {
	readonly reconciler: WatchReconciler;
	readonly watchFolders: WatchFolders;
	/** How long hints are merged after the last one. Default 50 ms. */
	readonly debounceMs?: number;
	/** The longest a hint waits, however many follow it. Default 250 ms. */
	readonly maxWaitMs?: number;
	/** How long after a watcher fails it is started again. Default 500 ms. */
	readonly rearmMs?: number;
	/**
	 * How long after a watcher starts every file is looked at once more, since a new watcher can miss what happens in
	 * its first moments (FSEvents on macOS starts its stream a moment later). Default 300 ms.
	 */
	readonly armGraceMs?: number;
	/** How often every project is checked in full. Default 60 s. */
	readonly sweepMs?: number;
	/** One line for the service's log: a watcher that failed or was started again, never a file's content. */
	readonly log?: (line: string) => void;
}

export interface ProjectWatching {
	/** Watches every registered project and records its baseline; resolves once that is done. */
	start(): Promise<void>;
	/** Resolves once the watched set has caught up with the last project added or relocated. */
	settled(): Promise<void>;
	/** Stops every watcher and timer; resolves once a reconcile in progress has finished. */
	close(): Promise<void>;
}

export const DEFAULT_SWEEP_MS = 60_000;

interface Watched {
	entry: WatchedProject;
	folders: FolderWatcher | null;
	/** The names to look at next, or every file; null when nothing is waiting. */
	pending: Set<string> | "all" | null;
	/** When the first of the waiting hints came. */
	since: number;
	timer: ReturnType<typeof setTimeout> | undefined;
	rearm: ReturnType<typeof setTimeout> | undefined;
	grace: ReturnType<typeof setTimeout> | undefined;
	running: Promise<void> | null;
}

export function createProjectWatching(options: ProjectWatchingOptions): ProjectWatching {
	const { reconciler, watchFolders } = options;
	const debounceMs = options.debounceMs ?? 50;
	const maxWaitMs = options.maxWaitMs ?? 250;
	const rearmMs = options.rearmMs ?? 500;
	const armGraceMs = options.armGraceMs ?? 300;
	const sweepMs = options.sweepMs ?? DEFAULT_SWEEP_MS;
	const log = options.log ?? (() => undefined);
	const watched = new Map<string, Watched>();
	let closed = false;
	let chain: Promise<void> = Promise.resolve();
	let sweep: ReturnType<typeof setInterval> | undefined;

	const add = (w: Watched, scope: WatchScope): void => {
		if (w.pending === null) w.since = Date.now();
		if (scope === "all" || w.pending === "all") w.pending = "all";
		else w.pending = new Set([...(w.pending ?? []), ...scope]);
	};

	const schedule = (w: Watched): void => {
		if (closed || w.running !== null || w.pending === null) return;
		if (w.timer !== undefined) clearTimeout(w.timer);
		const wait = Math.max(0, Math.min(debounceMs, w.since + maxWaitMs - Date.now()));
		w.timer = setTimeout(() => void run(w), wait);
		w.timer.unref?.();
	};

	const run = (w: Watched): Promise<void> => {
		if (w.timer !== undefined) clearTimeout(w.timer);
		w.timer = undefined;
		if (closed || w.running !== null || w.pending === null) return w.running ?? Promise.resolve();
		const scope: WatchScope = w.pending === "all" ? "all" : [...w.pending];
		w.pending = null;
		const running = (async () => {
			try {
				const result = await reconciler.reconcile(w.entry, scope);
				if (result.kind === "locked") add(w, scope);
				if (result.kind === "failed") log(`watch: ${w.entry.path}: ${result.message}`);
			} catch (error) {
				log(`watch: ${w.entry.path}: ${error instanceof Error ? error.message : String(error)}`);
			}
		})();
		w.running = running.finally(() => {
			w.running = null;
			schedule(w);
		});
		return w.running;
	};

	/** Runs whatever is waiting now, after a reconcile in progress. */
	const flush = async (w: Watched): Promise<void> => {
		while (w.running !== null) await w.running;
		await run(w);
	};

	const hint = (w: Watched, scope: WatchScope): void => {
		add(w, scope);
		schedule(w);
	};

	const arm = (w: Watched): void => {
		w.folders?.close();
		if (w.grace !== undefined) clearTimeout(w.grace);
		w.grace = setTimeout(() => {
			w.grace = undefined;
			if (!closed && watched.get(w.entry.uid) === w) hint(w, "all");
		}, armGraceMs);
		w.grace.unref?.();
		// A late hint from a watcher that was replaced (or a project that moved) is ignored.
		let handle: FolderWatcher | null = null;
		handle = watchFolders(w.entry.path, (h) => {
			if (closed || watched.get(w.entry.uid) !== w || w.folders !== handle) return;
			if (h.kind !== "failed") {
				hint(w, h.kind === "all" ? "all" : h.names);
				return;
			}
			w.folders?.close();
			w.folders = null;
			log(`watch: ${w.entry.path}: ${h.message}; watching again in ${rearmMs} ms`);
			if (w.rearm !== undefined) clearTimeout(w.rearm);
			w.rearm = setTimeout(() => {
				w.rearm = undefined;
				if (closed || watched.get(w.entry.uid) !== w) return;
				arm(w);
				hint(w, "all");
			}, rearmMs);
			w.rearm.unref?.();
		});
		w.folders = handle;
	};

	const drop = (w: Watched): void => {
		if (w.timer !== undefined) clearTimeout(w.timer);
		if (w.rearm !== undefined) clearTimeout(w.rearm);
		if (w.grace !== undefined) clearTimeout(w.grace);
		w.folders?.close();
		w.folders = null;
		w.pending = null;
	};

	/** Makes the watched set the registry's; new and moved projects are reconciled before it resolves. */
	const sync = async (): Promise<void> => {
		const entries = await reconciler.projects();
		const uids = new Set(entries.map((entry) => entry.uid));
		for (const [uid, w] of watched) {
			if (uids.has(uid)) continue;
			drop(w);
			watched.delete(uid);
			reconciler.forget(uid);
		}
		const now: Promise<void>[] = [];
		for (const entry of entries) {
			const w = watched.get(entry.uid);
			if (w === undefined) {
				const fresh: Watched = {
					entry,
					folders: null,
					pending: null,
					since: 0,
					timer: undefined,
					rearm: undefined,
					grace: undefined,
					running: null,
				};
				watched.set(entry.uid, fresh);
				arm(fresh);
				add(fresh, "all");
				now.push(flush(fresh));
			} else if (w.entry.path !== entry.path) {
				// Relocated: the old folder is no longer watched, and the new one is compared with what was seen.
				drop(w);
				w.entry = entry;
				arm(w);
				add(w, "all");
				now.push(flush(w));
			}
		}
		await Promise.all(now);
	};

	const queue = (work: () => Promise<void>): Promise<void> => {
		chain = chain
			.then(() => (closed ? undefined : work()))
			.catch((error: unknown) => {
				log(`watch: ${error instanceof Error ? error.message : String(error)}`);
			});
		return chain;
	};

	const sweepOnce = (): Promise<void> =>
		queue(async () => {
			await sync();
			for (const w of watched.values()) {
				// A watcher can go quiet without an error (macOS after its folder moved): start it again.
				if (w.rearm === undefined && (w.folders === null || !w.folders.current())) arm(w);
				hint(w, "all");
			}
		});

	return {
		async start() {
			reconciler.onProjectsChanged(() => {
				void queue(sync);
			});
			await queue(sync);
			if (closed) return;
			sweep = setInterval(() => void sweepOnce(), sweepMs);
			sweep.unref?.();
		},
		settled: () => chain,
		async close() {
			closed = true;
			if (sweep !== undefined) clearInterval(sweep);
			const running: Promise<void>[] = [];
			for (const w of watched.values()) {
				drop(w);
				if (w.running !== null) running.push(w.running);
			}
			await Promise.all(running);
			await chain;
		},
	};
}
