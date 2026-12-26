import { Dialog } from "@base-ui/react/dialog";
import type {
	CycleDetail,
	CycleMoveUnfinished,
	CyclePhase,
	CycleSummary,
	IssueSummary,
	ProjectSummary,
	ShipfrError,
} from "@shipfr/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { AlertTriangle, ArrowRightLeft, CalendarRange, Pencil, Plus, X } from "lucide-react";
import {
	type FormEvent,
	type ReactElement,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { cycleQuery, cyclesQuery } from "../api.ts";
import { CopyCommand } from "../components/copy-command.tsx";
import { EditableTitle } from "../components/edit-fields.tsx";
import { EmptyButtons, EmptyState } from "../components/empty-state.tsx";
import { type IssueRefs, Markdown } from "../components/markdown.tsx";
import { MilestoneProgressBar } from "../components/milestone-progress.tsx";
import { PriorityIcon } from "../components/priority-icon.tsx";
import { Problems } from "../components/problems.tsx";
import { StatusIcon } from "../components/status-icon.tsx";
import { Button } from "../components/ui/button.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import {
	CYCLE_PHASE_LABEL,
	type CycleChange,
	createCycle,
	cycleRef,
	cycleSections,
	datesText,
	days,
	editCycleFields,
	moveUnfinished,
	nextDates,
	whenText,
} from "../cycles.ts";
import { useIssueRefs } from "../issue-refs.ts";
import { fileName, fullTime, groupIssues } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useDelayed } from "../lib/hooks.ts";
import { milestonePercent, milestoneProgressText } from "../milestones.ts";
import { newCycle } from "../shortcuts.ts";
import { ApiError, isArchived, projectName, projectRef } from "../state.ts";
import { StatesContext, viewStates } from "../statuses.ts";
import { fieldsText, typedIn, useAnyUnsaved, useUnsaved } from "../unsaved.ts";

/** The page's title in the browser while a cycle is open, and once it closes. */
const APP_TITLE = "ShipFR";

/**
 * A project's cycles (ADR 0031), which it may not use at all: the current one first, then the upcoming, then the past,
 * each with its dates, days left and progress, opening its page; or, with `cycle`, that one with its issues by state.
 * New cycle creates one with dates that follow the latest; the cycle's page changes its title, dates and body and moves
 * its unfinished issues to the next cycle, as the local user. Live: an issue change moves the progress, and a cycle file
 * changed by ShipFR or outside it (`project.edited` with `fields: ["cycles"]`) reads them again.
 */
export function ProjectCycles({
	project,
	cycle,
}: {
	project: ProjectSummary;
	/** The cycle the URL names; null on `/projects/$ref/cycles`. */
	cycle: string | null;
}): ReactElement {
	return (
		<>
			{cycle === null ? (
				<CycleList project={project} />
			) : (
				<CyclePage key={cycle} project={project} wanted={cycle} />
			)}
			<NewCycleDialog project={project} />
		</>
	);
}

/** Whether ShipFR would write to the project from the browser: readable, and not archived. */
const writable = (project: ProjectSummary): boolean =>
	project.state === "ok" && !isArchived(project);

const GRID =
	"grid grid-cols-[16px_64px_minmax(0,1fr)_152px_168px_120px] items-center gap-x-3 px-6 max-lg:grid-cols-[16px_64px_minmax(0,1fr)_120px_120px]";

function CycleList({ project }: { project: ProjectSummary }): ReactElement {
	const ref = projectRef(project);
	const name = projectName(project);
	const list = useQuery(cyclesQuery(project.uid));
	const slow = useDelayed(list.isPending, 150);
	const cycles = list.data?.cycles;
	const sections = useMemo(() => cycleSections(cycles ?? []), [cycles]);
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<ViewHeader trail={[name, "Cycles"]} title="Cycles">
				{cycles === undefined ? null : (
					<span className="text-muted-foreground text-sm tabular-nums">{cycles.length}</span>
				)}
				{writable(project) ? (
					<Button
						variant="outline"
						size="sm"
						className="ml-auto"
						data-new-cycle=""
						onClick={() => newCycle.set(project.uid)}
					>
						<Plus strokeWidth={1.5} aria-hidden="true" />
						New cycle
					</Button>
				) : null}
			</ViewHeader>
			{list.isError ? (
				<div role="alert" className="px-6 py-6">
					<p className="font-medium">ShipFR couldn't list the cycles of {name}.</p>
					<p className="text-muted-foreground">{list.error.message}</p>
				</div>
			) : cycles === undefined ? (
				slow ? (
					<RowsSkeleton />
				) : null
			) : cycles.length === 0 ? (
				<EmptyState
					name="cycles"
					title="No cycles yet"
					sentence={`Cycles are optional: each is a span of dates ${name} plans issues into, and shows how far they are.`}
				>
					{writable(project) ? (
						<EmptyButtons>
							<Button data-empty-create="" onClick={() => newCycle.set(project.uid)}>
								<Plus strokeWidth={1.5} aria-hidden="true" />
								New cycle
							</Button>
						</EmptyButtons>
					) : (
						<CopyCommand
							command={`shipfr cycle create --starts 2026-12-01 --ends 2026-12-14 --project ${projectRef(project)}`}
						/>
					)}
				</EmptyState>
			) : (
				<div data-cycle-list="" className="min-h-0 flex-1 overflow-y-auto pb-4">
					<div
						className={cn(
							GRID,
							"sticky top-0 z-10 h-8 border-b bg-background text-muted-foreground text-xs",
						)}
						aria-hidden="true"
					>
						<span />
						<span>ID</span>
						<span>Name</span>
						<span>Dates</span>
						<span>Progress</span>
						<span className="text-right max-lg:hidden">When</span>
					</div>
					{sections.map((section) => {
						const id = `cycle-section-${section.phase ?? "unreadable"}`;
						return (
							<section key={id} aria-labelledby={id} data-cycle-section={section.phase ?? ""}>
								<h2
									id={id}
									className="flex h-9 items-center gap-2 px-6 pt-2 font-medium text-muted-foreground text-xs"
								>
									{section.phase === null ? "Dates unreadable" : CYCLE_PHASE_LABEL[section.phase]}
								</h2>
								<ul>
									{section.cycles.map((cycle) => (
										<li key={cycle.file}>
											<CycleRow cycle={cycle} project={ref} />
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

function CycleRow({ cycle, project }: { cycle: CycleSummary; project: string }): ReactElement {
	const target = cycleRef(cycle);
	const troubled = cycle.diagnostics.some((d) => d.severity !== "note");
	const cells = (
		<>
			<CycleIcon phase={cycle.phase} />
			<span className="truncate font-mono text-muted-foreground text-xs">{cycle.id ?? "-"}</span>
			<span className="flex min-w-0 items-center gap-2">
				<span className={cn("truncate", cycle.name === null && "text-muted-foreground")}>
					{cycle.name ?? fileName(cycle.file)}
				</span>
				{troubled ? (
					<span
						className="flex shrink-0 items-center text-status-progress"
						title={cycle.diagnostics.map((d) => d.message).join("\n")}
					>
						<AlertTriangle className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
						<span className="sr-only">Has problems</span>
					</span>
				) : null}
			</span>
			<span className="truncate text-muted-foreground text-xs tabular-nums">
				{datesText(cycle)}
			</span>
			<MilestoneProgressBar progress={cycle.progress} />
			<span
				data-cycle-when={cycle.phase ?? ""}
				className={cn(
					"text-right text-xs tabular-nums max-lg:hidden",
					cycle.phase === "current" ? "text-foreground" : "text-muted-foreground",
				)}
			>
				{whenText(cycle)}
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
			to="/projects/$ref/cycles/$cycle"
			params={{ ref: project, cycle: target }}
			data-cycle-row={cycle.id ?? target}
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

/** A calendar span, in the foreground colour while the cycle is current. */
function CycleIcon({ phase }: { phase: CyclePhase | null }): ReactElement {
	return (
		<CalendarRange
			className={cn("size-4", phase === "current" ? "text-foreground" : "text-muted-foreground")}
			strokeWidth={1.5}
			aria-hidden="true"
		/>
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
 * One cycle: its name, dates (a form that changes them), when it is and its progress, its body as Markdown, Move
 * unfinished to next cycle with a notice of how each issue went, then its issues by state in workflow order. One that
 * is gone says so.
 */
function CyclePage({ project, wanted }: { project: ProjectSummary; wanted: string }): ReactElement {
	const ref = projectRef(project);
	const name = projectName(project);
	const query = useQuery(cycleQuery(project.uid, wanted));
	const slow = useDelayed(query.isPending, 150);
	const gone =
		query.isError &&
		query.error instanceof ApiError &&
		query.error.error.code.startsWith("not_found");
	const shown = query.isError ? undefined : query.data;
	const cycle = shown?.cycle;
	const heading = cycle?.id ?? wanted;
	const title = cycle?.name ?? null;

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
								to="/projects/$ref/cycles"
								params={{ ref }}
								className="rounded-sm transition-colors duration-100 ease-out hover:text-foreground"
							>
								Cycles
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
						{wanted} is no longer a cycle of {name}: it was deleted, or its ID changed.
					</p>
				) : query.isError ? (
					<div role="alert" className="px-8 py-6">
						<p className="font-medium">ShipFR couldn't read {wanted}.</p>
						<p className="text-muted-foreground">{query.error.message}</p>
					</div>
				) : shown === undefined || cycle === undefined ? (
					slow ? (
						<RowsSkeleton />
					) : null
				) : (
					<StatesContext.Provider value={viewStates(shown.states)}>
						<CycleContent
							cycle={cycle}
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

function CycleContent({
	cycle,
	issues,
	states,
	project,
}: {
	cycle: CycleDetail;
	issues: readonly IssueSummary[];
	states: Parameters<typeof groupIssues>[1];
	project: ProjectSummary;
}): ReactElement {
	const ref = projectRef(project);
	const groups = useMemo(() => groupIssues(issues, viewStates(states)), [issues, states]);
	const issueRefs = useIssueRefs(cycle.body ?? "", project.uid);
	const edit = useCycleEdit(cycle, project);
	return (
		<article
			data-cycle-page={cycle.id ?? cycle.uid ?? cycle.file}
			className="mx-auto flex max-w-[960px] flex-col gap-5 px-8 pt-6 pb-12 animate-in fade-in [animation-duration:150ms]"
		>
			<header className="flex flex-col gap-3 border-b pb-5">
				<span className="flex items-center gap-2 font-mono text-muted-foreground text-xs">
					<CycleIcon phase={cycle.phase} />
					{cycle.id ?? fileName(cycle.file)}
				</span>
				{edit.editable && cycle.name !== null ? (
					<EditableTitle
						as="h1"
						value={cycle.name}
						onSave={(text, seen) => {
							if (seen !== cycle.name) edit.refuse(CHANGED);
							else void edit.save({ title: text.trim() === "" ? null : text });
						}}
						className="font-semibold text-xl leading-7"
					/>
				) : (
					<h1
						className={cn(
							"font-semibold text-xl leading-7",
							cycle.name === null && "text-muted-foreground",
						)}
					>
						{cycle.name ?? fileName(cycle.file)}
					</h1>
				)}
				<dl className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
					<div className="flex items-center gap-2">
						<dt className="text-muted-foreground">Dates</dt>
						<dd>
							<CycleDates cycle={cycle} edit={edit} />
						</dd>
					</div>
					<div className="flex items-center gap-2">
						<dt className="text-muted-foreground">When</dt>
						<dd data-cycle-when={cycle.phase ?? ""}>
							{cycle.phase === null ? "Unknown" : CYCLE_PHASE_LABEL[cycle.phase]}
							{cycle.phase === null || cycle.phase === "past" ? null : (
								<span className="text-muted-foreground"> · {whenText(cycle)}</span>
							)}
						</dd>
					</div>
					<div className="flex min-w-64 flex-1 items-center gap-2">
						<dt className="text-muted-foreground">Progress</dt>
						<dd className="flex min-w-0 flex-1 items-center gap-3">
							<MilestoneProgressBar progress={cycle.progress} className="max-w-56 flex-1" />
							<span data-cycle-progress-text="" className="text-muted-foreground text-xs">
								{milestonePercent(cycle.progress)}% · {milestoneProgressText(cycle.progress)}
							</span>
						</dd>
					</div>
				</dl>
				{edit.refusal === null ? null : (
					<p role="alert" data-cycle-refusal="" className="text-destructive text-sm">
						{edit.refusal}
					</p>
				)}
				<MoveUnfinished cycle={cycle} project={project} editable={edit.editable} />
			</header>
			<Problems diagnostics={cycle.diagnostics} />
			<CycleBody cycle={cycle} edit={edit} issueRefs={issueRefs} />
			<section aria-label="Issues" className="flex flex-col">
				{groups.length === 0 ? (
					<p className="text-muted-foreground">
						No issues are in this cycle yet. Set an issue's Cycle, or{" "}
						<span className="font-mono text-xs">
							shipfr issue edit &lt;ID&gt; --cycle {cycle.id ?? cycle.uid}
						</span>
					</p>
				) : (
					groups.map((group) => {
						const id = `cycle-group-${group.status ?? "none"}`;
						return (
							<section key={id} aria-labelledby={id} data-cycle-group={group.status ?? ""}>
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
			{cycle.updated_at === null ? null : (
				<p className="text-muted-foreground text-xs">
					<span className="font-mono">{cycle.file}</span> · changed{" "}
					<time dateTime={cycle.updated_at}>{fullTime(cycle.updated_at)}</time>
				</p>
			)}
		</article>
	);
}

/** A save refused before it was sent: the field changed on disk while the person edited it. */
const CHANGED =
	"The cycle changed while you edited it: it now shows the new version, so edit again.";

/** The cycle page's writes, each as the local user under a revision the page read; a refusal says why on the page. */
interface CycleEditing {
	/** Whether ShipFR would write the file: a valid cycle of a writable project, with a revision and a ref. */
	readonly editable: boolean;
	readonly sending: boolean;
	readonly refusal: string | null;
	/** Saves a change under `revision` (by default the one shown); true once written. */
	readonly save: (change: CycleChange, revision?: string | null) => Promise<boolean>;
	readonly refuse: (text: string) => void;
}

function useCycleEdit(cycle: CycleDetail, project: ProjectSummary): CycleEditing {
	const queryClient = useQueryClient();
	const [sending, setSending] = useState(false);
	const [refusal, setRefusal] = useState<string | null>(null);
	const target = cycleRef(cycle);
	const editable = writable(project) && cycle.valid && cycle.revision !== null && target !== null;
	const save = async (change: CycleChange, revision?: string | null): Promise<boolean> => {
		const at = revision ?? cycle.revision;
		if (!editable || target === null || at === null || sending) return false;
		setSending(true);
		setRefusal(null);
		const outcome = await editCycleFields(project.uid, target, change, at);
		await queryClient.invalidateQueries({ queryKey: ["project", project.uid] });
		setSending(false);
		if (!outcome.ok) setRefusal(refusalText(outcome.error));
		return outcome.ok;
	};
	return { editable, sending, refusal, save, refuse: setRefusal };
}

/**
 * The cycle's dates: shown as a span, opening two date fields to change them together (Save, or Enter), under the
 * revision read when they opened; Esc closes them. An overlap with another cycle is refused with its reason. Plain text
 * when ShipFR wouldn't write the file.
 */
function CycleDates({ cycle, edit }: { cycle: CycleDetail; edit: CycleEditing }): ReactElement {
	const [draft, setDraft] = useState<{ starts: string; ends: string } | null>(null);
	const revision = useRef<string | null>(null);
	const id = useId();
	useUnsaved(
		draft === null || (draft.starts === (cycle.starts ?? "") && draft.ends === (cycle.ends ?? ""))
			? null
			: typedIn("Cycle dates", fieldsText({ Starts: draft.starts, Ends: draft.ends })),
	);
	const span = (
		<>
			{datesText(cycle)}
			{cycle.days === null ? null : (
				<span className="text-muted-foreground"> · {days(cycle.days)}</span>
			)}
		</>
	);
	if (!edit.editable) return <span data-cycle-dates="">{span}</span>;
	if (draft === null) {
		return (
			<button
				type="button"
				data-edit="cycle-dates"
				title="Change the dates"
				onClick={() => {
					revision.current = cycle.revision;
					setDraft({ starts: cycle.starts ?? "", ends: cycle.ends ?? "" });
				}}
				className="inline-flex h-7 items-center rounded-sm px-1.5 text-sm outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
			>
				{span}
			</button>
		);
	}
	const close = (event: { key: string; preventDefault(): void; stopPropagation(): void }): void => {
		if (event.key !== "Escape") return;
		event.preventDefault();
		event.stopPropagation();
		setDraft(null);
	};
	return (
		<form
			noValidate
			data-cycle-dates-form=""
			onSubmit={(event) => {
				event.preventDefault();
				const change: CycleChange = {
					...(draft.starts === cycle.starts ? {} : { starts: draft.starts }),
					...(draft.ends === cycle.ends ? {} : { ends: draft.ends }),
				};
				if (Object.keys(change).length === 0) setDraft(null);
				else
					void edit.save(change, revision.current).then((saved) => {
						if (saved) setDraft(null);
					});
			}}
			className="flex flex-wrap items-center gap-1.5"
		>
			<label htmlFor={`${id}-starts`} className="sr-only">
				Starts
			</label>
			<input
				id={`${id}-starts`}
				type="date"
				data-cycle-starts-input=""
				value={draft.starts}
				// biome-ignore lint/a11y/noAutofocus: opened by a person to type the dates
				autoFocus
				onChange={(event) => setDraft({ ...draft, starts: event.target.value })}
				onKeyDown={close}
				className={cn(INPUT, "h-7 w-40 font-mono")}
			/>
			<span className="text-muted-foreground" aria-hidden="true">
				to
			</span>
			<label htmlFor={`${id}-ends`} className="sr-only">
				Ends
			</label>
			<input
				id={`${id}-ends`}
				type="date"
				data-cycle-ends-input=""
				value={draft.ends}
				onChange={(event) => setDraft({ ...draft, ends: event.target.value })}
				onKeyDown={close}
				className={cn(INPUT, "h-7 w-40 font-mono")}
			/>
			<Button type="submit" size="sm" disabled={edit.sending} data-cycle-dates-save="">
				Save
			</Button>
			<Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
				Cancel
			</Button>
		</form>
	);
}

/**
 * Move unfinished to next cycle (ADR 0031): offered while the cycle holds issues in neither a done nor a canceled
 * state. Each issue is its own edit, so the notice lists how each went: moved, already there or why it failed.
 */
function MoveUnfinished({
	cycle,
	project,
	editable,
}: {
	cycle: CycleDetail;
	project: ProjectSummary;
	editable: boolean;
}): ReactElement | null {
	const queryClient = useQueryClient();
	const [sending, setSending] = useState(false);
	const [result, setResult] = useState<CycleMoveUnfinished | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const target = cycleRef(cycle);
	const offered = editable && target !== null && cycle.progress.open > 0;
	if (!offered && result === null && problem === null) return null;
	const move = async (): Promise<void> => {
		if (target === null || sending) return;
		setSending(true);
		setProblem(null);
		const outcome = await moveUnfinished(project.uid, target);
		await queryClient.invalidateQueries({ queryKey: ["project", project.uid] });
		setSending(false);
		if (outcome.ok) setResult(outcome.value);
		else setProblem(outcome.error.message);
	};
	return (
		<div className="flex flex-col gap-2">
			{offered ? (
				<Button
					variant="outline"
					size="sm"
					className="self-start"
					disabled={sending}
					data-move-unfinished=""
					onClick={() => void move()}
				>
					<ArrowRightLeft strokeWidth={1.5} aria-hidden="true" />
					{sending ? "Moving…" : `Move ${cycle.progress.open} unfinished to next cycle`}
				</Button>
			) : null}
			{problem === null ? null : (
				<p role="alert" data-move-unfinished-problem="" className="text-destructive text-sm">
					{problem}
				</p>
			)}
			{result === null ? null : <MovedNotice result={result} project={projectRef(project)} />}
		</div>
	);
}

/** How each issue went: a summary line, then one line per issue that failed or was already there. */
function MovedNotice({
	result,
	project,
}: {
	result: CycleMoveUnfinished;
	project: string;
}): ReactElement {
	const { changed, unchanged, failed } = result.counts;
	const to = result.to.id ?? result.to.uid;
	return (
		<div
			role="status"
			data-move-unfinished-result=""
			className="flex flex-col gap-1 rounded-sm border border-border bg-muted/40 px-3 py-2 text-sm"
		>
			<p>
				Moved {changed} {changed === 1 ? "issue" : "issues"} to{" "}
				<Link
					to="/projects/$ref/cycles/$cycle"
					params={{ ref: project, cycle: result.to.uid }}
					className="font-mono text-[13px] underline-offset-2 hover:underline"
				>
					{to}
				</Link>
				{unchanged === 0 ? "" : `, ${unchanged} already there`}
				{failed === 0 ? "." : `; ${failed} failed.`}
			</p>
			{result.issues.length === 0 ? (
				<p className="text-muted-foreground">No unfinished issues were left to move.</p>
			) : (
				<ul className="flex flex-col gap-0.5">
					{result.issues.map((moved) => (
						<li
							key={moved.issue.file}
							data-moved-issue={moved.issue.id ?? moved.issue.file}
							data-moved-result={moved.result}
							className="flex min-w-0 items-baseline gap-2"
						>
							<span className="shrink-0 font-mono text-muted-foreground text-xs">
								{moved.issue.id ?? "-"}
							</span>
							<span className="truncate">{moved.issue.title ?? fileName(moved.issue.file)}</span>
							<span
								className={cn(
									"shrink-0 text-xs",
									moved.result === "failed" ? "text-destructive" : "text-muted-foreground",
								)}
							>
								{moved.result === "changed"
									? "Moved"
									: moved.result === "unchanged"
										? "Already there"
										: `Not moved: ${moved.error?.message ?? "refused"}`}
							</span>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

/** The body's blank lines after the frontmatter, kept as they are when the body is saved. */
const leadOf = (body: string): string => /^\n*/.exec(body)?.[0] ?? "";

/**
 * The cycle's body as Markdown, with Edit notes opening its source in a field, saved (Save, or Mod+Enter) under the
 * revision read when it opened. Esc or Cancel closes it.
 */
function CycleBody({
	cycle,
	edit,
	issueRefs,
}: {
	cycle: CycleDetail;
	edit: CycleEditing;
	issueRefs: IssueRefs;
}): ReactElement | null {
	const [draft, setDraft] = useState<string | null>(null);
	const revision = useRef<string | null>(null);
	const body = cycle.body ?? "";
	const lead = leadOf(body);
	useUnsaved(draft === body.slice(lead.length) ? null : typedIn("Notes", draft));
	if (draft !== null) {
		const save = async (): Promise<void> => {
			const text = draft.trim() === "" ? "" : `${lead === "" ? "\n" : lead}${draft.trimEnd()}\n`;
			if (text === body) {
				setDraft(null);
				return;
			}
			if (await edit.save({ body: text }, revision.current)) setDraft(null);
		};
		return (
			<div data-cycle-body-editor="" className="flex flex-col gap-2">
				<textarea
					aria-label="Notes"
					data-edit="cycle-body"
					value={draft}
					// biome-ignore lint/a11y/noAutofocus: opened by a person to write in it
					autoFocus
					rows={8}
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
					className="min-h-32 w-full resize-y rounded-sm border border-input bg-background p-2.5 font-mono text-[13px] leading-5 outline-none focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring/40"
				/>
				<div className="flex items-center justify-end gap-2">
					<Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
						Cancel
					</Button>
					<Button
						size="sm"
						disabled={edit.sending}
						data-cycle-body-save=""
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
		<div className="flex flex-col gap-2">
			{empty ? null : <Markdown text={body} issueRefs={issueRefs} />}
			{edit.editable && cycle.body !== null ? (
				<Button
					variant="ghost"
					size="sm"
					className="self-start text-muted-foreground"
					data-cycle-edit-body=""
					onClick={() => {
						revision.current = cycle.revision;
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
		return "The cycle changed since this page read it: it now shows the new version, so change it again.";
	}
	return error.message;
}

/** An issue of the cycle: status, ID, title, priority and assignee, opening the issue's page. */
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
			data-cycle-issue={target}
			className={cn(grid, "transition-colors duration-100 ease-out hover:bg-muted/60")}
		>
			{content}
		</Link>
	);
}

const INPUT =
	"h-8 w-full rounded-sm border border-input bg-background px-2.5 text-sm outline-none transition-colors duration-100 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring/40 aria-invalid:border-destructive";

/**
 * The new-cycle dialog (ADR 0031, created as the local user): its dates, filled in to follow the latest cycle, and an
 * optional name. An overlap or a bad date is refused in the dialog with nothing written. Once created, the app opens
 * the new cycle.
 */
function NewCycleDialog({ project }: { project: ProjectSummary }): ReactElement {
	const open = newCycle.use() === project.uid;
	const unsaved = useAnyUnsaved();
	return (
		<Dialog.Root
			open={open}
			onOpenChange={(next) => newCycle.set(next ? project.uid : null)}
			disablePointerDismissal={unsaved}
		>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-50 bg-black/20 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
				<Dialog.Popup
					data-new-cycle-dialog=""
					className={cn(
						"fixed top-[14vh] left-1/2 z-50 flex w-[28rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground text-sm shadow-popover outline-none",
						"transition-[opacity,scale] duration-150 ease-out-expo data-ending-style:duration-100 data-ending-style:ease-in",
						"data-ending-style:scale-[0.98] data-starting-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:opacity-0",
					)}
				>
					<div className="flex h-12 shrink-0 items-center gap-3 border-b px-5">
						<Dialog.Title className="flex-1 font-medium text-sm">New cycle</Dialog.Title>
						<Dialog.Close
							aria-label="Close (Escape)"
							className="flex size-7 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
						>
							<X className="size-4" strokeWidth={1.5} aria-hidden="true" />
						</Dialog.Close>
					</div>
					<div className="px-5 py-4">
						{open ? <NewCycleForm project={project} onDone={() => newCycle.set(null)} /> : null}
					</div>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

function NewCycleForm({
	project,
	onDone,
}: {
	project: ProjectSummary;
	onDone: () => void;
}): ReactElement {
	const queryClient = useQueryClient();
	const router = useRouter();
	const id = useId();
	const cycles = useQuery(cyclesQuery(project.uid)).data?.cycles;
	const suggested = useMemo(() => nextDates(cycles ?? []), [cycles]);
	const [title, setTitle] = useState("");
	const [starts, setStarts] = useState<string | null>(null);
	const [ends, setEnds] = useState<string | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const [sending, setSending] = useState(false);
	const startsShown = starts ?? suggested?.starts ?? "";
	const endsShown = ends ?? suggested?.ends ?? "";
	const settle = useUnsaved(
		typedIn("New cycle", fieldsText({ Starts: starts ?? "", Ends: ends ?? "", Name: title })),
	);

	const submit = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (sending) return;
		if (startsShown === "" || endsShown === "") {
			setProblem("Give the cycle the day it starts and the day it ends.");
			return;
		}
		setSending(true);
		setProblem(null);
		const wanted = title.trim();
		const outcome = await createCycle(project.uid, {
			starts: startsShown,
			ends: endsShown,
			...(wanted === "" ? {} : { title: wanted }),
		});
		setSending(false);
		if (!outcome.ok) {
			setProblem(outcome.error.message);
			return;
		}
		await queryClient.invalidateQueries({ queryKey: ["project", project.uid] });
		settle();
		onDone();
		const created = cycleRef(outcome.value.cycle);
		if (created !== null) {
			await router.navigate({
				to: "/projects/$ref/cycles/$cycle",
				params: { ref: projectRef(project), cycle: created },
			});
		}
	};

	return (
		<form
			noValidate
			onSubmit={(event) => void submit(event)}
			data-new-cycle-form=""
			className="flex flex-col gap-4"
		>
			<div className="flex gap-3">
				<div className="flex flex-col gap-1.5">
					<label htmlFor={`${id}-starts`} className="font-medium text-sm">
						Starts
					</label>
					<input
						id={`${id}-starts`}
						name="starts"
						type="date"
						value={startsShown}
						// biome-ignore lint/a11y/noAutofocus: the dialog's first field, opened by a person to type in it
						autoFocus
						aria-invalid={problem !== null || undefined}
						aria-describedby={`${id}-problem`}
						onChange={(event) => {
							setStarts(event.target.value);
							setProblem(null);
						}}
						className={cn(INPUT, "w-44 font-mono")}
					/>
				</div>
				<div className="flex flex-col gap-1.5">
					<label htmlFor={`${id}-ends`} className="font-medium text-sm">
						Ends
					</label>
					<input
						id={`${id}-ends`}
						name="ends"
						type="date"
						value={endsShown}
						aria-invalid={problem !== null || undefined}
						aria-describedby={`${id}-problem`}
						onChange={(event) => {
							setEnds(event.target.value);
							setProblem(null);
						}}
						className={cn(INPUT, "w-44 font-mono")}
					/>
				</div>
			</div>
			<p className="-mt-2 text-muted-foreground text-xs">
				{suggested === null
					? "Both days are in the cycle."
					: "Both days are in the cycle; filled in to follow the latest one."}
			</p>
			<div className="flex flex-col gap-1.5">
				<label htmlFor={`${id}-title`} className="font-medium text-sm">
					Name
				</label>
				<input
					id={`${id}-title`}
					name="title"
					value={title}
					autoComplete="off"
					placeholder="Optional"
					onChange={(event) => {
						setTitle(event.target.value);
						setProblem(null);
					}}
					className={INPUT}
				/>
			</div>
			<div id={`${id}-problem`}>
				{problem === null ? null : (
					<p role="alert" data-new-cycle-problem="" className="text-destructive text-sm">
						{problem}
					</p>
				)}
			</div>
			<div className="flex items-center justify-end gap-2">
				<Button variant="ghost" onClick={onDone}>
					Cancel
				</Button>
				<Button type="submit" disabled={sending} data-new-cycle-submit="">
					{sending ? "Creating…" : "Create cycle"}
				</Button>
			</div>
		</form>
	);
}
