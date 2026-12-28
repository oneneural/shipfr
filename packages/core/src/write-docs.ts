import {
	type ChangedDocument,
	type CreateDocInput,
	DECISION_STATUSES,
	type DocMount,
	type DocumentDetail,
	type DocWriteResult,
	type Outcome,
	type ProjectDetail,
	type ShipfrError,
	type UpdateDocInput,
} from "@shipfr/contracts";
import { checkActor } from "./archive-project.ts";
import { slugOf } from "./create-issue.ts";
import {
	checkPathForm,
	isMarkdownName,
	isWithin,
	joinPath,
	relativeTo,
	windowsMadeProblem,
} from "./doc-paths.ts";
import {
	bodyRevision,
	findDocument,
	findDocumentOrRecord,
	readRecords,
	refusedDocument,
} from "./docs.ts";
import { parseExpectedRevision, short } from "./edit-issue.ts";
import { publish } from "./events.ts";
import { exclusionsOf, isDefaultExcluded } from "./exclusions.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { refOf } from "./issues.ts";
import { interrupted, isDocumentWrite, journaledWrite } from "./journal.ts";
import { limitExceeded, limitsOf } from "./limits.ts";
import { failure, success } from "./outcome.ts";
import type {
	Clock,
	ContentReader,
	ContentStore,
	DocumentEdit,
	DocumentFolderProblem,
	EventSink,
	GitReader,
	LimitsSource,
	NewIssueField,
	ProjectLocks,
	Registry,
	RuntimeStore,
} from "./ports.ts";
import { entryOf, viewProject } from "./project-view.ts";
import {
	isDocumentType,
	isRecordDate,
	isRecordStatus,
	isSeries,
	isSupersededBy,
	numberInName,
	parseRecordId,
} from "./record-ids.ts";
import { decorate, withWriteLock } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";

export interface DocWritePorts {
	readonly content: ContentStore;
	readonly registry: Registry;
	readonly git: GitReader;
	readonly locks: ProjectLocks;
	readonly clock: Clock;
	readonly runtime: RuntimeStore;
	readonly events?: EventSink;
	readonly limits?: LimitsSource;
}

// Control characters and the Unicode line and paragraph separators: never in a frontmatter value ShipFR writes.
const UNSAFE_VALUE = /[\p{Cc}\u2028\u2029]/u;
const encoder = new TextEncoder();

/**
 * Creates a document inside a writable mount (ADR 0017), never over anything: under the project lock, the branch
 * gate and the write journal, as `issue create` is. With `series`, `path` is a folder and the record is numbered under
 * the lock: one more than the highest number of the series in any document's `id` or file name in the project, as
 * `<folder>/<series>-<n>-<slug>.md` with frontmatter `id`, `title`, `date` (today) and `status`.
 */
export async function createDoc(
	ports: DocWritePorts,
	project: ProjectDetail,
	input: Omit<CreateDocInput, "scope">,
): Promise<Outcome<DocWriteResult>> {
	const checked = checkCreate(input, limitsOf(ports).document_bytes);
	if (!checked.ok) return checked;
	const values = checked.value;
	const actor = checkActor(input.actor);
	if (!actor.ok) return actor;
	const idempotency = parseIdempotencyKey(input.idempotency_key);
	if (!idempotency.ok) return idempotency;
	// Who asks is not what is asked: a repeat by someone else with the same key still matches.
	const { idempotency_key: _key, actor: _actor, ...submitted } = input;
	const keyed =
		idempotency.value === null
			? null
			: {
					key: idempotency.value,
					operation: "doc.create" as const,
					projectUid: project.uid,
					input: { ...submitted, idempotency_key: idempotency.value },
				};

	return withWriteLock(ports, project, async (gate) => {
		const written = await journaledWrite<DocWriteResult>(
			ports,
			project,
			"doc.create",
			keyed,
			async (session) => {
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				let path = values.path;
				let fields: NewIssueField[] | null = null;
				let body = values.body;
				if (values.record !== null) {
					const { series, title, status } = values.record;
					const records = await readRecords(ports.content, current);
					let highest = 0;
					for (const id of records.ids.keys()) {
						const record = parseRecordId(id);
						if (record?.series === series) highest = Math.max(highest, record.number);
					}
					for (const listed of records.paths) {
						const number = numberInName(listed.slice(listed.lastIndexOf("/") + 1), series);
						if (number !== null) highest = Math.max(highest, number);
					}
					const id = `${series}-${highest + 1}`;
					const slug = slugOf(title);
					path = joinPath(values.path, slug === "" ? `${id}.md` : `${id}-${slug}.md`);
					fields = [
						{ key: "id", value: id },
						{ key: "title", value: title, quote: true },
						{ key: "date", value: ports.clock.now().toISOString().slice(0, 10), quote: true },
						{ key: "status", value: status },
					];
					body = body === "" ? "" : `\n${body}`;
				}
				const place = await documentPlace(ports.content, current, path);
				if (!place.ok) return place;
				const mount = place.value;
				const blocks = session.blocked.filter(
					(entry) => isDocumentWrite(entry) && entry.file === path,
				);
				if (blocks[0] !== undefined) {
					return interrupted(path, path, blocks[0].currentRevision, blocks[0]);
				}
				const write = await ports.content.createDocument(
					current.path,
					{ mount: mount.path, path },
					{ fields, body },
					session.attempt({ issueUid: null, issueId: null, expectedRevision: null }),
				);
				switch (write.kind) {
					case "created": {
						session.wrote();
						return answer(
							ports,
							current,
							mount,
							path,
							"created",
							null,
							write.revision,
							actor.value,
						);
					}
					case "exists":
						return failure(
							"conflict.document_exists",
							`${path} already exists in ${shownOf(current)}, so nothing was written.`,
							{
								hint: "Choose another path, or change the document with `shipfr doc update`.",
								details: { path },
							},
						);
					case "too_large":
						return tooLarge(path, write.size, write.max);
					case "refused":
						return { ok: false, error: refusedFolder(path, mount, write.reason) };
				}
			},
		);
		return decorate(written, gate.value, undefined);
	});
}

/**
 * Updates a document (ADR 0017): replaces its body, keeping its frontmatter byte for byte, and sets or clears `title`,
 * `status`, `date`, `superseded_by`, `type`, `owner`, a review (`reviewed_at` and `reviewed_revision`) and `archived_at` (ADR 0027),
 * one value splice each, giving a document with no frontmatter a new block when only lifecycle keys are set; or replaces its whole text with `source`, as typed, its
 * byte order mark and the line endings of the lines it leaves alone kept (SHIP-305.5). Only if the document still has
 * the revision the caller read: a change since, by ShipFR or anything else, is `conflict.stale_revision`, and nothing
 * is written.
 */
export async function updateDoc(
	ports: DocWritePorts,
	project: ProjectDetail,
	input: Omit<UpdateDocInput, "scope">,
): Promise<Outcome<DocWriteResult>> {
	if (typeof input.path !== "string" || input.path === "") {
		return invalid("Name the document to update by its path or record ID.", "path", {
			path: input.path ?? null,
		});
	}
	if (input.expected_revision === undefined) {
		return failure("invalid_input", "An update needs the revision you read.", {
			hint: "Show the document with `shipfr doc show`, and pass its revision as `expected_revision`.",
			details: { field: "expected_revision" },
		});
	}
	const expected = parseExpectedRevision(input.expected_revision);
	if (!expected.ok) return expected;
	const changes = checkUpdate(input, limitsOf(ports).document_bytes);
	if (!changes.ok) return changes;
	const actor = checkActor(input.actor);
	if (!actor.ok) return actor;
	const idempotency = parseIdempotencyKey(input.idempotency_key);
	if (!idempotency.ok) return idempotency;
	const { idempotency_key: _key, actor: _actor, ...submitted } = input;
	const keyed =
		idempotency.value === null
			? null
			: {
					key: idempotency.value,
					operation: "doc.update" as const,
					projectUid: project.uid,
					input: { ...submitted, idempotency_key: idempotency.value },
				};
	const wanted = expected.value ?? "";

	return withWriteLock(ports, project, async (gate) => {
		const written = await journaledWrite<DocWriteResult>(
			ports,
			project,
			"doc.update",
			keyed,
			async (session) => {
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const found = await findDocumentOrRecord(ports.content, current, input.path);
				if (found.kind === "refused") return refusedDocument(current, input.path, found);
				const { document, mount } = found;
				if (mount.editable === false) return readOnly(document.path, mount);
				const revision = document.revision;
				// A write to it that stopped mid-way and found it changed: go on only from the file as it is now.
				const blocks = session.blocked.filter(
					(entry) => isDocumentWrite(entry) && entry.file === document.path,
				);
				const block = blocks[0];
				if (block !== undefined) {
					if (!revision.startsWith(wanted)) {
						return interrupted(document.path, document.path, revision, block);
					}
					for (const entry of blocks) await ports.runtime.dropWrite(entry.id);
				}
				if (!revision.startsWith(wanted)) return stale(document.path, wanted, revision);
				const series = document.id === null ? null : (parseRecordId(document.id)?.series ?? null);
				if (
					changes.value.status !== undefined &&
					changes.value.status !== null &&
					series !== null &&
					!isRecordStatus(series, changes.value.status)
				) {
					return invalid(
						`${JSON.stringify(changes.value.status)} is not a ${series} status: use ${DECISION_STATUSES.join(", ")}.`,
						"status",
						{ status: changes.value.status },
					);
				}
				const fields = fieldsOf(
					changes.value,
					ports.clock.now(),
					document.body,
					document.archived_at,
				);
				// Archiving an archived document leaves nothing to write.
				if (
					fields.length === 0 &&
					changes.value.body === undefined &&
					changes.value.source === undefined
				) {
					return success({
						project: refOf(current),
						change: "unchanged",
						document,
						previous_revision: revision,
					});
				}
				const edit: DocumentEdit = {
					fields,
					...(changes.value.body === undefined ? {} : { body: changes.value.body }),
					...(changes.value.source === undefined ? {} : { source: changes.value.source }),
					expectedRevision: revision,
					...(fields.every((field) => field.value === null || LIFECYCLE_KEYS.has(field.key))
						? { insertFrontmatter: true }
						: {}),
				};
				const write = await ports.content.editDocument(
					current.path,
					{ mount: mount.path, path: document.path },
					edit,
					session.attempt({ issueUid: null, issueId: null, expectedRevision: revision }),
				);
				switch (write.kind) {
					case "written":
						session.wrote();
						return answer(
							ports,
							current,
							mount,
							document.path,
							"updated",
							revision,
							write.revision,
							actor.value,
						);
					case "unchanged":
						return success({
							project: refOf(current),
							change: "unchanged",
							document,
							previous_revision: revision,
						});
					case "stale":
						return stale(document.path, wanted, write.currentRevision);
					case "too_large":
						return tooLarge(document.path, write.size, write.max);
					case "missing":
						return failure(
							"not_found.document",
							`${document.path} was removed or moved while ShipFR was editing it; nothing was written.`,
							{ details: { path: document.path, reason: "missing" } },
						);
					case "refused":
						return failure(
							"edit.refused",
							`${document.path} has no frontmatter ShipFR can edit key by key, so it was not edited.`,
							{
								hint: "ShipFR adds a frontmatter only for lifecycle keys (status, type, owner, superseded_by, a review, archived_at) and never fixes one: edit it by hand, or replace only the body.",
								details: { path: document.path, diagnostics: write.diagnostics },
							},
						);
				}
			},
		);
		return decorate(written, gate.value, undefined);
	});
}

/** Reads a document ShipFR just wrote back as `doc show` does, publishes its change, and answers the write. */
export async function answer(
	ports: DocWritePorts,
	project: ProjectDetail,
	mount: DocMount,
	path: string,
	change: "created" | "updated",
	previous: string | null,
	revision: string,
	actor: string | null,
): Promise<Outcome<DocWriteResult>> {
	const document: ChangedDocument = { path, mount: mount.key, previous_path: null };
	publish(ports.events, {
		kind: "document.changed",
		origin: "shipfr",
		project: { uid: project.uid, key: project.key, path: project.path },
		issue: null,
		document,
		revision,
		fields: null,
		...(actor === null ? {} : { actor }),
	});
	const read = await readBack(ports.content, project, path);
	if (!read.ok) return read;
	return success({
		project: refOf(project),
		change,
		document: read.value,
		previous_revision: previous,
	});
}

/** A document as `doc show` reads it, after a write; `not_found.document` when something took it away meanwhile. */
async function readBack(
	content: ContentStore,
	project: ProjectDetail,
	path: string,
): Promise<Outcome<DocumentDetail>> {
	const found = await findDocument(content, project, path);
	if (found.kind === "refused") {
		return failure(
			"not_found.document",
			`${path} was written, then changed or removed before ShipFR could read it back.`,
			{ details: { path, reason: found.reason } },
		);
	}
	return success(found.document);
}

/** What a create was asked for, checked. */
interface CreateValues {
	/** The new document's path, or a new record's folder. */
	readonly path: string;
	readonly body: string;
	readonly record: {
		readonly series: string;
		readonly title: string;
		readonly status: string;
	} | null;
}

function checkCreate(input: Omit<CreateDocInput, "scope">, max: number): Outcome<CreateValues> {
	const series = input.series;
	const record = series !== undefined;
	const named = record ? recordFolder(input.path) : newDocumentPath(input.path);
	if (!named.ok) return named;
	const path = named.value;
	const body = input.body ?? "";
	if (typeof body !== "string" || body.includes("\0")) {
		return invalid("The text must not contain a NUL character.", "body", {});
	}
	if (encoder.encode(body).length > max) return tooLarge(path, encoder.encode(body).length, max);
	if (!record) {
		if (input.title !== undefined || input.status !== undefined) {
			return invalid(
				"A title or a status is given only with a series, for a new record.",
				input.title !== undefined ? "title" : "status",
				{ hint: "Pass `--series` with them, or put the frontmatter in the text." },
			);
		}
		return success({ path, body, record: null });
	}
	if (!isSeries(series)) {
		return invalid(`${JSON.stringify(series)} is not a series.`, "series", {
			hint: "A series is a lowercase letter, then lowercase letters and digits, such as `decision` or `doc`.",
			series,
		});
	}
	if (isMarkdownName(path)) {
		return invalid(
			`With a series, ${path} must be a folder: ShipFR names the new record's file.`,
			"path_form",
			{ hint: "Give the folder, such as `decisions`.", path },
		);
	}
	const title = input.title?.trim();
	if (title === undefined || title === "" || UNSAFE_VALUE.test(title)) {
		return invalid(
			"A new record needs a title: one line, without control characters.",
			"title",
			{},
		);
	}
	const status = input.status ?? (series === "decision" ? "proposed" : undefined);
	if (status !== undefined && (!isRecordStatus(series, status) || UNSAFE_VALUE.test(status))) {
		return invalid(
			series === "decision"
				? `${JSON.stringify(status)} is not a decision status: use ${DECISION_STATUSES.join(", ")}.`
				: "A status is one line.",
			"status",
			{ status },
		);
	}
	if (status === undefined) {
		return invalid("A new record needs a status: pass one.", "status", {});
	}
	return success({ path, body, record: { series, title, status: status.trim() } });
}

/** The changes an update asks for, checked. */
interface UpdateValues {
	readonly body?: string;
	readonly source?: string;
	readonly title?: string | null;
	readonly status?: string | null;
	readonly date?: string | null;
	readonly superseded_by?: string | null;
	readonly type?: string | null;
	readonly owner?: string | null;
	/** True records a review of the body as it is; false clears it. */
	readonly review?: boolean;
	/** True archives the document today; false clears it. */
	readonly archived?: boolean;
}

/** The keys a document's lifecycle has (ADR 0027): setting only these gives a document with no frontmatter a new block. */
const LIFECYCLE_KEYS: ReadonlySet<string> = new Set([
	"status",
	"type",
	"owner",
	"superseded_by",
	"reviewed_at",
	"reviewed_revision",
	"archived_at",
]);

function checkUpdate(input: Omit<UpdateDocInput, "scope">, max: number): Outcome<UpdateValues> {
	const { body, title, status, date, superseded_by, type, owner, review, archived } = input;
	if (input.source !== undefined) return checkSource(input, max);
	if (
		body === undefined &&
		title === undefined &&
		status === undefined &&
		date === undefined &&
		superseded_by === undefined &&
		type === undefined &&
		owner === undefined &&
		review === undefined &&
		archived === undefined
	) {
		return invalid(
			"Give a new body, or a key to set or clear (title, status, date, superseded_by, type, owner, review, archived).",
			"empty",
			{},
		);
	}
	if (review !== undefined && typeof review !== "boolean") {
		return invalid("`review` is true, to record a review, or false, to clear it.", "review", {});
	}
	if (archived !== undefined && typeof archived !== "boolean") {
		return invalid(
			"`archived` is true, to archive the document, or false, to unarchive it.",
			"archived",
			{},
		);
	}
	if (review === true && body !== undefined) {
		return invalid(
			"A review records the body as it is: save the body first, then record the review.",
			"review",
			{},
		);
	}
	if (body?.includes("\0")) {
		return invalid("The text must not contain a NUL character.", "body", {});
	}
	if (body !== undefined && encoder.encode(body).length > max) {
		return tooLarge(input.path, encoder.encode(body).length, max);
	}
	const line = (key: string, value: string | null | undefined): Outcome<never> | null =>
		value === undefined ||
		value === null ||
		(value === value.trim() && value !== "" && !UNSAFE_VALUE.test(value))
			? null
			: invalid(
					`\`${key}\` must be one line, without surrounding spaces or control characters.`,
					key,
					{},
				);
	for (const [key, value] of [
		["title", title],
		["status", status],
		["date", date],
		["superseded_by", superseded_by],
		["type", type],
		["owner", owner],
	] as const) {
		const problem = line(key, value);
		if (problem !== null) return problem;
	}
	if (typeof date === "string" && !isRecordDate(date)) {
		return invalid(
			`${JSON.stringify(date)} is neither a date (2026-12-03) nor a timestamp.`,
			"date",
			{
				date,
			},
		);
	}
	if (typeof superseded_by === "string" && !isSupersededBy(superseded_by)) {
		return invalid(
			`${JSON.stringify(superseded_by)} is neither a record ID such as decision-42 nor a document path from the project root.`,
			"superseded_by",
			{
				superseded_by,
			},
		);
	}
	if (typeof type === "string" && !isDocumentType(type)) {
		return invalid(
			`${JSON.stringify(type)} is not a document type: a lowercase slug such as spec, guide or runbook.`,
			"type",
			{ type },
		);
	}
	return success({
		...(body === undefined ? {} : { body }),
		...(title === undefined ? {} : { title }),
		...(status === undefined ? {} : { status }),
		...(date === undefined ? {} : { date }),
		...(superseded_by === undefined ? {} : { superseded_by }),
		...(type === undefined ? {} : { type }),
		...(owner === undefined ? {} : { owner }),
		...(review === undefined ? {} : { review }),
		...(archived === undefined ? {} : { archived }),
	});
}

/** A whole source (SHIP-305.5): text without a NUL, within the size limit, and nothing else to change with it. */
function checkSource(input: Omit<UpdateDocInput, "scope">, max: number): Outcome<UpdateValues> {
	const { source } = input;
	if (
		input.body !== undefined ||
		input.title !== undefined ||
		input.status !== undefined ||
		input.date !== undefined ||
		input.superseded_by !== undefined ||
		input.type !== undefined ||
		input.owner !== undefined ||
		input.review !== undefined ||
		input.archived !== undefined
	) {
		return invalid(
			"A whole source replaces the document alone: send it without a body or a key.",
			"source_with_others",
			{},
		);
	}
	if (typeof source !== "string" || source.includes("\0")) {
		return invalid("The source must be text without a NUL character.", "source", {});
	}
	const size = encoder.encode(source).length;
	if (size > max) return tooLarge(input.path, size, max);
	return success({ source });
}

/**
 * The frontmatter values an update splices, in the order a missing one is inserted. A review records today's date in
 * UTC, as a new record's `date`, and the revision of `body`, the body as it is now. An archive records today's date,
 * except on a document archived already (`archivedAt`), which keeps its day.
 */
function fieldsOf(
	values: UpdateValues,
	now: Date,
	body: string,
	archivedAt: string | null,
): DocumentEdit["fields"] {
	const fields: { key: string; value: string | null; quote?: boolean }[] = [];
	if (values.title !== undefined) fields.push({ key: "title", value: values.title, quote: true });
	if (values.date !== undefined) fields.push({ key: "date", value: values.date, quote: true });
	if (values.type !== undefined) fields.push({ key: "type", value: values.type });
	if (values.status !== undefined) fields.push({ key: "status", value: values.status });
	if (values.owner !== undefined) fields.push({ key: "owner", value: values.owner });
	if (values.superseded_by !== undefined) {
		fields.push({ key: "superseded_by", value: values.superseded_by });
	}
	if (values.review !== undefined) {
		const reviewed = values.review;
		fields.push({
			key: "reviewed_at",
			value: reviewed ? now.toISOString().slice(0, 10) : null,
			quote: true,
		});
		fields.push({ key: "reviewed_revision", value: reviewed ? bodyRevision(body) : null });
	}
	// Archiving an archived document keeps the day it was archived, so a repeat is `unchanged`.
	if (values.archived !== undefined && !(values.archived && archivedAt !== null)) {
		fields.push({
			key: "archived_at",
			value: values.archived ? now.toISOString().slice(0, 10) : null,
			quote: true,
		});
	}
	return fields;
}

/** What a path is asked for, in a refusal's words: `docs/a.md can't be created`. */
const CREATED = "can't be created";

/**
 * The most bytes a new document's file name may have: 255 is what file systems hold, less what the name it is written
 * under first adds.
 */
const FILE_NAME_MAX = 230;
const FOLDER_NAME_MAX = 255;

/**
 * The path a new document may have, in NFC, whatever the project: its form (ADR 0010), nothing hidden, a Markdown name
 * a disk holds. Every write that makes a document asks this and then `documentPlace`: a create, a rename and an import.
 */
export function newDocumentPath(given: string, asked: string = CREATED): Outcome<string> {
	const checked = visiblePath(given, asked, false);
	if (!checked.ok) return checked;
	const path = checked.value;
	if (!isMarkdownName(path)) {
		return invalid(`${path} ${asked}: it is not a .md or .markdown file.`, "not_markdown", {
			path,
		});
	}
	const segments = path.split("/");
	const long = segments.find(
		(segment, i) =>
			encoder.encode(segment).length >
			(i === segments.length - 1 ? FILE_NAME_MAX : FOLDER_NAME_MAX),
	);
	if (long !== undefined) {
		return invalid(
			`${path} ${asked}: the name \`${long.slice(0, 40)}...\` is longer than a disk holds.`,
			"name_too_long",
			{ hint: `Choose a name of at most ${FILE_NAME_MAX} bytes.`, path },
		);
	}
	return success(path);
}

/** The folder a new record goes in: as a document's path, without a Markdown name. */
function recordFolder(given: string): Outcome<string> {
	return visiblePath(given, CREATED, true);
}

function visiblePath(given: string, asked: string, root: boolean): Outcome<string> {
	const form = checkPathForm(given, { root });
	if (!form.ok) {
		return invalid(`${JSON.stringify(given)} ${asked}: ${form.why}.`, "path_form", {
			hint: "Give the path relative to the project root, with `/` between folders.",
			path: given,
		});
	}
	if (isDefaultExcluded(form.path)) {
		return invalid(
			`${form.path} ${asked}: it is inside \`.shipfr\`, a hidden folder or \`node_modules\`.`,
			"excluded",
			{ path: form.path },
		);
	}
	return success(form.path);
}

/**
 * The mount of this project a new document at `path` (`newDocumentPath`) goes in, or why it can't: a name Windows
 * can't hold, of the file or of a folder the write would make (one already there keeps its name, ADR 0036), then
 * `writableMount`.
 */
export async function documentPlace(
	content: Pick<ContentReader, "folderExists">,
	project: ProjectDetail,
	path: string,
	asked: string = CREATED,
): Promise<Outcome<DocMount>> {
	const windows = await windowsMadeProblem(path, (folder) =>
		content.folderExists(project.path, folder),
	);
	if (windows !== null) return windowsRefusal(`${path} ${asked}`, windows, path);
	return writableMount(project, path);
}

/** Why the folders on a new document's way don't let it be made (`ContentReader.documentFolder`). */
export function refusedFolder(
	path: string,
	mount: DocMount,
	reason: DocumentFolderProblem,
): ShipfrError {
	const why =
		reason === "not_folder"
			? "a file stands where one of its folders must be"
			: reason === "outside_root"
				? "a folder on its way leads out of the project root through a symbolic link"
				: `a folder on its way leads out of its mount \`${mount.key}\` through a symbolic link`;
	return {
		code: "invalid_input",
		message: `${path} can't be created: ${why}.`,
		details: { reason, path },
	};
}

/**
 * The mount a new document at `path` goes in (ADR 0010's rule: the first mount that holds it and doesn't exclude it),
 * which must be writable; a file mount holds only its own path.
 */
export function writableMount(project: ProjectDetail, path: string): Outcome<DocMount> {
	const holding = project.documentation.filter((mount) => isWithin(mount.path, path));
	if (holding.length === 0) {
		const keys = project.documentation.map((mount) => `\`${mount.key}\` (${mount.path})`);
		return invalid(`${path} can't be created: no mount holds it.`, "outside_mount", {
			hint:
				keys.length === 0
					? "Nothing is mounted; mount a folder with `shipfr doc mount <path>`."
					: `ShipFR writes only inside a mount: ${keys.join(", ")}.`,
			path,
		});
	}
	const mount = holding.find((m) => !exclusionsOf(m.exclude).excludes(relativeTo(m.path, path)));
	if (mount === undefined) {
		return invalid(`${path} can't be created: its mount's exclusions leave it out.`, "excluded", {
			path,
		});
	}
	if (isMarkdownName(mount.path) && mount.path !== path) {
		return invalid(
			`${path} can't be created: its mount \`${mount.key}\` is one file.`,
			"outside_mount",
			{
				path,
			},
		);
	}
	if (mount.editable === false) return readOnly(path, mount);
	return success(mount);
}

export function readOnly<T>(path: string, mount: DocMount): Outcome<T> {
	return invalid(
		`${path} is in mount \`${mount.key}\`, which says \`editable: false\`, so ShipFR doesn't write it.`,
		"read_only",
		{
			hint: "Edit it by hand, or remove `editable: false` from the mount in .shipfr/project.md.",
			path,
			mount: mount.key,
		},
	);
}

export function stale<T>(path: string, expected: string, current: string): Outcome<T> {
	return failure(
		"conflict.stale_revision",
		`${path} changed since revision ${short(expected)}: it is now ${short(current)}. Nothing was written.`,
		{
			hint: `Run \`shipfr doc show ${path}\` to see the change, then try again with its revision.`,
			details: { path, expected_revision: expected, current_revision: current },
		},
	);
}

/** A document write over `limits.document_bytes` (ADR 0033): `limit.exceeded`, and nothing written. */
export function tooLarge<T>(path: string, size: number, max: number): Outcome<T> {
	return limitExceeded("document_bytes", max, size, path, path);
}

function shownOf(project: ProjectDetail): string {
	return project.key ?? project.path;
}

/**
 * A path a file or folder can't be made at, as Windows can't hold its name (ADR 0036): refused on every system, so the
 * project can be checked out on Windows.
 */
export function windowsRefusal<T>(
	what: string,
	problem: string,
	path: string,
	hint = "Choose another name: ShipFR makes no file or folder Windows can't hold, so the project opens on every system.",
): Outcome<T> {
	return invalid(`${what}: ${problem}.`, "windows_name", {
		hint,
		path,
	});
}

export function invalid<T>(
	message: string,
	reason: string,
	{ hint, ...details }: { readonly hint?: string } & Readonly<Record<string, unknown>>,
): Outcome<T> {
	return failure("invalid_input", message, {
		...(hint === undefined ? {} : { hint }),
		details: { reason, ...details },
	});
}
