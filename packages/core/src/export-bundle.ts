import {
	type BundleComment,
	type BundleCriterion,
	type BundleDocument,
	type BundleExport,
	type BundleIssue,
	type BundleMilestone,
	type BundlePerson,
	type BundleRecord,
	type BundleRelation,
	EXPORT_EXAMPLES_SHOWN,
	type ExportNotHeld,
	type ExportNotHeldItem,
	IMPORT_BUNDLE_VERSION,
	type ImportBundleHeader,
	type Outcome,
	PRIORITIES,
	type ProjectDetail,
} from "@shipfr/contracts";
import { bodyLines, revisionOf } from "@shipfr/markdown";
import { BUNDLE_KINDS, parseBundle } from "./bundle-check.ts";
import { type CommentFile, viewComment } from "./comments.ts";
import { readCriteria } from "./criteria.ts";
import { collectDocuments, readDocumentFile, resolveMounts } from "./docs.ts";
import { withCriteria } from "./import-plan.ts";
import { checkIssueSet } from "./issue-set.ts";
import type { IssueFile } from "./issue-view.ts";
import { viewIssue } from "./issue-view.ts";
import { sortByNumber } from "./issues.ts";
import { loadMilestones, type MilestoneFile } from "./milestones.ts";
import { failure, success } from "./outcome.ts";
import type { ContentReader, SourceRead } from "./ports.ts";
import { readRecordKeys } from "./record-ids.ts";
import { readWorkflow, statesOf } from "./workflow.ts";
import { checkProjectReadable } from "./writable.ts";

/**
 * `shipfr export bundle` (SHIP-315.1, decision-48 9-A): the project as an import bundle (ADR 0019), so another tool
 * reads its records and a ShipFR import of it round-trips. Reads the project through the content reader and writes
 * nothing. The same project gives the same bytes: no clock, a fixed record order and a fixed key order. The output is
 * checked with the import's own check before it is answered.
 */

const encoder = new TextEncoder();

/** Issue keys a bundle issue has a place for; every other key but these goes in `fields`. */
const ISSUE_SLOTS = new Set([
	"schema_version",
	"uid",
	"id",
	"project_uid",
	"title",
	"status",
	"created_at",
	"priority",
	"type",
	"assignee",
	"delegate",
	"labels",
	"estimate",
	"due",
	"parent_uid",
	"milestone_uid",
	"blocked_by",
	"documents",
]);
const MILESTONE_SLOTS = new Set([
	"schema_version",
	"uid",
	"id",
	"project_uid",
	"title",
	"status",
	"due",
]);
const DOCUMENT_SLOTS = new Set(["id", "title", "status", "date"]);
/** A document's slots when its `date` is a timestamp, which the bundle's `date` can't hold. */
const DATED_SLOTS = new Set(["id", "title", "status"]);

const NOT_HELD_MESSAGES: Readonly<Record<ExportNotHeldItem, string>> = {
	workflow:
		"The header keeps each workflow state's slug and category; the workflow's name, labels, transitions and other rules are not in the bundle.",
	uid: "Records are named by their readable IDs; an import gives them new UIDs.",
	fields:
		"Keys the bundle has no place for (blocked, rank, extensions and others) are in `fields`; an import keeps them as extension values, not as those keys.",
	criteria_in_body:
		"Criteria that can't be written back exactly as items (struck, numbered out of order, or with lines under them) stay in the body, not in `criteria`.",
	unresolved_link:
		"A link to a record that isn't in the bundle (another project's issue, a missing document or milestone) is kept as written; an import keeps it unlinked, in the extension.",
	comment_detail:
		"A comment's agent, via, session and extensions have no place in a comment record.",
	orphan_comment:
		"A comment whose issue is not in the bundle is left out: a bundle comment belongs to an issue.",
	execution: "Executions (.shipfr/executions/) and claims are not records the bundle holds.",
	project_settings:
		"The project's description, documentation mounts and repository bindings are not in the bundle; an import needs the same mounts for its documents.",
	skipped_document:
		"A file in a mount that ShipFR doesn't read as a document (too large, not Markdown, outside its mount) is left out.",
	unreadable_file:
		"An invalid or unreadable issue, milestone or comment file is left out; `shipfr issue show` (or `milestone show`) lists its problems.",
};

const NOT_HELD_ORDER: readonly ExportNotHeldItem[] = [
	"workflow",
	"uid",
	"fields",
	"criteria_in_body",
	"unresolved_link",
	"comment_detail",
	"orphan_comment",
	"execution",
	"project_settings",
	"skipped_document",
	"unreadable_file",
];

/** A file read once, as ShipFR checks it and with its frontmatter as data. */
interface Read<T> {
	readonly file: T;
	readonly data: Readonly<Record<string, unknown>> | null;
}

export async function exportBundle(
	content: ContentReader,
	project: ProjectDetail,
): Promise<Outcome<BundleExport>> {
	const readable = checkProjectReadable(project);
	if (!readable.ok) return readable;
	const notHeld = new Map<ExportNotHeldItem, string[]>();
	const note = (item: ExportNotHeldItem, example: string): void => {
		notHeld.set(item, [...(notHeld.get(item) ?? []), example]);
	};

	const workflow = await readWorkflow(content, project);
	const states = statesOf(workflow);
	const issues = await readIssues(
		content,
		project,
		states.length === 0 ? null : states.map((s) => s.slug),
	);
	if (!issues.ok) return issues;
	const milestones = await readMilestones(content, project);
	if (!milestones.ok) return milestones;
	const comments = await readComments(content, project);
	if (!comments.ok) return comments;
	const documents = await readDocuments(content, project, note);

	// Each record's bundle `id`: its readable ID, or its UID when the readable ID is shared.
	const validIssues = issues.value.filter((read) => {
		if (read.file.detail.state === "ok") return true;
		note("unreadable_file", read.file.detail.file);
		return false;
	});
	const validMilestones = milestones.value.filter((read) => {
		if (read.file.diagnostics.every((d) => d.severity !== "error") && !read.file.newerSchema) {
			return true;
		}
		note("unreadable_file", read.file.fields.file);
		return false;
	});
	const validComments = comments.value.filter((read) => {
		if (read.file.valid) return true;
		note("unreadable_file", read.file.file);
		return false;
	});
	const issueIds = bundleIds(validIssues.map(({ file }) => [file.detail.uid, file.detail.id]));
	const milestoneIds = bundleIds(
		validMilestones.map(({ file }) => [file.fields.uid, file.fields.id]),
	);
	const commentIds = bundleIds(validComments.map(({ file }) => [file.uid, file.id]));
	const documentIds = new Map(documents.map((d) => [d.path, d.record.id]));

	const people = new Set<string>();
	const records: BundleRecord[] = [];
	for (const { file, data } of validMilestones) {
		const uid = file.fields.uid as string;
		const id = milestoneIds.get(uid) as string;
		const record: Writable<BundleMilestone> = {
			kind: "milestone",
			id,
			title: file.fields.title as string,
		};
		if (file.fields.status !== null) record.status = file.fields.status;
		if (file.fields.due !== null) record.due = file.fields.due;
		if (file.fields.body !== null && file.fields.body !== "") {
			record.body = { format: "markdown", text: file.fields.body };
		}
		const fields = fieldsOf(data, MILESTONE_SLOTS);
		if (fields !== null) {
			record.fields = fields;
			note("fields", id);
		}
		records.push(record);
	}
	for (const { record } of documents) {
		if (record.fields !== undefined) note("fields", record.id);
		records.push(record);
	}
	const issueOfUid = new Map<string, string>();
	for (const { file } of validIssues) {
		const uid = file.detail.uid as string;
		issueOfUid.set(uid, issueIds.get(uid) as string);
	}
	const linkTo = (map: ReadonlyMap<string, string>, uid: string, from: string): string => {
		const id = map.get(uid);
		if (id !== undefined) return id;
		note("unresolved_link", from);
		return uid;
	};
	for (const { file, data } of validIssues) {
		const { detail } = file;
		const uid = detail.uid as string;
		const id = issueIds.get(uid) as string;
		const record: Writable<BundleIssue> = {
			kind: "issue",
			id,
			title: detail.title as string,
			status: detail.status as string,
		};
		if (detail.id !== null) record.key = detail.id;
		if (detail.priority !== null) record.priority = detail.priority;
		if (detail.type != null) record.type = detail.type;
		if (detail.labels.length > 0) record.labels = [...detail.labels];
		if (detail.assignee !== null) {
			record.assignee = detail.assignee;
			people.add(detail.assignee);
		}
		if (detail.delegate !== null) record.delegate = detail.delegate;
		if (detail.created_at !== null) record.created_at = detail.created_at;
		if (detail.updated_at !== null) record.updated_at = detail.updated_at;
		if (detail.due !== null) record.due = detail.due;
		if (detail.estimate !== null) {
			record.estimate = { value: detail.estimate.value, unit: detail.estimate.unit };
		}
		if (detail.parent_uid != null) record.parent = linkTo(issueOfUid, detail.parent_uid, id);
		if (detail.milestone_uid != null) {
			record.milestone = linkTo(milestoneIds, detail.milestone_uid, id);
		}
		const relations: BundleRelation[] = [];
		for (const blocker of detail.blocked_by) {
			relations.push({ type: "blocked_by", target: linkTo(issueOfUid, blocker, id) });
		}
		// Another project's issue isn't in the bundle (ADR 0013): its UID is kept as written, noted unresolved, and never
		// looked up among this project's issues, since a fork's issues have the same UIDs as the original's (ADR 0034).
		for (const entry of detail.cross_project_blocked_by ?? []) {
			note("unresolved_link", id);
			relations.push({ type: "blocked_by", target: entry.issue_uid });
		}
		for (const path of detail.documents) {
			const target = documentIds.get(path);
			if (target === undefined) note("unresolved_link", id);
			relations.push({ type: "documents", target: target ?? path });
		}
		if (relations.length > 0) record.relations = relations;
		const body = detail.body ?? "";
		const split = splitCriteria(body);
		if (split.kept) note("criteria_in_body", id);
		if (split.body !== "") record.body = { format: "markdown", text: split.body };
		if (split.criteria.length > 0) record.criteria = split.criteria;
		if (split.done.length > 0) record.done_criteria = split.done;
		const fields = fieldsOf(data, ISSUE_SLOTS);
		if (fields !== null) {
			record.fields = fields;
			note("fields", id);
		}
		records.push(record);
	}
	for (const { file, data } of validComments) {
		const issue = file.issueUid === null ? undefined : issueOfUid.get(file.issueUid);
		const id = commentIds.get(file.uid as string) as string;
		if (issue === undefined) {
			note("orphan_comment", file.id ?? file.file);
			continue;
		}
		const record: Writable<BundleComment> = { kind: "comment", id, issue };
		if (file.actor !== null) {
			record.author = file.actor;
			people.add(file.actor);
		}
		if (file.createdAt !== null) record.created_at = file.createdAt;
		const text = commentText(file.body ?? "");
		if (text !== "") record.body = { format: "markdown", text };
		if (file.replyTo !== null) {
			record.parent = linkTo(commentIds, file.replyTo, id);
		}
		if (
			file.agent !== null ||
			file.session !== null ||
			file.via !== null ||
			(data !== null && data.extensions != null)
		) {
			note("comment_detail", id);
		}
		records.push(record);
	}
	const persons: BundlePerson[] = [...people]
		.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
		.map((name) => ({ kind: "person", id: name, handle: name }));

	// What the bundle doesn't hold of the project as a whole.
	note("workflow", workflow.setting ?? "the default workflow");
	for (const record of records) if (record.kind !== "person") note("uid", record.id);
	const executions = await content.listExecutionFiles(project.path);
	if (executions.kind === "read") for (const name of executions.names) note("execution", name);
	if (project.description !== null) note("project_settings", "description");
	for (const mount of project.documentation) note("project_settings", `mount ${mount.key}`);
	for (const repository of project.repositories ?? []) {
		note("project_settings", `repository ${repository.key}`);
	}

	const header: ImportBundleHeader = {
		shipfr_import: IMPORT_BUNDLE_VERSION,
		source: {
			name: (project.key ?? "shipfr").toLowerCase(),
			...(project.name === null ? {} : { title: project.name }),
			converter: "shipfr export",
		},
		statuses:
			states.length > 0
				? states.map((s) => ({ name: s.slug, category: s.category }))
				: [...new Set(validIssues.map(({ file }) => file.detail.status as string))].map((name) => ({
						name,
					})),
		priorities: [...PRIORITIES],
	};
	const lines = [header, ...persons, ...records].map((line) => `${JSON.stringify(line)}\n`);
	const bundle = lines.join("");
	const bytes = encoder.encode(bundle);
	const parsed = parseBundle(bytes);
	const errors = parsed.problems.filter((p) => p.severity === "error");
	if (errors.length > 0) {
		// The export writes what the format holds; a line the check refuses is a bug here, never the user's.
		return failure(
			"internal",
			`The export of ${project.key ?? project.path} made a bundle its own check refuses (line ${errors[0]?.line}: ${errors[0]?.message}).`,
			{ details: { problems: errors.slice(0, 10) } },
		);
	}
	return success({
		project: { uid: project.uid, key: project.key, name: project.name, path: project.path },
		bundle,
		revision: revisionOf(bytes),
		bytes: bytes.length,
		lines: lines.length,
		counts: BUNDLE_KINDS.map((kind) => ({ kind, records: parsed.counts[kind] })),
		not_held: NOT_HELD_ORDER.flatMap((item): ExportNotHeld[] => {
			const examples = notHeld.get(item);
			if (examples === undefined) return [];
			const unique = [...new Set(examples)];
			return [
				{
					item,
					message: NOT_HELD_MESSAGES[item],
					records: unique.length,
					examples: unique.slice(0, EXPORT_EXAMPLES_SHOWN),
				},
			];
		}),
	});
}

type Writable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * Each record's bundle `id` by its UID: its readable ID, unless another record of the kind has the same one (or it has
 * none), when it is the UID. Records without a UID are not valid and never reach here.
 */
function bundleIds(
	pairs: readonly (readonly [string | null, string | null])[],
): Map<string, string> {
	const count = new Map<string, number>();
	for (const [, id] of pairs) if (id !== null) count.set(id, (count.get(id) ?? 0) + 1);
	const ids = new Map<string, string>();
	for (const [uid, id] of pairs) {
		if (uid === null) continue;
		ids.set(uid, id !== null && count.get(id) === 1 ? id : uid);
	}
	return ids;
}

/** The frontmatter keys a record kind has no place for, by their own names, as plain JSON; null when there are none. */
function fieldsOf(
	data: Readonly<Record<string, unknown>> | null,
	slots: ReadonlySet<string>,
): Record<string, unknown> | null {
	if (data === null) return null;
	const fields: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(data)) {
		if (slots.has(key) || value === undefined || value === null) continue;
		fields[key] = plainJson(value);
	}
	return Object.keys(fields).length === 0 ? null : fields;
}

/** A frontmatter value as JSON holds it: a date as its ISO text, mapping keys in their order. */
function plainJson(value: unknown): unknown {
	if (value instanceof Date) return value.toISOString();
	if (Array.isArray(value)) return value.map(plainJson);
	if (typeof value === "object" && value !== null) {
		const out: Record<string, unknown> = {};
		for (const [key, inner] of Object.entries(value)) {
			if (inner !== undefined) out[key] = plainJson(inner);
		}
		return out;
	}
	if (typeof value === "bigint") return value.toString();
	return value;
}

/** A comment's text as the import compares it: line feeds, without blank lines before or after. */
function commentText(body: string): string {
	return body
		.replace(/\r\n?/g, "\n")
		.replace(/^(?:[ \t]*\n)+/, "")
		.replace(/(?:\n[ \t]*)+$/, "");
}

interface SplitCriteria {
	readonly body: string;
	readonly criteria: BundleCriterion[];
	readonly done: BundleCriterion[];
	/** True when the body has criteria left in it, because they don't come back exactly as items. */
	readonly kept: boolean;
}

/**
 * The body's criteria as bundle items, taken out of the body only when the import puts them back byte for byte
 * (`withCriteria`): both sections, else one of them, else neither. The section headings stay where they are.
 */
function splitCriteria(body: string): SplitCriteria {
	const read = readCriteria(body);
	const has = (section: "acceptance_criteria" | "definition_of_done"): boolean =>
		read.items.some((item) => item.section === section);
	const tries: (readonly ("acceptance_criteria" | "definition_of_done")[])[] = [];
	if (has("acceptance_criteria") && has("definition_of_done")) {
		tries.push(["acceptance_criteria", "definition_of_done"]);
	}
	if (has("acceptance_criteria")) tries.push(["acceptance_criteria"]);
	if (has("definition_of_done")) tries.push(["definition_of_done"]);
	for (const sections of tries) {
		const items = read.items.filter((item) => sections.includes(item.section));
		const lines = bodyLines(body);
		const removed = new Set<number>();
		for (const item of items) for (let i = item.line; i < item.after; i++) removed.add(i);
		const stripped = lines
			.filter((_, i) => !removed.has(i))
			.map((line) => body.slice(line.start, line.end) + line.newline)
			.join("");
		const as = (section: "acceptance_criteria" | "definition_of_done"): BundleCriterion[] =>
			items
				.filter((item) => item.section === section)
				.map((item) => ({ text: item.text, checked: item.checked }));
		const criteria = as("acceptance_criteria");
		const done = as("definition_of_done");
		if (
			[...criteria, ...done].every((c) => c.text.trim() !== "" && !/[\r\n]/.test(c.text)) &&
			withCriteria(stripped, criteria, done) === body
		) {
			const left = read.items.length > items.length;
			return { body: stripped, criteria, done, kept: left };
		}
	}
	return { body, criteria: [], done: [], kept: read.items.length > 0 };
}

/** Every issue file, read once, checked as `issue list` checks them, in readable-number order. */
async function readIssues(
	content: ContentReader,
	project: ProjectDetail,
	slugs: readonly string[] | null,
): Promise<Outcome<Read<IssueFile>[]>> {
	const folder = await content.listIssueFiles(project.path);
	if (folder.kind === "unreadable") {
		return failure(
			"io.failure",
			`.shipfr/issues at ${project.path} can't be read: ${folder.message}.`,
			{
				details: { path: project.path },
			},
		);
	}
	const data = new Map<string, Readonly<Record<string, unknown>> | null>();
	const files: IssueFile[] = [];
	const reads = await Promise.all(
		folder.names.map(
			async (name) => [name, await content.readIssueFile(project.path, name)] as const,
		),
	);
	// A file removed between listing and reading is gone, not a problem.
	for (const [name, read] of reads) {
		if (read.kind === "missing") continue;
		data.set(name, dataOf(read));
		files.push(viewIssue(name, read, project.uid, slugs));
	}
	return success(
		sortByNumber(checkIssueSet(project, files)).map((file) => ({
			file,
			data: data.get(file.name) ?? null,
		})),
	);
}

/** Every milestone file, with its frontmatter read once more as data (the loader keeps only its values). */
async function readMilestones(
	content: ContentReader,
	project: ProjectDetail,
): Promise<Outcome<Read<MilestoneFile>[]>> {
	const loaded = await loadMilestones(content, project);
	if (!loaded.ok) return loaded;
	const out: Read<MilestoneFile>[] = [];
	for (const file of loaded.value) {
		const read = await content.readMilestoneFile(project.path, file.name);
		// A file changed since it was loaded is read as loaded; its data is that read's only when the bytes are the same.
		const data =
			read.kind === "read" && read.source.revision === file.fields.revision ? dataOf(read) : null;
		out.push({ file, data });
	}
	return success(out);
}

/** Every comment file, read once, by issue file order then the comment's own order (time, then number). */
async function readComments(
	content: ContentReader,
	project: ProjectDetail,
): Promise<Outcome<Read<CommentFile>[]>> {
	const folder = await content.listCommentFiles(project.path);
	if (folder.kind === "unreadable") {
		return failure(
			"io.failure",
			`.shipfr/comments at ${project.path} can't be read: ${folder.message}.`,
			{
				details: { path: project.path },
			},
		);
	}
	const out: Read<CommentFile>[] = [];
	const reads = await Promise.all(
		folder.names.map(
			async (name) => [name, await content.readCommentFile(project.path, name)] as const,
		),
	);
	for (const [name, read] of reads) {
		if (read.kind === "missing") continue;
		out.push({ file: viewComment(name, read, project), data: dataOf(read) });
	}
	return success(out.sort((a, b) => compareComments(a.file, b.file)));
}

/** Comments of one issue together (by the issue ID in the comment's ID), then by time, then by number. */
function compareComments(a: CommentFile, b: CommentFile): number {
	const split = (file: CommentFile): [string, number] => {
		const match = /^(.*)-c([1-9][0-9]*)$/.exec(file.id ?? file.name.replace(/\.md$/, ""));
		return match === null ? [file.name, 0] : [match[1] as string, Number(match[2])];
	};
	const [ia, na] = split(a);
	const [ib, nb] = split(b);
	if (ia !== ib) return compareIds(ia, ib);
	if (a.createdAt !== b.createdAt) {
		if (a.createdAt === null) return 1;
		if (b.createdAt === null) return -1;
		const byTime = Date.parse(a.createdAt) - Date.parse(b.createdAt);
		if (byTime !== 0) return byTime;
	}
	return na - nb || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

/** Readable IDs by their numbers left to right (ATL-2 before ATL-10), else as text. */
function compareIds(a: string, b: string): number {
	const parts = (id: string): (string | number)[] =>
		id.split(/([0-9]+)/).map((part, i) => (i % 2 === 1 ? Number(part) : part));
	const pa = parts(a);
	const pb = parts(b);
	for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
		const x = pa[i] as string | number;
		const y = pb[i] as string | number;
		if (x === y) continue;
		if (typeof x === "number" && typeof y === "number") return x - y;
		return String(x) < String(y) ? -1 : 1;
	}
	return pa.length - pb.length;
}

/** Each document the mounts list, as a bundle record, by path; files that aren't documents noted. */
async function readDocuments(
	content: ContentReader,
	project: ProjectDetail,
	note: (item: ExportNotHeldItem, example: string) => void,
): Promise<{ path: string; record: BundleDocument }[]> {
	const resolved = await resolveMounts(content, project);
	const { owner, skipped } = await collectDocuments(content, project, resolved);
	for (const file of skipped) note("skipped_document", file.path);
	const read: { path: string; record: Writable<BundleDocument>; recordId: string | null }[] = [];
	for (const path of [...owner.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
		const { mount, file } = owner.get(path) as NonNullable<ReturnType<typeof owner.get>>;
		const one = await readDocumentFile(content, project, mount.mount, file);
		if (one.kind === "skipped") {
			note("skipped_document", path);
			continue;
		}
		const { document } = one;
		const keys = readRecordKeys(document.frontmatter);
		const inside = mount.mount.path === "." ? path : path.slice(mount.mount.path.length + 1);
		const record: Writable<BundleDocument> = {
			kind: "document",
			id: path,
			title: document.title,
			path: `${mount.mount.key}/${inside}`,
		};
		if (keys.id !== null) record.series_id = keys.id.id;
		if (keys.status !== null) record.status = keys.status;
		// The bundle's `date` is a date; a document dated with a timestamp keeps it in `fields`, as written.
		const plainDate = keys.date !== null && /^\d{4}-\d{2}-\d{2}$/.test(keys.date);
		if (plainDate) record.date = keys.date as string;
		record.updated_at = document.modified_at;
		if (document.body !== "") record.body = { format: "markdown", text: document.body };
		const fields = fieldsOf(document.frontmatter, plainDate ? DOCUMENT_SLOTS : DATED_SLOTS);
		if (fields !== null) record.fields = fields;
		read.push({ path, record, recordId: keys.id?.id ?? null });
	}
	// A document's `id` is its record ID when no other document has it, else its path.
	const count = new Map<string, number>();
	for (const { recordId } of read)
		if (recordId !== null) count.set(recordId, (count.get(recordId) ?? 0) + 1);
	for (const entry of read) {
		if (entry.recordId !== null && count.get(entry.recordId) === 1)
			entry.record.id = entry.recordId;
	}
	return read.map(({ path, record }) => ({ path, record }));
}

function dataOf(read: SourceRead): Readonly<Record<string, unknown>> | null {
	return read.kind === "read" && read.source.ok ? read.source.data : null;
}
