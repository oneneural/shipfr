import type {
	Change,
	Diagnostic,
	EditableField,
	Outcome,
	ParsedSource,
	ShipfrError,
} from "@shipfr/contracts";

/**
 * The interfaces core needs from the outside world. Adapters implement them (the store for files, the app for the
 * clock and IDs); tests use in-memory versions. A port signals an expected failure by throwing `PortFailure`.
 */

/** What a project file holds: nothing, bytes that can't be read (with the reason), or the parse result. */
export type SourceRead =
	| { readonly kind: "missing" }
	| { readonly kind: "unreadable"; readonly message: string }
	| {
			readonly kind: "read";
			readonly source: ParsedSource;
			/** The file's modification time when it was read, ISO 8601 in UTC; null when the adapter can't tell. */
			readonly modifiedAt: string | null;
	  };

/** The entries of `.shipfr/issues/` that v1 reads, or why the folder can't be listed. A missing folder is empty. */
export type IssueFolderRead =
	| { readonly kind: "read"; readonly names: readonly string[] }
	| { readonly kind: "unreadable"; readonly message: string };

/** What a mount's path holds on disk now (ADR 0010): a folder or a file inside the project root, or neither. */
export type MountRead =
	| { readonly kind: "folder" }
	| { readonly kind: "file" }
	| { readonly kind: "missing" }
	| { readonly kind: "outside_root" };

/** What a walk of a mount is told, so the rules stay in core and the walk only follows them. */
export interface MountFilter {
	/** True when a path relative to the mount, a file's or a folder's, is excluded: the walk neither lists nor enters it. */
	excluded(path: string): boolean;
	/** True for a file name the walk lists (a Markdown name). */
	wanted(name: string): boolean;
}

/** A Markdown-named file found in a mount. */
export interface DocumentFile {
	/** Relative to the project root, `/`-separated, NFC: the listed spelling, built from the folder listings. */
	readonly path: string;
	/** Where the adapter reads it from; core passes it back as it is. */
	readonly location: string;
	readonly size: number;
	/** ISO 8601 in UTC. */
	readonly modifiedAt: string;
}

/** One file a walk found: a regular file inside the mount, or a symbolic link it didn't follow out of the mount. */
export type MountEntry =
	| { readonly kind: "file"; readonly file: DocumentFile }
	| { readonly kind: "outside_mount"; readonly path: string };

export type MountListing =
	| { readonly kind: "listed"; readonly entries: readonly MountEntry[] }
	| { readonly kind: "missing" }
	| { readonly kind: "outside_root" };

/**
 * Where a path inside a mount leads: a regular file (in its listed spelling), or why not. `near` is a listed path
 * that differs from the one asked only in case, on a volume that tells them apart.
 */
export type DocumentLocation =
	| { readonly kind: "found"; readonly file: DocumentFile }
	| {
			readonly kind: "refused";
			readonly reason: "outside_root" | "outside_mount" | "missing";
			readonly near?: string;
	  };

/** A document's bytes, read only after its real path was checked again; or why not. */
export type DocumentRead =
	| {
			readonly kind: "read";
			readonly bytes: Uint8Array;
			readonly size: number;
			readonly modifiedAt: string;
	  }
	| { readonly kind: "refused"; readonly reason: "outside_mount" | "missing" | "too_large" };

/** Reading project files. Read operations get only this, so they can't write (SHIP-45). */
export interface ContentReader {
	/** The real path of the folder at `path` resolved against `base`, or null when there is no such folder. */
	resolveDirectory(base: string, path: string): Promise<string | null>;
	/** The nearest folder at or above `start` (a real path) that holds `.shipfr/project.md`, or null. */
	findProjectRoot(start: string): Promise<string | null>;
	readDescriptor(root: string): Promise<SourceRead>;
	/**
	 * The names of the `*.md` entries directly in `.shipfr/issues/`, except names starting with `.`. An entry that is
	 * not a regular file is listed, and reads as `unreadable`.
	 */
	listIssueFiles(root: string): Promise<IssueFolderRead>;
	/** One entry of `.shipfr/issues/`, by name; symbolic links are not followed. */
	readIssueFile(root: string, name: string): Promise<SourceRead>;
	/** What the mount path `path` (relative to `root`, form-checked) holds on disk; symbolic links followed. */
	inspectMount(root: string, path: string): Promise<MountRead>;
	/**
	 * Every Markdown-named file under the mount at `mount`, following symbolic links that stay inside it (each folder
	 * once), never entering an excluded folder, never opening a file. A file mount lists itself.
	 */
	listMount(root: string, mount: string, filter: MountFilter): Promise<MountListing>;
	/**
	 * Finds `path` (relative to `root`, form-checked, inside the mount at `mount`) without opening it: each segment
	 * matched in its folder's listing, exactly (NFC) or, where the volume itself finds the name under another case
	 * or normalization, as the volume does.
	 */
	locateDocument(root: string, mount: string, path: string): Promise<DocumentLocation>;
	/**
	 * Reads a file `listMount` or `locateDocument` found, at most `limit` bytes: its real path must still be inside
	 * the mount, and it must be a regular file no larger than `limit`, or nothing is read.
	 */
	readDocument(
		root: string,
		mount: string,
		file: DocumentFile,
		limit: number,
	): Promise<DocumentRead>;
}

/** One frontmatter key of a new descriptor, in the order core chose. */
export interface DescriptorField {
	readonly key: string;
	readonly value: string | number;
	readonly quote: boolean;
}

/**
 * One value core decided to write: a text field's new string, the labels (at least one), the estimate as its value
 * and unit, or null to clear it.
 */
export interface FieldEdit {
	readonly key: Exclude<EditableField, "body">;
	readonly value: string | readonly string[] | Readonly<Record<string, string | number>> | null;
	/** Double-quote the value where the key is inserted or replaces a null (dates, ADR 0001). */
	readonly quote?: boolean;
}

/** An edit core decided on: the new values and body, and the exact revision the file must still have. */
export interface FieldsEdit {
	readonly fields: readonly FieldEdit[];
	/** The new body, written with the file's newline; left alone when omitted. */
	readonly body?: string;
	readonly expectedRevision: string;
}

/** What happened to an issue file the writer was asked to edit. Nothing is written unless it is `written`. */
export type IssueWrite =
	| {
			readonly kind: "written";
			readonly revision: string;
			/** The keys whose bytes changed. */
			readonly edited: readonly string[];
			/** The body as written, when it changed; null otherwise. */
			readonly body: string | null;
			/** The new file's modification time, ISO 8601 in UTC; null when the adapter can't tell. */
			readonly modifiedAt: string | null;
	  }
	| { readonly kind: "unchanged" }
	| { readonly kind: "stale"; readonly currentRevision: string }
	| { readonly kind: "refused"; readonly diagnostics: readonly Diagnostic[] }
	| { readonly kind: "missing" };

/** One frontmatter key of a new issue file, in the order core chose. */
export interface NewIssueField {
	readonly key: string;
	/** A scalar, the labels (at least one), or the estimate as its value and unit. */
	readonly value: string | number | readonly string[] | Readonly<Record<string, string | number>>;
	/** Double-quote a string value (UIDs, IDs, text, timestamps and dates, as in ADR 0001's example). */
	readonly quote?: boolean;
}

/** A new issue file core decided on: its keys in order and its body. */
export interface NewIssueFile {
	readonly fields: readonly NewIssueField[];
	readonly body: string;
}

/** What happened to a new issue file: created, with the revision of its bytes, or a file already had the name. */
export type IssueCreateWrite =
	| { readonly kind: "created"; readonly revision: string }
	| { readonly kind: "exists" };

/** One whole-item edit of a top-level list in the descriptor (ADR 0010): append an item, or remove one by index. */
export interface DescriptorListEdit {
	readonly key: string;
	readonly append?: Readonly<Record<string, string | readonly string[]>>;
	readonly removeAt?: number;
	readonly expectedRevision: string;
}

/** What happened to the descriptor the writer was asked to edit. Nothing is written unless it is `written`. */
export type DescriptorWrite =
	| { readonly kind: "written"; readonly revision: string }
	| { readonly kind: "stale"; readonly currentRevision: string }
	| { readonly kind: "refused"; readonly diagnostics: readonly Diagnostic[] }
	| { readonly kind: "missing" };

export interface ContentWriter {
	/** Writes `.shipfr/project.md` atomically, never over an existing file: `exists` if one is already there. */
	createDescriptor(root: string, fields: readonly DescriptorField[]): Promise<"created" | "exists">;
	/**
	 * Replaces only the given values (and the body, if given) of one entry of `.shipfr/issues/`, inserting a line for
	 * a missing key, in one atomic write, and only if its bytes still have `expectedRevision`: checked against the
	 * bytes it reads, and again just before the file is replaced. A file the splice can't edit is `refused`; a failure to write throws
	 * `PortFailure` (`io.failure`) and leaves the file as it was.
	 */
	editIssueFields(
		root: string,
		name: string,
		edit: FieldsEdit,
		journal?: WriteJournal,
	): Promise<IssueWrite>;
	/**
	 * Writes a new entry of `.shipfr/issues/` (creating the folder when it is missing) atomically, never over an
	 * existing file: `exists` if one already has the name. A failure to write throws `PortFailure` (`io.failure`)
	 * and leaves neither the file nor a temporary file behind.
	 */
	createIssueFile(
		root: string,
		name: string,
		file: NewIssueFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite>;
	/**
	 * Settles what a write that stopped mid-way left in `.shipfr/issues/` (SHIP-67): `back` removes its temporary
	 * files; `forward` first lets a temporary file with the same bytes as `write.file` but another inode replace it,
	 * as a create would have (the bytes, so the revision, stay the same), then removes the rest. Only names that are
	 * the writer's own temporary files for `write.file` and regular files are ever touched; anything else is left.
	 */
	settleWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void>;
	/**
	 * Splices one item edit into `.shipfr/project.md` (`editListItems`) in one atomic write, only if its bytes still
	 * have `expectedRevision` (checked against the bytes read and again just before the rename). The journal gets
	 * the plan first, with `file` set to `project.md`. A descriptor the splice can't edit is `refused`.
	 */
	editDescriptorList(
		root: string,
		edit: DescriptorListEdit,
		journal?: WriteJournal,
	): Promise<DescriptorWrite>;
	/** Removes the temporary files a descriptor write that stopped mid-way left in `.shipfr/`; only its own. */
	settleDescriptorWrite(root: string, temps: readonly string[]): Promise<void>;
}

/** What a write is about to do to an issue file: what the writer tells the journal before it touches anything. */
export interface WritePlan {
	/** The entry of `.shipfr/issues/` it writes; `project.md` for a descriptor write (`doc.mount`, `doc.unmount`). */
	readonly file: string;
	/** The revision of the bytes it will write. */
	readonly newRevision: string;
	/** The temporary files it will make, by name in `.shipfr/issues/`. */
	readonly temps: readonly string[];
	/** An edit: the keys whose bytes change. A create: every key. */
	readonly edited: readonly string[];
	/** An edit: the body as it will be written, when it changes; null otherwise. */
	readonly body: string | null;
}

/** Where a writer records its plan (doc-3 write path step 4). A failure to record stops the write untouched. */
export interface WriteJournal {
	begin(plan: WritePlan): Promise<void>;
}

export type ContentStore = ContentReader & ContentWriter;

/** What the registry records about a registered checkout in Git (ADR 0008). */
export interface RegistryGit {
	/** The real absolute path of the repository's common Git directory. */
	readonly common_dir: string;
	/** The full ref of the home branch, such as `refs/heads/main`. */
	readonly branch: string;
}

/** One registered project: only facts local to this machine. Key and name live in the descriptor. */
export interface RegistryEntry {
	readonly uid: string;
	readonly path: string;
	readonly added_at: string;
	/** None: the registry records no repository for the checkout (outside Git, or registered before ADR 0008). */
	readonly git?: RegistryGit;
}

export interface RegistrySnapshot {
	/** False when the registry file doesn't exist yet (an empty registry). */
	readonly exists: boolean;
	readonly entries: readonly RegistryEntry[];
}

export interface RegistryLocation {
	readonly dataFolder: string;
	readonly registryPath: string;
}

export interface RegistryReader {
	readonly location: RegistryLocation;
	/** Never creates the data folder or the registry. */
	read(): Promise<RegistrySnapshot>;
}

/** What core decided to do with the registry, given its current entries. */
export type RegistryDecision =
	| { readonly kind: "add"; readonly entry: RegistryEntry }
	| { readonly kind: "keep"; readonly entry: RegistryEntry }
	/**
	 * Point the entry with this UID at `entry.path` and set its `git` to `entry.git` (removed when that is absent);
	 * its other facts stay as they are in the file. Also used with the same path, to record or change `git` only.
	 */
	| { readonly kind: "move"; readonly entry: RegistryEntry }
	| { readonly kind: "refuse"; readonly error: ShipfrError };

export interface RegistryWriter {
	/**
	 * Takes the registry lock, reads the current entries, asks `decide`, and on `add` or `move` writes the new
	 * registry atomically. Returns the decision. The rule is core's; the adapter only provides the transaction.
	 */
	update(decide: (current: RegistrySnapshot) => RegistryDecision): Promise<RegistryDecision>;
}

export type Registry = RegistryReader & RegistryWriter;

/**
 * What Git says about a folder (ADR 0008):
 * - `none`: the folder is not in a Git work tree (or Git says it is a bare repository);
 * - `unavailable`: Git couldn't be asked: no `git` binary, a timeout, or another failure (the message says);
 * - `worktree`: the folder is in a work tree: its repository's common Git directory and the work tree's root, both
 *   real paths, and its HEAD: the full ref of the branch it is on (null when detached), and the detached commit
 *   (null when on a branch).
 */
export type GitRead =
	| { readonly kind: "none" }
	| { readonly kind: "unavailable"; readonly message: string }
	| {
			readonly kind: "worktree";
			readonly commonDir: string;
			readonly root: string;
			readonly branch: string | null;
			readonly head: string | null;
	  };

/** Asking Git about a folder. Read-only: it never changes the repository. */
export interface GitReader {
	inspect(folder: string): Promise<GitRead>;
}

/** One lock per project, held while a write reads, decides and writes, so ShipFR writers never interleave. */
export interface ProjectLocks {
	/** Runs `work` holding the project's lock; a lock another process holds too long is `store.locked`. */
	withProjectLock<T>(projectUid: string, work: () => Promise<T>): Promise<T>;
}

/** The writes an idempotency key can name. */
export type KeyedOperation = "issue.create" | "issue.edit" | "doc.mount" | "doc.unmount";

/** A write asking to take an idempotency key. */
export interface KeyRequest {
	readonly key: string;
	readonly operation: KeyedOperation;
	readonly projectUid: string;
	/**
	 * The write's input as canonical JSON (the operation, the project and every value given), compared with the
	 * request that took the key first. The adapter may keep only a digest of it.
	 */
	readonly request: string;
	readonly now: Date;
}

/**
 * What a key held when a write asked for it:
 * - `new`: no one had it; it is now held as pending for this write, which must complete or release it.
 * - `done`: the same request finished with this key, and this is its result.
 * - `pending`: the same request took the key and never finished (its process stopped mid-write).
 * - `reused`: another request (operation, project or values) has the key.
 */
export type KeyState =
	| { readonly kind: "new" }
	| { readonly kind: "done"; readonly receipt: Outcome<unknown> }
	| { readonly kind: "pending"; readonly createdAt: string }
	| { readonly kind: "reused"; readonly operation: string; readonly createdAt: string };

/** One write to an issue file, recorded before the file is touched (SHIP-67, doc-3's write journal). */
export interface WriteEntry {
	readonly projectUid: string;
	readonly operation: KeyedOperation;
	/** The write's idempotency key; null when it has none. */
	readonly key: string | null;
	readonly issueUid: string | null;
	readonly issueId: string | null;
	/** The entry of `.shipfr/issues/` it writes; `project.md` (in `.shipfr/`) for `doc.mount` and `doc.unmount`. */
	readonly file: string;
	/** The revision the file must have for an edit; null for a create (the name must be free). */
	readonly expectedRevision: string | null;
	readonly newRevision: string;
	/** The writer's temporary files, by name in `.shipfr/issues/`. */
	readonly temps: readonly string[];
	/** A keyed edit: its result as far as it is known before the write, to answer the key if it is finished later. */
	readonly planned: unknown;
	readonly startedAt: string;
}

/** A journal entry left by a write that never finished: still to settle (`open`), or settled as `blocked`. */
export interface InterruptedWrite extends WriteEntry {
	/** The entry's id, as `beginWrite` returned it. */
	readonly id: string;
	readonly state: "open" | "blocked";
	/** `blocked`: the revision the file had instead (null: it was gone). */
	readonly currentRevision: string | null;
	readonly blockedAt: string | null;
}

/** How a journaled write ended: the key (if any) gets `receipt`, or is freed when it is null. */
export interface WriteEnd {
	readonly key: string | null;
	readonly receipt: Outcome<unknown> | null;
}

/** Which issue a claim is on: claims key on UIDs, so moving or renaming the file keeps them. */
export interface ClaimKey {
	readonly projectUid: string;
	readonly issueUid: string;
}

/** An issue's claim as the runtime store keeps it (SHIP-37): never the token, only who and until when. */
export interface ClaimRecord {
	/** Counts the claims ever granted on the issue; a renewal keeps it. The fencing generation (SHIP-39). */
	readonly generation: number;
	/** The project's claim epoch it was granted in; a claim from an earlier epoch is over (SHIP-40). */
	readonly epoch: number;
	/** `held` until released or revoked; a held claim whose lease has ended is expired, not rewritten. */
	readonly state: "held" | "released" | "revoked";
	readonly actor: string;
	readonly via: string;
	/** The lease's length, used again by a renewal that gives none. */
	readonly leaseMs: number;
	readonly claimedAt: string;
	readonly renewedAt: string;
	readonly expiresAt: string;
	/** When it was released or revoked, and by whom. */
	readonly endedAt: string | null;
	readonly endedBy: string | null;
}

/** Why a project's claim epoch last moved on: a recovery of interrupted writes, or `project reset-claims`. */
export type EpochReason = "recovery" | "reset";

/** A project's claim epoch (SHIP-40): 1 until it first moves on. */
export interface ClaimEpoch {
	readonly epoch: number;
	/** When, why and by whom it last moved on; null while it is 1. */
	readonly rotatedAt: string | null;
	readonly reason: EpochReason | null;
	readonly by: string | null;
}

/** What a claim call or a fenced edit finds, inside one transaction of the runtime store. */
export interface ClaimState {
	readonly record: ClaimRecord | null;
	/** True when the token given is the one the claim was granted to. */
	readonly holds: boolean;
	/** The latest time a claim call saw, ISO 8601; null before the first (the clock rule, ADR 0009). */
	readonly highWater: string | null;
	/** The project's current claim epoch. */
	readonly epoch: ClaimEpoch;
	/** The last generation the token given was granted on this issue; null if never (or no token). */
	readonly heldGeneration: number | null;
}

/** What moving a project to its next claim epoch did. */
export interface EpochRotation {
	/** The epoch from now on. */
	readonly epoch: number;
	/** How many claims were held in the old epoch with their lease running at `at`. */
	readonly ended: number;
}

/** What core decided a claim call does: the record to keep, if it changes, and the answer. */
export interface ClaimDecision<T> {
	/** The issue's claim from now on; null leaves it as it is. */
	readonly put: ClaimRecord | null;
	/** `put` is a new grant: the token given becomes its holder. Otherwise the holder stays. */
	readonly grant: boolean;
	/** The time to keep as the latest seen. */
	readonly seen: string;
	/** The clock stepped back: every lease still running ends at this instant, before `put`. */
	readonly endLeasesAt: string | null;
	readonly result: T;
}

/** What reading an issue's claim found: the record and the latest time seen, or why the store can't say. */
export type ClaimRead =
	| {
			readonly kind: "read";
			readonly record: ClaimRecord | null;
			readonly highWater: string | null;
			/** The project's current claim epoch: a record from an earlier one is over. */
			readonly epoch: number;
	  }
	| { readonly kind: "unavailable"; readonly message: string };

/** Reading claims. Reads get only this: it never creates, migrates or writes the runtime store (SHIP-45). */
export interface ClaimReader {
	readClaim(key: ClaimKey): Promise<ClaimRead>;
}

/**
 * ShipFR's own operational records, which are not project content (doc-3's `runtime.sqlite`): the receipts of keyed
 * writes, the write journal and claims. Writes call it under the project lock. So do the claim calls that can change
 * who holds an issue (claim, revoke, reset), so a fenced write's check and its rename never interleave with a new
 * owner (SHIP-39); renew and release don't need it. A store that can't be used throws
 * `PortFailure` (`store.runtime_invalid`, or `store.locked` when another process holds it too long).
 */
export interface RuntimeStore extends ClaimReader {
	/** Takes `key` for this request, or says who has it; expired receipts are dropped first. */
	reserveKey(request: KeyRequest): Promise<KeyState>;
	/** Records the result of the write that took `key`, so the same request gets it again. */
	completeKey(key: string, receipt: Outcome<unknown>, now: Date): Promise<void>;
	/** Frees a key whose write wrote nothing, so the caller can try again with it. */
	releaseKey(key: string): Promise<void>;
	/** Records a write before it touches the file; returns the entry's id. */
	beginWrite(entry: WriteEntry): Promise<string>;
	/**
	 * Removes a write's entry and, in the same transaction, completes its key with the receipt (or frees the key when
	 * the receipt is null). A key that is no longer pending is left as it is.
	 */
	endWrite(id: string, end: WriteEnd, now: Date): Promise<void>;
	/** The entries of a project's writes that never finished, oldest first. */
	interruptedWrites(projectUid: string): Promise<readonly InterruptedWrite[]>;
	/** Marks an entry `blocked`: its file changed to `currentRevision` meanwhile, so ShipFR leaves it alone. */
	blockWrite(id: string, currentRevision: string | null, now: Date): Promise<void>;
	/** Removes a blocked entry once someone has seen the file as it is; its key stays as it was. */
	dropWrite(id: string): Promise<void>;
	/**
	 * One claim call, in one transaction: reads the issue's claim, whether `token` is its holder's and the latest time
	 * seen, asks `decide` (synchronous, so it reads the clock inside the transaction), and keeps what it decided. Only
	 * a digest of the token is ever stored.
	 */
	updateClaim<T>(
		key: ClaimKey,
		token: string | null,
		decide: (state: ClaimState) => ClaimDecision<T>,
	): Promise<T>;
	/**
	 * What a fenced edit checks, under the project lock: the issue's claim, whether `token` holds it, the last
	 * generation `token` was granted on it, and the project's epoch, read in one snapshot. Writes nothing.
	 */
	readFence(key: ClaimKey, token: string | null): Promise<ClaimState>;
	/**
	 * Moves a project to its next claim epoch, under the project lock, ending every claim from before (SHIP-40).
	 * `at` is the time leases are judged by, to count the ones it ended.
	 */
	rotateEpoch(
		projectUid: string,
		rotation: { readonly reason: EpochReason; readonly by: string | null; readonly at: string },
	): Promise<EpochRotation>;
}

export interface Clock {
	now(): Date;
}

export interface IdGenerator {
	/** A new UUIDv7 in lowercase canonical form. */
	uuid(): string;
}

/**
 * Where core reports each write that changed something (doc-3: the event that refreshes every connected client). The
 * service passes one; in-process there is none. Called after the write has landed, under the project lock where the
 * write holds one, so one project's changes arrive in write order. It must return at once; core ignores anything it
 * throws, since the write has already happened.
 */
export interface EventSink {
	publish(change: Change): void;
}

export interface Ports {
	readonly content: ContentStore;
	readonly registry: Registry;
	/** Which worktree and branch a folder is in, so every worktree reaches the registered checkout (ADR 0008). */
	readonly git: GitReader;
	readonly locks: ProjectLocks;
	readonly clock: Clock;
	readonly ids: IdGenerator;
	/** Receipts of keyed writes, the write journal and claims; opened by the first write or claim call. */
	readonly runtime: RuntimeStore;
	/** None: no one to tell (the CLI in-process). */
	readonly events?: EventSink;
}

/** An expected failure inside a port, such as an unreadable registry or a held lock. */
export class PortFailure extends Error {
	readonly error: ShipfrError;

	constructor(error: ShipfrError) {
		super(error.message);
		this.name = "PortFailure";
		this.error = error;
	}
}
