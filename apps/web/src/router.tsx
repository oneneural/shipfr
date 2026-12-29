import type { ProjectListItem } from "@shipfr/contracts";
import { type QueryClient, useQuery } from "@tanstack/react-query";
import {
	createRootRouteWithContext,
	createRoute,
	createRouter,
	Link,
	Navigate,
	Outlet,
	redirect,
	useParams,
	useRouterState,
	useSearch,
} from "@tanstack/react-router";
import { type ReactElement, Suspense, useEffect, useState } from "react";
import { activityParams } from "./activity.ts";
import { issuesQuery, projectsQuery } from "./api.ts";
import { AddFolderDialog } from "./components/add-folder.tsx";
import { CommandPalette } from "./components/command-palette.tsx";
import { MountDocsDialog } from "./components/mount-docs.tsx";
import { NewProjectDialog } from "./components/new-project.tsx";
import { PausedNotice } from "./components/paused-notice.tsx";
import { ArchivedNotice } from "./components/project-notice.tsx";
import { SecretConfirmDialog } from "./components/secret-confirm.tsx";
import { ServiceNotice } from "./components/service-notice.tsx";
import { ShortcutHost } from "./components/shortcut-host.tsx";
import { Sidebar } from "./components/sidebar.tsx";
import { StatusBar } from "./components/status-bar.tsx";
import { LeaveQuestion } from "./components/unsaved.tsx";
import { ViewHeader } from "./components/view-header.tsx";
import { docPageScrolls } from "./docs.ts";
import { inboxParams } from "./inbox.ts";
import { type FromList, keepsListMounted, useIssueView } from "./issue-view.ts";
import type { Walked } from "./issue-walk.ts";
import { lazyScreen, preloadAll, preloadScreens } from "./lazy.ts";
import { useLive } from "./live.ts";
import { preloadOpenIssue } from "./open-issue.ts";
import {
	isProjectAddress,
	type Recovered,
	readRecentViews,
	recoveredTarget,
} from "./recent-views.ts";
import { Unavailable } from "./screens/unavailable.tsx";
import { plainSearch, searchParams } from "./search.ts";
import { focusMain, newIssue, openIn } from "./shortcuts.ts";
import { accessOf, findProject, isArchived, offeredProjects } from "./state.ts";
import { type IssueScope, viewParams } from "./view.ts";
import { readable } from "./workspace-reads.ts";

// Each screen is a chunk of its own (SHIP-148): the first load carries the frame and the view it opens, not every
// screen. Each route's loader fetches its view's chunk, so the router shows the frame and the view together.
const ActivityView = lazyScreen(() => import("./screens/activity.tsx").then((m) => m.ActivityView));
const AgentsView = lazyScreen(() => import("./screens/agents.tsx").then((m) => m.AgentsView));
const ExecutionPage = lazyScreen(() =>
	import("./screens/execution.tsx").then((m) => m.ExecutionPage),
);
const FirstRun = lazyScreen(() => import("./screens/first-run.tsx").then((m) => m.FirstRun));
const InboxView = lazyScreen(() => import("./screens/inbox.tsx").then((m) => m.InboxView));
const Home = lazyScreen(() => import("./screens/home.tsx").then((m) => m.Home));
const MyWork = lazyScreen(() => import("./screens/my-work.tsx").then((m) => m.MyWork));
const ProjectDocs = lazyScreen(() =>
	import("./screens/project-docs.tsx").then((m) => m.ProjectDocs),
);
const ProjectIssues = lazyScreen(() =>
	import("./screens/project-issues.tsx").then((m) => m.ProjectIssues),
);
const ProjectChangelog = lazyScreen(() =>
	import("./screens/project-changelog.tsx").then((m) => m.ProjectChangelog),
);
const ProjectEpics = lazyScreen(() =>
	import("./screens/project-epics.tsx").then((m) => m.ProjectEpics),
);
const ProjectCycles = lazyScreen(() =>
	import("./screens/project-cycles.tsx").then((m) => m.ProjectCycles),
);
const ProjectReleases = lazyScreen(() =>
	import("./screens/project-releases.tsx").then((m) => m.ProjectReleases),
);
const ProjectMilestones = lazyScreen(() =>
	import("./screens/project-milestones.tsx").then((m) => m.ProjectMilestones),
);
const ProjectOverview = lazyScreen(() =>
	import("./screens/project-overview.tsx").then((m) => m.ProjectOverview),
);
const NewIssueDialog = lazyScreen(() =>
	import("./components/new-issue.tsx").then((m) => m.NewIssueDialog),
);
const OpenIn = lazyScreen(() => import("./components/open-in.tsx").then((m) => m.OpenIn));
const Projects = lazyScreen(() => import("./screens/projects.tsx").then((m) => m.Projects));
const SearchView = lazyScreen(() => import("./screens/search.tsx").then((m) => m.SearchView));
const SettingsView = lazyScreen(() => import("./screens/settings.tsx").then((m) => m.SettingsView));

/**
 * A project's issues: the list's chunk. And while a link to them is only hovered or focused, the list too, so a click
 * finds it read (SHIP-410.2): Home reads only what it shows of a project. A list read already isn't read again.
 */
function issuesLoad(
	preload: boolean,
	ref: string,
	{ queryClient }: { readonly queryClient: QueryClient },
): Promise<void> | undefined {
	if (preload) {
		const known = queryClient.getQueryData(projectsQuery.queryKey)?.projects ?? [];
		const project = findProject(known, ref);
		if (project !== undefined && readable(project)) {
			void queryClient.prefetchQuery(issuesQuery(project.uid));
		}
	}
	return ProjectIssues.preload();
}

/**
 * The frame of wireframe 01: sidebar, main view and status bar; or, when no service has let this page read its
 * projects, why. Once drawn it stays drawn: when the service goes away, or a read of the projects fails, a notice says
 * so above the app, and everything open stays as it was, with what was typed in it (SHIP-517). This is the one place
 * that decides it.
 */
function Shell(): ReactElement {
	const projects = useQuery(projectsQuery);
	const live = useLive();
	const params = useParams({ strict: false });
	const searchProject = useSearch({ strict: false, select: (search) => search.project });
	useEffect(preloadScreens, []);
	// The Open in menu (SHIP-418) comes in when it is first asked for, and stays: it holds what it last said.
	const opening = openIn.use();
	const [opened, setOpened] = useState(false);
	if (opening !== null && !opened) setOpened(true);
	// So does the full form of a new issue (SHIP-430.2).
	const filling = newIssue.use();
	const [filled, setFilled] = useState(false);
	if (filling !== null && !filled) setFilled(true);
	const list = projects.data?.projects;
	if (list === undefined) {
		const access = projects.isError ? accessOf(projects.error) : null;
		if (live.away !== null) return <Unavailable reason={live.away} />;
		if (access !== null && access !== "error") return <Unavailable reason={access} />;
	}
	// The project in view: the one the URL is in, or the one the search view is scoped to.
	const ref = params.ref ?? searchProject;
	const current = list !== undefined && ref !== undefined ? findProject(list, ref) : undefined;
	// Archived projects are listed on the projects page, not offered in the sidebar or the palette (ADR 0013).
	const offered = list === undefined ? undefined : offeredProjects(list, current);
	const archived = list?.filter(isArchived).length ?? 0;
	return (
		<div className="flex h-dvh flex-col">
			<SkipLink />
			<ServiceNotice live={live} />
			<div className="flex min-h-0 flex-1">
				<Sidebar projects={offered} current={current} archived={archived} />
				{/* Focus that a shortcut's view change dropped lands here for a moment (`keepFocus`), never in the void. */}
				<main id={MAIN_ID} className="flex min-w-0 flex-1 flex-col outline-none">
					{current === undefined ? null : <PausedNotice key={current.uid} project={current} />}
					{current === undefined ? null : <ArchivedNotice project={current} />}
					{projects.isError && live.away === null ? (
						<Problem message={projects.error.message} />
					) : null}
					{list === undefined ? null : (
						<Suspense fallback={null}>
							<Outlet />
						</Suspense>
					)}
				</main>
			</div>
			<StatusBar connection={live.connection} projects={list} current={current} />
			{/* Before the projects are read too, so what is typed after its key never acts as shortcuts (SHIP-756). */}
			<CommandPalette
				projects={offered}
				reading={projects.isPending}
				current={current}
				awaited={projects.isPending ? ref : undefined}
			/>
			<ShortcutHost />
			<NewProjectDialog />
			<AddFolderDialog />
			<MountDocsDialog />
			{filling === null && !filled ? null : (
				<Suspense fallback={null}>
					<NewIssueDialog />
				</Suspense>
			)}
			<SecretConfirmDialog />
			<LeaveQuestion />
			{opening === null && !opened ? null : (
				<Suspense fallback={null}>
					<OpenIn />
				</Suspense>
			)}
		</div>
	);
}

const MAIN_ID = "content";

/** The first link of every page: past the sidebar to the main view. It shows only while it has focus. */
function SkipLink(): ReactElement {
	return (
		<a
			href={`#${MAIN_ID}`}
			data-skip-link=""
			onClick={(event) => {
				// The page's address says what is open, so it stays as it is.
				event.preventDefault();
				focusMain();
			}}
			className="sr-only rounded-sm border bg-popover px-3 py-1.5 font-medium text-sm shadow-popover outline-none focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-3 focus:py-1.5 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid"
		>
			Skip to content
		</a>
	);
}

/** `/`: Home across every project (SHIP-299.4), or the first-run screen when there is none. */
function HomeScreen(): ReactElement | null {
	const { data } = useQuery(projectsQuery);
	if (data === undefined) return null;
	if (data.projects.length === 0) return <FirstRun />;
	return <Home />;
}

/**
 * `/projects/$ref` and `/projects/$ref/issues/$issue`: the project's issues, with the named one open.
 * `/projects/$ref/backlog` and `/projects/$ref/blocked`, each with `/issues/$issue`: its Backlog and Blocked views
 * (SHIP-289.6), with the named issue open over the view.
 * `/projects/$ref/docs` and `/projects/$ref/docs/<stored path>`: its docs, with the named document open (SHIP-13.5).
 * `/projects/$ref/docs/links`: its broken and ambiguous document links (SHIP-330.3); no document's path is `links`.
 * `/projects/$ref/milestones` and `/projects/$ref/milestones/$milestone`: its milestones, or one (SHIP-282.11).
 * `/projects/$ref/epics` and `/projects/$ref/epics/$epic`: its epics, or one (ADR 0031).
 * `/projects/$ref/cycles` and `/projects/$ref/cycles/$cycle`: its cycles, or one (ADR 0031).
 * `/projects/$ref/releases` and `/projects/$ref/releases/$release`: its releases, or one (ADR 0031).
 * `/projects/$ref/views/$view`, with `/issues/$issue`: one of its saved views (ADR 0031), by ID or UID: its issues by
 * the view's query, sort and layout, with the named issue open over it.
 * `/projects/$ref/changelog`: its released and rolled-back releases, newest first (ADR 0031).
 * `/projects/$ref/overview`: where it lives, its repositories and mounts (SHIP-282.11).
 * `/projects/$ref/agents` and `/projects/$ref/executions/$execution`: its agents, and one execution's record (SHIP-314.1).
 * `/projects/$ref/activity`: what changed in it and who changed it (SHIP-314.3).
 */
function Project(): ReactElement | null {
	const { ref } = projectRoute.useParams();
	const {
		issue,
		_splat,
		milestone,
		epic,
		cycle,
		release,
		execution,
		view: saved,
	} = useParams({
		strict: false,
	});
	const links = useRouterState({
		select: (state) => state.matches.some((match) => match.routeId === docLinksRoute.id),
	});
	const view = useRouterState({
		select: (
			state,
		):
			| "docs"
			| "milestones"
			| "epics"
			| "cycles"
			| "releases"
			| "changelog"
			| "overview"
			| "agents"
			| "activity"
			| "execution"
			| "saved"
			| IssueScope => {
			const ids = state.matches.map((match) => match.routeId);
			if (ids.includes(projectAgentsRoute.id)) return "agents";
			if (ids.includes(projectActivityRoute.id)) return "activity";
			if (ids.includes(executionRoute.id)) return "execution";
			if (ids.includes(docsRoute.id) || ids.includes(docRoute.id) || ids.includes(docLinksRoute.id))
				return "docs";
			if (ids.includes(milestonesRoute.id) || ids.includes(milestoneRoute.id)) return "milestones";
			if (ids.includes(epicsRoute.id) || ids.includes(epicRoute.id)) return "epics";
			if (ids.includes(cyclesRoute.id) || ids.includes(cycleRoute.id)) return "cycles";
			if (ids.includes(releasesRoute.id) || ids.includes(releaseRoute.id)) return "releases";
			if (ids.includes(changelogRoute.id)) return "changelog";
			if (ids.includes(savedViewRoute.id) || ids.includes(savedViewIssueRoute.id)) return "saved";
			if (ids.includes(overviewRoute.id)) return "overview";
			if (ids.includes(backlogRoute.id) || ids.includes(backlogIssueRoute.id)) return "backlog";
			if (ids.includes(blockedRoute.id) || ids.includes(blockedIssueRoute.id)) return "blocked";
			return "all";
		},
	});
	const { data } = useQuery(projectsQuery);
	const issueView = useIssueView();
	if (data === undefined) return null;
	const project = findProject(data.projects, ref);
	if (project === undefined) {
		return (
			<>
				<ViewHeader trail={["Workspace"]} title="No such project" />
				<div className="px-6 py-6 text-muted-foreground">
					No registered project is called {ref}.{" "}
					<Link to="/projects" className="text-foreground underline underline-offset-4">
						Go to your projects
					</Link>
				</div>
			</>
		);
	}
	if (view === "milestones") {
		return <ProjectMilestones key={project.uid} project={project} milestone={milestone ?? null} />;
	}
	if (view === "epics") {
		return <ProjectEpics key={project.uid} project={project} epic={epic ?? null} />;
	}
	if (view === "cycles") {
		return <ProjectCycles key={project.uid} project={project} cycle={cycle ?? null} />;
	}
	if (view === "releases") {
		return <ProjectReleases key={project.uid} project={project} release={release ?? null} />;
	}
	if (view === "changelog") return <ProjectChangelog key={project.uid} project={project} />;
	if (view === "overview") return <ProjectOverview key={project.uid} project={project} />;
	if (view === "agents") return <AgentsView key={project.uid} project={project} />;
	if (view === "activity") return <ProjectActivity project={project} />;
	if (view === "execution") {
		return (
			<ExecutionPage
				key={`${project.uid} ${execution}`}
				project={project}
				execution={execution ?? ""}
			/>
		);
	}
	if (view === "docs") {
		return (
			<ProjectDocs
				key={project.uid}
				project={project}
				path={links || _splat === undefined || _splat === "" ? null : _splat}
				links={links}
			/>
		);
	}
	// Each view is a list of its own: its selection, scroll and quick create start afresh.
	if (view === "saved") {
		return (
			<ProjectIssues
				key={`${project.uid} saved ${saved ?? ""}`}
				project={project}
				scope="all"
				savedView={saved ?? ""}
				openRef={issue}
				view={issueView}
			/>
		);
	}
	return (
		<ProjectIssues
			key={`${project.uid} ${view}`}
			project={project}
			scope={view}
			openRef={issue}
			view={issueView}
		/>
	);
}

/** A project's Activity, with its filters from the URL (SHIP-314.3). */
function ProjectActivity({ project }: { project: ProjectListItem }): ReactElement {
	const params = useSearch({ strict: false, select: activityParams });
	return <ActivityView key={project.uid} project={project} params={params} />;
}

/** `/activity?who=&kind=`: every project's activity (SHIP-314.3). */
function WorkspaceActivity(): ReactElement {
	return <ActivityView project={null} params={activityRoute.useSearch()} />;
}

/** `/inbox?tab=&for=`: the inbox (SHIP-333.3). */
function InboxScreen(): ReactElement {
	return <InboxView params={inboxRoute.useSearch()} />;
}

/** `/search?q=&project=`: the search view (SHIP-13.6). */
function SearchScreen(): ReactElement {
	return <SearchView params={searchRoute.useSearch()} />;
}

function Problem({ message }: { message: string }): ReactElement {
	return (
		<div role="alert" className="px-6 py-6">
			<p className="font-medium">ShipFR couldn't load your projects.</p>
			<p className="text-muted-foreground">{message}</p>
		</div>
	);
}

const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({
	component: Shell,
	notFoundComponent: () => <Navigate to="/" replace />,
});

const homeRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/",
	component: HomeScreen,
	loader: () => preloadAll(Home.preload(), FirstRun.preload()),
});

/** `/my-work`: the issues assigned to or claimed by you, across every project (SHIP-299.4). */
const myWorkRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/my-work",
	component: () => <MyWork />,
	loader: MyWork.preload,
});

/** `/inbox?tab=&for=`: the requests to people and the plans to review, across every project (SHIP-333.3). */
const inboxRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/inbox",
	validateSearch: inboxParams,
	component: InboxScreen,
	loader: InboxView.preload,
});

/** `/agents`: every agent at work across the projects, and what ended lately (SHIP-314.1). */
const agentsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/agents",
	component: () => <AgentsView project={null} />,
	loader: AgentsView.preload,
});

/** `/activity`: what changed and who changed it across every project (SHIP-314.3). */
const activityRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/activity",
	validateSearch: activityParams,
	component: WorkspaceActivity,
	loader: ActivityView.preload,
});

/** `/projects`: every registered project with its health, and registering a new one (SHIP-299.3). */
const projectsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/projects",
	component: () => <Projects />,
	loader: Projects.preload,
});

/** `/settings`: the workspace's settings, and the list of every project's (ADR 0034). */
const settingsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/settings",
	component: () => <SettingsView projectRef={null} />,
	loader: SettingsView.preload,
});

/** `/settings/projects/$ref`: one project's settings, by its key in any case or its UID (ADR 0034). */
const projectSettingsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/settings/projects/$ref",
	component: ProjectSettingsScreen,
	loader: SettingsView.preload,
});

function ProjectSettingsScreen(): ReactElement {
	const { ref } = projectSettingsRoute.useParams();
	return <SettingsView projectRef={ref} />;
}

/**
 * Whether the navigation under way is the page's first: the address it was loaded at (`shipfr open`, a bookmark, a
 * reload). Cleared once that navigation resolves.
 */
let arriving = true;

// The issues' filter and sort (SHIP-289.5, `view.ts`) are this route's search values, so its issues keep them.
const projectRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/projects/$ref",
	validateSearch: viewParams,
	// A page loaded at a project's plain address (`shipfr open` after a restart, on a new port) goes back to where this
	// browser was in it (SHIP-337.12), before its list shows. Any other address is a link that wins.
	beforeLoad: async ({ location, params, context, preload }) => {
		if (preload || !arriving || !isProjectAddress(location.pathname, location.searchStr)) return;
		arriving = false;
		let projects: readonly ProjectListItem[];
		try {
			projects = (await context.queryClient.ensureQueryData(projectsQuery)).projects;
		} catch {
			// The page says why it can't read the projects; there is nothing to recover then.
			return;
		}
		const project = findProject(projects, params.ref);
		const target = project === undefined ? null : recoveredTarget(readRecentViews(), project);
		if (target === null || target.href === `${location.pathname}${location.searchStr}`) return;
		throw redirect({ href: target.href, state: target.state, replace: true });
	},
	component: Project,
	// While that waits for the projects, the page's frame is drawn, its keys with it. Only on arrival (`onResolved`):
	// later, the view you leave stays until the next is ready.
	pendingComponent: () => null,
	pendingMs: 0,
});

// The project's page draws the open issue itself, so the list stays mounted as issues open and close.
const projectIndexRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "/",
	component: () => null,
	loader: ({ preload, params, context }) => issuesLoad(preload, params.ref, context),
});

const searchRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/search",
	validateSearch: searchParams,
	component: SearchScreen,
	loader: SearchView.preload,
});

const issueRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "issues/$issue",
	component: () => null,
	// The list's chunk and the open issue's.
	loader: ({ preload, params, context }) =>
		preloadAll(issuesLoad(preload, params.ref, context), preloadOpenIssue()),
});

const docsRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "docs",
	component: () => null,
	loader: ProjectDocs.preload,
});

// The project's broken and ambiguous links (SHIP-330.3). A document's path ends in .md or .markdown, so none is this.
const docLinksRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "docs/links",
	component: () => null,
	loader: ProjectDocs.preload,
});

// The stored path, `/`-separated, each segment URL-encoded (the URL contract shared with search, SHIP-13.6).
const docRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "docs/$",
	component: () => null,
	loader: ProjectDocs.preload,
});

const milestonesRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "milestones",
	component: () => null,
	loader: ProjectMilestones.preload,
});

const milestoneRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "milestones/$milestone",
	component: () => null,
	loader: ProjectMilestones.preload,
});

const epicsRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "epics",
	component: () => null,
	loader: ProjectEpics.preload,
});

const epicRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "epics/$epic",
	component: () => null,
	loader: ProjectEpics.preload,
});

const cyclesRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "cycles",
	component: () => null,
	loader: ProjectCycles.preload,
});

const cycleRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "cycles/$cycle",
	component: () => null,
	loader: ProjectCycles.preload,
});

const releasesRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "releases",
	component: () => null,
	loader: ProjectReleases.preload,
});

const releaseRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "releases/$release",
	component: () => null,
	loader: ProjectReleases.preload,
});

const changelogRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "changelog",
	component: () => null,
	loader: ProjectChangelog.preload,
});

// The Backlog and Blocked views (SHIP-289.6), each with the issues opened over it.
const backlogRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "backlog",
	component: () => null,
	loader: ({ preload, params, context }) => issuesLoad(preload, params.ref, context),
});

const backlogIssueRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "backlog/issues/$issue",
	component: () => null,
	// The list's chunk and the open issue's.
	loader: ({ preload, params, context }) =>
		preloadAll(issuesLoad(preload, params.ref, context), preloadOpenIssue()),
});

const blockedRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "blocked",
	component: () => null,
	loader: ({ preload, params, context }) => issuesLoad(preload, params.ref, context),
});

const blockedIssueRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "blocked/issues/$issue",
	component: () => null,
	// The list's chunk and the open issue's.
	loader: ({ preload, params, context }) =>
		preloadAll(issuesLoad(preload, params.ref, context), preloadOpenIssue()),
});

// A saved view (ADR 0031), with the issues opened over it.
const savedViewRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "views/$view",
	component: () => null,
	loader: ({ preload, params, context }) => issuesLoad(preload, params.ref, context),
});

const savedViewIssueRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "views/$view/issues/$issue",
	component: () => null,
	// The list's chunk and the open issue's.
	loader: ({ preload, params, context }) =>
		preloadAll(issuesLoad(preload, params.ref, context), preloadOpenIssue()),
});

const overviewRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "overview",
	component: () => null,
	loader: ProjectOverview.preload,
});

const projectAgentsRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "agents",
	component: () => null,
	loader: AgentsView.preload,
});

// Its filters are this route's search values, as the workspace page's are.
const projectActivityRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "activity",
	validateSearch: activityParams,
	component: () => null,
	loader: ActivityView.preload,
});

// One execution's record, by its ID (`ATL-44-e1`) or UID.
const executionRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "executions/$execution",
	component: () => null,
	loader: ExecutionPage.preload,
});

export function createAppRouter(queryClient: QueryClient) {
	// Whether the navigation under way goes between a project's list and its issues, where the list keeps its own
	// scroll (`keepsListMounted`), or to a document's section or within a document, which the document page scrolls
	// itself (`docPageScrolls`): the router restores scroll positions on every other navigation.
	let keepsScroll = false;
	const router = createRouter({
		routeTree: rootRoute.addChildren([
			homeRoute,
			myWorkRoute,
			inboxRoute,
			agentsRoute,
			activityRoute,
			projectsRoute,
			settingsRoute,
			projectSettingsRoute,
			searchRoute,
			projectRoute.addChildren([
				projectIndexRoute,
				issueRoute,
				docsRoute,
				docLinksRoute,
				docRoute,
				milestonesRoute,
				milestoneRoute,
				epicsRoute,
				epicRoute,
				cyclesRoute,
				cycleRoute,
				releasesRoute,
				releaseRoute,
				changelogRoute,
				overviewRoute,
				backlogRoute,
				backlogIssueRoute,
				blockedRoute,
				blockedIssueRoute,
				savedViewRoute,
				savedViewIssueRoute,
				projectAgentsRoute,
				projectActivityRoute,
				executionRoute,
			]),
		]),
		context: { queryClient },
		defaultPreload: "intent",
		// Search values stay the plain text in the URL (`?q=ATL-42`), never JSON.
		...plainSearch,
		scrollRestoration: () => !keepsScroll,
	});
	router.subscribe("onResolved", () => {
		arriving = false;
		projectRoute.update({ pendingMs: Number.POSITIVE_INFINITY });
	});
	router.subscribe("onBeforeLoad", ({ fromLocation, toLocation }) => {
		keepsScroll =
			(fromLocation !== undefined &&
				keepsListMounted(fromLocation.pathname, toLocation.pathname)) ||
			docPageScrolls(fromLocation?.pathname, toLocation);
	});
	return router;
}

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof createAppRouter>;
	}
	/**
	 * A history entry that a project's list opened says so (`opensFromList`), and one that recovered where you were
	 * says which list (`recent-views.ts`). One opened from another list keeps that list's issues (`issue-walk.ts`).
	 */
	interface HistoryState extends FromList, Recovered, Walked {}
}
