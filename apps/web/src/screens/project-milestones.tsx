import type {
	IssueSummary,
	MilestoneDetail,
	MilestoneStatus,
	MilestoneSummary,
	ProjectSummary,
} from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, ChevronRight } from "lucide-react";
import { type ReactElement, useEffect, useId, useMemo, useRef, useState } from "react";
import { milestoneQuery, milestonesQuery } from "../api.ts";
import { CopyCommand } from "../components/copy-command.tsx";
import { EmptyState } from "../components/empty-state.tsx";
import { type HintSpec, KeyHints } from "../components/key-hints.tsx";
import { Markdown } from "../components/markdown.tsx";
import { CurrentMark, MilestoneIcon } from "../components/milestone-mark.tsx";
import { MilestoneMoveMenu } from "../components/milestone-move-menu.tsx";
import { MilestoneProgressBar } from "../components/milestone-progress.tsx";
import { OrderNotice } from "../components/order-notice.tsx";
import { PriorityIcon } from "../components/priority-icon.tsx";
import { Problems } from "../components/problems.tsx";
import { DropLine, dropLine, useRowDrag } from "../components/row-drag.tsx";
import { StatusIcon } from "../components/status-icon.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import { useIssueRefs } from "../issue-refs.ts";
import { fileName, fullTime, groupIssues } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useDelayed } from "../lib/hooks.ts";
import {
	byWork,
	doneWithOpen,
	milestonePercent,
	milestoneProgressText,
	milestoneRef,
} from "../milestones.ts";
import { keyTarget, movedText, placeInGroup } from "../order.ts";
import { rankRef, useMilestoneRanking } from "../ranking.ts";
import { useShortcuts } from "../shortcuts.ts";
import { ApiError, isArchived, projectName, projectRef } from "../state.ts";
import { StatesContext, viewStates } from "../statuses.ts";

/** The page's title in the browser while a milestone is open, and once it closes. */
const APP_TITLE = "ShipFR";

/**
 * A project's milestones (ADR 0017, SHIP-282.11): each with its status, progress and due date, opening its page; or,
 * with `milestone`, that one with its issues by state. Live: an issue change moves the progress, and a milestone file
 * changed by ShipFR or outside it (`project.edited` with `fields: ["milestones"]`) reads them again.
 */
export function ProjectMilestones({
	project,
	milestone,
}: {
	project: ProjectSummary;
	/** The milestone the URL names; null on `/projects/$ref/milestones`. */
	milestone: string | null;
}): ReactElement {
	return milestone === null ? (
		<MilestoneList project={project} />
	) : (
		<MilestonePage key={milestone} project={project} milestoneRef={milestone} />
	);
}

/**
 * One grid for both parts, sized by the list's own width (DESIGN.md, Smaller windows): the due date goes first; then, at
 * a phone's width, the ID, and the status and progress go on a second line, so the title keeps the row's width.
 */
const GRID =
	"grid grid-cols-[20px_16px_minmax(0,1fr)_56px_168px_72px_88px] items-center gap-x-3 pr-14 pl-6 @max-[820px]:grid-cols-[20px_16px_minmax(0,1fr)_56px_120px_72px] @max-[560px]:grid-cols-[16px_16px_64px_minmax(0,1fr)] @max-[560px]:gap-x-2 @max-[560px]:pr-12 @max-[560px]:pl-4";
const WIDE_ONLY = "@max-[820px]:hidden";
const NOT_NARROW = "@max-[560px]:hidden";

/** Done milestones start closed when there are more than this, while any are open. */
const DONE_SHOWN = 5;

function MilestoneList({ project }: { project: ProjectSummary }): ReactElement {
	const ref = projectRef(project);
	const name = projectName(project);
	const list = useQuery(milestonesQuery(project.uid));
	const slow = useDelayed(list.isPending, 150);
	const milestones = list.data?.milestones;
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<ViewHeader trail={[name, "Milestones"]} title="Milestones">
				{milestones === undefined ? null : (
					<span className="text-muted-foreground text-sm tabular-nums">{milestones.length}</span>
				)}
			</ViewHeader>
			{list.isError ? (
				<div role="alert" className="px-6 py-6">
					<p className="font-medium">ShipFR couldn't list the milestones of {name}.</p>
					<p className="text-muted-foreground">{list.error.message}</p>
				</div>
			) : milestones === undefined ? (
				slow ? (
					<RowsSkeleton />
				) : null
			) : milestones.length === 0 ? (
				<EmptyState
					name="milestones"
					title="No milestones yet"
					sentence={`A milestone groups issues of ${name} toward one outcome, and shows how far they are.`}
				>
					<CopyCommand
						command={`shipfr milestone create --title "First release" --project ${ref}`}
					/>
				</EmptyState>
			) : (
				<MilestoneOrder
					milestones={milestones}
					projectUid={project.uid}
					project={ref}
					writable={project.state === "ok" && !isArchived(project)}
				/>
			)}
		</div>
	);
}

/** What the drag, the keys and the announcements know a row by: its ID or UID, else its file. */
const rowKey = (milestone: MilestoneSummary): string => milestoneRef(milestone) ?? milestone.file;

/**
 * The order of work (SHIP-347.2): the open milestones first, numbered by their place, the current one marked, then the
 * done ones apart. An open one moves by a drag, by Alt and an arrow, or from its menu, as `milestone rank` would: the
 * list shows it at once, and goes back with the reason when it is refused.
 */
function MilestoneOrder({
	milestones,
	projectUid,
	project,
	writable,
}: {
	milestones: readonly MilestoneSummary[];
	projectUid: string;
	project: string;
	writable: boolean;
}): ReactElement {
	const { open, done, current } = byWork(milestones);
	const [showDone, setShowDone] = useState(done.length <= DONE_SHOWN || open.length === 0);
	const doneId = useId();
	const hintId = useId();
	const { move, notice, dismiss } = useMilestoneRanking(projectUid);
	/** The last move in words, for screen readers. */
	const [announcement, setAnnouncement] = useState("");
	// A failed move's notice speaks for it: the polite region no longer says it moved.
	useEffect(() => {
		if (notice !== null) setAnnouncement("");
	}, [notice]);

	const rows = useRef<HTMLOListElement>(null);
	/** Moves the open milestone `key` names to index `to` among the other open ones: the neighbours are the rows shown. */
	const reorder = (key: string, to: number): void => {
		const from = open.findIndex((milestone) => rowKey(milestone) === key);
		const row = open[from];
		const place = placeInGroup(open.map(rankRef), from, to);
		if (row === undefined || place === null) return;
		move(row, place);
		setAnnouncement(movedText(row.id ?? key, to + 1, open.length, "the order of work"));
	};
	/** A drop leaves focus on the row it moved, so the keys go on from there. */
	const drop = (key: string, to: number): void => {
		reorder(key, to);
		const item = [...(rows.current?.children ?? [])].find(
			(child) => child instanceof HTMLElement && child.dataset.row === key,
		);
		item?.querySelector("a")?.focus({ preventScroll: true });
	};
	const { drag, startDrag, swallowClick } = useRowDrag(
		"[data-milestone-list]",
		writable ? drop : undefined,
	);

	/** Alt and ↑ or ↓ move the focused milestone, with Shift to the top or bottom. */
	const reorderKey = (event: KeyboardEvent): boolean => {
		const item =
			event.target instanceof HTMLElement
				? event.target.closest<HTMLElement>("[data-milestone-open] > [data-row]")
				: null;
		const key = item?.dataset.row;
		if (!writable || key === undefined) return false;
		const from = open.findIndex((milestone) => rowKey(milestone) === key);
		// The keys do nothing on a file the row's menu isn't offered for.
		if (open[from]?.valid !== true) return true;
		const to = keyTarget(event.key, event.shiftKey, from, open.length);
		if (to !== null) {
			reorder(key, to);
			item?.scrollIntoView({ block: "nearest" });
		}
		return true;
	};
	useShortcuts({
		"order.up": reorderKey,
		"order.down": reorderKey,
		"order.top": reorderKey,
		"order.bottom": reorderKey,
	});

	const keys = open.map(rowKey);
	const movable = writable && open.length > 1;
	return (
		<>
			<p aria-live="polite" className="sr-only" data-order-announce="">
				{announcement}
			</p>
			{notice === null ? null : <OrderNotice message={notice} onDismiss={dismiss} />}
			<div
				data-milestone-list=""
				data-dragging={drag === null ? undefined : ""}
				onClickCapture={swallowClick}
				className={cn(
					"@container min-h-0 flex-1 overflow-y-auto pb-4",
					drag !== null && "cursor-grabbing",
				)}
			>
				<div
					className={cn(
						GRID,
						"sticky top-0 z-20 h-8 border-b bg-background text-muted-foreground text-xs",
						NOT_NARROW,
					)}
					aria-hidden="true"
				>
					<span className="text-right">#</span>
					<span />
					<span>Title</span>
					<span>ID</span>
					<span>Progress</span>
					<span>Status</span>
					<span className={cn("text-right", WIDE_ONLY)}>Due</span>
				</div>
				<section aria-label="Open milestones, in order">
					{open.length === 0 ? (
						<p data-no-open="" className="px-6 py-4 text-muted-foreground text-sm">
							No open milestones: all {done.length} are done.
						</p>
					) : (
						<ol ref={rows} data-milestone-open="">
							{open.map((milestone, index) => {
								const key = rowKey(milestone);
								const line = dropLine(drag, keys, index);
								const canMove = movable && milestone.valid;
								return (
									<li
										key={milestone.file}
										data-row={key}
										data-drop={line ?? undefined}
										onPointerDown={
											canMove
												? (event) => {
														if (event.target instanceof Element && event.target.closest("a"))
															startDrag(event, key);
													}
												: undefined
										}
										className={cn("relative", drag?.key === key && "opacity-50")}
									>
										<DropLine at={line} />
										<MilestoneRow
											milestone={milestone}
											project={project}
											place={index + 1}
											current={milestone === current}
											{...(canMove ? { describedBy: hintId } : {})}
										/>
										{canMove ? (
											<span className="absolute inset-y-0 right-4 flex items-center @max-[560px]:right-2">
												<MilestoneMoveMenu
													name={milestone.id ?? key}
													index={index}
													count={open.length}
													onMove={(to) => reorder(key, to)}
												/>
											</span>
										) : null}
									</li>
								);
							})}
						</ol>
					)}
				</section>
				{done.length === 0 ? null : (
					<section aria-label="Done milestones" className="mt-4">
						<h2 className="border-b">
							<button
								type="button"
								data-done-toggle=""
								aria-expanded={showDone}
								aria-controls={doneId}
								onClick={() => setShowDone((was) => !was)}
								className="flex h-9 w-full items-center gap-2 px-6 text-left font-medium text-sm outline-none hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring @max-[560px]:px-4"
							>
								<ChevronRight
									className={cn(
										"size-3.5 shrink-0 text-muted-foreground transition-transform duration-100",
										showDone && "rotate-90",
									)}
									strokeWidth={1.5}
									aria-hidden="true"
								/>
								Done
								<span className="font-normal text-muted-foreground tabular-nums">
									{done.length}
								</span>
							</button>
						</h2>
						<ol id={doneId} data-milestone-done="" hidden={!showDone}>
							{showDone
								? done.map((milestone) => (
										<li key={milestone.file}>
											<MilestoneRow milestone={milestone} project={project} />
										</li>
									))
								: null}
						</ol>
					</section>
				)}
			</div>
			<p id={hintId} className="sr-only" data-order-hint="">
				Alt with the up or down arrow moves the milestone in the order of work, with Shift to the
				top or bottom. Or drag it, or use its Move menu.
			</p>
			<KeyHints hints={movable ? MOVE_HINTS : HINTS} />
		</>
	);
}

const HINTS: readonly HintSpec[] = [
	{ id: "reference", ids: ["reference"], label: "Shortcuts", rank: 8, keep: true },
];
const MOVE_HINTS: readonly HintSpec[] = [
	{ id: "reorder", ids: ["order.up", "order.down"], label: "Reorder", rank: 2 },
	{ id: "ends", ids: ["order.top", "order.bottom"], label: "Top or bottom", rank: 1 },
	...HINTS,
];

function MilestoneRow({
	milestone,
	project,
	place,
	current = false,
	describedBy,
}: {
	milestone: MilestoneSummary;
	project: string;
	/** Its place among the open ones, from 1; a done one has none. */
	place?: number;
	current?: boolean;
	/** The hint that says how to move it. */
	describedBy?: string;
}): ReactElement {
	const target = milestoneRef(milestone);
	const troubled = milestone.diagnostics.some((d) => d.severity !== "note");
	const cells = (
		<>
			<span
				data-milestone-place={place ?? ""}
				className={cn(
					"text-right text-xs tabular-nums",
					current ? "font-medium text-foreground" : "text-muted-foreground",
				)}
			>
				{place ?? ""}
			</span>
			<MilestoneIcon status={milestone.status} current={current} />
			<span className="flex min-w-0 items-center gap-2 @max-[560px]:col-span-2">
				<span
					className={cn(
						"truncate @max-[560px]:whitespace-normal",
						milestone.title === null && "text-muted-foreground",
						current && "font-medium",
					)}
				>
					{milestone.title ?? fileName(milestone.file)}
				</span>
				{troubled ? (
					<span
						className="flex shrink-0 items-center text-status-progress"
						title={milestone.diagnostics.map((d) => d.message).join("\n")}
					>
						<AlertTriangle className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
						<span className="sr-only">Has problems</span>
					</span>
				) : null}
			</span>
			<span className={cn("truncate font-mono text-muted-foreground text-xs", NOT_NARROW)}>
				{milestone.id ?? "-"}
			</span>
			<MilestoneProgressBar
				progress={milestone.progress}
				className="@max-[560px]:col-start-4 @max-[560px]:row-start-2"
			/>
			<StatusText status={milestone.status} current={current} />
			<span
				className={cn("text-right font-mono text-muted-foreground text-xs tabular-nums", WIDE_ONLY)}
			>
				{milestone.due ?? ""}
			</span>
		</>
	);
	const row =
		"h-10 @max-[560px]:h-auto @max-[560px]:gap-y-1.5 @max-[560px]:py-2.5 border-b border-border/60 text-sm transition-colors duration-100 ease-out animate-in fade-in [animation-duration:150ms]";
	if (target === null) {
		return <div className={cn(GRID, row)}>{cells}</div>;
	}
	return (
		<Link
			to="/projects/$ref/milestones/$milestone"
			params={{ ref: project, milestone: target }}
			data-milestone-row={target}
			draggable={false}
			aria-describedby={describedBy}
			className={cn(
				GRID,
				row,
				"outline-none hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring",
			)}
		>
			{cells}
		</Link>
	);
}

function StatusText({
	status,
	current = false,
}: {
	status: MilestoneStatus | null;
	current?: boolean;
}): ReactElement {
	return (
		<span
			data-milestone-status={status ?? ""}
			className={cn(
				"text-xs @max-[560px]:col-start-3 @max-[560px]:row-start-2",
				status === "done" ? "text-status-done" : "text-muted-foreground",
			)}
		>
			{current ? (
				<CurrentMark />
			) : status === "done" ? (
				"Done"
			) : status === "open" ? (
				"Open"
			) : (
				"No status"
			)}
		</span>
	);
}

function RowsSkeleton(): ReactElement {
	return (
		<div className="flex flex-col gap-px px-6 pt-10" aria-hidden="true">
			{["a", "b", "c"].map((key) => (
				<div key={key} className="flex h-10 items-center gap-3">
					<span className="size-3.5 rounded-full bg-muted" />
					<span className="h-3 w-10 rounded-sm bg-muted" />
					<span className="h-3 flex-1 rounded-sm bg-muted motion-safe:animate-pulse" />
				</div>
			))}
		</div>
	);
}

/**
 * One milestone: its title, status, due date and progress (with the open count when it was marked done with open
 * issues), its body as Markdown, then its issues by state in workflow order, each opening its page. One that is gone
 * says so.
 */
function MilestonePage({
	project,
	milestoneRef: wanted,
}: {
	project: ProjectSummary;
	milestoneRef: string;
}): ReactElement {
	const ref = projectRef(project);
	const name = projectName(project);
	const query = useQuery(milestoneQuery(project.uid, wanted));
	const slow = useDelayed(query.isPending, 150);
	const gone =
		query.isError &&
		query.error instanceof ApiError &&
		query.error.error.code.startsWith("not_found");
	const shown = query.isError ? undefined : query.data;
	const milestone = shown?.milestone;
	const title = milestone?.title ?? null;
	const heading = milestone?.id ?? wanted;

	useEffect(() => {
		document.title = `${title === null ? heading : `${heading} ${title}`} · ${APP_TITLE}`;
		return () => {
			document.title = APP_TITLE;
		};
	}, [heading, title]);

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex h-12 shrink-0 items-center border-b px-6">
				<nav aria-label="Breadcrumb" className="min-w-0">
					<ol className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-sm">
						<li>{name}</li>
						<li className="flex items-center gap-1.5">
							<span aria-hidden="true">/</span>
							<Link
								to="/projects/$ref/milestones"
								params={{ ref }}
								className="rounded-sm transition-colors duration-100 ease-out hover:text-foreground"
							>
								Milestones
							</Link>
						</li>
						<li className="flex min-w-0 items-center gap-1.5">
							<span aria-hidden="true">/</span>
							<span aria-current="page" className="truncate font-mono text-[13px] text-foreground">
								{heading}
							</span>
						</li>
					</ol>
				</nav>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto">
				{gone ? (
					<p className="px-8 py-6 text-muted-foreground">
						{wanted} is no longer a milestone of {name}: it was deleted, or its ID changed.
					</p>
				) : query.isError ? (
					<div role="alert" className="px-8 py-6">
						<p className="font-medium">ShipFR couldn't read {wanted}.</p>
						<p className="text-muted-foreground">{query.error.message}</p>
					</div>
				) : shown === undefined || milestone === undefined ? (
					slow ? (
						<RowsSkeleton />
					) : null
				) : (
					<StatesContext.Provider value={viewStates(shown.states)}>
						<MilestoneContent
							milestone={milestone}
							issues={shown.issues}
							states={shown.states}
							project={ref}
							projectUid={project.uid}
						/>
					</StatesContext.Provider>
				)}
			</div>
		</div>
	);
}

function MilestoneContent({
	milestone,
	issues,
	states,
	project,
	projectUid,
}: {
	milestone: MilestoneDetail;
	issues: readonly IssueSummary[];
	states: Parameters<typeof groupIssues>[1];
	project: string;
	projectUid: string;
}): ReactElement {
	const groups = useMemo(() => groupIssues(issues, viewStates(states)), [issues, states]);
	const issueRefs = useIssueRefs(milestone.body ?? "", projectUid);
	const caveat = doneWithOpen(milestone);
	return (
		<article
			data-milestone-page={milestone.id ?? milestone.uid ?? milestone.file}
			className="mx-auto flex max-w-[960px] flex-col gap-5 px-8 pt-6 pb-12 animate-in fade-in [animation-duration:150ms]"
		>
			<header className="flex flex-col gap-3 border-b pb-5">
				<span className="flex items-center gap-2 font-mono text-muted-foreground text-xs">
					<MilestoneIcon status={milestone.status} />
					{milestone.id ?? fileName(milestone.file)}
				</span>
				<h1
					className={cn(
						"font-semibold text-xl leading-7",
						milestone.title === null && "text-muted-foreground",
					)}
				>
					{milestone.title ?? fileName(milestone.file)}
				</h1>
				<dl className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
					<div className="flex items-center gap-2">
						<dt className="text-muted-foreground">Status</dt>
						<dd>
							<StatusText status={milestone.status} />
						</dd>
					</div>
					{milestone.due === null ? null : (
						<div className="flex items-center gap-2">
							<dt className="text-muted-foreground">Due</dt>
							<dd className="font-mono text-[13px]">{milestone.due}</dd>
						</div>
					)}
					<div className="flex min-w-64 flex-1 items-center gap-2">
						<dt className="text-muted-foreground">Progress</dt>
						<dd className="flex min-w-0 flex-1 items-center gap-3">
							<MilestoneProgressBar progress={milestone.progress} className="max-w-56 flex-1" />
							<span className="text-muted-foreground text-xs">
								{milestonePercent(milestone.progress)}% ·{" "}
								{milestoneProgressText(milestone.progress)}
							</span>
						</dd>
					</div>
				</dl>
				{caveat === null ? null : (
					<p
						data-done-with-open=""
						className="flex items-center gap-1.5 text-sm text-status-progress"
					>
						<AlertTriangle className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
						{caveat}
					</p>
				)}
			</header>
			<Problems diagnostics={milestone.diagnostics} />
			{milestone.body === null || milestone.body.trim() === "" ? null : (
				<Markdown text={milestone.body} issueRefs={issueRefs} />
			)}
			<section aria-label="Issues" className="flex flex-col">
				{groups.length === 0 ? (
					<p className="text-muted-foreground">
						No issues are filed under this milestone yet.{" "}
						<span className="font-mono text-xs">
							shipfr issue edit &lt;ID&gt; --milestone {milestone.id ?? milestone.uid}
						</span>
					</p>
				) : (
					groups.map((group) => {
						const id = `milestone-group-${group.status ?? "none"}`;
						return (
							<section key={id} aria-labelledby={id} data-milestone-group={group.status ?? ""}>
								<h2 id={id} className="flex h-9 items-center gap-2 pt-2 font-medium text-sm">
									<StatusIcon status={group.status} />
									{group.label}
									<span className="font-normal text-muted-foreground tabular-nums">
										{group.issues.length}
									</span>
								</h2>
								<ul>
									{group.issues.map((issue) => (
										<li key={issue.file}>
											<IssueLine issue={issue} project={project} />
										</li>
									))}
								</ul>
							</section>
						);
					})
				)}
			</section>
			{milestone.updated_at === null ? null : (
				<p className="text-muted-foreground text-xs">
					<span className="font-mono">{milestone.file}</span> · changed{" "}
					<time dateTime={milestone.updated_at}>{fullTime(milestone.updated_at)}</time>
				</p>
			)}
		</article>
	);
}

/** An issue of the milestone: status, ID, title, priority and assignee, opening the issue's page. */
function IssueLine({ issue, project }: { issue: IssueSummary; project: string }): ReactElement {
	const content = (
		<>
			<StatusIcon status={issue.status} blocked={issue.blocked} />
			<span className="truncate font-mono text-muted-foreground text-xs">{issue.id ?? "-"}</span>
			<span className={cn("truncate", issue.title === null && "text-muted-foreground")}>
				{issue.title ?? fileName(issue.file)}
			</span>
			<PriorityIcon priority={issue.priority} />
			<span className={cn("truncate text-xs", issue.assignee === null && "text-muted-foreground")}>
				{issue.assignee ?? "Unassigned"}
			</span>
		</>
	);
	const grid =
		"grid h-9 grid-cols-[16px_88px_minmax(0,1fr)_16px_104px] items-center gap-x-3 rounded-sm border-b border-border/60 px-2 text-sm";
	const target = issue.id ?? issue.uid;
	if (target === null) return <div className={grid}>{content}</div>;
	return (
		<Link
			to="/projects/$ref/issues/$issue"
			params={{ ref: project, issue: target }}
			data-milestone-issue={target}
			className={cn(grid, "transition-colors duration-100 ease-out hover:bg-muted/60")}
		>
			{content}
		</Link>
	);
}
