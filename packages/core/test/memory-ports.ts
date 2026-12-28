import { createHash, createHmac } from "node:crypto";
import { posix } from "node:path";
import {
	type AgentProfile,
	type BacklogSkippedEntry,
	type Change,
	DEFAULT_LIMITS,
	type EditIssueInput,
	type HomeGit,
	type Outcome,
	type Scope,
	type SettingsChange,
	type ShipfrApi,
} from "@shipfr/contracts";
import {
	appendExecutionEntry,
	editDocument,
	editListItems,
	editSource,
	formatNewFile,
	parseSource,
	revisionOf,
} from "@shipfr/markdown";
import type {
	AgentStore,
	AgentsDecision,
	AgentsSnapshot,
	AllClaimsRead,
	BacklogFile,
	BacklogFolderRead,
	BacklogReader,
	BundleRead,
	BundleReader,
	CheckoutRead,
	ClaimDecision,
	ClaimEpoch,
	ClaimKey,
	ClaimRead,
	ClaimRecord,
	ClaimState,
	ClaimsRead,
	CommitRead,
	ContentStore,
	ControlAnswerRow,
	ControlRow,
	ControlsRead,
	DecisionRecord,
	DecisionsRead,
	DescriptorField,
	DescriptorFieldsEdit,
	DescriptorFieldsWrite,
	DescriptorListEdit,
	DescriptorReplace,
	DescriptorWrite,
	DocumentCreateWrite,
	DocumentEdit,
	DocumentFile,
	DocumentIdentity,
	DocumentLocation,
	DocumentMove,
	DocumentRead,
	DocumentRemove,
	DocumentRevisionRead,
	DocumentTarget,
	DocumentWrite,
	EpochRotation,
	EpochRotationAsk,
	EventSink,
	ExecutionAppend,
	ExecutionMachinePlace,
	ExecutionRecord,
	ExecutionsRead,
	ExecutionTextsRead,
	ExecutionWrite,
	FieldEdit,
	FieldsEdit,
	FolderNow,
	GitLock,
	GitRead,
	GitReader,
	HeadMark,
	HomeFolders,
	HomeListing,
	HomeTarget,
	IndexAnswer,
	IndexBatch,
	IndexCount,
	IndexEntry,
	IndexedDocument,
	IndexedIssue,
	IndexFilterField,
	IndexInspection,
	IndexKey,
	IndexNote,
	IndexQuery,
	IndexRow,
	IndexSession,
	InterruptedWrite,
	IssueCreateWrite,
	IssueFolderRead,
	IssueStampsRead,
	IssueWrite,
	KeyRequest,
	KeyState,
	MarkdownRead,
	ModifiedTime,
	MountEntry,
	MountFilter,
	MountListing,
	MountRead,
	NewDocument,
	NewIssueFile,
	Place,
	PlaceAsk,
	PlacesRead,
	Ports,
	PreparedFile,
	ProjectLocks,
	RecordRemove,
	Registry,
	RegistryDecision,
	RegistryEntry,
	RegistrySnapshot,
	RemovalState,
	ReviewSeals,
	RunnerCheckin,
	RunnerCheckinsRead,
	RuntimeStore,
	SealCheck,
	SearchIndex,
	SourceRead,
	StartWritten,
	WriteEnd,
	WriteEntry,
	WriteJournal,
	WritePlan,
	WrittenFile,
} from "../src/index.ts";
import { type LimitsSource, PortFailure } from "../src/index.ts";

const encoder = new TextEncoder();

/** The modification time every file in memory reads with until it is written or set. */
export const MEMORY_MTIME = "2026-11-29T12:00:00.000Z";
/** The modification time a write in memory gives a file. */
export const MEMORY_WRITTEN_MTIME = "2026-11-30T12:00:00.000Z";

/** Folders and descriptors in memory, keyed by absolute POSIX path. */
export class MemoryContent implements ContentStore {
	/** The limits a test sets (ADR 0033); none: every limit at its default. */
	limits?: LimitsSource;
	/** Hears which file core works on, when a test asks (SHIP-707). */
	workingOn?: (root: string, file: string) => void;
	readonly folders = new Set<string>(["/"]);
	/** Symbolic links to folders (or other spellings of one, as on a case-insensitive disk): path to real path. */
	readonly links = new Map<string, string>();
	readonly descriptors = new Map<string, Uint8Array>();
	/** Roots whose descriptor can't be read, with the reason. */
	readonly unreadableDescriptors = new Map<string, string>();
	/** Issue files by project root, then file name; a string is the reason the entry can't be read. */
	readonly issues = new Map<string, Map<string, Uint8Array | string>>();
	/** Roots whose `.shipfr/issues/` can't be listed, with the reason. */
	readonly unlistable = new Map<string, string>();
	writes = 0;
	/** Every issue write, with the fields asked for and whether the project lock was held. */
	readonly issueWrites: {
		root: string;
		name: string;
		fields: readonly FieldEdit[];
		locked: boolean;
	}[] = [];
	/** Every new issue file, with whether the project lock was held. */
	readonly issueCreates: {
		root: string;
		name: string;
		file: NewIssueFile | PreparedFile;
		locked: boolean;
	}[] = [];
	/** Runs in every create, after the journal recorded the plan: a test throws here to fail a write mid-import. */
	beforeCreate: ((path: string) => void) | undefined;
	/** Every `setModifiedTimes` entry, in order. */
	readonly modifiedTimes: ModifiedTime[] = [];
	/** Every descriptor the import replaced, with whether the project lock was held. */
	readonly descriptorReplaces: { root: string; locked: boolean }[] = [];
	/** Runs just before a new issue file is created, as if another program wrote one in between. */
	beforeIssueCreate: ((root: string, name: string) => void) | undefined;
	/** Runs just before an issue write reads the file, as if another program changed it in between. */
	beforeIssueWrite: ((root: string, name: string) => void) | undefined;
	locks: MemoryLocks | undefined;
	/** Temporary files left in `.shipfr/issues/`, by `root` and name, with their bytes. */
	readonly temps = new Map<string, Uint8Array>();
	/** Every `settleWrite`, in order. */
	readonly settled: { root: string; file: string; temps: readonly string[]; direction: string }[] =
		[];
	/** Every plan a writer gave its journal, in order. */
	readonly plans: WritePlan[] = [];
	/** Thrown by the writer right after its journal recorded the plan, as a failed temporary write would. */
	failAfterBegin: Error | undefined;
	/** Modification times by `root` and file name, for files whose time isn't `MEMORY_MTIME`. */
	readonly mtimes = new Map<string, string>();
	/** Documents by absolute path. */
	readonly documents = new Map<string, Uint8Array>();
	/** Mount paths (absolute) that lead out of their project root, as a symbolic link would. */
	readonly outsideRoot = new Set<string>();
	/** Document paths (absolute) that lead out of their mount, as a symbolic link would. */
	readonly outsideMount = new Set<string>();
	/** Stamps by absolute document path, in place of the bytes' revision: a `touch` that keeps the bytes. */
	readonly stamps = new Map<string, string>();
	/** Every call to a document reader method, in order: the method and its path. */
	readonly documentCalls: string[] = [];
	/** Every descriptor list edit that was written, with whether the project lock was held. */
	readonly descriptorWrites: { root: string; edit: DescriptorListEdit; locked: boolean }[] = [];
	/** Every `settleDescriptorWrite`, in order. */
	readonly settledDescriptors: { root: string; temps: readonly string[] }[] = [];
	/** Workflow files by project root, then file name; a string is the reason the file can't be read. */
	readonly workflows = new Map<string, Map<string, Uint8Array | string>>();
	/** Import config files by project root, then file name (`.shipfr/imports/`, SHIP-293.5). */
	readonly importConfigs = new Map<string, Map<string, Uint8Array | string>>();
	/** Every descriptor field edit that was written, with whether the project lock was held. */
	readonly descriptorFieldWrites: { root: string; edit: DescriptorFieldsEdit; locked: boolean }[] =
		[];

	/** Adds a workflow file `.shipfr/workflows/<name>` to the project at `root`. */
	workflow(root: string, name: string, text: string | Uint8Array): this {
		let files = this.workflows.get(root);
		if (files === undefined) {
			files = new Map();
			this.workflows.set(root, files);
		}
		files.set(name, typeof text === "string" ? encoder.encode(text) : text);
		return this;
	}

	/** Adds an import config file `.shipfr/imports/<name>` to the project at `root`. */
	importConfig(root: string, name: string, text: string | Uint8Array): this {
		let files = this.importConfigs.get(root);
		if (files === undefined) {
			files = new Map();
			this.importConfigs.set(root, files);
		}
		files.set(name, typeof text === "string" ? encoder.encode(text) : text);
		return this;
	}

	async readImportConfig(root: string, name: string): Promise<SourceRead> {
		const entry = this.importConfigs.get(root)?.get(name);
		if (entry === undefined) return { kind: "missing" };
		return typeof entry === "string"
			? { kind: "unreadable", message: entry }
			: { kind: "read", source: parseSource(entry), modifiedAt: MEMORY_MTIME };
	}

	async readImportConfigBytes(root: string, name: string): Promise<Uint8Array | null> {
		const entry = this.importConfigs.get(root)?.get(name);
		return entry === undefined || typeof entry === "string" ? null : entry;
	}

	async createImportConfig(
		root: string,
		name: string,
		file: PreparedFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite> {
		await this.begin(journal, {
			file: name,
			newRevision: revisionOf(file.bytes),
			temps: [`.${name}.1.0000000a.tmp`, `.${name}.1.0000000b.tmp`],
			edited: [],
			body: null,
			text: { path: `.shipfr/imports/${name}`, before: null, after: file.bytes },
		});
		this.beforeCreate?.(`.shipfr/imports/${name}`);
		if (this.importConfigs.get(root)?.has(name) === true) return { kind: "exists" };
		this.importConfig(root, name, file.bytes);
		return { kind: "created", revision: revisionOf(file.bytes) };
	}

	async replaceImportConfig(
		root: string,
		name: string,
		replace: DescriptorReplace,
		journal?: WriteJournal,
	): Promise<DescriptorWrite> {
		const bytes = this.importConfigs.get(root)?.get(name);
		if (bytes === undefined) return { kind: "missing" };
		if (typeof bytes === "string") return { kind: "stale", currentRevision: "unreadable" };
		const now = revisionOf(bytes);
		if (now !== replace.expectedRevision) return { kind: "stale", currentRevision: now };
		await this.begin(journal, {
			file: name,
			newRevision: revisionOf(replace.bytes),
			temps: [`.${name}.1.0000000a.tmp`],
			edited: [],
			body: null,
			text: { path: `.shipfr/imports/${name}`, before: bytes, after: replace.bytes },
		});
		this.beforeCreate?.(`.shipfr/imports/${name}`);
		this.importConfig(root, name, replace.bytes);
		return { kind: "written", revision: revisionOf(replace.bytes) };
	}

	async settleImportConfigWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void> {
		this.settled.push({ root, file: write.file, temps: write.temps, direction });
	}

	async readWorkflowFile(root: string, name: string): Promise<SourceRead> {
		const entry = this.workflows.get(root)?.get(name);
		if (entry === undefined) return { kind: "missing" };
		return typeof entry === "string"
			? { kind: "unreadable", message: entry }
			: { kind: "read", source: parseSource(entry), modifiedAt: MEMORY_MTIME };
	}

	async editDescriptorFields(
		root: string,
		edit: DescriptorFieldsEdit,
		journal?: WriteJournal,
	): Promise<DescriptorFieldsWrite> {
		const real = this.real(root);
		const bytes = this.descriptors.get(real);
		if (bytes === undefined) return { kind: "missing" };
		const result = editSource(bytes, edit);
		if (!result.ok) {
			const { error } = result;
			if (error.code === "conflict.stale_revision") {
				return { kind: "stale", currentRevision: error.currentRevision };
			}
			if (error.code === "invalid_input") throw new Error(error.message);
			return { kind: "refused", diagnostics: error.diagnostics };
		}
		if (result.change === "unchanged") return { kind: "unchanged" };
		await this.begin(journal, {
			file: "project.md",
			newRevision: result.revision,
			temps: [".project.md.1.0000000a.tmp"],
			edited: result.edited.map(({ key }) => key),
			body: null,
			text: { path: ".shipfr/project.md", before: bytes, after: result.bytes },
		});
		this.descriptorFieldWrites.push({ root, edit, locked: (this.locks?.held.size ?? 0) > 0 });
		this.descriptors.set(real, result.bytes);
		return { kind: "written", revision: result.revision };
	}

	/** Adds a document file at `path`, relative to `root`. */
	document(root: string, path: string, text: string | Uint8Array): this {
		const absolute = posix.join(root, path);
		this.folder(posix.dirname(absolute));
		this.documents.set(absolute, typeof text === "string" ? encoder.encode(text) : text);
		return this;
	}

	async inspectMount(root: string, path: string): Promise<MountRead> {
		this.documentCalls.push(`inspectMount ${path}`);
		const absolute = path === "." ? root : posix.join(root, path);
		if (this.outsideRoot.has(absolute)) return { kind: "outside_root" };
		if (this.documents.has(absolute)) return { kind: "file" };
		return this.folders.has(absolute) ? { kind: "folder" } : { kind: "missing" };
	}

	async listMount(root: string, mount: string, filter: MountFilter): Promise<MountListing> {
		this.documentCalls.push(`listMount ${mount}`);
		const held = await this.inspectMount(root, mount);
		this.documentCalls.pop();
		if (held.kind === "missing" || held.kind === "outside_root") return { kind: held.kind };
		const base = mount === "." ? root : posix.join(root, mount);
		const entries: MountEntry[] = [];
		for (const [absolute, bytes] of [...this.documents].sort(([a], [b]) => (a < b ? -1 : 1))) {
			if (held.kind === "file" ? absolute !== base : !absolute.startsWith(`${base}/`)) continue;
			const path = posix.relative(root, absolute);
			const name = posix.basename(absolute);
			if (!filter.wanted(name)) continue;
			if (held.kind === "folder") {
				const segments = posix.relative(base, absolute).split("/");
				if (segments.some((_, i) => filter.excluded(segments.slice(0, i + 1).join("/")))) continue;
			}
			entries.push(
				this.outsideMount.has(absolute)
					? { kind: "outside_mount", path }
					: { kind: "file", file: this.fileOf(root, absolute, bytes) },
			);
		}
		return { kind: "listed", entries };
	}

	async locateDocument(
		root: string,
		_mount: string,
		path: string,
		_excluded: (path: string) => boolean,
	): Promise<DocumentLocation> {
		this.documentCalls.push(`locateDocument ${path}`);
		const absolute = posix.join(root, path);
		if (this.outsideMount.has(absolute)) return { kind: "refused", reason: "outside_mount" };
		const bytes = this.documents.get(absolute);
		if (bytes !== undefined) return { kind: "found", file: this.fileOf(root, absolute, bytes) };
		const near = [...this.documents.keys()].find((d) => d.toLowerCase() === absolute.toLowerCase());
		return near === undefined
			? { kind: "refused", reason: "missing" }
			: { kind: "refused", reason: "missing", near: posix.relative(root, near) };
	}

	async readDocument(
		_root: string,
		_mount: string,
		file: DocumentFile,
		limit: number,
	): Promise<DocumentRead> {
		this.documentCalls.push(`readDocument ${file.path}`);
		const bytes = this.documents.get(file.location);
		if (bytes === undefined) return { kind: "refused", reason: "missing" };
		if (bytes.length > limit) return { kind: "refused", reason: "too_large" };
		return { kind: "read", bytes, size: bytes.length, modifiedAt: MEMORY_MTIME };
	}

	private fileOf(root: string, absolute: string, bytes: Uint8Array): DocumentFile {
		return {
			path: posix.relative(root, absolute),
			location: absolute,
			size: bytes.length,
			modifiedAt: MEMORY_MTIME,
			stamp: this.stamps.get(absolute) ?? stampOf(bytes),
		};
	}

	async editDescriptorList(
		root: string,
		edit: DescriptorListEdit,
		journal?: WriteJournal,
	): Promise<DescriptorWrite> {
		const real = this.real(root);
		const bytes = this.descriptors.get(real);
		if (bytes === undefined) return { kind: "missing" };
		const result = editListItems(bytes, edit);
		if (!result.ok) {
			const { error } = result;
			if (error.code === "conflict.stale_revision") {
				return { kind: "stale", currentRevision: error.currentRevision };
			}
			if (error.code === "invalid_input") throw new Error(error.message);
			return { kind: "refused", diagnostics: error.diagnostics };
		}
		await this.begin(journal, {
			file: "project.md",
			newRevision: result.revision,
			temps: [".project.md.1.0000000a.tmp"],
			edited: [edit.key],
			body: null,
			text: { path: ".shipfr/project.md", before: bytes, after: result.bytes },
		});
		this.descriptorWrites.push({ root, edit, locked: (this.locks?.held.size ?? 0) > 0 });
		this.descriptors.set(real, result.bytes);
		return { kind: "written", revision: result.revision };
	}

	async settleDescriptorWrite(root: string, temps: readonly string[]): Promise<void> {
		this.settledDescriptors.push({ root, temps });
	}

	/** Sets an issue file's modification time. */
	modified(root: string, name: string, at: string): this {
		this.mtimes.set(`${root}\0${name}`, at);
		return this;
	}

	private mtimeOf(root: string, name: string): string {
		return this.mtimes.get(`${root}\0${name}`) ?? MEMORY_MTIME;
	}

	folder(path: string): this {
		// Up to `/`, or to the `.` a path without `/` (a Windows one) ends at.
		for (let dir = path; posix.dirname(dir) !== dir; dir = posix.dirname(dir))
			this.folders.add(dir);
		return this;
	}

	descriptor(root: string, text: string): this {
		this.folder(root);
		this.descriptors.set(root, encoder.encode(text));
		return this;
	}

	/** Adds an issue file; `text` may be bytes, or `{ unreadable }` for an entry that can't be read. */
	issue(root: string, name: string, text: string | Uint8Array | { unreadable: string }): this {
		const files = this.issues.get(root) ?? new Map<string, Uint8Array | string>();
		files.set(
			name,
			typeof text === "string"
				? encoder.encode(text)
				: text instanceof Uint8Array
					? text
					: text.unreadable,
		);
		this.issues.set(root, files);
		return this;
	}

	/** Adds a link at `path` to the folder `target`, followed by every read as the filesystem would. */
	link(path: string, target: string): this {
		this.folder(posix.dirname(path));
		this.links.set(path, target);
		return this;
	}

	/** The real path of `path`, following a link at it or at any folder above it. */
	private real(path: string): string {
		for (const [link, target] of this.links) {
			if (path === link || path.startsWith(`${link}/`))
				return this.real(target + path.slice(link.length));
		}
		return path;
	}

	async resolveDirectory(base: string, path: string): Promise<string | null> {
		const resolved = this.real(posix.resolve(base, path));
		return this.folders.has(resolved) ? resolved : null;
	}

	/** The folders whose disk doesn't answer. */
	readonly silent = new Set<string>();
	/** Every folder asked about with `folderNow`. */
	readonly foldersAsked: string[] = [];

	async folderNow(base: string, path: string): Promise<FolderNow> {
		const asked = posix.resolve(base, path);
		this.foldersAsked.push(asked);
		if (this.silent.has(asked)) return { state: "unknown", why: `${asked} didn't answer` };
		const real = await this.resolveDirectory(base, path);
		return real === null ? { state: "gone" } : { state: "there", path: real };
	}

	async folderExists(root: string, path: string): Promise<boolean> {
		return this.folders.has(this.real(posix.join(root, path)));
	}

	async findProjectRoot(start: string): Promise<string | null> {
		for (let dir = start; ; dir = posix.dirname(dir)) {
			if (this.descriptors.has(dir)) return dir;
			// `/`, or the `.` a path without `/` (a Windows one) ends at.
			if (posix.dirname(dir) === dir) return null;
		}
	}

	async listIssueFiles(root: string): Promise<IssueFolderRead> {
		const reason = this.unlistable.get(root);
		if (reason !== undefined) return { kind: "unreadable", message: reason };
		return { kind: "read", names: [...(this.issues.get(root)?.keys() ?? [])].sort() };
	}

	async stampIssueFiles(root: string): Promise<IssueStampsRead> {
		const reason = this.unlistable.get(root);
		if (reason !== undefined) return { kind: "unreadable", message: reason };
		const files = [...(this.issues.get(root) ?? new Map<string, Uint8Array | string>())]
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([name, entry]) => ({
				name,
				stamp: typeof entry === "string" ? `unreadable:${entry}` : stampOf(entry),
			}));
		return { kind: "read", files };
	}

	/** Every issue file read, by name, in order. */
	readonly issueReads: string[] = [];

	async findIssueFiles(root: string, needle: string): Promise<IssueFolderRead> {
		const reason = this.unlistable.get(root);
		if (reason !== undefined) return { kind: "unreadable", message: reason };
		const names = [...(this.issues.get(root) ?? new Map<string, Uint8Array | string>())]
			.filter(
				([, bytes]) =>
					typeof bytes !== "string" && new TextDecoder().decode(bytes).includes(needle),
			)
			.map(([name]) => name)
			.sort();
		return { kind: "read", names };
	}

	async readIssueFile(root: string, name: string): Promise<SourceRead> {
		this.issueReads.push(name);
		const entry = this.issues.get(root)?.get(name);
		if (entry === undefined) return { kind: "missing" };
		return typeof entry === "string"
			? { kind: "unreadable", message: entry }
			: {
					kind: "read",
					source: parseSource(entry),
					modifiedAt: this.mtimeOf(root, name),
					bytes: entry,
				};
	}

	/** The bytes of an issue file, as written now. */
	issueBytes(root: string, name: string): Uint8Array {
		const entry = this.issues.get(root)?.get(name);
		if (!(entry instanceof Uint8Array)) throw new Error(`no issue file ${name}`);
		return entry;
	}

	/** Records a plan in the journal as a writer does, then fails if asked to. */
	private async begin(journal: WriteJournal | undefined, plan: WritePlan): Promise<void> {
		this.plans.push(plan);
		await journal?.begin(plan);
		if (this.failAfterBegin !== undefined) throw this.failAfterBegin;
		await journal?.ready?.();
	}

	async settleWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void> {
		this.settled.push({ root, file: write.file, temps: write.temps, direction });
		// Only the issue's own: a review written with it is settled on its own, as the store's `isTempOf` keeps apart.
		for (const temp of write.temps) {
			if (!temp.startsWith("reviews/")) this.temps.delete(`${root}\0${temp}`);
		}
	}

	async editIssueFields(
		root: string,
		name: string,
		edit: FieldsEdit,
		journal?: WriteJournal,
	): Promise<IssueWrite> {
		this.beforeIssueWrite?.(root, name);
		const entry = this.issues.get(root)?.get(name);
		if (entry === undefined) return { kind: "missing" };
		if (typeof entry === "string") throw new Error(`unreadable entry ${name} reached the writer`);
		const result = editSource(entry, edit);
		if (!result.ok) {
			const { error } = result;
			if (error.code === "conflict.stale_revision") {
				return { kind: "stale", currentRevision: error.currentRevision };
			}
			if (error.code === "invalid_input") throw new Error(error.message);
			return { kind: "refused", diagnostics: error.diagnostics };
		}
		if (result.change === "unchanged") return { kind: "unchanged" };
		// An override's or reopen's reviews go with the edit (ADR 0026): their temporary files are listed after the issue's.
		const reviews = edit.reviews ?? [];
		const reviewBytes = reviews.map((review) => bytesOf(review.file));
		await this.begin(journal, {
			file: name,
			newRevision: result.revision,
			temps: [
				`.${name}.1.0000000a.tmp`,
				...reviews.flatMap((review) => [
					`reviews/.${review.name}.1.0000000c.tmp`,
					`reviews/.${review.name}.1.0000000d.tmp`,
				]),
			],
			edited: result.edited.map(({ key }) => key),
			body: result.body,
			text: { path: `.shipfr/issues/${name}`, before: entry, after: result.bytes },
			also: reviews.map((review, i) => ({
				path: `.shipfr/reviews/${review.name}`,
				before: null,
				after: reviewBytes[i] as Uint8Array,
			})),
		});
		if (reviews.some((review) => this.reviews.get(root)?.has(review.name) === true)) {
			return { kind: "review_exists" };
		}
		for (const [i, review] of reviews.entries()) {
			const bytes = reviewBytes[i] as Uint8Array;
			// Placed first, its copy kept as a temporary file until the issue file is written, as the store does.
			this.reviewWrites.push({ name: review.name, locked: (this.locks?.held.size ?? 0) > 0 });
			this.review(root, review.name, bytes);
			const copy = `${root}\0reviews/.${review.name}.1.0000000d.tmp`;
			this.temps.set(copy, bytes);
			await this.duringOverrideWrite?.(root, review.name);
			this.temps.delete(copy);
		}
		this.issueWrites.push({
			root,
			name,
			fields: edit.fields,
			locked: (this.locks?.held.size ?? 0) > 0,
		});
		this.issues.get(root)?.set(name, result.bytes);
		this.modified(root, name, MEMORY_WRITTEN_MTIME);
		return {
			kind: "written",
			revision: result.revision,
			edited: result.edited.map(({ key }) => key),
			body: result.body,
			modifiedAt: MEMORY_WRITTEN_MTIME,
			...(reviewBytes.length === 0 ? {} : { reviewRevisions: reviewBytes.map(revisionOf) }),
		};
	}

	async createIssueFile(
		root: string,
		name: string,
		file: NewIssueFile | PreparedFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite> {
		this.beforeIssueCreate?.(root, name);
		const bytes = bytesOf(file);
		await this.begin(journal, {
			file: name,
			newRevision: revisionOf(bytes),
			temps: [`.${name}.1.0000000a.tmp`, `.${name}.1.0000000b.tmp`],
			edited: keysOf(file),
			body: null,
			text: { path: `.shipfr/issues/${name}`, before: null, after: bytes },
		});
		this.beforeCreate?.(`.shipfr/issues/${name}`);
		if (this.issues.get(root)?.has(name) === true) return { kind: "exists" };
		this.issueCreates.push({ root, name, file, locked: (this.locks?.held.size ?? 0) > 0 });
		this.issue(root, name, bytes);
		this.modified(
			root,
			name,
			"bytes" in file && file.modifiedAt !== undefined ? file.modifiedAt : MEMORY_WRITTEN_MTIME,
		);
		return { kind: "created", revision: revisionOf(bytes) };
	}

	/** Every document write, in order, with whether the project lock was held (ADR 0017). */
	readonly documentWrites: { path: string; kind: "create" | "edit" | "remove"; locked: boolean }[] =
		[];
	/** Runs just before a document edit reads the file, as if another program changed it in between. */
	beforeDocumentWrite: ((root: string, path: string) => void) | undefined;
	/** Every `settleDocumentWrite`, in order. */
	readonly settledDocuments: { file: string; direction: string }[] = [];

	async createDocument(
		root: string,
		target: DocumentTarget,
		document: NewDocument | PreparedFile,
		journal?: WriteJournal,
	): Promise<DocumentCreateWrite> {
		const absolute = posix.join(root, target.path);
		if (this.outsideMount.has(posix.dirname(absolute))) {
			return { kind: "refused", reason: "outside_mount" };
		}
		const bytes =
			"bytes" in document
				? document.bytes
				: document.fields === null
					? encoder.encode(document.body)
					: formatNewFile(document.fields, document.body);
		// As the store does, before anything is recorded: over limits.document_bytes (ADR 0033).
		const max = (this.limits?.current() ?? DEFAULT_LIMITS).document_bytes;
		if (bytes.length > max) return { kind: "too_large", size: bytes.length, max };
		const name = posix.basename(target.path);
		await this.begin(journal, {
			file: target.path,
			newRevision: revisionOf(bytes),
			temps: [`.${name}.1.0000000a.tmp`, `.${name}.1.0000000b.tmp`],
			edited: "bytes" in document ? [] : (document.fields?.map(({ key }) => key) ?? []),
			body: null,
			text: { path: target.path, before: null, after: bytes },
		});
		this.beforeCreate?.(target.path);
		if (this.documents.has(absolute) || this.folders.has(absolute)) return { kind: "exists" };
		this.documentWrites.push({
			path: target.path,
			kind: "create",
			locked: (this.locks?.held.size ?? 0) > 0,
		});
		this.document(root, target.path, bytes);
		return { kind: "created", revision: revisionOf(bytes) };
	}

	async editDocument(
		root: string,
		target: DocumentTarget,
		edit: DocumentEdit,
		journal?: WriteJournal,
	): Promise<DocumentWrite> {
		this.beforeDocumentWrite?.(root, target.path);
		const absolute = posix.join(root, target.path);
		const bytes = this.documents.get(absolute);
		if (bytes === undefined || this.outsideMount.has(absolute)) return { kind: "missing" };
		const result = editDocument(bytes, {
			fields: edit.fields,
			...(edit.body === undefined ? {} : { body: edit.body }),
			...(edit.source === undefined ? {} : { source: edit.source }),
			expectedRevision: edit.expectedRevision,
			...(edit.insertFrontmatter === true ? { insertFrontmatter: true } : {}),
		});
		if (!result.ok) {
			const { error } = result;
			if (error.code === "conflict.stale_revision") {
				return { kind: "stale", currentRevision: error.currentRevision };
			}
			if (error.code === "invalid_input") throw new Error(error.message);
			return { kind: "refused", diagnostics: error.diagnostics };
		}
		if (result.change === "unchanged") return { kind: "unchanged" };
		await this.begin(journal, {
			file: target.path,
			newRevision: result.revision,
			temps: [`.${posix.basename(target.path)}.1.0000000a.tmp`],
			edited: result.edited.map(({ key }) => key),
			body: result.body,
			text: { path: target.path, before: bytes, after: result.bytes },
		});
		this.documentWrites.push({
			path: target.path,
			kind: "edit",
			locked: (this.locks?.held.size ?? 0) > 0,
		});
		this.documents.set(absolute, result.bytes);
		return { kind: "written", revision: result.revision };
	}

	async removeDocument(
		root: string,
		target: DocumentTarget,
		expectedRevision: string,
	): Promise<DocumentRemove> {
		this.beforeDocumentWrite?.(root, target.path);
		const absolute = posix.join(root, target.path);
		const bytes = this.documents.get(absolute);
		if (bytes === undefined || this.outsideMount.has(absolute)) return { kind: "missing" };
		const current = revisionOf(bytes);
		if (current !== expectedRevision) return { kind: "stale", currentRevision: current };
		this.documentWrites.push({
			path: target.path,
			kind: "remove",
			locked: (this.locks?.held.size ?? 0) > 0,
		});
		this.documents.delete(absolute);
		return { kind: "removed" };
	}

	/** Names are told apart by case here, as on Linux: a file's identity is its path. */
	async documentIdentity(root: string, path: string): Promise<DocumentIdentity | null> {
		const absolute = posix.join(root, path);
		return this.documents.has(absolute) ? { id: absolute, listed: posix.basename(path) } : null;
	}

	async moveDocument(
		root: string,
		target: DocumentTarget,
		to: string,
		expectedRevision: string,
	): Promise<DocumentMove> {
		this.beforeDocumentWrite?.(root, target.path);
		const absolute = posix.join(root, target.path);
		const bytes = this.documents.get(absolute);
		if (bytes === undefined || this.outsideMount.has(absolute)) return { kind: "missing" };
		const current = revisionOf(bytes);
		if (current !== expectedRevision) return { kind: "stale", currentRevision: current };
		const destination = posix.join(root, to);
		if (this.documents.has(destination)) return { kind: "exists" };
		this.documentWrites.push({
			path: target.path,
			kind: "remove",
			locked: (this.locks?.held.size ?? 0) > 0,
		});
		this.documents.delete(absolute);
		this.documents.set(destination, bytes);
		return { kind: "moved" };
	}

	async documentRevision(root: string, path: string): Promise<DocumentRevisionRead> {
		const bytes = this.documents.get(posix.join(root, path));
		return bytes === undefined
			? { kind: "missing" }
			: { kind: "read", revision: revisionOf(bytes) };
	}

	async settleDocumentWrite(
		_root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void> {
		this.settledDocuments.push({ file: write.file, direction });
	}

	/** Execution files by project root, then file name (ADR 0014). */
	readonly executions = new Map<string, Map<string, Uint8Array>>();
	/** Every execution write, in order, with whether the project lock was held. */
	readonly executionWrites: { name: string; kind: "create" | "append"; locked: boolean }[] = [];
	/** Runs between an append's read and its write, as another program (or a writer without the lock) would. */
	duringAppend: ((root: string, name: string) => Promise<void> | void) | undefined;

	execution(root: string, name: string, text: string | Uint8Array): this {
		let files = this.executions.get(root);
		if (files === undefined) {
			files = new Map();
			this.executions.set(root, files);
		}
		files.set(name, typeof text === "string" ? encoder.encode(text) : text);
		return this;
	}

	/** The bytes of an execution file, as written now. */
	executionText(root: string, name: string): string {
		const bytes = this.executions.get(root)?.get(name);
		if (bytes === undefined) throw new Error(`no execution file ${name}`);
		return new TextDecoder().decode(bytes);
	}

	async listExecutionFiles(root: string): Promise<IssueFolderRead> {
		return { kind: "read", names: [...(this.executions.get(root)?.keys() ?? [])].sort() };
	}

	async readExecutionTexts(root: string): Promise<ExecutionTextsRead> {
		const files = this.executions.get(root) ?? new Map<string, Uint8Array>();
		const decoder = new TextDecoder();
		return {
			kind: "read",
			files: [...files.keys()].sort().map((name) => ({
				name,
				text: decoder.decode(files.get(name) as Uint8Array),
			})),
		};
	}

	async readExecutionFile(root: string, name: string): Promise<SourceRead> {
		const bytes = this.executions.get(root)?.get(name);
		if (bytes === undefined) return { kind: "missing" };
		const modifiedAt = this.mtimeOf(root, `executions/${name}`);
		return { kind: "read", source: parseSource(bytes), modifiedAt };
	}

	async createExecutionFile(
		root: string,
		name: string,
		file: NewIssueFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite> {
		const bytes = formatNewFile(file.fields, file.body);
		await this.begin(journal, {
			file: name,
			newRevision: revisionOf(bytes),
			temps: [`.${name}.1.0000000a.tmp`, `.${name}.1.0000000b.tmp`],
			edited: file.fields.map(({ key }) => key),
			body: null,
			text: { path: `.shipfr/executions/${name}`, before: null, after: bytes },
		});
		if (this.executions.get(root)?.has(name) === true) return { kind: "exists" };
		this.executionWrites.push({ name, kind: "create", locked: (this.locks?.held.size ?? 0) > 0 });
		this.execution(root, name, bytes);
		this.modified(root, `executions/${name}`, MEMORY_WRITTEN_MTIME);
		return { kind: "created", revision: revisionOf(bytes) };
	}

	async appendExecutionFile(
		root: string,
		name: string,
		append: ExecutionAppend,
		journal?: WriteJournal,
	): Promise<ExecutionWrite> {
		const before = this.executions.get(root)?.get(name);
		if (before === undefined) return { kind: "missing" };
		// Another writer may run here: only the project lock keeps it out.
		await this.duringAppend?.(root, name);
		const current = this.executions.get(root)?.get(name);
		if (current === undefined) return { kind: "missing" };
		if (revisionOf(current) !== append.expectedRevision) {
			return { kind: "stale", currentRevision: revisionOf(current) };
		}
		const result = appendExecutionEntry(current, {
			entry: append.entry,
			...(append.before === undefined ? {} : { before: append.before }),
			...(append.end === undefined ? {} : { end: append.end }),
		});
		if (!result.ok) return { kind: "refused", message: result.message };
		if (result.bytes.length > 1024 * 1024)
			return { kind: "too_large", size: result.bytes.length, max: 1024 * 1024 };
		await this.begin(journal, {
			file: name,
			newRevision: result.revision,
			temps: [`.${name}.1.0000000c.tmp`],
			edited: [],
			body: null,
			text: { path: `.shipfr/executions/${name}`, before: current, after: result.bytes },
		});
		this.executionWrites.push({ name, kind: "append", locked: (this.locks?.held.size ?? 0) > 0 });
		this.execution(root, name, result.bytes);
		this.modified(root, `executions/${name}`, MEMORY_WRITTEN_MTIME);
		return { kind: "written", revision: result.revision };
	}

	async settleExecutionWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void> {
		this.settled.push({ root, file: write.file, temps: write.temps, direction });
	}

	/** Comment files by project root, then file name (ADR 0021). */
	readonly comments = new Map<string, Map<string, Uint8Array | string>>();
	/** Every comment created, in order, with whether the project lock was held. */
	readonly commentWrites: { name: string; locked: boolean }[] = [];
	/** Runs between a comment create's journal entry and its write, as another writer without the lock would. */
	duringCommentCreate: ((root: string, name: string) => Promise<void> | void) | undefined;
	/** A comment folder that can't be listed, by root, and why. */
	readonly unlistableComments = new Map<string, string>();

	/** Puts a comment file in place, as a person would; a string that isn't bytes is an unreadable entry's reason. */
	comment(root: string, name: string, text: string | Uint8Array, unreadable = false): this {
		let files = this.comments.get(root);
		if (files === undefined) {
			files = new Map();
			this.comments.set(root, files);
		}
		files.set(
			name,
			unreadable ? (text as string) : typeof text === "string" ? encoder.encode(text) : text,
		);
		return this;
	}

	/** The bytes of a comment file, as written now. */
	commentText(root: string, name: string): string {
		const bytes = this.comments.get(root)?.get(name);
		if (bytes === undefined || typeof bytes === "string")
			throw new Error(`no comment file ${name}`);
		return new TextDecoder().decode(bytes);
	}

	async listCommentFiles(root: string): Promise<IssueFolderRead> {
		const reason = this.unlistableComments.get(root);
		if (reason !== undefined) return { kind: "unreadable", message: reason };
		return { kind: "read", names: [...(this.comments.get(root)?.keys() ?? [])].sort() };
	}

	async readCommentFile(root: string, name: string): Promise<SourceRead> {
		const entry = this.comments.get(root)?.get(name);
		if (entry === undefined) return { kind: "missing" };
		if (typeof entry === "string") return { kind: "unreadable", message: entry };
		return { kind: "read", source: parseSource(entry), modifiedAt: MEMORY_MTIME };
	}

	async stampCommentFiles(root: string): Promise<IssueStampsRead> {
		const reason = this.unlistableComments.get(root);
		if (reason !== undefined) return { kind: "unreadable", message: reason };
		const files = [...(this.comments.get(root) ?? new Map<string, Uint8Array | string>())]
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([name, entry]) => ({
				name,
				stamp: typeof entry === "string" ? `unreadable:${entry}` : stampOf(entry),
			}));
		return { kind: "read", files };
	}

	async createCommentFile(
		root: string,
		name: string,
		file: NewIssueFile | PreparedFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite> {
		const bytes = bytesOf(file);
		await this.begin(journal, {
			file: name,
			newRevision: revisionOf(bytes),
			temps: [`.${name}.1.0000000a.tmp`, `.${name}.1.0000000b.tmp`],
			edited: keysOf(file),
			body: null,
			text: { path: `.shipfr/comments/${name}`, before: null, after: bytes },
		});
		await this.duringCommentCreate?.(root, name);
		this.beforeCreate?.(`.shipfr/comments/${name}`);
		if (this.comments.get(root)?.has(name) === true) return { kind: "exists" };
		this.commentWrites.push({ name, locked: (this.locks?.held.size ?? 0) > 0 });
		this.comment(root, name, bytes);
		return { kind: "created", revision: revisionOf(bytes) };
	}

	async settleCommentWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void> {
		this.settled.push({ root, file: write.file, temps: write.temps, direction });
	}

	/** Review files by project root, then file name (ADR 0026). */
	readonly reviews = new Map<string, Map<string, Uint8Array | string>>();
	/** Every review created, in order, with whether the project lock was held. */
	readonly reviewWrites: { name: string; locked: boolean }[] = [];
	/** Runs between a review create's journal entry and its write, as another writer without the lock would. */
	duringReviewCreate: ((root: string, name: string) => Promise<void> | void) | undefined;
	/** A review folder that can't be listed, by root, and why. */
	readonly unlistableReviews = new Map<string, string>();
	/** Runs once an override's review is in place and before its issue file is written (ADR 0026). */
	duringOverrideWrite: ((root: string, name: string) => Promise<void> | void) | undefined;
	/** Every `undoReviewWrite`, in order: the review file it was asked to take back. */
	readonly undoneReviews: { root: string; file: string; temps: readonly string[] }[] = [];

	/** Puts a review file in place, as a person would; a string that isn't bytes is an unreadable entry's reason. */
	review(root: string, name: string, text: string | Uint8Array, unreadable = false): this {
		let files = this.reviews.get(root);
		if (files === undefined) {
			files = new Map();
			this.reviews.set(root, files);
		}
		files.set(
			name,
			unreadable ? (text as string) : typeof text === "string" ? encoder.encode(text) : text,
		);
		return this;
	}

	/** The bytes of a review file, as written now. */
	reviewText(root: string, name: string): string {
		const bytes = this.reviews.get(root)?.get(name);
		if (bytes === undefined || typeof bytes === "string") throw new Error(`no review file ${name}`);
		return new TextDecoder().decode(bytes);
	}

	async listReviewFiles(root: string): Promise<IssueFolderRead> {
		const reason = this.unlistableReviews.get(root);
		if (reason !== undefined) return { kind: "unreadable", message: reason };
		return { kind: "read", names: [...(this.reviews.get(root)?.keys() ?? [])].sort() };
	}

	async readReviewFile(root: string, name: string): Promise<SourceRead> {
		const entry = this.reviews.get(root)?.get(name);
		if (entry === undefined) return { kind: "missing" };
		if (typeof entry === "string") return { kind: "unreadable", message: entry };
		return { kind: "read", source: parseSource(entry), modifiedAt: MEMORY_MTIME };
	}

	async stampReviewFiles(root: string): Promise<IssueStampsRead> {
		const reason = this.unlistableReviews.get(root);
		if (reason !== undefined) return { kind: "unreadable", message: reason };
		const files = [...(this.reviews.get(root) ?? new Map<string, Uint8Array | string>())]
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([name, entry]) => ({
				name,
				stamp: typeof entry === "string" ? `unreadable:${entry}` : stampOf(entry),
			}));
		return { kind: "read", files };
	}

	async createReviewFile(
		root: string,
		name: string,
		file: NewIssueFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite> {
		const bytes = bytesOf(file);
		await this.begin(journal, {
			file: name,
			newRevision: revisionOf(bytes),
			temps: [`.${name}.1.0000000a.tmp`, `.${name}.1.0000000b.tmp`],
			edited: keysOf(file),
			body: null,
			text: { path: `.shipfr/reviews/${name}`, before: null, after: bytes },
		});
		await this.duringReviewCreate?.(root, name);
		this.beforeCreate?.(`.shipfr/reviews/${name}`);
		if (this.reviews.get(root)?.has(name) === true) return { kind: "exists" };
		this.reviewWrites.push({ name, locked: (this.locks?.held.size ?? 0) > 0 });
		this.review(root, name, bytes);
		return { kind: "created", revision: revisionOf(bytes) };
	}

	async settleReviewWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void> {
		this.settled.push({ root, file: write.file, temps: write.temps, direction });
		for (const temp of write.temps) this.temps.delete(`${root}\0reviews/${temp}`);
	}

	/** Takes the review back when a temporary file left by its write (in `temps`, as `reviews/<name>`) holds its bytes. */
	async undoReviewWrite(root: string, write: Pick<WritePlan, "file" | "temps">): Promise<void> {
		this.undoneReviews.push({ root, file: write.file, temps: write.temps });
		const placed = this.reviews.get(root)?.get(write.file);
		const own = write.temps.map((temp) => this.temps.get(`${root}\0reviews/${temp}`));
		if (
			placed instanceof Uint8Array &&
			own.some((bytes) => bytes !== undefined && Buffer.from(bytes).equals(Buffer.from(placed)))
		) {
			this.reviews.get(root)?.delete(write.file);
		}
		for (const temp of write.temps) this.temps.delete(`${root}\0reviews/${temp}`);
	}

	/** Evidence files by project root, then file name (ADR 0026). */
	readonly evidence = new Map<string, Map<string, Uint8Array | string>>();
	/** Every evidence record created, in order, with whether the project lock was held. */
	readonly evidenceWrites: { name: string; locked: boolean }[] = [];
	/** Runs between an evidence create's journal entry and its write, as another writer without the lock would. */
	duringEvidenceCreate: ((root: string, name: string) => Promise<void> | void) | undefined;
	/** An evidence folder that can't be listed, by root, and why. */
	readonly unlistableEvidence = new Map<string, string>();

	/** Puts an evidence file in place, as a person would; a string that isn't bytes is an unreadable entry's reason. */
	evidenceFile(root: string, name: string, text: string | Uint8Array, unreadable = false): this {
		let files = this.evidence.get(root);
		if (files === undefined) {
			files = new Map();
			this.evidence.set(root, files);
		}
		files.set(
			name,
			unreadable ? (text as string) : typeof text === "string" ? encoder.encode(text) : text,
		);
		return this;
	}

	/** The bytes of an evidence file, as written now. */
	evidenceText(root: string, name: string): string {
		const bytes = this.evidence.get(root)?.get(name);
		if (bytes === undefined || typeof bytes === "string")
			throw new Error(`no evidence file ${name}`);
		return new TextDecoder().decode(bytes);
	}

	async listEvidenceFiles(root: string): Promise<IssueFolderRead> {
		const reason = this.unlistableEvidence.get(root);
		if (reason !== undefined) return { kind: "unreadable", message: reason };
		return { kind: "read", names: [...(this.evidence.get(root)?.keys() ?? [])].sort() };
	}

	async readEvidenceFile(root: string, name: string): Promise<SourceRead> {
		const entry = this.evidence.get(root)?.get(name);
		if (entry === undefined) return { kind: "missing" };
		if (typeof entry === "string") return { kind: "unreadable", message: entry };
		return { kind: "read", source: parseSource(entry), modifiedAt: MEMORY_MTIME };
	}

	async stampEvidenceFiles(root: string): Promise<IssueStampsRead> {
		const reason = this.unlistableEvidence.get(root);
		if (reason !== undefined) return { kind: "unreadable", message: reason };
		const files = [...(this.evidence.get(root) ?? new Map<string, Uint8Array | string>())]
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([name, entry]) => ({
				name,
				stamp: typeof entry === "string" ? `unreadable:${entry}` : stampOf(entry),
			}));
		return { kind: "read", files };
	}

	async createEvidenceFile(
		root: string,
		name: string,
		file: NewIssueFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite> {
		const bytes = bytesOf(file);
		await this.begin(journal, {
			file: name,
			newRevision: revisionOf(bytes),
			temps: [`.${name}.1.0000000a.tmp`, `.${name}.1.0000000b.tmp`],
			edited: keysOf(file),
			body: null,
			text: { path: `.shipfr/evidence/${name}`, before: null, after: bytes },
		});
		await this.duringEvidenceCreate?.(root, name);
		this.beforeCreate?.(`.shipfr/evidence/${name}`);
		if (this.evidence.get(root)?.has(name) === true) return { kind: "exists" };
		this.evidenceWrites.push({ name, locked: (this.locks?.held.size ?? 0) > 0 });
		this.evidenceFile(root, name, bytes);
		return { kind: "created", revision: revisionOf(bytes) };
	}

	async settleEvidenceWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void> {
		this.settled.push({ root, file: write.file, temps: write.temps, direction });
	}

	/** Request and resolution files by project root, then file name (ADR 0029). */
	readonly requests = new Map<string, Map<string, Uint8Array | string>>();
	/** Every request or resolution created, in order, with whether the project lock was held. */
	readonly requestWrites: { name: string; locked: boolean }[] = [];
	/** Runs between a request create's journal entry and its write, as another writer without the lock would. */
	duringRequestCreate: ((root: string, name: string) => Promise<void> | void) | undefined;
	/** A request folder that can't be listed, by root, and why. */
	readonly unlistableRequests = new Map<string, string>();

	/** Puts a request or resolution file in place, as a person would; a string that isn't bytes is an unreadable entry's reason. */
	requestFile(root: string, name: string, text: string | Uint8Array, unreadable = false): this {
		let files = this.requests.get(root);
		if (files === undefined) {
			files = new Map();
			this.requests.set(root, files);
		}
		files.set(
			name,
			unreadable ? (text as string) : typeof text === "string" ? encoder.encode(text) : text,
		);
		return this;
	}

	/** The bytes of a request or resolution file, as written now. */
	requestText(root: string, name: string): string {
		const bytes = this.requests.get(root)?.get(name);
		if (bytes === undefined || typeof bytes === "string")
			throw new Error(`no request file ${name}`);
		return new TextDecoder().decode(bytes);
	}

	async listRequestFiles(root: string): Promise<IssueFolderRead> {
		const reason = this.unlistableRequests.get(root);
		if (reason !== undefined) return { kind: "unreadable", message: reason };
		return { kind: "read", names: [...(this.requests.get(root)?.keys() ?? [])].sort() };
	}

	async stampRequestFiles(root: string): Promise<IssueStampsRead> {
		const reason = this.unlistableRequests.get(root);
		if (reason !== undefined) return { kind: "unreadable", message: reason };
		const files = [...(this.requests.get(root) ?? new Map<string, Uint8Array | string>())]
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([name, entry]) => ({
				name,
				stamp: typeof entry === "string" ? `unreadable:${entry}` : stampOf(entry),
			}));
		return { kind: "read", files };
	}

	async readRequestFile(root: string, name: string): Promise<SourceRead> {
		const entry = this.requests.get(root)?.get(name);
		if (entry === undefined) return { kind: "missing" };
		if (typeof entry === "string") return { kind: "unreadable", message: entry };
		return { kind: "read", source: parseSource(entry), modifiedAt: MEMORY_MTIME, bytes: entry };
	}

	async createRequestFile(
		root: string,
		name: string,
		file: NewIssueFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite> {
		const bytes = bytesOf(file);
		await this.begin(journal, {
			file: name,
			newRevision: revisionOf(bytes),
			temps: [`.${name}.1.0000000a.tmp`, `.${name}.1.0000000b.tmp`],
			edited: keysOf(file),
			body: null,
			text: { path: `.shipfr/requests/${name}`, before: null, after: bytes },
		});
		await this.duringRequestCreate?.(root, name);
		this.beforeCreate?.(`.shipfr/requests/${name}`);
		if (this.requests.get(root)?.has(name) === true) return { kind: "exists" };
		this.requestWrites.push({ name, locked: (this.locks?.held.size ?? 0) > 0 });
		this.requestFile(root, name, bytes);
		return { kind: "created", revision: revisionOf(bytes) };
	}

	async settleRequestWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void> {
		this.settled.push({ root, file: write.file, temps: write.temps, direction });
	}

	/** Control and acknowledgement files by project root, then file name (ADR 0030). */
	readonly controls = new Map<string, Map<string, Uint8Array | string>>();
	/** Every control or acknowledgement created, in order, with whether the project lock was held. */
	readonly controlWrites: { name: string; locked: boolean }[] = [];
	/** Runs between a control create's journal entry and its write, as another writer without the lock would. */
	duringControlCreate: ((root: string, name: string) => Promise<void> | void) | undefined;
	/** A control folder that can't be listed, by root, and why. */
	readonly unlistableControls = new Map<string, string>();

	/** Puts a control or acknowledgement file in place, as a person would; a string that isn't bytes is an unreadable entry's reason. */
	controlFile(root: string, name: string, text: string | Uint8Array, unreadable = false): this {
		let files = this.controls.get(root);
		if (files === undefined) {
			files = new Map();
			this.controls.set(root, files);
		}
		files.set(
			name,
			unreadable ? (text as string) : typeof text === "string" ? encoder.encode(text) : text,
		);
		return this;
	}

	/** The bytes of a control or acknowledgement file, as written now. */
	controlText(root: string, name: string): string {
		const bytes = this.controls.get(root)?.get(name);
		if (bytes === undefined || typeof bytes === "string")
			throw new Error(`no control file ${name}`);
		return new TextDecoder().decode(bytes);
	}

	async listControlFiles(root: string): Promise<IssueFolderRead> {
		const reason = this.unlistableControls.get(root);
		if (reason !== undefined) return { kind: "unreadable", message: reason };
		return { kind: "read", names: [...(this.controls.get(root)?.keys() ?? [])].sort() };
	}

	async stampControlFiles(root: string): Promise<IssueStampsRead> {
		const reason = this.unlistableControls.get(root);
		if (reason !== undefined) return { kind: "unreadable", message: reason };
		const files = [...(this.controls.get(root) ?? new Map<string, Uint8Array | string>())]
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([name, entry]) => ({
				name,
				stamp: typeof entry === "string" ? `unreadable:${entry}` : stampOf(entry),
			}));
		return { kind: "read", files };
	}

	async readControlFile(root: string, name: string): Promise<SourceRead> {
		const entry = this.controls.get(root)?.get(name);
		if (entry === undefined) return { kind: "missing" };
		if (typeof entry === "string") return { kind: "unreadable", message: entry };
		return { kind: "read", source: parseSource(entry), modifiedAt: MEMORY_MTIME };
	}

	async createControlFile(
		root: string,
		name: string,
		file: NewIssueFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite> {
		const bytes = bytesOf(file);
		await this.begin(journal, {
			file: name,
			newRevision: revisionOf(bytes),
			temps: [`.${name}.1.0000000a.tmp`, `.${name}.1.0000000b.tmp`],
			edited: keysOf(file),
			body: null,
			text: { path: `.shipfr/controls/${name}`, before: null, after: bytes },
		});
		await this.duringControlCreate?.(root, name);
		this.beforeCreate?.(`.shipfr/controls/${name}`);
		if (this.controls.get(root)?.has(name) === true) return { kind: "exists" };
		this.controlWrites.push({ name, locked: (this.locks?.held.size ?? 0) > 0 });
		this.controlFile(root, name, bytes);
		return { kind: "created", revision: revisionOf(bytes) };
	}

	async settleControlWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void> {
		this.settled.push({ root, file: write.file, temps: write.temps, direction });
	}

	/** Git link files by project root, then file name (ADR 0028). */
	readonly gitLinks = new Map<string, Map<string, Uint8Array | string>>();
	/** Every Git link created, in order, with whether the project lock was held. */
	readonly gitLinkWrites: { name: string; locked: boolean }[] = [];
	/** Runs between a Git link create's journal entry and its write, as another writer without the lock would. */
	duringGitLinkCreate: ((root: string, name: string) => Promise<void> | void) | undefined;
	/** A Git link folder that can't be listed, by root, and why. */
	readonly unlistableGitLinks = new Map<string, string>();

	/** Puts a Git link file in place, as a person would; a string that isn't bytes is an unreadable entry's reason. */
	gitLink(root: string, name: string, text: string | Uint8Array, unreadable = false): this {
		let files = this.gitLinks.get(root);
		if (files === undefined) {
			files = new Map();
			this.gitLinks.set(root, files);
		}
		files.set(
			name,
			unreadable ? (text as string) : typeof text === "string" ? encoder.encode(text) : text,
		);
		return this;
	}

	/** The bytes of a Git link file, as written now. */
	gitLinkText(root: string, name: string): string {
		const bytes = this.gitLinks.get(root)?.get(name);
		if (bytes === undefined || typeof bytes === "string")
			throw new Error(`no Git link file ${name}`);
		return new TextDecoder().decode(bytes);
	}

	async listGitLinkFiles(root: string): Promise<IssueFolderRead> {
		const reason = this.unlistableGitLinks.get(root);
		if (reason !== undefined) return { kind: "unreadable", message: reason };
		return { kind: "read", names: [...(this.gitLinks.get(root)?.keys() ?? [])].sort() };
	}

	async stampGitLinkFiles(root: string): Promise<IssueStampsRead> {
		const reason = this.unlistableGitLinks.get(root);
		if (reason !== undefined) return { kind: "unreadable", message: reason };
		const files = [...(this.gitLinks.get(root) ?? new Map<string, Uint8Array | string>())]
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([name, entry]) => ({
				name,
				stamp: typeof entry === "string" ? `unreadable:${entry}` : stampOf(entry),
			}));
		return { kind: "read", files };
	}

	async readGitLinkFile(root: string, name: string): Promise<SourceRead> {
		const entry = this.gitLinks.get(root)?.get(name);
		if (entry === undefined) return { kind: "missing" };
		if (typeof entry === "string") return { kind: "unreadable", message: entry };
		return { kind: "read", source: parseSource(entry), modifiedAt: MEMORY_MTIME };
	}

	async createGitLinkFile(
		root: string,
		name: string,
		file: NewIssueFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite> {
		const bytes = bytesOf(file);
		await this.begin(journal, {
			file: name,
			newRevision: revisionOf(bytes),
			temps: [`.${name}.1.0000000a.tmp`, `.${name}.1.0000000b.tmp`],
			edited: keysOf(file),
			body: null,
			text: { path: `.shipfr/git-links/${name}`, before: null, after: bytes },
		});
		await this.duringGitLinkCreate?.(root, name);
		this.beforeCreate?.(`.shipfr/git-links/${name}`);
		if (this.gitLinks.get(root)?.has(name) === true) return { kind: "exists" };
		this.gitLinkWrites.push({ name, locked: (this.locks?.held.size ?? 0) > 0 });
		this.gitLink(root, name, bytes);
		return { kind: "created", revision: revisionOf(bytes) };
	}

	async settleGitLinkWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void> {
		this.settled.push({ root, file: write.file, temps: write.temps, direction });
	}

	/** Milestone files by project root, then name (ADR 0017). */
	readonly milestones = new Map<string, Map<string, Uint8Array>>();
	readonly milestoneWrites: { name: string; kind: "create" | "edit"; locked: boolean }[] = [];

	/** Puts a milestone file in place, as a person would. */
	milestone(root: string, name: string, text: string | Uint8Array): this {
		let files = this.milestones.get(root);
		if (files === undefined) {
			files = new Map();
			this.milestones.set(root, files);
		}
		files.set(name, typeof text === "string" ? encoder.encode(text) : text);
		return this;
	}

	/** The bytes of a milestone file, as written now. */
	milestoneText(root: string, name: string): string {
		const bytes = this.milestones.get(root)?.get(name);
		if (bytes === undefined) throw new Error(`no milestone file ${name}`);
		return new TextDecoder().decode(bytes);
	}

	async listMilestoneFiles(root: string): Promise<IssueFolderRead> {
		return { kind: "read", names: [...(this.milestones.get(root)?.keys() ?? [])].sort() };
	}

	async readMilestoneFile(root: string, name: string): Promise<SourceRead> {
		const bytes = this.milestones.get(root)?.get(name);
		if (bytes === undefined) return { kind: "missing" };
		return { kind: "read", source: parseSource(bytes), modifiedAt: MEMORY_MTIME };
	}

	async createMilestoneFile(
		root: string,
		name: string,
		file: NewIssueFile | PreparedFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite> {
		const bytes = bytesOf(file);
		await this.begin(journal, {
			file: name,
			newRevision: revisionOf(bytes),
			temps: [`.${name}.1.0000000a.tmp`, `.${name}.1.0000000b.tmp`],
			edited: keysOf(file),
			body: null,
			text: { path: `.shipfr/milestones/${name}`, before: null, after: bytes },
		});
		this.beforeCreate?.(`.shipfr/milestones/${name}`);
		if (this.milestones.get(root)?.has(name) === true) return { kind: "exists" };
		this.milestoneWrites.push({ name, kind: "create", locked: (this.locks?.held.size ?? 0) > 0 });
		this.milestone(root, name, bytes);
		return { kind: "created", revision: revisionOf(bytes) };
	}

	async editMilestoneFields(
		root: string,
		name: string,
		edit: FieldsEdit,
		journal?: WriteJournal,
	): Promise<IssueWrite> {
		const current = this.milestones.get(root)?.get(name);
		if (current === undefined) return { kind: "missing" };
		const result = editSource(current, edit);
		if (!result.ok) {
			const { error } = result;
			if (error.code === "conflict.stale_revision") {
				return { kind: "stale", currentRevision: error.currentRevision };
			}
			if (error.code === "invalid_input") throw new Error(error.message);
			return { kind: "refused", diagnostics: error.diagnostics };
		}
		if (result.change === "unchanged") return { kind: "unchanged" };
		await this.begin(journal, {
			file: name,
			newRevision: result.revision,
			temps: [`.${name}.1.0000000a.tmp`],
			edited: result.edited.map(({ key }) => key),
			body: result.body,
			text: { path: `.shipfr/milestones/${name}`, before: current, after: result.bytes },
		});
		this.milestoneWrites.push({ name, kind: "edit", locked: (this.locks?.held.size ?? 0) > 0 });
		this.milestone(root, name, result.bytes);
		return {
			kind: "written",
			revision: result.revision,
			edited: result.edited.map(({ key }) => key),
			body: result.body,
			modifiedAt: MEMORY_WRITTEN_MTIME,
		};
	}

	async settleMilestoneWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void> {
		this.settled.push({ root, file: write.file, temps: write.temps, direction });
	}

	/** Epic files by project root, then name (ADR 0031). */
	readonly epics = new Map<string, Map<string, Uint8Array>>();
	readonly epicWrites: { name: string; kind: "create" | "edit"; locked: boolean }[] = [];

	/** Puts an epic file in place, as a person would. */
	epic(root: string, name: string, text: string | Uint8Array): this {
		let files = this.epics.get(root);
		if (files === undefined) {
			files = new Map();
			this.epics.set(root, files);
		}
		files.set(name, typeof text === "string" ? encoder.encode(text) : text);
		return this;
	}

	/** The bytes of an epic file, as written now. */
	epicText(root: string, name: string): string {
		const bytes = this.epics.get(root)?.get(name);
		if (bytes === undefined) throw new Error(`no epic file ${name}`);
		return new TextDecoder().decode(bytes);
	}

	async listEpicFiles(root: string): Promise<IssueFolderRead> {
		return { kind: "read", names: [...(this.epics.get(root)?.keys() ?? [])].sort() };
	}

	async readEpicFile(root: string, name: string): Promise<SourceRead> {
		const bytes = this.epics.get(root)?.get(name);
		if (bytes === undefined) return { kind: "missing" };
		return { kind: "read", source: parseSource(bytes), modifiedAt: MEMORY_MTIME };
	}

	async createEpicFile(
		root: string,
		name: string,
		file: NewIssueFile | PreparedFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite> {
		const bytes = bytesOf(file);
		await this.begin(journal, {
			file: name,
			newRevision: revisionOf(bytes),
			temps: [`.${name}.1.0000000a.tmp`, `.${name}.1.0000000b.tmp`],
			edited: keysOf(file),
			body: null,
			text: { path: `.shipfr/epics/${name}`, before: null, after: bytes },
		});
		this.beforeCreate?.(`.shipfr/epics/${name}`);
		if (this.epics.get(root)?.has(name) === true) return { kind: "exists" };
		this.epicWrites.push({ name, kind: "create", locked: (this.locks?.held.size ?? 0) > 0 });
		this.epic(root, name, bytes);
		return { kind: "created", revision: revisionOf(bytes) };
	}

	async editEpicFields(
		root: string,
		name: string,
		edit: FieldsEdit,
		journal?: WriteJournal,
	): Promise<IssueWrite> {
		const current = this.epics.get(root)?.get(name);
		if (current === undefined) return { kind: "missing" };
		const result = editSource(current, edit);
		if (!result.ok) {
			const { error } = result;
			if (error.code === "conflict.stale_revision") {
				return { kind: "stale", currentRevision: error.currentRevision };
			}
			if (error.code === "invalid_input") throw new Error(error.message);
			return { kind: "refused", diagnostics: error.diagnostics };
		}
		if (result.change === "unchanged") return { kind: "unchanged" };
		await this.begin(journal, {
			file: name,
			newRevision: result.revision,
			temps: [`.${name}.1.0000000a.tmp`],
			edited: result.edited.map(({ key }) => key),
			body: result.body,
			text: { path: `.shipfr/epics/${name}`, before: current, after: result.bytes },
		});
		this.epicWrites.push({ name, kind: "edit", locked: (this.locks?.held.size ?? 0) > 0 });
		this.epic(root, name, result.bytes);
		return {
			kind: "written",
			revision: result.revision,
			edited: result.edited.map(({ key }) => key),
			body: result.body,
			modifiedAt: MEMORY_WRITTEN_MTIME,
		};
	}

	async settleEpicWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void> {
		this.settled.push({ root, file: write.file, temps: write.temps, direction });
	}

	/** Saved view files by project root, then name (ADR 0031). */
	readonly views = new Map<string, Map<string, Uint8Array>>();
	readonly viewWrites: { name: string; kind: "create" | "edit" | "remove"; locked: boolean }[] = [];
	/** Runs just before a view file is removed, as an editor changing it at that moment would. */
	beforeViewRemove?: (root: string, name: string) => void;

	/** Puts a view file in place, as a person would. */
	view(root: string, name: string, text: string | Uint8Array): this {
		let files = this.views.get(root);
		if (files === undefined) {
			files = new Map();
			this.views.set(root, files);
		}
		files.set(name, typeof text === "string" ? encoder.encode(text) : text);
		return this;
	}

	/** The bytes of a view file, as written now. */
	viewText(root: string, name: string): string {
		const bytes = this.views.get(root)?.get(name);
		if (bytes === undefined) throw new Error(`no view file ${name}`);
		return new TextDecoder().decode(bytes);
	}

	async listViewFiles(root: string): Promise<IssueFolderRead> {
		return { kind: "read", names: [...(this.views.get(root)?.keys() ?? [])].sort() };
	}

	async readViewFile(root: string, name: string): Promise<SourceRead> {
		const bytes = this.views.get(root)?.get(name);
		if (bytes === undefined) return { kind: "missing" };
		return { kind: "read", source: parseSource(bytes), modifiedAt: MEMORY_MTIME };
	}

	async createViewFile(
		root: string,
		name: string,
		file: NewIssueFile | PreparedFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite> {
		const bytes = bytesOf(file);
		await this.begin(journal, {
			file: name,
			newRevision: revisionOf(bytes),
			temps: [`.${name}.1.0000000a.tmp`, `.${name}.1.0000000b.tmp`],
			edited: keysOf(file),
			body: null,
			text: { path: `.shipfr/views/${name}`, before: null, after: bytes },
		});
		this.beforeCreate?.(`.shipfr/views/${name}`);
		if (this.views.get(root)?.has(name) === true) return { kind: "exists" };
		this.viewWrites.push({ name, kind: "create", locked: (this.locks?.held.size ?? 0) > 0 });
		this.view(root, name, bytes);
		return { kind: "created", revision: revisionOf(bytes) };
	}

	async editViewFields(
		root: string,
		name: string,
		edit: FieldsEdit,
		journal?: WriteJournal,
	): Promise<IssueWrite> {
		const current = this.views.get(root)?.get(name);
		if (current === undefined) return { kind: "missing" };
		const result = editSource(current, edit);
		if (!result.ok) {
			const { error } = result;
			if (error.code === "conflict.stale_revision") {
				return { kind: "stale", currentRevision: error.currentRevision };
			}
			if (error.code === "invalid_input") throw new Error(error.message);
			return { kind: "refused", diagnostics: error.diagnostics };
		}
		if (result.change === "unchanged") return { kind: "unchanged" };
		await this.begin(journal, {
			file: name,
			newRevision: result.revision,
			temps: [`.${name}.1.0000000a.tmp`],
			edited: result.edited.map(({ key }) => key),
			body: result.body,
			text: { path: `.shipfr/views/${name}`, before: current, after: result.bytes },
		});
		this.viewWrites.push({ name, kind: "edit", locked: (this.locks?.held.size ?? 0) > 0 });
		this.view(root, name, result.bytes);
		return {
			kind: "written",
			revision: result.revision,
			edited: result.edited.map(({ key }) => key),
			body: result.body,
			modifiedAt: MEMORY_WRITTEN_MTIME,
		};
	}

	async settleViewWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void> {
		this.settled.push({ root, file: write.file, temps: write.temps, direction });
	}

	async removeViewFile(
		root: string,
		name: string,
		expectedRevision: string,
	): Promise<DocumentRemove> {
		this.beforeViewRemove?.(root, name);
		const bytes = this.views.get(root)?.get(name);
		if (bytes === undefined) return { kind: "missing" };
		const current = revisionOf(bytes);
		if (current !== expectedRevision) return { kind: "stale", currentRevision: current };
		this.viewWrites.push({ name, kind: "remove", locked: (this.locks?.held.size ?? 0) > 0 });
		this.views.get(root)?.delete(name);
		return { kind: "removed" };
	}

	/**
	 * Files `shipfr prune` moved aside (ADR 0033), by root, then the temporary name; `beforeRemovalHash` runs between the
	 * rename and the hash, so a test can change the moved file there.
	 */
	readonly asides = new Map<string, Map<string, Uint8Array>>();
	beforeRemovalHash?: (root: string, path: string, temp: string) => void;
	removals = 0;

	/** The folder map and name a prunable path names. */
	private prunable(
		root: string,
		path: string,
	): { files: Map<string, Uint8Array | string>; name: string } {
		const evidence = path.startsWith(".shipfr/evidence/");
		const name = path.slice(path.lastIndexOf("/") + 1);
		const folders = evidence ? this.evidence : this.executions;
		let files = folders.get(root) as Map<string, Uint8Array | string> | undefined;
		if (files === undefined) {
			files = new Map();
			(folders as Map<string, Map<string, Uint8Array | string>>).set(root, files);
		}
		return { files, name };
	}

	private aside(root: string): Map<string, Uint8Array> {
		let files = this.asides.get(root);
		if (files === undefined) {
			files = new Map();
			this.asides.set(root, files);
		}
		return files;
	}

	async removeRecordFile(
		root: string,
		path: string,
		expectedRevision: string,
		journal: WriteJournal,
	): Promise<RecordRemove> {
		const { files, name } = this.prunable(root, path);
		const bytes = files.get(name);
		if (bytes === undefined || typeof bytes === "string") return { kind: "gone" };
		const before = revisionOf(bytes);
		if (before !== expectedRevision)
			return { kind: "changed", currentRevision: before, keptAside: null };
		this.removals += 1;
		const temp = `.${name}.1.${String(this.removals).padStart(8, "0")}.tmp`;
		await journal.begin({
			file: path,
			newRevision: "",
			temps: [temp],
			edited: [],
			body: null,
			text: { path, before: null, after: new Uint8Array() },
		});
		files.delete(name);
		this.aside(root).set(temp, bytes);
		this.beforeRemovalHash?.(root, path, temp);
		const moved = this.aside(root).get(temp);
		if (moved === undefined) return { kind: "gone" };
		if (revisionOf(moved) !== expectedRevision) {
			if (!files.has(name)) {
				files.set(name, moved);
				this.aside(root).delete(temp);
				return { kind: "changed", currentRevision: revisionOf(moved), keptAside: null };
			}
			return { kind: "changed", currentRevision: revisionOf(moved), keptAside: temp };
		}
		this.aside(root).delete(temp);
		return { kind: "removed" };
	}

	async readRemoval(root: string, write: WriteEntry): Promise<RemovalState> {
		const { files, name } = this.prunable(root, write.file);
		const bytes = files.get(name);
		const temp = write.temps[0] === undefined ? undefined : this.aside(root).get(write.temps[0]);
		return {
			file: bytes === undefined || typeof bytes === "string" ? null : revisionOf(bytes),
			temp: temp === undefined ? null : revisionOf(temp),
		};
	}

	async dropRemovalTemp(root: string, write: WriteEntry): Promise<string | null> {
		const name = write.temps[0];
		if (name === undefined) return null;
		const temp = this.aside(root).get(name);
		if (temp === undefined) return null;
		if (revisionOf(temp) !== write.expectedRevision) return name;
		this.aside(root).delete(name);
		return null;
	}

	async listRemovalTemps(root: string): Promise<readonly string[]> {
		// The memory store keeps both folders' moved files in one map: an evidence file's under the evidence folder.
		return [...(this.asides.get(root)?.keys() ?? [])]
			.sort()
			.map((name) => `.shipfr/${/-ev\d+\.md\./.test(name) ? "evidence" : "executions"}/${name}`);
	}

	/** Cycle files by project root, then name (ADR 0031). */
	readonly cycles = new Map<string, Map<string, Uint8Array>>();
	readonly cycleWrites: { name: string; kind: "create" | "edit"; locked: boolean }[] = [];

	/** Puts a cycle file in place, as a person would. */
	cycle(root: string, name: string, text: string | Uint8Array): this {
		let files = this.cycles.get(root);
		if (files === undefined) {
			files = new Map();
			this.cycles.set(root, files);
		}
		files.set(name, typeof text === "string" ? encoder.encode(text) : text);
		return this;
	}

	/** The bytes of a cycle file, as written now. */
	cycleText(root: string, name: string): string {
		const bytes = this.cycles.get(root)?.get(name);
		if (bytes === undefined) throw new Error(`no cycle file ${name}`);
		return new TextDecoder().decode(bytes);
	}

	async listCycleFiles(root: string): Promise<IssueFolderRead> {
		return { kind: "read", names: [...(this.cycles.get(root)?.keys() ?? [])].sort() };
	}

	async readCycleFile(root: string, name: string): Promise<SourceRead> {
		const bytes = this.cycles.get(root)?.get(name);
		if (bytes === undefined) return { kind: "missing" };
		return { kind: "read", source: parseSource(bytes), modifiedAt: MEMORY_MTIME };
	}

	async createCycleFile(
		root: string,
		name: string,
		file: NewIssueFile | PreparedFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite> {
		const bytes = bytesOf(file);
		await this.begin(journal, {
			file: name,
			newRevision: revisionOf(bytes),
			temps: [`.${name}.1.0000000a.tmp`, `.${name}.1.0000000b.tmp`],
			edited: keysOf(file),
			body: null,
			text: { path: `.shipfr/cycles/${name}`, before: null, after: bytes },
		});
		this.beforeCreate?.(`.shipfr/cycles/${name}`);
		if (this.cycles.get(root)?.has(name) === true) return { kind: "exists" };
		this.cycleWrites.push({ name, kind: "create", locked: (this.locks?.held.size ?? 0) > 0 });
		this.cycle(root, name, bytes);
		return { kind: "created", revision: revisionOf(bytes) };
	}

	async editCycleFields(
		root: string,
		name: string,
		edit: FieldsEdit,
		journal?: WriteJournal,
	): Promise<IssueWrite> {
		const current = this.cycles.get(root)?.get(name);
		if (current === undefined) return { kind: "missing" };
		const result = editSource(current, edit);
		if (!result.ok) {
			const { error } = result;
			if (error.code === "conflict.stale_revision") {
				return { kind: "stale", currentRevision: error.currentRevision };
			}
			if (error.code === "invalid_input") throw new Error(error.message);
			return { kind: "refused", diagnostics: error.diagnostics };
		}
		if (result.change === "unchanged") return { kind: "unchanged" };
		await this.begin(journal, {
			file: name,
			newRevision: result.revision,
			temps: [`.${name}.1.0000000a.tmp`],
			edited: result.edited.map(({ key }) => key),
			body: result.body,
			text: { path: `.shipfr/cycles/${name}`, before: current, after: result.bytes },
		});
		this.cycleWrites.push({ name, kind: "edit", locked: (this.locks?.held.size ?? 0) > 0 });
		this.cycle(root, name, result.bytes);
		return {
			kind: "written",
			revision: result.revision,
			edited: result.edited.map(({ key }) => key),
			body: result.body,
			modifiedAt: MEMORY_WRITTEN_MTIME,
		};
	}

	async settleCycleWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void> {
		this.settled.push({ root, file: write.file, temps: write.temps, direction });
	}

	/** Release files by project root, then name (ADR 0031). */
	readonly releases = new Map<string, Map<string, Uint8Array>>();
	readonly releaseWrites: { name: string; kind: "create" | "edit"; locked: boolean }[] = [];

	/** Puts a release file in place, as a person would. */
	release(root: string, name: string, text: string | Uint8Array): this {
		let files = this.releases.get(root);
		if (files === undefined) {
			files = new Map();
			this.releases.set(root, files);
		}
		files.set(name, typeof text === "string" ? encoder.encode(text) : text);
		return this;
	}

	/** The bytes of a release file, as written now. */
	releaseText(root: string, name: string): string {
		const bytes = this.releases.get(root)?.get(name);
		if (bytes === undefined) throw new Error(`no release file ${name}`);
		return new TextDecoder().decode(bytes);
	}

	async listReleaseFiles(root: string): Promise<IssueFolderRead> {
		return { kind: "read", names: [...(this.releases.get(root)?.keys() ?? [])].sort() };
	}

	async readReleaseFile(root: string, name: string): Promise<SourceRead> {
		const bytes = this.releases.get(root)?.get(name);
		if (bytes === undefined) return { kind: "missing" };
		return { kind: "read", source: parseSource(bytes), modifiedAt: MEMORY_MTIME };
	}

	async createReleaseFile(
		root: string,
		name: string,
		file: NewIssueFile | PreparedFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite> {
		const bytes = bytesOf(file);
		await this.begin(journal, {
			file: name,
			newRevision: revisionOf(bytes),
			temps: [`.${name}.1.0000000a.tmp`, `.${name}.1.0000000b.tmp`],
			edited: keysOf(file),
			body: null,
			text: { path: `.shipfr/releases/${name}`, before: null, after: bytes },
		});
		this.beforeCreate?.(`.shipfr/releases/${name}`);
		if (this.releases.get(root)?.has(name) === true) return { kind: "exists" };
		this.releaseWrites.push({ name, kind: "create", locked: (this.locks?.held.size ?? 0) > 0 });
		this.release(root, name, bytes);
		return { kind: "created", revision: revisionOf(bytes) };
	}

	async editReleaseFields(
		root: string,
		name: string,
		edit: FieldsEdit,
		journal?: WriteJournal,
	): Promise<IssueWrite> {
		const current = this.releases.get(root)?.get(name);
		if (current === undefined) return { kind: "missing" };
		const result = editSource(current, edit);
		if (!result.ok) {
			const { error } = result;
			if (error.code === "conflict.stale_revision") {
				return { kind: "stale", currentRevision: error.currentRevision };
			}
			if (error.code === "invalid_input") throw new Error(error.message);
			return { kind: "refused", diagnostics: error.diagnostics };
		}
		if (result.change === "unchanged") return { kind: "unchanged" };
		await this.begin(journal, {
			file: name,
			newRevision: result.revision,
			temps: [`.${name}.1.0000000a.tmp`],
			edited: result.edited.map(({ key }) => key),
			body: result.body,
			text: { path: `.shipfr/releases/${name}`, before: current, after: result.bytes },
		});
		this.releaseWrites.push({ name, kind: "edit", locked: (this.locks?.held.size ?? 0) > 0 });
		this.release(root, name, result.bytes);
		return {
			kind: "written",
			revision: result.revision,
			edited: result.edited.map(({ key }) => key),
			body: result.body,
			modifiedAt: MEMORY_WRITTEN_MTIME,
		};
	}

	async settleReleaseWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void> {
		this.settled.push({ root, file: write.file, temps: write.temps, direction });
	}

	async createWorkflowFile(
		root: string,
		name: string,
		file: PreparedFile,
		journal?: WriteJournal,
	): Promise<IssueCreateWrite> {
		await this.begin(journal, {
			file: name,
			newRevision: revisionOf(file.bytes),
			temps: [`.${name}.1.0000000a.tmp`, `.${name}.1.0000000b.tmp`],
			edited: [],
			body: null,
			text: { path: `.shipfr/workflows/${name}`, before: null, after: file.bytes },
		});
		this.beforeCreate?.(`.shipfr/workflows/${name}`);
		if (this.workflows.get(root)?.has(name) === true) return { kind: "exists" };
		this.workflow(root, name, file.bytes);
		return { kind: "created", revision: revisionOf(file.bytes) };
	}

	async settleWorkflowWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void> {
		this.settled.push({ root, file: write.file, temps: write.temps, direction });
	}

	async readDescriptorBytes(root: string): Promise<Uint8Array | null> {
		return this.descriptors.get(this.real(root)) ?? null;
	}

	/**
	 * `.shipfr/` files `project upgrade` replaces, by path relative to the root: the backup's reader's map
	 * (`MemoryShipfrFiles.files`), so a replace is what the next plan reads. None: every file is missing.
	 */
	shipfrFiles: Map<string, Uint8Array | string> | undefined;
	/** Every upgrade replace that was written, in order, with whether the project lock was held. */
	readonly shipfrReplaces: { file: string; locked: boolean }[] = [];
	/** Runs in each upgrade replace after the journal recorded the plan, as if another program wrote in between. */
	beforeShipfrReplace: ((file: string) => void) | undefined;
	/**
	 * Files the store refuses to replace, by path relative to `.shipfr/`, with why (a read-only or hard-linked file):
	 * `shipfrFileRefusal` answers it, and `replaceShipfrFile` throws it as the store's refusal does.
	 */
	readonly shipfrRefused = new Map<string, string>();

	async shipfrFileRefusal(_root: string, file: string): Promise<string | null> {
		return this.shipfrRefused.get(file) ?? null;
	}

	async replaceShipfrFile(
		root: string,
		file: string,
		replace: DescriptorReplace,
		journal?: WriteJournal,
	): Promise<DescriptorWrite> {
		const path = `.shipfr/${file}`;
		const refused = this.shipfrRefused.get(file);
		if (refused !== undefined) {
			throw new PortFailure({
				code: "io.failure",
				message: `${path} ${refused}.`,
				details: { path },
			});
		}
		const bytes = this.shipfrFiles?.get(path);
		if (!(bytes instanceof Uint8Array)) return { kind: "missing" };
		const before = revisionOf(bytes);
		if (before !== replace.expectedRevision) return { kind: "stale", currentRevision: before };
		const slash = file.lastIndexOf("/");
		await this.begin(journal, {
			file,
			newRevision: revisionOf(replace.bytes),
			temps: [`${file.slice(0, slash + 1)}.${file.slice(slash + 1)}.1.0000000a.tmp`],
			edited: [],
			body: null,
			text: { path, before: bytes, after: replace.bytes },
		});
		this.beforeShipfrReplace?.(file);
		const now = this.shipfrFiles?.get(path);
		if (!(now instanceof Uint8Array)) return { kind: "missing" };
		if (revisionOf(now) !== replace.expectedRevision) {
			return { kind: "stale", currentRevision: revisionOf(now) };
		}
		this.shipfrReplaces.push({ file, locked: (this.locks?.held.size ?? 0) > 0 });
		this.shipfrFiles?.set(path, replace.bytes);
		if (file === "project.md") this.descriptors.set(this.real(root), replace.bytes);
		return { kind: "written", revision: revisionOf(replace.bytes) };
	}

	async shipfrFileRevision(_root: string, file: string): Promise<DocumentRevisionRead> {
		const bytes = this.shipfrFiles?.get(`.shipfr/${file}`);
		if (bytes === undefined) return { kind: "missing" };
		return bytes instanceof Uint8Array
			? { kind: "read", revision: revisionOf(bytes) }
			: { kind: "unreadable" };
	}

	async settleShipfrWrite(
		root: string,
		write: Pick<WritePlan, "file" | "temps">,
		direction: "back" | "forward",
	): Promise<void> {
		this.settled.push({ root, file: write.file, temps: write.temps, direction });
	}

	async replaceDescriptor(
		root: string,
		replace: DescriptorReplace,
		journal?: WriteJournal,
	): Promise<DescriptorWrite> {
		const real = this.real(root);
		const bytes = this.descriptors.get(real);
		if (bytes === undefined) return { kind: "missing" };
		const now = revisionOf(bytes);
		if (now !== replace.expectedRevision) return { kind: "stale", currentRevision: now };
		await this.begin(journal, {
			file: "project.md",
			newRevision: revisionOf(replace.bytes),
			temps: [".project.md.1.0000000a.tmp"],
			edited: [],
			body: null,
			text: { path: ".shipfr/project.md", before: bytes, after: replace.bytes },
		});
		this.beforeCreate?.(".shipfr/project.md");
		this.descriptorReplaces.push({ root, locked: (this.locks?.held.size ?? 0) > 0 });
		this.descriptors.set(real, replace.bytes);
		return { kind: "written", revision: revisionOf(replace.bytes) };
	}

	async setModifiedTimes(root: string, times: readonly ModifiedTime[]): Promise<void> {
		for (const time of times) {
			this.modifiedTimes.push(time);
			if (time.path.startsWith(".shipfr/issues/")) {
				this.modified(root, time.path.slice(".shipfr/issues/".length), time.at);
			}
		}
	}

	async discardFiles(
		root: string,
		files: readonly WrittenFile[],
		folders: readonly string[],
	): Promise<readonly string[]> {
		const kept: string[] = [];
		for (const { path, revision } of files) {
			const name = posix.basename(path);
			const folder = posix.dirname(path);
			const store =
				folder === ".shipfr/issues"
					? this.issues.get(root)
					: folder === ".shipfr/milestones"
						? this.milestones.get(root)
						: folder === ".shipfr/epics"
							? this.epics.get(root)
							: folder === ".shipfr/cycles"
								? this.cycles.get(root)
								: folder === ".shipfr/releases"
									? this.releases.get(root)
									: folder === ".shipfr/workflows"
										? this.workflows.get(root)
										: folder === ".shipfr/comments"
											? this.comments.get(root)
											: undefined;
			const key = store === undefined ? posix.join(root, path) : name;
			const now = store === undefined ? this.documents.get(key) : store.get(key);
			if (now === undefined) continue;
			if (typeof now === "string" || revisionOf(now) !== revision) {
				kept.push(path);
				continue;
			}
			if (store === undefined) this.documents.delete(key);
			else store.delete(key);
		}
		for (const folder of folders) {
			const absolute = posix.join(root, folder);
			const holds = [...this.documents.keys()].some((d) => d.startsWith(`${absolute}/`));
			if (!holds) this.folders.delete(absolute);
		}
		return kept;
	}

	async readDescriptor(root: string): Promise<SourceRead> {
		const unreadable = this.unreadableDescriptors.get(root);
		if (unreadable !== undefined) return { kind: "unreadable", message: unreadable };
		const bytes = this.descriptors.get(this.real(root));
		return bytes === undefined
			? { kind: "missing" }
			: { kind: "read", source: parseSource(bytes), modifiedAt: MEMORY_MTIME };
	}

	async createDescriptor(
		root: string,
		fields: readonly DescriptorField[],
	): Promise<"created" | "exists"> {
		if (this.descriptors.has(root)) return "exists";
		this.writes += 1;
		this.descriptors.set(root, formatNewFile(fields));
		return "created";
	}
}

export class MemoryRegistry implements Registry {
	readonly location = { dataFolder: "/data", registryPath: "/data/config.json" };
	entries: RegistryEntry[] = [];
	exists = false;
	writes = 0;
	/** The home `home set` recorded (ADR 0016). */
	home: string | undefined;
	/** For each move, whether a project lock was held. */
	readonly movedWhileLocked: boolean[] = [];
	locks: MemoryLocks | undefined;

	with(...entries: RegistryEntry[]): this {
		this.entries.push(...entries);
		this.exists = true;
		return this;
	}

	async read(): Promise<RegistrySnapshot> {
		const snapshot = { exists: this.exists, entries: [...this.entries] };
		return this.home === undefined ? snapshot : { ...snapshot, home: this.home };
	}

	async setHome(path: string): Promise<{ readonly previous: string | undefined }> {
		const previous = this.home;
		this.home = path;
		this.exists = true;
		this.writes += 1;
		return { previous };
	}

	async update(decide: (current: RegistrySnapshot) => RegistryDecision): Promise<RegistryDecision> {
		const decision = decide(await this.read());
		if (decision.kind === "add") {
			this.entries.push(decision.entry);
			this.exists = true;
			this.writes += 1;
		}
		if (decision.kind === "move") {
			this.entries = this.entries.map((e) => (e.uid === decision.entry.uid ? decision.entry : e));
			this.writes += 1;
			this.movedWhileLocked.push((this.locks?.held.size ?? 0) > 0);
		}
		if (decision.kind === "bind") {
			this.entries = this.entries.map((e) => {
				if (e.uid !== decision.entry.uid) return e;
				const { bindings: _old, ...rest } = e;
				const bindings = decision.entry.bindings ?? [];
				return bindings.length === 0 ? rest : { ...rest, bindings };
			});
			this.writes += 1;
		}
		if (decision.kind === "archive") {
			this.entries = this.entries.map((e) => {
				if (e.uid !== decision.entry.uid) return e;
				const { archived_at: _old, ...rest } = e;
				const at = decision.entry.archived_at;
				return at === undefined ? rest : { ...rest, archived_at: at };
			});
			this.writes += 1;
		}
		if (decision.kind === "unregister") {
			this.entries = this.entries.filter((e) => e.uid !== decision.entry.uid);
			this.writes += 1;
		}
		if (decision.kind === "checkouts") {
			this.entries = this.entries.map((e) => {
				if (e.uid !== decision.entry.uid) return e;
				const { checkouts: _old, ...rest } = e;
				const moved = decision.move === true ? { ...rest, path: decision.entry.path } : rest;
				const { git: _git, ...ungit } = moved;
				const placed =
					decision.move === true
						? decision.entry.git === undefined
							? ungit
							: { ...ungit, git: decision.entry.git }
						: moved;
				const checkouts = [...(decision.entry.checkouts ?? [])].sort((a, b) =>
					a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
				);
				return checkouts.length === 0 ? placed : { ...placed, checkouts };
			});
			this.writes += 1;
		}
		return decision;
	}
}

/** One work tree the fake Git knows: its root, its repository and what its HEAD is on. */
export interface MemoryWorktree {
	root: string;
	commonDir: string;
	branch: string | null;
	head: string | null;
}

/**
 * Git in memory: work trees by root. A folder inside one (the deepest) reads as that work tree; any other folder as
 * no repository, or every folder as `unavailable` when `unavailable` is set. Counts the calls.
 */
/** The user's agent profiles in memory: the same rule as the file (ADR 0014), and a count of writes. */
export class MemoryAgents implements AgentStore {
	readonly path = "/data/agents.json";
	agents: AgentProfile[] = [];
	exists = false;
	writes = 0;

	async read(): Promise<AgentsSnapshot> {
		return { exists: this.exists, agents: [...this.agents] };
	}

	async update(decide: (current: AgentsSnapshot) => AgentsDecision): Promise<AgentsDecision> {
		const decision = decide(await this.read());
		if (decision.kind === "refuse") return decision;
		this.writes += 1;
		this.exists = true;
		this.agents =
			decision.kind === "add"
				? [...this.agents, decision.agent]
				: this.agents.filter((agent) => agent.name !== decision.agent.name);
		return decision;
	}
}

/**
 * The home in memory (ADR 0016): folders by path, `/home/dana/ShipFR` by default. A project folder is made empty;
 * its descriptor goes to the content store, like any.
 */
export class MemoryHome implements HomeFolders {
	override: string | null = null;
	fallback = "/home/dana/ShipFR";
	readonly folders = new Set<string>();
	git: HomeGit = { state: "none", branch: null, uncommitted: null };

	async list(home: string): Promise<HomeListing> {
		if (!this.folders.has(home)) return { kind: "missing", real: home };
		const folders = [...this.folders]
			.filter((path) => path.startsWith(`${home}/`) && !path.slice(home.length + 1).includes("/"))
			.map((path) => path.slice(home.length + 1))
			.filter((name) => !name.startsWith("."))
			.sort();
		return { kind: "read", real: home, folders };
	}

	async status(home: string): Promise<HomeGit> {
		return this.folders.has(home) ? this.git : { state: "none", branch: null, uncommitted: null };
	}

	async locate(cwd: string, path: string): Promise<HomeTarget> {
		const absolute = path.startsWith("/") ? path : `${cwd}/${path}`;
		return { path: absolute, kind: this.folders.has(absolute) ? "folder" : "missing" };
	}

	async makeProjectFolder(
		home: string,
		folder: string,
		inside: readonly string[],
	): Promise<"created" | "exists"> {
		const root = `${home}/${folder}`;
		if (this.folders.has(root)) return "exists";
		for (const path of [home, root, ...inside.map((name) => `${root}/${name}`)])
			this.folders.add(path);
		return "created";
	}

	async discardProjectFolder(
		home: string,
		folder: string,
		inside: readonly string[],
	): Promise<void> {
		for (const name of inside) this.folders.delete(`${home}/${folder}/${name}`);
		this.folders.delete(`${home}/${folder}`);
	}
}

export class MemoryGit implements GitReader {
	readonly worktrees: MemoryWorktree[] = [];
	/** Each repository's `origin` URL, by common Git directory. */
	readonly origins = new Map<string, string>();
	unavailable: string | undefined;
	calls = 0;

	/** Adds a work tree on `branch` (a short name; null for a detached HEAD) and returns it, to switch it later. */
	add(root: string, commonDir: string, branch: string | null = "main"): MemoryWorktree {
		const tree: MemoryWorktree = {
			root,
			commonDir,
			branch: branch === null ? null : `refs/heads/${branch}`,
			head: branch === null ? "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b" : null,
		};
		this.worktrees.push(tree);
		return tree;
	}

	/** Moves a work tree's HEAD to `branch`, or detaches it (null). */
	static switch(tree: MemoryWorktree, branch: string | null): void {
		tree.branch = branch === null ? null : `refs/heads/${branch}`;
		tree.head = branch === null ? "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b" : null;
	}

	private treeOf(folder: string): MemoryWorktree | undefined {
		return this.worktrees
			.filter((t) => folder === t.root || folder.startsWith(`${t.root}/`))
			.sort((a, b) => b.root.length - a.root.length)[0];
	}

	/** Set by a test: HEAD's files can't be read, so there is no mark. */
	unmarked = false;

	async headMark(folder: string): Promise<HeadMark | null> {
		if (this.unmarked) return null;
		const tree = this.treeOf(folder);
		if (tree === undefined) return { root: null, state: "", lock: null, recent: false };
		const state = JSON.stringify([tree.commonDir, tree.branch, tree.head]);
		return { root: tree.root, state, lock: this.lock, recent: this.recent };
	}

	/** Set by a test: the lock of a Git command at work in every work tree, and whether an index was replaced just now. */
	lock: GitLock | null = null;
	recent = false;
	/** Runs when somebody waits for Git, with the patience: a test ends its Git command there, or leaves it at work. */
	onWait: (patienceMs: number) => void = () => undefined;

	async settled(folder: string, patienceMs: number): Promise<HeadMark | null> {
		const mark = await this.headMark(folder);
		if (mark === null || (mark.lock === null && !mark.recent)) return mark;
		this.onWait(patienceMs);
		this.recent = false;
		return this.headMark(folder);
	}

	async inspect(folder: string): Promise<GitRead> {
		this.calls += 1;
		if (this.unavailable !== undefined) return { kind: "unavailable", message: this.unavailable };
		const tree = this.treeOf(folder);
		if (tree === undefined) return { kind: "none" };
		return { kind: "worktree", ...tree };
	}

	async origin(folder: string): Promise<string | null> {
		const read = await this.inspect(folder);
		return read.kind === "worktree" ? (this.origins.get(read.commonDir) ?? null) : null;
	}

	/** What `checkout` answers for a folder, set by a test; otherwise its work tree's branch and HEAD, with no base. */
	readonly checkoutReads = new Map<string, CheckoutRead>();
	/** Every `checkout` call, with its base. */
	readonly checkoutCalls: { folder: string; base: string | null }[] = [];
	/** The commits each repository has, by common Git directory. */
	readonly commits = new Map<string, Extract<CommitRead, { kind: "commit" }>[]>();
	/** Every `commit` call. */
	readonly commitCalls: { folder: string; commit: string }[] = [];

	async checkout(folder: string, base: string | null): Promise<CheckoutRead> {
		this.checkoutCalls.push({ folder, base });
		const set = this.checkoutReads.get(folder);
		if (set !== undefined) return set;
		const read = await this.inspect(folder);
		if (read.kind !== "worktree") return read;
		return {
			kind: "checkout",
			commonDir: read.commonDir,
			// The main work tree, unless a test sets a read of a linked one.
			gitDir: read.commonDir,
			root: read.root,
			branch: read.branch?.replace(/^refs\/heads\//, "") ?? null,
			head: read.head ?? "4f2c9e1d0a7b3e5f60c1d2e3f4a5b6c7d8e9f001",
			origin: this.origins.get(read.commonDir) ?? null,
			base: null,
			paths: null,
			dirty: false,
		};
	}

	async commit(folder: string, commit: string): Promise<CommitRead> {
		this.commitCalls.push({ folder, commit });
		const read = await this.inspect(folder);
		if (read.kind !== "worktree") return { kind: "none" };
		const found = (this.commits.get(read.commonDir) ?? []).filter((c) =>
			c.commit.startsWith(commit),
		);
		return found.length === 1 && found[0] !== undefined ? found[0] : { kind: "none" };
	}

	/** Each repository's commits that are in each base, by common Git directory and then base name. */
	readonly ancestors = new Map<string, Map<string, string[]>>();
	/** Each repository's `origin/HEAD` as a short name, by common Git directory. */
	readonly originHeads = new Map<string, string>();
	/** What `places` answers for a folder, set by a test (a timeout, say); otherwise from `commits` and `ancestors`. */
	readonly placesReads = new Map<string, PlacesRead>();
	/** Every `places` call. */
	readonly placesCalls: { folder: string; asks: readonly PlaceAsk[] }[] = [];

	async places(folder: string, asks: readonly PlaceAsk[]): Promise<PlacesRead> {
		this.placesCalls.push({ folder, asks });
		const set = this.placesReads.get(folder);
		if (set !== undefined) return set;
		const read = await this.inspect(folder);
		if (read.kind !== "worktree") return read;
		const known = this.commits.get(read.commonDir) ?? [];
		const bases = this.ancestors.get(read.commonDir) ?? new Map<string, string[]>();
		const fallback =
			this.originHeads.get(read.commonDir) ?? read.branch?.replace(/^refs\/heads\//, "") ?? null;
		const places = asks.map((ask): Place => {
			const found = known.filter((c) => c.commit.startsWith(ask.commit));
			const commit = found.length === 1 ? found[0]?.commit : undefined;
			if (commit === undefined) return { status: "not_found" };
			const base = ask.base ?? fallback;
			if (base === null) return { status: "no_base" };
			const inBase = bases.get(base);
			if (inBase === undefined) return { status: "base_not_found", base };
			return { status: inBase.includes(commit) ? "in_base" : "not_in_base", base };
		});
		return { kind: "places", places };
	}
}

/** Project locks in memory: records which projects are held and every lock taken. */
export class MemoryLocks implements ProjectLocks {
	readonly held = new Set<string>();
	readonly taken: string[] = [];
	/** True: a second taker waits its turn, as two processes do, instead of failing the test. */
	queue = false;
	/** Runs before each lock is taken: another process's change between a command's reads and its lock. */
	beforeLock: (() => void) | undefined;
	private last: Promise<unknown> = Promise.resolve();

	async withProjectLock<T>(projectUid: string, work: () => Promise<T>): Promise<T> {
		if (this.queue) {
			const turn = this.last.then(() => this.hold(projectUid, work));
			this.last = turn.catch(() => undefined);
			return turn;
		}
		return this.hold(projectUid, work);
	}

	private async hold<T>(projectUid: string, work: () => Promise<T>): Promise<T> {
		if (this.held.has(projectUid)) throw new Error(`lock ${projectUid} taken twice`);
		this.beforeLock?.();
		this.held.add(projectUid);
		this.taken.push(projectUid);
		try {
			return await work();
		} finally {
			this.held.delete(projectUid);
		}
	}
}

/**
 * An event sink in memory: every project's change, with whether a project lock was held when it was published, and
 * apart from them each setting's change (ADR 0034), which names no project.
 */
export class MemoryEvents implements EventSink {
	readonly changes: Exclude<Change, SettingsChange>[] = [];
	readonly settings: SettingsChange[] = [];
	readonly publishedWhileLocked: boolean[] = [];
	locks: MemoryLocks | undefined;

	publish(change: Change): void {
		if (change.kind === "settings.changed") {
			this.settings.push(change);
			return;
		}
		this.changes.push(change);
		this.publishedWhileLocked.push((this.locks?.held.size ?? 0) > 0);
	}
}

/** One key's row, as `runtime.sqlite` keeps it. */
export interface MemoryReceipt {
	operation: string;
	projectUid: string;
	request: string;
	state: "pending" | "done";
	receipt: Outcome<unknown> | null;
	createdAt: string;
	/** Whether the project lock was held when the key was taken. */
	locked: boolean;
}

/** A journal entry in memory. */
export type MemoryWrite = InterruptedWrite & { locked: boolean };

/** Receipts and the write journal in memory; `failure` makes every call throw it. */
export class MemoryRuntime implements RuntimeStore {
	readonly keys = new Map<string, MemoryReceipt>();
	/** Every call, in order. */
	readonly calls: string[] = [];
	failure: Error | undefined;
	locks: MemoryLocks | undefined;

	async reserveKey(request: KeyRequest): Promise<KeyState> {
		this.calls.push(`reserve ${request.key}`);
		if (this.failure !== undefined) throw this.failure;
		const row = this.keys.get(request.key);
		if (row === undefined) {
			this.keys.set(request.key, {
				operation: request.operation,
				projectUid: request.projectUid,
				request: request.request,
				state: "pending",
				receipt: null,
				createdAt: request.now.toISOString(),
				locked: (this.locks?.held.size ?? 0) > 0,
			});
			return { kind: "new" };
		}
		if (row.request !== request.request) {
			return { kind: "reused", operation: row.operation, createdAt: row.createdAt };
		}
		if (row.state === "pending") return { kind: "pending", createdAt: row.createdAt };
		return { kind: "done", receipt: structuredClone(row.receipt) as Outcome<unknown> };
	}

	async completeKey(key: string, receipt: Outcome<unknown>): Promise<void> {
		this.calls.push(`complete ${key}`);
		if (this.failure !== undefined) throw this.failure;
		const row = this.keys.get(key);
		if (row?.state !== "pending") throw new Error(`key ${key} is not pending`);
		row.state = "done";
		row.receipt = structuredClone(receipt);
	}

	async releaseKey(key: string): Promise<void> {
		this.calls.push(`release ${key}`);
		if (this.failure !== undefined) throw this.failure;
		if (this.keys.get(key)?.state === "pending") this.keys.delete(key);
	}

	/** Journal entries by id; a test may add one as a writer that died would have left it. */
	readonly writes = new Map<string, MemoryWrite>();
	private nextWrite = 1;
	/** Thrown by `endWrite`, as a store that fails after the file was written. */
	endFailure: Error | undefined;

	/** Adds an entry as a write that stopped mid-way leaves it; returns its id. */
	interrupted(entry: WriteEntry, state: "open" | "blocked" = "open"): string {
		const id = String(this.nextWrite++);
		this.writes.set(id, {
			...structuredClone(entry),
			id,
			state,
			currentRevision: null,
			blockedAt: null,
			locked: false,
		});
		return id;
	}

	async beginWrite(entry: WriteEntry): Promise<string> {
		this.calls.push(`begin ${entry.operation} ${entry.file}`);
		if (this.failure !== undefined) throw this.failure;
		const id = this.interrupted(entry);
		const row = this.writes.get(id);
		if (row !== undefined) row.locked = (this.locks?.held.size ?? 0) > 0;
		return id;
	}

	/** The decisions given here by review UID (ADR 0026). */
	readonly decisions = new Map<string, DecisionRecord>();

	async readDecisions(key: ClaimKey): Promise<DecisionsRead> {
		this.calls.push(`read decisions ${key.issueUid}`);
		if (this.unreadable !== undefined) return { kind: "unavailable", message: this.unreadable };
		return {
			kind: "read",
			decisions: [...this.decisions.values()]
				.filter((row) => row.projectUid === key.projectUid && row.issueUid === key.issueUid)
				.map((row) => structuredClone(row))
				.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0)),
		};
	}

	/** The controls given here by UID, and the answers by theirs (ADR 0030). */
	readonly controls = new Map<string, ControlRow>();
	readonly answers = new Map<string, ControlAnswerRow>();

	private recordControl(written: WriteEnd["controlled"]): void {
		if (written === undefined) return;
		if (written.kind === "control") {
			this.controls.set(written.control.uid, structuredClone(written.control));
		} else {
			this.answers.set(written.answer.uid, structuredClone(written.answer));
		}
	}

	/** What each attempt was started with here, by its UID, and the retry it answered (ADR 0014). */
	readonly starts = new Map<string, StartWritten & { readonly retryUid: string | null }>();

	private recordStart(written: WriteEnd["started"]): void {
		if (written === undefined || this.starts.has(written.uid)) return;
		const taken = new Set([...this.starts.values()].map((one) => one.retryUid));
		const retries = [...this.controls.values()].filter(
			(row) =>
				row.projectUid === written.projectUid &&
				row.id === written.dispatchKey &&
				row.kind === "retry" &&
				!taken.has(row.uid),
		);
		const retry = retries.find((row) => row.issueUid === written.issueUid) ?? retries[0];
		this.starts.set(written.uid, { ...structuredClone(written), retryUid: retry?.uid ?? null });
	}

	private startOf(uid: string): Pick<ExecutionRecord, "started"> {
		const start = this.starts.get(uid);
		if (start === undefined) return {};
		const { actor, via, runner, dispatchKey, retryOf } = start;
		return { started: structuredClone({ actor, via, runner, dispatchKey, retryOf }) };
	}

	async readControls(key: { projectUid: string; issueUid?: string }): Promise<ControlsRead> {
		this.calls.push(`read controls ${key.issueUid ?? key.projectUid}`);
		if (this.unreadable !== undefined) return { kind: "unavailable", message: this.unreadable };
		const mine = (row: { projectUid: string; issueUid: string }): boolean =>
			row.projectUid === key.projectUid &&
			(key.issueUid === undefined || row.issueUid === key.issueUid);
		return {
			kind: "read",
			controls: structuredClone(
				[...this.controls.values()].filter(mine).map((row) => {
					const start = [...this.starts.values()].find((one) => one.retryUid === row.uid);
					const startedAs = start === undefined ? undefined : this.executions.get(start.uid)?.id;
					return { ...row, startedAs: startedAs ?? null };
				}),
			),
			answers: structuredClone([...this.answers.values()].filter(mine)),
		};
	}

	async endWrite(id: string, end: WriteEnd): Promise<void> {
		this.calls.push(`end ${id}${end.receipt === null ? "" : " with receipt"}`);
		if (this.failure !== undefined) throw this.failure;
		if (this.endFailure !== undefined) throw this.endFailure;
		if (this.writes.has(id)) {
			for (const row of end.decided ?? []) this.decisions.set(row.uid, structuredClone(row));
			this.recordControl(end.controlled);
			this.recordStart(end.started);
		}
		this.writes.delete(id);
		if (end.key === null) return;
		const row = this.keys.get(end.key);
		if (row?.state !== "pending") return;
		if (end.receipt === null) this.keys.delete(end.key);
		else {
			row.state = "done";
			row.receipt = structuredClone(end.receipt);
		}
	}

	async interruptedWrites(projectUid: string): Promise<readonly InterruptedWrite[]> {
		this.calls.push(`interrupted ${projectUid}`);
		if (this.failure !== undefined) throw this.failure;
		return [...this.writes.values()]
			.filter((write) => write.projectUid === projectUid)
			.map(({ locked: _locked, ...write }) => structuredClone(write));
	}

	async peekInterruptedWrites(projectUid: string): Promise<readonly InterruptedWrite[]> {
		this.calls.push(`peek interrupted ${projectUid}`);
		if (this.failure !== undefined) throw this.failure;
		return [...this.writes.values()]
			.filter((write) => write.projectUid === projectUid)
			.map(({ locked: _locked, ...write }) => structuredClone(write));
	}

	async openForks(folder: string): Promise<readonly InterruptedWrite[]> {
		this.calls.push(`open forks ${folder}`);
		if (this.failure !== undefined) throw this.failure;
		return [...this.writes.values()]
			.filter(
				(write) =>
					write.operation === "project.fork" &&
					write.state === "open" &&
					(write.planned as { folder?: unknown } | null)?.folder === folder,
			)
			.map(({ locked: _locked, ...write }) => structuredClone(write));
	}

	async projectsWithOpenWrites(): Promise<readonly string[]> {
		this.calls.push("open projects");
		if (this.failure !== undefined) throw this.failure;
		const uids = [...this.writes.values()]
			.filter((write) => write.state === "open")
			.map((write) => write.projectUid);
		return [...new Set(uids)].sort();
	}

	async blockWrite(id: string, currentRevision: string | null, now: Date): Promise<void> {
		this.calls.push(`block ${id}`);
		if (this.failure !== undefined) throw this.failure;
		const row = this.writes.get(id);
		if (row === undefined) return;
		this.writes.set(id, {
			...row,
			state: "blocked",
			currentRevision,
			blockedAt: now.toISOString(),
		});
	}

	async dropWrite(id: string): Promise<void> {
		this.calls.push(`drop ${id}`);
		if (this.failure !== undefined) throw this.failure;
		if (this.writes.get(id)?.state === "blocked") this.writes.delete(id);
	}

	/** Claims by `<project uid> <issue uid>`, with their holder's token (the file keeps only a digest). */
	readonly claims = new Map<string, { record: ClaimRecord; holder: string | null }>();
	/** The latest time a claim call saw. */
	highWater: string | null = null;
	/** Makes `readClaim` answer `unavailable` with this message. */
	unreadable: string | undefined;

	/** Claim epochs by project UID; none means epoch 1. */
	readonly epochs = new Map<string, ClaimEpoch>();
	/** The last generation each token was granted, by `<project uid> <issue uid> <token>`. */
	readonly holders = new Map<string, number>();

	async readClaim(key: ClaimKey, token?: string): Promise<ClaimRead> {
		this.calls.push(`read claim ${key.issueUid}`);
		if (this.unreadable !== undefined) return { kind: "unavailable", message: this.unreadable };
		const row = this.claims.get(`${key.projectUid} ${key.issueUid}`);
		return {
			kind: "read",
			record: row === undefined ? null : structuredClone(row.record),
			highWater: this.highWater,
			epoch: this.epochOf(key.projectUid).epoch,
			executions: this.executionsOf(key),
			appending: this.appendingIn(key.projectUid),
			...(token === undefined ? {} : { holds: row !== undefined && row.holder === token }),
		};
	}

	/** Execution rows by UID, with their project (ADR 0014). */
	readonly executions = new Map<string, ExecutionRecord & { projectUid: string }>();

	private executionsOf(key: ClaimKey): ExecutionRecord[] {
		return [...this.executions.values()]
			.filter((row) => row.projectUid === key.projectUid && row.issueUid === key.issueUid)
			.map(({ projectUid: _project, ...row }) => ({
				...structuredClone(row),
				...this.startOf(row.uid),
			}));
	}

	/** The open appends to execution files, by file name. */
	private appendingIn(projectUid: string): Map<string, string> {
		return new Map(
			[...this.writes.values()]
				.filter(
					(write) =>
						write.projectUid === projectUid &&
						write.state === "open" &&
						write.operation === "execution.append",
				)
				.map((write) => [write.file, write.newRevision]),
		);
	}

	async readExecutions(projectUid: string): Promise<ExecutionsRead> {
		this.calls.push(`read executions ${projectUid}`);
		if (this.unreadable !== undefined) return { kind: "unavailable", message: this.unreadable };
		const claims = new Map<string, ClaimRecord>();
		for (const [key, row] of this.claims) {
			const [project, issue] = key.split(" ");
			if (project === projectUid && issue !== undefined)
				claims.set(issue, structuredClone(row.record));
		}
		return {
			kind: "read",
			executions: [...this.executions.values()]
				.filter((row) => row.projectUid === projectUid)
				.map(({ projectUid: _project, ...row }) => ({
					...structuredClone(row),
					...this.startOf(row.uid),
				})),
			claims,
			appending: this.appendingIn(projectUid),
			highWater: this.highWater,
			epoch: this.epochOf(projectUid),
		};
	}

	async touchExecution(uid: string, at: string): Promise<void> {
		this.calls.push(`touch ${uid}`);
		const row = this.executions.get(uid);
		if (row !== undefined) this.executions.set(uid, { ...row, lastSeenAt: at });
	}

	async placeExecution(uid: string, place: ExecutionMachinePlace | null): Promise<void> {
		this.calls.push(`place ${uid}`);
		const row = this.executions.get(uid);
		if (row !== undefined && row.endedAt === null) {
			this.executions.set(uid, {
				...row,
				worktreePath: place?.worktreePath ?? null,
				commonDir: place?.commonDir ?? null,
			});
		}
	}

	/** Runner check-ins by `<project uid> <runner> <instance>` (ADR 0030). */
	readonly checkins = new Map<string, string>();

	async readRunnerCheckins(projectUid: string): Promise<RunnerCheckinsRead> {
		this.calls.push(`read checkins ${projectUid}`);
		if (this.unreadable !== undefined) return { kind: "unavailable", message: this.unreadable };
		const checkins: RunnerCheckin[] = [];
		for (const [key, seenAt] of this.checkins) {
			const [project, runner, instance] = key.split(" ");
			if (project === projectUid && runner !== undefined) {
				checkins.push({ runner, instance: instance ?? "", seenAt });
			}
		}
		return { kind: "read", checkins };
	}

	async checkInRunner(
		projectUid: string,
		runner: string,
		instance: string,
		at: string,
	): Promise<string | null> {
		this.calls.push(`check in ${runner}`);
		const key = `${projectUid} ${runner} ${instance}`;
		const before = this.checkins.get(key) ?? null;
		this.checkins.set(key, at);
		return before;
	}

	async readClaims(projectUid: string): Promise<ClaimsRead> {
		this.calls.push(`read claims ${projectUid}`);
		if (this.unreadable !== undefined) return { kind: "unavailable", message: this.unreadable };
		const records = new Map<string, ClaimRecord>();
		for (const [key, row] of this.claims) {
			const [project, issue] = key.split(" ");
			if (project === projectUid && issue !== undefined && row.record.state === "held") {
				records.set(issue, structuredClone(row.record));
			}
		}
		return {
			kind: "read",
			records,
			highWater: this.highWater,
			epoch: this.epochOf(projectUid).epoch,
		};
	}

	async readAllClaims(projectUids: readonly string[]): Promise<AllClaimsRead> {
		this.calls.push(`read all claims ${projectUids.join(",")}`);
		if (this.unreadable !== undefined) return { kind: "unavailable", message: this.unreadable };
		const projects = new Map<string, { records: Map<string, ClaimRecord>; epoch: number }>();
		for (const uid of projectUids) {
			projects.set(uid, { records: new Map(), epoch: this.epochOf(uid).epoch });
		}
		for (const [key, row] of this.claims) {
			const [project, issue] = key.split(" ");
			if (project === undefined || issue === undefined || row.record.state !== "held") continue;
			projects.get(project)?.records.set(issue, structuredClone(row.record));
		}
		return { kind: "read", projects, highWater: this.highWater };
	}

	private epochOf(projectUid: string): ClaimEpoch {
		return this.epochs.get(projectUid) ?? { epoch: 1, rotatedAt: null, reason: null, by: null };
	}

	private stateOf(key: ClaimKey, token: string | null): ClaimState {
		const row = this.claims.get(`${key.projectUid} ${key.issueUid}`);
		const held =
			token === null ? undefined : this.holders.get(`${key.projectUid} ${key.issueUid} ${token}`);
		return {
			record: row === undefined ? null : structuredClone(row.record),
			holds: row !== undefined && token !== null && row.holder === token,
			highWater: this.highWater,
			epoch: this.epochOf(key.projectUid),
			heldGeneration: held ?? null,
			executions: this.executionsOf(key),
		};
	}

	async readFence(key: ClaimKey, token: string | null): Promise<ClaimState> {
		this.calls.push(`fence ${key.issueUid}${(this.locks?.held.size ?? 0) > 0 ? " locked" : ""}`);
		if (this.failure !== undefined) throw this.failure;
		return this.stateOf(key, token);
	}

	async peekFence(key: ClaimKey, token: string | null): Promise<ClaimState> {
		this.calls.push(`peek fence ${key.issueUid}`);
		if (this.failure !== undefined) throw this.failure;
		return this.stateOf(key, token);
	}

	async rotateEpoch(projectUid: string, rotation: EpochRotationAsk): Promise<EpochRotation> {
		this.calls.push(`rotate ${projectUid} ${rotation.reason}`);
		if (this.failure !== undefined) throw this.failure;
		const before = this.epochOf(projectUid).epoch;
		let ended = 0;
		for (const [id, claim] of this.claims) {
			const { record } = claim;
			if (
				id.startsWith(`${projectUid} `) &&
				record.state === "held" &&
				record.epoch === before &&
				record.expiresAt > rotation.at
			) {
				const goesOn = (rotation.keep ?? []).some(
					({ issueUid, writeBegan }) =>
						id === `${projectUid} ${issueUid}` && record.claimedAt <= writeBegan,
				);
				if (goesOn) claim.record = { ...record, epoch: before + 1 };
				else ended += 1;
			}
		}
		this.epochs.set(projectUid, {
			epoch: before + 1,
			rotatedAt: rotation.at,
			reason: rotation.reason,
			by: rotation.by,
		});
		return { epoch: before + 1, ended };
	}

	async updateClaim<T>(
		key: ClaimKey,
		token: string | null,
		decide: (state: ClaimState) => ClaimDecision<T>,
	): Promise<T> {
		this.calls.push(`claim ${key.issueUid}`);
		if (this.failure !== undefined) throw this.failure;
		const id = `${key.projectUid} ${key.issueUid}`;
		const decision = decide(this.stateOf(key, token));
		if (decision.endLeasesAt !== null) {
			const end = decision.endLeasesAt;
			for (const claim of this.claims.values()) {
				if (claim.record.state === "held" && claim.record.expiresAt > end) {
					claim.record = { ...claim.record, expiresAt: end };
				}
			}
		}
		if (decision.put !== null && decision.grant && token !== null) {
			this.holders.set(`${id} ${token}`, decision.put.generation);
		}
		if (decision.put !== null) {
			this.claims.set(id, {
				record: structuredClone(decision.put),
				holder: decision.grant ? token : (this.claims.get(id)?.holder ?? null),
			});
		}
		const executions = decision.executions;
		if (executions !== undefined) {
			if (executions.start !== null) {
				this.executions.set(executions.start.uid, {
					...structuredClone(executions.start),
					projectUid: key.projectUid,
				});
			}
			for (const end of executions.end) {
				const row = this.executions.get(end.uid);
				if (row !== undefined && row.endedAt === null) {
					this.executions.set(end.uid, { ...row, endedAt: end.endedAt, outcome: end.outcome });
				}
			}
			for (const uid of executions.touch) {
				const row = this.executions.get(uid);
				if (row !== undefined) this.executions.set(uid, { ...row, lastSeenAt: decision.seen });
			}
			const resume = executions.resume;
			const resumed = resume === undefined ? undefined : this.executions.get(resume.uid);
			if (resume !== undefined && resumed !== undefined && resumed.endedAt === null) {
				this.executions.set(resume.uid, {
					...resumed,
					generation: resume.generation,
					agent: resume.agent,
					session: resume.session,
					lastSeenAt: decision.seen,
				});
			}
		}
		this.highWater = decision.seen;
		return decision.result;
	}
}

/** A file's stamp in memory: its bytes' revision, so any change to them changes it. */
function stampOf(bytes: Uint8Array): string {
	return revisionOf(bytes);
}

/**
 * The search index in memory. It matches as the real one does in spirit, not in ranking: every term must be a word
 * (or the start of one, for a prefix term) of the entry's text, case and accents ignored; hits come by title match,
 * then by path.
 */
export class MemoryIndex implements SearchIndex {
	readonly entries = new Map<string, Map<IndexKey, IndexEntry>>();
	readonly indexedAt = new Map<string, string>();
	/** Every open, with its options. */
	readonly opens: { rebuild: boolean; memory: boolean }[] = [];
	/** Every commit, in order. */
	readonly commits: IndexBatch[] = [];
	/** What the next file open says, and whether it falls back to memory. */
	notes: IndexNote[] = [];
	/** The commits that fail with this error, in turn, before one succeeds. */
	readonly failCommits: Error[] = [];
	inspections = 0;

	async open(options: { rebuild?: boolean; memory?: boolean } = {}): Promise<IndexSession> {
		this.opens.push({ rebuild: options.rebuild === true, memory: options.memory === true });
		const notes = options.memory === true ? [] : this.notes;
		return {
			mode: options.memory === true ? "memory" : "file",
			notes,
			stamps: async (uid) =>
				new Map([...(this.entries.get(uid) ?? new Map())].map(([key, e]) => [key, e.stamp])),
			count: async (uid) => {
				const all = [...(this.entries.get(uid)?.values() ?? [])];
				return {
					issues: all.filter((e) => e.kind === "issue").length,
					documents: all.filter((e) => e.kind === "document").length,
				};
			},
			commit: async (batch) => {
				const failure = this.failCommits.shift();
				if (failure !== undefined) throw failure;
				this.commits.push(batch);
				return this.apply(batch);
			},
		};
	}

	/** Every `issueLinks` call. */
	linkReads = 0;

	async issueLinks(uid: string): Promise<ReadonlyMap<string, IndexedIssue> | null> {
		this.linkReads += 1;
		const entries = this.entries.get(uid);
		if (entries === undefined) return null;
		return new Map(
			[...entries.values()]
				.filter((e) => e.kind === "issue")
				.map((e) => [
					e.path,
					{
						stamp: e.stamp,
						id: e.id,
						uid: e.uid,
						title: e.title,
						status: e.status,
						links: e.links,
						bodyLinks: e.bodyLinks.map((link) => link.path),
						wikiLinks: e.wikiLinks.map((link) => link.target),
						bodyLinkLines: e.bodyLinks.map((link) => link.line),
						wikiLinkLines: e.wikiLinks.map((link) => link.line),
						blockedBy: e.blockedBy,
						parentUid: e.parentUid,
					},
				]),
		);
	}

	/** Every `documentLinks` call. */
	documentLinkReads = 0;

	async documentLinks(uid: string): Promise<ReadonlyMap<string, IndexedDocument> | null> {
		this.documentLinkReads += 1;
		const entries = this.entries.get(uid);
		if (entries === undefined) return null;
		return new Map(
			[...entries.values()]
				.filter((e) => e.kind === "document")
				.map((e) => [
					e.path,
					{
						stamp: e.stamp,
						title: e.title,
						bodyLinks: e.bodyLinks.map((link) => link.path),
						wikiLinks: e.wikiLinks.map((link) => link.target),
						bodyLinkLines: e.bodyLinks.map((link) => link.line),
						wikiLinkLines: e.wikiLinks.map((link) => link.line),
					},
				]),
		);
	}

	async inspect(): Promise<IndexInspection> {
		this.inspections += 1;
		const projects = new Map(
			[...this.entries].map(([uid, entries]) => [
				uid,
				{
					stamps: new Map([...entries].map(([key, e]) => [key, e.stamp])),
					indexedAt: this.indexedAt.get(uid) ?? null,
				},
			]),
		);
		return {
			file: { path: "/data/index.sqlite", state: "ok", schema_version: 1, size: 4096 },
			fts5: true,
			projects,
		};
	}

	private apply(batch: IndexBatch): IndexAnswer | null {
		if (batch.clear === "all") {
			this.entries.clear();
			this.indexedAt.clear();
		} else {
			for (const uid of batch.clear ?? []) {
				this.entries.delete(uid);
				this.indexedAt.delete(uid);
			}
		}
		if (batch.keepOnly !== undefined) {
			for (const uid of [...this.entries.keys()]) {
				if (!batch.keepOnly.includes(uid)) this.entries.delete(uid);
			}
		}
		for (const update of batch.updates) {
			const entries = this.entries.get(update.projectUid) ?? new Map<IndexKey, IndexEntry>();
			this.entries.set(update.projectUid, entries);
			for (const { entry, expected } of update.put) {
				const key: IndexKey = `${entry.kind}:${entry.path}`;
				if ((entries.get(key)?.stamp ?? null) !== expected) continue;
				entries.set(key, entry);
			}
			for (const { key, expected } of update.drop) {
				if (entries.get(key)?.stamp === expected) entries.delete(key);
			}
			this.indexedAt.set(update.projectUid, update.indexedAt);
		}
		return batch.query === undefined ? null : this.answer(batch.query);
	}

	private answer(query: IndexQuery): IndexAnswer {
		const all = query.projectUids.flatMap((uid) =>
			[...(this.entries.get(uid)?.values() ?? [])].map((entry) => ({ uid, entry })),
		);
		const filter = query.filter;
		type Omit = "kinds" | "status" | "type" | "assignee" | "uids" | null;
		// The store's filter (SHIP-311.2): any issue filter keeps issues only; a field the file breaks is kept.
		const keeps = (
			{ uid, entry }: { uid: string; entry: IndexEntry },
			omit: Omit = null,
		): boolean => {
			if (filter === undefined) return true;
			const unread = (field: IndexFilterField): boolean => entry.unread.includes(field);
			const issueFilter =
				filter.statuses !== null ||
				filter.type !== null ||
				filter.labels.length > 0 ||
				filter.assignee !== null ||
				filter.uids !== null;
			if (filter.kinds !== null && omit !== "kinds" && !filter.kinds.includes(entry.kind))
				return false;
			if (issueFilter && entry.kind !== "issue") return false;
			if (
				filter.statuses !== null &&
				omit !== "status" &&
				entry.status !== null &&
				!unread("status") &&
				!filter.statuses.some(
					(each) => each.projectUid === uid && each.slugs.includes(entry.status ?? ""),
				)
			)
				return false;
			if (
				filter.type !== null &&
				omit !== "type" &&
				!unread("type") &&
				entry.issueType !== filter.type
			)
				return false;
			const labels = entry.labels.map((label) => label.toLowerCase());
			if (!unread("labels") && filter.labels.some((label) => !labels.includes(label))) return false;
			if (
				filter.assignee !== null &&
				omit !== "assignee" &&
				!unread("assignee") &&
				entry.assignee?.toLowerCase() !== filter.assignee
			)
				return false;
			if (filter.uids !== null && omit !== "uids" && !filter.uids.includes(entry.uid ?? ""))
				return false;
			return true;
		};
		const exactAll = all.filter(({ entry }) =>
			entry.kind === "issue"
				? (query.exact.idKey !== null && entry.idKey === query.exact.idKey) ||
					(query.exact.uid !== null && entry.uid === query.exact.uid)
				: entry.kind === "document" &&
					entry.path.normalize("NFC").toLowerCase() === query.exact.pathFold,
		);
		const exact = exactAll.filter((hit) => keeps(hit));
		const fold = (text: string): string =>
			text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
		const listing = query.terms.length === 0 && query.list === true;
		const textual = all.filter(
			(hit) =>
				!exactAll.includes(hit) &&
				(listing ||
					(hit.entry.searchable &&
						query.terms.length > 0 &&
						query.terms.every((term) => {
							const words = fold(Object.values(hit.entry.text).join(" ")).split(/[^\p{L}\p{N}]+/u);
							const want = fold(term.text);
							if (want.includes(" "))
								return fold(Object.values(hit.entry.text).join(" ")).includes(want);
							return words.some((word) => (term.prefix ? word.startsWith(want) : word === want));
						}))),
		);
		const matches = textual.filter((hit) => keeps(hit));
		const matched = [...textual, ...exactAll];
		const inTitle = (entry: IndexEntry): number =>
			query.terms.some((t) => fold(entry.text.title).includes(fold(t.text))) ? 0 : 1;
		const kindOrder = (entry: IndexEntry): number =>
			entry.kind === "issue" ? 0 : entry.kind === "document" ? 1 : 2;
		const by = (a: string | null, b: string | null): number =>
			a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1;
		// An archived document after the active hits of its band (ADR 0027), as the store orders them.
		const archived = (entry: IndexEntry): number => ((entry.archivedAt ?? null) === null ? 0 : 1);
		matches.sort((a, b) =>
			listing
				? kindOrder(a.entry) - kindOrder(b.entry) ||
					by(a.uid, b.uid) ||
					archived(a.entry) - archived(b.entry) ||
					by(a.entry.place, b.entry.place) ||
					by(a.entry.path, b.entry.path)
				: inTitle(a.entry) - inTitle(b.entry) ||
					archived(a.entry) - archived(b.entry) ||
					(a.entry.path < b.entry.path ? -1 : 1),
		);
		const issueOf = (uid: string, issueUid: string | null): IndexEntry | undefined =>
			issueUid === null
				? undefined
				: [...(this.entries.get(uid)?.values() ?? [])].find(
						(entry) => entry.kind === "issue" && entry.uid === issueUid,
					);
		const row = (uid: string, entry: IndexEntry, marked: boolean): IndexRow => {
			// Every term's occurrences, marked as the store's highlight() marks them (folded, so accents and case match).
			const marks = (text: string): [number, number][] =>
				query.terms
					.flatMap((term) => {
						const want = fold(term.text);
						const found: [number, number][] = [];
						for (
							let at = fold(text).indexOf(want);
							at >= 0;
							at = fold(text).indexOf(want, at + 1)
						) {
							found.push([at, at + want.length]);
						}
						return found;
					})
					.sort((a, b) => a[0] - b[0]);
			return {
				projectUid: uid,
				kind: entry.kind,
				path: entry.path,
				id: entry.id,
				uid: entry.uid,
				status: entry.status,
				mount: entry.mount,
				title: entry.title,
				archivedAt: entry.archivedAt ?? null,
				// A comment's issue as indexed now (ADR 0021), as the store's answer joins it.
				...(entry.kind === "comment"
					? {
							comment: {
								issueUid: entry.parentUid,
								issueId: issueOf(uid, entry.parentUid)?.id ?? null,
								issueTitle: issueOf(uid, entry.parentUid)?.title ?? null,
								actor: entry.actor ?? null,
								createdAt: entry.createdAt ?? null,
							},
						}
					: {}),
				matches: marked
					? {
							body: { text: entry.text.body, highlights: marks(entry.text.body) },
							title: { text: entry.text.title, highlights: marks(entry.text.title) },
						}
					: null,
				head: entry.text.body.slice(0, 400),
				headings: entry.headings,
			};
		};
		// The page is of the whole answer, exact rows first, as the store pages it.
		const from = Math.max(0, query.offset - exact.length);
		const room = query.limit - Math.max(0, Math.min(exact.length - query.offset, query.limit));
		const counts = (values: readonly (string | null)[]): IndexCount[] => {
			const tally = new Map<string, number>();
			for (const value of values) if (value !== null) tally.set(value, (tally.get(value) ?? 0) + 1);
			return [...tally]
				.map(([value, count]) => ({ value, count }))
				.sort((a, b) => b.count - a.count || (a.value < b.value ? -1 : 1));
		};
		const issues = (omit: Omit) =>
			matched.filter((hit) => hit.entry.kind === "issue" && keeps(hit, omit));
		const firstAssignee = (fold: string): string =>
			issues("assignee").find((hit) => hit.entry.assignee?.toLowerCase() === fold)?.entry
				.assignee ?? fold;
		const extras: Pick<IndexAnswer, "kinds" | "types" | "facets"> =
			filter === undefined
				? {}
				: {
						kinds: {
							issue: matched.filter((hit) => hit.entry.kind === "issue" && keeps(hit, "kinds"))
								.length,
							document: matched.filter(
								(hit) => hit.entry.kind === "document" && keeps(hit, "kinds"),
							).length,
							comment: matched.filter((hit) => hit.entry.kind === "comment" && keeps(hit, "kinds"))
								.length,
						},
						...(filter.type === null
							? {}
							: {
									types: [
										...new Set(
											all.flatMap(({ entry }) =>
												entry.kind === "issue" && entry.issueType !== null ? [entry.issueType] : [],
											),
										),
									].sort(),
								}),
						...(filter.facets === null
							? {}
							: {
									facets: {
										status: counts(issues("status").map((hit) => hit.entry.status)),
										type: counts(issues("type").map((hit) => hit.entry.issueType)),
										label: counts(
											issues(null).flatMap((hit) => [
												...new Set(hit.entry.labels.map((label) => label.toLowerCase())),
											]),
										),
										assignee: counts(
											issues("assignee").map((hit) => hit.entry.assignee?.toLowerCase() ?? null),
										).map((each) => ({ ...each, value: firstAssignee(each.value) })),
										holder: filter.facets.holders
											.map(({ name, uids }) => ({
												value: name,
												count: issues("uids").filter((hit) => uids.includes(hit.entry.uid ?? ""))
													.length,
											}))
											.filter((each) => each.count > 0)
											.sort((a, b) => b.count - a.count || (a.value < b.value ? -1 : 1)),
									},
								}),
					};
		return {
			exact: exact.map(({ uid, entry }) => row(uid, entry, false)),
			rows: matches.slice(from, from + room).map(({ uid, entry }) => row(uid, entry, !listing)),
			total: matches.length,
			...extras,
		};
	}
}

const revisionOfFiles = (files: readonly BacklogFile[]): string =>
	revisionOf(
		encoder.encode(
			files.map((file) => `${file.path}\n${new TextDecoder().decode(file.bytes)}`).join("\0"),
		),
	);

/**
 * Backlog.md folders in memory, by the path given (relative paths resolved against the base with `/`). Counts reads,
 * so a test can tell a folder was read, and never changes a file.
 */
export class MemoryBacklog implements BacklogReader {
	readonly folders = new Map<string, BacklogFile[]>();
	/** What every folder says it holds and doesn't read. */
	unread: BacklogSkippedEntry[] = [];
	reads = 0;

	async readBacklogFolder(base: string, path: string): Promise<BacklogFolderRead> {
		this.reads += 1;
		const folder = path.startsWith("/") ? path : `${base.replace(/\/$/, "")}/${path}`;
		const stored = this.folders.get(folder);
		if (stored === undefined) return { kind: "missing" };
		// Backlog.md 1.57's backlog.config.yml beside the folder is given as `../backlog.config.yml`, and wins.
		const beside = stored.some((file) => file.path === "../backlog.config.yml");
		const files = beside ? stored.filter((file) => file.path !== "config.yml") : stored;
		if (!beside && !files.some((file) => file.path === "config.yml")) {
			const root = files.find((file) => file.path === "backlog.config.yml");
			return root === undefined ? { kind: "not_backlog" } : { kind: "root", folder, config: root };
		}
		const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
		return {
			kind: "read",
			folder,
			config: beside ? "../backlog.config.yml" : "config.yml",
			files: sorted,
			skipped: [],
			unread: this.unread,
			revisionWithoutCompleted: sorted.some((file) => file.path.startsWith("completed/"))
				? revisionOfFiles(sorted.filter((file) => !file.path.startsWith("completed/")))
				: null,
			// A SHA-256 over every path and its bytes, as the store's is (not the same bytes hashed).
			revision: revisionOfFiles(sorted),
		};
	}
}

/** Bundles by their absolute path: a file's bytes; `reads` counts every read. */
export class MemoryBundles implements BundleReader {
	readonly files = new Map<string, Uint8Array>();
	/** Absolute paths `readMarkdown` finds as symbolic links: listed as skipped, never read. */
	readonly links = new Set<string>();
	reads = 0;

	async readBundle(base: string, path: string): Promise<BundleRead> {
		this.reads += 1;
		const absolute = path.startsWith("/") ? path : `${base.replace(/\/$/, "")}/${path}`;
		const bytes = this.files.get(absolute) ?? this.files.get(`${absolute}/bundle.jsonl`);
		if (bytes === undefined) return { kind: "missing" };
		const file = this.files.has(absolute) ? absolute : `${absolute}/bundle.jsonl`;
		return { kind: "read", path: file, bytes, files: 0, skipped: [], revision: revisionOf(bytes) };
	}

	/** ADR 0034: a file the map holds, or every `.md` file under a folder, sorted by path. */
	async readMarkdown(base: string, path: string): Promise<MarkdownRead> {
		this.reads += 1;
		const absolute = path.startsWith("/") ? path : `${base.replace(/\/$/, "")}/${path}`;
		const one = this.files.get(absolute);
		const name = absolute.slice(absolute.lastIndexOf("/") + 1);
		const files =
			one !== undefined
				? [{ path: name, bytes: one }]
				: [...this.files]
						.filter(
							([file]) =>
								file.startsWith(`${absolute}/`) &&
								/\.(?:md|markdown)$/i.test(file) &&
								!this.links.has(file),
						)
						.map(([file, bytes]) => ({ path: file.slice(absolute.length + 1), bytes }))
						.filter((f) => !f.path.split("/").some((part) => part.startsWith(".")))
						.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
		const under = (file: string): boolean => file.startsWith(`${absolute}/`);
		if (one === undefined && ![...this.files.keys(), ...this.links].some(under)) {
			return { kind: "missing" };
		}
		const hash = createHash("sha256");
		for (const file of files) {
			hash.update(`${file.path}\n${createHash("sha256").update(file.bytes).digest("hex")}\n`);
		}
		return {
			kind: "read",
			path: absolute,
			folder: one === undefined,
			files,
			skipped: [...this.links]
				.filter((file) => file.startsWith(`${absolute}/`))
				.map((file) => ({
					path: file.slice(absolute.length + 1),
					reason: "it is a symbolic link, which the import doesn't follow",
				}))
				.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
			revision: `sha256:${hash.digest("hex")}`,
		};
	}

	async readFile(base: string, path: string): Promise<BundleRead> {
		this.reads += 1;
		const absolute = path.startsWith("/") ? path : `${base.replace(/\/$/, "")}/${path}`;
		const bytes = this.files.get(absolute);
		if (bytes === undefined) return { kind: "missing" };
		return {
			kind: "read",
			path: absolute,
			bytes,
			files: 0,
			skipped: [],
			revision: revisionOf(bytes),
		};
	}
}

const NOW = new Date("2026-11-29T12:34:56.789Z");
export const NEW_UID = "019b3fa1-2ce8-7000-8000-0000000000aa";

export function memoryPorts(
	content = new MemoryContent(),
	registry = new MemoryRegistry(),
	locks = new MemoryLocks(),
	events = new MemoryEvents(),
	runtime = new MemoryRuntime(),
	git = new MemoryGit(),
	index = new MemoryIndex(),
	agents = new MemoryAgents(),
	home = new MemoryHome(),
	backlog = new MemoryBacklog(),
	bundle = new MemoryBundles(),
	seals = new MemorySeals(),
): Ports & {
	content: MemoryContent;
	registry: MemoryRegistry;
	agents: MemoryAgents;
	home: MemoryHome;
	git: MemoryGit;
	locks: MemoryLocks;
	events: MemoryEvents;
	runtime: MemoryRuntime;
	index: MemoryIndex;
	backlog: MemoryBacklog;
	bundle: MemoryBundles;
	seals: MemorySeals;
} {
	content.locks = locks;
	registry.locks = locks;
	events.locks = locks;
	runtime.locks = locks;
	return {
		content,
		registry,
		agents,
		home,
		git,
		locks,
		events,
		runtime,
		index,
		backlog,
		bundle,
		seals,
		clock: { now: () => NOW },
		ids: { uuid: () => NEW_UID },
	};
}

/**
 * The review key's seals in memory (ADR 0026): the key is made with the first seal (the test key, bytes 0 to 31, unless
 * `next` says otherwise); `key` may be set to null (deleted) or replaced, as a person would.
 */
export class MemorySeals implements ReviewSeals {
	key: Buffer | null = null;
	/** The key the next first seal makes. */
	next: Buffer = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
	/** Every message sealed, in order. */
	readonly sealed: string[] = [];
	/** Throws this from `seal`, as a key that can't be read or made. */
	failure: PortFailure | undefined;

	async seal(message: string): Promise<string> {
		if (this.failure !== undefined) throw this.failure;
		this.key ??= this.next;
		this.sealed.push(message);
		return sealWith(this.key, message);
	}

	async check(message: string, seal: string): Promise<SealCheck> {
		if (this.key === null) return "no_key";
		return sealWith(this.key, message) === seal ? "verified" : "bad_seal";
	}
}

/**
 * A sealed record as an earlier release wrote it for somebody else: its attribution changed and sealed again, which no
 * edit from outside can do.
 */
export async function resealedAs(
	seals: MemorySeals,
	text: string,
	by: {
		readonly actor: string;
		readonly via: string;
		readonly agent?: string;
		readonly session?: string;
	},
	message: (data: Readonly<Record<string, unknown>>, body: string) => string,
): Promise<string> {
	const lines = Object.entries(by).map(([key, one]) => `${key}: ${JSON.stringify(one)}`);
	const unsealed = text
		.replace(/^(actor|agent|via|session|seal): .*\n/gm, "")
		.replace(/^created_at: /m, `${lines.join("\n")}\ncreated_at: `);
	const read = parseSource(new TextEncoder().encode(unsealed));
	if (!read.ok) throw new Error(JSON.stringify(read.diagnostics));
	const seal = await seals.seal(message(read.data, read.body));
	return unsealed.replace(/^created_at: .*\n/m, (line) => `${line}seal: "${seal}"\n`);
}

function sealWith(key: Buffer, message: string): string {
	return `hmac-sha256:${createHmac("sha256", key).update(message, "utf8").digest("hex")}`;
}

/** A v1 descriptor; `extra` lines are added before the closing delimiter. */
export function descriptorText(
	uid: string,
	key: string,
	name: string,
	extra: readonly string[] = [],
): string {
	return [
		"---",
		"schema_version: 1",
		`uid: "${uid}"`,
		`key: "${key}"`,
		`name: "${name}"`,
		...extra,
		"---",
		"",
		`${name} overview.`,
		"",
	].join("\n");
}

export const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";
export const RESEARCH_UID = "019b3fa1-2ce8-7000-8000-000000000002";

export const uid = (n: number): string => `019b3fa1-2ce8-7000-8000-${String(n).padStart(12, "0")}`;

/**
 * For an edit that replaces a whole body or sets a section without a revision, the issue's revision as shown now
 * (ADR 0035 needs it), so a test about something else still makes the write; nothing for any other edit.
 */
export async function readFor(
	api: ShipfrApi,
	scope: Scope,
	ref: string,
	input: Omit<EditIssueInput, "scope" | "ref">,
): Promise<{ expected_revision?: string }> {
	const replaces = input.body !== undefined || input.section?.mode === "set";
	if (!replaces || input.expected_revision !== undefined) return {};
	const shown = await api.showIssue({ scope, ref });
	return shown.ok && shown.value.issue.revision !== null
		? { expected_revision: shown.value.issue.revision }
		: {};
}

/** An issue file: the seven required keys from `n`, with `changes` applied (null removes a key) and `extra` lines. */
export function issueText(
	n: number,
	changes: Record<string, string | null> = {},
	extra: readonly string[] = [],
): string {
	const keys: Record<string, string | null> = {
		schema_version: "1",
		uid: `"${uid(n)}"`,
		id: `"ATL-${n}"`,
		project_uid: `"${ATLAS_UID}"`,
		title: `"Issue ${n}"`,
		status: "todo",
		created_at: '"2026-11-29T10:00:00Z"',
		...changes,
	};
	const lines = Object.entries(keys)
		.filter((entry): entry is [string, string] => entry[1] !== null)
		.map(([key, value]) => `${key}: ${value}`);
	return ["---", ...lines, ...extra, "---", "", `Body of ${n}.`, ""].join("\n");
}

function bytesOf(file: NewIssueFile | PreparedFile): Uint8Array {
	return "bytes" in file ? file.bytes : formatNewFile(file.fields, file.body);
}

function keysOf(file: NewIssueFile | PreparedFile): string[] {
	return "bytes" in file ? [] : file.fields.map(({ key }) => key);
}
