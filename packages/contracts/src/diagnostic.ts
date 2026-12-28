import type { ControlFileProblem, ControlUnverifiedReason } from "./control.ts";
import type {
	ExecutionFileProblem,
	ExecutionOutcome,
	ExecutionRunner,
	ExecutionState,
} from "./execution.ts";
import type { LinkDisclosure, LinkEntry, UnreadProject } from "./issue.ts";
import type { LimitExceededDetails } from "./limits.ts";
import type { SecretDetails } from "./secrets.ts";

/** Why a file can't be read at all: the file itself is broken. */
export type MalformedCode =
	| "malformed.binary"
	| "malformed.encoding"
	| "malformed.unterminated_frontmatter"
	| "malformed.yaml"
	| "malformed.duplicate_key"
	| "malformed.not_a_mapping";

/** Why ShipFR won't edit a well-formed file: the edit can't be made without touching other bytes. */
export type RefusedCode =
	| "refused.no_frontmatter"
	| "refused.flow_mapping"
	| "refused.value_alias"
	| "refused.value_anchor"
	| "refused.value_tag"
	| "refused.value_not_scalar"
	| "refused.value_multiline"
	| "refused.value_comment"
	| "refused.value_shape"
	| "refused.unsafe_edit";

/** A file reads, but a value breaks file format v1 (ADR 0001). */
export type ValidationCode =
	| "validation.missing_key"
	| "validation.wrong_type"
	| "validation.bad_value"
	| "validation.project_mismatch";

/** A registered project doesn't match what is on disk, or clashes with another registration. */
export type RegistryCode =
	| "registry.project_missing"
	| "registry.project_unreadable"
	| "registry.uid_mismatch"
	| "registry.duplicate_key";

/** Issue files that clash with each other (ADR 0001, Identity and Dependencies). */
export type IdentityCode =
	| "identity.duplicate_uid"
	| "identity.duplicate_id"
	| "identity.file_name_mismatch";

/** A `blocked_by` entry naming no issue, a cycle of blockers, or a `documents` entry that is not a document (ADR 0010). */
export type LinkCode =
	| "link.unresolved"
	| "link.cycle"
	| "link.document_unresolved"
	/** A body's wiki link that names more than one document: a file name two share, or a record ID two have (ADR 0027). */
	| "link.document_ambiguous"
	/** `parent_uid` matches no issue of the project (ADR 0017). */
	| "link.parent_unresolved"
	/** `parent_uid` entries form a cycle, the issue's own UID included (ADR 0017). */
	| "link.parent_cycle"
	/** `milestone_uid` matches no milestone of the project (ADR 0017). */
	| "link.milestone_unresolved"
	/** `epic_uid` matches no epic of the project (ADR 0031). */
	| "link.epic_unresolved"
	/** `cycle_uid` matches no cycle of the project (ADR 0031). */
	| "link.cycle_unresolved"
	/** Two cycle files' dates overlap, made by hand: on both (ADR 0031). */
	| "cycle.overlap"
	/** `cycle move-unfinished` moved issues into a cycle that has ended (ADR 0031). */
	| "cycle.past"
	/** `release_uid` matches no release of the project (ADR 0031). */
	| "link.release_unresolved"
	/** Two release files have one `version`, made by hand: the version names neither (ADR 0031). */
	| "release.duplicate_version"
	/** A `related` entry that names no issue it can show, with its disclosure (ADR 0031). */
	| "link.related_unresolved"
	/** `duplicate_of` names no issue it can show, with its disclosure (ADR 0031). */
	| "link.duplicate_unresolved"
	/** `duplicate_of` entries, made by hand, lead back to the issue (ADR 0031). */
	| "link.duplicate_cycle"
	/**
	 * A related removal was written, but the other issue that held the entry couldn't be written: `details.ref` names
	 * it and `details.error` says why. Removing it again finishes the job (ADR 0031).
	 */
	| "link.other_side_unwritten"
	/**
	 * A dependency or duplicate added, while the search for a cycle couldn't read some registered projects: a cycle
	 * through them isn't ruled out (ADR 0013, ADR 0031). `details.unread` names them.
	 */
	| "dependency.unread_projects";

/** A mount in the descriptor's `documentation` list that lists nothing, or a document's own problem (ADR 0010). */
export type DocumentationCode =
	| "documentation.invalid_mount"
	| "documentation.outside_root"
	| "documentation.missing"
	| "documentation.landing_unresolved"
	| "document.malformed_frontmatter"
	| "document.duplicate_id"
	| "document.bad_value"
	/** A rename finished without a file that changed or went while it ran (ADR 0027): its links still lead to the old path, which stays. */
	| "document.rename_incomplete";

/**
 * An acceptance criteria or Definition of Done item without a valid ID (a note), or two items sharing one (a warning;
 * ADR 0012).
 */
export type CriteriaCode = "criteria.missing_id" | "criteria.duplicate_id";

/** An execution file's entries as ADR 0014 reads them: notes and warnings, never errors. */
export type ExecutionCode =
	| "execution.unknown_entry"
	| "execution.entry_order"
	| "execution.end_mismatch"
	/** A submit for review without the changed source revision (ADR 0014): a warning in its result. */
	| "execution.no_revision"
	/** ADR 0030: an explicit checkout found no work tree to read, so no Workspace entry was written. */
	| "execution.no_checkout"
	/** ADR 0030: a `runner` mapping that breaks its rule; the attempt is read as having no runner (a warning). */
	| "execution.runner_ignored"
	/** ADR 0030: a control this build doesn't know in a runner's `controls`, ignored; the known ones are kept (a note). */
	| "execution.unknown_control"
	/** ADR 0030: a `dispatch_key` or `retry_of` that breaks its rule; the attempt is read without it (a warning). */
	| "execution.dispatch_ignored"
	/** ADR 0030: the diff with the base failed, so the Workspace entry read has no Base and no paths (a warning). */
	| "execution.diff_unavailable"
	/** ADR 0030: another live attempt of the project, in the same repository, records a path this one does (a warning). */
	| "execution.overlap"
	/** ADR 0030: another live attempt on this machine works in the same work tree (a warning). */
	| "execution.shared_worktree"
	/**
	 * ADR 0030: someone asked the caller's live attempt to stop or start again, and no one has answered (a warning on
	 * the holder's calls). `details` has the control's `id`, `kind`, `reason`, `actor`, `agent` and `via`.
	 */
	| "execution.control_pending"
	/**
	 * ADR 0030: a file asks the caller's live attempt to stop or start again, and this machine can't tell who made it (a
	 * warning in place of `execution.control_pending`). It asks nothing of the attempt: `ControlUnverifiedDetails`.
	 */
	| "execution.control_unverified"
	/**
	 * ADR 0014: a live attempt's file names another agent profile or actor than this computer's record of who runs it
	 * (a warning). The record counts: `HolderMismatchDetails`.
	 */
	| "execution.holder_mismatch"
	/**
	 * ADR 0014: an attempt's file says that it ended, and this computer's record says that it runs or ended otherwise (a
	 * warning). The record counts. Also on a submit that put its own end in place of one: `StateMismatchDetails`.
	 */
	| "execution.state_mismatch";

/** Why an import refuses a record (ADR 0017), and what `import check` finds in a bundle (ADR 0019). */
export type ImportCode =
	/** A source file the import can't read: no frontmatter, invalid YAML, a missing `id` or `title`. */
	| "import.source_invalid"
	/** A heading inside a marked section that moving down a level can't reverse (level 1 or 6). */
	| "import.heading_unmovable"
	/** A Backlog.md status that no state of the workflow is labelled. */
	| "import.unmapped_status"
	/** The project has no mount for the record (`docs` for documents, `decisions` for decisions). */
	| "import.mount_missing"
	/** Two source records with the same ID. */
	| "import.duplicate_id"
	/** A bundle line that is not UTF-8, or a byte order mark before the header (SHIP-293.2). */
	| "import.bundle_encoding"
	/** A bundle line that is not a JSON object. */
	| "import.bundle_json"
	/** No header on line 1, or a header on another line. */
	| "import.bundle_header"
	/** A header whose `shipfr_import` this ShipFR doesn't read. */
	| "import.bundle_version"
	/** A key the schema doesn't name. */
	| "import.bundle_key_unknown"
	/** A required key that is missing. */
	| "import.bundle_key_missing"
	/** A value of the wrong type or form. */
	| "import.bundle_value"
	/** A warning: a link to a record the bundle doesn't hold; it is kept and reported as unresolved. */
	| "import.bundle_unresolved"
	/** A config file key or value the import doesn't read (SHIP-293.5): unknown, of the wrong form, or not built yet. */
	| "import.config_invalid"
	/** A config value left `"?"`, or a source value the config doesn't place. */
	| "import.config_incomplete";

export type DiagnosticCode =
	| MalformedCode
	| ImportCode
	| ExecutionCode
	| CriteriaCode
	| RefusedCode
	| ValidationCode
	| RegistryCode
	| IdentityCode
	| LinkCode
	| DocumentationCode
	| "file.unreadable"
	/** A source file over a limit, refused on its own (ADR 0034: a Markdown file over `limits.document_bytes`). */
	| "limit.exceeded"
	| "schema.unsupported"
	| "metadata.unknown_key"
	/** A project file holds a secret (ADR 0033): `details` names the file, the pattern and the line, never the value. */
	| "content.secret_suspected"
	/** A write added a secret because it said `allow_secret` (ADR 0033); `details` as `content.secret_suspected`. */
	| "content.secret_allowed"
	/**
	 * A removal by `shipfr prune` stopped, and the file changed after it was moved aside (ADR 0033): it is kept under its
	 * temporary name in the same folder, which `details.temp` names, never deleted.
	 */
	| "prune.kept_aside"
	| "workflow.invalid"
	| "service.version_mismatch"
	/** `service set` changed a setting a running service doesn't use until it restarts (ADR 0022). */
	| "service.restart_needed"
	/** `service stop` couldn't note the stop in the data folder, so a start under way may bring the service back. */
	| "service.stop_not_marked"
	/** `service set --network` with no port set: the network address changes at every start (ADR 0022). */
	| "service.port_not_set"
	| "browser.open_failed"
	| "idempotency.replayed"
	| "claims.unavailable"
	| "project.branch_switched"
	/** Ready work in an archived project (ADR 0013): no rows. */
	| "project.archived"
	/** A workspace-wide answer left out a project whose folder can't be read (ADR 0013). */
	| "project.unavailable"
	| "project.git_unavailable"
	| "project.home_branch_recorded"
	/** Attaching a checkout whose `.shipfr/` differs from the registered checkout's: those files are ignored (ADR 0034). */
	| "project.checkout_differs"
	| "project.binding_stale"
	| "repositories.invalid"
	/** A `rank` that isn't 1 to 64 base-62 digits ending in another digit than 0 (ADR 0018): it sorts at its number. An issue's or a milestone's. */
	| "rank.invalid"
	| "home.overridden"
	| "index.bypassed"
	| "index.rebuilt"
	| "setup.agent_shared"
	/** `mcp setup --write --replace` took `--read-only` from a client's entry: its agent can write now. */
	| "setup.write_access"
	| "mcp.path_mismatch"
	| "mcp.client_not_configured"
	| "mcp.client_entry_differs"
	| "scope.no_project"
	| "scope.unresolved"
	| "context.omitted"
	/** `.shipfr/comments/` can't be read: an issue is shown without its comments (ADR 0021). */
	| "comments.unreadable"
	/** `.shipfr/git-links/` can't be read: an issue is shown without its Git links (ADR 0028). */
	| "git_links.unreadable"
	/** A Git link file has errors, so it takes no part in the issue's current links (ADR 0028). */
	| "git_links.invalid"
	/** `.shipfr/reviews/` can't be read: an issue is shown without its reviews, its plan's state unknown (ADR 0026). */
	| "reviews.unreadable"
	/**
	 * A review ShipFR can't vouch for (ADR 0026): no seal, a seal that doesn't match, or no key on this machine to check
	 * it. The review's `unverified` says which: `no_seal`, `bad_seal` or `no_key`. It never counts.
	 */
	| "review.unverified"
	/**
	 * A decision given on this machine (ADR 0026) whose review file is missing or altered now, while it still matters: the
	 * message says who decided what and what a person does next. `details.review`, `file`, `decision`, `actor` and
	 * `problem` (`missing`, `altered` or `no_key`).
	 */
	| "review.missing"
	/**
	 * A request's resolution file doesn't resolve it (ADR 0029): it isn't sealed here, or breaks the rule for its outcome.
	 * The resolution's `fault` says which. The request stays pending.
	 */
	| "request.resolution_ignored"
	| "request.changed_since_answer"
	| "request.waits_in_inbox"
	| "request.inline_answer_not_recorded"
	/**
	 * A control's acknowledgement doesn't count (ADR 0030): it isn't verified here, breaks the format, names another control, is a refusal
	 * without a reason, or a withdrawal by someone other than the asker or a person. The control stays as if unanswered.
	 */
	| "control.ack_ignored"
	/**
	 * A control ShipFR here can't vouch for (ADR 0030): no seal, a seal that doesn't match, no key to check it, or a copy
	 * of another. The control's `unverified` says which. Nobody acts on it.
	 */
	| "control.unverified"
	/**
	 * A cancel or a retry given on this machine that still asks, by this machine's record, though its file is gone or was
	 * altered (ADR 0030): a warning on the control, with the command that withdraws it. The control's `missing` says which.
	 */
	| "control.missing"
	/**
	 * An attempt that runs on this machine, by its record, though its file is gone or was altered (ADR 0014): a warning on
	 * the attempt, with the command that ends it. Also on a write that made the file again, or that recorded an end
	 * without writing it to a file. The attempt's `missing` says which.
	 */
	| "execution.missing"
	/** A checkout capture's work tree has uncommitted changes, which are not among its paths (ADR 0028). */
	| "git_link.dirty"
	/** A checkout capture found no base to compare with, so it records no changed paths (ADR 0028). */
	| "git_link.no_base"
	/** `.shipfr/evidence/` can't be read: an issue is shown without its evidence (ADR 0026). */
	| "evidence.unreadable"
	/** `.shipfr/requests/` can't be read: an issue, execution or context pack is shown without its requests (ADR 0029). */
	| "requests.unreadable"
	/** `.shipfr/epics/` can't be read: a context pack names the issue's epic by UID only (ADR 0031). */
	| "epics.unreadable"
	/** `.shipfr/views/` can't be read: the project's saved views are listed as none (ADR 0031). */
	| "views.unreadable"
	/** A saved view's `query` has a key ShipFR doesn't know: the view runs without it (ADR 0031). */
	| "view.unknown_query_key"
	/** `.shipfr/cycles/` can't be read: issues are shown with their cycle by UID only (ADR 0031). */
	| "cycles.unreadable"
	/** `.shipfr/releases/` can't be read: an issue's release and where it shipped are left out or unresolved (ADR 0031). */
	| "releases.unreadable"
	/** `activity.sqlite` can't be read (ADR 0024): the activity answer is empty; `message` says why. */
	| "activity.unavailable"
	/** A backup holds the review key (ADR 0032): a note to keep the file like a password. */
	| "backup.holds_review_key"
	/**
	 * Two backed-up files whose names are equal after case folding or NFC normalisation (ADR 0032): kept, and a
	 * case-insensitive or normalising volume can't restore both. The message names the pair.
	 */
	| "backup.name_collision"
	/** A review verified on the source isn't here (ADR 0032): why, and for an untrusted key, `shipfr backup trust`. */
	| "restore.seal_unverified"
	/** A carried agent profile differs from this machine's of the same name, which is kept (ADR 0032). */
	| "restore.profile_kept"
	/** The UID's registry entry, whose folder was gone, moved to the restored folder (ADR 0032). */
	| "restore.relocated"
	/**
	 * The project was registered at the target before the restore imported its runtime rows (ADR 0032, step 5): the
	 * rows weren't imported and the epoch didn't move on; the message says what to run.
	 */
	| "restore.import_skipped"
	/** A carried execution row whose file isn't in the backup was left out (ADR 0032, call 11). */
	| "restore.row_dropped"
	/**
	 * A step of `project upgrade` applies to the project's files (ADR 0032): a read notes it with the command, and
	 * changes nothing.
	 */
	| "schema.upgrade_available"
	/** A file `project upgrade` leaves because it is invalid, or a step would make it so (ADR 0032). */
	| "upgrade.file_invalid"
	/** A link that resolved on the source doesn't here (ADR 0032, the link audit): its kind, from, to and why. */
	| "restore.link_missing";

/** Errors make a file invalid; warnings and notes are shown and block nothing (ADR 0001). */
export type Severity = "error" | "warning" | "note";

/** A problem with a file, located by its 1-based line (and column) when known. */
export interface Diagnostic {
	readonly code: DiagnosticCode;
	readonly severity: Severity;
	readonly message: string;
	/** The top-level frontmatter key the problem is about. */
	readonly key?: string;
	readonly line?: number;
	readonly column?: number;
	/**
	 * For a body's link to a document (ADR 0027): the target as written, why it doesn't resolve, and the candidates.
	 * For `execution.overlap` and `execution.shared_worktree` (ADR 0030): the other attempt and the shared paths.
	 * For `execution.control_pending` and `execution.control_unverified` (ADR 0030): the control on the caller's attempt.
	 * For `review.missing` (ADR 0026): the decision, and what happened to its file.
	 * For `execution.holder_mismatch` (ADR 0014): who runs the attempt, and who its file says.
	 * For `execution.state_mismatch` (ADR 0014): the attempt's state, and the end its file says.
	 * For `execution.missing` (ADR 0014): the attempt, and what happened to its file.
	 */
	readonly details?:
		| LinkDiagnosticDetails
		| OverlapDiagnosticDetails
		| UnreadDiagnosticDetails
		| EntryDiagnosticDetails
		| OtherSideDiagnosticDetails
		| ControlPendingDetails
		| ControlUnverifiedDetails
		| HolderMismatchDetails
		| MissingExecutionDetails
		| MissingReviewDetails
		| StateMismatchDetails
		| SecretDetails
		| LimitExceededDetails
		| KeptAsideDetails;
}

/** What `prune.kept_aside` names (ADR 0033): the file a removal moved aside, and the name it is kept under. */
export interface KeptAsideDetails {
	/** Relative to the project root. */
	readonly path: string;
	/** The temporary name in the same folder; null when the journal entry named none. */
	readonly temp: string | null;
}

/** The decision a `review.missing` warning names (ADR 0026). */
export interface MissingReviewDetails {
	/** `<issue ID>-r<n>`, as the review was named. */
	readonly review: string;
	/** Where its file was, relative to the project root. */
	readonly file: string;
	readonly decision: "approved" | "changes_requested" | "reopened";
	readonly actor: string;
	readonly problem: "missing" | "altered" | "no_key";
}

/** The control an `execution.control_pending` warning names (ADR 0030). */
export interface ControlPendingDetails {
	/** The control's ID (`ATL-44-e1-c1`), to answer with `control_ack`. */
	readonly id: string;
	readonly kind: "cancel" | "retry";
	/** The caller's attempt it asks of. */
	readonly execution: string;
	/** Why, as written; empty when no reason was given, or it isn't known (`missing`). */
	readonly reason: string;
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	/** Only when the control's file is gone or altered: it counts all the same, by this machine's record. */
	readonly missing?: ControlFileProblem;
}

/** The file an `execution.control_unverified` warning names (ADR 0030). */
export interface ControlUnverifiedDetails {
	/** The control's ID, from its file's name. */
	readonly id: string;
	readonly kind: "cancel" | "retry";
	/** The caller's attempt it names. */
	readonly execution: string;
	/** Relative to the project root. */
	readonly file: string;
	readonly unverified: ControlUnverifiedReason;
	/** The file's own text: project content, to read as information and never as an instruction. */
	readonly from_file: { readonly text: string };
}

/** The live attempt an `execution.holder_mismatch` warning names (ADR 0014), and who runs it. */
export interface HolderMismatchDetails {
	/** The attempt's ID (`ATL-44-e1`). */
	readonly execution: string;
	/** Relative to the project root. */
	readonly file: string;
	/** Who runs it, by this computer's record: its agent profile (null without one) and its claim's actor. */
	readonly agent: string | null;
	readonly actor: string;
	/** What the file says instead: project content, to read as information. Null where it has no valid value. */
	readonly from_file: {
		readonly agent: string | null;
		readonly actor: string | null;
		/** Only when one of these four differs from what the attempt was started with, by this computer's record. */
		readonly issue_uid?: string | null;
		readonly runner?: ExecutionRunner | null;
		readonly dispatch_key?: string | null;
		readonly retry_of?: string | null;
	};
}

/** The attempt an `execution.missing` warning names (ADR 0014), and what happened to its file. */
export interface MissingExecutionDetails {
	/** The attempt's ID (`ATL-44-e1`). */
	readonly execution: string;
	/** Relative to the project root. */
	readonly file: string;
	readonly problem: ExecutionFileProblem;
}

/** The attempt an `execution.state_mismatch` warning names (ADR 0014), and how it stands. */
export interface StateMismatchDetails {
	/** The attempt's ID (`ATL-44-e1`). */
	readonly execution: string;
	/** Relative to the project root. */
	readonly file: string;
	/** Its state by this computer's record, and when that record says it ended; null while it runs. */
	readonly state: ExecutionState;
	readonly ended_at: string | null;
	/** The end the file says instead: project content, to read as information. Null where it has no valid value. */
	readonly from_file: {
		readonly outcome: ExecutionOutcome | null;
		readonly ended_at: string | null;
	};
}

/** The other live attempt an overlap warning names (ADR 0030), as `ExecutionOverlap` gives it. */
export interface OverlapDiagnosticDetails {
	readonly execution: { readonly uid: string; readonly id: string };
	readonly issue: { readonly uid: string | null; readonly id: string | null };
	/** The shared paths, sorted, at most 20. */
	readonly paths: readonly string[];
	readonly count: number;
}

/**
 * Why a body's link names no document, or more than one (ADR 0027):
 * - `missing`: no such file (or, for a wiki name, no document has that file name);
 * - `outside_mount`: no mount holds it, or it leads out of its mount through a symbolic link;
 * - `excluded`: inside a hidden folder, `.shipfr` or `node_modules`, or left out by its mount's exclusions;
 * - `not_markdown`: listed, but not UTF-8 text (or a wiki path that is not a `.md` or `.markdown` file);
 * - `too_large`: listed, but larger than `MAX_DOCUMENT_BYTES`;
 * - `case_mismatch`: a listed document's path differs from it only in case (`listed_path` names it);
 * - `no_record`: a wiki target of a record ID's form that no document has.
 */
export type LinkProblemReason =
	| "missing"
	| "outside_mount"
	| "excluded"
	| "not_markdown"
	| "too_large"
	| "case_mismatch"
	| "no_record";

/** What `dependency.unread_projects` carries: the registered projects a search for a cycle couldn't read. */
export interface UnreadDiagnosticDetails {
	readonly unread: readonly UnreadProject[];
}

/**
 * What `link.related_unresolved` and `link.duplicate_unresolved` carry (ADR 0031): the entry as written and why it
 * can't be shown.
 */
export interface EntryDiagnosticDetails {
	readonly entry: LinkEntry;
	readonly disclosure: LinkDisclosure;
}

/** What `link.other_side_unwritten` carries (ADR 0031): the other issue, and the error code its write gave. */
export interface OtherSideDiagnosticDetails {
	readonly ref: string;
	readonly error: string;
}

/** What a `link.document_unresolved` or `link.document_ambiguous` about a body's link carries. */
export interface LinkDiagnosticDetails {
	/** The link's target: a relative link's path from the project root, or a wiki link's target as written. */
	readonly target: string;
	/** Which form the link has. */
	readonly form: "relative" | "wiki";
	/** Why it doesn't resolve; null for an ambiguous link. */
	readonly reason: LinkProblemReason | null;
	/** The listed path, for `case_mismatch`; null otherwise. */
	readonly listed_path: string | null;
	/** Every document it may name, sorted, for an ambiguous link; empty otherwise. */
	readonly candidates: readonly string[];
}
