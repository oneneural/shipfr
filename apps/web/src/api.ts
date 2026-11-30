import { createServiceClient, type ServiceClient } from "@shipfr/client";
import type { ProjectDetail, ProjectList } from "@shipfr/contracts";
import { queryOptions } from "@tanstack/react-query";
import { unwrap } from "./state.ts";

/**
 * The one way the app reaches ShipFR: the local service that served this page, with no token. The browser sends its
 * sign-in cookie, which only this page can (ADR 0007).
 */
export const service: ServiceClient = createServiceClient({ address: "" });

/** The web app has no folder of its own; a project is always named, so this only fills the scope. */
const NO_FOLDER = "/";

export const projectsQuery = queryOptions({
	queryKey: ["projects"],
	queryFn: (): Promise<ProjectList> => unwrap(service.listProjects()),
});

export const projectQuery = (ref: string) =>
	queryOptions({
		queryKey: ["project", ref],
		queryFn: (): Promise<ProjectDetail> =>
			unwrap(service.showProject({ cwd: NO_FOLDER, project: ref })),
	});
