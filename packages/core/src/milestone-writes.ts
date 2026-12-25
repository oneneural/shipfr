import {
	type CreateMilestoneInput,
	type EditMilestoneInput,
	FORMAT_VERSION,
	MILESTONE_FIELDS,
	MILESTONE_STATUSES,
	MILESTONES_FOLDER,
	type MilestoneChange,
	type MilestoneCreate,
	type MilestoneDetail,
	type MilestoneEdit,
	type MilestoneStatus,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { slugOf } from "./create-issue.ts";
import { parseExpectedRevision, short } from "./edit-issue.ts";
import { parseBody, parseDue, text } from "./edit-values.ts";
import { publish } from "./events.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { refOf } from "./issues.ts";
import { interrupted, isMilestoneWrite, journaledWrite, type WriteSession } from "./journal.ts";
import { createdResult, readWithIssues } from "./milestone-views.ts";
import {
	findMilestone,
	loadMilestones,
	type MilestoneRef,
	milestoneNameId,
	nextMilestoneId,
	parseMilestoneRef,
} from "./milestones.ts";
import { failure, success } from "./outcome.ts";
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
import { decorate, gateWrite } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";

export interface MilestonePorts {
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
 * Says a milestone file was written (SHIP-282.11): `project.edited` with `fields: ["milestones"]`, as a workflow
 * change is said (SHIP-272), so clients read the project's milestones again. The revision is the descriptor's, which
 * a milestone write leaves as it was.
 */
export function publishMilestones(
	ports: Pick<MilestonePorts, "events">,
	project: ProjectDetail,
): void {
	publish(ports.events, {
		kind: "project.edited",
		origin: "shipfr",
		project: { uid: project.uid, key: project.key, path: project.path },
		issue: null,
		revision: project.descriptor.revision,
		fields: ["milestones"],
	});
}

/** How often a name that appeared after the scan is numbered again before giving up. */
const ATTEMPTS = 3;

/** The values a new milestone gets, checked. */
interface NewMilestoneValues {
	readonly title: string;
	readonly status: MilestoneStatus;
	readonly due?: string;
	readonly body: string;
}

/**
 * Creates a milestone (ADR 0017): every value is checked first. Under the project lock, core reads the project and its
 * milestone files again, takes the next ID (`m-<n+1>`), names the file `<id>-<slug>.md` and asks the writer to create
 * it, never over an existing file, recorded in the write journal. With an idempotency key, a repeated call returns the
 * first one's result.
 */
export async function createMilestone(
	ports: MilestonePorts,
	project: ProjectDetail,
	input: Omit<CreateMilestoneInput, "scope">,
): Promise<Outcome<MilestoneCreate>> {
	const values = parseNewValues(input);
	if (!values.ok) return values;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	const keyed =
		key.value === null
			? null
			: { key: key.value, operation: "milestone.create" as const, projectUid: project.uid, input };
	return ports.locks.withProjectLock(project.uid, async () => {
		// A paused project writes nothing and settles no journal entry (ADR 0008).
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		return decorate(
			await journaledWrite(ports, project, "milestone.create", keyed, async (session) => {
				// Read again under the lock: another writer may have changed the project since it was resolved.
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const uid = ports.ids.uuid();
				const createdAt = wholeSeconds(ports.clock.now());
				let name = "";
				for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
					const loaded = await loadMilestones(ports.content, current);
					if (!loaded.ok) return loaded;
					const id = nextMilestoneId(loaded.value);
					const slug = slugOf(values.value.title);
					name = slug === "" ? `${id}.md` : `${id}-${slug}.md`;
					const write = await ports.content.createMilestoneFile(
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
					publishMilestones(ports, current);
					return createdResult(ports.content, current, name);
				}
				return failure(
					"conflict.issue_exists",
					`${MILESTONES_FOLDER}/${name} appeared while ShipFR was creating it, ${ATTEMPTS} times; nothing was written.`,
					{
						hint: "Another program is writing milestone files here. Try again when it has finished.",
						details: { file: `${MILESTONES_FOLDER}/${name}` },
					},
				);
			}),
			gate.value,
			undefined,
		);
	});
}

/**
 * Changes a milestone's title, status, due date or body in one write (ADR 0017). Every value is checked first. Under
 * the project lock, core reads the milestone files again, refuses a file ShipFR must not write, checks the expected
 * revision, and asks the writer to splice only the values that differ into bytes that still have the revision core
 * read. Done is a person's call: a milestone is marked done whatever its issues' states.
 */
export async function editMilestone(
	ports: MilestonePorts,
	project: ProjectDetail,
	input: Omit<EditMilestoneInput, "scope">,
	/** The project the caller named (`scope.project`), if any, for the command a refusal names. */
	named?: string,
): Promise<Outcome<MilestoneEdit>> {
	const asked = parseEditValues(input);
	if (!asked.ok) return asked;
	const ref = parseMilestoneRef(input.ref);
	if (!ref.ok) return ref;
	const expected = parseExpectedRevision(input.expected_revision);
	if (!expected.ok) return expected;
	// A whole body replaces what the caller must have read (ADR 0035).
	if (input.body !== undefined) {
		const refused = revisionRequired<MilestoneEdit>(
			input.expected_revision,
			"milestone",
			input.ref,
			WHOLE_BODY,
			named,
		);
		if (refused !== undefined) return refused;
	}
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	const { idempotency_key: _key, ...submitted } = input;
	const keyed =
		key.value === null
			? null
			: {
					key: key.value,
					operation: "milestone.edit" as const,
					projectUid: project.uid,
					input: { ...submitted, idempotency_key: key.value },
				};
	return ports.locks.withProjectLock(project.uid, async () => {
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		return decorate(
			await journaledWrite<MilestoneEdit>(ports, project, "milestone.edit", keyed, (session) =>
				edit(ports, project, ref.value, asked.value, expected.value, session),
			),
			gate.value,
			undefined,
		);
	});
}

/** The edit itself, under the project lock. */
async function edit(
	ports: MilestonePorts,
	project: ProjectDetail,
	ref: MilestoneRef,
	asked: EditValues,
	expected: string | null,
	session: WriteSession,
): Promise<Outcome<MilestoneEdit>> {
	const current = await viewProject(ports.content, entryOf(project));
	const writable = checkProjectWritable(current);
	if (!writable.ok) return writable;
	const read = await readWithIssues(ports.content, current);
	if (!read.ok) return read;
	const found = findMilestone(read.value.milestones, ref, current);
	if (!found.ok) return found;
	const file = found.value;
	const { fields, name } = file;
	const shown = fields.id ?? milestoneNameId(name) ?? fields.uid ?? name;
	const before = read.value.detail(file);

	// A write of this milestone that stopped mid-way and found it changed: written again only by an edit that names
	// its current revision, once the caller has seen it as it is.
	const blocks = session.blocked.filter(
		(entry) =>
			isMilestoneWrite(entry) &&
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
				hint: "Update ShipFR to edit it.",
				details: { file: fields.file, diagnostics: before.diagnostics },
			},
		);
	}
	if (before.state === "invalid" || fields.revision === null) {
		return failure(
			"validation.failed",
			`${shown} (${fields.file}) has problems, so ShipFR won't write it until they are fixed.`,
			{
				hint: `Fix the errors below in an editor; \`shipfr milestone show ${shown}\` lists them.`,
				details: { file: fields.file, diagnostics: before.diagnostics },
			},
		);
	}
	const revision = fields.revision;
	if (expected !== null && !revision.startsWith(expected)) {
		return stale(shown, fields.file, expected, revision);
	}
	const changes = changesOf(asked, before);
	const result = (
		changed: readonly MilestoneChange[],
		now: string,
		updatedAt: string | null,
	): MilestoneEdit => ({
		project: refOf(current),
		milestone: { ...applied(before, changed), revision: now, updated_at: updatedAt },
		change: changed.length === 0 ? "unchanged" : "replaced",
		changes: changed,
		previous_revision: revision,
		revision: now,
	});
	if (changes.length === 0) return success(result([], revision, before.updated_at));

	const body = changes.find((change) => change.field === "body");
	const write = await ports.content.editMilestoneFields(
		current.path,
		name,
		{
			fields: changes.flatMap(fieldEdit),
			...(body === undefined || body.value === null ? {} : { body: body.value }),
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
			publishMilestones(ports, current);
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
			return failure(
				"not_found.milestone",
				`${fields.file} was removed while ShipFR was editing it.`,
				{ details: { ref: ref.ref, file: fields.file } },
			);
		case "refused":
			return failure(
				"edit.refused",
				`${shown} (${fields.file}) is written in a way ShipFR can't change by replacing one value, so it was not edited.`,
				{
					hint: "Write the value as one plain value in an editor; the problem below says what stops ShipFR.",
					details: { file: fields.file, diagnostics: write.diagnostics },
				},
			);
	}
}

/** The values `milestone edit` asks for, checked: absent for not asked, null to clear the due date. */
interface EditValues {
	readonly title?: string;
	readonly status?: MilestoneStatus;
	readonly due?: string | null;
	readonly body?: string;
}

function parseNewValues(input: Omit<CreateMilestoneInput, "scope">): Outcome<NewMilestoneValues> {
	const title = text("title", input.title);
	if (!title.ok) return title;
	const status =
		input.status === undefined ? success<MilestoneStatus>("open") : parseStatus(input.status);
	if (!status.ok) return status;
	const due = input.due === undefined ? undefined : parseDue(input.due);
	if (due !== undefined && !due.ok) return due;
	const body = parseBody(input.body ?? "");
	if (!body.ok) return body;
	return success({
		title: title.value,
		status: status.value,
		...(due === undefined ? {} : { due: due.value }),
		body: body.value,
	});
}

function parseEditValues(input: Omit<EditMilestoneInput, "scope">): Outcome<EditValues> {
	const values: { title?: string; status?: MilestoneStatus; due?: string | null; body?: string } =
		{};
	if (input.title !== undefined) {
		const title = text("title", input.title);
		if (!title.ok) return title;
		values.title = title.value;
	}
	if (input.status !== undefined) {
		const status = parseStatus(input.status);
		if (!status.ok) return status;
		values.status = status.value;
	}
	if (input.due !== undefined) {
		if (input.due === null) values.due = null;
		else {
			const due = parseDue(input.due);
			if (!due.ok) return due;
			values.due = due.value;
		}
	}
	if (input.body !== undefined) {
		const body = parseBody(input.body);
		if (!body.ok) return body;
		values.body = body.value;
	}
	if (Object.keys(values).length === 0 && input.expected_revision === undefined) {
		return failure("invalid_input", "Nothing to change: give a title, status, due date or body.", {
			details: { fields: MILESTONE_FIELDS },
		});
	}
	return success(values);
}

/** `open` or `done`, any case. */
function parseStatus(value: string): Outcome<MilestoneStatus> {
	const word = typeof value === "string" ? value.trim().toLowerCase() : "";
	const status = MILESTONE_STATUSES.find((s) => s === word);
	if (status !== undefined) return success(status);
	return failure(
		"invalid_input",
		`${JSON.stringify(value)} is not a milestone status. Use open or done.`,
		{ details: { field: "status", value, allowed: MILESTONE_STATUSES } },
	);
}

/** The values that differ from the milestone's, in `MILESTONE_FIELDS` order. */
function changesOf(asked: EditValues, before: MilestoneDetail): MilestoneChange[] {
	const changes: MilestoneChange[] = [];
	for (const field of MILESTONE_FIELDS) {
		const value = asked[field];
		if (value === undefined) continue;
		const previous = before[field];
		if (value !== previous) changes.push({ field, previous, value });
	}
	return changes;
}

/** The frontmatter values a change writes; the body goes as the body. */
function fieldEdit(change: MilestoneChange): FieldEdit[] {
	switch (change.field) {
		case "body":
			return [];
		// Text and dates are double-quoted where they are written new, as ADR 0017's example has them.
		case "title":
		case "due":
			return [{ key: change.field, value: change.value, quote: true }];
		case "status":
			return [{ key: "status", value: change.value }];
	}
}

/** The changes whose bytes the writer changed; the body's new value is the text as written. */
function writtenChanges(
	changes: readonly MilestoneChange[],
	edited: readonly string[],
	body: string | null,
): MilestoneChange[] {
	return changes.flatMap((change): MilestoneChange[] => {
		if (change.field === "body") return body === null ? [] : [{ ...change, value: body }];
		return edited.includes(change.field) ? [change] : [];
	});
}

/** The detail with the changed values in place. */
function applied(detail: MilestoneDetail, changes: readonly MilestoneChange[]): MilestoneDetail {
	let next = detail;
	for (const { field, value } of changes) next = { ...next, [field]: value };
	return next;
}

/** The keys of a new milestone in ADR 0017's order, quoted as in its example. */
function newFields(
	values: NewMilestoneValues,
	identity: { uid: string; id: string; projectUid: string; createdAt: string },
): NewIssueField[] {
	const fields: NewIssueField[] = [
		{ key: "schema_version", value: FORMAT_VERSION },
		{ key: "uid", value: identity.uid, quote: true },
		{ key: "id", value: identity.id, quote: true },
		{ key: "project_uid", value: identity.projectUid, quote: true },
		{ key: "title", value: values.title, quote: true },
		{ key: "status", value: values.status },
		{ key: "created_at", value: identity.createdAt, quote: true },
	];
	if (values.due !== undefined) fields.push({ key: "due", value: values.due, quote: true });
	return fields;
}

function stale(
	shown: string,
	file: string,
	expected: string,
	current: string,
): Outcome<MilestoneEdit> {
	return failure(
		"conflict.stale_revision",
		`${shown} changed since revision ${short(expected)}: it is now ${short(current)}. Nothing was written.`,
		{
			hint: `Run \`shipfr milestone show ${shown}\` to see the change, then edit again.`,
			details: { file, expected_revision: expected, current_revision: current },
		},
	);
}
