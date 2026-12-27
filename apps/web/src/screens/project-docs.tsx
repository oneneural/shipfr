import type {
	DocList,
	DocShow,
	DocumentBacklink,
	DocumentRefusal,
	DocumentSummary,
	LinkedIssue,
	MountView,
	ProjectSummary,
} from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link, Navigate, useLocation, useNavigate } from "@tanstack/react-router";
import {
	Archive,
	ChevronRight,
	FilePen,
	FileText,
	Folder,
	FolderOpen,
	Lock,
	Pencil,
} from "lucide-react";
import {
	type Dispatch,
	type ReactElement,
	type KeyboardEvent as ReactKeyboardEvent,
	type MouseEvent as ReactMouseEvent,
	type ReactNode,
	type RefObject,
	type SetStateAction,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { docQuery, docsQuery } from "../api.ts";
import { AppendHere } from "../components/append-here.tsx";
import { BrokenLinks, BrokenLinksEntry } from "../components/broken-links.tsx";
import { DocEditor } from "../components/doc-editor.tsx";
import { DocLifecycle } from "../components/doc-lifecycle.tsx";
import { EmptyButtons, EmptyState } from "../components/empty-state.tsx";
import {
	type DocLinks,
	type HeadingAppending,
	Markdown,
	plainClick,
} from "../components/markdown.tsx";
import { MountAction, UnmountButton } from "../components/mount-docs.tsx";
import { Problems } from "../components/problems.tsx";
import { Property } from "../components/property.tsx";
import { RenameDocDialog } from "../components/rename-doc.tsx";
import { StatusIcon } from "../components/status-icon.tsx";
import { Button } from "../components/ui/button.tsx";
import { Kbd } from "../components/ui/kbd.tsx";
import { Tooltip } from "../components/ui/tooltip.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import { bodyLineOf, editBlock } from "../doc-editing.ts";
import {
	type DocHeading,
	type DocNode,
	decisionRecords,
	docHref,
	docTree,
	firstDocument,
	foldersOf,
	frontmatterEntries,
	isMissingDocument,
	LIFECYCLE_KEYS,
	REFUSAL_TEXT,
	recordStatusTone,
	resolveDocLink,
	sectionIds,
	sectionOfId,
	type TocEntry,
	tableOfContents,
	tocFirst,
	tocSize,
	treeRows,
} from "../docs.ts";
import type { ImageSource } from "../images.ts";
import { useIssueRefs } from "../issue-refs.ts";
import { fullTime } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useDelayed, useWidth } from "../lib/hooks.ts";
import { type RowProps, useListKeys } from "../list-keys.ts";
import { useLocal } from "../local.ts";
import { useShortcuts } from "../shortcuts.ts";
import { ApiError, projectName, projectRef } from "../state.ts";

/** The page's title in the browser while a document is open, and once it closes. */
const APP_TITLE = "ShipFR";
/**
 * Below this width of the document's area, its rail sits above its text instead of beside it: the text keeps at least
 * 440 px beside the rail's 280 (SHIP-299.6), so it is beside from a 1280 px window with the sidebar open.
 */
const RAIL_BESIDE = 720;
/** Above the text, the rail lists this many linked issues and a button for the rest, so the text stays in view. */
const STACKED_LINKS = 3;
/** Above the text, the table of contents lists this many entries and a button for the rest, for the same reason. */
const STACKED_TOC = 5;
/**
 * A heading is the current section once its top is this close to the top of the scrolling area: a little more than
 * the 16 px a heading keeps above it when scrolled to (`scroll-mt-4`).
 */
const SECTION_LINE = 24;

/**
 * Wireframe 04, read-only: a project's docs. The mounted-files tree on the left; the document the URL names (`path`)
 * beside it with its stored path, the rendered text, and a rail of the issues that link to it and its frontmatter.
 * With no document named, the first mount's landing page (or README) opens; with nothing mounted, how to mount.
 * Everything follows the project live: any change in it reads the tree and the open document again.
 */
export function ProjectDocs({
	project,
	path,
	links = false,
}: {
	project: ProjectSummary;
	/** The stored path the URL names; null on `/projects/$ref/docs` and on the Broken links list. */
	path: string | null;
	/** `/projects/$ref/docs/links`: the project's broken and ambiguous links in place of a document (SHIP-330.3). */
	links?: boolean;
}): ReactElement {
	const ref = projectRef(project);
	const name = projectName(project);
	const list = useQuery(docsQuery(project.uid));
	const slow = useDelayed(list.isPending, 150);

	if (path === null && !links && list.data !== undefined) {
		const first = firstDocument(list.data);
		if (first !== null) {
			return <Navigate to="/projects/$ref/docs/$" params={{ ref, _splat: first }} replace />;
		}
	}

	const noMounts = list.data !== undefined && list.data.mounts.length === 0;
	const open =
		path === null ? undefined : list.data?.documents.find((document) => document.path === path);
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<ViewHeader
				trail={links || open !== undefined ? [name, "Docs"] : [name]}
				title={links ? "Broken links" : (open?.title ?? "Docs")}
			/>
			{list.isError ? (
				<div role="alert" className="px-6 py-6">
					<p className="font-medium">ShipFR couldn't list the docs of {name}.</p>
					<p className="text-muted-foreground">{list.error.message}</p>
				</div>
			) : noMounts ? (
				<NothingMounted project={project} />
			) : (
				<div className="flex min-h-0 flex-1">
					<aside
						aria-label="Mounted files"
						className="flex w-56 shrink-0 flex-col overflow-y-auto border-r px-2 py-4 max-lg:w-48"
					>
						<BrokenLinksEntry projectRef={ref} projectUid={project.uid} current={links} />
						{list.data === undefined ? (
							<>
								<MountedHeading project={project} />
								{slow ? <TreeSkeleton /> : null}
							</>
						) : (
							<DocLists project={project} list={list.data} open={path} />
						)}
					</aside>
					<div className="flex min-h-0 min-w-0 flex-1 flex-col">
						{links ? (
							<BrokenLinks projectRef={ref} projectUid={project.uid} />
						) : path === null ? (
							list.data === undefined ? null : list.data.documents.length === 0 ? (
								<EmptyState
									name="docs-empty-mounts"
									title="No documents yet"
									sentence="A Markdown file saved in one of the mounted folders shows here."
								>
									<EmptyButtons>
										<MountAction project={project} variant="outline" />
									</EmptyButtons>
								</EmptyState>
							) : (
								<p className="px-8 py-6 text-muted-foreground">Pick a document from the tree.</p>
							)
						) : (
							<DocumentView
								key={path}
								project={project}
								path={path}
								listed={list.data?.documents}
								mounts={list.data?.mounts}
							/>
						)}
					</div>
				</div>
			)}
		</div>
	);
}

function MountedHeading({ project }: { project: ProjectSummary }): ReactElement {
	return (
		<div className="flex items-center justify-between gap-2 pb-2 pl-2">
			<h2 className="font-medium text-muted-foreground text-xs">Mounted files</h2>
			<MountMore project={project} />
		</div>
	);
}

/** A row's part in the lists' keys: a decision's, a tree row's by its path, or the Archived toggle's. */
type RowOf = (row: string) => RowProps;
const decisionRow = (path: string): string => `decision ${path}`;
const treeRow = (path: string): string => `tree ${path}`;
const ARCHIVED_ROW = "archived";

/**
 * The decisions and the tree, under one set of keys (SHIP-433.3): J and K go through the rows shown, from the open
 * document, and Enter opens a document, or opens or closes a folder. The tree keeps its arrows.
 */
function DocLists({
	project,
	list,
	open,
}: {
	project: ProjectSummary;
	list: DocList;
	open: string | null;
}): ReactElement {
	const ref = projectRef(project);
	const { tree, archived, records } = useMemo(() => {
		const current = list.documents.filter((document) => document.archived_at === null);
		return {
			tree: docTree(current),
			archived: list.documents.filter((document) => document.archived_at !== null),
			records: decisionRecords(current),
		};
	}, [list.documents]);
	const [folded, setFolded] = useState(false);
	const openArchived = archived.some((document) => document.path === open);
	const [showArchived, setShowArchived] = useState(openArchived);
	useEffect(() => {
		if (openArchived) setShowArchived(true);
	}, [openArchived]);
	const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
	// Opening a document opens the folders that hold it.
	useEffect(() => {
		if (open === null) return;
		const holding = foldersOf(open);
		setClosed((was) =>
			holding.some((folder) => was.has(folder))
				? new Set([...was].filter((folder) => !holding.includes(folder)))
				: was,
		);
	}, [open]);
	const toggle = (folder: string, to?: boolean): void =>
		setClosed((was) => {
			const isOpen = !was.has(folder);
			const next = to ?? !isOpen;
			if (next === isOpen) return was;
			const set = new Set(was);
			if (next) set.delete(folder);
			else set.add(folder);
			return set;
		});
	const keys = useListKeys({
		// Each document has its own place, so the keys start from the one that is open.
		page: `docs ${project.uid} ${open ?? ""}`,
		start: open === null ? null : treeRow(open),
		keys: [
			...(folded ? [] : records.map((record) => decisionRow(record.path))),
			...treeRows(tree, closed).map(treeRow),
			...(archived.length === 0 ? [] : [ARCHIVED_ROW]),
			...(showArchived ? archived.map((document) => treeRow(document.path)) : []),
		],
		shownBy: JSON.stringify([folded, showArchived, [...closed]]),
	});
	return (
		<>
			<Decisions
				projectRef={ref}
				records={records}
				open={open}
				folded={folded}
				setFolded={setFolded}
				rowOf={keys.row}
			/>
			<MountedHeading project={project} />
			<DocTree
				projectRef={ref}
				tree={tree}
				archived={archived}
				open={open}
				closed={closed}
				toggle={toggle}
				showArchived={showArchived}
				setShowArchived={setShowArchived}
				rowOf={keys.row}
			/>
			<MountProblems list={list} project={project} />
		</>
	);
}

/**
 * The project's decision records, grouped above the tree (SHIP-282.11): each by its ID and title with its status, by
 * number, opening its page. The group folds; nothing shows when the project has none. An archived record is left out
 * (ADR 0027), as `doc list --series decision` leaves it out: it shows only under the tree's Archived toggle.
 */
function Decisions({
	projectRef: ref,
	records,
	open,
	folded,
	setFolded,
	rowOf,
}: {
	projectRef: string;
	records: ReturnType<typeof decisionRecords<DocumentSummary>>;
	open: string | null;
	folded: boolean;
	setFolded: Dispatch<SetStateAction<boolean>>;
	rowOf: RowOf;
}): ReactElement | null {
	if (records.length === 0) return null;
	return (
		<section aria-labelledby="decisions-heading" data-decisions="" className="mb-4 border-b pb-3">
			<h2 id="decisions-heading">
				<button
					type="button"
					aria-expanded={!folded}
					onClick={() => setFolded((was) => !was)}
					className="flex h-7 w-full items-center gap-1 rounded-sm px-2 font-medium text-muted-foreground text-xs transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground"
				>
					<ChevronRight
						className={cn(
							"-ml-1 size-3.5 shrink-0 transition-transform duration-100",
							!folded && "rotate-90",
						)}
						strokeWidth={1.5}
						aria-hidden="true"
					/>
					<span className="flex-1 text-left">Decisions</span>
					<span className="tabular-nums">{records.length}</span>
				</button>
			</h2>
			{folded ? null : (
				<ul className="mt-px flex flex-col gap-px">
					{records.map((record) => {
						const current = record.path === open;
						return (
							<li key={record.path}>
								<Link
									to="/projects/$ref/docs/$"
									params={{ ref, _splat: record.path }}
									data-decision={record.id}
									{...rowOf(decisionRow(record.path))}
									aria-current={current ? "page" : undefined}
									title={`${record.title}\n${record.path}`}
									className={cn(
										"flex w-full min-w-0 flex-col gap-0.5 rounded-sm px-2 py-1.5 text-left transition-colors duration-100 ease-out hover:bg-muted/70 data-selected:bg-muted",
										current ? "item-highlight text-foreground" : "text-foreground/85",
									)}
								>
									<span className="flex items-center gap-2">
										<span className="flex-1 font-mono text-[12px] text-muted-foreground">
											{record.id}
										</span>
										{record.status === null ? null : <RecordStatus status={record.status} />}
									</span>
									<span className={cn("truncate text-[13px]", current && "font-medium")}>
										{record.title}
									</span>
								</Link>
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}

const TONE_CLASS: Readonly<Record<ReturnType<typeof recordStatusTone>, string>> = {
	done: "text-status-done",
	progress: "text-status-progress",
	rejected: "text-destructive",
	muted: "text-muted-foreground",
};

/** A record's status as a small dot and its word, in its tone (accepted, proposed, rejected, superseded). */
function RecordStatus({ status }: { status: string }): ReactElement {
	const tone = TONE_CLASS[recordStatusTone(status)];
	return (
		<span data-record-status={status} className="flex shrink-0 items-center gap-1 text-xs">
			<span className={cn("size-1.5 rounded-full bg-current", tone)} aria-hidden="true" />
			<span className="text-muted-foreground">{status}</span>
		</span>
	);
}

/** No docs mounted (ADR 0034): mount a folder here, or on another machine, the command. */
function NothingMounted({ project }: { project: ProjectSummary }): ReactElement {
	return (
		<EmptyState
			name="docs"
			title="No docs mounted"
			sentence={`Mount a folder of ${projectName(project)} to read its Markdown here; nothing is copied or changed.`}
		>
			<EmptyButtons>
				<MountAction project={project} />
			</EmptyButtons>
		</EmptyState>
	);
}

/** Beside "Mounted files": mount another folder, on this machine only (ADR 0034). */
function MountMore({ project }: { project: ProjectSummary }): ReactElement | null {
	return useLocal() ? <MountAction project={project} variant="ghost" size="icon" /> : null;
}

function TreeSkeleton(): ReactElement {
	return (
		<div className="flex flex-col gap-2 px-2" aria-hidden="true">
			<span className="h-3 w-24 rounded-sm bg-muted" />
			<span className="ml-4 h-3 w-28 rounded-sm bg-muted" />
			<span className="ml-4 h-3 w-20 rounded-sm bg-muted" />
		</div>
	);
}

/** What a mount that lists nothing, and a file that isn't a document, mean, in a line each. */
const MOUNT_STATE_TEXT: Readonly<Record<Exclude<MountView["state"], "ok">, string>> = {
	missing: "not found",
	outside_root: "outside the project",
};

function MountProblems({
	list,
	project,
}: {
	list: DocList;
	project: ProjectSummary;
}): ReactElement | null {
	const mounts = list.mounts.filter((mount) => mount.state !== "ok");
	if (mounts.length === 0 && list.skipped.length === 0) return null;
	return (
		<ul className="mt-4 flex flex-col gap-1 border-t px-2 pt-3 text-muted-foreground text-xs">
			{mounts.map((mount) => (
				<li
					key={mount.key}
					data-mount-problem={mount.key}
					className="flex items-center justify-between gap-2"
				>
					<span className="min-w-0">
						<span className="font-mono">{mount.path}</span>:{" "}
						{MOUNT_STATE_TEXT[mount.state as Exclude<MountView["state"], "ok">]}
					</span>
					<UnmountButton project={project} mount={mount} />
				</li>
			))}
			{list.skipped.map((file) => (
				<li key={file.path} data-skipped={file.path} title={file.path}>
					<span className="font-mono">{file.path.slice(file.path.lastIndexOf("/") + 1)}</span>{" "}
					skipped: {REFUSAL_TEXT[file.reason]}
				</li>
			))}
		</ul>
	);
}

/**
 * The mounted files as a tree: folders open and close, documents are links. ↑ ↓ move between rows, ← closes a folder
 * (or goes to the one holding the row), → opens one, Home and End go to the ends; Enter and Space work as on any link
 * or button. The open document is marked, and the folders holding it are open. Archived documents (ADR 0027) are
 * left out of the tree and listed by path under an Archived toggle at its end, closed unless one of them is open.
 */
function DocTree({
	projectRef: ref,
	tree,
	archived,
	open,
	closed,
	toggle,
	showArchived,
	setShowArchived,
	rowOf,
}: {
	projectRef: string;
	tree: readonly DocNode[];
	archived: DocList["documents"];
	open: string | null;
	closed: ReadonlySet<string>;
	toggle: (folder: string, to?: boolean) => void;
	showArchived: boolean;
	setShowArchived: Dispatch<SetStateAction<boolean>>;
	rowOf: RowOf;
}): ReactElement {
	const root = useRef<HTMLUListElement>(null);
	const onKeyDown = (event: ReactKeyboardEvent<HTMLUListElement>): void => {
		const rows = [...(root.current?.querySelectorAll<HTMLElement>("[data-tree-row]") ?? [])];
		const target = event.target instanceof HTMLElement ? event.target : null;
		const at = target === null ? -1 : rows.indexOf(target);
		if (at < 0) return;
		const focus = (index: number): void => {
			const row = rows[Math.max(0, Math.min(index, rows.length - 1))];
			row?.focus();
		};
		const folder = target?.dataset.folder;
		switch (event.key) {
			case "ArrowDown":
				focus(at + 1);
				break;
			case "ArrowUp":
				focus(at - 1);
				break;
			case "Home":
				focus(0);
				break;
			case "End":
				focus(rows.length - 1);
				break;
			case "ArrowRight":
				if (target?.dataset.archivedToggle !== undefined) {
					if (!showArchived) setShowArchived(true);
					else focus(at + 1);
					break;
				}
				if (folder === undefined) return;
				if (closed.has(folder)) toggle(folder, true);
				else focus(at + 1);
				break;
			case "ArrowLeft": {
				if (target?.dataset.archivedToggle !== undefined) {
					if (!showArchived) return;
					setShowArchived(false);
					break;
				}
				// An archived document's row goes to the toggle above it.
				if (target?.dataset.archivedDoc !== undefined) {
					rows.find((row) => row.dataset.archivedToggle !== undefined)?.focus();
					break;
				}
				if (folder !== undefined && !closed.has(folder)) {
					toggle(folder, false);
					break;
				}
				const path = folder ?? target?.dataset.doc ?? "";
				const parent = foldersOf(path).at(-1);
				if (parent === undefined) return;
				rows.find((row) => row.dataset.folder === parent)?.focus();
				break;
			}
			default:
				return;
		}
		event.preventDefault();
	};

	if (tree.length === 0 && archived.length === 0) {
		return <p className="px-2 text-muted-foreground text-xs">No Markdown documents yet.</p>;
	}
	return (
		<ul ref={root} aria-label="Documents" className="flex flex-col gap-px" onKeyDown={onKeyDown}>
			{tree.map((node) => (
				<TreeNode
					key={node.path}
					node={node}
					projectRef={ref}
					open={open}
					closed={closed}
					toggle={toggle}
					rowOf={rowOf}
				/>
			))}
			{archived.length === 0 ? null : (
				<li className={cn(tree.length > 0 && "mt-2 border-t pt-2")}>
					<button
						type="button"
						data-tree-row=""
						data-archived-toggle=""
						{...rowOf(ARCHIVED_ROW)}
						aria-expanded={showArchived}
						onClick={() => setShowArchived((was) => !was)}
						className={cn(ROW, "text-muted-foreground")}
					>
						<ChevronRight
							className={cn(
								"-ml-1 size-3.5 shrink-0 transition-transform duration-100",
								showArchived && "rotate-90",
							)}
							strokeWidth={1.5}
							aria-hidden="true"
						/>
						<Archive className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
						<span className="truncate">Archived</span>
						<span className="ml-auto tabular-nums text-xs">{archived.length}</span>
					</button>
					{showArchived ? (
						<ul aria-label="Archived documents" className="flex flex-col gap-px pl-3">
							{archived.map((document) => {
								const current = document.path === open;
								return (
									<li key={document.path}>
										<Link
											to="/projects/$ref/docs/$"
											params={{ ref, _splat: document.path }}
											data-tree-row=""
											data-doc={document.path}
											data-archived-doc=""
											{...rowOf(treeRow(document.path))}
											aria-current={current ? "page" : undefined}
											title={`${document.title}\n${document.path}\nArchived ${document.archived_at}`}
											className={cn(
												ROW,
												current
													? "item-highlight font-medium text-foreground"
													: "text-muted-foreground",
											)}
										>
											<FileText
												className="size-3.5 shrink-0"
												strokeWidth={1.5}
												aria-hidden="true"
											/>
											<span className="truncate font-mono">{document.path}</span>
										</Link>
									</li>
								);
							})}
						</ul>
					) : null}
				</li>
			)}
		</ul>
	);
}

const ROW =
	"flex h-7 w-full min-w-0 items-center gap-1.5 rounded-sm px-2 text-left text-[13px] transition-colors duration-100 ease-out hover:bg-muted/70 data-selected:bg-muted";

function TreeNode({
	node,
	projectRef: ref,
	open,
	closed,
	toggle,
	rowOf,
}: {
	node: DocNode;
	projectRef: string;
	open: string | null;
	closed: ReadonlySet<string>;
	toggle: (folder: string) => void;
	rowOf: RowOf;
}): ReactElement {
	if (node.kind === "document") {
		const current = node.path === open;
		return (
			<li>
				<Link
					to="/projects/$ref/docs/$"
					params={{ ref, _splat: node.path }}
					data-tree-row=""
					data-doc={node.path}
					{...rowOf(treeRow(node.path))}
					aria-current={current ? "page" : undefined}
					title={node.title === node.name ? node.path : `${node.title}\n${node.path}`}
					className={cn(
						ROW,
						current ? "item-highlight font-medium text-foreground" : "text-foreground/85",
					)}
				>
					<FileText
						className="size-3.5 shrink-0 text-muted-foreground"
						strokeWidth={1.5}
						aria-hidden="true"
					/>
					<span className="truncate font-mono">{node.name}</span>
				</Link>
			</li>
		);
	}
	const isOpen = !closed.has(node.path);
	const Icon = isOpen ? FolderOpen : Folder;
	return (
		<li>
			<button
				type="button"
				data-tree-row=""
				data-folder={node.path}
				{...rowOf(treeRow(node.path))}
				aria-expanded={isOpen}
				onClick={() => toggle(node.path)}
				className={cn(ROW, "text-foreground/85")}
			>
				<ChevronRight
					className={cn(
						"-ml-1 size-3.5 shrink-0 text-muted-foreground transition-transform duration-100",
						isOpen && "rotate-90",
					)}
					strokeWidth={1.5}
					aria-hidden="true"
				/>
				<Icon
					className="size-3.5 shrink-0 text-muted-foreground"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
				<span className="truncate font-mono">{node.name}</span>
			</button>
			{isOpen ? (
				<ul className="flex flex-col gap-px pl-3">
					{node.children.map((child) => (
						<TreeNode
							key={child.path}
							node={child}
							projectRef={ref}
							open={open}
							closed={closed}
							toggle={toggle}
							rowOf={rowOf}
						/>
					))}
				</ul>
			) : null}
		</li>
	);
}

/**
 * The document the URL names: its stored path and revision, its problems, its text as Markdown, and the rail of the
 * issues that link to it and its frontmatter. A path that isn't a document says so, and nothing more is read; one
 * deleted while open says it is gone.
 */
function DocumentView({
	project,
	path,
	listed,
	mounts,
}: {
	project: ProjectSummary;
	path: string;
	listed: DocList["documents"] | undefined;
	mounts: DocList["mounts"] | undefined;
}): ReactElement {
	const ref = projectRef(project);
	const name = projectName(project);
	const navigate = useNavigate();
	const query = useQuery(docQuery(project.uid, path));
	const slow = useDelayed(query.isPending, 150);
	const missing = query.isError && isMissingDocument(query.error);
	// Read once, then not found: it was deleted, renamed or moved while open.
	const gone = missing && query.data !== undefined;
	const reason = missing ? refusalOf(query.error) : null;
	const shown: DocShow | undefined = query.isError ? undefined : query.data;
	const title = shown?.document.title ?? null;

	useEffect(() => {
		document.title = `${title ?? path} · ${APP_TITLE}`;
		return () => {
			document.title = APP_TITLE;
		};
	}, [title, path]);

	const issueRefs = useIssueRefs(shown?.document.body ?? "", project.uid);
	// Images resolve against the document as listed, so a path asked in another case still finds its folder.
	const listedPath = shown?.document.path ?? path;
	const images = useMemo(
		(): ImageSource => ({ projectUid: project.uid, document: listedPath }),
		[project.uid, listedPath],
	);
	const area = useRef<HTMLDivElement>(null);
	const width = useWidth(area);
	const wide = width >= RAIL_BESIDE;
	const article = useRef<HTMLElement>(null);
	const scroller = useRef<HTMLDivElement>(null);
	const body = useRef<HTMLDivElement>(null);
	const sections = useSections({
		projectRef: ref,
		path,
		body: shown?.document.body,
		// Laid out once its width is known: before that it is stacked, and would scroll in the wrong box.
		ready: shown !== undefined && width > 0,
		article,
		scroller: wide ? body : scroller,
	});
	const { goTo } = sections;

	const docLinks = useMemo((): DocLinks => {
		const paths = new Set((listed ?? []).map((document) => document.path));
		const here = docHref(ref, path);
		return {
			resolve: (href) => {
				const target = resolveDocLink(path, href, paths);
				return target === null ? null : docHref(ref, target.path, target.section);
			},
			open: (page) => {
				const at = page.indexOf("#");
				// A section of this document, or the document itself, scrolls here; another document opens.
				if ((at < 0 ? page : page.slice(0, at)) === here) {
					goTo(at < 0 ? null : decodeURIComponent(page.slice(at + 1)));
				} else {
					void navigate({ href: page, hashScrollIntoView: false });
				}
			},
			sectionHref: (slug) => docHref(ref, path, slug),
		};
	}, [listed, path, ref, navigate, goTo]);

	// Editing its source (SHIP-305.5): only in a writable mount of a writable project; otherwise the header says why.
	const [editing, setEditing] = useState(false);
	const [renaming, setRenaming] = useState(false);
	const mount = mounts?.find((each) => each.key === shown?.document.mount);
	const blocked = shown === undefined || mounts === undefined ? null : editBlock(project, mount);
	const canEdit = shown !== undefined && mounts !== undefined && blocked === null;
	useShortcuts({
		"text.edit": () => {
			if (!canEdit || editing) return false;
			setEditing(true);
			return true;
		},
	});
	// Appending under a heading (ADR 0027): where editing is, with the revision the page shows.
	const shownDocument = shown?.document;
	const appending = useMemo((): HeadingAppending | undefined => {
		if (!canEdit || shownDocument === undefined) return undefined;
		const bodyLine = bodyLineOf(shownDocument.frontmatter_source);
		return {
			control: (heading) => (
				<AppendHere
					projectUid={project.uid}
					path={shownDocument.path}
					revision={shownDocument.revision}
					body={shownDocument.body}
					bodyLine={bodyLine}
					heading={heading}
				/>
			),
		};
	}, [canEdit, shownDocument, project.uid]);
	// The last document read stays in the editor while a read fails, so a file removed meanwhile keeps its text there.
	const editingShown = query.data;
	if (editing && editingShown !== undefined) {
		return (
			<DocEditor
				projectUid={project.uid}
				shown={editingShown}
				removed={gone}
				onClose={() => setEditing(false)}
				docLinks={docLinks}
				images={images}
			/>
		);
	}

	return (
		<section
			ref={area}
			aria-label={`Document ${path}`}
			data-doc-page={path}
			className="flex min-h-0 flex-1 flex-col"
		>
			<div className="flex h-11 shrink-0 items-center gap-3 border-b px-6">
				<FileText
					className="size-4 shrink-0 text-muted-foreground"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
				{shown?.document.id == null ? null : (
					<span data-record-id="" className="shrink-0 font-mono text-[13px]">
						{shown.document.id}
					</span>
				)}
				{shown?.document.status == null ? null : <RecordStatus status={shown.document.status} />}
				<span
					data-doc-path=""
					className={cn(
						"min-w-0 flex-1 truncate font-mono text-[13px]",
						shown?.document.id != null && "text-muted-foreground",
					)}
					title={path}
				>
					{path}
				</span>
				{shown === undefined ? null : (
					<span
						className="shrink-0 font-mono text-muted-foreground text-xs"
						title={shown.document.revision}
					>
						{shown.document.revision.replace(/^sha256:/, "").slice(0, 12)}
					</span>
				)}
				{canEdit && shown !== undefined ? (
					<>
						<Tooltip content="Move it to a new path, with every link to it">
							<Button
								variant="outline"
								size="sm"
								data-doc-rename=""
								className="shrink-0 gap-1.5"
								onClick={() => setRenaming(true)}
							>
								<FilePen className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
								Rename
							</Button>
						</Tooltip>
						<RenameDocDialog
							projectUid={project.uid}
							projectRef={ref}
							path={shown.document.path}
							open={renaming}
							onOpenChange={setRenaming}
						/>
					</>
				) : null}
				{canEdit ? (
					<Tooltip content="Edit the source">
						<Button
							variant="outline"
							size="sm"
							data-doc-edit=""
							className="shrink-0 gap-1.5"
							onClick={() => setEditing(true)}
						>
							<Pencil className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
							Edit
							<Kbd>E</Kbd>
						</Button>
					</Tooltip>
				) : blocked !== null ? (
					<Tooltip content={blocked}>
						<span
							data-doc-read-only={blocked}
							className="flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-0.5 text-muted-foreground text-xs"
						>
							<Lock className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
							Read-only
							<span className="sr-only">: {blocked}</span>
						</span>
					</Tooltip>
				) : null}
			</div>
			{gone ? (
				<Notice>
					<span className="font-mono">{path}</span> is no longer in {name}: it was deleted, renamed
					or moved.
				</Notice>
			) : missing ? (
				<Notice>
					No document at <span className="font-mono">{path}</span> in {name}
					{reason === null ? "." : `: ${REFUSAL_TEXT[reason]}.`}
				</Notice>
			) : query.isError ? (
				<div role="alert" className="px-8 py-6">
					<p className="font-medium">ShipFR couldn't read {path}.</p>
					<p className="text-muted-foreground">{query.error.message}</p>
				</div>
			) : shown === undefined ? (
				slow ? (
					<BodySkeleton />
				) : null
			) : (
				<div
					ref={scroller}
					className={cn(
						"min-h-0 flex-1",
						wide
							? "grid grid-cols-[minmax(0,1fr)_280px] grid-rows-[minmax(0,1fr)]"
							: "flex flex-col overflow-y-auto",
					)}
				>
					<div
						ref={body}
						tabIndex={-1}
						data-doc-body=""
						className={cn("min-w-0 outline-none", wide && "min-h-0 overflow-y-auto")}
					>
						{wide ? null : (
							<Rail
								shown={shown}
								projectRef={ref}
								projectUid={project.uid}
								listed={listed}
								editable={canEdit}
								part="links"
								contents={<Contents sections={sections} stacked />}
							/>
						)}
						<article
							ref={article}
							className="flex flex-col gap-4 px-8 pt-6 pb-12 animate-in fade-in [animation-duration:150ms] [&_:is(h1,h2,h3,h4,h5,h6)]:outline-none"
						>
							<Problems diagnostics={shown.document.diagnostics} />
							{shown.document.body.trim() === "" ? (
								<p className="text-muted-foreground">This document is empty.</p>
							) : (
								<Markdown
									text={shown.document.body}
									variant="document"
									docLinks={docLinks}
									issueRefs={issueRefs}
									images={images}
									appending={appending}
								/>
							)}
						</article>
						{wide ? null : (
							<Rail
								shown={shown}
								projectRef={ref}
								projectUid={project.uid}
								listed={listed}
								editable={canEdit}
								part="properties"
							/>
						)}
					</div>
					{wide ? (
						<Rail
							shown={shown}
							projectRef={ref}
							projectUid={project.uid}
							listed={listed}
							editable={canEdit}
							part="beside"
							contents={<Contents sections={sections} stacked={false} />}
						/>
					) : null}
				</div>
			)}
		</section>
	);
}

/** A document's sections as its page uses them: its table of contents, the current section, and going to one. */
interface Sections {
	readonly entries: readonly TocEntry[];
	/** The current section's heading ID, or null before the first entry is reached. */
	readonly current: string | null;
	/** Its page, by a heading's slug, so an entry is a real link. */
	href(slug: string): string;
	/**
	 * Scrolls to a section by its slug and puts it in the URL's hash; null goes to the top. A slug that names no
	 * heading changes the hash and nothing else.
	 */
	goTo(slug: string | null): void;
}

/** The heading a URL's section names in `root`, if any. */
function sectionElement(root: HTMLElement | null, section: string): HTMLElement | null {
	if (root === null || section === "") return null;
	for (const id of sectionIds(section)) {
		const found = root.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`);
		if (found !== null) return found;
	}
	return null;
}

/** Scrolls to a heading and moves focus there without scrolling again, so the next Tab goes on from the section. */
function land(heading: HTMLElement): void {
	heading.scrollIntoView({ block: "start" });
	if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
	heading.focus({ preventScroll: true });
}

/**
 * The open document's sections (SHIP-305.2). The table of contents is read from the rendered headings. The URL's hash
 * names a section: once the text shows, the page scrolls there, once per hash, so a live refetch never scrolls again;
 * a hash that names no heading leaves the top. The current section is the last entry whose heading has reached the
 * top of the scrolling area, or the URL's when the area can't scroll further and its heading is in view.
 */
function useSections({
	projectRef: ref,
	path,
	body,
	ready,
	article,
	scroller,
}: {
	projectRef: string;
	path: string;
	body: string | undefined;
	ready: boolean;
	article: RefObject<HTMLElement | null>;
	scroller: RefObject<HTMLElement | null>;
}): Sections {
	const navigate = useNavigate();
	const hash = useLocation({ select: (location) => location.hash });
	const [headings, setHeadings] = useState<readonly DocHeading[]>([]);
	const [current, setCurrent] = useState<string | null>(null);
	const entries = useMemo(() => tableOfContents(headings), [headings]);

	// The headings as rendered, read again when the text changes.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the rendered text is what changes the headings.
	useEffect(() => {
		const found = [
			...(article.current?.querySelectorAll<HTMLElement>(
				":is(h1, h2, h3, h4, h5, h6)[id^='md-']",
			) ?? []),
		].map((heading) => ({
			id: heading.id,
			level: Number(heading.tagName.slice(1)),
			text: heading.textContent?.trim() ?? "",
		}));
		setHeadings((was) => (JSON.stringify(was) === JSON.stringify(found) ? was : found));
	}, [body, ready, article]);

	// Land on the URL's section once the text is laid out, and again only when the hash changes.
	const landed = useRef<string | null>(null);
	useEffect(() => {
		if (!ready || landed.current === hash) return;
		landed.current = hash;
		const heading = sectionElement(article.current, hash);
		if (heading !== null) land(heading);
	}, [ready, hash, article]);

	// The current section, followed as the text scrolls, at most once a frame.
	useEffect(() => {
		const area = scroller.current;
		const root = article.current;
		if (!ready || area === null || root === null) return;
		const ids = flatIds(entries);
		const measure = (): void => {
			const top = area.getBoundingClientRect().top;
			let at: string | null = null;
			for (const id of ids) {
				const heading = root.querySelector(`[id="${CSS.escape(id)}"]`);
				if (heading === null) continue;
				if (heading.getBoundingClientRect().top - top > SECTION_LINE) break;
				at = id;
			}
			const end = area.scrollTop + area.clientHeight >= area.scrollHeight - 2;
			const named = sectionElement(root, hash);
			if (end && named !== null && ids.includes(named.id)) {
				const box = named.getBoundingClientRect();
				const view = area.getBoundingClientRect();
				if (box.top >= view.top && box.bottom <= view.bottom) at = named.id;
			}
			setCurrent(at);
		};
		let frame = 0;
		const onScroll = (): void => {
			if (frame !== 0) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				measure();
			});
		};
		measure();
		area.addEventListener("scroll", onScroll, { passive: true });
		return () => {
			area.removeEventListener("scroll", onScroll);
			cancelAnimationFrame(frame);
		};
	}, [ready, entries, hash, article, scroller]);

	const href = useCallback((slug: string) => docHref(ref, path, slug), [ref, path]);
	const goTo = useCallback(
		(slug: string | null): void => {
			if (slug === null) {
				scroller.current?.scrollTo({ top: 0 });
			} else {
				const heading = sectionElement(article.current, slug);
				if (heading !== null) land(heading);
			}
			landed.current = slug ?? "";
			void navigate({
				href: docHref(ref, path, slug),
				hashScrollIntoView: false,
				resetScroll: false,
			});
		},
		[ref, path, navigate, article, scroller],
	);
	return { entries, current, href, goTo };
}

function flatIds(entries: readonly TocEntry[]): string[] {
	return entries.flatMap((entry) => [entry.id, ...flatIds(entry.children)]);
}

/**
 * The table of contents (SHIP-305.2): "On this page" and the document's headings nested by level, each a link to its
 * section, the current one marked. Above the text it lists the first few, with a button for the rest. Nothing shows
 * for a document with few headings.
 */
function Contents({
	sections,
	stacked,
}: {
	sections: Sections;
	stacked: boolean;
}): ReactElement | null {
	const [all, setAll] = useState(false);
	const list = useRef<HTMLElement>(null);
	// Beside the text, the rail keeps the current entry in view as the text scrolls.
	useEffect(() => {
		if (stacked || sections.current === null) return;
		list.current?.querySelector('[aria-current="location"]')?.scrollIntoView({ block: "nearest" });
	}, [stacked, sections.current]);
	const total = tocSize(sections.entries);
	if (total === 0) return null;
	const entries = stacked && !all ? tocFirst(sections.entries, STACKED_TOC) : sections.entries;
	const more = total - tocSize(entries);
	return (
		<nav ref={list} aria-labelledby="toc-heading" data-toc={stacked ? "stacked" : "beside"}>
			<h2 id="toc-heading" className="pb-2 font-semibold text-sm">
				On this page
			</h2>
			<TocList entries={entries} depth={0} sections={sections} />
			{more === 0 ? null : (
				<button
					type="button"
					data-more-toc=""
					onClick={() => setAll(true)}
					className="mt-1 rounded-sm text-muted-foreground text-sm underline underline-offset-4 outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
				>
					Show all {total} sections
				</button>
			)}
		</nav>
	);
}

/** An entry's indent by its depth: 12 px a level, the deepest levels kept at the fourth. */
const TOC_INDENT = ["pl-3", "pl-6", "pl-9", "pl-12"] as const;

function TocList({
	entries,
	depth,
	sections,
}: {
	entries: readonly TocEntry[];
	depth: number;
	sections: Sections;
}): ReactElement {
	return (
		<ul className={cn("flex flex-col", depth === 0 && "border-l")}>
			{entries.map((entry) => {
				const slug = sectionOfId(entry.id);
				const current = entry.id === sections.current;
				return (
					<li key={entry.id}>
						<a
							href={sections.href(slug)}
							data-toc-entry={slug}
							aria-current={current ? "location" : undefined}
							title={entry.text}
							onClick={(event: ReactMouseEvent) => {
								if (!plainClick(event)) return;
								event.preventDefault();
								sections.goTo(slug);
							}}
							className={cn(
								TOC_INDENT[Math.min(depth, TOC_INDENT.length - 1)],
								"-ml-px block truncate rounded-r-sm border-l-2 py-1 pr-2 text-[13px] leading-5 outline-none transition-colors duration-100 ease-out hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring focus-visible:outline-offset-2",
								current
									? "border-primary font-medium text-foreground"
									: "border-transparent text-muted-foreground",
							)}
						>
							{entry.text}
						</a>
						{entry.children.length === 0 ? null : (
							<TocList entries={entry.children} depth={depth + 1} sections={sections} />
						)}
					</li>
				);
			})}
		</ul>
	);
}

function refusalOf(error: unknown): DocumentRefusal | null {
	if (!(error instanceof ApiError)) return null;
	const reason = error.error.details?.reason;
	return typeof reason === "string" && reason in REFUSAL_TEXT ? (reason as DocumentRefusal) : null;
}

function Notice({ children }: { children: ReactNode }): ReactElement {
	return (
		<p data-doc-notice="" className="px-8 py-6 text-muted-foreground">
			{children}
		</p>
	);
}

function BodySkeleton(): ReactElement {
	return (
		<div className="flex flex-col gap-3 px-8 py-6" aria-hidden="true">
			<span className="h-5 w-1/3 rounded-sm bg-muted" />
			<span className="h-3 w-3/4 rounded-sm bg-muted" />
			<span className="h-3 w-2/3 rounded-sm bg-muted" />
		</div>
	);
}

/**
 * The document's rail (wireframe 04): what links to it (documents, then issues: SHIP-330.1), the table of contents,
 * then its frontmatter and file as properties. Beside the text it holds them all; in a narrow area (SHIP-299.6) the
 * links and the table of contents sit above the text, the first few of each with a button for the rest, and the
 * properties below it, so the text itself stays in view.
 */
function Rail({
	shown,
	projectRef: ref,
	projectUid,
	listed,
	editable,
	part,
	contents,
}: {
	shown: DocShow;
	projectRef: string;
	projectUid: string;
	/** The project's documents, for the lifecycle's choices (ADR 0027). */
	listed: DocList["documents"] | undefined;
	/** Whether its lifecycle can be changed here: a writable mount of a writable project. */
	editable: boolean;
	part: "beside" | "links" | "properties";
	/** The table of contents, after what links here, beside the text and above it (SHIP-305.2). */
	contents?: ReactNode;
}): ReactElement {
	const { document } = shown;
	const wide = part === "beside";
	// The lifecycle's keys show in their own group above the rest of the frontmatter, not twice.
	const entries = frontmatterEntries(document.frontmatter).filter(
		(entry) => !LIFECYCLE_KEYS.has(entry.key),
	);
	const [allLinks, setAllLinks] = useState(false);
	const total = shown.linked_documents.length + shown.linked_issues.length;
	// Stacked, the first few links in their order (documents first), with a button for the rest.
	const room = wide || allLinks ? total : STACKED_LINKS;
	const documents = shown.linked_documents.slice(0, room);
	const issues = shown.linked_issues.slice(0, Math.max(0, room - documents.length));
	const more = total - documents.length - issues.length;
	return (
		<aside
			aria-label={part === "properties" ? "Document properties" : "Document details"}
			className={cn(
				"flex flex-col gap-6",
				wide && "min-h-0 overflow-y-auto border-l px-4 py-5",
				part === "links" && "border-b px-8 py-4",
				part === "properties" && "border-t px-8 py-4",
			)}
		>
			{part === "properties" ? null : (
				<section aria-label="Linked from" data-linked-from="">
					<h2 className="pb-2 font-semibold text-sm">Linked from</h2>
					{total === 0 ? (
						<p className="text-muted-foreground text-sm">No document or issue links here.</p>
					) : null}
					{documents.length === 0 ? null : (
						<section aria-label="Linked documents" className="pb-2">
							<h3 className="pb-1 text-muted-foreground text-xs">Documents</h3>
							<ul className="flex flex-col">
								{documents.map((linking) => (
									<LinkingDocumentRow key={linking.path} linking={linking} projectRef={ref} />
								))}
							</ul>
						</section>
					)}
					{issues.length === 0 ? null : (
						<section aria-label="Linked issues">
							<h3 className="pb-1 text-muted-foreground text-xs">Issues</h3>
							<ul className="flex flex-col">
								{issues.map((issue) => (
									<LinkedIssueRow key={issue.file} issue={issue} projectRef={ref} />
								))}
							</ul>
						</section>
					)}
					{more === 0 ? null : (
						<button
							type="button"
							data-more-links=""
							onClick={() => setAllLinks(true)}
							className="mt-1 rounded-sm text-muted-foreground text-sm underline underline-offset-4 outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
						>
							Show all {total} links
						</button>
					)}
				</section>
			)}
			{contents}
			{part === "links" ? null : (
				<section aria-label="Properties">
					<h2 className="pb-1 font-semibold text-sm">Properties</h2>
					<dl className={wide ? "flex flex-col" : "grid grid-cols-2 gap-x-6"}>
						<DocLifecycle
							shown={shown}
							projectUid={projectUid}
							projectRef={ref}
							listed={listed ?? []}
							editable={editable}
						/>
						{entries.map(({ key, value }) => (
							<Property key={`fm:${key}`} label={key} data={`fm:${key}`}>
								{value.kind === "empty" ? (
									<span className="text-muted-foreground">None</span>
								) : value.kind === "list" ? (
									<span className="flex flex-wrap gap-1">
										{value.items.map((item, i) => (
											<span
												// biome-ignore lint/suspicious/noArrayIndexKey: a list may repeat a value.
												key={i}
												className="rounded-sm border px-1.5 text-muted-foreground text-xs leading-5"
											>
												{item}
											</span>
										))}
									</span>
								) : (
									<span className="break-words">{value.text}</span>
								)}
							</Property>
						))}
						<Property label="Mount">
							<span className="font-mono text-[13px]">{document.mount}</span>
						</Property>
						<Property label="Modified">
							<time dateTime={document.modified_at} title="When the file last changed">
								{fullTime(document.modified_at)}
							</time>
						</Property>
						<Property label="Size">{sizeText(document.size)}</Property>
					</dl>
				</section>
			)}
		</aside>
	);
}

/** A document whose body links here: its title, and its path beneath, opening it (SHIP-330.1). */
function LinkingDocumentRow({
	linking,
	projectRef: ref,
}: {
	linking: DocumentBacklink;
	projectRef: string;
}): ReactElement {
	return (
		<li className="border-t first:border-t-0">
			<Link
				to="/projects/$ref/docs/$"
				params={{ ref, _splat: linking.path }}
				data-linked-from-doc={linking.path}
				className="-mx-2 flex flex-col gap-0.5 rounded-sm px-2 py-2 transition-colors duration-100 ease-out hover:bg-muted/70"
			>
				<span className="flex items-center gap-1.5 font-medium text-sm">
					<FileText
						className="size-3.5 shrink-0 text-muted-foreground"
						strokeWidth={1.5}
						aria-hidden="true"
					/>
					<span className="min-w-0 break-words">{linking.title}</span>
				</span>
				<span className="break-all font-mono text-muted-foreground text-xs">{linking.path}</span>
			</Link>
		</li>
	);
}

function LinkedIssueRow({
	issue,
	projectRef: ref,
}: {
	issue: LinkedIssue;
	projectRef: string;
}): ReactElement {
	const target = issue.id ?? issue.uid;
	const content = (
		<>
			<span className="flex items-center gap-1.5">
				<StatusIcon status={issue.status} />
				<span className="font-mono text-muted-foreground text-xs">{issue.id ?? issue.file}</span>
			</span>
			<span className="font-medium text-sm">{issue.title ?? "Untitled"}</span>
		</>
	);
	return (
		<li className="border-t first:border-t-0">
			{target === null ? (
				<span className="flex flex-col gap-0.5 py-2">{content}</span>
			) : (
				<Link
					to="/projects/$ref/issues/$issue"
					params={{ ref, issue: target }}
					data-linked-issue={target}
					className="-mx-2 flex flex-col gap-0.5 rounded-sm px-2 py-2 transition-colors duration-100 ease-out hover:bg-muted/70"
				>
					{content}
				</Link>
			)}
		</li>
	);
}

function sizeText(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
