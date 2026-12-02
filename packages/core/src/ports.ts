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

export interface ContentWriter {
	/** Writes `.shipfr/project.md` atomically, never over an existing file: `exists` if one is already there. */
	createDescriptor(root: string, fields: readonly DescriptorField[]): Promise<"created" | "exists">;
	/**
	 * Replaces only the given values (and the body, if given) of one entry of `.shipfr/issues/`, inserting a line for
	 * a missing key, in one atomic write, and only if its bytes still have `expectedRevision`: checked against the
	 * bytes it reads, and again just before the file is replaced. A file the splice can't edit is `refused`; a failure to write throws
	 * `PortFailure` (`io.failure`) and leaves the file as it was.
	 */
	editIssueFields(root: string, name: string, edit: FieldsEdit): Promise<IssueWrite>;
	/**
	 * Writes a new entry of `.shipfr/issues/` (creating the folder when it is missing) atomically, never over an
	 * existing file: `exists` if one already has the name. A failure to write throws `PortFailure` (`io.failure`)
	 * and leaves neither the file nor a temporary file behind.
	 */
	createIssueFile(root: string, name: string, file: NewIssueFile): Promise<IssueCreateWrite>;
}

export type ContentStore = ContentReader & ContentWriter;

/** One registered project: only facts local to this machine. Key and name live in the descriptor. */
export interface RegistryEntry {
	readonly uid: string;
	readonly path: string;
	readonly added_at: string;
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
	/** Point the entry with this UID at `entry.path`; its other facts stay as they are in the file. */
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

/** One lock per project, held while a write reads, decides and writes, so ShipFR writers never interleave. */
export interface ProjectLocks {
	/** Runs `work` holding the project's lock; a lock another process holds too long is `store.locked`. */
	withProjectLock<T>(projectUid: string, work: () => Promise<T>): Promise<T>;
}

/** The writes an idempotency key can name. */
export type KeyedOperation = "issue.create" | "issue.edit";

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

/**
 * ShipFR's own operational records, which are not project content (doc-3's `runtime.sqlite`): for now the receipts
 * of keyed writes. Called by core under the project lock. A store that can't be used throws `PortFailure`
 * (`store.runtime_invalid`, or `store.locked` when another process holds it too long).
 */
export interface RuntimeStore {
	/** Takes `key` for this request, or says who has it; expired receipts are dropped first. */
	reserveKey(request: KeyRequest): Promise<KeyState>;
	/** Records the result of the write that took `key`, so the same request gets it again. */
	completeKey(key: string, receipt: Outcome<unknown>, now: Date): Promise<void>;
	/** Frees a key whose write wrote nothing, so the caller can try again with it. */
	releaseKey(key: string): Promise<void>;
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
	readonly locks: ProjectLocks;
	readonly clock: Clock;
	readonly ids: IdGenerator;
	/** Receipts of keyed writes; opened by the first write that carries a key. */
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
