import type { ExecutionSummary, ProjectListItem, WorkflowState } from "@shipfr/contracts";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, ArrowRightLeft, Send } from "lucide-react";
import { type ReactElement, type ReactNode, useEffect, useMemo, useState } from "react";
import { type AgentRow, agentRows, quietFor, type RecentRow, recentRows } from "../agents.ts";
import { agentsQuery, endedExecutionsQuery, liveExecutionsQuery } from "../api.ts";
import {
	AgentDot,
	ExecutionMismatches,
	ExecutionOverlaps,
	ExecutionPlace,
	HeartbeatAgo,
	WaitingBadge,
} from "../components/agent-parts.tsx";
import { CopyCommand } from "../components/copy-command.tsx";
import { EmptyState } from "../components/empty-state.tsx";
import { ResetClaimsDialog } from "../components/reset-claims.tsx";
import { StatusIcon } from "../components/status-icon.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import { agentsLabel, fullTime, holderVia, relativeTime, shortTime } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useDelayed, useNow } from "../lib/hooks.ts";
import { HOLDS_SELECTED, type RowProps, useListKeys } from "../list-keys.ts";
import { projectName, projectRef } from "../state.ts";
import { StatesContext } from "../statuses.ts";
import { useAcrossProjects } from "../workspace-reads.ts";

/**
 * `/agents` and `/projects/$ref/agents` (SHIP-314.1, wireframe 05): each agent with a live claim, what it works on, how
 * long since it was last heard from, whether it waits on a person, its phase and latest word, and when its lease ends;
 * then the handoffs and submits that ended lately. Read-only, and live: the claims come from the projects' issue lists
 * and the work from their executions, all under each project's key, so the event stream keeps them current, and the
 * heartbeat ages move on each second in this browser. A lease that ends makes no event, so the clock reads the
 * executions again when one does.
 */
export function AgentsView({ project }: { project: ProjectListItem | null }): ReactElement | null {
	const across = useAcrossProjects();
	const queryClient = useQueryClient();
	const profiles = useQuery(agentsQuery).data?.agents;
	// The quiet mark and the lease ends move on with this clock; each age moves on by itself, each second.
	const now = useNow(5_000);
	const projects = useMemo(
		() =>
			(across.projects ?? []).filter(
				(each) =>
					(project === null || each.uid === project.uid) &&
					(each.state === "ok" || each.state === "read_only"),
			),
		[across.projects, project],
	);
	const live = useQueries({ queries: projects.map((each) => liveExecutionsQuery(each.uid)) });
	const ended = useQueries({ queries: projects.map((each) => endedExecutionsQuery(each.uid)) });
	useEffect(() => {
		if (across.leasesEnded === 0) return;
		void queryClient.invalidateQueries({
			predicate: ({ queryKey }) => queryKey[0] === "project" && queryKey[2] === "executions",
		});
	}, [across.leasesEnded, queryClient]);

	const liveBy = new Map<string, readonly ExecutionSummary[]>();
	const endedBy = new Map<string, readonly ExecutionSummary[]>();
	let pending = across.pending;
	projects.forEach((each, i) => {
		const run = live[i];
		if (run?.data !== undefined) liveBy.set(each.uid, run.data.executions);
		else if (run?.isError !== true) pending += 1;
		const done = ended[i];
		if (done?.data !== undefined) endedBy.set(each.uid, done.data.executions);
	});
	const lists = across.lists.filter(({ project: each }) => projects.includes(each));
	const rows = agentRows(
		lists,
		liveBy,
		(profiles ?? []).map((profile) => profile.name),
		Math.max(now, across.now),
	);
	const recent = recentRows(projects, endedBy);
	const unread = across.unavailable.filter(
		({ project: each }) => project === null || each.uid === project.uid,
	);
	const failed = projects.filter((_, i) => live[i]?.isError === true);
	// Rows wait for every read, so one never jumps into place as its execution arrives.
	const loading = useDelayed(pending > 0, 150);
	const [resetting, setResetting] = useState(false);
	const settled = pending === 0;
	const keys = useListKeys({
		page: `agents ${project?.uid ?? ""}`,
		keys: [
			...(settled ? rows.map((row) => `live ${row.key}`) : []),
			...recent.map((row) => `recent ${row.key}`),
		],
		// The live rows arrive together once everything is read: that takes no row away.
		shownBy: settled ? "all" : "recent",
	});
	if (across.projects === undefined) return null;

	return (
		<>
			<ViewHeader
				trail={[project === null ? "Workspace" : projectName(project)]}
				title={<span data-view-title="">Agents</span>}
				action={
					project === null ? null : (
						<button
							type="button"
							data-reset-claims-open=""
							title={`End every live claim in ${projectRef(project)}, as \`shipfr project reset-claims\` does`}
							onClick={() => setResetting(true)}
							className="flex h-7 items-center rounded-sm border px-2.5 text-sm outline-none transition-colors duration-100 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid"
						>
							Reset claims…
						</button>
					)
				}
			/>
			<div
				className="@container/agents min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-8"
				data-agents-view=""
			>
				<p className="text-muted-foreground text-sm" data-agents-count="">
					{settled ? agentsLabel(rows) : "Reading the agents…"}
				</p>
				<Problems
					unread={unread.map(({ project: each, message }) => ({ project: each, message }))}
					failed={failed}
				/>
				{!settled ? (
					loading ? (
						<Skeleton />
					) : null
				) : rows.length === 0 ? (
					<div className="mt-6">
						<EmptyState
							name="agents"
							data-agents-empty=""
							variant="section"
							title={`No agent holds a claim${project === null ? "" : ` in ${projectRef(project)}`}`}
							sentence="An agent shows here as it claims an issue, from the terminal or over MCP (issue_claim with start)."
						>
							<CopyCommand
								command={
									project === null
										? "shipfr issue claim <issue> --start"
										: `shipfr issue claim <issue> --start --project ${projectRef(project)}`
								}
							/>
						</EmptyState>
					</div>
				) : (
					<AgentTable
						rows={rows}
						now={Math.max(now, across.now)}
						showProject={project === null}
						rowOf={(row) => keys.row(`live ${row.key}`)}
					/>
				)}
				<Recent
					rows={recent}
					now={Math.max(now, across.now)}
					showProject={project === null}
					rowOf={(row) => keys.row(`recent ${row.key}`)}
				/>
			</div>
			{project === null ? null : (
				<ResetClaimsDialog project={project} open={resetting} onOpenChange={setResetting} />
			)}
		</>
	);
}

const GRID =
	"grid grid-cols-[minmax(8rem,1fr)_minmax(12rem,2fr)_8rem_minmax(10rem,1.5fr)] gap-x-4 @max-[900px]/agents:grid-cols-[minmax(8rem,1fr)_minmax(12rem,2fr)_minmax(10rem,1.5fr)] @max-[640px]/agents:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]";

/** The live claims, one row each: Agent, Current work, Last heartbeat, State (wireframe 05). */
function AgentTable({
	rows,
	now,
	showProject,
	rowOf,
}: {
	rows: readonly AgentRow[];
	now: number;
	showProject: boolean;
	rowOf: (row: AgentRow) => RowProps;
}): ReactElement {
	return (
		<div className="-mx-2 mt-4 border-t text-sm">
			<div
				aria-hidden="true"
				className={cn(GRID, "border-b px-2 py-2 font-medium text-muted-foreground text-xs")}
			>
				<span>Agent</span>
				<span>Current work</span>
				<span className="@max-[900px]/agents:hidden">Last heartbeat</span>
				<span className="@max-[640px]/agents:hidden">State</span>
			</div>
			<ul aria-label="Agents at work">
				{rows.map((row) => (
					<AgentLine
						key={row.key}
						row={row}
						now={now}
						showProject={showProject}
						keys={rowOf(row)}
					/>
				))}
			</ul>
		</div>
	);
}

function AgentLine({
	row,
	now,
	showProject,
	keys,
}: {
	row: AgentRow;
	now: number;
	showProject: boolean;
	keys: RowProps;
}): ReactElement {
	const { issue, claim, execution, project } = row;
	const ref = projectRef(project);
	const id = issue.id ?? issue.file;
	const state = row.waiting
		? "waiting"
		: row.quiet
			? "quiet"
			: execution === null
				? "claimed"
				: "running";
	return (
		<li
			data-agent-row={id}
			data-agent-state={state}
			className={cn(GRID, HOLDS_SELECTED, "border-b px-2 py-3 align-top")}
		>
			<div className="flex min-w-0 flex-col gap-0.5">
				<span className="flex min-w-0 items-center gap-2">
					<AgentDot quiet={row.quiet} />
					<span className="truncate font-medium font-mono" data-agent-name="">
						{claim.actor}
					</span>
				</span>
				<span className="truncate pl-3.5 text-muted-foreground text-xs" title={holderVia(claim)}>
					{claim.agent ?? claim.via}
				</span>
			</div>
			<div className="flex min-w-0 flex-col gap-0.5">
				<span className="truncate font-mono text-muted-foreground text-xs">
					{showProject ? `${projectName(project)} / ` : ""}
					{id}
				</span>
				<StatesContext.Provider value={row.states}>
					<Link
						to="/projects/$ref/issues/$issue"
						params={{ ref, issue: id }}
						data-agent-issue=""
						{...keys}
						className="flex min-w-0 items-center gap-1.5 rounded-sm font-medium outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid"
					>
						<StatusIcon status={issue.status} blocked={issue.blocked} className="shrink-0" />
						<span className="truncate">{issue.title ?? id}</span>
						<span className="sr-only">, {stateLabel(row.states, issue.status)}</span>
					</Link>
				</StatesContext.Provider>
				{execution?.latest == null ? null : (
					<p className="line-clamp-2 text-muted-foreground" data-agent-latest="">
						{execution.latest.text}
					</p>
				)}
				{execution === null ? null : (
					<ExecutionPlace runner={execution.runner} workspace={execution.workspace} />
				)}
				{execution === null ? null : <ExecutionOverlaps overlaps={execution.overlaps} />}
				{execution === null ? null : <ExecutionMismatches diagnostics={execution.diagnostics} />}
				<span
					className="text-muted-foreground text-xs"
					title={fullTime(claim.expires_at)}
					data-claim-expires=""
				>
					Claim until {shortTime(claim.expires_at)}
					{execution === null ? null : (
						<>
							{" · "}
							<Link
								to="/projects/$ref/executions/$execution"
								params={{ ref, execution: execution.id }}
								data-agent-record=""
								className="rounded-sm underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid"
							>
								{execution.id}
							</Link>
						</>
					)}
				</span>
			</div>
			<div className="pt-0.5 text-muted-foreground @max-[900px]/agents:hidden">
				<HeartbeatAgo iso={row.heartbeat} />
			</div>
			<div className="flex min-w-0 flex-col items-start gap-1 @max-[640px]/agents:col-span-2">
				<span className="hidden text-muted-foreground @max-[900px]/agents:inline">
					<HeartbeatAgo iso={row.heartbeat} />
				</span>
				{row.waiting ? (
					<>
						<WaitingBadge />
						{row.question === null ? null : (
							<p className="line-clamp-3 font-medium" data-agent-question="">
								{row.question}
							</p>
						)}
					</>
				) : row.quiet ? (
					<span
						className="text-status-progress"
						title="A heartbeat shows only that the agent called"
					>
						{quietFor(row.heartbeat, now)}
					</span>
				) : execution === null ? (
					<span className="text-muted-foreground">Claimed, no execution</span>
				) : (
					<span>Running</span>
				)}
				{execution?.phase == null ? null : (
					<span className="text-muted-foreground text-xs" data-agent-phase="">
						Phase: {execution.phase}
					</span>
				)}
			</div>
		</li>
	);
}

/** The handoffs and submits that ended lately, newest first. */
function Recent({
	rows,
	now,
	showProject,
	rowOf,
}: {
	rows: readonly RecentRow[];
	now: number;
	showProject: boolean;
	rowOf: (row: RecentRow) => RowProps;
}): ReactElement | null {
	if (rows.length === 0) return null;
	return (
		<section className="mt-10" aria-labelledby="agents-recent">
			<h2 id="agents-recent" className="font-medium text-sm">
				Recent handoffs and submissions
			</h2>
			<ul className="-mx-2 mt-2 border-t text-sm">
				{rows.map((row) => (
					<RecentLine
						key={row.key}
						row={row}
						now={now}
						showProject={showProject}
						keys={rowOf(row)}
					/>
				))}
			</ul>
		</section>
	);
}

function RecentLine({
	row,
	now,
	showProject,
	keys,
}: {
	row: RecentRow;
	now: number;
	showProject: boolean;
	keys: RowProps;
}): ReactElement {
	const { execution, project } = row;
	const ref = projectRef(project);
	const Icon = row.kind === "submitted" ? Send : ArrowRightLeft;
	return (
		<li
			data-recent={execution.id}
			data-recent-kind={row.kind}
			className={cn("flex items-start gap-3 border-b px-2 py-2.5", HOLDS_SELECTED)}
		>
			<Icon
				className="mt-0.5 size-4 shrink-0 text-muted-foreground"
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="flex min-w-0 items-baseline gap-2">
					<span className="shrink-0 font-medium">
						{row.kind === "submitted" ? "Submitted" : "Handed off"}
					</span>
					<span className="truncate text-muted-foreground">
						by <span className="font-mono">{execution.actor ?? "someone"}</span>
					</span>
				</span>
				<Link
					to="/projects/$ref/executions/$execution"
					params={{ ref, execution: execution.id }}
					data-recent-record=""
					{...keys}
					className="truncate rounded-sm font-mono text-muted-foreground text-xs underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid"
				>
					{showProject ? `${projectName(project)} / ` : ""}
					{execution.id}
				</Link>
				{execution.latest === null ? null : (
					<p className="line-clamp-2 text-muted-foreground">{execution.latest.text}</p>
				)}
				<ExecutionPlace runner={execution.runner} workspace={execution.workspace} />
				<ExecutionOverlaps overlaps={execution.overlaps} />
			</div>
			<span
				className="shrink-0 text-muted-foreground text-xs tabular-nums"
				title={fullTime(row.at)}
			>
				{relativeTime(row.at, now)}
			</span>
		</li>
	);
}

function Problems({
	unread,
	failed,
}: {
	unread: readonly { project: ProjectListItem; message: string }[];
	failed: readonly ProjectListItem[];
}): ReactElement | null {
	const lines: ReactNode[] = [
		...unread.map(({ project, message }) => (
			<li key={`u ${project.uid}`}>
				{projectName(project)}: {message}
			</li>
		)),
		...failed.map((project) => (
			<li key={`f ${project.uid}`}>{projectName(project)}: its executions can't be read.</li>
		)),
	];
	if (lines.length === 0) return null;
	return (
		<div
			role="note"
			data-unavailable=""
			className="mt-4 flex items-start gap-2 rounded-md border border-destructive/40 px-3 py-2 text-sm"
		>
			<AlertTriangle
				className="mt-0.5 size-4 shrink-0 text-destructive"
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<div>
				<p>Some agents may be missing:</p>
				<ul className="text-muted-foreground">{lines}</ul>
			</div>
		</div>
	);
}

function Skeleton(): ReactElement {
	return (
		<div
			className="mt-4 flex flex-col gap-3 border-t pt-3"
			aria-hidden="true"
			data-agents-loading=""
		>
			{[0, 1].map((n) => (
				<div key={n} className="flex gap-4">
					<span className="h-3 w-24 rounded-sm bg-muted" />
					<span className="h-3 w-1/3 rounded-sm bg-muted" />
					<span className="h-3 w-16 rounded-sm bg-muted" />
				</div>
			))}
		</div>
	);
}

function stateLabel(states: readonly WorkflowState[], status: string | null): string {
	if (status === null) return "no status";
	return states.find((state) => state.slug === status)?.label ?? status;
}
