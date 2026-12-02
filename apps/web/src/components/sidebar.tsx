import type { ProjectSummary } from "@shipfr/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { AlertTriangle, ChevronDown, Folder, FolderOpen, ListTodo, Search } from "lucide-react";
import { type ReactElement, useEffect, useState } from "react";
import { cn } from "../lib/cn.ts";
import { focusSearchInput } from "../screens/search.tsx";
import { projectName, projectRef, STATE_LABEL } from "../state.ts";
import { Lockup } from "./brand.tsx";
import { ThemeMenu } from "./theme-menu.tsx";
import { Kbd } from "./ui/kbd.tsx";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from "./ui/menu.tsx";

/** The sidebar of wireframe 01: the brand, the project switcher, every registered project, and the theme at its foot. */
export function Sidebar({
	projects,
	current,
}: {
	projects: readonly ProjectSummary[] | undefined;
	current: ProjectSummary | undefined;
}): ReactElement {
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
	project: ProjectSummary;
	current: boolean;
}): ReactElement {
	const state = STATE_LABEL[project.state];
	const Icon = current ? FolderOpen : Folder;
	return (
		<Link
			to="/projects/$ref"
			params={{ ref: projectRef(project) }}
			aria-current={current ? "page" : undefined}
			title={project.path}
			className={cn(
				"group flex h-8 items-center gap-2 rounded-sm px-2 text-sm transition-colors duration-100 ease-out max-md:justify-center",
				current
					? "bg-muted font-medium text-foreground"
					: "text-foreground/85 hover:bg-muted/70 hover:text-foreground",
			)}
		>
			<Icon
				className={cn("size-4 shrink-0", current ? "text-primary" : "text-muted-foreground")}
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<span className="min-w-0 flex-1 truncate max-md:sr-only">{projectName(project)}</span>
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

/** The current project's views, nested under it as in wireframe 01. Docs join Issues with SHIP-13. */
function ProjectViews({ project }: { project: ProjectSummary }): ReactElement {
	return (
		<ul className="mt-px pl-5 max-md:hidden">
			<li>
				<Link
					to="/projects/$ref"
					params={{ ref: projectRef(project) }}
					activeOptions={{ exact: false }}
					className="flex h-8 items-center gap-2 rounded-sm px-2 text-foreground/85 text-sm transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground data-[status=active]:bg-muted data-[status=active]:font-medium data-[status=active]:text-foreground"
				>
					<ListTodo className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
					Issues
				</Link>
			</li>
		</ul>
	);
}

/** Keys that never open search: with a modifier, while typing, or inside a menu or dialog. */
function typingOrInLayer(event: KeyboardEvent): boolean {
	if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return true;
	const target = event.target instanceof HTMLElement ? event.target : null;
	if (target === null) return false;
	if (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return true;
	return target.closest('[role="menu"], [role="dialog"], [aria-expanded="true"]') !== null;
}

/**
 * Search, as in wireframe 04: opens the search view in the current scope (the open project, else every project). `/`
 * does the same from anywhere, except while typing; on the search view it selects what is typed.
 */
function SearchLink({ current }: { current: ProjectSummary | undefined }): ReactElement {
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
	projects: readonly ProjectSummary[];
	current: ProjectSummary | undefined;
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
						<SwitcherIcon current={project.uid === current?.uid} />
						<span className="flex-1 truncate">{projectName(project)}</span>
						{project.key === null ? null : (
							<span className="font-mono text-muted-foreground text-xs">{project.key}</span>
						)}
					</MenuItem>
				))}
			</MenuContent>
		</Menu>
	);
}

/** The current project's folder is open and in the accent colour, as in the list below. */
function SwitcherIcon({ current }: { current: boolean }): ReactElement {
	const Icon = current ? FolderOpen : Folder;
	return (
		<Icon
			className={cn("size-4", current ? "text-primary" : "text-muted-foreground")}
			strokeWidth={1.5}
			aria-hidden="true"
		/>
	);
}
