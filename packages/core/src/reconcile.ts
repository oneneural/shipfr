import {
	type Change,
	type ChangedIssue,
	type ChangeKind,
	COMMENTS_FOLDER,
	CONTROLS_FOLDER,
	type DocumentChange,
	EVIDENCE_FOLDER,
	GIT_LINKS_FOLDER,
	type GitLinkKind,
	type ProjectDetail,
	type PullRequestState,
	REQUESTS_FOLDER,
	REVIEWS_FOLDER,
	type RecordChange,
} from "@shipfr/contracts";
import { commentViewOf, viewComment } from "./comments.ts";
import { isWithin, relativeTo } from "./doc-paths.ts";
import { collectDocuments, readDocumentRevision, resolveMounts, watchMountOf } from "./docs.ts";
import { publish } from "./events.ts";
import { exclusionsOf } from "./exclusions.ts";
import type { ProjectOwner } from "./forks.ts";
import { gitLinkTarget, viewGitLink } from "./git-links.ts";
import { viewIssue } from "./issue-view.ts";
import { emptyWhenLinkedOut } from "./link-out.ts";
import type {
	ContentReader,
	EventSink,
	ProjectLocks,
	RegistryEntry,
	RegistryReader,
	WatchMount,
} from "./ports.ts";
import {
	COMMENTS_SCOPE,
	CONTROLS_SCOPE,
	EVIDENCE_SCOPE,
	GIT_LINKS_SCOPE,
	PortFailure,
	REQUESTS_SCOPE,
	REVIEWS_SCOPE,
} from "./ports.ts";
import { DESCRIPTOR_FILE, viewProject } from "./project-view.ts";
import { readWorkflow } from "./workflow.ts";

/** What a folder linked out of the project lists. */
const NO_NAMES = { kind: "read", names: [] } as const;

/** The changes to an issue's claim, which live in the runtime store and touch no project file. */
const CLAIM_KINDS: ReadonlySet<ChangeKind> = new Set<ChangeKind>([
	"issue.claimed",
	"issue.claim_renewed",
	"issue.claim_released",
	"issue.claim_revoked",
]);

/**
 * The changes that write a file other than their issue's (a comment's, a Git link's, a review's, an evidence record's, an execution's):
 * their
 * `revision` is that file's, so it says nothing about the issue file.
 */
const OTHER_FILE_KINDS: ReadonlySet<ChangeKind> = new Set<ChangeKind>([
	"comment.added",
	"git_link.added",
	"review.added",
	"evidence.added",
	"request.created",
	"request.resolved",
	"control.created",
	"control.acknowledged",
	"execution.started",
	"execution.updated",
	"execution.ended",
]);

/** What the reconciler needs: reading the files and the registry, the project locks, and where changes go. */
export interface ReconcilerPorts {
	readonly content: ContentReader;
	readonly registry: RegistryReader;
	readonly locks: ProjectLocks;
	/** Where every change goes: the service's own (through `sink`) and those found on disk. */
	readonly events: EventSink;
	/**
	 * Gives the event loop a turn (SHIP-148.2): awaited before every `READS_PER_TURN` issue files or documents a
	 * reconcile reads, so a look at a large project never holds requests back for long. The service's resolves on a
	 * later turn of its loop; none never waits. Every read is already awaited as if it took a while, so what lands
	 * between two reads (a write through the service, an edit outside it) is handled as it always was.
	 */
	readonly pause?: () => Promise<void>;
}

/** What `ownDocuments` holds for a document ShipFR removed (a rename's old path): no revision is empty. */
const REMOVED = "";

/** How many issue files or documents a reconcile reads between two pauses: a few ms of work on a laptop. */
export const READS_PER_TURN = 100;

export interface ReconcilerOptions {
	/** Tests only: runs inside the project lock, before the changed files are read again. */
	readonly hold?: () => Promise<void>;
}

/**
 * Which files a reconcile looks at: every file, or these names (and any name that is new or gone). A name is an issue
 * file's, or `comments/<name>` for a comment file, or `comments/` for every comment file (`COMMENTS_SCOPE`); a review
 * file is `reviews/<name>`, and `reviews/` every one (`REVIEWS_SCOPE`, ADR 0026); a Git link file `git-links/<name>`,
 * and `git-links/` every one (`GIT_LINKS_SCOPE`, ADR 0028).
 */
export type ReconcileScope = "all" | readonly string[];

/** What else a reconcile looks at. */
export interface ReconcileOptions {
	/**
	 * Whether to compare the project's mounted documents too (SHIP-13.12): the walk `doc list` makes, the stats
	 * compared with what was seen, and only new and changed files read. Default: when `scope` is `all`. A baseline
	 * without them leaves them to the next reconcile, which takes them as seen, whatever it is asked.
	 */
	readonly documents?: boolean;
}

export type ReconcileResult =
	| {
			readonly kind: "reconciled";
			readonly published: number;
			/**
			 * The project's mounts to watch, when they are new to the reconciler or changed (its first reconcile, a
			 * mount or unmount, an edit of `documentation`): the watching of its folders follows them.
			 */
			readonly mounts?: readonly WatchMount[];
	  }
	/** The project lock was held too long by a writer; nothing was published, so try again. */
	| { readonly kind: "locked" }
	/** `error`: what was thrown, for the service log's funnel to say (a parser's message is left out, ADR 0033). */
	| { readonly kind: "failed"; readonly message: string; readonly error?: unknown };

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
	reconcile(
		entry: RegistryEntry,
		scope: ReconcileScope,
		options?: ReconcileOptions,
	): Promise<ReconcileResult>;
	/** Drops what was seen of a project that is no longer registered. */
	forget(projectUid: string): void;
	/** Called after the service adds or relocates a project, so the watched set can follow. */
	onProjectsChanged(listener: () => void): void;
	/** The mounts of a project to watch, as last seen; none before its first reconcile. */
	watchMounts(projectUid: string): readonly WatchMount[];
	/**
	 * Called with a project's uid after the service mounted or unmounted documents in it, so the watching asks for a
	 * reconcile and follows the new mounts it gives.
	 */
	onMountsChanged(listener: (projectUid: string) => void): void;
}

interface SeenFile {
	readonly revision: string | null;
	readonly uid: string | null;
	readonly id: string | null;
}

/**
 * A listed file of a mount, as last seen: its mount, its stamp (stats, opaque) and its revision; null when it is listed
 * but not a document (too large, not UTF-8 text).
 */
interface SeenDocument {
	readonly mount: string;
	readonly stamp: string;
	readonly revision: string | null;
}

/** What was seen of a project's mounts: the descriptor's mounts as one string, what to watch, and their files. */
interface SeenMounts {
	readonly signature: string;
	readonly watch: readonly WatchMount[];
	readonly documents: Map<string, SeenDocument>;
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
	/** Null until the descriptor was first read. */
	mounts: SeenMounts | null;
	/** The service mounted or unmounted since: read the mounts again even if the descriptor's revision is known. */
	mountsStale: boolean;
	/** What the workflow the descriptor names was when last seen (`workflowStamp`); null until first read. */
	workflow: string | null;
	/** The service changed the descriptor's `workflow` since: take the workflow as it is now as seen, unreported. */
	workflowStale: boolean;
	/** The milestone files and their revisions when last seen (`milestonesStamp`); null until first read. */
	milestones: string | null;
	/** The service wrote a milestone since (ADR 0017): take the milestone files as they are now as seen, unreported. */
	milestonesStale: boolean;
	/** The epic files and their revisions when last seen (`epicsStamp`, ADR 0031); null until first read. */
	epics: string | null;
	/** The service wrote an epic since: take the epic files as they are now as seen, unreported. */
	epicsStale: boolean;
	/** The cycle files and their revisions when last seen (`cyclesStamp`, ADR 0031); null until first read. */
	cycles: string | null;
	/** The service wrote a cycle since: take the cycle files as they are now as seen, unreported. */
	cyclesStale: boolean;
	/** The release files and their revisions when last seen (`releasesStamp`, ADR 0031); null until first read. */
	releases: string | null;
	/** The service wrote a release since: take the release files as they are now as seen, unreported. */
	releasesStale: boolean;
	/** The saved view files and their revisions when last seen (`viewsStamp`, ADR 0031); null until first read. */
	views: string | null;
	/** The service wrote a view since: take the view files as they are now as seen, unreported. */
	viewsStale: boolean;
	/**
	 * Documents the service wrote since the mounts were last compared (ADR 0017), with the revision it wrote: a
	 * document found with that revision is its own write, not reported again. A rename's old path, which it removed,
	 * holds `REMOVED`: found gone, it is not reported either.
	 */
	ownDocuments: Map<string, string>;
	/** The comment files by name in `.shipfr/comments/` (SHIP-300.5); null until first stamped. */
	comments: Map<string, SeenComment> | null;
	/** The review files by name in `.shipfr/reviews/` (ADR 0026), seen as comment files are. */
	reviews: Map<string, SeenComment> | null;
	/** The evidence files by name in `.shipfr/evidence/` (ADR 0026), seen as comment files are. */
	evidence: Map<string, SeenComment> | null;
	/** The Git link files by name in `.shipfr/git-links/` (ADR 0028), seen as comment files are. */
	gitLinks: Map<string, SeenComment> | null;
	/** The request and resolution files by name in `.shipfr/requests/` (ADR 0029), seen as comment files are. */
	requests: Map<string, SeenComment> | null;
	/** The control and acknowledgement files by name in `.shipfr/controls/` (ADR 0030), seen as comment files are. */
	controls: Map<string, SeenComment> | null;
}

/**
 * A folder of records ShipFR creates one file each and the watcher reports by name, `<scope><name>`: comments (ADR 0021),
 * reviews (ADR 0026), evidence (ADR 0026), Git links (ADR 0028), requests with their resolutions (ADR 0029) and controls
 * with their acknowledgements (ADR 0030). All are
 * seen, compared and reported alike.
 */
interface RecordFolder {
	readonly state: "comments" | "reviews" | "evidence" | "gitLinks" | "requests" | "controls";
	readonly scope: string;
	readonly folder: string;
	/** The number at the end of a record's ID, to find its issue by the ID its name starts with. */
	readonly suffix: RegExp;
	readonly changed:
		| "comment.changed"
		| "review.changed"
		| "evidence.changed"
		| "git_link.changed"
		| "request.changed"
		| "control.changed";
}

const COMMENT_RECORDS: RecordFolder = {
	state: "comments",
	scope: COMMENTS_SCOPE,
	folder: COMMENTS_FOLDER,
	suffix: /-c[0-9]+$/i,
	changed: "comment.changed",
};

const REVIEW_RECORDS: RecordFolder = {
	state: "reviews",
	scope: REVIEWS_SCOPE,
	folder: REVIEWS_FOLDER,
	suffix: /-r[0-9]+$/i,
	changed: "review.changed",
};

const EVIDENCE_RECORDS: RecordFolder = {
	state: "evidence",
	scope: EVIDENCE_SCOPE,
	folder: EVIDENCE_FOLDER,
	suffix: /-ev[0-9]+$/i,
	changed: "evidence.changed",
};

const GIT_LINK_RECORDS: RecordFolder = {
	state: "gitLinks",
	scope: GIT_LINKS_SCOPE,
	folder: GIT_LINKS_FOLDER,
	suffix: /-g[0-9]+$/i,
	changed: "git_link.changed",
};

/** A request's file is `<issue ID>-q<n>.md` and its resolution's `<issue ID>-q<n>-resolution.md` (ADR 0029). */
const REQUEST_RECORDS: RecordFolder = {
	state: "requests",
	scope: REQUESTS_SCOPE,
	folder: REQUESTS_FOLDER,
	suffix: /-q[0-9]+(-resolution)?$/i,
	changed: "request.changed",
};

/**
 * A control's file is `<execution ID>-c<n>.md` and its acknowledgement's `<control ID>-ack.md` (ADR 0030); the issue's
 * ID is what is left without `-e<n>-c<n>`.
 */
const CONTROL_RECORDS: RecordFolder = {
	state: "controls",
	scope: CONTROLS_SCOPE,
	folder: CONTROLS_FOLDER,
	suffix: /-e[0-9]+-c[0-9]+(-ack)?$/i,
	changed: "control.changed",
};

const RECORD_FOLDERS: readonly RecordFolder[] = [
	COMMENT_RECORDS,
	REVIEW_RECORDS,
	EVIDENCE_RECORDS,
	GIT_LINK_RECORDS,
	REQUEST_RECORDS,
	CONTROL_RECORDS,
];

/** The record files of each folder that may differ from what was seen, with their stamps when taken. */
type RecordCandidates = ReadonlyMap<
	RecordFolder,
	{ readonly names: ReadonlySet<string>; readonly stamps: ReadonlyMap<string, string> | null }
>;

/** A file read during a reconcile: what it is now, or gone. */
type Read = SeenFile | "gone";

/**
 * A comment, review or Git link file as read (ADR 0021, ADR 0026, ADR 0028): its revision and who it is, as far as its
 * frontmatter says.
 */
interface CommentRead {
	readonly revision: string | null;
	readonly uid: string | null;
	/** From the file name when the frontmatter has no valid one. */
	readonly id: string;
	readonly issueUid: string | null;
	/** A Git link's kind, target as shown and state, as far as its file says; absent for a comment or review. */
	readonly link?: {
		readonly kind: GitLinkKind | null;
		readonly target: string | null;
		readonly state: PullRequestState | null;
	};
}

/**
 * A comment file as last seen: its stamp (null when not known, as after ShipFR's own write) and what it held (null
 * when it was only stamped, as at the baseline, which opens no comment file).
 */
interface SeenComment {
	readonly stamp: string | null;
	readonly read: CommentRead | null;
}

export function createReconciler(
	ports: ReconcilerPorts,
	options: ReconcilerOptions = {},
): Reconciler {
	const { content, registry, locks, events } = ports;
	const pause = ports.pause ?? (() => Promise.resolve());
	const seen = new Map<string, Seen>();
	const listeners: (() => void)[] = [];
	const mountListeners: ((projectUid: string) => void)[] = [];

	const readFile = async (root: string, home: string, name: string): Promise<Read> => {
		const read = await content.readIssueFile(root, name);
		if (read.kind === "missing") return "gone";
		const { detail } = viewIssue(name, read, home);
		return { revision: detail.revision, uid: detail.uid, id: detail.id };
	};

	const readRecord = async (
		kind: RecordFolder,
		entry: RegistryEntry,
		name: string,
	): Promise<CommentRead | "gone"> => {
		if (kind === COMMENT_RECORDS) {
			const read = await content.readCommentFile(entry.path, name);
			if (read.kind === "missing") return "gone";
			const file = viewComment(name, read, identityOnly(entry));
			const view = commentViewOf(file, []);
			return { revision: file.revision, uid: file.uid, id: view.id, issueUid: file.issueUid };
		}
		if (kind === GIT_LINK_RECORDS) {
			const read = await content.readGitLinkFile(entry.path, name);
			if (read.kind === "missing") return "gone";
			const { view, issueUid } = viewGitLink(name, read, identityOnly(entry));
			return {
				revision: view.revision,
				uid: view.uid,
				id: view.id,
				issueUid,
				link: {
					kind: view.kind,
					target: view.kind === null ? null : gitLinkTarget(view),
					state: view.state,
				},
			};
		}
		// A review, evidence or request record is only told apart here, never judged: it is judged where it is shown.
		const read =
			kind === REVIEW_RECORDS
				? await content.readReviewFile(entry.path, name)
				: kind === REQUEST_RECORDS
					? await content.readRequestFile(entry.path, name)
					: kind === CONTROL_RECORDS
						? await content.readControlFile(entry.path, name)
						: await content.readEvidenceFile(entry.path, name);
		// A resolution is reported as its request's: the request's ID and UID (ADR 0029); an acknowledgement as its
		// control's (ADR 0030).
		const fileId = name.replace(/\.md$/, "");
		const ownId =
			kind === REQUEST_RECORDS
				? fileId.replace(/-resolution$/i, "")
				: kind === CONTROL_RECORDS
					? fileId.replace(/-ack$/i, "")
					: fileId;
		if (read.kind === "missing") return "gone";
		if (read.kind === "unreadable") {
			return { revision: null, uid: null, id: ownId, issueUid: null };
		}
		const data = read.source.ok ? read.source.data : {};
		const text = (key: string): string | null =>
			typeof data[key] === "string" ? (data[key] as string) : null;
		const resolution = (kind === REQUEST_RECORDS || kind === CONTROL_RECORDS) && ownId !== fileId;
		return {
			revision: read.source.revision,
			uid: resolution
				? text(kind === CONTROL_RECORDS ? "control_uid" : "request_uid")
				: text("uid"),
			id: resolution ? ownId : (text("id") ?? ownId),
			issueUid: text("issue_uid"),
		};
	};

	/** Each record file's stamp, by name; null when the folder can't be listed (a missing one lists nothing). */
	const recordStamps = async (
		kind: RecordFolder,
		root: string,
	): Promise<Map<string, string> | null> => {
		const stamps =
			kind === COMMENT_RECORDS
				? await content.stampCommentFiles(root)
				: kind === REVIEW_RECORDS
					? await content.stampReviewFiles(root)
					: kind === EVIDENCE_RECORDS
						? await content.stampEvidenceFiles(root)
						: kind === REQUEST_RECORDS
							? await content.stampRequestFiles(root)
							: kind === CONTROL_RECORDS
								? await content.stampControlFiles(root)
								: await content.stampGitLinkFiles(root);
		if (stamps.kind !== "read") return stamps.link === undefined ? null : new Map();
		return new Map(stamps.files.map((file) => [file.name, file.stamp]));
	};

	/**
	 * The record files of a folder that may differ from what was seen (SHIP-300.5): the names `scope` gives, and with
	 * every one asked for (`all`, `comments/`, `reviews/` or `git-links/`, or a project that is back), each one whose stamp differs,
	 * is new or is gone. The first look only stamps them, as seen. Reads files, never `state`'s values, except to take
	 * that first look.
	 */
	const changedRecords = async (
		kind: RecordFolder,
		entry: RegistryEntry,
		state: Seen,
		scope: ReconcileScope,
	): Promise<{ names: Set<string>; stamps: Map<string, string> | null }> => {
		const every = scope === "all" || !state.present || scope.includes(kind.scope);
		const named =
			scope === "all"
				? []
				: scope
						.filter((name) => name.startsWith(kind.scope) && name !== kind.scope)
						.map((name) => name.slice(kind.scope.length));
		const had = state[kind.state];
		if (had === null) {
			const stamps = await recordStamps(kind, entry.path);
			if (stamps !== null) state[kind.state] = seenStamps(stamps);
			return { names: new Set(), stamps: null };
		}
		const seenComments = had;
		const maybe = new Set(named);
		let stamps: Map<string, string> | null = null;
		if (every) {
			stamps = await recordStamps(kind, entry.path);
			if (stamps !== null) {
				for (const [name, stamp] of stamps) {
					if (seenComments.get(name)?.stamp !== stamp) maybe.add(name);
				}
				for (const name of seenComments.keys()) if (!stamps.has(name)) maybe.add(name);
			}
		}
		// A file seen only by its stamp is judged by it: an event for one that kept its stamp is no change.
		if (stamps === null && [...maybe].some((name) => seenComments.get(name)?.read === null)) {
			stamps = await recordStamps(kind, entry.path);
		}
		const names = new Set<string>();
		await Promise.all(
			[...maybe].map(async (name) => {
				const now = await readRecord(kind, entry, name);
				if (commentDiffers(seenComments.get(name), now, stamps?.get(name))) names.add(name);
			}),
		);
		// Stamps of files that didn't change are taken now: they need no lock, since no write is judged by them.
		if (stamps !== null) {
			for (const [name, stamp] of stamps) {
				const before = seenComments.get(name);
				if (!names.has(name) && before !== undefined && before.stamp !== stamp) {
					seenComments.set(name, { ...before, stamp });
				}
			}
		}
		return { names, stamps };
	};

	/**
	 * Which workflow the descriptor names, and its file's revision: a workflow file edited outside ShipFR changes no
	 * descriptor byte but every issue's states (ADR 0012, SHIP-272).
	 */
	const workflowStamp = async (entry: RegistryEntry): Promise<string> => {
		const workflow = await readWorkflow(content, entry);
		return JSON.stringify([workflow.setting, workflow.file, workflow.revision]);
	};

	/**
	 * Each milestone file's name and revision (ADR 0017): an outside edit to `.shipfr/milestones/` changes no issue and
	 * no descriptor byte, but what the project's milestones show (SHIP-282.11).
	 */
	const milestonesStamp = async (root: string): Promise<string> => {
		const listing = await content.listMilestoneFiles(root);
		if (listing.kind !== "read") return "unreadable";
		const reads = await Promise.all(
			listing.names.map(async (name) => {
				const read = await content.readMilestoneFile(root, name);
				return `${name}=${read.kind === "read" ? read.source.revision : read.kind}`;
			}),
		);
		return reads.sort().join("\n");
	};

	/** Each epic file's name and revision (ADR 0031), as `milestonesStamp` for `.shipfr/epics/`. */
	const epicsStamp = async (root: string): Promise<string> => {
		const listing = await content.listEpicFiles(root);
		if (listing.kind !== "read") return "unreadable";
		const reads = await Promise.all(
			listing.names.map(async (name) => {
				const read = await content.readEpicFile(root, name);
				return `${name}=${read.kind === "read" ? read.source.revision : read.kind}`;
			}),
		);
		return reads.sort().join("\n");
	};

	/** Each cycle file's name and revision (ADR 0031), likewise for `.shipfr/cycles/`. */
	const cyclesStamp = async (root: string): Promise<string> => {
		const listing = await content.listCycleFiles(root);
		if (listing.kind !== "read") return "unreadable";
		const reads = await Promise.all(
			listing.names.map(async (name) => {
				const read = await content.readCycleFile(root, name);
				return `${name}=${read.kind === "read" ? read.source.revision : read.kind}`;
			}),
		);
		return reads.sort().join("\n");
	};

	/** Each release file's name and revision (ADR 0031), as `epicsStamp` for `.shipfr/releases/`. */
	const releasesStamp = async (root: string): Promise<string> => {
		const listing = await content.listReleaseFiles(root);
		if (listing.kind !== "read") return "unreadable";
		const reads = await Promise.all(
			listing.names.map(async (name) => {
				const read = await content.readReleaseFile(root, name);
				return `${name}=${read.kind === "read" ? read.source.revision : read.kind}`;
			}),
		);
		return reads.sort().join("\n");
	};

	/** Each saved view file's name and revision (ADR 0031), as `epicsStamp` for `.shipfr/views/`. */
	const viewsStamp = async (root: string): Promise<string> => {
		const listing = await content.listViewFiles(root);
		if (listing.kind !== "read") return "unreadable";
		const reads = await Promise.all(
			listing.names.map(async (name) => {
				const read = await content.readViewFile(root, name);
				return `${name}=${read.kind === "read" ? read.source.revision : read.kind}`;
			}),
		);
		return reads.sort().join("\n");
	};

	/** Reads the files, `READS_PER_TURN` at a time, with a pause before each batch. */
	const readAll = async (
		root: string,
		home: string,
		names: Iterable<string>,
	): Promise<Map<string, Read>> => {
		const list = [...names];
		const found = new Map<string, Read>();
		for (let start = 0; start < list.length; start += READS_PER_TURN) {
			await pause();
			const batch = list.slice(start, start + READS_PER_TURN);
			const reads = await Promise.all(batch.map((name) => readFile(root, home, name)));
			for (const [i, name] of batch.entries()) found.set(name, reads[i] ?? "gone");
		}
		return found;
	};

	const baseline = async (entry: RegistryEntry, documents: boolean): Promise<ReconcileResult> => {
		const state: Seen = {
			present: false,
			descriptor: null,
			key: null,
			files: new Map(),
			touched: new Set(),
			mounts: null,
			mountsStale: false,
			workflow: null,
			workflowStale: false,
			milestones: null,
			milestonesStale: false,
			epics: null,
			epicsStale: false,
			cycles: null,
			cyclesStale: false,
			releases: null,
			releasesStale: false,
			views: null,
			viewsStale: false,
			ownDocuments: new Map(),
			comments: null,
			reviews: null,
			evidence: null,
			gitLinks: null,
			requests: null,
			controls: null,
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
			state.workflow = await workflowStamp(entry);
			state.milestones = await milestonesStamp(entry.path);
			state.epics = await epicsStamp(entry.path);
			state.cycles = await cyclesStamp(entry.path);
			state.releases = await releasesStamp(entry.path);
			state.views = await viewsStamp(entry.path);
			// Only stamped: a start opens no comment or review file (SHIP-300.5).
			for (const kind of RECORD_FOLDERS) {
				const stamps = await recordStamps(kind, entry.path);
				if (stamps !== null) state[kind.state] = seenStamps(stamps, state[kind.state]);
			}
			const listing = emptyWhenLinkedOut(await content.listIssueFiles(entry.path), NO_NAMES);
			if (listing.kind === "read") {
				for (const [name, read] of await readAll(entry.path, entry.uid, listing.names)) {
					// A name the service wrote while the baseline was read is already what it wrote.
					if (read !== "gone" && !state.touched?.has(name)) state.files?.set(name, read);
				}
			}
			// Without them, the next reconcile takes the documents as seen (their mounts not yet being known).
			if (!documents) return { kind: "reconciled", published: 0 };
			const found = await documentsOf(entry, state, project, false);
			return found.mounts === undefined
				? { kind: "reconciled", published: 0 }
				: { kind: "reconciled", published: 0, mounts: found.mounts };
		} finally {
			state.touched = null;
		}
	};

	const send = (changes: readonly Change[]): number => {
		for (const change of changes) publish(events, change);
		return changes.length;
	};

	/**
	 * Compares the project's mounted documents with what was seen and publishes one `document.changed` per difference
	 * (SHIP-13.12), or, when the descriptor's mounts are new or changed, takes what they list now as seen: a document
	 * that comes into or leaves view by a mount change gives no event (the `project.edited` says the mounts changed),
	 * while one listed both before and after is still compared. No lock: ShipFR's own document writes (ADR 0017) reach
	 * the sink first, which records them as seen, so every change found here is `external`. Returns the mounts to watch
	 * when they changed.
	 */
	const documentsOf = async (
		entry: RegistryEntry,
		state: Seen,
		project: ProjectDetail,
		publishing: boolean,
	): Promise<{ published: number; mounts?: readonly WatchMount[] }> => {
		if (project.state === "missing") return { published: 0 };
		const signature = JSON.stringify(
			project.documentation.map(({ key, path, exclude }) => [key, path, exclude]),
		);
		const before = state.mounts;
		const remount = before === null || before.signature !== signature;
		state.mountsStale = false;
		const resolved = await resolveMounts(content, project);
		const { owner } = await collectDocuments(content, project, resolved);
		const documents = new Map<string, SeenDocument>();
		const created = new Map<string, SeenDocument>();
		const edited = new Map<string, SeenDocument>();
		const deleted = new Map<string, SeenDocument>();
		let reads = 0;
		for (const [path, { mount, file }] of owner) {
			const was = before?.documents.get(path);
			if (was !== undefined && was.stamp === file.stamp) {
				documents.set(
					path,
					was.mount === mount.mount.key ? was : { ...was, mount: mount.mount.key },
				);
				continue;
			}
			if (reads % READS_PER_TURN === 0) await pause();
			reads += 1;
			// Only the revision: what was seen of a document is its revision, so its title isn't worked out.
			const read = await readDocumentRevision(content, project, mount.mount, file);
			// Gone between the walk and the read: as if not listed.
			if (read.kind === "skipped" && read.reason === "missing") continue;
			const now: SeenDocument = {
				mount: mount.mount.key,
				stamp: file.stamp,
				revision: read.kind === "read" ? read.revision : null,
			};
			documents.set(path, now);
			const own = state.ownDocuments.get(path);
			state.ownDocuments.delete(path);
			// The service's own write, which its clients heard of from the write itself.
			if (own !== undefined && own === now.revision) continue;
			if (!publishing || (remount && was === undefined)) continue;
			const wasDocument = was !== undefined && was.revision !== null;
			if (now.revision === null) {
				if (wasDocument) deleted.set(path, was);
			} else if (!wasDocument) {
				created.set(path, now);
			} else if (was.revision !== now.revision) {
				edited.set(path, now);
			}
		}
		if (publishing && before !== null) {
			for (const [path, was] of before.documents) {
				if (owner.has(path) || was.revision === null) continue;
				if (state.ownDocuments.get(path) === REMOVED) {
					state.ownDocuments.delete(path);
					continue;
				}
				// Left view by a mount change: no event.
				if (remount && !stillMounted(project, path, was.mount)) continue;
				deleted.set(path, was);
			}
		}
		const watch = remount ? project.documentation.map(watchMountOf) : (before?.watch ?? []);
		state.mounts = { signature, watch, documents };
		// The watching starts with no mounts: only a project that has some, or had, needs to tell it.
		const told = remount && !(before === null && watch.length === 0);
		if (!publishing) return told ? { published: 0, mounts: watch } : { published: 0 };

		const where = { uid: entry.uid, key: state.key, path: entry.path };
		const change = (
			path: string,
			at: SeenDocument,
			revision: string | null,
			previous: string | null = null,
		): [string, DocumentChange] => [
			path,
			{
				kind: "document.changed",
				origin: "external",
				project: where,
				issue: null,
				document: { path, mount: at.mount, previous_path: previous },
				revision,
				fields: null,
			},
		];
		const changes: [string, DocumentChange][] = [];
		for (const [from, to] of documentRenames(deleted, created)) {
			const now = created.get(to);
			if (now === undefined) continue;
			changes.push(change(to, now, now.revision, from));
			deleted.delete(from);
			created.delete(to);
		}
		for (const [path, now] of created) changes.push(change(path, now, now.revision));
		for (const [path, now] of edited) changes.push(change(path, now, now.revision));
		for (const [path, was] of deleted) changes.push(change(path, was, null));
		changes.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		const published = send(changes.map(([, c]) => c));
		return told ? { published, mounts: watch } : { published };
	};

	const projectChange = (
		entry: RegistryEntry,
		state: Seen,
		revision: string | null,
		fields: RecordChange["fields"] = null,
	): RecordChange => ({
		kind: "project.edited",
		origin: "external",
		project: { uid: entry.uid, key: state.key, path: entry.path },
		issue: null,
		revision,
		fields,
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
	const commit = async (
		entry: RegistryEntry,
		state: Seen,
		candidates: ReadonlySet<string>,
		records: RecordCandidates = new Map(),
	) =>
		locks.withProjectLock(entry.uid, async (): Promise<number> => {
			await options.hold?.();
			const project = await viewProject(content, entry);
			if (project.state === "missing") return gone(entry, state);
			const changes: Change[] = [];
			const back = !state.present;
			state.key = project.key;
			const workflow = await workflowStamp(entry);
			const milestones = await milestonesStamp(entry.path);
			const epics = await epicsStamp(entry.path);
			const cycles = await cyclesStamp(entry.path);
			const releases = await releasesStamp(entry.path);
			const views = await viewsStamp(entry.path);
			if (back || project.descriptor.revision !== state.descriptor) {
				state.present = true;
				state.descriptor = project.descriptor.revision;
				state.key = project.key;
				changes.push(projectChange(entry, state, state.descriptor));
			} else {
				const fields: ("workflow" | "milestones" | "epics" | "cycles" | "releases" | "views")[] =
					[];
				// Only the workflow file changed: the project's states may have, so clients read it again.
				if (workflow !== state.workflow && !state.workflowStale) fields.push("workflow");
				// A milestone file changed outside ShipFR: its title, status or due date may have (SHIP-282.11).
				if (
					state.milestones !== null &&
					milestones !== state.milestones &&
					!state.milestonesStale
				) {
					fields.push("milestones");
				}
				// An epic file changed outside ShipFR (ADR 0031), likewise.
				if (state.epics !== null && epics !== state.epics && !state.epicsStale) {
					fields.push("epics");
				}
				// A cycle file changed outside ShipFR (ADR 0031), likewise.
				if (state.cycles !== null && cycles !== state.cycles && !state.cyclesStale) {
					fields.push("cycles");
				}
				if (state.releases !== null && releases !== state.releases && !state.releasesStale) {
					fields.push("releases");
				}
				// A saved view file changed outside ShipFR (ADR 0031): its name or query may have.
				if (state.views !== null && views !== state.views && !state.viewsStale) {
					fields.push("views");
				}
				if (fields.length > 0) changes.push(projectChange(entry, state, state.descriptor, fields));
			}
			state.workflow = workflow;
			state.workflowStale = false;
			state.milestones = milestones;
			state.milestonesStale = false;
			state.epics = epics;
			state.epicsStale = false;
			state.cycles = cycles;
			state.cyclesStale = false;
			state.releases = releases;
			state.releasesStale = false;
			state.views = views;
			state.viewsStale = false;
			const listing = emptyWhenLinkedOut(await content.listIssueFiles(entry.path), NO_NAMES);
			if (listing.kind !== "read") return send(changes);
			const listed = new Set(listing.names);
			const commentChanges: Change[] = [];
			for (const kind of RECORD_FOLDERS) {
				const found = records.get(kind);
				if (found === undefined) continue;
				commentChanges.push(
					...(await compareRecords(kind, entry, state, found.names, found.stamps)),
				);
			}

			if (state.files === null) {
				// Never seen before it went missing: what is there now is the baseline.
				const files = new Map<string, SeenFile>();
				for (const [name, read] of await readAll(entry.path, entry.uid, listed)) {
					if (read !== "gone") files.set(name, read);
				}
				state.files = files;
				return send([...changes, ...commentChanges]);
			}
			const files = state.files;
			const reads = await readAll(
				entry.path,
				entry.uid,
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
				kind: RecordChange["kind"],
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
			return send([...changes, ...issueChanges.map(([, change]) => change), ...commentChanges]);
		});

	/**
	 * Under the project lock: reads a folder's candidates again, compares them with what was seen (which the sink keeps
	 * up to date with ShipFR's own records), records them, and gives one `comment.changed`, `review.changed` or
	 * `git_link.changed` per difference, by name.
	 */
	const compareRecords = async (
		kind: RecordFolder,
		entry: RegistryEntry,
		state: Seen,
		names: ReadonlySet<string>,
		stamps: ReadonlyMap<string, string> | null,
	): Promise<Change[]> => {
		const seenComments = state[kind.state];
		if (seenComments === null || names.size === 0) return [];
		const where = { uid: entry.uid, key: state.key, path: entry.path };
		const changes: Change[] = [];
		for (const name of [...names].sort()) {
			const before = seenComments.get(name);
			const now = await readRecord(kind, entry, name);
			if (!commentDiffers(before, now, stamps?.get(name))) continue;
			const shown = now === "gone" ? before?.read : now;
			if (now === "gone") seenComments.delete(name);
			else seenComments.set(name, { stamp: stamps?.get(name) ?? null, read: now });
			const id = shown?.id ?? name.replace(/\.md$/, "");
			// Its issue by `issue_uid`, else by the ID its name starts with, as an issue's reads pick its comments.
			const issueUid = shown?.issueUid ?? null;
			const issueId = issueUid === null ? id.replace(kind.suffix, "").toLowerCase() : null;
			let issue: ChangedIssue | null = null;
			for (const [file, at] of state.files ?? []) {
				if (issueUid === null ? at.id?.toLowerCase() === issueId : at.uid === issueUid) {
					issue = { uid: at.uid, id: at.id, file, previous_file: null };
					break;
				}
			}
			const record = { uid: shown?.uid ?? null, id, file: `${kind.folder}/${name}` };
			changes.push({
				kind: kind.changed,
				origin: "external",
				project: where,
				issue,
				revision: now === "gone" ? null : now.revision,
				fields: null,
				...(kind === COMMENT_RECORDS
					? { comment: record }
					: kind === REVIEW_RECORDS
						? { review: { ...record, decision: null } }
						: kind === EVIDENCE_RECORDS
							? { evidence: { ...record, outcome: null, provenance: null, criteria: [] } }
							: kind === REQUEST_RECORDS
								? { request: { ...record, state: null } }
								: kind === CONTROL_RECORDS
									? { control: { ...record, state: null } }
									: {
											// What the file holds now; nothing once it is gone, since the link's facts went with it.
											git_link: {
												...record,
												kind: now === "gone" ? null : (now.link?.kind ?? null),
												target: now === "gone" ? null : (now.link?.target ?? null),
												change: null,
												state: now === "gone" ? null : (now.link?.state ?? null),
											},
										}),
			});
		}
		return changes;
	};

	const reconcile = async (
		entry: RegistryEntry,
		scope: ReconcileScope,
		options: ReconcileOptions = {},
	): Promise<ReconcileResult> => {
		const state = seen.get(entry.uid);
		if (state === undefined) {
			try {
				return await baseline(entry, options.documents ?? scope === "all");
			} catch (error) {
				return failed(error);
			}
		}
		const issues = await reconcileIssues(entry, state, scope);
		const documents = options.documents ?? scope === "all";
		const descriptorMoved = state.mounts === null || state.mountsStale || issues.descriptor;
		if (issues.result.kind !== "reconciled" || !(documents || descriptorMoved)) {
			return issues.result;
		}
		try {
			const project = await viewProject(content, entry);
			const found = await documentsOf(entry, state, project, true);
			const published = issues.result.published + found.published;
			return found.mounts === undefined
				? { kind: "reconciled", published }
				: { kind: "reconciled", published, mounts: found.mounts };
		} catch (error) {
			return failed(error);
		}
	};

	/** The issue files and the descriptor; `descriptor` says whether the descriptor's revision moved meanwhile. */
	const reconcileIssues = async (
		entry: RegistryEntry,
		state: Seen,
		scope: ReconcileScope,
	): Promise<{ result: ReconcileResult; descriptor: boolean }> => {
		const descriptorBefore = state.descriptor;
		const result = await compareIssues(entry, state, scope);
		return { result, descriptor: state.descriptor !== descriptorBefore };
	};

	const compareIssues = async (
		entry: RegistryEntry,
		state: Seen,
		scope: ReconcileScope,
	): Promise<ReconcileResult> => {
		try {
			// First without the lock: find what may have changed, so a reconcile that finds nothing never takes it.
			const project = await viewProject(content, entry);
			if (project.state === "missing") {
				if (!state.present) return { kind: "reconciled", published: 0 };
				return { kind: "reconciled", published: await commit(entry, state, new Set()) };
			}
			const descriptorChanged =
				!state.present ||
				project.descriptor.revision !== state.descriptor ||
				(await workflowStamp(entry)) !== state.workflow ||
				(await milestonesStamp(entry.path)) !== state.milestones ||
				(await epicsStamp(entry.path)) !== state.epics ||
				(await cyclesStamp(entry.path)) !== state.cycles ||
				(await releasesStamp(entry.path)) !== state.releases ||
				(await viewsStamp(entry.path)) !== state.views;
			const listing = emptyWhenLinkedOut(await content.listIssueFiles(entry.path), NO_NAMES);
			const records = new Map<
				RecordFolder,
				{ names: Set<string>; stamps: Map<string, string> | null }
			>();
			for (const kind of RECORD_FOLDERS) {
				records.set(kind, await changedRecords(kind, entry, state, scope));
			}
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
				for (const [name, read] of await readAll(entry.path, entry.uid, toRead)) {
					const before = files.get(name);
					if (read === "gone" ? before !== undefined : before?.revision !== read.revision) {
						candidates.add(name);
					}
				}
				for (const name of files.keys()) if (!listed.has(name)) candidates.add(name);
			}
			// No baseline of the issue files (an import's change reset it): the commit takes one.
			if (
				candidates.size === 0 &&
				[...records.values()].every((found) => found.names.size === 0) &&
				!descriptorChanged &&
				state.files !== null
			) {
				return { kind: "reconciled", published: 0 };
			}
			return {
				kind: "reconciled",
				published: await commit(entry, state, candidates, records),
			};
		} catch (error) {
			return failed(error);
		}
	};

	return {
		sink: {
			publish(change) {
				// A setting's change names no project and no file the watcher follows.
				if (change.kind === "settings.changed") {
					publish(events, change);
					return;
				}
				const state = seen.get(change.project.uid);
				// A claim change writes no file (its revision is null), so it says nothing about what the file holds.
				// Nor does a comment or an execution write: its revision is its own file's (SHIP-300.5).
				const wroteFile =
					change.issue !== null &&
					!CLAIM_KINDS.has(change.kind) &&
					!OTHER_FILE_KINDS.has(change.kind);
				// ShipFR's own comment (ADR 0021), review (ADR 0026), evidence (ADR 0026) or Git link (ADR 0028): seen with
				// its revision, so the watcher doesn't report it again.
				// A move's reviews (an override's, a reopen's) come with it, as an `issue.edited` carrying each review's own
				// revision: every one in `reviews` when it wrote two, else the one in `review`.
				const owns =
					change.kind === "comment.added"
						? [{ kind: COMMENT_RECORDS, record: change.comment, revision: change.revision }]
						: change.kind === "review.added"
							? [{ kind: REVIEW_RECORDS, record: change.review, revision: change.revision }]
							: change.kind === "evidence.added"
								? [{ kind: EVIDENCE_RECORDS, record: change.evidence, revision: change.revision }]
								: change.kind === "git_link.added"
									? [{ kind: GIT_LINK_RECORDS, record: change.git_link, revision: change.revision }]
									: change.kind === "request.created" || change.kind === "request.resolved"
										? [{ kind: REQUEST_RECORDS, record: change.request, revision: change.revision }]
										: change.kind === "control.created" || change.kind === "control.acknowledged"
											? [
													{
														kind: CONTROL_RECORDS,
														record: change.control,
														revision: change.revision,
													},
												]
											: change.kind === "issue.edited"
												? (
														change.reviews ?? (change.review === undefined ? [] : [change.review])
													).flatMap((review) =>
														review.revision === undefined
															? []
															: [
																	{
																		kind: REVIEW_RECORDS,
																		record: review,
																		revision: review.revision,
																	},
																],
													)
												: [];
				for (const own of owns) {
					const ownSeen = state?.[own.kind.state];
					if (own.record === undefined || ownSeen == null) continue;
					const name = own.record.file.slice(own.kind.folder.length + 1);
					ownSeen.set(name, {
						stamp: null,
						read: {
							revision: own.revision,
							uid: own.record.uid,
							id: own.record.id,
							issueUid: change.issue?.uid ?? null,
						},
					});
				}
				// The service's own milestone write (ADR 0017) writes no descriptor byte: only the milestone files are seen.
				const milestonesOnly =
					change.kind === "project.edited" &&
					change.fields?.length === 1 &&
					change.fields[0] === "milestones";
				if (state !== undefined && milestonesOnly) state.milestonesStale = true;
				// An epic write (ADR 0031) likewise: only the epic files are seen.
				const epicsOnly =
					change.kind === "project.edited" &&
					change.fields?.length === 1 &&
					change.fields[0] === "epics";
				if (state !== undefined && epicsOnly) state.epicsStale = true;
				// A cycle write (ADR 0031) likewise: only the cycle files are seen.
				const cyclesOnly =
					change.kind === "project.edited" &&
					change.fields?.length === 1 &&
					change.fields[0] === "cycles";
				if (state !== undefined && cyclesOnly) state.cyclesStale = true;
				// A release write (ADR 0031) likewise: only the release files are seen.
				const releasesOnly =
					change.kind === "project.edited" &&
					change.fields?.length === 1 &&
					change.fields[0] === "releases";
				if (state !== undefined && releasesOnly) state.releasesStale = true;
				// A saved view write (ADR 0031) likewise: only the view files are seen.
				const viewsOnly =
					change.kind === "project.edited" &&
					change.fields?.length === 1 &&
					change.fields[0] === "views";
				if (state !== undefined && viewsOnly) state.viewsStale = true;
				// The service's own Backlog.md import (ADR 0017): hundreds of files in one change. What is there now is
				// taken as seen, in place, so a reconcile already waiting for the lock reports none of them: the issue
				// files are read again as a new baseline, the workflow and milestones are taken as they are, and the
				// documents are compared as after a mount change, which reports none that came into view.
				if (
					state !== undefined &&
					change.kind === "project.edited" &&
					change.fields?.includes("import") === true
				) {
					state.files = null;
					state.comments = null;
					state.reviews = null;
					state.evidence = null;
					state.gitLinks = null;
					state.requests = null;
					state.controls = null;
					state.workflowStale = true;
					state.milestonesStale = true;
					state.epicsStale = true;
					state.cyclesStale = true;
					state.releasesStale = true;
					state.viewsStale = true;
					state.mountsStale = true;
					if (state.mounts !== null) state.mounts = { ...state.mounts, signature: "" };
					state.ownDocuments.clear();
				}
				// The service's own descriptor write (a mount or unmount): seen, so the watcher doesn't report it again.
				if (
					state !== undefined &&
					!milestonesOnly &&
					!epicsOnly &&
					!cyclesOnly &&
					!releasesOnly &&
					!viewsOnly &&
					change.kind === "project.edited" &&
					change.issue === null &&
					change.revision !== null &&
					state.present
				) {
					state.descriptor = change.revision;
					if (change.fields?.includes("documentation")) state.mountsStale = true;
					if (change.fields?.includes("workflow")) state.workflowStale = true;
				}
				// The service's own document write (ADR 0017): seen with its revision, so the next look at the mounts reads
				// it again (its stamp is new) and finds nothing to report.
				if (
					state !== undefined &&
					change.kind === "document.changed" &&
					change.origin === "shipfr" &&
					change.revision !== null
				) {
					state.ownDocuments.set(change.document.path, change.revision);
					// A rename's old path, which ShipFR removed (ADR 0027): gone by its own write, not reported either.
					if (change.document.previous_path !== null) {
						state.ownDocuments.set(change.document.previous_path, REMOVED);
					}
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
				if (
					state !== undefined &&
					change.kind === "project.edited" &&
					change.fields?.includes("documentation")
				) {
					for (const listener of mountListeners) {
						try {
							listener(change.project.uid);
						} catch {
							// The write stands; the next sweep compares the mounts.
						}
					}
				}
				if (
					change.kind === "project.added" ||
					change.kind === "project.restored" ||
					change.kind === "project.relocated" ||
					change.kind === "project.unregistered"
				) {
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
		watchMounts: (projectUid) => seen.get(projectUid)?.mounts?.watch ?? [],
		onMountsChanged: (listener) => {
			mountListeners.push(listener);
		},
	};
}

/** Stamped comment files as seen, not read; one already read with the same stamp keeps what it held. */
function seenStamps(
	stamps: ReadonlyMap<string, string>,
	had: ReadonlyMap<string, SeenComment> | null = null,
): Map<string, SeenComment> {
	const seenComments = new Map<string, SeenComment>();
	for (const [name, stamp] of stamps) {
		const before = had?.get(name);
		seenComments.set(name, { stamp, read: before?.read ?? null });
	}
	return seenComments;
}

/**
 * Whether a comment file read now differs from what was seen: new, gone, or other bytes. One seen only by its stamp
 * (never read) differs when its stamp now (`stamp`, when known) isn't that one: a touch is reported, an edit is never
 * missed.
 */
function commentDiffers(
	before: SeenComment | undefined,
	now: CommentRead | "gone",
	stamp: string | undefined,
): boolean {
	if (now === "gone") return before !== undefined;
	if (before === undefined) return true;
	if (before.read === null) return stamp === undefined || stamp !== before.stamp;
	return before.read.revision !== now.revision;
}

function failed(error: unknown): ReconcileResult {
	if (error instanceof PortFailure && error.error.code === "store.locked")
		return { kind: "locked" };
	return { kind: "failed", message: error instanceof Error ? error.message : String(error), error };
}

/** Whether the descriptor's mount `key` still covers `path`, so it didn't leave view by a mount change. */
function stillMounted(project: ProjectDetail, path: string, key: string): boolean {
	const mount = project.documentation.find((m) => m.key === key);
	if (mount === undefined) return false;
	// A file mount lists itself, whatever its exclusions.
	if (path === mount.path) return true;
	if (!isWithin(mount.path, path)) return false;
	return !exclusionsOf(mount.exclude).excludes(relativeTo(mount.path, path));
}

/**
 * The renames among a document reconcile's deletes and creates: a gone path and a new path with the same revision
 * (the same bytes), when that revision is on exactly one of each. Anything else stays a delete and a create.
 */
function documentRenames(
	deleted: ReadonlyMap<string, SeenDocument>,
	created: ReadonlyMap<string, SeenDocument>,
): [string, string][] {
	const byRevision = (files: ReadonlyMap<string, SeenDocument>): Map<string, string[]> => {
		const found = new Map<string, string[]>();
		for (const [path, file] of files) {
			if (file.revision === null) continue;
			found.set(file.revision, [...(found.get(file.revision) ?? []), path]);
		}
		return found;
	};
	const gone = byRevision(deleted);
	const added = byRevision(created);
	const pairs: [string, string][] = [];
	for (const [revision, from] of gone) {
		const to = added.get(revision);
		if (from.length === 1 && to?.length === 1 && from[0] !== undefined && to[0] !== undefined) {
			pairs.push([from[0], to[0]]);
		}
	}
	return pairs;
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

/**
 * The project a watched record is read against when only its identity is used (its UID, ID and issue), never whether
 * it belongs: the reconciler names what changed, and every reader judges it against the descriptor (ADR 0034).
 */
function identityOnly(entry: RegistryEntry): ProjectOwner {
	return { uid: entry.uid, descriptor: { file: DESCRIPTOR_FILE, revision: null } };
}
