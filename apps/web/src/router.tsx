import { type QueryClient, useQuery } from "@tanstack/react-query";
import {
	createRootRouteWithContext,
	createRoute,
	createRouter,
	Link,
	Navigate,
	Outlet,
	useParams,
	useRouterState,
	useSearch,
} from "@tanstack/react-router";
import type { ReactElement } from "react";
import { projectsQuery } from "./api.ts";
import { Sidebar } from "./components/sidebar.tsx";
import { StatusBar } from "./components/status-bar.tsx";
import { ViewHeader } from "./components/view-header.tsx";
import { type FromList, issueViewFromCookie, keepsListMounted } from "./issue-view.ts";
import { useLive } from "./live.ts";
import { FirstRun } from "./screens/first-run.tsx";
import { ProjectDocs } from "./screens/project-docs.tsx";
import { ProjectIssues } from "./screens/project-issues.tsx";
import { SearchView } from "./screens/search.tsx";
import { SignedOut } from "./screens/signed-out.tsx";
import { plainSearch, searchParams } from "./search.ts";
import { accessOf, findProject, projectRef } from "./state.ts";

/** The frame of wireframe 01: sidebar, main view and status bar; or the signed-out page in its place. */
function Shell(): ReactElement {
	const projects = useQuery(projectsQuery);
	const live = useLive();
	const params = useParams({ strict: false });
	const searchProject = useSearch({ strict: false, select: (search) => search.project });
	const access = projects.isError ? accessOf(projects.error) : null;
	if (live.ended !== null) return <SignedOut reason={live.ended} />;
	if (access === "signed-out" || access === "unreachable") return <SignedOut reason={access} />;
	const list = projects.data?.projects;
	// The project in view: the one the URL is in, or the one the search view is scoped to.
	const ref = params.ref ?? searchProject;
	const current = list !== undefined && ref !== undefined ? findProject(list, ref) : undefined;
	return (
		<div className="flex h-dvh flex-col">
			<div className="flex min-h-0 flex-1">
				<Sidebar projects={list} current={current} />
				<main className="flex min-w-0 flex-1 flex-col">
					{projects.isError ? (
						<Problem message={projects.error.message} />
					) : list === undefined ? null : (
						<Outlet />
					)}
				</main>
			</div>
			<StatusBar connection={live.connection} projects={list?.length} />
		</div>
	);
}

/** `/`: the first project, or the first-run screen when there is none. */
function Home(): ReactElement | null {
	const { data } = useQuery(projectsQuery);
	const first = data?.projects[0];
	if (data === undefined) return null;
	if (first === undefined) return <FirstRun />;
	return <Navigate to="/projects/$ref" params={{ ref: projectRef(first) }} replace />;
}

/**
 * `/projects/$ref` and `/projects/$ref/issues/$issue`: the project's issues, with the named one open.
 * `/projects/$ref/docs` and `/projects/$ref/docs/<stored path>`: its docs, with the named document open (SHIP-13.5).
 */
function Project(): ReactElement | null {
	const { ref } = projectRoute.useParams();
	const { issue, _splat } = useParams({ strict: false });
	const inDocs = useRouterState({
		select: (state) =>
			state.matches.some(
				(match) => match.routeId === docsRoute.id || match.routeId === docRoute.id,
			),
	});
	const { data } = useQuery(projectsQuery);
	if (data === undefined) return null;
	const project = findProject(data.projects, ref);
	if (project === undefined) {
		return (
			<>
				<ViewHeader trail={["Workspace", ref]} title="No such project" />
				<div className="px-6 py-6 text-muted-foreground">
					No registered project is called {ref}.{" "}
					<Link to="/" className="text-foreground underline underline-offset-4">
						Go to your projects
					</Link>
				</div>
			</>
		);
	}
	if (inDocs) {
		return (
			<ProjectDocs
				key={project.uid}
				project={project}
				path={_splat === undefined || _splat === "" ? null : _splat}
			/>
		);
	}
	return (
		<ProjectIssues
			key={project.uid}
			project={project}
			openRef={issue}
			view={issueViewFromCookie(document.cookie)}
		/>
	);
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

const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: Home });

const projectRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/projects/$ref",
	component: Project,
});

// The project's page draws the open issue itself, so the list stays mounted as issues open and close.
const projectIndexRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "/",
	component: () => null,
});

const searchRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/search",
	validateSearch: searchParams,
	component: SearchScreen,
});

const issueRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "issues/$issue",
	component: () => null,
});

const docsRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "docs",
	component: () => null,
});

// The stored path, `/`-separated, each segment URL-encoded (the URL contract shared with search, SHIP-13.6).
const docRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "docs/$",
	component: () => null,
});

export function createAppRouter(queryClient: QueryClient) {
	// Whether the navigation under way goes between a project's list and its issues, where the list keeps its own
	// scroll (`keepsListMounted`): the router restores scroll positions on every other navigation.
	let listKeepsScroll = false;
	const router = createRouter({
		routeTree: rootRoute.addChildren([
			homeRoute,
			searchRoute,
			projectRoute.addChildren([projectIndexRoute, issueRoute, docsRoute, docRoute]),
		]),
		context: { queryClient },
		defaultPreload: "intent",
		// Search values stay the plain text in the URL (`?q=ATL-42`), never JSON.
		...plainSearch,
		scrollRestoration: () => !listKeepsScroll,
	});
	router.subscribe("onBeforeLoad", ({ fromLocation, toLocation }) => {
		listKeepsScroll =
			fromLocation !== undefined && keepsListMounted(fromLocation.pathname, toLocation.pathname);
	});
	return router;
}

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof createAppRouter>;
	}
	/** A history entry that a project's list opened says so (`opensFromList`). */
	interface HistoryState extends FromList {}
}
