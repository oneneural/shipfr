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
	Keyboard,
	Layers,
	ListTodo,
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
import { type ReactElement, type ReactNode, useMemo } from "react";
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
import { keepFocus, newProject, reference, useShortcuts } from "../shortcuts.ts";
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
			<ul className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2 pb-2 rail:pt-2">
				{(projects ?? []).map((project) => (
					<li key={project.uid}>
						<ProjectLink project={project} current={project.uid === current?.uid} />
						{project.uid === current?.uid ? <ProjectViews project={project} /> : null}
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
				<ShortcutsButton collapsed={collapsed} />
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
				className="flex h-7 flex-1 items-center rounded-sm px-2 font-medium text-muted-foreground text-xs outline-none transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring data-[status=active]:bg-muted data-[status=active]:text-foreground"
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
				aria-label="Settings"
				aria-current={active ? "page" : undefined}
				className={cn(
					"flex h-7 w-full items-center gap-2 rounded-sm px-2 text-muted-foreground text-xs outline-none transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring focus-visible:outline-offset-2 rail:justify-center",
					active && "bg-muted text-foreground",
				)}
			>
				<Settings className="size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
				<span className="flex-1 text-left rail:hidden">Settings</span>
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

/** Opens the shortcut reference, as `?` does (SHIP-299.2). */
function ShortcutsButton({ collapsed }: { collapsed: boolean }): ReactElement {
	const keys = shortcutOf("reference");
	return (
		<Tooltip content={titled("Keyboard shortcuts", "reference")} className={railTooltip(collapsed)}>
			<button
				type="button"
				data-open-shortcuts=""
				onClick={() => reference.set(true)}
				aria-keyshortcuts={ariaKeys("reference")}
				aria-label="Keyboard shortcuts"
				className="flex h-7 w-full items-center gap-2 rounded-sm px-2 text-muted-foreground text-xs outline-none transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring focus-visible:outline-offset-2 rail:justify-center"
			>
				<Keyboard className="size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
				<span className="flex-1 text-left rail:hidden">Keyboard shortcuts</span>
				{keys === null ? null : (
					<Kbd className="rail:hidden" aria-hidden="true">
						{shortcutSteps(keys, mac()).join(" ")}
					</Kbd>
				)}
			</button>
		</Tooltip>
	);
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
				"group flex h-8 items-center gap-2 rounded-sm px-2 text-sm transition-colors duration-100 ease-out rail:justify-center",
				current
					? "bg-muted font-medium text-foreground"
					: "text-foreground/85 hover:bg-muted/70 hover:text-foreground",
			)}
		>
			<LocationIcon location={project.location} current={current} />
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
 * the accent colour for the current project. The words are in the row's tooltip and for screen readers.
 */
function LocationIcon({
	location,
	current,
}: {
	location: ProjectListItem["location"];
	current: boolean;
}): ReactElement {
	const Icon = location === "home" ? House : current ? FolderOpen : Folder;
	return (
		<Icon
			className={cn("size-4 shrink-0", current ? "text-primary" : "text-muted-foreground")}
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
	"flex h-8 items-center gap-2 rounded-sm px-2 text-sm transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground";

/**
 * The current project's views, nested under it as in wireframes 01 and 04: Overview, Issues, Backlog, Blocked,
 * Milestones, Epics (ADR 0031), Cycles once the project has one (ADR 0031: they are optional), Releases once it has one, Changelog, Docs, Agents (SHIP-314.1), then Activity (SHIP-314.3). Issues, Backlog and Blocked show how many issues each holds (SHIP-289.6), from the same issue
 * list the project's page reads; Backlog has none when the workflow has no backlog state.
 */
function ProjectViews({ project }: { project: ProjectListItem }): ReactElement {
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
	const style = (active: boolean): string =>
		cn(VIEW_LINK, active ? "bg-muted font-medium text-foreground" : "text-foreground/85");
	return (
		<ul className="mt-px flex flex-col gap-px pl-5 rail:hidden">
			<li>
				<Link
					to="/projects/$ref/overview"
					params={{ ref }}
					data-view="overview"
					aria-current={view === "overview" ? "page" : undefined}
					aria-keyshortcuts={ariaKeys("go.overview")}
					title={titled("Overview", "go.overview")}
					className={style(view === "overview")}
				>
					<Info className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
					Overview
				</Link>
			</li>
			<li>
				<Link
					to="/projects/$ref"
					params={{ ref }}
					// Issues, Backlog and Blocked come back with their filters, selection and scroll (SHIP-337.12).
					onClick={recoverOnClick(router, project, "")}
					activeOptions={{ exact: false }}
					aria-current={view === "issues" ? "page" : undefined}
					aria-keyshortcuts={ariaKeys("go.issues")}
					title={titled("Issues", "go.issues")}
					className={style(view === "issues")}
				>
					<ListTodo className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
					<span className="flex-1">Issues</span>
					<ViewCount n={counts?.all} />
				</Link>
			</li>
			<li>
				<Link
					to="/projects/$ref/backlog"
					params={{ ref }}
					onClick={recoverOnClick(router, project, "backlog")}
					data-view="backlog"
					aria-current={view === "backlog" ? "page" : undefined}
					aria-keyshortcuts={ariaKeys("go.backlog")}
					title={titled("Backlog", "go.backlog")}
					className={style(view === "backlog")}
				>
					<CircleDashed
						className="size-4 text-muted-foreground"
						strokeWidth={1.5}
						aria-hidden="true"
					/>
					<span className="flex-1">Backlog</span>
					<ViewCount n={counts?.backlog ?? undefined} />
				</Link>
			</li>
			<li>
				<Link
					to="/projects/$ref/blocked"
					params={{ ref }}
					onClick={recoverOnClick(router, project, "blocked")}
					data-view="blocked"
					aria-current={view === "blocked" ? "page" : undefined}
					aria-keyshortcuts={ariaKeys("go.blocked")}
					title={titled("Blocked issues", "go.blocked")}
					className={style(view === "blocked")}
				>
					<OctagonAlert
						className="size-4 text-muted-foreground"
						strokeWidth={1.5}
						aria-hidden="true"
					/>
					<span className="flex-1">Blocked</span>
					<ViewCount n={counts?.blocked} />
				</Link>
			</li>
			{savedViews.flatMap((saved) => {
				const viewKey = viewRef(saved);
				if (viewKey === null) return [];
				const here =
					savedShown !== null &&
					(savedShown === saved.id?.toLowerCase() || savedShown === saved.uid?.toLowerCase());
				return [
					<li key={saved.uid ?? viewKey}>
						<Link
							to={VIEW_LIST}
							params={{ ref, view: viewKey }}
							data-saved-view={viewKey}
							aria-current={here ? "page" : undefined}
							title={`Saved view: ${viewName(saved)}`}
							className={style(here)}
						>
							<Bookmark
								className="size-4 shrink-0 text-muted-foreground"
								strokeWidth={1.5}
								aria-hidden="true"
							/>
							<span className="min-w-0 flex-1 truncate">{viewName(saved)}</span>
						</Link>
					</li>,
				];
			})}
			<li>
				<Link
					to="/projects/$ref/milestones"
					params={{ ref }}
					data-view="milestones"
					aria-current={view === "milestones" ? "page" : undefined}
					aria-keyshortcuts={ariaKeys("go.milestones")}
					title={titled("Milestones", "go.milestones")}
					className={style(view === "milestones")}
				>
					<Flag className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
					Milestones
				</Link>
			</li>
			<li>
				<Link
					to="/projects/$ref/epics"
					params={{ ref }}
					data-view="epics"
					aria-current={view === "epics" ? "page" : undefined}
					aria-keyshortcuts={ariaKeys("go.epics")}
					title={titled("Epics", "go.epics")}
					className={style(view === "epics")}
				>
					<Layers className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
					Epics
				</Link>
			</li>
			{hasCycles || view === "cycles" ? (
				<li>
					<Link
						to="/projects/$ref/cycles"
						params={{ ref }}
						data-view="cycles"
						aria-current={view === "cycles" ? "page" : undefined}
						aria-keyshortcuts={ariaKeys("go.cycles")}
						title={titled("Cycles", "go.cycles")}
						className={style(view === "cycles")}
					>
						<CalendarRange
							className="size-4 text-muted-foreground"
							strokeWidth={1.5}
							aria-hidden="true"
						/>
						Cycles
					</Link>
				</li>
			) : null}
			{hasReleases || view === "releases" ? (
				<li>
					<Link
						to="/projects/$ref/releases"
						params={{ ref }}
						data-view="releases"
						aria-current={view === "releases" ? "page" : undefined}
						aria-keyshortcuts={ariaKeys("go.releases")}
						title={titled("Releases", "go.releases")}
						className={style(view === "releases")}
					>
						<Rocket className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
						Releases
					</Link>
				</li>
			) : null}
			<li>
				<Link
					to="/projects/$ref/changelog"
					params={{ ref }}
					data-view="changelog"
					aria-current={view === "changelog" ? "page" : undefined}
					aria-keyshortcuts={ariaKeys("go.changelog")}
					title={titled("Changelog", "go.changelog")}
					className={style(view === "changelog")}
				>
					<ScrollText
						className="size-4 text-muted-foreground"
						strokeWidth={1.5}
						aria-hidden="true"
					/>
					Changelog
				</Link>
			</li>
			<li>
				<Link
					to="/projects/$ref/docs"
					params={{ ref }}
					data-view="docs"
					aria-current={view === "docs" ? "page" : undefined}
					aria-keyshortcuts={ariaKeys("go.docs")}
					title={titled("Docs", "go.docs")}
					className={style(view === "docs")}
				>
					<FileText className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
					Docs
				</Link>
			</li>
			<li>
				<Link
					to="/projects/$ref/agents"
					params={{ ref }}
					data-view="agents"
					aria-current={view === "agents" ? "page" : undefined}
					aria-keyshortcuts={ariaKeys("go.agents")}
					title={titled("Agents", "go.agents")}
					className={style(view === "agents")}
				>
					<Bot className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
					Agents
				</Link>
			</li>
			<li>
				<Link
					to="/projects/$ref/activity"
					params={{ ref }}
					data-view="activity"
					aria-current={view === "activity" ? "page" : undefined}
					aria-keyshortcuts={ariaKeys("go.activity")}
					title={titled("Activity", "go.activity")}
					className={style(view === "activity")}
				>
					<History className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
					Activity
				</Link>
			</li>
		</ul>
	);
}

/** A view's issue count in the sidebar, once the list is read; nothing when there is none to give. */
function ViewCount({ n }: { n: number | undefined }): ReactElement | null {
	if (n === undefined) return null;
	return (
		<span data-view-count="" className="text-muted-foreground text-xs tabular-nums">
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
			className="flex h-8 items-center gap-2 rounded-sm px-2 text-foreground/85 text-sm transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground data-[status=active]:bg-muted data-[status=active]:font-medium data-[status=active]:text-foreground rail:justify-center"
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

/** Home or My work (SHIP-299.4), as wireframe 06's Inbox and My work: a workspace-wide view, with its G chord. */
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
			className="group flex h-8 items-center gap-2 rounded-sm px-2 text-foreground/85 text-sm transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground data-[status=active]:bg-muted data-[status=active]:font-medium data-[status=active]:text-foreground rail:justify-center"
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
