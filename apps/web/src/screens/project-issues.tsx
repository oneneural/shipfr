import type { ProjectSummary, WorkflowState } from "@shipfr/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import {
	AlertTriangle,
	CalendarRange,
	CircleDot,
	Flag,
	Layers,
	List,
	type LucideIcon,
	Plus,
	Redo2,
	Rocket,
	SignalHigh,
	SquareKanban,
	Tag,
	Undo2,
	UserRound,
	X,
} from "lucide-react";
import {
	type ReactElement,
	type KeyboardEvent as ReactKeyboardEvent,
	type PointerEvent as ReactPointerEvent,
	Suspense,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { cyclesQuery, epicsQuery, issuesQuery, milestonesQuery, releasesQuery } from "../api.ts";
import {
	boardColumns,
	boardStep,
	type IssuesLayout,
	LAYOUT_COOKIE,
	layoutFromCookie,
	movedToText,
	statusStep,
} from "../board.ts";
import { type BulkRun, dismissBulk, retryFailed, useBulkRun } from "../bulk.ts";
import {
	SELECTION_FIELD_LABEL,
	SELECTION_FIELDS,
	type SelectionField,
	selectionOffers,
	shortcutOf,
	shortcutWords,
} from "../commands.ts";
import { CopyCommand } from "../components/copy-command.tsx";
import { FieldNoticeView } from "../components/edit-fields.tsx";
import { EmptyButtons, EmptyState } from "../components/empty-state.tsx";
import { ImportCommands } from "../components/import-commands.tsx";
import { IssueBoard } from "../components/issue-board.tsx";
import {
	DisplayChoices,
	IssueFilterMenu,
	IssueSortMenu,
	type MilestoneChoice,
} from "../components/issue-filter.tsx";
import { IssueList, IssueListSkeleton } from "../components/issue-list.tsx";
import type { IssueSteps } from "../components/issue-steps.tsx";
import { type HintSpec, KeyHints } from "../components/key-hints.tsx";
import { MoreMenu } from "../components/more-menu.tsx";
import { openInDefault } from "../components/open-in-button.tsx";
import { OrderNotice } from "../components/order-notice.tsx";
import { Problems } from "../components/problems.tsx";
import { UnavailableProject } from "../components/project-notice.tsx";
import { QuickCreate } from "../components/quick-create.tsx";
import { SavedViewActions, SaveViewButton } from "../components/saved-view-controls.tsx";
import { Button } from "../components/ui/button.tsx";
import { Kbd } from "../components/ui/kbd.tsx";
import {
	MenuItem,
	MenuLabel,
	MenuRadioGroup,
	MenuRadioItem,
	MenuSeparator,
} from "../components/ui/menu.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import { cycleChoices } from "../cycles.ts";
import {
	clearFocusedIssue,
	clearPickedIssues,
	setFocusedIssue,
	setPickedIssues,
	takeCreateRequest,
	takeSelectRequest,
	useCreateRequest,
	useSelectRequest,
} from "../issue-focus.ts";
import { type IssueView, isListPath, opensAnIssue, opensFromList } from "../issue-view.ts";
import { keptOrder, type WalkStep, walkSteps } from "../issue-walk.ts";
import {
	CURRENT_CYCLE,
	currentCycle,
	currentCycleProblem,
	filterIssues,
	findIssue,
	groupIssues,
	type IssueFilter,
	isFiltered,
	issueRef,
	MIN_LIST_WIDTH,
	MIN_PANEL_WIDTH,
	moveSelection,
	NEXT_CYCLE,
	NO_FILTER,
	nextCycle,
	panelLayout,
} from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { cookieText, cookieValue, writeCookie } from "../lib/cookies.ts";
import { useDelayed, useNow, useStable, useWidth } from "../lib/hooks.ts";
import { useListKeys } from "../list-keys.ts";
import { inWorkOrder } from "../milestones.ts";
import { useStatusMoves } from "../moving.ts";
import { IssueDetailPanel, IssuePage } from "../open-issue.ts";
import { keyTarget, movedText, placeInGroup } from "../order.ts";
import { rankRef, useRanking } from "../ranking.ts";
import {
	flushRecentViews,
	forgetRecentView,
	type ListRoute,
	projectTag,
	type RecentView,
	readRecentViews,
	recentView,
	recordView,
} from "../recent-views.ts";
import { releaseChoices } from "../releases.ts";
import {
	editedParams,
	filterOfQuery,
	findView,
	isEdited,
	sortOfView,
	viewName,
	viewRef,
	viewsQuery,
} from "../saved-views.ts";
import {
	NO_SELECTION,
	pickedInOrder,
	pruneSelection,
	refusalText,
	reportFailed,
	reportText,
	type Selection,
	selectAll,
	selectRange,
	toggle,
} from "../selection.ts";
import { newIssue, paletteRequest, useShortcuts } from "../shortcuts.ts";
import {
	isArchived,
	isHiddenPath,
	issueCountLabel,
	projectName,
	projectRef,
	STATE_LABEL,
} from "../state.ts";
import { StatesContext, statusLabel, viewStates } from "../statuses.ts";
import { type Direction, movesOnTheirWay, offerUndo, type UndoReport } from "../undo.ts";
import { useUndoing } from "../undoing.ts";
import { useAnyUnsavedHere } from "../unsaved.ts";
import {
	backlogStates,
	type IssueScope,
	type IssueSort,
	issueTarget,
	listKey,
	MANUAL,
	paramsOf,
	reorderOffText,
	SCOPE_LABEL,
	SCOPE_LIST,
	SORT_LABEL,
	scopeFilter,
	scopeIssues,
	sortIssues,
	VIEW_LIST,
	type ViewParams,
	viewFromParams,
	viewParams,
} from "../view.ts";

/** The cookie that keeps a dragged panel width, per browser, across service restarts (lib/cookies.ts). */
const WIDTH_COOKIE = "shipfr_detail_width";
/** The full page puts its properties beside the body from this main-view width (the pane's sheet width too). */
const PAGE_RAIL_BESIDE = MIN_LIST_WIDTH + MIN_PANEL_WIDTH;

/** One value for every render before the list is read. */
const NO_ORDER: readonly string[] = [];

const WALK_END = {
	1: "This is the last issue of the list",
	[-1]: "This is the first issue of the list",
} as const;

/** Whether two refs from URLs name one project or issue: their case may differ. */
const sameRef = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
/** How far ← and → move the panel's edge. */
const KEY_STEP = 16;
/** A layer over the list (the palette, a menu, a dialog), which gives focus back where it came from when it closes. */
const LAYER = '[role="dialog"], [role="menu"], [role="alertdialog"]';

function storedWidth(): number | null {
	const value = Number(cookieValue(document.cookie, WIDTH_COOKIE));
	return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * A project's page, wireframe 01: its issues grouped by status, and the issue the URL names open as a full page over
 * them (`view` "page", wireframe 03) or in a pane beside them ("pane"). ↑ ↓ (or J K) move the selection, Enter opens
 * it, Esc returns to the list. In the pane, the open issue follows the selection. `scope` narrows it to the Backlog or
 * Blocked view (SHIP-289.6), with the filter and sort on top.
 */
export function ProjectIssues({
	project,
	scope,
	openRef,
	view: chosenView,
	savedView,
}: {
	project: ProjectSummary;
	/** Which issues the page holds: all (Issues), the Backlog view's or the Blocked view's. */
	scope: IssueScope;
	/**
	 * The saved view the page shows (ADR 0031), as its URL names it (ID or UID): its query is the filter and its order
	 * the sort until the URL changes them; scope is then all.
	 */
	savedView?: string;
	/** The issue the URL names, if any. */
	openRef: string | undefined;
	/** How an open issue shows (the `shipfr_issue_view` switch, `issue-view.ts`). */
	view: IssueView;
}): ReactElement {
	// Page or pane, as chosen: a change waits while something typed in the open one isn't saved, since it would go with it.
	const typing = useAnyUnsavedHere();
	const heldView = useRef(chosenView);
	if (!typing) heldView.current = chosenView;
	const view = heldView.current;
	const ref = projectRef(project);
	const name = projectName(project);
	const navigate = useNavigate();
	const router = useRouter();
	const historyState = useLocation({ select: (location) => location.state });
	// An unavailable project's issues can't be read: its page says so instead of asking (SHIP-108).
	const unavailable = project.state === "missing";
	const list = useQuery({ ...issuesQuery(project.uid), enabled: !unavailable });
	const issues = list.data?.issues;
	const states = useMemo(() => viewStates(list.data?.states), [list.data?.states]);
	// The filter and the sort are the URL's (SHIP-289.5), so a reload or a shared link shows the same view.
	const search = useSearch({ strict: false });
	const viewKey = JSON.stringify(viewParams(search as Record<string, unknown>));
	// A saved view (ADR 0031): as saved until the URL holds a filter, sort or layout of its own.
	const viewList = useQuery({ ...viewsQuery(project.uid), enabled: savedView !== undefined });
	const saved =
		savedView === undefined ? undefined : findView(viewList.data?.views ?? [], savedView);
	const edited = savedView !== undefined && isEdited(JSON.parse(viewKey) as ViewParams);
	/** A saved view's page runs its query as `issue list --view` does (leniently), changed or not, as a save would. */
	const onSavedView = saved !== undefined;
	/** List or board (SHIP-289.4), kept in its cookie; a saved view's own when it has one. */
	const [cookieLayout, setCookieLayout] = useState<IssuesLayout>(() =>
		layoutFromCookie(document.cookie),
	);
	const { filter, sort, shownAs } = useMemo(() => {
		const params = JSON.parse(viewKey) as ViewParams;
		if (saved !== undefined && !edited) {
			return {
				filter: filterOfQuery(saved.query, states),
				sort: sortOfView(saved),
				shownAs: saved.layout ?? cookieLayout,
			};
		}
		const read = viewFromParams(params);
		const layout: IssuesLayout =
			savedView !== undefined && (params.layout === "board" || params.layout === "list")
				? params.layout
				: cookieLayout;
		// The view's own condition is never a filter on top of it (SHIP-289.6): Blocked has no blocked filter.
		return { filter: scopeFilter(read.filter, scope), sort: read.sort, shownAs: layout };
	}, [viewKey, scope, saved, edited, states, savedView, cookieLayout]);
	const setView = useCallback(
		(next: { filter?: IssueFilter; sort?: IssueSort; layout?: IssuesLayout }): void => {
			const wanted = {
				filter: next.filter ?? filter,
				sort: next.sort ?? sort,
				layout: next.layout ?? shownAs,
			};
			void navigate({
				to: ".",
				search:
					savedView === undefined ? paramsOf(wanted.filter, wanted.sort) : editedParams(wanted),
				replace: true,
				resetScroll: false,
				state: true,
			});
		},
		[navigate, filter, sort, shownAs, savedView],
	);
	const resetView = useCallback((): void => {
		void navigate({ to: ".", search: {}, replace: true, resetScroll: false, state: true });
	}, [navigate]);
	const setFilter = useCallback((next: IssueFilter) => setView({ filter: next }), [setView]);
	const setSort = useCallback((next: IssueSort) => setView({ sort: next }), [setView]);
	/** Only the manual order can be moved in: another sort turns reordering off (SHIP-289.5). */
	const manual = sort.key === "manual";
	const [filterOpen, setFilterOpen] = useState(false);
	const milestoneList = useQuery(milestonesQuery(project.uid));
	const milestones = useMemo<MilestoneChoice[]>(
		() =>
			inWorkOrder(milestoneList.data?.milestones ?? []).flatMap((each) =>
				each.id === null || each.uid === null
					? []
					: [{ id: each.id, uid: each.uid, title: each.title, names: [each.uid] }],
			),
		[milestoneList.data],
	);
	const epicList = useQuery(epicsQuery(project.uid));
	const epics = useMemo<MilestoneChoice[]>(
		() =>
			(epicList.data?.epics ?? []).flatMap((each) =>
				each.id === null || each.uid === null
					? []
					: [{ id: each.id, uid: each.uid, title: each.title, names: [each.uid] }],
			),
		[epicList.data],
	);
	const cycleList = useQuery(cyclesQuery(project.uid));
	// A filter names a record by its ID or UID, and a cycle by `current` or `next` too, as `issue list` does (ADR 0031).
	// Both are read from every cycle the service lists, with the phases it gives for its today, as core resolves them.
	/** What `cycle=current` names: the one cycle holding today, or none (null while the cycles are read). */
	const current = useMemo(
		() =>
			cycleList.data === undefined
				? null
				: currentCycle(
						cycleList.data.cycles.map((each) => ({
							id: each.id ?? "",
							current: each.phase === "current",
						})),
					),
		[cycleList.data],
	);
	const cycles = useMemo<MilestoneChoice[]>(() => {
		const all = cycleList.data?.cycles ?? [];
		const next = nextCycle(
			all.map((each) => ({
				id: each.id ?? "",
				upcoming: each.phase === "upcoming",
				starts: each.starts,
			})),
		);
		return cycleChoices(all).map((each) => ({
			id: each.id,
			uid: each.uid,
			title: each.title,
			// `cycle=current` in the URL keeps the cycle running today, as `issue list --cycle current` does;
			// with none, or two that overlap, it names none and the list keeps nothing, as the CLI fails.
			names: [
				each.uid,
				...(each.id === current?.id ? [CURRENT_CYCLE] : []),
				...(each.id === next ? [NEXT_CYCLE] : []),
			],
		}));
	}, [cycleList.data, current]);
	const releaseList = useQuery(releasesQuery(project.uid));
	const releases = useMemo<MilestoneChoice[]>(
		() =>
			releaseChoices(releaseList.data?.releases ?? []).map((each) => ({
				id: each.id,
				uid: each.uid,
				title: each.version ?? each.title,
				names: [each.uid, each.version],
			})),
		[releaseList.data],
	);
	/** The quick create row's status while it is open (C, New issue, or a group's +); null when closed. */
	const [creating, setCreating] = useState<string | null>(null);
	/** Whether Save view's dialog is open: its button and the "..." menu open the same one. */
	const [savingView, setSavingView] = useState(false);
	// An archived project is read, never written (ADR 0013).
	const writable = project.state === "ok" && !isArchived(project) && list.data !== undefined;
	/** The workflow's backlog states: the Backlog view's groups, and none on a workflow without a backlog. */
	const backlog = useMemo(() => backlogStates(states), [states]);
	/** The view's issues (SHIP-289.6), before the filter: every issue on Issues. */
	const scoped = useMemo(() => scopeIssues(issues ?? [], scope, states), [issues, scope, states]);
	const scopeTotal = scope === "all" ? list.data?.total : scoped.length;
	/** Where C and New issue create: the workflow's first state, the backlog's first in Backlog; nowhere in Blocked. */
	const createIn =
		scope === "blocked" ? null : ((scope === "backlog" ? backlog[0] : states[0])?.slug ?? null);
	const creatable = writable && createIn !== null;
	/** This browser's clock, for the claim badges and the Claimed filter (a lease that runs out leaves it). */
	const now = useNow(30_000);
	/** The issues the filter keeps, in the sort's order: what the list groups and the board puts in columns. */
	const shown = useMemo(
		() =>
			sortIssues(
				filterIssues(scoped, filter, milestones, now, epics, cycles, releases, onSavedView),
				sort,
			),
		[scoped, filter, milestones, now, epics, cycles, releases, sort, onSavedView],
	);
	const groups = useMemo(() => groupIssues(shown, states), [shown, states]);
	const flat = useMemo(() => groups.flatMap((group) => group.issues.map(issueRef)), [groups]);
	// The views are lists: the board stays on Issues (SHIP-289.6), and on a saved view.
	const board = shownAs === "board" && scope === "all";
	const chooseLayout = useCallback(
		(next: IssuesLayout): void => {
			// On a saved view the layout is the view's, so a change is a change to it; elsewhere it is this browser's.
			if (savedView !== undefined) {
				setView({ layout: next });
				return;
			}
			setCookieLayout(next);
			writeCookie(cookieText(LAYOUT_COOKIE, next === "board" ? "board" : null));
		},
		[savedView, setView],
	);
	const columns = useMemo(() => boardColumns(shown, states, filter), [shown, states, filter]);
	const openIssue =
		openRef === undefined || issues === undefined ? undefined : findIssue(issues, openRef);
	const open = openIssue === undefined ? (openRef ?? null) : issueRef(openIssue);
	/** The saved view the URL names isn't one (yet, or any more) (ADR 0031). */
	const viewMissing = savedView !== undefined && viewList.data !== undefined && saved === undefined;
	/** This list's own path after the project's ref: what this browser keeps its place by (SHIP-337.12). */
	const listRoute: ListRoute =
		savedView !== undefined ? `views/${savedView}` : scope === "all" ? "" : scope;
	/**
	 * The place this browser kept for the list, when going to the project or the list recovered it (`recent-views.ts`):
	 * read once, before this list's first record replaces it. An explicit link recovers nothing.
	 */
	const [recovered] = useState<RecentView | null>(() =>
		historyState?.recovered === listKey(ref, scope, savedView)
			? (recentView(readRecentViews(), project.uid, listRoute) ?? null)
			: null,
	);
	const [selected, setSelected] = useState<string | null>(open ?? recovered?.selected ?? null);
	/** Said when J or K is pressed at an end of the list a page walks. */
	const [walkSaid, setWalkSaid] = useState("");
	useEffect(() => {
		if (openRef !== undefined) setWalkSaid("");
	}, [openRef]);
	const pageOpen = view === "page" && openRef !== undefined;
	/**
	 * The issues picked for a bulk edit (ADR 0031, SHIP-337.10): X, Shift-click, Shift and an arrow, Mod+A; Esc clears.
	 * In the order shown: the list's groups, or the board column by column. Issues that leave the view leave it.
	 */
	const [selection, setSelection] = useState<Selection>(NO_SELECTION);
	const order = useMemo(
		() => (board ? columns.flatMap((column) => column.issues.map(issueRef)) : flat),
		[board, columns, flat],
	);
	useEffect(() => {
		setSelection((now) => pruneSelection(now, order));
	}, [order]);
	const picked = useMemo(() => pickedInOrder(selection, order), [selection, order]);
	const pick = useStable((key: string, range: boolean): void =>
		setSelection((now) => (range ? selectRange(now, order, key, selected) : toggle(now, key))),
	);
	// The palette's bulk commands and S, P and A act on the picked issues while the list is in view (not under the page).
	const pickedKey = pageOpen ? "" : picked.join("\n");
	useEffect(() => {
		if (pickedKey === "") clearPickedIssues(project.uid);
		else setPickedIssues({ projectUid: project.uid, refs: pickedKey.split("\n") });
	}, [project.uid, pickedKey]);
	useEffect(() => () => clearPickedIssues(project.uid), [project.uid]);
	const bulk = useBulkRun(project.uid);
	const queryClient = useQueryClient();
	const retryBulk = useCallback(
		() => retryFailed(queryClient, project.uid),
		[queryClient, project.uid],
	);
	const dismissNotice = useCallback(() => dismissBulk(project.uid), [project.uid]);
	/** Which fields the bar offers: Milestone, Epic, Cycle and Release once the project has one or a picked issue names one. */
	const offers = useCallback(
		(field: SelectionField): boolean =>
			selectionOffers(field, {
				rows: picked.flatMap((key) => {
					const row = issues === undefined ? undefined : findIssue(issues, key);
					return row === undefined
						? []
						: [
								{
									status: row.status,
									priority: row.priority,
									assignee: row.assignee,
									labels: row.labels,
									milestoneUid: row.milestone_uid ?? null,
									epicUid: row.epic_uid ?? null,
									cycleUid: row.cycle_uid ?? null,
									releaseUid: row.release_uid ?? null,
								},
							];
				}),
				milestones,
				epics,
				cycles,
				releases,
			}),
		[picked, issues, milestones, epics, cycles, releases],
	);
	const slow = useDelayed(list.isPending, 150);
	const { move: moveIssue, notice: orderNotice, dismiss: dismissOrder } = useRanking(project.uid);
	const {
		move: moveStatus,
		notice: moveNotice,
		dismiss: dismissMove,
	} = useStatusMoves(project.uid);
	const {
		offered: undoShown,
		undo: undoText,
		redo: redoText,
		run: runUndo,
		report: undoReport,
		link: undoLink,
		dismiss: dismissUndo,
	} = useUndoing(project.uid, states, moveStatus, moveIssue);
	/** The last move in words, for screen readers (SHIP-289.3). */
	const [announcement, setAnnouncement] = useState("");
	const orderHintId = useId();
	const boardHintId = useId();

	// A link followed, a reload or Back: the selection goes where the URL is.
	useEffect(() => {
		if (open !== null) setSelected(open);
	}, [open]);

	// The issue the command palette acts on (SHIP-299.1): the open one, by the ref its editors use, else the selection.
	const inFocus = openRef ?? selected;
	useEffect(() => {
		if (inFocus === null) return;
		const mine = { projectUid: project.uid, ref: inFocus };
		setFocusedIssue(mine);
		return () => clearFocusedIssue(mine);
	}, [project.uid, inFocus]);
	// New issue from the palette opens the quick create row here, once the list can take it.
	const createAsked = useCreateRequest();
	useEffect(() => {
		if (createAsked !== project.uid || !creatable || createIn === null) return;
		if (takeCreateRequest(project.uid)) setCreating((now) => now ?? createIn);
	}, [createAsked, project.uid, creatable, createIn]);

	const rows = useRef(new Map<string, HTMLElement>());
	/** A row to focus as soon as it is drawn: a long list's far rows come a moment after its first (`gradual.ts`). */
	const focusDrawn = useRef<string | null>(null);
	const focusRow = useCallback((key: string | null) => {
		if (key === null) return;
		const row = rows.current.get(key);
		focusDrawn.current = row === undefined ? key : null;
		row?.focus({ preventScroll: true });
		row?.scrollIntoView({ block: "nearest" });
	}, []);
	// Every caller selects the row too, and the list draws down to the selected row at once: it is here after that render.
	useLayoutEffect(() => {
		const key = focusDrawn.current;
		if (key === null) return;
		if (rows.current.has(key)) focusRow(key);
		// Not in the list at all: nothing to wait for.
		else if (!order.includes(key)) focusDrawn.current = null;
	});

	// The bar goes with the last picked issue (Clear, or a change that moved them out of the filter): focus it held
	// would fall to the page, so it goes to the list's selected row, or its first.
	const hadPicked = useRef(false);
	useEffect(() => {
		const had = hadPicked.current;
		hadPicked.current = picked.length > 0;
		if (!had || picked.length > 0) return;
		const active = document.activeElement;
		if (active !== null && active !== document.body) return;
		focusRow(selected !== null && order.includes(selected) ? selected : (order[0] ?? null));
	}, [picked.length, selected, order, focusRow]);

	const openIssueAt = useCallback(
		(key: string, replace: boolean) =>
			navigate({
				...issueTarget(ref, scope, key, savedView),
				// The list's filter and sort stay in the URL, as a row's link keeps them.
				search: true,
				replace,
				state: { fromList: listKey(ref, scope, savedView) },
			}),
		[navigate, ref, scope, savedView],
	);
	const searchText = useLocation({ select: (location) => location.searchStr.replace(/^\?/, "") });
	/** The list the page walks (SHIP-433.2): the one its history entry kept, else this one as it was when it opened. */
	const walked = useMemo(() => walkSteps(historyState?.walk), [historyState?.walk]);
	const walkedList = `${listKey(ref, scope, savedView)}?${searchText}`;
	const opened = useRef<{ readonly list: string; readonly order: readonly string[] } | null>(null);
	if (!pageOpen) opened.current = null;
	else if (issues !== undefined) {
		const before = opened.current;
		opened.current =
			before === null || before.list !== walkedList
				? { list: walkedList, order }
				: {
						list: walkedList,
						order: keptOrder(before.order, order, (key) => findIssue(issues, key) !== undefined),
					};
	}
	const walkOrder = pageOpen ? (opened.current?.order ?? NO_ORDER) : order;
	const steps = useMemo((): IssueSteps => {
		const here = (step: WalkStep): boolean =>
			sameRef(step.project, ref) && open !== null && sameRef(step.issue, open);
		const fromEntry = pageOpen && walked.some(here);
		const list: readonly WalkStep[] = fromEntry
			? walked
			: walkOrder.map((issue) => ({ project: ref, issue }));
		const index = list.findIndex(here);
		return {
			place: index === -1 ? null : { index, total: list.length },
			step: (by) => {
				const next = index === -1 ? undefined : list[index + by];
				if (next === undefined) return false;
				if (!pageOpen) {
					setSelected(next.issue);
					void openIssueAt(next.issue, true);
					return true;
				}
				// In place of this one, with what the entry keeps: Back and Esc still go where they did.
				if (sameRef(next.project, ref)) {
					void navigate({
						...issueTarget(ref, scope, next.issue, savedView),
						search: true,
						replace: true,
						state: true,
					});
				} else {
					void navigate({
						to: "/projects/$ref/issues/$issue",
						params: { ref: next.project, issue: next.issue },
						replace: true,
						state: true,
					});
				}
				return true;
			},
		};
	}, [walked, ref, open, pageOpen, walkOrder, navigate, scope, savedView, openIssueAt]);
	const close = useCallback(() => {
		// The full page goes back when this list opened it, so Back and Forward stay as they were.
		if (pageOpen && opensFromList(historyState, listKey(ref, scope, savedView))) {
			router.history.back();
			return;
		}
		// The list comes back with the filter and sort the issue's URL kept, a recovered one's too (SHIP-337.12).
		if (savedView !== undefined) {
			void navigate({ to: VIEW_LIST, params: { ref, view: savedView }, search: true });
			return;
		}
		void navigate({ to: SCOPE_LIST[scope], params: { ref }, search: true });
	}, [navigate, router, historyState, pageOpen, ref, scope, savedView]);

	/**
	 * Moves the row `key` names to index `to` among the other rows of its group (SHIP-289.3), as `issue rank` would:
	 * a drop or Alt and an arrow. The row stays selected and focused, and its new place is announced.
	 */
	const refocus = useRef<string | null>(null);
	/**
	 * The row a move keeps focus on (SHIP-289.3 review): until the person puts focus somewhere else, focus that falls to
	 * the page (the body, or the list itself) while the move's write, its event and the reads after it land goes back to
	 * the row, so the next Alt and arrow still moves it.
	 */
	const keepFocus = useRef<string | null>(null);
	const reorder = useCallback(
		(key: string, to: number): void => {
			if (!manual) return;
			const group = groups.find(
				(each) => each.status !== null && each.issues.some((issue) => issueRef(issue) === key),
			);
			if (group === undefined) return;
			const from = group.issues.findIndex((issue) => issueRef(issue) === key);
			const row = group.issues[from];
			const place = placeInGroup(group.issues.map(rankRef), from, to);
			if (row === undefined || place === null) return;
			moveIssue(row, place);
			setAnnouncement(movedText(row.id ?? key, to + 1, group.issues.length, group.label));
			setSelected(key);
			refocus.current = key;
			keepFocus.current = key;
		},
		[groups, moveIssue, manual],
	);
	/**
	 * Moves the card `key` names to the column of `status` (SHIP-289.4): its status edit, as the status menu makes it. The
	 * card stays selected and focused, and its new column is announced.
	 */
	const moveTo = useCallback(
		(key: string, status: string): void => {
			const row = issues === undefined ? undefined : findIssue(issues, key);
			if (row === undefined || row.status === status) return;
			moveStatus(row, status, row.status);
			setAnnouncement(movedToText(row.id ?? key, statusLabel(status, states)));
			setSelected(key);
			refocus.current = key;
			keepFocus.current = key;
		},
		[issues, moveStatus, states],
	);
	/**
	 * Undoes the last move or redoes the one undone last (`undoing.ts`), selecting its issue. From the keys, focus goes
	 * to the issue too, as after a move; a button or the palette keeps its own.
	 */
	const undoMove = useCallback(
		(direction: Direction, focus: boolean, turn?: number): void =>
			runUndo(
				direction,
				(row) => {
					const key = issueRef(row);
					setSelected(key);
					if (!focus) {
						rows.current.get(key)?.scrollIntoView({ block: "nearest" });
						return;
					}
					focusRow(key);
					refocus.current = key;
					keepFocus.current = key;
				},
				turn,
			),
		[runUndo, focusRow],
	);
	// The report goes to the live region in the words the page shows, and an old move's words never outlive it.
	useEffect(() => {
		if (undoReport !== null) setAnnouncement([undoReport.message, ...undoReport.details].join(" "));
	}, [undoReport]);
	// The palette runs an undo through the list in view, never under an issue's page.
	const undoOffered = writable && !pageOpen;
	useEffect(() => {
		if (!undoOffered) return;
		return offerUndo({
			projectUid: project.uid,
			run: (direction) => undoMove(direction, false),
		});
	}, [undoOffered, project.uid, undoMove]);
	useEffect(() => {
		const key = refocus.current;
		if (key === null || !flat.includes(key)) return;
		refocus.current = null;
		focusRow(key);
	}, [flat, focusRow]);
	/** Puts focus back on the kept row when it has fallen to the page; never takes it from anything the person chose. */
	const restoreFocus = useCallback((): void => {
		const key = keepFocus.current;
		if (key === null) return;
		const row = rows.current.get(key);
		if (row === undefined || !row.isConnected) return;
		const active = document.activeElement;
		const fell =
			active === null ||
			active === document.body ||
			active === document.documentElement ||
			(active instanceof HTMLElement &&
				active.closest("[data-issue]") === null &&
				active.closest("[data-issue-list]") !== null);
		if (fell) row.focus({ preventScroll: true });
	}, []);
	// After every render: a read that lands re-renders the list, and anything that dropped focus is put right before paint.
	useLayoutEffect(() => {
		restoreFocus();
	});
	/**
	 * The row that has focus (SHIP-299.2): an edit from the palette or S, P and A that moves it to another group or column
	 * makes it a new element, and focus that fell with the old one goes to the new one, so it is never lost. A layer
	 * opened from the row (the palette, a menu, a dialog) keeps it: when the row became a new element while the layer
	 * was open, the layer has nowhere to give focus back, so focus falls to the page as the layer goes, and goes to the
	 * new row (SHIP-306.1).
	 */
	const focusedRow = useRef<HTMLElement | null>(null);
	useEffect(() => {
		// Focus the person moves (another row, a button, Tab) or a press anywhere ends the keeping.
		const onFocusIn = (event: FocusEvent): void => {
			const target = event.target instanceof HTMLElement ? event.target : null;
			// Into a layer, the row stays: the layer gives focus back where it came from.
			if (target?.closest(LAYER) === null) {
				focusedRow.current =
					target.dataset.issue !== undefined &&
					target.closest("[data-issue-list], [data-issue-board]") !== null
						? target
						: null;
			}
			const key = keepFocus.current;
			if (key === null || !(event.target instanceof HTMLElement)) return;
			if (
				event.target === document.body ||
				event.target === document.documentElement ||
				event.target.dataset.issue === key
			) {
				return;
			}
			if (
				event.target.closest("[data-issue]") === null &&
				event.target.closest("[data-issue-list]") !== null
			) {
				return;
			}
			keepFocus.current = null;
		};
		const onPointerDown = (): void => {
			keepFocus.current = null;
		};
		// Focus that leaves the row for nowhere, outside a render, is put back once the event is over.
		const onFocusOut = (event: FocusEvent): void => {
			if (keepFocus.current === null || event.relatedTarget !== null) return;
			setTimeout(restoreFocus, 0);
		};
		// A card that changes column is a new element, and Chrome sends no event when the focused one is removed: whichever
		// render removes it, the DOM change itself puts focus back (SHIP-289.4 review).
		const removed = new MutationObserver(() => {
			if (keepFocus.current !== null) restoreFocus();
			const was = focusedRow.current;
			const key = was?.dataset.issue;
			if (was === null || was.isConnected || key === undefined) return;
			const active = document.activeElement;
			if (active !== null && active !== document.body && active !== document.documentElement)
				return;
			const row = rows.current.get(key);
			if (row?.isConnected === true) row.focus({ preventScroll: true });
		});
		removed.observe(document.body, { childList: true, subtree: true });
		window.addEventListener("focusin", onFocusIn);
		window.addEventListener("focusout", onFocusOut);
		window.addEventListener("pointerdown", onPointerDown, true);
		return () => {
			removed.disconnect();
			window.removeEventListener("focusin", onFocusIn);
			window.removeEventListener("focusout", onFocusOut);
			window.removeEventListener("pointerdown", onPointerDown, true);
		};
	}, [restoreFocus]);
	// A failed move's notice speaks for it: the polite region no longer says it moved (SHIP-289.3 review).
	useEffect(() => {
		if (orderNotice !== null || moveNotice !== null) setAnnouncement("");
	}, [orderNotice, moveNotice]);

	// A created issue is selected once the list has it (ADR 0020).
	const [created, setCreated] = useState<string | null>(null);
	useEffect(() => {
		if (created === null || !flat.includes(created)) return;
		setSelected(created);
		focusRow(created);
		setCreated(null);
	}, [created, flat, focusRow]);

	// However the issue closes (Esc, a button, the breadcrumb, the browser's Back), focus goes back to its row, once the
	// row is there (on a page loaded at the issue's URL, the list may still be loading). A full page opened over the list
	// as it was shown leaves the list where it was, even when the row is out of view (opened from the palette or a link,
	// SHIP-310): only a page loaded at its URL, with no place to keep, brings the row into view.
	const wasOpen = useRef(open);
	const focusLater = useRef<string | null>(null);
	const keepPlace = useRef(false);
	useEffect(() => {
		if (open !== null) {
			focusLater.current = null;
			if (wasOpen.current === null) keepPlace.current = view === "page" && flat.length > 0;
		} else if (wasOpen.current !== null) focusLater.current = wasOpen.current;
		wasOpen.current = open;
		const key = focusLater.current;
		if (key !== null && flat.includes(key)) {
			focusLater.current = null;
			if (keepPlace.current) rows.current.get(key)?.focus({ preventScroll: true });
			else focusRow(key);
			keepPlace.current = false;
		}
	}, [open, flat, focusRow, view]);

	// The list's and the board's keys, from the shortcut map (SHIP-299.2). No key fires while typing, in a menu or a
	// dialog (`shortcuts.ts`); a handler that answers false leaves the key to the browser (a link's Enter, the page's
	// scrolling over the full page).
	/** Over the full page the list's keys are off: they scroll the page, and nothing here may change which issue it
	 * shows. Checked against the route as it is at this key, not only this render's props (SHIP-11.8 review). */
	const overPage = (): boolean =>
		view === "page" && (pageOpen || opensAnIssue(router.state.location.pathname));
	/** Alt and ↑ or ↓ move the focused row in its group, with Shift to its top or bottom (SHIP-289.3). */
	const reorderKey = (event: KeyboardEvent): boolean => {
		const row =
			event.target instanceof HTMLElement
				? event.target.closest<HTMLElement>("[data-issue-list] [data-issue]")
				: null;
		const key = row?.dataset.issue;
		if (!writable || key === undefined) return false;
		// Under another sort the rows aren't in the order a move places into (SHIP-289.5): say so instead.
		if (!manual) {
			setAnnouncement(reorderOffText(sort));
			return true;
		}
		const group = groups.find(
			(each) => each.status !== null && each.issues.some((issue) => issueRef(issue) === key),
		);
		if (group === undefined) return true;
		const from = group.issues.findIndex((issue) => issueRef(issue) === key);
		const to = keyTarget(event.key, event.shiftKey, from, group.issues.length);
		if (to !== null) reorder(key, to);
		return true;
	};
	/**
	 * On the board, Alt and ← or → move the focused card, or with focus on the page the selected one, to the nearest
	 * column its workflow allows (SHIP-289.4). The board keeps the keys there, so they never reach the browser's Back.
	 */
	const columnKey = (event: KeyboardEvent): boolean => {
		if (!board || overPage()) return false;
		const target = event.target instanceof HTMLElement ? event.target : null;
		const card = target?.closest<HTMLElement>("[data-issue-board] [data-issue]") ?? null;
		const onPage =
			target === null || target === document.body || target === document.documentElement;
		if (card === null && !onPage) return false;
		const key = card?.dataset.issue ?? selected ?? undefined;
		const row = key === undefined || issues === undefined ? undefined : findIssue(issues, key);
		// A read-only or invalid file can't be moved, as it can't be dragged.
		if (!writable || key === undefined || row === undefined || row.state !== "ok") return true;
		const direction = event.key === "ArrowRight" ? "next" : "previous";
		const to = statusStep(
			states,
			columns.map((column) => column.status),
			row.status,
			direction,
		);
		if (to === null) {
			setAnnouncement(
				`${row.id ?? key} has no column ${direction === "next" ? "to the right" : "to the left"} that its workflow allows.`,
			);
			return true;
		}
		moveTo(key, to);
		return true;
	};
	/** The card a key goes to on the board, from the selected one. */
	const boardKey = (key: string): string | null =>
		boardStep(
			columns.map((column) => column.issues.map(issueRef)),
			selected,
			key,
		);
	/** Over the page J and K go to the next and the previous issue; the arrows scroll. A held key is one step. */
	const pageKey = (event: KeyboardEvent): boolean => {
		const by = /^j$/i.test(event.key) ? 1 : /^k$/i.test(event.key) ? -1 : null;
		if (by === null || !pageOpen) return false;
		if (!event.repeat && !steps.step(by)) setWalkSaid(steps.place === null ? "" : WALK_END[by]);
		return true;
	};
	/** Selects the row a key moved to. Only the pane follows it; the full page never changes issue from the list. */
	const selectRow = (key: string): void => {
		setSelected(key);
		if (view === "pane" && open !== null && key !== open) void openIssueAt(key, true);
	};
	// ↑ ↓ (J K), Home, End and Enter, and on the board ← → (H L): the hook every list has (SHIP-433.3).
	const { rowRef } = useListKeys({
		keys: order,
		arrows: true,
		// A row the filter, the sort or the layout took leaves the selection where it is; one an update took, the next.
		shownBy: `${searchText} ${board ? "board" : "list"}`,
		before: (event) => {
			if (!overPage()) return null;
			return event.key !== "Enter" && pageKey(event);
		},
		open: (key, event) => {
			// A focused row is a link: the browser follows it. Otherwise open the selection.
			const onRow = event.target instanceof HTMLElement && event.target.closest("[data-issue]");
			if (onRow || open !== null) return false;
			void openIssueAt(key, false);
			return true;
		},
		held: {
			selected,
			select: selectRow,
			focus: focusRow,
			rows,
			follows: open === null,
			step: board ? (event) => boardKey(event.key) : undefined,
		},
	});
	const columnStep = (event: KeyboardEvent): boolean => {
		if (!board || overPage()) return false;
		const key = boardKey(event.key);
		if (key === null) return false;
		selectRow(key);
		focusRow(key);
		return true;
	};
	/** The issue S, P and A act on: the open one, else the selection, when ShipFR would write it. */
	const editableInFocus = (): string | null => {
		const key = openRef ?? selected;
		const row = key === null || issues === undefined ? undefined : findIssue(issues, key);
		if (key === null || row === undefined || project.state !== "ok") return null;
		return row.valid && row.revision !== null && (row.id ?? row.uid) !== null ? key : null;
	};
	/**
	 * S, P or A: the palette at that command's choices for the issue in focus, open (page or pane) or selected, whatever
	 * in it has focus (SHIP-299.7). An open issue's key goes before the list is read: the palette waits for the list, and
	 * drops the request if ShipFR wouldn't write the issue.
	 */
	const pickKey = (field: "status" | "priority" | "assignee") => (): boolean => {
		// With issues picked in the list, S, P and A change them all (ADR 0031's bulk edit).
		if (picked.length > 0 && !overPage()) {
			// While the last change is on its way, the notice says it is saving: another waits for it to land.
			if (bulk?.pending !== true) {
				paletteRequest.set({ command: `selection.${field}`, from: document.activeElement });
			}
			return true;
		}
		const waiting = issues === undefined && openRef !== undefined && project.state === "ok";
		if (!waiting && editableInFocus() === null) return false;
		paletteRequest.set({ command: `issue.${field}`, from: document.activeElement });
		return true;
	};
	/** O: the issue in focus in the person's default tool, or the Open in menu (SHIP-420). It is one issue's, so not of picked ones. */
	const openInKey = (): boolean => {
		const key = openRef ?? selected;
		if (key === null || (picked.length > 0 && !overPage())) return false;
		return openInDefault(projectRef(project), key);
	};
	/** X: picks the focused row, or with focus on the page the selected one, or unpicks it. */
	const toggleKey = (event: KeyboardEvent): boolean => {
		if (overPage() || !writable) return false;
		const target = event.target instanceof HTMLElement ? event.target : null;
		const row = target?.closest<HTMLElement>("[data-issue-list] [data-issue]") ?? null;
		const key = row?.dataset.issue ?? selected;
		if (key === null || key === undefined || !order.includes(key)) return false;
		pick(key, false);
		return true;
	};
	/** Shift and ↑ ↓ (J K): the selection moves and the picked range from the anchor follows it. */
	const extendKey = (event: KeyboardEvent): boolean => {
		if (overPage() || !writable) return false;
		const step =
			event.key === "ArrowDown" || event.key.toLowerCase() === "j" ? "ArrowDown" : "ArrowUp";
		const key = board
			? (boardKey(step) ?? undefined)
			: flat[
					moveSelection(step, selected === null ? -1 : flat.indexOf(selected), flat.length) ?? -1
				];
		if (key === undefined) return false;
		const from = selected;
		setSelection((now) => selectRange(now, order, key, from ?? key));
		setSelected(key);
		focusRow(key);
		return true;
	};
	/** ⌘Z and ⌘⇧Z: with nothing to undo or redo they say so, once this page has shown the list. */
	const undoKey = (direction: Direction) => (): boolean => {
		if (overPage() || !writable) return false;
		if ((direction === "undo" ? undoText : redoText) === null && !movesOnTheirWay()) {
			setAnnouncement(`Nothing to ${direction}.`);
		} else undoMove(direction, true);
		return true;
	};
	useShortcuts({
		"move.undo": undoKey("undo"),
		"move.redo": undoKey("redo"),
		"select.toggle": toggleKey,
		"select.down": extendKey,
		"select.up": extendKey,
		"select.all": () => {
			if (overPage() || !writable || order.length === 0) return false;
			setSelection(selectAll(order));
			return true;
		},
		"order.up": reorderKey,
		"order.down": reorderKey,
		"order.top": reorderKey,
		"order.bottom": reorderKey,
		"board.move-left": columnKey,
		"board.move-right": columnKey,
		// Esc closes the open issue first, then clears the selection.
		"list.close": () => {
			if (open !== null) {
				close();
				return true;
			}
			if (overPage() || selection.picked.size === 0) return false;
			setSelection(NO_SELECTION);
			return true;
		},
		"list.filter": () => {
			if (overPage()) return false;
			setFilterOpen(true);
			return true;
		},
		"create.issue": () => {
			if (overPage() || !creatable) return false;
			setCreating((now) => now ?? createIn);
			return true;
		},
		"create.issue-full": () => {
			if (overPage() || !creatable) return false;
			newIssue.set({
				project,
				title: "",
				status: createIn,
				creation: null,
				from: document.activeElement,
				onCreated: setCreated,
			});
			return true;
		},
		"board.left": columnStep,
		"board.right": columnStep,
		"issue.status": pickKey("status"),
		"issue.priority": pickKey("priority"),
		"issue.assignee": pickKey("assignee"),
		"issue.open-default": openInKey,
	});

	// B came back to an issue of this list (SHIP-299.2): it is selected and focused again once the list has it. With
	// an issue open, the URL says which is selected.
	const selectAsked = useSelectRequest();
	useEffect(() => {
		if (selectAsked?.projectUid !== project.uid || issues === undefined) return;
		const asked = takeSelectRequest(project.uid);
		if (asked === null || open !== null) return;
		const row = findIssue(issues, asked.ref);
		const key = row === undefined ? null : issueRef(row);
		if (key === null || !flat.includes(key)) return;
		setSelected(key);
		focusRow(key);
	}, [selectAsked, project.uid, issues, open, flat, focusRow]);

	// The panel: beside the list, resizable, or over the whole list when both don't fit (SHIP-299.6).
	const area = useRef<HTMLDivElement>(null);
	const areaWidth = useWidth(area);

	// Where you were (SHIP-337.12): the list's URL, selected row and scroll are kept in this browser as they change, so
	// going back to the project or the list puts them back. Clear filters and Esc are kept the same way.
	// The router moves its location before the page's routes: a list on its way out sees the next page's search for a
	// moment, which is never its own.
	const onThisList = useLocation({
		select: (location) => isListPath(location.pathname, listKey(ref, scope, savedView)),
	});
	const scrolled = useRef(recovered?.scroll ?? 0);
	const kept = useRef<RecentView | null>(null);
	/** The open issue the URL names isn't in the project's list (removed, or never one): no place keeps it open. */
	const openMissing = openRef !== undefined && issues !== undefined && openIssue === undefined;
	useEffect(() => {
		if (!onThisList) return;
		// A saved view that is gone is never where you were: its place is forgotten, so the project's plain address
		// shows a list again rather than this page.
		if (viewMissing) {
			kept.current = null;
			forgetRecentView(project.uid, listRoute);
			return;
		}
		const place: RecentView = {
			project: projectTag(project.uid),
			list: listRoute,
			search: searchText,
			open: openMissing ? null : (openRef ?? null),
			selected: openMissing && selected === openRef ? null : selected,
			scroll: scrolled.current,
		};
		kept.current = place;
		recordView(place);
	}, [project.uid, listRoute, searchText, openRef, openMissing, selected, onThisList, viewMissing]);
	useEffect(() => {
		const element = area.current;
		if (element === null) return;
		const onScroll = (event: Event): void => {
			if (!(event.target instanceof HTMLElement) || !event.target.matches("[data-issue-list]"))
				return;
			scrolled.current = event.target.scrollTop;
			if (kept.current === null) return;
			kept.current = { ...kept.current, scroll: scrolled.current };
			recordView(kept.current, true);
		};
		element.addEventListener("scroll", onScroll, { capture: true, passive: true });
		return () => {
			element.removeEventListener("scroll", onScroll, { capture: true });
			flushRecentViews();
		};
	}, []);
	// A recovered place goes back once the list has its rows: the scroll, and the selected row while it is still in
	// the list (an issue that left it selects nothing, so the first row takes Tab again).
	const restoring = useRef(recovered !== null);
	useEffect(() => {
		if (!restoring.current || issues === undefined) return;
		if (savedView !== undefined && saved === undefined) return;
		const element = area.current?.querySelector<HTMLElement>("[data-issue-list]") ?? null;
		if (element === null && !board && flat.length > 0) return;
		restoring.current = false;
		const at = recovered?.scroll ?? 0;
		if (element !== null && at > 0) element.scrollTop = at;
		if (open === null) setSelected((now) => (now === null || order.includes(now) ? now : null));
	});
	const [wanted, setWanted] = useState<number | null>(storedWidth);
	const layout = panelLayout(areaWidth, wanted);
	useEffect(() => {
		if (wanted !== null) writeCookie(cookieText(WIDTH_COOKIE, String(Math.round(wanted))));
	}, [wanted]);
	// From the width as it stands, so keys repeated faster than a render each count.
	const resize = (to: (current: number) => number): void =>
		setWanted((prev) => panelLayout(areaWidth, to(panelLayout(areaWidth, prev).width)).width);
	const onDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
		const right = area.current?.getBoundingClientRect().right ?? 0;
		event.currentTarget.setPointerCapture(event.pointerId);
		const move = (e: PointerEvent): void => resize(() => right - e.clientX);
		const up = (): void => {
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
		};
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
	};
	const onSeparatorKey = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
		if (event.key === "ArrowLeft") resize((width) => width + KEY_STEP);
		else if (event.key === "ArrowRight") resize((width) => width - KEY_STEP);
		else return;
		event.preventDefault();
	};

	const shownCount = groups.reduce((sum, group) => sum + group.issues.length, 0);
	const state = STATE_LABEL[project.state];
	const label =
		savedView === undefined
			? SCOPE_LABEL[scope]
			: saved === undefined
				? savedView
				: viewName(saved);
	/** The saved view the URL names breaks a rule, so it never runs (ADR 0031, call 3). */
	const viewBroken = saved !== undefined && !saved.valid;
	/** What the page saves as a view: its filter, sort and layout. */
	const viewState = { filter, sort, layout: shownAs };
	/** The workflow has no backlog state: the Backlog view says so instead of showing an empty list (SHIP-289.6). */
	const noBacklog = scope === "backlog" && list.data !== undefined && backlog.length === 0;
	const hasIssues = scopeTotal !== undefined && scopeTotal > 0 && !noBacklog;
	/** Save view shows on Issues only: Backlog, Blocked and a saved view are views already. */
	const saveable = writable && savedView === undefined && scope === "all" && hasIssues;
	/** Whether the page holds a saved view's own controls, whose "..." menu then holds the rest too. */
	const managesView =
		saved !== undefined && writable && viewRef(saved) !== null && saved.revision !== null;
	/** What the "..." menu of a narrow header holds in place of the switch, Undo, Redo and Display. */
	const moreItems = (
		<>
			{!writable || !undoShown ? null : (
				<UndoItems
					undo={undoText}
					redo={redoText}
					onRun={(direction) => undoMove(direction, false)}
				/>
			)}
			{!hasIssues || scope !== "all" ? null : (
				<LayoutChoices layout={shownAs} onChange={chooseLayout} />
			)}
			{!hasIssues ? null : <DisplayChoices sort={sort} onChange={setSort} writable={writable} />}
		</>
	);

	return (
		<StatesContext.Provider value={states}>
			<div className="relative flex min-h-0 flex-1 flex-col">
				{/* Under the full page the list stays mounted, hidden and inert, so its scroll, selection and data are kept. */}
				<div
					data-issue-list-layer=""
					inert={pageOpen}
					className={cn("flex min-h-0 flex-1 flex-col", pageOpen && "invisible")}
				>
					<ViewHeader
						folds
						trail={savedView === undefined ? [name] : [name, "Views"]}
						title={
							<span
								className="flex min-w-0 items-baseline gap-2"
								title={isHiddenPath(project.path) ? undefined : project.path}
								data-view-title={savedView === undefined ? scope : "saved"}
								{...(saved === undefined ? {} : { "data-saved-view": viewRef(saved) ?? "" })}
							>
								<span className="truncate">{label}</span>
								{scopeTotal === undefined || noBacklog ? null : (
									<span className="min-w-0 shrink-[10000] truncate font-normal text-muted-foreground text-sm tabular-nums">
										{isFiltered(filter)
											? `${shownCount} of ${issueCountLabel(scopeTotal)}`
											: issueCountLabel(scopeTotal)}
									</span>
								)}
							</span>
						}
						action={
							creatable ? (
								<Button
									size="sm"
									variant="outline"
									data-new-issue=""
									onClick={() => setCreating((now) => now ?? createIn)}
								>
									<Plus aria-hidden="true" strokeWidth={1.5} />
									<span className="@max-[440px]/header:sr-only">New issue</span>
									<Kbd className="@max-[640px]/header:hidden">C</Kbd>
								</Button>
							) : null
						}
					>
						{!hasIssues || scope !== "all" ? null : (
							<LayoutSwitch layout={shownAs} onChange={chooseLayout} />
						)}
						{!hasIssues ? null : (
							<IssueFilterMenu
								states={scope === "backlog" ? backlog : states}
								issues={scoped}
								milestones={milestones}
								epics={epics}
								cycles={cycles}
								releases={releases}
								current={current}
								filter={filter}
								onChange={setFilter}
								open={filterOpen}
								onOpenChange={setFilterOpen}
								blockedField={scope !== "blocked"}
							/>
						)}
						{!hasIssues ? null : (
							<IssueSortMenu sort={sort} onChange={setSort} writable={writable} />
						)}
						{!saveable ? null : (
							<SaveViewButton
								projectUid={project.uid}
								project={ref}
								state={viewState}
								open={savingView}
								onOpenChange={setSavingView}
							/>
						)}
						{!writable || !undoShown ? null : (
							<UndoButtons
								undo={undoText}
								redo={redoText}
								onRun={(direction) => undoMove(direction, false)}
							/>
						)}
						{saved === undefined || !writable ? null : (
							<SavedViewActions
								// Another view starts from its own revision.
								key={saved.uid ?? saved.file}
								projectUid={project.uid}
								project={ref}
								view={saved}
								state={viewState}
								edited={edited}
								onReset={resetView}
								more={moreItems}
							/>
						)}
						{managesView || (!hasIssues && !undoShown) ? null : (
							<MoreMenu>
								{saveable ? (
									<>
										<MenuItem data-more="save-view" onClick={() => setSavingView(true)}>
											Save view
										</MenuItem>
										<MenuSeparator />
									</>
								) : null}
								{moreItems}
							</MoreMenu>
						)}
					</ViewHeader>
					{saved === undefined || saved.diagnostics.length === 0 ? null : (
						<Problems
							diagnostics={saved.diagnostics}
							title={
								viewBroken
									? `${viewName(saved)} has problems, so it doesn't run`
									: `${viewName(saved)} has warnings`
							}
							className="mx-6 mt-3"
						/>
					)}
					{unavailable || (state === null && project.diagnostics.length === 0) ? null : (
						<Problems
							diagnostics={project.diagnostics}
							title={state === null ? `${name} has problems` : `${name} is ${state.toLowerCase()}`}
							className="mx-6 mt-3"
						/>
					)}
					{/* Clipped, so the pane sliding in never scrolls the page sideways (SHIP-299.6). */}
					<div ref={area} className="relative flex min-h-0 flex-1 overflow-hidden">
						<section
							aria-label={`${name} issues`}
							className="@container relative flex min-w-0 flex-1 flex-col"
						>
							{creating === null ? null : (
								<QuickCreate
									projectUid={project.uid}
									states={states}
									status={creating}
									onStatus={setCreating}
									onCreated={(key) => {
										setCreating(null);
										setCreated(key);
									}}
									onClose={() => setCreating(null)}
									onAllFields={(row) => {
										setCreating(null);
										newIssue.set({ project, ...row, onCreated: setCreated });
									}}
									project={ref}
								/>
							)}
							<p aria-live="polite" className="sr-only" data-order-announce="">
								{announcement}
							</p>
							{orderNotice === null ? null : (
								<OrderNotice message={orderNotice} onDismiss={dismissOrder} />
							)}
							{bulk === null ? null : (
								<BulkNotice run={bulk} onRetry={retryBulk} onDismiss={dismissNotice} />
							)}
							{undoReport === null ? null : (
								<UndoNotice
									report={undoReport}
									link={undoLink}
									onRun={(direction, turn) => undoMove(direction, false, turn)}
									onDismiss={dismissUndo}
								/>
							)}
							{/* The board shows it under its card; a list undoes status changes too. */}
							{board || moveNotice === null ? null : (
								<div data-move-notice={moveNotice.ref} className="mx-4 my-1">
									<FieldNoticeView
										notice={{ ...moveNotice, field: "status" }}
										onDismiss={dismissMove}
									/>
								</div>
							)}
							{manual || !writable || !hasIssues ? null : (
								<SortedNote sort={sort} onManual={() => setSort(MANUAL)} />
							)}
							{unavailable ? (
								<UnavailableProject project={project} />
							) : viewMissing ? (
								<NoSuchView project={ref} view={savedView ?? ""} />
							) : viewBroken ? (
								<BrokenView file={saved?.file ?? ""} />
							) : list.isError ? (
								<div role="alert" className="px-6 py-6">
									<p className="font-medium">ShipFR couldn't read {name}'s issues.</p>
									<p className="text-muted-foreground">{list.error.message}</p>
								</div>
							) : list.data === undefined || (savedView !== undefined && saved === undefined) ? (
								slow ? (
									<IssueListSkeleton />
								) : null
							) : noBacklog ? (
								<NoBacklog states={states} />
							) : scopeTotal === 0 ? (
								scope === "all" ? (
									<NoIssues
										projectRef={ref}
										onCreate={creatable ? () => setCreating((now) => now ?? createIn) : null}
									/>
								) : (
									<EmptyView
										scope={scope}
										backlog={backlog}
										onCreate={
											creatable && scope === "backlog"
												? () => setCreating((now) => now ?? createIn)
												: null
										}
									/>
								)
							) : groups.length === 0 && isFiltered(filter) && !board ? (
								<NoMatch
									why={
										current !== null &&
										filter.cycles.some((value) => value?.toLowerCase() === CURRENT_CYCLE)
											? currentCycleProblem(current)
											: null
									}
									onClear={() => setFilter(NO_FILTER)}
								/>
							) : board ? (
								<>
									<IssueBoard
										columns={columns}
										states={states}
										project={ref}
										{...(savedView === undefined ? {} : { savedView })}
										selected={selected}
										open={open}
										now={now}
										rowRef={rowRef}
										onFocusRow={setSelected}
										{...(writable ? { picked: selection.picked, onPick: pick } : {})}
										notice={moveNotice}
										onDismissNotice={dismissMove}
										{...(writable
											? {
													onCreateIn: setCreating,
													onMove: moveTo,
													hintId: boardHintId,
													...(manual ? { onReorder: reorder } : {}),
												}
											: {})}
									/>
									<p id={boardHintId} className="sr-only">
										{manual
											? "Alt with the left or right arrow moves the issue to the nearest status its workflow allows; Alt with the up or down arrow moves it in its column, with Shift to its top or bottom. Or drag it."
											: "Alt with the left or right arrow moves the issue to the nearest status its workflow allows, or drag it to another column."}
									</p>
									<ListHints
										pane={view === "pane"}
										reorder={writable && manual}
										move={writable}
										board
										create={creatable}
										select={writable}
									/>
								</>
							) : (
								<>
									<IssueList
										groups={groups}
										project={ref}
										scope={scope}
										{...(savedView === undefined ? {} : { savedView })}
										selected={selected}
										open={open}
										now={now}
										rowRef={rowRef}
										onFocusRow={setSelected}
										{...(writable ? { picked: selection.picked, onPick: pick } : {})}
										{...(creatable ? { onCreateIn: setCreating } : {})}
										{...(writable ? { orderHintId } : {})}
										{...(writable && manual ? { onReorder: reorder } : {})}
										startAt={recovered?.scroll ?? 0}
									/>
									<p id={orderHintId} className="sr-only" data-order-hint="">
										{manual
											? "Alt with the up or down arrow moves the issue in its group, with Shift to its top or bottom. Or drag it."
											: `Sorted by ${SORT_LABEL[sort.key]}, so reordering is off. Choose Manual order in Display to reorder.`}
									</p>
									<ListHints
										pane={view === "pane"}
										reorder={writable && manual}
										move={false}
										board={false}
										create={creatable}
										select={writable}
									/>
								</>
							)}
							{picked.length === 0 || !writable ? null : (
								<SelectionBar
									count={picked.length}
									offers={offers}
									pending={bulk?.pending === true}
									onClear={() => setSelection(NO_SELECTION)}
								/>
							)}
						</section>
						{view !== "pane" || openRef === undefined || areaWidth === 0 ? null : (
							<>
								{layout.mode === "beside" ? (
									// biome-ignore lint/a11y/useSemanticElements: an <hr> can't be focused and dragged; a focusable separator is the ARIA pattern for a splitter.
									<div
										role="separator"
										aria-orientation="vertical"
										aria-label="Resize the issue panel"
										aria-valuenow={layout.width}
										aria-valuemin={MIN_PANEL_WIDTH}
										aria-valuemax={Math.max(MIN_PANEL_WIDTH, areaWidth - MIN_LIST_WIDTH)}
										tabIndex={0}
										onPointerDown={onDrag}
										onKeyDown={onSeparatorKey}
										className="group relative z-10 -mx-1 w-2 shrink-0 cursor-col-resize outline-none"
									>
										<span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border transition-colors duration-100 group-hover:bg-ring group-focus-visible:w-0.5 group-focus-visible:bg-ring" />
									</div>
								) : null}
								<aside
									aria-label="Issue"
									style={{ width: layout.width }}
									className={cn(
										"min-h-0 shrink-0 bg-background animate-in fade-in slide-in-from-right-2 duration-200 ease-out-expo",
										layout.mode === "sheet" && "absolute inset-y-0 right-0 z-20",
									)}
								>
									<Suspense fallback={null}>
										<IssueDetailPanel
											key={openRef}
											projectUid={project.uid}
											project={ref}
											projectName={name}
											issueRef={openRef}
											row={openIssue}
											listLoaded={issues !== undefined}
											steps={steps}
											onClose={close}
										/>
									</Suspense>
								</aside>
							</>
						)}
					</div>
				</div>
				<p role="status" data-walk-said="" className="sr-only">
					{walkSaid}
				</p>
				{pageOpen ? (
					<Suspense fallback={null}>
						<IssuePage
							key={openRef}
							projectUid={project.uid}
							project={ref}
							projectName={name}
							scope={scope}
							{...(savedView === undefined ? {} : { savedView: { ref: savedView, name: label } })}
							issueRef={openRef}
							row={openIssue}
							listLoaded={issues !== undefined}
							wide={areaWidth >= PAGE_RAIL_BESIDE}
							steps={steps}
							onBack={close}
						/>
					</Suspense>
				) : null}
			</div>
		</StatesContext.Provider>
	);
}

/**
 * Wireframe 01's footer hints, for the keys that work here, by how much each is worth keeping when the bar is short of
 * room (SHIP-299.6): Open issue, Close and Shortcuts stay; Esc closes only the pane, as the list itself has no Esc.
 */
function ListHints({
	pane,
	reorder,
	move,
	board,
	create,
	select,
}: {
	pane: boolean;
	/** Alt with ↑ ↓: only under the manual order. */
	reorder: boolean;
	/** Alt with ← →: the board's status moves. */
	move: boolean;
	/** The board's keys: ← → between columns, and Alt with them to change the status (SHIP-289.4). */
	board: boolean;
	/** C: not in the Blocked view, where a new issue wouldn't show. */
	create: boolean;
	/** X picks the row for a bulk edit (SHIP-337.10): wherever the project can be written. Worth least when short of room. */
	select: boolean;
}): ReactElement {
	const hints: HintSpec[] = [
		{
			id: "move",
			ids: board ? ["list.up", "list.down", "board.left", "board.right"] : ["list.up", "list.down"],
			which: 1,
			label: "Move",
			rank: 5,
		},
		{ id: "open", ids: ["list.open"], label: "Open issue", rank: 6, keep: true },
	];
	if (select) hints.push({ id: "select", ids: ["select.toggle"], label: "Select", rank: 0 });
	if (move && board)
		hints.push({
			id: "status",
			ids: ["board.move-left", "board.move-right"],
			label: "Change status",
			rank: 2,
		});
	if (reorder)
		hints.push({ id: "reorder", ids: ["order.up", "order.down"], label: "Reorder", rank: 1 });
	hints.push({ id: "filter", ids: ["list.filter"], label: "Filter", rank: 4 });
	if (create) hints.push({ id: "create", ids: ["create.issue"], label: "New issue", rank: 3 });
	if (pane) hints.push({ id: "close", ids: ["list.close"], label: "Close", rank: 7, keep: true });
	hints.push({ id: "reference", ids: ["reference"], label: "Shortcuts", rank: 8, keep: true });
	return <KeyHints hints={hints} />;
}

const LAYOUTS = [
	{ value: "list", label: "List", Icon: List },
	{ value: "board", label: "Board", Icon: SquareKanban },
] as const;

/** Wireframe 02's List and Board switch (SHIP-289.4): two toggle buttons, the current one pressed. */
function LayoutSwitch({
	layout,
	onChange,
}: {
	layout: IssuesLayout;
	onChange: (layout: IssuesLayout) => void;
}): ReactElement {
	return (
		<fieldset
			aria-label="Show issues as"
			data-layout-switch=""
			className="flex items-center rounded-sm border p-0.5 @max-[560px]/header:hidden"
		>
			{LAYOUTS.map(({ value, label, Icon }) => (
				<button
					key={value}
					type="button"
					aria-pressed={layout === value}
					data-layout={value}
					onClick={() => onChange(value)}
					className={cn(
						"flex h-6 items-center gap-1.5 rounded-xs px-2 font-medium text-xs outline-none transition-colors duration-100 ease-out",
						"focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
						layout === value
							? "bg-muted text-foreground"
							: "text-muted-foreground hover:text-foreground",
					)}
				>
					<Icon className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
					{label}
				</button>
			))}
		</fieldset>
	);
}

/** The same choice in the "..." menu: a radio each, so a screen reader says which one is on. */
function LayoutChoices({
	layout,
	onChange,
}: {
	layout: IssuesLayout;
	onChange: (layout: IssuesLayout) => void;
}): ReactElement {
	return (
		<>
			<MenuRadioGroup
				aria-label="Show issues as"
				value={layout}
				onValueChange={(value: IssuesLayout) => onChange(value)}
			>
				<MenuLabel>Show issues as</MenuLabel>
				{LAYOUTS.map(({ value, label, Icon }) => (
					<MenuRadioItem key={value} value={value} data-more-layout={value}>
						<Icon className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
						{label}
					</MenuRadioItem>
				))}
			</MenuRadioGroup>
			<MenuSeparator />
		</>
	);
}

/** Undo and Redo in the "..." menu, each with the move it takes. */
function UndoItems({
	undo,
	redo,
	onRun,
}: {
	undo: string | null;
	redo: string | null;
	onRun: (direction: Direction) => void;
}): ReactElement {
	return (
		<>
			<MenuItem data-more="undo" disabled={undo === null} onClick={() => onRun("undo")}>
				{undo === null ? "Nothing to undo" : `Undo ${undo}`}
			</MenuItem>
			<MenuItem data-more="redo" disabled={redo === null} onClick={() => onRun("redo")}>
				{redo === null ? "Nothing to redo" : `Redo ${redo}`}
			</MenuItem>
			<MenuSeparator />
		</>
	);
}

const UNDO_ICON: Readonly<Record<Direction, LucideIcon>> = { undo: Undo2, redo: Redo2 };

/**
 * Undo and Redo of this page's moves (SHIP-240), in the header once there is one, so a move never shifts the list or
 * board. A button with nothing left to do stays, dimmed, so focus on it isn't lost.
 */
function UndoButtons({
	undo,
	redo,
	onRun,
}: {
	/** The move each takes, in words (`moving ATL-44 to Review`); null when there is none. */
	undo: string | null;
	redo: string | null;
	onRun: (direction: Direction) => void;
}): ReactElement {
	const mac = /Mac|iPhone|iPad/.test(navigator.platform);
	const buttons = [
		{ direction: "undo", name: "Undo", what: undo },
		{ direction: "redo", name: "Redo", what: redo },
	] as const;
	return (
		<fieldset
			aria-label="Undo and redo"
			data-undo-buttons=""
			className="flex items-center @max-[560px]/header:hidden"
		>
			{buttons.map(({ direction, name, what }) => {
				const Icon = UNDO_ICON[direction];
				const label = what === null ? `Nothing to ${direction}` : `${name} ${what}`;
				const keys = shortcutOf(`move.${direction}`);
				return (
					<Button
						key={direction}
						size="icon"
						variant="ghost"
						data-undo={direction}
						aria-label={label}
						aria-disabled={what === null}
						title={keys === null ? label : `${label} (${shortcutWords(keys, mac)})`}
						onClick={() => {
							if (what !== null) onRun(direction);
						}}
						className={cn(what === null && "cursor-default opacity-50 hover:bg-transparent")}
					>
						<Icon aria-hidden="true" strokeWidth={1.5} />
					</Button>
				);
			})}
		</fieldset>
	);
}

/**
 * What an undo or redo did (SHIP-240), where a bulk edit says what it did: the live region says the same words, so
 * this has no role of its own. It goes by itself, unless it has more to read or holds focus. Its link takes the moves it
 * is about the other way, and shows only while it can; focus the link held then goes to Dismiss.
 */
function UndoNotice({
	report,
	link,
	onRun,
	onDismiss,
}: {
	report: UndoReport;
	link: Direction | null;
	onRun: (direction: Direction, turn: number) => void;
	onDismiss: () => void;
}): ReactElement {
	const box = useRef<HTMLDivElement>(null);
	const stays = report.details.length > 0;
	useEffect(() => {
		if (stays) return;
		const timer = setInterval(() => {
			if (box.current?.contains(document.activeElement) !== true) onDismiss();
		}, BULK_DONE_MS);
		return () => clearInterval(timer);
	}, [stays, onDismiss]);
	const { turn } = report;
	const dismiss = useRef<HTMLButtonElement>(null);
	const linkFocused = useRef(false);
	useEffect(() => {
		// A focused link that goes sends no blur.
		if (link !== null || !linkFocused.current) return;
		linkFocused.current = false;
		dismiss.current?.focus();
	}, [link]);
	const Icon = report.failed ? AlertTriangle : UNDO_ICON[report.direction];
	return (
		<div
			ref={box}
			data-undo-notice={report.failed ? "failed" : report.direction}
			className="mx-4 mt-2 flex items-start gap-2 rounded-sm border px-2.5 py-2 text-[13px] animate-in fade-in [animation-duration:150ms]"
		>
			<Icon
				className={cn(
					"mt-0.5 size-3.5 shrink-0",
					report.failed ? "text-destructive" : "text-muted-foreground",
				)}
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<div className="flex min-w-0 flex-1 flex-col gap-1">
				<p className="wrap-anywhere">{report.message}</p>
				{report.details.length === 0 ? null : (
					<ul className="flex max-h-40 list-disc flex-col gap-1 overflow-y-auto pl-4 text-muted-foreground">
						{report.details.map((detail) => (
							<li key={detail}>{detail}</li>
						))}
					</ul>
				)}
			</div>
			{link === null || turn === null ? null : (
				<button
					type="button"
					data-undo-notice-run={link}
					onClick={() => onRun(link, turn)}
					onFocus={() => {
						linkFocused.current = true;
					}}
					onBlur={() => {
						linkFocused.current = false;
					}}
					className="rounded-sm underline underline-offset-4 outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
				>
					{link === "redo" ? "Redo" : "Undo"}
				</button>
			)}
			<button
				ref={dismiss}
				type="button"
				onClick={onDismiss}
				aria-label="Dismiss"
				className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid"
			>
				<X className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
			</button>
		</div>
	);
}

/** Under a sort other than the manual order (SHIP-289.5): what it is, that reordering is off, and the way back. */
function SortedNote({ sort, onManual }: { sort: IssueSort; onManual: () => void }): ReactElement {
	return (
		<p
			data-reorder-off=""
			className="mx-4 mt-2 flex items-center gap-2 text-muted-foreground text-xs"
		>
			<span>Sorted by {SORT_LABEL[sort.key]}, so reordering is off.</span>
			<button
				type="button"
				onClick={onManual}
				className="rounded-sm underline underline-offset-4 outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
			>
				Use manual order
			</button>
		</p>
	);
}

const FIELD_ICON: Readonly<Record<SelectionField, LucideIcon>> = {
	status: CircleDot,
	priority: SignalHigh,
	assignee: UserRound,
	labels: Tag,
	milestone: Flag,
	epic: Layers,
	cycle: CalendarRange,
	release: Rocket,
};

/**
 * The selection's bar (ADR 0031, SHIP-337.10), over the bottom of the list or board while anything is picked: how many,
 * a button per field the palette changes them by (Milestone, Epic, Cycle and Release once the project has one), and
 * Clear. Each field opens the palette at its choices for the picked issues; the change applies at once.
 */
function SelectionBar({
	count,
	offers,
	pending,
	onClear,
}: {
	count: number;
	offers: (field: SelectionField) => boolean;
	/** A bulk edit is on its way: the fields wait for it. */
	pending: boolean;
	onClear: () => void;
}): ReactElement {
	return (
		<div
			data-selection-bar=""
			className="pointer-events-none absolute inset-x-0 bottom-12 z-20 flex justify-center px-4 animate-in fade-in slide-in-from-bottom-1 [animation-duration:150ms]"
		>
			<div
				role="toolbar"
				aria-label="Selected issues"
				className="pointer-events-auto flex max-w-full items-center gap-1 overflow-x-auto rounded-md border bg-background p-1 shadow-popover"
			>
				<span
					data-selection-count=""
					aria-live="polite"
					className="whitespace-nowrap px-2 font-medium text-sm tabular-nums"
				>
					{count} selected
				</span>
				<span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-border" />
				{SELECTION_FIELDS.filter(offers).map((field) => {
					const Icon = FIELD_ICON[field];
					const label = SELECTION_FIELD_LABEL[field];
					return (
						<Button
							key={field}
							size="sm"
							variant="ghost"
							data-selection-field={field}
							disabled={pending}
							title={`${label} of the selected issues`}
							onClick={(event) =>
								paletteRequest.set({ command: `selection.${field}`, from: event.currentTarget })
							}
							className="shrink-0"
						>
							<Icon aria-hidden="true" strokeWidth={1.5} />
							<span className="@max-[760px]:sr-only">{label}</span>
						</Button>
					);
				})}
				<span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-border" />
				<Button
					size="sm"
					variant="ghost"
					data-selection-clear=""
					onClick={onClear}
					title="Clear the selection"
					className="shrink-0"
				>
					<X aria-hidden="true" strokeWidth={1.5} />
					<span className="@max-[760px]:sr-only">Clear</span>
					<Kbd className="@max-[760px]:hidden">Esc</Kbd>
				</Button>
			</div>
		</div>
	);
}

/** How long a bulk edit's notice stays when every issue changed: long enough to read. A failure's stays. */
const BULK_DONE_MS = 5_000;

/**
 * What the last bulk edit did (ADR 0031, SHIP-337.10): on its way, then how many changed and each failure with its
 * reason, with Retry failed, which sends those again with the revisions their files have now.
 */
function BulkNotice({
	run,
	onRetry,
	onDismiss,
}: {
	run: BulkRun;
	onRetry: () => void;
	onDismiss: () => void;
}): ReactElement {
	const report = run.report;
	const failed = report !== null && reportFailed(report);
	useEffect(() => {
		if (report === null || failed) return;
		const timer = setTimeout(onDismiss, BULK_DONE_MS);
		return () => clearTimeout(timer);
	}, [report, failed, onDismiss]);
	return (
		<div
			role={failed ? "alert" : "status"}
			data-bulk-notice={run.pending ? "pending" : failed ? "failed" : "done"}
			className="mx-4 mt-2 flex items-start gap-2 rounded-sm border px-2.5 py-2 text-[13px] animate-in fade-in [animation-duration:150ms]"
		>
			{failed ? (
				<AlertTriangle
					className="mt-0.5 size-3.5 shrink-0 text-destructive"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
			) : null}
			<div className="flex min-w-0 flex-1 flex-col gap-1.5">
				<p>
					<span className="font-medium">{run.what}</span>
					{report === null ? ": saving…" : `: ${reportText(report)}`}
				</p>
				{failed ? (
					<ul data-bulk-failures="" className="flex max-h-40 flex-col gap-1 overflow-y-auto">
						{report.refused.map((refusal, index) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: a refusal has no ID, and the list is never reordered.
							<li key={`refused-${index}`} data-bulk-refused={refusal.count}>
								{refusalText(refusal)}
								{refusal.reasons.length === 0 ? null : (
									<ul className="list-disc pl-4 text-muted-foreground">
										{refusal.reasons.map((reason) => (
											<li key={reason}>{reason}</li>
										))}
									</ul>
								)}
							</li>
						))}
						{report.failures.map((failure) => (
							<li key={failure.ref} data-bulk-failure={failure.ref}>
								{failure.message}
								{failure.reasons.length === 0 ? null : (
									<ul className="list-disc pl-4 text-muted-foreground">
										{failure.reasons.map((reason) => (
											<li key={reason}>{reason}</li>
										))}
									</ul>
								)}
							</li>
						))}
					</ul>
				) : null}
				{failed && report.retry.length > 0 ? (
					<div>
						<Button size="sm" variant="outline" data-bulk-retry="" onClick={onRetry}>
							Retry failed
						</Button>
					</div>
				) : null}
			</div>
			{run.pending ? null : (
				<button
					type="button"
					onClick={onDismiss}
					aria-label="Dismiss"
					className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid"
				>
					<X className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
				</button>
			)}
		</div>
	);
}

/** A saved view's URL that names no view of the project (removed, or never saved). */
function NoSuchView({ project, view }: { project: string; view: string }): ReactElement {
	return (
		<div className="px-6 py-6" data-no-such-view="">
			<p className="font-medium">No saved view is called {view}.</p>
			<p className="text-muted-foreground">
				It may have been removed.{" "}
				<Link
					to="/projects/$ref"
					params={{ ref: project }}
					className="text-foreground underline underline-offset-4"
				>
					Go to the project's issues
				</Link>
			</p>
		</div>
	);
}

/** A saved view that breaks a rule: it never runs, as `issue list --view` refuses it (ADR 0031, call 3). */
function BrokenView({ file }: { file: string }): ReactElement {
	return (
		<div className="px-6 py-6" data-broken-view="">
			<p className="font-medium">This view doesn't run until its file is fixed.</p>
			<p className="text-muted-foreground">
				Fix <code className="font-mono text-[13px]">{file}</code> in an editor; the problems above
				say what to change.
			</p>
		</div>
	);
}

/** The filter leaves nothing: say so (and why, when it can name nothing), and offer to clear it. */
function NoMatch({
	why,
	onClear,
}: {
	/** Why the filter can't match, when it names nothing: `current` with no current cycle. */
	why: string | null;
	onClear: () => void;
}): ReactElement {
	return (
		<div className="px-6 py-8">
			<EmptyState
				name="no-match"
				variant="section"
				title="No issues match the filter."
				sentence={
					why === null ? (
						"Clear it to see every issue in this view."
					) : (
						<span data-filter-why="">{why}</span>
					)
				}
			>
				<EmptyButtons>
					<Button variant="outline" size="sm" onClick={onClear}>
						Clear the filter
					</Button>
				</EmptyButtons>
			</EmptyState>
		</div>
	);
}

/** A project with no issues (ADR 0034): create the first here, or import a backlog with the command for the file. */
function NoIssues({
	projectRef: ref,
	onCreate,
}: {
	projectRef: string;
	/** Opens quick create; null when the project can't be written here. */
	onCreate: (() => void) | null;
}): ReactElement {
	return (
		<EmptyState
			name="issues"
			title="No issues yet"
			sentence="Create the first issue here, or import a backlog you already have; each is a Markdown file in .shipfr/issues/."
		>
			{onCreate === null ? (
				<CopyCommand command={`shipfr issue create --title "First issue" --project ${ref}`} />
			) : (
				<EmptyButtons>
					<Button data-empty-create="" onClick={onCreate}>
						<Plus aria-hidden="true" strokeWidth={1.5} />
						New issue
						<Kbd>C</Kbd>
					</Button>
				</EmptyButtons>
			)}
			<p className="pt-2 text-muted-foreground text-sm">Or import issues from a file:</p>
			<ImportCommands project={ref} />
		</EmptyState>
	);
}

/** An empty Backlog or Blocked view (SHIP-289.6): what it holds, and how an issue gets there. */
function EmptyView({
	scope,
	backlog,
	onCreate,
}: {
	scope: "backlog" | "blocked";
	backlog: readonly WorkflowState[];
	/** Opens quick create in the backlog; null when the project can't be written here. */
	onCreate: (() => void) | null;
}): ReactElement {
	const names = listText(backlog.map((state) => state.label));
	if (scope === "backlog") {
		return (
			<EmptyState
				name="backlog"
				data-empty-view="backlog"
				title="The backlog is empty"
				sentence={`The backlog holds issues in ${names}: work captured but not yet planned.`}
			>
				{onCreate === null ? (
					<CopyCommand
						command={`shipfr issue create --title "An idea" --status ${backlog[0]?.slug ?? "triage"}`}
					/>
				) : (
					<EmptyButtons>
						<Button data-empty-create="" onClick={onCreate}>
							<Plus aria-hidden="true" strokeWidth={1.5} />
							New issue
							<Kbd>C</Kbd>
						</Button>
					</EmptyButtons>
				)}
			</EmptyState>
		);
	}
	return (
		<EmptyState
			name="blocked"
			data-empty-view="blocked"
			title="No blocked issues"
			sentence="A blocked issue shows here, whatever its status, with why it is blocked and who moves next."
		>
			<CopyCommand command='shipfr issue block <issue> --type decision --reason "Which provider?" --next "Dana picks one" --owner dana' />
		</EmptyState>
	);
}

/** The Backlog view of a workflow without a backlog state (the simple preset): it says so, rather than look empty. */
function NoBacklog({ states }: { states: readonly WorkflowState[] }): ReactElement {
	return (
		<EmptyState
			name="no-backlog"
			data-no-backlog=""
			title="This workflow has no backlog"
			sentence={`None of this project's states (${listText(states.map((state) => state.label))}) is a backlog state, so every issue is in Issues.`}
		>
			<CopyCommand command="shipfr workflow show" />
		</EmptyState>
	);
}

/** Names as a sentence lists them: `Triage`, `Triage and Specification`, `To Do, Review and Done`. */
function listText(names: readonly string[]): string {
	if (names.length <= 1) return names[0] ?? "";
	return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
