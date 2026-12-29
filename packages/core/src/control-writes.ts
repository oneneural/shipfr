import {
	type AckControlInput,
	type CancelExecutionInput,
	CONTROL_OUTCOMES,
	CONTROL_RUNNER_MAX,
	CONTROLS_FOLDER,
	type ControlAck,
	type ControlCreate,
	type ControlKind,
	type ControlOutcome,
	FORMAT_VERSION,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import {
	controlAckSealMessage,
	controlSealMessage,
	formatNewFile,
	parseSource,
} from "@shipfr/markdown";
import {
	answeredNow,
	type ControlReadPorts,
	findControl,
	loadControls,
	recordedIds,
} from "./control-records.ts";
import {
	type AttemptFacts,
	ackName,
	attemptsNamed,
	blockedOnCreate,
	type ControlContext,
	type ControlRecord,
	controlContext,
	controlRunner,
	controlViewOf,
	faultOf,
	isControlName,
	isOpen,
	judge,
	mayWithdrawControl,
	nextControlId,
	parseControlRef,
	shownControlId,
} from "./controls.ts";
import { publish } from "./events.ts";
import { parseExecutionRef } from "./executions.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import type { IssueFile } from "./issue-view.ts";
import { findIssue, loadProjectIssues, parseIssueRef, refOf } from "./issues.ts";
import { journaledWrite } from "./journal.ts";
import { folderFailure } from "./link-out.ts";
import { failure, success } from "./outcome.ts";
import type {
	Clock,
	ContentStore,
	EventSink,
	GitReader,
	IdGenerator,
	NewIssueField,
	ProjectLocks,
	Registry,
	ReviewSeals,
	RuntimeStore,
} from "./ports.ts";
import { entryOf, viewProject } from "./project-view.ts";
import { type Author, parseAuthor, parseBody } from "./request-writes.ts";
import { characters } from "./requests.ts";
import { wholeSeconds } from "./time.ts";
import { isSingleLine } from "./values.ts";
import { ASKER_WITHDRAWS, whoOf } from "./who.ts";
import { statesOf } from "./workflow.ts";
import { decorate, withWriteLock } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";

interface ControlPorts {
	readonly content: ContentStore;
	readonly registry: Registry;
	readonly git: GitReader;
	readonly locks: ProjectLocks;
	readonly clock: Clock;
	readonly ids: IdGenerator;
	/** Seals what is written here and checks what is read (ADR 0030): a control that can't be sealed isn't written. */
	readonly seals: ReviewSeals;
	readonly runtime: RuntimeStore;
	readonly events?: EventSink;
}

/** What reading the controls takes, from a write's ports. */
function reading(ports: Pick<ControlPorts, "content" | "seals" | "runtime">): ControlReadPorts {
	return { content: ports.content, seals: ports.seals, reader: ports.runtime };
}

/** How often a control name that appeared after the scan is numbered again before giving up, as for requests. */
const ATTEMPTS = 3;

/**
 * Asks an attempt to stop (ADR 0030): a control file, `<execution ID>-c<n>.md`. Refused when the attempt has ended
 * (`execution.ended`), or already has an open cancel (`conflict.control_pending`). The runner acts; ShipFR never
 * signals a process.
 */
export function cancelExecution(
	ports: ControlPorts,
	project: ProjectDetail,
	input: Omit<CancelExecutionInput, "scope">,
): Promise<Outcome<ControlCreate>> {
	return createControl(ports, project, "cancel", input);
}

/**
 * Asks for an attempt to be started again (ADR 0030): a control file whose ID the runner gives the next attempt as its
 * dispatch key. A live attempt may be retried: the runner ends it and starts the next with `retry_of`.
 */
export function retryExecution(
	ports: ControlPorts,
	project: ProjectDetail,
	input: Omit<CancelExecutionInput, "scope">,
): Promise<Outcome<ControlCreate>> {
	return createControl(ports, project, "retry", input);
}

async function createControl(
	ports: ControlPorts,
	project: ProjectDetail,
	kind: ControlKind,
	input: Omit<CancelExecutionInput, "scope">,
): Promise<Outcome<ControlCreate>> {
	const author = parseAuthor(input.author, "The control");
	if (!author.ok) return author;
	if (typeof input.ref !== "string" || input.ref.trim() === "") {
		return failure(
			"invalid_input",
			"Name the attempt: an execution ID such as ATL-44-e1, its UID, or an issue for its live attempt.",
			{ details: { field: "ref" } },
		);
	}
	const reason = parseBody(input.reason, "reason", "The control's reason");
	if (!reason.ok) return reason;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	const keyed =
		key.value === null
			? null
			: {
					key: key.value,
					operation: "control.create" as const,
					projectUid: project.uid,
					// The author is not compared, as for requests.
					input: { ref: input.ref, kind, reason: reason.value, idempotency_key: key.value },
				};
	return withWriteLock(ports, project, async (gate) => {
		return decorate(
			await journaledWrite<ControlCreate>(
				ports,
				project,
				"control.create",
				keyed,
				async (session) => {
					const current = await viewProject(ports.content, entryOf(project));
					const writable = checkProjectWritable(current);
					if (!writable.ok) return writable;
					const loaded = await loadProjectIssues(ports.content, current);
					if (!loaded.ok) return loaded;
					const issues = { ok: true as const, value: loaded.value.files };
					const { ids: issueIds, files: issueFiles } = issueMaps(issues.value);
					const context = await controlContext(
						{ content: ports.content, reader: ports.runtime, now: ports.clock.now() },
						current,
						issueIds,
						{ issues: issues.value, states: statesOf(loaded.value.workflow) },
					);
					if (!context.ok) return context;
					const found = findAttempt(issues.value, current, context.value, input.ref, kind);
					if (!found.ok) return found;
					const attempt = found.value;
					if (attempt.issueUid === null) {
						return failure(
							"validation.failed",
							`${attempt.id} has no valid \`issue_uid\`, so a control can't name its issue.`,
							{ details: { execution: attempt.id } },
						);
					}
					const issueUid = attempt.issueUid;
					// A cancel that may name an ended attempt could never be done, and would block the next cancel.
					if (kind === "cancel" && attempt.endUnknown) {
						return failure(
							"store.runtime_invalid",
							`ShipFR can't tell whether ${attempt.id} is still running, because the runtime store can't be read, so it won't cancel it. Nothing was written.`,
							{
								hint: "Ask again once the runtime store can be read.",
								details: { execution: attempt.id },
							},
						);
					}
					if (kind === "cancel" && attempt.ended) {
						return failure(
							"execution.ended",
							`${attempt.id} has ended, so there is nothing to cancel. Nothing was written.`,
							{
								hint: `Retry it with \`shipfr execution retry ${attempt.id}\` to have it started again.`,
								details: { execution: attempt.id },
							},
						);
					}
					const open = await openControl(ports, current, context.value, attempt, kind);
					if (!open.ok) return open;
					if (open.value !== null) {
						return failure(
							"conflict.control_pending",
							`${attempt.id} already has a ${kind}, ${open.value.id}, that is ${open.value.state}. Nothing was written.`,
							{
								hint: `\`shipfr control show ${open.value.id}\` shows it; withdraw it with \`shipfr control ack ${open.value.id} --withdraw\` to ask again.`,
								details: { id: open.value.id, state: open.value.state, kind },
							},
						);
					}
					const uid = ports.ids.uuid();
					const createdAt = wholeSeconds(ports.clock.now());
					const runner = controlRunner(attempt, kind);
					const issueId = issueIds.get(issueUid) ?? attempt.issueId;
					let name = "";
					for (let tries = 0; tries < ATTEMPTS; tries += 1) {
						const listed = await ports.content.listControlFiles(current.path);
						if (listed.kind === "unreadable") {
							return folderFailure(CONTROLS_FOLDER, current.path, listed);
						}
						const id = nextControlId(
							attempt.id,
							listed.names,
							// A number given here is never given again, also when its file is gone: a retry's ID is a dispatch key.
							[
								...(await frontmatterIds(ports, current, listed.names)),
								...(await recordedIds(ports.runtime, current)),
								// Nor a dispatch key that an attempt has already: a start with it would answer with that attempt.
								...context.value.keys,
							],
						);
						name = `${id}.md`;
						const file = `${CONTROLS_FOLDER}/${name}`;
						const unsealed = controlFields({
							uid,
							id,
							projectUid: current.uid,
							issueUid,
							executionUid: attempt.uid,
							kind,
							author: author.value,
							createdAt,
						});
						const sealed = await sealedFields(ports, unsealed, reason.value, controlSealMessage);
						if (!sealed.ok) return sealed;
						const fields = sealed.value;
						const blockedNow =
							runner?.supports === true
								? blockedOnCreate({ kind, issueUid, createdAt }, attempt, context.value)
								: null;
						const state =
							blockedNow !== null
								? "blocked"
								: runner?.supports === true
									? "pending"
									: "unsupported";
						const planned = (revision: string): ControlCreate => ({
							project: refOf(current),
							issue: { uid: issueUid, id: issueId },
							control: {
								id,
								uid,
								file,
								issue: { uid: issueUid, id: issueId },
								execution: { uid: attempt.uid, id: attempt.id },
								kind,
								actor: author.value.actor,
								agent: author.value.agent ?? null,
								via: author.value.via,
								session: author.value.session ?? null,
								created_at: createdAt,
								reason: reason.value === "" ? "" : reason.value.replace(/\n$/, ""),
								unverified: null,
								from_file: null,
								over: false,
								state,
								blocked_reason: blockedNow,
								runner,
								retried_by: null,
								ack: null,
								valid: true,
								revision,
								diagnostics: [],
							},
						});
						const write = await ports.content.createControlFile(
							current.path,
							name,
							{ fields, body: reason.value },
							session.attempt({
								issueUid,
								issueId: issueId ?? attempt.id,
								expectedRevision: null,
								planned: (written) => planned(written.newRevision),
								controlled: {
									kind: "control",
									control: {
										projectUid: current.uid,
										uid,
										issueUid,
										executionUid: attempt.uid,
										id,
										kind,
										actor: author.value.actor,
										agent: author.value.agent ?? null,
										via: author.value.via,
										createdAt,
									},
								},
							}),
						);
						if (write.kind === "exists") {
							await session.discard();
							continue;
						}
						session.wrote();
						publish(ports.events, {
							kind: "control.created",
							origin: "shipfr",
							project: { uid: current.uid, key: current.key, path: current.path },
							issue: {
								uid: issueUid,
								id: issueId,
								file: issueFiles.get(issueUid) ?? "",
								previous_file: null,
							},
							revision: write.revision,
							fields: null,
							actor: author.value.actor,
							...(author.value.agent === undefined ? {} : { agent: author.value.agent }),
							...(author.value.session === undefined ? {} : { session: author.value.session }),
							control: { uid, id, file, state },
						});
						return success(planned(write.revision));
					}
					return failure(
						"conflict.control_exists",
						`${CONTROLS_FOLDER}/${name} appeared while ShipFR was creating it, ${ATTEMPTS} times; nothing was written.`,
						{
							hint: "Another program is writing control files here. Try again when it has finished.",
							details: { file: `${CONTROLS_FOLDER}/${name}` },
						},
					);
				},
			),
			gate.value,
			undefined,
		);
	});
}

/**
 * Acknowledges a control (ADR 0030): its acknowledgement file under a fixed name, so the first answer wins and a
 * second is `control.acknowledged`, naming the first. `refused` needs a reason; `withdrawn` is the asker's
 * or a person's, from the web or a terminal (`mayWithdrawControl`; `control.person_required` otherwise).
 */
export async function ackControl(
	ports: ControlPorts,
	project: ProjectDetail,
	input: Omit<AckControlInput, "scope">,
): Promise<Outcome<ControlAck>> {
	const outcome = input.outcome;
	if (!CONTROL_OUTCOMES.includes(outcome as ControlOutcome)) {
		return failure("invalid_input", "An acknowledgement is accepted, refused or withdrawn.", {
			hint: "Pass --accept, --refuse with --reason, or --withdraw.",
			details: { field: "outcome" },
		});
	}
	const noun = "The acknowledgement";
	const author = parseAuthor(input.author, noun);
	if (!author.ok) return author;
	const ref = parseControlRef(input.id);
	if (!ref.ok) return ref;
	const body = parseBody(input.reason, "reason", noun);
	if (!body.ok) return body;
	if (outcome === "refused" && body.value === "") {
		return failure("invalid_input", "A refusal says why: give a reason.", {
			hint: "Pass --reason <text>.",
			details: { field: "reason" },
		});
	}
	const runnerName = parseRunner(input.runner);
	if (!runnerName.ok) return runnerName;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	const keyed =
		key.value === null
			? null
			: {
					key: key.value,
					operation: "control.ack" as const,
					projectUid: project.uid,
					input: {
						id: input.id,
						outcome,
						reason: body.value,
						runner: runnerName.value,
						idempotency_key: key.value,
					},
				};
	return withWriteLock(ports, project, async (gate) => {
		return decorate(
			await journaledWrite<ControlAck>(ports, project, "control.ack", keyed, async (session) => {
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const found = await findControl(reading(ports), current, ref.value);
				if (!found.ok) return found;
				const record = found.value;
				const shownId = ref.value.kind === "id" ? ref.value.id : ref.value.uid;
				if (record === null) {
					return failure("not_found.control", `No control ${shownId} in ${current.key}.`, {
						hint: "`shipfr control list` lists the project's controls.",
						details: { id: shownId },
					});
				}
				const loaded = await loadProjectIssues(ports.content, current);
				const { ids: issueIds, files: issueFiles } = loaded.ok
					? issueMaps(loaded.value.files)
					: { ids: new Map<string, string | null>(), files: new Map<string, string>() };
				const context = await controlContext(
					{ content: ports.content, reader: ports.runtime, now: ports.clock.now() },
					current,
					issueIds,
					loaded.ok
						? { issues: loaded.value.files, states: statesOf(loaded.value.workflow) }
						: undefined,
				);
				if (!context.ok) return context;
				const control = record.control;
				const controlId = shownControlId(control);
				if (record.ack !== null) return acknowledged(record, controlId, context.value);
				if (!control.valid || control.uid === null || control.issueUid === null) {
					return failure(
						"validation.failed",
						`${control.file} breaks the control format, so it can't be acknowledged; nothing was written.`,
						{
							hint: `\`shipfr control show ${controlId}\` lists its problems. Fix the file by hand, or ask again.`,
							details: { file: control.file, diagnostics: control.diagnostics },
						},
					);
				}
				if (outcome === "withdrawn" && !mayWithdrawControl(control, whoOf(author.value))) {
					return failure(
						"control.person_required",
						`Only ${controlId}'s asker, or a person from the web or a terminal, withdraws it. Nothing was written.`,
						{
							hint: `A person withdraws it on the issue page, or with \`shipfr control ack ${controlId} --withdraw\` in a terminal, without --json. ${ASKER_WITHDRAWS}`,
							details: { id: controlId, via: author.value.via },
						},
					);
				}
				const issueUid = control.issueUid;
				const uid = ports.ids.uuid();
				const createdAt = wholeSeconds(ports.clock.now());
				// The file is named from the control's file, as reads look for it, never into another control's
				// acknowledgement. Its `id` is the control's own valid `id` and -ack, so a renamed control's answer counts
				// (the name mismatch stays a warning on both files); a copy's is its file's name, so it answers only the copy.
				const stem = control.name.slice(0, -".md".length);
				const id = `${controlId}-ack`;
				const name = ackName(stem);
				const file = `${CONTROLS_FOLDER}/${name}`;
				const unsealed = ackFields({
					uid,
					id,
					projectUid: current.uid,
					issueUid,
					controlUid: control.uid,
					outcome,
					runner: runnerName.value,
					author: author.value,
					createdAt,
				});
				const sealed = await sealedFields(ports, unsealed, body.value, controlAckSealMessage);
				if (!sealed.ok) return sealed;
				const fields = sealed.value;
				const issueId = issueIds.get(issueUid) ?? null;
				const settled = (revision: string): ControlAck => {
					const view = controlViewOf(
						{
							...record,
							ack: {
								name,
								file,
								revision,
								uid,
								id,
								issueUid,
								controlUid: control.uid,
								outcome,
								runner: runnerName.value,
								actor: author.value.actor,
								agent: author.value.agent ?? null,
								via: author.value.via,
								session: author.value.session ?? null,
								createdAt,
								body: body.value === "" ? "" : body.value.replace(/\n$/, ""),
								unverified: null,
								diagnostics: [],
								valid: true,
							},
						},
						context.value,
					);
					return { project: refOf(current), issue: { uid: issueUid, id: issueId }, control: view };
				};
				const write = await ports.content.createControlFile(
					current.path,
					name,
					{ fields, body: body.value },
					session.attempt({
						issueUid,
						issueId: issueId ?? controlId,
						expectedRevision: null,
						planned: (written) => settled(written.newRevision),
						controlled: {
							kind: "answer",
							answer: {
								projectUid: current.uid,
								uid,
								issueUid,
								controlUid: control.uid,
								controlId,
								outcome,
								runner: runnerName.value,
								actor: author.value.actor,
								agent: author.value.agent ?? null,
								via: author.value.via,
								createdAt,
							},
						},
					}),
				);
				if (write.kind === "exists") {
					// Another answer won meanwhile: the name taken is the first answer winning (ADR 0030).
					await session.discard();
					const winner = await answeredNow(reading(ports), current, record);
					return acknowledged(winner ?? record, controlId, context.value);
				}
				session.wrote();
				const again = await answeredNow(reading(ports), current, record);
				const answer =
					again?.ack == null
						? settled(write.revision)
						: {
								project: refOf(current),
								issue: { uid: issueUid, id: issueId },
								control: controlViewOf(again, context.value),
							};
				publish(ports.events, {
					kind: "control.acknowledged",
					origin: "shipfr",
					project: { uid: current.uid, key: current.key, path: current.path },
					issue: {
						uid: issueUid,
						id: issueId,
						file: issueFiles.get(issueUid) ?? "",
						previous_file: null,
					},
					revision: write.revision,
					fields: null,
					actor: author.value.actor,
					...(author.value.agent === undefined ? {} : { agent: author.value.agent }),
					...(author.value.session === undefined ? {} : { session: author.value.session }),
					control: { uid: control.uid, id: controlId, file, state: answer.control.state },
				});
				return success(answer);
			}),
			gate.value,
			undefined,
		);
	});
}

/** The stale acknowledgement (ADR 0030): the control already has an acknowledgement file, the first, counted or not. */
function acknowledged(
	record: ControlRecord,
	controlId: string,
	context: ControlContext,
): Outcome<never> {
	const { state, ack } = judge(record, context);
	const by =
		ack === null
			? "someone"
			: `${ack.actor ?? "someone"} (${ack.via ?? "unknown surface"}) at ${ack.created_at ?? "an unknown time"}`;
	return failure(
		"control.acknowledged",
		ack?.counts === false
			? `${controlId} already has an acknowledgement file, ${ack.file}, which doesn't count. Nothing was written.`
			: `${controlId} was already ${ack?.outcome ?? "acknowledged"} by ${by}. Nothing was written.`,
		{
			hint:
				ack?.counts === false
					? `ShipFR never removes a file it can't vouch for: move ${ack.file} out of its folder, then answer or withdraw here.`
					: `\`shipfr control show ${controlId}\` shows the acknowledgement.`,
			details: { id: controlId, state, ack },
		},
	);
}

/** Each issue's readable ID and file name by UID, for views and events. */
function issueMaps(issues: readonly IssueFile[]): {
	ids: Map<string, string | null>;
	files: Map<string, string>;
} {
	const ids = new Map<string, string | null>();
	const files = new Map<string, string>();
	for (const issue of issues) {
		if (issue.detail.uid === null) continue;
		ids.set(issue.detail.uid, issue.detail.id);
		files.set(issue.detail.uid, issue.name);
	}
	return { ids, files };
}

/**
 * The attempt a control names: an execution by ID (any case) or UID, or an issue, for its live attempt. A retry of an
 * issue without a live attempt takes its latest; a cancel of one is `execution.ended`.
 */
function findAttempt(
	issues: readonly IssueFile[],
	project: ProjectDetail,
	context: ControlContext,
	given: string,
	kind: ControlKind,
): Outcome<AttemptFacts> {
	const ref = parseExecutionRef(given);
	if (ref.kind === "uid") {
		const hit = context.attempts.get(ref.uid);
		if (hit !== undefined) return success(hit);
	}
	if (ref.kind === "id") {
		const hits = attemptsNamed(context, ref.id);
		if (hits.length === 1) return success(hits[0] as AttemptFacts);
		if (hits.length > 1) {
			return failure(
				"not_found.execution",
				`${hits.length} executions of ${project.key} are ${ref.id}; name one by its UID.`,
				{ details: { ref: given, reason: "duplicate", candidates: hits.map(({ uid }) => uid) } },
			);
		}
		return failure("not_found.execution", `No execution ${ref.id} in ${project.key}.`, {
			hint: "`shipfr execution list` lists the project's executions.",
			details: { ref: given, reason: "missing" },
		});
	}
	const wanted = parseIssueRef(given);
	if (!wanted.ok) {
		return failure(
			"invalid_input",
			`"${given}" is not an execution or issue reference: use an execution ID such as ATL-44-e1, an issue ID such as ATL-44, or a UID.`,
			{ details: { field: "ref", ref: given } },
		);
	}
	const found = findIssue(issues, wanted.value, project);
	if (!found.ok) {
		if (ref.kind === "uid" && found.error.code === "not_found.issue") {
			return failure("not_found.execution", `No execution ${given} in ${project.key}.`, {
				details: { ref: given, reason: "missing" },
			});
		}
		return found;
	}
	const issueUid = found.value.detail.uid;
	const all = [...context.attempts.values()].filter((one) => !one.lost || one.live);
	const mine = all.filter((one) => issueUid !== null && one.issueUid === issueUid);
	const live = mine.find((one) => one.live);
	if (live !== undefined) return success(live);
	const latest = mine.sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""))[0];
	if (latest === undefined) {
		return failure(
			"not_found.execution",
			`${found.value.detail.id ?? given} has no execution to ${kind}.`,
			{
				hint: "Start one with `shipfr execution start`, or `issue claim --start`.",
				details: { ref: given, reason: "none" },
			},
		);
	}
	return success(latest);
}

/** The attempt's open control of `kind` (pending, unsupported, or accepted and not done), newest first; null if none. */
async function openControl(
	ports: ControlPorts,
	project: ProjectDetail,
	context: ControlContext,
	attempt: AttemptFacts,
	kind: ControlKind,
): Promise<Outcome<{ id: string; state: string } | null>> {
	const loaded = await loadControls(reading(ports), project);
	if (!loaded.ok) return loaded;
	for (const record of loaded.value.records) {
		if (record.control.kind !== kind || record.control.executionUid !== attempt.uid) continue;
		const view = controlViewOf(record, context);
		if (isOpen(view.state)) return success({ id: view.id, state: view.state });
	}
	return success(null);
}

/**
 * The `id`s in the frontmatter of the project's control files, read under the lock, so a renamed file keeps its
 * number whatever it is named now (`nextControlId` counts only the attempt's).
 */
async function frontmatterIds(
	ports: ControlPorts,
	project: ProjectDetail,
	names: readonly string[],
): Promise<(string | null)[]> {
	const ids: (string | null)[] = [];
	for (const name of names) {
		if (!isControlName(name)) continue;
		const read = await ports.content.readControlFile(project.path, name);
		if (read.kind !== "read" || !read.source.ok) continue;
		const id = read.source.data.id;
		ids.push(typeof id === "string" ? id : null);
	}
	return ids;
}

/** The runner answering: one trimmed line of 1 to 64 characters, or none. */
function parseRunner(given: unknown): Outcome<string | null> {
	if (given === undefined || given === null) return success(null);
	const text = typeof given === "string" ? given.trim() : "";
	if (text === "" || !isSingleLine(text) || characters(text) > CONTROL_RUNNER_MAX) {
		return failure(
			"invalid_input",
			`\`runner\` names the runner answering on one line of 1 to ${CONTROL_RUNNER_MAX} characters, such as herdr.`,
			{ details: { field: "runner" } },
		);
	}
	return success(text);
}

function attribution(author: Author): NewIssueField[] {
	return [
		{ key: "actor", value: author.actor, quote: true },
		...(author.agent === undefined ? [] : [{ key: "agent", value: author.agent, quote: true }]),
		{ key: "via", value: author.via, quote: true },
		...(author.session === undefined
			? []
			: [{ key: "session", value: author.session, quote: true }]),
	];
}

/** The fields with their seal last (ADR 0030): of the file as it will be read back, so it checks whatever the quoting. */
async function sealedFields(
	ports: Pick<ControlPorts, "seals">,
	fields: readonly NewIssueField[],
	body: string,
	message: typeof controlSealMessage,
): Promise<Outcome<NewIssueField[]>> {
	const parsed = parseSource(formatNewFile(fields, body));
	if (!parsed.ok) {
		return failure(
			"internal",
			"The control file ShipFR planned doesn't parse; nothing was written.",
		);
	}
	const seal = await ports.seals.seal(message(parsed.data, parsed.body));
	return success([...fields, { key: "seal", value: seal, quote: true }]);
}

/** ADR 0030's control keys in the order ShipFR writes them, but for `seal`, which follows them. */
function controlFields(record: {
	readonly uid: string;
	readonly id: string;
	readonly projectUid: string;
	readonly issueUid: string;
	readonly executionUid: string;
	readonly kind: ControlKind;
	readonly author: Author;
	readonly createdAt: string;
}): NewIssueField[] {
	return [
		{ key: "schema_version", value: FORMAT_VERSION },
		{ key: "uid", value: record.uid, quote: true },
		{ key: "id", value: record.id, quote: true },
		{ key: "project_uid", value: record.projectUid, quote: true },
		{ key: "issue_uid", value: record.issueUid, quote: true },
		{ key: "execution_uid", value: record.executionUid, quote: true },
		{ key: "kind", value: record.kind },
		...attribution(record.author),
		{ key: "created_at", value: record.createdAt, quote: true },
	];
}

/** ADR 0030's acknowledgement keys in the order ShipFR writes them, but for `seal`, which follows them. */
function ackFields(record: {
	readonly uid: string;
	readonly id: string;
	readonly projectUid: string;
	readonly issueUid: string;
	readonly controlUid: string;
	readonly outcome: ControlOutcome;
	readonly runner: string | null;
	readonly author: Author;
	readonly createdAt: string;
}): NewIssueField[] {
	return [
		{ key: "schema_version", value: FORMAT_VERSION },
		{ key: "uid", value: record.uid, quote: true },
		{ key: "id", value: record.id, quote: true },
		{ key: "project_uid", value: record.projectUid, quote: true },
		{ key: "issue_uid", value: record.issueUid, quote: true },
		{ key: "control_uid", value: record.controlUid, quote: true },
		{ key: "outcome", value: record.outcome },
		...(record.runner === null ? [] : [{ key: "runner", value: record.runner, quote: true }]),
		...attribution(record.author),
		{ key: "created_at", value: record.createdAt, quote: true },
	];
}

/**
 * The control a release answers (ADR 0030), checked under the lock before the claim ends: it exists, is valid, and
 * asks of the caller's live attempt at the issue. Its ID, for the `## Ended` entry's `Control` fact.
 */
export async function releaseControl(
	ports: Pick<ControlPorts, "content" | "runtime" | "seals">,
	project: ProjectDetail,
	issue: { readonly uid: string; readonly id: string | null },
	given: unknown,
): Promise<Outcome<string>> {
	const ref = parseControlRef(given);
	if (!ref.ok) return { ...ref, error: { ...ref.error, details: { field: "control" } } };
	const found = await findControl(reading(ports), project, ref.value);
	if (!found.ok) return found;
	const shownId = ref.value.kind === "id" ? ref.value.id : ref.value.uid;
	if (found.value === null) {
		return failure("not_found.control", `No control ${shownId} in ${project.key}.`, {
			hint: "`shipfr control list` lists the project's controls.",
			details: { id: shownId, field: "control" },
		});
	}
	const { control } = found.value;
	const controlId = shownControlId(control);
	if (!control.valid || control.executionUid === null) {
		return failure(
			"validation.failed",
			`${control.file} breaks the control format, so a release can't name it; nothing was written.`,
			{ details: { file: control.file, field: "control", diagnostics: control.diagnostics } },
		);
	}
	// A refusal or withdrawal that counts closed the control: a release doesn't answer it (ADR 0030).
	const { ack } = found.value;
	if (
		ack !== null &&
		faultOf(control, ack) === null &&
		(ack.outcome === "refused" || ack.outcome === "withdrawn")
	) {
		return failure(
			"invalid_input",
			`${controlId} was ${ack.outcome}, so a release doesn't answer it; nothing was written.`,
			{
				hint: "Release without --control, or name the attempt's cancel or retry that is still open.",
				details: { field: "control", id: controlId, outcome: ack.outcome },
			},
		);
	}
	const read = await ports.runtime.readClaim({ projectUid: project.uid, issueUid: issue.uid });
	const record = read.kind === "read" ? read.record : null;
	const live =
		read.kind === "unavailable" || record === null
			? undefined
			: read.executions.find((row) => row.endedAt === null && row.generation === record.generation);
	if (live === undefined || live.uid !== control.executionUid) {
		return failure(
			"invalid_input",
			`${controlId} asks of another attempt than the one this release ends${live === undefined ? "" : ` (${live.id})`}; nothing was written.`,
			{
				hint: "Name a control of the attempt you are ending, or release without --control.",
				details: { field: "control", id: controlId },
			},
		);
	}
	return success(controlId);
}
