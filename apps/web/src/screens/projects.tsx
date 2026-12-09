import type { ProjectListItem } from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { AlertTriangle, Archive, Folder, House, Plus } from "lucide-react";
import { type ReactElement, type RefObject, useEffect, useRef, useState } from "react";
import { issuesQuery, projectsQuery } from "../api.ts";
import { CopyCommand } from "../components/copy-command.tsx";
import { MachinePath } from "../components/machine-path.tsx";
import {
	type ArchiveState,
	ArchiveStatus,
	IDLE,
	ProjectActions,
} from "../components/project-actions.tsx";
import { Button } from "../components/ui/button.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import { fullTime, relativeTime } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { hasIssues, projectProblem, projectStats } from "../projects.ts";
import { openRecovered, recoverOnClick } from "../recent-views.ts";
import { keepFocus, newProject, useShortcuts } from "../shortcuts.ts";
import {
	isArchived,
	isHiddenPath,
	LOCATION_LABEL,
	PATH_HIDDEN,
	projectName,
	projectRef,
	STATE_LABEL,
} from "../state.ts";
import { FirstRun } from "./first-run.tsx";

/**
 * Name, health, location, open issues, last change. As the table narrows, columns go so it never scrolls sideways
 * (SHIP-299.6): the last change below 740 px, then the location below 630 px (the project's Overview shows where it lives).
 */
const GRID =
	"grid grid-cols-[minmax(12rem,1.4fr)_6.5rem_minmax(10rem,2fr)_4.5rem_6rem] @max-[740px]:grid-cols-[minmax(12rem,1.4fr)_6.5rem_minmax(10rem,2fr)_4.5rem] @max-[630px]:grid-cols-[minmax(10rem,1fr)_6.5rem_4.5rem] items-center gap-x-4 px-6";
/** The last change's cell and heading: gone below 740 px of table width. */
const UPDATED_CELL = "@max-[740px]:hidden";
/** The location's cell and heading: gone below 630 px of table width. */
const LOCATION_CELL = "@max-[630px]:hidden";

/** How far below the view a row's issues are read before it scrolls in. */
const AHEAD = "200px";

/**
 * `/projects` (SHIP-299.3): every registered project, in the order ShipFR lists them, with its key, name, health, where it
 * lives, its open issues and when one last changed. A project that isn't ok says what is wrong and how to fix it under
 * its row. J and K (or ↓ and ↑), Home and End move the selection, Enter opens it, and a click opens any. G then P comes
 * here from anywhere, as do the sidebar's Projects and the palette. With no project registered, the first-run screen.
 * Each row's actions menu (Tab from the selected row, or a click) archives or unarchives it (SHIP-301), saying under
 * the row why when it is refused.
 *
 * A row reads its project's issues (the list the sidebar and the project's page share) only once it comes near the
 * view, so a home with many projects opens at once; a project whose issues can't be read shows its health and says
 * so, and the rest of the page is unaffected.
 */
export function Projects(): ReactElement | null {
	const { data } = useQuery(projectsQuery);
	const router = useRouter();
	const [selected, setSelectedState] = useState(0);
	// The selection as the last key left it: keys pressed faster than React renders each move from the one before.
	const at = useRef(0);
	const setSelected = (index: number): void => {
		at.current = index;
		setSelectedState(index);
	};
	const rows = useRef<(HTMLAnchorElement | null)[]>([]);
	const scroller = useRef<HTMLDivElement>(null);
	const projects = data?.projects ?? [];
	const count = projects.length;

	// The selection stays on a project that is there as the list changes.
	useEffect(() => {
		if (selected >= count && count > 0) {
			at.current = count - 1;
			setSelectedState(count - 1);
		}
	}, [count, selected]);

	const select = (index: number): boolean => {
		if (count === 0) return false;
		const next = Math.max(0, Math.min(count - 1, index));
		setSelected(next);
		rows.current[next]?.focus();
		rows.current[next]?.scrollIntoView({ block: "nearest" });
		return true;
	};
	useShortcuts({
		"list.down": () => select(at.current + 1),
		"list.up": () => select(at.current - 1),
		"list.first": () => select(0),
		"list.last": () => select(count - 1),
		"list.open": (event) => {
			// Enter on a row's actions button opens its menu, not the project.
			if (
				event.target instanceof Element &&
				event.target.closest("[data-project-actions]") !== null
			) {
				return false;
			}
			const project = projects[at.current];
			if (project === undefined) return false;
			// Back where you were in it (SHIP-337.12), else its issues.
			void (
				openRecovered(router, project) ??
				router.navigate({ to: "/projects/$ref", params: { ref: projectRef(project) } })
			).then(keepFocus);
			return true;
		},
	});

	if (data === undefined) return null;
	if (count === 0) return <FirstRun />;
	return (
		<>
			<ViewHeader
				trail={["Workspace", "Projects"]}
				title={
					<span data-view-title="">
						Projects <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
					</span>
				}
			>
				<div className="flex-1" />
				<Button
					size="sm"
					variant="outline"
					onClick={() => newProject.set(true)}
					data-new-project-open=""
				>
					<Plus strokeWidth={1.5} aria-hidden="true" />
					New project
				</Button>
			</ViewHeader>
			<div ref={scroller} className="@container min-h-0 flex-1 overflow-y-auto" data-projects="">
				<div
					aria-hidden="true"
					className="sticky top-0 z-10 flex h-8 items-center border-b bg-background pr-3 text-muted-foreground text-xs"
				>
					<div className={cn(GRID, "min-w-0 flex-1")}>
						<span>Name</span>
						<span>Health</span>
						<span className={LOCATION_CELL}>Location</span>
						<span className="text-right">Open</span>
						<span className={cn("text-right", UPDATED_CELL)}>Updated</span>
					</div>
					{/* Over the rows' actions buttons. */}
					<span className="w-7 shrink-0" />
				</div>
				<ul aria-label="Projects">
					{projects.map((project, index) => (
						<ProjectRow
							key={project.uid}
							project={project}
							root={scroller}
							selected={index === selected}
							rowRef={(element) => {
								rows.current[index] = element;
							}}
							onFocus={() => setSelected(index)}
						/>
					))}
				</ul>
			</div>
		</>
	);
}

function ProjectRow({
	project,
	root,
	selected,
	rowRef,
	onFocus,
}: {
	project: ProjectListItem;
	/** The list's scrolling box, which a row comes near. */
	root: RefObject<HTMLElement | null>;
	selected: boolean;
	rowRef: (element: HTMLAnchorElement | null) => void;
	onFocus: () => void;
}): ReactElement {
	const item = useRef<HTMLLIElement>(null);
	const near = useNear(item, root);
	const readable = hasIssues(project);
	const issues = useQuery({ ...issuesQuery(project.uid), enabled: near && readable });
	const state = STATE_LABEL[project.state];
	const problem = projectProblem(project);
	const stats = issues.data === undefined ? null : projectStats(issues.data);
	const problemId = `project-problem-${project.uid}`;
	const [archiving, setArchiving] = useState<ArchiveState>(IDLE);
	const now = Date.now();
	const router = useRouter();
	return (
		<li
			ref={item}
			data-project={projectRef(project)}
			data-state={project.state}
			data-archived={isArchived(project) ? "" : undefined}
			className="border-b border-border/60"
		>
			<div
				className={cn(
					"flex items-center pr-3 transition-colors duration-100 ease-out hover:bg-muted/60",
					selected && "bg-muted hover:bg-muted",
				)}
			>
				<Link
					to="/projects/$ref"
					params={{ ref: projectRef(project) }}
					// Back where you were in it (SHIP-337.12); a new tab opens its issues as the link says.
					onClick={recoverOnClick(router, project)}
					ref={rowRef}
					tabIndex={selected ? 0 : -1}
					data-selected={selected ? "" : undefined}
					aria-describedby={problem === null ? undefined : problemId}
					onFocus={onFocus}
					className={cn(
						GRID,
						"h-11 min-w-0 flex-1 text-sm outline-none transition-colors duration-100 ease-out",
						"focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring",
					)}
				>
					<span className="flex min-w-0 items-center gap-2">
						{project.location === "home" ? (
							<House
								className="size-4 shrink-0 text-muted-foreground"
								strokeWidth={1.5}
								aria-hidden="true"
							/>
						) : (
							<Folder
								className="size-4 shrink-0 text-muted-foreground"
								strokeWidth={1.5}
								aria-hidden="true"
							/>
						)}
						<span className="truncate font-medium">{projectName(project)}</span>
						{project.key === null ? null : (
							<span data-project-key="" className="font-mono text-muted-foreground text-xs">
								{project.key}
							</span>
						)}
					</span>
					<span data-project-health="" className="text-xs">
						{state === null && isArchived(project) ? (
							<span
								className="flex items-center gap-1 text-muted-foreground"
								title={`Archived ${project.archived_at}: readable, never written; \`shipfr project unarchive\` brings it back`}
							>
								<Archive className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
								Archived
							</span>
						) : state === null ? (
							<span className="text-muted-foreground">OK</span>
						) : (
							<span className="flex items-center gap-1 text-destructive">
								<AlertTriangle className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
								{state}
							</span>
						)}
					</span>
					<span
						data-project-location=""
						className={cn("flex min-w-0 items-center gap-2 text-xs", LOCATION_CELL)}
						title={isHiddenPath(project.path) ? PATH_HIDDEN : project.path}
					>
						<span className="shrink-0 text-foreground/85">{LOCATION_LABEL[project.location]}</span>
						<span
							className="truncate font-mono text-muted-foreground"
							style={{ direction: "rtl", textAlign: "left" }}
						>
							{/* Truncated from the start, so the folder's own name stays in view. */}
							<bdi>
								<MachinePath path={project.path} />
							</bdi>
						</span>
					</span>
					<span data-project-open="" className="text-right text-xs tabular-nums">
						{!readable ? (
							<span className="text-muted-foreground">-</span>
						) : issues.isError ? (
							<span className="text-destructive" title={issues.error.message}>
								Can't read
							</span>
						) : stats === null ? (
							<span className="text-muted-foreground">
								<span aria-hidden="true">…</span>
								<span className="sr-only">Loading</span>
							</span>
						) : (
							stats.open
						)}
					</span>
					<span
						data-project-updated=""
						className={cn("text-right text-muted-foreground text-xs tabular-nums", UPDATED_CELL)}
					>
						{stats === null ? null : stats.lastChange === null ? (
							"No issues"
						) : (
							<time dateTime={stats.lastChange} title={fullTime(stats.lastChange)}>
								{relativeTime(stats.lastChange, now)}
							</time>
						)}
					</span>
				</Link>
				<ProjectActions
					project={project}
					selected={selected}
					state={archiving}
					onState={setArchiving}
					onFocus={onFocus}
				/>
			</div>
			<ArchiveStatus state={archiving} onDismiss={() => setArchiving(IDLE)} />
			{problem === null ? null : (
				<div
					id={problemId}
					data-project-problem=""
					className="flex flex-col gap-1.5 px-6 pb-3 pl-12 text-sm"
				>
					<p>{problem.message}</p>
					<p className="text-muted-foreground">{problem.fix}</p>
					{problem.command === null ? null : (
						<div className="max-w-md">
							<CopyCommand command={problem.command} />
						</div>
					)}
				</div>
			)}
		</li>
	);
}

/**
 * Whether an element has come within `AHEAD` of its scrolling box's view; it stays true once it has, so a read once
 * begun goes on and live changes keep it current.
 */
function useNear(element: RefObject<Element | null>, root: RefObject<HTMLElement | null>): boolean {
	const [near, setNear] = useState(false);
	useEffect(() => {
		const target = element.current;
		if (near || target === null) return;
		if (typeof IntersectionObserver === "undefined") {
			setNear(true);
			return;
		}
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) setNear(true);
			},
			{ root: root.current, rootMargin: `${AHEAD} 0px` },
		);
		observer.observe(target);
		return () => observer.disconnect();
	}, [element, root, near]);
	return near;
}
