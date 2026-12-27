import type {
	Blocker,
	ChildrenProgress,
	ClaimView,
	IssueComments as Comments,
	CycleLink,
	IssueDetail as Detail,
	EpicLink,
	IssueGitLinks as GitLinks,
	IssueEvidence,
	IssueListItem,
	IssueSummary,
	LinkedDocument,
	MilestoneLink,
	MilestoneSummary,
	ReleaseLink,
	IssueReviews as Reviews,
	ShippedIn,
	UnreadProject,
	WorkflowState,
} from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, type ReactNode, useMemo } from "react";
import {
	agentsQuery,
	cyclesQuery,
	epicsQuery,
	issueQuery,
	issueRequestsQuery,
	issuesQuery,
	milestonesQuery,
	projectsQuery,
	releasesQuery,
} from "../api.ts";
import { lastChangeBy } from "../changes.ts";
import {
	type DescriptionEditing,
	EditDescriptionButton,
	useDescriptionEditing,
} from "../components/description-editor.tsx";
import { ConflictView, EditableTitle, FieldNoticeView } from "../components/edit-fields.tsx";
import { IssueBody } from "../components/issue-body.tsx";
import { type Linking, useLinking } from "../components/issue-link-edit.tsx";
import { PropertyChips } from "../components/issue-properties.tsx";
import { IssueStepButtons, type IssueSteps } from "../components/issue-steps.tsx";
import { OpenInButton } from "../components/open-in-button.tsx";
import { Button } from "../components/ui/button.tsx";
import { Kbd } from "../components/ui/kbd.tsx";
import { type CycleChoice, cycleChoices } from "../cycles.ts";
import { type IssueEdits, useIssueEdits } from "../editing.ts";
import { type EditField, fieldValue, suggestions, typeChoices, valueText } from "../edits.ts";
import { useTypedKept } from "../entry-send.ts";
import { type EpicChoice, epicChoices } from "../epics.ts";
import { fileName, isFileRef } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { type RecordEditing, useRecordEditing } from "../record-editing.ts";
import { type ReleaseChoice, releaseChoices } from "../releases.ts";
import { ApiError, isArchived } from "../state.ts";
import { StatesContext, useStates, viewStates } from "../statuses.ts";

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
	// Its questions go above its text (`IssueBody`), so both are asked for at once; nothing here draws them.
	useQuery({
		...issueRequestsQuery(projectUid, issueRef),
		enabled: !byFile,
		notifyOnChangeProps: [],
	});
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
export interface Editing extends IssueEdits, FieldChoices {
	/** Related issues and the duplicate (ADR 0031), what it waits on (ADR 0013) and its documents (ADR 0010). */
	readonly linking: Linking;
}

const NO_LABELS: readonly string[] = [];

/** What the pickers of an issue's fields offer in its project. */
export interface FieldChoices {
	readonly assignees: readonly string[];
	readonly delegates: readonly string[];
	readonly labels: readonly string[];
	/** The project's epics the Epic picker offers (ADR 0031). */
	readonly epics: readonly EpicChoice[];
	/** The project's cycles the Cycle picker offers (ADR 0031), current first. */
	readonly cycles: readonly CycleChoice[];
	/** The project's releases the Release picker offers (ADR 0031): only planned ones can be picked. */
	readonly releases: readonly ReleaseChoice[];
	/** The types the Type picker offers: those in use, then the usual ones (ADR 0017). */
	readonly types: readonly string[];
	/** The project's milestones, in its order; undefined until they are read. */
	readonly milestones: readonly MilestoneSummary[] | undefined;
	/** The project's issues, which name a parent; undefined until they are read. */
	readonly issues: readonly IssueListItem[] | undefined;
	readonly projectUid: string;
}

/** Those choices, from the project's own reads; `chosen` are the labels it has already. */
export function useFieldChoices(projectUid: string, chosen: readonly string[]): FieldChoices {
	const issues = useQuery(issuesQuery(projectUid)).data?.issues;
	const agents = useQuery(agentsQuery).data?.agents;
	const epicList = useQuery(epicsQuery(projectUid)).data?.epics;
	const epics = useMemo(() => epicChoices(epicList ?? []), [epicList]);
	const cycleList = useQuery(cyclesQuery(projectUid)).data?.cycles;
	const cycles = useMemo(() => cycleChoices(cycleList ?? []), [cycleList]);
	const releaseList = useQuery(releasesQuery(projectUid)).data?.releases;
	const releases = useMemo(() => releaseChoices(releaseList ?? []), [releaseList]);
	const milestones = useQuery(milestonesQuery(projectUid)).data?.milestones;
	const types = useMemo(() => typeChoices(issues ?? []), [issues]);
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
	const labels = useMemo(() => suggestions(issues ?? [], "labels", [], chosen), [issues, chosen]);
	return {
		assignees,
		delegates,
		labels,
		epics,
		cycles,
		releases,
		types,
		milestones,
		issues,
		projectUid,
	};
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
	const choices = useFieldChoices(projectUid, shown?.issue.labels ?? NO_LABELS);
	// An archived project's issues are read, never written (ADR 0013).
	const archived = useQuery(projectsQuery).data?.projects.some(
		(project) => project.uid === projectUid && isArchived(project),
	);
	const issue = shown?.issue;
	const editable =
		!final &&
		issue !== undefined &&
		issue.valid &&
		issue.revision !== null &&
		(issue.id ?? issue.uid) !== null &&
		archived !== true;
	return editable
		? {
				...edits,
				...choices,
				linking,
			}
		: null;
}

/** What a record's UID stands for, from what the pickers know; null when they don't. */
export function recordName(editing: FieldChoices, field: EditField, uid: string): string | null {
	const named = (
		records:
			| readonly {
					readonly uid: string | null;
					readonly id: string | null;
					readonly title: string | null;
			  }[]
			| undefined,
	): string | null => {
		const found = records?.find((record) => record.uid === uid);
		return found === undefined
			? null
			: [found.id, found.title].filter((each) => each !== null).join(" ");
	};
	switch (field) {
		case "parent":
			return named(editing.issues);
		case "milestone":
			return named(editing.milestones);
		case "epic":
			return named(editing.epics);
		case "cycle":
			return named(editing.cycles);
		case "release":
			return named(editing.releases);
		default:
			return null;
	}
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
				name={(uid) => recordName(editing, field, uid)}
				onKeepMine={editing.keepMine}
				onTakeTheirs={editing.takeTheirs}
			/>
		);
	}
	const notice = editing.notices.find((each) => each.field === field);
	if (notice === undefined) return null;
	return (
		<FieldNoticeView
			notice={notice}
			kept={
				notice.kept === undefined
					? undefined
					: {
							text: valueText(field, notice.kept.value, states, (uid) =>
								recordName(editing, field, uid),
							),
							onTryAgain: () => editing.tryAgain(field),
						}
			}
			onDismiss={() => editing.dismiss(field)}
		/>
	);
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
	steps,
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
	/** The next and the previous issue of the list beside it. */
	steps: IssueSteps;
	onClose: () => void;
}): ReactElement {
	const { shown, gone, error, heading, final, states } = useShownIssue(
		projectUid,
		issueRef,
		row,
		listLoaded,
	);
	const known = gone || error !== null ? null : shown;
	const editing = useEditing(projectUid, issueRef, known, final);
	const description = useDescriptionEditing(known, editing !== null);
	const records = useRecordEditing(known);
	const typed = useTypedKept(projectUid, known);
	const drawn = description.kept ?? records.kept ?? known ?? typed;

	return (
		<IssueStates states={states}>
			<div data-open-issue="" className="flex h-full min-h-0 flex-col">
				<div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b px-5">
					<span className="truncate font-mono text-[13px]">{heading}</span>
					<div className="flex shrink-0 items-center gap-2">
						<IssueStepButtons steps={steps} />
						{shown?.issue.id == null || gone ? null : (
							<OpenInButton project={project} issue={issueRef} name={heading} />
						)}
						<Button variant="outline" size="sm" onClick={onClose} aria-keyshortcuts="Escape">
							<span>
								Close<span className="sr-only"> the issue</span>
							</span>
							<Kbd aria-hidden="true">Esc</Kbd>
						</Button>
					</div>
				</div>
				<div className="@container relative min-h-0 flex-1 overflow-y-auto">
					{drawn !== null ? (
						<Content
							shown={drawn}
							project={project}
							final={final}
							projectUid={projectUid}
							issueRef={issueRef}
							editing={editing}
							description={description}
							records={records}
							removed={gone}
						/>
					) : gone ? (
						<p className="px-5 py-6 text-muted-foreground">{goneText(heading, projectName)}</p>
					) : error !== null ? (
						<div role="alert" className="px-5 py-6">
							<p className="font-medium">ShipFR couldn't read {heading}.</p>
							<p className="text-muted-foreground">{error}</p>
						</div>
					) : null}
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
	editing,
	description,
	records,
	removed,
}: {
	shown: Shown;
	project: string;
	final: boolean;
	projectUid: string;
	issueRef: string;
	editing: Editing | null;
	description: DescriptionEditing;
	records: RecordEditing;
	removed: boolean;
}): ReactElement {
	const { issue } = shown;
	return (
		<article className="flex flex-col animate-in fade-in [animation-duration:150ms]">
			<div className="flex flex-col gap-3 px-5 pt-5">
				<div className="flex items-start gap-3">
					<div className="min-w-0 flex-1">
						{editing !== null && issue.title !== null ? (
							<EditableTitle
								as="h2"
								value={issue.title}
								onSave={(title, seen) => editing.edit("title", title, seen)}
								className="font-semibold text-xl leading-7"
							/>
						) : (
							<h2
								className={cn(
									"font-semibold text-xl leading-7",
									issue.title === null && "text-muted-foreground",
								)}
							>
								{issue.title ?? fileName(issue.file)}
							</h2>
						)}
					</div>
					<EditDescriptionButton description={description} />
				</div>
				<FieldExtras editing={editing} field="title" issue={issue} />
				<PropertyChips shown={shown} project={project} final={final} editing={editing} />
			</div>
			<div className="px-5 pt-5 pb-8">
				<IssueBody
					shown={shown}
					final={final}
					projectUid={projectUid}
					project={project}
					issueRef={issueRef}
					description={description}
					records={records}
					removed={removed}
				/>
			</div>
		</article>
	);
}
