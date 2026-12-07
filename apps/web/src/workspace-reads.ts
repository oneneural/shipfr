import type { ExecutionSummary, ProjectListItem } from "@shipfr/contracts";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import {
	endedExecutionsQuery,
	issuesQuery,
	liveExecutionsQuery,
	projectsQuery,
	readyQuery,
	requestsQuery,
} from "./api.ts";
import {
	type ProjectIssues,
	type ProjectReady,
	soonestExpiry,
	type UnavailableProject,
} from "./home.ts";
import type { ProjectRequests } from "./inbox.ts";
import { projectProblem } from "./projects.ts";
import { isArchived } from "./state.ts";

/**
 * The reads Home and My work make across every project (SHIP-299.4): each readable project's issue list (the same
 * query its own list uses, so the change events that keep that list live keep these too), and for Home its ready work
 * and ended executions. All in parallel; a project whose read fails is unavailable, never empty.
 */

/** Whether a project's issues are read: one whose descriptor ShipFR reads (a newer one's as far as it can). */
function readable(project: ProjectListItem): boolean {
	return project.state === "ok" || project.state === "read_only";
}

export interface AcrossProjects {
	/** The registered projects but the archived ones, in the registry's order; undefined until read. */
	readonly projects: readonly ProjectListItem[] | undefined;
	/** The readable projects' issue lists that have arrived, in the projects' order. */
	readonly lists: readonly ProjectIssues[];
	/** Projects ShipFR can't read: not ok in the registry (missing or invalid), or whose issues failed to read. */
	readonly unavailable: readonly UnavailableProject[];
	/** How many readable projects' issues are still on their way. */
	readonly pending: number;
	/** This browser's clock, moved on each minute and when the soonest live claim ends. */
	readonly now: number;
	/** Counts the leases that ended while the page was open (a lease's end makes no event). */
	readonly leasesEnded: number;
}

/** How often the clock moves on, for relative times and leases. */
const TICK_MS = 60_000;

export function useAcrossProjects(): AcrossProjects {
	const { data } = useQuery(projectsQuery);
	// Archived projects are left out, as the sidebar leaves them out (ADR 0013); the projects page lists them.
	const projects = useMemo(() => data?.projects.filter((project) => !isArchived(project)), [data]);
	const readableProjects = useMemo(() => (projects ?? []).filter(readable), [projects]);
	const issues = useQueries({
		queries: readableProjects.map((project) => issuesQuery(project.uid)),
	});
	const [now, setNow] = useState(() => Date.now());
	const [leasesEnded, setLeasesEnded] = useState(0);

	const lists: ProjectIssues[] = [];
	const unavailable: UnavailableProject[] = [];
	let pending = 0;
	for (const project of projects ?? []) {
		if (readable(project)) continue;
		unavailable.push({
			project,
			message: projectProblem(project)?.message ?? "ShipFR can't read it.",
		});
	}
	readableProjects.forEach((project, index) => {
		const read = issues[index];
		if (read === undefined) return;
		if (read.data !== undefined) lists.push({ project, list: read.data });
		else if (read.isError) {
			unavailable.push({ project, message: `Its issues can't be read: ${read.error.message}` });
		} else pending += 1;
	});

	// The clock moves on each minute, and at the end of the soonest live claim, so a lease that ends shows at once.
	const soonest = soonestExpiry(lists, now);
	// biome-ignore lint/correctness/useExhaustiveDependencies: each tick (`now`) arms the next one.
	useEffect(() => {
		const untilLease = soonest === null ? null : Math.max(0, soonest - Date.now()) + 50;
		const ends = untilLease !== null && untilLease <= TICK_MS;
		const timer = setTimeout(
			() => {
				setNow(Date.now());
				if (ends) setLeasesEnded((n) => n + 1);
			},
			ends ? untilLease : TICK_MS,
		);
		return () => clearTimeout(timer);
	}, [soonest, now]);

	return { projects, lists, unavailable, pending, now, leasesEnded };
}

/** Home's ready work and ended executions, for the readable projects. */
export function useHomeReads(
	projects: readonly ProjectListItem[] | undefined,
	leasesEnded: number,
): {
	readonly ready: readonly ProjectReady[];
	readonly executions: ReadonlyMap<string, readonly ExecutionSummary[]>;
	/** Projects whose ready work couldn't be read, with why. */
	readonly readyFailed: readonly UnavailableProject[];
	/** Projects whose ended executions couldn't be read, with why: their claims that ran out are unknown. */
	readonly executionsFailed: readonly UnavailableProject[];
	/** How many projects' ready work or executions are still on their way. */
	readonly pending: number;
} {
	const queryClient = useQueryClient();
	const readableProjects = useMemo(() => (projects ?? []).filter(readable), [projects]);
	const ready = useQueries({ queries: readableProjects.map((p) => readyQuery(p.uid)) });
	const ended = useQueries({ queries: readableProjects.map((p) => endedExecutionsQuery(p.uid)) });

	// A lease that ended makes no event: its execution's end is derived, so read the ended executions and ready work
	// (the issue is free again) once one has.
	useEffect(() => {
		if (leasesEnded === 0) return;
		void queryClient.invalidateQueries({
			predicate: ({ queryKey }) =>
				queryKey[0] === "project" && (queryKey[2] === "executions" || queryKey[2] === "ready"),
		});
	}, [leasesEnded, queryClient]);

	const rows: ProjectReady[] = [];
	const readyFailed: UnavailableProject[] = [];
	const executionsFailed: UnavailableProject[] = [];
	const executions = new Map<string, readonly ExecutionSummary[]>();
	let pending = 0;
	readableProjects.forEach((project, index) => {
		const list = ready[index];
		if (list?.data !== undefined) rows.push({ project, list: list.data });
		else if (list?.isError === true) readyFailed.push({ project, message: list.error.message });
		else pending += 1;
		const run = ended[index];
		if (run?.data !== undefined) executions.set(project.uid, run.data.executions);
		else if (run?.isError === true) executionsFailed.push({ project, message: run.error.message });
		else pending += 1;
	});
	return { ready: rows, executions, readyFailed, executionsFailed, pending };
}

/**
 * Every readable project's requests (ADR 0029), for the inbox and the sidebar's count (SHIP-333.3), and with
 * `executions` each project's live executions, to say where a pending request's asker is. Under each project's key,
 * so the change events keep them live.
 */
export function useRequestReads(
	projects: readonly ProjectListItem[] | undefined,
	executions: boolean,
): {
	readonly reads: readonly ProjectRequests[];
	/** Projects whose requests couldn't be read, with why. */
	readonly failed: readonly UnavailableProject[];
	/** How many projects' requests are still on their way. */
	readonly pending: number;
} {
	const readableProjects = useMemo(() => (projects ?? []).filter(readable), [projects]);
	const requests = useQueries({
		queries: readableProjects.map((project) => requestsQuery(project.uid)),
	});
	const live = useQueries({
		queries: readableProjects.map((project) => ({
			...liveExecutionsQuery(project.uid),
			enabled: executions,
		})),
	});
	const reads: ProjectRequests[] = [];
	const failed: UnavailableProject[] = [];
	let pending = 0;
	readableProjects.forEach((project, index) => {
		const read = requests[index];
		if (read?.data !== undefined) {
			const running = live[index]?.data?.executions;
			const states =
				running === undefined
					? undefined
					: new Map(
							running.flatMap((execution) =>
								execution.state === "running" || execution.state === "waiting"
									? [[execution.id, execution.state] as const]
									: [],
							),
						);
			reads.push({ project, list: read.data, live: states });
		} else if (read?.isError === true) failed.push({ project, message: read.error.message });
		else pending += 1;
	});
	return { reads, failed, pending };
}
