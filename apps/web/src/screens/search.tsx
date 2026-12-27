import type { ProjectSummary, SearchResult } from "@shipfr/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { Archive, ChevronDown, FileText, MessageSquare, Search as SearchIcon } from "lucide-react";
import {
	type ReactElement,
	type KeyboardEvent as ReactKeyboardEvent,
	type MouseEvent as ReactMouseEvent,
	type ReactNode,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { projectsQuery, SEARCH_VIEW_LIMIT, searchQuery } from "../api.ts";
import { IssueRow } from "../components/issue-row.tsx";
import { SearchFilterMenu } from "../components/search-filter.tsx";
import { StatusIcon } from "../components/status-icon.tsx";
import { Button } from "../components/ui/button.tsx";
import { Kbd } from "../components/ui/kbd.tsx";
import {
	Menu,
	MenuContent,
	MenuLabel,
	MenuRadioGroup,
	MenuRadioItem,
	MenuTrigger,
} from "../components/ui/menu.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import { walkState } from "../issue-walk.ts";
import { moveSelection } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useDelayed } from "../lib/hooks.ts";
import {
	filtersOf,
	groupHits,
	hasFilters,
	hitHref,
	hitKey,
	queryOf,
	SEARCH_INPUT_ID,
	type SearchHit,
	type SearchParams,
	snippetParts,
	walkOfHits,
} from "../search.ts";
import { findProject, isHiddenPath, projectName, projectRef } from "../state.ts";

/** How long typing pauses before the search runs: fast enough to feel live, slow enough to skip mid-word queries. */
const TYPING_PAUSE_MS = 120;
const ALL = "all";

/**
 * The search view (SHIP-13.6): one box over every project or one, the results grouped as you type (an exact ID or path
 * first, then issues, then documents), ↑ ↓ to move and Enter to open. What is typed, the project and the filters
 * (SHIP-311.2) live in the URL (`/search?q=&project=&kind=&status=...`), so a reload, Back or a shared link shows the
 * same search. Filters alone, with nothing typed, list what they keep.
 */
export function SearchView({ params }: { params: SearchParams }): ReactElement | null {
	const projects = useQuery(projectsQuery).data?.projects;
	if (projects === undefined) return null;
	const scope = params.project === undefined ? null : findProject(projects, params.project);
	if (params.project !== undefined && scope === undefined) {
		return (
			<>
				<ViewHeader trail={["Workspace"]} title="No such project" />
				<div className="px-6 py-6 text-muted-foreground">
					No registered project is called {params.project}.{" "}
					<Link
						to="/search"
						search={{ q: params.q }}
						className="text-foreground underline underline-offset-4"
					>
						Search all projects
					</Link>
				</div>
			</>
		);
	}
	return <Search params={params} projects={projects} scope={scope ?? null} />;
}

function Search({
	params,
	projects,
	scope,
}: {
	params: SearchParams;
	projects: readonly ProjectSummary[];
	scope: ProjectSummary | null;
}): ReactElement {
	const navigate = useNavigate();
	const router = useRouter();
	const queryClient = useQueryClient();
	const scopeName = scope === null ? "all projects" : projectName(scope);
	const scopeRef = scope === null ? undefined : projectRef(scope);

	// What is typed, and what was last sent: the search runs on a pause in typing, or at once on Enter.
	const [text, setText] = useState(params.q);
	const [sent, setSent] = useState(params.q);
	useEffect(() => {
		if (text === sent) return;
		const timer = setTimeout(() => setSent(text), TYPING_PAUSE_MS);
		return () => clearTimeout(timer);
	}, [text, sent]);
	// Back, Forward or a link changed the URL's query: show it.
	const shownQ = useRef(params.q);
	useEffect(() => {
		if (params.q === shownQ.current) return;
		shownQ.current = params.q;
		setText(params.q);
		setSent(params.q);
	}, [params.q]);
	// What was sent goes in the URL, replacing the entry, so history holds searches, not keystrokes. Only while the
	// browser is still on the search: a link clicked meanwhile has put its own address in history already, and this
	// screen stays until that page renders, so a pause in typing that ends on a busy machine would take its place.
	useEffect(() => {
		if (sent === shownQ.current) return;
		if (router.latestLocation.pathname !== "/search") return;
		shownQ.current = sent;
		void navigate({
			to: "/search",
			search: urlOf(sent, scopeRef, params),
			replace: true,
		});
	}, [sent, params, scopeRef, navigate, router]);

	const query = queryOf(sent);
	const filters = filtersOf(params);
	const filtered = hasFilters(params);
	// Something to answer: words, or filters alone.
	const asking = query !== null || filtered;
	// A search of every project leaves archived projects out until asked (ADR 0013).
	const [withArchived, setWithArchived] = useState(false);
	const search = useQuery({
		...searchQuery(query ?? "", scope?.uid ?? null, withArchived, filters),
		enabled: asking,
	});
	// A filter changes the URL as a new entry, so Back undoes it.
	const changeFilters = (next: SearchParams): void => {
		void navigate({ to: "/search", search: urlOf(text, scopeRef, next) });
	};
	// A search brings the index up to date, so the status bar reads it again.
	useEffect(() => {
		if (search.dataUpdatedAt > 0) void queryClient.invalidateQueries({ queryKey: ["index"] });
	}, [search.dataUpdatedAt, queryClient]);

	const result = asking ? search.data : undefined;
	const groups = useMemo(() => groupHits(result?.hits ?? []), [result]);
	const flat = useMemo(() => groups.flatMap((group) => group.hits), [groups]);

	// The active result: the first, until the keys move it; kept across a live refresh while it is still there.
	const [activeKey, setActiveKey] = useState<string | null>(null);
	const activeIndex = Math.max(
		0,
		flat.findIndex((hit) => hitKey(hit) === activeKey),
	);
	const active = flat[activeIndex];
	const ids = useId();
	const optionId = (hit: SearchHit): string => `${ids}-${hitKey(hit)}`;
	useEffect(() => {
		if (active === undefined) return;
		document.getElementById(optionId(active))?.scrollIntoView({ block: "nearest" });
	});

	const open = (hit: SearchHit): void => {
		// An issue's page goes on through the issues found (SHIP-433.2).
		void router.navigate({
			href: hitHref(hit),
			...(hit.kind === "issue" ? { state: walkState(walkOfHits(flat)) } : {}),
		});
	};

	// Enter before the results for the text just typed: search now, and open the first result when it arrives.
	const [pendingEnter, setPendingEnter] = useState<string | null>(null);
	useEffect(() => {
		if (pendingEnter === null || pendingEnter !== query) return;
		if (search.isPlaceholderData || search.isPending) return;
		setPendingEnter(null);
		const first = flat[0];
		if (first !== undefined) open(first);
	});

	// The box keeps focus (a combobox): ↑ ↓ move the active result, Enter opens it, Esc clears.
	const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
		if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
		if (event.key === "Enter") {
			event.preventDefault();
			const now = queryOf(text);
			if (now === null) return;
			if (now === query && !search.isPlaceholderData && !search.isPending) {
				if (active !== undefined) open(active);
				return;
			}
			setSent(text);
			setPendingEnter(now);
			return;
		}
		if (event.key === "Escape" && text !== "") {
			event.preventDefault();
			setText("");
			setSent("");
			return;
		}
		if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
		const next = moveSelection(event.key, active === undefined ? -1 : activeIndex, flat.length);
		const hit = next === null ? undefined : flat[next];
		if (hit === undefined) return;
		event.preventDefault();
		setActiveKey(hitKey(hit));
	};

	useEffect(() => {
		document.title = query === null ? "Search · ShipFR" : `${query} · Search · ShipFR`;
		return () => {
			document.title = "ShipFR";
		};
	}, [query]);

	const slow = useDelayed(asking && search.isPending, 150);
	const example = scope?.key ?? projects.find((p) => p.key !== null)?.key ?? "ATL";

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<ViewHeader
				trail={[scope === null ? "Workspace" : projectName(scope)]}
				title="Search"
				action={
					<ScopeMenu
						projects={projects}
						scope={scope}
						onChoose={(ref) =>
							void navigate({
								to: "/search",
								search: urlOf(text, ref === ALL ? undefined : ref, params),
							})
						}
					/>
				}
			/>
			<div className="flex h-12 shrink-0 items-center gap-3 border-b px-4">
				<SearchIcon
					className="size-4 shrink-0 text-muted-foreground"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
				<input
					id={SEARCH_INPUT_ID}
					type="search"
					role="combobox"
					aria-label={`Search ${scopeName}`}
					aria-expanded={flat.length > 0}
					aria-controls={`${ids}-results`}
					aria-autocomplete="list"
					aria-activedescendant={active === undefined ? undefined : optionId(active)}
					// biome-ignore lint/a11y/noAutofocus: the view exists to type into; `/` and the sidebar open it for that.
					autoFocus
					autoComplete="off"
					spellCheck={false}
					placeholder={`Search ${scopeName}, or type an ID like ${example}-42 or a path`}
					value={text}
					onChange={(event) => setText(event.target.value)}
					onKeyDown={onKeyDown}
					className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
				/>
				<span className="flex items-center gap-1 text-muted-foreground text-xs max-md:hidden">
					<Kbd aria-label="Up and down arrows">↑↓</Kbd> to move
					<Kbd aria-label="Enter" className="ml-2">
						↵
					</Kbd>{" "}
					to open
				</span>
			</div>
			<div className="flex min-h-11 shrink-0 items-center border-b px-4 py-2">
				<SearchFilterMenu params={params} result={result} onChange={changeFilters} />
			</div>
			<div className="@container min-h-0 flex-1 overflow-y-auto pb-4">
				{!asking ? (
					<Hint>
						Search the titles, text and labels of issues and documents in {scopeName}. An exact ID
						like <code className="font-mono text-foreground">{example}-42</code> or a path like{" "}
						<code className="font-mono text-foreground">docs/guide.md</code> comes first: Enter
						opens it.
					</Hint>
				) : search.isError && !search.isPlaceholderData ? (
					<div role="alert" className="px-6 py-6">
						<p className="font-medium">Search failed.</p>
						<p className="text-muted-foreground">{search.error.message}</p>
						<p className="text-muted-foreground">
							Nothing was changed.{" "}
							<Button
								variant="outline"
								size="sm"
								className="ml-1"
								onClick={() => void search.refetch()}
							>
								Try again
							</Button>
						</p>
					</div>
				) : result === undefined ? (
					slow ? (
						<ResultsSkeleton />
					) : null
				) : flat.length === 0 ? (
					<Hint role="status">
						<LeftOut result={result} archived={withArchived} onArchived={setWithArchived} />
						{query === null ? (
							<>Nothing in {scopeName} matches these filters.</>
						) : (
							<>
								No matches for <span className="text-foreground">“{query}”</span> in {scopeName}
								{filtered ? " with these filters" : ""}.
							</>
						)}
						<KindsLeftOut result={result} />
						{scope === null ? null : (
							<>
								{" "}
								<Link
									to="/search"
									search={{ q: text }}
									className="text-foreground underline underline-offset-4"
								>
									Search all projects
								</Link>
							</>
						)}
					</Hint>
				) : (
					<div id={`${ids}-results`} role="listbox" aria-label="Results">
						{groups.map((group) => (
							// biome-ignore lint/a11y/useSemanticElements: a listbox's groups are ARIA groups; a fieldset is for form controls.
							<div
								key={group.kind}
								role="group"
								aria-labelledby={`${ids}-${group.kind}`}
								data-group={group.kind}
							>
								<div
									id={`${ids}-${group.kind}`}
									className="flex h-9 items-center gap-2 px-4 pt-2 font-medium text-sm"
								>
									{group.label}
									<span
										className="font-normal text-muted-foreground tabular-nums"
										data-group-count=""
									>
										{groupCount(group.kind, group.hits.length, result)}
									</span>
								</div>
								{group.hits.map((hit) => (
									<HitRow
										key={hitKey(hit)}
										id={optionId(hit)}
										hit={hit}
										active={hit === active}
										onOpen={(event) => {
											if (
												event.button !== 0 ||
												event.metaKey ||
												event.ctrlKey ||
												event.shiftKey ||
												event.altKey
											)
												return;
											event.preventDefault();
											setActiveKey(hitKey(hit));
											open(hit);
										}}
									/>
								))}
							</div>
						))}
						{result.total > result.hits.length ? (
							<p className="px-4 pt-3 text-muted-foreground text-xs tabular-nums">
								Showing the first {SEARCH_VIEW_LIMIT} of {result.total}. Add a word to narrow it.
							</p>
						) : null}
						<div className="px-4 pt-3 text-muted-foreground text-xs">
							<KindsLeftOut result={result} />
							<LeftOut result={result} archived={withArchived} onArchived={setWithArchived} />
						</div>
					</div>
				)}
			</div>
		</div>
	);
}

/** The view's URL values in the order they read: the text, the project, then the filters. */
function urlOf(q: string, project: string | undefined, params: SearchParams): SearchParams {
	const { q: _q, project: _project, ...filters } = params;
	return { q, project, ...filters };
}

/**
 * A group's count: every match of its kind (`kinds`, SHIP-311.2) less the exact ones shown above it, so a group cut by
 * the page limit still says how many there are; the exact group's is its own.
 */
function groupCount(kind: string, shown: number, result: SearchResult): number {
	if (kind !== "issue" && kind !== "document" && kind !== "comment") return shown;
	const exact = result.hits.filter((hit) => hit.match !== "text" && hit.kind === kind).length;
	return Math.max(shown, (result.kinds?.[kind] ?? shown) - exact);
}

/** The kinds an issue filter left out (SHIP-311.2): documents and comments have no state, type, labels or owner. */
function KindsLeftOut({ result }: { result: SearchResult }): ReactElement | null {
	const kinds = result.kinds_left_out ?? [];
	if (kinds.length === 0) return null;
	const names = kinds.map((kind) => (kind === "document" ? "documents" : "comments")).join(" and ");
	return (
		<span data-search-kinds-left-out="" className="mt-2 block">
			{names.charAt(0).toUpperCase()}
			{names.slice(1)} are left out: these filters are about issues.
		</span>
	);
}

/**
 * What a search of every project didn't search (ADR 0013): the unavailable projects, named, and the archived ones,
 * with a button that searches them too (or leaves them out again). Nothing for a search of one project.
 */
function LeftOut({
	result,
	archived,
	onArchived,
}: {
	result: SearchResult;
	archived: boolean;
	onArchived: (archived: boolean) => void;
}): ReactElement | null {
	if (result.scope !== "workspace") return null;
	const unavailable = result.unavailable ?? [];
	const leftOut = result.archived_left_out ?? 0;
	if (unavailable.length === 0 && leftOut === 0 && !archived) return null;
	return (
		<span data-search-left-out="" className="mb-2 flex flex-col gap-1">
			{unavailable.length === 0 ? null : (
				<span data-search-unavailable="">
					Not searched, unavailable (the folder can't be read):{" "}
					{unavailable
						.map((project) => (isHiddenPath(project.path) ? project.uid : project.path))
						.join(", ")}
					.
				</span>
			)}
			{leftOut > 0 || archived ? (
				<span className="flex items-center gap-2">
					{archived
						? "Archived projects are searched too."
						: `${leftOut === 1 ? "1 archived project" : `${leftOut} archived projects`} not searched.`}
					<Button
						variant="ghost"
						size="sm"
						data-search-archived=""
						onClick={() => onArchived(!archived)}
					>
						{archived ? "Leave them out" : leftOut === 1 ? "Search it too" : "Search them too"}
					</Button>
				</span>
			) : null}
		</span>
	);
}

/**
 * One result: what it is (status or file), its ID or path, its title and the heading the match is under, whether its
 * project is archived, its project, then the plain words around the match with the matched ones marked (SHIP-311.1).
 */
function HitRow({
	id,
	hit,
	active,
	onOpen,
}: {
	id: string;
	hit: SearchHit;
	active: boolean;
	onOpen: (event: ReactMouseEvent<HTMLAnchorElement>) => void;
}): ReactElement {
	const name =
		hit.kind === "issue"
			? (hit.id ?? hit.uid ?? hit.file)
			: hit.kind === "comment"
				? hit.id
				: hit.path;
	const parts = snippetParts(hit.snippet, hit.highlights);
	const link = {
		id,
		href: hitHref(hit),
		role: "option",
		"aria-selected": active,
		tabIndex: -1,
		"data-hit": name,
		"data-active": active ? "" : undefined,
		onClick: onOpen,
	} as const;
	const title = (
		<>
			{hit.title ?? <span className="text-muted-foreground">Untitled</span>}
			{hit.heading === null ? null : (
				<span className="text-muted-foreground" data-hit-heading="">
					{" "}
					› {hit.heading}
				</span>
			)}
			{hit.kind === "comment" && hit.actor !== null ? (
				<span className="text-muted-foreground"> · {hit.actor}</span>
			) : null}
		</>
	);
	const archived = hit.archived ? (
		<span
			className="flex shrink-0 items-center gap-1 text-muted-foreground text-xs"
			data-hit-archived=""
			title="Its project is archived: readable, never written"
		>
			<Archive className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
			Archived
		</span>
	) : hit.kind === "document" && hit.archived_at !== null ? (
		<span
			className="flex shrink-0 items-center gap-1 text-muted-foreground text-xs"
			data-hit-archived-document={hit.archived_at}
			title={`This document was archived on ${hit.archived_at}: it stays where it is, readable and writable`}
		>
			<Archive className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
			Archived
		</span>
	) : null;
	const snippet =
		parts.length === 0 ? null : (
			<span className="min-w-0 truncate text-muted-foreground text-xs" data-snippet="">
				{parts.map((part, i) =>
					part.marked ? (
						// biome-ignore lint/suspicious/noArrayIndexKey: the parts of one snippet never move.
						<mark key={i} className="rounded-[2px] bg-primary/25 font-semibold text-foreground">
							{part.text}
						</mark>
					) : (
						// biome-ignore lint/suspicious/noArrayIndexKey: the parts of one snippet never move.
						<span key={i}>{part.text}</span>
					),
				)}
			</span>
		);
	if (hit.kind === "issue") {
		return (
			<IssueRow
				columns="found"
				selected={active}
				link={<a {...link} />}
				icon={
					<StatusIcon
						status={hit.status}
						state={
							hit.status_label === null || hit.status_category === null
								? null
								: { label: hit.status_label, category: hit.status_category }
						}
					/>
				}
				id={name}
				title={title}
				{...(archived === null ? {} : { beside: archived })}
				project={{ key: hit.project.key, name: projectName(hit.project) }}
				{...(snippet === null ? {} : { below: snippet })}
			/>
		);
	}
	const Icon = hit.kind === "comment" ? MessageSquare : FileText;
	return (
		<a
			{...link}
			className="flex flex-col gap-0.5 border-b border-border/60 px-4 py-1.5 outline-none transition-colors duration-100 ease-out hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring focus-visible:-outline-offset-2 aria-selected:item-highlight aria-selected:hover:bg-muted"
		>
			<span className="flex min-w-0 items-center gap-3 text-sm">
				<span className="flex w-4 shrink-0">
					<Icon
						className="size-3.5 shrink-0 text-muted-foreground"
						strokeWidth={1.5}
						aria-label={hit.kind === "comment" ? "Comment" : "Document"}
					/>
				</span>
				<span
					className={cn(
						"shrink-0 font-mono text-muted-foreground text-xs tabular-nums",
						hit.kind === "document" ? "max-w-[50%] truncate" : "min-w-20",
					)}
				>
					{name}
				</span>
				<span className="min-w-0 flex-1 truncate">{title}</span>
				{archived}
				<span
					className="shrink-0 font-mono text-muted-foreground text-xs"
					title={projectName(hit.project)}
				>
					{hit.project.key ?? projectName(hit.project)}
				</span>
			</span>
			{snippet === null ? null : <span className="flex min-w-0 pl-7">{snippet}</span>}
		</a>
	);
}

/**
 * Where to search: one project, or all of them. The picker's name is its own words after a hidden "Search", "Search In
 * Atlas", so it says what it is for and speech control finds it by what it shows (WCAG 2.5.3); the space between its
 * spans keeps them two words where layout isn't read (axe).
 */
function ScopeMenu({
	projects,
	scope,
	onChoose,
}: {
	projects: readonly ProjectSummary[];
	scope: ProjectSummary | null;
	onChoose: (ref: string) => void;
}): ReactElement {
	return (
		<Menu>
			<MenuTrigger className="flex h-7 items-center gap-1.5 rounded-sm border border-input bg-background px-2.5 text-sm outline-none transition-colors duration-100 hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring focus-visible:outline-offset-2 data-popup-open:bg-muted">
				<span className="sr-only">Search </span>
				<span className="text-muted-foreground">In</span>{" "}
				<span className="max-w-40 truncate font-medium">
					{scope === null ? "All projects" : projectName(scope)}
				</span>
				<ChevronDown
					className="size-4 text-muted-foreground"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
			</MenuTrigger>
			<MenuContent align="end" className="min-w-48">
				<MenuLabel>Search in</MenuLabel>
				<MenuRadioGroup
					value={scope === null ? ALL : projectRef(scope)}
					onValueChange={(value: string) => onChoose(value)}
				>
					<MenuRadioItem value={ALL}>All projects</MenuRadioItem>
					{projects.map((project) => (
						<MenuRadioItem key={project.uid} value={projectRef(project)}>
							<span className="flex-1 truncate">{projectName(project)}</span>
							{project.key === null ? null : (
								<span className="font-mono text-muted-foreground text-xs">{project.key}</span>
							)}
						</MenuRadioItem>
					))}
				</MenuRadioGroup>
			</MenuContent>
		</Menu>
	);
}

function Hint({ children, role }: { children: ReactNode; role?: "status" }): ReactElement {
	return (
		<p role={role} className="max-w-[72ch] px-4 py-6 text-muted-foreground text-sm">
			{children}
		</p>
	);
}

function ResultsSkeleton(): ReactElement {
	return (
		<div aria-hidden="true" className="px-4 pt-4">
			{[0, 1, 2, 3, 4].map((row) => (
				<div key={row} className="flex flex-col gap-2 py-2.5">
					<div className="h-3 w-2/5 rounded-sm bg-muted" />
					<div className="h-2.5 w-3/5 rounded-sm bg-muted/70" />
				</div>
			))}
		</div>
	);
}
