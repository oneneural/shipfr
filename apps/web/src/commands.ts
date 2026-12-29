import {
	type Blocker,
	type BulkChange,
	type IssueStatus,
	PRIORITIES,
	PRIORITY_LABEL,
	type Priority,
	type ProjectSummary,
	type WorkflowState,
} from "@shipfr/contracts";
import type { CycleChoice } from "./cycles.ts";
import { allowedMoves, type EditField, type FieldValue } from "./edits.ts";
import type { EpicChoice } from "./epics.ts";
import type { IssueView } from "./issue-view.ts";
import type { LinkChange } from "./linking.ts";
import { type RecoverFrom, recoverView } from "./recent-views.ts";
import type { ReleaseChoice } from "./releases.ts";
import { isArchived, projectName, projectRef } from "./state.ts";
import type { Theme } from "./theme.ts";
import type { Direction } from "./undo.ts";

/**
 * The app's commands, in one registry (SHIP-299.1): what each is called, its shortcut, when it applies and what it
 * does. The command palette (⌘K) lists them; SHIP-299.2's shortcut map and reference read the same list. Each command
 * is plain data over a `CommandContext` (what is in view) and `CommandActions` (what the app can do), so the rules are
 * tested without a page. Commands only run what the web already does: navigation, and ADR 0020's writes.
 */

/**
 * One step of a shortcut: keys pressed together, as written on the keys. `Mod` is ⌘ on a Mac and Ctrl elsewhere;
 * `Shift` and `Alt` are themselves; a letter is upper-case; other keys go by their `KeyboardEvent.key` (`ArrowUp`,
 * `Enter`, `Escape`, `Home`, `?`, `/`).
 */
type Keys = readonly string[];
/** A shortcut: one step (`[["C"]]`, `[["Mod", "K"]]`), or steps pressed in turn (G then B: `[["G"], ["B"]]`). */
export type Shortcut = readonly Keys[];

/** The reference's groups of shortcuts, in its order. */
export type ShortcutGroup = "general" | "go" | "issue" | "list";

export const SHORTCUT_GROUP_LABEL: Readonly<Record<ShortcutGroup, string>> = {
	general: "General",
	go: "Go to",
	issue: "Issue",
	list: "List and board",
};

/**
 * One entry of the shortcut map (SHIP-299.2): the one place the app's keys are written. The palette's chips, the
 * reference (`?`) and the handlers (`shortcuts.ts`) all read it, so they can't disagree.
 */
export interface ShortcutEntry {
	/** Stable; a command with a shortcut has the same ID (`go.backlog`). */
	readonly id: string;
	readonly title: string;
	readonly group: ShortcutGroup;
	/** Its keys: the first is the one a command's chips show; each other one works too (J or ↓). */
	readonly keys: readonly Shortcut[];
	/** Fires while typing and over menus too: only ⌘K and ⌘⇧P, which no field or menu takes. */
	readonly anywhere?: true;
	/** How many of its keys the reference lists, when the rest go on in the same way (1, 2, 3 …). */
	readonly listed?: number;
	/** A held key repeats it: the moves only. */
	readonly repeats?: true;
}

/** The app's every shortcut, by group, in the reference's order. */
export const SHORTCUTS: readonly ShortcutEntry[] = [
	{
		id: "palette",
		title: "Command palette",
		group: "general",
		keys: [[["Mod", "K"]]],
		anywhere: true,
	},
	{ id: "reference", title: "Keyboard shortcuts", group: "general", keys: [[["?"]]] },
	{ id: "go.search", title: "Search", group: "general", keys: [[["/"]], [["G"], ["S"]]] },
	{
		id: "go.project",
		title: "Switch project",
		group: "general",
		keys: [[["Mod", "Shift", "P"]]],
		anywhere: true,
	},
	// One key for the text of the page: an open issue's description (SHIP-427), or the document (SHIP-305.5).
	{
		id: "text.edit",
		title: "Edit the issue's description, or the document",
		group: "general",
		keys: [[["E"]]],
	},
	{ id: "back", title: "Back to the previous selection", group: "general", keys: [[["B"]]] },
	// [ as in Linear; the sidebar is on the left (SHIP-299.6).
	{ id: "sidebar.toggle", title: "Toggle the sidebar", group: "general", keys: [[["["]]] },
	{ id: "go.home", title: "Home", group: "go", keys: [[["G"], ["H"]]] },
	{ id: "go.my-work", title: "My work", group: "go", keys: [[["G"], ["W"]]] },
	// N for iNbox: I is the Issues' (SHIP-333.3).
	{ id: "go.inbox", title: "Inbox", group: "go", keys: [[["G"], ["N"]]] },
	{ id: "go.projects", title: "Projects", group: "go", keys: [[["G"], ["P"]]] },
	{ id: "go.overview", title: "Overview", group: "go", keys: [[["G"], ["O"]]] },
	{ id: "go.issues", title: "Issues", group: "go", keys: [[["G"], ["I"]]] },
	{ id: "go.backlog", title: "Backlog", group: "go", keys: [[["G"], ["B"]]] },
	// X, the blocked mark: B is the Backlog's.
	{ id: "go.blocked", title: "Blocked", group: "go", keys: [[["G"], ["X"]]] },
	{ id: "go.milestones", title: "Milestones", group: "go", keys: [[["G"], ["M"]]] },
	{ id: "go.epics", title: "Epics", group: "go", keys: [[["G"], ["E"]]] },
	// Only once the project has a cycle (ADR 0031).
	{ id: "go.cycles", title: "Cycles", group: "go", keys: [[["G"], ["C"]]] },
	// Only once the project has a release (ADR 0031).
	{
		id: "go.releases",
		title: "Releases, once there is one",
		group: "go",
		keys: [[["G"], ["R"]]],
	},
	// L for changeLog: C is the Cycles' and R the Releases'.
	{ id: "go.changelog", title: "Changelog", group: "go", keys: [[["G"], ["L"]]] },
	{ id: "go.docs", title: "Docs", group: "go", keys: [[["G"], ["D"]]] },
	// The design guide's G then A: the project's agents in a project, else every project's (SHIP-314.1).
	{ id: "go.agents", title: "Agents", group: "go", keys: [[["G"], ["A"]]] },
	// V for the events it lists: A is the Agents' (SHIP-314.3).
	{ id: "go.activity", title: "Activity", group: "go", keys: [[["G"], ["V"]]] },
	// The comma, as settings goes in most apps: S is search's (ADR 0034).
	{ id: "settings.open", title: "Settings", group: "go", keys: [[["G"], [","]]] },
	{ id: "create.issue", title: "New issue", group: "issue", keys: [[["C"]]] },
	// From the row C opens, Shift+Enter goes on to it with what is typed (SHIP-430.2).
	{
		id: "create.issue-full",
		title: "New issue with all fields",
		group: "issue",
		keys: [[["Shift", "C"]]],
	},
	{ id: "issue.status", title: "Change status", group: "issue", keys: [[["S"]]] },
	{ id: "issue.priority", title: "Change priority", group: "issue", keys: [[["P"]]] },
	{ id: "issue.assignee", title: "Change assignee", group: "issue", keys: [[["A"]]] },
	// M for message: C makes an issue (SHIP-428). G then M is still the Milestones.
	{ id: "comment.write", title: "Comment on the open issue", group: "issue", keys: [[["M"]]] },
	// Its choice is on the Settings screen; without one, or when there is something to choose first, the menu opens.
	{ id: "issue.open-default", title: "Open in your default tool", group: "issue", keys: [[["O"]]] },
	// A key only chooses; Send, which names the choice, sends it (SHIP-433.2).
	{
		id: "question.choose",
		title: "Choose one of the answers on screen",
		group: "issue",
		keys: ["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((key) => [[key]]),
		listed: 3,
	},
	{
		id: "list.down",
		title: "Next in the list",
		group: "list",
		keys: [[["J"]], [["ArrowDown"]]],
		repeats: true,
	},
	{
		id: "list.up",
		title: "Previous in the list",
		group: "list",
		keys: [[["K"]], [["ArrowUp"]]],
		repeats: true,
	},
	{ id: "list.first", title: "First in the list", group: "list", keys: [[["Home"]]] },
	{ id: "list.last", title: "Last in the list", group: "list", keys: [[["End"]]] },
	{
		id: "board.left",
		title: "Column to the left (board)",
		group: "list",
		keys: [[["H"]], [["ArrowLeft"]]],
		repeats: true,
	},
	{
		id: "board.right",
		title: "Column to the right (board)",
		group: "list",
		keys: [[["L"]], [["ArrowRight"]]],
		repeats: true,
	},
	{ id: "list.open", title: "Open the selected one", group: "list", keys: [[["Enter"]]] },
	{
		id: "list.close",
		title: "Close the open issue, or clear the selection",
		group: "list",
		keys: [[["Escape"]]],
	},
	{ id: "list.filter", title: "Filter", group: "list", keys: [[["F"]]] },
	// A bulk edit's selection (ADR 0031, SHIP-337.10): S, P and A then act on it, and Esc clears it.
	{
		id: "select.toggle",
		title: "Select the issue for a bulk edit",
		group: "list",
		keys: [[["X"]]],
	},
	{
		id: "select.down",
		title: "Extend the selection down",
		group: "list",
		keys: [[["Shift", "ArrowDown"]], [["Shift", "J"]]],
		repeats: true,
	},
	{
		id: "select.up",
		title: "Extend the selection up",
		group: "list",
		keys: [[["Shift", "ArrowUp"]], [["Shift", "K"]]],
		repeats: true,
	},
	{ id: "select.all", title: "Select every issue in view", group: "list", keys: [[["Mod", "A"]]] },
	{
		id: "order.up",
		title: "Move up in its group",
		group: "list",
		keys: [[["Alt", "ArrowUp"]]],
		repeats: true,
	},
	{
		id: "order.down",
		title: "Move down in its group",
		group: "list",
		keys: [[["Alt", "ArrowDown"]]],
		repeats: true,
	},
	{
		id: "order.top",
		title: "Move to its group's top",
		group: "list",
		keys: [[["Alt", "Shift", "ArrowUp"]]],
	},
	{
		id: "order.bottom",
		title: "Move to its group's bottom",
		group: "list",
		keys: [[["Alt", "Shift", "ArrowDown"]]],
	},
	{
		id: "board.move-left",
		title: "Move to the column to the left (board)",
		group: "list",
		keys: [[["Alt", "ArrowLeft"]]],
	},
	{
		id: "board.move-right",
		title: "Move to the column to the right (board)",
		group: "list",
		keys: [[["Alt", "ArrowRight"]]],
	},
	// Never while typing, so the field's own undo is untouched. Not ⌘Y or Ctrl+Y: ⌘Y is Chrome's History on a Mac.
	{ id: "move.undo", title: "Undo the last move", group: "list", keys: [[["Mod", "Z"]]] },
	{
		id: "move.redo",
		title: "Redo the move undone last",
		group: "list",
		keys: [[["Mod", "Shift", "Z"]]],
	},
];

/** The entry with this ID; every ID the app binds is in the map. */
export function shortcutEntry(id: string): ShortcutEntry | undefined {
	return SHORTCUTS.find((entry) => entry.id === id);
}

/** An entry's first shortcut (the one chips show), or null when the map has none for the ID. */
export function shortcutOf(id: string): Shortcut | null {
	return shortcutEntry(id)?.keys[0] ?? null;
}

/** Opens and closes the palette, from anywhere, typing included. */
export const PALETTE_SHORTCUT: Shortcut = shortcutOf("palette") ?? [["Mod", "K"]];

/** The projects page (SHIP-299.3): every registered project, with its health. */
export const PROJECTS_HREF = "/projects";

/** Home (SHIP-299.4): what needs attention, what is ready and what changed, across every project. */
export const HOME_HREF = "/";

/** My work (SHIP-299.4): the issues assigned to or claimed by you, across every project. */
export const MY_WORK_HREF = "/my-work";

/** The inbox (SHIP-333.3): the requests to people and the plans to review, across every project. */
export const INBOX_HREF = "/inbox";

/** The agents view across every project (SHIP-314.1): who works on what, its last heartbeat and what it waits on. */
export const AGENTS_HREF = "/agents";

/** The activity across every project (SHIP-314.3): what changed and who changed it, newest first. */
export const ACTIVITY_HREF = "/activity";

/** The settings screen (ADR 0034): the workspace's settings, and each project's beside them. */
export const SETTINGS_HREF = "/settings";

/** A project's views, in the sidebar's order. */
export type ProjectView =
	| "overview"
	| "issues"
	| "backlog"
	| "blocked"
	| "milestones"
	| "epics"
	| "cycles"
	| "releases"
	| "changelog"
	| "docs"
	| "agents"
	| "activity";

export interface ViewEntry {
	readonly view: ProjectView;
	readonly label: string;
	readonly shortcut: Shortcut | null;
}

/** A project's views with their names and G chords (from the map), in the sidebar's order. */
export const PROJECT_VIEWS: readonly ViewEntry[] = [
	{ view: "overview", label: "Overview", shortcut: shortcutOf("go.overview") },
	{ view: "issues", label: "Issues", shortcut: shortcutOf("go.issues") },
	{ view: "backlog", label: "Backlog", shortcut: shortcutOf("go.backlog") },
	{ view: "blocked", label: "Blocked", shortcut: shortcutOf("go.blocked") },
	{ view: "milestones", label: "Milestones", shortcut: shortcutOf("go.milestones") },
	{ view: "epics", label: "Epics", shortcut: shortcutOf("go.epics") },
	{ view: "changelog", label: "Changelog", shortcut: shortcutOf("go.changelog") },
	{ view: "docs", label: "Docs", shortcut: shortcutOf("go.docs") },
	{ view: "agents", label: "Agents", shortcut: shortcutOf("go.agents") },
	{ view: "activity", label: "Activity", shortcut: shortcutOf("go.activity") },
];

/** Where a project's view is: `/projects/<ref>` for its issues, `/projects/<ref>/<view>` for the others. */
export function viewHref(project: Pick<ProjectSummary, "key" | "uid">, view: ProjectView): string {
	const base = `/projects/${encodeURIComponent(projectRef(project))}`;
	return view === "issues" ? base : `${base}/${view}`;
}

/** The issue the palette acts on (`issue-focus.ts`), as the project's list reads it. */
export interface IssueInFocus {
	readonly projectUid: string;
	/** The list's ref for it: what its editors, write queue and conflicts are keyed by. */
	readonly ref: string;
	readonly id: string | null;
	readonly title: string | null;
	readonly status: IssueStatus | null;
	readonly priority: Priority | null;
	readonly assignee: string | null;
	/** The UID of the epic it is in (ADR 0031), or null. */
	readonly epicUid: string | null;
	/** Its project's epics, which Set epic offers. */
	readonly epics: readonly EpicChoice[];
	/** The UID of the cycle it is in (ADR 0031), or null; left out, none. */
	readonly cycleUid?: string | null;
	/** Its project's cycles, which Set cycle offers; left out, none. */
	readonly cycles?: readonly CycleChoice[];
	/** The UID of the release it is planned for (ADR 0031), or null; left out, none. */
	readonly releaseUid?: string | null;
	/** Its project's releases, which Set release offers; left out, none. */
	readonly releases?: readonly ReleaseChoice[];
	/** Its project's workflow states, in order. */
	readonly states: readonly WorkflowState[];
	/** The names the assignee picker suggests: those the project uses and the agent profiles'. */
	readonly assignees: readonly string[];
	/** Whether ShipFR would write it: a valid file with a revision, an ID or UID, in a project that is ok. */
	readonly editable: boolean;
	/** The project's other issues with an ID, for relating and marking a duplicate (ADR 0031), in the list's order. */
	readonly others?: readonly OtherIssue[];
	/** Its related issues and the issue it duplicates, once its full read is in; undefined until then. */
	readonly links?: { readonly related: readonly Blocker[]; readonly duplicateOf: Blocker | null };
	/**
	 * Its latest attempt while the issue is open, once read (ADR 0030): its ID, and whether a person may cancel or
	 * retry it from here (`attemptControls`); undefined otherwise.
	 */
	readonly attempt?: { readonly id: string; readonly cancel: boolean; readonly retry: boolean };
}

/** Another issue of the project, as a link command offers it. */
interface OtherIssue {
	readonly id: string;
	readonly title: string | null;
	readonly status: IssueStatus | null;
}

/** A picked issue's values, as the list reads them: a choice every picked issue has is marked. */
export interface PickedRow {
	readonly status: IssueStatus | null;
	readonly priority: Priority | null;
	readonly assignee: string | null;
	readonly labels: readonly string[];
	readonly milestoneUid: string | null;
	readonly epicUid: string | null;
	readonly cycleUid: string | null;
	readonly releaseUid: string | null;
}

/** A milestone as Set milestone offers it. */
interface MilestoneOption {
	readonly uid: string;
	readonly id: string;
	readonly title: string | null;
}

/**
 * The issues picked in a project's list or board (ADR 0031, SHIP-337.10), which the palette's bulk commands change
 * together: S, P and A and the bar's fields open them.
 */
export interface SelectionInFocus {
	readonly projectUid: string;
	/** The list's refs, in the order shown. */
	readonly refs: readonly string[];
	readonly rows: readonly PickedRow[];
	/** The project's workflow states, in order: every one is offered, and each issue's gates apply to it alone. */
	readonly states: readonly WorkflowState[];
	/** The names the assignee picker suggests. */
	readonly assignees: readonly string[];
	/** The labels the project's issues use. */
	readonly labels: readonly string[];
	readonly milestones: readonly MilestoneOption[];
	readonly epics: readonly EpicChoice[];
	readonly cycles: readonly CycleChoice[];
	readonly releases: readonly ReleaseChoice[];
	/**
	 * Whether the project's last bulk edit is still on its way: its notice says it is saving, and the selection's
	 * commands wait for it (left out, so neither they nor S, P and A offer a change that would be dropped).
	 */
	readonly saving?: boolean;
}

/** The fields a selection's bar and palette offer, in the bar's order (ADR 0031). */
export const SELECTION_FIELDS = [
	"status",
	"priority",
	"assignee",
	"labels",
	"milestone",
	"epic",
	"cycle",
	"release",
] as const;

export type SelectionField = (typeof SELECTION_FIELDS)[number];

export const SELECTION_FIELD_LABEL: Readonly<Record<SelectionField, string>> = {
	status: "Status",
	priority: "Priority",
	assignee: "Assignee",
	labels: "Labels",
	milestone: "Milestone",
	epic: "Epic",
	cycle: "Cycle",
	release: "Release",
};

/**
 * Whether a selection's bar and palette offer the field: milestones, epics, cycles and releases once the project has
 * one or a picked issue names one, as the single issue's commands do, so a project without them reads as before.
 */
export function selectionOffers(
	field: SelectionField,
	selection: {
		readonly rows: readonly PickedRow[];
		readonly milestones: readonly unknown[];
		readonly epics: readonly unknown[];
		readonly cycles: readonly unknown[];
		readonly releases: readonly unknown[];
	},
): boolean {
	const named = (key: "milestoneUid" | "epicUid" | "cycleUid" | "releaseUid"): boolean =>
		selection.rows.some((row) => row[key] !== null);
	switch (field) {
		case "milestone":
			return selection.milestones.length > 0 || named("milestoneUid");
		case "epic":
			return selection.epics.length > 0 || named("epicUid");
		case "cycle":
			return selection.cycles.length > 0 || named("cycleUid");
		case "release":
			return selection.releases.length > 0 || named("releaseUid");
		default:
			return true;
	}
}

/** What is in view when the palette opens. */
export interface CommandContext {
	readonly projects: readonly ProjectSummary[];
	/** The project in view; null on search with no project, and on the first-run screen. */
	readonly project: ProjectSummary | null;
	/**
	 * The project the address names while the projects are being read (SHIP-756), as a page's reference; left out, none.
	 * A command that means that project's goes there by it, or waits.
	 */
	readonly awaited?: string | undefined;
	/** Which of its views; null when none is. */
	readonly view: ProjectView | null;
	/** Whether an issue is open over the view (as a page or in the pane). */
	readonly issueOpen: boolean;
	/** Whether the projects page is in view (SHIP-299.3). */
	readonly projectsPage: boolean;
	/**
	 * Whether Home, My work, every project's agents or every project's activity is in view (SHIP-299.4, SHIP-314.1,
	 * SHIP-314.3); null for any other screen.
	 */
	readonly workspacePage: "home" | "my-work" | "inbox" | "agents" | "activity" | "settings" | null;
	readonly issue: IssueInFocus | null;
	readonly theme: Theme;
	readonly issueView: IssueView;
	/** Whether the person chose a default tool (SHIP-420); left out, no. */
	readonly defaultTool?: boolean;
	/** Whether the project in view has a cycle (ADR 0031): Go to Cycles is offered only then. */
	readonly hasCycles?: boolean;
	/** Whether the project in view has a release (ADR 0031): Go to Releases is offered only then. */
	readonly hasReleases?: boolean;
	/** The issues picked in the list in view for a bulk edit (SHIP-337.10); null or left out when none are. */
	readonly selection?: SelectionInFocus | null;
	/** The saved views of the project in view (ADR 0031), each with where it opens; left out, none. */
	readonly views?: readonly SavedViewLink[];
	/** Whether the list or board in view has a move to undo, or one to redo (`undo.ts`); left out, neither. */
	readonly undoable?: { readonly undo: boolean; readonly redo: boolean };
}

/** A saved view as the palette offers it: its name and its page. */
interface SavedViewLink {
	readonly key: string;
	readonly name: string;
	readonly href: string;
}

/** What a command can make the app do: each is something the web already does. */
export interface CommandActions {
	/**
	 * Goes to a path of the app; with `recover`, to where this browser last was in that project or list instead, when
	 * it kept a place (SHIP-337.12).
	 */
	readonly open: (href: string, recover?: RecoverFrom) => void;
	/** Opens the search view, in the project a page's reference names, or in every project. */
	readonly search: (ref: string | undefined) => void;
	/** Opens the project's quick create row (ADR 0020), on its Issues view unless the Backlog is in view. */
	readonly createIssue: (project: ProjectSummary) => void;
	/** Opens the full form over the view as it is. */
	readonly createFullIssue: (project: ProjectSummary) => void;
	/** Edits a field of the issue in focus through its editor (`useIssueEdits`, ADR 0020). */
	readonly edit: (issue: IssueInFocus, field: EditField, value: FieldValue) => void;
	/** Relates the issue in focus, or marks or clears its duplicate (ADR 0031, `linking.ts`). */
	readonly link: (issue: IssueInFocus, change: LinkChange) => void;
	readonly setTheme: (theme: Theme) => void;
	readonly setIssueView: (view: IssueView) => void;
	/** Opens the shortcut reference (SHIP-299.2). */
	readonly showShortcuts: () => void;
	/** Opens the project's Epics view with its new-epic dialog (ADR 0031). */
	readonly createEpic: (project: ProjectSummary) => void;
	/** Opens the project's Cycles view with its new-cycle dialog (ADR 0031). */
	readonly createCycle: (project: ProjectSummary) => void;
	/** Opens the project's Releases view with its new-release dialog (ADR 0031). */
	readonly createRelease: (project: ProjectSummary) => void;
	/** Opens the open issue's Agent work form to cancel or retry its attempt (ADR 0030). */
	readonly control: (issue: IssueInFocus, kind: "cancel" | "retry") => void;
	/** Opens the Open in menu for the issue in focus (SHIP-418), beside its own button. */
	readonly openIn: (issue: IssueInFocus) => void;
	/** Opens the issue in focus in the person's default tool, as O does (SHIP-420). */
	readonly openDefault: (issue: IssueInFocus) => void;
	/** Opens the new-project dialog (SHIP-299.3, ADR 0020's `createProject`). */
	readonly createProject: () => void;
	/** Collapses the sidebar to its rail or opens it again, and keeps the choice (SHIP-299.6). */
	readonly toggleSidebar: () => void;
	/**
	 * Changes every picked issue at once (ADR 0031's bulk edit, `bulk.ts`), with the revisions the list holds; `what`
	 * is the change in words for its notice.
	 */
	readonly bulkEdit?: (selection: SelectionInFocus, change: BulkChange, what: string) => void;
	/** Undoes the last move made in the list or board in view, or redoes the one undone last (`undo.ts`). */
	readonly undoMove?: (direction: Direction) => void;
}

/** What draws beside an item: a status or priority as the list draws it, or a symbol (`palette.tsx` maps them). */
export type ItemIcon =
	| { readonly kind: "status"; readonly status: IssueStatus | null }
	| { readonly kind: "priority"; readonly priority: Priority | null }
	| { readonly kind: "symbol"; readonly name: SymbolName };

export type SymbolName =
	| "assignee"
	| "cancel"
	| "document"
	| "epic"
	| "cycle"
	| "release"
	| "saved-view"
	| "home"
	| "my-work"
	| "inbox"
	| "issue"
	| "keyboard"
	| "label"
	| "link"
	| "duplicate"
	| "new"
	| "open-in"
	| "page"
	| "pane"
	| "project"
	| "retry"
	| "search"
	| "sidebar"
	| "switch"
	| "theme-light"
	| "theme-dark"
	| "theme-system"
	| "settings"
	| "undo"
	| "redo"
	| ProjectView;

const symbol = (name: SymbolName): ItemIcon => ({ kind: "symbol", name });

/** One choice in a command's list: a status, a priority, an assignee, a project, a theme. */
interface Choice {
	readonly id: string;
	/** As the list shows it: "Done". */
	readonly title: string;
	/** As search results show it, the command and the choice together: "Change status to Done". */
	readonly phrase: string;
	readonly keywords: readonly string[];
	readonly icon: ItemIcon;
	/** The value it has now: marked, and choosing it changes nothing. */
	readonly current: boolean;
	readonly run: (actions: CommandActions) => void;
}

/** What a command offers to choose from, in the palette's place, with its own heading and input. */
export interface ChoiceList {
	/** "Change status of ATL-42". */
	readonly title: string;
	readonly placeholder: string;
	readonly choices: readonly Choice[];
	/** A choice made of what is typed, when no choice is it exactly: "Assign to “kim”". */
	readonly typed?: (text: string) => Choice | null;
}

/** The palette's groups of commands, in the order it shows them. */
type CommandGroup = "issue" | "create" | "navigation" | "settings";

interface CommandBase {
	/** Stable, for tests and SHIP-299.2's map: `issue.status`, `go.backlog`. */
	readonly id: string;
	readonly title: string;
	readonly group: CommandGroup;
	/** Other words that find it. */
	readonly keywords: readonly string[];
	readonly icon: ItemIcon;
	/** Its keys, from the map (`shortcutOf` its ID); null when it has none. */
	readonly shortcut: Shortcut | null;
	/** Whether it applies to what is in view. */
	readonly when: (context: CommandContext) => boolean;
}

/** A command does something at once (`run`), or offers a list to choose from (`choose`). */
export type Command = CommandBase &
	(
		| {
				readonly run: (context: CommandContext, actions: CommandActions) => void;
				readonly choose?: never;
		  }
		| { readonly choose: (context: CommandContext) => ChoiceList; readonly run?: never }
	);

const issueName = (issue: IssueInFocus): string => issue.id ?? issue.title ?? "the issue";

/** Whether issues are picked in the list in view: the bulk commands act on them instead of the issue in focus. */
const picking = (context: CommandContext): boolean => (context.selection ?? null) !== null;

/** The issue in focus when ShipFR would write it. */
const editable = (context: CommandContext): IssueInFocus | null =>
	context.issue?.editable === true ? context.issue : null;

function statusChoices(issue: IssueInFocus): ChoiceList {
	return {
		title: `Change status of ${issueName(issue)}`,
		placeholder: "Change status to…",
		// Only the moves its workflow allows from where it is (ADR 0020); the write checks the gates.
		choices: allowedMoves(issue.states, issue.status).map((state) => ({
			id: `status:${state.slug}`,
			title: state.label,
			phrase: `Change status to ${state.label}`,
			keywords: [state.slug, "status", "move"],
			icon: { kind: "status", status: state.slug },
			current: state.slug === issue.status,
			run: (actions) => {
				if (state.slug !== issue.status) actions.edit(issue, "status", state.slug);
			},
		})),
	};
}

function priorityChoices(issue: IssueInFocus): ChoiceList {
	const values: readonly (Priority | null)[] = [...PRIORITIES, null];
	return {
		title: `Change priority of ${issueName(issue)}`,
		placeholder: "Set priority to…",
		choices: values.map((priority) => {
			const label = priority === null ? "No priority" : PRIORITY_LABEL[priority];
			return {
				id: `priority:${priority ?? "none"}`,
				title: label,
				phrase: priority === null ? "Remove the priority" : `Set priority to ${label}`,
				keywords: ["priority"],
				icon: { kind: "priority", priority },
				current: priority === issue.priority,
				run: (actions) => {
					if (priority !== issue.priority) actions.edit(issue, "priority", priority);
				},
			};
		}),
	};
}

function assigneeChoice(issue: IssueInFocus, name: string | null): Choice {
	return {
		id: `assignee:${name ?? ""}`,
		title: name ?? "Unassigned",
		phrase: name === null ? "Unassign" : `Assign to ${name}`,
		keywords: ["assign", "assignee"],
		icon: symbol("assignee"),
		current: name === issue.assignee,
		run: (actions) => {
			if (name !== issue.assignee) actions.edit(issue, "assignee", name);
		},
	};
}

function assigneeChoices(issue: IssueInFocus): ChoiceList {
	const names = issue.assignees.filter((name) => name !== issue.assignee);
	const choices = [
		...(issue.assignee === null ? [] : [assigneeChoice(issue, issue.assignee)]),
		...names.map((name) => assigneeChoice(issue, name)),
		assigneeChoice(issue, null),
	];
	return {
		title: `Change assignee of ${issueName(issue)}`,
		placeholder: "Assign to…",
		choices,
		typed: (text) => {
			const name = text.replace(/\s+/g, " ").trim();
			if (name === "") return null;
			const known = [issue.assignee, ...issue.assignees].some(
				(each) => each?.toLowerCase() === name.toLowerCase(),
			);
			return known ? null : { ...assigneeChoice(issue, name), title: `Assign to “${name}”` };
		},
	};
}

function epicChoices(issue: IssueInFocus): ChoiceList {
	const choose = (epic: EpicChoice | null): Choice => {
		const label = epic === null ? "No epic" : `${epic.id} ${epic.title ?? ""}`.trim();
		const uid = epic?.uid ?? null;
		return {
			id: `epic:${epic?.id ?? "none"}`,
			title: label,
			phrase: epic === null ? "Remove from its epic" : `Set epic to ${label}`,
			keywords: ["epic", ...(epic === null ? ["none", "remove"] : [epic.id])],
			icon: symbol("epic"),
			current: uid === issue.epicUid,
			run: (actions) => {
				if (uid !== issue.epicUid) actions.edit(issue, "epic", uid);
			},
		};
	};
	return {
		title: `Set epic of ${issueName(issue)}`,
		placeholder: "Set epic to…",
		choices: [...issue.epics.map(choose), choose(null)],
	};
}

function cycleChoicesOf(issue: IssueInFocus): ChoiceList {
	const current = issue.cycleUid ?? null;
	const choose = (cycle: CycleChoice | null): Choice => {
		const label = cycle === null ? "No cycle" : `${cycle.id} ${cycle.title ?? ""}`.trim();
		const uid = cycle?.uid ?? null;
		return {
			id: `cycle:${cycle?.id ?? "none"}`,
			title: label,
			phrase: cycle === null ? "Remove from its cycle" : `Set cycle to ${label}`,
			keywords: ["cycle", ...(cycle === null ? ["none", "remove"] : [cycle.id, cycle.phase ?? ""])],
			icon: symbol("cycle"),
			current: uid === current,
			run: (actions) => {
				if (uid !== current) actions.edit(issue, "cycle", uid);
			},
		};
	};
	return {
		title: `Set cycle of ${issueName(issue)}`,
		placeholder: "Set cycle to…",
		// A cycle the service would refuse (an invalid file) isn't offered, but the one the issue is in stays.
		choices: [
			...(issue.cycles ?? [])
				.filter((cycle) => cycle.unusable === null || cycle.uid === current)
				.map(choose),
			choose(null),
		],
	};
}

function releaseChoicesOf(issue: IssueInFocus): ChoiceList {
	const current = issue.releaseUid ?? null;
	const choose = (release: ReleaseChoice | null): Choice => {
		const label =
			release === null
				? "No release"
				: `${release.version ?? release.id} ${release.title ?? ""}`.trim();
		const uid = release?.uid ?? null;
		return {
			id: `release:${release?.id ?? "none"}`,
			title: label,
			phrase: release === null ? "Take out of its release" : `Plan for release ${label}`,
			keywords: [
				"release",
				...(release === null ? ["none", "remove"] : [release.id, release.version ?? ""]),
			],
			icon: symbol("release"),
			current: uid === current,
			run: (actions) => {
				if (uid !== current) actions.edit(issue, "release", uid);
			},
		};
	};
	return {
		title: `Set release of ${issueName(issue)}`,
		placeholder: "Set release to…",
		// Only a planned release takes issues (ADR 0031); the one the issue names stays, so it can be seen.
		choices: [
			...(issue.releases ?? [])
				.filter((release) => release.unusable === null || release.uid === current)
				.map(choose),
			choose(null),
		],
	};
}

/** The issues a link command offers: the project's others with an ID, less those `skip` names. */
function otherChoices(
	issue: IssueInFocus,
	skip: readonly string[],
	make: (other: OtherIssue) => Choice,
): Choice[] {
	return (issue.others ?? [])
		.filter((other) => other.id !== issue.id && !skip.includes(other.id))
		.map(make);
}

/** An issue typed by its readable ID or UID (WEB-7 for another project's), when no choice is it exactly. */
const typedRef = (text: string): string | null => {
	const ref = text.trim();
	return ref === "" || /\s/.test(ref) ? null : ref;
};

function relateChoices(issue: IssueInFocus): ChoiceList {
	const related = (issue.links?.related ?? []).flatMap((b) => (b.id === null ? [] : [b.id]));
	const relate = (ref: string, title: string, status: IssueStatus | null): Choice => ({
		id: `relate:${ref}`,
		title,
		phrase: `Relate to ${ref}`,
		keywords: [ref, "related", "link"],
		icon: { kind: "status", status },
		current: false,
		run: (actions) => actions.link(issue, { kind: "relate", ref }),
	});
	return {
		title: `Relate ${issueName(issue)} to…`,
		placeholder: "Relate to an issue ID…",
		choices: otherChoices(issue, related, (other) =>
			relate(other.id, `${other.id}  ${other.title ?? ""}`.trim(), other.status),
		),
		typed: (text) => {
			const ref = typedRef(text);
			if (ref === null) return null;
			const known = (issue.others ?? []).some((o) => o.id.toLowerCase() === ref.toLowerCase());
			return known ? null : { ...relate(ref, `Relate to “${ref}”`, null), icon: symbol("link") };
		},
	};
}

function unrelateChoices(issue: IssueInFocus): ChoiceList {
	return {
		title: `Remove a related issue of ${issueName(issue)}`,
		placeholder: "Remove the link to…",
		choices: (issue.links?.related ?? []).map((b) => {
			const ref = b.id ?? b.uid;
			const where = b.project_key == null ? "" : ` (${b.project_key})`;
			return {
				id: `unrelate:${b.project_uid ?? ""}/${b.uid}`,
				title: `${ref}${where}  ${b.title ?? ""}`.trim(),
				phrase: `Remove the link to ${ref}`,
				keywords: [ref, "related", "unlink"],
				icon: { kind: "status", status: b.status ?? null },
				current: false,
				run: (actions) => actions.link(issue, { kind: "unrelate", ref }),
			};
		}),
	};
}

/** Marking a duplicate moves an open issue to Canceled, unless `keepStatus` keeps it, as the issue page's box does. */
function duplicateChoices(issue: IssueInFocus, keepStatus: boolean): ChoiceList {
	const now = issue.links?.duplicateOf?.id ?? null;
	const keep = keepStatus ? { keepStatus: true } : {};
	const mark = (ref: string, title: string, status: IssueStatus | null): Choice => ({
		id: `${keepStatus ? "duplicate-keep" : "duplicate"}:${ref}`,
		title,
		phrase: `Mark as a duplicate of ${ref}`,
		keywords: [ref, "duplicate"],
		icon: { kind: "status", status },
		current: ref === now,
		run: (actions) => {
			if (ref !== now) actions.link(issue, { kind: "duplicate", ref, ...keep });
		},
	});
	return {
		title: keepStatus
			? `Mark ${issueName(issue)} as a duplicate of…, keeping its status`
			: `Mark ${issueName(issue)} as a duplicate of…`,
		placeholder: keepStatus
			? "Duplicate of an issue ID… (keeps its status)"
			: "Duplicate of an issue ID… (moves it to Canceled)",
		choices: otherChoices(issue, [], (other) =>
			mark(other.id, `${other.id}  ${other.title ?? ""}`.trim(), other.status),
		),
		typed: (text) => {
			const ref = typedRef(text);
			if (ref === null) return null;
			const known = (issue.others ?? []).some((o) => o.id.toLowerCase() === ref.toLowerCase());
			return known
				? null
				: { ...mark(ref, `Duplicate of “${ref}”`, null), icon: symbol("duplicate") };
		},
	};
}

/** The selection's count in words: `4 issues`. */
const pickedName = (selection: SelectionInFocus): string =>
	`${selection.refs.length} ${selection.refs.length === 1 ? "issue" : "issues"}`;

/** A bulk choice: `phrase` is also the notice's words for the change. */
function bulkChoice(
	selection: SelectionInFocus,
	id: string,
	title: string,
	phrase: string,
	keywords: readonly string[],
	icon: ItemIcon,
	current: boolean,
	change: BulkChange,
): Choice {
	return {
		id,
		title,
		phrase,
		keywords,
		icon,
		current,
		run: (actions) => {
			if (!current) actions.bulkEdit?.(selection, change, phrase);
		},
	};
}

/** Whether every picked issue has the value. */
const everyHas = <T>(selection: SelectionInFocus, read: (row: PickedRow) => T, value: T): boolean =>
	selection.rows.length > 0 && selection.rows.every((row) => read(row) === value);

function bulkStatusChoices(selection: SelectionInFocus): ChoiceList {
	return {
		title: `Change status of ${pickedName(selection)}`,
		placeholder: "Change status to…",
		// Every state: each issue's workflow and gates decide for it alone, and a refusal is listed with its reason.
		choices: selection.states.map((state) =>
			bulkChoice(
				selection,
				`status:${state.slug}`,
				state.label,
				`Change status to ${state.label}`,
				[state.slug, "status", "move"],
				{ kind: "status", status: state.slug },
				everyHas(selection, (row) => row.status, state.slug),
				{ status: state.slug },
			),
		),
	};
}

function bulkPriorityChoices(selection: SelectionInFocus): ChoiceList {
	const values: readonly (Priority | null)[] = [...PRIORITIES, null];
	return {
		title: `Change priority of ${pickedName(selection)}`,
		placeholder: "Set priority to…",
		choices: values.map((priority) => {
			const label = priority === null ? "No priority" : PRIORITY_LABEL[priority];
			return bulkChoice(
				selection,
				`priority:${priority ?? "none"}`,
				label,
				priority === null ? "Remove the priority" : `Set priority to ${label}`,
				["priority"],
				{ kind: "priority", priority },
				everyHas(selection, (row) => row.priority, priority),
				{ priority },
			);
		}),
	};
}

function bulkAssigneeChoice(selection: SelectionInFocus, name: string | null): Choice {
	return bulkChoice(
		selection,
		`assignee:${name ?? ""}`,
		name ?? "Unassigned",
		name === null ? "Unassign" : `Assign to ${name}`,
		["assign", "assignee"],
		symbol("assignee"),
		everyHas(selection, (row) => row.assignee, name),
		{ assignee: name },
	);
}

function bulkAssigneeChoices(selection: SelectionInFocus): ChoiceList {
	return {
		title: `Change assignee of ${pickedName(selection)}`,
		placeholder: "Assign to…",
		choices: [
			...selection.assignees.map((name) => bulkAssigneeChoice(selection, name)),
			bulkAssigneeChoice(selection, null),
		],
		typed: (text) => {
			const name = text.replace(/\s+/g, " ").trim();
			if (name === "") return null;
			const known = selection.assignees.some((each) => each.toLowerCase() === name.toLowerCase());
			return known
				? null
				: { ...bulkAssigneeChoice(selection, name), title: `Assign to “${name}”` };
		},
	};
}

/** Add a label every picked issue lacks some of, remove one any has; a typed new label is added. */
function bulkLabelChoices(selection: SelectionInFocus): ChoiceList {
	const has = (row: PickedRow, label: string): boolean =>
		row.labels.some((each) => each.toLowerCase() === label.toLowerCase());
	const add = (label: string, title: string): Choice =>
		bulkChoice(
			selection,
			`label-add:${label}`,
			title,
			`Add label ${label}`,
			["label", "add", label],
			symbol("label"),
			false,
			{ add_labels: [label] },
		);
	const choices: Choice[] = [];
	for (const label of selection.labels) {
		if (!selection.rows.every((row) => has(row, label))) choices.push(add(label, `Add ${label}`));
	}
	for (const label of selection.labels) {
		if (selection.rows.some((row) => has(row, label))) {
			choices.push(
				bulkChoice(
					selection,
					`label-remove:${label}`,
					`Remove ${label}`,
					`Remove label ${label}`,
					["label", "remove", label],
					symbol("label"),
					false,
					{ remove_labels: [label] },
				),
			);
		}
	}
	return {
		title: `Change labels of ${pickedName(selection)}`,
		placeholder: "Add or remove a label…",
		choices,
		typed: (text) => {
			const label = text.trim();
			if (label === "" || /[\s,]/.test(label)) return null;
			const known = selection.labels.some((each) => each.toLowerCase() === label.toLowerCase());
			return known ? null : add(label, `Add label “${label}”`);
		},
	};
}

/** Set milestone, epic, cycle or release: the project's records that take issues, then none. */
function bulkRecordChoices(
	selection: SelectionInFocus,
	field: "milestone" | "epic" | "cycle" | "release",
	records: readonly {
		readonly uid: string;
		readonly id: string;
		readonly label: string;
		readonly keywords: readonly string[];
	}[],
	read: (row: PickedRow) => string | null,
): ChoiceList {
	const noun = SELECTION_FIELD_LABEL[field].toLowerCase();
	const none: Readonly<Record<typeof field, string>> = {
		milestone: "No milestone",
		epic: "No epic",
		cycle: "No cycle",
		release: "No release",
	};
	const clear: Readonly<Record<typeof field, string>> = {
		milestone: "Remove from their milestone",
		epic: "Remove from their epic",
		cycle: "Remove from their cycle",
		release: "Take out of their release",
	};
	const choose = (
		uid: string | null,
		id: string,
		label: string,
		keywords: readonly string[],
	): Choice =>
		bulkChoice(
			selection,
			`${field}:${id}`,
			label,
			uid === null
				? clear[field]
				: field === "release"
					? `Plan for release ${label}`
					: `Set ${noun} to ${label}`,
			[noun, ...keywords],
			symbol(field === "milestone" ? "milestones" : field),
			everyHas(selection, read, uid),
			{ [field]: uid },
		);
	return {
		title: `Set ${noun} of ${pickedName(selection)}`,
		placeholder: `Set ${noun} to…`,
		choices: [
			...records.map((record) =>
				choose(record.uid, record.id, record.label, [record.id, ...record.keywords]),
			),
			choose(null, "none", none[field], ["none", "remove"]),
		],
	};
}

const recordLabel = (id: string, title: string | null): string => `${id} ${title ?? ""}`.trim();

function bulkMilestoneChoices(selection: SelectionInFocus): ChoiceList {
	return bulkRecordChoices(
		selection,
		"milestone",
		selection.milestones.map((each) => ({
			uid: each.uid,
			id: each.id,
			label: recordLabel(each.id, each.title),
			keywords: [],
		})),
		(row) => row.milestoneUid,
	);
}

function bulkEpicChoices(selection: SelectionInFocus): ChoiceList {
	return bulkRecordChoices(
		selection,
		"epic",
		selection.epics.map((each) => ({
			uid: each.uid,
			id: each.id,
			label: recordLabel(each.id, each.title),
			keywords: [],
		})),
		(row) => row.epicUid,
	);
}

function bulkCycleChoices(selection: SelectionInFocus): ChoiceList {
	return bulkRecordChoices(
		selection,
		"cycle",
		// A cycle the service would refuse (an invalid file) isn't offered.
		selection.cycles
			.filter((each) => each.unusable === null)
			.map((each) => ({
				uid: each.uid,
				id: each.id,
				label: recordLabel(each.id, each.title),
				keywords: [each.phase ?? ""],
			})),
		(row) => row.cycleUid,
	);
}

function bulkReleaseChoices(selection: SelectionInFocus): ChoiceList {
	return bulkRecordChoices(
		selection,
		"release",
		// Only a planned release takes issues (ADR 0031).
		selection.releases
			.filter((each) => each.unusable === null)
			.map((each) => ({
				uid: each.uid,
				id: each.id,
				label: `${each.version ?? each.id} ${each.title ?? ""}`.trim(),
				keywords: [each.version ?? ""],
			})),
		(row) => row.releaseUid,
	);
}

/** The palette's bulk command for a field: S, P and A open the first three, and the bar opens each. */
function selectionCommand(
	field: SelectionField,
	choose: (selection: SelectionInFocus) => ChoiceList,
	keywords: readonly string[],
	icon: ItemIcon,
): Command {
	const label = SELECTION_FIELD_LABEL[field].toLowerCase();
	return {
		id: `selection.${field}`,
		title: `${field === "status" || field === "priority" || field === "assignee" ? "Change" : "Set"} ${label} of the selected issues…`,
		group: "issue",
		keywords: [...keywords, "selection", "selected", "bulk", "many"],
		icon,
		shortcut:
			field === "status" || field === "priority" || field === "assignee"
				? shortcutOf(`issue.${field}`)
				: null,
		when: (context) => {
			const selection = context.selection ?? null;
			return selection !== null && selection.saving !== true && selectionOffers(field, selection);
		},
		choose: (context) => choose(context.selection as SelectionInFocus),
	};
}

const THEME_LABEL: Readonly<Record<Theme, string>> = {
	light: "Light",
	dark: "Dark",
	system: "System",
};

function themeChoices(context: CommandContext): ChoiceList {
	const themes: readonly Theme[] = ["light", "dark", "system"];
	return {
		title: "Change theme",
		placeholder: "Theme…",
		choices: themes.map((theme) => ({
			id: `theme:${theme}`,
			title: THEME_LABEL[theme],
			phrase: `Change theme to ${THEME_LABEL[theme]}`,
			keywords: ["theme", "appearance", "mode", theme === "system" ? "auto" : ""].filter(
				(word) => word !== "",
			),
			icon: symbol(`theme-${theme}`),
			current: theme === context.theme,
			run: (actions) => actions.setTheme(theme),
		})),
	};
}

/** The project in view as a page's reference, the one still being read included; undefined when there is none. */
function refInView(context: CommandContext): string | undefined {
	return context.project === null ? context.awaited : projectRef(context.project);
}

export function projectChoices(context: CommandContext): ChoiceList {
	return {
		title: "Switch project",
		placeholder: "Switch to…",
		choices: context.projects.map((project) => ({
			id: `project:${project.uid}`,
			title: projectName(project),
			phrase: `Switch to ${projectName(project)}`,
			keywords: [project.key ?? "", "project"].filter((word) => word !== ""),
			icon: symbol("project"),
			current: project.uid === context.project?.uid,
			run: (actions) => actions.open(viewHref(project, "issues"), { project }),
		})),
	};
}

const goTo = (entry: ViewEntry): Command => ({
	id: `go.${entry.view}`,
	title: `Go to ${entry.label}`,
	group: "navigation",
	keywords: [entry.label, "view", "open"],
	icon: symbol(entry.view),
	shortcut: entry.shortcut,
	// Any view but the one in view; with an issue open over a list, that list is still a way back to it.
	when: (context) => context.project !== null && (context.view !== entry.view || context.issueOpen),
	run: (context, actions) => {
		if (context.project === null) return;
		const href = viewHref(context.project, entry.view);
		// Issues, Backlog and Blocked come back as they were left (SHIP-337.12).
		const recover = recoverView(context.project, entry.view);
		if (recover === undefined) actions.open(href);
		else actions.open(href, recover);
	},
});

/** Every command, in the order the palette lists each group. */
export const COMMANDS: readonly Command[] = [
	selectionCommand("status", bulkStatusChoices, ["status", "move", "state"], symbol("issue")),
	selectionCommand("priority", bulkPriorityChoices, ["priority"], {
		kind: "priority",
		priority: "high",
	}),
	selectionCommand(
		"assignee",
		bulkAssigneeChoices,
		["assign", "assignee", "owner"],
		symbol("assignee"),
	),
	selectionCommand("labels", bulkLabelChoices, ["label", "labels", "tag"], symbol("label")),
	selectionCommand("milestone", bulkMilestoneChoices, ["milestone"], symbol("milestones")),
	selectionCommand("epic", bulkEpicChoices, ["epic", "group"], symbol("epic")),
	selectionCommand("cycle", bulkCycleChoices, ["cycle", "sprint", "iteration"], symbol("cycle")),
	selectionCommand(
		"release",
		bulkReleaseChoices,
		["release", "version", "ship"],
		symbol("release"),
	),
	{
		id: "issue.status",
		title: "Change status…",
		group: "issue",
		keywords: ["status", "move", "state"],
		icon: symbol("issue"),
		shortcut: shortcutOf("issue.status"),
		// With issues picked in the list, the selection's command takes its place and its key.
		when: (context) => !picking(context) && editable(context) !== null,
		choose: (context) => statusChoices(editable(context) as IssueInFocus),
	},
	{
		id: "issue.priority",
		title: "Change priority…",
		group: "issue",
		keywords: ["priority"],
		icon: { kind: "priority", priority: "high" },
		shortcut: shortcutOf("issue.priority"),
		// With issues picked in the list, the selection's command takes its place and its key.
		when: (context) => !picking(context) && editable(context) !== null,
		choose: (context) => priorityChoices(editable(context) as IssueInFocus),
	},
	{
		id: "issue.assignee",
		title: "Change assignee…",
		group: "issue",
		keywords: ["assign", "assignee", "owner"],
		icon: symbol("assignee"),
		shortcut: shortcutOf("issue.assignee"),
		// With issues picked in the list, the selection's command takes its place and its key.
		when: (context) => !picking(context) && editable(context) !== null,
		choose: (context) => assigneeChoices(editable(context) as IssueInFocus),
	},
	{
		id: "issue.open-in",
		title: "Open in…",
		group: "issue",
		keywords: [
			"tool",
			"agent",
			"claude code",
			"claude desktop",
			"cowork",
			"codex",
			"vs code",
			"cursor",
			"copy prompt",
		],
		icon: symbol("open-in"),
		// O is the default tool's, below.
		shortcut: null,
		// Reading is enough: nothing is written. An issue with no ID has nothing a prompt could name it by.
		when: (context) => !picking(context) && (context.issue?.id ?? null) !== null,
		run: (context, actions) => {
			if (context.issue !== null) actions.openIn(context.issue);
		},
	},
	{
		id: "issue.open-default",
		title: "Open in your default tool",
		group: "issue",
		keywords: ["tool", "agent", "default"],
		icon: symbol("open-in"),
		shortcut: shortcutOf("issue.open-default"),
		// Without a default it would only be the menu again.
		when: (context) =>
			context.defaultTool === true && !picking(context) && (context.issue?.id ?? null) !== null,
		run: (context, actions) => {
			if (context.issue !== null) actions.openDefault(context.issue);
		},
	},
	{
		id: "issue.epic",
		title: "Set epic…",
		group: "issue",
		keywords: ["epic", "group", "project"],
		icon: symbol("epic"),
		shortcut: null,
		// Only once the project has an epic (or the issue names one), so a project without epics reads as before.
		when: (context) => {
			const issue = picking(context) ? null : editable(context);
			return issue !== null && (issue.epics.length > 0 || issue.epicUid !== null);
		},
		choose: (context) => epicChoices(editable(context) as IssueInFocus),
	},
	{
		id: "issue.cycle",
		title: "Set cycle…",
		group: "issue",
		keywords: ["cycle", "sprint", "iteration"],
		icon: symbol("cycle"),
		shortcut: null,
		// Only once the project has a cycle (or the issue names one): cycles are optional.
		when: (context) => {
			const issue = picking(context) ? null : editable(context);
			return (
				issue !== null && ((issue.cycles ?? []).length > 0 || (issue.cycleUid ?? null) !== null)
			);
		},
		choose: (context) => cycleChoicesOf(editable(context) as IssueInFocus),
	},
	{
		id: "issue.release",
		title: "Set release…",
		group: "issue",
		keywords: ["release", "version", "ship", "milestone"],
		icon: symbol("release"),
		shortcut: null,
		// Only once the project has a release (or the issue names one): releases are optional.
		when: (context) => {
			const issue = picking(context) ? null : editable(context);
			return (
				issue !== null && ((issue.releases ?? []).length > 0 || (issue.releaseUid ?? null) !== null)
			);
		},
		choose: (context) => releaseChoicesOf(editable(context) as IssueInFocus),
	},
	{
		id: "issue.relate",
		title: "Relate to issue…",
		group: "issue",
		keywords: ["related", "link", "relate"],
		icon: symbol("link"),
		shortcut: null,
		when: (context) => editable(context) !== null,
		choose: (context) => relateChoices(editable(context) as IssueInFocus),
	},
	{
		id: "issue.unrelate",
		title: "Remove related issue…",
		group: "issue",
		keywords: ["related", "unlink", "unrelate"],
		icon: symbol("link"),
		shortcut: null,
		when: (context) => (editable(context)?.links?.related.length ?? 0) > 0,
		choose: (context) => unrelateChoices(editable(context) as IssueInFocus),
	},
	{
		id: "issue.duplicate",
		title: "Mark as duplicate of…",
		group: "issue",
		keywords: ["duplicate", "dupe", "same"],
		icon: symbol("duplicate"),
		shortcut: null,
		when: (context) => editable(context) !== null,
		choose: (context) => duplicateChoices(editable(context) as IssueInFocus, false),
	},
	{
		id: "issue.duplicate.keep",
		title: "Mark as duplicate of…, keep status",
		group: "issue",
		keywords: ["duplicate", "dupe", "same", "keep status"],
		icon: symbol("duplicate"),
		shortcut: null,
		when: (context) => editable(context) !== null,
		choose: (context) => duplicateChoices(editable(context) as IssueInFocus, true),
	},
	{
		id: "issue.duplicate.clear",
		title: "Not a duplicate",
		group: "issue",
		keywords: ["duplicate", "clear", "unmark"],
		icon: symbol("duplicate"),
		shortcut: null,
		when: (context) => (editable(context)?.links?.duplicateOf ?? null) !== null,
		run: (context, actions) => {
			const issue = editable(context);
			if (issue !== null) actions.link(issue, { kind: "duplicate", ref: null });
		},
	},
	{
		id: "issue.cancel-attempt",
		title: "Cancel the agent's attempt…",
		group: "issue",
		keywords: ["cancel", "stop", "agent", "attempt", "execution", "runner"],
		icon: symbol("cancel"),
		shortcut: null,
		// On the open issue, whose Agent work panel takes the reason; only when its runner takes a cancel.
		when: (context) => context.issueOpen && context.issue?.attempt?.cancel === true,
		run: (context, actions) => {
			if (context.issue?.attempt !== undefined) actions.control(context.issue, "cancel");
		},
	},
	{
		id: "issue.retry-attempt",
		title: "Retry the agent's attempt…",
		group: "issue",
		keywords: ["retry", "again", "restart", "agent", "attempt", "execution", "runner"],
		icon: symbol("retry"),
		shortcut: null,
		when: (context) => context.issueOpen && context.issue?.attempt?.retry === true,
		run: (context, actions) => {
			if (context.issue?.attempt !== undefined) actions.control(context.issue, "retry");
		},
	},
	{
		id: "move.undo",
		title: "Undo the last move",
		group: "issue",
		keywords: ["undo", "back", "revert", "move", "status", "order"],
		icon: symbol("undo"),
		shortcut: shortcutOf("move.undo"),
		// In the list or board, once this page has moved an issue (`undo.ts`).
		when: (context) => context.undoable?.undo === true,
		run: (_context, actions) => actions.undoMove?.("undo"),
	},
	{
		id: "move.redo",
		title: "Redo the move undone last",
		group: "issue",
		keywords: ["redo", "again", "move", "status", "order"],
		icon: symbol("redo"),
		shortcut: shortcutOf("move.redo"),
		when: (context) => context.undoable?.redo === true,
		run: (_context, actions) => actions.undoMove?.("redo"),
	},
	{
		id: "create.issue",
		title: "New issue",
		group: "create",
		keywords: ["create", "add", "issue"],
		icon: symbol("new"),
		shortcut: shortcutOf("create.issue"),
		when: (context) =>
			context.project !== null && context.project.state === "ok" && !isArchived(context.project),
		run: (context, actions) => {
			if (context.project !== null) actions.createIssue(context.project);
		},
	},
	{
		id: "create.issue-full",
		title: "New issue with all fields…",
		group: "create",
		keywords: ["create", "add", "issue", "full", "form", "description", "criteria"],
		icon: symbol("new"),
		shortcut: shortcutOf("create.issue-full"),
		when: (context) =>
			context.project !== null && context.project.state === "ok" && !isArchived(context.project),
		run: (context, actions) => {
			if (context.project !== null) actions.createFullIssue(context.project);
		},
	},
	{
		id: "create.epic",
		title: "New epic…",
		group: "create",
		keywords: ["create", "add", "epic"],
		icon: symbol("new"),
		shortcut: null,
		when: (context) =>
			context.project !== null && context.project.state === "ok" && !isArchived(context.project),
		run: (context, actions) => {
			if (context.project !== null) actions.createEpic(context.project);
		},
	},
	{
		id: "create.cycle",
		title: "New cycle…",
		group: "create",
		keywords: ["create", "add", "cycle", "sprint", "iteration"],
		icon: symbol("new"),
		shortcut: null,
		when: (context) =>
			context.project !== null && context.project.state === "ok" && !isArchived(context.project),
		run: (context, actions) => {
			if (context.project !== null) actions.createCycle(context.project);
		},
	},
	{
		id: "create.release",
		title: "New release…",
		group: "create",
		keywords: ["create", "add", "release", "version", "ship"],
		icon: symbol("new"),
		shortcut: null,
		when: (context) =>
			context.project !== null && context.project.state === "ok" && !isArchived(context.project),
		run: (context, actions) => {
			if (context.project !== null) actions.createRelease(context.project);
		},
	},
	{
		id: "create.project",
		title: "New project…",
		group: "create",
		keywords: ["create", "add", "project", "register"],
		icon: symbol("new"),
		shortcut: null,
		when: () => true,
		run: (_context, actions) => actions.createProject(),
	},
	{
		id: "go.home",
		title: "Go to Home",
		group: "navigation",
		keywords: ["home", "attention", "ready", "recent", "workspace"],
		icon: symbol("home"),
		shortcut: shortcutOf("go.home"),
		when: (context) => context.workspacePage !== "home",
		run: (_context, actions) => actions.open(HOME_HREF),
	},
	{
		id: "go.my-work",
		title: "Go to My work",
		group: "navigation",
		keywords: ["my", "work", "mine", "assigned", "claimed", "me"],
		icon: symbol("my-work"),
		shortcut: shortcutOf("go.my-work"),
		when: (context) => context.workspacePage !== "my-work",
		run: (_context, actions) => actions.open(MY_WORK_HREF),
	},
	{
		id: "go.projects",
		title: "Go to Projects",
		group: "navigation",
		keywords: ["projects", "all", "workspace", "health"],
		icon: symbol("project"),
		shortcut: shortcutOf("go.projects"),
		when: (context) => !context.projectsPage,
		run: (_context, actions) => actions.open(PROJECTS_HREF),
	},
	{
		id: "go.inbox",
		title: "Go to Inbox",
		group: "navigation",
		keywords: [
			"inbox",
			"requests",
			"questions",
			"decisions",
			"answer",
			"reviews",
			"approve",
			"waiting",
		],
		icon: symbol("inbox"),
		shortcut: shortcutOf("go.inbox"),
		when: (context) => context.workspacePage !== "inbox",
		run: (_context, actions) => actions.open(INBOX_HREF),
	},
	...PROJECT_VIEWS.map(goTo),
	{
		...goTo({ view: "cycles", label: "Cycles", shortcut: shortcutOf("go.cycles") }),
		// Cycles are optional: a project without one offers no way there (ADR 0031).
		when: (context) =>
			context.project !== null &&
			context.hasCycles === true &&
			(context.view !== "cycles" || context.issueOpen),
	},
	{
		...goTo({ view: "releases", label: "Releases", shortcut: shortcutOf("go.releases") }),
		// Releases are optional: a project without one offers no way there but New release (ADR 0031).
		when: (context) =>
			context.project !== null &&
			context.hasReleases === true &&
			(context.view !== "releases" || context.issueOpen),
	},
	{
		id: "go.agents.all",
		title: "Go to Agents",
		group: "navigation",
		keywords: ["agents", "heartbeat", "waiting", "claims", "executions", "workspace"],
		icon: symbol("agents"),
		// G then A opens it outside a project; in one, the project's own (`go.agents`).
		shortcut: null,
		when: (context) => refInView(context) === undefined && context.workspacePage !== "agents",
		run: (_context, actions) => actions.open(AGENTS_HREF),
	},
	{
		id: "go.activity.all",
		title: "Go to Activity",
		group: "navigation",
		keywords: ["activity", "changes", "history", "feed", "who", "workspace"],
		icon: symbol("activity"),
		// G then V opens it outside a project; in one, the project's own (`go.activity`).
		shortcut: null,
		when: (context) => refInView(context) === undefined && context.workspacePage !== "activity",
		run: (_context, actions) => actions.open(ACTIVITY_HREF),
	},
	{
		id: "go.search",
		title: "Search",
		group: "navigation",
		keywords: ["find", "issues", "documents"],
		icon: symbol("search"),
		shortcut: shortcutOf("go.search"),
		when: () => true,
		run: (context, actions) => actions.search(refInView(context)),
	},
	{
		id: "go.project",
		title: "Switch project…",
		group: "navigation",
		keywords: ["project", "switch", "open"],
		icon: symbol("switch"),
		shortcut: shortcutOf("go.project"),
		when: (context) => context.projects.length > 1,
		choose: projectChoices,
	},
	{
		id: "reference",
		title: "Keyboard shortcuts",
		group: "settings",
		keywords: ["keys", "keyboard", "shortcuts", "help", "reference"],
		icon: symbol("keyboard"),
		shortcut: shortcutOf("reference"),
		when: () => true,
		run: (_context, actions) => actions.showShortcuts(),
	},
	{
		id: "sidebar.toggle",
		title: "Toggle the sidebar",
		group: "settings",
		keywords: ["sidebar", "collapse", "expand", "hide", "show", "rail", "navigation"],
		icon: symbol("sidebar"),
		shortcut: shortcutOf("sidebar.toggle"),
		when: () => true,
		run: (_context, actions) => actions.toggleSidebar(),
	},
	{
		id: "settings.open",
		title: "Open settings",
		group: "settings",
		keywords: [
			"settings",
			"preferences",
			"limits",
			"retention",
			"health",
			"doctor",
			"workflow",
			"mounts",
		],
		icon: symbol("settings"),
		shortcut: shortcutOf("settings.open"),
		when: (context) => context.workspacePage !== "settings",
		// In a project, its own settings; elsewhere the workspace's.
		run: (context, actions) => {
			const ref = refInView(context);
			actions.open(
				ref === undefined ? SETTINGS_HREF : `${SETTINGS_HREF}/projects/${encodeURIComponent(ref)}`,
			);
		},
	},
	{
		id: "settings.theme",
		title: "Change theme…",
		group: "settings",
		keywords: ["theme", "appearance", "mode"],
		icon: symbol("theme-system"),
		shortcut: null,
		when: () => true,
		choose: themeChoices,
	},
	{
		id: "settings.issue-page",
		title: "Open issues as a full page",
		group: "settings",
		keywords: ["page", "pane", "layout", "display", "issue view"],
		icon: symbol("page"),
		shortcut: null,
		when: (context) => context.issueView !== "page",
		run: (_context, actions) => actions.setIssueView("page"),
	},
	{
		id: "settings.issue-pane",
		title: "Open issues in a pane",
		group: "settings",
		keywords: ["page", "pane", "panel", "layout", "display", "issue view", "side"],
		icon: symbol("pane"),
		shortcut: null,
		when: (context) => context.issueView !== "pane",
		run: (_context, actions) => actions.setIssueView("pane"),
	},
];

/** The commands that apply to what is in view, in the registry's order. */
export function commandsFor(context: CommandContext): readonly Command[] {
	return COMMANDS.filter((command) => command.when(context));
}

/** Keys whose name is long, as a chip shows them. */
const KEY_GLYPH: Readonly<Record<string, string>> = {
	ArrowUp: "↑",
	ArrowDown: "↓",
	ArrowLeft: "←",
	ArrowRight: "→",
	Enter: "↵",
	Escape: "Esc",
};

/** The same keys in words. */
const KEY_WORD: Readonly<Record<string, string>> = {
	ArrowUp: "Up arrow",
	ArrowDown: "Down arrow",
	ArrowLeft: "Left arrow",
	ArrowRight: "Right arrow",
	"?": "Question mark",
	"/": "Slash",
};

/** A shortcut as a Mac or another system writes it: each step's keys run together (⌘⇧P, Ctrl⇧P), steps apart. */
export function shortcutSteps(shortcut: Shortcut, mac: boolean): readonly string[] {
	const glyph = (key: string): string => {
		if (key === "Mod") return mac ? "⌘" : "Ctrl";
		if (key === "Shift") return "⇧";
		if (key === "Alt") return mac ? "⌥" : "Alt";
		return (Object.hasOwn(KEY_GLYPH, key) ? KEY_GLYPH[key] : undefined) ?? key;
	};
	return shortcut.map((step) => step.map(glyph).join(""));
}

/** A shortcut in words, for screen readers and `aria-keyshortcuts`-style labels: "G then B", "Command Shift P". */
export function shortcutWords(shortcut: Shortcut, mac: boolean): string {
	const word = (key: string): string => {
		if (key === "Mod") return mac ? "Command" : "Control";
		if (key === "Alt") return mac ? "Option" : "Alt";
		return (Object.hasOwn(KEY_WORD, key) ? KEY_WORD[key] : undefined) ?? key;
	};
	return shortcut.map((step) => step.map(word).join(" ")).join(" then ");
}
