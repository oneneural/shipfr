import { type QueryClient, useQuery } from "@tanstack/react-query";
import {
	createRootRouteWithContext,
	createRoute,
	createRouter,
	Link,
	Navigate,
	Outlet,
	useParams,
} from "@tanstack/react-router";
import type { ReactElement } from "react";
import { projectsQuery } from "./api.ts";
import { Sidebar } from "./components/sidebar.tsx";
import { StatusBar } from "./components/status-bar.tsx";
import { ViewHeader } from "./components/view-header.tsx";
import { useLive } from "./live.ts";
import { FirstRun } from "./screens/first-run.tsx";
import { ProjectPage } from "./screens/project-page.tsx";
import { SignedOut } from "./screens/signed-out.tsx";
import { accessOf, findProject, projectRef } from "./state.ts";

/** The frame of wireframe 01: sidebar, main view and status bar; or the signed-out page in its place. */
function Shell(): ReactElement {
	const projects = useQuery(projectsQuery);
	const live = useLive();
	const params = useParams({ strict: false });
	const access = projects.isError ? accessOf(projects.error) : null;
	if (live.ended !== null) return <SignedOut reason={live.ended} />;
	if (access === "signed-out" || access === "unreachable") return <SignedOut reason={access} />;
	const list = projects.data?.projects;
	const current =
		list !== undefined && params.ref !== undefined ? findProject(list, params.ref) : undefined;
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

function Project(): ReactElement | null {
	const { ref } = projectRoute.useParams();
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
	return <ProjectPage key={project.uid} project={project} />;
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

export function createAppRouter(queryClient: QueryClient) {
	return createRouter({
		routeTree: rootRoute.addChildren([homeRoute, projectRoute]),
		context: { queryClient },
		defaultPreload: "intent",
		scrollRestoration: true,
	});
}

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof createAppRouter>;
	}
}
