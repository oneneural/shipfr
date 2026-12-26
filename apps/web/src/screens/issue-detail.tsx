import {
	BLOCKED_TYPE_LABEL,
	type Blocker,
	type ChildrenProgress,
	type ClaimView,
	type IssueComments as Comments,
	CRITERIA_SECTION_LABEL,
	CRITERIA_SECTIONS,
	type CycleLink,
	claimedPastDelegate,
	type IssueDetail as Detail,
	type EpicLink,
	type IssueGitLinks as GitLinks,
	type IssueEvidence,
	type IssueSummary,
	type LinkDisclosure,
	type LinkedDocument,
	type MilestoneLink,
	type ReleaseLink,
	type IssueReviews as Reviews,
	type ShippedIn,
	type UnreadProject,
	type WorkflowState,
} from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, CalendarRange, FileText, Flag, Layers, Rocket, X } from "lucide-react";
import { type ReactElement, type ReactNode, useMemo, useState } from "react";
import {
	agentsQuery,
	cyclesQuery,
	epicsQuery,
	issueQuery,
	issuesQuery,
	projectsQuery,
	releasesQuery,
} from "../api.ts";
import { lastChangeBy } from "../changes.ts";
import { AgentWork } from "../components/agent-work.tsx";
import {
	AssigneePicker,
	ConflictView,
	CyclePicker,
	EditableTitle,
	EpicPicker,
	FieldNoticeView,
	LabelsPicker,
	PriorityPicker,
	ReleasePicker,
	StatusPicker,
} from "../components/edit-fields.tsx";
import { IssueComments } from "../components/issue-comments.tsx";
import { IssueEvidencePanel } from "../components/issue-evidence.tsx";
import { IssueGitLinks } from "../components/issue-git-links.tsx";
import {
	AddLink,
	type Linking,
	LinkNoticeView,
	linkRef,
	RemoveLink,
	useLinking,
} from "../components/issue-link-edit.tsx";
import { IssuePlanReview, PLAN_STATE_LABEL } from "../components/issue-plan.tsx";
import { IssueRequests } from "../components/issue-requests.tsx";
import { Markdown } from "../components/markdown.tsx";
import { OpenInButton } from "../components/open-in-button.tsx";
import { PriorityIcon, priorityText } from "../components/priority-icon.tsx";
import { Problems } from "../components/problems.tsx";
import { Progress } from "../components/progress.tsx";
import { StatusIcon } from "../components/status-icon.tsx";
import { Button } from "../components/ui/button.tsx";
import { Kbd } from "../components/ui/kbd.tsx";
import { controlsWritable, type IssueGate } from "../controls.ts";
import { bodyCriteria } from "../criteria.ts";
import { type CycleChoice, cycleChoices, datesText } from "../cycles.ts";
import { REFUSAL_TEXT } from "../docs.ts";
import { type IssueEdits, useIssueEdits } from "../editing.ts";
import {
	cycleUidOf,
	type EditField,
	epicUidOf,
	fieldValue,
	releaseUidOf,
	suggestions,
} from "../edits.ts";
import { type EpicChoice, epicChoices } from "../epics.ts";
import type { ImageSource } from "../images.ts";
import { useIssueRefs } from "../issue-refs.ts";
import { fileName, fullTime, holderVia, isFileRef, shortTime } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useNow } from "../lib/hooks.ts";
import {
	categoryOf,
	RELEASE_STATUS_LABEL,
	type ReleaseChoice,
	releaseChoices,
	shippedInText,
} from "../releases.ts";
import { ApiError, isArchived, isHiddenPath } from "../state.ts";
import { StatesContext, statusLabel, useStates, viewStates } from "../statuses.ts";
import { useTicking } from "../ticking.ts";

/** What a view shows of an issue: the full read once it arrives, the list's row meanwhile. */
export type Shown =
	| {
			readonly kind: "full";
			readonly issue: Detail;
			readonly blockers: readonly Blocker[];
			/** The issues whose `blocked_by` names this one: what it blocks (derived, never stored). */
			readonly blocks: readonly Blocker[];
			/** Its related issues (ADR 0031), whichever side holds the link. */
			readonly related: readonly Blocker[];
			/** The issue it duplicates; null when none. */
			readonly duplicateOf: Blocker | null;
			/** The issues that duplicate it (derived, never stored). */
			readonly duplicates: readonly Blocker[];
			/** Registered projects the read across projects couldn't use (ADR 0013). */
			readonly unread: readonly UnreadProject[];
			readonly claim: ClaimView | null;
			/** The issue's links to documents, each with whether it resolves (SHIP-13.4). */
			readonly documents: readonly LinkedDocument[];
			/** Its parent (ADR 0017); null for a top-level issue. */
			readonly parent: Blocker | null;
			/** The issues whose parent it is, by readable ID (derived, never stored), and how far they are. */
			readonly children: readonly Blocker[];
			readonly childrenProgress: ChildrenProgress | null;
			/** The milestone it is filed under; null when none. */
			readonly milestone: MilestoneLink | null;
			/** The epic it is in (ADR 0031); null when none. */
			readonly epic: EpicLink | null;
			/** The cycle it is in (ADR 0031); null when none. */
			readonly cycle: CycleLink | null;
			/** The release it is planned for (ADR 0031); null when none. */
			readonly release: ReleaseLink | null;
			/** Each release that shipped it (ADR 0031), whatever happened to it since; empty when none. */
			readonly shippedIn: readonly ShippedIn[];
			/** Its comments (ADR 0021): the count and the latest; null from a service older than v0.11. */
			readonly comments: Comments | null;
			/** Why its comments can't be read, when they can't. */
			readonly commentsUnreadable: string | undefined;
			/** Its plan's state and reviews (ADR 0026); null from a service older than v0.12, or when they can't be read. */
			readonly reviews: Reviews | null;
			/** Why its reviews can't be read, when they can't. */
			readonly reviewsUnreadable: string | undefined;
			/** Each acceptance criterion's evidence (ADR 0026); null from a service older than v0.12, or when it can't be read. */
			readonly evidence: IssueEvidence | null;
			/** Why its evidence can't be read, when it can't. */
			readonly evidenceUnreadable: string | undefined;
			/** Its Git links (ADR 0028); null from a service older than v0.12. */
			readonly gitLinks: GitLinks | null;
	  }
	| { readonly kind: "summary"; readonly issue: IssueSummary };

/** What a view of one issue needs to draw it, whichever view it is (the pane or the full page). */
export interface ShownIssue {
	/** The full read, else the list's row, else nothing yet. */
	readonly shown: Shown | null;
	/** The issue is no longer there (deleted, renamed to another ID or moved). */
	readonly gone: boolean;
	/** Why it couldn't be read, when the read failed for another reason. */
	readonly error: string | null;
	/** What the issue goes by: its ID, else its file name. */
	readonly heading: string;
	/** The list's row is all there is (a file with no ID or UID, which `showIssue` can't address). */
	readonly final: boolean;
	/** The project's workflow states as the issue's read gave them, in workflow order; undefined until it arrives. */
	readonly states: readonly WorkflowState[] | undefined;
}

/**
 * Reads the issue a URL names and follows it live: an edit refetches it in place (`invalidationsFor`), and one that is
 * gone says so. The list's row shows meanwhile, so the view is never blank.
 */
export function useShownIssue(
	projectUid: string,
	issueRef: string,
	row: IssueSummary | undefined,
	listLoaded: boolean,
): ShownIssue {
	const byFile = isFileRef(issueRef);
	const query = useQuery({ ...issueQuery(projectUid, issueRef), enabled: !byFile });
	const gone =
		(byFile && listLoaded && row === undefined) ||
		(query.isError &&
			query.error instanceof ApiError &&
			query.error.error.code.startsWith("not_found"));
	const shown: Shown | null =
		!byFile && query.data !== undefined && !query.isError
			? {
					kind: "full",
					issue: query.data.issue,
					blockers: query.data.blockers,
					blocks: query.data.blocks,
					// Absent when empty, and from a service older than v0.13.
					related: query.data.related ?? [],
					duplicateOf: query.data.duplicate_of ?? null,
					duplicates: query.data.duplicates ?? [],
					unread: query.data.unread ?? [],
					claim: query.data.claim,
					documents: query.data.documents,
					// Absent only from a service older than v0.10.
					parent: query.data.parent ?? null,
					children: query.data.children ?? [],
					childrenProgress: query.data.children_progress ?? null,
					milestone: query.data.milestone ?? null,
					epic: query.data.epic ?? null,
					cycle: query.data.cycle ?? null,
					release: query.data.release ?? null,
					shippedIn: query.data.shipped_in ?? [],
					comments: query.data.comments ?? null,
					commentsUnreadable: query.data.comments_unreadable,
					reviews: query.data.reviews ?? null,
					reviewsUnreadable: query.data.reviews_unreadable,
					evidence: query.data.evidence ?? null,
					evidenceUnreadable: query.data.evidence_unreadable,
					gitLinks: query.data.git_links ?? null,
				}
			: row === undefined
				? null
				: { kind: "summary", issue: row };
	// A file with no ID or UID goes by its file name (its URL says `file:<name>`).
	const heading =
		shown?.issue.id ??
		(shown === null ? issueRef.replace(/^file:/, "") : fileName(shown.issue.file));
	const error = query.isError && !byFile && !gone ? query.error.message : null;
	return { shown, gone, error, heading, final: byFile, states: query.data?.states };
}

/**
 * The states an issue's view draws statuses by: the issue read's own, once it has some, else those around it (the
 * project's list, or the presets').
 */
export function IssueStates({
	states,
	children,
}: {
	states: readonly WorkflowState[] | undefined;
	children: ReactNode;
}): ReactElement {
	const around = useStates();
	const value = states === undefined || states.length === 0 ? around : viewStates(states);
	return <StatesContext.Provider value={value}>{children}</StatesContext.Provider>;
}

/** Editing the shown issue in place (ADR 0020), with what its pickers suggest; null while it can't be edited. */
export interface Editing extends IssueEdits {
	readonly assignees: readonly string[];
	readonly delegates: readonly string[];
	readonly labels: readonly string[];
	/** The project's epics the Epic picker offers (ADR 0031). */
	readonly epics: readonly EpicChoice[];
	/** The project's cycles the Cycle picker offers (ADR 0031), current first. */
	readonly cycles: readonly CycleChoice[];
	/** The project's releases the Release picker offers (ADR 0031): only planned ones can be picked. */
	readonly releases: readonly ReleaseChoice[];
	/** Related issues and the duplicate (ADR 0031). */
	readonly linking: Linking;
}

/**
 * The shown issue's editing: open once it has an ID or UID, a revision, and a valid file (a read-only or invalid file
 * is never written). The pickers suggest the values the project's issues use, and the agent profiles' names.
 */
export function useEditing(
	projectUid: string,
	issueRef: string,
	shown: Shown | null,
	final: boolean,
): Editing | null {
	const edits = useIssueEdits(projectUid, issueRef);
	const linking = useLinking(projectUid, issueRef);
	const issues = useQuery(issuesQuery(projectUid)).data?.issues;
	const agents = useQuery(agentsQuery).data?.agents;
	const epicList = useQuery(epicsQuery(projectUid)).data?.epics;
	const epics = useMemo(() => epicChoices(epicList ?? []), [epicList]);
	const cycleList = useQuery(cyclesQuery(projectUid)).data?.cycles;
	const cycles = useMemo(() => cycleChoices(cycleList ?? []), [cycleList]);
	const releaseList = useQuery(releasesQuery(projectUid)).data?.releases;
	const releases = useMemo(() => releaseChoices(releaseList ?? []), [releaseList]);
	// An archived project's issues are read, never written (ADR 0013).
	const archived = useQuery(projectsQuery).data?.projects.some(
		(project) => project.uid === projectUid && isArchived(project),
	);
	const issue = shown?.issue;
	const assignees = useMemo(
		() =>
			suggestions(
				issues ?? [],
				"assignee",
				(agents ?? []).map((agent) => agent.name),
				[],
			),
		[issues, agents],
	);
	const delegates = useMemo(
		() =>
			suggestions(
				issues ?? [],
				"delegate",
				(agents ?? []).map((agent) => agent.name),
				[],
			),
		[issues, agents],
	);
	const labels = useMemo(
		() => suggestions(issues ?? [], "labels", [], issue?.labels ?? []),
		[issues, issue?.labels],
	);
	const editable =
		!final &&
		issue !== undefined &&
		issue.valid &&
		issue.revision !== null &&
		(issue.id ?? issue.uid) !== null &&
		archived !== true;
	return editable
		? { ...edits, assignees, delegates, labels, epics, cycles, releases, linking }
		: null;
}

/** Under an edited field: why its last edit didn't land, or its conflict to settle. */
export function FieldExtras({
	editing,
	field,
	issue,
}: {
	editing: Editing | null;
	field: EditField;
	issue: IssueSummary;
}): ReactElement | null {
	const states = useStates();
	if (editing === null) return null;
	if (editing.conflict?.field === field) {
		return (
			<ConflictView
				conflict={editing.conflict}
				theirs={fieldValue(issue, field)}
				by={lastChangeBy(issue.uid)}
				states={states}
				onKeepMine={editing.keepMine}
				onTakeTheirs={editing.takeTheirs}
			/>
		);
	}
	if (editing.notice?.field === field) {
		return <FieldNoticeView notice={editing.notice} onDismiss={editing.dismiss} />;
	}
	return null;
}

/** The pane's and the page's words for an issue that is gone. */
export function goneText(heading: string, projectName: string): string {
	return `${heading} is no longer in ${projectName}: it was deleted, renamed to another ID or moved.`;
}

/**
 * Wireframe 01's right panel: the ID and Close, the title, then the body (rendered Markdown) beside the properties
 * rail. It follows the issue live: an edit refetches it in place, and one that is gone says so.
 */
export function IssueDetailPanel({
	projectUid,
	project,
	projectName,
	issueRef,
	row,
	listLoaded,
	onClose,
}: {
	projectUid: string;
	/** The project's ref in URLs. */
	project: string;
	projectName: string;
	/** The issue as the URL names it. */
	issueRef: string;
	/** The list's row for it, when the list has one. */
	row: IssueSummary | undefined;
	listLoaded: boolean;
	onClose: () => void;
}): ReactElement {
	const { shown, gone, error, heading, final, states } = useShownIssue(
		projectUid,
		issueRef,
		row,
		listLoaded,
	);

	return (
		<IssueStates states={states}>
			<div data-open-issue="" className="flex h-full min-h-0 flex-col">
				<div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b px-5">
					<span className="truncate font-mono text-[13px]">{heading}</span>
					<div className="flex shrink-0 items-center gap-2">
						{shown?.issue.id == null || gone ? null : (
							<OpenInButton project={project} issue={issueRef} name={heading} />
						)}
						<Button
							variant="outline"
							size="sm"
							onClick={onClose}
							aria-label="Close the issue (Escape)"
						>
							Close
							<Kbd>Esc</Kbd>
						</Button>
					</div>
				</div>
				<div className="@container min-h-0 flex-1 overflow-y-auto">
					{gone ? (
						<p className="px-5 py-6 text-muted-foreground">{goneText(heading, projectName)}</p>
					) : error !== null ? (
						<div role="alert" className="px-5 py-6">
							<p className="font-medium">ShipFR couldn't read {heading}.</p>
							<p className="text-muted-foreground">{error}</p>
						</div>
					) : shown === null ? null : (
						<Content
							shown={shown}
							project={project}
							final={final}
							projectUid={projectUid}
							issueRef={issueRef}
						/>
					)}
				</div>
			</div>
		</IssueStates>
	);
}

/** `final`: the list's row is all there is (a file with no ID or UID, which `showIssue` can't address). */
function Content({
	shown,
	project,
	final,
	projectUid,
	issueRef,
}: {
	shown: Shown;
	project: string;
	final: boolean;
	projectUid: string;
	issueRef: string;
}): ReactElement {
	const { issue } = shown;
	const editing = useEditing(projectUid, issueRef, shown, final);
	return (
		<article className="flex flex-col animate-in fade-in [animation-duration:150ms]">
			<div className="border-b px-5 pt-5 pb-4">
				{editing !== null && issue.title !== null ? (
					<EditableTitle
						as="h2"
						value={issue.title}
						onSave={(title, seen) => editing.edit("title", title, seen)}
						className="font-semibold text-xl"
					/>
				) : (
					<h2
						className={cn("font-semibold text-xl", issue.title === null && "text-muted-foreground")}
					>
						{issue.title ?? fileName(issue.file)}
					</h2>
				)}
				<FieldExtras editing={editing} field="title" issue={issue} />
			</div>
			<div className="grid grid-cols-1 @min-[520px]:grid-cols-[minmax(0,1fr)_196px]">
				<div className="order-2 flex min-w-0 flex-col gap-4 px-5 py-5 @min-[520px]:order-1">
					<IssueBody
						shown={shown}
						final={final}
						projectUid={projectUid}
						project={project}
						issueRef={issueRef}
					/>
				</div>
				<Properties
					shown={shown}
					project={project}
					editing={editing}
					className="order-1 grid grid-cols-2 gap-x-6 border-b px-5 py-3 @min-[520px]:order-2 @min-[520px]:flex @min-[520px]:flex-col @min-[520px]:border-b-0 @min-[520px]:border-l @min-[520px]:px-4 @min-[520px]:py-5"
				/>
			</div>
		</article>
	);
}

/**
 * The issue's problems, then its body rendered as Markdown, or why there is none to show yet. Its acceptance criteria
 * and Definition of Done show in place, as core read them (ADR 0012): each item with its box, ID and removed state.
 * Every task-list box ticks (SHIP-271.8), and a refused tick says why above the body.
 */
export function IssueBody({
	shown,
	final,
	projectUid,
	project,
	issueRef,
}: {
	shown: Shown;
	final: boolean;
	projectUid: string;
	/** The project's ref in URLs. */
	project: string;
	/** The issue as the URL names it: the key its read is cached under. */
	issueRef: string;
}): ReactElement {
	const full = shown.kind === "full" ? shown.issue : null;
	const criteria = useMemo(
		() => (full === null ? null : bodyCriteria(full.criteria, full.body_line)),
		[full],
	);
	const { ticking, notice, dismiss } = useTicking(
		projectUid,
		issueRef,
		full?.revision == null ? null : full.body_line,
	);
	const issueRefs = useIssueRefs(full?.body ?? "", projectUid);
	// A review is a write (ADR 0026): an archived project's issues are read, never written (ADR 0013).
	const listed = useQuery(projectsQuery).data?.projects.find(
		(project) => project.uid === projectUid,
	);
	const writable = (listed === undefined || !isArchived(listed)) && full !== null && full.valid;
	// A request's answer or withdrawal also needs a project ShipFR writes (as the inbox): not a read-only one.
	const requestsWritable = writable && listed?.state === "ok";
	// A cancel or retry (ADR 0030): the palette's check, and what a retry waits on in the issue.
	const states = useStates();
	const controlsWrite = controlsWritable(listed, full?.valid === true);
	const gate: IssueGate | null =
		full === null || shown.kind !== "full"
			? null
			: {
					category: states.find((state) => state.slug === full.status)?.category ?? null,
					blocked: full.blocked,
					claim: shown.claim,
				};
	// An issue body's images resolve against the project root (SHIP-305.3).
	const images = useMemo((): ImageSource => ({ projectUid }), [projectUid]);
	return (
		<>
			<Problems diagnostics={shown.issue.diagnostics} />
			{notice === null ? null : (
				<div
					role="status"
					data-tick-notice={notice.kind}
					className="flex items-start gap-2 rounded-sm border px-3 py-2 text-sm animate-in fade-in [animation-duration:150ms]"
				>
					<AlertTriangle
						className={cn(
							"mt-0.5 size-4 shrink-0",
							notice.kind === "failed" ? "text-destructive" : "text-muted-foreground",
						)}
						strokeWidth={1.5}
						aria-hidden="true"
					/>
					<span className="min-w-0 flex-1">{notice.message}</span>
					<button
						type="button"
						onClick={dismiss}
						aria-label="Dismiss"
						className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid"
					>
						<X className="size-4" strokeWidth={1.5} aria-hidden="true" />
					</button>
				</div>
			)}
			{shown.kind === "summary" && final ? (
				<p className="text-muted-foreground">
					The body shows here once the file has an ID and its frontmatter reads.
				</p>
			) : shown.kind === "summary" ? (
				<div className="flex flex-col gap-2" aria-hidden="true">
					<span className="h-3 w-3/4 rounded-sm bg-muted" />
					<span className="h-3 w-1/2 rounded-sm bg-muted" />
				</div>
			) : shown.issue.body === null ? (
				<p className="text-muted-foreground">The body can't be read until the file is fixed.</p>
			) : shown.issue.body.trim() === "" ? (
				<p className="text-muted-foreground">No description.</p>
			) : (
				<Markdown
					text={shown.issue.body}
					criteria={criteria}
					issueRefs={issueRefs}
					images={images}
					{...(ticking === undefined ? {} : { ticking })}
				/>
			)}
			{shown.kind === "full" ? (
				<AgentWork
					projectUid={projectUid}
					project={project}
					issueRef={issueRef}
					writable={controlsWrite}
					issue={gate}
				/>
			) : null}
			{shown.kind === "full" ? (
				<IssueRequests projectUid={projectUid} issueRef={issueRef} writable={requestsWritable} />
			) : null}
			{shown.kind === "full" && shown.children.length > 0 ? (
				<SubIssues issues={shown.children} progress={shown.childrenProgress} project={project} />
			) : null}
			{shown.kind === "full" &&
			full?.plan !== undefined &&
			(shown.reviews !== null || shown.reviewsUnreadable !== undefined) ? (
				<IssuePlanReview
					projectUid={projectUid}
					issueRef={issueRef}
					plan={full.plan}
					reviews={shown.reviews ?? { state: "no_plan", reviews: [] }}
					unreadable={shown.reviewsUnreadable}
					writable={writable}
				/>
			) : null}
			{/* Evidence (ADR 0026) when the issue has acceptance criteria or records, or they can't be read. */}
			{shown.kind === "full" &&
			((shown.evidence !== null &&
				(shown.evidence.criteria.length > 0 || shown.evidence.records.length > 0)) ||
				shown.evidenceUnreadable !== undefined) ? (
				<IssueEvidencePanel
					projectUid={projectUid}
					issueRef={issueRef}
					evidence={shown.evidence ?? { criteria: [], records: [] }}
					plan={full?.plan?.revision ?? null}
					unreadable={shown.evidenceUnreadable}
					writable={writable}
				/>
			) : null}
			{shown.kind === "full" && shown.gitLinks !== null ? (
				<IssueGitLinks
					projectUid={projectUid}
					issueRef={issueRef}
					issueId={shown.issue.id ?? issueRef}
					links={shown.gitLinks}
					writable={writable}
				/>
			) : null}
			{shown.kind === "full" && shown.comments !== null ? (
				<IssueComments
					projectUid={projectUid}
					issueRef={issueRef}
					issueId={shown.issue.id}
					comments={shown.comments}
					unreadable={shown.commentsUnreadable}
				/>
			) : null}
		</>
	);
}

/**
 * The issue's children (ADR 0017), under its body as Linear shows sub-issues: how many are done, then each with its
 * state's icon, ID and title, opening it, and its state's label. A child is derived from its own `parent_uid`.
 */
function SubIssues({
	issues,
	progress,
	project,
}: {
	issues: readonly Blocker[];
	progress: ChildrenProgress | null;
	project: string;
}): ReactElement {
	const states = useStates();
	return (
		<section aria-labelledby="sub-issues" data-sub-issues="" className="mt-4 flex flex-col gap-1">
			<h2 id="sub-issues" className="flex h-8 items-center gap-2 border-b font-medium text-sm">
				Sub-issues
				{progress === null || progress.total === 0 ? null : (
					<Progress
						checked={progress.done}
						total={progress.total}
						label={`${progress.done} of ${progress.total} done`}
					/>
				)}
			</h2>
			<ul className="flex flex-col">
				{issues.map((child) => (
					<li key={child.uid} data-sub-issue={child.id ?? child.uid}>
						{child.resolved && child.id !== null ? (
							<Link
								to="/projects/$ref/issues/$issue"
								search
								params={{ ref: project, issue: child.id }}
								className="grid h-9 grid-cols-[16px_auto_minmax(0,1fr)_auto] items-center gap-x-3 rounded-sm px-2 text-sm transition-colors duration-100 ease-out hover:bg-muted/70"
							>
								<StatusIcon status={child.status} />
								<span className="font-mono text-[13px] text-muted-foreground">{child.id}</span>
								<span className={cn("truncate", child.title === null && "text-muted-foreground")}>
									{child.title ?? "Untitled"}
								</span>
								<span className="text-muted-foreground text-xs">
									{child.status === null ? "No status" : statusLabel(child.status, states)}
								</span>
							</Link>
						) : (
							<span className="flex h-9 items-center px-2 text-muted-foreground" title={child.uid}>
								Not in this project
							</span>
						)}
					</li>
				))}
			</ul>
		</section>
	);
}

/**
 * The properties rail of wireframes 01 and 03, minus what has no feature yet (branch). Each
 * view lays it out (`className`): a column beside the body, or a compact grid above it.
 */
export function Properties({
	shown,
	project,
	editing = null,
	className,
}: {
	shown: Shown;
	project: string;
	/** Editing in place (ADR 0020); without it, the properties only read. */
	editing?: Editing | null;
	className: string;
}): ReactElement {
	const { issue } = shown;
	const full = shown.kind === "full" ? shown.issue : null;
	const planState = shown.kind === "full" ? shown.reviews?.state : undefined;
	const states = useStates();
	return (
		<dl className={className}>
			<Property label="Status">
				{editing === null ? (
					<span className="flex items-center gap-1.5">
						<StatusIcon status={issue.status} />
						{issue.status === null ? "None" : statusLabel(issue.status, states)}
					</span>
				) : (
					<StatusPicker
						status={issue.status}
						states={states}
						onPick={(status, seen) => editing.edit("status", status, seen)}
					/>
				)}
				<FieldExtras editing={editing} field="status" issue={issue} />
			</Property>
			{shown.kind === "full" && shown.parent !== null ? (
				<Property label="Parent">
					<IssueLinks issues={[shown.parent]} project={project} kind="parent" />
				</Property>
			) : null}
			{issue.blocked ? (
				// ADR 0012: the type, note, next action and who acts next; none of them mean anything while not blocked.
				<>
					<Property label="Blocked">
						<span className="flex flex-col gap-0.5">
							<span className="text-destructive">
								{issue.blocked_type === null
									? "Type unspecified"
									: BLOCKED_TYPE_LABEL[issue.blocked_type]}
							</span>
							{issue.blocked_reason === null ? null : (
								<span className="break-words">{issue.blocked_reason}</span>
							)}
						</span>
					</Property>
					{issue.blocked_next_action === null ? null : (
						<Property label="Next action">
							<span className="break-words">{issue.blocked_next_action}</span>
						</Property>
					)}
					{issue.blocked_owner === null ? null : (
						<Property label="Next by">{issue.blocked_owner}</Property>
					)}
				</>
			) : null}
			{CRITERIA_SECTIONS.map((section) => {
				const progress = issue.criteria_progress?.[section];
				if (progress === undefined || progress.total === 0) return null;
				return (
					<Property key={section} label={CRITERIA_SECTION_LABEL[section]}>
						<span data-progress={section} className="flex items-center gap-2">
							<Progress
								checked={progress.checked}
								total={progress.total}
								label={`${progress.checked} of ${progress.total} checked`}
								className="text-sm"
							/>
							{progress.checked === progress.total ? (
								<span className="text-muted-foreground text-xs">All checked</span>
							) : null}
						</span>
					</Property>
				);
			})}
			{full?.plan === undefined ? null : (
				// The plan's revision (ADR 0026): what an approval names, so a person sees when the plan changed.
				<Property label="Plan">
					{full.plan === null ? (
						<span className="text-muted-foreground">No plan</span>
					) : (
						<span className="flex flex-wrap items-baseline gap-x-2">
							<span
								data-plan-revision={full.plan.revision}
								className="font-mono text-[12px] text-muted-foreground"
								title={`${full.plan.revision}, the revision of the ${full.plan.section} section (line ${full.plan.line})`}
							>
								{full.plan.revision.replace(/^sha256:/, "").slice(0, 12)}
							</span>
							{planState === undefined ? null : (
								<span data-plan-property-state={planState}>{PLAN_STATE_LABEL[planState]}</span>
							)}
						</span>
					)}
				</Property>
			)}
			<Property label="Priority">
				{editing === null ? (
					<span className="flex items-center gap-1.5">
						<PriorityIcon priority={issue.priority} />
						{priorityText(issue.priority)}
					</span>
				) : (
					<PriorityPicker
						priority={issue.priority}
						onPick={(priority, seen) => editing.edit("priority", priority, seen)}
					/>
				)}
				<FieldExtras editing={editing} field="priority" issue={issue} />
			</Property>
			<Property label="Assignee">
				{editing === null ? (
					(issue.assignee ?? <span className="text-muted-foreground">Unassigned</span>)
				) : (
					<AssigneePicker
						assignee={issue.assignee}
						suggestions={editing.assignees}
						onPick={(assignee, seen) => editing.edit("assignee", assignee, seen)}
					/>
				)}
				<FieldExtras editing={editing} field="assignee" issue={issue} />
			</Property>
			<Property label="Delegate">
				{editing === null ? (
					(issue.delegate ?? <span className="text-muted-foreground">No delegate</span>)
				) : (
					<AssigneePicker
						field="delegate"
						assignee={issue.delegate}
						suggestions={editing.delegates}
						onPick={(delegate, seen) => editing.edit("delegate", delegate, seen)}
					/>
				)}
				<FieldExtras editing={editing} field="delegate" issue={issue} />
			</Property>
			{shown.kind === "full" && shown.claim !== null ? (
				<ClaimedBy claim={shown.claim} delegate={issue.delegate} />
			) : null}
			{shown.kind === "full" && shown.milestone !== null ? (
				<Property label="Milestone">
					<MilestoneRow milestone={shown.milestone} project={project} />
				</Property>
			) : null}
			{/* A project without epics shows no Epic property, as before them (ADR 0031). */}
			{editing !== null && (editing.epics.length > 0 || epicUidOf(issue) !== null) ? (
				<Property label="Epic">
					<EpicPicker
						epicUid={epicUidOf(issue)}
						epics={editing.epics}
						onPick={(epic, seen) => editing.edit("epic", epic, seen)}
					/>
					{shown.kind === "full" &&
					shown.epic !== null &&
					shown.epic.resolved &&
					shown.epic.id !== null &&
					shown.epic.uid === epicUidOf(issue) ? (
						<Link
							to="/projects/$ref/epics/$epic"
							params={{ ref: project, epic: shown.epic.id }}
							data-epic-link={shown.epic.id}
							className="inline-flex h-6 items-center text-muted-foreground text-xs underline-offset-4 hover:text-foreground hover:underline"
						>
							Open {shown.epic.id}
						</Link>
					) : null}
					<FieldExtras editing={editing} field="epic" issue={issue} />
				</Property>
			) : editing === null && shown.kind === "full" && shown.epic !== null ? (
				<Property label="Epic">
					<EpicRow epic={shown.epic} project={project} />
				</Property>
			) : null}
			{/* Cycles are optional: a project without one shows no Cycle property (ADR 0031). */}
			{editing !== null && (editing.cycles.length > 0 || cycleUidOf(issue) !== null) ? (
				<Property label="Cycle">
					<CyclePicker
						cycleUid={cycleUidOf(issue)}
						cycles={editing.cycles}
						onPick={(cycle, seen) => editing.edit("cycle", cycle, seen)}
					/>
					{shown.kind === "full" &&
					shown.cycle !== null &&
					shown.cycle.resolved &&
					shown.cycle.id !== null &&
					shown.cycle.uid === cycleUidOf(issue) ? (
						<Link
							to="/projects/$ref/cycles/$cycle"
							params={{ ref: project, cycle: shown.cycle.uid }}
							data-cycle-link={shown.cycle.id}
							className="inline-flex h-6 items-center text-muted-foreground text-xs underline-offset-4 hover:text-foreground hover:underline"
						>
							Open {shown.cycle.id}
						</Link>
					) : null}
					<FieldExtras editing={editing} field="cycle" issue={issue} />
				</Property>
			) : editing === null && shown.kind === "full" && shown.cycle !== null ? (
				<Property label="Cycle">
					<CycleRow cycle={shown.cycle} project={project} />
				</Property>
			) : null}
			{/* Releases are optional: a project without one shows no Release property (ADR 0031). */}
			{editing !== null && (editing.releases.length > 0 || releaseUidOf(issue) !== null) ? (
				<Property label="Release">
					<ReleasePicker
						releaseUid={releaseUidOf(issue)}
						releases={editing.releases}
						onPick={(release, seen) => editing.edit("release", release, seen)}
					/>
					{shown.kind === "full" &&
					shown.release !== null &&
					shown.release.resolved &&
					shown.release.id !== null &&
					shown.release.uid === releaseUidOf(issue) ? (
						<Link
							to="/projects/$ref/releases/$release"
							params={{ ref: project, release: shown.release.uid }}
							data-release-link={shown.release.id}
							className="inline-flex h-6 items-center text-muted-foreground text-xs underline-offset-4 hover:text-foreground hover:underline"
						>
							Open {shown.release.version ?? shown.release.id}
						</Link>
					) : null}
					<FieldExtras editing={editing} field="release" issue={issue} />
				</Property>
			) : editing === null && shown.kind === "full" && shown.release !== null ? (
				<Property label="Release">
					<ReleaseRow release={shown.release} project={project} />
				</Property>
			) : null}
			{shown.kind === "full" && shown.shippedIn.length > 0 ? (
				<Property label="Shipped">
					<ul className="flex flex-col gap-1">
						{shown.shippedIn.map((entry) => (
							<li key={entry.uid}>
								<Link
									to="/projects/$ref/releases/$release"
									params={{ ref: project, release: entry.uid }}
									data-shipped-in={entry.id ?? entry.uid}
									className="flex min-w-0 items-start gap-1.5 underline-offset-4 hover:underline"
								>
									<Rocket
										className={cn(
											"mt-0.5 size-3.5 shrink-0",
											entry.status === "rolled_back"
												? "text-status-progress"
												: "text-muted-foreground",
										)}
										strokeWidth={1.5}
										aria-hidden="true"
									/>
									<span className="min-w-0 break-words">
										{shippedInText(entry, categoryOf(issue.status, states))}
									</span>
								</Link>
							</li>
						))}
					</ul>
				</Property>
			) : null}
			<Property label="Labels">
				{editing !== null ? (
					<LabelsPicker
						labels={issue.labels}
						suggestions={editing.labels}
						onChange={(labels, seen) => editing.edit("labels", labels, seen)}
					/>
				) : issue.labels.length === 0 ? (
					<span className="text-muted-foreground">None</span>
				) : (
					<span className="flex flex-wrap gap-1">
						{issue.labels.map((label) => (
							<span
								key={label}
								className="rounded-sm border px-1.5 text-muted-foreground text-xs leading-5"
							>
								{label}
							</span>
						))}
					</span>
				)}
				<FieldExtras editing={editing} field="labels" issue={issue} />
			</Property>
			{full?.estimate ? (
				<Property label="Estimate">
					{full.estimate.value} {full.estimate.unit}
				</Property>
			) : null}
			{full?.due ? (
				<Property label="Due">
					<span className="font-mono text-[13px]">{full.due}</span>
				</Property>
			) : null}
			{shown.kind === "full" && shown.blockers.length > 0 ? (
				<Property label="Waits on">
					<IssueLinks issues={shown.blockers} project={project} kind="blocked-by" />
				</Property>
			) : null}
			{shown.kind === "full" && shown.blocks.length > 0 ? (
				<Property label="Blocks">
					<IssueLinks issues={shown.blocks} project={project} kind="blocks" />
				</Property>
			) : null}
			{shown.kind === "full" ? (
				<LinkProperties shown={shown} project={project} editing={editing} />
			) : null}
			{shown.kind === "full" && shown.unread.length > 0 ? (
				<Property label="Not read">
					<ul data-unread-projects="" className="flex flex-col gap-1">
						{shown.unread.map((u) => (
							<li
								key={u.uid}
								className="flex min-w-0 items-center gap-1.5 text-muted-foreground"
								title={isHiddenPath(u.path) ? u.message : `${u.path}: ${u.message}`}
							>
								<AlertTriangle
									className="size-3.5 shrink-0 text-status-progress"
									strokeWidth={1.5}
									aria-hidden="true"
								/>
								<span className="truncate">
									{u.key ?? (isHiddenPath(u.path) ? u.uid : u.path)} is unavailable, so what waits
									on this issue there isn't known
								</span>
							</li>
						))}
					</ul>
				</Property>
			) : null}
			{shown.kind === "full" ? (
				<Property label="Linked docs">
					{shown.documents.length === 0 ? (
						<span className="text-muted-foreground">None</span>
					) : (
						<ul className="flex flex-col gap-1">
							{shown.documents.map((document) => (
								<LinkedDocRow key={document.path} document={document} project={project} />
							))}
						</ul>
					)}
				</Property>
			) : null}
			{full?.created_at ? (
				<Property label="Created">
					<time dateTime={full.created_at}>{fullTime(full.created_at)}</time>
				</Property>
			) : null}
			{issue.updated_at === null ? null : (
				<Property label="Updated">
					<time dateTime={issue.updated_at} title="When the file last changed on this machine">
						{fullTime(issue.updated_at)}
					</time>
				</Property>
			)}
			<Property label="File">
				<span className="flex flex-col font-mono text-[12px] text-muted-foreground">
					<span className="break-all">{fileName(issue.file)}</span>
					{issue.revision === null ? null : (
						<span title={issue.revision}>
							{issue.revision.replace(/^sha256:/, "").slice(0, 12)}
						</span>
					)}
				</span>
			</Property>
		</dl>
	);
}

/**
 * Its related issues, the issue it duplicates and those that duplicate it (ADR 0031), each link shown whichever side
 * holds it. Editing, related issues are added and removed here and the duplicate set or cleared; marking a duplicate
 * moves an open issue to the workflow's first canceled state unless Keep status is on.
 */
function LinkProperties({
	shown,
	project,
	editing,
}: {
	shown: Extract<Shown, { kind: "full" }>;
	project: string;
	editing: Editing | null;
}): ReactElement {
	const [keepStatus, setKeepStatus] = useState(false);
	const linking = editing?.linking ?? null;
	return (
		<>
			{shown.related.length > 0 || linking !== null ? (
				<Property label="Related">
					{shown.related.length > 0 ? (
						<IssueLinks
							issues={shown.related}
							project={project}
							kind="related"
							onRemove={
								linking === null
									? undefined
									: (b) => linking.link({ kind: "unrelate", ref: linkRef(b) })
							}
						/>
					) : null}
					{linking === null ? null : (
						<AddLink
							label="Relate to an issue"
							placeholder="Add an issue ID…"
							onAdd={(ref) => linking.link({ kind: "relate", ref })}
						/>
					)}
				</Property>
			) : null}
			{shown.duplicateOf !== null || linking !== null ? (
				<Property label="Duplicate of">
					{shown.duplicateOf !== null ? (
						<IssueLinks
							issues={[shown.duplicateOf]}
							project={project}
							kind="duplicate-of"
							onRemove={
								linking === null ? undefined : () => linking.link({ kind: "duplicate", ref: null })
							}
						/>
					) : linking === null ? null : (
						<>
							<AddLink
								label="Mark a duplicate of"
								placeholder="Duplicate of issue ID…"
								onAdd={(ref) => linking.link({ kind: "duplicate", ref, keepStatus })}
							/>
							<label className="mt-1 flex items-center gap-1.5 text-muted-foreground text-xs">
								<input
									type="checkbox"
									data-keep-status=""
									checked={keepStatus}
									onChange={(event) => setKeepStatus(event.target.checked)}
								/>
								Keep status
							</label>
						</>
					)}
				</Property>
			) : null}
			{shown.duplicates.length > 0 ? (
				<Property label="Duplicates">
					<IssueLinks issues={shown.duplicates} project={project} kind="duplicates" />
				</Property>
			) : null}
			{linking?.notice == null ? null : (
				<LinkNoticeView notice={linking.notice} onDismiss={linking.dismiss} />
			)}
		</>
	);
}

/**
 * Issues the open one waits on (`blocked-by`), blocks (`blocks`), is related to or duplicates (ADR 0031): each with its
 * state's icon, its ID opening it, and its state's label; an entry that names no issue in the project is said so,
 * muted. With `onRemove`, each has a button that removes its link.
 */
function IssueLinks({
	issues,
	project,
	kind,
	onRemove,
}: {
	issues: readonly Blocker[];
	project: string;
	kind: "blocked-by" | "blocks" | "parent" | "related" | "duplicate-of" | "duplicates";
	onRemove?: ((issue: Blocker) => void) | undefined;
}): ReactElement {
	const states = useStates();
	return (
		<ul data-issue-links={kind} className="flex flex-col gap-1">
			{issues.map((b) => (
				<li
					key={`${b.project_uid ?? ""}/${b.uid}`}
					className="flex min-w-0 flex-wrap items-center gap-x-1.5"
				>
					{b.project_uid !== undefined ? (
						<CrossLink issue={b} />
					) : b.resolved && b.id !== null ? (
						<>
							<StatusIcon status={b.status} />
							<Link
								to="/projects/$ref/issues/$issue"
								search
								params={{ ref: project, issue: b.id }}
								className="font-mono text-[13px] underline-offset-4 hover:underline"
								title={b.title ?? undefined}
							>
								{b.id}
							</Link>
							<span className="truncate text-muted-foreground text-xs">
								{b.status === null ? "No status" : statusLabel(b.status, states)}
							</span>
							{kind === "parent" && b.title !== null ? (
								// The parent is one issue: its title says what the work belongs to.
								<span className="w-full break-words pl-5 text-[13px]">{b.title}</span>
							) : null}
						</>
					) : (
						<span className="truncate text-muted-foreground" title={b.uid}>
							Not in this project
						</span>
					)}
					{onRemove === undefined ? null : (
						<RemoveLink label={`Remove ${b.id ?? b.uid}`} onRemove={() => onRemove(b)} />
					)}
				</li>
			))}
		</ul>
	);
}

/** What a disclosure says about another project's issue (ADR 0013), as a badge. */
const DISCLOSURE_TEXT: Readonly<Record<LinkDisclosure, string>> = {
	archived: "Archived project",
	unavailable: "Project unavailable",
	not_registered: "Project not registered",
	unresolved: "Not found",
};

/**
 * An issue in another project (ADR 0013): its project's key, its ID opening it there, and its state's label in that
 * project's workflow; a badge says what can't be used, and an open one counts as not done.
 */
function CrossLink({ issue: b }: { issue: Blocker }): ReactElement {
	const key = b.project_key ?? null;
	const where = b.project_name ?? key ?? b.project_uid ?? "";
	const disclosure = b.disclosure ?? null;
	return (
		<span
			data-cross-project={key ?? b.project_uid}
			className="flex min-w-0 flex-wrap items-center gap-x-1.5"
		>
			<span
				className="rounded-sm border border-border px-1 font-mono text-[11px] text-muted-foreground leading-4"
				title={where}
			>
				{key ?? "Other project"}
			</span>
			{b.resolved && b.id !== null && b.project_uid !== undefined ? (
				<>
					<Link
						to="/projects/$ref/issues/$issue"
						search
						params={{ ref: b.project_uid, issue: b.id }}
						className="font-mono text-[13px] underline-offset-4 hover:underline"
						title={b.title === null ? where : `${b.title} (${where})`}
					>
						{b.id}
					</Link>
					<span className="truncate text-muted-foreground text-xs">
						{b.status_label ?? b.status ?? "No status"}
					</span>
				</>
			) : (
				<span
					className="truncate font-mono text-[12px] text-muted-foreground"
					title={b.project_uid}
				>
					{b.uid}
				</span>
			)}
			{disclosure === null ? null : (
				<span
					data-disclosure={disclosure}
					className={cn(
						"inline-flex shrink-0 items-center gap-1 rounded-sm border px-1.5 text-xs leading-5",
						disclosure === "archived"
							? "border-border text-muted-foreground"
							: "border-status-progress/50 text-foreground",
					)}
					title={disclosure === "archived" ? undefined : "Counts as not done"}
				>
					{disclosure === "archived" ? null : (
						<AlertTriangle
							className="size-3 shrink-0 text-status-progress"
							strokeWidth={1.5}
							aria-hidden="true"
						/>
					)}
					{DISCLOSURE_TEXT[disclosure]}
				</span>
			)}
		</span>
	);
}

/** The issue's cycle: its name opening its page, its ID and dates; or that it names none, muted. */
function CycleRow({ cycle, project }: { cycle: CycleLink; project: string }): ReactElement {
	if (!cycle.resolved || cycle.id === null) {
		return (
			<span
				data-cycle=""
				className="flex items-center gap-1.5 text-muted-foreground"
				title={cycle.uid}
			>
				<AlertTriangle
					className="size-3.5 shrink-0 text-status-progress"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
				Not a cycle of this project
			</span>
		);
	}
	return (
		<Link
			to="/projects/$ref/cycles/$cycle"
			params={{ ref: project, cycle: cycle.uid }}
			data-cycle={cycle.id}
			className="flex min-w-0 items-start gap-1.5 underline-offset-4 hover:underline"
		>
			<CalendarRange
				className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<span className="min-w-0 break-words">
				{cycle.name ?? cycle.id}
				<span className="ml-1.5 font-mono text-[12px] text-muted-foreground">{cycle.id}</span>
				<span className="ml-1.5 text-muted-foreground text-xs">{datesText(cycle)}</span>
			</span>
		</Link>
	);
}

/** The release the issue is planned for: its version opening its page, its ID and status; or that it names none. */
function ReleaseRow({ release, project }: { release: ReleaseLink; project: string }): ReactElement {
	if (!release.resolved || release.id === null) {
		return (
			<span
				data-release=""
				className="flex items-center gap-1.5 text-muted-foreground"
				title={release.uid}
			>
				<AlertTriangle
					className="size-3.5 shrink-0 text-status-progress"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
				Not a release of this project
			</span>
		);
	}
	return (
		<Link
			to="/projects/$ref/releases/$release"
			params={{ ref: project, release: release.uid }}
			data-release={release.id}
			className="flex min-w-0 items-start gap-1.5 underline-offset-4 hover:underline"
		>
			<Rocket
				className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<span className="min-w-0 break-words">
				{release.version ?? release.id}
				{release.title === null ? null : <span className="ml-1.5">{release.title}</span>}
				{release.status !== "planned" && release.status !== null ? (
					<span className="ml-1.5 text-muted-foreground text-xs">
						{RELEASE_STATUS_LABEL[release.status]}
					</span>
				) : null}
			</span>
		</Link>
	);
}

/** The issue's epic: its title opening its page, its ID and status; or that it names none, muted. */
function EpicRow({ epic, project }: { epic: EpicLink; project: string }): ReactElement {
	if (!epic.resolved || epic.id === null) {
		return (
			<span
				data-epic=""
				className="flex items-center gap-1.5 text-muted-foreground"
				title={epic.uid}
			>
				<AlertTriangle
					className="size-3.5 shrink-0 text-status-progress"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
				Not an epic of this project
			</span>
		);
	}
	return (
		<Link
			to="/projects/$ref/epics/$epic"
			params={{ ref: project, epic: epic.uid }}
			data-epic={epic.id}
			className="flex min-w-0 items-start gap-1.5 underline-offset-4 hover:underline"
		>
			<Layers
				className={cn(
					"mt-0.5 size-3.5 shrink-0",
					epic.status === "done" ? "text-status-done" : "text-muted-foreground",
				)}
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<span className="min-w-0 break-words">
				{epic.title ?? epic.id}
				<span className="ml-1.5 font-mono text-[12px] text-muted-foreground">{epic.id}</span>
				{epic.status !== "open" && epic.status !== null ? (
					<span className="ml-1.5 text-muted-foreground text-xs">
						{epic.status === "done" ? "Done" : "Canceled"}
					</span>
				) : null}
			</span>
		</Link>
	);
}

/** The issue's milestone: its title opening its page, its ID and whether it is done; or that it names none, muted. */
function MilestoneRow({
	milestone,
	project,
}: {
	milestone: MilestoneLink;
	project: string;
}): ReactElement {
	if (!milestone.resolved || milestone.id === null) {
		return (
			<span
				data-milestone=""
				className="flex items-center gap-1.5 text-muted-foreground"
				title={milestone.uid}
			>
				<AlertTriangle
					className="size-3.5 shrink-0 text-status-progress"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
				Not a milestone of this project
			</span>
		);
	}
	return (
		<Link
			to="/projects/$ref/milestones/$milestone"
			params={{ ref: project, milestone: milestone.id }}
			data-milestone={milestone.id}
			className="flex min-w-0 items-start gap-1.5 underline-offset-4 hover:underline"
		>
			<Flag
				className={cn(
					"mt-0.5 size-3.5 shrink-0",
					milestone.status === "done" ? "text-status-done" : "text-muted-foreground",
				)}
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<span className="min-w-0 break-words">
				{milestone.title ?? milestone.id}
				<span className="ml-1.5 font-mono text-[12px] text-muted-foreground">{milestone.id}</span>
				{milestone.status === "done" ? (
					<span className="ml-1.5 text-muted-foreground text-xs">Done</span>
				) : null}
			</span>
		</Link>
	);
}

/** A linked document: its title opening its page, or, when it doesn't resolve, its path and why, muted. */
function LinkedDocRow({
	document,
	project,
}: {
	document: LinkedDocument;
	project: string;
}): ReactElement {
	if (!document.resolved) {
		const why = document.reason === null ? "not a document" : REFUSAL_TEXT[document.reason];
		return (
			<li
				data-linked-doc={document.path}
				className="flex min-w-0 items-start gap-1.5 text-muted-foreground"
				title={`${document.path}: ${why}`}
			>
				<AlertTriangle
					className="mt-0.5 size-3.5 shrink-0 text-status-progress"
					strokeWidth={1.5}
					role="img"
					aria-label="Unresolved"
				/>
				<span className="min-w-0">
					<span className="break-all font-mono text-[12px]">{document.path}</span>
					<span className="block text-xs">{why}</span>
				</span>
			</li>
		);
	}
	return (
		<li className="min-w-0">
			<Link
				to="/projects/$ref/docs/$"
				params={{ ref: project, _splat: document.path }}
				data-linked-doc={document.path}
				title={document.path}
				className="flex min-w-0 items-start gap-1.5 underline-offset-4 hover:underline"
			>
				<FileText
					className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
				<span className="min-w-0 break-words">{document.title ?? document.path}</span>
			</Link>
		</li>
	);
}

/**
 * Who holds the issue's claim and until when (SHIP-37), display only. It disappears once the lease ends, judged by
 * this browser's clock between the service's updates. With a delegate it says whether the delegate holds it (ADR 0029).
 */
function ClaimedBy({
	claim,
	delegate,
}: {
	claim: ClaimView;
	delegate: string | null;
}): ReactElement | null {
	const now = useNow(15_000);
	if (Date.parse(claim.expires_at) <= now) return null;
	const past = claimedPastDelegate(claim, delegate);
	return (
		<Property label="Claimed by">
			<span title={`${holderVia(claim)}, claimed ${fullTime(claim.claimed_at)}`}>
				{claim.actor}{" "}
				<span className="text-muted-foreground">until {shortTime(claim.expires_at)}</span>
			</span>
			{delegate === null ? null : (
				<span
					data-claim-delegate={past ? "other" : "delegate"}
					className="block text-muted-foreground text-xs"
				>
					{past ? `Not the delegate (${delegate})` : "The delegate is working on it"}
				</span>
			)}
		</Property>
	);
}

function Property({ label, children }: { label: string; children: ReactNode }): ReactElement {
	return (
		<div className="flex flex-col gap-1 border-b border-border/60 py-2 last:border-b-0">
			<dt className="text-muted-foreground text-xs">{label}</dt>
			<dd className="min-w-0 text-sm">{children}</dd>
		</div>
	);
}
