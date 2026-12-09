import {
	type EditViewInput,
	FORMAT_VERSION,
	ISSUE_QUERY_FIELDS,
	ISSUE_SORT_KEYS,
	type IssueQuery,
	type IssueSortKey,
	type Outcome,
	type ProjectDetail,
	type RemoveViewInput,
	type SaveViewInput,
	type SortDirection,
	VIEW_FIELDS,
	VIEW_LAYOUTS,
	VIEWS_FOLDER,
	type ViewChange,
	type ViewDetail,
	type ViewEdit,
	type ViewLayout,
	type ViewQuery,
	type ViewRemove,
	type ViewSave,
} from "@shipfr/contracts";
import { wholeEntryProblem } from "@shipfr/markdown";
import { slugOf } from "./create-issue.ts";
import { parseExpectedRevision, short } from "./edit-issue.ts";
import { parseBody, text } from "./edit-values.ts";
import { publish } from "./events.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { checkIssueQuery, refOf } from "./issues.ts";
import { interrupted, isViewWrite, journaledWrite, type WriteSession } from "./journal.ts";
import { failure, success } from "./outcome.ts";
import { findRecord, nextRecordId, type RecordRef, recordNameId } from "./planning-records.ts";
import type {
	Clock,
	ContentStore,
	EventSink,
	FieldEdit,
	GitReader,
	IdGenerator,
	InterruptedWrite,
	NewIssueField,
	ProjectLocks,
	Registry,
	RuntimeStore,
} from "./ports.ts";
import { entryOf, viewProject } from "./project-view.ts";
import { revisionRequired, WHOLE_BODY } from "./revision-required.ts";
import { wholeSeconds } from "./time.ts";
import { createdView } from "./view-reads.ts";
import {
	loadViews,
	parseViewRef,
	unknownQueryEntries,
	VIEW,
	type ViewFile,
	viewDetailOf,
} from "./views.ts";
import { decorate, gateWrite } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";

interface ViewPorts {
	readonly content: ContentStore;
	readonly registry: Registry;
	readonly git: GitReader;
	readonly locks: ProjectLocks;
	readonly clock: Clock;
	readonly ids: IdGenerator;
	readonly runtime: RuntimeStore;
	readonly events?: EventSink;
}

/**
 * Says a view file was written or removed (ADR 0031): `project.edited` with `fields: ["views"]`, as an epic write is
 * said, so clients read the project's views again. The revision is the descriptor's, which a view write leaves alone.
 */
function publishViews(ports: ViewPorts, project: ProjectDetail): void {
	publish(ports.events, {
		kind: "project.edited",
		origin: "shipfr",
		project: { uid: project.uid, key: project.key, path: project.path },
		issue: null,
		revision: project.descriptor.revision,
		fields: ["views"],
	});
}

/** How often a name that appeared after the scan is numbered again before giving up. */
const ATTEMPTS = 3;

const LIST_FIELDS = ISSUE_QUERY_FIELDS.filter(
	(field) => field !== "blocked" && field !== "claimed",
);

/**
 * A query as given, checked as `issue list` checks its filters before reading any file, and kept as written: each
 * list field's values split at commas, trimmed, each once (case ignored), in the order given; a priority in
 * lowercase. Null when it filters nothing (absent, null or empty). A key that isn't a query field is `invalid_input`.
 */
function parseViewQuery(given: unknown, field = "query"): Outcome<ViewQuery | null> {
	if (given === undefined || given === null) return success(null);
	if (typeof given !== "object" || Array.isArray(given)) {
		return failure("invalid_input", "The query must be a mapping of issue query fields.", {
			details: { field },
		});
	}
	const entries = given as Record<string, unknown>;
	for (const key of Object.keys(entries)) {
		if (!(ISSUE_QUERY_FIELDS as readonly string[]).includes(key)) {
			return failure(
				"invalid_input",
				`${JSON.stringify(key)} is not an issue query field: use ${ISSUE_QUERY_FIELDS.join(", ")}.`,
				{ details: { field: `${field}.${key}`, allowed: ISSUE_QUERY_FIELDS } },
			);
		}
	}
	const query: Record<string, unknown> = {};
	for (const key of ["blocked", "claimed"] as const) {
		const value = entries[key];
		if (value === undefined || value === null) continue;
		if (typeof value !== "boolean") {
			return failure("invalid_input", `The ${key} filter must be true or false.`, {
				details: { field: `${field}.${key}`, value },
			});
		}
		query[key] = value;
	}
	for (const key of LIST_FIELDS) {
		const value = entries[key];
		if (value === undefined || value === null) continue;
		const list = typeof value === "string" ? [value] : value;
		if (!Array.isArray(list) || list.some((each) => typeof each !== "string")) {
			return failure("invalid_input", `The ${key} filter must be a text or a list of texts.`, {
				details: { field: `${field}.${key}` },
			});
		}
		const values: string[] = [];
		for (const entry of list as readonly string[]) {
			const parts = entry.split(",").map((part) => part.trim());
			if (parts.some((part) => part === "")) {
				return failure(
					"invalid_input",
					`${JSON.stringify(entry)} is not a ${key} filter: give one or more values, separated with commas.`,
					{ details: { field: `${field}.${key}`, value: entry } },
				);
			}
			for (const part of parts) {
				const kept = key === "priority" ? part.toLowerCase() : part;
				const safe = text(`${field}.${key}`, kept, `${key} filter value`);
				if (!safe.ok) return safe;
				if (!values.some((each) => each.toLowerCase() === kept.toLowerCase())) values.push(kept);
			}
		}
		if (values.length > 0) query[key] = values;
	}
	if (Object.keys(query).length === 0) return success(null);
	// Each value's form, as `issue list` checks it: a priority, a reference's ID or UID.
	const checked = checkIssueQuery(query as IssueQuery);
	if (!checked.ok) return checked;
	return success(query as ViewQuery);
}

function parseSort(value: unknown): Outcome<IssueSortKey> {
	if ((ISSUE_SORT_KEYS as readonly unknown[]).includes(value)) {
		return success(value as IssueSortKey);
	}
	return failure(
		"invalid_input",
		`${JSON.stringify(value)} is not a sort: give ${ISSUE_SORT_KEYS.join(", ")}.`,
		{ details: { field: "sort", value } },
	);
}

function parseDirection(value: unknown): Outcome<SortDirection> {
	if (value === "asc" || value === "desc") return success(value);
	return failure(
		"invalid_input",
		`${JSON.stringify(value)} is not a direction: give asc or desc.`,
		{
			details: { field: "direction", value },
		},
	);
}

function parseLayout(value: unknown): Outcome<ViewLayout> {
	if ((VIEW_LAYOUTS as readonly unknown[]).includes(value)) return success(value as ViewLayout);
	return failure("invalid_input", `${JSON.stringify(value)} is not a layout: give list or board.`, {
		details: { field: "layout", value },
	});
}

/** The values a new view gets, checked. */
interface NewViewValues {
	readonly name: string;
	readonly query: ViewQuery | null;
	readonly sort: IssueSortKey | null;
	readonly direction: SortDirection | null;
	readonly layout: ViewLayout | null;
	readonly body: string;
}

function parseNewValues(input: Omit<SaveViewInput, "scope">): Outcome<NewViewValues> {
	const name = text("name", input.name);
	if (!name.ok) return name;
	const query = parseViewQuery(input.query);
	if (!query.ok) return query;
	const sort = input.sort === undefined ? success(null) : parseSort(input.sort);
	if (!sort.ok) return sort;
	const direction = input.direction === undefined ? success(null) : parseDirection(input.direction);
	if (!direction.ok) return direction;
	const layout = input.layout === undefined ? success(null) : parseLayout(input.layout);
	if (!layout.ok) return layout;
	const body = parseBody(input.body ?? "");
	if (!body.ok) return body;
	// The manual order is the default: a view that asks for it says nothing about its order.
	const manual = sort.value === null || sort.value === "manual";
	return success({
		name: name.value,
		query: query.value,
		sort: manual ? null : sort.value,
		direction: manual ? null : direction.value,
		layout: layout.value,
		body: body.value,
	});
}

/**
 * Saves a view (ADR 0031): every value is checked first. Under the project lock, core reads the project and its view
 * files again, takes the next ID (`view-<n+1>`), names the file `<id>-<slug>.md` and asks the writer to create it,
 * never over an existing file, recorded in the write journal. With an idempotency key, a repeated call returns the
 * first one's result.
 */
export async function saveView(
	ports: ViewPorts,
	project: ProjectDetail,
	input: Omit<SaveViewInput, "scope">,
): Promise<Outcome<ViewSave>> {
	const values = parseNewValues(input);
	if (!values.ok) return values;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	const keyed =
		key.value === null
			? null
			: { key: key.value, operation: "view.save" as const, projectUid: project.uid, input };
	return ports.locks.withProjectLock(project.uid, async () => {
		// A paused project writes nothing and settles no journal entry (ADR 0008).
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		return decorate(
			await journaledWrite(ports, project, "view.save", keyed, async (session) => {
				// Read again under the lock: another writer may have changed the project since it was resolved.
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const uid = ports.ids.uuid();
				const createdAt = wholeSeconds(ports.clock.now());
				let name = "";
				for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
					const loaded = await loadViews(ports.content, current);
					if (!loaded.ok) return loaded;
					const id = nextRecordId(VIEW, loaded.value);
					const slug = slugOf(values.value.name);
					name = slug === "" ? `${id}.md` : `${id}-${slug}.md`;
					const write = await ports.content.createViewFile(
						current.path,
						name,
						{
							fields: newFields(values.value, { uid, id, projectUid: current.uid, createdAt }),
							body: values.value.body,
						},
						session.attempt({ issueUid: uid, issueId: id, expectedRevision: null }),
					);
					if (write.kind === "exists") {
						await session.discard();
						continue;
					}
					session.wrote();
					publishViews(ports, current);
					return createdView(ports.content, current, name);
				}
				return failure(
					"conflict.issue_exists",
					`${VIEWS_FOLDER}/${name} appeared while ShipFR was creating it, ${ATTEMPTS} times; nothing was written.`,
					{
						hint: "Another program is writing view files here. Try again when it has finished.",
						details: { file: `${VIEWS_FOLDER}/${name}` },
					},
				);
			}),
			gate.value,
			undefined,
		);
	});
}

/** The keys of a new view in ADR 0031's order: text quoted, the query's lists on one line. */
function newFields(
	values: NewViewValues,
	identity: { uid: string; id: string; projectUid: string; createdAt: string },
): NewIssueField[] {
	const fields: NewIssueField[] = [
		{ key: "schema_version", value: FORMAT_VERSION },
		{ key: "uid", value: identity.uid, quote: true },
		{ key: "id", value: identity.id, quote: true },
		{ key: "project_uid", value: identity.projectUid, quote: true },
		{ key: "name", value: values.name, quote: true },
	];
	if (values.query !== null) {
		fields.push({ key: "query", value: values.query as Record<string, never>, flowLists: true });
	}
	if (values.sort !== null) fields.push({ key: "sort", value: values.sort });
	if (values.direction !== null) fields.push({ key: "direction", value: values.direction });
	if (values.layout !== null) fields.push({ key: "layout", value: values.layout });
	fields.push({ key: "created_at", value: identity.createdAt, quote: true });
	return fields;
}

/** The values `view edit` asks for, checked: absent for not asked, null to clear. */
interface EditValues {
	name?: string;
	query?: ViewQuery | null;
	sort?: IssueSortKey | null;
	direction?: SortDirection | null;
	layout?: ViewLayout | null;
	body?: string;
}

function parseEditValues(input: Omit<EditViewInput, "scope">): Outcome<EditValues> {
	const values: EditValues = {};
	if (input.name !== undefined) {
		const name = text("name", input.name);
		if (!name.ok) return name;
		values.name = name.value;
	}
	if (input.query !== undefined) {
		const query = parseViewQuery(input.query);
		if (!query.ok) return query;
		values.query = query.value;
	}
	if (input.sort !== undefined) {
		if (input.sort === null) values.sort = null;
		else {
			const sort = parseSort(input.sort);
			if (!sort.ok) return sort;
			values.sort = sort.value === "manual" ? null : sort.value;
			// The manual order has no direction.
			if (sort.value === "manual") values.direction = null;
		}
	}
	if (input.direction !== undefined && values.direction === undefined) {
		if (input.direction === null) values.direction = null;
		else {
			const direction = parseDirection(input.direction);
			if (!direction.ok) return direction;
			values.direction = direction.value;
		}
	}
	if (input.layout !== undefined) {
		if (input.layout === null) values.layout = null;
		else {
			const layout = parseLayout(input.layout);
			if (!layout.ok) return layout;
			values.layout = layout.value;
		}
	}
	if (input.body !== undefined) {
		const body = parseBody(input.body);
		if (!body.ok) return body;
		values.body = body.value;
	}
	if (Object.keys(values).length === 0 && input.expected_revision === undefined) {
		return failure(
			"invalid_input",
			"Nothing to change: give a name, query, sort, direction, layout or body.",
			{ details: { fields: VIEW_FIELDS } },
		);
	}
	return success(values);
}

/**
 * Changes a view's name, query, sort, direction, layout or body in one write (ADR 0031). Every value is checked first.
 * Under the project lock, core reads the view files again, refuses a file ShipFR must not write, checks the expected
 * revision, and asks the writer to splice only the values that differ. A new query replaces the old one whole; keys
 * ShipFR doesn't know stay in it as they were.
 */
export async function editView(
	ports: ViewPorts,
	project: ProjectDetail,
	input: Omit<EditViewInput, "scope">,
	/** The project the caller named (`scope.project`), if any, for the command a refusal names. */
	named?: string,
): Promise<Outcome<ViewEdit>> {
	const asked = parseEditValues(input);
	if (!asked.ok) return asked;
	const ref = parseViewRef(input.ref);
	if (!ref.ok) return ref;
	const expected = parseExpectedRevision(input.expected_revision);
	if (!expected.ok) return expected;
	// A whole body replaces what the caller must have read (ADR 0035).
	if (input.body !== undefined) {
		const refused = revisionRequired<ViewEdit>(
			input.expected_revision,
			"view",
			input.ref,
			WHOLE_BODY,
			named,
		);
		if (refused !== undefined) return refused;
	}
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	// The revision is a precondition, not part of what is asked, as for `editRelease`: a resend after a lost answer
	// (the CLI reads the view again for it, at the revision the first write left) still replays the first result.
	const { idempotency_key: _key, expected_revision: _revision, ...submitted } = input;
	const keyed =
		key.value === null
			? null
			: {
					key: key.value,
					operation: "view.edit" as const,
					projectUid: project.uid,
					input: { ...submitted, idempotency_key: key.value },
				};
	return ports.locks.withProjectLock(project.uid, async () => {
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		return decorate(
			await journaledWrite<ViewEdit>(ports, project, "view.edit", keyed, (session) =>
				edit(ports, project, ref.value, asked.value, expected.value, session),
			),
			gate.value,
			undefined,
		);
	});
}

/** The view a reference names, read again under the lock, with what an edit or a remove checks first. */
async function writableView(
	ports: ViewPorts,
	project: ProjectDetail,
	ref: RecordRef,
	expected: string | null,
	session: WriteSession,
	verb: "edit" | "remove",
): Promise<
	Outcome<{
		readonly current: ProjectDetail;
		readonly file: ViewFile;
		readonly before: ViewDetail;
		readonly shown: string;
		readonly revision: string;
	}>
> {
	const current = await viewProject(ports.content, entryOf(project));
	const writable = checkProjectWritable(current);
	if (!writable.ok) return writable;
	const views = await loadViews(ports.content, current);
	if (!views.ok) return views;
	const found = findRecord(VIEW, views.value, ref, current);
	if (!found.ok) return found;
	const file = found.value;
	const { fields, name } = file;
	const shown = fields.id ?? recordNameId(VIEW, name) ?? fields.uid ?? name;
	const before = viewDetailOf(file);
	// A write of this view that stopped mid-way and found it changed: written again only by one that names its current
	// revision, once the caller has seen it as it is.
	const blocks = session.blocked.filter(
		(entry) =>
			isViewWrite(entry) &&
			(entry.file === name || (entry.issueUid !== null && entry.issueUid === fields.uid)),
	);
	if (blocks.length > 0) {
		const acknowledged = expected !== null && (fields.revision?.startsWith(expected) ?? false);
		if (!acknowledged) {
			return interrupted(shown, fields.file, fields.revision, blocks[0] as InterruptedWrite);
		}
		for (const entry of blocks) await ports.runtime.dropWrite(entry.id);
	}
	if (before.state === "read_only") {
		return failure(
			"schema.unsupported",
			`${shown} (${fields.file}) uses a newer file format than this ShipFR supports, so it is never written.`,
			{
				hint: `Update ShipFR to ${verb} it.`,
				details: { file: fields.file, diagnostics: before.diagnostics },
			},
		);
	}
	// Only an edit needs a valid file: a remove takes away a broken view as it is.
	if ((verb === "edit" && before.state === "invalid") || fields.revision === null) {
		return failure(
			"validation.failed",
			`${shown} (${fields.file}) has problems, so ShipFR won't write it until they are fixed.`,
			{
				hint: `Fix the errors below in an editor; \`shipfr view show ${shown}\` lists them.`,
				details: { file: fields.file, diagnostics: before.diagnostics },
			},
		);
	}
	const revision = fields.revision;
	if (expected !== null && !revision.startsWith(expected)) {
		return stale(shown, fields.file, expected, revision);
	}
	return success({ current, file, before, shown, revision });
}

/** The edit itself, under the project lock. */
async function edit(
	ports: ViewPorts,
	project: ProjectDetail,
	ref: RecordRef,
	asked: EditValues,
	expected: string | null,
	session: WriteSession,
): Promise<Outcome<ViewEdit>> {
	const found = await writableView(ports, project, ref, expected, session, "edit");
	if (!found.ok) return found;
	const { current, file, before, shown, revision } = found.value;
	const { fields, name } = file;
	const changes = changesOf(asked, before);
	const result = (
		changed: readonly ViewChange[],
		now: string,
		updatedAt: string | null,
	): ViewEdit => ({
		project: refOf(current),
		view: { ...applied(before, changed), revision: now, updated_at: updatedAt },
		change: changed.length === 0 ? "unchanged" : "replaced",
		changes: changed,
		previous_revision: revision,
		revision: now,
	});
	if (changes.length === 0) return success(result([], revision, before.updated_at));

	const edits: FieldEdit[] = [];
	for (const change of changes) {
		const one = fieldEdit(change, file);
		if (!one.ok) return one;
		edits.push(...one.value);
	}
	const body = changes.find((change) => change.field === "body");
	const write = await ports.content.editViewFields(
		current.path,
		name,
		{
			fields: edits,
			...(body === undefined || typeof body.value !== "string" ? {} : { body: body.value }),
			expectedRevision: revision,
		},
		session.attempt({
			issueUid: fields.uid,
			issueId: fields.id,
			expectedRevision: revision,
			// What the receipt will hold, but `updated_at`, which is read from the file if it is settled later.
			planned: (plan) =>
				result(writtenChanges(changes, plan.edited, plan.body), plan.newRevision, null),
		}),
	);
	switch (write.kind) {
		case "written":
			session.wrote();
			publishViews(ports, current);
			return success(
				result(writtenChanges(changes, write.edited, write.body), write.revision, write.modifiedAt),
			);
		case "unchanged":
			return success(result([], revision, before.updated_at));
		case "stale":
			return stale(shown, fields.file, expected ?? revision, write.currentRevision);
		case "review_exists":
			// Only an issue edit that writes a review with it (an override, ADR 0026) gets this.
			throw new Error("a review was written with an edit that asked for none");
		case "missing":
			return failure("not_found.view", `${fields.file} was removed while ShipFR was editing it.`, {
				details: { ref: ref.ref, file: fields.file },
			});
		case "refused":
			return failure(
				"edit.refused",
				`${shown} (${fields.file}) is written in a way ShipFR can't change by replacing its values, so it was not edited.`,
				{
					hint: "Write the value plainly in an editor; the problem below says what stops ShipFR.",
					details: { file: fields.file, diagnostics: write.diagnostics },
				},
			);
	}
}

/** The values that differ from the view's, in `VIEW_FIELDS` order. */
function changesOf(asked: EditValues, before: ViewDetail): ViewChange[] {
	const changes: ViewChange[] = [];
	for (const field of VIEW_FIELDS) {
		const value = asked[field];
		if (value === undefined) continue;
		const previous = before[field];
		if (!sameValue(value, previous)) changes.push({ field, previous, value });
	}
	return changes;
}

/** Whether two values a view holds are the same: texts, lists of them and query mappings, in any key order. */
function sameValue(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (Array.isArray(a) || Array.isArray(b)) {
		return (
			Array.isArray(a) &&
			Array.isArray(b) &&
			a.length === b.length &&
			a.every((each, i) => sameValue(each, b[i]))
		);
	}
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	const keys = Object.keys(a);
	return (
		keys.length === Object.keys(b).length &&
		keys.every(
			(key) =>
				key in b &&
				sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
		)
	);
}

/** A value of the query mapping as it is written whole. */
type WrittenValue = string | number | boolean | readonly string[];

/**
 * The frontmatter values a change writes; the body goes as the body. A new query keeps the keys ShipFR doesn't know
 * with their values as read; one it can't write again (a mapping, a list of mappings) refuses the edit.
 */
function fieldEdit(change: ViewChange, file: ViewFile): Outcome<FieldEdit[]> {
	switch (change.field) {
		case "body":
			return success([]);
		case "name":
			return success([{ key: "name", value: change.value as string, quote: true }]);
		case "sort":
		case "direction":
		case "layout":
			return success([{ key: change.field, value: change.value as string | null }]);
		case "query": {
			const kept: Record<string, WrittenValue> = {};
			for (const [key, value] of unknownQueryEntries(file.values.query)) {
				// The writer's own rule, checked here so the refusal names the key: a plain key and a single line, a
				// number, a boolean or a list of single lines (not `x.y`, `" a"` or `""`).
				if (wholeEntryProblem(key, value) !== null) {
					return failure(
						"edit.refused",
						`${file.fields.file}'s query has \`${key}\`, which ShipFR doesn't know and can't write again as it is, so the query was not replaced.`,
						{
							hint: `Remove \`query.${key}\` in an editor, or write it as a single value or a list of values.`,
							details: { file: file.fields.file, key: `query.${key}` },
						},
					);
				}
				kept[key] = value as WrittenValue;
			}
			const known = (change.value ?? {}) as Record<string, WrittenValue>;
			const whole = { ...known, ...kept };
			return success([
				{ key: "query", value: Object.keys(whole).length === 0 ? null : whole, whole: true },
			]);
		}
	}
}

/** The changes whose bytes the writer changed; the body's new value is the text as written. */
function writtenChanges(
	changes: readonly ViewChange[],
	edited: readonly string[],
	body: string | null,
): ViewChange[] {
	return changes.flatMap((change): ViewChange[] => {
		if (change.field === "body") return body === null ? [] : [{ ...change, value: body }];
		return edited.includes(change.field) ? [change] : [];
	});
}

/** The detail with the changed values in place. */
function applied(detail: ViewDetail, changes: readonly ViewChange[]): ViewDetail {
	let next = detail;
	for (const { field, value } of changes) next = { ...next, [field]: value };
	return next;
}

/**
 * Removes a view's file, and only it (ADR 0031): under the project lock and the write journal, checked against the
 * expected revision when given, one unlink of the file core read, which must still have the bytes core read. With an
 * idempotency key, a resend after a lost answer returns the first answer.
 */
export async function removeView(
	ports: ViewPorts,
	project: ProjectDetail,
	input: Omit<RemoveViewInput, "scope">,
	/** The project the caller named (`scope.project`), if any, for the command a refusal names. */
	named?: string,
): Promise<Outcome<ViewRemove>> {
	const ref = parseViewRef(input.ref);
	if (!ref.ok) return ref;
	const expected = parseExpectedRevision(input.expected_revision);
	if (!expected.ok) return expected;
	// It deletes the whole file, which the caller must have read (ADR 0035).
	const refused = revisionRequired<ViewRemove>(
		input.expected_revision,
		"view",
		input.ref,
		"Removing a view deletes its file, which you must have read",
		named,
	);
	if (refused !== undefined) return refused;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	// As for an edit, the revision is a precondition and not part of the key's input.
	const {
		idempotency_key: _key,
		actor: _actor,
		expected_revision: _revision,
		...submitted
	} = input;
	const keyed =
		key.value === null
			? null
			: {
					key: key.value,
					operation: "view.remove" as const,
					projectUid: project.uid,
					input: { ...submitted, idempotency_key: key.value },
				};
	return ports.locks.withProjectLock(project.uid, async () => {
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		return decorate(
			await journaledWrite<ViewRemove>(ports, project, "view.remove", keyed, async (session) => {
				const found = await writableView(
					ports,
					project,
					ref.value,
					expected.value,
					session,
					"remove",
				);
				if (!found.ok) return found;
				const { current, file, before, shown, revision } = found.value;
				const result: ViewRemove = { project: refOf(current), view: before, change: "removed" };
				// The journal holds the remove before it happens: a remove that stopped mid-way landed if the file is gone.
				await session
					.attempt({
						issueUid: file.fields.uid,
						issueId: file.fields.id,
						expectedRevision: revision,
						planned: () => result,
					})
					.begin({
						file: file.name,
						newRevision: "",
						temps: [],
						edited: [],
						body: null,
						// A remove leaves no text: nothing for the secret check (ADR 0033).
						text: { path: `.shipfr/views/${file.name}`, before: null, after: new Uint8Array() },
					});
				const removed = await ports.content.removeViewFile(current.path, file.name, revision);
				switch (removed.kind) {
					case "removed":
						session.wrote();
						publishViews(ports, current);
						return success(result);
					case "stale":
						return stale(
							shown,
							file.fields.file,
							expected.value ?? revision,
							removed.currentRevision,
						);
					case "missing":
						return failure(
							"not_found.view",
							`${file.fields.file} was removed while ShipFR was removing it.`,
							{ details: { ref: ref.value.ref, file: file.fields.file } },
						);
				}
			}),
			gate.value,
			undefined,
		);
	});
}

function stale<T>(shown: string, file: string, expected: string, current: string): Outcome<T> {
	return failure(
		"conflict.stale_revision",
		`${shown} changed since revision ${short(expected)}: it is now ${short(current)}. Nothing was written.`,
		{
			hint: `Run \`shipfr view show ${shown}\` to see the change, then try again.`,
			details: { file, expected_revision: expected, current_revision: current },
		},
	);
}
