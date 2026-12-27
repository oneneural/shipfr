import type { ControlState } from "./control.ts";
import type { EvidenceOutcome, EvidenceProvenance } from "./evidence.ts";
import type { GitLinkKind, PullRequestState } from "./git-link.ts";
import type { EditableField, MoveOverride } from "./issue.ts";
import type { SettingName, SettingValue } from "./limits.ts";
import type { ForkedFrom, ProjectCheckout } from "./records.ts";
import type { RequestState } from "./request.ts";
import type { ReviewDecision } from "./review.ts";

/**
 * What changed. The service's own writes give one per successful write that wrote something (none for a failed or
 * unchanged one): `issue.created`, `issue.edited`, `project.added`, `project.restored` (ADR 0032), `project.relocated`, `project.archived`, `project.unarchived` and
 * `project.unregistered` (ADR 0013); its claim calls give
 * `issue.claimed`, `issue.claim_renewed`, `issue.claim_released` and `issue.claim_revoked`, which change no file, and
 * `project.claims_reset` (issue null) when a project's claim epoch moves on and live claims end. Files changed outside
 * ShipFR while the service runs give `issue.created`, `issue.edited`, `issue.renamed`, `issue.deleted` and
 * `project.edited`, and a mounted document's file `document.changed`; `doc create` and `doc update` give
 * `document.changed` with origin `shipfr` (ADR 0017). Opening an execution, appending an entry to it (a progress report, a handoff or a resume)
 * and ending it give `execution.started`, `execution.updated` and `execution.ended` (ADR 0014), naming the execution
 * and its issue. Adding a comment gives `comment.added` (ADR 0021), naming the comment and its issue, and a comment file
 * created, edited or removed outside ShipFR gives `comment.changed` (origin `external`, SHIP-300.5). Recording a Git
 * link gives `git_link.added` (ADR 0028), naming the link and its issue, and a Git link file created, edited or removed
 * outside ShipFR gives `git_link.changed` (origin `external`). A review gives `review.added` (ADR 0026),
 * naming the review, its decision and its issue, and a review file created, edited or removed outside ShipFR gives
 * `review.changed` (origin `external`). Evidence gives `evidence.added` (ADR 0026), naming the record, its outcome and
 * its issue, and an evidence file created, edited or removed outside ShipFR gives `evidence.changed`. Asking a person
 * gives `request.created` and answering or withdrawing it `request.resolved` (ADR 0029), naming the request and its
 * issue, and a request or resolution file created, edited or removed outside ShipFR gives `request.changed`. Asking an
 * attempt to stop or start again gives `control.created`, and acknowledging it `control.acknowledged` (ADR 0030),
 * naming the control, its attempt and its issue; a control or acknowledgement file created, edited or removed outside
 * ShipFR gives `control.changed`. `shipfr prune` gives `evidence.removed` or `execution.removed` for each file it
 * removed (ADR 0033), naming the record, its file and its issue. `setSettings` through the service gives
 * `settings.changed` (ADR 0034), naming the setting with its value before and after, and no project. A client
 * meeting a kind it doesn't know reads the project again.
 */
export type ChangeKind =
	| "issue.created"
	| "issue.edited"
	| "issue.renamed"
	| "issue.deleted"
	| "issue.claimed"
	| "issue.claim_renewed"
	| "issue.claim_released"
	| "issue.claim_revoked"
	| "project.added"
	| "project.restored"
	| "project.edited"
	| "project.claims_reset"
	| "project.relocated"
	| "project.archived"
	| "project.unarchived"
	| "project.unregistered"
	/** A checkout attached to or detached from a project (ADR 0034): the registry changed, no file. */
	| "project.checkouts_changed"
	| "execution.started"
	| "execution.updated"
	| "execution.ended"
	| "execution.removed"
	| "comment.added"
	| "comment.changed"
	| "git_link.added"
	| "git_link.changed"
	| "review.added"
	| "review.changed"
	| "evidence.added"
	| "evidence.changed"
	| "evidence.removed"
	| "request.created"
	| "request.resolved"
	| "request.changed"
	| "control.created"
	| "control.acknowledged"
	| "control.changed"
	| "document.changed"
	/** A machine-wide setting set or unset through the service (ADR 0034): `config.json` changed, no project. */
	| "settings.changed";

/** Who made a change: the service itself (through the CLI, MCP or the API), or something else (an editor, git). */
export type ChangeOrigin = "shipfr" | "external";

/** The issue a change is about, as far as its file says. */
export interface ChangedIssue {
	/** Null when the file has no readable `uid` (or, for `issue.deleted`, had none when last seen). */
	readonly uid: string | null;
	/** Null when the file has no readable `id`. */
	readonly id: string | null;
	/** The file's name in `.shipfr/issues/` (the new one for `issue.renamed`). */
	readonly file: string;
	/** The name it had before, for `issue.renamed`; null otherwise. */
	readonly previous_file: string | null;
}

/** The document a `document.changed` is about (ADR 0010): paths relative to the project root, as `doc list` lists them. */
export interface ChangedDocument {
	readonly path: string;
	/** The key of the mount that lists it (the one it was listed under, for a document that is gone). */
	readonly mount: string;
	/** The path it had before, when the change is a rename (the same bytes under a new path); null otherwise. */
	readonly previous_path: string | null;
}

/**
 * What one write did, as core reports it to its `EventSink`, or one file changed outside ShipFR. It names what changed
 * and carries no values: a client that shows the record reads it again through the API. A client tells the shapes
 * apart by `kind`: `document.changed` is a `DocumentChange`, `settings.changed` a `SettingsChange` (the one change with
 * no project, and one that carries its values), every other kind a `RecordChange`.
 */
export type Change = RecordChange | DocumentChange | SettingsChange;

/** A change to an issue or a project. */
export interface RecordChange {
	readonly kind: Exclude<ChangeKind, "document.changed" | "settings.changed">;
	readonly origin: ChangeOrigin;
	readonly project: {
		readonly uid: string;
		readonly key: string | null;
		/** The project root, an absolute path on this machine (the new one for `project.relocated`). */
		readonly path: string;
	};
	/**
	 * The issue the change is about; null for a project change, and for a `comment.changed`, `review.changed`,
	 * `evidence.changed`, `git_link.changed` or `request.changed` whose file names no issue of the project that ShipFR has
	 * seen.
	 */
	readonly issue: ChangedIssue | null;
	/**
	 * The revision of the file now: the issue file's, or the descriptor's for `project.added` and `project.edited`, or
	 * the comment file's for `comment.added` and `comment.changed` (null once it is removed), the Git link file's for
	 * `git_link.added` and `git_link.changed` (null once it is removed), the review file's for `review.added` and `review.changed` and the evidence file's for `evidence.added` and
	 * `evidence.changed` (null once it is removed), the request's or resolution's file for a `request.*` change (null
	 * once it is removed), or the
	 * execution file's
	 * for an `execution.*` change.
	 * Null for `project.relocated`, which writes only the registry, for a claim change, which writes no file, for
	 * `issue.deleted`, for an issue file that can't be read, and for a `project.edited` whose descriptor is gone (the
	 * folder was moved or deleted).
	 */
	readonly revision: string | null;
	/**
	 * The fields whose value changed, in `EDITABLE_FIELDS` order, for an `issue.edited` the service made (`["rank"]` for
	 * a move in the manual order, ADR 0018), and
	 * `["documentation"]` for a `project.edited` that a mount or unmount made (ADR 0010), `["workflow"]` for one that
	 * `workflow use` made (ADR 0012) or that an outside change to the workflow file the descriptor names gave, with the
	 * descriptor unchanged (SHIP-272), and `["milestones"]` for one that a milestone file gave, written by ShipFR or
	 * changed outside it, with the descriptor unchanged (ADR 0017, SHIP-282.11), `["epics"]` likewise for an epic file
	 * (ADR 0031), `["cycles"]` likewise for a cycle file (ADR 0031), `["releases"]` likewise for a release file (ADR
	 * 0031), `["views"]` likewise for a saved view's file (ADR 0031), and `["import"]` for the one change a
	 * Backlog.md import gives for everything it wrote: issues, milestones, documents, the workflow file and the
	 * descriptor (ADR 0017, SHIP-282.10); null otherwise (an outside edit says
	 * only that the file changed).
	 */
	readonly fields:
		| readonly (
				| EditableField
				| "rank"
				| "documentation"
				| "workflow"
				| "repositories"
				| "milestones"
				| "epics"
				| "cycles"
				| "releases"
				| "views"
				| "import"
		  )[]
		| null;
	/**
	 * For an `issue.edited` whose move a person overrode (ADR 0012): the reason, who overrode, the reasons skipped and
	 * the `override` review written with it (ADR 0026). Absent otherwise.
	 */
	readonly override?: MoveOverride;
	/**
	 * For a `project.restored` (ADR 0032): the backup's `created_at` and the ShipFR that wrote it. The activity entry
	 * keeps them as its `fields`, in that order. Absent otherwise.
	 */
	readonly restore?: { readonly backup_created_at: string; readonly shipfr_version: string };
	/** For a `project.checkouts_changed` (ADR 0034): the project's checkouts as they are now. Absent otherwise. */
	readonly checkouts?: readonly ProjectCheckout[];
	/** For a `project.added` that a fork made (ADR 0034): the descriptor's `forked_from`, newest first. Absent otherwise. */
	readonly forked_from?: readonly ForkedFrom[];
	/**
	 * Who made an `issue.edited` the service wrote, when the edit named someone: the claim holder's actor, else the
	 * edit's `actor` (for a signed-in browser, the local user the service runs as); who made an `issue.created`, when
	 * the create named an `actor` (a signed-in browser's is the local user, ADR 0020); who made a `project.added` that
	 * `createProject` named an `actor` for (a signed-in browser's is the local user, SHIP-299.3); who archived,
	 * unarchived or unregistered a project, when the call named an `actor` (a browser's is the local user, SHIP-301); who
	 * added, relocated, bound, unbound or mounted, made a `workflow use`, a milestone write or a Backlog.md import, when
	 * the call named an `actor` (SHIP-314.4); who made a claim change (the holder, or the person who revoked it); and who
	 * reset a project's claims (a `project.claims_reset` that a recovery gave names no one).
	 * Absent otherwise.
	 */
	readonly actor?: string;
	/**
	 * The agent profile and MCP session that made a change the service wrote (ADR 0014): on a claim change and an
	 * `issue.edited`, when the caller sent them as its holder. Absent otherwise.
	 */
	readonly agent?: string;
	readonly session?: string;
	/** Where a change the service wrote was made, when its write said: `web` for a page's edit of an issue or its comment (SHIP-427). */
	readonly via?: string;
	/** The write added a secret because it said `allow_secret` (ADR 0033); its activity entry records it. */
	readonly allow_secret?: true;
	/**
	 * For an `issue.edited` the service wrote that changed `status`: the state slug it had and has, so an activity entry
	 * says "moved from To Do to In Progress" (ADR 0024). The only value an event carries; absent otherwise.
	 */
	readonly move?: { readonly from: string | null; readonly to: string | null };
	/** The comment a `comment.added` or `comment.changed` is about (ADR 0021); absent otherwise. */
	readonly comment?: {
		/** Null only for a `comment.changed` whose file has no valid `uid` (or had none when last read). */
		readonly uid: string | null;
		/** `<issue ID>-c<n>`, from the file name when the frontmatter has no valid one. */
		readonly id: string;
		/** Relative to the project root. */
		readonly file: string;
	};
	/**
	 * The Git link a `git_link.added` or `git_link.changed` is about (ADR 0028); absent otherwise. A `git_link.changed`
	 * carries what the file holds now, as far as it can be read: null values once it is removed or when it has errors.
	 */
	readonly git_link?: {
		/** Null only for a `git_link.changed` whose file has no valid `uid` (or had none when last read). */
		readonly uid: string | null;
		/** `<issue ID>-g<n>`, from the file name when the frontmatter has no valid one. */
		readonly id: string;
		/** Relative to the project root. */
		readonly file: string;
		/** Null only for a `git_link.changed` whose file is gone or has no valid kind. */
		readonly kind: GitLinkKind | null;
		/** What it names, as shown: the branch, the commit or the pull request (`PR #812`, else its URL); null as `kind`. */
		readonly target: string | null;
		/** What the record did: a new link, a change of the current one, or its removal; null for a `git_link.changed`. */
		readonly change: "added" | "changed" | "removed" | null;
		/** A pull request's state as the record tells it; null otherwise. */
		readonly state: PullRequestState | null;
	};
	/**
	 * The review a `review.added` or `review.changed` is about (ADR 0026), or the review an `issue.edited` wrote with its
	 * move: a reopen's `reopened` review, else an override's; absent otherwise.
	 */
	readonly review?: ChangeReview;
	/**
	 * Every review an `issue.edited` wrote with its move, in the order written, when it wrote two: an override's, then a
	 * reopen's (ADR 0026). `review` is the last. Absent otherwise.
	 */
	readonly reviews?: readonly ChangeReview[];
	/** The evidence an `evidence.added` or `evidence.changed` is about (ADR 0026); absent otherwise. */
	readonly evidence?: {
		/** Null only for an `evidence.changed` whose file has no valid `uid` (or had none when last read). */
		readonly uid: string | null;
		/** `<issue ID>-ev<n>`, from the file name when the frontmatter has no valid one. */
		readonly id: string;
		/** Relative to the project root. */
		readonly file: string;
		/** What it showed; null for an `evidence.changed` (read the evidence again). */
		readonly outcome: EvidenceOutcome | null;
		/** Who produced it, as derived; null for an `evidence.changed`. */
		readonly provenance: EvidenceProvenance | null;
		/** The criteria it covers, `AC-<n>`; empty for an `evidence.changed`. */
		readonly criteria: readonly string[];
	};
	/**
	 * The request a `request.*` change is about (ADR 0029); absent otherwise. `file` is the file written or changed: the
	 * request's for `request.created`, its resolution's for `request.resolved`, either for `request.changed`.
	 */
	readonly request?: {
		/** The request's `uid`; null only for a `request.changed` whose file has no valid one. */
		readonly uid: string | null;
		/** `<issue ID>-q<n>`, the request's ID even when `file` is its resolution's. */
		readonly id: string;
		/** Relative to the project root. */
		readonly file: string;
		/** The request's state after the write; null for a `request.changed` (read the request again). */
		readonly state: RequestState | null;
	};
	/**
	 * The control a `control.*` change is about (ADR 0030); absent otherwise. `file` is the file written or changed: the
	 * control's for `control.created`, its acknowledgement's for `control.acknowledged`, either for `control.changed`.
	 */
	readonly control?: {
		/** The control's `uid`; null only for a `control.changed` whose file has no valid one. */
		readonly uid: string | null;
		/** `<execution ID>-c<n>`, the control's ID even when `file` is its acknowledgement's. */
		readonly id: string;
		/** Relative to the project root. */
		readonly file: string;
		/** The control's state after the write; null for a `control.changed` (read the control again). */
		readonly state: ControlState | null;
	};
	/** The execution an `execution.*` change is about; absent otherwise. */
	readonly execution?: {
		readonly uid: string;
		readonly id: string;
		/** Relative to the project root. */
		readonly file: string;
		/** How it ended, for `execution.ended`. */
		readonly outcome?: string;
	};
}

/**
 * A mounted document created, edited, renamed or deleted outside ShipFR while the service runs (SHIP-13.12), or
 * created or updated by ShipFR (ADR 0017). Mounting or unmounting gives `project.edited` only: documents that come
 * into or leave view that way give none.
 */
export interface DocumentChange {
	readonly kind: "document.changed";
	readonly origin: ChangeOrigin;
	readonly project: RecordChange["project"];
	readonly issue: null;
	readonly document: ChangedDocument;
	/**
	 * The document's revision now; null when it is no longer a document (deleted, moved away, excluded, too large or not
	 * text).
	 */
	readonly revision: string | null;
	readonly fields: null;
	/** Who saved it, for a `doc create` or `doc update` that named an actor (a browser's is the local user, ADR 0024). */
	readonly actor?: string;
	/** The save added a secret because it said `allow_secret` (ADR 0033); its activity entry records it. */
	readonly allow_secret?: true;
}

/**
 * A machine-wide setting (`limits.*` or `retention.*`) that `setSettings` changed through the service (ADR 0034): the
 * settings screen shows the new value without a reload. Not in the activity log, which is per project. A write that
 * leaves the value as it was gives none.
 */
export interface SettingsChange {
	readonly kind: "settings.changed";
	readonly origin: "shipfr";
	/** None: a setting is the machine's, not a project's. */
	readonly project: null;
	readonly issue: null;
	readonly revision: null;
	readonly fields: null;
	readonly name: SettingName;
	/** The value in effect before, its default when it wasn't set. */
	readonly previous: SettingValue;
	/** The value in effect now, its default once unset. */
	readonly value: SettingValue;
}

/** Why a stream got `resync` instead of the events after its cursor. */
export type ResyncReason = "other_run" | "too_old" | "ahead" | "malformed";

/** Why the service ended the stream. */
export type StoppedReason = "asked" | "idle" | "signal";

/**
 * One event on the service's stream (`GET /v1/events`). Each carries a `cursor`, `<run>.<seq>`: the run is new at
 * each service start, and seq counts that run's changes from 1 (0 before the first). It is the SSE `id`, so a client
 * that reconnects with `Last-Event-ID` gets the changes after it.
 * - `change`: one write.
 * - `ready`: the stream is live; any changes after the client's cursor came before it. Sent on every connect.
 * - `resync`: the changes after the client's cursor can't be given (see `ResyncReason`); read everything again.
 * - `stopped`: the service is stopping; the stream ends after this event.
 */
export type ServiceEvent =
	| (Change & { readonly type: "change"; readonly cursor: string; readonly at: string })
	| { readonly type: "ready"; readonly cursor: string }
	| { readonly type: "resync"; readonly cursor: string; readonly reason: ResyncReason }
	| { readonly type: "stopped"; readonly cursor: string; readonly reason: StoppedReason };

export type ServiceEventType = ServiceEvent["type"];

export const SERVICE_EVENT_TYPES: readonly ServiceEventType[] = [
	"change",
	"ready",
	"resync",
	"stopped",
];

/** `GET`: the event stream, `text/event-stream`; the SSE `event` is the event's `type` and `id` its cursor. */
export const EVENTS_ROUTE = "/v1/events";

/** A review as a change names it (ADR 0026). */
export interface ChangeReview {
	/** Null only for a `review.changed` whose file has no valid `uid` (or had none when last read). */
	readonly uid: string | null;
	/** `<issue ID>-r<n>`, from the file name when the frontmatter has no valid one. */
	readonly id: string;
	/** Relative to the project root. */
	readonly file: string;
	/** What the review decides; null for a `review.changed` (read the review again). */
	readonly decision: ReviewDecision | null;
	/** The review file's revision, for a review an `issue.edited` wrote with its move (`revision` is the issue file's then). */
	readonly revision?: string;
}
