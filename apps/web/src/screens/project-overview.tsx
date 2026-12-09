import type {
	DocMount,
	IssueListItem,
	MilestoneSummary,
	ProjectListItem,
	ProjectRepository,
} from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, Flag, FolderGit2, House, Link2Off, UserRound } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { issuesQuery, milestonesQuery, projectQuery } from "../api.ts";
import { CopyCommand } from "../components/copy-command.tsx";
import { EMPTY_LINK, EmptyButtons, EmptyState } from "../components/empty-state.tsx";
import { Markdown } from "../components/markdown.tsx";
import { MilestoneProgressBar } from "../components/milestone-progress.tsx";
import { MountAction, UnmountButton } from "../components/mount-docs.tsx";
import { Problems } from "../components/problems.tsx";
import { StatusIcon } from "../components/status-icon.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import { useIssueRefs } from "../issue-refs.ts";
import { fileName, fullTime, relativeTime } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useDelayed, useNow } from "../lib/hooks.ts";
import { milestoneRef } from "../milestones.ts";
import {
	openGoals,
	recentProgress,
	type StatusCounts,
	statusCounts,
	statusLinks,
} from "../overview.ts";
import { issueCountLabel, LOCATION_LABEL, projectName, projectRef, STATE_LABEL } from "../state.ts";
import { StatesContext, viewStates } from "../statuses.ts";

/** A link in the overview's rows and counts: no chrome until hovered or focused. */
const ROW_LINK =
	"outline-none transition-colors duration-100 ease-out hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring";

/**
 * A project's overview (SHIP-282.11, SHIP-299.5): where it is heading and how it is going (its open milestones, its
 * issues' counts by state with blocked and claimed, and its recent progress), then where it lives (the home or its own
 * folder, ADR 0016), the code repositories it binds with this machine's checkout of each, its doc mounts, and its
 * descriptor's text as Markdown. Reads only the project, its milestones and its issue list. Live: every change in the
 * project (a move, a new milestone, a bind) reads them again.
 */
export function ProjectOverview({ project }: { project: ProjectListItem }): ReactElement {
	const name = projectName(project);
	const ref = projectRef(project);
	const query = useQuery(projectQuery(project.uid));
	const slow = useDelayed(query.isPending, 150);
	const detail = query.data;
	const issueRefs = useIssueRefs(detail?.overview ?? "", project.uid);
	const state = STATE_LABEL[project.state];
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<ViewHeader trail={[name, "Overview"]} title={name}>
				{project.key === null ? null : (
					<span className="font-mono text-muted-foreground text-sm">{project.key}</span>
				)}
				{state === null ? null : <span className="text-destructive text-sm">{state}</span>}
			</ViewHeader>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto flex max-w-[880px] flex-col gap-8 px-8 pt-6 pb-12">
					<Problems diagnostics={project.diagnostics} />
					{detail?.description == null ? null : (
						<p className="text-[15px] leading-6">{detail.description}</p>
					)}
					<Goals project={project} />
					<ProjectStatus project={project} />
					<Section title="Where it lives">
						<dl className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-6 gap-y-3 text-sm">
							<dt className="text-muted-foreground">Location</dt>
							<dd data-project-location={project.location} className="flex items-center gap-2">
								{project.location === "home" ? (
									<House
										className="size-4 text-muted-foreground"
										strokeWidth={1.5}
										aria-hidden="true"
									/>
								) : (
									<FolderGit2
										className="size-4 text-muted-foreground"
										strokeWidth={1.5}
										aria-hidden="true"
									/>
								)}
								{LOCATION_LABEL[project.location]}
							</dd>
							<dt className="text-muted-foreground">Folder</dt>
							<dd className="break-all font-mono text-[13px]">{project.path}</dd>
							{project.git === null ? null : (
								<>
									<dt className="text-muted-foreground">Branch</dt>
									<dd className="font-mono text-[13px]">
										{project.git.home_branch.replace(/^refs\/heads\//, "")}
									</dd>
								</>
							)}
							<dt className="text-muted-foreground">Issues</dt>
							<dd>
								<Link
									to="/projects/$ref"
									params={{ ref }}
									className="underline-offset-4 hover:underline"
								>
									{issueCountLabel(project.issue_count)}
								</Link>
							</dd>
							<dt className="text-muted-foreground">Added</dt>
							<dd>
								<time dateTime={project.added_at}>{fullTime(project.added_at)}</time>
							</dd>
						</dl>
					</Section>
					{query.isError ? (
						<div role="alert">
							<p className="font-medium">ShipFR couldn't read {name}'s descriptor.</p>
							<p className="text-muted-foreground">{query.error.message}</p>
						</div>
					) : detail === undefined ? (
						slow ? (
							<div className="flex flex-col gap-2" aria-hidden="true">
								<span className="h-3 w-3/4 rounded-sm bg-muted" />
								<span className="h-3 w-1/2 rounded-sm bg-muted" />
							</div>
						) : null
					) : (
						<>
							<Section title="Repositories" count={detail.repositories?.length ?? 0}>
								<Repositories repositories={detail.repositories ?? []} projectRef={ref} />
							</Section>
							<Section title="Doc mounts" count={detail.documentation.length}>
								<Mounts mounts={detail.documentation} project={project} />
							</Section>
							{detail.overview === null || detail.overview.trim() === "" ? null : (
								<Section title="About">
									<Markdown text={detail.overview} issueRefs={issueRefs} />
								</Section>
							)}
							<p className="text-muted-foreground text-xs">
								<span className="font-mono">{detail.descriptor.file}</span>
								{detail.descriptor.revision === null ? null : (
									<>
										{" · "}
										<span className="font-mono" title={detail.descriptor.revision}>
											{detail.descriptor.revision.replace(/^sha256:/, "").slice(0, 12)}
										</span>
									</>
								)}
							</p>
						</>
					)}
				</div>
			</div>
		</div>
	);
}

function Section({
	title,
	count,
	children,
}: {
	title: string;
	count?: number;
	children: ReactNode;
}): ReactElement {
	const id = `overview-${title.toLowerCase().replace(/[^a-z]+/g, "-")}`;
	return (
		<section aria-labelledby={id} data-overview-section={id} className="flex flex-col gap-3">
			<h2 id={id} className="flex items-center gap-2 border-b pb-2 font-semibold text-sm">
				{title}
				{count === undefined ? null : (
					<span className="font-normal text-muted-foreground tabular-nums">{count}</span>
				)}
			</h2>
			{children}
		</section>
	);
}

/**
 * The code repositories the project binds (ADR 0016): each by its key, its remote and the folder it covers, with this
 * machine's checkout, or that this machine has none and how to bind one.
 */
function Repositories({
	repositories,
	projectRef: ref,
}: {
	repositories: readonly ProjectRepository[];
	projectRef: string;
}): ReactElement {
	if (repositories.length === 0) {
		return (
			<EmptyState
				name="overview-repositories"
				variant="section"
				title="No repositories bound"
				sentence="Bind one from inside its checkout, so agents working there reach this project."
			>
				<CopyCommand command={`shipfr project bind --project ${ref}`} />
			</EmptyState>
		);
	}
	return (
		<ul data-repositories="" className="flex flex-col">
			{repositories.map((repository) => (
				<li
					key={repository.key}
					data-repository={repository.key}
					className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-6 gap-y-1 border-b border-border/60 py-3 text-sm last:border-b-0"
				>
					<span className="font-medium font-mono text-[13px]">{repository.key}</span>
					<span className="flex min-w-0 flex-col gap-1">
						<span
							className={cn("break-all", repository.remote === null && "text-muted-foreground")}
						>
							{repository.remote ?? "No remote recorded"}
							{repository.path_base === null ? null : (
								<span className="ml-2 font-mono text-[12px] text-muted-foreground">
									/{repository.path_base}
								</span>
							)}
						</span>
						{repository.local === null ? (
							<span
								data-repository-local=""
								className="flex items-center gap-1.5 text-muted-foreground text-xs"
							>
								<Link2Off className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
								Not bound on this machine
							</span>
						) : (
							<span
								data-repository-local={repository.local.path}
								className="break-all font-mono text-[12px] text-muted-foreground"
								title={repository.local.common_dir}
							>
								{repository.local.path}
							</span>
						)}
					</span>
				</li>
			))}
		</ul>
	);
}

/**
 * The project's doc mounts, each with Unmount (on this machine, ADR 0034), and Mount a folder beneath them; with none,
 * an empty state whose step is mounting one.
 */
function Mounts({
	mounts,
	project,
}: {
	mounts: readonly DocMount[];
	project: ProjectListItem;
}): ReactElement {
	const ref = projectRef(project);
	if (mounts.length === 0) {
		return (
			<EmptyState
				name="overview-mounts"
				variant="section"
				title="No docs mounted"
				sentence="Mount a folder to read its Markdown in Docs; nothing is copied or changed."
			>
				<EmptyButtons>
					<MountAction project={project} variant="outline" size="sm" />
				</EmptyButtons>
			</EmptyState>
		);
	}
	return (
		<div className="flex flex-col items-start gap-3">
			<ul data-mounts="" className="flex flex-col self-stretch text-sm">
				{mounts.map((mount) => (
					<li
						key={mount.key}
						className="grid grid-cols-[140px_minmax(0,1fr)_auto] items-center gap-x-6 border-b border-border/60 py-2 last:border-b-0"
					>
						<span className="font-mono text-[13px]">{mount.key}</span>
						<Link
							to="/projects/$ref/docs"
							params={{ ref }}
							className="truncate font-mono text-[13px] text-muted-foreground underline-offset-4 hover:underline"
						>
							{mount.path}
						</Link>
						<span className="flex items-center gap-2 text-muted-foreground text-xs">
							{mount.editable === false ? "Read-only" : "Writable"}
							<UnmountButton project={project} mount={mount} />
						</span>
					</li>
				))}
			</ul>
			<MountAction project={project} variant="outline" size="sm" />
		</div>
	);
}

/** What a section shows while its read is out: nothing for the first 150 ms, then two quiet lines. */
function Waiting({ pending }: { pending: boolean }): ReactElement | null {
	const slow = useDelayed(pending, 150);
	if (!slow) return null;
	return (
		<div className="flex flex-col gap-2" aria-hidden="true">
			<span className="h-3 w-3/4 rounded-sm bg-muted" />
			<span className="h-3 w-1/2 rounded-sm bg-muted" />
		</div>
	);
}

function Failed({ what, message }: { what: string; message: string }): ReactElement {
	return (
		<div role="alert" className="text-sm">
			<p className="font-medium">ShipFR couldn't read {what}.</p>
			<p className="text-muted-foreground">{message}</p>
		</div>
	);
}

/**
 * Goals (SHIP-299.5): the project's milestones not marked done, in order, each with its progress and due date and
 * opening its page; or, plainly, that there are none, with the command that makes one.
 */
function Goals({ project }: { project: ProjectListItem }): ReactElement {
	const ref = projectRef(project);
	const list = useQuery(milestonesQuery(project.uid));
	const milestones = list.data?.milestones;
	const goals = milestones === undefined ? undefined : openGoals(milestones);
	return (
		<Section title="Goals" {...(goals === undefined ? {} : { count: goals.length })}>
			{list.isError ? (
				<Failed what="the milestones" message={list.error.message} />
			) : milestones === undefined || goals === undefined ? (
				<Waiting pending={list.isPending} />
			) : goals.length === 0 ? (
				<EmptyState
					name="overview-goals"
					data-goals-empty=""
					variant="section"
					title={milestones.length === 0 ? "No milestones yet" : "No open milestones"}
					sentence={
						milestones.length === 0
							? "A milestone groups issues toward one outcome and shows how far they are."
							: `All ${milestones.length} are marked done; a new one shows here.`
					}
				>
					<CopyCommand
						command={`shipfr milestone create --title "First release" --project ${ref}`}
					/>
				</EmptyState>
			) : (
				<ul data-goals="" className="flex flex-col">
					{goals.map((goal) => (
						<li key={goal.file} className="border-b border-border/60 last:border-b-0">
							<GoalRow goal={goal} projectRef={ref} />
						</li>
					))}
				</ul>
			)}
		</Section>
	);
}

const GOAL_GRID =
	"grid h-10 grid-cols-[16px_48px_minmax(0,1fr)_168px_112px] items-center gap-x-3 px-2 text-sm max-lg:grid-cols-[16px_48px_minmax(0,1fr)_120px]";

function GoalRow({
	goal,
	projectRef: ref,
}: {
	goal: MilestoneSummary;
	projectRef: string;
}): ReactElement {
	const target = milestoneRef(goal);
	const troubled = goal.diagnostics.some((d) => d.severity !== "note");
	const cells = (
		<>
			<Flag className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
			<span className="truncate font-mono text-muted-foreground text-xs">{goal.id ?? "-"}</span>
			<span className="flex min-w-0 items-center gap-2">
				<span className={cn("truncate", goal.title === null && "text-muted-foreground")}>
					{goal.title ?? fileName(goal.file)}
				</span>
				{troubled ? (
					<span
						className="flex shrink-0 items-center text-status-progress"
						title={goal.diagnostics.map((d) => d.message).join("\n")}
					>
						<AlertTriangle className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
						<span className="sr-only">Has problems</span>
					</span>
				) : null}
			</span>
			<MilestoneProgressBar progress={goal.progress} />
			<span
				data-goal-due={goal.due ?? ""}
				className="whitespace-nowrap text-right font-mono text-muted-foreground text-xs tabular-nums max-lg:hidden"
			>
				{goal.due === null ? "No due date" : `Due ${goal.due}`}
			</span>
		</>
	);
	if (target === null) {
		return (
			<div data-goal="" className={GOAL_GRID}>
				{cells}
			</div>
		);
	}
	return (
		<Link
			to="/projects/$ref/milestones/$milestone"
			params={{ ref, milestone: target }}
			data-goal={target}
			className={cn(GOAL_GRID, ROW_LINK, "rounded-sm")}
		>
			{cells}
		</Link>
	);
}

/**
 * Status and Recent progress (SHIP-299.5), from the project's issue list: the count in each state, blocked and claimed,
 * each opening the list filtered to it; then the issues done last and the other latest changes, each opening its issue.
 */
function ProjectStatus({ project }: { project: ProjectListItem }): ReactElement {
	const ref = projectRef(project);
	const list = useQuery(issuesQuery(project.uid));
	const now = useNow(30_000);
	const data = list.data;
	const failed = list.isError ? <Failed what="the issues" message={list.error.message} /> : null;
	if (data === undefined) {
		return (
			<>
				<Section title="Status">{failed ?? <Waiting pending={list.isPending} />}</Section>
				<Section title="Recent progress">{failed ?? <Waiting pending={list.isPending} />}</Section>
			</>
		);
	}
	const counts = statusCounts(data, now);
	const progress = recentProgress(data);
	return (
		<StatesContext.Provider value={viewStates(data.states)}>
			<Section title="Status" count={counts.total}>
				<StatusCountLinks counts={counts} projectRef={ref} />
			</Section>
			<Section title="Recent progress">
				{progress.doneTotal + progress.changedTotal === 0 ? (
					<EmptyState
						name="overview-progress"
						data-progress-empty=""
						variant="section"
						title="No issues yet"
						sentence="Each issue moved to Done, and every other change, shows here as it happens."
					>
						<EmptyButtons>
							<Link to="/projects/$ref" params={{ ref }} className={EMPTY_LINK}>
								Go to Issues
							</Link>
						</EmptyButtons>
					</EmptyState>
				) : (
					<div className="flex flex-col gap-4">
						<ProgressList
							kind="done"
							title="Done lately"
							issues={progress.done}
							more={progress.doneTotal - progress.done.length}
							empty="Nothing is done yet."
							projectRef={ref}
							now={now}
						/>
						<ProgressList
							kind="changed"
							title="Other changes"
							issues={progress.changed}
							more={progress.changedTotal - progress.changed.length}
							empty="No other changes."
							projectRef={ref}
							now={now}
						/>
					</div>
				)}
			</Section>
		</StatesContext.Provider>
	);
}

/** The counts as links: each state in workflow order, then blocked and claimed; unreadable statuses only as words. */
function StatusCountLinks({
	counts,
	projectRef: ref,
}: {
	counts: StatusCounts;
	projectRef: string;
}): ReactElement {
	const link = cn(ROW_LINK, "flex h-8 items-center gap-2 rounded-md px-2 text-sm");
	const number = (n: number) => (
		<span data-count="" className="font-medium tabular-nums">
			{n}
		</span>
	);
	return (
		<div className="flex flex-col gap-2">
			<ul data-status-counts="" className="-mx-2 flex flex-wrap items-center gap-x-2 gap-y-1">
				{counts.states.map((state) => {
					const to = statusLinks.state(state.slug);
					return (
						<li key={state.slug}>
							<Link
								to={to.to}
								params={{ ref }}
								search={to.search}
								data-status-count={state.slug}
								className={cn(link, state.count === 0 && "text-muted-foreground")}
							>
								<StatusIcon status={state.slug} />
								<span className={cn(state.count > 0 && "text-muted-foreground")}>
									{state.label}
								</span>
								{number(state.count)}
							</Link>
						</li>
					);
				})}
				<li aria-hidden="true" className="mx-1 h-4 w-px bg-border" />
				<li>
					<Link
						to={statusLinks.blocked.to}
						params={{ ref }}
						search={statusLinks.blocked.search}
						data-status-count="blocked"
						className={cn(link, counts.blocked === 0 && "text-muted-foreground")}
					>
						<Flag
							className={cn(
								"size-4",
								counts.blocked > 0 ? "text-destructive" : "text-muted-foreground",
							)}
							strokeWidth={1.5}
							aria-hidden="true"
						/>
						<span className={cn(counts.blocked > 0 && "text-muted-foreground")}>Blocked</span>
						{number(counts.blocked)}
					</Link>
				</li>
				<li>
					<Link
						to={statusLinks.claimed.to}
						params={{ ref }}
						search={statusLinks.claimed.search}
						data-status-count="claimed"
						className={cn(link, counts.claimed === 0 && "text-muted-foreground")}
					>
						<UserRound
							className="size-4 text-muted-foreground"
							strokeWidth={1.5}
							aria-hidden="true"
						/>
						<span className={cn(counts.claimed > 0 && "text-muted-foreground")}>Claimed</span>
						{number(counts.claimed)}
					</Link>
				</li>
			</ul>
			{counts.unreadable === 0 ? null : (
				<p
					data-status-unreadable=""
					className="flex items-center gap-1.5 text-status-progress text-xs"
				>
					<AlertTriangle className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
					{counts.unreadable === 1
						? "1 issue has a status ShipFR can't read; the list shows it under every state."
						: `${counts.unreadable} issues have a status ShipFR can't read; the list shows them under every state.`}
				</p>
			)}
		</div>
	);
}

/** One part of Recent progress: its issues newest first, each opening its issue, and how many more there are. */
function ProgressList({
	kind,
	title,
	issues,
	more,
	empty,
	projectRef: ref,
	now,
}: {
	kind: "done" | "changed";
	title: string;
	issues: readonly IssueListItem[];
	more: number;
	empty: string;
	projectRef: string;
	now: number;
}): ReactElement {
	const id = `overview-progress-${kind}`;
	return (
		<div data-progress={kind} className="flex flex-col gap-1">
			<h3 id={id} className="font-medium text-muted-foreground text-xs">
				{title}
			</h3>
			{issues.length === 0 ? (
				<p className="text-muted-foreground text-sm">{empty}</p>
			) : (
				<ul aria-labelledby={id} className="-mx-2 flex flex-col">
					{issues.map((issue) => {
						const target = issue.id ?? issue.uid;
						const cells = (
							<>
								<StatusIcon status={issue.status} blocked={issue.blocked} />
								<span className="w-20 shrink-0 truncate font-mono text-muted-foreground text-xs tabular-nums">
									{issue.id ?? ""}
								</span>
								<span
									className={cn(
										"min-w-0 flex-1 truncate",
										issue.title === null && "text-muted-foreground",
									)}
								>
									{issue.title ?? fileName(issue.file)}
								</span>
								<span className="w-16 shrink-0 text-right text-muted-foreground text-xs tabular-nums">
									{issue.updated_at === null ? null : (
										<time dateTime={issue.updated_at} title={fullTime(issue.updated_at)}>
											{relativeTime(issue.updated_at, now)}
										</time>
									)}
								</span>
							</>
						);
						const row = "flex h-9 items-center gap-3 rounded-sm px-2 text-sm";
						return (
							<li key={issue.uid ?? issue.file}>
								{target === null ? (
									<div className={row}>{cells}</div>
								) : (
									<Link
										to="/projects/$ref/issues/$issue"
										params={{ ref, issue: target }}
										data-progress-row={target}
										className={cn(row, ROW_LINK)}
									>
										{cells}
									</Link>
								)}
							</li>
						);
					})}
				</ul>
			)}
			{more <= 0 ? null : (
				<p className="text-muted-foreground text-xs">
					{more} more {kind === "done" ? "done" : "changed"} before these
				</p>
			)}
		</div>
	);
}
