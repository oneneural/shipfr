import {
	type Blocker,
	type ChildrenProgress,
	CRITERIA_SECTION_LABEL,
	CRITERIA_SECTIONS,
	type CriterionEvidence,
	type RequestView,
} from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import {
	AlertTriangle,
	BadgeCheck,
	Check,
	CircleHelp,
	GitPullRequest,
	ListChecks,
	Minus,
	NotebookPen,
	ScrollText,
	X,
} from "lucide-react";
import {
	memo,
	type ReactElement,
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { projectsQuery } from "../api.ts";
import type { TickRefusal } from "../checklist.ts";
import { controlsWritable, type IssueGate } from "../controls.ts";
import { type BodyCriteria, type BodyCriterion, bodyCriteria } from "../criteria.ts";
import type { ImageSource } from "../images.ts";
import {
	type EvidenceMark,
	evidenceLine,
	evidenceMark,
	gitLine,
	MARK_LABEL,
	planLine,
	planWaits,
	questionsLine,
	type RecordName,
	textLine,
} from "../issue-records.ts";
import { useIssueRefs } from "../issue-refs.ts";
import {
	type BodyPart,
	descriptionOf,
	type IssueParts,
	issueParts,
	type PartLines,
	partText,
} from "../issue-sections.ts";
import { cn } from "../lib/cn.ts";
import { useDelayed } from "../lib/hooks.ts";
import type { Shown } from "../screens/issue-detail.tsx";
import { isArchived } from "../state.ts";
import { statusLabel, useStates } from "../statuses.ts";
import { useTicking } from "../ticking.ts";
import { AgentWork } from "./agent-work.tsx";
import {
	AddDescription,
	type DescriptionEditing,
	DescriptionEditor,
	useClickToEdit,
} from "./description-editor.tsx";
import { IssueComments } from "./issue-comments.tsx";
import { evidenceAnchor, IssueEvidencePanel } from "./issue-evidence.tsx";
import { IssueGitLinks } from "./issue-git-links.tsx";
import { IssuePlanReview } from "./issue-plan.tsx";
import { IssueRecord } from "./issue-record.tsx";
import { PendingRequests, ResolvedRequests, useIssueRequests } from "./issue-requests.tsx";
import type { IssueRefs } from "./markdown.tsx";
import { type BoxTicking, type CriterionMark, Markdown } from "./markdown.tsx";
import { headingLine, isParsed, slugify } from "./markdown-extras.ts";
import { Problems } from "./problems.tsx";
import { Progress } from "./progress.tsx";
import { StatusIcon } from "./status-icon.tsx";
import { Button } from "./ui/button.tsx";

/** The body's sections that are records: each opens in place from its line. */
const TEXT_RECORDS = ["plan", "notes", "summary"] as const;

/** Where a link into a record leads, other than to a heading of the body: the panels' own IDs. */
const PANEL_ANCHORS: ReadonlyMap<string, RecordName> = new Map([
	["plan-review", "plan"],
	["evidence", "evidence"],
	["git-links", "git"],
	["requests", "questions"],
]);

/** How long a link's place is waited for: what it leads to may still be on its way. */
const REVEAL_MS = 5_000;

/** How long the text waits for the questions that go above it, once it is read: a slow read never holds it back. */
const QUESTION_MS = 200;

/** The ID a section's heading goes by, as the body's own headings are named, so a link to it still works. */
function sectionId(parts: IssueParts, part: PartLines, fallback: string): string {
	const heading = part.without[0];
	const title =
		heading === undefined
			? ""
			: (parts.lines[heading] ?? "").replace(/^##[ \t]+|[ \t]+#*[ \t]*$/g, "");
	return `md-${slugify(title === "" ? fallback : title, new Map())}`;
}

/**
 * An issue under its title (SHIP-433.2), in the page and the pane: the questions that wait for a person, the
 * description, the criteria with what stands for each, the sub-issues, the agent work, the records on one line each,
 * and the comments. A section with nothing in it is only its action, or isn't drawn.
 */
export function IssueBody({
	shown,
	final,
	projectUid,
	project,
	issueRef,
	description,
	removed = false,
}: {
	shown: Shown;
	/** The list's row is all there is (a file with no ID or UID, which `showIssue` can't address). */
	final: boolean;
	projectUid: string;
	/** The project's ref in URLs. */
	project: string;
	/** The issue as the URL names it: the key its read is cached under. */
	issueRef: string;
	/** Editing the description in place; without it, it is only read. */
	description: DescriptionEditing;
	/** The issue is gone, and shown only while its description is being edited. */
	removed?: boolean;
}): ReactElement {
	const read = shown.kind === "full" ? shown : null;
	const full = read?.issue ?? null;
	const body = full?.body ?? null;
	const parts = useMemo(() => (body === null ? null : issueParts(body)), [body]);
	const text = useMemo(() => (parts === null ? null : descriptionOf(parts)), [parts]);
	const words = useRef<HTMLDivElement>(null);
	const canStart = description.can && description.open === null;
	useClickToEdit(words, text?.text ?? "", canStart ? description.start : null);
	const criteria = useMemo(
		() => (full === null ? null : bodyCriteria(full.criteria, full.body_line)),
		[full],
	);
	const { ticking, notice, dismiss } = useTicking(
		projectUid,
		issueRef,
		full?.revision == null ? null : full.body_line,
	);
	const issueRefs = useIssueRefs(body ?? "", projectUid);
	const requests = useIssueRequests(projectUid, issueRef, !final);
	// What is under the title is drawn at once, in its place: a question drawn after the text would push it down.
	const late = useDelayed(read !== null, QUESTION_MS);
	const [placed, setPlaced] = useState(final);
	if (!placed && (late || (read !== null && requests.known))) setPlaced(true);
	/** Whether the list's row came first: its bars stay until the text comes. */
	const [reading] = useState(read === null);
	const listed = useQuery(projectsQuery).data?.projects.find((each) => each.uid === projectUid);
	// A review is a write (ADR 0026): an archived project's issues are read, never written (ADR 0013).
	const writable = (listed === undefined || !isArchived(listed)) && full !== null && full.valid;
	// A request's answer or withdrawal, and a comment, also need a project ShipFR writes (as the inbox): not a read-only
	// one.
	const requestsWritable = writable && listed?.state === "ok";
	const states = useStates();
	const gate: IssueGate | null =
		read === null
			? null
			: {
					category: states.find((state) => state.slug === read.issue.status)?.category ?? null,
					blocked: read.issue.blocked,
					claim: read.claim,
				};
	// An issue body's images resolve against the project root (SHIP-305.3).
	const images = useMemo((): ImageSource => ({ projectUid }), [projectUid]);

	const { opened, setOpen, reveal, root } = useRecords(parts, read !== null);
	const evidenceOf = useMemo(
		() =>
			new Map(
				(read?.evidence?.criteria ?? []).map((criterion) => [criterion.id, criterion] as const),
			),
		[read?.evidence],
	);
	const mark = useCallback<CriterionMark>(
		(item: BodyCriterion) => {
			if (item.section !== "acceptance_criteria" || item.removed || item.id === null) return null;
			const { id } = item;
			const criterion = evidenceOf.get(id);
			if (criterion === undefined) return null;
			return <EvidenceMarkButton criterion={criterion} onOpen={() => reveal(evidenceAnchor(id))} />;
		},
		[evidenceOf, reveal],
	);
	const drawn = { body: body ?? "", parts, criteria, issueRefs, images, ticking, mark };

	if (!placed) {
		return (
			<div ref={root} data-issue-body="" className="flex min-w-0 flex-col gap-7">
				{reading ? <ReadingBars /> : null}
			</div>
		);
	}
	return (
		<div ref={root} data-issue-body="" className="flex min-w-0 flex-col gap-7">
			<PendingRequests requests={requests} writable={requestsWritable} />
			<Problems diagnostics={shown.issue.diagnostics} />
			{notice === null ? null : <TickNotice notice={notice} onDismiss={dismiss} />}
			{read === null && final ? (
				<p className="text-muted-foreground">
					The body shows here once the file has an ID and its frontmatter reads.
				</p>
			) : read === null ? (
				<ReadingBars />
			) : body === null ? (
				<p className="text-muted-foreground">The body can't be read until the file is fixed.</p>
			) : null}
			{description.open === null && parts?.description == null && !canStart ? null : (
				<div
					id="description"
					tabIndex={-1}
					data-toc={
						description.open === null && parts?.description == null ? undefined : "Description"
					}
					data-issue-description=""
					className="flex scroll-mt-4 flex-col gap-7 outline-none"
				>
					{description.open !== null ? (
						<DescriptionEditor
							projectUid={projectUid}
							issueRef={issueRef}
							name={shown.issue.id ?? issueRef}
							text={text?.text ?? null}
							revision={full?.revision ?? null}
							removed={removed}
							images={images}
							description={description}
						/>
					) : text?.own != null ? (
						<div ref={words} data-description-text="" className={cn(canStart && "cursor-text")}>
							<DrawnPart {...drawn} lines={text.own} name="description" />
						</div>
					) : canStart ? (
						<AddDescription onStart={() => description.start()} />
					) : null}
					{text?.rest == null ? null : (
						<div data-description-further="">
							{description.open === null ? null : (
								<p className="mb-2 text-muted-foreground text-xs">
									Further down in the file, and not edited here:
								</p>
							)}
							<DrawnPart {...drawn} lines={text.rest} name="further" />
						</div>
					)}
				</div>
			)}
			{parts === null
				? null
				: CRITERIA_SECTIONS.map((section) => {
						const lines = parts.parts.get(section);
						if (lines === undefined) return null;
						const id = sectionId(parts, lines, CRITERIA_SECTION_LABEL[section]);
						const progress = criteria?.progress[section];
						return (
							<section
								key={section}
								aria-labelledby={id}
								data-criteria={section}
								data-toc={CRITERIA_SECTION_LABEL[section]}
								data-toc-count={
									progress === undefined || progress.total === 0
										? undefined
										: `${progress.checked}/${progress.total}`
								}
								className="@container"
							>
								<SectionHeading id={id} title={CRITERIA_SECTION_LABEL[section]}>
									{progress === undefined || progress.total === 0 ? null : (
										<Progress
											checked={progress.checked}
											total={progress.total}
											label={`${progress.checked} of ${progress.total} checked`}
										/>
									)}
								</SectionHeading>
								<DrawnPart {...drawn} lines={lines} name={section} />
							</section>
						);
					})}
			{read === null ? null : (
				<>
					{read.children.length > 0 ? (
						<SubIssues issues={read.children} progress={read.childrenProgress} project={project} />
					) : null}
					<AgentWork
						projectUid={projectUid}
						project={project}
						issueRef={issueRef}
						writable={controlsWritable(listed, read.issue.valid)}
						issue={gate}
					/>
					<Records
						read={read}
						parts={parts}
						drawn={drawn}
						resolved={requests.resolved}
						requestsUnreadable={requests.unreadable}
						writable={writable}
						projectUid={projectUid}
						issueRef={issueRef}
						opened={opened}
						setOpen={setOpen}
						reveal={reveal}
					/>
					{read.comments === null ? null : (
						<IssueComments
							projectUid={projectUid}
							issueRef={issueRef}
							issueUid={read.issue.uid}
							name={read.issue.id ?? read.issue.uid ?? "this issue"}
							comments={read.comments}
							unreadable={read.commentsUnreadable}
							writable={requestsWritable}
							removed={removed}
						/>
					)}
				</>
			)}
		</div>
	);
}

/** Where the text will be, while it is read. */
function ReadingBars(): ReactElement {
	return (
		<div className="flex flex-col gap-2" aria-hidden="true">
			<span className="h-3 w-3/4 rounded-sm bg-muted" />
			<span className="h-3 w-1/2 rounded-sm bg-muted" />
		</div>
	);
}

/** A section's heading: 13 px, with what it counts beside it. */
function SectionHeading({
	id,
	title,
	children,
}: {
	id: string;
	title: string;
	children?: ReactNode;
}): ReactElement {
	return (
		<div className="flex min-h-7 items-center gap-2">
			<h2 id={id} className="scroll-mt-4 font-semibold text-[13px] leading-5">
				{title}
			</h2>
			{children}
		</div>
	);
}

interface Drawn {
	readonly body: string;
	readonly parts: IssueParts | null;
	readonly criteria: BodyCriteria | null;
	readonly issueRefs: IssueRefs;
	readonly images: ImageSource;
	readonly ticking: BoxTicking | undefined;
	readonly mark: CriterionMark;
}

/** One part of the body, drawn again only when something it shows changes: Markdown is read on every render. */
const DrawnPart = memo(function DrawnPart({
	body,
	parts,
	criteria,
	issueRefs,
	images,
	ticking,
	mark,
	lines,
	name,
}: Drawn & { lines: PartLines; name: string }): ReactElement | null {
	const part = useMemo(
		() => (parts === null ? undefined : { of: parts, lines, name }),
		[parts, lines, name],
	);
	if (part === undefined) return null;
	return (
		<Markdown
			text={body}
			part={part}
			criteria={criteria}
			mark={mark}
			issueRefs={issueRefs}
			images={images}
			{...(ticking === undefined ? {} : { ticking })}
		/>
	);
});

/**
 * Which records are open, and the way to a place in one (SHIP-433.2): a URL's `#…`, a link in the page or a criterion's
 * mark opens the record that holds the place, then goes there. A URL's place is gone to once, so a live change never
 * scrolls the page again.
 */
function useRecords(
	parts: IssueParts | null,
	ready: boolean,
): {
	readonly opened: ReadonlySet<RecordName>;
	readonly setOpen: (name: RecordName, open: boolean) => void;
	readonly reveal: (id: string) => void;
	readonly root: React.RefObject<HTMLDivElement | null>;
} {
	const [opened, setOpened] = useState<ReadonlySet<RecordName>>(new Set());
	const [target, setTarget] = useState<string | null>(null);
	const root = useRef<HTMLDivElement>(null);
	const latest = useRef(parts);
	latest.current = parts;

	const setOpen = useCallback((name: RecordName, open: boolean): void => {
		setOpened((now) => {
			if (now.has(name) === open) return now;
			const next = new Set(now);
			if (open) next.add(name);
			else next.delete(name);
			return next;
		});
	}, []);
	const reveal = useCallback(
		(id: string): void => {
			for (const name of recordsOf(latest.current, id)) setOpen(name, true);
			setTarget(id);
		},
		[setOpen],
	);

	const navigate = useNavigate();
	const hash = useLocation({ select: (location) => location.hash });
	const arrived = useRef<string | null>(null);
	useEffect(() => {
		// A comment's place is the comments' own to find: it may be one of the earlier ones, not read yet.
		if (!ready || hash === "" || hash.startsWith("comment-") || arrived.current === hash) return;
		arrived.current = hash;
		reveal(hash);
	}, [ready, hash, reveal]);
	useEffect(() => {
		if (target === null) return;
		const element = document.getElementById(target);
		if (element === null || root.current?.contains(element) !== true) return;
		setTarget(null);
		element.scrollIntoView({ block: "start" });
		// Focus goes along, so the next Tab goes on from there.
		if (element.tabIndex === -1 && !element.hasAttribute("tabindex")) {
			element.setAttribute("tabindex", "-1");
		}
		element.focus({ preventScroll: true });
	});
	// A place that never shows is given up on, so a later change to the issue can't scroll the page to it.
	useEffect(() => {
		if (target === null) return;
		const timer = setTimeout(() => setTarget(null), REVEAL_MS);
		return () => clearTimeout(timer);
	}, [target]);
	useEffect(() => {
		const element = root.current;
		if (element === null) return;
		const follow = (event: MouseEvent): void => {
			const link = event.target instanceof Element ? event.target.closest('a[href^="#"]') : null;
			const id = link?.getAttribute("href")?.slice(1);
			if (id === undefined || id === "" || event.button !== 0) return;
			if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
			let decoded = id;
			try {
				decoded = decodeURIComponent(id);
			} catch {
				// Kept as written.
			}
			event.preventDefault();
			arrived.current = decoded;
			reveal(decoded);
			// A new entry, so Back returns to the link. Next and previous keep their list; the list itself is no longer
			// the entry before this one.
			void navigate({
				to: ".",
				hash: decoded,
				search: true,
				state: ({ fromList: _, ...kept }) => kept,
				resetScroll: false,
				hashScrollIntoView: false,
			});
		};
		element.addEventListener("click", follow);
		return () => element.removeEventListener("click", follow);
	}, [reveal, navigate]);
	return { opened, setOpen, reveal, root };
}

/** The records to open for a place to show: none when it is in the open already, or nowhere. */
function recordsOf(parts: IssueParts | null, id: string): readonly RecordName[] {
	const panel = PANEL_ANCHORS.get(id);
	if (panel !== undefined) return [panel];
	if (id.startsWith(evidenceAnchor(""))) return ["evidence"];
	if (parts === null || !id.startsWith("md-")) return [];
	const present = TEXT_RECORDS.filter((name) => parts.parts.has(name));
	const own = present.filter((name) => {
		const part = parts.parts.get(name);
		return part !== undefined && sectionId(parts, part, name) === id;
	});
	if (own.length > 0) return own;
	// Nothing of the body is drawn yet, so its headings aren't known: any of them may hold it.
	if (!isParsed(parts)) return present;
	const line = headingLine(parts, id);
	if (line === null) return [];
	return present.filter((name) =>
		parts.parts.get(name)?.ranges.some(({ from, to }) => line >= from && line < to),
	);
}

/** The issue's records, one line each; without any Git link, only the way to add one. */
function Records({
	read,
	parts,
	drawn,
	resolved,
	requestsUnreadable,
	writable,
	projectUid,
	issueRef,
	opened,
	setOpen,
	reveal,
}: {
	read: Extract<Shown, { kind: "full" }>;
	parts: IssueParts | null;
	drawn: Drawn;
	resolved: ReturnType<typeof useIssueRequests>["resolved"];
	requestsUnreadable: string | undefined;
	writable: boolean;
	projectUid: string;
	issueRef: string;
	opened: ReadonlySet<RecordName>;
	setOpen: (name: RecordName, open: boolean) => void;
	reveal: (id: string) => void;
}): ReactElement | null {
	const { issue, reviews, reviewsUnreadable, evidence, evidenceUnreadable, gitLinks } = read;
	const linesOfPart = (name: BodyPart): readonly string[] => {
		const part = parts?.parts.get(name);
		return parts === null || part === undefined ? [] : partText(parts, part);
	};
	const textOf = (name: (typeof TEXT_RECORDS)[number]): ReactNode => {
		const lines = parts?.parts.get(name);
		return lines === undefined ? null : <DrawnPart {...drawn} lines={lines} name={name} />;
	};
	const row = (name: RecordName) => ({
		name,
		open: opened.has(name),
		onOpenChange: (open: boolean) => setOpen(name, open),
	});
	const hasPlan =
		parts?.parts.has("plan") === true ||
		(reviews !== null && reviews.reviews.length > 0) ||
		reviewsUnreadable !== undefined;
	const hasEvidence =
		(evidence !== null && (evidence.criteria.length > 0 || evidence.records.length > 0)) ||
		evidenceUnreadable !== undefined;
	const hasGit =
		gitLinks !== null &&
		(gitLinks.records > 0 || gitLinks.invalid.length > 0 || gitLinks.derived.length > 0);
	const git =
		gitLinks === null ? null : (
			<IssueGitLinks
				projectUid={projectUid}
				issueRef={issueRef}
				issueId={issue.id ?? issueRef}
				links={gitLinks}
				writable={writable}
				onFirst={() => reveal("git-links")}
			/>
		);
	const rows = [
		hasPlan ? (
			<IssueRecord
				key="plan"
				{...row("plan")}
				label="Plan"
				icon={ListChecks}
				line={planLine(linesOfPart("plan"), reviews, reviewsUnreadable)}
				action={
					writable && planWaits(reviews) ? (
						<Button
							size="sm"
							variant="outline"
							data-record-review=""
							aria-label="Review the plan"
							onClick={() => (opened.has("plan") ? reveal("plan-review") : setOpen("plan", true))}
						>
							Review
						</Button>
					) : null
				}
			>
				{textOf("plan")}
				{issue.plan === undefined ||
				(reviews === null && reviewsUnreadable === undefined) ? null : (
					<IssuePlanReview
						projectUid={projectUid}
						issueRef={issueRef}
						plan={issue.plan}
						reviews={reviews ?? { state: "no_plan", reviews: [] }}
						unreadable={reviewsUnreadable}
						writable={writable}
					/>
				)}
			</IssueRecord>
		) : null,
		parts?.parts.has("notes") === true ? (
			<IssueRecord
				key="notes"
				{...row("notes")}
				label="Notes"
				icon={NotebookPen}
				line={textLine(linesOfPart("notes"), "note", "notes")}
			>
				{textOf("notes")}
			</IssueRecord>
		) : null,
		parts?.parts.has("summary") === true ? (
			<IssueRecord
				key="summary"
				{...row("summary")}
				label="Summary"
				icon={ScrollText}
				line={textLine(linesOfPart("summary"), "entry", "entries")}
			>
				{textOf("summary")}
			</IssueRecord>
		) : null,
		resolved.length > 0 || requestsUnreadable !== undefined ? (
			<IssueRecord
				key="questions"
				{...row("questions")}
				label="Questions"
				icon={CircleHelp}
				line={questionsLine(
					resolved.map(({ request }): RequestView => request),
					requestsUnreadable,
				)}
			>
				<ResolvedRequests rows={resolved} unreadable={requestsUnreadable} />
			</IssueRecord>
		) : null,
		hasGit && gitLinks !== null ? (
			<IssueRecord
				key="git"
				{...row("git")}
				label="Git links"
				icon={GitPullRequest}
				line={gitLine(gitLinks)}
			>
				{git}
			</IssueRecord>
		) : null,
		hasEvidence ? (
			<IssueRecord
				key="evidence"
				{...row("evidence")}
				label="Evidence"
				icon={BadgeCheck}
				line={evidenceLine(evidence, evidenceUnreadable)}
			>
				<IssueEvidencePanel
					projectUid={projectUid}
					issueRef={issueRef}
					evidence={evidence ?? { criteria: [], records: [] }}
					plan={issue.plan?.revision ?? null}
					unreadable={evidenceUnreadable}
					writable={writable}
				/>
			</IssueRecord>
		) : null,
	].filter((each) => each !== null);
	const link = hasGit || !writable ? null : git;
	if (rows.length === 0) return link;
	return (
		<section
			aria-labelledby="records"
			data-toc="Records"
			data-records=""
			className="flex flex-col gap-1"
		>
			<SectionHeading id="records" title="Records" />
			<ul className="flex flex-col border-t border-border/60">{rows}</ul>
			{link}
		</section>
	);
}

const MARK_CLASS: Readonly<Record<EvidenceMark, string>> = {
	passed: "text-status-done",
	failed: "text-destructive",
	unknown: "text-status-progress",
	stale: "text-status-progress",
	none: "text-muted-foreground",
};

const MARK_ICON = {
	passed: Check,
	failed: X,
	unknown: AlertTriangle,
	stale: AlertTriangle,
	none: Minus,
} as const;

/** What stands for a criterion, at its row's end; it opens the evidence at that criterion. */
function EvidenceMarkButton({
	criterion,
	onOpen,
}: {
	criterion: CriterionEvidence;
	onOpen: () => void;
}): ReactElement {
	const mark = evidenceMark(criterion);
	const Icon = MARK_ICON[mark];
	return (
		<button
			type="button"
			data-evidence-mark={mark}
			aria-label={`${criterion.id}: ${MARK_LABEL[mark]}. Open its evidence`}
			onClick={onOpen}
			className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-sm text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid"
		>
			<Icon className={cn("size-3.5", MARK_CLASS[mark])} strokeWidth={1.5} aria-hidden="true" />
			{MARK_LABEL[mark]}
		</button>
	);
}

/** Why a box went back: the tick was refused. */
function TickNotice({
	notice,
	onDismiss,
}: {
	notice: TickRefusal;
	onDismiss: () => void;
}): ReactElement {
	return (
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
				onClick={onDismiss}
				aria-label="Dismiss"
				className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid"
			>
				<X className="size-4" strokeWidth={1.5} aria-hidden="true" />
			</button>
		</div>
	);
}

/**
 * The issue's children (ADR 0017): how many are done, then each with its state's icon, ID and title, opening it, and
 * its state's label. A child is derived from its own `parent_uid`.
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
		<section
			aria-labelledby="sub-issues"
			data-sub-issues=""
			data-toc="Sub-issues"
			data-toc-count={
				progress === null || progress.total === 0 ? undefined : `${progress.done}/${progress.total}`
			}
			className="@container flex flex-col"
		>
			<SectionHeading id="sub-issues" title="Sub-issues">
				{progress === null || progress.total === 0 ? null : (
					<Progress
						checked={progress.done}
						total={progress.total}
						label={`${progress.done} of ${progress.total} done`}
					/>
				)}
			</SectionHeading>
			<ul className="flex flex-col">
				{issues.map((child) => (
					<li
						key={child.uid}
						data-sub-issue={child.id ?? child.uid}
						className="border-b border-border/60"
					>
						{child.resolved && child.id !== null ? (
							<Link
								to="/projects/$ref/issues/$issue"
								search
								params={{ ref: project, issue: child.id }}
								className="grid min-h-9 grid-cols-[14px_auto_minmax(0,1fr)] items-center gap-x-2 rounded-sm py-1.5 text-sm outline-none transition-colors duration-100 ease-out hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid @min-[560px]:grid-cols-[14px_68px_minmax(0,1fr)_auto] @min-[560px]:py-0"
							>
								<StatusIcon status={child.status} />
								<span className="truncate font-mono text-muted-foreground text-xs @max-[559px]:col-start-2 @max-[559px]:row-start-2">
									{child.id}
								</span>
								<span
									className={cn(
										"min-w-0 truncate @max-[559px]:col-span-2 @max-[559px]:col-start-2 @max-[559px]:row-start-1",
										child.title === null && "text-muted-foreground",
									)}
								>
									{child.title ?? "Untitled"}
								</span>
								<span className="text-muted-foreground text-xs @max-[559px]:col-start-3 @max-[559px]:row-start-2">
									{child.status === null ? "No status" : statusLabel(child.status, states)}
								</span>
							</Link>
						) : (
							<span className="flex h-9 items-center text-muted-foreground" title={child.uid}>
								Not in this project
							</span>
						)}
					</li>
				))}
			</ul>
		</section>
	);
}
