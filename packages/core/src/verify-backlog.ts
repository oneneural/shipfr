import type {
	BacklogImportCheck,
	ImportBacklogInput,
	ImportCheckCount,
	ImportDifference,
	ImportRecordKind,
	Outcome,
	ProjectDetail,
} from "@shipfr/contracts";
import { backlogMarkers, restoreBacklogBody } from "@shipfr/markdown";
import { readOrigin } from "./apply-backlog.ts";
import { KEPT_SETTINGS, mappedPriority } from "./backlog-plan.ts";
import { collectDocuments, readDocumentFile, resolveMounts } from "./docs.ts";
import { readBacklogSource } from "./import-backlog.ts";
import { ISSUES_FOLDER } from "./issue-view.ts";
import { nameUid } from "./name-uid.ts";
import { failure, success } from "./outcome.ts";
import type { BacklogReader, ContentReader } from "./ports.ts";
import { readWorkflow } from "./workflow.ts";
import { checkProjectReadable } from "./writable.ts";

/**
 * The Backlog.md import's check (`shipfr import backlog <folder> --verify`, ADR 0017): reads the source and the
 * project, maps every imported record back to Backlog.md form and compares it with its source record, every
 * frontmatter value and every body byte. Writes nothing. Any difference is `import.differences`, with the check in
 * `details.report`.
 */

interface VerifyReaders {
	readonly content: ContentReader;
	readonly backlog: BacklogReader;
}

/** An imported file as read: where it is, its frontmatter and its body. */
interface Imported {
	readonly path: string;
	readonly data: Readonly<Record<string, unknown>>;
	readonly body: string;
}

/** The keys a list holds in Backlog.md: absent and empty are the same, and one string is a list of one. */
const LIST_KEYS = new Set([
	"assignee",
	"labels",
	"dependencies",
	"references",
	"documentation",
	"modified_files",
]);

/** What an imported issue may hold besides `extensions`: anything else was added after the import. */
const ISSUE_KEYS = new Set([
	"schema_version",
	"uid",
	"id",
	"project_uid",
	"title",
	"status",
	"created_at",
	"type",
	"priority",
	"assignee",
	"labels",
	"parent_uid",
	"milestone_uid",
	"blocked_by",
	"documents",
	"extensions",
]);
const MILESTONE_KEYS = new Set([
	"schema_version",
	"uid",
	"id",
	"project_uid",
	"title",
	"status",
	"extensions",
]);
/** The extension keys the reverse mapping reads itself; every other one is a Backlog.md key kept verbatim. */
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
const KINDS: readonly ImportRecordKind[] = [
	"task",
	"archived_task",
	"draft",
	"milestone",
	"archived_milestone",
	"document",
	"decision",
];

export async function verifyBacklogImport(
	readers: VerifyReaders,
	project: ProjectDetail,
	input: Omit<ImportBacklogInput, "scope">,
	cwd: string,
): Promise<Outcome<BacklogImportCheck>> {
	const readable = checkProjectReadable(project);
	if (!readable.ok) return readable;
	const source = await readBacklogSource(readers.backlog, input, cwd);
	if (!source.ok) return source;
	const { read, config, records, problems } = source.value;
	const { content } = readers;
	const differences: ImportDifference[] = [];
	const differ = (difference: ImportDifference): void => {
		differences.push(difference);
	};

	// A source file that can't be read as a record was never imported: it is a difference of its own.
	for (const problem of problems) {
		if (problem.kind === "config") continue;
		differ({
			kind: problem.kind,
			record: problem.record,
			source: problem.path,
			path: null,
			field: "record",
			expected: null,
			actual: null,
			message: `${problem.path} can't be read as a Backlog.md record, so nothing of it was imported.`,
		});
	}

	// The origin and the settings the descriptor records.
	const descriptor = await content.readDescriptor(project.path);
	const { origin } = readOrigin(descriptor);
	const originDiff = (field: string, expected: unknown, actual: unknown, message: string): void =>
		differ({
			kind: "origin",
			record: null,
			source: null,
			path: ".shipfr/project.md",
			field,
			expected,
			actual,
			message,
		});
	if (origin === null) {
		originDiff("import", "an import", null, "The project records no import from Backlog.md.");
	} else {
		if (origin.completed_at === null) {
			originDiff(
				"completed_at",
				"a time",
				null,
				`The import started at ${origin.started_at} never finished; run --apply again to resume it.`,
			);
		}
		if (origin.source_revision !== read.revision) {
			originDiff(
				"source_revision",
				read.revision,
				origin.source_revision,
				"The source changed since it was imported.",
			);
		}
	}
	const descriptorData =
		descriptor.kind === "read" && descriptor.source.ok ? descriptor.source.data : {};
	const keptConfig = objectAt(descriptorData, ["extensions", "backlog", "config"]);
	for (const key of KEPT_SETTINGS) {
		const expected = emptyAsAbsent(config.data[key]);
		const actual = emptyAsAbsent(keptConfig[key]);
		if (!same(expected, actual)) {
			differ({
				kind: "config",
				record: null,
				source: read.config,
				path: ".shipfr/project.md",
				field: key,
				expected: expected ?? null,
				actual: actual ?? null,
				message: `${read.config.slice(read.config.lastIndexOf("/") + 1)}'s ${key} is not what extensions.backlog.config.${key} holds.`,
			});
		}
	}

	// The project's records: issues and milestones by UID, documents by record ID.
	const issues = await readFolder(content, project.path, "issues");
	const milestones = await readFolder(content, project.path, "milestones");
	const issueByUid = byUid(issues);
	const milestoneByUid = byUid(milestones);
	const documents = await readDocuments(content, project);
	const workflow = await readWorkflow(content, project);
	const labelOf = new Map((workflow.definition?.states ?? []).map((s) => [s.slug, s.label]));
	const backlogIdOf = (file: Imported | undefined): string | null =>
		file === undefined ? null : (str(extensionOf(file.data).id) ?? str(file.data.id));

	const compared = new Map<ImportRecordKind, { compared: number; differing: Set<string> }>();
	const count = (kind: ImportRecordKind, path: string, differs: boolean): void => {
		const now = compared.get(kind) ?? { compared: 0, differing: new Set<string>() };
		now.compared += 1;
		if (differs) now.differing.add(path);
		compared.set(kind, now);
	};
	const matched = new Set<string>();

	for (const record of records) {
		const before = differences.length;
		const at = (
			field: string,
			expected: unknown,
			actual: unknown,
			path: string | null,
			message: string,
			line?: number,
		): void =>
			differ({
				kind: record.kind,
				record: record.id,
				source: record.path,
				path,
				field,
				expected: expected ?? null,
				actual: actual ?? null,
				message,
				...(line === undefined ? {} : { line }),
			});
		const isTask =
			record.kind === "task" || record.kind === "archived_task" || record.kind === "draft";
		const isMilestone = record.kind === "milestone" || record.kind === "archived_milestone";
		let imported: Imported | undefined;
		if (isTask || isMilestone) {
			const uid = nameUid(project.uid, `${isTask ? "task" : "milestone"}:${record.id}`);
			imported = (isTask ? issueByUid : milestoneByUid).get(uid);
		} else {
			const found = documents.get(record.id) ?? [];
			const mount = record.kind === "document" ? "docs" : "decisions";
			imported = found.find((d) => d.mount === mount) ?? found[0];
			if (found.length > 1) {
				at(
					"record",
					record.id,
					found.map((d) => d.path),
					null,
					`More than one document of the project has the record ID ${record.id}.`,
				);
			}
		}
		if (imported === undefined) {
			at("record", record.id, null, null, `${record.id} has no imported record in the project.`);
			count(record.kind, record.path, true);
			continue;
		}
		matched.add(imported.path);

		// The frontmatter, mapped back.
		const back = isTask
			? taskBack(imported, labelOf, issueByUid, milestoneByUid, backlogIdOf)
			: isMilestone
				? milestoneBack(imported)
				: documentBack(imported);
		for (const key of unique([...Object.keys(record.data), ...Object.keys(back.data)])) {
			const expected = normalise(key, record.data[key]);
			const actual = normalise(key, back.data[key]);
			if (!same(expected, actual)) {
				at(
					key,
					expected,
					actual,
					imported.path,
					`${key} maps back to another value than the source's.`,
				);
			}
		}
		for (const key of back.extra) {
			at(
				key,
				null,
				imported.data[key],
				imported.path,
				`${key} is not part of what the import wrote.`,
			);
		}
		// The folder the record came from: archived, draft, or neither.
		if (back.kind !== record.kind || back.archived !== record.archived) {
			at(
				"folder",
				folderName(record.kind, record.archived),
				folderName(back.kind, back.archived),
				imported.path,
				"The imported record says it came from another folder.",
			);
		}
		if (record.kind === "document") {
			const below = record.path.slice("docs/".length).split("/").slice(0, -1).join("/");
			const where = imported.path.split("/").slice(1, -1).join("/");
			if (below !== where)
				at("folder", below, where, imported.path, "The document is in another folder of docs.");
		}

		// The body: the marker lines put back where the source had them, every other byte compared.
		const body =
			isTask || record.kind === "decision"
				? restoreBacklogBody(imported.body, backlogMarkers(record.body), {
						demote: isTask,
						downTwo: stringsOf(extensionOf(imported.data).headings_down_two),
					})
				: imported.body;
		if (body !== record.body) {
			const line = firstDifference(record.body, body);
			at(
				"body",
				lineOf(record.body, line),
				lineOf(body, line),
				imported.path,
				`The body differs from the source's from line ${line}.`,
				line,
			);
		}
		count(record.kind, record.path, differences.length > before);
	}

	// Records the project holds that no source record accounts for.
	const extra = (path: string, kind: ImportRecordKind, id: string | null, what: string): void =>
		differ({
			kind,
			record: id,
			source: null,
			path,
			field: "record",
			expected: null,
			actual: id,
			message: what,
		});
	for (const file of issues) {
		if (!matched.has(file.path))
			extra(
				file.path,
				"task",
				str(file.data.id),
				`${file.path} is an issue the source doesn't have.`,
			);
	}
	for (const file of milestones) {
		if (!matched.has(file.path)) {
			extra(
				file.path,
				"milestone",
				str(file.data.id),
				`${file.path} is a milestone the source doesn't have.`,
			);
		}
	}
	for (const [id, found] of documents) {
		const kind = id.startsWith("decision-")
			? "decision"
			: id.startsWith("doc-")
				? "document"
				: null;
		if (kind === null) continue;
		for (const file of found) {
			if (!matched.has(file.path))
				extra(file.path, kind, id, `${file.path} is a ${kind} the source doesn't have.`);
		}
	}

	const counts: ImportCheckCount[] = KINDS.map((kind) => ({
		kind,
		compared: compared.get(kind)?.compared ?? 0,
		differing: compared.get(kind)?.differing.size ?? 0,
	}));
	const check: BacklogImportCheck = {
		mode: "verify",
		project: { uid: project.uid, key: project.key, name: project.name, path: project.path },
		source: { folder: read.folder, revision: read.revision, files: read.files.length },
		origin,
		counts,
		differences,
		equal: differences.length === 0,
	};
	if (differences.length > 0) {
		return failure(
			"import.differences",
			`${differences.length} ${differences.length === 1 ? "difference" : "differences"} between the source and what the import made of it.`,
			{
				hint: "Each difference names the record, the field and both values. Edits made after the import show here too.",
				details: { report: check },
			},
		);
	}
	return success(check);
}

/** A record mapped back: its Backlog.md frontmatter, its folder, and ShipFR keys the import never writes. */
interface Back {
	readonly data: Record<string, unknown>;
	readonly kind: ImportRecordKind;
	readonly archived: boolean;
	readonly extra: readonly string[];
}

function taskBack(
	file: Imported,
	labelOf: ReadonlyMap<string, string>,
	issueByUid: ReadonlyMap<string, Imported>,
	milestoneByUid: ReadonlyMap<string, Imported>,
	backlogIdOf: (file: Imported | undefined) => string | null,
): Back {
	const { data } = file;
	const ext = extensionOf(data);
	const out: Record<string, unknown> = {};
	out.id = ext.id ?? data.id;
	out.title = data.title;
	out.status = ext.status ?? labelOf.get(String(data.status)) ?? data.status;
	out.assignee = ext.assignee ?? (data.assignee === undefined ? [] : [data.assignee]);
	out.created_date = ext.created_date ?? data.created_at;
	if (ext.updated_date !== undefined) out.updated_date = ext.updated_date;
	out.labels = data.labels ?? [];
	// A priority written otherwise (MoSCoW's, SHIP-290) is kept as written, and maps back while `priority` is still
	// what the import made of it (Later: none); a priority changed since shows as it is now.
	const keptPriority = typeof ext.priority === "string" ? ext.priority : undefined;
	const priority =
		keptPriority !== undefined && mappedPriority(keptPriority) === (data.priority ?? null)
			? keptPriority
			: data.priority;
	if (priority !== undefined) out.priority = priority;
	if (data.type !== undefined) out.type = data.type;
	const milestone =
		typeof data.milestone_uid === "string" ? milestoneByUid.get(data.milestone_uid) : undefined;
	const milestoneId = ext.milestone ?? backlogIdOf(milestone) ?? data.milestone_uid;
	if (milestoneId !== undefined && milestoneId !== null) out.milestone = milestoneId;
	const parent = typeof data.parent_uid === "string" ? issueByUid.get(data.parent_uid) : undefined;
	const parentId = ext.parent_task_id ?? backlogIdOf(parent) ?? data.parent_uid;
	if (parentId !== undefined && parentId !== null) out.parent_task_id = parentId;
	out.dependencies =
		ext.dependencies ??
		(Array.isArray(data.blocked_by)
			? data.blocked_by.map((uid) => backlogIdOf(issueByUid.get(String(uid))) ?? uid)
			: []);
	out.documentation = ext.documentation ?? [];
	out.references = ext.references ?? [];
	if (ext.modified_files !== undefined) out.modified_files = ext.modified_files;
	if (ext.ordinal !== undefined) out.ordinal = ext.ordinal;
	for (const [key, value] of Object.entries(ext)) {
		if (!TASK_EXTENSION_KEYS.has(key)) out[key] = value;
	}
	const archived = ext.archived === true;
	const draft = ext.draft === true;
	return {
		data: out,
		kind: draft ? "draft" : archived ? "archived_task" : "task",
		archived,
		extra: Object.keys(data).filter((key) => !ISSUE_KEYS.has(key)),
	};
}

function milestoneBack(file: Imported): Back {
	const { data } = file;
	const ext = extensionOf(data);
	const archived = ext.archived === true;
	const out: Record<string, unknown> = { id: ext.id ?? data.id, title: data.title };
	for (const [key, value] of Object.entries(ext)) {
		if (key !== "id" && key !== "archived") out[key] = value;
	}
	const extra = Object.keys(data).filter((key) => !MILESTONE_KEYS.has(key));
	// A milestone imports open (archived: done); a person closing it is an edit since the import.
	if (data.status !== (archived ? "done" : "open")) extra.push("status");
	return { data: out, kind: archived ? "archived_milestone" : "milestone", archived, extra };
}

function documentBack(file: Imported): Back {
	const { data } = file;
	const ext = extensionOf(data);
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(data)) {
		if (key !== "extensions") out[key] = value;
	}
	for (const [key, value] of Object.entries(ext)) out[key] = value;
	const decision = typeof data.id === "string" && data.id.startsWith("decision-");
	return { data: out, kind: decision ? "decision" : "document", archived: false, extra: [] };
}

/** Every `.md` file of `.shipfr/issues/` or `.shipfr/milestones/` that reads, with its frontmatter and body. */
async function readFolder(
	content: ContentReader,
	root: string,
	folder: "issues" | "milestones",
): Promise<Imported[]> {
	const listing =
		folder === "issues"
			? await content.listIssueFiles(root)
			: await content.listMilestoneFiles(root);
	if (listing.kind !== "read") return [];
	const files: Imported[] = [];
	for (const name of listing.names) {
		const read =
			folder === "issues"
				? await content.readIssueFile(root, name)
				: await content.readMilestoneFile(root, name);
		if (read.kind !== "read" || !read.source.ok) continue;
		files.push({
			path: `${folder === "issues" ? ISSUES_FOLDER : ".shipfr/milestones"}/${name}`,
			data: read.source.data,
			body: read.source.body,
		});
	}
	return files;
}

/** The project's documents with a record ID, by that ID, each with its mount. */
async function readDocuments(
	content: ContentReader,
	project: ProjectDetail,
): Promise<Map<string, (Imported & { mount: string })[]>> {
	const { owner } = await collectDocuments(content, project, await resolveMounts(content, project));
	const byId = new Map<string, (Imported & { mount: string })[]>();
	for (const [path, { mount, file }] of owner) {
		const read = await readDocumentFile(content, project, mount.mount, file);
		if (read.kind !== "read" || read.document.frontmatter === null) continue;
		const id = read.document.frontmatter.id;
		if (typeof id !== "string") continue;
		byId.set(id, [
			...(byId.get(id) ?? []),
			{ path, mount: mount.mount.key, data: read.document.frontmatter, body: read.document.body },
		]);
	}
	return byId;
}

function byUid(files: readonly Imported[]): Map<string, Imported> {
	return new Map(files.flatMap((f) => (typeof f.data.uid === "string" ? [[f.data.uid, f]] : [])));
}

/** The strings of a list; anything else holds none. */
function stringsOf(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];
}

function extensionOf(data: Readonly<Record<string, unknown>>): Record<string, unknown> {
	return objectAt(data, ["extensions", "backlog"]);
}

function objectAt(
	data: Readonly<Record<string, unknown>>,
	path: readonly string[],
): Record<string, unknown> {
	let at: unknown = data;
	for (const key of path) {
		at =
			typeof at === "object" && at !== null && !Array.isArray(at)
				? (at as Record<string, unknown>)[key]
				: undefined;
	}
	return typeof at === "object" && at !== null && !Array.isArray(at)
		? (at as Record<string, unknown>)
		: {};
}

/** A Backlog.md value as compared: lists absent or empty are the same, and one string is a list of one. */
function normalise(key: string, value: unknown): unknown {
	if (!LIST_KEYS.has(key)) return value;
	if (value === undefined || value === null) return [];
	if (typeof value === "string") return value.trim() === "" ? [] : [value];
	return value;
}

function emptyAsAbsent(value: unknown): unknown {
	return value === null || (Array.isArray(value) && value.length === 0) ? undefined : value;
}

function str(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}

function unique(values: readonly string[]): string[] {
	return [...new Set(values)];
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
function firstDifference(a: string, b: string): number {
	const left = a.split("\n");
	const right = b.split("\n");
	let i = 0;
	while (i < left.length && i < right.length && left[i] === right[i]) i += 1;
	return i + 1;
}

function lineOf(text: string, line: number): string | null {
	return text.split("\n")[line - 1] ?? null;
}

/** Equal as frontmatter data: the same scalars, lists in the same order, mappings with the same keys and values. */
function same(a: unknown, b: unknown): boolean {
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
