import type { ProjectListItem } from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import {
	AlertTriangle,
	Archive,
	Bookmark,
	Bot,
	CalendarRange,
	ChevronDown,
	CircleDashed,
	FileText,
	Flag,
	Folder,
	FolderOpen,
	History,
	House,
	Inbox,
	Info,
	Layers,
	ListTodo,
	type LucideIcon,
	OctagonAlert,
	PanelLeftClose,
	PanelLeftOpen,
	Plus,
	Rocket,
	ScrollText,
	Search,
	Settings,
	UserRound,
} from "lucide-react";
import {
	type MouseEvent,
	type ReactElement,
	type ReactNode,
	type RefObject,
	useEffect,
	useMemo,
	useRef,
} from "react";
import { cyclesQuery, issuesQuery, projectsQuery, releasesQuery } from "../api.ts";
import {
	ACTIVITY_HREF,
	AGENTS_HREF,
	HOME_HREF,
	INBOX_HREF,
	MY_WORK_HREF,
	PROJECTS_HREF,
	type ProjectView,
	SETTINGS_HREF,
	shortcutOf,
	shortcutSteps,
	shortcutWords,
	viewHref,
} from "../commands.ts";
import { pendingCount } from "../inbox.ts";
import { cn } from "../lib/cn.ts";
import { listOfView, openRecovered, recoverOnClick } from "../recent-views.ts";
import { viewName, viewRef, viewsQuery } from "../saved-views.ts";
import { focusSearchInput } from "../search.ts";
import { keepFocus, newProject, useShortcuts } from "../shortcuts.ts";
import { railTooltip, toggleSidebar, useSidebarCollapsed } from "../sidebar-state.ts";
import {
	isArchived,
	LOCATION_LABEL,
	locationText,
	projectName,
	projectRef,
	STATE_LABEL,
} from "../state.ts";
import { viewStates } from "../statuses.ts";
import { scopeCounts, VIEW_LIST } from "../view.ts";
import { useRequestReads } from "../workspace-reads.ts";
import { Lockup } from "./brand.tsx";
import { HelpMenu } from "./help-menu.tsx";
import { ThemeMenu } from "./theme-menu.tsx";
import { Kbd } from "./ui/kbd.tsx";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from "./ui/menu.tsx";
import { Tooltip } from "./ui/tooltip.tsx";

/**
 * The sidebar of wireframe 01: the brand, the project switcher, every registered project but the archived ones (a
 * link to the projects page says how many), and the theme at its foot. It is an icon rail in a window under 768 px,
 * or when collapsed by hand (SHIP-299.6, `[`): the `rail` variant in `styles.css`.
 */
export function Sidebar({
	projects,
	current,
	archived = 0,
}: {
	projects: readonly ProjectListItem[] | undefined;
	current: ProjectListItem | undefined;
	/** How many archived projects are left out (ADR 0013): the projects page lists them. */
	archived?: number;
}): ReactElement {
	useGoKeys(current);
	const collapsed = useSidebarCollapsed();
	const scrolls = useOwnScroll();
	useShortcuts({
		"sidebar.toggle": () => {
			toggleSidebar();
			return true;
		},
	});
	return (
		<nav
			aria-label="Workspace"
			data-sidebar={collapsed ? "collapsed" : "open"}
			className="flex w-60 shrink-0 flex-col border-r bg-sidebar rail:w-14"
		>
			<div className="flex h-12 shrink-0 items-center justify-between px-4 rail:justify-center rail:px-0">
				<Lockup wordmarkClassName="rail:sr-only" />
				<span className="text-muted-foreground text-xs rail:hidden">Workspace</span>
			</div>
			<div className="px-3 pb-3 rail:hidden">
				<ProjectSwitcher projects={projects ?? []} current={current} />
			</div>
			<div className="mx-3 border-t rail:mx-2" />
			<div className="flex flex-col gap-px px-2 pt-2">
				<SearchLink current={current} />
				<WorkspaceLink
					to={HOME_HREF}
					id="go.home"
					label="Home"
					icon={
						<House
							className="size-4 shrink-0 text-muted-foreground"
							strokeWidth={1.5}
							aria-hidden="true"
						/>
					}
				/>
				<InboxLink />
				<WorkspaceLink
					to={MY_WORK_HREF}
					id="go.my-work"
					label="My work"
					icon={
						<UserRound
							className="size-4 shrink-0 text-muted-foreground"
							strokeWidth={1.5}
							aria-hidden="true"
						/>
					}
				/>
				<WorkspaceLink
					to={AGENTS_HREF}
					id="go.agents"
					label="Agents"
					icon={
						<Bot
							className="size-4 shrink-0 text-muted-foreground"
							strokeWidth={1.5}
							aria-hidden="true"
						/>
					}
				/>
				<WorkspaceLink
					to={ACTIVITY_HREF}
					id="go.activity"
					label="Activity"
					icon={
						<History
							className="size-4 shrink-0 text-muted-foreground"
							strokeWidth={1.5}
							aria-hidden="true"
						/>
					}
				/>
			</div>
			<div className="mx-3 mt-2 border-t rail:mx-2" />
			<ProjectsHeading />
			<ul
				ref={scrolls}
				data-sidebar-scroll=""
				className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2 pb-2 rail:pt-2"
			>
				{(projects ?? []).map((project) => (
					<li key={project.uid}>
						<ProjectLink project={project} current={project.uid === current?.uid} />
						{project.uid === current?.uid ? (
							<ProjectViews project={project} collapsed={collapsed} />
						) : null}
					</li>
				))}
				{archived === 0 ? null : (
					<li className="rail:hidden">
						<Link
							to={PROJECTS_HREF}
							data-archived-link=""
							className="flex h-7 items-center gap-2 rounded-sm px-2 text-muted-foreground text-xs outline-none transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
						>
							<Archive className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
							{archived === 1 ? "1 archived project" : `${archived} archived projects`}
						</Link>
					</li>
				)}
			</ul>
			<div className="flex shrink-0 flex-col gap-px px-2 py-2">
				<SettingsLink collapsed={collapsed} current={current} />
				<HelpMenu collapsed={collapsed} />
				<ThemeMenu collapsed={collapsed} />
				<CollapseButton collapsed={collapsed} />
			</div>
		</nav>
	);
}

/**
 * The Projects heading: a link to the projects page (SHIP-299.3), as G then P is, and a + that opens the new-project
 * dialog.
 */
function ProjectsHeading(): ReactElement {
	return (
		<div className="flex h-9 items-center gap-1 px-2 pt-2 rail:hidden">
			<Link
				to={PROJECTS_HREF}
				data-projects-link=""
				aria-keyshortcuts={ariaKeys("go.projects")}
				title={titled("All projects", "go.projects")}
				activeOptions={{ exact: true }}
				className="flex h-7 flex-1 items-center rounded-sm px-2 font-medium text-muted-foreground text-xs outline-none transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring data-[status=active]:item-highlight data-[status=active]:text-foreground"
			>
				Projects
			</Link>
			<Tooltip content="New project">
				<button
					type="button"
					aria-label="New project"
					data-new-project-open=""
					onClick={() => newProject.set(true)}
					className="flex size-7 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
				>
					<Plus className="size-4" strokeWidth={1.5} aria-hidden="true" />
				</button>
			</Tooltip>
		</div>
	);
}

/**
 * The settings screen (ADR 0034), as G then , opens it: in a project, that project's settings; elsewhere the
 * workspace's. Active on every settings page.
 */
function SettingsLink({
	collapsed,
	current,
}: {
	collapsed: boolean;
	current: ProjectListItem | undefined;
}): ReactElement {
	const keys = shortcutOf("settings.open");
	const active = useRouterState({
		select: (state) =>
			state.location.pathname === SETTINGS_HREF ||
			state.location.pathname.startsWith(`${SETTINGS_HREF}/`),
	});
	return (
		<Tooltip content={titled("Settings", "settings.open")} className={railTooltip(collapsed)}>
			<Link
				to={settingsHrefFor(current)}
				data-settings-open=""
				aria-keyshortcuts={ariaKeys("settings.open")}
				aria-current={active ? "page" : undefined}
				className={cn(
					"flex h-7 w-full items-center gap-2 rounded-sm px-2 text-muted-foreground text-xs outline-none transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring focus-visible:outline-offset-2 rail:justify-center",
					active && "item-highlight text-foreground",
				)}
			>
				<Settings className="size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
				<span className="flex-1 text-left rail:sr-only">Settings</span>
				{keys === null ? null : (
					<Kbd className="rail:hidden" aria-hidden="true">
						{shortcutSteps(keys, mac()).join(" ")}
					</Kbd>
				)}
			</Link>
		</Tooltip>
	);
}

/** Where Settings goes from here: the project in view's own, else the workspace's. */
function settingsHrefFor(current: ProjectListItem | undefined): string {
	return current === undefined
		? SETTINGS_HREF
		: `${SETTINGS_HREF}/projects/${encodeURIComponent(projectRef(current))}`;
}

/**
 * Collapses the sidebar to its rail or opens it again, as `[` does (SHIP-299.6). In a window under 768 px the rail
 * stays whatever the choice, so the button is only there from 768 px up.
 */
function CollapseButton({ collapsed }: { collapsed: boolean }): ReactElement {
	const keys = shortcutOf("sidebar.toggle");
	// The name is the button's own words, so speech control finds it by what it shows (WCAG 2.5.3).
	const label = collapsed ? "Expand sidebar" : "Collapse sidebar";
	const Icon = collapsed ? PanelLeftOpen : PanelLeftClose;
	return (
		<Tooltip content={titled(label, "sidebar.toggle")} className={railTooltip(collapsed)}>
			<button
				type="button"
				data-sidebar-toggle=""
				onClick={toggleSidebar}
				aria-keyshortcuts={ariaKeys("sidebar.toggle")}
				aria-label={label}
				aria-expanded={!collapsed}
				className="flex h-7 w-full items-center gap-2 rounded-sm px-2 text-muted-foreground text-xs outline-none transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring focus-visible:outline-offset-2 max-md:hidden rail:justify-center"
			>
				<Icon className="size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
				<span className="flex-1 text-left rail:hidden">Collapse sidebar</span>
				{keys === null ? null : (
					<Kbd className="rail:hidden" aria-hidden="true">
						{shortcutSteps(keys, mac()).join(" ")}
					</Kbd>
				)}
			</button>
		</Tooltip>
	);
}

function ProjectLink({
	project,
	current,
}: {
	project: ProjectListItem;
	current: boolean;
}): ReactElement {
	const state = STATE_LABEL[project.state];
	const router = useRouter();
	return (
		<Link
			to="/projects/$ref"
			params={{ ref: projectRef(project) }}
			// Back where you were in it (SHIP-337.12); a new tab opens its issues as the link says.
			onClick={recoverOnClick(router, project)}
			aria-current={current ? "page" : undefined}
			title={locationText(project)}
			data-location={project.location}
			className={cn(
				"group flex h-8 items-center gap-2 rounded-sm px-2 text-sm transition-colors duration-100 ease-out rail:justify-center rail:px-0.5",
				// Its page under it has the bar.
				current
					? "bg-muted font-medium text-foreground"
					: "text-foreground/85 hover:bg-muted/70 hover:text-foreground",
			)}
		>
			{project.key === null ? null : (
				<span
					data-rail-key=""
					aria-hidden="true"
					className="hidden max-w-full truncate font-mono text-[11px] rail:inline"
				>
					{project.key}
				</span>
			)}
			<LocationIcon
				location={project.location}
				current={current}
				className={project.key === null ? undefined : "rail:hidden"}
			/>
			<span className="min-w-0 flex-1 truncate rail:sr-only">
				{projectName(project)}
				<span className="sr-only">, {LOCATION_LABEL[project.location].toLowerCase()}</span>
			</span>
			{state === null ? null : (
				<span
					className="flex items-center gap-1 text-destructive text-xs rail:hidden"
					title={state}
				>
					<AlertTriangle className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
					{state}
				</span>
			)}
			{state !== null || !isArchived(project) ? null : (
				<span
					className="flex items-center gap-1 text-muted-foreground text-xs rail:hidden"
					data-archived=""
				>
					<Archive className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
					Archived
				</span>
			)}
			{project.key === null ? null : (
				<span className="font-mono text-muted-foreground text-xs tabular-nums rail:hidden">
					{project.key}
				</span>
			)}
		</Link>
	);
}

/**
 * Where a project lives (ADR 0016): a house for a folder of the ShipFR home, a folder for one of its own; open and in
 * the accent colour for the current project. The words are in the row's tooltip and for screen readers. The rail shows the
 * project's key in its place.
 */
function LocationIcon({
	location,
	current,
	className,
}: {
	location: ProjectListItem["location"];
	current: boolean;
	className?: string | undefined;
}): ReactElement {
	const Icon = location === "home" ? House : current ? FolderOpen : Folder;
	return (
		<Icon
			className={cn(
				"size-4 shrink-0",
				current ? "text-primary" : "text-muted-foreground",
				className,
			)}
			strokeWidth={1.5}
			aria-hidden="true"
		/>
	);
}

/**
 * Which of a project's views a path shows: its docs, milestones, epics, cycles, releases, changelog or overview, its Backlog or Blocked view (with an issue
 * open over it or not), its issues (the list or an issue), or none (search).
 */
export function projectViewOf(pathname: string): ProjectView | null {
	const view =
		/^\/projects\/[^/]+\/(docs|milestones|epics|cycles|releases|changelog|overview|backlog|blocked|agents|activity|executions)(?:\/|$)/.exec(
			pathname,
		)?.[1];
	// An execution's page belongs to the agents view (SHIP-314.1).
	if (view === "executions") return "agents";
	if (
		view === "docs" ||
		view === "milestones" ||
		view === "epics" ||
		view === "cycles" ||
		view === "releases" ||
		view === "changelog" ||
		view === "overview" ||
		view === "backlog" ||
		view === "blocked" ||
		view === "agents" ||
		view === "activity"
	)
		return view;
	// A saved view (ADR 0031) is none of these: the sidebar marks it under them by itself.
	if (/^\/projects\/[^/]+\/views\//.test(pathname)) return null;
	if (/^\/projects\/[^/]+(?:\/|$)/.test(pathname)) return "issues";
	return null;
}

const VIEW_LINK =
	"flex h-8 items-center gap-2 rounded-sm px-2 text-sm transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground rail:justify-center";

/** One page of a project, as the sidebar links to it. */
interface PageEntry {
	readonly view: ProjectView;
	readonly to: string;
	readonly label: string;
	/** Its name in the tooltip, when it says more than the label. */
	readonly name?: string;
	readonly id: string;
	readonly icon: LucideIcon;
}

/** A project's pages, in the sidebar's order (wireframes 01 and 04). Cycles and Releases show once there is one. */
const PAGES: readonly PageEntry[] = [
	{
		view: "overview",
		to: "/projects/$ref/overview",
		label: "Overview",
		id: "go.overview",
		icon: Info,
	},
	{ view: "issues", to: "/projects/$ref", label: "Issues", id: "go.issues", icon: ListTodo },
	{
		view: "backlog",
		to: "/projects/$ref/backlog",
		label: "Backlog",
		id: "go.backlog",
		icon: CircleDashed,
	},
	{
		view: "blocked",
		to: "/projects/$ref/blocked",
		label: "Blocked",
		name: "Blocked issues",
		id: "go.blocked",
		icon: OctagonAlert,
	},
	{
		view: "milestones",
		to: "/projects/$ref/milestones",
		label: "Milestones",
		id: "go.milestones",
		icon: Flag,
	},
	{ view: "epics", to: "/projects/$ref/epics", label: "Epics", id: "go.epics", icon: Layers },
	{
		view: "cycles",
		to: "/projects/$ref/cycles",
		label: "Cycles",
		id: "go.cycles",
		icon: CalendarRange,
	},
	{
		view: "releases",
		to: "/projects/$ref/releases",
		label: "Releases",
		id: "go.releases",
		icon: Rocket,
	},
	{
		view: "changelog",
		to: "/projects/$ref/changelog",
		label: "Changelog",
		id: "go.changelog",
		icon: ScrollText,
	},
	{ view: "docs", to: "/projects/$ref/docs", label: "Docs", id: "go.docs", icon: FileText },
	{ view: "agents", to: "/projects/$ref/agents", label: "Agents", id: "go.agents", icon: Bot },
	{
		view: "activity",
		to: "/projects/$ref/activity",
		label: "Activity",
		id: "go.activity",
		icon: History,
	},
];

/**
 * The current project's pages, nested under it, then its saved views (ADR 0031), so a page keeps its place however many
 * views there are. Issues, Backlog and Blocked show how many issues each holds (SHIP-289.6), from the issue list the
 * project's page reads; Backlog has none when the workflow has no backlog state. In the rail each page is its icon, with
 * its name in a tooltip and for screen readers; a saved view shows there only while it is open.
 */
function ProjectViews({
	project,
	collapsed,
}: {
	project: ProjectListItem;
	collapsed: boolean;
}): ReactElement {
	const view = useRouterState({ select: (state) => projectViewOf(state.location.pathname) });
	/** The saved view in view, as its URL names it, any case; null on any other page. */
	const savedShown = useRouterState({
		select: (state) =>
			/^\/projects\/[^/]+\/views\/([^/]+)/.exec(state.location.pathname)?.[1]?.toLowerCase() ??
			null,
	});
	const ref = projectRef(project);
	const router = useRouter();
	const savedViews = useQuery(viewsQuery(project.uid)).data?.views ?? [];
	const list = useQuery(issuesQuery(project.uid));
	const hasCycles = (useQuery(cyclesQuery(project.uid)).data?.cycles.length ?? 0) > 0;
	const hasReleases = (useQuery(releasesQuery(project.uid)).data?.releases.length ?? 0) > 0;
	const counts = useMemo(
		() =>
			list.data === undefined ? null : scopeCounts(list.data.issues, viewStates(list.data.states)),
		[list.data],
	);
	const pages = PAGES.filter(
		(page) =>
			page.view === view ||
			((page.view !== "cycles" || hasCycles) && (page.view !== "releases" || hasReleases)),
	);
	const countOf = (page: ProjectView): number | undefined =>
		page === "issues"
			? counts?.all
			: page === "backlog"
				? (counts?.backlog ?? undefined)
				: page === "blocked"
					? counts?.blocked
					: undefined;
	return (
		<ul data-project-pages="" className="mt-px flex flex-col gap-px pl-5 rail:pl-0">
			{pages.map((page, place) => {
				// Issues, Backlog and Blocked come back with their filters, selection and scroll (SHIP-337.12).
				const back = listOfView(page.view);
				return (
					<li key={page.view}>
						<EntryLink
							to={page.to}
							params={{ ref }}
							current={page.view === view}
							place={place}
							collapsed={collapsed}
							tooltip={titled(page.name ?? page.label, page.id)}
							icon={page.icon}
							label={page.label}
							data-view={page.view}
							aria-keyshortcuts={ariaKeys(page.id)}
							{...(back === null ? {} : { onClick: recoverOnClick(router, project, back) })}
						>
							<ViewCount n={countOf(page.view)} />
						</EntryLink>
					</li>
				);
			})}
			{savedViews.flatMap((saved, i) => {
				const viewKey = viewRef(saved);
				if (viewKey === null) return [];
				const here =
					savedShown !== null &&
					(savedShown === saved.id?.toLowerCase() || savedShown === saved.uid?.toLowerCase());
				return [
					<li key={saved.uid ?? viewKey} className={here ? undefined : "rail:hidden"}>
						<EntryLink
							to={VIEW_LIST}
							params={{ ref, view: viewKey }}
							current={here}
							place={pages.length + i}
							collapsed={collapsed}
							tooltip={`Saved view: ${viewName(saved)}`}
							icon={Bookmark}
							label={viewName(saved)}
							data-saved-view={viewKey}
						/>
					</li>,
				];
			})}
		</ul>
	);
}

/** A project's page or saved view: its icon and name, the icon alone in the rail, with a tooltip either way. */
function EntryLink({
	to,
	params,
	current,
	place,
	collapsed,
	tooltip,
	icon: Icon,
	label,
	children,
	...rest
}: {
	to: string;
	params: Readonly<Record<string, string>>;
	current: boolean;
	/** Its index among the entries: an entry added above it moves it. */
	place: number;
	collapsed: boolean;
	tooltip: string;
	icon: LucideIcon;
	label: string;
	children?: ReactNode;
	onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
	"data-view"?: string;
	"data-saved-view"?: string;
	"aria-keyshortcuts"?: string | undefined;
}): ReactElement {
	const link = useRef<HTMLAnchorElement>(null);
	useCurrentInView(link, current, `${place} ${collapsed}`);
	return (
		<Tooltip content={tooltip}>
			<Link
				ref={link}
				to={to}
				params={params}
				// Else the router calls Issues current on every page under its address.
				activeOptions={{ exact: true }}
				aria-current={current ? "page" : undefined}
				className={cn(
					VIEW_LINK,
					current ? "item-highlight font-medium text-foreground" : "text-foreground/85",
				)}
				{...rest}
			>
				<Icon
					className="size-4 shrink-0 text-muted-foreground"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
				<span className="min-w-0 flex-1 truncate rail:sr-only">{label}</span>
				{children}
			</Link>
		</Tooltip>
	);
}

/** Where the projects list was left when the current entry was last brought into view, in px. */
let leftAt = 0;
/** Where the projects list stands, as the person or `useCurrentInView` left it, in px. */
let stands = 0;

/**
 * Keeps the projects list where it stands when a page opens: the router puts every list back where it was for that page,
 * which is right for the page's own lists and wrong for the sidebar, the same on all of them.
 */
function useOwnScroll(): RefObject<HTMLUListElement | null> {
	const router = useRouter();
	const scrolls = useRef<HTMLUListElement>(null);
	useEffect(() => {
		const list = scrolls.current;
		if (list === null) return;
		const keep = (): void => {
			stands = list.scrollTop;
		};
		list.addEventListener("scroll", keep, { passive: true });
		// After the router's own listener, which was there first.
		const stop = router.subscribe("onRendered", () => {
			list.scrollTop = stands;
		});
		return () => {
			list.removeEventListener("scroll", keep);
			stop();
		};
	}, [router]);
	return scrolls;
}

/**
 * Brings the current entry into view when it becomes the current one and stands outside the projects list's box, and
 * again when what is above it moved it (`moved`), unless the person scrolled the list since. It never scrolls at any
 * other time, so a list the person scrolls stays where they put it.
 */
function useCurrentInView(
	link: RefObject<HTMLAnchorElement | null>,
	current: boolean,
	moved: string,
): void {
	const before = useRef<string | null>(null);
	useEffect(() => {
		const was = before.current;
		before.current = current ? moved : null;
		const list = link.current?.closest<HTMLElement>("[data-sidebar-scroll]");
		if (!current || list === null || list === undefined || was === moved) return;
		if (was !== null && list.scrollTop !== leftAt) return;
		link.current?.scrollIntoView({ block: "nearest" });
		leftAt = list.scrollTop;
		stands = leftAt;
	}, [link, current, moved]);
}

/** A view's issue count in the sidebar, once the list is read; nothing when there is none to give. */
function ViewCount({ n }: { n: number | undefined }): ReactElement | null {
	if (n === undefined) return null;
	return (
		<span data-view-count="" className="text-muted-foreground text-xs tabular-nums rail:hidden">
			{n}
		</span>
	);
}

/**
 * The G chords (the map's `go.*`): G then H opens Home and G then W My work (SHIP-299.4), G then N the inbox
 * (SHIP-333.3), G then P the projects page
 * (SHIP-299.3); for the project in view, G then O, I, B, X, M, E, D or A opens its Overview, Issues,
 * Backlog, Blocked, Milestones, Epics, Docs or Agents (every project's agents outside one, SHIP-314.1), G then C its
 * Cycles and G then R its Releases once it has them, G then L its Changelog; G then V its Activity
 * (every project's outside one, SHIP-314.3); G then S and `/` open search (on the search view, `/` selects what is typed).
 * Focus goes to the new view when the old one took it away.
 */
function useGoKeys(current: ProjectListItem | undefined): void {
	const router = useRouter();
	const navigate = useNavigate();
	const go = (view: ProjectView) => (): boolean => {
		if (current === undefined) return false;
		// Issues, Backlog and Blocked come back as they were left (SHIP-337.12).
		const list = listOfView(view);
		const recovered = list === null ? null : openRecovered(router, current, list);
		void (recovered ?? router.navigate({ href: viewHref(current, view) })).then(keepFocus);
		return true;
	};
	const project = current === undefined ? undefined : projectRef(current);
	const cycles = useQuery({
		...cyclesQuery(current?.uid ?? ""),
		enabled: current !== undefined,
	}).data?.cycles;
	const releases = useQuery({
		...releasesQuery(current?.uid ?? ""),
		enabled: current !== undefined,
	}).data?.releases;
	const open = (href: string) => (): boolean => {
		void router.navigate({ href }).then(keepFocus);
		return true;
	};
	useShortcuts({
		"go.home": open(HOME_HREF),
		"go.my-work": open(MY_WORK_HREF),
		"go.inbox": open(INBOX_HREF),
		"go.projects": open(PROJECTS_HREF),
		"go.overview": go("overview"),
		"go.issues": go("issues"),
		"go.backlog": go("backlog"),
		"go.blocked": go("blocked"),
		"go.milestones": go("milestones"),
		"go.epics": go("epics"),
		// Cycles are optional: a project without one has no Cycles view to go to (ADR 0031).
		"go.cycles": () => (cycles !== undefined && cycles.length > 0 ? go("cycles")() : false),
		// Releases are optional: a project without one has no Releases view to go to (ADR 0031).
		"go.releases": () => (releases !== undefined && releases.length > 0 ? go("releases")() : false),
		"go.changelog": go("changelog"),
		"go.docs": go("docs"),
		"go.agents": current === undefined ? open(AGENTS_HREF) : go("agents"),
		"go.activity": current === undefined ? open(ACTIVITY_HREF) : go("activity"),
		"settings.open": open(settingsHrefFor(current)),
		"go.search": () => {
			if (focusSearchInput()) return true;
			void navigate({ to: "/search", search: { q: "", project } }).then(() => {
				focusSearchInput();
				keepFocus();
			});
			return true;
		},
	});
}

/** A shortcut as the sidebar's titles write it: "Backlog (G then B)". */
function titled(label: string, id: string): string {
	const shortcut = shortcutOf(id);
	return shortcut === null ? label : `${label} (${shortcutWords(shortcut, mac())})`;
}

/** The keys of a map entry as `aria-keyshortcuts` writes them: "G B", "Meta+Shift+P". */
function ariaKeys(id: string): string | undefined {
	const shortcut = shortcutOf(id);
	if (shortcut === null) return undefined;
	const key = (each: string): string => (each === "Mod" ? (mac() ? "Meta" : "Control") : each);
	return shortcut.map((step) => step.map(key).join("+")).join(" ");
}

const mac = (): boolean => /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * Search, as in wireframe 04: opens the search view in the current scope (the open project, else every project). `/`
 * does the same from anywhere, except while typing; on the search view it selects what is typed.
 */
function SearchLink({ current }: { current: ProjectListItem | undefined }): ReactElement {
	const project = current === undefined ? undefined : projectRef(current);
	return (
		<Link
			to="/search"
			search={{ q: "", project }}
			activeOptions={{ includeSearch: false }}
			aria-keyshortcuts={ariaKeys("go.search")}
			title={titled("Search", "go.search")}
			className="flex h-8 items-center gap-2 rounded-sm px-2 text-foreground/85 text-sm transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground data-[status=active]:item-highlight data-[status=active]:font-medium data-[status=active]:text-foreground rail:justify-center"
		>
			<Search
				className="size-4 shrink-0 text-muted-foreground"
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<span className="flex-1 rail:sr-only">Search</span>
			<Kbd className="rail:hidden" aria-hidden="true">
				/
			</Kbd>
		</Link>
	);
}

/**
 * The inbox (SHIP-333.3), with how many requests wait across the projects: their reads are under each project's key,
 * so a request asked or answered anywhere moves the count.
 */
function InboxLink(): ReactElement {
	const { data } = useQuery(projectsQuery);
	const projects = useMemo(() => data?.projects.filter((project) => !isArchived(project)), [data]);
	const { reads } = useRequestReads(projects, false);
	const waiting = pendingCount(reads);
	return (
		<WorkspaceLink
			to={INBOX_HREF}
			id="go.inbox"
			label="Inbox"
			count={waiting}
			icon={
				<Inbox
					className="size-4 shrink-0 text-muted-foreground"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
			}
		/>
	);
}

/** Home or My work (SHIP-299.4), as wireframe 06's Inbox and My work: a workspace-wide view, with its G chord. */
function WorkspaceLink({
	to,
	id,
	label,
	icon,
	count = 0,
}: {
	to: string;
	id: string;
	label: string;
	icon: ReactNode;
	/** What waits there, shown beside the label when any does. */
	count?: number;
}): ReactElement {
	const keys = shortcutOf(id);
	return (
		<Link
			to={to}
			activeOptions={{ exact: true, includeSearch: false }}
			aria-keyshortcuts={ariaKeys(id)}
			title={titled(label, id)}
			data-workspace-link={id}
			className="group flex h-8 items-center gap-2 rounded-sm px-2 text-foreground/85 text-sm transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground data-[status=active]:item-highlight data-[status=active]:font-medium data-[status=active]:text-foreground rail:justify-center"
		>
			{icon}
			<span className="flex-1 rail:sr-only">{label}</span>
			{count === 0 ? null : (
				<span
					data-workspace-count=""
					className="text-muted-foreground text-xs tabular-nums group-hover:hidden rail:sr-only"
				>
					<span className="sr-only">, waiting: </span>
					{count}
				</span>
			)}
			{keys === null ? null : (
				<Kbd
					className="opacity-0 transition-opacity duration-100 group-hover:opacity-100 rail:hidden"
					aria-hidden="true"
				>
					{shortcutSteps(keys, mac()).join(" ")}
				</Kbd>
			)}
		</Link>
	);
}

/** Switches project from anywhere: click it, or press ⌘⇧P (Ctrl+Shift+P elsewhere) for the palette's list. */
function ProjectSwitcher({
	projects,
	current,
}: {
	projects: readonly ProjectListItem[];
	current: ProjectListItem | undefined;
}): ReactElement {
	const navigate = useNavigate();
	const router = useRouter();
	// Its key (⌘⇧P) opens the palette at Switch project, a list to type in (command-palette.tsx).
	const switchKeys = shortcutOf("go.project");
	return (
		<Menu>
			<MenuTrigger
				disabled={projects.length === 0}
				className="flex h-9 w-full items-center gap-2 rounded-sm border border-input bg-background px-2.5 text-left text-sm outline-none transition-colors duration-100 hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring focus-visible:outline-offset-2 disabled:cursor-default disabled:hover:bg-background data-popup-open:bg-muted"
			>
				<span className="min-w-0 flex-1 truncate font-medium">
					{current === undefined ? (
						<span className="text-muted-foreground">No project</span>
					) : (
						projectName(current)
					)}
				</span>
				{switchKeys === null ? null : (
					<Kbd aria-label={shortcutWords(switchKeys, mac())}>
						{shortcutSteps(switchKeys, mac()).join(" ")}
					</Kbd>
				)}
				<ChevronDown
					className="size-4 text-muted-foreground"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
			</MenuTrigger>
			<MenuContent>
				<MenuLabel>Switch project</MenuLabel>
				{projects.map((project) => (
					<MenuItem
						key={project.uid}
						// Back where you were in it (SHIP-337.12), else its issues.
						onClick={() => {
							if (openRecovered(router, project) !== null) return;
							void navigate({ to: "/projects/$ref", params: { ref: projectRef(project) } });
						}}
					>
						<LocationIcon location={project.location} current={project.uid === current?.uid} />
						<span className="flex-1 truncate" title={locationText(project)}>
							{projectName(project)}
						</span>
						<span className="text-muted-foreground text-xs">
							{project.location === "home" ? "Home" : "Folder"}
						</span>
						{project.key === null ? null : (
							<span className="font-mono text-muted-foreground text-xs">{project.key}</span>
						)}
					</MenuItem>
				))}
			</MenuContent>
		</Menu>
	);
}
