import {
	type BacklogImportSource,
	type BundleComment,
	type BundleCriterion,
	type BundleDocument,
	type BundleIssue,
	type BundleMilestone,
	type BundleRecord,
	COMMENT_BODY_MAX,
	COMMENTS_FOLDER,
	CRITERIA_PREFIX,
	type Diagnostic,
	FORMAT_VERSION,
	type ImportBundleHeader,
	type ImportCollision,
	type ImportCount,
	type ImportFieldMapping,
	type ImportIdChoice,
	type ImportInvalidRecord,
	type ImportLossy,
	type ImportLossyItem,
	type ImportPlannedFile,
	type ImportRecordKind,
	type ImportReference,
	type ImportReport,
	type ImportStatusMapping,
	type ImportUnresolved,
	MILESTONES_FOLDER,
	type ProjectDetail,
	RECORD_ID_PATTERN,
	type WorkflowCategory,
} from "@shipfr/contracts";
import {
	type FileEntry,
	formatNewFile,
	type NestedMapping,
	type NestedValue,
	parseSource,
	revisionOf,
	trimBlankLines,
} from "@shipfr/markdown";
import { viewComment } from "./comments.ts";
import { hidesAdded, newIssueBody, readCriteria } from "./criteria.ts";
import { windowsNameProblem } from "./doc-paths.ts";
import { ownedUids } from "./forks.ts";
import { documentPaths, fileName, mountKeyOf, type PlacedDocument } from "./import-documents.ts";
import { ISSUES_FOLDER } from "./issue-view.ts";
import { limitExceededError } from "./limits.ts";
import { checkMilestoneSet, type MilestoneFile, viewMilestone } from "./milestones.ts";
import { nameUid } from "./name-uid.ts";
import { parseRecordId, readRecordKeys } from "./record-ids.ts";
import { wholeSeconds } from "./time.ts";
import { validateIssue } from "./validate-issue.ts";
import { validateWorkflow } from "./validate-workflow.ts";
import { AGENT_NAME } from "./values.ts";

/**
 * The import pipeline's shared steps (ADR 0019, "One pipeline"): a reader turns a source into bundle records
 * (`ReadBundle`); `planBundleImport` maps and plans them into a project, as a value the dry run reports, the import
 * applies and the check plans again. Nothing here knows a source's files: what is per source arrives as the reader's
 * mapping and its facts about each record.
 */

/** One file the import would write: its path relative to the project root, its bytes and its modification time. */
interface PlannedWrite {
	readonly path: string;
	readonly bytes: Uint8Array;
	/** ISO 8601 in UTC, set after the write (ADR 0017 call 3); null to leave the time of the write. */
	readonly modifiedAt: string | null;
}

/** One planned record as the check finds it again: its bundle record, its file and its bytes. */
interface PlannedRecord {
	readonly record: BundleRecord;
	readonly kind: ImportRecordKind;
	readonly from: string | null;
	/** The ShipFR ID written (`SHIP-13.7`, `m-0`, `doc-4`). */
	readonly id: string;
	/** The UID written, for issues and milestones; null for documents. */
	readonly uid: string | null;
	readonly path: string;
	/** Null when the record can't be written at all (a value frontmatter can't hold). */
	readonly bytes: Uint8Array | null;
}

/**
 * The whole plan: the report the dry run prints, the files in write order, and what the descriptor gets. The import
 * applies exactly this value; the same bundle and project always give the same plan.
 */
export interface ImportPlan<S extends ReportSource = BacklogImportSource> {
	readonly report: ImportReport<S>;
	readonly writes: readonly PlannedWrite[];
	readonly descriptor: {
		/** The `workflow` value to set, when the import writes the workflow file; null to leave it. */
		readonly workflow: string | null;
		/** `extensions.<namespace>.config`: the source's settings ShipFR keeps. */
		readonly config: NestedMapping;
	};
	/** The extensions namespace the import writes and records its origin in. */
	readonly namespace: string;
	/** Every planned record, in write order, for the check. */
	readonly records: readonly PlannedRecord[];
	/** Document keys of the wrong form (`document.bad_value`): shown, never refused (ADR 0010). */
	readonly warnings: readonly Diagnostic[];
}

/** What the target project holds now, as the plan needs it. */
export interface ImportTarget {
	readonly project: ProjectDetail;
	/**
	 * The UID an import's record UIDs are named under, when it isn't the project's own: a `forked_from` UID its records
	 * were found under, in a fork (ADR 0034). Written `project_uid` values stay the project's own.
	 */
	readonly namedUnder?: string;
	/** The project's `workflow` value, null when it has none; and its states, null while it is invalid. */
	readonly workflow: {
		readonly setting: string | null;
		readonly states: readonly TargetState[] | null;
	};
	/** Every issue file: its ID as written (or null), its path and its UID when it has one. */
	readonly issues: readonly {
		readonly id: string | null;
		readonly path: string;
		readonly uid?: string | null;
		/** The links it has, for what a plan of only some issues leaves to a person. */
		readonly parent_uid?: string | null;
		readonly blocked_by?: readonly string[];
	}[];
	/** Every milestone file: its ID as written (or null), its path and its UID when it has one. */
	readonly milestones: readonly {
		readonly id: string | null;
		readonly path: string;
		readonly uid?: string | null;
	}[];
	/** Every document's path, and each record ID with the paths that have it. */
	readonly documents: {
		readonly paths: ReadonlySet<string>;
		readonly ids: ReadonlyMap<string, readonly string[]>;
	};
	/**
	 * Where the bundle's documents go and what `doc create` says of each place (`placeDocuments`), asked before a plan
	 * that is imported or shown; without it a plan only gives each its path.
	 */
	readonly placed?: ReadonlyMap<BundleDocument, PlacedDocument>;
	/** `limits.document_bytes`: a planned document over it is refused; any size without it. */
	readonly documentMax?: number;
	/** Every comment file: its path and its UID when it has one (SHIP-293.3: a project in use). */
	readonly comments: readonly { readonly path: string; readonly uid: string | null }[];
	/** Whether `.shipfr/workflows/<name>` already exists, for the name the import would write. */
	readonly workflowFileExists: (name: string) => boolean;
	/** The descriptor already has the import's namespace under `extensions` (an import started or finished). */
	readonly hasOrigin: boolean;
}

/** A plan of only some of the bundle's issues, or with IDs chosen before (`import-left-out.ts`, SHIP-582). */
export interface PlanChoice {
	/**
	 * The issues to plan, into a project that has an import; every other record only gives a link its target. No
	 * milestone, document or workflow is planned.
	 */
	readonly only?: ReadonlySet<BundleRecord>;
	/** The ShipFR ID of these issues; the planner numbers the others as if these weren't in the bundle. */
	readonly ids?: ReadonlyMap<BundleRecord, string>;
	/** Whether the project has a record with this UID, or will: a link to one it hasn't is unresolved. */
	readonly holds?: (uid: string) => boolean;
}

/** A state of the workflow the issues are written in. */
export interface TargetState {
	readonly slug: string;
	readonly label: string;
	readonly category: WorkflowCategory;
}

/** A row of the report's field table, before it is counted. */
export type FieldRow = Omit<ImportFieldMapping, "records">;

/**
 * One entry of a record's field table, in the order the reader met it: a row, or a slot the planner fills because
 * only the mapping knows it: whether the key was kept (`key`), how the priority mapped (`priority`), and the state a
 * draft takes (`draft_state`).
 */
export type RecordNote = FieldRow | { readonly slot: "key" | "priority" | "draft_state" };

/** What a reader knows about one record that is not the record itself. */
interface RecordFacts {
	/** What the report calls it (`task`, `archived_task`, `draft`, `document`, `decision`, ...). */
	readonly kind: ImportRecordKind;
	/** Where in the source it came from (a file relative to the source folder); null when nowhere in particular. */
	readonly from: string | null;
	/**
	 * The order of the keys under `extensions.<namespace>`: `fields`' keys and the names the planner keeps the source's
	 * word under (`ImportMapping.names`). Without one, the planner's come first, then `fields` in order.
	 */
	readonly layout?: readonly string[];
	readonly notes?: readonly RecordNote[];
	/** What in the record is not kept byte for byte, as the reader made it. */
	readonly lossy?: readonly ImportLossyItem[];
	/** Diagnostics shown before the planner's own (the source's duplicate IDs). */
	readonly before?: readonly Diagnostic[];
	/** Diagnostics shown after the planner's own (keys the extension can't hold, headings that can't move). */
	readonly after?: readonly Diagnostic[];
}

/** One bundle record and the reader's facts about it. */
export interface BundleEntry {
	readonly record: BundleRecord;
	readonly facts: RecordFacts;
}

/** What a report's `source` must hold: the revision the import checks. */
export interface ReportSource {
	readonly revision: string;
}

/** What the reader knows about the source as a whole. */
interface SourceFacts<S extends ReportSource = BacklogImportSource> {
	readonly summary: S;
	readonly counts: readonly ImportCount[];
	/** Files of the source that are no record, each refused. */
	readonly problems: readonly ImportInvalidRecord[];
	/** The source's settings the descriptor keeps in `extensions.<namespace>.config`. */
	readonly config: NestedMapping;
	/** The settings' rows of the field table, given the workflow file the import writes (or null). */
	readonly configRows: (workflowPath: string | null) => readonly FieldRow[];
	/** The settings' lossy items, listed after the records'. */
	readonly configLossy: readonly ImportLossy[];
}

/** The workflow the mapping writes when the project has none (`workflow: generate`, ADR 0019). */
export interface GeneratedWorkflow {
	/** Its states. */
	readonly states: readonly TargetState[];
	/** The state a source status takes in it; null for one it has none for. */
	readonly slugOf: (status: string) => string | null;
	/** The file's bytes; null when the source holds a status it can't write a state for, so no file is written. */
	readonly bytes: Uint8Array | null;
}

/**
 * How a source's words become ShipFR's (ADR 0019, "The per-import config file"). Today only built-in readers' defaults
 * give one; the config file that writes one by hand is SHIP-293.2's.
 */
export interface ImportMapping {
	/** The extensions namespace (`backlog`), and the origin's place: `extensions.<namespace>.import`. */
	readonly namespace: string;
	/** The name a record's UID is made from, in the project's UID (`task:<id>` for backlog-md, ADR 0019 section 6). */
	readonly uidName: (kind: "issue" | "milestone" | "comment", id: string) => string;
	/** The source's own names, under which the source's word is kept when the mapped value doesn't give it back. */
	readonly names: {
		readonly key: string;
		readonly status: string;
		readonly priority: string;
		readonly parent: ImportUnresolved["field"];
		readonly milestone: ImportUnresolved["field"];
	};
	/** A source priority as ShipFR writes it; null for none; any other value as written, which validation refuses. */
	readonly priority: (written: string) => string | null;
	/** Each relation type that becomes `blocked_by` or `documents`. */
	readonly relations: Readonly<Record<string, "blocked_by" | "documents">>;
	/** The `fields` flag that puts an issue in the workflow's first backlog state (backlog-md's drafts); or null. */
	readonly draftField: string | null;
	/** The workflow written into a project that has none, from the header's statuses. */
	readonly generate: (statuses: readonly string[], project: ProjectDetail) => GeneratedWorkflow;
	/**
	 * A config file's placements (SHIP-293.5: `import bundle`); absent for backlog-md, whose rules stay fixed, so its plan
	 * is byte for byte what it was.
	 */
	readonly place?: Placement;
}

/**
 * What an import config file decides beyond the shared rules (ADR 0019 section 4): computed by the reader from the
 * config, the bundle and the project, so the planner only applies it.
 */
export interface Placement {
	/** `existing`: the project's workflow; `generate`: the one `generate` writes (the project has none set). */
	readonly workflow: "existing" | "generate";
	/** The ShipFR ID of each issue and milestone (`ids: keep|renumber`, milestones `m-<n>` in bundle order). */
	readonly ids: ReadonlyMap<BundleRecord, string>;
	/** The issues whose source key didn't fit the project and took the next number. */
	readonly renumbered: ReadonlySet<BundleRecord>;
	/** The state slug a source status takes; null when the config places it nowhere. */
	readonly status: (status: string) => string | null;
	/** The type a source type takes. */
	readonly type: (written: string) => string;
	/** The assignee a source assignee (a person's `id`, or a handle) takes. */
	readonly assignee: (written: string) => string;
	/** The label a source label takes; null drops it. */
	readonly label: (label: string) => string | null;
	/** The fields whose values become labels (`fields: label`); the others stay in the extension. */
	readonly fieldLabels: ReadonlySet<string>;
	/** What a relation type becomes. */
	readonly relation: (type: string) => "blocked_by" | "parent" | "documents" | "extension";
	/** Each issue's attachments as links, by the issue's `id`, in bundle order (none with `attachments: skip`). */
	readonly attachments: ReadonlyMap<string, readonly NestedMapping[]>;
	/**
	 * The `created_at` of an issue without one: the import's start time, the same for the whole run and recorded in the
	 * origin, so a resume and the check plan the same bytes.
	 */
	readonly createdAt: string;
	/** `write`: each comment record becomes a comment file of its issue (ADR 0021); `skip`: none is written. */
	readonly comments: "write" | "skip";
	/** The bundle's `source.name`, kept in each comment's `extensions.import.source`. */
	readonly source: string;
}

/** A source read into bundle records, with the reader's mapping and facts: step 1 of the pipeline. */
export interface ReadBundle<S extends ReportSource = BacklogImportSource> {
	readonly header: ImportBundleHeader;
	readonly entries: readonly BundleEntry[];
	readonly source: SourceFacts<S>;
	readonly mapping: ImportMapping;
}

const WORKFLOWS_FOLDER = ".shipfr/workflows";

/** The file an import writes a project's workflow into: `<key>.md`, or `<key>-workflow.md` for a key such as `CON`. */
export function generatedWorkflowName(key: string | null): string {
	const name = (key ?? "").toLowerCase();
	return windowsNameProblem(`${name}.md`) === null ? `${name}.md` : `${name}-workflow.md`;
}

/** A readable key the import keeps the number of: a prefix, `-`, a number, then any `.number`. */
export const NUMBERED_KEY = /^([A-Za-z][A-Za-z0-9]*)-([1-9][0-9]*(?:\.[1-9][0-9]*)*)$/;
const MILESTONE_ID = /^m-(0|[1-9][0-9]*)$/;
const URL = /^[a-z][a-z0-9+.-]*:\/\//i;
/** Issue keys the planner can't place yet: refused with a diagnostic, never dropped. */
const ISSUE_KEYS_LATER = ["criteria", "done_criteria", "due", "estimate", "url"] as const;

const LOSSY_MESSAGES: Readonly<Record<ImportLossyItem, string>> = {
	file_name: "File names follow ShipFR's <id>-<slug>.md; nothing refers to a Backlog.md file name.",
	frontmatter_style: "Frontmatter key order and quoting are ShipFR's; the values are equal.",
	section_markers: "Backlog.md's section marker lines are removed.",
	criteria_ids: "Criteria IDs #n become AC-n (and DOD-n).",
	headings_demoted:
		"Headings inside a marked section move down one level, or two in a section that holds a level-1 heading.",
	priority:
		"A priority written otherwise becomes ShipFR's (Must high, Should medium, Could low, Later none); the value as written stays in the extension.",
	assignee:
		"A leading @ (or a second entry) is dropped from assignee; the list stays in the extension.",
	updated_date:
		"updated_date becomes the file's modification time until the first edit; the original stays in the extension.",
	ordinal: "ordinal (manual ordering) has no meaning in ShipFR; kept in the extension.",
	task_references: "References to other tasks are kept in the extension, not shown.",
	modified_files: "modified_files is kept in the extension.",
	document_type: "A document's type is kept in the extension.",
	archived: "Archived tasks become Canceled (archived milestones done), flagged in the extension.",
	completed:
		"Tasks of completed/ become issues with the status they have there; the folder itself is not kept.",
	draft: "Drafts become Backlog, flagged in the extension.",
	config_settings: "Config settings with no meaning in ShipFR are not kept.",
	default_status:
		"default_status is kept in the extension, but new issues start in the workflow's first state.",
	id_key:
		"The project key differs from task_prefix: the key is replaced, the original ID kept in the extension.",
	renumbered:
		"A source key that doesn't fit the project takes its next number; the key stays in the extension.",
	document_name:
		"A document without a path whose ID can't be a file's name gets a plain name made from it; the ID stays in the extension.",
	text_body: "A plain-text body is written as the Markdown body as it is.",
	relation_extension:
		"A relation type the config keeps in the extension links nothing; its targets stay in extensions.<namespace>.relations.",
	attachment_link:
		"Attachments are kept as links in the extension; a file attachment is not copied, only its path and SHA-256.",
	person: "Person records are used only through people: no person is written.",
	comment: "Comments are not imported: the config says comments: skip.",
	field_key:
		"A field or relation type name that is not a plain key becomes one in the extension (Story points to story_points).",
	field_value:
		"A field value frontmatter can't hold (a list of numbers or of mappings) is kept as its JSON text; a null field is dropped.",
	row_id:
		"A record with no id or key takes its row (CSV) or record (JSON) number as its id: the same file in another order gives other UIDs.",
	skipped: "Columns or paths mapped to skip are not imported.",
	preamble:
		"Markdown text before the first heading or task item that splits a file, or between them, is not imported.",
	unread:
		"An entry of the Markdown source the reader doesn't read, such as a symbolic link, is not imported, and the check can't compare it.",
};

/** What a lossy item means, as the report says it. */
export function lossyMessage(item: ImportLossyItem): string {
	return LOSSY_MESSAGES[item];
}

const LOSSY_ORDER: readonly ImportLossyItem[] = [
	"file_name",
	"frontmatter_style",
	"section_markers",
	"criteria_ids",
	"headings_demoted",
	"priority",
	"assignee",
	"updated_date",
	"ordinal",
	"task_references",
	"modified_files",
	"document_type",
	"archived",
	"completed",
	"draft",
	"id_key",
	"renumbered",
	"document_name",
	"text_body",
	"relation_extension",
	"attachment_link",
	"field_key",
	"field_value",
];

/** One record the plan is building, before its bytes are checked. */
interface Planned {
	readonly record: BundleRecord | null;
	readonly facts: RecordFacts | null;
	readonly kind: ImportRecordKind | "workflow";
	readonly id: string | null;
	readonly uid: string | null;
	path: string;
	status: string | null;
	modifiedAt: string | null;
	readonly lossy: Set<ImportLossyItem>;
	readonly diagnostics: Diagnostic[];
	bytes: Uint8Array | null;
	/** The state's category, for issues: which milestones are finished. */
	category: WorkflowCategory | null;
	milestoneUid: string | null;
}

/**
 * Plans the import of a bundle into a project: every file it would write, each checked by ShipFR's own rules, and the
 * report. Reads nothing and writes nothing: the source was read into the bundle, and the target, before.
 */
export function planBundleImport<S extends ReportSource = BacklogImportSource>(
	bundle: ReadBundle<S>,
	given: ImportTarget,
	{ only, ids: chosen, holds = () => true }: PlanChoice = {},
): ImportPlan<S> {
	const target = importTarget(
		given,
		bundle.entries.flatMap(({ record }) =>
			record.kind === "issue" || record.kind === "milestone" || record.kind === "comment"
				? [bundle.mapping.uidName(record.kind, record.id)]
				: [],
		),
	);
	const { project } = target;
	const naming = target.namedUnder ?? project.uid;
	const projectKey = project.key ?? "";
	const { mapping, source } = bundle;
	const { names } = mapping;
	const invalid: ImportInvalidRecord[] = [...source.problems];
	const fields = new Map<string, ImportFieldMapping>();
	const field = (row: FieldRow): void => {
		const key = `${row.kind}\u0000${row.from}\u0000${row.to}`;
		const now = fields.get(key);
		// One record changed is enough for the field to be changed (MoSCoW priorities beside ShipFR's own).
		const sticky = now?.kept === "changed" ? "changed" : row.kept;
		fields.set(key, { ...row, kept: sticky, records: (now?.records ?? 0) + 1 });
	};
	const unresolved: ImportUnresolved[] = [];
	const references: ImportReference[] = [];
	const collisions: ImportCollision[] = [];
	const warnings: Diagnostic[] = [];

	// The records by kind; kinds the planner doesn't import yet are refused, never dropped.
	const issues: { record: BundleIssue; facts: RecordFacts }[] = [];
	const milestones: { record: BundleMilestone; facts: RecordFacts }[] = [];
	const documents: { record: BundleDocument; facts: RecordFacts }[] = [];
	const comments: { record: BundleComment; facts: RecordFacts }[] = [];
	const later: ImportInvalidRecord[] = [];
	for (const { record, facts } of bundle.entries) {
		if (record.kind === "issue") issues.push({ record, facts });
		else if (record.kind === "milestone") milestones.push({ record, facts });
		else if (record.kind === "document") documents.push({ record, facts });
		else if (record.kind === "comment" && mapping.place !== undefined)
			comments.push({ record, facts });
		// A config's persons and attachments are used or linked by the reader, its skipped comments counted (SHIP-293.5).
		else if (mapping.place !== undefined) continue;
		else {
			later.push({
				record: record.id,
				kind: facts.kind,
				source: facts.from,
				path: null,
				diagnostics: [notYet(`${record.kind} records`)],
			});
		}
	}
	// IDs two records of a kind share, each refused; the reader may have refused them already.
	const duplicated = new Set<BundleRecord>();
	for (const group of [issues, milestones, documents, comments]) {
		const seen = new Map<string, BundleRecord[]>();
		for (const { record } of group) seen.set(record.id, [...(seen.get(record.id) ?? []), record]);
		for (const same of seen.values()) if (same.length > 1) for (const r of same) duplicated.add(r);
	}
	const uidIn = (kind: "issue" | "milestone", id: string): string =>
		nameUid(naming, mapping.uidName(kind, id));
	const issueById = new Map(
		issues.flatMap(({ record }) =>
			holds(uidIn("issue", record.id)) ? [[record.id, record] as const] : [],
		),
	);

	// What the project holds besides this import's own records (its UIDs, as on a resume): in use when it has issues,
	// milestones or comments (ADR 0019 section 8, SHIP-293.3).
	const plannedIssues = only === undefined ? issues : issues.filter((e) => only.has(e.record));
	const own = new Set<string>([
		...plannedIssues.map(({ record }) => uidIn("issue", record.id)),
		...(only === undefined ? milestones : []).map(({ record }) => uidIn("milestone", record.id)),
		...comments.map(({ record }) => nameUid(naming, mapping.uidName("comment", record.id))),
	]);
	const others = othersOf(target, own);
	const milestoneById = new Map(
		milestones.flatMap(({ record }) =>
			holds(uidIn("milestone", record.id)) ? [[record.id, record] as const] : [],
		),
	);
	const documentById = new Map(documents.map((e) => [e.record.id, e.record]));

	// The statuses: onto the workflow the import writes, or the project's own by label (ADR 0017, The workflow).
	const configured = (bundle.header.statuses ?? []).map((s) => s.name);
	const isDraft = (record: BundleIssue): boolean =>
		mapping.draftField !== null && record.fields?.[mapping.draftField] === true;
	const used = unique([
		// Into a project in use, Backlog.md's statuses map onto its workflow: only those a record has need a state.
		...(only !== undefined || (mapping.place === undefined && others.inUse) ? [] : configured),
		// Archived issues and drafts take their state from their flag, not their status.
		...plannedIssues.flatMap(({ record }) =>
			record.archived === true || isDraft(record) ? [] : [record.status.trim()],
		),
	]);
	let states: TargetState[] | null;
	let workflowFile: Planned | null = null;
	let workflowSetting: string | null = null;
	const statuses: ImportStatusMapping[] = [];
	const { place } = mapping;
	// Backlog.md writes its own workflow only into a project without one in use: one in use keeps its workflow.
	if (
		only !== undefined
			? false
			: place === undefined
				? target.workflow.setting === null && !others.inUse
				: place.workflow === "generate"
	) {
		const generated = mapping.generate(configured, project);
		states = [...generated.states];
		if (generated.bytes !== null) {
			const name = generatedWorkflowName(projectKey);
			workflowSetting = name;
			workflowFile = {
				record: null,
				facts: null,
				kind: "workflow",
				id: null,
				uid: null,
				path: `${WORKFLOWS_FOLDER}/${name}`,
				status: null,
				modifiedAt: null,
				lossy: new Set(),
				diagnostics: [],
				bytes: generated.bytes,
				category: null,
				milestoneUid: null,
			};
			if (target.workflowFileExists(name)) {
				collisions.push({
					kind: "workflow_file",
					value: name,
					path: workflowFile.path,
					existing: workflowFile.path,
				});
			}
		}
		for (const status of used) {
			const slug = generated.slugOf(status);
			const to = slug !== null && states.some((s) => s.slug === slug) ? slug : null;
			statuses.push({ from: status, to });
		}
	} else {
		states = target.workflow.states === null ? null : [...target.workflow.states];
		for (const status of used) {
			// A config places each status by its slug; the backlog-md reader matches the label.
			const slug = place?.status(status) ?? null;
			const state =
				place === undefined
					? states?.find((s) => s.label.toLowerCase() === status.toLowerCase())
					: states?.find((s) => s.slug === slug);
			statuses.push({ from: status, to: state?.slug ?? null });
		}
	}
	const unmapped = statuses.filter((s) => s.to === null).map((s) => s.from);
	const stateOf = (status: string): TargetState | null => {
		const to = statuses.find((s) => s.from.toLowerCase() === status.toLowerCase())?.to ?? null;
		return states?.find((s) => s.slug === to) ?? null;
	};
	const canceled = states?.find((s) => s.category === "canceled") ?? null;
	const firstBacklog = states?.find((s) => s.category === "backlog") ?? states?.[0] ?? null;

	const planned: Planned[] = [];
	const plan = (
		record: BundleRecord,
		facts: RecordFacts,
		id: string,
		uid: string | null,
		path: string,
	): Planned => {
		const entry: Planned = {
			record,
			facts,
			kind: facts.kind,
			id,
			uid,
			path,
			status: null,
			modifiedAt: null,
			lossy: new Set(["file_name", "frontmatter_style", ...(facts.lossy ?? [])]),
			diagnostics: [...(facts.before ?? [])],
			bytes: null,
			category: null,
			milestoneUid: null,
		};
		if (
			duplicated.has(record) &&
			!entry.diagnostics.some((d) => d.code === "import.duplicate_id")
		) {
			entry.diagnostics.push({
				code: "import.duplicate_id",
				severity: "error",
				message: `Another ${facts.kind.replace("_", " ")} of the source has the ID ${record.id}; neither is imported until one is changed.`,
				key: "id",
			});
		}
		planned.push(entry);
		return entry;
	};
	/** The rows of the record's field table, its slots filled. */
	const notes = (
		facts: RecordFacts,
		slots: Partial<Record<"key" | "priority" | "draft_state", FieldRow>>,
	): void => {
		for (const note of facts.notes ?? []) {
			if ("slot" in note) {
				const row = slots[note.slot];
				if (row !== undefined) field(row);
			} else field(note);
		}
	};

	// Milestones: `.shipfr/milestones/m-<n>-<slug>.md`, `open` unless the source says `done`, the body as given.
	const milestoneUid = (record: BundleMilestone): string =>
		nameUid(naming, mapping.uidName("milestone", record.id));
	// Backlog.md's `m-<n>`, or the next free one when the project has it (a bundle's come placed).
	const milestoneIds = new Map<BundleMilestone, string>();
	{
		const numberOf = (id: string | null): number | null => {
			const match = MILESTONE_ID.exec((id ?? "").toLowerCase());
			return match === null ? null : Number(match[1]);
		};
		const taken = new Set(identified(others.milestones).flatMap((m) => numberOf(m.id) ?? []));
		const sourceIds = milestones.map(({ record }) => numberOf(record.id));
		const used = new Set(sourceIds.flatMap((n) => (n === null || taken.has(n) ? [] : [n])));
		// A renumbered milestone the import already wrote keeps its number (`settledOf`).
		const settled = settledOf(target.milestones, own);
		milestones.forEach(({ record }, i) => {
			const n = sourceIds[i] ?? null;
			if (n === null) return;
			if (!taken.has(n)) milestoneIds.set(record, `m-${n}`);
			else {
				const had = numberOf(settled.get(milestoneUid(record)) ?? null);
				if (had !== null && !taken.has(had) && !used.has(had)) {
					used.add(had);
					milestoneIds.set(record, `m-${had}`);
				}
			}
		});
		let next = Math.max(-1, ...taken, ...used) + 1;
		milestones.forEach(({ record }, i) => {
			if (sourceIds[i] !== null && !milestoneIds.has(record))
				milestoneIds.set(record, `m-${next++}`);
		});
	}
	for (const { record, facts } of only === undefined ? milestones : []) {
		const id = place?.ids.get(record) ?? milestoneIds.get(record) ?? record.id;
		const uid = milestoneUid(record);
		const entry = plan(
			record,
			facts,
			id,
			uid,
			`${MILESTONES_FOLDER}/${fileName(id, record.title)}`,
		);
		entry.status = record.status ?? "open";
		const copies: Record<string, NestedValue> = {};
		if (id !== record.id) copies[names.key] = record.id;
		if (place === undefined && id.toLowerCase() !== record.id.toLowerCase())
			entry.lossy.add("renumbered");
		if (record.due !== undefined && place === undefined) {
			entry.diagnostics.push(notYet("a milestone's due"));
		}
		entry.diagnostics.push(...(facts.after ?? []));
		notes(facts, {});
		const ext = extensionOf(facts, record.fields, copies);
		build(entry, () => [
			formatNewFile(
				[
					{ key: "schema_version", value: FORMAT_VERSION },
					{ key: "uid", value: uid, quote: true },
					{ key: "id", value: id, quote: true },
					{ key: "project_uid", value: project.uid, quote: true },
					{ key: "title", value: record.title, quote: true },
					{ key: "status", value: entry.status ?? "open" },
					...(place === undefined || record.due === undefined
						? []
						: [{ key: "due", value: record.due, quote: true }]),
					...extensionEntry(mapping.namespace, ext),
				],
				record.body?.text ?? "",
			),
		]);
	}

	// Documents: in the mount the path's first segment names, as `<path>`, the body as given.
	const placed: ReadonlyMap<BundleDocument, Omit<PlacedDocument, "problems">> = target.placed ??
	documentPaths(
		documents.map((e) => e.record),
		target,
	);
	const documentPath = new Map([...placed].map(([record, { path }]) => [record, path]));
	// A record ID another document of the project has takes the next free number of its series; the path stays.
	const documentIds = new Map<BundleDocument, string>();
	{
		const planned = new Set(documentPath.values());
		const taken = new Map<string, Set<number>>();
		const take = (id: string): void => {
			const match = RECORD_ID_PATTERN.exec(id);
			if (match === null) return;
			const series = taken.get(match[1] as string) ?? new Set<number>();
			series.add(Number(match[2]));
			taken.set(match[1] as string, series);
		};
		for (const [id, paths] of target.documents.ids) {
			if (paths.some((path) => !planned.has(path))) take(id);
		}
		const moved: BundleDocument[] = [];
		for (const { record } of documents) {
			const id = record.series_id ?? record.id;
			const match = RECORD_ID_PATTERN.exec(id);
			if (match !== null && taken.get(match[1] as string)?.has(Number(match[2])) === true)
				moved.push(record);
		}
		const kept = documents.filter(({ record }) => !moved.includes(record));
		for (const { record } of kept) take(record.series_id ?? record.id);
		const seriesOf = (record: BundleDocument): string =>
			(RECORD_ID_PATTERN.exec(record.series_id ?? record.id) as RegExpExecArray)[1] as string;
		// A renumbered document the import already wrote (at its planned path) keeps the ID it has.
		const at = new Map<string, string>();
		for (const [id, paths] of target.documents.ids) for (const path of paths) at.set(path, id);
		for (const record of moved) {
			const had = RECORD_ID_PATTERN.exec(at.get(documentPath.get(record) as string) ?? "");
			if (had === null || had[1] !== seriesOf(record)) continue;
			if (taken.get(had[1] as string)?.has(Number(had[2])) === true) continue;
			take(had[0]);
			documentIds.set(record, had[0]);
		}
		for (const record of moved) {
			if (documentIds.has(record)) continue;
			const series = seriesOf(record);
			const next = Math.max(0, ...(taken.get(series) ?? [])) + 1;
			const id = `${series}-${next}`;
			take(id);
			documentIds.set(record, id);
		}
	}
	for (const { record, facts } of only === undefined ? documents : []) {
		const sourceId = record.series_id ?? record.id;
		const id = documentIds.get(record) ?? sourceId;
		const path = documentPath.get(record) as string;
		const mountKey = mountKeyOf(record);
		const mount = project.documentation.find((m) => m.key === mountKey) ?? null;
		const renamed = placed.get(record)?.renamed === true;
		const entry = plan(record, facts, id, null, path);
		if (id !== sourceId) entry.lossy.add("renumbered");
		if (renamed) entry.lossy.add("document_name");
		entry.status = record.status ?? null;
		entry.modifiedAt = record.updated_at ?? null;
		if (mount === null) entry.diagnostics.push(noMount(mountKey, project));
		entry.diagnostics.push(...(target.placed?.get(record)?.problems ?? []));
		entry.diagnostics.push(...(facts.after ?? []));
		notes(facts, {});
		// An ID the file's name no longer says stays in the extension.
		const ext = extensionOf(
			facts,
			record.fields,
			id === sourceId && !renamed ? {} : { [names.key]: sourceId },
		);
		// The record ID a document keeps: the one it is planned at when that has a record ID's form (`series_id`, a
		// renumbered one, or a source `id` such as `decision-1`); a source ID such as a path names the file only.
		const recordId = parseRecordId(id) === null ? null : id;
		build(entry, () => [
			formatNewFile(
				[
					...(recordId === null ? [] : [{ key: "id", value: recordId }]),
					{ key: "title", value: record.title, quote: true },
					...(record.date === undefined ? [] : [{ key: "date", value: record.date, quote: true }]),
					...(record.status === undefined ? [] : [{ key: "status", value: record.status }]),
					...extensionEntry(mapping.namespace, ext),
				],
				record.body?.text ?? "",
			),
		]);
	}

	// Issues in `.shipfr/issues/`, in the bundle's order.
	const issueUid = (record: BundleIssue): string =>
		nameUid(naming, mapping.uidName("issue", record.id));
	// Backlog.md's task numbers, a taken one moved with its subtasks to the next free number (a bundle's come placed).
	const moved = new Map<number, number>();
	if (place === undefined) {
		const numberOf = (id: string | null): number => {
			const match = id === null ? null : /^[A-Za-z][A-Za-z0-9]*-([1-9][0-9]*)/.exec(id);
			return match === null ? 0 : Number(match[1]);
		};
		const taken = new Set(
			identified(others.issues)
				.map((issue) => numberOf(issue.id))
				.filter((n) => n > 0),
		);
		const tops = issues.map(({ record }) =>
			chosen?.has(record) === true
				? 0
				: numberOf(NUMBERED_KEY.exec(record.key ?? record.id)?.[0] ?? null),
		);
		const used = new Set(tops.filter((n) => n > 0 && !taken.has(n)));
		// A moved task the import already wrote keeps its number, and its subtasks with it (`settledOf`).
		const settled = settledOf(target.issues, own);
		issues.forEach(({ record }, i) => {
			const top = tops[i] ?? 0;
			if (top === 0 || !taken.has(top) || moved.has(top)) return;
			const had = numberOf(settled.get(issueUid(record)) ?? null);
			if (had > 0 && !taken.has(had) && !used.has(had)) {
				used.add(had);
				moved.set(top, had);
			}
		});
		let next = Math.max(0, ...taken, ...used) + 1;
		for (const top of tops)
			if (top > 0 && taken.has(top) && !moved.has(top)) moved.set(top, next++);
	}
	const issueEntries: Planned[] = [];
	for (const { record, facts } of plannedIssues) {
		const key = record.key ?? record.id;
		const numbered = NUMBERED_KEY.exec(key);
		const placed = place?.ids.get(record) ?? chosen?.get(record);
		const [top = "", ...sub] = numbered?.[2]?.split(".") ?? [];
		const renumber = moved.get(Number(top));
		const id =
			placed ??
			(numbered === null
				? key
				: `${projectKey}-${renumber === undefined ? numbered[2] : [String(renumber), ...sub].join(".")}`);
		const uid = issueUid(record);
		const entry = plan(record, facts, id, uid, `${ISSUES_FOLDER}/${fileName(id, record.title)}`);
		issueEntries.push(entry);
		const copies: Record<string, NestedValue> = {};
		if (place !== undefined) {
			// Every source key stays in the extension, and the source's URL (ADR 0019 section 6).
			if (record.key !== undefined) copies[names.key] = record.key;
			if (record.url !== undefined) copies.url = record.url;
			if (place.renumbered.has(record)) entry.lossy.add("renumbered");
			if (record.body?.format === "text") entry.lossy.add("text_body");
		} else if (numbered === null) {
			entry.diagnostics.push({
				code: "import.source_invalid",
				severity: "error",
				message: `${facts.from ?? record.id}: the id ${key} is not a task ID such as ${projectKey}-1 or ${projectKey}-1.2.`,
				key: "id",
			});
		} else if (id !== key) {
			copies[names.key] = key;
			entry.lossy.add(NUMBERED_KEY.exec(id)?.[2] === numbered[2] ? "id_key" : "renumbered");
		}

		// The state: by the status's label, or Canceled when archived and the first backlog state for a draft.
		const written = record.status.trim();
		const draft = isDraft(record);
		let state: TargetState | null;
		let flagged = false;
		if (record.archived === true) {
			state = canceled;
			flagged = true;
		} else if (draft) {
			state = firstBacklog;
			flagged = true;
		} else {
			state = stateOf(written);
		}
		// The status as written, whenever the state doesn't say it exactly: a state from a flag, or a label in another
		// case or with spaces. The check maps it back.
		if (written !== "" && (flagged || (state !== null && state.label !== record.status)))
			copies[names.status] = record.status;
		if (state === null) {
			entry.diagnostics.push({
				code: "import.unmapped_status",
				severity: "error",
				message: !flagged
					? `The status ${JSON.stringify(written)} is no state of the workflow.`
					: `The workflow has no ${draft && record.archived !== true ? "first" : "canceled"} state for this ${facts.kind.replace("_", " ")}.`,
				key: "status",
			});
		}
		entry.status = state?.slug ?? null;
		entry.category = state?.category ?? null;
		entry.diagnostics.push(...(facts.after ?? []));
		if (place === undefined) {
			for (const later of ISSUE_KEYS_LATER) {
				if (record[later] !== undefined) entry.diagnostics.push(notYet(`an issue's ${later}`));
			}
		}

		// priority, through the mapping; the source's word kept whenever `priority` doesn't say it exactly.
		let priority: string | null = null;
		if (record.priority !== undefined) {
			priority = mapping.priority(record.priority);
			if (priority !== record.priority) {
				copies[names.priority] = record.priority;
				// MoSCoW's words are backlog-md's lossy item; a config's mapping is the person's own choice.
				if (place === undefined) entry.lossy.add("priority");
			}
		}
		// A config's type, assignee and labels (SHIP-293.5); the source's word kept whenever it changed.
		let type = record.type;
		let assignee = record.assignee;
		let delegate: string | undefined;
		let labels = [...(record.labels ?? [])];
		const fieldsKept: Record<string, unknown> = { ...(record.fields ?? {}) };
		if (place !== undefined) {
			if (record.type !== undefined) {
				type = place.type(record.type);
				if (type !== record.type) copies.type = record.type;
			}
			if (record.assignee !== undefined) {
				assignee = place.assignee(record.assignee);
				if (assignee !== record.assignee) copies.assignee = record.assignee;
			}
			// The agent delegate (ADR 0029) is an agent profile's name, written as given; anything else is kept.
			if (record.delegate !== undefined) {
				if (AGENT_NAME.test(record.delegate)) delegate = record.delegate;
				else copies.delegate = record.delegate;
			}
			const mapped = labels.flatMap((label) => {
				const to = place.label(label);
				return to === null ? [] : [to];
			});
			if (!same(mapped, labels)) copies.labels = labels;
			labels = mapped;
			for (const name of place.fieldLabels) {
				// The record's own fields: a mapped field named `constructor` it lacks is no value.
				const value = Object.hasOwn(fieldsKept, name) ? fieldsKept[name] : undefined;
				const values =
					typeof value === "string"
						? [value]
						: Array.isArray(value) && value.every((v) => typeof v === "string")
							? (value as string[])
							: null;
				if (values === null) continue;
				labels.push(...values);
				delete fieldsKept[name];
			}
			labels = unique(labels, false);
		}

		// Links: the parent, the milestone and relations, by the UIDs the plan gives the records they name.
		let parentUid: string | null = null;
		if (typeof record.parent === "string") {
			const parent = issueById.get(record.parent);
			if (parent === undefined) {
				copies[names.parent] = record.parent;
				unresolved.push({ record: record.id, field: names.parent, value: record.parent });
			} else parentUid = issueUid(parent);
		}
		if (record.milestone !== undefined) {
			const milestone = milestoneById.get(record.milestone);
			if (milestone === undefined) {
				copies[names.milestone] = record.milestone;
				unresolved.push({ record: record.id, field: names.milestone, value: record.milestone });
			} else entry.milestoneUid = milestoneUid(milestone);
		}
		const blockedBy: string[] = [];
		const documentsList: string[] = [];
		const missing = new Set<string>();
		const kept = new Map<string, string[]>();
		for (const relation of record.relations ?? []) {
			const to =
				place === undefined ? mapping.relations[relation.type] : place.relation(relation.type);
			if (to === "extension") {
				kept.set(relation.type, [...(kept.get(relation.type) ?? []), relation.target]);
				continue;
			}
			if (to === "parent") {
				const parent = issueById.get(relation.target);
				if (parent === undefined || parentUid !== null) {
					kept.set(relation.type, [...(kept.get(relation.type) ?? []), relation.target]);
					if (parent === undefined) {
						unresolved.push({ record: record.id, field: relation.type, value: relation.target });
					}
				} else parentUid = issueUid(parent);
				continue;
			}
			const linkField = relation.type as ImportUnresolved["field"];
			if (to === "blocked_by") {
				const blocker = issueById.get(relation.target);
				if (blocker === undefined) {
					missing.add(relation.type);
					// A config keeps only the targets outside the bundle, under `relations`.
					if (place !== undefined) {
						kept.set(relation.type, [...(kept.get(relation.type) ?? []), relation.target]);
					}
					unresolved.push({ record: record.id, field: linkField, value: relation.target });
				} else if (!blockedBy.includes(issueUid(blocker))) blockedBy.push(issueUid(blocker));
			} else if (to === "documents") {
				const trimmed = relation.target.trim();
				const document = documentById.get(trimmed);
				if (document !== undefined) {
					const path = documentPath.get(document) as string;
					// Only planned beside: a document the project no longer has at its path is not linked.
					if (only !== undefined && !target.documents.paths.has(path)) {
						unresolved.push({ record: record.id, field: linkField, value: relation.target });
						continue;
					}
					if (!documentsList.includes(path)) documentsList.push(path);
					continue;
				}
				if (RECORD_ID_PATTERN.test(trimmed.toLowerCase())) {
					unresolved.push({ record: record.id, field: linkField, value: relation.target });
					continue;
				}
				// A path links only when it is a document of the project: relative, without `..`, inside a mount
				// (ADR 0019, 2026-12-05 amendment).
				const path = trimmed.replace(/^\.\//, "");
				const resolves =
					!URL.test(path) && isProjectPath(path, project) && target.documents.paths.has(path);
				references.push({
					record: record.id,
					field: relation.type as ImportReference["field"],
					value: relation.target,
					resolves,
					document: resolves ? path : null,
				});
				if (resolves && !documentsList.includes(path)) documentsList.push(path);
			} else {
				entry.diagnostics.push(notYet(`the relation type ${JSON.stringify(relation.type)}`));
			}
		}
		// A link to a record outside the bundle is kept under the source's name (the reader may keep it already).
		if (place === undefined) {
			for (const type of missing) {
				copies[type] = (record.relations ?? []).filter((r) => r.type === type).map((r) => r.target);
			}
		} else {
			// A config keeps them, and the types it keeps in the extension, under `relations`, in source order.
			if (kept.size > 0) {
				const relations: Record<string, NestedValue> = {};
				for (const [type, targets] of kept) relations[plainKey(type)] = targets;
				copies.relations = relations;
				if ([...kept.keys()].some((type) => place.relation(type) === "extension")) {
					entry.lossy.add("relation_extension");
				}
				if ([...kept.keys()].some((type) => plainKey(type) !== type)) entry.lossy.add("field_key");
			}
			const attachments = place.attachments.get(record.id) ?? [];
			if (attachments.length > 0) {
				const links: Record<string, NestedValue> = {};
				attachments.forEach((link, i) => {
					links[`a${i + 1}`] = link;
				});
				copies.attachments = links;
				entry.lossy.add("attachment_link");
			}
		}
		entry.modifiedAt = record.updated_at ?? null;

		notes(facts, {
			key: { kind: "task", from: "id", to: "id", kept: id === key ? "exact" : "changed" },
			...(record.priority === undefined
				? {}
				: {
						priority: {
							kind: "task",
							from: "priority",
							to: "priority",
							kept: priority === record.priority ? "exact" : "changed",
						},
					}),
			draft_state: {
				kind: "task",
				from: "drafts/",
				to: `status: ${firstBacklog?.slug ?? "backlog"}`,
				kept: "changed",
			},
		});
		const fields = place === undefined ? record.fields : bundleFields(fieldsKept, entry);
		const ext = extensionOf(facts, fields, copies);
		// A config gives an issue without `created_at` the import's start time; without one it stays out, as before.
		const createdAt = record.created_at ?? place?.createdAt;
		const body =
			place === undefined
				? (record.body?.text ?? "")
				: criteriaBody(record.body?.text ?? "", record.criteria, record.done_criteria, entry);
		if (place !== undefined) {
			const written = { id, status: entry.status, type, assignee, delegate, labels, priority };
			for (const row of issueRows(record, mapping.namespace, place, written)) field(row);
		}
		build(entry, () => [
			formatNewFile(
				[
					{ key: "schema_version", value: FORMAT_VERSION },
					{ key: "uid", value: uid, quote: true },
					{ key: "id", value: id, quote: true },
					{ key: "project_uid", value: project.uid, quote: true },
					{ key: "title", value: record.title, quote: true },
					{ key: "status", value: entry.status ?? written },
					...(createdAt === undefined
						? []
						: [{ key: "created_at", value: createdAt, quote: true }]),
					...(type === undefined ? [] : [{ key: "type", value: type }]),
					...(priority === null ? [] : [{ key: "priority", value: priority }]),
					...(assignee === undefined ? [] : [{ key: "assignee", value: assignee, quote: true }]),
					...(delegate === undefined ? [] : [{ key: "delegate", value: delegate, quote: true }]),
					...(labels.length === 0 ? [] : [{ key: "labels", value: [...labels] }]),
					...(place === undefined || record.due === undefined
						? []
						: [{ key: "due", value: record.due, quote: true }]),
					...(place === undefined || record.estimate === undefined
						? []
						: [
								{
									key: "estimate",
									value: { value: record.estimate.value, unit: record.estimate.unit },
								},
							]),
					...(parentUid === null ? [] : [{ key: "parent_uid", value: parentUid, quote: true }]),
					...(entry.milestoneUid === null
						? []
						: [{ key: "milestone_uid", value: entry.milestoneUid, quote: true }]),
					...(blockedBy.length === 0 ? [] : [{ key: "blocked_by", value: blockedBy, quote: true }]),
					...(documentsList.length === 0 ? [] : [{ key: "documents", value: documentsList }]),
					...extensionEntry(mapping.namespace, ext),
				],
				body,
			),
		]);
	}

	// Comments in `.shipfr/comments/`, each a file of its issue (ADR 0021), numbered per issue in the source's time order.
	const commentEntries: Planned[] = [];
	if (place !== undefined) {
		const issueOf = new Map<string, Planned>();
		for (const entry of issueEntries) {
			if (entry.record !== null && !issueOf.has(entry.record.id))
				issueOf.set(entry.record.id, entry);
		}
		const commentUid = (id: string): string => nameUid(naming, mapping.uidName("comment", id));
		const commentIds = new Set(comments.map((c) => c.record.id));
		const timed = comments.map((comment, order) => ({
			...comment,
			order,
			at: utcInstant(comment.record.created_at) ?? place.createdAt,
		}));
		const byIssue = new Map<Planned | undefined, typeof timed>();
		for (const comment of timed) {
			const issue = issueOf.get(comment.record.issue);
			byIssue.set(issue, [...(byIssue.get(issue) ?? []), comment]);
		}
		const groups = [...issueEntries, undefined].flatMap((issue) => {
			const own = byIssue.get(issue);
			byIssue.delete(issue);
			return own === undefined ? [] : [{ issue, own }];
		});
		for (const { issue, own } of groups) {
			own.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.order - b.order));
			own.forEach(({ record, facts, at }, i) => {
				const id = issue === undefined ? record.id : `${issue.id}-c${i + 1}`;
				const uid = commentUid(record.id);
				const entry = plan(record, facts, id, uid, `${COMMENTS_FOLDER}/${id}.md`);
				commentEntries.push(entry);
				if (record.body?.format === "text") entry.lossy.add("text_body");
				const fail = (message: string, key?: string): void => {
					entry.diagnostics.push({
						code: "import.source_invalid",
						severity: "error",
						message: `${facts.from ?? record.id}: ${message}`,
						...(key === undefined ? {} : { key }),
					});
				};
				if (issue === undefined || issue.uid === null) {
					fail(
						`the comment's issue ${record.issue} is no issue of the bundle; a comment is a file of its issue.`,
						"issue",
					);
					return;
				}
				const text = trimBlankLines((record.body?.text ?? "").replace(/\r\n?/g, "\n"));
				if (text.trim() === "") {
					fail("the comment has no text; ShipFR keeps no empty comment.", "body");
					return;
				}
				const size = new TextEncoder().encode(text).length;
				if (size > COMMENT_BODY_MAX) {
					fail(
						`the comment is ${size} bytes; a comment holds at most ${COMMENT_BODY_MAX} bytes.`,
						"body",
					);
					return;
				}
				const ext: Record<string, NestedValue> = { source: place.source, id: record.id };
				let replyTo: string | null = null;
				if (record.parent !== undefined) {
					field({ kind: "comment", from: "parent", to: "reply_to", kept: "changed" });
					if (commentIds.has(record.parent)) replyTo = commentUid(record.parent);
					else {
						ext.parent = record.parent;
						unresolved.push({ record: record.id, field: "parent", value: record.parent });
					}
				}
				field({ kind: "comment", from: "id", to: "extensions.import.id", kept: "extension" });
				field({ kind: "comment", from: "issue", to: "issue_uid", kept: "changed" });
				field({ kind: "comment", from: "author", to: "actor", kept: "changed" });
				field({
					kind: "comment",
					from: "created_at",
					to: "created_at",
					kept: record.created_at === at ? "exact" : "changed",
				});
				field({
					kind: "comment",
					from: "body",
					to: "body",
					kept:
						record.body?.format === "markdown" && text === record.body.text ? "exact" : "changed",
				});
				build(entry, () => [
					formatNewFile(
						[
							{ key: "schema_version", value: FORMAT_VERSION },
							{ key: "uid", value: uid, quote: true },
							{ key: "id", value: id, quote: true },
							{ key: "project_uid", value: project.uid, quote: true },
							{ key: "issue_uid", value: issue.uid as string, quote: true },
							{
								key: "actor",
								value: record.author === undefined ? place.source : place.assignee(record.author),
								quote: true,
							},
							{ key: "via", value: "import bundle", quote: true },
							{ key: "created_at", value: at, quote: true },
							...(replyTo === null ? [] : [{ key: "reply_to", value: replyTo, quote: true }]),
							...extensionEntry("import", ext),
						],
						`${text}\n`,
					),
				]);
			});
		}
	}

	// Each planned file read back and checked by ShipFR's own rules.
	const slugs = states?.map((s) => s.slug) ?? null;
	const all = [...(workflowFile === null ? [] : [workflowFile]), ...planned];
	// Milestone files are read as `milestone list` reads them, then checked together (ADR 0017 milestone rules).
	const milestoneFiles = new Map<MilestoneFile, Planned>();
	for (const entry of all) {
		if (entry.bytes === null) continue;
		const read = parseSource(entry.bytes);
		if (!read.ok) {
			entry.diagnostics.push(...read.diagnostics);
			continue;
		}
		const kind = entry.record?.kind ?? "workflow";
		switch (kind) {
			case "workflow":
				entry.diagnostics.push(...errorsOf(validateWorkflow(read).diagnostics));
				break;
			case "milestone":
				milestoneFiles.set(
					viewMilestone(entry.path.slice(MILESTONES_FOLDER.length + 1), {
						kind: "read",
						source: read,
						modifiedAt: entry.modifiedAt ?? "",
					}),
					entry,
				);
				break;
			case "comment":
				entry.diagnostics.push(
					...errorsOf(
						viewComment(
							entry.path.slice(COMMENTS_FOLDER.length + 1),
							{ kind: "read", source: read, modifiedAt: "" },
							project,
						).diagnostics,
					),
				);
				break;
			case "document":
				// One an earlier import wrote is there, whatever its size.
				if (
					target.documentMax !== undefined &&
					entry.bytes.length > target.documentMax &&
					!(target.hasOrigin && target.documents.paths.has(entry.path))
				) {
					const { code, message, hint } = limitExceededError(
						"document_bytes",
						target.documentMax,
						entry.bytes.length,
						entry.path,
					);
					entry.diagnostics.push({
						code: code as "limit.exceeded",
						severity: "error",
						message: `${message}${hint === undefined ? "" : ` ${hint}`}`,
					});
				}
				for (const warning of readRecordKeys(read.data).diagnostics) {
					warnings.push({ ...warning, message: `${entry.path}: ${warning.message}` });
				}
				break;
			default:
				entry.diagnostics.push(...errorsOf(validateIssue(read, slugs).diagnostics));
		}
	}
	const viewed = [...milestoneFiles.keys()];
	checkMilestoneSet(project, viewed).forEach((file, i) => {
		milestoneFiles.get(viewed[i] as MilestoneFile)?.diagnostics.push(...errorsOf(file.diagnostics));
	});

	// Collisions with what the project holds.
	const byPath = (list: readonly { id: string | null; path: string }[]) =>
		new Map(
			list.flatMap((item) =>
				item.id === null ? [] : [[item.id.toLowerCase(), item.path] as const],
			),
		);
	// Only the project's own records clash; this import's, found by their UIDs, are what a resume finds again.
	const issueIds = byPath(others.issues);
	const milestoneByIds = byPath(others.milestones);
	const otherPaths = new Set(
		[...others.issues, ...others.milestones, ...others.comments].map((f) => f.path),
	);
	const uids = new Map(
		[...target.issues, ...target.milestones, ...target.comments].flatMap((f) =>
			typeof f.uid === "string" ? [[f.uid, f.path] as const] : [],
		),
	);
	for (const entry of planned) {
		const before = collisions.length;
		const lower = entry.id?.toLowerCase() ?? "";
		const kind = entry.record?.kind;
		// A UID already in the project, except on a resume, where the import's own files are found by theirs.
		const holder = entry.uid === null || target.hasOrigin ? undefined : uids.get(entry.uid);
		if (holder !== undefined) {
			collisions.push({ kind: "uid", value: entry.uid ?? "", path: entry.path, existing: holder });
		}
		if (kind === "issue" && issueIds.has(lower)) {
			collisions.push({
				kind: "issue_id",
				value: entry.id ?? "",
				path: entry.path,
				existing: issueIds.get(lower) ?? "",
			});
		} else if (kind === "milestone" && milestoneByIds.has(lower)) {
			collisions.push({
				kind: "milestone_id",
				value: entry.id ?? "",
				path: entry.path,
				existing: milestoneByIds.get(lower) ?? "",
			});
		} else if (kind === "document") {
			if (target.documents.paths.has(entry.path)) {
				collisions.push({
					kind: "document_path",
					value: entry.path,
					path: entry.path,
					existing: entry.path,
				});
			}
			for (const existing of target.documents.ids.get(entry.id ?? "") ?? []) {
				if (existing === entry.path) continue;
				collisions.push({ kind: "record_id", value: entry.id ?? "", path: entry.path, existing });
			}
		}
		if (collisions.length === before && otherPaths.has(entry.path)) {
			collisions.push({ kind: "path", value: entry.path, path: entry.path, existing: entry.path });
		}
	}

	// Which open milestones have only finished issues: they import open, and a person closes them (call 8).
	const finished: string[] = [];
	for (const entry of planned) {
		if (entry.record?.kind !== "milestone" || entry.status !== "open") continue;
		const own = issueEntries.filter((issue) => issue.milestoneUid === entry.uid);
		if (own.length > 0 && own.every((i) => i.category === "done" || i.category === "canceled")) {
			finished.push(entry.id ?? "");
		}
	}

	// The source's settings.
	for (const row of source.configRows(workflowFile?.path ?? null)) field(row);

	// The invalid records, the files and the report.
	invalid.push(...later);
	for (const entry of all) {
		if (!entry.diagnostics.some((d) => d.severity === "error")) continue;
		invalid.push({
			record: entry.record?.id ?? null,
			kind: entry.kind,
			source: entry.facts?.from ?? null,
			path: entry.path,
			diagnostics: entry.diagnostics,
		});
	}
	const ofKind = (kind: ImportRecordKind): Planned[] => planned.filter((p) => p.kind === kind);
	const ordered = [
		...(workflowFile === null ? [] : [workflowFile]),
		...planned.filter((p) => p.record?.kind === "milestone").sort(byId),
		...ofKind("document").sort(byPathOrder),
		...planned.filter((p) => p.record?.kind === "document" && p.kind !== "document").sort(byId),
		...issueEntries,
		...commentEntries,
	];
	const files: ImportPlannedFile[] = ordered.map((entry) => ({
		path: entry.path,
		kind: entry.kind,
		id: entry.id,
		uid: entry.uid,
		source: entry.facts?.from ?? null,
		status: entry.status,
		modified_at: entry.modifiedAt,
		lossy: LOSSY_ORDER.filter((item) => entry.lossy.has(item)),
	}));
	const lossy: ImportLossy[] = [];
	for (const item of LOSSY_ORDER) {
		const records = ordered.filter((entry) => entry.lossy.has(item)).length;
		if (records === 0) continue;
		// A bundle has no file names to refer to: its file_name message names none.
		const message =
			item === "file_name" && place !== undefined
				? "File names follow ShipFR's <id>-<slug>.md."
				: LOSSY_MESSAGES[item];
		// A task of `completed/` that isn't finished by its status imports as it says, and a person should know which.
		const open =
			item !== "completed"
				? []
				: issueEntries.flatMap(({ record, category, lossy: items }) =>
						record?.kind === "issue" &&
						items.has(item) &&
						category !== null &&
						category !== "done" &&
						category !== "canceled"
							? [`${record.id} (${record.status})`]
							: [],
					);
		lossy.push({
			item,
			message:
				open.length === 0
					? message
					: `${message} Not finished by their status: ${open.join(", ")}.`,
			records,
			...(item !== "document_name"
				? {}
				: {
						values: ordered.flatMap((entry) =>
							entry.lossy.has(item) ? [`${entry.record?.id ?? ""} as ${entry.path}`] : [],
						),
					}),
		});
	}
	lossy.push(...source.configLossy);
	const plannedPaths = new Set(ordered.map((entry) => entry.path));
	const emptyTarget =
		!others.inUse &&
		![...plannedPaths].some((path) => target.documents.paths.has(path)) &&
		!target.hasOrigin;
	// Each record's readable ID, its source's kept or the project's next, in write order.
	const ids: ImportIdChoice[] = ordered.flatMap((entry): ImportIdChoice[] => {
		const { record } = entry;
		if (
			record === null ||
			entry.id === null ||
			entry.kind === "workflow" ||
			entry.kind === "comment"
		)
			return [];
		let from: string | undefined;
		if (record.kind === "issue")
			from = place === undefined ? (record.key ?? record.id) : record.key;
		else if (record.kind === "milestone") from = record.id;
		else if (record.kind === "document") from = record.series_id ?? record.id;
		if (from === undefined) return [];
		return [{ kind: entry.kind, record: record.id, from, to: entry.id, kept: from === entry.id }];
	});
	// What an import into a project in use must be given: the planned files, so a project changed since is refused.
	// The import's start time (the clock's second until an origin records it) is left out: a record without
	// `created_at` takes it, and a dry run and an import a second apart plan the same project (SHIP-293.4).
	const start = place === undefined ? null : `"${place.createdAt}"`;
	const stable = (bytes: Uint8Array): Uint8Array =>
		start === null
			? bytes
			: new TextEncoder().encode(new TextDecoder().decode(bytes).replaceAll(start, '"<start>"'));
	const planRevision = revisionOf(
		new TextEncoder().encode(
			[
				`workflow\t${workflowSetting ?? ""}`,
				...ordered.flatMap((entry) =>
					entry.bytes === null
						? []
						: [`${entry.path}\t${revisionOf(stable(entry.bytes))}\t${entry.modifiedAt ?? ""}`],
				),
			].join("\n"),
		),
	);

	const report: ImportReport<S> = {
		mode: "dry_run",
		project: { uid: project.uid, key: project.key, name: project.name, path: project.path },
		source: source.summary,
		counts: [...source.counts],
		statuses,
		workflow: workflowFile?.path ?? null,
		files,
		fields: [...fields.values()],
		lossy,
		collisions,
		unresolved,
		references,
		invalid,
		finished_milestones: finished,
		empty_target: emptyTarget,
		target: {
			issues: others.issues.length,
			milestones: others.milestones.length,
			documents: [...target.documents.paths].filter((path) => !plannedPaths.has(path)).length,
			comments: others.comments.length,
		},
		ids,
		plan_revision: planRevision,
		valid: invalid.length === 0 && unmapped.length === 0,
	};
	return {
		report,
		writes: ordered.flatMap((entry) =>
			entry.bytes === null
				? []
				: [{ path: entry.path, bytes: entry.bytes, modifiedAt: entry.modifiedAt }],
		),
		descriptor: { workflow: workflowSetting, config: source.config },
		namespace: mapping.namespace,
		records: ordered.flatMap((entry) =>
			entry.record === null || entry.facts === null || entry.kind === "workflow"
				? []
				: [
						{
							record: entry.record,
							kind: entry.kind,
							from: entry.facts.from,
							id: entry.id ?? "",
							uid: entry.uid,
							path: entry.path,
							bytes: entry.bytes,
						},
					],
		),
		warnings,
	};
}

/**
 * True for a path a link may name in the project: relative, `/`-separated, without `.` or `..` segments, inside one of
 * the project's mounts (ADR 0019, 2026-12-05 amendment).
 */
export function isProjectPath(path: string, project: ProjectDetail): boolean {
	if (path === "" || path.startsWith("/") || path.startsWith("~") || /^[A-Za-z]:/.test(path))
		return false;
	if (path.includes("\\")) return false;
	const segments = path.split("/");
	if (segments.some((s) => s === "" || s === "." || s === "..")) return false;
	return project.documentation.some((m) => m.path === "." || path.startsWith(`${m.path}/`));
}

/**
 * The record's `extensions.<namespace>`: `fields` and the planner's copies of the source's words, in the reader's
 * layout; without one, the copies first, then `fields` in order. A key in both takes the value in `fields`.
 */
function extensionOf(
	facts: RecordFacts,
	fields: Readonly<Record<string, unknown>> | undefined,
	copies: Readonly<Record<string, NestedValue>>,
): Record<string, NestedValue> {
	const given = fields ?? {};
	const order = unique(
		[...(facts.layout ?? Object.keys(copies)), ...Object.keys(given), ...Object.keys(copies)],
		false,
	);
	const ext: Record<string, NestedValue> = {};
	for (const name of order) {
		const value = Object.hasOwn(given, name)
			? given[name]
			: Object.hasOwn(copies, name)
				? copies[name]
				: undefined;
		if (value === undefined) continue;
		ext[name] = value as NestedValue;
	}
	return ext;
}

/** Builds a planned file's bytes; a value `formatNewFile` can't write refuses the record instead of the run. */
function build(entry: Planned, make: () => [Uint8Array]): void {
	try {
		[entry.bytes] = make();
	} catch (error) {
		entry.diagnostics.push({
			code: "import.source_invalid",
			severity: "error",
			message: `${entry.facts?.from ?? entry.path}: a value can't be written as ShipFR frontmatter (${error instanceof Error ? error.message : String(error)}).`,
		});
	}
}

/** `extensions: { <namespace>: ... }`, quoted throughout as in ADR 0017's examples; nothing when it is empty. */
function extensionEntry(
	namespace: string,
	ext: Readonly<Record<string, NestedValue>>,
): FileEntry[] {
	return Object.keys(ext).length === 0
		? []
		: [{ key: "extensions", value: { [namespace]: ext }, quote: true }];
}

/** A bundle time in ShipFR's form, UTC in whole seconds (ADR 0021); one `Date` can't read is kept, for the check to refuse. */
function utcInstant(text: string | undefined): string | undefined {
	if (text === undefined) return undefined;
	const time = Date.parse(text);
	return Number.isNaN(time) ? text : wholeSeconds(new Date(time));
}

/**
 * The IDs the import's own files have now, by UID (a resume, or the check after the import). A record the plan
 * renumbers keeps the ID its file has, so a project that grew since plans the same IDs (SHIP-293.3).
 */
export function settledOf(
	files: readonly { readonly id: string | null; readonly uid?: string | null }[],
	own: ReadonlySet<string>,
): Map<string, string> {
	return new Map(
		files.flatMap((f) =>
			typeof f.uid === "string" && own.has(f.uid) && f.id !== null ? [[f.uid, f.id] as const] : [],
		),
	);
}

/**
 * The records whose IDs an import renumbers around: those with a UID. A file without one (edited by hand, or broken)
 * still clashes, so the import is refused rather than planned around what may be its own file.
 */
export function identified<T extends { readonly uid?: string | null }>(files: readonly T[]): T[] {
	return files.filter((f) => typeof f.uid === "string");
}

/**
 * The target as an import plans against it in a fork (ADR 0034): an import's UIDs are named under the project's UID,
 * which a fork changes, so the project UID is the first of the descriptor's `uid` and each `forked_from` UID under
 * which the import's own records (`names`, as `uidName` gives them) are found in the project; the descriptor's `uid`
 * when none are. A carried import then verifies and resumes as before; a new one names its records under the fork's.
 */
export function importTarget(target: ImportTarget, names: readonly string[]): ImportTarget {
	const candidates = ownedUids(target.project);
	if (candidates.length === 1 || names.length === 0) return target;
	const held = new Set(
		[...target.issues, ...target.milestones, ...target.comments].flatMap((file) =>
			typeof file.uid === "string" ? [file.uid] : [],
		),
	);
	const found = candidates.find((uid) => names.some((name) => held.has(nameUid(uid, name))));
	return found === undefined || found === target.project.uid
		? target
		: { ...target, namedUnder: found };
}

/** What a project holds besides an import's own records (by their UIDs), and whether it is in use (SHIP-293.3). */
export function othersOf(
	target: Pick<ImportTarget, "issues" | "milestones" | "comments">,
	own: ReadonlySet<string>,
): {
	readonly issues: ImportTarget["issues"];
	readonly milestones: ImportTarget["milestones"];
	readonly comments: ImportTarget["comments"];
	readonly inUse: boolean;
} {
	const notOwn = <T extends { readonly uid?: string | null }>(files: readonly T[]): T[] =>
		files.filter((f) => typeof f.uid !== "string" || !own.has(f.uid));
	const issues = notOwn(target.issues);
	const milestones = notOwn(target.milestones);
	const comments = notOwn(target.comments);
	return {
		issues,
		milestones,
		comments,
		inUse: issues.length > 0 || milestones.length > 0 || comments.length > 0,
	};
}

function notYet(what: string): Diagnostic {
	return {
		code: "import.source_invalid",
		severity: "error",
		message: `The import can't place ${what} yet (SHIP-293.2); nothing of this record is imported.`,
	};
}

function noMount(key: string, project: ProjectDetail): Diagnostic {
	return {
		code: "import.mount_missing",
		severity: "error",
		message: `${project.key ?? project.path} has no \`${key}\` mount to import this into; mount one with \`shipfr doc mount ${key}\`.`,
	};
}

function errorsOf(diagnostics: readonly Diagnostic[]): Diagnostic[] {
	return diagnostics.filter((d) => d.severity === "error");
}

function byId(a: Planned, b: Planned): number {
	const na = Number(/-(\d+)$/.exec(a.id ?? "")?.[1] ?? Number.NaN);
	const nb = Number(/-(\d+)$/.exec(b.id ?? "")?.[1] ?? Number.NaN);
	if (na !== nb && !Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
	return byPathOrder(a, b);
}

function byPathOrder(a: Planned, b: Planned): number {
	return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/** Each value once, in order; case ignored and empty values dropped unless `caseless` is false. */
function unique(values: readonly string[], caseless = true): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const value of values) {
		const key = caseless ? value.toLowerCase() : value;
		if ((caseless && value === "") || seen.has(key)) continue;
		seen.add(key);
		out.push(value);
	}
	return out;
}

/** A name as a plain key of the extension: lowercase, every run of other characters one `_` (`Story points`). */
function plainKey(name: string): string {
	const key = name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "");
	return /^[a-z]/.test(key) ? key : `f_${key}`;
}

/**
 * A bundle record's `fields` as the extension holds them (SHIP-293.5): names as plain keys, values frontmatter can
 * hold; a list of numbers or of mappings as its JSON text, a null or an empty value dropped. Two names that make one
 * key refuse the record.
 */
function bundleFields(
	fields: Readonly<Record<string, unknown>>,
	entry: Planned,
): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	const from = new Map<string, string>();
	for (const [name, value] of Object.entries(fields)) {
		const key = plainKey(name);
		if (key !== name) entry.lossy.add("field_key");
		const other = from.get(key);
		if (other !== undefined) {
			entry.diagnostics.push({
				code: "import.source_invalid",
				severity: "error",
				message: `The fields ${JSON.stringify(other)} and ${JSON.stringify(name)} both become the extension key ${key}; rename one in the bundle.`,
				key: "fields",
			});
			continue;
		}
		from.set(key, name);
		const nested = nestedValue(value, entry);
		if (nested !== undefined) out[key] = nested;
	}
	return out;
}

function nestedValue(value: unknown, entry: Planned): NestedValue | undefined {
	if (typeof value === "string" || typeof value === "boolean") return value;
	if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
	if (value === null || value === undefined) {
		entry.lossy.add("field_value");
		return undefined;
	}
	if (Array.isArray(value)) {
		if (value.length === 0) return undefined;
		if (value.every((v) => typeof v === "string" && v !== "")) return value as string[];
		entry.lossy.add("field_value");
		return JSON.stringify(value);
	}
	const mapping: Record<string, NestedValue> = {};
	for (const [name, inner] of Object.entries(value as Record<string, unknown>)) {
		const key = plainKey(name);
		if (key !== name) entry.lossy.add("field_key");
		if (Object.hasOwn(mapping, key)) {
			entry.lossy.add("field_value");
			return JSON.stringify(value);
		}
		const nested = nestedValue(inner, entry);
		if (nested !== undefined) mapping[key] = nested;
	}
	return Object.keys(mapping).length === 0 ? undefined : mapping;
}

/**
 * The body with a bundle issue's criteria and done criteria as its `## Acceptance criteria` and `## Definition of Done`
 * sections (ADR 0012), each item `AC-n` or `DOD-n` with its box as the bundle says, after the body's own items.
 */
function criteriaBody(
	body: string,
	criteria: readonly BundleCriterion[] | undefined,
	done: readonly BundleCriterion[] | undefined,
	entry: Planned,
): string {
	const refused = (items: readonly BundleCriterion[] | undefined): boolean =>
		(items ?? []).some((item) => /[\n\r]/.test(item.text) || item.text.trim() === "");
	for (const [key, items] of [
		["criteria", criteria],
		["done_criteria", done],
	] as const) {
		if (!refused(items)) continue;
		entry.diagnostics.push({
			code: "import.source_invalid",
			severity: "error",
			message: `An item of ${key} is empty or holds a line break; each item is one line.`,
			key,
		});
	}
	const items = refused(criteria) ? [] : (criteria ?? []);
	const doneItems = refused(done) ? [] : (done ?? []);
	const next = withCriteria(body, items, doneItems);
	const open = hidesAdded(body, next, items.length + doneItems.length);
	if (open !== null) {
		entry.diagnostics.push({
			code: "import.source_invalid",
			severity: "error",
			message: `The code block opened at line ${open} of the body is never closed, so it would hide the criteria written after it. Close it in the source.`,
			key: "body",
		});
	}
	return next;
}

/**
 * The body as the import writes it with these criteria and done criteria (ADR 0012): each list added to its section
 * after the section's own items, numbered on from them, its boxes checked as given. An item must be one non-empty line.
 * The export uses it too, to keep criteria out of the body only when they come back exactly (SHIP-315.1).
 */
export function withCriteria(
	body: string,
	criteria: readonly BundleCriterion[] | undefined,
	done: readonly BundleCriterion[] | undefined,
): string {
	let next = body;
	for (const [section, items] of [
		["acceptance_criteria", criteria ?? []],
		["definition_of_done", done ?? []],
	] as const) {
		if (items.length === 0) continue;
		const prefix = CRITERIA_PREFIX[section];
		const highest = readCriteria(next).items.reduce(
			(max, item) =>
				item.section === section && item.number !== null && item.number > max ? item.number : max,
			0,
		);
		next = newIssueBody(
			next,
			section === "acceptance_criteria" ? items.map((item) => item.text.trim()) : [],
			section === "definition_of_done" ? items.map((item) => item.text.trim()) : [],
		);
		items.forEach((item, i) => {
			if (!item.checked) return;
			const line = `- [ ] ${prefix}-${highest + i + 1} ${item.text.trim()}`;
			const at = next.lastIndexOf(line);
			if (at !== -1) next = `${next.slice(0, at)}- [x]${next.slice(at + 5)}`;
		});
	}
	return next;
}

/** The field table's rows for one bundle issue (SHIP-293.5): each key it holds, where it went and how. */
function issueRows(
	record: BundleIssue,
	namespace: string,
	place: Placement,
	written: {
		readonly id: string;
		readonly status: string | null;
		readonly type: string | undefined;
		readonly assignee: string | undefined;
		readonly delegate: string | undefined;
		readonly labels: readonly string[];
		readonly priority: string | null;
	},
): FieldRow[] {
	const row = (from: string, to: string, kept: FieldRow["kept"]): FieldRow => ({
		kind: "issue",
		from,
		to,
		kept,
	});
	const rows: FieldRow[] = [row("id", "id", record.key === written.id ? "exact" : "changed")];
	rows.push(row("title", "title", "exact"));
	rows.push(row("status", "status", written.status === record.status ? "exact" : "changed"));
	if (record.priority !== undefined) {
		rows.push(
			row("priority", "priority", written.priority === record.priority ? "exact" : "changed"),
		);
	}
	if (record.type !== undefined) {
		rows.push(row("type", "type", written.type === record.type ? "exact" : "changed"));
	}
	if (record.assignee !== undefined) {
		rows.push(
			row("assignee", "assignee", written.assignee === record.assignee ? "exact" : "changed"),
		);
	}
	if (record.delegate !== undefined) {
		rows.push(
			written.delegate === undefined
				? row("delegate", `extensions.${namespace}.delegate`, "extension")
				: row("delegate", "delegate", "exact"),
		);
	}
	if (record.labels !== undefined) {
		rows.push(row("labels", "labels", same(written.labels, record.labels) ? "exact" : "changed"));
	}
	if (record.created_at !== undefined) rows.push(row("created_at", "created_at", "exact"));
	else rows.push(row("created_at (none)", "created_at: the import's start", "changed"));
	if (record.updated_at !== undefined) rows.push(row("updated_at", "modified time", "changed"));
	if (record.due !== undefined) rows.push(row("due", "due", "exact"));
	if (record.estimate !== undefined) rows.push(row("estimate", "estimate", "exact"));
	if (typeof record.parent === "string") rows.push(row("parent", "parent_uid", "changed"));
	if (record.milestone !== undefined) rows.push(row("milestone", "milestone_uid", "changed"));
	for (const type of unique(
		(record.relations ?? []).map((r) => r.type),
		false,
	)) {
		const to = place.relation(type);
		rows.push(
			to === "extension"
				? row(
						`relations: ${type}`,
						`extensions.${namespace}.relations.${plainKey(type)}`,
						"extension",
					)
				: row(`relations: ${type}`, to === "parent" ? "parent_uid" : to, "changed"),
		);
	}
	if (record.body !== undefined) {
		rows.push(row("body", "body", record.body.format === "markdown" ? "exact" : "changed"));
	}
	if (record.criteria !== undefined)
		rows.push(row("criteria", "## Acceptance criteria", "changed"));
	if (record.done_criteria !== undefined) {
		rows.push(row("done_criteria", "## Definition of Done", "changed"));
	}
	if (record.url !== undefined) rows.push(row("url", `extensions.${namespace}.url`, "extension"));
	if (record.archived === true) rows.push(row("archived", "status: canceled", "changed"));
	for (const name of Object.keys(record.fields ?? {})) {
		rows.push(
			place.fieldLabels.has(name)
				? row(`fields: ${name}`, "labels", "changed")
				: row(`fields: ${name}`, `extensions.${namespace}.${plainKey(name)}`, "extension"),
		);
	}
	return rows;
}

function same(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((value, i) => value === b[i]);
}
