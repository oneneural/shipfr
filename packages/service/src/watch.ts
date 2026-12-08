/**
 * Watching the registered projects' files while the service runs (SHIP-11.3, ADR 0006). This holds only the
 * mechanics: one folder watcher per project, hints merged over a short wait, one reconcile at a time, retries, a
 * check of every watched file's stats for the events the system dropped (SHIP-13.11), a sweep, and the same for the
 * folders of each project's mounted documents, which follow its mounts (SHIP-13.12). What counts as a change is the reconciler's rule (core); the folder watcher is the store's. Both are typed
 * here by shape, so the service doesn't import core.
 */

import type { LogSink } from "@shipfr/contracts";

/** A registered project, as the registry has it. */
export interface WatchedProject {
	readonly uid: string;
	readonly path: string;
	readonly added_at: string;
}

/**
 * Which files to look at: every file, or these names (none: only the descriptor). A name is an issue file's, or
 * `comments/<name>` for a comment file, or `comments/` for every comment file (core's `COMMENTS_SCOPE`).
 */
export type WatchScope = "all" | readonly string[];

/** A project's mount as the reconciler gives it and the folder watcher takes it: its path and its walk's filter. */
export interface WatchMount {
	readonly path: string;
	readonly filter: {
		excluded(path: string): boolean;
		wanted(name: string): boolean;
	};
}

export type WatchResult =
	| {
			readonly kind: "reconciled";
			readonly published: number;
			/** The project's mounts, when they are new or changed: its folder watcher follows them. */
			readonly mounts?: readonly WatchMount[];
	  }
	| { readonly kind: "locked" }
	/** `error`: what failed, for the log's funnel to say (a parser's message is left out). */
	| { readonly kind: "failed"; readonly message: string; readonly error?: unknown };

/** Core's reconciler, by shape. */
export interface WatchReconciler {
	projects(): Promise<readonly WatchedProject[]>;
	/** `documents`: compare the mounted documents too (by default only for `all`). */
	reconcile(
		entry: WatchedProject,
		scope: WatchScope,
		options?: { readonly documents?: boolean },
	): Promise<WatchResult>;
	forget(projectUid: string): void;
	onProjectsChanged(listener: () => void): void;
	/** The project's mounts as last seen (none before its first reconcile). */
	watchMounts(projectUid: string): readonly WatchMount[];
	/** Called after the service mounted or unmounted documents in a project. */
	onMountsChanged(listener: (projectUid: string) => void): void;
}

/** A folder watcher's hint, by shape (the store's `FolderHint`). */
export type WatchHint =
	| { readonly kind: "names"; readonly names: readonly string[]; readonly changedAt?: number }
	| { readonly kind: "all"; readonly reason: string; readonly changedAt?: number }
	| { readonly kind: "failed"; readonly message: string }
	| DocumentsWatchHint;

/** What a project's mount folders report (the store's `DocumentsHint`): document paths, or every document. */
export type DocumentsWatchHint =
	| {
			readonly kind: "documents";
			readonly paths: readonly string[];
			/** Paths in folders beyond the cap, which no file event could name. */
			readonly unwatched: readonly string[];
			/** From a check: the newest change time of what differs, ms since the epoch, when the stats tell it. */
			readonly changedAt?: number;
	  }
	| { readonly kind: "documents"; readonly paths: "all"; readonly reason: string };

export interface FolderWatcher {
	current(): boolean;
	/** Compares the files' stats with the last check: what differs, as a hint, or null (the store's `check`). */
	check(): WatchHint | null;
	/** The same for the mounted documents (the store's `checkDocuments`). */
	checkDocuments(): DocumentsWatchHint | null;
	/** Watches these mounts from now on. */
	mounts(next: readonly WatchMount[]): void;
	/** How many mount folders there are, and how many are watched (at most the store's cap). */
	folders(): { readonly total: number; readonly watched: number };
	close(): void;
}

/** Starts watching one project's folders and mounts (the store's `watchProjectFolders`). */
export type WatchFolders = (
	root: string,
	onHint: (hint: WatchHint) => void,
	mounts: readonly WatchMount[],
) => FolderWatcher;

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
	/** How often every watched file's stats are compared while file events keep up. Default 5 s. */
	readonly checkMs?: number;
	/** How often they are compared after a check found a change no event announced. Default 1 s. */
	readonly fastCheckMs?: number;
	/** How long the faster checks go on after the last such change. Default 60 s. */
	readonly fastForMs?: number;
	/**
	 * How long the checks run every `fastCheckMs` after any watcher starts or stops, since a new watcher can miss its
	 * first moments for longer than `armGraceMs` while the system is busy (SHIP-13.12). Default 10 s.
	 */
	readonly armFastForMs?: number;
	/**
	 * How long a file event may take to arrive. A check that finds a change younger than this, which no event announced
	 * yet, still looks at it at once, but counts it as missed only if no event announced it by the next check: a burst
	 * of writes (a Backlog.md import) is not taken for dropped events (SHIP-282.10). Default 1 s.
	 */
	readonly eventLatencyMs?: number;
	/** One line for the service's log, through the funnel: a watcher that failed or was started again, never a file's content. */
	readonly log?: LogSink;
	/**
	 * Tests only: called with the project's folder once the full look `armGraceMs` after one of its watchers started
	 * has run, so a test can wait for it instead of guessing how long it takes on a busy machine.
	 */
	readonly onArmLook?: (path: string) => void;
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
export const DEFAULT_CHECK_MS = 5_000;
export const DEFAULT_FAST_CHECK_MS = 1_000;
export const DEFAULT_FAST_FOR_MS = 60_000;
const DEFAULT_ARM_FAST_FOR_MS = 10_000;
const DEFAULT_EVENT_LATENCY_MS = 1_000;

/** What a project's watcher reported since its last check: a check finding anything else found a missed event. */
interface Heard {
	all: boolean;
	descriptor: boolean;
	readonly names: Set<string>;
	/** A hint said to look at every document. */
	documentsAll: boolean;
	readonly documents: Set<string>;
}

const nothingHeard = (): Heard => ({
	all: false,
	descriptor: false,
	names: new Set(),
	documentsAll: false,
	documents: new Set(),
});

/** Whether a check's hint names a change the watcher didn't report (its event was dropped, or is late). */
function missed(found: WatchHint, heard: Heard): boolean {
	if (heard.all || found.kind === "failed" || found.kind === "documents") return false;
	if (found.kind === "all") return true;
	if (found.names.length === 0) return !heard.descriptor;
	return found.names.some((name) => !heard.names.has(name));
}

/** The part of a check's names no event announced (`missed` gave true for it). */
function unheard(found: WatchHint, heard: Heard): WatchHint {
	return found.kind === "names" && found.names.length > 0
		? { ...found, names: found.names.filter((name) => !heard.names.has(name)) }
		: found;
}

/** The part of a document check's paths no event announced (`missedDocuments` gave true for it). */
function unheardDocuments(found: DocumentsWatchHint, heard: Heard): DocumentsWatchHint {
	return found.paths === "all"
		? found
		: { ...found, paths: found.paths.filter((path) => !heard.documents.has(path)) };
}

/**
 * Whether a document check names a change no watcher hint did. A path in a folder beyond the cap had no watcher, and a
 * changed set of folders was followed already, so neither says events go missing.
 */
function missedDocuments(found: DocumentsWatchHint, heard: Heard): boolean {
	if (heard.all || heard.documentsAll || found.paths === "all") return false;
	const unwatched = "unwatched" in found ? new Set(found.unwatched) : new Set<string>();
	return found.paths.some((path) => !heard.documents.has(path) && !unwatched.has(path));
}

interface Watched {
	entry: WatchedProject;
	folders: FolderWatcher | null;
	/** The names to look at next, or every file; null when nothing is waiting. */
	pending: Set<string> | "all" | null;
	/** Whether the mounted documents are to be compared too. */
	pendingDocuments: boolean;
	/** Whether the log already said this project's mounts hold more folders than are watched. */
	capLogged: boolean;
	/** When the first of the waiting hints came. */
	since: number;
	timer: ReturnType<typeof setTimeout> | undefined;
	rearm: ReturnType<typeof setTimeout> | undefined;
	grace: ReturnType<typeof setTimeout> | undefined;
	running: Promise<void> | null;
	heard: Heard;
	/** What the last check found too young to judge: missed if no event announced it by the next check. */
	young: { found: WatchHint | null; documents: DocumentsWatchHint | null };
	/** Whether the waiting hints include the full look after a watcher started (for `onArmLook`). */
	armLook: boolean;
}

export function createProjectWatching(options: ProjectWatchingOptions): ProjectWatching {
	const { reconciler, watchFolders } = options;
	const debounceMs = options.debounceMs ?? 50;
	const maxWaitMs = options.maxWaitMs ?? 250;
	const rearmMs = options.rearmMs ?? 500;
	const armGraceMs = options.armGraceMs ?? 300;
	const sweepMs = options.sweepMs ?? DEFAULT_SWEEP_MS;
	const checkMs = options.checkMs ?? DEFAULT_CHECK_MS;
	const fastCheckMs = options.fastCheckMs ?? DEFAULT_FAST_CHECK_MS;
	const fastForMs = options.fastForMs ?? DEFAULT_FAST_FOR_MS;
	const armFastForMs = options.armFastForMs ?? DEFAULT_ARM_FAST_FOR_MS;
	const eventLatencyMs = options.eventLatencyMs ?? DEFAULT_EVENT_LATENCY_MS;
	const log = options.log ?? (() => undefined);
	const onArmLook = options.onArmLook ?? (() => undefined);
	const watched = new Map<string, Watched>();
	let closed = false;
	let chain: Promise<void> = Promise.resolve();
	let sweep: ReturnType<typeof setInterval> | undefined;
	let checks: ReturnType<typeof setTimeout> | undefined;
	let afterChange: ReturnType<typeof setTimeout> | undefined;
	/** Until when the checks run every `fastCheckMs`: a minute after the last change no event announced. */
	let fastUntil = 0;
	/** Until when they run every `fastCheckMs` because a watcher started or stopped. */
	let armedUntil = 0;
	/** Whether a round of checks is running (it schedules the next itself). */
	let checking = false;

	const add = (w: Watched, scope: WatchScope, documents = scope === "all"): void => {
		if (w.pending === null) w.since = Date.now();
		if (scope === "all" || w.pending === "all") w.pending = "all";
		else w.pending = new Set([...(w.pending ?? []), ...scope]);
		if (documents) w.pendingDocuments = true;
	};

	/** Says once per project when its mounts hold more folders than the store watches. */
	const noteCap = (w: Watched): void => {
		const count = w.folders?.folders();
		if (count === undefined || w.capLogged || count.total <= count.watched) return;
		w.capLogged = true;
		log(
			"watch",
			`${w.entry.path}: ${count.total} mount folders, watching ${count.watched}; the rest are checked every ${checkMs} ms`,
		);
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
		const documents = w.pendingDocuments;
		const armLook = w.armLook;
		w.pending = null;
		w.pendingDocuments = false;
		w.armLook = false;
		const running = (async () => {
			try {
				const result = await reconciler.reconcile(w.entry, scope, { documents });
				if (result.kind === "locked") {
					add(w, scope, documents);
					w.armLook ||= armLook;
					return;
				}
				if (result.kind === "failed") {
					if (result.error === undefined) log("watch", `${w.entry.path}: ${result.message}`);
					else log("watch", w.entry.path, result.error);
				}
				if (
					result.kind === "reconciled" &&
					result.mounts !== undefined &&
					!closed &&
					watched.get(w.entry.uid) === w &&
					w.folders !== null
				) {
					// The mounts are new or changed: the folder watcher follows, and every project is checked after.
					w.folders.mounts(result.mounts);
					watchersChanged();
					noteCap(w);
				}
			} catch (error) {
				log("watch", w.entry.path, error);
			}
			if (armLook) onArmLook(w.entry.path);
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

	const hint = (w: Watched, scope: WatchScope, documents = scope === "all"): void => {
		add(w, scope, documents);
		schedule(w);
	};

	/**
	 * Compares every watched project's stats with its last check, one project per turn of the event loop, so a request
	 * waits at most for one project's check. A change found that no event announced turns on the faster checks, unless
	 * `counted` is false: a check just after a watcher started or stopped expects to find what that moment lost.
	 */
	const checkAll = async (counted: boolean): Promise<void> => {
		for (const w of [...watched.values()]) {
			if (closed) return;
			if (watched.get(w.entry.uid) !== w || w.folders === null) continue;
			const found = w.folders.check();
			const heard = w.heard;
			w.heard = nothingHeard();
			// What the last check found too young to judge: the events heard since are the ones that were on the way.
			const young = w.young;
			w.young = { found: null, documents: null };
			let lost =
				counted &&
				((young.found !== null && missed(young.found, heard)) ||
					(young.documents !== null && missedDocuments(young.documents, heard)));
			const recent = (h: { readonly changedAt?: number }): boolean =>
				h.changedAt !== undefined && Date.now() - h.changedAt < eventLatencyMs;
			if (found !== null && found.kind !== "failed" && found.kind !== "documents") {
				if (counted && missed(found, heard)) {
					// Only what no event announced is judged later: the rest was heard before this check.
					if (recent(found)) w.young.found = unheard(found, heard);
					else lost = true;
				}
				hint(w, found.kind === "all" ? "all" : found.names);
			}
			const documents = w.folders.checkDocuments();
			if (documents !== null) {
				if (documents.paths === "all") watchersChanged();
				if (counted && missedDocuments(documents, heard)) {
					if ("changedAt" in documents && recent(documents)) {
						w.young.documents = unheardDocuments(documents, heard);
					} else lost = true;
				}
				hint(w, [], true);
			}
			if (lost) {
				if (Date.now() >= fastUntil) {
					log("watch", `a change came with no file event; checking every ${fastCheckMs} ms`);
				}
				fastUntil = Date.now() + fastForMs;
			}
			await new Promise<void>((resolve) => setImmediate(resolve));
		}
	};

	const nextCheck = (): void => {
		if (closed) return;
		checks = setTimeout(
			() => {
				checks = undefined;
				checking = true;
				void checkAll(true).finally(() => {
					checking = false;
					nextCheck();
				});
			},
			Date.now() < Math.max(fastUntil, armedUntil) ? fastCheckMs : checkMs,
		);
		checks.unref?.();
	};

	/**
	 * A watcher started or stopped. On macOS the process's other watchers can lose their events for a moment then
	 * (libuv rebuilds the stream they share), so every project is checked once, `armGraceMs` after the last such change.
	 */
	const watchersChanged = (): void => {
		if (closed) return;
		const wasFast = Date.now() < Math.max(fastUntil, armedUntil);
		armedUntil = Math.max(armedUntil, Date.now() + armFastForMs);
		// A check waiting at the slow interval comes sooner (only once the regular checks have started).
		if (armFastForMs > 0 && !wasFast && !checking && checks !== undefined) {
			clearTimeout(checks);
			nextCheck();
		}
		if (afterChange !== undefined) clearTimeout(afterChange);
		afterChange = setTimeout(() => {
			afterChange = undefined;
			void checkAll(false);
		}, armGraceMs);
		afterChange.unref?.();
	};

	const arm = (w: Watched): void => {
		w.folders?.close();
		watchersChanged();
		if (w.grace !== undefined) clearTimeout(w.grace);
		w.grace = setTimeout(() => {
			w.grace = undefined;
			if (closed || watched.get(w.entry.uid) !== w) return;
			w.armLook = true;
			hint(w, "all");
		}, armGraceMs);
		w.grace.unref?.();
		// A late hint from a watcher that was replaced (or a project that moved) is ignored.
		let handle: FolderWatcher | null = null;
		handle = watchFolders(
			w.entry.path,
			(h) => {
				if (closed || watched.get(w.entry.uid) !== w || w.folders !== handle) return;
				if (h.kind === "documents") {
					if (h.paths === "all") {
						w.heard.documentsAll = true;
						// The store opened or closed mount folders' watchers.
						if (h.reason === "folders") watchersChanged();
					} else {
						for (const path of h.paths) w.heard.documents.add(path);
					}
					hint(w, [], true);
					return;
				}
				if (h.kind !== "failed") {
					if (h.kind === "all") w.heard.all = true;
					else if (h.names.length === 0) w.heard.descriptor = true;
					else for (const name of h.names) w.heard.names.add(name);
					// The store started `issues/`'s watcher again.
					if (h.kind === "all" && h.reason === "issues_folder") watchersChanged();
					hint(w, h.kind === "all" ? "all" : h.names);
					return;
				}
				w.folders?.close();
				w.folders = null;
				watchersChanged();
				log("watch", `${w.entry.path}: ${h.message}; watching again in ${rearmMs} ms`);
				if (w.rearm !== undefined) clearTimeout(w.rearm);
				w.rearm = setTimeout(() => {
					w.rearm = undefined;
					if (closed || watched.get(w.entry.uid) !== w) return;
					arm(w);
					hint(w, "all");
				}, rearmMs);
				w.rearm.unref?.();
			},
			reconciler.watchMounts(w.entry.uid),
		);
		w.folders = handle;
		noteCap(w);
	};

	const drop = (w: Watched): void => {
		if (w.timer !== undefined) clearTimeout(w.timer);
		if (w.rearm !== undefined) clearTimeout(w.rearm);
		if (w.grace !== undefined) clearTimeout(w.grace);
		if (w.folders !== null) watchersChanged();
		w.folders?.close();
		w.folders = null;
		w.pending = null;
		w.armLook = false;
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
					heard: nothingHeard(),
					young: { found: null, documents: null },
					pendingDocuments: false,
					capLogged: false,
					armLook: false,
				};
				watched.set(entry.uid, fresh);
				arm(fresh);
				// The issues and the documents, which a start or a project add waits for, so a document edited once it
				// answered is reported (SHIP-148.2). The documents' first look hashes each one without parsing it: on the 19.7
				// fixture about 6 ms per 100 documents.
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
				log("watch", "", error);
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
			// On the queue, so `settled()` (which a mount or unmount through the service waits for) covers comparing the
			// documents and following the new mounts: a document edited once the command answered is reported.
			reconciler.onMountsChanged((uid) => {
				void queue(async () => {
					const w = watched.get(uid);
					if (w === undefined || closed) return;
					add(w, [], true);
					await flush(w);
				});
			});
			await queue(sync);
			if (closed) return;
			sweep = setInterval(() => void sweepOnce(), sweepMs);
			sweep.unref?.();
			nextCheck();
		},
		settled: () => chain,
		async close() {
			closed = true;
			if (sweep !== undefined) clearInterval(sweep);
			if (checks !== undefined) clearTimeout(checks);
			if (afterChange !== undefined) clearTimeout(afterChange);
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
