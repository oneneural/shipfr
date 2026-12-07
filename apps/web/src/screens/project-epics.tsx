import { Dialog } from "@base-ui/react/dialog";
import type {
	EpicDetail,
	EpicStatus,
	EpicSummary,
	IssueSummary,
	ProjectSummary,
	ShipfrError,
} from "@shipfr/contracts";
import { EPIC_STATUSES } from "@shipfr/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { AlertTriangle, Layers, Plus, X } from "lucide-react";
import { type FormEvent, type ReactElement, useEffect, useId, useMemo, useState } from "react";
import { epicQuery, epicsQuery } from "../api.ts";
import { CopyCommand } from "../components/copy-command.tsx";
import { Markdown } from "../components/markdown.tsx";
import { MilestoneProgressBar } from "../components/milestone-progress.tsx";
import { PriorityIcon } from "../components/priority-icon.tsx";
import { Problems } from "../components/problems.tsx";
import { StatusIcon } from "../components/status-icon.tsx";
import { Button } from "../components/ui/button.tsx";
import {
	Menu,
	MenuContent,
	MenuRadioGroup,
	MenuRadioItem,
	MenuTrigger,
} from "../components/ui/menu.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import { closedWithOpen, createEpic, EPIC_STATUS_LABEL, epicRef, setEpicStatus } from "../epics.ts";
import { useIssueRefs } from "../issue-refs.ts";
import { fileName, fullTime, groupIssues } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useDelayed } from "../lib/hooks.ts";
import { milestonePercent, milestoneProgressText } from "../milestones.ts";
import { newEpic } from "../shortcuts.ts";
import { ApiError, isArchived, projectName, projectRef } from "../state.ts";
import { StatesContext, viewStates } from "../statuses.ts";

/** The page's title in the browser while an epic is open, and once it closes. */
const APP_TITLE = "ShipFR";

/**
 * A project's epics (ADR 0031): each with its status, progress and due date, opening its page; or, with `epic`, that
 * one with its issues by state. New epic creates one, and the epic's page changes its status, as the local user. Live:
 * an issue change moves the progress, and an epic file changed by ShipFR or outside it (`project.edited` with
 * `fields: ["epics"]`) reads them again.
 */
export function ProjectEpics({
	project,
	epic,
}: {
	project: ProjectSummary;
	/** The epic the URL names; null on `/projects/$ref/epics`. */
	epic: string | null;
}): ReactElement {
	return (
		<>
			{epic === null ? (
				<EpicList project={project} />
			) : (
				<EpicPage key={epic} project={project} wanted={epic} />
			)}
			<NewEpicDialog project={project} />
		</>
	);
}

/** Whether ShipFR would write to the project from the browser: readable, and not archived. */
const writable = (project: ProjectSummary): boolean =>
	project.state === "ok" && !isArchived(project);

const GRID =
	"grid grid-cols-[16px_56px_minmax(0,1fr)_168px_72px_96px] items-center gap-x-3 px-6 max-lg:grid-cols-[16px_56px_minmax(0,1fr)_120px_72px]";

function EpicList({ project }: { project: ProjectSummary }): ReactElement {
	const ref = projectRef(project);
	const name = projectName(project);
	const list = useQuery(epicsQuery(project.uid));
	const slow = useDelayed(list.isPending, 150);
	const epics = list.data?.epics;
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<ViewHeader trail={[name, "Epics"]} title="Epics">
				{epics === undefined ? null : (
					<span className="text-muted-foreground text-sm tabular-nums">{epics.length}</span>
				)}
				{writable(project) ? (
					<Button
						variant="outline"
						size="sm"
						className="ml-auto"
						data-new-epic=""
						onClick={() => newEpic.set(project.uid)}
					>
						<Plus strokeWidth={1.5} aria-hidden="true" />
						New epic
					</Button>
				) : null}
			</ViewHeader>
			{list.isError ? (
				<div role="alert" className="px-6 py-6">
					<p className="font-medium">ShipFR couldn't list the epics of {name}.</p>
					<p className="text-muted-foreground">{list.error.message}</p>
				</div>
			) : epics === undefined ? (
				slow ? (
					<RowsSkeleton />
				) : null
			) : epics.length === 0 ? (
				<div className="flex max-w-xl flex-col gap-3 px-6 py-6">
					<p>
						{name} has no epics yet. An epic groups the issues of one larger piece of work, and
						shows how far they are.
					</p>
					<CopyCommand command={'shipfr epic create --title "Sign in"'} />
				</div>
			) : (
				<div data-epic-list="" className="min-h-0 flex-1 overflow-y-auto pb-4">
					<div
						className={cn(
							GRID,
							"sticky top-0 z-10 h-8 border-b bg-background text-muted-foreground text-xs",
						)}
						aria-hidden="true"
					>
						<span />
						<span>ID</span>
						<span>Title</span>
						<span>Progress</span>
						<span>Status</span>
						<span className="text-right max-lg:hidden">Due</span>
					</div>
					<ul>
						{epics.map((epic) => (
							<li key={epic.file}>
								<EpicRow epic={epic} project={ref} />
							</li>
						))}
					</ul>
				</div>
			)}
		</div>
	);
}

function EpicRow({ epic, project }: { epic: EpicSummary; project: string }): ReactElement {
	const target = epicRef(epic);
	const troubled = epic.diagnostics.some((d) => d.severity !== "note");
	const cells = (
		<>
			<EpicIcon status={epic.status} />
			<span className="truncate font-mono text-muted-foreground text-xs">{epic.id ?? "-"}</span>
			<span className="flex min-w-0 items-center gap-2">
				<span className={cn("truncate", epic.title === null && "text-muted-foreground")}>
					{epic.title ?? fileName(epic.file)}
				</span>
				{troubled ? (
					<span
						className="flex shrink-0 items-center text-status-progress"
						title={epic.diagnostics.map((d) => d.message).join("\n")}
					>
						<AlertTriangle className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
						<span className="sr-only">Has problems</span>
					</span>
				) : null}
			</span>
			<MilestoneProgressBar progress={epic.progress} />
			<StatusText status={epic.status} />
			<span className="text-right font-mono text-muted-foreground text-xs tabular-nums max-lg:hidden">
				{epic.due ?? ""}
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
			to="/projects/$ref/epics/$epic"
			params={{ ref: project, epic: target }}
			data-epic-row={target}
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

/** Stacked layers, in the done colour once the epic is marked done. */
function EpicIcon({ status }: { status: EpicStatus | null }): ReactElement {
	return (
		<Layers
			className={cn("size-4", status === "done" ? "text-status-done" : "text-muted-foreground")}
			strokeWidth={1.5}
			aria-hidden="true"
		/>
	);
}

function StatusText({ status }: { status: EpicStatus | null }): ReactElement {
	return (
		<span
			data-epic-status={status ?? ""}
			className={cn("text-xs", status === "done" ? "text-status-done" : "text-muted-foreground")}
		>
			{status === null ? "No status" : EPIC_STATUS_LABEL[status]}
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
 * One epic: its title, status (a menu that changes it), due date and progress (with the open count when it was closed
 * with open issues), its body as Markdown, then its issues by state in workflow order, each opening its page. One that
 * is gone says so.
 */
function EpicPage({ project, wanted }: { project: ProjectSummary; wanted: string }): ReactElement {
	const ref = projectRef(project);
	const name = projectName(project);
	const query = useQuery(epicQuery(project.uid, wanted));
	const slow = useDelayed(query.isPending, 150);
	const gone =
		query.isError &&
		query.error instanceof ApiError &&
		query.error.error.code.startsWith("not_found");
	const shown = query.isError ? undefined : query.data;
	const epic = shown?.epic;
	const title = epic?.title ?? null;
	const heading = epic?.id ?? wanted;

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
								to="/projects/$ref/epics"
								params={{ ref }}
								className="rounded-sm transition-colors duration-100 ease-out hover:text-foreground"
							>
								Epics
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
						{wanted} is no longer an epic of {name}: it was deleted, or its ID changed.
					</p>
				) : query.isError ? (
					<div role="alert" className="px-8 py-6">
						<p className="font-medium">ShipFR couldn't read {wanted}.</p>
						<p className="text-muted-foreground">{query.error.message}</p>
					</div>
				) : shown === undefined || epic === undefined ? (
					slow ? (
						<RowsSkeleton />
					) : null
				) : (
					<StatesContext.Provider value={viewStates(shown.states)}>
						<EpicContent
							epic={epic}
							issues={shown.issues}
							states={shown.states}
							project={project}
						/>
					</StatesContext.Provider>
				)}
			</div>
		</div>
	);
}

function EpicContent({
	epic,
	issues,
	states,
	project,
}: {
	epic: EpicDetail;
	issues: readonly IssueSummary[];
	states: Parameters<typeof groupIssues>[1];
	project: ProjectSummary;
}): ReactElement {
	const ref = projectRef(project);
	const groups = useMemo(() => groupIssues(issues, viewStates(states)), [issues, states]);
	const issueRefs = useIssueRefs(epic.body ?? "", project.uid);
	const caveat = closedWithOpen(epic);
	return (
		<article
			data-epic-page={epic.id ?? epic.uid ?? epic.file}
			className="mx-auto flex max-w-[960px] flex-col gap-5 px-8 pt-6 pb-12 animate-in fade-in [animation-duration:150ms]"
		>
			<header className="flex flex-col gap-3 border-b pb-5">
				<span className="flex items-center gap-2 font-mono text-muted-foreground text-xs">
					<EpicIcon status={epic.status} />
					{epic.id ?? fileName(epic.file)}
				</span>
				<h1
					className={cn(
						"font-semibold text-xl leading-7",
						epic.title === null && "text-muted-foreground",
					)}
				>
					{epic.title ?? fileName(epic.file)}
				</h1>
				<dl className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
					<div className="flex items-center gap-2">
						<dt className="text-muted-foreground">Status</dt>
						<dd>
							<EpicStatusControl epic={epic} project={project} />
						</dd>
					</div>
					{epic.due === null ? null : (
						<div className="flex items-center gap-2">
							<dt className="text-muted-foreground">Due</dt>
							<dd className="font-mono text-[13px]">{epic.due}</dd>
						</div>
					)}
					<div className="flex min-w-64 flex-1 items-center gap-2">
						<dt className="text-muted-foreground">Progress</dt>
						<dd className="flex min-w-0 flex-1 items-center gap-3">
							<MilestoneProgressBar progress={epic.progress} className="max-w-56 flex-1" />
							<span data-epic-progress-text="" className="text-muted-foreground text-xs">
								{milestonePercent(epic.progress)}% · {milestoneProgressText(epic.progress)}
							</span>
						</dd>
					</div>
				</dl>
				{caveat === null ? null : (
					<p
						data-closed-with-open=""
						className="flex items-center gap-1.5 text-sm text-status-progress"
					>
						<AlertTriangle className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
						{caveat}
					</p>
				)}
			</header>
			<Problems diagnostics={epic.diagnostics} />
			{epic.body === null || epic.body.trim() === "" ? null : (
				<Markdown text={epic.body} issueRefs={issueRefs} />
			)}
			<section aria-label="Issues" className="flex flex-col">
				{groups.length === 0 ? (
					<p className="text-muted-foreground">
						No issues are in this epic yet. Set an issue's Epic, or{" "}
						<span className="font-mono text-xs">
							shipfr issue edit &lt;ID&gt; --epic {epic.id ?? epic.uid}
						</span>
					</p>
				) : (
					groups.map((group) => {
						const id = `epic-group-${group.status ?? "none"}`;
						return (
							<section key={id} aria-labelledby={id} data-epic-group={group.status ?? ""}>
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
			{epic.updated_at === null ? null : (
				<p className="text-muted-foreground text-xs">
					<span className="font-mono">{epic.file}</span> · changed{" "}
					<time dateTime={epic.updated_at}>{fullTime(epic.updated_at)}</time>
				</p>
			)}
		</article>
	);
}

/**
 * The epic's status: a menu of open, done and canceled (ADR 0031: a person's call, whatever its issues' states),
 * written under the revision the page read; plain text when ShipFR wouldn't write the file. A refusal says why beside it.
 */
function EpicStatusControl({
	epic,
	project,
}: {
	epic: EpicDetail;
	project: ProjectSummary;
}): ReactElement {
	const queryClient = useQueryClient();
	const [sending, setSending] = useState<EpicStatus | null>(null);
	const [refusal, setRefusal] = useState<string | null>(null);
	const target = epicRef(epic);
	if (!writable(project) || !epic.valid || epic.revision === null || target === null) {
		return <StatusText status={epic.status} />;
	}
	const revision = epic.revision;
	const shownStatus = sending ?? epic.status;
	const pick = async (value: string): Promise<void> => {
		const status = value as EpicStatus;
		if (status === epic.status || sending !== null) return;
		setSending(status);
		setRefusal(null);
		const outcome = await setEpicStatus(project.uid, target, status, revision);
		await queryClient.invalidateQueries({ queryKey: ["project", project.uid] });
		setSending(null);
		if (!outcome.ok) setRefusal(refusalText(outcome.error));
	};
	return (
		<span className="flex items-center gap-2">
			<Menu>
				<MenuTrigger
					data-edit="epic-status"
					data-value={shownStatus ?? ""}
					aria-label={`Status: ${shownStatus === null ? "None" : EPIC_STATUS_LABEL[shownStatus]}`}
					className="inline-flex h-7 items-center gap-1.5 rounded-sm px-1.5 text-sm outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring data-popup-open:bg-muted"
				>
					<StatusText status={shownStatus} />
				</MenuTrigger>
				<MenuContent className="min-w-36">
					<MenuRadioGroup value={shownStatus ?? ""} onValueChange={(value) => void pick(value)}>
						{EPIC_STATUSES.map((status) => (
							<MenuRadioItem
								key={status}
								value={status}
								label={EPIC_STATUS_LABEL[status]}
								data-epic-status-option={status}
							>
								{EPIC_STATUS_LABEL[status]}
							</MenuRadioItem>
						))}
					</MenuRadioGroup>
				</MenuContent>
			</Menu>
			{refusal === null ? null : (
				<span role="alert" data-epic-refusal="" className="text-destructive text-xs">
					{refusal}
				</span>
			)}
		</span>
	);
}

/** A refused write in one sentence, for the person: a stale revision says to look again. */
function refusalText(error: ShipfrError): string {
	if (error.code === "conflict.stale_revision") {
		return "The epic changed since this page read it: it now shows the new version, so pick again.";
	}
	return error.message;
}

/** An issue of the epic: status, ID, title, priority and assignee, opening the issue's page. */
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
			data-epic-issue={target}
			className={cn(grid, "transition-colors duration-100 ease-out hover:bg-muted/60")}
		>
			{content}
		</Link>
	);
}

const INPUT =
	"h-8 w-full rounded-sm border border-input bg-background px-2.5 text-sm outline-none transition-colors duration-100 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring/40 aria-invalid:border-destructive";

/**
 * The new-epic dialog (ADR 0031, created as the local user): a title and an optional due date. The service checks
 * them; a refusal shows in the dialog with nothing written. Once created, the app opens the new epic.
 */
function NewEpicDialog({ project }: { project: ProjectSummary }): ReactElement {
	const open = newEpic.use() === project.uid;
	return (
		<Dialog.Root open={open} onOpenChange={(next) => newEpic.set(next ? project.uid : null)}>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-50 bg-black/20 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
				<Dialog.Popup
					data-new-epic-dialog=""
					className={cn(
						"fixed top-[14vh] left-1/2 z-50 flex w-[28rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground text-sm shadow-popover outline-none",
						"transition-[opacity,scale] duration-150 ease-out-expo data-ending-style:duration-100 data-ending-style:ease-in",
						"data-ending-style:scale-[0.98] data-starting-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:opacity-0",
					)}
				>
					<div className="flex h-12 shrink-0 items-center gap-3 border-b px-5">
						<Dialog.Title className="flex-1 font-medium text-sm">New epic</Dialog.Title>
						<Dialog.Close
							aria-label="Close (Escape)"
							className="flex size-7 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
						>
							<X className="size-4" strokeWidth={1.5} aria-hidden="true" />
						</Dialog.Close>
					</div>
					<div className="px-5 py-4">
						{open ? <NewEpicForm project={project} onDone={() => newEpic.set(null)} /> : null}
					</div>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

function NewEpicForm({
	project,
	onDone,
}: {
	project: ProjectSummary;
	onDone: () => void;
}): ReactElement {
	const queryClient = useQueryClient();
	const router = useRouter();
	const id = useId();
	const [title, setTitle] = useState("");
	const [due, setDue] = useState("");
	const [problem, setProblem] = useState<string | null>(null);
	const [sending, setSending] = useState(false);

	const submit = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (sending) return;
		const wanted = title.trim();
		if (wanted === "") {
			setProblem("Give the epic a title.");
			return;
		}
		setSending(true);
		setProblem(null);
		const outcome = await createEpic(project.uid, {
			title: wanted,
			...(due === "" ? {} : { due }),
		});
		setSending(false);
		if (!outcome.ok) {
			setProblem(outcome.error.message);
			return;
		}
		await queryClient.invalidateQueries({ queryKey: ["project", project.uid] });
		onDone();
		const created = epicRef(outcome.value.epic);
		if (created !== null) {
			await router.navigate({
				to: "/projects/$ref/epics/$epic",
				params: { ref: projectRef(project), epic: created },
			});
		}
	};

	return (
		<form
			noValidate
			onSubmit={(event) => void submit(event)}
			data-new-epic-form=""
			className="flex flex-col gap-4"
		>
			<div className="flex flex-col gap-1.5">
				<label htmlFor={`${id}-title`} className="font-medium text-sm">
					Title
				</label>
				<input
					id={`${id}-title`}
					name="title"
					value={title}
					// biome-ignore lint/a11y/noAutofocus: the dialog's first field, opened by a person to type in it
					autoFocus
					autoComplete="off"
					placeholder="Sign in"
					aria-invalid={problem !== null || undefined}
					aria-describedby={`${id}-problem`}
					onChange={(event) => {
						setTitle(event.target.value);
						setProblem(null);
					}}
					className={INPUT}
				/>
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
					<p role="alert" data-new-epic-problem="" className="text-destructive text-sm">
						{problem}
					</p>
				)}
			</div>
			<div className="flex items-center justify-end gap-2">
				<Button variant="ghost" onClick={onDone}>
					Cancel
				</Button>
				<Button type="submit" disabled={sending} data-new-epic-submit="">
					{sending ? "Creating…" : "Create epic"}
				</Button>
			</div>
		</form>
	);
}
