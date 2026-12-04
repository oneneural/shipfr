import {
	type BacklogImportReport,
	type Diagnostic,
	FORMAT_VERSION,
	type ImportCollision,
	type ImportCount,
	type ImportFieldMapping,
	type ImportInvalidRecord,
	type ImportLossy,
	type ImportLossyItem,
	type ImportPlannedFile,
	type ImportRecordKind,
	type ImportReference,
	type ImportStatusMapping,
	type ImportUnresolved,
	MILESTONES_FOLDER,
	type ProjectDetail,
	RECORD_ID_PATTERN,
	type WorkflowCategory,
} from "@shipfr/contracts";
import {
	backlogBody,
	type FileEntry,
	formatNewFile,
	type NestedMapping,
	type NestedValue,
	parseSource,
} from "@shipfr/markdown";
import type { BacklogConfig, SourceProblem, SourceRecord } from "./backlog-source.ts";
import { slugOf } from "./create-issue.ts";
import { joinPath } from "./doc-paths.ts";
import { compareIssueIds, isIssueId } from "./issue-ids.ts";
import { ISSUES_FOLDER } from "./issue-view.ts";
import { checkMilestoneSet, type MilestoneFile, viewMilestone } from "./milestones.ts";
import { nameUid } from "./name-uid.ts";
import { readRecordKeys } from "./record-ids.ts";
import { validateIssue } from "./validate-issue.ts";
import { validateWorkflow } from "./validate-workflow.ts";
import { timestamp as timestampCheck } from "./values.ts";

/** One file the import would write: its path relative to the project root, its bytes and its modification time. */
interface PlannedWrite {
	readonly path: string;
	readonly bytes: Uint8Array;
	/** ISO 8601 in UTC, set after the write (ADR 0017 call 3); null to leave the time of the write. */
	readonly modifiedAt: string | null;
}

/**
 * The whole plan: the report the dry run prints, the files in write order, and what the descriptor gets. The
 * import (SHIP-282.10) applies exactly this value; the same source and project always give the same plan.
 */
export interface BacklogPlan {
	readonly report: BacklogImportReport;
	readonly writes: readonly PlannedWrite[];
	readonly descriptor: {
		/** The `workflow` value to set, when the import writes the workflow file; null to leave it. */
		readonly workflow: string | null;
		/** `extensions.backlog.config`: the five `config.yml` settings ShipFR keeps. */
		readonly config: NestedMapping;
	};
	/** Document keys of the wrong form (`document.bad_value`): shown, never refused (ADR 0010). */
	readonly warnings: readonly Diagnostic[];
}

/** What the target project holds now, as the plan needs it. */
export interface ImportTarget {
	readonly project: ProjectDetail;
	/** The project's `workflow` value, null when it has none; and its states, null while it is invalid. */
	readonly workflow: {
		readonly setting: string | null;
		readonly states: readonly { slug: string; label: string; category: WorkflowCategory }[] | null;
	};
	/** Every issue file: its ID as written (or null) and its path. */
	readonly issues: readonly { readonly id: string | null; readonly path: string }[];
	/** Every milestone file: its ID as written (or null) and its path. */
	readonly milestones: readonly { readonly id: string | null; readonly path: string }[];
	/** Every document's path, and each record ID with the paths that have it. */
	readonly documents: {
		readonly paths: ReadonlySet<string>;
		readonly ids: ReadonlyMap<string, readonly string[]>;
	};
	/** Whether `.shipfr/workflows/<name>` already exists, for the name the import would write. */
	readonly workflowFileExists: (name: string) => boolean;
	/** The descriptor already has `extensions.backlog` (an import started or finished). */
	readonly hasOrigin: boolean;
}

export interface ImportSource {
	readonly folder: string;
	readonly revision: string;
	readonly files: number;
	/** The config's path relative to the folder: `config.yml` or `../backlog.config.yml`. */
	readonly configPath: string;
	readonly config: BacklogConfig;
	readonly records: readonly SourceRecord[];
	readonly problems: readonly SourceProblem[];
}

/** Backlog.md's five statuses and what ShipFR's own workflow makes of them (ADR 0017, SHIP's workflow file). */
const KNOWN_STATUSES: Readonly<
	Record<string, { slug: string; category: WorkflowCategory; requires?: readonly string[] }>
> = {
	backlog: { slug: "backlog", category: "backlog" },
	"to do": { slug: "todo", category: "unstarted" },
	"in progress": { slug: "in_progress", category: "started", requires: ["claim", "prerequisites"] },
	review: {
		slug: "review",
		category: "review",
		requires: ["acceptance_criteria", "definition_of_done"],
	},
	done: { slug: "done", category: "done" },
};

const WORKFLOWS_FOLDER = ".shipfr/workflows";
/** Backlog.md's statuses when `config.yml` names none. */
const DEFAULT_STATUSES = ["To Do", "In Progress", "Done"];
const DOCS_MOUNT = "docs";
const DECISIONS_MOUNT = "decisions";
/** Backlog.md's task ID: a prefix, `-`, a number, then any `.number`. */
const BACKLOG_TASK_ID = /^([A-Za-z][A-Za-z0-9]*)-([1-9][0-9]*(?:\.[1-9][0-9]*)*)$/;
const MILESTONE_ID = /^m-(0|[1-9][0-9]*)$/;
const RFC3339_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const DATE_ONLY = /^(\d{4}-\d{2}-\d{2})$/;
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
const URL = /^[a-z][a-z0-9+.-]*:\/\//i;

const TASK_KEYS = new Set([
	"id",
	"title",
	"status",
	"assignee",
	"created_date",
	"updated_date",
	"labels",
	"priority",
	"type",
	"milestone",
	"parent_task_id",
	"dependencies",
	"documentation",
	"references",
	"modified_files",
	"ordinal",
]);
const MILESTONE_KEYS = new Set(["id", "title"]);
const DOCUMENT_KEYS = new Set(["id", "title", "type", "created_date", "updated_date"]);
const DECISION_KEYS = new Set(["id", "title", "date", "status", "updated_date"]);
/**
 * The config settings ShipFR keeps, in `extensions.backlog.config` (ADR 0017); `definition_of_done` also goes into a
 * workflow file the import writes (SHIP-290).
 */
export const KEPT_SETTINGS: readonly string[] = [
	"project_name",
	"task_prefix",
	"default_status",
	"statuses",
	"labels",
	"definition_of_done",
];
/**
 * A task's priority as ShipFR writes it, by the source value in lower case: ShipFR's own four, and MoSCoW's (Backlog.md
 * 1.57 projects): Must high, Should medium, Could low, Later none (decision-47 2-A).
 */
const PRIORITY_MAP: Readonly<Record<string, string | null>> = {
	urgent: "urgent",
	high: "high",
	medium: "medium",
	low: "low",
	must: "high",
	should: "medium",
	could: "low",
	later: null,
};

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
	draft: "Drafts become Backlog, flagged in the extension.",
	config_settings: "Config settings with no meaning in ShipFR are not kept.",
	default_status:
		"default_status is kept in the extension, but new issues start in the workflow's first state.",
	id_key:
		"The project key differs from task_prefix: the key is replaced, the original ID kept in the extension.",
};

/** One record the plan is building, before its bytes are checked. */
interface Planned {
	readonly record: SourceRecord | null;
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

/** A state of the workflow the issues are written in. */
interface TargetState {
	readonly slug: string;
	readonly label: string;
	readonly category: WorkflowCategory;
}

/**
 * Plans the import of a Backlog.md source into a project (ADR 0017): every file it would write, each checked by
 * ShipFR's own rules, and the report. Reads nothing and writes nothing: the source and the target were read before.
 */
export function planBacklogImport(source: ImportSource, target: ImportTarget): BacklogPlan {
	const { project } = target;
	const projectKey = project.key ?? "";
	const { config } = source;
	const invalid: ImportInvalidRecord[] = source.problems.map((problem) => ({
		record: problem.record,
		kind: problem.kind,
		source: problem.path,
		path: null,
		diagnostics: problem.diagnostics,
	}));
	const fields = new Map<string, ImportFieldMapping>();
	const field = (
		kind: ImportFieldMapping["kind"],
		from: string,
		to: string,
		kept: ImportFieldMapping["kept"],
	): void => {
		const key = `${kind}\u0000${from}\u0000${to}`;
		const now = fields.get(key);
		// One record changed is enough for the field to be changed (MoSCoW priorities beside ShipFR's own).
		const sticky = now?.kept === "changed" ? "changed" : kept;
		fields.set(key, { kind, from, to, kept: sticky, records: (now?.records ?? 0) + 1 });
	};
	const unresolved: ImportUnresolved[] = [];
	const references: ImportReference[] = [];
	const collisions: ImportCollision[] = [];
	const warnings: Diagnostic[] = [];

	// The records by kind, and the IDs two records share (each refused).
	const records = source.records;
	const tasks = records.filter((r) => isTaskKind(r.kind));
	const milestones = records.filter(
		(r) => r.kind === "milestone" || r.kind === "archived_milestone",
	);
	const documents = records.filter((r) => r.kind === "document");
	const decisions = records.filter((r) => r.kind === "decision");
	const duplicated = new Set<SourceRecord>();
	for (const [group, norm] of [
		[tasks, (id: string) => id.toUpperCase()],
		[milestones, (id: string) => id.toLowerCase()],
		[documents, (id: string) => id.toLowerCase()],
		[decisions, (id: string) => id.toLowerCase()],
	] as const) {
		const seen = new Map<string, SourceRecord[]>();
		for (const record of group)
			seen.set(norm(record.id), [...(seen.get(norm(record.id)) ?? []), record]);
		for (const same of seen.values()) if (same.length > 1) for (const r of same) duplicated.add(r);
	}
	const taskById = new Map(tasks.map((r) => [r.id.toUpperCase(), r]));
	const milestoneById = new Map(milestones.map((r) => [r.id.toLowerCase(), r]));
	const milestoneByTitle = new Map(milestones.map((r) => [r.title.toLowerCase(), r]));
	const documentById = new Map(documents.map((r) => [r.id.toLowerCase(), r]));
	const decisionById = new Map(decisions.map((r) => [r.id.toLowerCase(), r]));

	// The statuses: onto the workflow the import writes, or the project's own by label (ADR 0017, The workflow).
	// A config.yml without statuses has Backlog.md's own three.
	const configured = config.statuses.length === 0 ? DEFAULT_STATUSES : config.statuses;
	const used = unique([
		...configured,
		// Archived tasks and drafts take their state from their folder, not their status.
		...tasks.flatMap((r) =>
			r.kind === "task" && typeof r.data.status === "string" ? [r.data.status.trim()] : [],
		),
	]);
	let states: TargetState[] | null;
	let workflowFile: Planned | null = null;
	let workflowSetting: string | null = null;
	const statuses: ImportStatusMapping[] = [];
	if (target.workflow.setting === null) {
		const known = configured.filter((s) => KNOWN_STATUSES[s.toLowerCase()] !== undefined);
		// With a status of another name the import writes no workflow file (a person writes one); the known
		// statuses still map, so only the records in the others are refused.
		states = plannedStates(known);
		if (known.length === configured.length) {
			const name = `${projectKey.toLowerCase()}.md`;
			workflowSetting = name;
			workflowFile = {
				record: null,
				kind: "workflow",
				id: null,
				uid: null,
				path: `${WORKFLOWS_FOLDER}/${name}`,
				status: null,
				modifiedAt: null,
				lossy: new Set(),
				diagnostics: [],
				bytes: workflowBytes(config, project, states),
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
			const known = KNOWN_STATUSES[status.toLowerCase()];
			const to =
				known !== undefined && states?.some((s) => s.slug === known.slug) === true
					? known.slug
					: null;
			statuses.push({ from: status, to });
		}
	} else {
		states = target.workflow.states === null ? null : [...target.workflow.states];
		for (const status of used) {
			const state = states?.find((s) => s.label.toLowerCase() === status.toLowerCase());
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

	const docsMount = project.documentation.find((m) => m.key === DOCS_MOUNT) ?? null;
	const decisionsMount = project.documentation.find((m) => m.key === DECISIONS_MOUNT) ?? null;

	const refuse = (planned: Planned, diagnostic: Diagnostic): void => {
		planned.diagnostics.push(diagnostic);
	};
	const planned: Planned[] = [];
	const plan = (
		record: SourceRecord,
		kind: ImportRecordKind,
		id: string,
		uid: string | null,
		path: string,
	): Planned => {
		const entry: Planned = {
			record,
			kind,
			id,
			uid,
			path,
			status: null,
			modifiedAt: null,
			lossy: new Set(["file_name", "frontmatter_style"]),
			diagnostics: [],
			bytes: null,
			category: null,
			milestoneUid: null,
		};
		if (duplicated.has(record)) {
			refuse(entry, {
				code: "import.duplicate_id",
				severity: "error",
				message: `Another ${kind.replace("_", " ")} of the source has the ID ${record.id}; neither is imported until one is changed.`,
				key: "id",
			});
		}
		planned.push(entry);
		return entry;
	};

	// Milestones: `.shipfr/milestones/m-<n>-<slug>.md`, open (archived: done), the body byte for byte.
	const milestoneUid = (record: SourceRecord): string =>
		nameUid(project.uid, `milestone:${record.id}`);
	for (const record of milestones) {
		const id = MILESTONE_ID.test(record.id.toLowerCase()) ? record.id.toLowerCase() : record.id;
		const uid = milestoneUid(record);
		const entry = plan(
			record,
			record.kind,
			id,
			uid,
			`${MILESTONES_FOLDER}/${fileName(id, record.title)}`,
		);
		entry.status = record.archived ? "done" : "open";
		count(field, "milestone", record, ["id", "title"]);
		const ext: Record<string, NestedValue> = {};
		if (id !== record.id) ext.id = record.id;
		if (record.archived) {
			ext.archived = true;
			entry.lossy.add("archived");
			field("milestone", "archive/milestones/", "status: done", "changed");
		}
		addOthers(record, MILESTONE_KEYS, ext, entry, field, "milestone");
		build(entry, () => [
			formatNewFile(
				[
					{ key: "schema_version", value: FORMAT_VERSION },
					{ key: "uid", value: uid, quote: true },
					{ key: "id", value: id, quote: true },
					{ key: "project_uid", value: project.uid, quote: true },
					{ key: "title", value: record.title, quote: true },
					{ key: "status", value: entry.status ?? "open" },
					...extensionEntry(ext),
				],
				record.body,
			),
		]);
	}

	// Tracker documents: `docs/doc-<n>-<slug>.md` in the `docs` mount, the body byte for byte.
	const documentPath = new Map<SourceRecord, string>();
	for (const record of documents) {
		const below = record.path.slice("docs/".length).split("/").slice(0, -1).join("/");
		const name = fileName(record.id, record.title);
		const inside = below === "" ? name : `${below}/${name}`;
		const path = docsMount === null ? `${DOCS_MOUNT}/${inside}` : joinPath(docsMount.path, inside);
		documentPath.set(record, path);
		const entry = plan(record, "document", record.id, null, path);
		entry.modifiedAt = timeOf(record.data.updated_date);
		if (docsMount === null) refuse(entry, noMount(DOCS_MOUNT, project));
		count(field, "document", record, ["id", "title"]);
		const ext: Record<string, NestedValue> = {};
		for (const key of ["type", "created_date", "updated_date"] as const) {
			const value = record.data[key];
			if (value === undefined || value === null) continue;
			ext[key] = String(value);
			field("document", key, `extensions.backlog.${key}`, "extension");
		}
		if (ext.type !== undefined) entry.lossy.add("document_type");
		if (ext.updated_date !== undefined) entry.lossy.add("updated_date");
		addOthers(record, DOCUMENT_KEYS, ext, entry, field, "document");
		build(entry, () => [
			formatNewFile(
				[
					{ key: "id", value: record.id },
					{ key: "title", value: record.title, quote: true },
					...extensionEntry(ext),
				],
				record.body,
			),
		]);
	}

	// Decisions: `decisions/decision-<n>-<slug>.md` in the `decisions` mount, the marker lines removed.
	const decisionPath = new Map<SourceRecord, string>();
	for (const record of decisions) {
		const name = fileName(record.id, record.title);
		const path =
			decisionsMount === null ? `${DECISIONS_MOUNT}/${name}` : joinPath(decisionsMount.path, name);
		decisionPath.set(record, path);
		const entry = plan(record, "decision", record.id, null, path);
		const status = typeof record.data.status === "string" ? record.data.status : null;
		entry.status = status;
		entry.modifiedAt = timeOf(record.data.updated_date);
		if (decisionsMount === null) refuse(entry, noMount(DECISIONS_MOUNT, project));
		count(field, "decision", record, ["id", "title", "date", "status"]);
		const ext: Record<string, NestedValue> = {};
		if (record.data.updated_date !== undefined && record.data.updated_date !== null) {
			ext.updated_date = String(record.data.updated_date);
			entry.lossy.add("updated_date");
			field("decision", "updated_date", "extensions.backlog.updated_date", "extension");
		}
		addOthers(record, DECISION_KEYS, ext, entry, field, "decision");
		const body = backlogBody(record.body, { demote: false });
		if (body.markers > 0) {
			entry.lossy.add("section_markers");
			field("decision", "section markers", "removed", "changed");
		}
		const date = record.data.date;
		build(entry, () => [
			formatNewFile(
				[
					{ key: "id", value: record.id },
					{ key: "title", value: record.title, quote: true },
					...(date === undefined || date === null
						? []
						: [{ key: "date", value: String(date), quote: true }]),
					...(status === null ? [] : [{ key: "status", value: status }]),
					...extensionEntry(ext),
				],
				body.body,
			),
		]);
	}

	// Tasks, archived tasks and drafts: issues in `.shipfr/issues/`.
	const taskUid = (record: SourceRecord): string => nameUid(project.uid, `task:${record.id}`);
	const recordPath = (value: string): string | null => {
		const lower = value.toLowerCase();
		const doc = documentById.get(lower);
		if (doc !== undefined) return documentPath.get(doc) ?? null;
		const decision = decisionById.get(lower);
		return decision === undefined ? null : (decisionPath.get(decision) ?? null);
	};
	const issues: Planned[] = [];
	for (const record of [...tasks].sort((a, b) => compareBacklogIds(a.id, b.id))) {
		const { data } = record;
		const parsedId = BACKLOG_TASK_ID.exec(record.id);
		const id = parsedId === null ? record.id : `${projectKey}-${parsedId[2]}`;
		const uid = taskUid(record);
		const entry = plan(
			record,
			record.kind,
			id,
			uid,
			`${ISSUES_FOLDER}/${fileName(id, record.title)}`,
		);
		issues.push(entry);
		const ext: Record<string, NestedValue> = {};
		if (parsedId === null) {
			refuse(entry, {
				code: "import.source_invalid",
				severity: "error",
				message: `${record.path}: the id ${record.id} is not a task ID such as ${projectKey}-1 or ${projectKey}-1.2.`,
				key: "id",
			});
		} else if (id !== record.id) {
			ext.id = record.id;
			entry.lossy.add("id_key");
		}
		field("task", "id", "id", id === record.id ? "exact" : "changed");
		field("task", "title", "title", "exact");

		// The state: by the status's label, or Canceled for an archived task and Backlog for a draft.
		const written = typeof data.status === "string" ? data.status.trim() : "";
		let state: TargetState | null;
		if (record.kind === "archived_task" || (record.kind === "draft" && record.archived)) {
			state = canceled;
			ext.archived = true;
			entry.lossy.add("archived");
			field(
				"task",
				record.kind === "draft" ? "archive/drafts/" : "archive/tasks/",
				"status: canceled",
				"changed",
			);
		} else if (record.kind === "draft") {
			state = firstBacklog;
			entry.lossy.add("draft");
			field("task", "drafts/", `status: ${firstBacklog?.slug ?? "backlog"}`, "changed");
		} else {
			state = stateOf(written);
			field("task", "status", "status", "exact");
		}
		if (record.kind === "draft") ext.draft = true;
		// The status as written, whenever the state's label doesn't say it exactly: archived tasks and drafts (their
		// state comes from their folder), and a status in another case or with spaces. The check maps it back.
		if (
			typeof data.status === "string" &&
			written !== "" &&
			(record.kind !== "task" || (state !== null && state.label !== data.status))
		)
			ext.status = data.status;
		if (state === null) {
			refuse(entry, {
				code: "import.unmapped_status",
				severity: "error",
				message:
					record.kind === "task"
						? `The status ${JSON.stringify(written)} is no state of the workflow.`
						: `The workflow has no ${record.kind === "draft" && !record.archived ? "first" : "canceled"} state for this ${record.kind.replace("_", " ")}.`,
				key: "status",
			});
		}
		entry.status = state?.slug ?? null;
		entry.category = state?.category ?? null;

		// created_date, as a timestamp; another form is read as UTC and the original kept.
		const created = createdAt(data.created_date);
		if (created !== null) {
			field("task", "created_date", "created_at", created.converted ? "changed" : "exact");
			if (created.converted) ext.created_date = String(data.created_date);
		}
		const assignees = listOf(data.assignee);
		const assignee =
			assignees
				.find((a) => a.trim() !== "")
				?.trim()
				.replace(/^@/, "") ?? null;
		if (assignee !== null) {
			const exact = assignees.length === 1 && assignees[0] === assignee;
			if (!exact) {
				ext.assignee = assignees;
				entry.lossy.add("assignee");
			}
			field("task", "assignee", "assignee", exact ? "exact" : "changed");
		}
		const labels = listOf(data.labels);
		if (labels.length > 0) field("task", "labels", "labels", "exact");
		// priority: ShipFR's own four, or MoSCoW's (decision-47 2-A), case ignored; the value as written stays in the
		// extension whenever `priority` doesn't say it exactly, Later (no priority) included.
		const writtenPriority =
			typeof data.priority === "string" && data.priority !== "" ? data.priority : null;
		let priority: string | null = null;
		if (writtenPriority !== null) {
			priority = mappedPriority(writtenPriority);
			if (priority !== writtenPriority) {
				ext.priority = writtenPriority;
				entry.lossy.add("priority");
			}
			field("task", "priority", "priority", priority === writtenPriority ? "exact" : "changed");
		}
		const type = typeof data.type === "string" && data.type !== "" ? data.type : null;
		if (type !== null) field("task", "type", "type", "exact");

		// Links: the parent, the milestone and blockers by the UIDs the plan gives them.
		let parentUid: string | null = null;
		if (typeof data.parent_task_id === "string" && data.parent_task_id.trim() !== "") {
			const parent = taskById.get(data.parent_task_id.trim().toUpperCase());
			if (parent === undefined) {
				ext.parent_task_id = data.parent_task_id;
				unresolved.push({ record: record.id, field: "parent_task_id", value: data.parent_task_id });
			} else {
				parentUid = taskUid(parent);
				// Written another way than the parent's ID (case, spaces): the original stays, so the check maps it back.
				if (parent.id !== data.parent_task_id) ext.parent_task_id = data.parent_task_id;
			}
			field("task", "parent_task_id", "parent_uid", "changed");
		}
		if (typeof data.milestone === "string" && data.milestone.trim() !== "") {
			const wanted = data.milestone.trim().toLowerCase();
			const milestone = milestoneById.get(wanted) ?? milestoneByTitle.get(wanted);
			if (milestone === undefined) {
				ext.milestone = data.milestone;
				unresolved.push({ record: record.id, field: "milestone", value: data.milestone });
			} else {
				entry.milestoneUid = milestoneUid(milestone);
				// Named by its title or another case: the original stays, so the check maps it back.
				if (milestone.id !== data.milestone) ext.milestone = data.milestone;
			}
			field("task", "milestone", "milestone_uid", "changed");
		}
		const dependencies = listOf(data.dependencies);
		const blockedBy: string[] = [];
		const blockerIds: string[] = [];
		for (const dependency of dependencies) {
			const blocker = taskById.get(dependency.trim().toUpperCase());
			if (blocker === undefined) {
				unresolved.push({ record: record.id, field: "dependencies", value: dependency });
			} else if (!blockedBy.includes(taskUid(blocker))) {
				blockedBy.push(taskUid(blocker));
				blockerIds.push(blocker.id);
			}
		}
		if (dependencies.length > 0) field("task", "dependencies", "blocked_by", "changed");

		// documents: `documentation`'s, then `references`', each once; both lists stay verbatim (call 5).
		const documentsList: string[] = [];
		const documentation = listOf(data.documentation);
		const referenced = listOf(data.references);
		let taskReferences = false;
		for (const [key, values] of [
			["documentation", documentation],
			["references", referenced],
		] as const) {
			for (const value of values) {
				const trimmed = value.trim();
				if (BACKLOG_TASK_ID.test(trimmed) && taskById.has(trimmed.toUpperCase())) {
					taskReferences = true;
					continue;
				}
				if (RECORD_ID_PATTERN.test(trimmed.toLowerCase())) {
					const path = recordPath(trimmed);
					if (path === null) {
						unresolved.push({ record: record.id, field: key, value });
					} else if (!documentsList.includes(path)) documentsList.push(path);
					continue;
				}
				const path = trimmed.replace(/^\.\//, "");
				const resolves = !URL.test(path) && target.documents.paths.has(path);
				references.push({
					record: record.id,
					field: key,
					value,
					resolves,
					document: resolves ? path : null,
				});
				if (resolves && !documentsList.includes(path)) documentsList.push(path);
			}
		}
		if (taskReferences) entry.lossy.add("task_references");

		// The rest goes to `extensions.backlog`, verbatim, in ADR 0017's order.
		const updated = data.updated_date;
		if (updated !== undefined && updated !== null) {
			ext.updated_date = String(updated);
			entry.modifiedAt = timeOf(updated);
			entry.lossy.add("updated_date");
			field("task", "updated_date", "extensions.backlog.updated_date", "extension");
		}
		if (data.ordinal !== undefined && data.ordinal !== null) {
			ext.ordinal = typeof data.ordinal === "number" ? data.ordinal : String(data.ordinal);
			entry.lossy.add("ordinal");
			field("task", "ordinal", "extensions.backlog.ordinal", "extension");
		}
		// Kept whenever `blocked_by` doesn't map back to the same list: an entry that names no task, a repeat, a case.
		if (
			dependencies.length > 0 &&
			(blockerIds.length !== dependencies.length ||
				blockerIds.some((id, i) => id !== dependencies[i]))
		)
			ext.dependencies = dependencies;
		if (referenced.length > 0) {
			ext.references = referenced;
			field("task", "references", "documents, extensions.backlog.references", "changed");
		}
		if (documentation.length > 0) {
			ext.documentation = documentation;
			field("task", "documentation", "documents, extensions.backlog.documentation", "changed");
		}
		const modified = listOf(data.modified_files);
		if (modified.length > 0) {
			ext.modified_files = modified;
			entry.lossy.add("modified_files");
			field("task", "modified_files", "extensions.backlog.modified_files", "extension");
		}
		addOthers(record, TASK_KEYS, ext, entry, field, "task");

		// The body: markers removed, criteria IDs as AC-n, headings inside sections down a level (call 6).
		const body = backlogBody(record.body, { demote: true });
		if (body.markers > 0) entry.lossy.add("section_markers");
		if (body.criteria > 0) entry.lossy.add("criteria_ids");
		if (body.demoted > 0) entry.lossy.add("headings_demoted");
		// A section that holds a level-1 heading moves down two levels; the check moves it back up two (SHIP-290).
		if (body.downTwo.length > 0) ext.headings_down_two = [...body.downTwo];
		for (const heading of body.unmovable) {
			refuse(entry, {
				code: "import.heading_unmovable",
				severity: "error",
				message: `The level-${heading.level} heading ${JSON.stringify(heading.text)} inside a section can't move down ${heading.down === 2 ? "two levels, as its section holds a level-1 heading" : "a level"} (ADR 0017 call 6); fix it in Backlog.md first.`,
				line: record.bodyLine + heading.line - 1,
			});
		}
		for (const section of sectionsOf(record.body))
			field("task", `## ${section}`, "body", "changed");

		build(entry, () => [
			formatNewFile(
				[
					{ key: "schema_version", value: FORMAT_VERSION },
					{ key: "uid", value: uid, quote: true },
					{ key: "id", value: id, quote: true },
					{ key: "project_uid", value: project.uid, quote: true },
					{ key: "title", value: record.title, quote: true },
					{ key: "status", value: entry.status ?? written },
					...(created === null ? [] : [{ key: "created_at", value: created.value, quote: true }]),
					...(type === null ? [] : [{ key: "type", value: type }]),
					...(priority === null ? [] : [{ key: "priority", value: priority }]),
					...(assignee === null ? [] : [{ key: "assignee", value: assignee, quote: true }]),
					...(labels.length === 0 ? [] : [{ key: "labels", value: labels }]),
					...(parentUid === null ? [] : [{ key: "parent_uid", value: parentUid, quote: true }]),
					...(entry.milestoneUid === null
						? []
						: [{ key: "milestone_uid", value: entry.milestoneUid, quote: true }]),
					...(blockedBy.length === 0 ? [] : [{ key: "blocked_by", value: blockedBy, quote: true }]),
					...(documentsList.length === 0 ? [] : [{ key: "documents", value: documentsList }]),
					...extensionEntry(ext),
				],
				body.body,
			),
		]);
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
		switch (entry.kind) {
			case "workflow":
				entry.diagnostics.push(...errorsOf(validateWorkflow(read).diagnostics));
				break;
			case "milestone":
			case "archived_milestone":
				milestoneFiles.set(
					viewMilestone(entry.path.slice(MILESTONES_FOLDER.length + 1), {
						kind: "read",
						source: read,
						modifiedAt: entry.modifiedAt ?? "",
					}),
					entry,
				);
				break;
			case "document":
			case "decision":
				for (const warning of readRecordKeys(read.data).diagnostics) {
					warnings.push({ ...warning, message: `${entry.path}: ${warning.message}` });
				}
				break;
			default:
				entry.diagnostics.push(...errorsOf(validateIssue(read, slugs).diagnostics));
		}
	}

	const viewed = [...milestoneFiles.keys()];
	checkMilestoneSet(project.uid, viewed).forEach((file, i) => {
		milestoneFiles.get(viewed[i] as MilestoneFile)?.diagnostics.push(...errorsOf(file.diagnostics));
	});

	// Collisions with what the project holds.
	const byPath = (list: readonly { id: string | null; path: string }[]) =>
		new Map(
			list.flatMap((item) =>
				item.id === null ? [] : [[item.id.toLowerCase(), item.path] as const],
			),
		);
	const issueIds = byPath(target.issues);
	const milestoneIds = byPath(target.milestones);
	for (const entry of planned) {
		const lower = entry.id?.toLowerCase() ?? "";
		if (isTaskKind(entry.kind) && issueIds.has(lower)) {
			collisions.push({
				kind: "issue_id",
				value: entry.id ?? "",
				path: entry.path,
				existing: issueIds.get(lower) ?? "",
			});
		} else if (
			(entry.kind === "milestone" || entry.kind === "archived_milestone") &&
			milestoneIds.has(lower)
		) {
			collisions.push({
				kind: "milestone_id",
				value: entry.id ?? "",
				path: entry.path,
				existing: milestoneIds.get(lower) ?? "",
			});
		} else if (entry.kind === "document" || entry.kind === "decision") {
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
	}

	// Which milestones have only finished issues: they import open, and a person closes them (call 8).
	const finished: string[] = [];
	for (const entry of planned) {
		if (entry.kind !== "milestone") continue;
		const own = issues.filter((issue) => issue.milestoneUid === entry.uid);
		if (own.length > 0 && own.every((i) => i.category === "done" || i.category === "canceled")) {
			finished.push(entry.id ?? "");
		}
	}

	// The settings of config.yml: five kept, the rest not (ADR 0017).
	const kept: Record<string, NestedValue> = {};
	for (const key of KEPT_SETTINGS) {
		const value = config.data[key];
		if (value === undefined || value === null) continue;
		const nested = nestedOf(value);
		if (nested !== null && !(Array.isArray(nested) && nested.length === 0)) kept[key] = nested;
		field("config", key, `extensions.backlog.config.${key}`, "extension");
	}
	const dropped = config.keys.filter((key) => !KEPT_SETTINGS.includes(key));
	if (workflowFile !== null) field("config", "statuses", `${workflowFile.path}`, "changed");
	if (workflowFile !== null && config.definitionOfDone.length > 0) {
		field("config", "definition_of_done", `${workflowFile.path} definition_of_done`, "exact");
	}

	// The invalid records, the files and the report.
	for (const entry of all) {
		if (!entry.diagnostics.some((d) => d.severity === "error")) continue;
		invalid.push({
			record: entry.record?.id ?? null,
			kind: entry.kind,
			source: entry.record?.path ?? null,
			path: entry.path,
			diagnostics: entry.diagnostics,
		});
	}
	const ordered = [
		...(workflowFile === null ? [] : [workflowFile]),
		...planned.filter((p) => p.kind === "milestone" || p.kind === "archived_milestone").sort(byId),
		...planned.filter((p) => p.kind === "document").sort(byPathOrder),
		...planned.filter((p) => p.kind === "decision").sort(byId),
		...issues,
	];
	const files: ImportPlannedFile[] = ordered.map((entry) => ({
		path: entry.path,
		kind: entry.kind,
		id: entry.id,
		uid: entry.uid,
		source: entry.record?.path ?? null,
		status: entry.status,
		modified_at: entry.modifiedAt,
		lossy: LOSSY_ORDER.filter((item) => entry.lossy.has(item)),
	}));
	const lossy: ImportLossy[] = [];
	for (const item of LOSSY_ORDER) {
		const records = ordered.filter((entry) => entry.lossy.has(item)).length;
		if (records > 0) lossy.push({ item, message: LOSSY_MESSAGES[item], records });
	}
	if (dropped.length > 0) {
		lossy.push({
			item: "config_settings",
			message: LOSSY_MESSAGES.config_settings,
			records: 1,
			values: dropped,
		});
	}
	if (config.defaultStatus !== null) {
		lossy.push({ item: "default_status", message: LOSSY_MESSAGES.default_status, records: 1 });
	}
	const plannedPaths = new Set(ordered.map((entry) => entry.path));
	const emptyTarget =
		target.issues.length === 0 &&
		target.milestones.length === 0 &&
		![...plannedPaths].some((path) => target.documents.paths.has(path)) &&
		!target.hasOrigin;

	const report: BacklogImportReport = {
		mode: "dry_run",
		project: { uid: project.uid, key: project.key, name: project.name, path: project.path },
		source: {
			folder: source.folder,
			revision: source.revision,
			files: source.files,
			config: source.configPath,
			project_name: config.projectName,
			task_prefix: config.taskPrefix,
		},
		counts: countsOf(records),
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
		valid: invalid.length === 0 && unmapped.length === 0,
	};
	return {
		report,
		writes: ordered.flatMap((entry) =>
			entry.bytes === null
				? []
				: [{ path: entry.path, bytes: entry.bytes, modifiedAt: entry.modifiedAt }],
		),
		descriptor: { workflow: workflowSetting, config: kept },
		warnings,
	};
}

/**
 * The priority ShipFR writes for a Backlog.md one (`PRIORITY_MAP`), null for none; any other value as it is, which
 * ShipFR's rules then refuse.
 */
export function mappedPriority(written: string): string | null {
	const mapped = PRIORITY_MAP[written.trim().toLowerCase()];
	return mapped === undefined ? written : mapped;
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
	"draft",
	"id_key",
];

function isTaskKind(kind: ImportRecordKind | "workflow"): boolean {
	return kind === "task" || kind === "archived_task" || kind === "draft";
}

/** The states of the workflow the import writes: `config.yml`'s statuses in order, then Canceled. */
function plannedStates(statuses: readonly string[]): TargetState[] {
	return [
		...statuses.map((status) => {
			const known = KNOWN_STATUSES[status.toLowerCase()] as (typeof KNOWN_STATUSES)[string];
			return { slug: known.slug, label: status, category: known.category };
		}),
		{ slug: "canceled", label: "Canceled", category: "canceled" as const },
	];
}

/**
 * The workflow file, `.shipfr/workflows/<key>.md`, as ADR 0017's SHIP workflow: each state moves to the next one and
 * the one before, and to Canceled; Done reopens to To Do; Canceled returns to the first state. In Progress and Review
 * carry the software preset's gates.
 */
function workflowBytes(
	config: BacklogConfig,
	project: ProjectDetail,
	states: readonly TargetState[],
): Uint8Array {
	const open = states.filter((s) => s.category !== "canceled");
	const todo = open.find((s) => s.slug === "todo");
	const lines = [
		"---",
		"schema_version: 1",
		`name: ${JSON.stringify(`${config.projectName ?? project.name ?? project.key ?? "Imported"} delivery`)}`,
		`description: ${JSON.stringify(`Backlog.md's ${open.length === 5 ? "five " : ""}statuses plus Canceled, with the software preset's gates.`)}`,
		"states:",
	];
	open.forEach((state, i) => {
		const next =
			state.category === "done"
				? [todo?.slug ?? open[i - 1]?.slug].filter((s): s is string => s !== undefined)
				: [open[i + 1]?.slug, open[i - 1]?.slug, "canceled"].filter(
						(s): s is string => s !== undefined,
					);
		lines.push(...stateLines(state, next));
	});
	const first = open[0]?.slug;
	lines.push(
		...stateLines(
			{ slug: "canceled", label: "Canceled", category: "canceled" },
			first === undefined ? [] : [first],
		),
		...(config.definitionOfDone.length === 0
			? []
			: [
					"definition_of_done:",
					...config.definitionOfDone.map((item) => `  - ${JSON.stringify(item)}`),
				]),
		"---",
		"",
		"Imported from Backlog.md: its statuses in order, then Canceled. Imported issues keep their states without their gates being checked, and archived tasks are Canceled.",
		"",
	);
	return new TextEncoder().encode(lines.join("\n"));
}

function stateLines(state: TargetState, next: readonly string[]): string[] {
	const requires = Object.values(KNOWN_STATUSES).find((k) => k.slug === state.slug)?.requires;
	return [
		`  - slug: ${state.slug}`,
		`    label: ${JSON.stringify(state.label)}`,
		`    category: ${state.category}`,
		...(next.length === 0 ? [] : [`    next: [${next.join(", ")}]`]),
		...(requires === undefined ? [] : [`    requires: [${requires.join(", ")}]`]),
	];
}

/** `<id>-<slug>.md`, or `<id>.md` when the title gives no slug (ADR 0001 File names). */
function fileName(id: string, title: string): string {
	const slug = slugOf(title);
	return slug === "" ? `${id}.md` : `${id}-${slug}.md`;
}

/** Builds a planned file's bytes; a value `formatNewFile` can't write refuses the record instead of the run. */
function build(entry: Planned, make: () => [Uint8Array]): void {
	try {
		[entry.bytes] = make();
	} catch (error) {
		entry.diagnostics.push({
			code: "import.source_invalid",
			severity: "error",
			message: `${entry.record?.path ?? entry.path}: a value can't be written as ShipFR frontmatter (${error instanceof Error ? error.message : String(error)}).`,
		});
	}
}

/** `extensions: { backlog: ... }`, quoted throughout as in ADR 0017's examples; nothing when it is empty. */
function extensionEntry(ext: Readonly<Record<string, NestedValue>>): FileEntry[] {
	return Object.keys(ext).length === 0
		? []
		: [{ key: "extensions", value: { backlog: ext }, quote: true }];
}

/** Keys the mapping doesn't name, verbatim into `extensions.backlog.<key>` in file order. */
function addOthers(
	record: SourceRecord,
	known: ReadonlySet<string>,
	ext: Record<string, NestedValue>,
	entry: Planned,
	field: (
		kind: ImportFieldMapping["kind"],
		from: string,
		to: string,
		kept: ImportFieldMapping["kept"],
	) => void,
	kind: ImportFieldMapping["kind"],
): void {
	for (const key of record.keys) {
		if (known.has(key)) continue;
		const value = record.data[key];
		const nested = nestedOf(value);
		if (nested === null || !/^[a-z][a-z0-9_]*$/.test(key)) {
			entry.diagnostics.push({
				code: "import.source_invalid",
				severity: "error",
				message: `${record.path}: the key ${JSON.stringify(key)} holds a value the import can't keep in extensions.backlog.`,
				key,
			});
			continue;
		}
		ext[key] = nested;
		field(kind, key, `extensions.backlog.${key}`, "extension");
	}
}

/** A YAML value as `extensions` holds it; null for one it can't (null, a list of non-strings). */
function nestedOf(value: unknown): NestedValue | null {
	if (typeof value === "string" || typeof value === "boolean") return value;
	if (typeof value === "number") return Number.isFinite(value) ? value : null;
	if (Array.isArray(value)) {
		return value.length > 0 && value.every((item) => typeof item === "string") ? value : null;
	}
	if (value !== null && typeof value === "object") {
		const out: Record<string, NestedValue> = {};
		for (const [key, inner] of Object.entries(value)) {
			const nested = nestedOf(inner);
			if (nested === null || !/^[a-z][a-z0-9_]*$/.test(key)) return null;
			out[key] = nested;
		}
		return Object.keys(out).length === 0 ? null : out;
	}
	return null;
}

/** A string list as written: a list, one string, or nothing. */
function listOf(value: unknown): string[] {
	if (typeof value === "string") return value.trim() === "" ? [] : [value];
	if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
	return [];
}

/** `created_date` as a timestamp: RFC 3339 UTC as it is; a date or `YYYY-MM-DD HH:mm` read as UTC. */
function createdAt(value: unknown): { value: string; converted: boolean } | null {
	if (value === undefined || value === null) return null;
	const text = String(value).trim();
	if (RFC3339_UTC.test(text) && timestampCheck(text) === null)
		return { value: text, converted: false };
	const date = DATE_ONLY.exec(text);
	if (date !== null) return { value: `${date[1]}T00:00:00Z`, converted: true };
	const time = DATE_TIME.exec(text);
	if (time !== null) {
		return { value: `${time[1]}T${time[2]}:${time[3]}:${time[4] ?? "00"}Z`, converted: true };
	}
	// Left as written: validation says why it is not a timestamp.
	return { value: text, converted: false };
}

/** `updated_date` as the modification time to set; null when it isn't a date ShipFR can read. */
function timeOf(value: unknown): string | null {
	if (value === undefined || value === null) return null;
	const read = createdAt(value);
	return read === null || timestampCheck(read.value) !== null ? null : read.value;
}

/** The `##` headings of a Backlog.md body, outside its marked sections: the sections a task has. */
function sectionsOf(body: string): string[] {
	const found: string[] = [];
	let inside = false;
	for (const line of body.split("\n")) {
		if (/^<!-- (?:SECTION:[A-Z0-9_]+|AC|DOD):BEGIN -->/.test(line)) inside = true;
		else if (/^<!-- (?:SECTION:[A-Z0-9_]+|AC|DOD):END -->/.test(line)) inside = false;
		else if (!inside) {
			const heading = /^## (.+?)\s*$/.exec(line);
			if (heading?.[1] !== undefined) found.push(heading[1]);
		}
	}
	return found;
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

/** Records with key `key` in each, counted into the field table. */
function count(
	field: (
		kind: ImportFieldMapping["kind"],
		from: string,
		to: string,
		kept: ImportFieldMapping["kept"],
	) => void,
	kind: ImportFieldMapping["kind"],
	record: SourceRecord,
	keys: readonly string[],
): void {
	for (const key of keys) {
		if (record.data[key] !== undefined && record.data[key] !== null) field(kind, key, key, "exact");
	}
}

/** Counts per kind and Backlog.md status, in ADR 0017's kind order. */
function countsOf(records: readonly SourceRecord[]): ImportCount[] {
	const kinds: ImportRecordKind[] = [
		"task",
		"archived_task",
		"draft",
		"milestone",
		"archived_milestone",
		"document",
		"decision",
	];
	return kinds.map((kind) => {
		const statuses: Record<string, number> = {};
		const own = records.filter((r) => r.kind === kind);
		for (const record of own) {
			const status =
				typeof record.data.status === "string" && record.data.status.trim() !== ""
					? record.data.status.trim()
					: "(none)";
			statuses[status] = (statuses[status] ?? 0) + 1;
		}
		return { kind, total: own.length, statuses };
	});
}

/** Task IDs by their numbers from left to right; anything else after, by text. */
function compareBacklogIds(a: string, b: string): number {
	const ua = a.toUpperCase();
	const ub = b.toUpperCase();
	if (isIssueId(ua) && isIssueId(ub)) return compareIssueIds(ua, ub);
	return ua < ub ? -1 : ua > ub ? 1 : 0;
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

function unique(values: readonly string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const value of values) {
		const key = value.toLowerCase();
		if (value === "" || seen.has(key)) continue;
		seen.add(key);
		out.push(value);
	}
	return out;
}
