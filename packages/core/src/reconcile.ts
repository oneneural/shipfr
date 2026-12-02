import type { Change, ChangedIssue, ChangeKind } from "@shipfr/contracts";
import { publish } from "./events.ts";
import { viewIssue } from "./issue-view.ts";
import type {
	ContentReader,
	EventSink,
	ProjectLocks,
	RegistryEntry,
	RegistryReader,
} from "./ports.ts";
import { PortFailure } from "./ports.ts";
import { viewProject } from "./project-view.ts";

/** The changes to an issue's claim, which live in the runtime store and touch no project file. */
const CLAIM_KINDS: ReadonlySet<ChangeKind> = new Set<ChangeKind>([
	"issue.claimed",
	"issue.claim_renewed",
	"issue.claim_released",
	"issue.claim_revoked",
]);

/** What the reconciler needs: reading the files and the registry, the project locks, and where changes go. */
export interface ReconcilerPorts {
	readonly content: ContentReader;
	readonly registry: RegistryReader;
	readonly locks: ProjectLocks;
	/** Where every change goes: the service's own (through `sink`) and those found on disk. */
	readonly events: EventSink;
}

export interface ReconcilerOptions {
	/** Tests only: runs inside the project lock, before the changed files are read again. */
	readonly hold?: () => Promise<void>;
}

/** Which issue files a reconcile looks at: every file, or these names (and any name that is new or gone). */
export type ReconcileScope = "all" | readonly string[];

export type ReconcileResult =
	| { readonly kind: "reconciled"; readonly published: number }
	/** The project lock was held too long by a writer; nothing was published, so try again. */
	| { readonly kind: "locked" }
	| { readonly kind: "failed"; readonly message: string };

/**
 * Finds the changes made to a project's files outside ShipFR (SHIP-66, ADR 0006). It remembers what it last saw of
 * each project: the descriptor's revision and each issue file's revision, uid and id. A reconcile compares the files
 * with that and publishes one change marked `external` for each difference. The service's own writes reach the
 * clients through `sink`, which records them as seen first, so they are never reported a second time.
 */
export interface Reconciler {
	/** The sink to give core's write commands: it records each change as seen, then passes it on. */
	readonly sink: EventSink;
	/** The registered projects, which are the ones to watch. */
	projects(): Promise<readonly RegistryEntry[]>;
	/**
	 * Compares the project's files at `entry.path` with what was last seen and publishes the differences. The first
	 * reconcile of a project only records what is there (the baseline) and publishes nothing.
	 */
	reconcile(entry: RegistryEntry, scope: ReconcileScope): Promise<ReconcileResult>;
	/** Drops what was seen of a project that is no longer registered. */
	forget(projectUid: string): void;
	/** Called after the service adds or relocates a project, so the watched set can follow. */
	onProjectsChanged(listener: () => void): void;
}

interface SeenFile {
	readonly revision: string | null;
	readonly uid: string | null;
	readonly id: string | null;
}

interface Seen {
	/** False while the descriptor is gone (the folder moved or was deleted): issue changes wait until it is back. */
	present: boolean;
	descriptor: string | null;
	key: string | null;
	/** Null when the project has never been seen with its descriptor, so there is nothing to compare with yet. */
	files: Map<string, SeenFile> | null;
	/** While the baseline is read: the names the service wrote meanwhile, which the baseline must not overwrite. */
	touched: Set<string> | null;
}

/** A file read during a reconcile: what it is now, or gone. */
type Read = SeenFile | "gone";

export function createReconciler(
	ports: ReconcilerPorts,
	options: ReconcilerOptions = {},
): Reconciler {
	const { content, registry, locks, events } = ports;
	const seen = new Map<string, Seen>();
	const listeners: (() => void)[] = [];

	const readFile = async (root: string, name: string): Promise<Read> => {
		const read = await content.readIssueFile(root, name);
		if (read.kind === "missing") return "gone";
		const { detail } = viewIssue(name, read);
		return { revision: detail.revision, uid: detail.uid, id: detail.id };
	};

	const readAll = async (root: string, names: Iterable<string>): Promise<Map<string, Read>> => {
		const list = [...names];
		const reads = await Promise.all(list.map((name) => readFile(root, name)));
		return new Map(list.map((name, i) => [name, reads[i] ?? "gone"]));
	};

	const baseline = async (entry: RegistryEntry): Promise<ReconcileResult> => {
		const state: Seen = {
			present: false,
			descriptor: null,
			key: null,
			files: new Map(),
			touched: new Set(),
		};
		seen.set(entry.uid, state);
		try {
			const project = await viewProject(content, entry);
			if (project.state === "missing") {
				state.files = null;
				return { kind: "reconciled", published: 0 };
			}
			state.present = true;
			state.descriptor = project.descriptor.revision;
			state.key = project.key;
			const listing = await content.listIssueFiles(entry.path);
			if (listing.kind === "read") {
				for (const [name, read] of await readAll(entry.path, listing.names)) {
					// A name the service wrote while the baseline was read is already what it wrote.
					if (read !== "gone" && !state.touched?.has(name)) state.files?.set(name, read);
				}
			}
			return { kind: "reconciled", published: 0 };
		} finally {
			state.touched = null;
		}
	};

	const send = (changes: readonly Change[]): number => {
		for (const change of changes) publish(events, change);
		return changes.length;
	};

	const projectChange = (entry: RegistryEntry, state: Seen, revision: string | null): Change => ({
		kind: "project.edited",
		origin: "external",
		project: { uid: entry.uid, key: state.key, path: entry.path },
		issue: null,
		revision,
		fields: null,
	});

	/** Marks the project gone and says so once; its issues stay as last seen until it is back. */
	const gone = (entry: RegistryEntry, state: Seen): number => {
		if (!state.present) return 0;
		state.present = false;
		state.descriptor = null;
		return send([projectChange(entry, state, null)]);
	};

	/**
	 * Under the project lock, so no write of the service's lands between reading a file and recording it: reads the
	 * candidates again, compares them with what was seen (which the sink keeps up to date), and publishes.
	 */
	const commit = async (entry: RegistryEntry, state: Seen, candidates: ReadonlySet<string>) =>
		locks.withProjectLock(entry.uid, async (): Promise<number> => {
			await options.hold?.();
			const project = await viewProject(content, entry);
			if (project.state === "missing") return gone(entry, state);
			const changes: Change[] = [];
			const back = !state.present;
			state.key = project.key;
			if (back || project.descriptor.revision !== state.descriptor) {
				state.present = true;
				state.descriptor = project.descriptor.revision;
				state.key = project.key;
				changes.push(projectChange(entry, state, state.descriptor));
			}
			const listing = await content.listIssueFiles(entry.path);
			if (listing.kind !== "read") return send(changes);
			const listed = new Set(listing.names);

			if (state.files === null) {
				// Never seen before it went missing: what is there now is the baseline.
				const files = new Map<string, SeenFile>();
				for (const [name, read] of await readAll(entry.path, listed)) {
					if (read !== "gone") files.set(name, read);
				}
				state.files = files;
				return send(changes);
			}
			const files = state.files;
			const reads = await readAll(
				entry.path,
				[...candidates].filter((name) => listed.has(name)),
			);
			const created = new Map<string, SeenFile>();
			const edited = new Map<string, SeenFile>();
			const deleted = new Map<string, SeenFile>();
			for (const name of candidates) {
				const before = files.get(name);
				const now = reads.get(name) ?? "gone";
				if (now === "gone") {
					if (before !== undefined) deleted.set(name, before);
				} else if (before === undefined) {
					created.set(name, now);
				} else if (before.revision !== now.revision) {
					edited.set(name, now);
				}
			}

			const issueChanges: [string, Change][] = [];
			const where = { uid: entry.uid, key: state.key, path: entry.path };
			const issueChange = (
				kind: Change["kind"],
				file: string,
				at: SeenFile,
				revision: string | null,
				previous: string | null = null,
			): [string, Change] => [
				file,
				{
					kind,
					origin: "external",
					project: where,
					issue: { uid: at.uid, id: at.id, file, previous_file: previous } satisfies ChangedIssue,
					revision,
					fields: null,
				},
			];
			for (const [from, to] of renames(deleted, created)) {
				const now = created.get(to);
				if (now === undefined) continue;
				issueChanges.push(issueChange("issue.renamed", to, now, now.revision, from));
				deleted.delete(from);
				created.delete(to);
				files.delete(from);
				files.set(to, now);
			}
			for (const [name, now] of created) {
				issueChanges.push(issueChange("issue.created", name, now, now.revision));
				files.set(name, now);
			}
			for (const [name, now] of edited) {
				issueChanges.push(issueChange("issue.edited", name, now, now.revision));
				files.set(name, now);
			}
			for (const [name, before] of deleted) {
				issueChanges.push(issueChange("issue.deleted", name, before, null));
				files.delete(name);
			}
			issueChanges.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
			return send([...changes, ...issueChanges.map(([, change]) => change)]);
		});

	const reconcile = async (
		entry: RegistryEntry,
		scope: ReconcileScope,
	): Promise<ReconcileResult> => {
		try {
			const state = seen.get(entry.uid);
			if (state === undefined) return await baseline(entry);

			// First without the lock: find what may have changed, so a reconcile that finds nothing never takes it.
			const project = await viewProject(content, entry);
			if (project.state === "missing") {
				if (!state.present) return { kind: "reconciled", published: 0 };
				return { kind: "reconciled", published: await commit(entry, state, new Set()) };
			}
			const descriptorChanged = !state.present || project.descriptor.revision !== state.descriptor;
			const listing = await content.listIssueFiles(entry.path);
			if (listing.kind !== "read") {
				if (!descriptorChanged) return { kind: "failed", message: listing.message };
				return { kind: "reconciled", published: await commit(entry, state, new Set()) };
			}
			const candidates = new Set<string>();
			if (state.files !== null) {
				const files = state.files;
				const listed = new Set(listing.names);
				// A project that is back is compared in full: nothing was watched while it was gone.
				const wanted = scope === "all" || !state.present ? listed : new Set(scope);
				const toRead = listing.names.filter((name) => wanted.has(name) || !files.has(name));
				for (const [name, read] of await readAll(entry.path, toRead)) {
					const before = files.get(name);
					if (read === "gone" ? before !== undefined : before?.revision !== read.revision) {
						candidates.add(name);
					}
				}
				for (const name of files.keys()) if (!listed.has(name)) candidates.add(name);
			}
			if (candidates.size === 0 && !descriptorChanged) return { kind: "reconciled", published: 0 };
			return { kind: "reconciled", published: await commit(entry, state, candidates) };
		} catch (error) {
			if (error instanceof PortFailure && error.error.code === "store.locked") {
				return { kind: "locked" };
			}
			return { kind: "failed", message: error instanceof Error ? error.message : String(error) };
		}
	};

	return {
		sink: {
			publish(change) {
				const state = seen.get(change.project.uid);
				// A claim change writes no file (its revision is null), so it says nothing about what the file holds.
				const wroteFile = change.issue !== null && !CLAIM_KINDS.has(change.kind);
				// The service's own descriptor write (a mount or unmount): seen, so the watcher doesn't report it again.
				if (
					state !== undefined &&
					change.kind === "project.edited" &&
					change.issue === null &&
					change.revision !== null &&
					state.present
				) {
					state.descriptor = change.revision;
				}
				if (state !== undefined && state.files !== null && change.issue !== null && wroteFile) {
					state.files.set(change.issue.file, {
						revision: change.revision,
						uid: change.issue.uid,
						id: change.issue.id,
					});
					state.touched?.add(change.issue.file);
				}
				publish(events, change);
				if (change.kind === "project.added" || change.kind === "project.relocated") {
					for (const listener of listeners) {
						try {
							listener();
						} catch {
							// The write stands; the next sweep catches the watched set up.
						}
					}
				}
			},
		},
		projects: async () => (await registry.read()).entries,
		reconcile,
		forget: (projectUid) => {
			seen.delete(projectUid);
		},
		onProjectsChanged: (listener) => {
			listeners.push(listener);
		},
	};
}

/**
 * The renames among a reconcile's deletes and creates: a gone name and a new name whose file has the same uid, when
 * that uid is on exactly one of each. Anything else stays a delete and a create.
 */
function renames(
	deleted: ReadonlyMap<string, SeenFile>,
	created: ReadonlyMap<string, SeenFile>,
): [string, string][] {
	const byUid = (files: ReadonlyMap<string, SeenFile>): Map<string, string[]> => {
		const found = new Map<string, string[]>();
		for (const [name, file] of files) {
			if (file.uid === null) continue;
			found.set(file.uid, [...(found.get(file.uid) ?? []), name]);
		}
		return found;
	};
	const gone = byUid(deleted);
	const added = byUid(created);
	const pairs: [string, string][] = [];
	for (const [uid, from] of gone) {
		const to = added.get(uid);
		if (from.length === 1 && to?.length === 1 && from[0] !== undefined && to[0] !== undefined) {
			pairs.push([from[0], to[0]]);
		}
	}
	return pairs;
}
