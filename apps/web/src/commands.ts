import {
	type IssueStatus,
	PRIORITIES,
	PRIORITY_LABEL,
	type Priority,
	type ProjectSummary,
	type WorkflowState,
} from "@shipfr/contracts";
import { allowedMoves, type EditField, type FieldValue } from "./edits.ts";
import type { IssueView } from "./issue-view.ts";
import { projectName, projectRef } from "./state.ts";
import type { Theme } from "./theme.ts";

/**
 * The app's commands, in one registry (SHIP-299.1): what each is called, its shortcut, when it applies and what it
 * does. The command palette (⌘K) lists them; SHIP-299.2's shortcut map and reference read the same list. Each command
 * is plain data over a `CommandContext` (what is in view) and `CommandActions` (what the app can do), so the rules are
 * tested without a page. Commands only run what the web already does: navigation, and ADR 0020's writes.
 */

/**
 * One step of a shortcut: keys pressed together, as written on the keys. `Mod` is ⌘ on a Mac and Ctrl elsewhere;
 * `Shift` and `Alt` are themselves; a letter is upper-case.
 */
export type Keys = readonly string[];
/** A shortcut: one step (`[["C"]]`, `[["Mod", "K"]]`), or steps pressed in turn (G then B: `[["G"], ["B"]]`). */
export type Shortcut = readonly Keys[];

/** Opens and closes the palette, from anywhere, typing included. */
export const PALETTE_SHORTCUT: Shortcut = [["Mod", "K"]];

/** A project's views, in the sidebar's order. */
export type ProjectView = "overview" | "issues" | "backlog" | "blocked" | "milestones" | "docs";

export interface ViewEntry {
	readonly view: ProjectView;
	readonly label: string;
	readonly shortcut: Shortcut | null;
}

/** A project's views with their names and G chords (the sidebar's `useGoKeys`), in the sidebar's order. */
export const PROJECT_VIEWS: readonly ViewEntry[] = [
	{ view: "overview", label: "Overview", shortcut: [["G"], ["O"]] },
	{ view: "issues", label: "Issues", shortcut: [["G"], ["I"]] },
	{ view: "backlog", label: "Backlog", shortcut: [["G"], ["B"]] },
	{ view: "blocked", label: "Blocked", shortcut: null },
	{ view: "milestones", label: "Milestones", shortcut: [["G"], ["M"]] },
	{ view: "docs", label: "Docs", shortcut: [["G"], ["D"]] },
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
	/** Its project's workflow states, in order. */
	readonly states: readonly WorkflowState[];
	/** The names the assignee picker suggests: those the project uses and the agent profiles'. */
	readonly assignees: readonly string[];
	/** Whether ShipFR would write it: a valid file with a revision, an ID or UID, in a project that is ok. */
	readonly editable: boolean;
}

/** What is in view when the palette opens. */
export interface CommandContext {
	readonly projects: readonly ProjectSummary[];
	/** The project in view; null on search with no project, and on the first-run screen. */
	readonly project: ProjectSummary | null;
	/** Which of its views; null when none is. */
	readonly view: ProjectView | null;
	/** Whether an issue is open over the view (as a page or in the pane). */
	readonly issueOpen: boolean;
	readonly issue: IssueInFocus | null;
	readonly theme: Theme;
	readonly issueView: IssueView;
}

/** What a command can make the app do: each is something the web already does. */
export interface CommandActions {
	/** Goes to a path of the app. */
	readonly open: (href: string) => void;
	/** Opens the search view, in the project in view when there is one. */
	readonly search: (project: ProjectSummary | null) => void;
	/** Opens the project's quick create row (ADR 0020), on its Issues view unless the Backlog is in view. */
	readonly createIssue: (project: ProjectSummary) => void;
	/** Edits a field of the issue in focus through its editor (`useIssueEdits`, ADR 0020). */
	readonly edit: (issue: IssueInFocus, field: EditField, value: FieldValue) => void;
	readonly setTheme: (theme: Theme) => void;
	readonly setIssueView: (view: IssueView) => void;
}

/** What draws beside an item: a status or priority as the list draws it, or a symbol (`palette.tsx` maps them). */
export type ItemIcon =
	| { readonly kind: "status"; readonly status: IssueStatus | null }
	| { readonly kind: "priority"; readonly priority: Priority | null }
	| { readonly kind: "symbol"; readonly name: SymbolName };

export type SymbolName =
	| "assignee"
	| "document"
	| "issue"
	| "new"
	| "page"
	| "pane"
	| "project"
	| "search"
	| "switch"
	| "theme-light"
	| "theme-dark"
	| "theme-system"
	| ProjectView;

const symbol = (name: SymbolName): ItemIcon => ({ kind: "symbol", name });

/** One choice in a command's list: a status, a priority, an assignee, a project, a theme. */
export interface Choice {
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
export type CommandGroup = "issue" | "create" | "navigation" | "settings";

interface CommandBase {
	/** Stable, for tests and SHIP-299.2's map: `issue.status`, `go.backlog`. */
	readonly id: string;
	readonly title: string;
	readonly group: CommandGroup;
	/** Other words that find it. */
	readonly keywords: readonly string[];
	readonly icon: ItemIcon;
	/** Its key, where one works today; null when it has none. */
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

function projectChoices(context: CommandContext): ChoiceList {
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
			run: (actions) => actions.open(viewHref(project, "issues")),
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
		if (context.project !== null) actions.open(viewHref(context.project, entry.view));
	},
});

/** Every command, in the order the palette lists each group. */
export const COMMANDS: readonly Command[] = [
	{
		id: "issue.status",
		title: "Change status…",
		group: "issue",
		keywords: ["status", "move", "state"],
		icon: symbol("issue"),
		shortcut: null,
		when: (context) => editable(context) !== null,
		choose: (context) => statusChoices(editable(context) as IssueInFocus),
	},
	{
		id: "issue.priority",
		title: "Change priority…",
		group: "issue",
		keywords: ["priority"],
		icon: { kind: "priority", priority: "high" },
		shortcut: null,
		when: (context) => editable(context) !== null,
		choose: (context) => priorityChoices(editable(context) as IssueInFocus),
	},
	{
		id: "issue.assignee",
		title: "Change assignee…",
		group: "issue",
		keywords: ["assign", "assignee", "owner"],
		icon: symbol("assignee"),
		shortcut: null,
		when: (context) => editable(context) !== null,
		choose: (context) => assigneeChoices(editable(context) as IssueInFocus),
	},
	{
		id: "create.issue",
		title: "New issue",
		group: "create",
		keywords: ["create", "add", "issue"],
		icon: symbol("new"),
		shortcut: [["C"]],
		when: (context) => context.project !== null && context.project.state === "ok",
		run: (context, actions) => {
			if (context.project !== null) actions.createIssue(context.project);
		},
	},
	...PROJECT_VIEWS.map(goTo),
	{
		id: "go.search",
		title: "Search",
		group: "navigation",
		keywords: ["find", "issues", "documents"],
		icon: symbol("search"),
		shortcut: [["/"]],
		when: () => true,
		run: (context, actions) => actions.search(context.project),
	},
	{
		id: "go.project",
		title: "Switch project…",
		group: "navigation",
		keywords: ["project", "switch", "open"],
		icon: symbol("switch"),
		shortcut: [["Mod", "Shift", "P"]],
		when: (context) => context.projects.length > 1,
		choose: projectChoices,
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

/** A shortcut as a Mac or another system writes it: each step's keys run together (⌘⇧P, Ctrl⇧P), steps apart. */
export function shortcutSteps(shortcut: Shortcut, mac: boolean): readonly string[] {
	const glyph = (key: string): string => {
		if (key === "Mod") return mac ? "⌘" : "Ctrl";
		if (key === "Shift") return "⇧";
		if (key === "Alt") return mac ? "⌥" : "Alt";
		return key;
	};
	return shortcut.map((step) => step.map(glyph).join(""));
}

/** A shortcut in words, for screen readers and `aria-keyshortcuts`-style labels: "G then B", "Command Shift P". */
export function shortcutWords(shortcut: Shortcut, mac: boolean): string {
	const word = (key: string): string => {
		if (key === "Mod") return mac ? "Command" : "Control";
		if (key === "Alt") return mac ? "Option" : "Alt";
		return key;
	};
	return shortcut.map((step) => step.map(word).join(" ")).join(" then ");
}
