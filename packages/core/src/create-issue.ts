import {
	type CreateIssueInput,
	type Diagnostic,
	FORMAT_VERSION,
	type IssueCreate,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { formatNewFile, parseSource } from "@shipfr/markdown";
import { attributionOf, parseActor } from "./claims.ts";
import { hidesAdded, newIssueBody } from "./criteria.ts";
import { loadCycles, localToday, resolveCycleAsk } from "./cycles.ts";
import { findDocument, refusedDocument } from "./docs.ts";
import { type NewIssueValues, parseNewIssueValues, statusWord } from "./edit-values.ts";
import { EPIC, loadEpics, readEpicsForLinks } from "./epics.ts";
import { publish } from "./events.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { heldNumbers, numbersOfId } from "./issue-ids.ts";
import { ISSUES_FOLDER, type IssueFile, viewIssue } from "./issue-view.ts";
import { loadIssues, refOf } from "./issues.ts";
import { dryRunWrite, journaledWrite, type WriteSession } from "./journal.ts";
import { moveReasons, parseDryRun, refusedMove } from "./move.ts";
import { failure, success } from "./outcome.ts";
import { resolveParent } from "./parents.ts";
import { resolveLinkTarget, unresolvedLink } from "./planning-records.ts";
import type {
	Clock,
	ContentStore,
	EventSink,
	GitReader,
	IdGenerator,
	NewIssueField,
	ProjectLocks,
	Registry,
	RuntimeStore,
} from "./ports.ts";
import { entryOf, viewProject } from "./project-view.ts";
import { loadReleases, resolveReleaseTarget } from "./releases.ts";
import { wholeSeconds } from "./time.ts";
import { checkWorkflowValid, readWorkflow, statesOf } from "./workflow.ts";
import { decorate, withWriteLock } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";

interface CreatePorts {
	readonly content: ContentStore;
	readonly registry: Registry;
	readonly git: GitReader;
	readonly locks: ProjectLocks;
	readonly clock: Clock;
	readonly ids: IdGenerator;
	readonly runtime: RuntimeStore;
	readonly events?: EventSink;
}

/** How often a name that appeared after the scan is numbered again before giving up. */
const ATTEMPTS = 3;
const MAX_SLUG = 50;

/**
 * Creates an issue (SHIP-23): every value is checked first. Under the project lock, core reads the project and every
 * issue file again, takes the next readable number (ADR 0001 Identity), names the file `<id>-<slug>.md` and asks the
 * writer to create it, never over an existing file, recorded in the write journal (`journaledWrite`). Each document
 * it links must be a document of the project then, as `issue edit --add-doc` checks it (SHIP-305.1). The new issue
 * is read back as `issue show` reads it. With an idempotency key, a repeated call returns the first one's result.
 */
export async function createIssue(
	ports: CreatePorts,
	project: ProjectDetail,
	input: Omit<CreateIssueInput, "scope">,
): Promise<Outcome<IssueCreate>> {
	// The workflow as it is now, to check a status before the lock; it is read again, and the status with it, under it.
	const before = await readWorkflow(ports.content, project);
	const values = parseNewIssueValues(input, before.definition === null ? null : statesOf(before));
	if (!values.ok) return values;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	let actor: string | null = null;
	if (input.actor !== undefined) {
		const parsed = parseActor(input.actor);
		if (!parsed.ok) return parsed;
		actor = parsed.value;
	}
	// A dry run (SHIP-300.6): every check, nothing written, and a key neither recorded nor replayed.
	const dry = parseDryRun(input.dry_run);
	if (!dry.ok) return dry;
	const dryRun = dry.value;
	// The actor says who asks, not what is asked: a retry from another caller with the same key still matches.
	const { actor: _actor, dry_run: _dryRun, ...asked } = input;
	const keyed =
		key.value === null || dryRun
			? null
			: {
					key: key.value,
					operation: "issue.create" as const,
					projectUid: project.uid,
					input: asked,
				};

	// A dry run reads as `issue show` does, without the lock (whose file it would create); the write checks again.
	return withWriteLock(
		ports,
		project,
		async (gate) => {
			const run = (session: WriteSession): Promise<Outcome<IssueCreate>> =>
				create(ports, project, values.value, session, actor, dryRun);
			return decorate(
				await (dryRun
					? dryRunWrite(ports, project, run)
					: journaledWrite(ports, project, "issue.create", keyed, run)),
				gate.value,
				undefined,
			);
		},
		dryRun,
	);
}

/** The create itself, under the project lock, each attempt at a name recorded in the write journal. */
async function create(
	ports: CreatePorts,
	project: ProjectDetail,
	values: NewIssueValues,
	session: WriteSession,
	actor: string | null,
	dryRun: boolean,
): Promise<Outcome<IssueCreate>> {
	// Read again under the lock: another writer may have changed the project since it was resolved.
	const current = await viewProject(ports.content, entryOf(project));
	const writable = checkProjectWritable(current);
	if (!writable.ok) return writable;
	// While the workflow is invalid no issue is written (ADR 0012); a new issue starts in its first state.
	const workflow = checkWorkflowValid(current, await readWorkflow(ports.content, current));
	if (!workflow.ok) return workflow;
	const { states } = workflow.value;
	const status =
		values.status === undefined
			? success(states[0]?.slug ?? "")
			: statusWord(values.status, states);
	if (!status.ok) return status;
	// Each linked path must be a document of the project now (ADR 0010), as an edit links one; the file gets its
	// listed spelling. A refusal writes nothing.
	let documents: string[] | undefined;
	if (values.documents !== undefined) {
		documents = [];
		for (const path of values.documents) {
			const found = await findDocument(ports.content, current, path);
			if (found.kind === "refused") return refusedDocument(current, path, found);
			if (!documents.includes(found.document.path)) documents.push(found.document.path);
		}
	}
	const decided = {
		...values,
		status: status.value,
		...(documents === undefined ? {} : { documents }),
	};
	const projectKey = current.key ?? "";
	const uid = ports.ids.uuid();
	const createdAt = wholeSeconds(ports.clock.now());
	// The workflow's Definition of Done is copied into the new issue, after its acceptance criteria (ADR 0012).
	const body = newIssueBody(
		decided.body,
		decided.acceptanceCriteria,
		workflow.value.definition_of_done,
	);
	const added = decided.acceptanceCriteria.length + workflow.value.definition_of_done.length;
	const open = hidesAdded(decided.body, body, added);
	if (open !== null) {
		return failure(
			"invalid_input",
			`The code block opened at line ${open} of the body is never closed, so it would hide the ${decided.acceptanceCriteria.length === 0 ? "Definition of Done" : "acceptance criteria"} written after it. Nothing was written.`,
			{
				hint: "Close the block with the same ``` or ~~~ it opens with.",
				details: { field: "body", reason: "unclosed_fence", line: open },
			},
		);
	}
	// Creating an issue in a state runs that state's gates against it (ADR 0012): it has no claim, and its items are
	// unchecked.
	const reasons = moveReasons(
		workflow.value,
		null,
		decided.status,
		{ blockedBy: [], body },
		{ holdsClaim: false, files: [] },
	);
	if (reasons.length > 0) {
		return refusedMove(workflow.value, { shown: null, file: null }, null, decided.status, reasons);
	}

	let name = "";
	let epicWarnings: Diagnostic[] = [];
	for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
		const loaded = await loadIssues(ports.content, current);
		if (!loaded.ok) return loaded;
		// A child (ADR 0017) takes the parent's ID, `.` and the next number under it; a top-level issue the next
		// first number.
		let parent: { readonly uid: string; readonly id: string } | null = null;
		if (values.parent !== undefined) {
			const found = resolveParent(loaded.value, values.parent, current);
			if (!found.ok) return found;
			parent = found.value;
		}
		// Its epic (ADR 0031): the one asked for (a valid file), none for null, and else a child's parent's, copied
		// as a stored key (call 3), as written in the parent's file; one that names no epic is copied with the
		// warning `link.epic_unresolved`, as the child's reads give it.
		let epicUid: string | null = null;
		epicWarnings = [];
		if (values.epic !== undefined && values.epic !== null) {
			const epics = await loadEpics(ports.content, current);
			if (!epics.ok) return epics;
			const found = resolveLinkTarget(EPIC, epics.value, values.epic, current);
			if (!found.ok) return found;
			epicUid = found.value.uid;
		} else if (values.epic === undefined && parent !== null) {
			const uid = parent.uid;
			epicUid = loaded.value.find(({ detail }) => detail.uid === uid)?.detail.epic_uid ?? null;
			if (epicUid !== null) {
				const epics = await readEpicsForLinks(ports.content, current);
				epicWarnings = [...epics.warnings, ...unresolvedLink(EPIC, epics.files, epicUid)];
			}
		}
		// Its cycle (ADR 0031): the one asked for (a valid file, or the current or next by today's local date); a
		// child's parent's cycle is not copied, as a cycle is planned issue by issue.
		let cycleUid: string | null = null;
		if (values.cycle !== undefined && values.cycle !== null) {
			const cycles = await loadCycles(ports.content, current);
			if (!cycles.ok) return cycles;
			const found = resolveCycleAsk(cycles.value, values.cycle, localToday(ports.clock), current);
			if (!found.ok) return found;
			cycleUid = found.value.uid;
		}
		// Its release (ADR 0031): only the planned one asked for; a child never copies its parent's.
		let releaseUid: string | null = null;
		if (values.release !== undefined && values.release !== null) {
			const releases = await loadReleases(ports.content, current);
			if (!releases.ok) return releases;
			const found = resolveReleaseTarget(releases.value, values.release, current);
			if (!found.ok) return found;
			releaseUid = found.value.uid;
		}
		const id =
			parent === null
				? `${projectKey}-${nextNumber(loaded.value, projectKey)}`
				: `${parent.id}.${nextChildNumber(loaded.value, parent.id, projectKey)}`;
		name = fileName(id, values.title);
		const fields = newIssueFields(decided, {
			uid,
			id,
			projectUid: current.uid,
			createdAt,
			parentUid: parent?.uid ?? null,
			epicUid,
			cycleUid,
			releaseUid,
		});
		if (dryRun) {
			// The issue as the file would read: the bytes the writer would make, read as `issue show` reads a file.
			const bytes = formatNewFile(fields, body);
			const read = { kind: "read" as const, source: parseSource(bytes), modifiedAt: null };
			const would = viewIssue(
				name,
				read,
				current.uid,
				states.map((state) => state.slug),
			);
			return success(
				{ project: refOf(current), issue: would.detail, dry_run: true as const },
				epicWarnings,
			);
		}
		const write = await ports.content.createIssueFile(
			current.path,
			name,
			{ fields, body },
			session.attempt({ issueUid: uid, issueId: id, expectedRevision: null }),
		);
		if (write.kind === "exists") {
			await session.discard();
			continue;
		}
		session.wrote();

		const after = await loadIssues(ports.content, current);
		if (!after.ok) return after;
		const created = after.value.find((file) => file.name === name);
		if (created === undefined) {
			return failure(
				"not_found.issue",
				`${ISSUES_FOLDER}/${name} was removed just after ShipFR created it.`,
				{ details: { file: `${ISSUES_FOLDER}/${name}` } },
			);
		}
		publish(ports.events, {
			kind: "issue.created",
			origin: "shipfr",
			project: { uid: current.uid, key: current.key, path: current.path },
			issue: { uid: created.detail.uid, id: created.detail.id, file: name, previous_file: null },
			revision: created.detail.revision,
			fields: null,
			...attributionOf(null, actor),
		});
		return success({ project: refOf(current), issue: created.detail }, epicWarnings);
	}
	return failure(
		"conflict.issue_exists",
		`${ISSUES_FOLDER}/${name} appeared while ShipFR was creating it, ${ATTEMPTS} times; nothing was written.`,
		{
			hint: "Another program is writing issue files here. Try again when it has finished.",
			details: { file: `${ISSUES_FOLDER}/${name}` },
		},
	);
}

/**
 * One more than the highest number held by any issue file: its frontmatter `id` as written, whatever its key or
 * case and even when it breaks its rule, and its name's ID prefix. Counting more can only skip a number, never
 * reuse one.
 */
function nextNumber(files: readonly IssueFile[], projectKey: string): bigint {
	let highest = 0n;
	for (const numbers of heldIds(files, projectKey)) {
		const first = numbers[0];
		if (first !== undefined && first > highest) highest = first;
	}
	return highest + 1n;
}

/**
 * One more than the highest last number of any ID that is `parent` plus exactly one `.m`, in a frontmatter `id` or a
 * file name (ADR 0017, Allocation). It counts IDs, not current children, so a child moved to another parent still
 * holds its number.
 */
function nextChildNumber(files: readonly IssueFile[], parent: string, projectKey: string): bigint {
	const under = numbersOfId(parent).map((n) => BigInt(n));
	let highest = 0n;
	for (const numbers of heldIds(files, projectKey)) {
		if (numbers.length !== under.length + 1) continue;
		if (!under.every((n, i) => numbers[i] === n)) continue;
		const last = numbers[under.length] as bigint;
		if (last > highest) highest = last;
	}
	return highest + 1n;
}

/**
 * The numbers each issue file holds: its frontmatter `id` as written, whatever its key or case and even when it breaks
 * its rule, and its name's ID prefix (`ATL-42-...`, `ATL-042.md`, `ATL-42.1-...`). A lowercase prefix
 * (`release-2026-plan.md`) is not an ID unless it is the project's own key in another case (`atl-7-x.md`).
 */
function* heldIds(files: readonly IssueFile[], projectKey: string): Generator<readonly bigint[]> {
	for (const file of files) {
		const { rawId } = file;
		if (typeof rawId === "number") {
			if (Number.isSafeInteger(rawId) && rawId > 0) yield [BigInt(rawId)];
		} else if (rawId !== null) {
			const held = heldNumbers(rawId, "id");
			if (held !== null) yield held.numbers;
		}
		const named = heldNumbers(file.name, "name");
		if (named === null) continue;
		const { key } = named;
		if (key === key.toUpperCase() || key.toUpperCase() === projectKey) yield named.numbers;
	}
}

/** `<id>-<slug>.md`, or `<id>.md` when the title has no letters or digits ShipFR can use (ADR 0001 File names). */
function fileName(id: string, title: string): string {
	const slug = slugOf(title);
	return slug === "" ? `${id}.md` : `${id}-${slug}.md`;
}

/**
 * Lowercase ASCII letters, digits and single hyphens, at most 50 characters, cut at a word boundary. Accents are
 * dropped (`Café` gives `cafe`); a single word longer than 50 characters is cut at 50.
 */
export function slugOf(title: string): string {
	const words = title
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	if (words.length <= MAX_SLUG) return words;
	const head = words.slice(0, MAX_SLUG);
	if (words[MAX_SLUG] === "-") return head;
	const boundary = head.lastIndexOf("-");
	return boundary > 0 ? head.slice(0, boundary) : head;
}

/** The keys of a new issue in ADR 0001's order, quoted as in its example; optional keys only when given. */
function newIssueFields(
	values: NewIssueValues & { readonly status: string },
	identity: {
		readonly uid: string;
		readonly id: string;
		readonly projectUid: string;
		readonly createdAt: string;
		readonly parentUid: string | null;
		readonly epicUid: string | null;
		readonly cycleUid: string | null;
		readonly releaseUid: string | null;
	},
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
	// ADR 0017's order: `type` and `parent_uid` after `created_at`; then the epic's and the cycle's UIDs (ADR 0031).
	if (values.type !== undefined) fields.push({ key: "type", value: values.type });
	if (identity.parentUid !== null) {
		fields.push({ key: "parent_uid", value: identity.parentUid, quote: true });
	}
	if (identity.epicUid !== null) {
		fields.push({ key: "epic_uid", value: identity.epicUid, quote: true });
	}
	if (identity.cycleUid !== null) {
		fields.push({ key: "cycle_uid", value: identity.cycleUid, quote: true });
	}
	if (identity.releaseUid !== null) {
		fields.push({ key: "release_uid", value: identity.releaseUid, quote: true });
	}
	if (values.priority !== undefined) fields.push({ key: "priority", value: values.priority });
	if (values.assignee !== undefined) {
		fields.push({ key: "assignee", value: values.assignee, quote: true });
	}
	if (values.delegate !== undefined) {
		fields.push({ key: "delegate", value: values.delegate, quote: true });
	}
	if (values.labels !== undefined) fields.push({ key: "labels", value: values.labels });
	if (values.estimate !== undefined) {
		const { value, unit } = values.estimate;
		fields.push({ key: "estimate", value: { value, unit } });
	}
	if (values.due !== undefined) fields.push({ key: "due", value: values.due, quote: true });
	// After `due`: where an edit inserts `documents` on an issue that has none (ADR 0010).
	if (values.documents !== undefined) fields.push({ key: "documents", value: values.documents });
	return fields;
}
