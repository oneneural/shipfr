import type { ProjectListItem } from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
	AlertTriangle,
	ChevronDown,
	CircleDashed,
	FileText,
	Flag,
	Folder,
	FolderOpen,
	House,
	Info,
	ListTodo,
	OctagonAlert,
	Search,
} from "lucide-react";
import { type ReactElement, useEffect, useMemo, useState } from "react";
import { issuesQuery } from "../api.ts";
import { cn } from "../lib/cn.ts";
import { focusSearchInput } from "../screens/search.tsx";
import { LOCATION_LABEL, locationText, projectName, projectRef, STATE_LABEL } from "../state.ts";
import { viewStates } from "../statuses.ts";
import { scopeCounts } from "../view.ts";
import { Lockup } from "./brand.tsx";
import { ThemeMenu } from "./theme-menu.tsx";
import { Kbd } from "./ui/kbd.tsx";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from "./ui/menu.tsx";

/** The sidebar of wireframe 01: the brand, the project switcher, every registered project, and the theme at its foot. */
export function Sidebar({
	projects,
	current,
}: {
	projects: readonly ProjectListItem[] | undefined;
	current: ProjectListItem | undefined;
}): ReactElement {
	useGoKeys(current);
	return (
		<nav
			aria-label="Workspace"
			className="flex w-60 shrink-0 flex-col border-r bg-sidebar max-md:w-14"
		>
			<div className="flex h-12 shrink-0 items-center justify-between px-4 max-md:justify-center max-md:px-0">
				<Lockup wordmarkClassName="max-md:sr-only" />
				<span className="text-muted-foreground text-xs max-md:hidden">Workspace</span>
			</div>
			<div className="px-3 pb-3 max-md:hidden">
				<ProjectSwitcher projects={projects ?? []} current={current} />
			</div>
			<div className="mx-3 border-t max-md:mx-2" />
			<div className="px-2 pt-2">
				<SearchLink current={current} />
			</div>
			<div className="mx-3 mt-2 border-t max-md:mx-2" />
			<div className="flex h-9 items-center px-4 pt-2 font-medium text-muted-foreground text-xs max-md:hidden">
				Projects
			</div>
			<ul className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2 pb-2 max-md:pt-2">
				{(projects ?? []).map((project) => (
					<li key={project.uid}>
						<ProjectLink project={project} current={project.uid === current?.uid} />
						{project.uid === current?.uid ? <ProjectViews project={project} /> : null}
					</li>
				))}
			</ul>
			<div className="shrink-0 px-2 py-2">
				<ThemeMenu />
			</div>
		</nav>
	);
}

function ProjectLink({
	project,
	current,
}: {
	project: ProjectListItem;
	current: boolean;
}): ReactElement {
	const state = STATE_LABEL[project.state];
	return (
		<Link
			to="/projects/$ref"
			params={{ ref: projectRef(project) }}
			aria-current={current ? "page" : undefined}
			title={locationText(project)}
			data-location={project.location}
			className={cn(
				"group flex h-8 items-center gap-2 rounded-sm px-2 text-sm transition-colors duration-100 ease-out max-md:justify-center",
				current
					? "bg-muted font-medium text-foreground"
					: "text-foreground/85 hover:bg-muted/70 hover:text-foreground",
			)}
		>
			<LocationIcon location={project.location} current={current} />
			<span className="min-w-0 flex-1 truncate max-md:sr-only">
				{projectName(project)}
				<span className="sr-only">, {LOCATION_LABEL[project.location].toLowerCase()}</span>
			</span>
			{state === null ? null : (
				<span
					className="flex items-center gap-1 text-destructive text-xs max-md:hidden"
					title={state}
				>
					<AlertTriangle className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
					{state}
				</span>
			)}
			{project.key === null ? null : (
				<span className="font-mono text-muted-foreground text-xs tabular-nums max-md:hidden">
					{project.key}
				</span>
			)}
		</Link>
	);
}

/**
 * Where a project lives (ADR 0016): a house for a folder of the ShipFR home, a folder for one of its own; open and in
 * the accent colour for the current project. The words are in the row's tooltip and for screen readers.
 */
function LocationIcon({
	location,
	current,
}: {
	location: ProjectListItem["location"];
	current: boolean;
}): ReactElement {
	const Icon = location === "home" ? House : current ? FolderOpen : Folder;
	return (
		<Icon
			className={cn("size-4 shrink-0", current ? "text-primary" : "text-muted-foreground")}
			strokeWidth={1.5}
			aria-hidden="true"
		/>
	);
}

/** A project's views, in the sidebar's order. */
type ProjectView = "overview" | "issues" | "backlog" | "blocked" | "milestones" | "docs";

/**
 * Which of a project's views a path shows: its docs, milestones or overview, its Backlog or Blocked view (with an issue
 * open over it or not), its issues (the list or an issue), or none (search).
 */
export function projectViewOf(pathname: string): ProjectView | null {
	const view = /^\/projects\/[^/]+\/(docs|milestones|overview|backlog|blocked)(?:\/|$)/.exec(
		pathname,
	)?.[1];
	if (
		view === "docs" ||
		view === "milestones" ||
		view === "overview" ||
		view === "backlog" ||
		view === "blocked"
	)
		return view;
	if (/^\/projects\/[^/]+(?:\/|$)/.test(pathname)) return "issues";
	return null;
}

const VIEW_LINK =
	"flex h-8 items-center gap-2 rounded-sm px-2 text-sm transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground";

/**
 * The current project's views, nested under it as in wireframes 01 and 04: Overview, Issues, Backlog, Blocked,
 * Milestones, then Docs. Issues, Backlog and Blocked show how many issues each holds (SHIP-289.6), from the same issue
 * list the project's page reads; Backlog has none when the workflow has no backlog state.
 */
function ProjectViews({ project }: { project: ProjectListItem }): ReactElement {
	const view = useRouterState({ select: (state) => projectViewOf(state.location.pathname) });
	const ref = projectRef(project);
	const list = useQuery(issuesQuery(project.uid));
	const counts = useMemo(
		() =>
			list.data === undefined ? null : scopeCounts(list.data.issues, viewStates(list.data.states)),
		[list.data],
	);
	const style = (active: boolean): string =>
		cn(VIEW_LINK, active ? "bg-muted font-medium text-foreground" : "text-foreground/85");
	return (
		<ul className="mt-px flex flex-col gap-px pl-5 max-md:hidden">
			<li>
				<Link
					to="/projects/$ref/overview"
					params={{ ref }}
					data-view="overview"
					aria-current={view === "overview" ? "page" : undefined}
					aria-keyshortcuts="G O"
					title="Overview (G then O)"
					className={style(view === "overview")}
				>
					<Info className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
					Overview
				</Link>
			</li>
			<li>
				<Link
					to="/projects/$ref"
					params={{ ref }}
					activeOptions={{ exact: false }}
					aria-current={view === "issues" ? "page" : undefined}
					aria-keyshortcuts="G I"
					title="Issues (G then I)"
					className={style(view === "issues")}
				>
					<ListTodo className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
					<span className="flex-1">Issues</span>
					<ViewCount n={counts?.all} />
				</Link>
			</li>
			<li>
				<Link
					to="/projects/$ref/backlog"
					params={{ ref }}
					data-view="backlog"
					aria-current={view === "backlog" ? "page" : undefined}
					aria-keyshortcuts="G B"
					title="Backlog (G then B)"
					className={style(view === "backlog")}
				>
					<CircleDashed
						className="size-4 text-muted-foreground"
						strokeWidth={1.5}
						aria-hidden="true"
					/>
					<span className="flex-1">Backlog</span>
					<ViewCount n={counts?.backlog ?? undefined} />
				</Link>
			</li>
			<li>
				<Link
					to="/projects/$ref/blocked"
					params={{ ref }}
					data-view="blocked"
					aria-current={view === "blocked" ? "page" : undefined}
					title="Blocked issues"
					className={style(view === "blocked")}
				>
					<OctagonAlert
						className="size-4 text-muted-foreground"
						strokeWidth={1.5}
						aria-hidden="true"
					/>
					<span className="flex-1">Blocked</span>
					<ViewCount n={counts?.blocked} />
				</Link>
			</li>
			<li>
				<Link
					to="/projects/$ref/milestones"
					params={{ ref }}
					data-view="milestones"
					aria-current={view === "milestones" ? "page" : undefined}
					aria-keyshortcuts="G M"
					title="Milestones (G then M)"
					className={style(view === "milestones")}
				>
					<Flag className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
					Milestones
				</Link>
			</li>
			<li>
				<Link
					to="/projects/$ref/docs"
					params={{ ref }}
					data-view="docs"
					aria-current={view === "docs" ? "page" : undefined}
					aria-keyshortcuts="G D"
					title="Docs (G then D)"
					className={style(view === "docs")}
				>
					<FileText className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
					Docs
				</Link>
			</li>
		</ul>
	);
}

/** A view's issue count in the sidebar, once the list is read; nothing when there is none to give. */
function ViewCount({ n }: { n: number | undefined }): ReactElement | null {
	if (n === undefined) return null;
	return (
		<span data-view-count="" className="text-muted-foreground text-xs tabular-nums">
			{n}
		</span>
	);
}

/** How long after G the second key of a chord counts (G then D). */
const CHORD_MS = 1000;

/**
 * The design guide's G chords for the project in view: G then I opens its issues, G then B its backlog (as in Linear),
 * G then D its docs, G then M its milestones, G then O its overview. Never while typing, with a modifier, or in a menu
 * or dialog.
 */
function useGoKeys(current: ProjectListItem | undefined): void {
	const navigate = useNavigate();
	const ref = current === undefined ? undefined : projectRef(current);
	useEffect(() => {
		let pressedG = 0;
		const onKey = (event: KeyboardEvent): void => {
			if (typingOrInLayer(event) || event.shiftKey) {
				pressedG = 0;
				return;
			}
			const key = event.key.toLowerCase();
			const chord = Date.now() - pressedG <= CHORD_MS;
			pressedG = 0;
			if (key === "g") {
				pressedG = Date.now();
				return;
			}
			if (!chord || ref === undefined) return;
			if (key === "d") {
				event.preventDefault();
				void navigate({ to: "/projects/$ref/docs", params: { ref } });
			} else if (key === "i") {
				event.preventDefault();
				void navigate({ to: "/projects/$ref", params: { ref } });
			} else if (key === "b") {
				event.preventDefault();
				void navigate({ to: "/projects/$ref/backlog", params: { ref } });
			} else if (key === "m") {
				event.preventDefault();
				void navigate({ to: "/projects/$ref/milestones", params: { ref } });
			} else if (key === "o") {
				event.preventDefault();
				void navigate({ to: "/projects/$ref/overview", params: { ref } });
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [navigate, ref]);
}

/** Keys that never open search: with a modifier, while typing, or inside a menu or dialog. */
function typingOrInLayer(event: KeyboardEvent): boolean {
	if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return true;
	const target = event.target instanceof HTMLElement ? event.target : null;
	if (target === null) return false;
	if (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return true;
	// An open folder in the docs tree says aria-expanded too, but it is a row, not a layer.
	if (target.closest("[data-tree-row]") !== null) return false;
	return target.closest('[role="menu"], [role="dialog"], [aria-expanded="true"]') !== null;
}

/**
 * Search, as in wireframe 04: opens the search view in the current scope (the open project, else every project). `/`
 * does the same from anywhere, except while typing; on the search view it selects what is typed.
 */
function SearchLink({ current }: { current: ProjectListItem | undefined }): ReactElement {
	const navigate = useNavigate();
	const project = current === undefined ? undefined : projectRef(current);
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "/" || typingOrInLayer(event)) return;
			event.preventDefault();
			if (focusSearchInput()) return;
			void navigate({ to: "/search", search: { q: "", project } });
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [navigate, project]);
	return (
		<Link
			to="/search"
			search={{ q: "", project }}
			activeOptions={{ includeSearch: false }}
			aria-keyshortcuts="/"
			title="Search (/)"
			className="flex h-8 items-center gap-2 rounded-sm px-2 text-foreground/85 text-sm transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground data-[status=active]:bg-muted data-[status=active]:font-medium data-[status=active]:text-foreground max-md:justify-center"
		>
			<Search
				className="size-4 shrink-0 text-muted-foreground"
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<span className="flex-1 max-md:sr-only">Search</span>
			<Kbd className="max-md:hidden" aria-hidden="true">
				/
			</Kbd>
		</Link>
	);
}

/** Switches project from anywhere: click it, or press ⌘⇧P (Ctrl+Shift+P elsewhere). */
function ProjectSwitcher({
	projects,
	current,
}: {
	projects: readonly ProjectListItem[];
	current: ProjectListItem | undefined;
}): ReactElement {
	const [open, setOpen] = useState(false);
	const navigate = useNavigate();
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "p") {
				event.preventDefault();
				setOpen((was) => !was);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);
	const mac = /Mac|iPhone|iPad/.test(navigator.platform);
	return (
		<Menu open={open} onOpenChange={setOpen}>
			<MenuTrigger
				disabled={projects.length === 0}
				className="flex h-9 w-full items-center gap-2 rounded-sm border border-input bg-background px-2.5 text-left text-sm outline-none transition-colors duration-100 hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring focus-visible:outline-offset-2 disabled:cursor-default disabled:hover:bg-background data-popup-open:bg-muted"
			>
				<span className="min-w-0 flex-1 truncate font-medium">
					{current === undefined ? (
						<span className="text-muted-foreground">No project</span>
					) : (
						projectName(current)
					)}
				</span>
				<Kbd aria-label={mac ? "Command Shift P" : "Control Shift P"}>{mac ? "⌘⇧P" : "Ctrl⇧P"}</Kbd>
				<ChevronDown
					className="size-4 text-muted-foreground"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
			</MenuTrigger>
			<MenuContent>
				<MenuLabel>Switch project</MenuLabel>
				{projects.map((project) => (
					<MenuItem
						key={project.uid}
						onClick={() =>
							void navigate({ to: "/projects/$ref", params: { ref: projectRef(project) } })
						}
					>
						<LocationIcon location={project.location} current={project.uid === current?.uid} />
						<span className="flex-1 truncate" title={locationText(project)}>
							{projectName(project)}
						</span>
						<span className="text-muted-foreground text-xs">
							{project.location === "home" ? "Home" : "Folder"}
						</span>
						{project.key === null ? null : (
							<span className="font-mono text-muted-foreground text-xs">{project.key}</span>
						)}
					</MenuItem>
				))}
			</MenuContent>
		</Menu>
	);
}
