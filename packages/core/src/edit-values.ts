import {
	BLOCKED_TYPES,
	type BlockedType,
	type CreateIssueInput,
	EDITABLE_FIELDS,
	type EditIssueInput,
	ESTIMATE_UNITS,
	type Estimate,
	type EstimateUnit,
	type IssueStatus,
	type Outcome,
	PRIORITIES,
	type Priority,
	type TextField,
	type WorkflowState,
} from "@shipfr/contracts";
import { type CriteriaAsk, parseCriteriaAsk } from "./criteria.ts";
import { type CycleAsk, parseCycleAsk } from "./cycles.ts";
import { parseDescription } from "./description.ts";
import { parseEpicRef } from "./epics.ts";
import { type IssueRef, parseIssueRef } from "./issues.ts";
import { type MilestoneRef, parseMilestoneRef } from "./milestones.ts";
import { failure, success } from "./outcome.ts";
import type { RecordRef } from "./planning-records.ts";
import { parseReleaseRef, type ReleaseRef } from "./releases.ts";
import { parseSectionAsk, type SectionAsk } from "./sections.ts";
import { parseTaskItemAsk, type TaskItemAsk } from "./task-items.ts";
import { AGENT_NAME, date, isIssueType, isSingleLine } from "./values.ts";
import { parseState } from "./workflow.ts";

/** How an edit changes the labels: a whole new list (`[]` clears it), or labels removed and then added. */
export type LabelEdit =
	| { readonly kind: "set"; readonly labels: readonly string[] }
	| {
			readonly kind: "change";
			readonly add: readonly string[];
			readonly remove: readonly string[];
	  };

/**
 * How an edit changes the linked documents: a whole new list (`[]` clears it), or links removed and then added. Paths
 * are in NFC; whether each added one is a document is checked under the project lock, where it is written.
 */
export type DocumentEdit = LabelEdit;

/**
 * How an edit changes `blocked_by` (ADR 0001): issues added or removed, as references. They are resolved against the
 * project's issues under the lock, where cycles are checked and the UIDs written.
 */
export interface BlockedByEdit {
	readonly kind: "add" | "remove";
	/** Each once, in the order given. */
	readonly refs: readonly IssueRef[];
}

/** The values an edit asks for, as the file will hold them. A field left out is not asked for. */
export interface AskedValues {
	/** The text fields, in `EDITABLE_FIELDS` order; null clears. */
	readonly text: ReadonlyMap<TextField, string | null>;
	readonly blocked?: boolean;
	readonly labels?: LabelEdit;
	readonly documents?: DocumentEdit;
	readonly blockedBy?: BlockedByEdit;
	/** Issues related (ADR 0031) added or removed, as references resolved under the lock. */
	readonly related?: BlockedByEdit;
	/**
	 * The issue this one duplicates (ADR 0031), as a reference resolved under the lock, or null to clear it; with
	 * `keepStatus`, an open issue isn't moved to the workflow's first `canceled`-category state.
	 */
	readonly duplicate?: { readonly ref: IssueRef | null; readonly keepStatus: boolean };
	/** Null clears. */
	readonly estimate?: Estimate | null;
	readonly body?: string;
	/** A criteria command (ADR 0012), planned against the body under the lock. Never with `body`. */
	readonly criteria?: CriteriaAsk;
	/** One task item's box (SHIP-271.8), planned against the body under the lock. Never with `body` or `criteria`. */
	readonly taskItem?: TaskItemAsk;
	/** A section write (ADR 0017), planned against the body under the lock. Never with `body`, `criteria` or `taskItem`. */
	readonly section?: SectionAsk;
	/** A new description (SHIP-427), planned against the body under the lock. Never with another edit of the body. */
	readonly description?: string;
	/**
	 * The new parent (ADR 0017), as a reference resolved under the lock, where a cycle is checked and its UID set as
	 * `parent_uid`; null clears it.
	 */
	readonly parent?: IssueRef | null;
	/**
	 * The new milestone (ADR 0017), as a reference resolved under the lock, where its UID is set as `milestone_uid`; null
	 * clears it.
	 */
	readonly milestone?: MilestoneRef | null;
	/**
	 * The new epic (ADR 0031), as a reference resolved under the lock, where its UID is set as `epic_uid`; null takes the
	 * issue out of its epic.
	 */
	readonly epic?: RecordRef | null;
	/**
	 * The new cycle (ADR 0031): a reference, `current` or `next`, resolved under the lock, where its UID is set as
	 * `cycle_uid`; null takes the issue out of its cycle.
	 */
	readonly cycle?: CycleAsk | null;
	/**
	 * The new release (ADR 0031), as a reference resolved under the lock to a planned release, where its UID is set as
	 * `release_uid`; null takes the issue out of its release.
	 */
	readonly release?: ReleaseRef | null;
}

type FieldInput = Omit<EditIssueInput, "scope" | "ref" | "expected_revision">;

const TEXT_FIELDS: readonly Exclude<
	TextField,
	"parent_uid" | "milestone_uid" | "epic_uid" | "cycle_uid" | "release_uid"
>[] = [
	"title",
	"type",
	"status",
	"blocked_type",
	"blocked_reason",
	"blocked_owner",
	"blocked_next_action",
	"priority",
	"assignee",
	"delegate",
	"due",
];
/** The blocked keys besides `blocked`, which mean something only while it is true (ADR 0012). */
const BLOCKED_DETAILS = [
	"blocked_type",
	"blocked_reason",
	"blocked_owner",
	"blocked_next_action",
] as const satisfies readonly TextField[];
/** One of the blocked keys besides `blocked`. */
export type BlockedDetail = (typeof BLOCKED_DETAILS)[number];
const EACH_DEPENDENCY = "A dependency must be an issue's readable ID or UID.";
const EACH_RELATED = "A related issue must be its readable ID or UID.";
// Control characters (line breaks among them) and the Unicode line and paragraph separators.
const UNSAFE_TEXT = /[\p{Cc}\u2028\u2029]/u;
const UNIT_WORDS: Readonly<Record<string, EstimateUnit>> = {
	point: "points",
	points: "points",
	hour: "hours",
	hours: "hours",
	day: "days",
	days: "days",
};

/**
 * Checks every value an edit asks for before anything is read for writing, and returns them as the file will hold
 * them: the status slug, the lowercase priority, the plural estimate unit. A bad value is `invalid_input` naming
 * what is allowed. `blocked: false` clears the other blocked keys (each gets null where it has a value: no line is
 * deleted), and a blocked key with a value needs `blocked: true` (ADR 0012).
 */
export function parseAskedValues(
	input: FieldInput,
	{
		noneAllowed = false,
		states = null,
	}: {
		readonly noneAllowed?: boolean;
		/** The project's workflow states; null checks a status for its form only, to be resolved under the lock. */
		readonly states?: readonly WorkflowState[] | null;
	} = {},
): Outcome<AskedValues> {
	const text = new Map<TextField, string | null>();
	for (const field of TEXT_FIELDS) {
		const given = input[field];
		if (given === undefined) continue;
		const parsed = parseField(field, given, states);
		if (!parsed.ok) return parsed;
		text.set(field, parsed.value);
	}
	const blocked = parseBlocked(input.blocked, text);
	if (!blocked.ok) return blocked;
	const parent = input.parent === undefined ? undefined : parseParent(input.parent, true);
	if (parent !== undefined && !parent.ok) return parent;
	const milestone = input.milestone === undefined ? undefined : parseMilestone(input.milestone);
	if (milestone !== undefined && !milestone.ok) return milestone;
	const epic = input.epic === undefined ? undefined : parseEpic(input.epic);
	if (epic !== undefined && !epic.ok) return epic;
	const cycle = input.cycle === undefined ? undefined : parseCycleAsk(input.cycle);
	if (cycle !== undefined && !cycle.ok) return cycle;
	const release = input.release === undefined ? undefined : parseRelease(input.release);
	if (release !== undefined && !release.ok) return release;
	const labels = parseLabels(input);
	if (!labels.ok) return labels;
	const estimate = input.estimate === undefined ? undefined : parseEstimate(input.estimate);
	if (estimate !== undefined && !estimate.ok) return estimate;
	const documents = parseDocuments(input);
	if (!documents.ok) return documents;
	const blockedBy = parseBlockedBy(input);
	if (!blockedBy.ok) return blockedBy;
	const related = parseLinkRefs(input.add_related, input.remove_related, {
		add: "add_related",
		remove: "remove_related",
		field: "related",
		both: "Relate issues or unrelate them, not both in one edit.",
		each: EACH_RELATED,
	});
	if (!related.ok) return related;
	const duplicate = parseDuplicate(input.duplicate_of, input.keep_status);
	if (!duplicate.ok) return duplicate;
	const body = input.body === undefined ? undefined : parseBody(input.body);
	if (body !== undefined && !body.ok) return body;
	const criteria = input.criteria === undefined ? undefined : parseCriteriaAsk(input.criteria);
	if (criteria !== undefined && !criteria.ok) return criteria;
	if (criteria !== undefined && body !== undefined) {
		return failure(
			"invalid_input",
			"Change the body or its criteria, not both in one edit: a criteria command edits only its items' lines.",
			{ details: { field: "criteria" } },
		);
	}
	const taskItem = input.task_item === undefined ? undefined : parseTaskItemAsk(input.task_item);
	if (taskItem !== undefined && !taskItem.ok) return taskItem;
	if (taskItem !== undefined && (body !== undefined || criteria !== undefined)) {
		return failure(
			"invalid_input",
			`Set a task item's box on its own, not with ${body === undefined ? "a criteria command" : "a new body"} in the same edit.`,
			{ details: { field: "task_item" } },
		);
	}
	const section = input.section === undefined ? undefined : parseSectionAsk(input.section);
	if (section !== undefined && !section.ok) return section;
	if (
		section !== undefined &&
		(body !== undefined || criteria !== undefined || taskItem !== undefined)
	) {
		const other =
			body !== undefined
				? "a new body"
				: criteria !== undefined
					? "a criteria command"
					: "a task item's box";
		return failure(
			"invalid_input",
			`Write a section on its own, not with ${other} in the same edit.`,
			{
				details: { field: "section" },
			},
		);
	}
	const description =
		input.description === undefined ? undefined : parseDescription(input.description);
	if (description !== undefined && !description.ok) return description;
	if (
		description !== undefined &&
		(body !== undefined ||
			criteria !== undefined ||
			taskItem !== undefined ||
			section !== undefined)
	) {
		return failure(
			"invalid_input",
			"Set the description on its own, not with another change to the body in the same edit.",
			{ details: { field: "description" } },
		);
	}

	const none =
		text.size === 0 &&
		blocked.value === undefined &&
		labels.value === null &&
		estimate === undefined &&
		documents.value === null &&
		blockedBy.value === null &&
		related.value === null &&
		duplicate.value === undefined &&
		body === undefined &&
		criteria === undefined &&
		taskItem === undefined &&
		parent === undefined &&
		section === undefined &&
		description === undefined &&
		milestone === undefined &&
		epic === undefined &&
		cycle === undefined &&
		release === undefined;
	if (none && !noneAllowed) {
		return failure(
			"invalid_input",
			`Nothing to change: give at least one of ${EDITABLE_FIELDS.join(", ")}, or only an expected revision to check it.`,
		);
	}
	return success({
		text,
		...(blocked.value === undefined ? {} : { blocked: blocked.value }),
		...(labels.value === null ? {} : { labels: labels.value }),
		...(estimate === undefined ? {} : { estimate: estimate.value }),
		...(documents.value === null ? {} : { documents: documents.value }),
		...(blockedBy.value === null ? {} : { blockedBy: blockedBy.value }),
		...(related.value === null ? {} : { related: related.value }),
		...(duplicate.value === undefined ? {} : { duplicate: duplicate.value }),
		...(body === undefined ? {} : { body: body.value }),
		...(criteria === undefined ? {} : { criteria: criteria.value }),
		...(taskItem === undefined ? {} : { taskItem: taskItem.value }),
		...(section === undefined ? {} : { section: section.value }),
		...(description === undefined ? {} : { description: description.value }),
		...(parent === undefined ? {} : { parent: parent.value }),
		...(milestone === undefined ? {} : { milestone: milestone.value }),
		...(epic === undefined ? {} : { epic: epic.value }),
		...(cycle === undefined ? {} : { cycle: cycle.value }),
		...(release === undefined ? {} : { release: release.value }),
	});
}

/** A release as a reference (ADR 0031): its ID (`release-3`), UID or version; null takes the issue out of its release. */
function parseRelease(given: string | null): Outcome<ReleaseRef | null> {
	if (given === null) return success(null);
	if (typeof given !== "string") {
		return failure(
			"invalid_input",
			"A release must be its ID, such as release-1, its UID or its version.",
			{ details: { field: "release", value: given } },
		);
	}
	return parseReleaseRef(given, "release");
}

/** An epic as a reference (ADR 0031): its ID (`epic-3`) or UID; null takes the issue out of its epic. */
function parseEpic(given: string | null): Outcome<RecordRef | null> {
	if (given === null) return success(null);
	if (typeof given !== "string") {
		return failure("invalid_input", "An epic must be its ID, such as epic-1, or its UID.", {
			details: { field: "epic", value: given },
		});
	}
	return parseEpicRef(given, "epic");
}

/** A milestone as a reference (ADR 0017): its ID (`m-1`) or UID; null clears it. */
function parseMilestone(given: string | null): Outcome<MilestoneRef | null> {
	if (given === null) return success(null);
	if (typeof given !== "string") {
		return failure("invalid_input", "A milestone must be its ID, such as m-1, or its UID.", {
			details: { field: "milestone", value: given },
		});
	}
	return parseMilestoneRef(given, "milestone");
}

/** A parent as a reference (ADR 0017): an issue's readable ID or UID; null clears it where an edit allows that. */
function parseParent(given: string | null, clearable: boolean): Outcome<IssueRef | null> {
	if (given === null && clearable) return success(null);
	if (typeof given !== "string") {
		return failure("invalid_input", "A parent must be an issue's readable ID or UID.", {
			details: { field: "parent", value: given },
		});
	}
	const ref = parseIssueRef(given);
	if (!ref.ok) {
		return failure("invalid_input", ref.error.message, {
			details: { field: "parent", ref: given },
		});
	}
	return ref;
}

/**
 * The issues an edit adds to or removes from `blocked_by`, as references: readable IDs or UIDs, never both lists,
 * each once. Only their form is checked here.
 */
function parseBlockedBy(
	input: Pick<FieldInput, "add_blocked_by" | "remove_blocked_by">,
): Outcome<BlockedByEdit | null> {
	return parseLinkRefs(input.add_blocked_by, input.remove_blocked_by, {
		add: "add_blocked_by",
		remove: "remove_blocked_by",
		field: "blocked_by",
		both: "Add dependencies or remove them, not both in one edit.",
		each: EACH_DEPENDENCY,
	});
}

/**
 * The issue `duplicate_of` is to name (ADR 0031): a readable ID or UID, or null to clear it; `keep_status` only with
 * it. Undefined when neither is given.
 */
function parseDuplicate(
	given: string | null | undefined,
	keep: boolean | undefined,
): Outcome<AskedValues["duplicate"]> {
	if (keep !== undefined && typeof keep !== "boolean") {
		return failure("invalid_input", "`keep_status` must be true or false.", {
			details: { field: "keep_status", value: keep },
		});
	}
	if (given === undefined) {
		if (keep !== undefined) {
			return failure(
				"invalid_input",
				"`keep_status` goes with `duplicate_of`: it keeps a duplicate's status as it is.",
				{ details: { field: "keep_status" } },
			);
		}
		return success(undefined);
	}
	if (given === null) return success({ ref: null, keepStatus: keep === true });
	if (typeof given !== "string") {
		return failure(
			"invalid_input",
			"`duplicate_of` must be an issue's readable ID or UID, or null.",
			{
				details: { field: "duplicate_of", value: given },
			},
		);
	}
	const ref = parseIssueRef(given);
	if (!ref.ok) {
		return failure("invalid_input", ref.error.message, {
			details: { field: "duplicate_of", ref: given },
		});
	}
	return success({ ref: ref.value, keepStatus: keep === true });
}

/**
 * The issues an edit adds to or removes from a list of link entries, as references: readable IDs or UIDs, never both
 * lists, each once. Only their form is checked here.
 */
function parseLinkRefs(
	added: readonly string[] | undefined,
	removed: readonly string[] | undefined,
	names: {
		readonly add: string;
		readonly remove: string;
		readonly field: string;
		readonly both: string;
		readonly each: string;
	},
): Outcome<BlockedByEdit | null> {
	for (const [field, list] of [
		[names.add, added],
		[names.remove, removed],
	] as const) {
		if (list !== undefined && (!Array.isArray(list) || list.length === 0)) {
			return failure("invalid_input", `\`${field}\` must list at least one issue.`, {
				details: { field },
			});
		}
	}
	if (added !== undefined && removed !== undefined) {
		return failure("invalid_input", names.both, { details: { field: names.field } });
	}
	const list = added ?? removed;
	if (list === undefined) return success(null);
	const refs: IssueRef[] = [];
	for (const given of list) {
		if (typeof given !== "string") {
			return failure("invalid_input", names.each, {
				details: { field: names.field, value: given },
			});
		}
		const ref = parseIssueRef(given);
		if (!ref.ok) return ref;
		const same = (other: IssueRef): boolean =>
			other.kind === ref.value.kind &&
			(other.kind === "uid" ? other.uid : other.id) ===
				(ref.value.kind === "uid" ? ref.value.uid : ref.value.id);
		if (!refs.some(same)) refs.push(ref.value);
	}
	return success({ kind: added === undefined ? "remove" : "add", refs });
}

/**
 * Checks `blocked` against the other blocked keys asked for, and on unblocking asks to clear each of them, in place in
 * `text`.
 */
function parseBlocked(
	given: boolean | undefined,
	text: Map<TextField, string | null>,
): Outcome<boolean | undefined> {
	if (given !== undefined && typeof given !== "boolean") {
		return failure("invalid_input", "`blocked` must be true or false.", {
			details: { field: "blocked", value: given },
		});
	}
	const detailed = BLOCKED_DETAILS.find((field) => (text.get(field) ?? null) !== null);
	if (given === false) {
		if (detailed !== undefined) {
			return failure(
				"invalid_input",
				`Unblocking clears ${BLOCKED_DETAILS.join(", ")}, so ${detailed} can't be given a value with it.`,
				{ details: { field: detailed } },
			);
		}
		for (const field of BLOCKED_DETAILS) text.set(field, null);
		return success(false);
	}
	if (given === undefined && detailed !== undefined) {
		return failure(
			"invalid_input",
			`${detailed} means something only on a blocked issue: give blocked: true with it.`,
			{ hint: "Block the issue with `shipfr issue block`.", details: { field: detailed } },
		);
	}
	return success(given);
}

/** The values of a new issue, as the file will hold them. Optional ones are left out when not given. */
export interface NewIssueValues {
	readonly title: string;
	/** The parent to create the issue under (ADR 0017), resolved under the lock. */
	readonly parent?: IssueRef;
	/** The milestone to file it under (ADR 0017), resolved under the lock. */
	readonly milestone?: MilestoneRef;
	/**
	 * The epic to put the issue in (ADR 0031), resolved under the lock; null for none. Left out, a child gets its
	 * parent's `epic_uid` (call 3).
	 */
	readonly epic?: RecordRef | null;
	/** The cycle to put the issue in (ADR 0031), resolved under the lock; null or left out for none. */
	readonly cycle?: CycleAsk | null;
	/** The planned release to plan the issue for (ADR 0031), resolved under the lock; null or left out for none. */
	readonly release?: ReleaseRef | null;
	readonly type?: string;
	/** The slug, or the word as given while the workflow isn't known; undefined for the workflow's first state. */
	readonly status?: IssueStatus;
	readonly priority?: Priority;
	readonly assignee?: string;
	/** An agent profile name (ADR 0029). */
	readonly delegate?: string;
	/** At least one label, each once; left out when none was given. */
	readonly labels?: readonly string[];
	readonly estimate?: Estimate;
	readonly due?: string;
	/** Paths to link, in NFC, each once (ADR 0010); left out when none was given. Resolved under the lock. */
	readonly documents?: readonly string[];
	/** Set when it starts blocked (ADR 0012), with the parts given. */
	readonly blocked?: ReadonlyMap<BlockedDetail, string>;
	/** The issues it waits on (ADR 0013), resolved under the lock; left out when none was given. */
	readonly blockedBy?: readonly IssueRef[];
	/** The issues it is related to (ADR 0031), resolved under the lock; left out when none was given. */
	readonly related?: readonly IssueRef[];
	/** The issue it duplicates (ADR 0031), resolved under the lock. */
	readonly duplicate?: IssueRef;
	/** Empty with a `description`. */
	readonly body: string;
	/** The text before the sections, planned under the lock as an edit's. Never with a body. */
	readonly description?: string;
	/** The acceptance criteria's texts, AC-1 up; empty for none. */
	readonly acceptanceCriteria: readonly string[];
}

/**
 * Checks every value of a new issue with the same rules as an edit, before anything is read for writing: a title is
 * required, the status defaults to the workflow's first state, an empty list of labels or documents is none, the
 * body defaults to empty. Without `states` a status is checked for its form only, to be resolved under the lock, as
 * documents are (only their shape is checked here).
 */
export function parseNewIssueValues(
	input: Omit<CreateIssueInput, "scope">,
	states: readonly WorkflowState[] | null = null,
): Outcome<NewIssueValues> {
	if (typeof input.title !== "string" || input.title.trim() === "") {
		return failure("invalid_input", "An issue needs a title: a non-empty single line.", {
			hint: 'Give a title, such as "Add email sign-in".',
			details: { field: "title" },
		});
	}
	const title = text("title", input.title);
	if (!title.ok) return title;
	const parent = input.parent === undefined ? undefined : parseParent(input.parent, false);
	if (parent !== undefined && !parent.ok) return parent;
	const milestone = input.milestone === undefined ? undefined : parseMilestone(input.milestone);
	if (milestone !== undefined && !milestone.ok) return milestone;
	const epic = input.epic === undefined ? undefined : parseEpic(input.epic);
	if (epic !== undefined && !epic.ok) return epic;
	const cycle = input.cycle === undefined ? undefined : parseCycleAsk(input.cycle);
	if (cycle !== undefined && !cycle.ok) return cycle;
	const release = input.release === undefined ? undefined : parseRelease(input.release);
	if (release !== undefined && !release.ok) return release;
	const type = input.type === undefined ? undefined : parseType(input.type);
	if (type !== undefined && !type.ok) return type;
	const status = input.status === undefined ? undefined : statusWord(input.status, states);
	if (status !== undefined && !status.ok) return status;
	const priority = input.priority === undefined ? undefined : parsePriority(input.priority);
	if (priority !== undefined && !priority.ok) return priority;
	const assignee = input.assignee === undefined ? undefined : text("assignee", input.assignee);
	if (assignee !== undefined && !assignee.ok) return assignee;
	const delegate = input.delegate === undefined ? undefined : parseDelegate(input.delegate);
	if (delegate !== undefined && !delegate.ok) return delegate;
	const labels = parseLabels(input.labels === undefined ? {} : { labels: input.labels });
	if (!labels.ok) return labels;
	const estimate = input.estimate === undefined ? undefined : parseEstimate(input.estimate);
	if (estimate !== undefined && !estimate.ok) return estimate;
	const due = input.due === undefined ? undefined : parseDue(input.due);
	if (due !== undefined && !due.ok) return due;
	if (input.documents !== undefined && !Array.isArray(input.documents)) {
		return failure("invalid_input", "`documents` must be a list of document paths.", {
			hint: "Give each path relative to the project root, as `shipfr doc list` shows it.",
			details: { field: "documents" },
		});
	}
	const documents = parseDocuments(
		input.documents === undefined ? {} : { documents: input.documents },
	);
	if (!documents.ok) return documents;
	const blocked = parseNewBlocked(input);
	if (!blocked.ok) return blocked;
	const blockedBy = parseNewLinks(input.blocked_by, "blocked_by", EACH_DEPENDENCY);
	if (!blockedBy.ok) return blockedBy;
	const related = parseNewLinks(input.related, "related", EACH_RELATED);
	if (!related.ok) return related;
	const duplicate = parseDuplicate(input.duplicate_of, undefined);
	if (!duplicate.ok) return duplicate;
	const body = parseBody(input.body ?? "");
	if (!body.ok) return body;
	const description =
		input.description === undefined ? undefined : parseDescription(input.description);
	if (description !== undefined && !description.ok) return description;
	if (description !== undefined && input.body !== undefined) {
		return failure(
			"invalid_input",
			"Give the description or the whole body, not both: the body holds the description.",
			{ details: { field: "description" } },
		);
	}
	const criteria = input.acceptance_criteria ?? [];
	if (!Array.isArray(criteria)) {
		return failure("invalid_input", "`acceptance_criteria` must be a list of texts.", {
			details: { field: "acceptance_criteria" },
		});
	}
	if (criteria.length > 0) {
		const asked = parseCriteriaAsk({
			section: "acceptance_criteria",
			action: "add",
			texts: criteria,
		});
		if (!asked.ok) return asked;
	}

	const list = labels.value?.kind === "set" ? labels.value.labels : [];
	const linked = documents.value?.kind === "set" ? documents.value.labels : [];
	return success({
		title: title.value,
		...(parent === undefined || parent.value === null ? {} : { parent: parent.value }),
		...(milestone === undefined || milestone.value === null ? {} : { milestone: milestone.value }),
		...(epic === undefined ? {} : { epic: epic.value }),
		...(cycle === undefined ? {} : { cycle: cycle.value }),
		...(release === undefined ? {} : { release: release.value }),
		...(type === undefined ? {} : { type: type.value }),
		...(status === undefined ? {} : { status: status.value }),
		...(priority === undefined ? {} : { priority: priority.value }),
		...(assignee === undefined ? {} : { assignee: assignee.value }),
		...(delegate === undefined ? {} : { delegate: delegate.value }),
		...(list.length === 0 ? {} : { labels: list }),
		...(estimate === undefined || estimate.value === null ? {} : { estimate: estimate.value }),
		...(due === undefined ? {} : { due: due.value }),
		...(linked.length === 0 ? {} : { documents: linked }),
		...(blocked.value === null ? {} : { blocked: blocked.value }),
		...(blockedBy.value.length === 0 ? {} : { blockedBy: blockedBy.value }),
		...(related.value.length === 0 ? {} : { related: related.value }),
		...(duplicate.value?.ref == null ? {} : { duplicate: duplicate.value.ref }),
		body: body.value,
		...(description === undefined ? {} : { description: description.value }),
		acceptanceCriteria: criteria,
	});
}

/** The block a new issue starts with, by an edit's rules: its parts, or null when it isn't blocked. */
function parseNewBlocked(
	input: Pick<CreateIssueInput, "blocked" | BlockedDetail>,
): Outcome<ReadonlyMap<BlockedDetail, string> | null> {
	const text = new Map<TextField, string | null>();
	for (const field of BLOCKED_DETAILS) {
		const given = input[field];
		if (given === undefined) continue;
		const parsed = parseField(field, given, null);
		if (!parsed.ok) return parsed;
		text.set(field, parsed.value);
	}
	const blocked = parseBlocked(input.blocked, text);
	if (!blocked.ok) return blocked;
	if (blocked.value !== true) return success(null);
	const parts = new Map<BlockedDetail, string>();
	for (const field of BLOCKED_DETAILS) {
		const part = text.get(field) ?? null;
		if (part !== null) parts.set(field, part);
	}
	return success(parts);
}

/** The issues a new one names in a list of links, by an edit's rules; an empty list is none. */
function parseNewLinks(
	given: readonly string[] | undefined,
	field: "blocked_by" | "related",
	each: string,
): Outcome<readonly IssueRef[]> {
	if (given === undefined) return success([]);
	if (!Array.isArray(given)) {
		return failure("invalid_input", `\`${field}\` must be a list of issues.`, {
			details: { field },
		});
	}
	if (given.length === 0) return success([]);
	const parsed = parseLinkRefs(given, undefined, {
		add: field,
		remove: field,
		field,
		both: "",
		each,
	});
	if (!parsed.ok) return inField(parsed, field);
	return success(parsed.value?.refs ?? []);
}

/** A refusal that says which input it is about, when it doesn't yet. */
export function inField<T>(outcome: Outcome<T>, field: string): Outcome<T> {
	if (outcome.ok || outcome.error.details?.field !== undefined) return outcome;
	return {
		...outcome,
		error: { ...outcome.error, details: { ...outcome.error.details, field } },
	};
}

/** The labels after an edit, from the file's current list. */
export function nextLabels(current: readonly string[], edit: LabelEdit): readonly string[] {
	if (edit.kind === "set") return edit.labels;
	const kept = current.filter((label) => !edit.remove.includes(label));
	for (const label of edit.add) if (!kept.includes(label)) kept.push(label);
	return kept;
}

function parseField(
	field: TextField,
	given: string | null,
	states: readonly WorkflowState[] | null,
): Outcome<string | null> {
	switch (field) {
		case "title":
			if (given === null || given.trim() === "") {
				return failure("invalid_input", "An issue's title can't be cleared or empty.", {
					hint: "Give a new title instead.",
					details: { field },
				});
			}
			return text(field, given);
		case "status":
			if (given === null) {
				return failure("invalid_input", "An issue's status can't be cleared.", {
					hint: "Give a new status instead.",
					details: { field },
				});
			}
			return statusWord(given, states);
		case "type":
			return given === null ? success(null) : parseType(given);
		case "parent_uid":
		case "milestone_uid":
		case "epic_uid":
		case "cycle_uid":
		case "release_uid":
			// Set from a resolved parent, milestone, epic, cycle or release under the lock, never asked for as text.
			return success(given);
		case "priority":
			return given === null ? success(null) : parsePriority(given);
		case "delegate":
			return given === null ? success(null) : parseDelegate(given);
		case "assignee":
		case "blocked_reason":
		case "blocked_owner":
		case "blocked_next_action":
			return given === null ? success(null) : text(field, given, fieldName(field));
		case "blocked_type":
			return given === null ? success(null) : parseBlockedType(given);
		case "due":
			return given === null ? success(null) : parseDue(given);
	}
}

/**
 * A status as a state of the workflow (ADR 0012); without the states, a non-empty word, kept as given for the check
 * under the lock.
 */
export function statusWord(
	given: string,
	states: readonly WorkflowState[] | null,
): Outcome<string> {
	if (states !== null) return parseState(given, states);
	if (typeof given !== "string" || given.trim() === "") {
		return failure("invalid_input", `${JSON.stringify(given)} is not a status.`, {
			details: { field: "status", status: given },
		});
	}
	return success(given);
}

/** A title, assignee, label or blocked note, owner or next action: a non-empty single line, written exactly as given (never trimmed). */
export function text(field: string, value: string, name: string = field): Outcome<string> {
	if (isSafeText(value)) return success(value);
	return failure(
		"invalid_input",
		`${JSON.stringify(value)} is not a valid ${name}: use a non-empty single line without control characters or leading or trailing spaces.`,
		{ details: { field, value } },
	);
}

function isSafeText(value: string): boolean {
	return isSingleLine(value) && value === value.trim() && !UNSAFE_TEXT.test(value);
}

function parseLabels(
	input: Pick<FieldInput, "labels" | "add_labels" | "remove_labels">,
): Outcome<LabelEdit | null> {
	const { labels, add_labels: add = [], remove_labels: remove = [] } = input;
	for (const label of [...(labels ?? []), ...add, ...remove]) {
		const checked = text("label", label);
		if (!checked.ok) return checked;
	}
	if (labels !== undefined) {
		if (add.length > 0 || remove.length > 0) {
			return failure(
				"invalid_input",
				"Give the whole list of labels, or labels to add and remove, not both.",
				{ details: { field: "labels" } },
			);
		}
		const list = labels ?? [];
		const repeated = list.find((label, i) => list.indexOf(label) !== i);
		if (repeated !== undefined) {
			return failure(
				"invalid_input",
				`The label ${JSON.stringify(repeated)} is given more than once.`,
				{ details: { field: "labels", value: repeated } },
			);
		}
		return success({ kind: "set", labels: list });
	}
	const both = add.find((label) => remove.includes(label));
	if (both !== undefined) {
		return failure(
			"invalid_input",
			`The label ${JSON.stringify(both)} is both added and removed.`,
			{ details: { field: "labels", value: both } },
		);
	}
	if (add.length === 0 && remove.length === 0) return success(null);
	return success({ kind: "change", add: [...new Set(add)], remove });
}

/**
 * The documents an edit links and unlinks, in NFC (ADR 0010), as labels are edited. Only their shape is checked here:
 * strings without NUL, each once, never both added and removed. Whether a path is a document is decided where it is
 * written, under the project lock.
 */
function parseDocuments(
	input: Pick<FieldInput, "documents" | "add_documents" | "remove_documents">,
): Outcome<DocumentEdit | null> {
	const { documents, add_documents: added = [], remove_documents: removed = [] } = input;
	for (const path of [...(documents ?? []), ...added, ...removed]) {
		if (typeof path !== "string" || path.includes("\0")) {
			return failure("invalid_input", "A document path must be text without NUL characters.", {
				hint: "Give the path relative to the project root, as `shipfr doc list` shows it.",
				details: { field: "documents" },
			});
		}
	}
	const nfc = (paths: readonly string[]): string[] => paths.map((path) => path.normalize("NFC"));
	if (documents !== undefined) {
		if (added.length > 0 || removed.length > 0) {
			return failure(
				"invalid_input",
				"Give the whole list of documents, or documents to add and remove, not both.",
				{ details: { field: "documents" } },
			);
		}
		const list = nfc(documents ?? []);
		const repeated = list.find((path, i) => list.indexOf(path) !== i);
		if (repeated !== undefined) {
			return failure(
				"invalid_input",
				`The document ${JSON.stringify(repeated)} is given more than once.`,
				{ details: { field: "documents", value: repeated } },
			);
		}
		return success({ kind: "set", labels: list });
	}
	const add = nfc(added);
	const remove = nfc(removed);
	const both = add.find((path) => remove.includes(path));
	if (both !== undefined) {
		return failure(
			"invalid_input",
			`The document ${JSON.stringify(both)} is both linked and unlinked.`,
			{ details: { field: "documents", value: both } },
		);
	}
	if (add.length === 0 && remove.length === 0) return success(null);
	return success({ kind: "change", add: [...new Set(add)], remove });
}

function parseEstimate(
	given: { readonly value: number; readonly unit: string } | null,
): Outcome<Estimate | null> {
	if (given === null) return success(null);
	const { value, unit } = given;
	const allowed = `a number above 0 and a unit, one of ${ESTIMATE_UNITS.join(", ")}`;
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
		return failure(
			"invalid_input",
			`${JSON.stringify(value)} is not an estimate value: use ${allowed}, such as 3 points.`,
			{ details: { field: "estimate", value, allowed: ESTIMATE_UNITS } },
		);
	}
	const word = typeof unit === "string" ? unit.toLowerCase() : "";
	// Only the table's own words: `constructor` or `__proto__` is no unit.
	const slug = Object.hasOwn(UNIT_WORDS, word) ? UNIT_WORDS[word] : undefined;
	if (slug === undefined) {
		return failure(
			"invalid_input",
			`${JSON.stringify(unit)} is not an estimate unit: use ${ESTIMATE_UNITS.join(", ")}.`,
			{ details: { field: "estimate", value: unit, allowed: ESTIMATE_UNITS } },
		);
	}
	return success({ value, unit: slug });
}

export function parseBody(body: string): Outcome<string> {
	if (typeof body !== "string" || body.includes("\0")) {
		return failure("invalid_input", "The body must be text without NUL characters.", {
			details: { field: "body" },
		});
	}
	// Its size is the file's: the content store refuses a write that would leave the file over `limits.document_bytes`.
	return success(body);
}

/**
 * An issue's delegate (ADR 0029): an ADR 0014 agent profile name, written as given. Anything else is `invalid_input`
 * on `delegate`.
 */
function parseDelegate(given: unknown): Outcome<string> {
	if (typeof given !== "string" || !AGENT_NAME.test(given)) {
		return failure(
			"invalid_input",
			`${JSON.stringify(given)} is not an agent profile name: a lowercase letter, then up to 31 lowercase letters, digits and hyphens, such as agent-1.`,
			{
				hint: "Name the agent profile the work is delegated to (`shipfr agent list`), or clear it with --no-delegate.",
				details: { field: "delegate" },
			},
		);
	}
	return success(given);
}

/** How a message names a field: `blocked_next_action` as "next action". */
function fieldName(field: TextField): string {
	switch (field) {
		case "blocked_reason":
			return "blocked reason";
		case "blocked_owner":
			return "blocked owner";
		case "blocked_next_action":
			return "next action";
		default:
			return field;
	}
}

function parseBlockedType(value: string): Outcome<BlockedType> {
	const word = typeof value === "string" ? value.trim().toLowerCase() : "";
	const type = BLOCKED_TYPES.find((t) => t === word);
	if (type !== undefined) return success(type);
	return failure(
		"invalid_input",
		`${JSON.stringify(value)} is not a blocked type. Use one of ${BLOCKED_TYPES.join(", ")}.`,
		{ details: { field: "blocked_type", value, allowed: BLOCKED_TYPES } },
	);
}

/** An issue's type (ADR 0017): a slug, given in any case and written in lowercase. */
function parseType(value: string): Outcome<string> {
	const word = typeof value === "string" ? value.trim().toLowerCase() : "";
	if (isIssueType(word)) return success(word);
	return failure(
		"invalid_input",
		`${JSON.stringify(value)} is not a type: use 1 to 32 characters, a letter, then letters, digits and hyphens, such as feature or bug.`,
		{ details: { field: "type", value } },
	);
}

function parsePriority(value: string): Outcome<Priority> {
	const word = value.trim().toLowerCase();
	const priority = PRIORITIES.find((p) => p === word);
	if (priority !== undefined) return success(priority);
	return failure(
		"invalid_input",
		`${JSON.stringify(value)} is not a priority. Use one of ${PRIORITIES.join(", ")}.`,
		{ details: { field: "priority", value, allowed: PRIORITIES } },
	);
}

export function parseDue(value: string): Outcome<string> {
	if (date(value) === null) return success(value);
	return failure(
		"invalid_input",
		`${JSON.stringify(value)} is not a date: use a real calendar date as YYYY-MM-DD, such as 2026-12-15.`,
		{ details: { field: "due", value } },
	);
}
