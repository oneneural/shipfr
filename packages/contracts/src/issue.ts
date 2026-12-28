import type { ClaimView } from "./claim.ts";
import type { IssueComments } from "./comment.ts";
import type { CycleLink } from "./cycle.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { DocumentRefusal } from "./docs.ts";
import type { EpicLink } from "./epic.ts";
import type { EvidenceStaleReason, IssueEvidence } from "./evidence.ts";
import type { ExecutionView } from "./execution.ts";
import type { IssueGitLinks } from "./git-link.ts";
import type { MilestoneLink } from "./milestone.ts";
import type { ProjectSummary } from "./records.ts";
import type { ReleaseLink, ShippedIn } from "./release.ts";
import type { RequestView } from "./request.ts";
import type { IssueReviews, PlanState, UnverifiedReason } from "./review.ts";
import type { SecretDetails } from "./secrets.ts";
import type { IssueListView } from "./view.ts";
import type { WorkflowState } from "./workflow.ts";

/**
 * A state's slug (ADR 0012): one of the project's workflow states, shown with its label. A project without a
 * workflow uses the simple preset: `todo`, `in_progress`, `review`, `done` and `canceled`.
 */
export type IssueStatus = string;

/**
 * Why an issue is blocked (ADR 0012, brief section 9.3): it waits on another issue, a person's decision, a credential
 * or the environment, someone outside the project, or conflicting work.
 */
export type BlockedType = "prerequisite" | "decision" | "environment" | "external" | "conflict";

export const BLOCKED_TYPES: readonly BlockedType[] = [
	"prerequisite",
	"decision",
	"environment",
	"external",
	"conflict",
];

/** How text output shows each blocked type; files and `--json` keep the slug. */
export const BLOCKED_TYPE_LABEL: Readonly<Record<BlockedType, string>> = {
	prerequisite: "Prerequisite",
	decision: "Decision",
	environment: "Environment",
	external: "External",
	conflict: "Conflict",
};

export type Priority = "urgent" | "high" | "medium" | "low";

/** Most urgent first. */
export const PRIORITIES: readonly Priority[] = ["urgent", "high", "medium", "low"];

/** How text output shows each priority; files and `--json` keep the slug. */
export const PRIORITY_LABEL: Readonly<Record<Priority, string>> = {
	urgent: "Urgent",
	high: "High",
	medium: "Medium",
	low: "Low",
};

export type EstimateUnit = "points" | "hours" | "days";

export const ESTIMATE_UNITS: readonly EstimateUnit[] = ["points", "hours", "days"];

/** How much work an issue is: a positive number of points, hours or days (ADR 0001). */
export interface Estimate {
	readonly value: number;
	readonly unit: EstimateUnit;
}

/**
 * - `ok`: the file is valid v1.
 * - `read_only`: the file has a newer schema; it is shown as far as v1 allows and never written.
 * - `invalid`: the file breaks v1 or can't be read; it is shown with its diagnostics and never written.
 */
export type IssueState = "ok" | "read_only" | "invalid";

/**
 * One file in `.shipfr/issues/`. A value is null (or empty, or false) when the file doesn't have it or it breaks
 * its rule; the diagnostics say which.
 */
export interface IssueSummary {
	readonly uid: string | null;
	/** The readable ID, such as `ATL-42`. */
	readonly id: string | null;
	readonly title: string | null;
	readonly status: IssueStatus | null;
	readonly priority: Priority | null;
	/** Omitted or null in the file is false. The other blocked keys mean something only while this is true. */
	readonly blocked: boolean;
	/** Null when the file has none: a v1 blocked issue without a type is shown with the type unspecified. */
	readonly blocked_type: BlockedType | null;
	/** The note saying why it is blocked. */
	readonly blocked_reason: string | null;
	/** Who acts next, a person or an agent. */
	readonly blocked_owner: string | null;
	/** What unblocks the issue. */
	readonly blocked_next_action: string | null;
	/** The accountable person (ADR 0029): whoever answers for the issue. */
	readonly assignee: string | null;
	/** The agent profile the work is delegated to (ADR 0029, an ADR 0014 profile name); null when none. */
	readonly delegate: string | null;
	readonly labels: readonly string[];
	/**
	 * How far the issue's acceptance criteria and Definition of Done are checked (ADR 0012), derived from its body on
	 * each read and never stored; null when the body can't be read.
	 */
	readonly criteria_progress: CriteriaProgress | null;
	/** Relative to the project root, with `/` separators. */
	readonly file: string;
	readonly state: IssueState;
	/** True only when `state` is `ok`: ShipFR would write this file. */
	readonly valid: boolean;
	readonly diagnostics: readonly Diagnostic[];
	/** The revision of the file's exact bytes (`sha256:` and the hex digest); null when it can't be read. */
	readonly revision: string | null;
	/**
	 * When the file last changed on this machine: its modification time, ISO 8601 in UTC; null when it can't be read.
	 * Derived on each read and never written to the file (ADR 0001 reserves `updated_at` for derivation). Anything
	 * that rewrites the file sets it, an editor or a `git checkout` as much as ShipFR, so it says when the file changed
	 * here, not when its content was last decided.
	 */
	readonly updated_at: string | null;
	/**
	 * Its place in the project's manual order (ADR 0018), as stored; null when it has none (or a bad one, with a
	 * `rank.invalid` warning), so it sorts at its readable number. Absent only from a service older than v0.11.
	 */
	readonly rank?: string | null;
}

export interface IssueDetail extends IssueSummary {
	readonly project_uid: string | null;
	readonly created_at: string | null;
	/**
	 * A free slug (ADR 0017), such as `feature` or `bug`; ShipFR gives none a meaning. Null when the file has none.
	 * Absent only from a service older than v0.10.
	 */
	readonly type?: string | null;
	/**
	 * The parent issue's UID (ADR 0017), as stored; null for a top-level issue. The parent's children are derived from
	 * it. Absent only from a service older than v0.10.
	 */
	readonly parent_uid?: string | null;
	/**
	 * The UID of the milestone the issue is filed under (ADR 0017), as stored; null when it has none. Absent only from
	 * a service older than v0.10.
	 */
	readonly milestone_uid?: string | null;
	/**
	 * The UID of the epic the issue is in (ADR 0031), as stored. Absent when it has none, so a project without epics
	 * reads as before.
	 */
	readonly epic_uid?: string | null;
	/**
	 * The UID of the cycle the issue is in (ADR 0031), as stored. Absent when it has none, so a project without cycles
	 * reads as before.
	 */
	readonly cycle_uid?: string | null;
	/**
	 * The UID of the release the issue is planned for (ADR 0031), as stored. Absent when it has none, so a project
	 * without releases reads as before.
	 */
	readonly release_uid?: string | null;
	readonly estimate: Estimate | null;
	/** A `YYYY-MM-DD` date. */
	readonly due: string | null;
	/**
	 * Issue UIDs of this project, as stored; a mapping entry that names the issue's own project is read as its plain UID
	 * (ADR 0013).
	 */
	readonly blocked_by: readonly string[];
	/**
	 * The `blocked_by` entries that name an issue in another project (ADR 0013), in file order. Absent when there are
	 * none, so an issue without one reads as before.
	 */
	readonly cross_project_blocked_by?: readonly CrossProjectEntry[];
	/**
	 * The issues this one is related to (ADR 0031), as written in its file, in file order, each issue once: a UID of
	 * this project (a mapping naming the issue's own project read as its plain UID), or a mapping for another
	 * project's issue. Absent when the file has none.
	 */
	readonly related?: readonly LinkEntry[];
	/** The issue this one duplicates (ADR 0031), as written, in the same forms. Absent when the file has none. */
	readonly duplicate_of?: LinkEntry;
	/**
	 * Linked documents (ADR 0010, decision-31): paths relative to the project root, as stored, in file order. Stored on
	 * the issue only; the document is never written.
	 */
	readonly documents: readonly string[];
	/** The text after the closing `---` line, as written; null when the file can't be parsed. */
	readonly body: string | null;
	/** The 1-based file line the body starts on, to place a criterion's `line` in the body; null with no body. */
	readonly body_line: number | null;
	/** The acceptance criteria and Definition of Done read from the body (ADR 0012); null when there is no body. */
	readonly criteria: IssueCriteria | null;
	/**
	 * The issue's plan and its revision (ADR 0026), derived from the body on each read and never stored; null when the
	 * body has no Plan section, only blank lines under it, or can't be read. Absent only from a service older than v0.12.
	 */
	readonly plan?: IssuePlan | null;
}

/** An issue's plan (ADR 0026): the body section `issue note --section plan` writes, and the revision of its text. */
export interface IssuePlan {
	/**
	 * `sha256:` and the 64 hex digits of the plan's text: its lines joined by LF, blank lines at both ends left out. A
	 * change of line endings or of those blank lines keeps it; any other edit, by ShipFR or by hand, changes it. Clients
	 * show its first 12 hex digits, as for a file's revision.
	 */
	readonly revision: string;
	/** The heading's text as the file has it: `Plan`, or Backlog.md's `Implementation Plan`. */
	readonly section: string;
	/** The heading's line in the file, 1-based. */
	readonly line: number;
}

/** The two task lists an issue's body may hold (ADR 0012), in the order they are shown. */
export type CriteriaSection = "acceptance_criteria" | "definition_of_done";

export const CRITERIA_SECTIONS: readonly CriteriaSection[] = [
	"acceptance_criteria",
	"definition_of_done",
];

/** The heading of each section in the body, and how text output names it. */
export const CRITERIA_SECTION_LABEL: Readonly<Record<CriteriaSection, string>> = {
	acceptance_criteria: "Acceptance criteria",
	definition_of_done: "Definition of Done",
};

/** The prefix of each section's IDs: `AC-1`, `DOD-1`. */
export const CRITERIA_PREFIX: Readonly<Record<CriteriaSection, "AC" | "DOD">> = {
	acceptance_criteria: "AC",
	definition_of_done: "DOD",
};

/** One item of a section: `- [ ] AC-1 text`. */
export interface Criterion {
	/** `AC-<n>` or `DOD-<n>`; null for an item without a valid ID (a `criteria.missing_id` note), which commands can't name. */
	readonly id: string | null;
	/** The item's text, trimmed, without the `~~` of a removed item. */
	readonly text: string;
	/** Self-reported: a box someone checked, not evidence that a test passed. */
	readonly checked: boolean;
	/** Struck through (`~~text~~`): kept with its ID, never counted, never checked. */
	readonly removed: boolean;
	/** The 1-based line of the item in the file. */
	readonly line: number;
}

/** One section's items in body order, and the progress derived from them (never stored). */
export interface CriteriaList {
	readonly items: readonly Criterion[];
	/** Checked items that are not removed. */
	readonly checked: number;
	/** Items that are not removed. */
	readonly total: number;
}

/** One section's progress: checked items out of those that are not removed. */
export interface SectionProgress {
	readonly checked: number;
	readonly total: number;
}

/** Both sections' progress, for lists (`IssueSummary.criteria_progress`). */
export interface CriteriaProgress {
	readonly acceptance_criteria: SectionProgress;
	readonly definition_of_done: SectionProgress;
}

export interface IssueCriteria {
	readonly acceptance_criteria: CriteriaList;
	readonly definition_of_done: CriteriaList;
	/** Always true: checked means someone checked the box, not that it was verified. */
	readonly checked_is_self_reported: true;
}

/** What a criteria command does: add new items, or check, uncheck or remove (strike through) items by ID. */
export type CriteriaAction = "add" | "check" | "uncheck" | "remove";

/** Why a criteria command can't change an item it names (`not_found.criterion`'s `details.reason`). */
export type CriterionRefusal = "missing" | "removed" | "duplicate";

/** One criteria command on one section, as part of an issue edit (ADR 0012). */
export interface CriteriaEditInput {
	readonly section: CriteriaSection;
	readonly action: CriteriaAction;
	/**
	 * `check`, `uncheck`, `remove`: the items, as `AC-2` or `DOD-2` (the section's prefix, any case), each once, at
	 * least one.
	 */
	readonly ids?: readonly string[];
	/**
	 * `add`: the new items' texts in order, each a non-empty single line without control characters, not wrapped in
	 * `~~`; at least one. They are numbered from one more than the section's highest number, removed items included.
	 */
	readonly texts?: readonly string[];
}

/**
 * Sets the box of one task-list item in the body (SHIP-271.8): the line `- [ ] text` (any bullet, `1.` or `1)`, any
 * indent, inside a block quote too) on file line `line`, changing only the character between the brackets. An
 * acceptance criterion or Definition of Done item is fenced on a claimed issue like a criteria check (ADR 0012); any
 * other task item is open, under the revision check.
 */
export interface TaskItemInput {
	/** The item's line in the file, 1-based, as `Criterion.line` and diagnostics count it. */
	readonly line: number;
	/** `true` checks it (`x`), `false` unchecks it (a space). Already so: nothing changes. */
	readonly checked: boolean;
}

/**
 * A write to one `##` section of an issue's body (ADR 0017): append a dated, attributed entry, or set the section's
 * whole text. Every other byte of the file stays.
 */
export interface SectionEditInput {
	/**
	 * The section's heading text, compared trimmed and ignoring case: a non-empty single line without `#`. The short
	 * names in `SECTION_SHORT_NAMES` (`plan`, `notes`, `summary`) also match Backlog.md's headings. Acceptance criteria
	 * and Definition of Done are refused: their commands keep their IDs and claim fence.
	 */
	readonly name: string;
	/**
	 * `append` adds `<date> <who>: <text>` after the section's text (today in UTC; the session's agent profile, else
	 * the actor), or the text under `<date> <who>:` on a line of its own when it starts with a block, such as a code
	 * fence or a list; `set` replaces the text under the heading, writing only the lines that differ. A missing section is
	 * added at the end of the body either way.
	 */
	readonly mode: SectionMode;
	/**
	 * Markdown, at most 1 MiB in UTF-8, without NUL; blank lines before it and line breaks after it are trimmed, and it must not be blank. It must
	 * not end the section early: no level-1 or level-2 heading outside fenced code (use `###`), no fence left open.
	 */
	readonly text: string;
}

export type SectionMode = "append" | "set";

/**
 * The short section names (ADR 0017, SHIP-282.8): each matches, in this order, ShipFR's heading and Backlog.md's, and a
 * missing section is written with the first.
 */
export const SECTION_SHORT_NAMES: Readonly<Record<string, readonly string[]>> = {
	plan: ["Plan", "Implementation Plan"],
	notes: ["Notes", "Implementation Notes"],
	summary: ["Summary", "Final Summary"],
};

/** What a section write did. */
export interface SectionEdit {
	/** The section's heading text as the file has it now (closing `#`s and spaces left out). */
	readonly section: string;
	readonly mode: SectionMode;
	/** True when the section was missing and was added at the end of the body. */
	readonly created: boolean;
	/** An append's entry as written, its first line starting with the date and who wrote it; null for a set. */
	readonly entry: string | null;
	/** The heading's line in the file now, 1-based. */
	readonly line: number;
	/**
	 * The issue's plan revision after the write (ADR 0026), whichever section was written; null when it has no plan.
	 * Absent only from a service older than v0.12.
	 */
	readonly plan_revision?: string | null;
}

/** What a criteria command did with each item, and the section after it. */
export interface CriteriaEdit {
	readonly section: CriteriaSection;
	readonly action: CriteriaAction;
	/** The items it added, checked, unchecked or removed, as they are now, in the order given. */
	readonly changed: readonly Criterion[];
	/** Items already in the asked state (checked for check, unchecked for uncheck): nothing to do for them. */
	readonly already: readonly Criterion[];
	/** The section after the command. */
	readonly list: CriteriaList;
}

/** The project an issue command worked on. */
export type ProjectRef = Pick<ProjectSummary, "uid" | "key" | "name" | "path" | "state">;

/** A row of `issue list`: the issue's summary and who holds it (SHIP-260). */
export interface IssueListItem extends IssueSummary {
	/**
	 * The issue's type slug (ADR 0017), as `IssueDetail` gives it; null when the file has none. So a list can be
	 * filtered and grouped by type without reading each issue (SHIP-289.5). Absent only from a service older than v0.11.
	 */
	readonly type?: string | null;
	/** The UID of the milestone the issue is filed under, as stored; null when it has none. Absent as for `type`. */
	readonly milestone_uid?: string | null;
	/** The UID of the epic the issue is in, as stored. Absent when it has none (ADR 0031). */
	readonly epic_uid?: string | null;
	/** The UID of the cycle the issue is in, as stored. Absent when it has none (ADR 0031). */
	readonly cycle_uid?: string | null;
	/** The UID of the release the issue is planned for, as stored. Absent when it has none (ADR 0031). */
	readonly release_uid?: string | null;
	/**
	 * The UID of the issue's parent, as stored (ADR 0017), so the web filters a saved view's `parent` as `issue list`
	 * does. Absent when it has none, and from a service older than saved views.
	 */
	readonly parent_uid?: string | null;
	/** When the issue was created, as stored (ISO 8601); null when the file has none. Absent as for `type`. */
	readonly created_at?: string | null;
	/**
	 * The issue's live claim, from the runtime store, as `issue show` gives it; null when no one holds it, its lease has
	 * ended, or the runtime store can't be read (then the list has a `claims.unavailable` warning).
	 */
	readonly claim: ClaimView | null;
	/**
	 * The prerequisites it still waits on (ADR 0013's rule, as ready work judges them; a canceled one counts as done),
	 * each once: this project's in file order, then other projects'. Absent when none is open, on an issue that is
	 * itself done or canceled, while the workflow is invalid (`states` is empty), and from a service older than v0.13.
	 */
	readonly waits_on?: readonly IssueWait[];
}

/** A prerequisite that is still open, as a list's row names it (SHIP-433.3). `issue show` gives the rest. */
export interface IssueWait {
	readonly uid: string;
	/**
	 * Its readable ID. Null when no issue has the UID, and for an issue in a project that is archived, unavailable or not
	 * registered here: it counts as open, and nothing more is said of it.
	 */
	readonly id: string | null;
	/** The other project's UID, for an issue in another project; absent in the issue's own project. */
	readonly project_uid?: string;
}

/** What `issue list` sorts by (ADR 0031): the project's manual order, or a field, as the web sorts. */
export const ISSUE_SORT_KEYS = ["manual", "priority", "created", "updated", "title", "id"] as const;
export type IssueSortKey = (typeof ISSUE_SORT_KEYS)[number];
export type SortDirection = "asc" | "desc";

/** A reference filter's value as resolved: the record (or issue) by UID and ID, or `none` for the issues without one. */
export type RefFilter = { readonly uid: string; readonly id: string } | "none";

export interface IssueList {
	readonly project: ProjectRef;
	/**
	 * The saved view the list ran (`view`, ADR 0031): its query applies first, then the filters asked for, which the
	 * `*_filter` fields below name. Absent when no view was asked.
	 */
	readonly view?: IssueListView;
	/** The statuses asked for (slugs), in workflow order, or null for every issue. */
	readonly status_filter: readonly IssueStatus[] | null;
	/** True for only blocked issues, false for only issues not blocked, null for both. */
	readonly blocked_filter: boolean | null;
	/** The parent asked for (`parent`), with its UID and ID: only its children are listed. Absent when not asked. */
	readonly parent_filter?: { readonly uid: string; readonly id: string };
	/** The milestone asked for (`milestone`), with its UID and ID: only its issues are listed. Absent when not asked. */
	readonly milestone_filter?: { readonly uid: string; readonly id: string };
	/**
	 * The epic asked for (`epic`), with its UID and ID: only its issues are listed; `none` when only issues in no epic
	 * are. Absent when not asked.
	 */
	readonly epic_filter?: { readonly uid: string; readonly id: string } | "none";
	/**
	 * The cycle asked for (`cycle`), with its UID and ID (`current` resolved to the cycle holding today): only its
	 * issues are listed; `none` when only issues in no cycle are. Absent when not asked.
	 */
	readonly cycle_filter?: { readonly uid: string; readonly id: string } | "none";
	/**
	 * The release asked for (`release`), with its UID and ID: only the issues planned for it are listed; `none` when
	 * only issues in no release are. Absent when not asked.
	 */
	readonly release_filter?: { readonly uid: string; readonly id: string } | "none";
	/** The labels asked for (`label`), trimmed, each once, in the order given. Absent when not asked. */
	readonly label_filter?: readonly string[];
	/** The assignees asked for (`assignee`), as for `label_filter`. Absent when not asked. */
	readonly assignee_filter?: readonly string[];
	/** The delegates asked for (`delegate`), as for `label_filter`. Absent when not asked. */
	readonly delegate_filter?: readonly string[];
	/** The types asked for (`type`), in lowercase, as for `label_filter`. Absent when not asked. */
	readonly type_filter?: readonly string[];
	/**
	 * Every reference filter as resolved (ADR 0031), present whenever the filter is used, with one value or several:
	 * each a `{ uid, id }` or `none`, in the order given. The singular `*_filter` above is present, as before, only
	 * when exactly one value was given (and, for `parent` and `milestone`, that value isn't `none`).
	 */
	readonly parent_filters?: readonly RefFilter[];
	readonly milestone_filters?: readonly RefFilter[];
	readonly epic_filters?: readonly RefFilter[];
	readonly cycle_filters?: readonly RefFilter[];
	readonly release_filters?: readonly RefFilter[];
	/** The priorities asked for (`priority`), in lowercase, `none` for no priority. Absent when not asked. */
	readonly priority_filter?: readonly string[];
	/** True for only issues with a live claim, false for only those without. Absent when not asked. */
	readonly claimed_filter?: boolean;
	/** The order asked for, when it isn't the manual order; absent for the manual order. */
	readonly sort?: {
		readonly key: Exclude<IssueSortKey, "manual">;
		readonly direction: SortDirection;
	};
	/**
	 * In the project's manual order (ADR 0018): by rank, an issue with no rank at its readable number, then by number
	 * and UID, or by `sort` when asked; this page's issues (every one when no limit was asked). A file whose status can't be read is kept by any
	 * status filter.
	 */
	readonly issues: readonly IssueListItem[];
	/** Every issue file in the project, before the filter. */
	readonly total: number;
	/** The cursor for the next page, or null on the last. */
	readonly next_cursor: string | null;
	/** The project's workflow states, in workflow order, to show each status by its label; empty while invalid. */
	readonly states: readonly WorkflowState[];
}

/**
 * How far an issue's children are (ADR 0017): those in a state of the `done` category, out of every child not in the
 * `canceled` category.
 */
export interface ChildrenProgress {
	readonly done: number;
	readonly total: number;
}

/** A `blocked_by` entry as written: a UID (this project) or a mapping naming an issue in another project (ADR 0013). */
export type LinkEntry = string | CrossProjectEntry;

/** A `blocked_by` entry that names an issue in another project (ADR 0013): both UIDs in lowercase canonical form. */
export interface CrossProjectEntry {
	readonly project_uid: string;
	readonly issue_uid: string;
}

/**
 * Why an issue in another project can't be used as it stands (ADR 0013): read in an archived project (it still counts
 * by its state), a registered project whose folder can't be read, a project no registry entry names, or a project
 * read with no issue of that UID. All but `archived` count as open.
 */
export type LinkDisclosure = "archived" | "unavailable" | "not_registered" | "unresolved";

export const LINK_DISCLOSURES: readonly LinkDisclosure[] = [
	"archived",
	"unavailable",
	"not_registered",
	"unresolved",
];

/**
 * A link to another issue, with the issue it names when there is one: a `blocked_by` entry, an issue this one blocks,
 * its parent or one of its children. In the issue's own project unless `project_uid` is set (ADR 0013).
 */
export interface Blocker {
	readonly uid: string;
	readonly resolved: boolean;
	readonly id: string | null;
	readonly title: string | null;
	readonly status: IssueStatus | null;
	/** The other project's UID, for an issue in another project; absent in the issue's own project. */
	readonly project_uid?: string;
	/** The other project's key; null when it has none or isn't read. Set with `project_uid`. */
	readonly project_key?: string | null;
	/** The other project's name; null when it isn't read. Set with `project_uid`. */
	readonly project_name?: string | null;
	/** Why the other project's issue can't be used as it stands; null when it can. Set with `project_uid`. */
	readonly disclosure?: LinkDisclosure | null;
	/** Its status's label in its own project's workflow; null when unknown. Set with `project_uid`. */
	readonly status_label?: string | null;
	/** Whether it counts as done (ADR 0013's rule). Set with `project_uid` on a prerequisite. */
	readonly done?: boolean;
}

/**
 * `issue deps <ref>` (ADR 0013): what an issue waits on and what it blocks, in its own project and across the
 * registered projects, from the read `issue show` makes.
 */
export interface IssueDeps {
	readonly project: ProjectRef;
	readonly issue: {
		readonly uid: string | null;
		readonly id: string | null;
		readonly title: string | null;
		readonly status: IssueStatus | null;
		readonly revision: string | null;
	};
	readonly blockers: readonly Blocker[];
	readonly blocks: readonly Blocker[];
	/** Projects that couldn't be read; absent when every registered project was read. */
	readonly unread?: readonly UnreadProject[];
}

/** A registered project a read across projects couldn't use (ADR 0013): left out, and said so. */
export interface UnreadProject {
	readonly uid: string;
	readonly key: string | null;
	readonly path: string;
	/** Why: its folder, workflow or issues can't be read. */
	readonly reason: "unavailable";
	readonly message: string;
}

/**
 * A `documents` entry, with the document it names when there is one. An entry resolves only when it is a document of
 * the issue's project in its listed spelling, case included (ADR 0010); otherwise `reason` says why, and the issue
 * carries a `link.document_unresolved` warning.
 */
export interface LinkedDocument {
	/** The entry as stored. */
	readonly path: string;
	readonly resolved: boolean;
	/** The key of the mount it is listed under; null when it doesn't resolve. */
	readonly mount: string | null;
	/** The document's title (ADR 0010); null when it doesn't resolve. */
	readonly title: string | null;
	/** Why it doesn't resolve; null when it does. */
	readonly reason: DocumentRefusal | null;
}

export interface IssueShow {
	readonly project: ProjectRef;
	readonly issue: IssueDetail;
	/** One per `blocked_by` entry, in file order: what the issue waits on. */
	readonly blockers: readonly Blocker[];
	/**
	 * The issues whose `blocked_by` names this one, by readable number: what it blocks (ADR 0001, derived, never
	 * stored). Read from the same scan of the project's issue files, so always current.
	 */
	readonly blocks: readonly Blocker[];
	/**
	 * The registered projects the scan for what it blocks across projects couldn't read (ADR 0013). Absent when every
	 * project was read.
	 */
	readonly unread?: readonly UnreadProject[];
	/**
	 * The issues related to this one (ADR 0031): this file's `related` entries in file order, then the issues whose
	 * `related` names this one (in this project by readable number, then across the registered projects), each issue
	 * once. Absent when there are none.
	 */
	readonly related?: readonly Blocker[];
	/** The issue its `duplicate_of` names (ADR 0031). Absent when it has none. */
	readonly duplicate_of?: Blocker;
	/**
	 * The issues whose `duplicate_of` names this one (ADR 0031, derived, never stored), in this project by readable
	 * number, then across the registered projects. Absent when there are none.
	 */
	readonly duplicates?: readonly Blocker[];
	/** One per `documents` entry, in file order. */
	readonly documents: readonly LinkedDocument[];
	/**
	 * The issue its `parent_uid` names (ADR 0017), with its ID, title and status; `resolved` false when it names no
	 * issue; null for a top-level issue. Absent only from a service older than v0.10.
	 */
	readonly parent?: Blocker | null;
	/**
	 * The issues whose `parent_uid` names this one, by readable ID (ADR 0017, derived, never stored), from the same scan
	 * as `blocks`. Absent only from a service older than v0.10.
	 */
	readonly children?: readonly Blocker[];
	/** How far the children are: `3/12 done`. Absent only from a service older than v0.10. */
	readonly children_progress?: ChildrenProgress;
	/**
	 * The milestone its `milestone_uid` names (ADR 0017), with its ID, title and status; `resolved` false when it names
	 * no milestone; null when the issue has none. Absent only from a service older than v0.10.
	 */
	readonly milestone?: MilestoneLink | null;
	/**
	 * The epic its `epic_uid` names (ADR 0031), with its ID, title and status; `resolved` false when it names no epic.
	 * Absent when the issue has none.
	 */
	readonly epic?: EpicLink;
	/**
	 * The cycle its `cycle_uid` names (ADR 0031), with its ID, name, dates and phase; `resolved` false when it names no
	 * cycle. Absent when the issue has none.
	 */
	readonly cycle?: CycleLink;
	/**
	 * The release its `release_uid` names (ADR 0031), with its ID, version, title and status; `resolved` false when it
	 * names no release. Absent when the issue has none.
	 */
	readonly release?: ReleaseLink;
	/**
	 * Each release whose frozen `shipped` list holds the issue (ADR 0031), by the number in its ID: it shipped there,
	 * whatever its status is now (a reopened issue shows both). Absent when none does.
	 */
	readonly shipped_in?: readonly ShippedIn[];
	/**
	 * The issue's live claim, from the runtime store; null when no one holds it, its lease has ended, or the runtime
	 * store can't be read (then with a `claims.unavailable` warning).
	 */
	readonly claim: ClaimView | null;
	/**
	 * The live execution under that claim (ADR 0014): its ID, state, profile, actor, session and last update; null when
	 * there is none or the runtime store can't be read.
	 */
	readonly execution: ExecutionView | null;
	/**
	 * The issue's comments (ADR 0021): how many there are and the latest `COMMENTS_SHOWN`, oldest first. Absent only
	 * from a service older than v0.11.
	 */
	readonly comments?: IssueComments;
	/**
	 * The issue's Git links (ADR 0028): the current link of each target, how many records there are, and the records
	 * whose files have errors. Absent only from a service older than v0.12.
	 */
	readonly git_links?: IssueGitLinks;
	/**
	 * The plan's state and every review of the issue (ADR 0026), oldest first, each verified, unverified or stale. Absent
	 * only from a service older than v0.12, and when `.shipfr/reviews/` can't be read (with a `reviews.unreadable`
	 * warning).
	 */
	readonly reviews?: IssueReviews;
	/**
	 * Each acceptance criterion's evidence and every evidence record (ADR 0026). Absent only from a service older than
	 * v0.12, and when `.shipfr/evidence/` can't be read (with an `evidence.unreadable` warning).
	 */
	readonly evidence?: IssueEvidence;
	/**
	 * The issue's requests to people (ADR 0029), newest first: every pending one, and those resolved since its live
	 * execution started (all of them when none is live). Absent only from a service older than v0.12, and when
	 * `.shipfr/requests/` can't be read (with a `requests.unreadable` warning).
	 */
	readonly requests?: readonly RequestView[];
	/** The project's workflow states, in workflow order, to show each status by its label; empty while invalid. */
	readonly states: readonly WorkflowState[];
}

/** The fields `issue edit` changes, in the order they are shown and inserted. */
export type EditableField =
	| "title"
	| "type"
	| "parent_uid"
	| "milestone_uid"
	| "epic_uid"
	| "cycle_uid"
	| "release_uid"
	| "status"
	| "blocked"
	| "blocked_type"
	| "blocked_reason"
	| "blocked_owner"
	| "blocked_next_action"
	| "priority"
	| "assignee"
	| "delegate"
	| "labels"
	| "estimate"
	| "due"
	| "blocked_by"
	| "related"
	| "duplicate_of"
	| "documents"
	| "body";

export const EDITABLE_FIELDS: readonly EditableField[] = [
	"title",
	"type",
	"parent_uid",
	"milestone_uid",
	"epic_uid",
	"cycle_uid",
	"release_uid",
	"status",
	"blocked",
	"blocked_type",
	"blocked_reason",
	"blocked_owner",
	"blocked_next_action",
	"priority",
	"assignee",
	"delegate",
	"labels",
	"estimate",
	"due",
	"blocked_by",
	"related",
	"duplicate_of",
	"documents",
	"body",
];

/** The fields that hold one string. */
export type TextField =
	| "title"
	| "type"
	| "parent_uid"
	| "milestone_uid"
	| "epic_uid"
	| "cycle_uid"
	| "release_uid"
	| "status"
	| "blocked_type"
	| "blocked_reason"
	| "blocked_owner"
	| "blocked_next_action"
	| "priority"
	| "assignee"
	| "delegate"
	| "due";

/**
 * One field `issue edit` changed: its value before and after. A text field or the estimate is null for no value;
 * labels, documents and blocked_by (UIDs) are `[]` for none; the body is its full text; `blocked` is a boolean, false for none.
 */
export type FieldChange =
	| { readonly field: TextField; readonly previous: string | null; readonly value: string | null }
	| { readonly field: "blocked"; readonly previous: boolean; readonly value: boolean }
	| {
			readonly field: "labels" | "documents";
			readonly previous: readonly string[];
			readonly value: readonly string[];
	  }
	| {
			/** As written: a UID for this project, a mapping for another project (ADR 0013, ADR 0031). */
			readonly field: "blocked_by" | "related";
			readonly previous: readonly LinkEntry[];
			readonly value: readonly LinkEntry[];
	  }
	| {
			/** As written, or null for none (ADR 0031). */
			readonly field: "duplicate_of";
			readonly previous: LinkEntry | null;
			readonly value: LinkEntry | null;
	  }
	| {
			readonly field: "estimate";
			readonly previous: Estimate | null;
			readonly value: Estimate | null;
	  }
	| { readonly field: "body"; readonly previous: string; readonly value: string };

/** The issues an edit of `blocked_by` named, by what happened to each, and what the issue waits on after it. */
export interface DependencyEdit {
	/** Added to `blocked_by` (add) or removed from it (remove), in the order given. */
	readonly changed: readonly Blocker[];
	/** Already listed (add) or not listed (remove): nothing to do for them. */
	readonly already: readonly Blocker[];
	/** What the issue waits on after the edit, in file order. */
	readonly blockers: readonly Blocker[];
}

/** The issues an edit of `related` named, by what happened to each, and the issue's related issues after it. */
export interface RelatedEdit {
	/** Added to `related` (add) or removed from it, on this issue or the other (remove), in the order given. */
	readonly changed: readonly Blocker[];
	/** Already related, on either side (add), or not related (remove): nothing to do for them. */
	readonly already: readonly Blocker[];
	/** This issue's `related` entries after the edit, in file order. */
	readonly related: readonly Blocker[];
}

/** The result of `issue edit`: the issue after the edit, and what changed. */
export interface IssueEdit {
	readonly project: ProjectRef;
	/** The issue as it is now. */
	readonly issue: IssueSummary;
	/** `unchanged` when the issue already had every value asked for: nothing was written. */
	readonly change: "replaced" | "unchanged";
	/** The fields whose value changed, in `EDITABLE_FIELDS` order; empty when unchanged. */
	readonly changes: readonly FieldChange[];
	/**
	 * What an edit that adds or removes dependencies did with each issue it named (ADR 0001); absent for other edits.
	 */
	readonly dependencies?: DependencyEdit;
	/** What an edit that adds or removes related issues did with each one it named (ADR 0031); absent otherwise. */
	readonly related?: RelatedEdit;
	/**
	 * The issue `duplicate_of` names after an edit that sets it, or null after one that clears it (ADR 0031); absent
	 * for other edits.
	 */
	readonly duplicate?: Blocker | null;
	/**
	 * The other issues written for a related removal (ADR 0031): an entry found on the other issue, in this project or
	 * another, is removed there in a write of its own, each reported with its own result. Absent when none was.
	 */
	readonly other_sides?: readonly IssueEdit[];
	/** What a criteria command did with each item it named (ADR 0012); absent for other edits. */
	readonly criteria?: CriteriaEdit;
	/**
	 * The issues the UIDs in `changes` name (the `parent_uid`, `blocked_by`, `related` and `duplicate_of` values, before
	 * and after), each once, in
	 * the order they first appear, so a client shows them by ID and title (SHIP-300.6); absent when no change names one.
	 */
	readonly links?: readonly Blocker[];
	/** What a section write did (ADR 0017); absent for other edits. */
	readonly section?: SectionEdit;
	/**
	 * What a status change did under the project's workflow (ADR 0012, Moves and gates); absent when the status was not
	 * asked for or already had the value asked.
	 */
	readonly move?: IssueMove;
	/**
	 * What a reopen did (ADR 0026, Reopening): a move from a `done`-category state to one in neither `done` nor
	 * `canceled`. Absent for any other edit.
	 */
	readonly reopen?: IssueReopen;
	/** The status before the edit, whether or not it was edited. */
	readonly previous_status: IssueStatus;
	readonly previous_revision: string;
	/** The revision of the file's bytes now (the same as `previous_revision` when unchanged). */
	readonly revision: string;
	/**
	 * True for a dry run (SHIP-300.6): `change`, `changes` and `issue` say what the edit would do, and nothing was
	 * written, so `revision` is still `previous_revision`. Absent for a write.
	 */
	readonly dry_run?: true;
}

/**
 * A reopen and its consequences (ADR 0026, Reopening, call D): the `reopened` review written with the move, the
 * evidence it makes stale, the approvals that still count, and the claim, which it leaves as it was. Nothing is edited
 * or deleted.
 */
export interface IssueReopen {
	/** The `reopened` review's ID (`<issue ID>-r<n>`): the one written, or a dry run's as it would be numbered now; null for a check. */
	readonly review: string | null;
	/** The reason given, as the review records it; null without one. */
	readonly reason: string | null;
	/** The issue's evidence records from before the reopen, oldest first: each is now stale (`reopened`) and no longer counts for a gate. */
	readonly evidence: readonly string[];
	/** The verified approvals of the plan as it stands, oldest first: they still count while the plan is unchanged. */
	readonly approvals: readonly string[];
	/** The issue's claim, unchanged by the reopen: null when it has none. */
	readonly claim: ClaimView | null;
	/** The consequences as sentences, the same in every client: evidence, approvals, the claim, and that no record was edited or deleted. */
	readonly consequences: readonly string[];
}

/** How an override was made, as its review records it (ADR 0026): the CLI in a terminal, or the CLI without one. */
export type OverrideVia = "terminal" | "cli";

/** The gates a move's override needs a person for (ADR 0026, call E): a missing plan approval. */
export const PERSON_GATES: readonly string[] = ["plan_approval"];

/** One reason an override skipped, as its review records it (ADR 0026): the refusal's code and message. */
export interface SkippedReason {
	readonly code: string;
	readonly message: string;
}

/** A person's override of a move (ADR 0012): the transition and the gates were skipped, for this reason. */
export interface MoveOverride {
	readonly reason: string;
	/** Who overrode: the claim holder's or the CLI actor's name; null when the caller named no one. */
	readonly actor: string | null;
	/** The reasons the move was refused and the override skipped, in the refusal's order; empty when none was. */
	readonly refused: readonly SkippedReason[];
	/**
	 * The `override` review that records it (ADR 0026), `<issue ID>-r<n>`, written with the move; null when the move
	 * was allowed anyway, so nothing was skipped and no review was written.
	 */
	readonly review: string | null;
}

/** A status change along the workflow: allowed, checked only, or overridden. */
export interface IssueMove {
	/** The state's slug before. */
	readonly from: IssueStatus;
	/** The state's slug asked for. */
	readonly to: IssueStatus;
	/** True when only checked (`--check`, `check: true`): the move would be allowed, and nothing was written. */
	readonly check: boolean;
	/** Set when a person overrode the transition and the gates; null otherwise. */
	readonly override: MoveOverride | null;
}

/** Why a move is refused: `transition`, or the gate that doesn't hold (ADR 0012, Gates). */
export type MoveReasonCode =
	| "transition"
	| "claim"
	| "prerequisites"
	| "acceptance_criteria"
	| "definition_of_done"
	/** ADR 0026's completion gates. */
	| "plan_approval"
	| "evidence"
	| "observed_evidence"
	/** A submit for review (ADR 0014) with no state of the `review` category to move to. */
	| "review_state"
	/** A submit's summary that would add a secret, as a check lists it (ADR 0033). */
	| "secret";

/** Why `plan_approval` doesn't hold (ADR 0026): the plan's state, or a review of its revision that doesn't count. */
export type PlanApprovalProblem =
	| "no_plan"
	| "no_approval"
	| "plan_changed"
	| "changes_requested"
	| "unverified"
	| "invalid"
	/** A decision given on this machine is missing or altered (`review` names it). */
	| "decision_missing";

/** Why an evidence gate doesn't hold for one acceptance criterion (ADR 0026). */
export type EvidenceGateProblem =
	| "no_id"
	| "no_evidence"
	| "stale"
	| "failed"
	| "self_reported_only";

/**
 * One reason a move is refused, in `workflow.transition_refused`'s `details.reasons`: a `code`, a `message` for a
 * person, and the facts an agent needs.
 */
export type MoveReason =
	| {
			readonly code: "transition";
			readonly message: string;
			/** The states the issue may move to from its current one, by slug. */
			readonly next: readonly string[];
	  }
	| { readonly code: "claim"; readonly message: string }
	| {
			readonly code: "review_state";
			readonly message: string;
			/** The `review` states of the workflow, by slug, in workflow order. */
			readonly review: readonly string[];
			/** The states the issue may move to from its current one, by slug. */
			readonly next: readonly string[];
	  }
	| {
			readonly code: "prerequisites";
			readonly message: string;
			/** The `blocked_by` entry as written: the prerequisite's UID. */
			readonly uid: string;
			/** The prerequisite's readable ID; null when the entry names no issue or it has none. */
			readonly id: string | null;
			/** Its state's slug; null when the entry names no issue. */
			readonly status: string | null;
			/** Its state's category; null when the entry names no issue or its state isn't one of the workflow's. */
			readonly category: string | null;
			/** For an issue in another project (ADR 0013): that project's UID; absent in the issue's own project. */
			readonly project_uid?: string;
			/** That project's key; null when it has none or isn't read. Set with `project_uid`. */
			readonly project_key?: string | null;
			/** Why that project's issue can't be used as it stands; null when it can. Set with `project_uid`. */
			readonly disclosure?: LinkDisclosure | null;
	  }
	| {
			readonly code: "acceptance_criteria" | "definition_of_done";
			readonly message: string;
			/** The item's ID (`AC-2`); null for an item without one. */
			readonly id: string | null;
			readonly text: string;
	  }
	| {
			readonly code: "plan_approval";
			readonly message: string;
			readonly problem: PlanApprovalProblem;
			/** The plan's state now, from the verified reviews. */
			readonly state: PlanState;
			/** The review the reason is about (`ATL-44-r2`); null for no plan or no approval. */
			readonly review: string | null;
			/** Why that review doesn't count, for `unverified`; null otherwise. */
			readonly unverified: UnverifiedReason | null;
	  }
	| {
			readonly code: "evidence" | "observed_evidence";
			readonly message: string;
			readonly problem: EvidenceGateProblem;
			/** The acceptance criterion's ID (`AC-2`); null for an item without one. */
			readonly id: string | null;
			readonly text: string;
			/** The evidence record the reason is about (`ATL-44-ev1`); null when there is none. */
			readonly evidence: string | null;
			/** Why that record is stale, for `stale`; empty otherwise. */
			readonly stale: readonly EvidenceStaleReason[];
	  }
	| ({
			/**
			 * A submit's summary would add a secret to its execution file (ADR 0033): listed by a check, which writes
			 * nothing; a submit itself is refused with `content.secret`. Where it is, never the value.
			 */
			readonly code: "secret";
			readonly message: string;
	  } & SecretDetails);

/** The result of `issue create`: the new issue as `issue show` reads it back, with its revision. */
export interface IssueCreate {
	readonly project: ProjectRef;
	readonly issue: IssueDetail;
	/**
	 * True for a dry run (SHIP-300.6): `issue` is what the new file would hold, with the ID it would take now, and
	 * nothing was written. Absent for a create.
	 */
	readonly dry_run?: true;
}

/**
 * Whether a live claim is held by someone other than the issue's delegate (ADR 0029): the claim's agent profile, or its
 * actor when it has none, compared ignoring case. False with no claim or no delegate.
 */
export function claimedPastDelegate(
	claim: { readonly actor: string; readonly agent: string | null } | null,
	delegate: string | null,
): boolean {
	if (claim === null || delegate === null) return false;
	return (claim.agent ?? claim.actor).toLowerCase() !== delegate.toLowerCase();
}
