import {
	type BacklogSkippedEntry,
	type BundleDocument,
	type BundleIssue,
	type BundleMilestone,
	type BundleRecord,
	type BundleRelation,
	type Diagnostic,
	IMPORT_BUNDLE_VERSION,
	type ImportBundleStatus,
	type ImportCount,
	type ImportDifference,
	type ImportLossy,
	type ImportLossyItem,
	type ImportRecordKind,
	type ProjectDetail,
	RECORD_ID_PATTERN,
	type WorkflowCategory,
} from "@shipfr/contracts";
import {
	backlogBody,
	backlogMarkers,
	type NestedMapping,
	type NestedValue,
	restoreBacklogBody,
} from "@shipfr/markdown";
import {
	type BacklogConfig,
	COMPLETED_FOLDER,
	type SourceProblem,
	type SourceRecord,
} from "./backlog-source.ts";
import { fileName } from "./import-documents.ts";
import {
	type BundleEntry,
	type FieldRow,
	type GeneratedWorkflow,
	type ImportMapping,
	lossyMessage,
	type ReadBundle,
	type RecordNote,
	type TargetState,
} from "./import-plan.ts";
import { compareIssueIds, isIssueId } from "./issue-ids.ts";
import { timestamp as timestampCheck } from "./values.ts";

/**
 * The `backlog-md` reader (ADR 0019, "Backlog.md, moved onto the pipeline"): a Backlog.md folder, as `backlog-source.ts`
 * read it, turned into bundle records in Backlog.md's own words, with the reader's mapping (ADR 0017's) and its facts
 * about each record; and its level 2 check, the bundle mapped back to Backlog.md form against the source. Everything
 * Backlog.md-specific of the import is here: the folders, the config, the body markers and headings, `@` assignees,
 * Backlog.md dates, loose links and the workflow file it writes.
 */

/** A Backlog.md folder as read: its files, config and records. */
export interface BacklogSource {
	readonly folder: string;
	readonly revision: string;
	readonly files: number;
	/** What the folder holds that isn't read (SHIP-582). */
	readonly skipped: readonly BacklogSkippedEntry[];
	/** The config's path relative to the folder: `config.yml` or `../backlog.config.yml`. */
	readonly configPath: string;
	readonly config: BacklogConfig;
	readonly records: readonly SourceRecord[];
	readonly problems: readonly SourceProblem[];
}

/** The bundle a Backlog.md folder reads as, and which source record each bundle record came from. */
export interface BacklogBundle {
	readonly bundle: ReadBundle;
	readonly sources: ReadonlyMap<BundleRecord, SourceRecord>;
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

/** One of Backlog.md's five statuses by name, any case; undefined for another name, `constructor` too. */
function knownStatus(name: string): (typeof KNOWN_STATUSES)[string] | undefined {
	const lower = name.toLowerCase();
	return Object.hasOwn(KNOWN_STATUSES, lower) ? KNOWN_STATUSES[lower] : undefined;
}

/** Backlog.md's statuses when the config names none. */
const DEFAULT_STATUSES = ["To Do", "In Progress", "Done"];
/** Backlog.md's task ID: a prefix, `-`, a number, then any `.number`. */
const BACKLOG_TASK_ID = /^([A-Za-z][A-Za-z0-9]*)-([1-9][0-9]*(?:\.[1-9][0-9]*)*)$/;
const RFC3339_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const DATE_ONLY = /^(\d{4}-\d{2}-\d{2})$/;
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;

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
const KEPT_SETTINGS: readonly string[] = [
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
/** The extension keys the mapping back reads itself; every other one is a Backlog.md key kept verbatim. */
const TASK_EXTENSION_KEYS = new Set([
	"id",
	"status",
	"archived",
	"draft",
	"assignee",
	"created_date",
	"updated_date",
	"milestone",
	"parent_task_id",
	"dependencies",
	"documentation",
	"references",
	"modified_files",
	"ordinal",
	"priority",
	"headings_down_two",
]);
/** The keys a list holds in Backlog.md: absent and empty are the same, and one string is a list of one. */
const LIST_KEYS = new Set([
	"assignee",
	"labels",
	"dependencies",
	"references",
	"documentation",
	"modified_files",
]);

/**
 * The priority ShipFR writes for a Backlog.md one (`PRIORITY_MAP`), null for none; any other value as it is, which
 * ShipFR's rules then refuse.
 */
function mappedPriority(written: string): string | null {
	const lower = written.trim().toLowerCase();
	// Only the table's own names: `constructor` is a priority like any other unknown one.
	const mapped = Object.hasOwn(PRIORITY_MAP, lower) ? PRIORITY_MAP[lower] : undefined;
	return mapped === undefined ? written : mapped;
}

/** The order of a record's `extensions.backlog` and its values; a slot holds a place for the planner's copy. */
class Extension {
	readonly #entries = new Map<string, NestedValue | null>();
	slot(name: string): void {
		if (!this.#entries.has(name)) this.#entries.set(name, null);
	}
	set(name: string, value: NestedValue): void {
		this.#entries.set(name, value);
	}
	has(name: string): boolean {
		return this.#entries.get(name) !== undefined && this.#entries.get(name) !== null;
	}
	get layout(): string[] {
		return [...this.#entries.keys()];
	}
	get fields(): Record<string, NestedValue> | undefined {
		const out: Record<string, NestedValue> = {};
		for (const [key, value] of this.#entries) if (value !== null) out[key] = value;
		return Object.keys(out).length === 0 ? undefined : out;
	}
}

/** Collects one record's facts as the reader meets them. */
class Facts {
	readonly notes: RecordNote[] = [];
	readonly lossy = new Set<ImportLossyItem>();
	readonly after: Diagnostic[] = [];
	readonly ext = new Extension();
	readonly #kind: FieldRow["kind"];
	constructor(kind: FieldRow["kind"]) {
		this.#kind = kind;
	}
	row(from: string, to: string, kept: FieldRow["kept"]): void {
		this.notes.push({ kind: this.#kind, from, to, kept });
	}
	/** Rows for the keys the record has, each kept exactly. */
	count(record: SourceRecord, keys: readonly string[]): void {
		for (const key of keys) {
			if (record.data[key] !== undefined && record.data[key] !== null) this.row(key, key, "exact");
		}
	}
	/** Keys the mapping doesn't name, verbatim into `extensions.backlog.<key>` in file order. */
	others(record: SourceRecord, known: ReadonlySet<string>): void {
		for (const key of record.keys) {
			if (known.has(key)) continue;
			const nested = nestedOf(record.data[key]);
			if (nested === null || !/^[a-z][a-z0-9_]*$/.test(key)) {
				this.after.push({
					code: "import.source_invalid",
					severity: "error",
					message: `${record.path}: the key ${JSON.stringify(key)} holds a value the import can't keep in extensions.backlog.`,
					key,
				});
				continue;
			}
			this.ext.set(key, nested);
			this.row(key, `extensions.backlog.${key}`, "extension");
		}
	}
}

/** Reads a Backlog.md folder into bundle records (step 1 of the pipeline). Pure: the folder was read before. */
export function readBacklogBundle(source: BacklogSource): BacklogBundle {
	const { config, records } = source;
	const tasks = records.filter((r) => isTaskKind(r.kind));
	const milestones = records.filter(
		(r) => r.kind === "milestone" || r.kind === "archived_milestone",
	);
	const documents = records.filter((r) => r.kind === "document");
	const decisions = records.filter((r) => r.kind === "decision");
	// The IDs two records share, case ignored: each refused, naming the other's file.
	const duplicated = new Map<SourceRecord, string>();
	for (const [group, norm] of [
		[tasks, (id: string) => id.toUpperCase()],
		[milestones, (id: string) => id.toLowerCase()],
		[documents, (id: string) => id.toLowerCase()],
		[decisions, (id: string) => id.toLowerCase()],
	] as const) {
		const seen = new Map<string, SourceRecord[]>();
		for (const record of group)
			seen.set(norm(record.id), [...(seen.get(norm(record.id)) ?? []), record]);
		for (const same of seen.values())
			if (same.length > 1) {
				for (const r of same) {
					duplicated.set(r, same.flatMap((o) => (o === r ? [] : [o.path])).join(", "));
				}
			}
	}
	const taskById = new Map(tasks.map((r) => [r.id.toUpperCase(), r]));
	const milestoneById = new Map(milestones.map((r) => [r.id.toLowerCase(), r]));
	const milestoneByTitle = new Map(milestones.map((r) => [r.title.toLowerCase(), r]));
	const documentById = new Map(documents.map((r) => [r.id.toLowerCase(), r]));
	const decisionById = new Map(decisions.map((r) => [r.id.toLowerCase(), r]));

	const entries: BundleEntry[] = [];
	const sources = new Map<BundleRecord, SourceRecord>();
	const add = (record: BundleRecord, from: SourceRecord, facts: Facts): void => {
		sources.set(record, from);
		entries.push({
			record,
			facts: {
				kind: from.kind,
				from: from.path,
				layout: facts.ext.layout,
				notes: facts.notes,
				lossy: [...facts.lossy],
				before: duplicated.has(from)
					? [
							{
								code: "import.duplicate_id",
								severity: "error",
								message: `Another ${from.kind.replace("_", " ")} of the source has the ID ${from.id} (${duplicated.get(from)}); neither is imported until one is changed.`,
								key: "id",
							},
						]
					: [],
				after: facts.after,
			},
		});
	};

	// Milestones, the body byte for byte; archived ones done.
	for (const record of milestones) {
		const facts = new Facts("milestone");
		facts.ext.slot("id");
		facts.count(record, ["id", "title"]);
		if (record.archived) {
			facts.ext.set("archived", true);
			facts.lossy.add("archived");
			facts.row("archive/milestones/", "status: done", "changed");
		}
		facts.others(record, MILESTONE_KEYS);
		const milestone: BundleMilestone = {
			kind: "milestone",
			id: record.id,
			title: record.title,
			...(record.archived ? { status: "done" } : {}),
			body: { format: "markdown", text: record.body },
			...withFields(facts.ext.fields),
		};
		add(milestone, record, facts);
	}

	// Tracker documents, in `docs` with their subfolder, the body byte for byte.
	for (const record of documents) {
		const facts = new Facts("document");
		facts.count(record, ["id", "title"]);
		for (const key of ["type", "created_date", "updated_date"] as const) {
			const value = record.data[key];
			if (value === undefined || value === null) continue;
			facts.ext.set(key, String(value));
			facts.row(key, `extensions.backlog.${key}`, "extension");
		}
		if (facts.ext.has("type")) facts.lossy.add("document_type");
		if (facts.ext.has("updated_date")) facts.lossy.add("updated_date");
		facts.others(record, DOCUMENT_KEYS);
		const below = record.path.slice("docs/".length).split("/").slice(0, -1).join("/");
		const name = fileName(record.id, record.title);
		const updated = timeOf(record.data.updated_date);
		const document: BundleDocument = {
			kind: "document",
			id: record.id,
			title: record.title,
			path: `docs/${below === "" ? name : `${below}/${name}`}`,
			series_id: record.id,
			...(updated === null ? {} : { updated_at: updated }),
			body: { format: "markdown", text: record.body },
			...withFields(facts.ext.fields),
		};
		add(document, record, facts);
	}

	// Decisions, in `decisions`, the marker lines removed.
	for (const record of decisions) {
		const facts = new Facts("decision");
		facts.count(record, ["id", "title", "date", "status"]);
		if (record.data.updated_date !== undefined && record.data.updated_date !== null) {
			facts.ext.set("updated_date", String(record.data.updated_date));
			facts.lossy.add("updated_date");
			facts.row("updated_date", "extensions.backlog.updated_date", "extension");
		}
		facts.others(record, DECISION_KEYS);
		const body = backlogBody(record.body, { demote: false });
		if (body.markers > 0) {
			facts.lossy.add("section_markers");
			facts.row("section markers", "removed", "changed");
		}
		const date = record.data.date;
		const status = typeof record.data.status === "string" ? record.data.status : null;
		const updated = timeOf(record.data.updated_date);
		const document: BundleDocument = {
			kind: "document",
			id: record.id,
			title: record.title,
			path: `decisions/${fileName(record.id, record.title)}`,
			series_id: record.id,
			...(status === null ? {} : { status }),
			...(date === undefined || date === null ? {} : { date: String(date) }),
			...(updated === null ? {} : { updated_at: updated }),
			body: { format: "markdown", text: body.body },
			...withFields(facts.ext.fields),
		};
		add(document, record, facts);
	}

	// Tasks, archived tasks and drafts, by ID.
	for (const record of [...tasks].sort((a, b) => compareBacklogIds(a.id, b.id))) {
		const { data } = record;
		const facts = new Facts("task");
		const { ext } = facts;
		ext.slot("id");
		facts.notes.push({ slot: "key" });
		facts.row("title", "title", "exact");
		const archived =
			record.kind === "archived_task" || (record.kind === "draft" && record.archived);
		const draft = record.kind === "draft";
		if (archived) {
			ext.set("archived", true);
			facts.lossy.add("archived");
			facts.row(draft ? "archive/drafts/" : "archive/tasks/", "status: canceled", "changed");
		} else if (draft) {
			facts.lossy.add("draft");
			facts.notes.push({ slot: "draft_state" });
		} else {
			facts.row("status", "status", "exact");
			if (record.path.startsWith(COMPLETED_FOLDER)) facts.lossy.add("completed");
		}
		if (draft) ext.set("draft", true);
		ext.slot("status");

		// created_date, as a timestamp; another form is read as UTC and the original kept.
		const created = createdAt(data.created_date);
		if (created !== null) {
			facts.row("created_date", "created_at", created.converted ? "changed" : "exact");
			if (created.converted) ext.set("created_date", String(data.created_date));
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
				ext.set("assignee", assignees);
				facts.lossy.add("assignee");
			}
			facts.row("assignee", "assignee", exact ? "exact" : "changed");
		}
		const labels = listOf(data.labels);
		if (labels.length > 0) facts.row("labels", "labels", "exact");
		ext.slot("priority");
		const priority =
			typeof data.priority === "string" && data.priority !== "" ? data.priority : null;
		if (priority !== null) facts.notes.push({ slot: "priority" });
		const type = typeof data.type === "string" && data.type !== "" ? data.type : null;
		if (type !== null) facts.row("type", "type", "exact");

		// Links, matched as Backlog.md matches them (case and spaces ignored, a milestone by its title too), to the
		// exact ID of the record they name; written another way, or naming none, the value as written stays.
		let parent: string | null = null;
		if (typeof data.parent_task_id === "string" && data.parent_task_id.trim() !== "") {
			const found = taskById.get(data.parent_task_id.trim().toUpperCase());
			parent = found?.id ?? data.parent_task_id;
			if (found?.id !== data.parent_task_id) ext.set("parent_task_id", data.parent_task_id);
			facts.row("parent_task_id", "parent_uid", "changed");
		}
		let milestone: string | null = null;
		if (typeof data.milestone === "string" && data.milestone.trim() !== "") {
			const wanted = data.milestone.trim().toLowerCase();
			const found = milestoneById.get(wanted) ?? milestoneByTitle.get(wanted);
			milestone = found?.id ?? data.milestone;
			if (found?.id !== data.milestone) ext.set("milestone", data.milestone);
			facts.row("milestone", "milestone_uid", "changed");
		}
		const relations: BundleRelation[] = [];
		const dependencies = listOf(data.dependencies);
		const blockerIds: string[] = [];
		for (const dependency of dependencies) {
			const blocker = taskById.get(dependency.trim().toUpperCase());
			relations.push({ type: "dependencies", target: blocker?.id ?? dependency });
			if (blocker !== undefined && !blockerIds.includes(blocker.id)) blockerIds.push(blocker.id);
		}
		if (dependencies.length > 0) facts.row("dependencies", "blocked_by", "changed");

		// documentation's, then references': a task ID is a reference to a task (kept, not shown), a record ID the
		// document it names, anything else a path; both lists stay verbatim (call 5).
		const documentation = listOf(data.documentation);
		const referenced = listOf(data.references);
		for (const [key, values] of [
			["documentation", documentation],
			["references", referenced],
		] as const) {
			for (const value of values) {
				const trimmed = value.trim();
				if (BACKLOG_TASK_ID.test(trimmed) && taskById.has(trimmed.toUpperCase())) {
					facts.lossy.add("task_references");
					continue;
				}
				const lower = trimmed.toLowerCase();
				const named = RECORD_ID_PATTERN.test(lower)
					? (documentById.get(lower) ?? decisionById.get(lower))
					: undefined;
				relations.push({ type: key, target: named?.id ?? value });
			}
		}

		// The rest goes to `extensions.backlog`, verbatim, in ADR 0017's order.
		const updated = data.updated_date;
		const updatedAt = updated === undefined || updated === null ? null : timeOf(updated);
		if (updated !== undefined && updated !== null) {
			ext.set("updated_date", String(updated));
			facts.lossy.add("updated_date");
			facts.row("updated_date", "extensions.backlog.updated_date", "extension");
		}
		if (data.ordinal !== undefined && data.ordinal !== null) {
			ext.set("ordinal", typeof data.ordinal === "number" ? data.ordinal : String(data.ordinal));
			facts.lossy.add("ordinal");
			facts.row("ordinal", "extensions.backlog.ordinal", "extension");
		}
		// Kept whenever `blocked_by` doesn't map back to the same list: an entry that names no task, a repeat, a case.
		if (
			dependencies.length > 0 &&
			(blockerIds.length !== dependencies.length ||
				blockerIds.some((id, i) => id !== dependencies[i]))
		)
			ext.set("dependencies", dependencies);
		if (referenced.length > 0) {
			ext.set("references", referenced);
			facts.row("references", "documents, extensions.backlog.references", "changed");
		}
		if (documentation.length > 0) {
			ext.set("documentation", documentation);
			facts.row("documentation", "documents, extensions.backlog.documentation", "changed");
		}
		const modified = listOf(data.modified_files);
		if (modified.length > 0) {
			ext.set("modified_files", modified);
			facts.lossy.add("modified_files");
			facts.row("modified_files", "extensions.backlog.modified_files", "extension");
		}
		facts.others(record, TASK_KEYS);

		// The body: markers removed, criteria IDs as AC-n, headings inside sections down a level (call 6).
		const body = backlogBody(record.body, { demote: true });
		if (body.markers > 0) facts.lossy.add("section_markers");
		if (body.criteria > 0) facts.lossy.add("criteria_ids");
		if (body.demoted > 0) facts.lossy.add("headings_demoted");
		// A section that holds a level-1 heading moves down two levels; the check moves it back up two (SHIP-290).
		if (body.downTwo.length > 0) ext.set("headings_down_two", [...body.downTwo]);
		for (const heading of body.unmovable) {
			facts.after.push({
				code: "import.heading_unmovable",
				severity: "error",
				message: `The level-${heading.level} heading ${JSON.stringify(heading.text)} inside a section can't move down ${heading.down === 2 ? "two levels, as its section holds a level-1 heading" : "a level"} (ADR 0017 call 6); fix it in Backlog.md first.`,
				line: record.bodyLine + heading.line - 1,
			});
		}
		for (const section of sectionsOf(record.body)) facts.row(`## ${section}`, "body", "changed");

		const issue: BundleIssue = {
			kind: "issue",
			id: record.id,
			key: record.id,
			title: record.title,
			status: typeof data.status === "string" ? data.status : "",
			...(archived ? { archived: true } : {}),
			...(created === null ? {} : { created_at: created.value }),
			...(updatedAt === null ? {} : { updated_at: updatedAt }),
			...(type === null ? {} : { type }),
			...(priority === null ? {} : { priority }),
			...(assignee === null ? {} : { assignee }),
			...(labels.length === 0 ? {} : { labels }),
			...(parent === null ? {} : { parent }),
			...(milestone === null ? {} : { milestone }),
			...(relations.length === 0 ? {} : { relations }),
			body: { format: "markdown", text: body.body },
			...withFields(ext.fields),
		};
		add(issue, record, facts);
	}

	const configured = config.statuses.length === 0 ? DEFAULT_STATUSES : config.statuses;
	const statuses: ImportBundleStatus[] = configured.map((name) => {
		const known = knownStatus(name);
		return known === undefined ? { name } : { name, category: known.category };
	});
	return {
		bundle: {
			header: {
				shipfr_import: IMPORT_BUNDLE_VERSION,
				source: {
					name: "backlog-md",
					...(config.projectName === null ? {} : { title: config.projectName }),
				},
				statuses,
				revision: source.revision,
			},
			entries,
			source: sourceFacts(source),
			mapping: backlogMdMapping(config),
		},
		sources,
	};
}

/** The backlog-md reader's mapping: ADR 0017's, as the import has always made it. */
function backlogMdMapping(config: BacklogConfig): ImportMapping {
	return {
		namespace: "backlog",
		uidName: (kind, id) => `${kind === "issue" ? "task" : "milestone"}:${id}`,
		names: {
			key: "id",
			status: "status",
			priority: "priority",
			parent: "parent_task_id",
			milestone: "milestone",
		},
		priority: mappedPriority,
		relations: {
			dependencies: "blocked_by",
			documentation: "documents",
			references: "documents",
		},
		draftField: "draft",
		generate: (statuses, project) => generatedWorkflow(config, statuses, project),
	};
}

/**
 * The workflow file, `.shipfr/workflows/<key>.md`, as ADR 0017's SHIP workflow, written when every status is one of
 * Backlog.md's five: their order, then Canceled. With a status of another name it writes no file (a person writes
 * one); the known statuses still map, so only the records in the others are refused.
 */
function generatedWorkflow(
	config: BacklogConfig,
	statuses: readonly string[],
	project: ProjectDetail,
): GeneratedWorkflow {
	const known = statuses.filter((s) => knownStatus(s) !== undefined);
	const states = plannedStates(known);
	return {
		states,
		slugOf: (status) => knownStatus(status)?.slug ?? null,
		bytes: known.length === statuses.length ? workflowBytes(config, project, states) : null,
	};
}

/** The source as a whole: the report's summary and counts, its unreadable files, and the settings kept. */
function sourceFacts(source: BacklogSource): ReadBundle["source"] {
	const { config } = source;
	const kept: Record<string, NestedValue> = {};
	const present: string[] = [];
	for (const key of KEPT_SETTINGS) {
		const value = config.data[key];
		if (value === undefined || value === null) continue;
		present.push(key);
		const nested = nestedOf(value);
		if (nested !== null && !(Array.isArray(nested) && nested.length === 0)) kept[key] = nested;
	}
	const dropped = config.keys.filter((key) => !KEPT_SETTINGS.includes(key));
	const lossy: ImportLossy[] = [];
	if (dropped.length > 0) {
		lossy.push({
			item: "config_settings",
			message: lossyMessage("config_settings"),
			records: 1,
			values: dropped,
		});
	}
	if (config.defaultStatus !== null) {
		lossy.push({ item: "default_status", message: lossyMessage("default_status"), records: 1 });
	}
	return {
		summary: {
			folder: source.folder,
			revision: source.revision,
			files: source.files,
			skipped: source.skipped,
			config: source.configPath,
			project_name: config.projectName,
			task_prefix: config.taskPrefix,
		},
		counts: countsOf(source.records),
		problems: source.problems.map((problem) => ({
			record: problem.record,
			kind: problem.kind,
			source: problem.path,
			path: null,
			diagnostics: problem.diagnostics,
		})),
		config: kept as NestedMapping,
		configRows: (workflowPath) => [
			...present.map(
				(key): FieldRow => ({
					kind: "config",
					from: key,
					to: `extensions.backlog.config.${key}`,
					kept: "extension",
				}),
			),
			...(workflowPath === null
				? []
				: [{ kind: "config", from: "statuses", to: workflowPath, kept: "changed" } as const]),
			...(workflowPath !== null && config.definitionOfDone.length > 0
				? [
						{
							kind: "config",
							from: "definition_of_done",
							to: `${workflowPath} definition_of_done`,
							kept: "exact",
						} as const,
					]
				: []),
		],
		configLossy: lossy,
	};
}

/**
 * Level 2 of the check (ADR 0019): every bundle record mapped back to Backlog.md form and compared with its source
 * record, every value and every body byte, and the folder it came from. Zero differences prove the reader kept the
 * source; level 1 proves the project kept the bundle.
 */
export function checkBacklogBundle(read: BacklogBundle): ImportDifference[] {
	const differences: ImportDifference[] = [];
	for (const { record, facts } of read.bundle.entries) {
		const source = read.sources.get(record);
		if (source === undefined) continue;
		const at = (
			field: string,
			expected: unknown,
			actual: unknown,
			message: string,
			line?: number,
		) =>
			differences.push({
				level: "source",
				kind: facts.kind,
				record: source.id,
				source: source.path,
				path: null,
				field,
				expected: expected ?? null,
				actual: actual ?? null,
				message,
				...(line === undefined ? {} : { line }),
			});
		const back =
			record.kind === "issue"
				? issueBack(record)
				: record.kind === "milestone"
					? milestoneBack(record)
					: record.kind === "document"
						? documentBack(record)
						: null;
		if (back === null) continue;
		for (const key of [...new Set([...Object.keys(source.data), ...Object.keys(back.data)])]) {
			const expected = normalise(key, source.data[key]);
			const actual = normalise(key, back.data[key]);
			if (!same(expected, actual)) {
				at(
					key,
					expected,
					actual,
					`${key} maps back from the bundle to another value than the source's.`,
				);
			}
		}
		if (back.kind !== source.kind || back.archived !== source.archived) {
			at(
				"folder",
				folderName(source.kind, source.archived),
				folderName(back.kind, back.archived),
				"The bundle record says it came from another folder.",
			);
		}
		if (source.kind === "document" && record.kind === "document") {
			const below = source.path.slice("docs/".length).split("/").slice(0, -1).join("/");
			const where = (record.path ?? "").split("/").slice(1, -1).join("/");
			if (below !== where)
				at("folder", below, where, "The bundle puts the document in another folder of docs.");
		}
		const text =
			record.kind === "person" || record.kind === "attachment" ? "" : (record.body?.text ?? "");
		const body =
			isTaskKind(source.kind) || source.kind === "decision"
				? restoreBacklogBody(text, backlogMarkers(source.body), {
						demote: isTaskKind(source.kind),
						downTwo: stringsOf(fieldsOf(record).headings_down_two),
					})
				: text;
		if (body !== source.body) {
			const line = firstDifference(source.body, body);
			at(
				"body",
				lineOf(source.body, line),
				lineOf(body, line),
				`The bundle's body differs from the source's from line ${line}.`,
				line,
			);
		}
	}
	return differences;
}

/** A bundle record mapped back: its Backlog.md frontmatter and its folder. */
interface Back {
	readonly data: Record<string, unknown>;
	readonly kind: ImportRecordKind;
	readonly archived: boolean;
}

function issueBack(record: BundleIssue): Back {
	const ext = fieldsOf(record);
	const out: Record<string, unknown> = {};
	out.id = record.key ?? record.id;
	out.title = record.title;
	if (record.status !== "") out.status = record.status;
	out.assignee = ext.assignee ?? (record.assignee === undefined ? [] : [record.assignee]);
	if (ext.created_date !== undefined || record.created_at !== undefined)
		out.created_date = ext.created_date ?? record.created_at;
	if (ext.updated_date !== undefined) out.updated_date = ext.updated_date;
	out.labels = record.labels ?? [];
	if (record.priority !== undefined) out.priority = record.priority;
	if (record.type !== undefined) out.type = record.type;
	const milestone = ext.milestone ?? record.milestone;
	if (milestone !== undefined) out.milestone = milestone;
	const parent = ext.parent_task_id ?? record.parent;
	if (parent !== undefined && parent !== null) out.parent_task_id = parent;
	out.dependencies =
		ext.dependencies ??
		(record.relations ?? []).filter((r) => r.type === "dependencies").map((r) => r.target);
	out.documentation = ext.documentation ?? [];
	out.references = ext.references ?? [];
	if (ext.modified_files !== undefined) out.modified_files = ext.modified_files;
	if (ext.ordinal !== undefined) out.ordinal = ext.ordinal;
	for (const [key, value] of Object.entries(ext)) {
		if (!TASK_EXTENSION_KEYS.has(key)) out[key] = value;
	}
	const archived = record.archived === true;
	const draft = ext.draft === true;
	return { data: out, kind: draft ? "draft" : archived ? "archived_task" : "task", archived };
}

function milestoneBack(record: BundleMilestone): Back {
	const ext = fieldsOf(record);
	const archived = ext.archived === true;
	const out: Record<string, unknown> = { id: record.id, title: record.title };
	for (const [key, value] of Object.entries(ext)) if (key !== "archived") out[key] = value;
	return { data: out, kind: archived ? "archived_milestone" : "milestone", archived };
}

function documentBack(record: BundleDocument): Back {
	const out: Record<string, unknown> = { id: record.series_id ?? record.id, title: record.title };
	if (record.date !== undefined) out.date = record.date;
	if (record.status !== undefined) out.status = record.status;
	for (const [key, value] of Object.entries(fieldsOf(record))) out[key] = value;
	const decision = (record.path ?? "").startsWith("decisions/");
	return { data: out, kind: decision ? "decision" : "document", archived: false };
}

function fieldsOf(record: BundleRecord): Readonly<Record<string, unknown>> {
	return "fields" in record ? (record.fields ?? {}) : {};
}

function withFields(fields: Record<string, NestedValue> | undefined): {
	fields?: Record<string, NestedValue>;
} {
	return fields === undefined ? {} : { fields };
}

function isTaskKind(kind: ImportRecordKind): boolean {
	return kind === "task" || kind === "archived_task" || kind === "draft";
}

/** The states of the workflow the import writes: the statuses in order, then Canceled. */
function plannedStates(statuses: readonly string[]): TargetState[] {
	return [
		...statuses.map((status) => {
			const known = knownStatus(status) as (typeof KNOWN_STATUSES)[string];
			return { slug: known.slug, label: status, category: known.category };
		}),
		{ slug: "canceled", label: "Canceled", category: "canceled" as const },
	];
}

/**
 * ADR 0017's SHIP workflow: each state moves to the next one and the one before, and to Canceled; Done reopens to To
 * Do; Canceled returns to the first state. In Progress and Review carry the software preset's gates.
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
			const rest = line.startsWith("## ") ? line.slice(3) : "";
			// Its text to the last character that isn't a blank; one of blanks alone keeps its first.
			const heading = rest.trimEnd() || rest.slice(0, 1);
			if (heading !== "" && !/[\r\u2028\u2029]/.test(heading)) found.push(heading);
		}
	}
	return found;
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
		// A Map, so a status named `constructor` or `__proto__` counts like any other.
		const statuses = new Map<string, number>();
		const own = records.filter((r) => r.kind === kind);
		for (const record of own) {
			const status =
				typeof record.data.status === "string" && record.data.status.trim() !== ""
					? record.data.status.trim()
					: "(none)";
			statuses.set(status, (statuses.get(status) ?? 0) + 1);
		}
		return { kind, total: own.length, statuses: Object.fromEntries(statuses) };
	});
}

/** Task IDs by their numbers from left to right; anything else after, by text. */
function compareBacklogIds(a: string, b: string): number {
	const ua = a.toUpperCase();
	const ub = b.toUpperCase();
	if (isIssueId(ua) && isIssueId(ub)) return compareIssueIds(ua, ub);
	return ua < ub ? -1 : ua > ub ? 1 : 0;
}

/** The strings of a list; anything else holds none. */
function stringsOf(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];
}

/** A Backlog.md value as compared: lists absent or empty are the same, and one string is a list of one. */
function normalise(key: string, value: unknown): unknown {
	if (!LIST_KEYS.has(key)) return value;
	if (value === undefined || value === null) return [];
	if (typeof value === "string") return value.trim() === "" ? [] : [value];
	return value;
}

function folderName(kind: ImportRecordKind, archived: boolean): string {
	switch (kind) {
		case "task":
			return "tasks/";
		case "archived_task":
			return "archive/tasks/";
		case "draft":
			return archived ? "archive/drafts/" : "drafts/";
		case "milestone":
			return "milestones/";
		case "archived_milestone":
			return "archive/milestones/";
		case "document":
			return "docs/";
		default:
			return "decisions/";
	}
}

/** The 1-based line where two texts first differ. */
export function firstDifference(a: string, b: string): number {
	const left = a.split("\n");
	const right = b.split("\n");
	let i = 0;
	while (i < left.length && i < right.length && left[i] === right[i]) i += 1;
	return i + 1;
}

export function lineOf(text: string, line: number): string | null {
	return text.split("\n")[line - 1] ?? null;
}

/** Equal as frontmatter data: the same scalars, lists in the same order, mappings with the same keys and values. */
export function same(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (Array.isArray(a) || Array.isArray(b)) {
		return (
			Array.isArray(a) &&
			Array.isArray(b) &&
			a.length === b.length &&
			a.every((item, i) => same(item, b[i]))
		);
	}
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	const left = Object.keys(a);
	const right = Object.keys(b);
	return (
		left.length === right.length &&
		left.every(
			(key) =>
				Object.hasOwn(b, key) &&
				same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
		)
	);
}
