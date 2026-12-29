import {
	type Blocker,
	type ChangeReview,
	CLAIM_PROTECTED_FIELDS,
	type ClaimHolder,
	type CriteriaEdit,
	type CrossProjectEntry,
	type DependencyEdit,
	type Diagnostic,
	type EditIssueInput,
	type Estimate,
	type FieldChange,
	type IssueDetail,
	type IssueEdit,
	type IssueMove,
	type IssueReopen,
	type IssueStatus,
	type IssueSummary,
	type LinkEntry,
	type MoveReason,
	type Outcome,
	type OverrideVia,
	type ProjectDetail,
	REVIEWS_FOLDER,
	type SectionEdit,
	type SkippedReason,
	type TextField,
} from "@shipfr/contracts";
import {
	applyBodyLines,
	type BodyLineEdit,
	editSource,
	formatNewFile,
	readPlan,
	revisionOf,
} from "@shipfr/markdown";
import {
	attributionOf,
	fenceCheck,
	holdsLiveClaim,
	liveClaimOf,
	parseActor,
	parseHolder,
} from "./claims.ts";
import { loadCompletionFiles } from "./completion-gates.ts";
import { criteriaEditOf, flipsABox, planCriteria, planHolds, readCriteria } from "./criteria.ts";
import {
	crossBlocker,
	crossReader,
	type LinkedSet,
	loadNamed,
	resolveCrossPrerequisite,
} from "./cross-projects.ts";
import { loadCycles, localToday, resolveCycleAsk } from "./cycles.ts";
import { blockerOf, nextBlockedBy, splitLinks, unreadWarning } from "./dependencies.ts";
import { DESCRIPTION_REPLACES, planDescription } from "./description.ts";
import { findDocument, refusedDocument } from "./docs.ts";
import {
	type AskedValues,
	type DocumentEdit,
	nextLabels,
	parseAskedValues,
	statusWord,
	text,
} from "./edit-values.ts";
import { EPIC, loadEpics } from "./epics.ts";
import { publish } from "./events.ts";
import { loadIssueEvidence } from "./evidence.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { fileNameId } from "./issue-ids.ts";
import { type IssueFile, progressOfBody, summarizeIssue } from "./issue-view.ts";
import { findIssue, type IssueRef, loadProjectIssues, parseIssueRef, refOf } from "./issues.ts";
import {
	checkDryRun,
	dryRunWrite,
	interrupted,
	isCycleWrite,
	isDescriptorWrite,
	isEpicWrite,
	isExecutionWrite,
	isMilestoneWrite,
	isReleaseWrite,
	journaledWrite,
	type WriteSession,
} from "./journal.ts";
import { loadMilestones, resolveMilestone } from "./milestones.ts";
import {
	moveReasons,
	needsCompletionFiles,
	overrideOf,
	parseDryRun,
	parseMoveOptions,
	refusedMove,
} from "./move.ts";
import { caught, failure, success } from "./outcome.ts";
import {
	moveReviewFields,
	nextReviewIdNow,
	overrideNeedsPerson,
	skippedOf,
} from "./override-review.ts";
import { parentCyclePath, resolveParent } from "./parents.ts";
import { resolveLinkTarget } from "./planning-records.ts";
import type {
	ClaimState,
	Clock,
	ContentReader,
	ContentStore,
	EventSink,
	FieldEdit,
	FieldsEdit,
	GitReader,
	IdGenerator,
	InterruptedWrite,
	IssueWrite,
	ProjectLocks,
	Registry,
	ReviewSeals,
	RuntimeStore,
	WriteJournal,
} from "./ports.ts";
import { entryOf, viewProject } from "./project-view.ts";
import {
	type NextDuplicate,
	type NextRelated,
	nextDuplicate,
	nextRelated,
} from "./related-links.ts";
import {
	loadReleases,
	readReleasesForLinks,
	resolveReleaseTarget,
	shippedInOf,
} from "./releases.ts";
import { isReopen, reopenConsequences } from "./reopen.ts";
import { loadIssueReviews } from "./reviews.ts";
import { revisionRequired, WHOLE_BODY } from "./revision-required.ts";
import { planSectionWrite } from "./sections.ts";
import { planTaskItem } from "./task-items.ts";
import { wholeSeconds } from "./time.ts";
import { checkWorkflowValid, readWorkflow, statesOf } from "./workflow.ts";
import { decorate, withWriteLock } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";

/** A full revision, or `sha256:` and at least the first 12 hex digits of one, as `issue show` prints it. */
const REVISION = /^sha256:[0-9a-f]{12,64}$/i;
const FULL_REVISION_LENGTH = "sha256:".length + 64;

interface EditPorts {
	readonly content: ContentStore;
	readonly registry: Registry;
	readonly git: GitReader;
	readonly locks: ProjectLocks;
	readonly clock: Clock;
	readonly runtime: RuntimeStore;
	/** To seal an override's review, and check the seals of the issue's reviews for the gates (ADR 0026). */
	readonly seals: ReviewSeals;
	readonly ids: IdGenerator;
	readonly events?: EventSink;
}

/** How often an override's review name that appeared after the scan is numbered again before giving up. */
const REVIEW_ATTEMPTS = 3;

/** The longest key an other side's key keeps as it is: with `:side-<n>`, it stays within a key's 128 characters. */
const SIDE_KEY_PREFIX_MAX = 118;
const encoder = new TextEncoder();

/**
 * The idempotency key of a related removal's n-th other side: `<key>:side-<n>`. A key too long for that is replaced by
 * `h-` and the SHA-256 of the whole key, so two keys that share their first characters never share a side's key.
 */
export function sideKey(key: string, n: number): string {
	const prefix =
		key.length <= SIDE_KEY_PREFIX_MAX
			? key
			: `h-${revisionOf(encoder.encode(key)).slice("sha256:".length)}`;
	return `${prefix}:side-${n}`;
}

/**
 * Changes an issue's title, status, blocked keys, priority, assignee, labels, estimate, due date, dependencies,
 * linked documents, body and acceptance criteria or Definition of Done items in one write (SHIP-25, SHIP-35, SHIP-64,
 * SHIP-83, SHIP-76, SHIP-77, SHIP-84). Every value is checked first. Under the project lock, core reads the project and every issue
 * file again, refuses a file ShipFR must not write, checks the expected revision, and asks the writer to splice only
 * the values that differ into bytes that still have the revision core read, so no change made after that read is
 * ever overwritten. The write is recorded in the write journal (`journaledWrite`). With an idempotency key, a repeated
 * call returns the first one's result. An issue whose interrupted write found it changed (a blocked entry) is
 * written again only by an edit that names its current revision: the caller has seen it as it is. An edit with
 * only an expected revision changes nothing and checks the revision.
 *
 * An edit that sets a field a claim protects (status and the blocked keys; decision-28, ADR 0012) is fenced under the lock, before the revision is
 * checked (SHIP-39): on an issue someone holds only the holder may set it, and a caller whose own claim ended other
 * than by its release must claim again (`fenceCheck`). It gets its values back in the conflict; nothing is written.
 * Checking or unchecking a criterion is fenced the same way, by a criteria command or by a new body that changes a
 * box (ADR 0012); adding and removing items stay open.
 */
export async function editIssue(
	ports: EditPorts,
	project: ProjectDetail,
	input: Omit<EditIssueInput, "scope">,
	/** The project the caller named (`scope.project`), if any, for the command a refusal names. */
	named?: string,
): Promise<Outcome<IssueEdit>> {
	const sides: OtherSide[] = [];
	const edited = await editOne(ports, project, input, sides, named);
	if (!edited.ok || sides.length === 0) return edited;
	// A related removal whose entry another issue holds (ADR 0031): that issue gets its own write, after this one's
	// lock is released, each keyed from this write's key so a retry repeats it at most once. Its failure, thrown or not,
	// is a warning: this issue's write stands.
	const others: IssueEdit[] = [];
	const warnings: Diagnostic[] = [];
	for (const [i, side] of sides.entries()) {
		const key =
			input.idempotency_key === undefined
				? {}
				: { idempotency_key: sideKey(input.idempotency_key, i + 1) };
		const other = await editOne(
			ports,
			side.project,
			{
				ref: side.uid,
				remove_related: [side.names],
				...key,
				...(input.holder === undefined ? {} : { holder: input.holder }),
				...(input.actor === undefined ? {} : { actor: input.actor }),
			},
			[],
		).catch((error: unknown) => caught<IssueEdit>(error));
		if (other.ok) {
			others.push(other.value);
			warnings.push(...other.warnings);
		} else {
			warnings.push({
				code: "link.other_side_unwritten",
				severity: "warning",
				message: `${side.shown} also holds the link, and couldn't be written: ${other.error.message}`,
				details: { ref: side.shown, error: other.error.code },
			});
		}
	}
	return {
		...edited,
		value: { ...edited.value, other_sides: others },
		warnings: [...edited.warnings, ...warnings],
	};
}

/** A refused move that only marking a duplicate asked for: its hint also says how to mark it without moving it. */
function keepStatusHint(refused: Outcome<IssueEdit>): Outcome<IssueEdit> {
	if (refused.ok) return refused;
	const keep =
		"To mark it a duplicate without moving it, add --keep-status (MCP: keep_status: true).";
	return {
		...refused,
		error: {
			...refused.error,
			hint: refused.error.hint === undefined ? keep : `${refused.error.hint} ${keep}`,
		},
	};
}

/** Another issue that holds a removed related entry naming the edited one, to be written on its own (ADR 0031). */
interface OtherSide {
	readonly project: ProjectDetail;
	readonly uid: string;
	/** The edited issue's UID, which its entry names. */
	readonly names: string;
	readonly shown: string;
}

async function editOne(
	ports: EditPorts,
	project: ProjectDetail,
	input: Omit<EditIssueInput, "scope">,
	/** Filled with the other issues a related removal must write next, once this write succeeded. */
	sides: OtherSide[],
	/** The project the caller named (`scope.project`), if any, for the command a refusal names. */
	named?: string,
): Promise<Outcome<IssueEdit>> {
	// The workflow as it is now, to check a status before the lock; it is read again, and the status with it, under it.
	const before = await readWorkflow(ports.content, project);
	const asked = parseAskedValues(input, {
		noneAllowed: input.expected_revision !== undefined,
		states: before.definition === null ? null : statesOf(before),
	});
	if (!asked.ok) return asked;
	const ref = parseIssueRef(input.ref);
	if (!ref.ok) return ref;
	const expected = parseExpectedRevision(input.expected_revision);
	if (!expected.ok) return expected;
	// A whole body, a description or a section's whole text replaces what the caller must have read (ADR 0035).
	const replaces =
		input.body !== undefined
			? WHOLE_BODY
			: input.description !== undefined
				? DESCRIPTION_REPLACES
				: asked.value.section?.mode === "set"
					? "Setting a section replaces its text, which you must have read"
					: null;
	if (replaces !== null) {
		const refused = revisionRequired<IssueEdit>(
			input.expected_revision,
			"issue",
			input.ref,
			replaces,
			named,
		);
		if (refused !== undefined) return refused;
	}
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	// A move only checked, or overridden by a person (ADR 0012, Moves and gates).
	const moving = parseMoveOptions(input);
	if (!moving.ok) return moving;
	const { check, override } = moving.value;
	// A reopen's reason and how it was made (ADR 0026, Reopening): for a move out of Done, checked under the lock.
	const reopenAsked = parseReopen(input);
	if (!reopenAsked.ok) return reopenAsked;
	// A dry run (SHIP-300.6): every check, nothing written.
	const dry = parseDryRun(input.dry_run, check);
	if (!dry.ok) return dry;
	const dryRun = dry.value;
	let holder: ClaimHolder | null = null;
	if (input.holder !== undefined) {
		const parsed = parseHolder(input.holder);
		if (!parsed.ok) return parsed;
		holder = parsed.value;
	}
	let actor: string | null = null;
	if (input.actor !== undefined) {
		const parsed = parseActor(input.actor);
		if (!parsed.ok) return parsed;
		actor = parsed.value;
	}
	const {
		holder: _holder,
		actor: _actor,
		idempotency_key: _key,
		check: _check,
		dry_run: _dryRun,
		via: _via,
		...submitted
	} = input;
	// Who the change event names: the holder (with its profile and session), else the caller's actor (a signed-in
	// browser's local user).
	const by = {
		...attributionOf(holder, actor),
		...(input.via === undefined ? {} : { via: input.via }),
	};
	// Who an appended section entry names (ADR 0017): the session's agent profile, else the actor.
	const author = holder?.agent ?? holder?.actor ?? actor;
	if (asked.value.section?.mode === "append" && author === null) {
		return failure(
			"invalid_input",
			"An appended entry names who wrote it, and this edit names no one. Nothing was written.",
			{
				hint: "Send an actor (the CLI's --actor, SHIPFR_ACTOR or your user name) or a claim holder.",
				details: { field: "actor" },
			},
		);
	}
	const fenced: string[] = CLAIM_PROTECTED_FIELDS.filter(
		(field) => (input as Readonly<Record<string, unknown>>)[field] !== undefined,
	);
	// Checking and unchecking criteria is the holder's on a claimed issue; adding and removing stay open (ADR 0012).
	const criteria = asked.value.criteria;
	if (criteria?.action === "check" || criteria?.action === "uncheck") fenced.push(criteria.section);
	// The holder and actor say who asks, not what is asked: a retry from another session with the same key still matches.
	// A dry run neither records nor replays a key.
	const keyed =
		key.value === null || dryRun
			? null
			: {
					key: key.value,
					operation: "issue.edit" as const,
					projectUid: project.uid,
					input: { ...submitted, idempotency_key: key.value },
				};

	// A dry run reads as `issue show` does, without the lock (whose file it would create); the write checks again.
	return withWriteLock(
		ports,
		project,
		async (gate) => {
			const write = (
				run: (session: WriteSession) => Promise<Outcome<IssueEdit>>,
			): Promise<Outcome<IssueEdit>> =>
				dryRun
					? dryRunWrite(ports, project, run)
					: journaledWrite(ports, project, "issue.edit", keyed, run);
			const written = await write(async (session) => {
				// Read again under the lock: another writer may have changed the project since it was resolved.
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const read = await loadProjectIssues(ports.content, current);
				if (!read.ok) return read;
				// While the workflow is invalid every issue write is refused (ADR 0012); the status is resolved against it.
				const workflow = checkWorkflowValid(current, read.value.workflow);
				if (!workflow.ok) return workflow;
				let values = asked.value;
				if (input.status !== undefined) {
					const status = statusWord(input.status, workflow.value.states);
					if (!status.ok) return status;
					values = { ...values, text: new Map(values.text).set("status", status.value) };
				}
				const loaded = { value: read.value.files };
				const found = findIssue(loaded.value, ref.value, current, "Edit");
				if (!found.ok) return found;
				const { name, detail } = found.value;
				// A file without a readable `id` is named by the ID its file name starts with, as `issue show` finds it.
				const shown = detail.id ?? fileNameId(name) ?? detail.uid ?? name;
				// Whether this write moves the issue only because it marks a duplicate: a refused move then says how to keep it.
				let impliedMove = false;
				// Marking a duplicate (ADR 0031) moves an open issue to the workflow's first `canceled` state in the same
				// write, through the move's gates and the claim fence, unless `keep_status` keeps it or a status is asked.
				if (
					values.duplicate?.ref != null &&
					!values.duplicate.keepStatus &&
					!values.text.has("status") &&
					detail.status !== null
				) {
					const states = workflow.value.states;
					const category = states.find((state) => state.slug === detail.status)?.category;
					if (category !== "done" && category !== "canceled") {
						const canceled = states.find((state) => state.category === "canceled");
						if (canceled === undefined) {
							return failure(
								"invalid_input",
								`${shown} can't be closed as a duplicate: this project's workflow has no canceled state. Nothing was written.`,
								{
									hint: "Keep its status with --keep-status (MCP: keep_status), or move it yourself.",
									details: { field: "duplicate_of", reason: "no_canceled_state" },
								},
							);
						}
						values = { ...values, text: new Map(values.text).set("status", canceled.slug) };
						impliedMove = true;
					}
				}

				// One task item's box (SHIP-271.8): planned now for the fence; a refusal waits for the revision check,
				// since a stale caller's line may name another line now.
				const taskItem =
					values.taskItem === undefined || detail.body === null
						? undefined
						: planTaskItem(
								readCriteria(detail.body),
								found.value.bodyLine ?? 1,
								values.taskItem,
								shown,
							);
				let taskBody: string | undefined;
				if (taskItem?.ok && taskItem.value.lines.length > 0 && detail.body !== null) {
					const applied = applyBodyLines(detail.body, taskItem.value.lines, "\n");
					if (applied.ok) taskBody = applied.body;
				}
				// A new body that checks or unchecks an item is fenced like a criteria command (ADR 0012), and so is a
				// task item's box under Acceptance criteria or Definition of Done: the one rule for every box.
				const guarded = [...fenced];
				if (values.text.has("status") && !guarded.includes("status")) guarded.push("status");
				// A new description too, planned like the task item: a refusal waits for the revision check.
				const description =
					values.description === undefined
						? undefined
						: planDescription(detail.body ?? "", values.description, {
								shown,
								file: detail.file,
								bodyLine: found.value.bodyLine ?? 1,
							});
				const describedBody = description?.ok ? description.value.body : undefined;
				const newBody = asked.value.body ?? taskBody ?? describedBody;
				if (newBody !== undefined && detail.body !== null) {
					const flipped = flipsABox(readCriteria(detail.body), readCriteria(newBody));
					for (const section of flipped) if (!guarded.includes(section)) guarded.push(section);
				}
				// The fence, under the lock and before the revision: a new owner can't be granted until this write ends.
				let fence: ClaimState | null = null;
				if (guarded.length > 0 && detail.uid !== null) {
					// A dry run reads the fence without opening the store to write (SHIP-300.6).
					const key = { projectUid: current.uid, issueUid: detail.uid };
					const token = holder?.token ?? null;
					const state = await (dryRun
						? ports.runtime.peekFence(key, token)
						: ports.runtime.readFence(key, token));
					const refused = fenceCheck<IssueEdit>(state, ports.clock.now(), {
						fields: guarded,
						submitted,
						holder,
						actor,
						shown,
					});
					if (refused !== null) return refused;
					fence = state;
				}

				const blocks = session.blocked.filter(
					(entry) =>
						!isDescriptorWrite(entry) &&
						!isExecutionWrite(entry) &&
						!isMilestoneWrite(entry) &&
						!isEpicWrite(entry) &&
						!isCycleWrite(entry) &&
						!isReleaseWrite(entry) &&
						(entry.file === name || (entry.issueUid !== null && entry.issueUid === detail.uid)),
				);
				if (blocks.length > 0) {
					const acknowledged =
						expected.value !== null && (detail.revision?.startsWith(expected.value) ?? false);
					const first = blocks[0] as InterruptedWrite;
					if (!acknowledged) return interrupted(shown, detail.file, detail.revision, first);
					// A dry run leaves the entries for the write that names the revision.
					if (!dryRun) for (const entry of blocks) await ports.runtime.dropWrite(entry.id);
				}

				if (detail.state === "read_only") {
					return failure(
						"schema.unsupported",
						`${shown} (${detail.file}) uses a newer file format than this ShipFR supports, so it is never written.`,
						{
							hint: "Update ShipFR to edit it.",
							details: { file: detail.file, diagnostics: detail.diagnostics },
						},
					);
				}
				if (detail.state === "invalid" || detail.revision === null || detail.status === null) {
					return failure(
						"validation.failed",
						`${shown} (${detail.file}) has problems, so ShipFR won't write it until they are fixed.`,
						{
							hint: `Fix the errors below in an editor; \`shipfr issue show ${shown}\` lists them.`,
							details: { file: detail.file, diagnostics: detail.diagnostics },
						},
					);
				}

				// The revision is checked before deciding whether anything changes, so a stale caller always hears of it.
				const revision = detail.revision;
				const previousStatus: IssueStatus = detail.status;
				if (expected.value !== null && !revision.startsWith(expected.value)) {
					return stale(shown, detail.file, expected.value, revision);
				}
				if (taskItem !== undefined && !taskItem.ok) return taskItem;
				if (description !== undefined && !description.ok) return description;
				let documents: readonly string[] | undefined;
				if (values.documents !== undefined) {
					const next = await nextDocuments(
						ports.content,
						current,
						detail.documents,
						values.documents,
					);
					if (!next.ok) return next;
					documents = next.value;
				}
				// A new parent (ADR 0017): an issue of this project that is neither this one nor below it. Only
				// `parent_uid` changes; the ID stays.
				if (values.parent !== undefined) {
					const parent = nextParent(loaded.value, found.value, current, values.parent, shown);
					if (!parent.ok) return parent;
					values = { ...values, text: new Map(values.text).set("parent_uid", parent.value) };
				}
				// A milestone (ADR 0017): one of this project's, done or not; the file gets its UID.
				if (values.milestone !== undefined) {
					let uid: string | null = null;
					if (values.milestone !== null) {
						const milestones = await loadMilestones(ports.content, current);
						if (!milestones.ok) return milestones;
						const milestone = resolveMilestone(milestones.value, values.milestone, current);
						if (!milestone.ok) return milestone;
						uid = milestone.value.uid;
					}
					values = { ...values, text: new Map(values.text).set("milestone_uid", uid) };
				}
				// An epic (ADR 0031): one of this project's, in any status, whose file is valid; the file gets its UID.
				if (values.epic !== undefined) {
					let uid: string | null = null;
					if (values.epic !== null) {
						const epics = await loadEpics(ports.content, current);
						if (!epics.ok) return epics;
						const epic = resolveLinkTarget(EPIC, epics.value, values.epic, current);
						if (!epic.ok) return epic;
						uid = epic.value.uid;
					}
					values = { ...values, text: new Map(values.text).set("epic_uid", uid) };
				}
				// A cycle (ADR 0031): one of this project's whose file is valid, or the current or next one by today's
				// local date; the file gets its UID.
				if (values.cycle !== undefined) {
					let uid: string | null = null;
					if (values.cycle !== null) {
						const cycles = await loadCycles(ports.content, current);
						if (!cycles.ok) return cycles;
						const cycle = resolveCycleAsk(
							cycles.value,
							values.cycle,
							localToday(ports.clock),
							current,
						);
						if (!cycle.ok) return cycle;
						uid = cycle.value.uid;
					}
					values = { ...values, text: new Map(values.text).set("cycle_uid", uid) };
				}
				// A release (ADR 0031): a planned one of this project's whose file is valid; the file gets its UID. Filing
				// a shipped issue into a later release moves only this key: the earlier release's file is never written.
				if (values.release !== undefined) {
					let uid: string | null = null;
					if (values.release !== null) {
						const releases = await loadReleases(ports.content, current);
						if (!releases.ok) return releases;
						const release = resolveReleaseTarget(releases.value, values.release, current);
						if (!release.ok) return release;
						uid = release.value.uid;
					}
					values = { ...values, text: new Map(values.text).set("release_uid", uid) };
				}
				let blockedBy: readonly LinkEntry[] | undefined;
				let dependencies: DependencyEdit | undefined;
				const warnings: Diagnostic[] = [];
				// Other projects are read only for an entry or reference that names one, each once (ADR 0013).
				const cross = crossReader(ports, current);
				if (values.blockedBy !== undefined) {
					const next = await nextBlockedBy(
						loaded.value,
						found.value,
						current,
						values.blockedBy,
						shown,
						cross,
					);
					if (!next.ok) return next;
					blockedBy = next.value.list;
					dependencies = next.value.dependencies;
					const unread = unreadWarning(next.value.unread, "The dependency");
					if (unread !== null) warnings.push(unread);
				}
				// Related issues and the issue this one duplicates (ADR 0031), checked as a dependency is.
				let related: NextRelated | undefined;
				if (values.related !== undefined) {
					const next = await nextRelated(
						loaded.value,
						found.value,
						current,
						values.related,
						shown,
						cross,
					);
					if (!next.ok) return next;
					related = next.value;
					if (!dryRun && !check && detail.uid !== null) {
						for (const target of next.value.elsewhere) {
							const linked = cross.loaded.get(target.project);
							const other =
								target.project === current.uid
									? current
									: linked?.kind === "read"
										? linked.project
										: null;
							if (other === null) continue;
							const blocker = next.value.related.changed.find(
								(b) => b.uid === target.issue && (b.project_uid ?? current.uid) === target.project,
							);
							sides.push({
								project: other,
								uid: target.issue,
								names: detail.uid,
								shown: blocker?.id ?? target.issue,
							});
						}
					}
				}
				let duplicate: NextDuplicate | undefined;
				if (values.duplicate !== undefined) {
					const next = await nextDuplicate(
						loaded.value,
						found.value,
						current,
						values.duplicate.ref,
						shown,
						cross,
					);
					if (!next.ok) return next;
					duplicate = next.value;
					const unread = unreadWarning(next.value.unread, "The duplicate link");
					if (unread !== null) warnings.push(unread);
				}
				let lines: readonly BodyLineEdit[] | undefined =
					taskBody === undefined ? undefined : taskItem?.ok ? taskItem.value.lines : undefined;
				let criteriaBody: string | undefined = taskBody;
				let criteriaEdit: CriteriaEdit | undefined;
				if (criteria !== undefined) {
					const before = detail.body ?? "";
					const plan = planCriteria(readCriteria(before), criteria, shown);
					if (!plan.ok) return plan;
					if (plan.value.lines.length > 0) {
						const applied = applyBodyLines(before, plan.value.lines, "\n");
						if (!applied.ok || !planHolds(readCriteria(applied.body), criteria, plan.value)) {
							return failure(
								"edit.refused",
								`${shown} (${detail.file}) can't have its ${criteria.section.replace(/_/g, " ")} changed by editing only those lines, so nothing was written.`,
								{
									hint: "Look for an unclosed code block (```) above the section, and fix it in an editor.",
									details: { file: detail.file },
								},
							);
						}
						lines = plan.value.lines;
						criteriaBody = applied.body;
					}
					criteriaEdit = criteriaEditOf(
						criteriaBody ?? before,
						found.value.bodyLine ?? 1,
						criteria,
						plan.value,
					);
				}
				// A section write (ADR 0017): an entry appended, or one section's lines replaced, and no other byte.
				let sectionEdit: SectionEdit | undefined;
				if (values.section !== undefined) {
					const planned = planSectionWrite(
						detail.body ?? "",
						values.section,
						author === null
							? null
							: { who: author, date: ports.clock.now().toISOString().slice(0, 10) },
						{ shown, file: detail.file, bodyLine: found.value.bodyLine ?? 1 },
					);
					if (!planned.ok) return planned;
					lines = planned.value.lines;
					criteriaBody = planned.value.body;
					sectionEdit = planned.value.edit;
				}
				if (description !== undefined && description.value.lines.length > 0) {
					lines = description.value.lines;
					criteriaBody = description.value.body;
				}
				const changes = changesOf(
					values,
					detail,
					documents,
					blockedBy,
					found.value.links ?? detail.blocked_by,
					criteriaBody,
					{
						related: related?.list,
						duplicate: duplicate?.entry,
						file: found.value,
					},
				);
				// A status change is a move: the workflow's one rule, judged on the issue as this write would leave it.
				let move: IssueMove | undefined;
				// What an override skipped (ADR 0026): written as an `override` review with the move, when anything was.
				let skipped: readonly SkippedReason[] = [];
				const bodyAfter = (): string => {
					const after = changes.find((change) => change.field === "body");
					return after?.field === "body" ? after.value : (detail.body ?? "");
				};
				const status = changes.find((change) => change.field === "status");
				if (status !== undefined && status.field === "status" && status.value !== null) {
					const to = status.value;
					// ADR 0026's gates read the issue's review and evidence files, only when the state entered needs them.
					const completion = needsCompletionFiles(workflow.value, to)
						? await loadCompletionFiles(ports, current, detail)
						: undefined;
					if (completion !== undefined && !completion.ok) return completion;
					// Judged for an override too, so its review can say what it skipped.
					const waits =
						blockedBy === undefined
							? { same: detail.blocked_by, cross: detail.cross_project_blocked_by ?? [] }
							: splitLinks(blockedBy, current.uid);
					// After a dependency edit the projects it named are read already; otherwise only the named files are read.
					const linked =
						blockedBy === undefined
							? await loadNamed(ports, current, waits.cross)
							: await Promise.all(waits.cross.map((entry) => cross.linked(entry.project_uid))).then(
									() => cross.loaded,
								);
					const reasons = moveReasons(
						workflow.value,
						previousStatus,
						to,
						{ blockedBy: waits.same, crossBlockedBy: waits.cross, body: bodyAfter() },
						{
							linked,
							holdsClaim: fence !== null && holdsLiveClaim(fence, ports.clock.now()),
							files: loaded.value,
							shown,
							...(completion === undefined ? {} : { completion: completion.value }),
						},
					);
					if (override === null && reasons.length > 0) {
						const refused = refusedMove<IssueEdit>(
							workflow.value,
							{ shown, file: detail.file },
							previousStatus,
							to,
							reasons,
						);
						return impliedMove ? keepStatusHint(refused) : refused;
					}
					if (override !== null && reasons.length > 0) {
						// A missing plan approval is a person's to stand in for, as an approval is (ADR 0026, call E).
						if (overrideNeedsPerson(reasons) && override.via !== "terminal") {
							return personRequired(shown, reasons);
						}
						skipped = skippedOf(reasons);
					}
					move = {
						from: previousStatus,
						to,
						check,
						override: overrideOf(override?.reason ?? null, holder?.actor ?? actor, skipped, null),
					};
				}
				// A reopen (ADR 0026, Reopening): out of a `done`-category state into one in neither `done` nor `canceled`.
				const reopening = move !== undefined && isReopen(workflow.value, previousStatus, move.to);
				const reopenReason = reopenAsked.value?.reason ?? null;
				// A status that isn't changing (a move sent again once it landed) is unchanged, its reason with it.
				if (reopenReason !== null && move !== undefined && !reopening) {
					return failure(
						"invalid_input",
						`A reopen's reason is for a move out of Done, and ${shown}'s move to ${move.to} isn't one. Nothing was written.`,
						{
							hint: "Leave out the reason (--reason), or give it with --override when you override the workflow's rules.",
							details: { field: "reopen.reason" },
						},
					);
				}
				// The moment a move's reviews are stamped with: one, so a reopen's answer and its review agree to the second.
				const reviewedAt = wholeSeconds(ports.clock.now());
				let reopen: IssueReopen | undefined;
				if (reopening) {
					// What the reopen does, read under the lock: every record from before goes stale, approvals of the plan as
					// it stands still count, and the claim is left as it is.
					const issue = { id: detail.id, uid: detail.uid };
					const reviewed = await loadIssueReviews(ports, current.path, current, issue);
					if (!reviewed.ok) return reviewed;
					const evidenced = await loadIssueEvidence(ports.content, current.path, current, issue);
					if (!evidenced.ok) return evidenced;
					// The releases that shipped it keep it (ADR 0031); a folder that can't be read names none.
					const releases = await readReleasesForLinks(ports.content, current);
					const shippedIn = shippedInOf(releases.files, detail.uid).map(
						(release) => release.version ?? release.id ?? release.uid,
					);
					reopen = {
						review: null,
						reason: reopenReason ?? override?.reason ?? null,
						...reopenConsequences({
							reviews: reviewed.value,
							evidence: evidenced.value,
							plan: readPlan(bodyAfter())?.revision ?? null,
							claim: fence === null ? null : liveClaimOf(fence, ports.clock.now()),
							reopenedAt: reviewedAt,
							would: check || dryRun,
							shippedIn,
						}),
					};
				}
				// The move's reviews, numbered under the lock, each with its identity made once: an override's when it skipped
				// anything, then a reopen's (ADR 0026).
				const plans: MoveReviewPlan[] = [];
				const overriding = skipped.length > 0 && override !== null;
				if (move !== undefined && !check && (overriding || reopen !== undefined)) {
					if (detail.uid === null || detail.id === null) {
						return failure(
							"validation.failed",
							`${detail.file} has no valid \`uid\` or \`id\`, so the ${overriding ? "override's" : "reopen's"} review can't name it. Nothing was written.`,
							{
								hint: `Fix ${detail.file} so \`shipfr issue show\` reads it, then move it again.`,
								details: { file: detail.file },
							},
						);
					}
					const who = holder?.actor ?? actor;
					if (who === null) {
						// A review must name who made it (ADR 0026), and nothing here may choose a name. A browser's move names the
						// user the service runs as (ADR 0020); a service that can't name its user can't record a reopen, as it
						// can't record a reset, so a terminal must make that move.
						const fromWeb = reopenAsked.value?.via === "web";
						return failure(
							"invalid_input",
							fromWeb
								? `This service can't tell which user it runs as, so it can't record who reopened ${shown}. Nothing was written.`
								: `${overriding ? "An override's" : "A reopen's"} review names who moved the issue, and this move names no one. Nothing was written.`,
							{
								hint: fromWeb
									? `Run \`shipfr issue move ${shown} --to ${move.to}\` in a terminal instead.`
									: "Send an actor (the CLI's --actor, SHIPFR_ACTOR or your user name) or a claim holder.",
								details: { field: "actor" },
							},
						);
					}
					const common = {
						issueUid: detail.uid,
						issueId: detail.id,
						createdAt: reviewedAt,
						planRevision: readPlan(bodyAfter())?.revision ?? null,
						from: move.from ?? "",
						to: move.to,
						actor: who,
						agent: holder?.agent ?? null,
						session: holder?.session ?? null,
					};
					if (overriding && override !== null) {
						plans.push({
							...common,
							decision: "override",
							uid: ports.ids.uuid(),
							refused: skipped,
							reason: override.reason,
							via: override.via,
						});
					}
					if (reopen !== undefined) {
						plans.push({
							...common,
							decision: "reopened",
							uid: ports.ids.uuid(),
							refused: [],
							reason: reopen.reason,
							via: holder?.via ?? reopenAsked.value?.via ?? override?.via ?? "cli",
						});
					}
				}
				/** The move with its reviews named: what the result and the event say once they are written. */
				const named = (ids: readonly string[]): void => {
					for (const [i, plan] of plans.entries()) {
						const id = ids[i] ?? null;
						if (plan.decision === "override" && move?.override != null) {
							move = { ...move, override: { ...move.override, review: id } };
						}
						if (plan.decision === "reopened" && reopen !== undefined)
							reopen = { ...reopen, review: id };
					}
				};
				const result = (
					changed: readonly FieldChange[],
					now: string,
					updatedAt: string | null = detail.updated_at,
				): IssueEdit => {
					const links = linksOf(changed, loaded.value, cross.loaded, current.uid);
					return {
						project: refOf(current),
						issue: {
							...applied(summarizeIssue(detail), changed),
							revision: now,
							updated_at: updatedAt,
						},
						change: changed.length === 0 ? "unchanged" : "replaced",
						changes: changed,
						...(dependencies === undefined ? {} : { dependencies }),
						...(related === undefined ? {} : { related: related.related }),
						...(duplicate === undefined ? {} : { duplicate: duplicate.duplicate }),
						...(criteriaEdit === undefined ? {} : { criteria: criteriaEdit }),
						...(links.length === 0 ? {} : { links }),
						...(sectionEdit === undefined ? {} : { section: sectionEdit }),
						...(move === undefined ? {} : { move }),
						...(reopen === undefined ? {} : { reopen }),
						previous_status: previousStatus,
						previous_revision: revision,
						revision: now,
					};
				};
				const given =
					plans.length === 0 || detail.uid === null
						? null
						: await ports.runtime.readDecisions({ projectUid: current.uid, issueUid: detail.uid });
				const recorded = given?.kind === "read" ? given.decisions.map((one) => one.id) : [];
				const nextReview = (): Promise<Outcome<string>> =>
					nextReviewIdNow(ports.content, current, plans[0]?.issueId ?? "", recorded);
				// A check writes nothing: the move would be allowed, and every other check passed.
				if (!dryRun && (changes.length === 0 || check)) {
					return success(result([], revision), warnings);
				}

				const body = changes.find((change) => change.field === "body");
				const edit = {
					fields: changes.flatMap(fieldEdit),
					...(lines !== undefined ? { lines } : body === undefined ? {} : { body: body.value }),
					expectedRevision: revision,
				};
				/** The move's reviews as files, numbered `ids` and sealed by `seals`. */
				const reviewFiles = async (
					ids: readonly string[],
					seals: ReviewSeals,
				): Promise<Outcome<NonNullable<FieldsEdit["reviews"]>[number][]>> => {
					const reviews: NonNullable<FieldsEdit["reviews"]>[number][] = [];
					for (const [i, plan] of plans.entries()) {
						const id = ids[i] ?? "";
						const fields = await moveReviewFields(seals, {
							...plan,
							id,
							projectUid: current.uid,
							move: { from: plan.from, to: plan.to },
						});
						if (!fields.ok) return fields;
						reviews.push({ name: `${id}.md`, file: { fields: fields.value, body: "" } });
					}
					return success(reviews);
				};
				/** What an edit that can't be written answers. */
				const notWritten = (
					write: Extract<IssueWrite, { kind: "stale" | "missing" | "refused" }>,
				): Outcome<IssueEdit> => {
					switch (write.kind) {
						case "stale":
							// Changed by another program between core's read and the write.
							return stale(shown, detail.file, expected.value ?? revision, write.currentRevision);
						case "missing":
							return failure(
								"not_found.issue",
								`${detail.file} was removed while ShipFR was editing it.`,
								{ details: { ref: input.ref, file: detail.file } },
							);
						case "refused": {
							const problem = write.diagnostics.find((d) => d.key !== undefined);
							const hint = refusedHint(problem?.key, problem?.code);
							return failure(
								"edit.refused",
								`${shown} (${detail.file}) is written in a way ShipFR can't change by replacing one value, so it was not edited.`,
								{ hint, details: { file: detail.file, diagnostics: write.diagnostics } },
							);
						}
					}
				};
				// A dry run answers what the write would, its refusals too, and nothing is written. The move's reviews are
				// named as the write would number them now.
				if (dryRun) {
					let reviews: NonNullable<FieldsEdit["reviews"]> = [];
					if (plans.length > 0) {
						const next = await nextReview();
						if (!next.ok) return next;
						const ids = numbered(next.value, plans.length);
						named(ids);
						const made = await reviewFiles(ids, NO_SEALS);
						if (!made.ok) return made;
						reviews = made.value;
					}
					if (changes.length > 0) {
						const now = await ports.content.readIssueFile(current.path, name);
						if (now.kind !== "read" || now.bytes === undefined) {
							return notWritten({ kind: "missing" });
						}
						const would = editSource(now.bytes, edit);
						if (!would.ok) {
							const { error } = would;
							if (error.code === "invalid_input") throw new Error(error.message);
							return notWritten(
								error.code === "conflict.stale_revision"
									? { kind: "stale", currentRevision: error.currentRevision }
									: { kind: "refused", diagnostics: error.diagnostics },
							);
						}
						// The writer checks nothing either when the file already says it.
						if (would.change === "unchanged") {
							return success({ ...result([], revision), dry_run: true as const }, warnings);
						}
						checkDryRun(
							ports,
							{
								text: { path: detail.file, before: now.bytes, after: would.bytes },
								also: reviews.map((review) => ({
									path: `${REVIEWS_FOLDER}/${review.name}`,
									before: null,
									after: formatNewFile(review.file.fields, review.file.body),
								})),
							},
							detail.id,
						);
					}
					return success({ ...result(changes, revision), dry_run: true as const }, warnings);
				}
				const attempt = (ids: readonly string[] = []): WriteJournal =>
					session.attempt({
						// A reopen given here is recorded with the write (ADR 0026); an override decides nothing later.
						decided: plans.flatMap(
							({ decision, uid, issueUid, planRevision, actor: who, createdAt }, i) =>
								decision === "reopened"
									? [
											{
												projectUid: current.uid,
												uid,
												issueUid,
												id: ids[i] ?? "",
												decision,
												planRevision,
												actor: who,
												createdAt,
											},
										]
									: [],
						),
						issueUid: detail.uid,
						issueId: detail.id,
						expectedRevision: revision,
						// What the receipt will hold, but `updated_at`, which is read from the file if it is settled later.
						planned: (plan) =>
							result(writtenChanges(changes, plan.edited, plan.body), plan.newRevision, null),
					});
				let write: IssueWrite | null = null;
				let reviewNames: string[] = [];
				if (plans.length === 0) {
					write = await ports.content.editIssueFields(current.path, name, edit, attempt());
				} else {
					// The move's reviews go with it, in the same journaled write: all land or none does.
					for (let tried = 0; tried < REVIEW_ATTEMPTS; tried += 1) {
						const next = await nextReview();
						if (!next.ok) return next;
						const ids = numbered(next.value, plans.length);
						const made = await reviewFiles(ids, ports.seals);
						if (!made.ok) return made;
						const reviews = made.value;
						named(ids);
						reviewNames = reviews.map((review) => review.name);
						write = await ports.content.editIssueFields(
							current.path,
							name,
							{ ...edit, reviews },
							attempt(ids),
						);
						if (write.kind !== "review_exists") break;
						await session.discard();
					}
				}
				if (write === null || write.kind === "review_exists") {
					const taken = reviewNames.map((review) => `${REVIEWS_FOLDER}/${review}`).join(" or ");
					return failure(
						"conflict.issue_exists",
						`${taken} appeared while ShipFR was writing the move's review, ${REVIEW_ATTEMPTS} times; nothing was written.`,
						{
							hint: "Another program is writing review files here. Try again when it has finished.",
							details: { file: `${REVIEWS_FOLDER}/${reviewNames.at(-1) ?? ""}` },
						},
					);
				}
				switch (write.kind) {
					case "written": {
						session.wrote();
						const edited = result(
							writtenChanges(changes, write.edited, write.body),
							write.revision,
							write.modifiedAt,
						);
						publish(ports.events, {
							kind: "issue.edited",
							origin: "shipfr",
							project: { uid: current.uid, key: current.key, path: current.path },
							issue: {
								uid: edited.issue.uid,
								id: edited.issue.id,
								file: name,
								previous_file: null,
							},
							revision: edited.revision,
							fields: edited.changes.map((change) => change.field),
							...moveOf(edited.changes),
							...(edited.move?.override == null ? {} : { override: edited.move.override }),
							// The move's reviews (ADR 0026), so the watcher counts them as seen: the last as `review`, a reopen's when
							// there is one, and both in `reviews` when an override reopened the issue.
							...reviewsOfEvent(plans, reviewNames, write.reviewRevisions),
							...by,
						});
						return success(edited, warnings);
					}
					case "unchanged":
						return success(result([], revision), warnings);
					default:
						return notWritten(write);
				}
			});
			return decorate(written, gate.value, undefined);
		},
		dryRun,
	);
}

/**
 * The UID an edit sets as the issue's `parent_uid` (ADR 0017), or null to clear it, from the files core read under the
 * lock. The parent must be an issue of this project with a UID and an ID; the issue itself or one of its descendants
 * is `invalid_input` with `details.reason` `cycle` and the path from the issue down to the asked parent.
 */
function nextParent(
	files: readonly IssueFile[],
	issue: IssueFile,
	project: ProjectDetail,
	ref: IssueRef | null,
	shown: string,
): Outcome<string | null> {
	if (ref === null) return success(null);
	const parent = resolveParent(files, ref, project);
	if (!parent.ok) return parent;
	const self = issue.detail.uid;
	const path = self === null ? null : parentCyclePath(files, self, parent.value.uid);
	if (path !== null) {
		const ids = path.map((uid) => files.find((file) => file.detail.uid === uid)?.detail.id ?? uid);
		return failure(
			"invalid_input",
			path.length === 1
				? `${shown} can't be its own parent. Nothing was written.`
				: `${shown} can't move under ${parent.value.id}: ${parent.value.id} is below it (${ids.join(" > ")}), so that would make a cycle. Nothing was written.`,
			{
				hint: "Choose a parent outside this issue's children, or move the child elsewhere first.",
				details: {
					field: "parent",
					ref: ref.ref,
					reason: "cycle",
					path: path.map((uid, i) => ({ uid, id: ids[i] ?? null })),
				},
			},
		);
	}
	return success(parent.value.uid);
}

/**
 * The issue's `documents` after an edit (ADR 0010), from the file's list as read under the lock. Each path the edit
 * links that the list doesn't hold yet must be a document of the project now, and is written in its listed spelling;
 * one that isn't is `not_found.document` with the reason, and nothing is written. A link already in the list is kept
 * as it is, resolved or not, and a removal matches in NFC without looking at the disk, so a broken link can always be
 * removed.
 */
async function nextDocuments(
	content: ContentReader,
	project: ProjectDetail,
	current: readonly string[],
	edit: DocumentEdit,
): Promise<Outcome<readonly string[]>> {
	const held = (list: readonly string[], path: string): string | undefined =>
		list.find((entry) => entry.normalize("NFC") === path);
	const asked = edit.kind === "set" ? edit.labels : edit.add;
	const linked: string[] = [];
	for (const path of asked) {
		const kept = held(current, path);
		if (kept !== undefined) {
			linked.push(kept);
			continue;
		}
		const found = await findDocument(content, project, path);
		if (found.kind === "refused") return refusedDocument(project, path, found);
		linked.push(found.document.path);
	}
	if (edit.kind === "set") return success(unique(linked));
	const next = current.filter((entry) => !edit.remove.includes(entry.normalize("NFC")));
	for (const path of linked) if (held(next, path.normalize("NFC")) === undefined) next.push(path);
	return success(next);
}

/** The list without repeats, keeping the first of each. */
function unique(list: readonly string[]): string[] {
	return list.filter((entry, i) => list.indexOf(entry) === i);
}

/**
 * The fields whose value would change, in `EDITABLE_FIELDS` order, compared with what core read under the lock:
 * text as strings, labels and documents as ordered lists, the estimate by value and unit, the body as text.
 */
function changesOf(
	asked: AskedValues,
	detail: IssueDetail,
	documents: readonly string[] | undefined,
	blockedBy: readonly LinkEntry[] | undefined,
	/** `blocked_by` as written before the edit. */
	links: readonly LinkEntry[],
	criteriaBody: string | undefined,
	/** `related` and `duplicate_of` after the edit (ADR 0031), and the file as read, for their values before it. */
	after: {
		readonly related: readonly LinkEntry[] | undefined;
		readonly duplicate: LinkEntry | null | undefined;
		readonly file: IssueFile;
	},
): FieldChange[] {
	const changes: FieldChange[] = [];
	const text = (field: TextField): void => {
		const value = asked.text.get(field);
		const previous = textValue(detail, field);
		if (value !== undefined && value !== previous) changes.push({ field, previous, value });
	};
	text("title");
	text("type");
	text("parent_uid");
	text("milestone_uid");
	text("epic_uid");
	text("cycle_uid");
	text("release_uid");
	text("status");
	if (asked.blocked !== undefined && asked.blocked !== detail.blocked) {
		changes.push({ field: "blocked", previous: detail.blocked, value: asked.blocked });
	}
	text("blocked_type");
	text("blocked_reason");
	text("blocked_owner");
	text("blocked_next_action");
	text("priority");
	text("assignee");
	text("delegate");
	if (asked.labels !== undefined) {
		const value = nextLabels(detail.labels, asked.labels);
		if (!sameList(value, detail.labels)) {
			changes.push({ field: "labels", previous: detail.labels, value });
		}
	}
	if (asked.estimate !== undefined && !sameEstimate(asked.estimate, detail.estimate)) {
		changes.push({ field: "estimate", previous: detail.estimate, value: asked.estimate });
	}
	text("due");
	if (blockedBy !== undefined && !sameLinks(blockedBy, links)) {
		changes.push({ field: "blocked_by", previous: links, value: blockedBy });
	}
	const related = after.file.related ?? [];
	if (after.related !== undefined && !sameLinks(after.related, related)) {
		changes.push({ field: "related", previous: related, value: after.related });
	}
	const duplicate = after.file.duplicate ?? null;
	if (
		after.duplicate !== undefined &&
		!sameLinks(
			after.duplicate === null ? [] : [after.duplicate],
			duplicate === null ? [] : [duplicate],
		)
	) {
		changes.push({ field: "duplicate_of", previous: duplicate, value: after.duplicate });
	}
	if (documents !== undefined && !sameList(documents, detail.documents)) {
		changes.push({ field: "documents", previous: detail.documents, value: documents });
	}
	const body = asked.body ?? criteriaBody;
	if (body !== undefined && body !== detail.body) {
		changes.push({ field: "body", previous: detail.body ?? "", value: body });
	}
	return changes;
}

function textValue(detail: IssueDetail, field: TextField): string | null {
	switch (field) {
		case "title":
			return detail.title;
		case "type":
			return detail.type ?? null;
		case "parent_uid":
			return detail.parent_uid ?? null;
		case "milestone_uid":
			return detail.milestone_uid ?? null;
		case "epic_uid":
			return detail.epic_uid ?? null;
		case "cycle_uid":
			return detail.cycle_uid ?? null;
		case "release_uid":
			return detail.release_uid ?? null;
		case "status":
			return detail.status;
		case "blocked_type":
			return detail.blocked_type;
		case "blocked_reason":
			return detail.blocked_reason;
		case "blocked_owner":
			return detail.blocked_owner;
		case "blocked_next_action":
			return detail.blocked_next_action;
		case "priority":
			return detail.priority;
		case "assignee":
			return detail.assignee;
		case "delegate":
			return detail.delegate;
		case "due":
			return detail.due;
	}
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((entry, i) => entry === b[i]);
}

function sameLinks(a: readonly LinkEntry[], b: readonly LinkEntry[]): boolean {
	const text = (entry: LinkEntry): string =>
		typeof entry === "string" ? entry : `${entry.project_uid}/${entry.issue_uid}`;
	return a.length === b.length && a.every((entry, i) => text(entry) === text(b[i] as LinkEntry));
}

function sameEstimate(a: Estimate | null, b: Estimate | null): boolean {
	return a === null || b === null ? a === b : a.value === b.value && a.unit === b.unit;
}

/** What the writer is asked to write for one change; the body goes separately. Dates are quoted where written new. */
function fieldEdit(change: FieldChange): FieldEdit[] {
	switch (change.field) {
		case "body":
			return [];
		case "labels":
		case "documents":
			return [{ key: change.field, value: change.value.length === 0 ? null : change.value }];
		case "blocked_by":
		case "related":
			// Another project's entry is a mapping of its two UIDs (ADR 0013), in the list's own style.
			return [
				{
					key: change.field,
					value:
						change.value.length === 0
							? null
							: change.value.map((entry) =>
									typeof entry === "string"
										? entry
										: { project_uid: entry.project_uid, issue_uid: entry.issue_uid },
								),
				},
			];
		case "duplicate_of": {
			// One entry (ADR 0031): a UID double-quoted, or a mapping, each able to replace the other's form.
			const value = change.value;
			if (value === null) return [{ key: change.field, value: null, replaceCollection: true }];
			if (typeof value === "string") {
				return [{ key: change.field, value, quote: true, replaceCollection: true }];
			}
			return [
				{
					key: change.field,
					value: { project_uid: value.project_uid, issue_uid: value.issue_uid },
					replaceScalar: true,
				},
			];
		}
		case "estimate":
			return [
				{
					key: "estimate",
					value:
						change.value === null ? null : { value: change.value.value, unit: change.value.unit },
				},
			];
		case "due":
			return [{ key: "due", value: change.value, quote: true }];
		// A UID is double-quoted, as ADR 0017's example has it.
		case "parent_uid":
		case "milestone_uid":
		case "epic_uid":
		case "cycle_uid":
		case "release_uid":
		// Free text is double-quoted where it is written new, as ADR 0012's example has it.
		case "blocked_reason":
		case "blocked_owner":
		case "blocked_next_action":
		// The delegate is double-quoted as `issue create` writes it, so a set, a clear and the same set again give the
		// same bytes (ADR 0029).
		case "delegate":
			return [{ key: change.field, value: change.value, quote: true }];
		default:
			return [{ key: change.field, value: change.value }];
	}
}

/**
 * The changes whose bytes the writer changed: a body that differs only in its line breaks is not one. The body's
 * new value is the text as written.
 */
function writtenChanges(
	changes: readonly FieldChange[],
	edited: readonly string[],
	body: string | null,
): FieldChange[] {
	return changes.flatMap((change): FieldChange[] => {
		if (change.field === "body") return body === null ? [] : [{ ...change, value: body }];
		return edited.includes(change.field) ? [change] : [];
	});
}

/** The summary with the changed values in place. */
function applied(summary: IssueSummary, changes: readonly FieldChange[]): IssueSummary {
	let next = summary;
	for (const change of changes) {
		switch (change.field) {
			case "title":
				next = { ...next, title: change.value };
				break;
			case "status":
				next = { ...next, status: change.value as IssueStatus };
				break;
			case "priority":
				next = { ...next, priority: change.value as IssueSummary["priority"] };
				break;
			case "assignee":
				next = { ...next, assignee: change.value };
				break;
			case "delegate":
				next = { ...next, delegate: change.value };
				break;
			case "labels":
				next = { ...next, labels: change.value };
				break;
			case "blocked":
				next = { ...next, blocked: change.value };
				break;
			case "blocked_type":
				next = { ...next, blocked_type: change.value as IssueSummary["blocked_type"] };
				break;
			case "blocked_reason":
			case "blocked_owner":
			case "blocked_next_action":
				next = { ...next, [change.field]: change.value };
				break;
			// The criteria progress as the new body reads, so the answer agrees with the criteria it changed.
			case "body":
				next = { ...next, criteria_progress: progressOfBody(change.value) };
				break;
			default:
				break;
		}
	}
	return next;
}

/** What to do about a file the splice refused, by the refused key and why. */
function refusedHint(key: string | undefined, code: string | undefined): string {
	const below = "the problem below says what stops ShipFR.";
	if (key === undefined) return "The problem below says what stops ShipFR.";
	return code === "refused.value_comment"
		? `Move the comment out of \`${key}\` in an editor, or make the change there; ${below}`
		: `Write \`${key}\` as one plain value in an editor; ${below}`;
}

/** A dry run's reviews are only measured and searched: a real seal could make the review key, a write. */
const NO_SEALS: ReviewSeals = {
	seal: async () => `hmac-sha256:${"0".repeat(64)}`,
	check: async () => "no_key",
};

function stale(shown: string, file: string, expected: string, current: string): Outcome<IssueEdit> {
	return failure(
		"conflict.stale_revision",
		`${shown} changed since revision ${short(expected)}: it is now ${short(current)}. Nothing was written.`,
		{
			hint: `Run \`shipfr issue show ${shown}\` to see the change, then edit again.`,
			details: { file, expected_revision: expected, current_revision: current },
		},
	);
}

export function parseExpectedRevision(value: string | undefined): Outcome<string | null> {
	if (value === undefined) return success(null);
	const text = value.trim();
	if (!REVISION.test(text)) {
		return failure(
			"invalid_input",
			`"${value}" is not a revision: use sha256: and at least the first 12 hex digits, as \`shipfr issue show\` prints it.`,
			{ details: { expected_revision: value } },
		);
	}
	return success(text.toLowerCase());
}

export function short(revision: string): string {
	return revision.length === FULL_REVISION_LENGTH
		? revision.slice(0, "sha256:".length + 12)
		: revision;
}

/**
 * The issues the changes' UIDs name (`parent_uid` and `blocked_by`, before and after), each once, from the files read
 * under the lock, so the answer can show them by ID and title (SHIP-300.6).
 */
function linksOf(
	changes: readonly FieldChange[],
	files: readonly IssueFile[],
	/** The other projects the edit read, for an entry naming one (ADR 0013). */
	linked: LinkedSet,
	/** The issue's own project: a mapping that names it is read as the plain UID. */
	home: string,
): Blocker[] {
	const uids: string[] = [];
	const cross: CrossProjectEntry[] = [];
	const add = (uid: string | null): void => {
		if (uid !== null && !uids.includes(uid)) uids.push(uid);
	};
	for (const change of changes) {
		if (change.field === "parent_uid") {
			add(change.previous);
			add(change.value);
		} else if (
			change.field === "blocked_by" ||
			change.field === "related" ||
			change.field === "duplicate_of"
		) {
			const entries =
				change.field === "duplicate_of"
					? [change.previous, change.value].filter((entry) => entry !== null)
					: [...change.previous, ...change.value];
			for (const entry of entries) {
				if (typeof entry === "string") add(entry);
				else if (entry.project_uid === home) add(entry.issue_uid);
				else if (
					!cross.some(
						(other) =>
							other.project_uid === entry.project_uid && other.issue_uid === entry.issue_uid,
					)
				) {
					cross.push(entry);
				}
			}
		}
	}
	return [
		...uids.map((uid) => blockerOf(files, uid)),
		...cross.map((entry) => crossBlocker(resolveCrossPrerequisite(entry, linked))),
	];
}

/** The status an edit moved the issue from and to, for its change event (ADR 0024); nothing when it kept its status. */
function moveOf(changes: readonly FieldChange[]): {
	move?: { from: string | null; to: string | null };
} {
	const status = changes.find((change) => change.field === "status");
	if (status === undefined || status.field !== "status") return {};
	return { move: { from: status.previous, to: status.value } };
}

/** A move's review before it is numbered (ADR 0026): an override's or a reopen's, with who, when, why and the move. */
interface MoveReviewPlan {
	readonly decision: "override" | "reopened";
	readonly uid: string;
	readonly issueUid: string;
	readonly issueId: string;
	readonly createdAt: string;
	readonly planRevision: string | null;
	readonly from: string;
	readonly to: string;
	readonly refused: readonly SkippedReason[];
	readonly reason: string | null;
	readonly via: OverrideVia | string;
	readonly actor: string;
	readonly agent: string | null;
	readonly session: string | null;
}

/** `count` review IDs from the issue's next one (`<issue ID>-r<n>`), each one more than the last. */
function numbered(first: string, count: number): string[] {
	const match = /^(.*-r)([0-9]+)$/.exec(first);
	if (match === null) return [first];
	const [, prefix, n] = match;
	return Array.from({ length: count }, (_, i) => `${prefix}${Number(n) + i}`);
}

/** The event's `review` (the last written) and `reviews` (all, when more than one) for a move's reviews. */
function reviewsOfEvent(
	plans: readonly MoveReviewPlan[],
	names: readonly string[],
	revisions: readonly string[] | undefined,
): { review?: ChangeReview; reviews?: ChangeReview[] } {
	if (plans.length === 0 || revisions === undefined || revisions.length !== plans.length) return {};
	const refs = plans.map(
		(plan, i): ChangeReview => ({
			uid: plan.uid,
			id: (names[i] ?? "").replace(/\.md$/, ""),
			file: `${REVIEWS_FOLDER}/${names[i] ?? ""}`,
			decision: plan.decision,
			revision: revisions[i] as string,
		}),
	);
	return { review: refs.at(-1) as ChangeReview, ...(refs.length > 1 ? { reviews: refs } : {}) };
}

/** A reopen's input as given (ADR 0026): its reason (one line) and how it was made; null without one. */
function parseReopen(
	input: Pick<EditIssueInput, "reopen" | "status">,
): Outcome<{ readonly reason: string | null; readonly via: string | null } | null> {
	const { reopen } = input;
	if (reopen === undefined) return success(null);
	if (typeof reopen !== "object" || reopen === null) {
		return failure("invalid_input", "reopen must be an object with reason and via.", {
			details: { field: "reopen" },
		});
	}
	if (input.status === undefined) {
		return failure("invalid_input", "A reopen is a move: give the status to move to as well.", {
			details: { field: "reopen" },
		});
	}
	let reason: string | null = null;
	if (reopen.reason !== undefined) {
		const checked =
			typeof reopen.reason === "string"
				? text("reopen.reason", reopen.reason, "reopen reason")
				: failure<string>("invalid_input", "A reopen's reason is one line of text.", {
						details: { field: "reopen.reason" },
					});
		if (!checked.ok) return checked;
		reason = checked.value;
	}
	let via: string | null = null;
	if (reopen.via !== undefined) {
		const checked =
			typeof reopen.via === "string"
				? text("reopen.via", reopen.via, "reopen via")
				: failure<string>("invalid_input", "A reopen's via is one line of text.", {
						details: { field: "reopen.via" },
					});
		if (!checked.ok) return checked;
		via = checked.value;
	}
	return success({ reason, via });
}

/**
 * An override of a missing plan approval from anything but the CLI in a terminal (ADR 0026, call E): only a person
 * stands in for a person's approval. Nothing is written.
 */
function personRequired(shown: string, reasons: readonly MoveReason[]): Outcome<never> {
	return failure(
		"review.person_required",
		`${shown}'s move is refused for a missing plan approval, and only a person overrides that: with the CLI in a terminal, without --json. Nothing was written.`,
		{
			hint: "Ask a person to approve the plan (the web issue page, or `shipfr issue approve`), or to run the override themselves in a terminal.",
			details: { reason: "plan_approval", reasons },
		},
	);
}
