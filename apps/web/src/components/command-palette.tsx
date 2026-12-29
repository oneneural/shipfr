import { Dialog } from "@base-ui/react/dialog";
import type { ProjectListItem } from "@shipfr/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import {
	ArrowLeftRight,
	Bookmark,
	Bot,
	CalendarRange,
	Check,
	CircleDashed,
	CircleDot,
	Copy,
	ExternalLink,
	FileText,
	Flag,
	Folder,
	History,
	House,
	Inbox,
	Info,
	Keyboard,
	Layers,
	Link2,
	ListTodo,
	type LucideIcon,
	Maximize2,
	Monitor,
	Moon,
	OctagonAlert,
	PanelLeft,
	PanelRight,
	Plus,
	Redo2,
	Rocket,
	RotateCcw,
	ScrollText,
	Search,
	Settings,
	Square,
	Sun,
	Tag,
	Undo2,
	UserRound,
} from "lucide-react";
import {
	type ReactElement,
	type KeyboardEvent as ReactKeyboardEvent,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	agentsQuery,
	cyclesQuery,
	epicsQuery,
	issueExecutionQuery,
	issueQuery,
	issuesQuery,
	milestonesQuery,
	releasesQuery,
	searchQuery,
} from "../api.ts";
import { runBulk, useBulkRun } from "../bulk.ts";
import {
	ACTIVITY_HREF,
	AGENTS_HREF,
	type ChoiceList,
	COMMANDS,
	type CommandActions,
	type CommandContext,
	HOME_HREF,
	INBOX_HREF,
	type IssueInFocus,
	type ItemIcon,
	MY_WORK_HREF,
	PALETTE_SHORTCUT,
	type PickedRow,
	PROJECTS_HREF,
	type ProjectView,
	projectChoices,
	SETTINGS_HREF,
	type SelectionInFocus,
	type Shortcut,
	type SymbolName,
	shortcutSteps,
	shortcutWords,
	viewHref,
} from "../commands.ts";
import { attemptControls, controlsWritable } from "../controls.ts";
import { cycleChoices } from "../cycles.ts";
import { useIssueEdits } from "../editing.ts";
import {
	cycleUidOf,
	type EditField,
	epicUidOf,
	type FieldValue,
	releaseUidOf,
	suggestions,
} from "../edits.ts";
import { epicChoices } from "../epics.ts";
import {
	type FocusedIssue,
	requestCreate,
	useFocusedIssue,
	usePickedIssues,
} from "../issue-focus.ts";
import { chooseIssueView, opensAnIssue, useIssueView } from "../issue-view.ts";
import { findIssue, isFileRef } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { sendLink } from "../linking.ts";
import { inWorkOrder } from "../milestones.ts";
import { useTools } from "../open-tools.ts";
import {
	choiceSections,
	type PaletteItem,
	type PaletteSection,
	paletteSections,
	SEARCH_ALL,
} from "../palette.ts";
import { openRecovered } from "../recent-views.ts";
import { releaseChoices } from "../releases.ts";
import { viewName, viewRef, viewsQuery } from "../saved-views.ts";
import { beginProjectSave } from "../saves.ts";
import { paletteHits, queryOf } from "../search.ts";
import {
	controlForm,
	newCycle,
	newEpic,
	newIssue,
	newProject,
	newRelease,
	openIn,
	paletteRequest,
	reference,
	useShortcuts,
} from "../shortcuts.ts";
import { toggleSidebar } from "../sidebar-state.ts";
import { isArchived, projectName, projectRef } from "../state.ts";
import { StatesContext, viewStates } from "../statuses.ts";
import { chooseTheme, useTheme } from "../theme.ts";
import { useMoveHistory, useUndoRunner } from "../undo.ts";
import { openInAnchor, openInDefault } from "./open-in-button.tsx";
import { PriorityIcon } from "./priority-icon.tsx";
import { projectViewOf } from "./sidebar.tsx";
import { StatusIcon } from "./status-icon.tsx";
import { Kbd } from "./ui/kbd.tsx";

/** How long a Cancel or Retry asked from the palette waits for the issue's Agent work to take it. */
const CONTROL_FORM_MS = 2_000;
/** How long typing pauses before the palette searches every project: as the search view does. */
const TYPING_PAUSE_MS = 120;
/** Searching every project starts at two characters: one finds too much to be worth a read. */
const SEARCH_FROM = 2;

const SYMBOL: Readonly<Record<SymbolName, LucideIcon>> = {
	assignee: UserRound,
	cancel: Square,
	document: FileText,
	epic: Layers,
	cycle: CalendarRange,
	release: Rocket,
	"saved-view": Bookmark,
	home: House,
	"my-work": UserRound,
	inbox: Inbox,
	issue: CircleDot,
	keyboard: Keyboard,
	label: Tag,
	link: Link2,
	duplicate: Copy,
	new: Plus,
	"open-in": ExternalLink,
	page: Maximize2,
	pane: PanelRight,
	project: Folder,
	retry: RotateCcw,
	undo: Undo2,
	redo: Redo2,
	search: Search,
	sidebar: PanelLeft,
	switch: ArrowLeftRight,
	"theme-light": Sun,
	"theme-dark": Moon,
	"theme-system": Monitor,
	settings: Settings,
	overview: Info,
	issues: ListTodo,
	backlog: CircleDashed,
	blocked: OctagonAlert,
	milestones: Flag,
	epics: Layers,
	cycles: CalendarRange,
	releases: Rocket,
	changelog: ScrollText,
	docs: FileText,
	agents: Bot,
	activity: History,
};

/** The projects while they aren't read: one list, so nothing is worked out again for it. */
const UNREAD: readonly ProjectListItem[] = [];

const mac = (): boolean => /Mac|iPhone|iPad/.test(navigator.platform);

/** The editor of the issue in focus, so the palette's edits are ADR 0020's, with their save states and conflicts. */
interface Editor {
	readonly projectUid: string;
	readonly ref: string;
	readonly edit: (field: EditField, value: FieldValue, seen: FieldValue) => void;
}

/**
 * Holds `useIssueEdits` for the issue in focus while it is in focus, whether the palette is open or not, so an edit
 * made from the palette keeps laying its value over reads until it is answered, after the palette closes.
 */
function IssueEditor({
	focused,
	into,
}: {
	focused: FocusedIssue;
	into: { current: Editor | null };
}): null {
	const { edit } = useIssueEdits(focused.projectUid, focused.ref);
	useEffect(() => {
		const editor = { projectUid: focused.projectUid, ref: focused.ref, edit };
		into.current = editor;
		return () => {
			if (into.current === editor) into.current = null;
		};
	}, [focused, edit, into]);
	return null;
}

/** The value of a field as the palette showed it: what an edit from it compares with (ADR 0020). */
function seenValue(issue: IssueInFocus, field: EditField): FieldValue {
	if (field === "status") return issue.status;
	if (field === "priority") return issue.priority;
	if (field === "assignee") return issue.assignee;
	if (field === "epic") return issue.epicUid;
	if (field === "cycle") return issue.cycleUid ?? null;
	if (field === "release") return issue.releaseUid ?? null;
	return null;
}

/**
 * The command palette (SHIP-299.1, wireframe 07): ⌘K (Ctrl+K elsewhere) from any screen opens it with the input
 * focused. Typing finds commands, projects and their views, issues by ID or title, and documents (`palette.ts`); ↑ ↓
 * move, Enter runs, a click runs. A command with choices (status, priority, assignee, project, theme) shows them in
 * its place; Esc or Backspace on an empty input goes back. Esc closes it, and focus goes back where it was before a
 * command runs, so a command that moves focus itself (quick create) keeps it.
 *
 * It opens before the projects are read too (SHIP-756): it says so, offers everything else, and takes them in when they
 * come. What is highlighted by then stays highlighted, and Enter never runs a row that wasn't.
 */
export function CommandPalette({
	projects: read,
	reading,
	current,
	awaited,
}: {
	/** The projects it offers; undefined until they are read. */
	projects: readonly ProjectListItem[] | undefined;
	/** Whether they are being read: neither here yet nor refused. */
	reading: boolean;
	current: ProjectListItem | undefined;
	/** The project the address names, while they are being read. */
	awaited: string | undefined;
}): ReactElement {
	const projects = read ?? UNREAD;
	const [open, setOpen] = useState(false);
	const [text, setText] = useState("");
	/** The choices it shows: a command's as they were, or the projects to switch to as they are. */
	const [choices, setList] = useState<ChoiceList | "projects" | null>(null);
	const [activeKey, setActiveKey] = useState<string | null>(null);
	/** What was typed when the last pause came: what the palette searches every project for. */
	const [sent, setSent] = useState("");
	/** Where focus was when it opened, and what to run once it is back there. */
	const returnTo = useRef<Element | null>(null);
	const afterClose = useRef<(() => void) | null>(null);
	const input = useRef<HTMLInputElement>(null);
	// The input takes focus in the same commit as the key that opened the palette, so keys typed straight after ⌘K land
	// in it. Base UI's `initialFocus` waits for the next animation frame, and keys pressed before it went to the element
	// behind the palette (SHIP-304); finding focus inside, it leaves it. The input mounts a render after the portal does,
	// so it focuses itself as it mounts; reopened while it is still closing, it is mounted already (the layout effect).
	const inputRef = useCallback((element: HTMLInputElement | null): void => {
		input.current = element;
		element?.focus({ preventScroll: true });
	}, []);
	useLayoutEffect(() => {
		if (open) input.current?.focus({ preventScroll: true });
	}, [open]);
	// A page that comes in behind it (its data was read) may take focus as it does on its own, an issue's or search: the
	// letters stay with the palette, and what wanted focus gets it when the palette closes.
	useEffect(() => {
		if (!open) return;
		const keep = (event: FocusEvent): void => {
			const taker = event.target;
			if (!(taker instanceof HTMLElement) || taker.closest("#root") === null) return;
			const back = returnTo.current;
			if (back === null || back === document.body || !back.isConnected) returnTo.current = taker;
			input.current?.focus({ preventScroll: true });
		};
		document.addEventListener("focusin", keep);
		return () => document.removeEventListener("focusin", keep);
	}, [open]);
	const navigate = useNavigate();
	const router = useRouter();
	const pathname = useRouterState({ select: (state) => state.location.pathname });
	const view = projectViewOf(pathname);
	const [theme] = useTheme();
	const issueView = useIssueView();
	const focused = useFocusedIssue();
	const picked = usePickedIssues();
	const pickedSaving = useBulkRun(picked?.projectUid ?? null)?.pending === true;
	const editor = useRef<Editor | null>(null);
	const queryClient = useQueryClient();

	// ⌘K or Ctrl+K (the map's `palette`) opens it from anywhere, typing included, and closes it again. Read before any
	// menu takes the key (`shortcuts.ts`).
	const isOpen = useRef(open);
	isOpen.current = open;
	const show = useCallback((from: Element | null, at: ChoiceList | "projects" | null): void => {
		returnTo.current = from;
		afterClose.current = null;
		reference.set(false);
		setText("");
		setSent("");
		setList(at);
		setActiveKey(null);
		setOpen(true);
	}, []);
	useShortcuts({
		palette: (event) => {
			if (event.repeat) return false;
			// A confirmation waits for its answer first.
			if (document.querySelector('[role="alertdialog"]') !== null) return false;
			if (isOpen.current) {
				afterClose.current = null;
				setOpen(false);
				return true;
			}
			show(document.activeElement, null);
			return true;
		},
		// ⌘⇧P: straight at Switch project's choices, its input focused, so a project is a few keys away.
		"go.project": (event) => {
			if (event.repeat) return false;
			if (document.querySelector('[role="alertdialog"]') !== null) return false;
			if (isOpen.current) {
				afterClose.current = null;
				setOpen(false);
				return true;
			}
			paletteRequest.set({ command: "go.project", from: document.activeElement });
			return true;
		},
	});

	// Closed: focus goes back where it was, then the chosen command runs.
	useEffect(() => {
		if (open) return;
		const back = returnTo.current;
		returnTo.current = null;
		if (back instanceof HTMLElement && back.isConnected && back !== document.body) {
			back.focus({ preventScroll: true });
		}
		const run = afterClose.current;
		afterClose.current = null;
		run?.();
	}, [open]);

	const defaultTool = useTools().preferred !== null;
	// The issue in focus, as its project's list reads it.
	const focusedList = useQuery({
		...issuesQuery(focused?.projectUid ?? ""),
		enabled: focused !== null,
	});
	const request = paletteRequest.use();
	const agents = useQuery({
		...agentsQuery,
		enabled: (open || request !== null) && (focused !== null || picked !== null),
	});
	const focusedEpics = useQuery({
		...epicsQuery(focused?.projectUid ?? ""),
		enabled: (open || request !== null) && focused !== null,
	});
	const focusedCycles = useQuery({
		...cyclesQuery(focused?.projectUid ?? ""),
		enabled: (open || request !== null) && focused !== null,
	});
	// Whether the project in view has a cycle, for Go to Cycles (ADR 0031: they are optional).
	const currentCycles = useQuery({
		...cyclesQuery(current?.uid ?? ""),
		enabled: open && current !== undefined,
	});
	const hasCycles = (currentCycles.data?.cycles.length ?? 0) > 0;
	const focusedReleases = useQuery({
		...releasesQuery(focused?.projectUid ?? ""),
		enabled: (open || request !== null) && focused !== null,
	});
	// Whether the project in view has a release, for Go to Releases (ADR 0031: they are optional).
	const currentReleases = useQuery({
		...releasesQuery(current?.uid ?? ""),
		enabled: open && current !== undefined,
	});
	const hasReleases = (currentReleases.data?.releases.length ?? 0) > 0;
	// The saved views of the project in view (ADR 0031): Go to each by its name.
	const currentViews = useQuery({
		...viewsQuery(current?.uid ?? ""),
		enabled: open && current !== undefined,
	});
	const views = useMemo(
		() =>
			current === undefined
				? []
				: (currentViews.data?.views ?? []).flatMap((each) => {
						const ref = viewRef(each);
						return ref === null
							? []
							: [
									{
										key: `${current.uid}:${ref}`,
										name: viewName(each),
										href: `/projects/${encodeURIComponent(projectRef(current))}/views/${encodeURIComponent(ref)}`,
									},
								];
					}),
		[current, currentViews.data],
	);
	// Its full read, for its related issues and duplicate (ADR 0031): the one its open view keeps, when it is open.
	const focusedShow = useQuery({
		...issueQuery(focused?.projectUid ?? "", focused?.ref ?? ""),
		enabled: focused !== null && (open || request !== null) && !isFileRef(focused.ref),
	});
	// Its latest attempt while it is open, for Cancel and Retry (ADR 0030): the read its Agent work panel keeps.
	const issueOpen = opensAnIssue(pathname);
	const focusedAttempt = useQuery({
		...issueExecutionQuery(focused?.projectUid ?? "", focused?.ref ?? ""),
		enabled: focused !== null && issueOpen && open && !isFileRef(focused.ref),
	});
	const issue = useMemo((): IssueInFocus | null => {
		const data = focusedList.data;
		if (focused === null || data === undefined) return null;
		const row = findIssue(data.issues, focused.ref);
		if (row === undefined) return null;
		const project = projects.find((each) => each.uid === focused.projectUid);
		return {
			projectUid: focused.projectUid,
			ref: focused.ref,
			id: row.id,
			title: row.title,
			status: row.status,
			priority: row.priority,
			assignee: row.assignee,
			epicUid: epicUidOf(row),
			epics: epicChoices(focusedEpics.data?.epics ?? []),
			cycleUid: cycleUidOf(row),
			cycles: cycleChoices(focusedCycles.data?.cycles ?? []),
			releaseUid: releaseUidOf(row),
			releases: releaseChoices(focusedReleases.data?.releases ?? []),
			states: viewStates(data.states),
			assignees: suggestions(
				data.issues,
				"assignee",
				(agents.data?.agents ?? []).map((agent) => agent.name),
				[],
			),
			editable:
				project?.state === "ok" &&
				!isArchived(project) &&
				row.valid &&
				row.revision !== null &&
				(row.id ?? row.uid) !== null,
			others: data.issues.flatMap((other) =>
				other.id === null ? [] : [{ id: other.id, title: other.title, status: other.status }],
			),
			...(focusedAttempt.data == null || !issueOpen
				? {}
				: (() => {
						const abilities = attemptControls(
							focusedAttempt.data,
							controlsWritable(project, row.valid),
							{
								category:
									viewStates(data.states).find((state) => state.slug === row.status)?.category ??
									null,
								blocked: row.blocked,
								claim: row.claim,
							},
						);
						return {
							attempt: {
								id: focusedAttempt.data.execution.id,
								cancel: abilities.cancel.ok,
								retry: abilities.retry.ok,
							},
						};
					})()),
			...(focusedShow.data === undefined
				? {}
				: {
						links: {
							related: focusedShow.data.related ?? [],
							duplicateOf: focusedShow.data.duplicate_of ?? null,
						},
					}),
		};
	}, [
		focused,
		focusedList.data,
		focusedShow.data,
		focusedAttempt.data,
		issueOpen,
		agents.data,
		focusedEpics.data,
		focusedCycles.data,
		focusedReleases.data,
		projects,
	]);

	// The issues picked in the list in view (SHIP-337.10), with what the bulk commands offer for them.
	const pickedOn = picked !== null && (open || request !== null);
	const pickedList = useQuery({
		...issuesQuery(picked?.projectUid ?? ""),
		enabled: picked !== null,
	});
	const pickedMilestones = useQuery({
		...milestonesQuery(picked?.projectUid ?? ""),
		enabled: pickedOn,
	});
	const pickedEpics = useQuery({ ...epicsQuery(picked?.projectUid ?? ""), enabled: pickedOn });
	const pickedCycles = useQuery({ ...cyclesQuery(picked?.projectUid ?? ""), enabled: pickedOn });
	const pickedReleases = useQuery({
		...releasesQuery(picked?.projectUid ?? ""),
		enabled: pickedOn,
	});
	/** The bar's Milestone, Epic, Cycle and Release wait for the project's records, so their choices are all there. */
	const recordsPending =
		pickedMilestones.isPending ||
		pickedEpics.isPending ||
		pickedCycles.isPending ||
		pickedReleases.isPending;
	const selection = useMemo((): SelectionInFocus | null => {
		const data = pickedList.data;
		if (picked === null || data === undefined) return null;
		const rows = picked.refs.flatMap((ref) => {
			const row = findIssue(data.issues, ref);
			return row === undefined ? [] : [row];
		});
		if (rows.length === 0) return null;
		return {
			projectUid: picked.projectUid,
			refs: picked.refs,
			rows: rows.map(
				(row): PickedRow => ({
					status: row.status,
					priority: row.priority,
					assignee: row.assignee,
					labels: row.labels,
					milestoneUid: row.milestone_uid ?? null,
					epicUid: epicUidOf(row),
					cycleUid: cycleUidOf(row),
					releaseUid: releaseUidOf(row),
				}),
			),
			states: viewStates(data.states),
			assignees: suggestions(
				data.issues,
				"assignee",
				(agents.data?.agents ?? []).map((agent) => agent.name),
				[],
			),
			labels: suggestions(data.issues, "labels", [], []),
			milestones: inWorkOrder(pickedMilestones.data?.milestones ?? []).flatMap((each) =>
				each.id === null || each.uid === null
					? []
					: [{ uid: each.uid, id: each.id, title: each.title }],
			),
			epics: epicChoices(pickedEpics.data?.epics ?? []),
			cycles: cycleChoices(pickedCycles.data?.cycles ?? []),
			releases: releaseChoices(pickedReleases.data?.releases ?? []),
			saving: pickedSaving,
		};
	}, [
		picked,
		pickedSaving,
		pickedList.data,
		agents.data,
		pickedMilestones.data,
		pickedEpics.data,
		pickedCycles.data,
		pickedReleases.data,
	]);

	// The moves the list or board in view can undo (`undo.ts`): it runs them, so they are offered only while it shows.
	const undoRunner = useUndoRunner();
	const moves = useMoveHistory(undoRunner?.projectUid ?? null);
	const canUndo = moves.done.length > 0;
	const canRedo = moves.undone.length > 0;

	const context = useMemo(
		(): CommandContext => ({
			projects,
			project: current ?? null,
			awaited,
			view,
			issueOpen,
			projectsPage: pathname === PROJECTS_HREF,
			workspacePage:
				pathname === HOME_HREF
					? "home"
					: pathname === MY_WORK_HREF
						? "my-work"
						: pathname === INBOX_HREF
							? "inbox"
							: pathname === AGENTS_HREF
								? "agents"
								: pathname === ACTIVITY_HREF
									? "activity"
									: pathname === SETTINGS_HREF || pathname.startsWith(`${SETTINGS_HREF}/`)
										? "settings"
										: null,
			issue,
			theme,
			issueView,
			defaultTool,
			hasCycles,
			hasReleases,
			views,
			selection,
			undoable: { undo: canUndo, redo: canRedo },
		}),
		[
			projects,
			current,
			awaited,
			view,
			pathname,
			issueOpen,
			issue,
			theme,
			issueView,
			defaultTool,
			hasCycles,
			hasReleases,
			views,
			selection,
			canUndo,
			canRedo,
		],
	);

	const list = useMemo(
		() => (choices === "projects" ? projectChoices(context) : choices),
		[choices, context],
	);

	// S, P or A on the issue in focus, open or selected, and ⌘⇧P (SHIP-299.2, SHIP-299.7): opens straight at that
	// command's choices, once the issue and, for the assignee, the names to suggest are read. A command that doesn't apply drops the request.
	useEffect(() => {
		if (request === null) return;
		const command = COMMANDS.find((each) => each.id === request.command);
		// A bulk command (the bar's fields, or S, P and A with issues picked) acts on the selection, not the issue in focus.
		const ofSelection = command?.id.startsWith("selection.") === true;
		const ofIssue = command?.group === "issue" && !ofSelection;
		if (
			command === undefined ||
			command.choose === undefined ||
			(ofIssue && focused === null) ||
			(ofSelection && picked === null)
		) {
			paletteRequest.set(null);
			return;
		}
		if (ofIssue && focusedList.isPending) return;
		if (ofSelection && (pickedList.isPending || recordsPending)) return;
		if (
			(request.command === "issue.assignee" || request.command === "selection.assignee") &&
			agents.isPending
		)
			return;
		paletteRequest.set(null);
		if (request.command === "go.project" && read === undefined) {
			show(request.from, "projects");
			return;
		}
		if (!command.when(context)) return;
		show(request.from, command.choose(context));
	}, [
		request,
		focused,
		picked,
		focusedList.isPending,
		pickedList.isPending,
		recordsPending,
		agents.isPending,
		context,
		read,
		show,
	]);

	const actions = useMemo(
		(): CommandActions => ({
			open: (href, recover) => {
				if (
					recover !== undefined &&
					openRecovered(router, recover.project, recover.list) !== null
				) {
					return;
				}
				void router.navigate({ href });
			},
			search: (project) => void navigate({ to: "/search", search: { q: "", project } }),
			createIssue: (project) => {
				// Quick create lives on the list: the Backlog's when it is in view, else Issues.
				const target: ProjectView =
					view === "backlog" && current?.uid === project.uid ? "backlog" : "issues";
				const href = viewHref(project, target);
				if (router.state.location.pathname !== href) void router.navigate({ href });
				requestCreate(project.uid);
			},
			createFullIssue: (project) => {
				// One is being filled in: it stays.
				if (newIssue.get() !== null) return;
				newIssue.set({
					project,
					title: "",
					status: null,
					creation: null,
					from: null,
					onCreated: null,
				});
			},
			edit: (target, field, value) => {
				const now = editor.current;
				if (now === null || now.projectUid !== target.projectUid || now.ref !== target.ref) return;
				now.edit(field, value, seenValue(target, field));
			},
			// A refusal shows in the status bar, as a write's does (`saves.ts`).
			link: (target, change) =>
				sendLink(queryClient, target.projectUid, target.ref, change, () => {}),
			setTheme: chooseTheme,
			setIssueView: chooseIssueView,
			showShortcuts: () => reference.set(true),
			createProject: () => newProject.set(true),
			createEpic: (project) => {
				const href = viewHref(project, "epics");
				if (router.state.location.pathname !== href) void router.navigate({ href });
				newEpic.set(project.uid);
			},
			createCycle: (project) => {
				const href = viewHref(project, "cycles");
				if (router.state.location.pathname !== href) void router.navigate({ href });
				newCycle.set(project.uid);
			},
			createRelease: (project) => {
				const href = viewHref(project, "releases");
				if (router.state.location.pathname !== href) void router.navigate({ href });
				newRelease.set(project.uid);
			},
			control: (target, kind) => {
				if (target.attempt === undefined) return;
				const asked = { projectUid: target.projectUid, execution: target.attempt.id, kind };
				controlForm.set(asked);
				// The open issue's Agent work takes it at once; if it isn't there (another attempt now, or not read), say so.
				setTimeout(() => {
					if (controlForm.get() !== asked) return;
					controlForm.set(null);
					beginProjectSave().failed(
						`Can't ${kind} ${asked.execution}: the issue's Agent work shows another attempt now, or none.`,
					);
				}, CONTROL_FORM_MS);
			},
			openIn: (target) => {
				const project = projects.find((each) => each.uid === target.projectUid);
				const anchor = openInAnchor(target.ref);
				if (project === undefined || anchor === null) return;
				openIn.set({ project: projectRef(project), issue: target.ref, anchor });
			},
			openDefault: (target) => {
				const project = projects.find((each) => each.uid === target.projectUid);
				if (project !== undefined) openInDefault(projectRef(project), target.ref);
			},
			toggleSidebar,
			bulkEdit: (target, change, what) =>
				void runBulk(queryClient, target.projectUid, target.refs, change, what),
			undoMove: (direction) => undoRunner?.run(direction),
		}),
		[router, navigate, view, current, queryClient, undoRunner, projects],
	);

	// Searching every project, on a pause in typing, while the main list shows.
	useEffect(() => {
		if (text === sent) return;
		const timer = setTimeout(() => setSent(text), TYPING_PAUSE_MS);
		return () => clearTimeout(timer);
	}, [text, sent]);
	const query = queryOf(sent);
	const searching = open && list === null && query !== null && query.length >= SEARCH_FROM;
	const search = useQuery({ ...searchQuery(query ?? "", null), enabled: searching });
	const currentList = useQuery({
		...issuesQuery(current?.uid ?? ""),
		enabled: open && current !== undefined,
	});

	const sections = useMemo((): PaletteSection[] => {
		if (!open) return [];
		if (list !== null) return choiceSections(list, text);
		return paletteSections(context, text, {
			issues: current === undefined ? [] : (currentList.data?.issues ?? []),
			hits: searching && search.data !== undefined ? paletteHits(search.data.hits) : undefined,
			keep: activeKey,
		});
	}, [open, list, text, context, current, currentList.data, searching, search.data, activeKey]);
	const flat = useMemo(() => sections.flatMap((section) => section.items), [sections]);
	// What is typed may name a project still being read: Search everywhere, the last resort, isn't taken for it.
	const undecided = reading && flat[0]?.key === SEARCH_ALL;
	const active =
		flat.find((item) => item.key === activeKey) ??
		(list === null ? undefined : flat.find((item) => item.current)) ??
		(undecided ? undefined : flat[0]);
	const activeNow = active?.key ?? null;
	// The row highlighted while the projects are read stays it when they come, until the next letter.
	useLayoutEffect(() => {
		if (open && reading && activeNow !== null) setActiveKey(activeNow);
	}, [open, reading, activeNow]);

	const ids = useId();
	const optionId = (item: PaletteItem): string => `${ids}-${item.key}`;
	useEffect(() => {
		if (active === undefined) return;
		document.getElementById(optionId(active))?.scrollIntoView({ block: "nearest" });
	});

	const close = useCallback((then?: () => void): void => {
		afterClose.current = then ?? null;
		setOpen(false);
	}, []);

	const choose = (item: PaletteItem): void => {
		const select = item.select;
		if (select.kind === "choose") {
			setList(select.list);
			setText("");
			setActiveKey(null);
			return;
		}
		if (select.kind === "open") close(() => actions.open(select.href, select.recover));
		else close(() => select.run(actions));
	};

	const back = (): void => {
		setList(null);
		setText("");
		setActiveKey(null);
	};

	const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
		if (event.nativeEvent.isComposing) return;
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			if (flat.length === 0) return;
			const at = active === undefined ? -1 : flat.indexOf(active);
			const step = event.key === "ArrowDown" ? 1 : -1;
			const next = flat[(at + step + flat.length) % flat.length];
			if (next !== undefined) setActiveKey(next.key);
			return;
		}
		if (event.key === "Enter") {
			event.preventDefault();
			if (active !== undefined) choose(active);
			return;
		}
		if (event.key === "Backspace" && text === "" && list !== null) {
			event.preventDefault();
			back();
		}
	};

	const states = issue?.states ?? viewStates(currentList.data?.states);
	const unread =
		read !== undefined
			? null
			: reading
				? "Reading your projects…"
				: "Your projects couldn't be read.";
	const placeholder =
		list?.placeholder ??
		(current === undefined
			? "Type a command, or search every project"
			: `Type a command, or search ${projectName(current)} and every project`);

	return (
		<Dialog.Root
			open={open}
			onOpenChange={(next, details) => {
				// Esc in a command's choices goes back to the commands.
				if (!next && details.reason === "escape-key" && list !== null) {
					details.cancel();
					back();
					return;
				}
				if (!next) close();
			}}
		>
			{focused === null ? null : (
				<IssueEditor key={`${focused.projectUid} ${focused.ref}`} focused={focused} into={editor} />
			)}
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-50 bg-black/20 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
				<Dialog.Popup
					data-palette=""
					aria-label="Command palette"
					initialFocus={input}
					finalFocus={false}
					className={cn(
						"fixed top-[12vh] left-1/2 z-50 flex max-h-[min(34rem,76vh)] w-[40rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground text-sm shadow-popover outline-none",
						"transition-[opacity,scale] duration-150 ease-out-expo data-ending-style:duration-100 data-ending-style:ease-in",
						"data-ending-style:scale-[0.98] data-starting-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:opacity-0",
					)}
				>
					<StatesContext.Provider value={states}>
						<div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
							{list === null ? (
								<Search
									className="size-4 shrink-0 text-muted-foreground"
									strokeWidth={1.5}
									aria-hidden="true"
								/>
							) : (
								<button
									type="button"
									data-palette-back=""
									onClick={() => {
										back();
										input.current?.focus();
									}}
									title="Back to the commands (Esc)"
									className="flex h-6 shrink-0 items-center rounded-sm bg-muted px-2 text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
								>
									{list.title}
								</button>
							)}
							<input
								ref={inputRef}
								data-palette-input=""
								role="combobox"
								aria-label={list?.title ?? "Command palette"}
								aria-expanded={flat.length > 0}
								aria-controls={`${ids}-list`}
								aria-autocomplete="list"
								aria-activedescendant={active === undefined ? undefined : optionId(active)}
								aria-describedby={unread === null ? undefined : `${ids}-unread`}
								autoComplete="off"
								spellCheck={false}
								placeholder={placeholder}
								value={text}
								onChange={(event) => {
									setText(event.target.value);
									setActiveKey(null);
								}}
								onKeyDown={onKeyDown}
								className="h-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
							/>
							<Kbd aria-hidden="true">Esc</Kbd>
						</div>
						<div
							id={`${ids}-list`}
							role="listbox"
							aria-label="Results"
							className="min-h-0 flex-1 overflow-y-auto p-1"
						>
							{flat.length === 0 ? (
								choices === "projects" && unread !== null ? null : (
									<p role="status" className="px-3 py-6 text-center text-muted-foreground">
										{list === null && searching && search.isFetching
											? "Searching…"
											: "Nothing matches."}
									</p>
								)
							) : (
								sections.map((section, index) => (
									// biome-ignore lint/a11y/useSemanticElements: a listbox's groups are ARIA groups; a fieldset is for form controls.
									<div
										key={section.group}
										role="group"
										aria-labelledby={`${ids}-group-${index}`}
										data-palette-group={section.group}
									>
										<div
											id={`${ids}-group-${index}`}
											// A command's choices are under its title already, in the input's chip.
											className={cn(
												"flex h-7 items-center px-3 pt-1 font-medium text-muted-foreground text-xs",
												list !== null && "sr-only",
											)}
										>
											{section.label}
										</div>
										{section.items.map((item) => (
											<Row
												key={item.key}
												id={optionId(item)}
												item={item}
												active={item === active}
												onHover={() => setActiveKey(item.key)}
												onChoose={() => choose(item)}
											/>
										))}
									</div>
								))
							)}
						</div>
						{/* Always there, so a screen reader hears it change. */}
						<p
							id={`${ids}-unread`}
							role="status"
							data-palette-unread=""
							className={
								unread === null ? "sr-only" : "shrink-0 px-4 py-2 text-muted-foreground text-xs"
							}
						>
							{unread}
						</p>
						<div className="flex h-9 shrink-0 items-center gap-4 border-t px-4 text-muted-foreground text-xs">
							<span className="flex items-center gap-1.5">
								<Kbd aria-hidden="true">↑↓</Kbd> Move
							</span>
							<span className="flex items-center gap-1.5">
								<Kbd aria-hidden="true">↵</Kbd> Run
							</span>
							<span className="flex items-center gap-1.5">
								<Kbd aria-hidden="true">Esc</Kbd> {list === null ? "Close" : "Back"}
							</span>
							<span className="ml-auto flex min-w-0 items-center gap-1.5">
								<ShortcutKeys shortcut={PALETTE_SHORTCUT} />
								<span className="truncate">
									{/* While a text is edited, the key has a second meaning there. */}
									{open &&
									document.querySelector(
										"[data-doc-editor], [data-description-editor], [data-record-editor]",
									) !== null
										? "Toggle, or a link on selected text"
										: "Toggle"}
								</span>
							</span>
						</div>
					</StatesContext.Provider>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

/** One result: its icon, ID or path, title and where it is, the current value's check, and its shortcut. */
function Row({
	id,
	item,
	active,
	onHover,
	onChoose,
}: {
	id: string;
	item: PaletteItem;
	active: boolean;
	onHover: () => void;
	onChoose: () => void;
}): ReactElement {
	return (
		// biome-ignore lint/a11y/useFocusableInteractive: the input keeps focus and names the active option (aria-activedescendant), as a combobox does.
		// biome-ignore lint/a11y/useKeyWithClickEvents: the input's keys choose it (Enter); the click is for the pointer.
		<div
			id={id}
			role="option"
			aria-selected={active}
			data-palette-item={item.key}
			data-active={active ? "" : undefined}
			data-current={item.current ? "" : undefined}
			onPointerMove={active ? undefined : onHover}
			onClick={onChoose}
			className="flex h-9 cursor-default items-center gap-3 rounded-sm px-3 aria-selected:item-highlight"
		>
			<Icon icon={item.icon} />
			{item.hint === null ? null : (
				<span
					className={cn(
						"shrink-0 font-mono text-muted-foreground text-xs tabular-nums",
						item.group === "documents" && "max-w-[45%] truncate",
					)}
				>
					{item.hint}
				</span>
			)}
			<span className="min-w-0 flex-1 truncate">{item.title}</span>
			{item.detail === null ? null : (
				<span className="shrink-0 truncate text-muted-foreground text-xs">{item.detail}</span>
			)}
			{item.current ? (
				<Check className="size-4 shrink-0" strokeWidth={1.5} aria-label="Current" />
			) : null}
			{item.shortcut === null ? null : <ShortcutKeys shortcut={item.shortcut} />}
		</div>
	);
}

function Icon({ icon }: { icon: ItemIcon }): ReactElement {
	if (icon.kind === "status") return <StatusIcon status={icon.status} />;
	if (icon.kind === "priority") {
		return <PriorityIcon priority={icon.priority} className="size-3.5" />;
	}
	const Glyph = SYMBOL[icon.name];
	return (
		<Glyph
			className="size-3.5 shrink-0 text-muted-foreground"
			strokeWidth={1.5}
			aria-hidden="true"
		/>
	);
}

/** A shortcut as Kbd chips, one per step (G then B), with the words for screen readers. */
function ShortcutKeys({ shortcut }: { shortcut: Shortcut }): ReactElement {
	const onMac = mac();
	return (
		<span
			data-shortcut={shortcutWords(shortcut, onMac)}
			className="flex shrink-0 items-center gap-1"
		>
			<span className="sr-only">{shortcutWords(shortcut, onMac)}</span>
			{shortcutSteps(shortcut, onMac).map((step, index) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: a shortcut's steps never move.
				<Kbd key={index} aria-hidden="true">
					{step}
				</Kbd>
			))}
		</span>
	);
}
