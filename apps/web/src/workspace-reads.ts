import type {
	ExecutionSummary,
	IssueList,
	ProjectHome,
	ProjectListItem,
	ReadyList,
} from "@shipfr/contracts";
import { type UseQueryResult, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import {
	issuesQuery,
	liveExecutionsQuery,
	projectHomeQuery,
	projectsQuery,
	requestsQuery,
} from "./api.ts";
import {
	leaseEnded,
	type ProjectIssues,
	type ProjectReady,
	soonestExpiry,
	type UnavailableProject,
	untilTick,
} from "./home.ts";
import { liveStates, type ProjectRequests } from "./inbox.ts";
import { projectProblem } from "./projects.ts";
import { isArchived } from "./state.ts";

/**
 * The reads the workspace's pages make across every project (SHIP-299.4), in parallel: for My work, the inbox, the
 * agents and activity each readable project's issue list (the same query its own list uses, so the change events that
 * keep that list live keep these too); for Home, one read of each project (`projectHome`, SHIP-410.2), whose size follows the
 * open work. A project whose read fails is unavailable, never empty.
 */

/** Whether a project's issues are read: one whose descriptor ShipFR reads (a newer one's as far as it can). */
export function readable(project: ProjectListItem): boolean {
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

/** The registered projects but the archived ones, and those of them whose issues are read. */
function useOffered(): {
	readonly projects: readonly ProjectListItem[] | undefined;
	readonly readableProjects: readonly ProjectListItem[];
} {
	const { data } = useQuery(projectsQuery);
	// Archived projects are left out, as the sidebar leaves them out (ADR 0013); the projects page lists them.
	const projects = useMemo(() => data?.projects.filter((project) => !isArchived(project)), [data]);
	const readableProjects = useMemo(() => (projects ?? []).filter(readable), [projects]);
	return { projects, readableProjects };
}

/** What has arrived of one read per readable project, and what hasn't: the unreadable projects first, then the failed. */
function arrived<T>(
	projects: readonly ProjectListItem[] | undefined,
	readableProjects: readonly ProjectListItem[],
	results: readonly UseQueryResult<T>[],
): {
	readonly read: readonly { readonly project: ProjectListItem; readonly data: T }[];
	readonly unavailable: readonly UnavailableProject[];
	readonly pending: number;
} {
	const read: { project: ProjectListItem; data: T }[] = [];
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
		const result = results[index];
		if (result === undefined) return;
		if (result.data !== undefined) read.push({ project, data: result.data });
		else if (result.isError) {
			unavailable.push({ project, message: `Its issues can't be read: ${result.error.message}` });
		} else pending += 1;
	});
	return { read, unavailable, pending };
}

/** The clock moves on each minute, and at the end of the soonest live claim, so a lease that ends shows at once. */
function useLeaseClock(
	soonestEnd: (now: number) => number | null,
): Pick<AcrossProjects, "now" | "leasesEnded"> {
	const [now, setNow] = useState(() => Date.now());
	const [leasesEnded, setLeasesEnded] = useState(0);
	const soonest = soonestEnd(now);
	// biome-ignore lint/correctness/useExhaustiveDependencies: each tick (`now`) arms the next one.
	useEffect(() => {
		const timer = setTimeout(
			() => {
				const at = Date.now();
				setNow(at);
				if (leaseEnded(soonest, at)) setLeasesEnded((n) => n + 1);
			},
			untilTick(soonest, Date.now()),
		);
		return () => clearTimeout(timer);
	}, [soonest, now]);
	return { now, leasesEnded };
}

export function useAcrossProjects(): AcrossProjects {
	const { projects, readableProjects } = useOffered();
	const results: UseQueryResult<IssueList>[] = useQueries({
		queries: readableProjects.map((project) => issuesQuery(project.uid)),
	});
	const { read, unavailable, pending } = arrived(projects, readableProjects, results);
	const lists: ProjectIssues[] = read.map(({ project, data }) => ({ project, list: data }));
	const clock = useLeaseClock((now) => soonestExpiry(lists, now));
	return { projects, lists, unavailable, pending, ...clock };
}

export interface HomeReads extends Omit<AcrossProjects, "leasesEnded"> {
	/** How many issues of the projects read have a last change, those Home doesn't carry included. */
	readonly changedTotal: number;
	readonly ready: readonly ProjectReady[];
	/** Each project's open issues' ended executions, by project UID. */
	readonly executions: ReadonlyMap<string, readonly ExecutionSummary[]>;
	/** Projects whose ready work couldn't be judged, with why. */
	readonly readyFailed: readonly UnavailableProject[];
	/** Projects whose ended executions couldn't be read, with why: their claims that ran out are unknown. */
	readonly executionsFailed: readonly UnavailableProject[];
}

/** Everything Home shows of the readable projects, one read each. */
export function useHomeReads(): HomeReads {
	const queryClient = useQueryClient();
	const { projects, readableProjects } = useOffered();
	const results: UseQueryResult<ProjectHome>[] = useQueries({
		queries: readableProjects.map((project) => projectHomeQuery(project.uid)),
	});
	const { read, unavailable, pending } = arrived(projects, readableProjects, results);
	const lists: ProjectIssues[] = read.map(({ project, data }) => ({ project, list: data }));
	const { now, leasesEnded } = useLeaseClock((at) => soonestExpiry(lists, at));

	// A lease that ended makes no event: its execution's end is derived and its issue is free again, so read them once
	// one has.
	useEffect(() => {
		if (leasesEnded === 0) return;
		void queryClient.invalidateQueries({
			predicate: ({ queryKey }) => queryKey[0] === "project" && queryKey[2] === "home",
		});
	}, [leasesEnded, queryClient]);

	const ready: ProjectReady[] = [];
	const readyFailed: UnavailableProject[] = [];
	const executionsFailed: UnavailableProject[] = [];
	const executions = new Map<string, readonly ExecutionSummary[]>();
	let changedTotal = 0;
	for (const { project, data } of read) {
		changedTotal += data.changed_total;
		if (data.ready_error !== null) {
			readyFailed.push({ project, message: data.ready_error.message });
		}
		if (data.ready !== null) ready.push({ project, list: readyOf(data, data.ready) });
		if (data.ended_error !== null) {
			executionsFailed.push({ project, message: data.ended_error.message });
		}
		if (data.ended !== null) executions.set(project.uid, data.ended);
	}
	return {
		projects,
		lists,
		unavailable,
		pending,
		now,
		changedTotal,
		ready,
		executions,
		readyFailed,
		executionsFailed,
	};
}

function readyOf(
	{ states, ready_total }: ProjectHome,
	issues: ReadyList["issues"],
): ProjectReady["list"] {
	return { issues, ready: ready_total ?? issues.length, states };
}

/**
 * Every readable project's requests (ADR 0029), for the inbox and the sidebar's count (SHIP-333.3), and with
 * `executions` each project's live executions, to say where a pending request's asker is. Under each project's
 * `["requests", uid]` key, which the change events keep live (`invalidationsFor`).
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
			const states = running === undefined ? undefined : liveStates(running);
			reads.push({ project, list: read.data, live: states });
		} else if (read?.isError === true) failed.push({ project, message: read.error.message });
		else pending += 1;
	});
	return { reads, failed, pending };
}
