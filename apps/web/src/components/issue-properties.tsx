import {
	BLOCKED_TYPE_LABEL,
	type Blocker,
	type ClaimView,
	claimedPastDelegate,
	type LinkDisclosure,
	type LinkedDocument,
} from "@shipfr/contracts";
import { Link } from "@tanstack/react-router";
import {
	AlertTriangle,
	CalendarRange,
	ChevronDown,
	ChevronsUpDown,
	FileText,
	Flag,
	Layers,
	type LucideIcon,
	Plus,
	Rocket,
} from "lucide-react";
import {
	createContext,
	type ReactElement,
	type ReactNode,
	type RefObject,
	useContext,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { datesText } from "../cycles.ts";
import { REFUSAL_TEXT } from "../docs.ts";
import {
	type Block,
	blockOf,
	cycleUidOf,
	type EditField,
	epicUidOf,
	estimateText,
	fieldValue,
	releaseUidOf,
	typeSlug,
} from "../edits.ts";
import { fullTime, holderVia, shortTime } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useNow } from "../lib/hooks.ts";
import type { LinkLine } from "../linking.ts";
import { categoryOf, RELEASE_STATUS_LABEL, shippedInText } from "../releases.ts";
import { type Editing, FieldExtras, type Shown } from "../screens/issue-detail.tsx";
import { statusLabel, useStates } from "../statuses.ts";
import {
	type Arriving,
	AssigneePicker,
	CyclePicker,
	EpicPicker,
	LabelsPicker,
	PriorityPicker,
	ReleasePicker,
	StatusPicker,
	TextPicker,
} from "./edit-fields.tsx";
import { BlockEditor, DueEditor, EstimateEditor, hasTyped } from "./field-forms.tsx";
import { DocumentPicker, IssuePicker, MilestonePicker } from "./find-picker.tsx";
import { AddLink, type Linking, LinkNoticeView, linkRef, RemoveLink } from "./issue-link-edit.tsx";
import { PriorityIcon, priorityText } from "./priority-icon.tsx";
import { StatusIcon } from "./status-icon.tsx";
import { Button } from "./ui/button.tsx";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "./ui/menu.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.tsx";

/** What "Add property" can show: each is left out of the rail while it is empty. */
type Addable = Exclude<EditField, "title" | "status" | "priority" | "assignee"> | LinkLine;

/** In the order the lines have. */
const ADDABLE_LABEL: Readonly<Record<Addable, string>> = {
	blocked: "Blocked",
	type: "Type",
	delegate: "Delegate",
	labels: "Labels",
	parent: "Parent",
	milestone: "Milestone",
	epic: "Epic",
	cycle: "Cycle",
	release: "Release",
	estimate: "Estimate",
	due: "Due date",
	waits: "Waits on",
	related: "Related issue",
	duplicate: "Duplicate of",
	documents: "Document",
};

/**
 * Whether the properties are a new issue's, still being filled in (SHIP-430.2): each link then opens a tab of its own,
 * so a look at an epic never leaves what is typed, and there is no file to speak of yet.
 */
export const DraftContext = createContext(false);

const NEW_TAB = { target: "_blank" } as const;

/** Where a link in the properties opens. */
const useLinkPlace = (): Partial<typeof NEW_TAB> => (useContext(DraftContext) ? NEW_TAB : {});

/**
 * An issue's properties (SHIP-433.2), one line each: its work, its plan and its links, the value itself the link or the
 * way to change it. Empty ones wait under Add property. While something is still being read its line says so or isn't
 * there; nothing false is said meanwhile.
 */
export function IssueProperties({
	shown,
	project,
	final,
	editing,
	children,
}: {
	/** What is known of the issue; null before the list's row or the read arrives. */
	shown: Shown | null;
	/** The project's ref in URLs. */
	project: string;
	/** The list's row is all there will be. */
	final: boolean;
	/** Editing in place (ADR 0020); without it, the properties only read. */
	editing: Editing | null;
	/** Between the properties and the file: "On this page". */
	children?: ReactNode;
}): ReactElement {
	const states = useStates();
	const draft = useContext(DraftContext);
	const place = useLinkPlace();
	const [adding, setAdding] = useState<Addable | null>(null);
	const [keepStatus, setKeepStatus] = useState(false);
	const add = useRef<HTMLButtonElement>(null);
	const lines = useRef<HTMLDivElement>(null);
	useFocusKept(lines, add);
	const wasAdding = useRef(false);
	useEffect(() => {
		// Nothing was picked, so its line went and took focus along.
		if (wasAdding.current && adding === null && document.activeElement === document.body) {
			add.current?.focus({ preventScroll: true });
		}
		wasAdding.current = adding !== null;
	}, [adding]);
	if (shown === null) return <Waiting lines={5} />;

	const { issue } = shown;
	const read = shown.kind === "full" ? shown : null;
	const arriving = (field: Addable): Arriving | undefined =>
		adding === field ? { onClosed: () => setAdding(null) } : undefined;
	const linking = editing?.linking ?? null;
	const epicUid = epicUidOf(issue);
	const cycleUid = cycleUidOf(issue);
	const releaseUid = releaseUidOf(issue);
	const epicChoice = editing?.epics.find((epic) => epic.uid === epicUid);
	const cycleChoice = editing?.cycles.find((cycle) => cycle.uid === cycleUid);
	const releaseChoice = editing?.releases.find((release) => release.uid === releaseUid);
	// The read's link says more than the choices, but only while it is of the same record: an edit shows at once.
	const epicLink = read?.epic?.uid === epicUid ? read?.epic : undefined;
	const cycleLink = read?.cycle?.uid === cycleUid ? read?.cycle : undefined;
	const releaseLink = read?.release?.uid === releaseUid ? read?.release : undefined;
	const epicName = epicLink?.title ?? epicChoice?.title ?? epicLink?.id ?? epicChoice?.id ?? null;
	const cycleName =
		cycleLink?.name ?? cycleChoice?.title ?? cycleLink?.id ?? cycleChoice?.id ?? null;
	const releaseName =
		releaseLink?.version ?? releaseChoice?.version ?? releaseLink?.id ?? releaseChoice?.id ?? null;

	const unset = (field: EditField): boolean =>
		read !== null && fieldValue(read.issue, field) === null;
	/** Whether an empty property can be added: a project with no epic, say, is never offered one (ADR 0031). */
	const offered: Readonly<Record<Addable, boolean>> = {
		blocked: unset("blocked"),
		type: unset("type"),
		delegate: unset("delegate"),
		labels: issue.labels.length === 0,
		parent: unset("parent"),
		milestone: unset("milestone") && (editing?.milestones?.length ?? 0) > 0,
		epic: unset("epic") && (editing?.epics.length ?? 0) > 0,
		cycle: unset("cycle") && (editing?.cycles.length ?? 0) > 0,
		release: unset("release") && (editing?.releases.length ?? 0) > 0,
		estimate: unset("estimate"),
		due: unset("due"),
		waits: read?.blockers.length === 0,
		related: true,
		duplicate: read?.duplicateOf === null,
		documents: read?.documents.length === 0,
	};
	const addable =
		editing === null || read === null
			? []
			: (Object.keys(ADDABLE_LABEL) as Addable[]).filter((field) => offered[field]);
	/** Whether a field's line is there: it has a value, is being added, or has something to say. */
	const shows = (field: Exclude<Addable, LinkLine>): boolean =>
		(read !== null && !unset(field)) || adding === field || tells(editing, field);

	return (
		<div ref={lines} data-properties="" className="flex flex-col">
			<Group>
				<Property label="Status">
					{editing === null ? (
						<Plain>
							<StatusIcon status={issue.status} />
							{issue.status === null ? "None" : statusLabel(issue.status, states)}
						</Plain>
					) : (
						<StatusPicker
							status={issue.status}
							states={states}
							onPick={(status, seen) => editing.edit("status", status, seen)}
						/>
					)}
					<FieldExtras editing={editing} field="status" issue={issue} />
				</Property>
				<BlockedLines issue={issue} editing={editing} arriving={arriving("blocked")} says />
				<Property label="Priority">
					{editing === null ? (
						<Plain>
							<PriorityIcon priority={issue.priority} />
							{priorityText(issue.priority)}
						</Plain>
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
						<Plain>
							{issue.assignee ?? <span className="text-muted-foreground">Unassigned</span>}
						</Plain>
					) : (
						<AssigneePicker
							assignee={issue.assignee}
							suggestions={editing.assignees}
							onPick={(assignee, seen) => editing.edit("assignee", assignee, seen)}
						/>
					)}
					<FieldExtras editing={editing} field="assignee" issue={issue} />
				</Property>
				{shows("type") ? (
					<Property label="Type">
						{editing === null ? (
							<Plain>{read?.issue.type}</Plain>
						) : (
							<TextPicker
								field="type"
								label="Type"
								value={read?.issue.type ?? null}
								choices={editing.types.map((type) => ({ value: type, hint: null }))}
								placeholder="feature, bug…"
								onPick={(type, seen) =>
									editing.edit("type", type === null ? null : typeSlug(type), seen)
								}
								arriving={arriving("type")}
							/>
						)}
						<FieldExtras editing={editing} field="type" issue={issue} />
					</Property>
				) : null}
				{issue.delegate !== null || adding === "delegate" || tells(editing, "delegate") ? (
					<Property label="Delegate">
						{editing === null ? (
							<Plain>{issue.delegate}</Plain>
						) : (
							<AssigneePicker
								field="delegate"
								assignee={issue.delegate}
								suggestions={editing.delegates}
								onPick={(delegate, seen) => editing.edit("delegate", delegate, seen)}
								arriving={arriving("delegate")}
							/>
						)}
						<FieldExtras editing={editing} field="delegate" issue={issue} />
					</Property>
				) : null}
				{read === null || read.claim === null ? null : (
					<ClaimedBy claim={read.claim} delegate={issue.delegate} />
				)}
				{issue.labels.length > 0 || adding === "labels" || tells(editing, "labels") ? (
					<Property label="Labels">
						{editing !== null ? (
							<LabelsPicker
								labels={issue.labels}
								suggestions={editing.labels}
								onChange={(labels, seen) => editing.edit("labels", labels, seen)}
								arriving={arriving("labels")}
							/>
						) : (
							<span className="flex flex-wrap gap-1 py-1">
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
				) : null}
			</Group>
			<Group>
				{read !== null && shows("parent") ? (
					<ParentLine
						read={read}
						project={project}
						editing={editing}
						arriving={arriving("parent")}
					/>
				) : null}
				{read !== null && shows("milestone") ? (
					<MilestoneLine
						read={read}
						project={project}
						editing={editing}
						arriving={arriving("milestone")}
					/>
				) : null}
				{epicUid !== null || adding === "epic" || tells(editing, "epic") ? (
					<Property label="Epic">
						<span className="flex min-w-0 items-center">
							{epicUid === null ? null : epicName !== null && epicLink?.resolved !== false ? (
								<Link
									{...place}
									to="/projects/$ref/epics/$epic"
									params={{ ref: project, epic: epicUid }}
									data-epic={epicLink?.id ?? epicChoice?.id ?? ""}
									data-epic-link={epicLink?.id ?? epicChoice?.id ?? ""}
									title={titled(epicLink?.id ?? epicChoice?.id, epicName)}
									className={VALUE_LINK}
								>
									<ValueIcon icon={Layers} done={epicLink?.status === "done"} />
									<span className="truncate">{epicName}</span>
									{epicLink?.status === "done" ? <Aside>Done</Aside> : null}
									{epicLink?.status === "canceled" ? <Aside>Canceled</Aside> : null}
								</Link>
							) : epicLink?.resolved === false ? (
								<Unresolved data={{ "data-epic": "" }} uid={epicUid}>
									Not an epic of this project
								</Unresolved>
							) : (
								<Reading />
							)}
							{editing === null ? null : (
								<EpicPicker
									epicUid={epicUid}
									epics={editing.epics}
									onPick={(epic, seen) => editing.edit("epic", epic, seen)}
									arriving={arriving("epic")}
									beside={epicUid === null ? undefined : besideName(epicName, epicLink, "an epic")}
								/>
							)}
						</span>
						<FieldExtras editing={editing} field="epic" issue={issue} />
					</Property>
				) : null}
				{cycleUid !== null || adding === "cycle" || tells(editing, "cycle") ? (
					<Property label="Cycle">
						<span className="flex min-w-0 items-center">
							{cycleUid === null ? null : cycleName !== null && cycleLink?.resolved !== false ? (
								<Link
									{...place}
									to="/projects/$ref/cycles/$cycle"
									params={{ ref: project, cycle: cycleUid }}
									data-cycle={cycleLink?.id ?? cycleChoice?.id ?? ""}
									data-cycle-link={cycleLink?.id ?? cycleChoice?.id ?? ""}
									title={titled(cycleLink?.id ?? cycleChoice?.id, cycleName)}
									className={VALUE_LINK}
								>
									<ValueIcon icon={CalendarRange} />
									<span className="truncate">{cycleName}</span>
									{cycleLink === undefined ? null : <Aside>{datesText(cycleLink)}</Aside>}
								</Link>
							) : cycleLink?.resolved === false ? (
								<Unresolved data={{ "data-cycle": "" }} uid={cycleUid}>
									Not a cycle of this project
								</Unresolved>
							) : (
								<Reading />
							)}
							{editing === null ? null : (
								<CyclePicker
									cycleUid={cycleUid}
									cycles={editing.cycles}
									onPick={(cycle, seen) => editing.edit("cycle", cycle, seen)}
									arriving={arriving("cycle")}
									beside={
										cycleUid === null ? undefined : besideName(cycleName, cycleLink, "a cycle")
									}
								/>
							)}
						</span>
						<FieldExtras editing={editing} field="cycle" issue={issue} />
					</Property>
				) : null}
				{releaseUid !== null || adding === "release" || tells(editing, "release") ? (
					<Property label="Release">
						<span className="flex min-w-0 items-center">
							{releaseUid === null ? null : releaseName !== null &&
								releaseLink?.resolved !== false ? (
								<Link
									{...place}
									to="/projects/$ref/releases/$release"
									params={{ ref: project, release: releaseUid }}
									data-release={releaseLink?.id ?? releaseChoice?.id ?? ""}
									data-release-link={releaseLink?.id ?? releaseChoice?.id ?? ""}
									title={titled(
										releaseLink?.id ?? releaseChoice?.id,
										releaseLink?.title ?? releaseChoice?.title ?? releaseName,
									)}
									className={VALUE_LINK}
								>
									<ValueIcon icon={Rocket} />
									<span className="truncate">{releaseName}</span>
									{releaseLink?.status == null || releaseLink.status === "planned" ? null : (
										<Aside>{RELEASE_STATUS_LABEL[releaseLink.status]}</Aside>
									)}
								</Link>
							) : releaseLink?.resolved === false ? (
								<Unresolved data={{ "data-release": "" }} uid={releaseUid}>
									Not a release of this project
								</Unresolved>
							) : (
								<Reading />
							)}
							{editing === null ? null : (
								<ReleasePicker
									releaseUid={releaseUid}
									releases={editing.releases}
									onPick={(release, seen) => editing.edit("release", release, seen)}
									arriving={arriving("release")}
									beside={
										releaseUid === null
											? undefined
											: besideName(releaseName, releaseLink, "a release")
									}
								/>
							)}
						</span>
						<FieldExtras editing={editing} field="release" issue={issue} />
					</Property>
				) : null}
				{read === null || read.shippedIn.length === 0 ? null : (
					<Property label="Shipped">
						<ul className="flex flex-col">
							{read.shippedIn.map((entry) => (
								<li key={entry.uid}>
									<Link
										{...place}
										to="/projects/$ref/releases/$release"
										params={{ ref: project, release: entry.uid }}
										data-shipped-in={entry.id ?? entry.uid}
										className="flex min-w-0 items-start gap-1.5 py-1 underline-offset-4 hover:underline"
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
				)}
				{read !== null && shows("estimate") ? (
					<Property label="Estimate">
						{editing === null ? (
							<Plain>
								{read.issue.estimate === null ? null : estimateText(read.issue.estimate)}
							</Plain>
						) : (
							<EstimateEditor
								value={read.issue.estimate}
								name={`Estimate: ${read.issue.estimate === null ? "None" : estimateText(read.issue.estimate)}`}
								trigger={
									read.issue.estimate === null ? <Unset /> : estimateText(read.issue.estimate)
								}
								onSave={(estimate, seen) => editing.edit("estimate", estimate, seen)}
								arriving={arriving("estimate")}
							/>
						)}
						<FieldExtras editing={editing} field="estimate" issue={read.issue} />
					</Property>
				) : null}
				{read !== null && shows("due") ? (
					<Property label="Due">
						{editing === null ? (
							<Plain>{read.issue.due}</Plain>
						) : (
							<DueEditor
								value={read.issue.due}
								name={`Due date: ${read.issue.due ?? "None"}`}
								trigger={read.issue.due ?? <Unset />}
								onSave={(due, seen) => editing.edit("due", due, seen)}
								arriving={arriving("due")}
							/>
						)}
						<FieldExtras editing={editing} field="due" issue={read.issue} />
					</Property>
				) : null}
			</Group>
			<Group>
				{read === null ? null : (
					<WaitsLine
						read={read}
						project={project}
						editing={editing}
						arriving={arriving("waits")}
						says
					/>
				)}
				{read === null || read.blocks.length === 0 ? null : (
					<Property label="Blocks">
						<IssueLinks issues={read.blocks} project={project} kind="blocks" />
					</Property>
				)}
				{read !== null &&
				(read.related.length > 0 || adding === "related" || says(linking, "related")) ? (
					<Property label="Related">
						{read.related.length === 0 ? null : (
							<IssueLinks
								issues={read.related}
								project={project}
								kind="related"
								onRemove={
									linking === null
										? undefined
										: (b) => linking.link({ kind: "unrelate", ref: linkRef(b) })
								}
							/>
						)}
						{linking === null || adding !== "related" ? null : (
							<AddLink
								label="Relate to an issue"
								placeholder="Add an issue ID…"
								onAdd={(ref) => linking.link({ kind: "relate", ref })}
								onLeave={() => setAdding(null)}
							/>
						)}
						<LinkExtras linking={linking} line="related" />
					</Property>
				) : null}
				{read !== null &&
				(read.duplicateOf !== null || adding === "duplicate" || says(linking, "duplicate")) ? (
					<Property label="Duplicate of">
						{read.duplicateOf !== null ? (
							<IssueLinks
								issues={[read.duplicateOf]}
								project={project}
								kind="duplicate-of"
								onRemove={
									linking === null
										? undefined
										: () => linking.link({ kind: "duplicate", ref: null })
								}
							/>
						) : linking === null || adding !== "duplicate" ? null : (
							<span>
								<AddLink
									label="Mark a duplicate of"
									placeholder="Duplicate of issue ID…"
									onAdd={(ref) => {
										linking.link({ kind: "duplicate", ref, keepStatus });
										setAdding(null);
									}}
									onLeave={(escaped) => {
										if (escaped) setAdding(null);
									}}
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
							</span>
						)}
						<LinkExtras linking={linking} line="duplicate" />
					</Property>
				) : null}
				{read === null || read.duplicates.length === 0 ? null : (
					<Property label="Duplicates">
						<IssueLinks issues={read.duplicates} project={project} kind="duplicates" />
					</Property>
				)}
				{read !== null &&
				(read.documents.length > 0 || adding === "documents" || says(linking, "documents")) ? (
					<Property label="Docs">
						<div className="flex min-w-0 items-start">
							{read.documents.length === 0 ? null : (
								<ul data-linked-docs="" className="flex min-w-0 flex-1 flex-col">
									{read.documents.map((document) => (
										<LinkedDocRow
											key={document.path}
											document={document}
											project={project}
											onRemove={
												linking === null
													? undefined
													: () => linking.link({ kind: "undocument", ref: document.path })
											}
										/>
									))}
								</ul>
							)}
							{editing === null ||
							(read.documents.length === 0 && adding !== "documents") ? null : (
								<DocumentPicker
									projectUid={editing.projectUid}
									left={read.documents.map(({ path }) => path)}
									field="documents"
									name="Link a document"
									label="Link a document"
									placeholder="Title, ID or path…"
									trigger={read.documents.length === 0 ? <Unset /> : <Another />}
									beside={read.documents.length > 0}
									onPick={(path) => editing.linking.link({ kind: "document", ref: path })}
									arriving={arriving("documents")}
								/>
							)}
						</div>
						<LinkExtras linking={linking} line="documents" />
					</Property>
				) : null}
			</Group>
			{read === null && !final ? <Waiting lines={2} /> : null}
			{addable.length === 0 ? null : (
				<AddProperty buttonRef={add} addable={addable} onAdd={setAdding} />
			)}
			{children}
			{draft ? null : (
				<div className="flex flex-col gap-1 border-t border-border/60 py-3 text-muted-foreground text-xs">
					<span>
						{read?.issue.created_at ? (
							<>
								Created{" "}
								<time
									dateTime={read.issue.created_at}
									title={fullTime(read.issue.created_at)}
									data-created=""
								>
									{shortTime(read.issue.created_at)}
								</time>
							</>
						) : null}
						{issue.updated_at === null ? null : (
							<>
								{read?.issue.created_at ? ", changed " : "Changed "}
								<time
									dateTime={issue.updated_at}
									title={`${fullTime(issue.updated_at)}, when the file last changed on this machine`}
									data-updated=""
								>
									{shortTime(issue.updated_at)}
								</time>
							</>
						)}
					</span>
					<span data-issue-file="" className="break-all font-mono text-[11px] leading-4">
						{issue.file}
						{issue.revision === null ? null : (
							<span title={issue.revision}>
								{" "}
								{issue.revision.replace(/^sha256:/, "").slice(0, 12)}
							</span>
						)}
					</span>
				</div>
			)}
		</div>
	);
}

/** Whether the field has something to say (a refusal, a conflict), so its line stays though it is empty. */
function tells(editing: Editing | null, field: EditField): boolean {
	return (
		editing?.conflict?.field === field ||
		editing?.notices.some((notice) => notice.field === field) === true
	);
}

/** The same for a line of links. */
function says(linking: Linking | null, line: LinkLine): boolean {
	return linking?.notices.some((notice) => notice.line === line) === true;
}

/** What the last change of this line's links said, under them. */
function LinkExtras({
	linking,
	line,
}: {
	linking: Linking | null;
	line: LinkLine;
}): ReactElement | null {
	const notice = linking?.notices.find((each) => each.line === line);
	return linking == null || notice === undefined ? null : (
		<LinkNoticeView notice={notice} linking={linking} />
	);
}

/** An empty value while its editor is open to fill it. */
function Unset(): ReactElement {
	return <span className="text-muted-foreground">None</span>;
}

/** The mark of the button that adds one more to a line of links. */
function Another(): ReactElement {
	return <Plus className="size-3.5" strokeWidth={1.5} aria-hidden="true" />;
}

/** The mark of the picker beside a value that is a link. */
function Change(): ReactElement {
	return <ChevronsUpDown className="size-3.5" strokeWidth={1.5} aria-hidden="true" />;
}

/**
 * Keeps focus near where it was when what had it goes away: a property cleared, a block or a link removed. It goes to
 * the line's own editor while the line stays, else to `fallback`. A press elsewhere, or focus moved on, ends it.
 */
function useFocusKept(
	within: RefObject<HTMLElement | null>,
	fallback: RefObject<HTMLElement | null>,
): void {
	const held = useRef<{ readonly element: HTMLElement; readonly line: Element | null } | null>(
		null,
	);
	useEffect(() => {
		const onFocus = (event: FocusEvent): void => {
			const { target } = event;
			held.current =
				target instanceof HTMLElement && within.current?.contains(target) === true
					? { element: target, line: target.closest("[data-property]") }
					: null;
		};
		const onPress = (event: PointerEvent): void => {
			if (!(event.target instanceof Node) || within.current?.contains(event.target) !== true) {
				held.current = null;
			}
		};
		document.addEventListener("focusin", onFocus);
		document.addEventListener("pointerdown", onPress, true);
		return () => {
			document.removeEventListener("focusin", onFocus);
			document.removeEventListener("pointerdown", onPress, true);
		};
	}, [within]);
	useLayoutEffect(() => {
		const was = held.current;
		if (was === null || was.element.isConnected || document.activeElement !== document.body) return;
		held.current = null;
		const next =
			was.line?.isConnected === true ? was.line.querySelector<HTMLElement>("[data-edit]") : null;
		(next ?? fallback.current)?.focus({ preventScroll: true });
	});
}

type Read = Extract<Shown, { readonly kind: "full" }>;

interface LineProps {
	readonly read: Read;
	readonly project: string;
	readonly editing: Editing | null;
	readonly arriving?: Arriving | undefined;
}

/** The parent (ADR 0017): a link to it, and the picker that moves the issue under another one or none. */
function ParentLine({ read, project, editing, arriving }: LineProps): ReactElement {
	const uid = read.issue.parent_uid ?? null;
	const row = editing?.issues?.find((issue) => issue.uid === uid);
	// The read says it until the page has changed it; the list knows the new one meanwhile.
	const parent: Blocker | null =
		uid === null
			? null
			: read.parent?.uid === uid
				? read.parent
				: row === undefined
					? null
					: { uid, resolved: true, id: row.id, title: row.title, status: row.status };
	const name =
		uid === null
			? "None"
			: parent === null
				? uid
				: parent.resolved
					? titled(parent.id, parent.title)
					: "Not in this project";
	return (
		<Property label="Parent">
			<span className="flex min-w-0 items-center">
				{uid === null ? null : parent === null ? (
					<Unnamed uid={uid} />
				) : (
					<span className="min-w-0 flex-1">
						<IssueLinks issues={[parent]} project={project} kind="parent" />
					</span>
				)}
				{editing === null ? null : (
					<IssuePicker
						projectUid={editing.projectUid}
						value={uid}
						none="No parent"
						left={read.issue.uid === null ? [] : [read.issue.uid]}
						field="parent"
						name={`Parent: ${name}`}
						label="Find the parent"
						placeholder="ID or words of its title…"
						trigger={uid === null ? <Unset /> : <Change />}
						beside={uid !== null}
						onPick={(parentRef, seen) => editing.edit("parent", parentRef, seen)}
						arriving={arriving}
					/>
				)}
			</span>
			<FieldExtras editing={editing} field="parent" issue={read.issue} />
		</Property>
	);
}

/** The milestone (ADR 0017): a link to it, and the picker beside it. */
function MilestoneLine({ read, project, editing, arriving }: LineProps): ReactElement {
	const place = useLinkPlace();
	const uid = read.issue.milestone_uid ?? null;
	const link = read.milestone?.uid === uid ? read.milestone : null;
	const choice = editing?.milestones?.find((milestone) => milestone.uid === uid);
	const id = link?.id ?? choice?.id ?? null;
	const title = link?.title ?? choice?.title ?? id;
	const done = (link?.status ?? choice?.status) === "done";
	const name =
		uid === null
			? "None"
			: link?.resolved === false
				? "Not a milestone of this project"
				: (title ?? uid);
	return (
		<Property label="Milestone">
			<span className="flex min-w-0 items-center">
				{uid === null ? null : link?.resolved === false ? (
					<Unresolved data={{ "data-milestone": "" }} uid={uid}>
						Not a milestone of this project
					</Unresolved>
				) : id === null ? (
					<Unnamed uid={uid} />
				) : (
					<Link
						{...place}
						to="/projects/$ref/milestones/$milestone"
						params={{ ref: project, milestone: id }}
						data-milestone={id}
						title={titled(id, title)}
						className={VALUE_LINK}
					>
						<ValueIcon icon={Flag} done={done} />
						<span className="truncate">{title}</span>
						{done ? <Aside>Done</Aside> : null}
					</Link>
				)}
				{editing === null ? null : (
					<MilestonePicker
						milestones={editing.milestones}
						value={uid}
						field="milestone"
						name={`Milestone: ${name}`}
						label="Find a milestone"
						placeholder="ID or words of its title…"
						trigger={uid === null ? <Unset /> : <Change />}
						beside={uid !== null}
						onPick={(milestone, seen) => editing.edit("milestone", milestone, seen)}
						arriving={arriving}
					/>
				)}
			</span>
			<FieldExtras editing={editing} field="milestone" issue={read.issue} />
		</Property>
	);
}

/** What the issue waits on (ADR 0013), each with ×, and the picker that adds one; nothing while there is none. */
function WaitsLine({
	read,
	project,
	editing,
	arriving,
	says: here = false,
}: LineProps & {
	/** What the last change said is under this line, not somewhere else. */
	readonly says?: boolean;
}): ReactElement | null {
	const { blockers } = read;
	const linking = editing?.linking ?? null;
	const told = here && says(linking, "waits");
	if (blockers.length === 0 && arriving === undefined && !told) return null;
	return (
		<Property label="Waits on">
			<div className="flex min-w-0 items-start">
				{blockers.length === 0 ? null : (
					<div className="min-w-0 flex-1">
						<IssueLinks
							issues={blockers}
							project={project}
							kind="blocked-by"
							// By UID, as the file has it: one that names nothing any more can go too.
							onRemove={
								linking === null ? undefined : (b) => linking.link({ kind: "unwait", ref: b.uid })
							}
						/>
					</div>
				)}
				{editing === null || (blockers.length === 0 && arriving === undefined) ? null : (
					<IssuePicker
						projectUid={editing.projectUid}
						left={[
							...(read.issue.uid === null ? [] : [read.issue.uid]),
							...blockers.map((b) => b.uid),
						]}
						across
						field="waits"
						name="Wait on an issue"
						label="Find an issue to wait on"
						placeholder="ID or words of its title…"
						trigger={blockers.length === 0 ? <Unset /> : <Another />}
						beside={blockers.length > 0}
						onPick={(ref) => {
							if (ref !== null) editing.linking.link({ kind: "wait", ref });
						}}
						arriving={arriving}
					/>
				)}
			</div>
			{here ? <LinkExtras linking={linking} line="waits" /> : null}
		</Property>
	);
}

/** What a picker beside its value's link is called: the value, that it names nothing here, or that it is being read. */
function besideName(
	name: string | null,
	link: { readonly resolved: boolean } | null | undefined,
	what: string,
): string {
	if (link?.resolved === false) return `Not ${what} of this project`;
	return name ?? "Reading";
}

const titled = (id: string | null | undefined, title: string | null): string =>
	[id, title === id ? null : title].filter((each) => each != null).join(" ");

const VALUE_LINK =
	"flex min-h-7 min-w-0 flex-1 items-center gap-1.5 rounded-sm underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid";

/**
 * The pane and a narrow page (SHIP-433.2): status, priority and assignee under the title, and every property from
 * Properties, so the issue's text starts on the first screen.
 */
export function PropertyChips({
	shown,
	project,
	final,
	editing,
}: {
	shown: Shown | null;
	project: string;
	final: boolean;
	editing: Editing | null;
}): ReactElement {
	const states = useStates();
	const [open, setOpen] = useState(false);
	const issue = shown?.issue;
	const read = shown?.kind === "full" ? shown : null;
	const button = useRef<HTMLButtonElement>(null);
	const blocks = useRef<HTMLDListElement>(null);
	useFocusKept(blocks, button);
	return (
		<section
			aria-label="Properties"
			data-property-chips=""
			className="flex flex-wrap items-center gap-2 text-sm"
		>
			{issue === undefined ? (
				<Reading />
			) : editing === null ? (
				<>
					<span className={CHIP}>
						<StatusIcon status={issue.status} />
						{issue.status === null ? "None" : statusLabel(issue.status, states)}
					</span>
					<span className={CHIP}>
						<PriorityIcon priority={issue.priority} />
						{priorityText(issue.priority)}
					</span>
					<span className={CHIP}>{issue.assignee ?? "Unassigned"}</span>
				</>
			) : (
				<div className="contents [&_[data-edit]]:h-7 [&_[data-edit]]:w-auto [&_[data-edit]]:max-w-48 [&_[data-edit]]:border [&_[data-edit]]:border-border [&_[data-edit]]:px-2.5 [&_[data-edit]]:mx-0">
					<StatusPicker
						status={issue.status}
						states={states}
						onPick={(status, seen) => editing.edit("status", status, seen)}
					/>
					<PriorityPicker
						priority={issue.priority}
						onPick={(priority, seen) => editing.edit("priority", priority, seen)}
					/>
					<AssigneePicker
						assignee={issue.assignee}
						suggestions={editing.assignees}
						onPick={(assignee, seen) => editing.edit("assignee", assignee, seen)}
					/>
				</div>
			)}
			<Popover
				open={open}
				onOpenChange={(next, details) => {
					// A form opened from here holds what is typed in it: only Esc or its Cancel lets that go.
					if (!next && details.reason !== "escape-key" && hasTyped()) details.cancel();
					else setOpen(next);
				}}
			>
				<PopoverTrigger
					ref={button}
					render={
						<Button variant="ghost" size="sm" data-properties-open="" disabled={shown === null} />
					}
				>
					Properties
					<ChevronDown strokeWidth={1.5} aria-hidden="true" />
				</PopoverTrigger>
				<PopoverContent
					aria-label="Properties"
					align="end"
					className="max-h-(--available-height) w-80 overflow-y-auto px-4 py-1 max-sm:w-(--available-width)"
				>
					<IssueProperties shown={shown} project={project} final={final} editing={editing} />
				</PopoverContent>
			</Popover>
			{/* What needs the person is never only behind Properties: a block, and why an edit didn't land. */}
			{issue === undefined || open ? null : (
				<>
					{issue.blocked || (read !== null && read.blockers.length > 0) ? (
						<dl ref={blocks} data-property-blocked="" className="flex w-full flex-col">
							<BlockedLines issue={issue} editing={editing} />
							{read === null ? null : <WaitsLine read={read} project={project} editing={editing} />}
						</dl>
					) : null}
					<div className="w-full empty:hidden">
						{EDITABLE.map((field) => (
							<FieldExtras key={field} editing={editing} field={field} issue={issue} />
						))}
						{editing?.linking?.notices.map((notice) => (
							<LinkNoticeView key={notice.line} notice={notice} linking={editing.linking} />
						))}
					</div>
				</>
			)}
		</section>
	);
}

/** Every field edited here, but for the title, which says so itself. */
const EDITABLE = [
	"status",
	"priority",
	"assignee",
	"delegate",
	"labels",
	"epic",
	"cycle",
	"release",
	"type",
	"parent",
	"milestone",
	"due",
	"estimate",
	"blocked",
] as const satisfies readonly EditField[];

const CHIP = "inline-flex h-7 max-w-48 items-center gap-1.5 truncate rounded-sm border px-2.5";

/**
 * ADR 0012: the type, note, next action and who acts next; none of them mean anything while it isn't blocked. Each line
 * opens the one form at its own part, and Unblock is beside the first.
 */
function BlockedLines({
	issue,
	editing,
	arriving,
	says: here = false,
}: {
	issue: Shown["issue"];
	editing: Editing | null;
	arriving?: Arriving | undefined;
	/** What the last change said is under this line, not somewhere else. */
	says?: boolean;
}): ReactElement | null {
	const block = blockOf(issue);
	if (editing === null) return block === null ? null : <BlockedRead block={block} />;
	const told = here && tells(editing, "blocked");
	if (block === null && arriving === undefined && !told) return null;
	const type =
		block === null
			? null
			: block.type === null
				? "Type unspecified"
				: BLOCKED_TYPE_LABEL[block.type];
	const save = (next: Block, seen: Block | null): void => editing.edit("blocked", next, seen);
	return (
		<>
			<Property label="Blocked">
				<span className="relative block">
					<BlockEditor
						value={block}
						name={`Blocked: ${[type ?? "None", block?.reason].filter((each) => each != null).join(", ")}`}
						trigger={
							block === null ? (
								<Unset />
							) : (
								<span className="flex min-w-0 flex-col py-1">
									<span className="pr-18 text-destructive">{type}</span>
									{/* A space between them, for whoever hears the two as one. */ " "}
									{block.reason === null ? null : (
										<span className="wrap-anywhere">{block.reason}</span>
									)}
								</span>
							)
						}
						onSave={save}
						arriving={arriving}
					/>
					{block === null ? null : (
						<Button
							variant="ghost"
							size="sm"
							// Over the end of the first line, so the reason under it has the whole width.
							className="absolute top-0 right-0"
							data-unblock=""
							onClick={() => editing.edit("blocked", null, block)}
						>
							Unblock
						</Button>
					)}
				</span>
				{told ? <FieldExtras editing={editing} field="blocked" issue={issue} /> : null}
			</Property>
			{block?.next == null ? null : (
				<Property label="Next action">
					<BlockEditor
						value={block}
						first="next"
						name={`Next action: ${block.next}`}
						trigger={<span className="wrap-anywhere py-1">{block.next}</span>}
						onSave={save}
					/>
				</Property>
			)}
			{block?.owner == null ? null : (
				<Property label="Next by">
					<BlockEditor
						value={block}
						first="owner"
						name={`Next by: ${block.owner}`}
						trigger={<span className="wrap-anywhere">{block.owner}</span>}
						onSave={save}
					/>
				</Property>
			)}
		</>
	);
}

/** The same lines, only read. */
function BlockedRead({ block }: { block: Block }): ReactElement {
	return (
		<>
			<Property label="Blocked">
				<span className="flex flex-col py-1">
					<span className="text-destructive">
						{block.type === null ? "Type unspecified" : BLOCKED_TYPE_LABEL[block.type]}
					</span>
					{block.reason === null ? null : <span className="break-words">{block.reason}</span>}
				</span>
			</Property>
			{block.next === null ? null : (
				<Property label="Next action">
					<span className="block break-words py-1">{block.next}</span>
				</Property>
			)}
			{block.owner === null ? null : (
				<Property label="Next by">
					<Plain>{block.owner}</Plain>
				</Property>
			)}
		</>
	);
}

/** The properties an issue doesn't have yet; picking one shows its line, open to be filled. */
function AddProperty({
	buttonRef,
	addable,
	onAdd,
}: {
	buttonRef: React.RefObject<HTMLButtonElement | null>;
	addable: readonly Addable[];
	onAdd: (field: Addable) => void;
}): ReactElement {
	/** Whether the menu closes for a pick, whose line takes focus itself. */
	const forPick = useRef(false);
	return (
		<Menu
			onOpenChange={(open, { reason }) => {
				if (open) forPick.current = false;
				// At once, so the next Tab goes on from here (`useFocusBack`).
				else if (reason === "escape-key") buttonRef.current?.focus({ preventScroll: true });
			}}
		>
			<MenuTrigger
				ref={buttonRef}
				data-add-property=""
				className="mb-2 flex h-7 w-full items-center gap-1.5 rounded-sm text-left text-muted-foreground text-sm outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid"
			>
				<Plus className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
				Add property
			</MenuTrigger>
			{/* After a pick, focus is the new line's to take: given back to the button first, it would close that line. */}
			<MenuContent
				className="max-h-(--available-height) min-w-44 overflow-y-auto"
				finalFocus={() => !forPick.current}
			>
				{addable.map((field) => (
					<MenuItem
						key={field}
						data-add-property-option={field}
						onClick={() => {
							forPick.current = true;
							// In the same event, so what is typed next is already the new line's.
							onAdd(field);
						}}
					>
						{ADDABLE_LABEL[field]}
					</MenuItem>
				))}
			</MenuContent>
		</Menu>
	);
}

/** Lines of properties, apart from the others by a rule; nothing when none of them is set. */
function Group({ children }: { children: ReactNode }): ReactElement {
	return (
		<dl className="flex flex-col border-border/60 py-2.5 empty:hidden [&:not(:first-child)]:border-t">
			{children}
		</dl>
	);
}

function Property({ label, children }: { label: string; children: ReactNode }): ReactElement {
	return (
		<div data-property={label} className="flex min-h-7 gap-2">
			<dt className="w-[76px] shrink-0 text-muted-foreground text-xs leading-7">{label}</dt>
			<dd className="min-w-0 flex-1 text-sm">{children}</dd>
		</div>
	);
}

/** A value that is only read. */
function Plain({ children }: { children: ReactNode }): ReactElement {
	return <span className="flex min-h-7 min-w-0 items-center gap-1.5">{children}</span>;
}

function Aside({ children }: { children: ReactNode }): ReactElement {
	return <span className="shrink-0 text-muted-foreground text-xs">{children}</span>;
}

function ValueIcon({
	icon: Icon,
	done = false,
}: {
	icon: LucideIcon;
	done?: boolean;
}): ReactElement {
	return (
		<Icon
			className={cn("size-3.5 shrink-0", done ? "text-status-done" : "text-muted-foreground")}
			strokeWidth={1.5}
			aria-hidden="true"
		/>
	);
}

/** A value still being read. */
function Reading(): ReactElement {
	return (
		<span data-reading="" className="flex min-h-7 flex-1 items-center">
			<span className="sr-only">Reading…</span>
			<span aria-hidden="true" className="h-3 w-24 rounded-sm bg-muted" />
		</span>
	);
}

/** A record whose name isn't read yet: its ID, since nothing says yet that it is missing. */
function Unnamed({ uid }: { uid: string }): ReactElement {
	return (
		<span
			data-reading=""
			title={uid}
			className="min-w-0 flex-1 truncate font-mono text-muted-foreground text-xs"
		>
			{uid}
		</span>
	);
}

/** Properties still being read: how many there are isn't known, so they have no names. */
function Waiting({ lines }: { lines: number }): ReactElement {
	return (
		<div data-properties-reading="" aria-hidden="true" className="flex flex-col py-2.5">
			{Array.from({ length: lines }, (_, line) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: the lines are all alike and never move.
				<span key={line} className="flex h-7 items-center gap-2">
					<span className="h-3 w-14 rounded-sm bg-muted" />
					<span className="ml-3 h-3 w-24 rounded-sm bg-muted" />
				</span>
			))}
		</div>
	);
}

/** A record the issue names that the project doesn't have. */
function Unresolved({
	uid,
	data,
	children,
}: {
	uid: string;
	data: Readonly<Record<`data-${string}`, string>>;
	children: string;
}): ReactElement {
	return (
		<span
			{...data}
			title={uid}
			className="flex min-h-7 min-w-0 flex-1 items-center gap-1.5 text-muted-foreground"
		>
			<AlertTriangle
				className="size-3.5 shrink-0 text-status-progress"
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			{children}
		</span>
	);
}

/**
 * Issues the open one waits on, blocks, belongs to, is related to or duplicates (ADR 0031): each its state's icon and
 * its ID, opening it, its title and state on hover; one that names no issue in the project says so. With `onRemove`,
 * each has a button that removes its link.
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
	const place = useLinkPlace();
	return (
		<ul data-issue-links={kind} className="flex flex-wrap gap-x-3">
			{issues.map((b) => (
				<li
					key={`${b.project_uid ?? ""}/${b.uid}`}
					className="flex min-h-7 min-w-0 max-w-full items-center gap-x-1.5"
				>
					{b.project_uid !== undefined ? (
						<CrossLink issue={b} />
					) : b.resolved && b.id !== null ? (
						<Link
							{...place}
							to="/projects/$ref/issues/$issue"
							search
							params={{ ref: project, issue: b.id }}
							title={`${b.title ?? "Untitled"} (${b.status === null ? "No status" : statusLabel(b.status, states)})`}
							className="flex min-w-0 items-center gap-1.5 rounded-sm underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid"
						>
							<StatusIcon status={b.status} />
							<span className="shrink-0 font-mono text-[13px]">{b.id}</span>
							{kind === "parent" && b.title !== null ? (
								// The parent is one issue: its title says what the work belongs to.
								<span className="truncate">{b.title}</span>
							) : null}
						</Link>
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
	const place = useLinkPlace();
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
						{...place}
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

/** A linked document: its title opening its page, or, when it doesn't resolve, its path and why, muted. */
function LinkedDocRow({
	document,
	project,
	onRemove,
}: {
	document: LinkedDocument;
	project: string;
	onRemove?: (() => void) | undefined;
}): ReactElement {
	const place = useLinkPlace();
	const remove =
		onRemove === undefined ? null : (
			<RemoveLink label={`Remove ${document.path}`} onRemove={onRemove} />
		);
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
				{remove}
			</li>
		);
	}
	return (
		<li className="flex min-w-0 items-center">
			<Link
				{...place}
				to="/projects/$ref/docs/$"
				params={{ ref: project, _splat: document.path }}
				data-linked-doc={document.path}
				title={document.path}
				className="flex min-h-7 min-w-0 items-center gap-1.5 underline-offset-4 hover:underline"
			>
				<FileText
					className="size-3.5 shrink-0 text-muted-foreground"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
				<span className="min-w-0 truncate">{document.title ?? document.path}</span>
			</Link>
			{remove}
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
		<Property label="Claimed">
			<span
				data-claimed-by=""
				title={`${holderVia(claim)}, claimed ${fullTime(claim.claimed_at)}`}
				className="block truncate leading-7"
			>
				{claim.actor}{" "}
				<span className="text-muted-foreground">until {shortTime(claim.expires_at)}</span>
			</span>
			{delegate === null ? null : (
				<span
					data-claim-delegate={past ? "other" : "delegate"}
					className="block pb-1 text-muted-foreground text-xs"
				>
					{past ? `Not the delegate (${delegate})` : "The delegate is working on it"}
				</span>
			)}
		</Property>
	);
}
