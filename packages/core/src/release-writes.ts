import {
	type CreateReleaseInput,
	type EditReleaseInput,
	FORMAT_VERSION,
	type IssueDetail,
	type Outcome,
	type ProjectDetail,
	type ProjectRepository,
	RELEASE_FIELDS,
	RELEASE_STATUSES,
	RELEASES_FOLDER,
	type ReleaseChange,
	type ReleaseCreate,
	type ReleaseDetail,
	type ReleaseEdit,
	type ReleaseShip,
	type ReleaseSource,
	type ReleaseStatus,
	type ShipIssue,
	type ShipIssueEdit,
	type WorkflowState,
} from "@shipfr/contracts";
import { revisionOf } from "@shipfr/markdown";
import { slugOf } from "./create-issue.ts";
import { editIssue, parseExpectedRevision, short } from "./edit-issue.ts";
import { parseBody, parseDue, text } from "./edit-values.ts";
import { publish } from "./events.ts";
import { canonicalRequest, parseIdempotencyKey } from "./idempotency.ts";
import { loadProjectIssues, refOf } from "./issues.ts";
import {
	dryRunWrite,
	interrupted,
	isReleaseWrite,
	journaledWrite,
	type WriteSession,
} from "./journal.ts";
import { caught, failure, success } from "./outcome.ts";
import { nextRecordId, recordNameId } from "./planning-records.ts";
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
	ReviewSeals,
	RuntimeStore,
} from "./ports.ts";
import { entryOf, viewProject } from "./project-view.ts";
import { bodyIsEmpty, type NoteIssue, regeneratedNotes, releaseNotes } from "./release-notes.ts";
import { createdRelease, readWithIssues } from "./release-views.ts";
import {
	FULL_COMMIT,
	findRelease,
	loadReleases,
	parseReleaseRef,
	RELEASE,
	type ReleaseFile,
	type ReleaseRef,
	releaseValues,
	resolveReleaseTarget,
	URL_FORM,
} from "./releases.ts";
import { revisionRequired, WHOLE_BODY } from "./revision-required.ts";
import { wholeSeconds } from "./time.ts";
import { statesOf } from "./workflow.ts";
import { decorate, gateWrite } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";

// The release writes (ADR 0031, calls 5 and 6): create, edit, ship and roll back, each one write of the release file.
// A ship that leaves out or moves the open issues first writes those issues, one edit each, before the ship's own write.

interface ReleasePorts {
	readonly content: ContentStore;
	readonly registry: Registry;
	readonly git: GitReader;
	readonly locks: ProjectLocks;
	readonly clock: Clock;
	readonly ids: IdGenerator;
	readonly runtime: RuntimeStore;
	/** For the issue edits of `--leave-out` and `--move-open-to`, which go through `editIssue`. */
	readonly seals: ReviewSeals;
	readonly events?: EventSink;
}

/**
 * Says a release file was written (ADR 0031): `project.edited` with `fields: ["releases"]`, as an epic write is said,
 * so clients read the project's releases again. The revision is the descriptor's, which a release write leaves alone.
 */
function publishReleases(ports: ReleasePorts, project: ProjectDetail): void {
	publish(ports.events, {
		kind: "project.edited",
		origin: "shipfr",
		project: { uid: project.uid, key: project.key, path: project.path },
		issue: null,
		revision: project.descriptor.revision,
		fields: ["releases"],
	});
}

/** How often a name that appeared after the scan is numbered again before giving up. */
const ATTEMPTS = 3;
const UID_FORM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The values a new release gets, checked. */
interface NewReleaseValues {
	readonly version: string;
	readonly title?: string;
	readonly due?: string;
	readonly tag?: string;
	readonly url?: string;
	readonly body: string;
}

/**
 * Creates a planned release (ADR 0031): every value is checked first. Under the project lock, core reads the project
 * and its release files again, refuses a version another release has (`release.version_taken`), takes the next ID
 * (`release-<n+1>`), names the file `<id>-<version slug>.md` and asks the writer to create it, never over an existing
 * file, recorded in the write journal. With an idempotency key, a repeated call returns the first one's result.
 */
export async function createRelease(
	ports: ReleasePorts,
	project: ProjectDetail,
	input: Omit<CreateReleaseInput, "scope">,
): Promise<Outcome<ReleaseCreate>> {
	const values = parseNewValues(input);
	if (!values.ok) return values;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	const keyed =
		key.value === null
			? null
			: { key: key.value, operation: "release.create" as const, projectUid: project.uid, input };
	return ports.locks.withProjectLock(project.uid, async () => {
		// A paused project writes nothing and settles no journal entry (ADR 0008).
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		return decorate(
			await journaledWrite(ports, project, "release.create", keyed, async (session) => {
				// Read again under the lock: another writer may have changed the project since it was resolved.
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const uid = ports.ids.uuid();
				const createdAt = wholeSeconds(ports.clock.now());
				let name = "";
				for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
					const loaded = await loadReleases(ports.content, current);
					if (!loaded.ok) return loaded;
					const taken = versionTaken(loaded.value, values.value.version, null);
					if (taken !== null) return taken;
					const id = nextRecordId(RELEASE, loaded.value);
					const slug = slugOf(values.value.version);
					name = slug === "" ? `${id}.md` : `${id}-${slug}.md`;
					const write = await ports.content.createReleaseFile(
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
					publishReleases(ports, current);
					return createdRelease(ports.content, current, name);
				}
				return failure(
					"conflict.issue_exists",
					`${RELEASES_FOLDER}/${name} appeared while ShipFR was creating it, ${ATTEMPTS} times; nothing was written.`,
					{
						hint: "Another program is writing release files here. Try again when it has finished.",
						details: { file: `${RELEASES_FOLDER}/${name}` },
					},
				);
			}),
			gate.value,
			undefined,
		);
	});
}

/** What `release edit` asks for, checked: absent for not asked, null to clear. */
interface EditValues {
	readonly version?: string;
	readonly title?: string | null;
	readonly due?: string | null;
	readonly tag?: string | null;
	readonly url?: string | null;
	readonly body?: string;
	readonly status?: ReleaseStatus;
	/** A ship's: the commit and repository given, else read from the bound checkout. */
	readonly commit?: string;
	readonly repository?: string;
	readonly leaveOut: boolean;
	readonly moveOpenTo?: ReleaseRef;
	/** A roll back's. */
	readonly reason?: string;
	/** Replace the body with the notes regenerated from what shipped (ADR 0031). */
	readonly regenerate?: true;
}

/**
 * Changes a release in one revision-checked, journaled write of its file (ADR 0031). Every value is checked first.
 *
 * - **Ship** is `status: released` on a planned release: it writes `status`, `released_at`, `source` (from the commit
 *   given, else the bound checkout's HEAD; none without a repository binding) and `shipped`, the UIDs of the issues
 *   planned for it in a done-category state, in readable-number order. An issue in neither a done nor a canceled
 *   state refuses it (`release.open_issues`), unless `leave_out` clears its `release_uid` or `move_open_to` files it
 *   into another planned release first: one issue edit each, keyed from this write's key, each reported. Those edits
 *   run only once every other check of the ship has passed, so a ship refused for any other reason changes no issue.
 *   Canceled issues are left out of `shipped` and named. No issue file is written by the ship itself.
 * - **Roll back** is `status: rolled_back` on a released release, with a reason: it writes `status`, `rolled_back_at`
 *   and `rollback_reason`, and touches no issue.
 * - The other values (title, due date, tag, URL, body) change in any status; the version only while the release is
 *   planned (`release.wrong_status` after), and a version another release has is `release.version_taken`.
 */
export async function editRelease(
	ports: ReleasePorts,
	project: ProjectDetail,
	input: Omit<EditReleaseInput, "scope">,
	/** The project the caller named (`scope.project`), if any, for the command a refusal names. */
	named?: string,
): Promise<Outcome<ReleaseEdit>> {
	const asked = parseEditValues(input);
	if (!asked.ok) return asked;
	const ref = parseReleaseRef(input.ref);
	if (!ref.ok) return ref;
	const expected = parseExpectedRevision(input.expected_revision);
	if (!expected.ok) return expected;
	// A whole body replaces what the caller must have read (ADR 0035).
	const replaces =
		input.body !== undefined
			? WHOLE_BODY
			: input.regenerate_notes === true
				? "Regenerating the notes replaces the body, which you must have read"
				: null;
	if (replaces !== null) {
		const refused = revisionRequired<ReleaseEdit>(
			input.expected_revision,
			"release",
			input.ref,
			replaces,
			named,
		);
		if (refused !== undefined) return refused;
	}
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	const { idempotency_key: _key, actor: _actor, ...submitted } = input;
	// A regenerate's revision is the one its diff was read at: a precondition, not part of what it asks. A resend after a
	// lost answer reads the file again, at the revision the first write left, and still replays the first result.
	const { expected_revision: _revision, ...request } = submitted;
	const keyed =
		key.value === null
			? null
			: {
					key: key.value,
					operation: "release.edit" as const,
					projectUid: project.uid,
					input: {
						...(asked.value.regenerate === true ? request : submitted),
						idempotency_key: key.value,
					},
				};

	// The open issues first, each in its own write and outside the release's lock, which an issue edit takes itself;
	// and only after the ship's other checks pass, made by the same code the locked ship runs.
	let open: ShipIssueEdit[] = [];
	if (
		asked.value.status === "released" &&
		(asked.value.leaveOut || asked.value.moveOpenTo !== undefined)
	) {
		const checked = await preflight(
			ports,
			project,
			ref.value,
			asked.value,
			expected.value,
			key.value,
		);
		if (!checked.ok) return checked;
		if (checked.value !== null) {
			const moved = await settleOpen(ports, project, checked.value, key.value, input.actor);
			if (!moved.ok) return moved;
			open = moved.value;
		}
	}

	const shipped = await ports.locks.withProjectLock(project.uid, async () => {
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		return decorate(
			await journaledWrite<ReleaseEdit>(ports, project, "release.edit", keyed, (session) =>
				edit(ports, project, ref.value, asked.value, expected.value, open, session),
			),
			gate.value,
			undefined,
		);
	});
	// A ship that fails after its issue edits landed says what they did, so the caller sees what changed.
	if (shipped.ok || !open.some((issue) => issue.result === "changed")) return shipped;
	return {
		...shipped,
		error: {
			...shipped.error,
			details: { ...(shipped.error.details ?? {}), open },
		},
	};
}

/** What the open issues' edits need, from a ship whose other checks passed. */
interface OpenPlan {
	/** The release being shipped. */
	readonly releaseUid: string;
	readonly releaseShown: string;
	/** The release the open issues move to; null to leave them out. */
	readonly target: string | null;
	readonly targetShown: string | null;
	/** Issues a first attempt with the same key already edited, by UID, as their receipts tell it. */
	readonly settled: ReadonlyMap<string, ShipIssueEdit>;
}

/**
 * The ship's checks before its open issues are edited (ADR 0031, call 3-A: a refused ship writes nothing): under the
 * project lock, with a session that writes nothing, the locked ship's own checks but the open-issue one (the project,
 * the file's state and revision, an interrupted write, the status, the version and the source), then the target of
 * `move_open_to`. Null when the release isn't planned: the locked ship refuses it, or a retry replays its answer.
 */
async function preflight(
	ports: ReleasePorts,
	project: ProjectDetail,
	ref: ReleaseRef,
	asked: EditValues,
	expected: string | null,
	key: string | null,
): Promise<Outcome<OpenPlan | null>> {
	return ports.locks.withProjectLock(project.uid, async () => {
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		const releases = await loadReleases(ports.content, project);
		if (!releases.ok) return releases;
		const found = findRelease(releases.value, ref, project);
		if (!found.ok) return found;
		if (found.value.fields.status !== "planned" || found.value.fields.uid === null) {
			return success(null);
		}
		const prepared = await dryRunWrite(ports, project, (session) =>
			prepare(ports, project, ref, asked, expected, session, { openCheck: false, dryRun: true }),
		);
		if (!prepared.ok) return prepared;
		const { file, current, issues } = prepared.value;
		const releaseUid = file.fields.uid as string;
		let target: string | null = null;
		let targetShown: string | null = null;
		if (asked.moveOpenTo !== undefined) {
			const resolved = resolveReleaseTarget(releases.value, asked.moveOpenTo, project);
			if (!resolved.ok) return resolved;
			if (resolved.value.uid === releaseUid) {
				return failure(
					"invalid_input",
					"The open issues can't move to the release being shipped: name another planned release.",
					{ details: { field: "move_open_to", ref: asked.moveOpenTo.ref } },
				);
			}
			target = resolved.value.uid;
			targetShown = releases.value.find((r) => r.fields.uid === target)?.fields.id ?? target;
		}
		const settled =
			key === null
				? new Map<string, ShipIssueEdit>()
				: await settledBefore(ports, current, issues, releaseUid, target, targetShown, key);
		return success({
			releaseUid,
			releaseShown: releaseValues(file).version ?? file.fields.id ?? file.name,
			target,
			targetShown,
			settled,
		});
	});
}

/** The longest ship key kept as written in a per-issue key: with `:` and a 36-character UID it fits 128. */
const ISSUE_KEY_PREFIX_MAX = 90;
const encoder = new TextEncoder();

/**
 * The per-issue key of a ship's open-issue edit: `<key>:<issue UID>`. A ship key too long for that is replaced by
 * `h-` and the SHA-256 of the whole key, so two keys that share their first characters never share an issue's key.
 */
function issueKey(key: string, uid: string): string {
	const prefix =
		key.length <= ISSUE_KEY_PREFIX_MAX
			? key
			: `h-${revisionOf(encoder.encode(key)).slice("sha256:".length)}`;
	return `${prefix}:${uid}`;
}

/** The issue edit a ship makes for one open issue: its release cleared, or set to the target. */
function issueEditInput(
	uid: string,
	target: string | null,
): { ref: string; release: string | null } {
	return { ref: uid, release: target };
}

/**
 * The issues a first attempt of this ship (the same key) already left out or moved, which are no longer open in the
 * release: each issue now where the edit puts it whose per-issue key holds a finished receipt for that edit. A key
 * this finds free is freed again at once, under the project lock the caller holds.
 */
async function settledBefore(
	ports: ReleasePorts,
	project: ProjectDetail,
	issues: readonly IssueDetail[],
	releaseUid: string,
	target: string | null,
	targetShown: string | null,
	key: string,
): Promise<Map<string, ShipIssueEdit>> {
	const settled = new Map<string, ShipIssueEdit>();
	for (const detail of issues) {
		if (detail.uid === null || detail.release_uid === releaseUid) continue;
		if ((detail.release_uid ?? null) !== target) continue;
		const perIssue = issueKey(key, detail.uid);
		const state = await ports.runtime.reserveKey({
			key: perIssue,
			operation: "issue.edit",
			projectUid: project.uid,
			request: canonicalRequest("issue.edit", project.uid, issueEditInput(detail.uid, target)),
			now: ports.clock.now(),
		});
		if (state.kind === "new") {
			await ports.runtime.releaseKey(perIssue);
			continue;
		}
		if (state.kind !== "done" || !state.receipt.ok) continue;
		const receipt = state.receipt.value as { readonly change?: string };
		settled.set(detail.uid, {
			...shipIssueOf(detail),
			result: receipt.change === "replaced" ? "changed" : "unchanged",
			moved_to: target === null ? null : targetShown,
		});
	}
	return settled;
}

/**
 * Leaves out or moves each open issue planned for the release (ADR 0031, call 6), one issue edit each, keyed
 * `<key>:<issue UID>` so a retry repeats each at most once, with the issues a first attempt already edited. Done
 * before the ship takes the lock; the ship checks the issues again under it. Any edit that fails refuses the ship,
 * with every issue's result.
 */
async function settleOpen(
	ports: ReleasePorts,
	project: ProjectDetail,
	plan: OpenPlan,
	key: string | null,
	actor: string | undefined,
): Promise<Outcome<ShipIssueEdit[]>> {
	const issues = await loadProjectIssues(ports.content, project);
	if (!issues.ok) return issues;
	const states = statesOf(issues.value.workflow);
	const { target } = plan;
	const results: ShipIssueEdit[] = [];
	for (const { detail } of issues.value.files) {
		if (detail.uid === null) continue;
		const uid = detail.uid;
		const before = plan.settled.get(uid);
		const open =
			detail.release_uid === plan.releaseUid && categoryOf(detail.status, states) === "open";
		if (!open) {
			if (before !== undefined) results.push(before);
			continue;
		}
		const edited = await editIssue(ports, project, {
			...issueEditInput(uid, target),
			...(key === null ? {} : { idempotency_key: issueKey(key, uid) }),
			...(actor === undefined ? {} : { actor }),
		}).catch((error: unknown) => caught<never>(error));
		const named = shipIssueOf(detail);
		results.push(
			edited.ok
				? {
						...named,
						result: edited.value.change === "replaced" ? "changed" : "unchanged",
						moved_to: target === null ? null : plan.targetShown,
					}
				: {
						...named,
						result: "failed",
						moved_to: null,
						error: { code: edited.error.code, message: edited.error.message },
					},
		);
	}
	const failed = results.filter((r) => r.result === "failed");
	if (failed.length > 0) {
		return failure(
			"release.open_issues",
			`${failed.length} of the ${results.length} open issues of ${plan.releaseShown} could not be ${target === null ? "left out" : "moved"}, so it was not shipped.`,
			{
				hint: "Fix what each failed issue's error says, then ship again.",
				details: {
					issues: failed.map(({ result: _r, moved_to: _m, error: _e, ...issue }) => issue),
					open: results,
				},
			},
		);
	}
	return success(results);
}

/** A release edit checked and planned, before its write. */
interface Prepared {
	readonly current: ProjectDetail;
	readonly issues: readonly IssueDetail[];
	readonly file: ReleaseFile;
	readonly shown: string;
	readonly before: ReleaseDetail;
	readonly revision: string;
	readonly changes: ReleaseChange[];
	readonly ship: Omit<ReleaseShip, "open"> | undefined;
}

/**
 * Every check of a release edit and the changes it makes, writing nothing: the project, the file's state, an
 * interrupted write of it, the revision, the version, the status move, and a ship's issues and source. `openCheck`
 * false leaves out the open-issue refusal (the check before a ship's open issues are edited); `dryRun` reads an
 * interrupted write without dropping it.
 */
async function prepare(
	ports: ReleasePorts,
	project: ProjectDetail,
	ref: ReleaseRef,
	asked: EditValues,
	expected: string | null,
	session: WriteSession,
	{ openCheck, dryRun }: { readonly openCheck: boolean; readonly dryRun: boolean },
): Promise<Outcome<Prepared>> {
	const current = await viewProject(ports.content, entryOf(project));
	const writable = checkProjectWritable(current);
	if (!writable.ok) return writable;
	const issues = await loadProjectIssues(ports.content, current);
	if (!issues.ok) return issues;
	const read = await readWithIssues(ports.content, current);
	if (!read.ok) return read;
	const found = findRelease(read.value.releases, ref, current);
	if (!found.ok) return found;
	const file = found.value;
	const { fields, name } = file;
	const shown = fields.id ?? recordNameId(RELEASE, name) ?? fields.uid ?? name;
	const before = read.value.detail(file);

	// A write of this release that stopped mid-way and found it changed: written again only by an edit that names
	// its current revision, once the caller has seen it as it is.
	const blocks = session.blocked.filter(
		(entry) =>
			isReleaseWrite(entry) &&
			(entry.file === name || (entry.issueUid !== null && entry.issueUid === fields.uid)),
	);
	if (blocks.length > 0) {
		const acknowledged = expected !== null && (fields.revision?.startsWith(expected) ?? false);
		if (!acknowledged) {
			return interrupted(shown, fields.file, fields.revision, blocks[0] as InterruptedWrite);
		}
		if (!dryRun) for (const entry of blocks) await ports.runtime.dropWrite(entry.id);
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
				hint: `Fix the errors below in an editor; \`shipfr release show ${shown}\` lists them.`,
				details: { file: fields.file, diagnostics: before.diagnostics },
			},
		);
	}
	const revision = fields.revision;
	if (expected !== null && !revision.startsWith(expected)) {
		return stale(shown, fields.file, expected, revision);
	}
	if (asked.version !== undefined && asked.version !== before.version) {
		// What shipped is frozen, its version too, so a changelog heading never drifts from the release.
		if (before.status !== "planned") return versionFrozen(shown, before);
		const taken = versionTaken(read.value.releases, asked.version, file);
		if (taken !== null) return taken;
	}

	const changes = changesOf(asked, before);
	if (asked.regenerate === true) {
		if (before.status !== "released" && before.status !== "rolled_back")
			return notShipped(shown, before);
		if (before.shipped.length === 0) return nothingShipped(shown, before);
		const notes = regeneratedNotes(
			before.shipped,
			issues.value.files.map((f) => f.detail),
		);
		if (notes !== (before.body ?? "")) {
			changes.push({ field: "body", previous: before.body, value: notes });
		}
	}
	let ship: Omit<ReleaseShip, "open"> | undefined;
	const now = wholeSeconds(ports.clock.now());
	// Ship moves a planned release to released, roll back a released one to rolled back; nothing goes back to planned.
	// Asking for planned on a planned release changes nothing.
	if (asked.status !== undefined && !(asked.status === "planned" && before.status === "planned")) {
		const from: Readonly<Record<ReleaseStatus, ReleaseStatus | null>> = {
			planned: null,
			released: "planned",
			rolled_back: "released",
		};
		if (from[asked.status] !== before.status) return wrongStatus(shown, before, asked.status);
		changes.push({ field: "status", previous: before.status, value: asked.status });
		if (asked.status === "released") {
			const planned = await shipPlan(
				ports,
				current,
				file,
				issues.value.files.map((f) => f.detail),
				statesOf(issues.value.workflow),
				asked,
				openCheck,
			);
			if (!planned.ok) return planned;
			ship = planned.value.ship;
			changes.push({ field: "released_at", previous: before.released_at, value: now });
			// `source` and `shipped` say what this ship froze: a value written by hand before is replaced or removed.
			if (planned.value.source !== null || before.source !== null) {
				changes.push({ field: "source", previous: before.source, value: planned.value.source });
			}
			changes.push({ field: "shipped", previous: before.shipped, value: planned.value.shipped });
			// The notes (ADR 0031): written into a body left empty, from what shipped; people's text is never replaced.
			if (bodyIsEmpty(asked.body ?? before.body)) {
				const notes = releaseNotes(planned.value.notes);
				if (notes !== "") {
					const at = changes.findIndex((change) => change.field === "body");
					if (at !== -1) changes.splice(at, 1);
					changes.push({ field: "body", previous: before.body, value: notes });
				}
			}
		} else {
			changes.push({ field: "rolled_back_at", previous: before.rolled_back_at, value: now });
			changes.push({
				field: "rollback_reason",
				previous: before.rollback_reason,
				value: asked.reason ?? null,
			});
		}
	}
	return success({
		current,
		issues: issues.value.files.map((f) => f.detail),
		file,
		shown,
		before,
		revision,
		changes,
		ship,
	});
}

/** The edit itself, under the project lock. */
async function edit(
	ports: ReleasePorts,
	project: ProjectDetail,
	ref: ReleaseRef,
	asked: EditValues,
	expected: string | null,
	open: readonly ShipIssueEdit[],
	session: WriteSession,
): Promise<Outcome<ReleaseEdit>> {
	const prepared = await prepare(ports, project, ref, asked, expected, session, {
		openCheck: true,
		dryRun: false,
	});
	if (!prepared.ok) return prepared;
	const { current, file, shown, before, revision, changes } = prepared.value;
	const { fields, name } = file;
	const ship: ReleaseShip | undefined =
		prepared.value.ship === undefined ? undefined : { ...prepared.value.ship, open };

	const result = (
		changed: readonly ReleaseChange[],
		newRevision: string,
		updatedAt: string | null,
	): ReleaseEdit => ({
		project: refOf(current),
		release: { ...applied(before, changed), revision: newRevision, updated_at: updatedAt },
		change: changed.length === 0 ? "unchanged" : "replaced",
		changes: changed,
		previous_revision: revision,
		revision: newRevision,
		...(ship === undefined ? {} : { ship }),
	});
	if (changes.length === 0) return success(result([], revision, before.updated_at));

	const body = changes.find((change) => change.field === "body");
	const write = await ports.content.editReleaseFields(
		current.path,
		name,
		{
			fields: changes.flatMap(fieldEdit),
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
			publishReleases(ports, current);
			return success(
				result(writtenChanges(changes, write.edited, write.body), write.revision, write.modifiedAt),
			);
		case "unchanged":
			return success(result([], revision, before.updated_at));
		case "stale":
			return stale(shown, fields.file, expected ?? revision, write.currentRevision);
		case "review_exists":
			throw new Error("a review was written with an edit that asked for none");
		case "missing":
			return failure(
				"not_found.release",
				`${fields.file} was removed while ShipFR was editing it.`,
				{
					details: { ref: ref.ref, file: fields.file },
				},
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

/**
 * What a ship writes and answers: the issues planned for the release by category, refused while one is open, and the
 * source, from the commit given or the bound checkout's HEAD, or none without a repository binding.
 */
async function shipPlan(
	ports: ReleasePorts,
	project: ProjectDetail,
	file: ReleaseFile,
	issues: readonly IssueDetail[],
	states: readonly WorkflowState[],
	asked: EditValues,
	openCheck: boolean,
): Promise<
	Outcome<{
		readonly ship: Omit<ReleaseShip, "open">;
		readonly shipped: readonly string[];
		readonly notes: readonly NoteIssue[];
		readonly source: ReleaseSource | null;
	}>
> {
	const mine = issues.filter(
		(detail) => detail.release_uid === file.fields.uid && detail.uid !== null,
	);
	const open = mine.filter((detail) => categoryOf(detail.status, states) === "open");
	const shown = releaseValues(file).version ?? file.fields.id ?? file.name;
	if (openCheck && open.length > 0) {
		return failure(
			"release.open_issues",
			`${shown} has ${open.length} open ${open.length === 1 ? "issue" : "issues"}, so it was not shipped: ${open.map((d) => d.id ?? d.uid).join(", ")}.`,
			{
				hint: "Finish or cancel each one, or ship with --leave-out (clears their release) or --move-open-to <release> (files them into another planned release).",
				details: { issues: open.map(shipIssueOf) },
			},
		);
	}
	const done = mine.filter((detail) => categoryOf(detail.status, states) === "done");
	const canceled = mine.filter((detail) => categoryOf(detail.status, states) === "canceled");
	const source = await sourceOf(ports, project, asked);
	if (!source.ok) return source;
	return success({
		ship: {
			shipped: done.map(shipIssueOf),
			canceled: canceled.map(shipIssueOf),
			source_from: source.value.from,
		},
		shipped: done.map((detail) => detail.uid as string),
		notes: done.map((detail) => ({
			id: detail.id,
			uid: detail.uid as string,
			title: detail.title,
			type: detail.type ?? null,
		})),
		source: source.value.source,
	});
}

/** Where a ship's `source` comes from: the commit given, the bound checkout's HEAD, or none without a binding. */
async function sourceOf(
	ports: ReleasePorts,
	project: ProjectDetail,
	asked: EditValues,
): Promise<
	Outcome<{ readonly source: ReleaseSource | null; readonly from: ReleaseShip["source_from"] }>
> {
	const repositories: readonly ProjectRepository[] = project.repositories ?? [];
	if (repositories.length === 0) {
		if (asked.commit !== undefined || asked.repository !== undefined) {
			return failure(
				"invalid_input",
				`${project.key ?? project.path} has no repository binding, so a release ships without a source: leave out the commit and repository.`,
				{
					hint: "Bind the repository with `shipfr project bind` first to record where a release shipped from.",
					details: { field: asked.commit !== undefined ? "commit" : "repository" },
				},
			);
		}
		return success({ source: null, from: "none" });
	}
	let repository: ProjectRepository | undefined;
	if (asked.repository !== undefined) {
		repository = repositories.find((r) => r.key === asked.repository);
		if (repository === undefined) {
			return failure(
				"invalid_input",
				`${asked.repository} is not one of the project's repositories: ${repositories.map((r) => r.key).join(", ")}.`,
				{
					details: {
						field: "repository",
						value: asked.repository,
						allowed: repositories.map((r) => r.key),
					},
				},
			);
		}
	} else if (repositories.length === 1) {
		repository = repositories[0];
	} else {
		return failure(
			"invalid_input",
			`The project has ${repositories.length} repositories (${repositories.map((r) => r.key).join(", ")}): name the one the release ships from.`,
			{
				hint: "Ship again with --repository <key>.",
				details: { field: "repository", allowed: repositories.map((r) => r.key) },
			},
		);
	}
	const chosen = repository as ProjectRepository;
	if (asked.commit !== undefined) {
		return success({ source: { repository: chosen.key, commit: asked.commit }, from: "given" });
	}
	const cannot = (why: string): Outcome<never> =>
		failure(
			"io.failure",
			`ShipFR couldn't read the commit the ${chosen.key} repository's checkout is at (${why}), so the release was not shipped.`,
			{
				hint: "Ship again with --commit <full hash> to give it.",
				details: { repository: chosen.key },
			},
		);
	if (chosen.local === null) return cannot("it is not bound on this machine");
	const read = await ports.git.checkout(chosen.local.path, null);
	if (read.kind !== "checkout") {
		return cannot(read.kind === "unavailable" ? read.message : "the folder is not a Git checkout");
	}
	if (read.head === null || !FULL_COMMIT.test(read.head)) return cannot("its branch has no commit");
	return success({ source: { repository: chosen.key, commit: read.head }, from: "checkout" });
}

/** Done, canceled or open: an issue state's category, unknown and missing states read as open. */
function categoryOf(
	status: string | null,
	states: readonly WorkflowState[],
): "done" | "canceled" | "open" {
	const category = states.find((state) => state.slug === status)?.category;
	return category === "done" ? "done" : category === "canceled" ? "canceled" : "open";
}

function shipIssueOf(detail: IssueDetail): ShipIssue {
	return { uid: detail.uid as string, id: detail.id, title: detail.title, status: detail.status };
}

function wrongStatus(shown: string, before: ReleaseDetail, asked: ReleaseStatus): Outcome<never> {
	const status = before.status;
	const what =
		asked === "released"
			? "Only a planned release ships"
			: asked === "rolled_back"
				? "Only a released release rolls back"
				: "A release never goes back to planned: ship again as a new release";
	return failure(
		"release.wrong_status",
		`${before.version ?? shown} (${shown}) is ${status === "rolled_back" ? "rolled back" : status}. ${what}, so nothing was written.`,
		{
			hint: `Run \`shipfr release show ${shown}\` to see it.`,
			details: { ref: shown, status },
		},
	);
}

/** `release.wrong_status` for notes regenerated before the release shipped: a ship writes its first notes. */
function notShipped(shown: string, before: ReleaseDetail): Outcome<never> {
	return failure(
		"release.wrong_status",
		`${before.version ?? shown} (${shown}) is ${before.status ?? "not shipped"}: its notes are written when it ships and regenerated only after that, so nothing was written.`,
		{
			hint: `Ship it with \`shipfr release ship ${shown}\`, or edit its body with \`shipfr release edit ${shown} --body-file <path>\`.`,
			details: { ref: shown, status: before.status, allowed: ["released", "rolled_back"] },
		},
	);
}

/** `invalid_input` for notes regenerated from a ship that froze no issue: they would be empty, so people's text stays. */
function nothingShipped(shown: string, before: ReleaseDetail): Outcome<never> {
	return failure(
		"invalid_input",
		`${before.version ?? shown} (${shown}) shipped no issue, so it has no notes to regenerate and its body was kept.`,
		{
			hint: `Edit its body with \`shipfr release edit ${shown} --body-file <path>\`.`,
			details: { field: "regenerate_notes", ref: shown },
		},
	);
}

/** `release.wrong_status` for a version change once the release shipped: what shipped is frozen (ADR 0031). */
function versionFrozen(shown: string, before: ReleaseDetail): Outcome<never> {
	const status = before.status;
	return failure(
		"release.wrong_status",
		`${before.version ?? shown} (${shown}) is ${status === "rolled_back" ? "rolled back" : status}, so its version is frozen and nothing was written.`,
		{
			hint: "Change the title, due date, tag, URL or notes instead, or create a new release for another version.",
			details: { ref: shown, status, field: "version" },
		},
	);
}

/** `release.version_taken` when another release (not `self`) has the version; null when it is free. */
function versionTaken(
	files: readonly ReleaseFile[],
	version: string,
	self: ReleaseFile | null,
): Outcome<never> | null {
	const other = files.find((file) => file !== self && releaseValues(file).version === version);
	if (other === undefined) return null;
	const id = other.fields.id ?? recordNameId(RELEASE, other.name) ?? other.name;
	return failure(
		"release.version_taken",
		`${id} already has the version ${version}, so nothing was written.`,
		{
			hint: "Give a version no other release has; `shipfr release list` shows them.",
			details: { version, uid: other.fields.uid, id: other.fields.id, file: other.fields.file },
		},
	);
}

function parseVersion(value: string): Outcome<string> {
	const checked = text("version", value);
	if (!checked.ok) return checked;
	// A version that reads as an ID or a UID could never be named by it.
	if (/^release-[0-9]+$/i.test(checked.value) || UID_FORM.test(checked.value)) {
		return failure(
			"invalid_input",
			`${JSON.stringify(value)} reads as a release ID or UID, so it can't be a version.`,
			{ details: { field: "version", value } },
		);
	}
	return checked;
}

function parseTag(value: string): Outcome<string> {
	const checked = text("tag", value);
	if (!checked.ok) return checked;
	if (/\s/.test(checked.value)) {
		return failure(
			"invalid_input",
			`${JSON.stringify(value)} is not a Git tag name: it has a space.`,
			{
				details: { field: "tag", value },
			},
		);
	}
	return checked;
}

function parseUrl(value: string): Outcome<string> {
	const checked = text("url", value);
	if (!checked.ok) return checked;
	if (!URL_FORM.test(checked.value)) {
		return failure(
			"invalid_input",
			`${JSON.stringify(value)} is not a URL: give it with its scheme, such as https://…`,
			{ details: { field: "url", value } },
		);
	}
	return checked;
}

function parseNewValues(input: Omit<CreateReleaseInput, "scope">): Outcome<NewReleaseValues> {
	const version = parseVersion(input.version);
	if (!version.ok) return version;
	const values: {
		version: string;
		title?: string;
		due?: string;
		tag?: string;
		url?: string;
		body: string;
	} = { version: version.value, body: "" };
	if (input.title !== undefined) {
		const title = text("title", input.title);
		if (!title.ok) return title;
		values.title = title.value;
	}
	if (input.due !== undefined) {
		const due = parseDue(input.due);
		if (!due.ok) return due;
		values.due = due.value;
	}
	if (input.tag !== undefined) {
		const tag = parseTag(input.tag);
		if (!tag.ok) return tag;
		values.tag = tag.value;
	}
	if (input.url !== undefined) {
		const url = parseUrl(input.url);
		if (!url.ok) return url;
		values.url = url.value;
	}
	const body = parseBody(input.body ?? "");
	if (!body.ok) return body;
	values.body = body.value;
	return success(values);
}

function parseEditValues(input: Omit<EditReleaseInput, "scope">): Outcome<EditValues> {
	const values: {
		-readonly [K in keyof EditValues]: EditValues[K];
	} = { leaveOut: false };
	if (input.version !== undefined) {
		const version = parseVersion(input.version);
		if (!version.ok) return version;
		values.version = version.value;
	}
	const optional = [
		["title", (v: string) => text("title", v)],
		["due", parseDue],
		["tag", parseTag],
		["url", parseUrl],
	] as const;
	for (const [field, parse] of optional) {
		const given = input[field];
		if (given === undefined) continue;
		if (given === null) values[field] = null;
		else {
			const parsed = parse(given);
			if (!parsed.ok) return parsed;
			values[field] = parsed.value;
		}
	}
	if (input.body !== undefined) {
		const body = parseBody(input.body);
		if (!body.ok) return body;
		values.body = body.value;
	}
	if (input.status !== undefined) {
		const status = parseStatus(input.status);
		if (!status.ok) return status;
		values.status = status.value;
	}
	const shipping = values.status === "released";
	const shipOnly = (field: string): Outcome<never> =>
		failure("invalid_input", `${field} goes only with a ship (status released).`, {
			details: { field },
		});
	if (input.commit !== undefined) {
		if (!shipping) return shipOnly("commit");
		const commit = typeof input.commit === "string" ? input.commit.trim().toLowerCase() : "";
		if (!FULL_COMMIT.test(commit)) {
			return failure(
				"invalid_input",
				`${JSON.stringify(input.commit)} is not a full commit hash: give all 40 (or 64) hexadecimal digits.`,
				{ details: { field: "commit", value: input.commit } },
			);
		}
		values.commit = commit;
	}
	if (input.repository !== undefined) {
		if (!shipping) return shipOnly("repository");
		const repository = text("repository", input.repository);
		if (!repository.ok) return repository;
		values.repository = repository.value;
	}
	if (input.leave_out === true) {
		if (!shipping) return shipOnly("leave_out");
		values.leaveOut = true;
	}
	if (input.move_open_to !== undefined) {
		if (!shipping) return shipOnly("move_open_to");
		if (values.leaveOut) {
			return failure(
				"invalid_input",
				"Leave the open issues out or move them to another release, not both.",
				{ details: { fields: ["leave_out", "move_open_to"] } },
			);
		}
		const target = parseReleaseRef(input.move_open_to, "move_open_to");
		if (!target.ok) return target;
		values.moveOpenTo = target.value;
	}
	if (input.reason !== undefined) {
		if (values.status !== "rolled_back") {
			return failure("invalid_input", "reason goes only with a roll back (status rolled_back).", {
				details: { field: "reason" },
			});
		}
		const reason = text("reason", input.reason);
		if (!reason.ok) return reason;
		values.reason = reason.value;
	} else if (values.status === "rolled_back") {
		return failure("invalid_input", "A roll back needs a reason: say why in one line.", {
			hint: "Give --reason <text>.",
			details: { field: "reason" },
		});
	}
	if (input.regenerate_notes === true) {
		const clash =
			values.body !== undefined ? "body" : values.status !== undefined ? "status" : null;
		if (clash !== null) {
			return failure(
				"invalid_input",
				`Regenerate the notes or give a ${clash}, not both: regenerating replaces the body with the notes of what shipped.`,
				{ details: { fields: ["regenerate_notes", clash] } },
			);
		}
		values.regenerate = true;
	}
	const asked = Object.keys(values).filter((k) => k !== "leaveOut");
	if (asked.length === 0 && input.expected_revision === undefined) {
		return failure(
			"invalid_input",
			"Nothing to change: give a version, title, due date, tag, URL, body or status.",
			{ details: { fields: [...RELEASE_FIELDS, "status"] } },
		);
	}
	return success(values);
}

/** `planned`, `released` or `rolled_back`, any case; `rolled-back` reads as `rolled_back`. */
function parseStatus(value: string): Outcome<ReleaseStatus> {
	const word = typeof value === "string" ? value.trim().toLowerCase().replaceAll("-", "_") : "";
	const status = RELEASE_STATUSES.find((s) => s === word);
	if (status !== undefined) return success(status);
	return failure(
		"invalid_input",
		`${JSON.stringify(value)} is not a release status. Use planned, released or rolled_back.`,
		{ details: { field: "status", value, allowed: RELEASE_STATUSES } },
	);
}

/** The values that differ from the release's, in `RELEASE_FIELDS` order. */
function changesOf(asked: EditValues, before: ReleaseDetail): ReleaseChange[] {
	const changes: ReleaseChange[] = [];
	for (const field of RELEASE_FIELDS) {
		const value = asked[field];
		if (value === undefined) continue;
		const previous = before[field];
		if (value !== previous) changes.push({ field, previous, value });
	}
	return changes;
}

/** The frontmatter values a change writes; the body goes as the body. */
function fieldEdit(change: ReleaseChange): FieldEdit[] {
	switch (change.field) {
		case "body":
			return [];
		case "status":
			return [{ key: "status", value: change.value as string }];
		// The ship's lists and mappings one entry per line, as ADR 0031 shows them.
		case "source": {
			const source = change.value as ReleaseSource | null;
			// A source written by hand before a ship that has none is cleared, so the file says what this ship froze.
			if (source === null) return [{ key: "source", value: null, replaceCollection: true }];
			return [
				{
					key: "source",
					value: { repository: source.repository, commit: source.commit },
					block: true,
				},
			];
		}
		// A ship with no done issue writes no `shipped` key: none shipped, and a list is never written empty. One
		// written by hand before is cleared.
		case "shipped": {
			const shipped = change.value as readonly string[];
			if (shipped.length > 0) return [{ key: "shipped", value: shipped, block: true }];
			const previous = change.previous as readonly string[] | null;
			return previous === null || previous.length === 0
				? []
				: [{ key: "shipped", value: null, replaceCollection: true }];
		}
		// Text, dates and times are double-quoted where they are written new, as a milestone's are (ADR 0017).
		default:
			return [{ key: change.field, value: change.value as string | null, quote: true }];
	}
}

/** The changes whose bytes the writer changed; the body's new value is the text as written. */
function writtenChanges(
	changes: readonly ReleaseChange[],
	edited: readonly string[],
	body: string | null,
): ReleaseChange[] {
	return changes.flatMap((change): ReleaseChange[] => {
		if (change.field === "body") return body === null ? [] : [{ ...change, value: body }];
		return edited.includes(change.field) ? [change] : [];
	});
}

/** The detail with the changed values in place, `shipped_count` following `shipped`. */
function applied(detail: ReleaseDetail, changes: readonly ReleaseChange[]): ReleaseDetail {
	let next = detail;
	for (const { field, value } of changes) next = { ...next, [field]: value };
	return { ...next, shipped_count: next.shipped.length };
}

/** The keys of a new release in ADR 0031's order, text and dates quoted as a milestone's are. */
function newFields(
	values: NewReleaseValues,
	identity: { uid: string; id: string; projectUid: string; createdAt: string },
): NewIssueField[] {
	const fields: NewIssueField[] = [
		{ key: "schema_version", value: FORMAT_VERSION },
		{ key: "uid", value: identity.uid, quote: true },
		{ key: "id", value: identity.id, quote: true },
		{ key: "project_uid", value: identity.projectUid, quote: true },
		{ key: "version", value: values.version, quote: true },
	];
	if (values.title !== undefined) fields.push({ key: "title", value: values.title, quote: true });
	fields.push(
		{ key: "status", value: "planned" },
		{ key: "created_at", value: identity.createdAt, quote: true },
	);
	if (values.due !== undefined) fields.push({ key: "due", value: values.due, quote: true });
	if (values.tag !== undefined) fields.push({ key: "tag", value: values.tag, quote: true });
	if (values.url !== undefined) fields.push({ key: "url", value: values.url, quote: true });
	return fields;
}

function stale(shown: string, file: string, expected: string, current: string): Outcome<never> {
	return failure(
		"conflict.stale_revision",
		`${shown} changed since revision ${short(expected)}: it is now ${short(current)}. Nothing was written.`,
		{
			hint: `Run \`shipfr release show ${shown}\` to see the change, then edit again.`,
			details: { file, expected_revision: expected, current_revision: current },
		},
	);
}
