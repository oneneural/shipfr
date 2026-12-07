import { Dialog } from "@base-ui/react/dialog";
import type {
	IssueSummary,
	Outcome,
	ProjectSummary,
	ReleaseDetail,
	ReleaseEdit,
	ReleaseShip,
	ReleaseStatus,
	ReleaseSummary,
	ShipfrError,
	ShippedIssue,
	WorkflowState,
} from "@shipfr/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { AlertTriangle, Pencil, Plus, Rocket, Undo2, X } from "lucide-react";
import {
	type FormEvent,
	type ReactElement,
	type ReactNode,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { releaseQuery, releasesQuery } from "../api.ts";
import { CopyCommand } from "../components/copy-command.tsx";
import { EditableTitle } from "../components/edit-fields.tsx";
import { type IssueRefs, Markdown } from "../components/markdown.tsx";
import { MilestoneProgressBar } from "../components/milestone-progress.tsx";
import { PriorityIcon } from "../components/priority-icon.tsx";
import { Problems } from "../components/problems.tsx";
import { StatusIcon } from "../components/status-icon.tsx";
import { Button } from "../components/ui/button.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import { useIssueRefs } from "../issue-refs.ts";
import { fileName, fullTime, groupIssues } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useDelayed } from "../lib/hooks.ts";
import { milestonePercent, milestoneProgressText } from "../milestones.ts";
import {
	categoryOf,
	createRelease,
	editRelease,
	RELEASE_STATUS_LABEL,
	type ReleaseChange,
	releaseChoices,
	releaseName,
	releaseRef,
	releaseSections,
	type ShipRefusalLine,
	shipPreview,
	shipRefusalLines,
} from "../releases.ts";
import { newRelease } from "../shortcuts.ts";
import { ApiError, isArchived, projectName, projectRef } from "../state.ts";
import { StatesContext, viewStates } from "../statuses.ts";

/** The page's title in the browser while a release is open, and once it closes. */
const APP_TITLE = "ShipFR";

/**
 * A project's releases (ADR 0031): planned ones with their issues' progress, then released and rolled-back ones with
 * what they shipped; or, with `release`, that one: its notes, its planned issues by state and its frozen shipped list.
 * New release creates one, Ship freezes what shipped (asking first, and naming the open issues it would refuse or
 * leave out), and Roll back records a reason, each as the local user. Live: an issue change moves the progress, and a
 * release file changed by ShipFR or outside it (`project.edited` with `fields: ["releases"]`) reads them again.
 */
export function ProjectReleases({
	project,
	release,
}: {
	project: ProjectSummary;
	/** The release the URL names; null on `/projects/$ref/releases`. */
	release: string | null;
}): ReactElement {
	return (
		<>
			{release === null ? (
				<ReleaseList project={project} />
			) : (
				<ReleasePage key={release} project={project} wanted={release} />
			)}
			<NewReleaseDialog project={project} />
		</>
	);
}

/** Whether ShipFR would write to the project from the browser: readable, and not archived. */
const writable = (project: ProjectSummary): boolean =>
	project.state === "ok" && !isArchived(project);

const GRID =
	"grid grid-cols-[16px_96px_minmax(0,1fr)_168px_88px_96px] items-center gap-x-3 px-6 max-lg:grid-cols-[16px_96px_minmax(0,1fr)_120px_88px]";

function ReleaseList({ project }: { project: ProjectSummary }): ReactElement {
	const ref = projectRef(project);
	const name = projectName(project);
	const list = useQuery(releasesQuery(project.uid));
	const slow = useDelayed(list.isPending, 150);
	const releases = list.data?.releases;
	const sections = useMemo(() => releaseSections(releases ?? []), [releases]);
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<ViewHeader trail={[name, "Releases"]} title="Releases">
				{releases === undefined ? null : (
					<span className="text-muted-foreground text-sm tabular-nums">{releases.length}</span>
				)}
				{writable(project) ? (
					<Button
						variant="outline"
						size="sm"
						className="ml-auto"
						data-new-release=""
						onClick={() => newRelease.set(project.uid)}
					>
						<Plus strokeWidth={1.5} aria-hidden="true" />
						New release
					</Button>
				) : null}
			</ViewHeader>
			{list.isError ? (
				<div role="alert" className="px-6 py-6">
					<p className="font-medium">ShipFR couldn't list the releases of {name}.</p>
					<p className="text-muted-foreground">{list.error.message}</p>
				</div>
			) : releases === undefined ? (
				slow ? (
					<RowsSkeleton />
				) : null
			) : releases.length === 0 ? (
				<div data-no-releases="" className="flex max-w-xl flex-col gap-3 px-6 py-6">
					<p>
						{name} has no releases yet. A release gathers the issues planned for a version, and once
						shipped it keeps the list of what went out.
					</p>
					<CopyCommand command="shipfr release create 0.1.0" />
				</div>
			) : (
				<div data-release-list="" className="min-h-0 flex-1 overflow-y-auto pb-4">
					<div
						className={cn(
							GRID,
							"sticky top-0 z-10 h-8 border-b bg-background text-muted-foreground text-xs",
						)}
						aria-hidden="true"
					>
						<span />
						<span>Version</span>
						<span>Title</span>
						<span>Issues</span>
						<span>Status</span>
						<span className="text-right max-lg:hidden">Date</span>
					</div>
					{sections.map((section) => {
						const id = `release-section-${section.key}`;
						return (
							<section key={section.key} aria-labelledby={id} data-release-section={section.key}>
								<h2
									id={id}
									className="flex h-9 items-center gap-2 border-b bg-muted/40 px-6 font-medium text-sm"
								>
									{section.label}
									<span className="font-normal text-muted-foreground tabular-nums">
										{section.releases.length}
									</span>
								</h2>
								<ul>
									{section.releases.map((release) => (
										<li key={release.file}>
											<ReleaseRow release={release} project={ref} />
										</li>
									))}
								</ul>
							</section>
						);
					})}
				</div>
			)}
		</div>
	);
}

/** A row's date: the due date of a planned release, the day a shipped one went out. */
function rowDate(release: ReleaseSummary): string {
	if (release.status === "planned" || release.status === null) return release.due ?? "";
	return release.released_at?.slice(0, 10) ?? "";
}

function ReleaseRow({
	release,
	project,
}: {
	release: ReleaseSummary;
	project: string;
}): ReactElement {
	const target = releaseRef(release);
	const troubled = release.diagnostics.some((d) => d.severity !== "note");
	const planned = release.status === "planned" || release.status === null;
	const cells = (
		<>
			<ReleaseIcon status={release.status} />
			<span className="truncate font-mono text-[13px]">{release.version ?? release.id ?? "-"}</span>
			<span className="flex min-w-0 items-center gap-2">
				<span className={cn("truncate", release.title === null && "text-muted-foreground")}>
					{release.title ?? (release.version === null ? fileName(release.file) : "")}
				</span>
				{troubled ? (
					<span
						className="flex shrink-0 items-center text-status-progress"
						title={release.diagnostics.map((d) => d.message).join("\n")}
					>
						<AlertTriangle className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
						<span className="sr-only">Has problems</span>
					</span>
				) : null}
			</span>
			{planned ? (
				<MilestoneProgressBar progress={release.progress} />
			) : (
				<span data-shipped-count={release.shipped_count} className="text-muted-foreground text-xs">
					{release.shipped_count} shipped
				</span>
			)}
			<StatusText status={release.status} />
			<span className="text-right font-mono text-muted-foreground text-xs tabular-nums max-lg:hidden">
				{rowDate(release)}
			</span>
		</>
	);
	const row =
		"h-10 border-b border-border/60 text-sm transition-colors duration-100 ease-out animate-in fade-in [animation-duration:150ms]";
	if (target === null) {
		return <div className={cn(GRID, row)}>{cells}</div>;
	}
	return (
		<Link
			to="/projects/$ref/releases/$release"
			params={{ ref: project, release: target }}
			data-release-row={release.id ?? target}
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

/** A rocket: in the done colour once released, the warning colour once rolled back. */
function ReleaseIcon({ status }: { status: ReleaseStatus | null }): ReactElement {
	return (
		<Rocket
			className={cn(
				"size-4",
				status === "released"
					? "text-status-done"
					: status === "rolled_back"
						? "text-status-progress"
						: "text-muted-foreground",
			)}
			strokeWidth={1.5}
			aria-hidden="true"
		/>
	);
}

function StatusText({ status }: { status: ReleaseStatus | null }): ReactElement {
	return (
		<span
			data-release-status={status ?? ""}
			className={cn(
				"text-xs",
				status === "released"
					? "text-status-done"
					: status === "rolled_back"
						? "text-status-progress"
						: "text-muted-foreground",
			)}
		>
			{status === null ? "No status" : RELEASE_STATUS_LABEL[status]}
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
 * One release: its version, title, status and dates, where it was cut from, its notes as Markdown, then its planned
 * issues by state (while planned) or the issues it shipped (once shipped). Ship and Roll back are its two moves. One
 * that is gone says so.
 */
function ReleasePage({
	project,
	wanted,
}: {
	project: ProjectSummary;
	wanted: string;
}): ReactElement {
	const ref = projectRef(project);
	const name = projectName(project);
	const query = useQuery(releaseQuery(project.uid, wanted));
	const slow = useDelayed(query.isPending, 150);
	const gone =
		query.isError &&
		query.error instanceof ApiError &&
		query.error.error.code.startsWith("not_found");
	const shown = query.isError ? undefined : query.data;
	const release = shown?.release;
	const heading = release === undefined ? wanted : releaseName(release);

	useEffect(() => {
		document.title = `${heading} · ${APP_TITLE}`;
		return () => {
			document.title = APP_TITLE;
		};
	}, [heading]);

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex h-12 shrink-0 items-center border-b px-6">
				<nav aria-label="Breadcrumb" className="min-w-0">
					<ol className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-sm">
						<li>{name}</li>
						<li className="flex items-center gap-1.5">
							<span aria-hidden="true">/</span>
							<Link
								to="/projects/$ref/releases"
								params={{ ref }}
								className="rounded-sm transition-colors duration-100 ease-out hover:text-foreground"
							>
								Releases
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
						{wanted} is no longer a release of {name}: it was deleted, or its ID changed.
					</p>
				) : query.isError ? (
					<div role="alert" className="px-8 py-6">
						<p className="font-medium">ShipFR couldn't read {wanted}.</p>
						<p className="text-muted-foreground">{query.error.message}</p>
					</div>
				) : shown === undefined || release === undefined ? (
					slow ? (
						<RowsSkeleton />
					) : null
				) : (
					<StatesContext.Provider value={viewStates(shown.states)}>
						<ReleaseContent
							release={release}
							issues={shown.issues}
							shipped={shown.shipped}
							states={shown.states}
							project={project}
						/>
					</StatesContext.Provider>
				)}
			</div>
		</div>
	);
}

function ReleaseContent({
	release,
	issues,
	shipped,
	states,
	project,
}: {
	release: ReleaseDetail;
	issues: readonly IssueSummary[];
	shipped: readonly ShippedIssue[];
	states: readonly WorkflowState[];
	project: ProjectSummary;
}): ReactElement {
	const ref = projectRef(project);
	const groups = useMemo(() => groupIssues(issues, viewStates(states)), [issues, states]);
	const issueRefs = useIssueRefs(release.body ?? "", project.uid);
	const edit = useReleaseEdit(release, project);
	const [dialog, setDialog] = useState<"ship" | "rollback" | null>(null);
	/** What the ship from this page did, to show under the header until the page closes. */
	const [shipResult, setShipResult] = useState<ReleaseShip | null>(null);
	const planned = release.status === "planned";
	const heading = useRef<HTMLHeadingElement>(null);
	/** After a ship or a roll back its button is gone: focus goes to the heading, not the page's body. */
	const [refocus, setRefocus] = useState(false);
	useEffect(() => {
		if (!refocus) return;
		setRefocus(false);
		heading.current?.focus();
	}, [refocus]);
	return (
		<article
			data-release-page={release.id ?? release.uid ?? release.file}
			className="mx-auto flex max-w-[960px] flex-col gap-5 px-8 pt-6 pb-12 animate-in fade-in [animation-duration:150ms]"
		>
			<header className="flex flex-col gap-3 border-b pb-5">
				<div className="flex items-center gap-3">
					<span className="flex flex-1 items-center gap-2 font-mono text-muted-foreground text-xs">
						<ReleaseIcon status={release.status} />
						{release.id ?? fileName(release.file)}
					</span>
					{edit.editable && planned ? (
						<Button size="sm" data-ship-release="" onClick={() => setDialog("ship")}>
							<Rocket strokeWidth={1.5} aria-hidden="true" />
							Ship…
						</Button>
					) : null}
					{edit.editable && release.status === "released" ? (
						<Button
							variant="outline"
							size="sm"
							data-rollback-release=""
							onClick={() => setDialog("rollback")}
						>
							<Undo2 strokeWidth={1.5} aria-hidden="true" />
							Roll back…
						</Button>
					) : null}
				</div>
				<h1
					ref={heading}
					tabIndex={-1}
					data-release-heading=""
					className={cn(
						"font-semibold text-xl leading-7 outline-none",
						release.version === null && "text-muted-foreground",
					)}
				>
					{releaseName(release)}
				</h1>
				{edit.editable && release.title !== null ? (
					<EditableTitle
						as="p"
						value={release.title}
						onSave={(title, seen) => {
							if (seen !== release.title) edit.refuse(CHANGED);
							else void edit.save({ title });
						}}
						className="text-base text-muted-foreground"
					/>
				) : edit.editable ? (
					<AddTitle release={release} edit={edit} />
				) : release.title === null ? null : (
					<p className="text-base text-muted-foreground">{release.title}</p>
				)}
				<dl className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
					<Fact label="Status">
						<StatusText status={release.status} />
					</Fact>
					{release.due === null && !(edit.editable && planned) ? null : (
						<Fact label="Due">
							<ReleaseDue release={release} edit={edit} />
						</Fact>
					)}
					{release.released_at === null ? null : (
						<Fact label="Released">
							<time dateTime={release.released_at} data-released-at="">
								{fullTime(release.released_at)}
							</time>
						</Fact>
					)}
					{planned ? null : (
						<Fact label="Source">
							{release.source === null ? (
								<span data-release-source="" className="text-muted-foreground">
									None recorded
								</span>
							) : (
								<span
									data-release-source={release.source.commit}
									title={`${release.source.repository} ${release.source.commit}`}
									className="font-mono text-[13px]"
								>
									{release.source.repository}{" "}
									<span className="text-muted-foreground">
										{release.source.commit.slice(0, 12)}
									</span>
								</span>
							)}
						</Fact>
					)}
					{release.tag === null ? null : (
						<Fact label="Tag">
							<span className="font-mono text-[13px]">{release.tag}</span>
						</Fact>
					)}
					{release.url === null ? null : (
						<Fact label="Link">
							<a
								href={release.url}
								target="_blank"
								rel="noreferrer"
								className="underline underline-offset-4 hover:text-foreground"
							>
								{release.url}
							</a>
						</Fact>
					)}
					{planned ? (
						<div className="flex min-w-64 flex-1 items-center gap-2">
							<dt className="text-muted-foreground">Progress</dt>
							<dd className="flex min-w-0 flex-1 items-center gap-3">
								<MilestoneProgressBar progress={release.progress} className="max-w-56 flex-1" />
								<span data-release-progress-text="" className="text-muted-foreground text-xs">
									{milestonePercent(release.progress)}% · {milestoneProgressText(release.progress)}
								</span>
							</dd>
						</div>
					) : null}
				</dl>
				{release.status === "rolled_back" ? (
					<p data-rolled-back="" className="flex items-start gap-1.5 text-sm text-status-progress">
						<Undo2 className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
						<span>
							Rolled back
							{release.rolled_back_at === null ? null : (
								<>
									{" "}
									<time dateTime={release.rolled_back_at}>{fullTime(release.rolled_back_at)}</time>
								</>
							)}
							{release.rollback_reason === null ? null : (
								<>
									: <span data-rollback-reason="">{release.rollback_reason}</span>
								</>
							)}
						</span>
					</p>
				) : null}
				{edit.refusal === null ? null : (
					<p role="alert" data-release-refusal="" className="text-destructive text-sm">
						{edit.refusal}
					</p>
				)}
				{shipResult === null ? null : <ShipResult ship={shipResult} />}
			</header>
			<Problems diagnostics={release.diagnostics} />
			<ReleaseBody release={release} edit={edit} issueRefs={issueRefs} />
			{planned ? (
				<section aria-label="Issues" className="flex flex-col">
					{groups.length === 0 ? (
						<p className="text-muted-foreground">
							No issues are planned for this release yet. Set an issue's Release, or{" "}
							<span className="font-mono text-xs">
								shipfr issue edit &lt;ID&gt; --release {release.version ?? release.id}
							</span>
						</p>
					) : (
						groups.map((group) => {
							const id = `release-group-${group.status ?? "none"}`;
							return (
								<section key={id} aria-labelledby={id} data-release-group={group.status ?? ""}>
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
												<IssueLine issue={issue} project={ref} />
											</li>
										))}
									</ul>
								</section>
							);
						})
					)}
				</section>
			) : (
				<ShippedList shipped={shipped} states={states} project={ref} />
			)}
			{release.updated_at === null ? null : (
				<p className="text-muted-foreground text-xs">
					<span className="font-mono">{release.file}</span> · changed{" "}
					<time dateTime={release.updated_at}>{fullTime(release.updated_at)}</time>
				</p>
			)}
			{edit.editable && planned ? (
				<ShipDialog
					open={dialog === "ship"}
					onOpenChange={(open) => setDialog(open ? "ship" : null)}
					release={release}
					issues={issues}
					states={states}
					project={project}
					edit={edit}
					onShipped={(ship) => {
						setShipResult(ship);
						setRefocus(true);
					}}
				/>
			) : null}
			{edit.editable && release.status === "released" ? (
				<RollbackDialog
					open={dialog === "rollback"}
					onOpenChange={(open) => setDialog(open ? "rollback" : null)}
					release={release}
					edit={edit}
					onDone={() => setRefocus(true)}
				/>
			) : null}
		</article>
	);
}

function Fact({ label, children }: { label: string; children: ReactNode }): ReactElement {
	return (
		<div className="flex items-center gap-2">
			<dt className="text-muted-foreground">{label}</dt>
			<dd>{children}</dd>
		</div>
	);
}

/** What the ship just did with the open and canceled issues, and where its source came from. */
function ShipResult({ ship }: { ship: ReleaseShip }): ReactElement {
	const lines: { key: string; text: string; failed: boolean }[] = [
		...ship.open.map((each) => ({
			key: `open-${each.uid}`,
			text:
				each.result === "failed"
					? `${each.id ?? each.uid} was not changed: ${each.error?.message ?? "refused"}`
					: each.moved_to === null
						? `${each.id ?? each.uid} was left out of the release`
						: `${each.id ?? each.uid} moved to ${each.moved_to}`,
			failed: each.result === "failed",
		})),
		...ship.canceled.map((each) => ({
			key: `canceled-${each.uid}`,
			text: `${each.id ?? each.uid} is canceled, so it was left out`,
			failed: false,
		})),
	];
	const source =
		ship.source_from === "checkout"
			? "Source read from the bound checkout."
			: ship.source_from === "given"
				? "Source from the commit given."
				: "No source recorded: the project has no bound repository.";
	return (
		<div
			role="status"
			data-ship-result=""
			className="flex flex-col gap-1 rounded-md border bg-muted/40 px-3 py-2 text-sm"
		>
			<p className="font-medium">
				Shipped {ship.shipped.length} {ship.shipped.length === 1 ? "issue" : "issues"}. {source}
			</p>
			{lines.length === 0 ? null : (
				<ul className="flex flex-col gap-0.5 text-muted-foreground">
					{lines.map((line) => (
						<li key={line.key} className={cn(line.failed && "text-destructive")}>
							{line.text}
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

/**
 * The frozen `shipped` list (ADR 0031): each issue as it is now, marked when it was reopened since, or that its UID
 * names no issue of the project any more.
 */
function ShippedList({
	shipped,
	states,
	project,
}: {
	shipped: readonly ShippedIssue[];
	states: readonly WorkflowState[];
	project: string;
}): ReactElement {
	return (
		<section aria-labelledby="release-shipped" data-shipped-list="" className="flex flex-col">
			<h2 id="release-shipped" className="flex h-9 items-center gap-2 pt-2 font-medium text-sm">
				Shipped
				<span className="font-normal text-muted-foreground tabular-nums">{shipped.length}</span>
			</h2>
			{shipped.length === 0 ? (
				<p className="text-muted-foreground">This release shipped no issues.</p>
			) : (
				<ul>
					{shipped.map((entry) => {
						if (entry.issue === null) {
							return (
								<li
									key={entry.uid}
									data-shipped-gone={entry.uid}
									className="flex h-9 items-center gap-2 border-b border-border/60 px-2 text-muted-foreground text-sm"
								>
									<AlertTriangle
										className="size-3.5 shrink-0 text-status-progress"
										strokeWidth={1.5}
										aria-hidden="true"
									/>
									<span className="truncate">
										<span className="font-mono text-xs">{entry.uid}</span> is no longer an issue of
										this project
									</span>
								</li>
							);
						}
						const category = categoryOf(entry.issue.status, states);
						const reopened = category !== "done" && category !== "canceled";
						return (
							<li key={entry.uid}>
								<IssueLine
									issue={entry.issue}
									project={project}
									data="shipped"
									note={reopened ? "Reopened" : null}
								/>
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}

/** A save refused before it was sent: the field changed on disk while the person edited it. */
const CHANGED =
	"The release changed while you edited it: it now shows the new version, so edit again.";

/** A release with no title: Add title opens a field (Enter or leaving it saves, Esc closes it). */
function AddTitle({
	release,
	edit,
}: {
	release: ReleaseDetail;
	edit: ReleaseEditing;
}): ReactElement {
	const [draft, setDraft] = useState<string | null>(null);
	const revision = useFormRevision(release.revision);
	/** Whether a save is on its way: Enter then leaving the field saves once. */
	const saving = useRef(false);
	if (draft === null) {
		return (
			<Button
				variant="ghost"
				size="sm"
				data-release-add-title=""
				className="self-start text-muted-foreground"
				onClick={() => {
					revision.open();
					setDraft("");
				}}
			>
				<Plus strokeWidth={1.5} aria-hidden="true" />
				Add title
			</Button>
		);
	}
	const save = async (): Promise<void> => {
		const title = draft.replace(/\s+/g, " ").trim();
		if (title === "") {
			setDraft(null);
			return;
		}
		if (saving.current) return;
		saving.current = true;
		const outcome = await edit.save({ title }, revision.current);
		saving.current = false;
		if (outcome?.ok === true) setDraft(null);
		else if (outcome !== null) revision.refused(outcome.error);
	};
	return (
		<input
			aria-label="Title"
			data-edit-title=""
			value={draft}
			// biome-ignore lint/a11y/noAutofocus: opened by a person to type the title
			autoFocus
			placeholder="What this release is"
			onChange={(event) => setDraft(event.target.value)}
			onBlur={() => void save()}
			onKeyDown={(event) => {
				if (event.key === "Enter") {
					event.preventDefault();
					void save();
				} else if (event.key === "Escape") {
					event.preventDefault();
					event.stopPropagation();
					setDraft(null);
				}
			}}
			className={cn(INPUT, "max-w-md text-base")}
		/>
	);
}

/** The release page's writes, each as the local user under a revision the page read; a refusal says why. */
interface ReleaseEditing {
	/** Whether ShipFR would write the file: a valid release of a writable project, with a revision and a ref. */
	readonly editable: boolean;
	readonly sending: boolean;
	readonly refusal: string | null;
	/** Saves a value under `revision` (by default the one shown); its outcome, a refusal also shown on the page. */
	readonly save: (
		change: ReleaseChange,
		revision?: string | null,
	) => Promise<Outcome<ReleaseEdit> | null>;
	/** Sends a change and answers its outcome, for a dialog to show (a ship's or a roll back's). */
	readonly send: (change: ReleaseChange, revision: string) => Promise<Outcome<ReleaseEdit> | null>;
	readonly refuse: (text: string) => void;
}

function useReleaseEdit(release: ReleaseDetail, project: ProjectSummary): ReleaseEditing {
	const queryClient = useQueryClient();
	const [sending, setSending] = useState(false);
	const [refusal, setRefusal] = useState<string | null>(null);
	const target = releaseRef(release);
	const editable =
		writable(project) && release.valid && release.revision !== null && target !== null;
	const send = async (
		change: ReleaseChange,
		revision: string,
	): Promise<Outcome<ReleaseEdit> | null> => {
		if (!editable || target === null || sending) return null;
		setSending(true);
		const outcome = await editRelease(project.uid, target, change, revision);
		await queryClient.invalidateQueries({ queryKey: ["project", project.uid] });
		setSending(false);
		return outcome;
	};
	const save = async (
		change: ReleaseChange,
		revision?: string | null,
	): Promise<Outcome<ReleaseEdit> | null> => {
		const at = revision ?? release.revision;
		if (at === null) return null;
		setRefusal(null);
		const outcome = await send(change, at);
		if (outcome !== null && !outcome.ok) setRefusal(refusalText(outcome.error));
		return outcome;
	};
	return { editable, sending, refusal, save, send, refuse: setRefusal };
}

/** The revision a form writes under, and how it moves on. */
interface FormRevision {
	/** The revision the person saw: the one shown when the form opened, or the newer one shown after a refusal. */
	readonly current: string | null;
	/** Takes the revision shown now, as the form opens. */
	readonly open: () => void;
	/** After a write the service refused: a stale revision lets the form take the next one the page shows. */
	readonly refused: (error: ShipfrError) => void;
}

/**
 * The revision a form sends (ADR 0020): the one read when it opened, so a change on disk since is refused, never
 * written unseen. Once refused as stale, the page reads the release again and shows the change, and the form takes
 * that revision, keeping what was typed, so the next try can land rather than being refused again and again.
 */
function useFormRevision(shown: string | null): FormRevision {
	const [current, setCurrent] = useState(shown);
	/** The revision a stale refusal named, until the page shows a newer one. */
	const [stale, setStale] = useState<string | null>(null);
	if (stale !== null && shown !== null && shown !== stale) {
		setCurrent(shown);
		setStale(null);
	}
	return {
		current,
		open: () => {
			setCurrent(shown);
			setStale(null);
		},
		refused: (error) => {
			if (error.code === "conflict.stale_revision" && current !== null) {
				if (shown !== null && shown !== current) setCurrent(shown);
				else setStale(current);
			}
		},
	};
}

/**
 * The release's due date: the date, opening a date field to change it (Save, or Enter) or clear it, under the
 * revision read when it opened; Esc closes it. Plain text when ShipFR wouldn't write the file.
 */
function ReleaseDue({
	release,
	edit,
}: {
	release: ReleaseDetail;
	edit: ReleaseEditing;
}): ReactElement {
	const [draft, setDraft] = useState<string | null>(null);
	const revision = useFormRevision(release.revision);
	const id = useId();
	if (!edit.editable) {
		return <span className="font-mono text-[13px]">{release.due ?? "None"}</span>;
	}
	if (draft === null) {
		return (
			<button
				type="button"
				data-edit="release-due"
				aria-label={`Due date: ${release.due ?? "No due date"}`}
				onClick={() => {
					revision.open();
					setDraft(release.due ?? "");
				}}
				className={cn(
					"inline-flex h-7 items-center rounded-sm px-1.5 font-mono text-[13px] outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
					release.due === null && "font-sans text-muted-foreground",
				)}
			>
				{release.due ?? "No due date"}
			</button>
		);
	}
	const save = async (due: string | null): Promise<void> => {
		const outcome = await edit.save({ due }, revision.current);
		if (outcome?.ok === true) setDraft(null);
		else if (outcome !== null) revision.refused(outcome.error);
	};
	return (
		<form
			noValidate
			data-release-due-form=""
			onSubmit={(event) => {
				event.preventDefault();
				if (draft === (release.due ?? "")) setDraft(null);
				else void save(draft === "" ? null : draft);
			}}
			className="flex items-center gap-1.5"
		>
			<label htmlFor={`${id}-due`} className="sr-only">
				Due date
			</label>
			<input
				id={`${id}-due`}
				type="date"
				data-release-due-input=""
				value={draft}
				// biome-ignore lint/a11y/noAutofocus: opened by a person to type the date
				autoFocus
				onChange={(event) => setDraft(event.target.value)}
				onKeyDown={(event) => {
					if (event.key !== "Escape") return;
					event.preventDefault();
					event.stopPropagation();
					setDraft(null);
				}}
				className={cn(INPUT, "h-7 w-40 font-mono")}
			/>
			<Button type="submit" size="sm" disabled={edit.sending} data-release-due-save="">
				Save
			</Button>
			{release.due === null ? null : (
				<Button
					variant="ghost"
					size="sm"
					disabled={edit.sending}
					data-release-due-clear=""
					onClick={() => void save(null)}
				>
					Clear
				</Button>
			)}
		</form>
	);
}

/** The body's blank lines after the frontmatter, kept as they are when the body is saved. */
const leadOf = (body: string): string => /^\n*/.exec(body)?.[0] ?? "";

/**
 * The release's notes (its body) as Markdown, with Edit notes opening the source in a field, saved (Save, or
 * Mod+Enter) under the revision read when it opened, so a change on disk since is refused and the text stays. Esc or
 * Cancel closes it.
 */
function ReleaseBody({
	release,
	edit,
	issueRefs,
}: {
	release: ReleaseDetail;
	edit: ReleaseEditing;
	issueRefs: IssueRefs;
}): ReactElement | null {
	const [draft, setDraft] = useState<string | null>(null);
	const revision = useFormRevision(release.revision);
	const body = release.body ?? "";
	const lead = leadOf(body);
	if (draft !== null) {
		const save = async (): Promise<void> => {
			const text = draft.trim() === "" ? "" : `${lead === "" ? "\n" : lead}${draft.trimEnd()}\n`;
			if (text === body) {
				setDraft(null);
				return;
			}
			const outcome = await edit.save({ body: text }, revision.current);
			if (outcome?.ok === true) setDraft(null);
			else if (outcome !== null) revision.refused(outcome.error);
		};
		return (
			<div data-release-body-editor="" className="flex flex-col gap-2">
				<textarea
					aria-label="Notes"
					data-edit="release-body"
					value={draft}
					// biome-ignore lint/a11y/noAutofocus: opened by a person to write in it
					autoFocus
					rows={12}
					onChange={(event) => setDraft(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
							event.preventDefault();
							void save();
						} else if (event.key === "Escape") {
							event.preventDefault();
							event.stopPropagation();
							setDraft(null);
						}
					}}
					className="min-h-40 w-full resize-y rounded-sm border border-input bg-background p-2.5 font-mono text-[13px] leading-5 outline-none focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring/40"
				/>
				<div className="flex items-center justify-end gap-2">
					<Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
						Cancel
					</Button>
					<Button
						size="sm"
						disabled={edit.sending}
						data-release-body-save=""
						onClick={() => void save()}
					>
						{edit.sending ? "Saving…" : "Save"}
					</Button>
				</div>
			</div>
		);
	}
	const empty = body.trim() === "";
	return (
		<div data-release-notes="" className="flex flex-col gap-2">
			{empty ? null : <Markdown text={body} issueRefs={issueRefs} />}
			{edit.editable && release.body !== null ? (
				<Button
					variant="ghost"
					size="sm"
					className="self-start text-muted-foreground"
					data-release-edit-body=""
					onClick={() => {
						revision.open();
						setDraft(body.slice(lead.length));
					}}
				>
					<Pencil strokeWidth={1.5} aria-hidden="true" />
					{empty ? "Add notes" : "Edit notes"}
				</Button>
			) : null}
		</div>
	);
}

/** A refused write in one sentence, for the person: a stale revision says to look again. */
function refusalText(error: ShipfrError): string {
	if (error.code === "conflict.stale_revision") {
		return "The release changed since you opened this: the page now shows the change, so check it and try again.";
	}
	return error.message;
}

/** An issue of the release: status, ID, title, priority and assignee (or a note), opening the issue's page. */
function IssueLine({
	issue,
	project,
	data = "release",
	note = null,
}: {
	issue: IssueSummary;
	project: string;
	/** Which list it is in: its planned issues or its shipped ones. */
	data?: "release" | "shipped";
	/** A word in place of the assignee, such as Reopened. */
	note?: string | null;
}): ReactElement {
	const content = (
		<>
			<StatusIcon status={issue.status} blocked={issue.blocked} />
			<span className="truncate font-mono text-muted-foreground text-xs">{issue.id ?? "-"}</span>
			<span className={cn("truncate", issue.title === null && "text-muted-foreground")}>
				{issue.title ?? fileName(issue.file)}
			</span>
			<PriorityIcon priority={issue.priority} />
			{note === null ? (
				<span
					className={cn("truncate text-xs", issue.assignee === null && "text-muted-foreground")}
				>
					{issue.assignee ?? "Unassigned"}
				</span>
			) : (
				<span data-reopened="" className="truncate text-status-progress text-xs">
					{note}
				</span>
			)}
		</>
	);
	const grid =
		"grid h-9 grid-cols-[16px_88px_minmax(0,1fr)_16px_104px] items-center gap-x-3 rounded-sm border-b border-border/60 px-2 text-sm";
	const target = issue.id ?? issue.uid;
	const attribute =
		data === "shipped" ? { "data-shipped-issue": target } : { "data-release-issue": target };
	if (target === null) return <div className={grid}>{content}</div>;
	return (
		<Link
			to="/projects/$ref/issues/$issue"
			params={{ ref: project, issue: target }}
			{...attribute}
			className={cn(grid, "transition-colors duration-100 ease-out hover:bg-muted/60")}
		>
			{content}
		</Link>
	);
}

const INPUT =
	"h-8 w-full rounded-sm border border-input bg-background px-2.5 text-sm outline-none transition-colors duration-100 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring/40 aria-invalid:border-destructive";

/** The release page's dialogs and the new-release one: one look, titled, closed by Esc or its X. */
function ReleaseDialog({
	open,
	onOpenChange,
	title,
	data,
	busy = false,
	children,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	/** Its `data-*` name, for tests. */
	data: string;
	/** While its write is on its way: Esc and X don't close it, so its outcome shows. */
	busy?: boolean;
	children: ReactNode;
}): ReactElement {
	return (
		<Dialog.Root
			open={open}
			onOpenChange={(next) => {
				if (next || !busy) onOpenChange(next);
			}}
		>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-50 bg-black/20 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
				<Dialog.Popup
					{...{ [`data-${data}`]: "" }}
					className={cn(
						"fixed top-[14vh] left-1/2 z-50 flex max-h-[72vh] w-[32rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground text-sm shadow-popover outline-none",
						"transition-[opacity,scale] duration-150 ease-out-expo data-ending-style:duration-100 data-ending-style:ease-in",
						"data-ending-style:scale-[0.98] data-starting-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:opacity-0",
					)}
				>
					<div className="flex h-12 shrink-0 items-center gap-3 border-b px-5">
						<Dialog.Title className="flex-1 font-medium text-sm">{title}</Dialog.Title>
						<Dialog.Close
							aria-label="Close (Escape)"
							disabled={busy}
							className="flex size-7 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-50"
						>
							<X className="size-4" strokeWidth={1.5} aria-hidden="true" />
						</Dialog.Close>
					</div>
					<div className="min-h-0 overflow-y-auto px-5 py-4">{open ? children : null}</div>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

/** Issues named in a dialog: ID, title and status, in a short list. */
function IssueNames({
	issues,
	data,
}: {
	issues: readonly IssueSummary[];
	data: string;
}): ReactElement {
	return (
		<ul className="flex flex-col gap-0.5">
			{issues.map((issue) => (
				<li
					key={issue.uid ?? issue.file}
					{...{ [`data-${data}`]: issue.id ?? issue.uid ?? "" }}
					className="flex items-center gap-2"
				>
					<StatusIcon status={issue.status} blocked={issue.blocked} />
					<span className="font-mono text-muted-foreground text-xs">{issue.id ?? "-"}</span>
					<span className="truncate">{issue.title ?? fileName(issue.file)}</span>
				</li>
			))}
		</ul>
	);
}

/** The issues a refused ship named: why each stopped it, or what was already done to it before the refusal. */
function RefusalLines({ lines }: { lines: readonly ShipRefusalLine[] }): ReactElement {
	return (
		<ul data-ship-refusal-issues="" className="flex flex-col gap-0.5 text-sm">
			{lines.map((line) => (
				<li
					key={line.ref}
					data-ship-refusal-issue={line.ref}
					data-failed={line.failed || undefined}
					className="flex flex-col"
				>
					<span className="flex items-baseline gap-2">
						<span className="font-mono text-muted-foreground text-xs">{line.ref}</span>
						<span className="min-w-0 truncate">{line.title ?? ""}</span>
					</span>
					<span className={cn("pl-1", line.failed ? "text-destructive" : "text-muted-foreground")}>
						{line.text}
					</span>
				</li>
			))}
		</ul>
	);
}

/**
 * Ship (ADR 0031), asked first: what ships, the open issues that stop it with what to do with them (leave them out of
 * the release, or move them to another planned release), the canceled ones it leaves out, and an optional commit (left
 * blank, the bound checkout's HEAD is read). Sent under the revision the dialog opened with; a refusal shows here and
 * writes nothing.
 */
function ShipDialog({
	open,
	onOpenChange,
	release,
	issues,
	states,
	project,
	edit,
	onShipped,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	release: ReleaseDetail;
	issues: readonly IssueSummary[];
	states: readonly WorkflowState[];
	project: ProjectSummary;
	edit: ReleaseEditing;
	onShipped: (ship: ReleaseShip) => void;
}): ReactElement {
	return (
		<ReleaseDialog
			open={open}
			onOpenChange={onOpenChange}
			title={`Ship ${releaseName(release)}`}
			data="ship-dialog"
			busy={edit.sending}
		>
			<ShipForm
				release={release}
				issues={issues}
				states={states}
				project={project}
				edit={edit}
				onDone={(ship) => {
					onShipped(ship);
					onOpenChange(false);
				}}
				onCancel={() => onOpenChange(false)}
			/>
		</ReleaseDialog>
	);
}

function ShipForm({
	release,
	issues,
	states,
	project,
	edit,
	onDone,
	onCancel,
}: {
	release: ReleaseDetail;
	issues: readonly IssueSummary[];
	states: readonly WorkflowState[];
	project: ProjectSummary;
	edit: ReleaseEditing;
	onDone: (ship: ReleaseShip) => void;
	onCancel: () => void;
}): ReactElement {
	const id = useId();
	// The revision the person looked at: a change since is refused, never shipped unseen.
	const revision = useFormRevision(release.revision);
	const preview = useMemo(() => shipPreview(issues, states), [issues, states]);
	const others = useQuery(releasesQuery(project.uid)).data?.releases;
	const targets = useMemo(
		() =>
			releaseChoices(others ?? []).filter(
				(choice) => choice.unusable === null && choice.uid !== release.uid,
			),
		[others, release.uid],
	);
	const [choice, setChoice] = useState<"leave_out" | "move">("leave_out");
	const [moveTo, setMoveTo] = useState<string>("");
	const [commit, setCommit] = useState("");
	const [problem, setProblem] = useState<string | null>(null);
	/** The issues a refused ship named: those that stopped it, and edits that landed before it. */
	const [named, setNamed] = useState<readonly ShipRefusalLine[]>([]);
	const target = moveTo === "" ? (targets[0]?.uid ?? "") : moveTo;
	const name = releaseName(release);

	const submit = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (edit.sending || revision.current === null) return;
		setProblem(null);
		setNamed([]);
		const open = preview.open.length > 0;
		if (open && choice === "move" && target === "") {
			setProblem("Pick the planned release to move the open issues to.");
			return;
		}
		const change: ReleaseChange = {
			status: "released",
			...(open ? (choice === "leave_out" ? { leave_out: true } : { move_open_to: target }) : {}),
			...(commit.trim() === "" ? {} : { commit: commit.trim() }),
		};
		const outcome = await edit.send(change, revision.current);
		if (outcome === null) return;
		if (!outcome.ok) {
			revision.refused(outcome.error);
			setProblem(refusalText(outcome.error));
			setNamed(shipRefusalLines(outcome.error, states));
			return;
		}
		if (outcome.value.ship !== undefined) onDone(outcome.value.ship);
		else onCancel();
	};

	return (
		<form noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
			<p>
				Shipping freezes the list of issues {name} shipped. It writes only the release file: no
				issue changes{preview.open.length > 0 ? " but the open ones, as you choose below" : ""}.
			</p>
			<div className="flex flex-col gap-1.5">
				<p className="font-medium">
					{preview.shipping.length === 0
						? "No done issue to ship"
						: `${preview.shipping.length} ${preview.shipping.length === 1 ? "issue ships" : "issues ship"}`}
				</p>
				{preview.shipping.length === 0 ? null : (
					<IssueNames issues={preview.shipping} data="ship-shipping" />
				)}
			</div>
			{preview.open.length === 0 ? null : (
				<fieldset data-ship-open="" className="flex flex-col gap-2">
					<legend className="mb-1 flex items-center gap-1.5 font-medium text-status-progress">
						<AlertTriangle className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
						{preview.open.length} open {preview.open.length === 1 ? "issue stops" : "issues stop"}{" "}
						the ship
					</legend>
					<IssueNames issues={preview.open} data="ship-open-issue" />
					<label className="mt-1 flex items-baseline gap-2">
						<input
							type="radio"
							name={`${id}-open`}
							data-ship-choice="leave_out"
							checked={choice === "leave_out"}
							onChange={() => setChoice("leave_out")}
							className="translate-y-0.5 accent-primary"
						/>
						Leave them out of the release (they keep their status, with no release)
					</label>
					<label className="flex flex-wrap items-baseline gap-2">
						<input
							type="radio"
							name={`${id}-open`}
							data-ship-choice="move"
							checked={choice === "move"}
							disabled={targets.length === 0}
							onChange={() => setChoice("move")}
							className="translate-y-0.5 accent-primary"
						/>
						<span className={cn(targets.length === 0 && "text-muted-foreground")}>
							Move them to another planned release
							{targets.length === 0 ? " (there is none)" : ""}
						</span>
					</label>
					{choice === "move" && targets.length > 0 ? (
						<div className="flex flex-col gap-1 pl-6">
							<label htmlFor={`${id}-move`} className="sr-only">
								Planned release
							</label>
							<select
								id={`${id}-move`}
								data-ship-move-to=""
								value={target}
								onChange={(event) => setMoveTo(event.target.value)}
								className={cn(INPUT, "w-60")}
							>
								{targets.map((each) => (
									<option key={each.uid} value={each.uid}>
										{each.version ?? each.id}
										{each.title === null ? "" : ` ${each.title}`}
									</option>
								))}
							</select>
						</div>
					) : null}
				</fieldset>
			)}
			{preview.canceled.length === 0 ? null : (
				<div data-ship-canceled="" className="flex flex-col gap-1.5">
					<p className="font-medium">
						{preview.canceled.length} canceled{" "}
						{preview.canceled.length === 1 ? "issue is" : "issues are"} left out
					</p>
					<IssueNames issues={preview.canceled} data="ship-canceled-issue" />
				</div>
			)}
			<div className="flex flex-col gap-1.5">
				<label htmlFor={`${id}-commit`} className="font-medium">
					Commit
				</label>
				<input
					id={`${id}-commit`}
					name="commit"
					data-ship-commit=""
					value={commit}
					autoComplete="off"
					spellCheck={false}
					placeholder="The bound checkout's HEAD"
					onChange={(event) => {
						setCommit(event.target.value);
						setProblem(null);
					}}
					className={cn(INPUT, "font-mono")}
				/>
				<p className="text-muted-foreground text-xs">
					Optional. Left blank, ShipFR reads the bound repository's checkout; a project without one
					ships with no source.
				</p>
			</div>
			<div aria-live="polite" className="flex flex-col gap-1.5">
				{problem === null ? null : (
					<p role="alert" data-ship-problem="" className="text-destructive text-sm">
						{problem}
					</p>
				)}
				{named.length === 0 ? null : <RefusalLines lines={named} />}
			</div>
			<div className="flex items-center justify-end gap-2">
				<Button variant="ghost" disabled={edit.sending} onClick={onCancel}>
					Cancel
				</Button>
				<Button type="submit" disabled={edit.sending} data-ship-submit="">
					{edit.sending ? "Shipping…" : `Ship ${name}`}
				</Button>
			</div>
		</form>
	);
}

/**
 * Roll back (ADR 0031), asked first with a reason, which it records with the time. No issue changes: they keep their
 * status and release, and the release keeps its shipped list. Shipping again is a new release.
 */
function RollbackDialog({
	open,
	onOpenChange,
	release,
	edit,
	onDone,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	release: ReleaseDetail;
	edit: ReleaseEditing;
	/** Once rolled back, after the dialog closes. */
	onDone: () => void;
}): ReactElement {
	return (
		<ReleaseDialog
			open={open}
			onOpenChange={onOpenChange}
			title={`Roll back ${releaseName(release)}`}
			data="rollback-dialog"
			busy={edit.sending}
		>
			<RollbackForm
				release={release}
				edit={edit}
				onDone={() => {
					onOpenChange(false);
					onDone();
				}}
				onCancel={() => onOpenChange(false)}
			/>
		</ReleaseDialog>
	);
}

function RollbackForm({
	release,
	edit,
	onDone,
	onCancel,
}: {
	release: ReleaseDetail;
	edit: ReleaseEditing;
	onDone: () => void;
	onCancel: () => void;
}): ReactElement {
	const id = useId();
	const revision = useFormRevision(release.revision);
	const [reason, setReason] = useState("");
	const [problem, setProblem] = useState<string | null>(null);

	const submit = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (edit.sending || revision.current === null) return;
		const why = reason.trim();
		if (why === "") {
			setProblem("Say why it is rolled back: the release records it.");
			return;
		}
		setProblem(null);
		const outcome = await edit.send({ status: "rolled_back", reason: why }, revision.current);
		if (outcome === null) return;
		if (!outcome.ok) {
			revision.refused(outcome.error);
			setProblem(refusalText(outcome.error));
			return;
		}
		onDone();
	};

	return (
		<form noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
			<p>
				This marks {releaseName(release)} rolled back and records why. No issue changes: each keeps
				its status and release, and the release keeps the list of what it shipped. To ship again,
				create a new release.
			</p>
			<div className="flex flex-col gap-1.5">
				<label htmlFor={`${id}-reason`} className="font-medium">
					Reason
				</label>
				<input
					id={`${id}-reason`}
					name="reason"
					data-rollback-reason-input=""
					value={reason}
					// biome-ignore lint/a11y/noAutofocus: the dialog's one field, opened by a person to type in it
					autoFocus
					autoComplete="off"
					placeholder="Sign-in broke for new accounts"
					aria-invalid={problem !== null || undefined}
					aria-describedby={`${id}-problem`}
					onChange={(event) => {
						setReason(event.target.value);
						setProblem(null);
					}}
					className={INPUT}
				/>
			</div>
			<div id={`${id}-problem`}>
				{problem === null ? null : (
					<p role="alert" data-rollback-problem="" className="text-destructive text-sm">
						{problem}
					</p>
				)}
			</div>
			<div className="flex items-center justify-end gap-2">
				<Button variant="ghost" disabled={edit.sending} onClick={onCancel}>
					Cancel
				</Button>
				<Button
					type="submit"
					variant="outline"
					disabled={edit.sending}
					data-rollback-submit=""
					// A filled destructive button falls below 4.5:1 in dark: the word carries the colour.
					className="text-destructive"
				>
					{edit.sending ? "Rolling back…" : "Roll back"}
				</Button>
			</div>
		</form>
	);
}

/**
 * The new-release dialog (ADR 0031, created as the local user): a version, and an optional title and due date. The
 * service checks them (a version another release has is refused); a refusal shows in the dialog with nothing written.
 * Once created, the app opens the new release.
 */
function NewReleaseDialog({ project }: { project: ProjectSummary }): ReactElement {
	const open = newRelease.use() === project.uid;
	return (
		<ReleaseDialog
			open={open}
			onOpenChange={(next) => newRelease.set(next ? project.uid : null)}
			title="New release"
			data="new-release-dialog"
		>
			<NewReleaseForm project={project} onDone={() => newRelease.set(null)} />
		</ReleaseDialog>
	);
}

function NewReleaseForm({
	project,
	onDone,
}: {
	project: ProjectSummary;
	onDone: () => void;
}): ReactElement {
	const queryClient = useQueryClient();
	const router = useRouter();
	const id = useId();
	const [version, setVersion] = useState("");
	const [title, setTitle] = useState("");
	const [due, setDue] = useState("");
	const [problem, setProblem] = useState<string | null>(null);
	const [sending, setSending] = useState(false);

	const submit = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (sending) return;
		const wanted = version.trim();
		if (wanted === "") {
			setProblem("Give the release a version.");
			return;
		}
		setSending(true);
		setProblem(null);
		const outcome = await createRelease(project.uid, {
			version: wanted,
			...(title.trim() === "" ? {} : { title: title.trim() }),
			...(due === "" ? {} : { due }),
		});
		setSending(false);
		if (!outcome.ok) {
			setProblem(outcome.error.message);
			return;
		}
		await queryClient.invalidateQueries({ queryKey: ["project", project.uid] });
		onDone();
		const created = releaseRef(outcome.value.release);
		if (created !== null) {
			await router.navigate({
				to: "/projects/$ref/releases/$release",
				params: { ref: projectRef(project), release: created },
			});
		}
	};

	return (
		<form
			noValidate
			onSubmit={(event) => void submit(event)}
			data-new-release-form=""
			className="flex flex-col gap-4"
		>
			<div className="flex flex-col gap-1.5">
				<label htmlFor={`${id}-version`} className="font-medium text-sm">
					Version
				</label>
				<input
					id={`${id}-version`}
					name="version"
					value={version}
					// biome-ignore lint/a11y/noAutofocus: the dialog's first field, opened by a person to type in it
					autoFocus
					autoComplete="off"
					spellCheck={false}
					placeholder="0.12.0"
					aria-invalid={problem !== null || undefined}
					aria-describedby={`${id}-problem`}
					onChange={(event) => {
						setVersion(event.target.value);
						setProblem(null);
					}}
					className={cn(INPUT, "font-mono")}
				/>
			</div>
			<div className="flex flex-col gap-1.5">
				<label htmlFor={`${id}-title`} className="font-medium text-sm">
					Title
				</label>
				<input
					id={`${id}-title`}
					name="title"
					value={title}
					autoComplete="off"
					placeholder="Trip sharing"
					onChange={(event) => {
						setTitle(event.target.value);
						setProblem(null);
					}}
					className={INPUT}
				/>
				<p className="text-muted-foreground text-xs">Optional.</p>
			</div>
			<div className="flex flex-col gap-1.5">
				<label htmlFor={`${id}-due`} className="font-medium text-sm">
					Due date
				</label>
				<input
					id={`${id}-due`}
					name="due"
					type="date"
					value={due}
					onChange={(event) => {
						setDue(event.target.value);
						setProblem(null);
					}}
					className={cn(INPUT, "w-44 font-mono")}
				/>
				<p className="text-muted-foreground text-xs">Optional.</p>
			</div>
			<div id={`${id}-problem`}>
				{problem === null ? null : (
					<p role="alert" data-new-release-problem="" className="text-destructive text-sm">
						{problem}
					</p>
				)}
			</div>
			<div className="flex items-center justify-end gap-2">
				<Button variant="ghost" onClick={onDone}>
					Cancel
				</Button>
				<Button type="submit" disabled={sending} data-new-release-submit="">
					{sending ? "Creating…" : "Create release"}
				</Button>
			</div>
		</form>
	);
}
