import {
	type CreateCycleInput,
	CYCLE_FIELDS,
	CYCLES_FOLDER,
	type CycleChange,
	type CycleCreate,
	type CycleDetail,
	type CycleEdit,
	type CycleMoveUnfinished,
	type Diagnostic,
	type EditCycleInput,
	type EditIssueInput,
	FORMAT_VERSION,
	type IssueEdit,
	type MovedIssue,
	type MoveUnfinishedInput,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { slugOf } from "./create-issue.ts";
import { createdCycle, readWithIssues } from "./cycle-views.ts";
import {
	addDays,
	CYCLE,
	type CycleDates,
	type CycleFile,
	cycleLinkOf,
	cycleWhen,
	datesOf,
	daysBetween,
	loadCycles,
	overlaps,
	parseCycleRef,
	relativeCycle,
	shownOf,
} from "./cycles.ts";
import { parseExpectedRevision, short } from "./edit-issue.ts";
import { parseBody, text } from "./edit-values.ts";
import { publish } from "./events.ts";
import { itemKeyOf, parseIdempotencyKey, takeKey } from "./idempotency.ts";
import { summarizeIssue } from "./issue-view.ts";
import { refOf } from "./issues.ts";
import { interrupted, isCycleWrite, journaledWrite, type WriteSession } from "./journal.ts";
import { failure, success } from "./outcome.ts";
import { findRecord, nextRecordId, type RecordRef } from "./planning-records.ts";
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
import { date } from "./values.ts";
import { decorate, gateWrite } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";

interface CyclePorts {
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
 * Says a cycle file was written (ADR 0031): `project.edited` with `fields: ["cycles"]`, as an epic write is said, so
 * clients read the project's cycles again. The revision is the descriptor's, which a cycle write leaves as it was.
 */
function publishCycles(ports: CyclePorts, project: ProjectDetail): void {
	publish(ports.events, {
		kind: "project.edited",
		origin: "shipfr",
		project: { uid: project.uid, key: project.key, path: project.path },
		issue: null,
		revision: project.descriptor.revision,
		fields: ["cycles"],
	});
}

/** How often a name that appeared after the scan is numbered again before giving up. */
const ATTEMPTS = 3;

/** The values a new cycle gets as asked, checked; dates left out follow the latest cycle under the lock. */
interface NewCycleValues {
	readonly starts?: string;
	readonly ends?: string;
	readonly title?: string;
	readonly body: string;
}

/**
 * Creates a cycle (ADR 0031): every value is checked first. Under the project lock, core reads the project and its
 * cycle files again, fills a date left out from the latest cycle, refuses dates that overlap another cycle's
 * (`cycle.overlap`), takes the next ID (`cycle-<n+1>`), names the file `<id>[-<slug>].md` and asks the writer to create
 * it, never over an existing file, recorded in the write journal. With an idempotency key, a repeated call returns the
 * first one's result.
 */
export async function createCycle(
	ports: CyclePorts,
	project: ProjectDetail,
	input: Omit<CreateCycleInput, "scope">,
): Promise<Outcome<CycleCreate>> {
	const values = parseNewValues(input);
	if (!values.ok) return values;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	const keyed =
		key.value === null
			? null
			: { key: key.value, operation: "cycle.create" as const, projectUid: project.uid, input };
	return ports.locks.withProjectLock(project.uid, async () => {
		// A paused project writes nothing and settles no journal entry (ADR 0008).
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		return decorate(
			await journaledWrite(ports, project, "cycle.create", keyed, async (session) => {
				// Read again under the lock: another writer may have changed the project since it was resolved.
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const uid = ports.ids.uuid();
				const createdAt = wholeSeconds(ports.clock.now());
				let name = "";
				for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
					const loaded = await loadCycles(ports.content, current);
					if (!loaded.ok) return loaded;
					const dates = datesFor(values.value, loaded.value);
					if (!dates.ok) return dates;
					const clash = overlapping(dates.value, loaded.value, null);
					if (clash !== null) return overlapRefused("The new cycle", dates.value, clash);
					const id = nextRecordId(CYCLE, loaded.value);
					const slug = values.value.title === undefined ? "" : slugOf(values.value.title);
					name = slug === "" ? `${id}.md` : `${id}-${slug}.md`;
					const write = await ports.content.createCycleFile(
						current.path,
						name,
						{
							fields: newFields(values.value, dates.value, {
								uid,
								id,
								projectUid: current.uid,
								createdAt,
							}),
							body: values.value.body,
						},
						session.attempt({ issueUid: uid, issueId: id, expectedRevision: null }),
					);
					if (write.kind === "exists") {
						await session.discard();
						continue;
					}
					session.wrote();
					publishCycles(ports, current);
					return createdCycle(ports.content, current, name, ports.clock);
				}
				return failure(
					"conflict.issue_exists",
					`${CYCLES_FOLDER}/${name} appeared while ShipFR was creating it, ${ATTEMPTS} times; nothing was written.`,
					{
						hint: "Another program is writing cycle files here. Try again when it has finished.",
						details: { file: `${CYCLES_FOLDER}/${name}` },
					},
				);
			}),
			gate.value,
			undefined,
		);
	});
}

/**
 * A new cycle's dates: as asked, a date left out following the latest cycle (ADR 0031): `starts` the day after it
 * ends, `ends` with its length. Without a cycle with readable dates, a date left out is `invalid_input`.
 */
function datesFor(values: NewCycleValues, files: readonly CycleFile[]): Outcome<CycleDates> {
	const latest = files
		.flatMap((file) => {
			const dates = datesOf(file);
			return dates === null ? [] : [dates];
		})
		.reduce<CycleDates | null>(
			(last, dates) => (last === null || dates.ends > last.ends ? dates : last),
			null,
		);
	const starts = values.starts ?? (latest === null ? undefined : addDays(latest.ends, 1));
	const ends =
		values.ends ??
		(latest === null || starts === undefined
			? undefined
			: addDays(starts, daysBetween(latest.starts, latest.ends)));
	if (starts === undefined || ends === undefined) {
		const missing = [
			starts === undefined ? "starts" : null,
			ends === undefined ? "ends" : null,
		].filter((field) => field !== null);
		return failure(
			"invalid_input",
			`The project has no cycle to follow, so give the first cycle's ${missing.join(" and ")} date${missing.length > 1 ? "s" : ""} (YYYY-MM-DD).`,
			{ details: { fields: missing } },
		);
	}
	if (ends < starts) return endsBeforeStarts(starts, ends);
	return success({ starts, ends });
}

function endsBeforeStarts<T>(starts: string, ends: string): Outcome<T> {
	return failure(
		"invalid_input",
		`The cycle would end on ${ends}, before it starts on ${starts}: \`ends\` must be the same day or later.`,
		{ details: { field: "ends", starts, ends } },
	);
}

/** The first cycle other than `self` whose readable dates share a day with `dates`; null when none does. */
function overlapping(
	dates: CycleDates,
	files: readonly CycleFile[],
	self: CycleFile | null,
): { readonly file: CycleFile; readonly dates: CycleDates } | null {
	for (const file of files) {
		if (file === self) continue;
		const other = datesOf(file);
		if (other !== null && overlaps(dates, other)) return { file, dates: other };
	}
	return null;
}

function overlapRefused<T>(
	what: string,
	dates: CycleDates,
	clash: { readonly file: CycleFile; readonly dates: CycleDates },
): Outcome<T> {
	const other = shownOf(clash.file);
	return failure(
		"cycle.overlap",
		`${what} (${dates.starts} to ${dates.ends}) would overlap ${other} (${clash.dates.starts} to ${clash.dates.ends}): a day can be in one cycle only. Nothing was written.`,
		{
			hint: `Choose dates after ${clash.dates.ends} or before ${clash.dates.starts}, or change ${other}'s with \`shipfr cycle edit ${other}\`.`,
			details: {
				starts: dates.starts,
				ends: dates.ends,
				cycle: {
					uid: clash.file.fields.uid,
					id: clash.file.fields.id,
					starts: clash.dates.starts,
					ends: clash.dates.ends,
					file: clash.file.fields.file,
				},
			},
		},
	);
}

/**
 * Changes a cycle's title, dates or body in one write (ADR 0031). Every value is checked first. Under the project
 * lock, core reads the cycle files again, refuses a file ShipFR must not write, checks the expected revision, refuses
 * dates that overlap another cycle's, and asks the writer to splice only the values that differ into bytes that still
 * have the revision core read.
 */
export async function editCycle(
	ports: CyclePorts,
	project: ProjectDetail,
	input: Omit<EditCycleInput, "scope">,
	/** The project the caller named (`scope.project`), if any, for the command a refusal names. */
	named?: string,
): Promise<Outcome<CycleEdit>> {
	const asked = parseEditValues(input);
	if (!asked.ok) return asked;
	const ref = parseCycleRef(input.ref);
	if (!ref.ok) return ref;
	const expected = parseExpectedRevision(input.expected_revision);
	if (!expected.ok) return expected;
	// A whole body replaces what the caller must have read (ADR 0035).
	if (input.body !== undefined) {
		const refused = revisionRequired<CycleEdit>(
			input.expected_revision,
			"cycle",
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
					operation: "cycle.edit" as const,
					projectUid: project.uid,
					input: { ...submitted, idempotency_key: key.value },
				};
	return ports.locks.withProjectLock(project.uid, async () => {
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		return decorate(
			await journaledWrite<CycleEdit>(ports, project, "cycle.edit", keyed, (session) =>
				edit(ports, project, ref.value, asked.value, expected.value, session),
			),
			gate.value,
			undefined,
		);
	});
}

/** The edit itself, under the project lock. */
async function edit(
	ports: CyclePorts,
	project: ProjectDetail,
	ref: RecordRef,
	asked: EditValues,
	expected: string | null,
	session: WriteSession,
): Promise<Outcome<CycleEdit>> {
	const current = await viewProject(ports.content, entryOf(project));
	const writable = checkProjectWritable(current);
	if (!writable.ok) return writable;
	const read = await readWithIssues(ports.content, current, ports.clock);
	if (!read.ok) return read;
	const found = findRecord(CYCLE, read.value.cycles, ref, current);
	if (!found.ok) return found;
	const file = found.value;
	const { fields, name } = file;
	const shown = shownOf(file);
	const before = read.value.detail(file);

	// A write of this cycle that stopped mid-way and found it changed: written again only by an edit that names
	// its current revision, once the caller has seen it as it is.
	const blocks = session.blocked.filter(
		(entry) =>
			isCycleWrite(entry) &&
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
				hint: `Fix the errors below in an editor; \`shipfr cycle show ${shown}\` lists them.`,
				details: { file: fields.file, diagnostics: before.diagnostics },
			},
		);
	}
	const revision = fields.revision;
	if (expected !== null && !revision.startsWith(expected)) {
		return stale(shown, fields.file, expected, revision);
	}
	const changes = changesOf(asked, before);
	// New dates: still in order, and on no other cycle's days.
	if (changes.some((change) => change.field === "starts" || change.field === "ends")) {
		const dates = {
			starts: asked.starts ?? before.starts ?? "",
			ends: asked.ends ?? before.ends ?? "",
		};
		if (dates.ends < dates.starts) return endsBeforeStarts(dates.starts, dates.ends);
		const clash = overlapping(dates, read.value.cycles, file);
		if (clash !== null) return overlapRefused(shown, dates, clash);
	}
	const result = (
		changed: readonly CycleChange[],
		now: string,
		updatedAt: string | null,
	): CycleEdit => ({
		project: refOf(current),
		cycle: { ...applied(before, changed, read.value.today), revision: now, updated_at: updatedAt },
		change: changed.length === 0 ? "unchanged" : "replaced",
		changes: changed,
		previous_revision: revision,
		revision: now,
	});
	if (changes.length === 0) return success(result([], revision, before.updated_at));

	const body = changes.find((change) => change.field === "body");
	const write = await ports.content.editCycleFields(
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
			publishCycles(ports, current);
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
			return failure("not_found.cycle", `${fields.file} was removed while ShipFR was editing it.`, {
				details: { ref: ref.ref, file: fields.file },
			});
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

/** The values `cycle edit` asks for, checked: absent for not asked, null to clear the title. */
interface EditValues {
	readonly title?: string | null;
	readonly starts?: string;
	readonly ends?: string;
	readonly body?: string;
}

/** A date asked for a cycle: a real calendar date, `YYYY-MM-DD`. */
function parseDate(field: "starts" | "ends", value: string): Outcome<string> {
	if (date(value) === null) return success(value);
	return failure(
		"invalid_input",
		`${JSON.stringify(value)} is not a date: use a real calendar date as YYYY-MM-DD, such as 2026-12-15.`,
		{ details: { field, value } },
	);
}

function parseNewValues(input: Omit<CreateCycleInput, "scope">): Outcome<NewCycleValues> {
	const values: { starts?: string; ends?: string; title?: string; body: string } = { body: "" };
	for (const field of ["starts", "ends"] as const) {
		const given = input[field];
		if (given === undefined) continue;
		const parsed = parseDate(field, given);
		if (!parsed.ok) return parsed;
		values[field] = parsed.value;
	}
	if (values.starts !== undefined && values.ends !== undefined && values.ends < values.starts) {
		return endsBeforeStarts(values.starts, values.ends);
	}
	if (input.title !== undefined) {
		const title = text("title", input.title);
		if (!title.ok) return title;
		values.title = title.value;
	}
	const body = parseBody(input.body ?? "");
	if (!body.ok) return body;
	values.body = body.value;
	return success(values);
}

function parseEditValues(input: Omit<EditCycleInput, "scope">): Outcome<EditValues> {
	const values: { title?: string | null; starts?: string; ends?: string; body?: string } = {};
	if (input.title !== undefined) {
		if (input.title === null) values.title = null;
		else {
			const title = text("title", input.title);
			if (!title.ok) return title;
			values.title = title.value;
		}
	}
	for (const field of ["starts", "ends"] as const) {
		const given = input[field];
		if (given === undefined) continue;
		const parsed = parseDate(field, given);
		if (!parsed.ok) return parsed;
		values[field] = parsed.value;
	}
	if (input.body !== undefined) {
		const body = parseBody(input.body);
		if (!body.ok) return body;
		values.body = body.value;
	}
	if (Object.keys(values).length === 0 && input.expected_revision === undefined) {
		return failure(
			"invalid_input",
			"Nothing to change: give a title, a start or end date, or a body.",
			{
				details: { fields: CYCLE_FIELDS },
			},
		);
	}
	return success(values);
}

/** The values that differ from the cycle's, in `CYCLE_FIELDS` order. */
function changesOf(asked: EditValues, before: CycleDetail): CycleChange[] {
	const changes: CycleChange[] = [];
	for (const field of CYCLE_FIELDS) {
		const value = asked[field];
		if (value === undefined) continue;
		const previous = before[field];
		if (value !== previous) changes.push({ field, previous, value });
	}
	return changes;
}

/** The frontmatter values a change writes; the body goes as the body. Text and dates are double-quoted. */
function fieldEdit(change: CycleChange): FieldEdit[] {
	switch (change.field) {
		case "body":
			return [];
		case "title":
		case "starts":
		case "ends":
			return [{ key: change.field, value: change.value, quote: true }];
	}
}

/** The changes whose bytes the writer changed; the body's new value is the text as written. */
function writtenChanges(
	changes: readonly CycleChange[],
	edited: readonly string[],
	body: string | null,
): CycleChange[] {
	return changes.flatMap((change): CycleChange[] => {
		if (change.field === "body") return body === null ? [] : [{ ...change, value: body }];
		return edited.includes(change.field) ? [change] : [];
	});
}

/** The detail with the changed values in place, and what follows from them (its name, phase and days). */
function applied(detail: CycleDetail, changes: readonly CycleChange[], today: string): CycleDetail {
	let next = detail;
	for (const { field, value } of changes) next = { ...next, [field]: value };
	const title = next.title;
	const name = title ?? (next.id === null ? null : `Cycle ${next.id.slice("cycle-".length)}`);
	const { starts, ends } = next;
	if (starts === null || ends === null || ends < starts) return { ...next, name };
	const phase = today < starts ? "upcoming" : today > ends ? "past" : "current";
	return {
		...next,
		name,
		phase,
		days: daysBetween(starts, ends) + 1,
		days_left: phase === "current" ? daysBetween(today, ends) + 1 : null,
		starts_in: phase === "upcoming" ? daysBetween(today, starts) : null,
	};
}

/** The keys of a new cycle in ADR 0031's order, dates and text quoted as a milestone's are. */
function newFields(
	values: NewCycleValues,
	dates: CycleDates,
	identity: { uid: string; id: string; projectUid: string; createdAt: string },
): NewIssueField[] {
	const fields: NewIssueField[] = [
		{ key: "schema_version", value: FORMAT_VERSION },
		{ key: "uid", value: identity.uid, quote: true },
		{ key: "id", value: identity.id, quote: true },
		{ key: "project_uid", value: identity.projectUid, quote: true },
	];
	if (values.title !== undefined) fields.push({ key: "title", value: values.title, quote: true });
	fields.push(
		{ key: "starts", value: dates.starts, quote: true },
		{ key: "ends", value: dates.ends, quote: true },
		{ key: "created_at", value: identity.createdAt, quote: true },
	);
	return fields;
}

function stale(shown: string, file: string, expected: string, current: string): Outcome<CycleEdit> {
	return failure(
		"conflict.stale_revision",
		`${shown} changed since revision ${short(expected)}: it is now ${short(current)}. Nothing was written.`,
		{
			hint: `Run \`shipfr cycle show ${shown}\` to see the change, then edit again.`,
			details: { file, expected_revision: expected, current_revision: current },
		},
	);
}

/**
 * Moves a cycle's unfinished issues to another cycle (ADR 0031, "Move unfinished to the next cycle"): the issues of
 * `ref` in neither a `done` nor a `canceled` category, each its own `issue edit` of `cycle_uid` (under the project
 * lock, journaled, checked against the revision read here, keyed `<key>:<issue UID>`), so the gates, claims and
 * revisions apply per issue and one that fails stays alone. `to` defaults to `next`: the first cycle starting after
 * `ref` ends. Nothing is rolled back.
 *
 * With an idempotency key the move as a whole is keyed too (`cycle.move-unfinished`): a resend after a lost answer
 * gets the first run's result, every issue it moved included. A resend after a run that stopped part way finds the key
 * pending and goes on: each issue's own key still moves it at most once.
 */
export async function moveUnfinished(
	ports: CyclePorts,
	project: ProjectDetail,
	input: Omit<MoveUnfinishedInput, "scope">,
	editIssue: (input: Omit<EditIssueInput, "scope">) => Promise<Outcome<IssueEdit>>,
): Promise<Outcome<CycleMoveUnfinished>> {
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	// A dry run neither records nor replays a key, as an issue edit's doesn't.
	const opKey = input.dry_run === true ? null : key.value;
	if (opKey !== null) {
		const taken = await ports.locks.withProjectLock(project.uid, () =>
			takeKey<CycleMoveUnfinished>(ports.runtime, ports.clock, {
				key: opKey,
				operation: "cycle.move-unfinished",
				projectUid: project.uid,
				input: { ref: input.ref, to: input.to ?? "next" },
			}),
		);
		if (taken !== null && !(!taken.ok && taken.error.code === "conflict.idempotency_pending")) {
			return taken;
		}
	}
	let outcome: Outcome<CycleMoveUnfinished>;
	try {
		outcome = await moveOnce(ports, project, input, key.value, editIssue);
	} catch (error) {
		if (opKey !== null) await ports.runtime.releaseKey(opKey).catch(() => undefined);
		throw error;
	}
	if (opKey !== null) {
		// A move that ran is the key's answer, issues that failed included; one refused before any issue frees it.
		await ports.locks.withProjectLock(project.uid, () =>
			outcome.ok
				? ports.runtime.completeKey(opKey, outcome, ports.clock.now())
				: ports.runtime.releaseKey(opKey),
		);
	}
	return outcome;
}

async function moveOnce(
	ports: CyclePorts,
	project: ProjectDetail,
	input: Omit<MoveUnfinishedInput, "scope">,
	key: string | null,
	editIssue: (input: Omit<EditIssueInput, "scope">) => Promise<Outcome<IssueEdit>>,
): Promise<Outcome<CycleMoveUnfinished>> {
	const fromWhen = relativeCycle(input.ref);
	const fromRef = fromWhen === null ? parseCycleRef(input.ref) : null;
	if (fromRef !== null && !fromRef.ok) return fromRef;
	const toText = input.to ?? "next";
	const toWhen = relativeCycle(toText);
	const toRef = toWhen === null ? parseCycleRef(toText, "to") : null;
	if (toRef !== null && !toRef.ok) return toRef;

	const read = await readWithIssues(ports.content, project, ports.clock);
	if (!read.ok) return read;
	const { cycles, issues, states, today } = read.value;
	const from =
		fromRef === null
			? cycleWhen(cycles, fromWhen ?? "current", today, project, input.ref)
			: findRecord(CYCLE, cycles, fromRef.value, project);
	if (!from.ok) return from;
	const fromDates = datesOf(from.value);
	const to =
		toRef !== null
			? findRecord(CYCLE, cycles, toRef.value, project)
			: toWhen === "current"
				? cycleWhen(cycles, "current", today, project, toText)
				: // `next` from the cycle moved from: the first one starting after it ends.
					cycleWhen(cycles, "next", fromDates?.ends ?? today, project, toText);
	if (!to.ok) return to;
	const fromUid = from.value.fields.uid;
	const toUid = to.value.fields.uid;
	if (fromUid === null || toUid === null) {
		const broken = fromUid === null ? from.value : to.value;
		return failure(
			"validation.failed",
			`${shownOf(broken)} (${broken.fields.file}) has no readable uid, so no issue can be moved ${fromUid === null ? "from" : "to"} it until the file is fixed.`,
			{ details: { file: broken.fields.file, diagnostics: broken.diagnostics } },
		);
	}
	if (fromUid === toUid) {
		return failure(
			"invalid_input",
			`${shownOf(from.value)} is both the cycle to move from and the one to move to.`,
			{ details: { field: "to", ref: input.ref, to: toText } },
		);
	}
	// A cycle no issue can be put in is refused once, rather than for each issue.
	if (to.value.diagnostics.some((d) => d.severity === "error")) {
		return failure(
			"validation.failed",
			`${shownOf(to.value)} (${to.value.fields.file}) is invalid, so no issue can be moved to it until the file is fixed. Nothing was written.`,
			{ details: { file: to.value.fields.file, diagnostics: to.value.diagnostics } },
		);
	}
	// Moving into a cycle that has ended is allowed, and said.
	const toDates = datesOf(to.value);
	const warnings: Diagnostic[] =
		toDates !== null && toDates.ends < today
			? [
					{
						code: "cycle.past",
						severity: "warning",
						message: `${shownOf(to.value)} ended on ${toDates.ends}: its issues are moved into a past cycle.`,
					},
				]
			: [];
	const unfinished = issues.filter(({ detail }) => {
		if (detail.cycle_uid !== fromUid) return false;
		const category = states.find((state) => state.slug === detail.status)?.category;
		return category !== "done" && category !== "canceled";
	});
	const dryRun = input.dry_run === true;
	const moved: MovedIssue[] = [];
	for (const { detail } of unfinished) {
		const ref = detail.uid ?? detail.id ?? detail.file;
		const edited = await editIssue({
			ref,
			cycle: toUid,
			...(detail.revision === null ? {} : { expected_revision: detail.revision }),
			...(key === null || detail.uid === null
				? {}
				: { idempotency_key: itemKeyOf(key, detail.uid) }),
			...(dryRun ? { dry_run: true } : {}),
			...(input.actor === undefined ? {} : { actor: input.actor }),
		});
		if (!edited.ok) {
			moved.push({
				issue: summarizeIssue(detail),
				result: "failed",
				revision: null,
				error: { code: edited.error.code, message: edited.error.message },
			});
			continue;
		}
		moved.push({
			issue: edited.value.issue,
			result: edited.value.change === "unchanged" ? "unchanged" : "changed",
			revision: edited.value.revision,
			error: null,
		});
	}
	const count = (result: MovedIssue["result"]): number =>
		moved.filter((item) => item.result === result).length;
	const fromLink = cycleLinkOf(cycles, fromUid, today);
	const toLink = cycleLinkOf(cycles, toUid, today);
	if (fromLink === null || toLink === null) throw new Error("a cycle with a uid has no link");
	return success(
		{
			project: refOf(project),
			from: fromLink,
			to: toLink,
			dry_run: dryRun,
			issues: moved,
			counts: { changed: count("changed"), unchanged: count("unchanged"), failed: count("failed") },
		},
		warnings,
	);
}
