import {
	type ClaimHolder,
	EXECUTIONS_FOLDER,
	type ExecutionChange,
	type ExecutionEntry,
	type ExecutionOutcome,
	type ExecutionStart,
	type ExecutionSummary,
	FORMAT_VERSION,
	type IssueClaim,
	type Outcome,
	type ProjectDetail,
	type StartExecutionInput,
} from "@shipfr/contracts";
import type { NewExecutionEntry } from "@shipfr/markdown";
import {
	type Asked,
	attributionOf,
	type ClaimOperation,
	type ClaimTarget,
	claimTime,
	claimWithExecutions,
	type EndedExecution,
	type ExecutionChanges,
	holdsLiveClaim,
	type NewExecution,
	parseRequest,
	supersededLoss,
} from "./claims.ts";
import { publish } from "./events.ts";
import {
	type ExecutionFile,
	entryOf,
	type Liveness,
	loadExecutions,
	namesIssue,
	splitExecutionId,
	summarize,
	viewExecution,
} from "./executions.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { findIssue, loadIssues, parseIssueRef } from "./issues.ts";
import { isExecutionWrite, journaledWrite, type WriteSession } from "./journal.ts";
import { failure, success } from "./outcome.ts";
import type {
	Clock,
	ContentStore,
	EventSink,
	ExecutionRecord,
	IdGenerator,
	RuntimeStore,
} from "./ports.ts";
import { wholeSeconds } from "./time.ts";

/** What writing executions needs: the files, the runtime store, the clock, new UIDs, and whom to tell. */
export interface ExecutionPorts {
	readonly content: ContentStore;
	readonly runtime: RuntimeStore;
	readonly clock: Clock;
	readonly ids: IdGenerator;
	readonly events?: EventSink;
}

/** How often an append is tried again when a person's editor changed the file between ShipFR's read and write. */
const APPEND_ATTEMPTS = 3;

/**
 * The issue a claim or start names, found as `issue claim` finds it. Opening an execution also needs its readable
 * ID: the execution is named by it (ADR 0014).
 */
export async function findTarget(
	content: ContentStore,
	project: ProjectDetail,
	ref: string,
	verb: string,
): Promise<Outcome<ClaimTarget>> {
	const wanted = parseIssueRef(ref);
	if (!wanted.ok) return wanted;
	const loaded = await loadIssues(content, project);
	if (!loaded.ok) return loaded;
	const found = findIssue(loaded.value, wanted.value, project, verb);
	if (!found.ok) return found;
	const { name, detail } = found.value;
	if (detail.uid === null) {
		return failure(
			"validation.failed",
			`${detail.file} has no valid uid, so it can't be claimed: claims are kept by the issue's UID.`,
			{
				hint: `Fix its frontmatter so \`shipfr issue show ${detail.id ?? detail.file}\` shows a uid.`,
				details: { file: detail.file },
			},
		);
	}
	return success({ uid: detail.uid, id: detail.id, title: detail.title, file: detail.file, name });
}

/**
 * `execution start` (ADR 0014): claims the issue, or renews the caller's live claim, and opens an execution under it
 * in one step, under the project lock the caller holds and with the write journal. The caller's live execution is
 * returned as it is (`unchanged`); someone else's claim is `conflict.claim_held`. With an idempotency key, a resend
 * returns the first call's claim and execution.
 */
export async function startExecution(
	ports: ExecutionPorts,
	project: ProjectDetail,
	input: Omit<StartExecutionInput, "scope">,
): Promise<Outcome<ExecutionStart>> {
	const asked = parseRequest("claim", {
		holder: input.holder,
		...(input.lease_minutes === undefined ? {} : { lease_minutes: input.lease_minutes }),
	});
	if (!asked.ok) return asked;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	const keyed =
		key.value === null
			? null
			: {
					key: key.value,
					operation: "execution.start" as const,
					projectUid: project.uid,
					// The holder is left out, as for edits: a resend after a reconnect has a new token.
					input: { ref: input.ref, lease_minutes: input.lease_minutes },
				};
	return journaledWrite(ports, project, "execution.start", keyed, async (session) => {
		const target = await findTarget(ports.content, project, input.ref, "Start");
		if (!target.ok) return target;
		const opened = await openExecution(ports, project, session, asked.value, target.value);
		if (!opened.ok) return opened;
		const { claim, execution } = opened.value;
		if (claim.claim === null) throw new Error("a started execution has no claim");
		return success(
			{
				project: claim.project,
				issue: claim.issue,
				change: execution.change === "started" ? "started" : "unchanged",
				claim: claim.claim,
				execution: execution.execution,
			},
			opened.warnings,
		);
	});
}

/**
 * Claims the issue (or renews the caller's claim) and opens an execution under it, inside a journaled write: the
 * number is the next of the issue's executions, from its files and the runtime store's rows; the row is recorded in
 * the claim's transaction, then the file is created. A live one under the caller's claim is returned as it is, and
 * its file made again if it went missing.
 */
async function openExecution(
	ports: ExecutionPorts,
	project: ProjectDetail,
	session: WriteSession,
	asked: Asked,
	target: ClaimTarget,
): Promise<Outcome<{ readonly claim: IssueClaim; readonly execution: ExecutionChange }>> {
	if (target.id === null) {
		return failure(
			"validation.failed",
			`${target.file} has no valid id, so an execution can't be named for it: an execution's ID is its issue's ID and a number.`,
			{
				hint: "Fix its frontmatter so `shipfr issue show` shows an id.",
				details: { file: target.file },
			},
		);
	}
	const files = await loadExecutions(
		ports.content,
		project.path,
		project.uid,
		namesIssue(target.id),
	);
	if (!files.ok) return files;
	const before = await ports.runtime.readClaim({ projectUid: project.uid, issueUid: target.uid });
	const rows = before.kind === "read" ? before.executions : [];
	const n = nextNumber(target.id, files.value, rows);
	const id = `${target.id}-e${n}`;
	const start: NewExecution = { uid: ports.ids.uuid(), id, file: `${EXECUTIONS_FOLDER}/${id}.md` };

	const applied = await claimWithExecutions(ports, project, "claim", asked, target, start);
	if (!applied.ok) return applied;
	const { claim, executions } = applied.value;
	// Ends this machine recorded before without writing the file (a paused project's release), closed now.
	const earlier: EndedExecution[] = files.value.flatMap((file) => {
		const row = rows.find((r) => r.uid === file.uid);
		if (file.outcome !== null || row?.endedAt == null || row.outcome === null) return [];
		if (executions.ended.some((ended) => ended.record.uid === row.uid)) return [];
		return [{ record: row, end: { outcome: row.outcome, at: row.endedAt, by: null } }];
	});
	const written = await writeExecutions(ports, project, session, target, asked.holder, {
		...executions,
		ended: [...earlier, ...executions.ended],
	});
	if (!written.ok) return written;
	const opened = written.value.started ?? written.value.live;
	if (opened === null) throw new Error("a claim with start opened no execution");
	return success(
		{
			claim,
			execution: {
				change: written.value.started === null ? "unchanged" : "started",
				execution: opened,
			},
		},
		[...applied.warnings, ...written.warnings],
	);
}

/** One more than the highest number among the issue's executions: in its file names, their IDs and this machine's rows. */
function nextNumber(
	issueId: string,
	files: readonly ExecutionFile[],
	rows: readonly ExecutionRecord[],
): number {
	let highest = 0;
	const count = (id: string | null): void => {
		const split = id === null ? null : splitExecutionId(id);
		if (split !== null && split.issue === issueId) highest = Math.max(highest, split.n);
	};
	for (const file of files) {
		count(file.id);
		count(file.name.endsWith(".md") ? file.name.slice(0, -3) : null);
	}
	for (const row of rows) count(row.id);
	return highest + 1;
}

/**
 * A claim call that may end executions (claim, release, revoke) and, with `start`, open one: inside a journaled write
 * when the project can be written, so each ended execution gets its `## Ended` entry; otherwise (a paused project) the
 * runtime store records the end and the file waits for the next write that touches the issue (ADR 0014, call 5).
 */
export async function claimAndRecord(
	ports: ExecutionPorts,
	project: ProjectDetail,
	operation: ClaimOperation,
	asked: Asked,
	target: ClaimTarget,
	options: { readonly start: boolean; readonly files: boolean },
): Promise<Outcome<IssueClaim>> {
	const run = async (session: WriteSession | null): Promise<Outcome<IssueClaim>> => {
		if (options.start && session !== null) {
			const opened = await openExecution(ports, project, session, asked, target);
			if (!opened.ok) return opened;
			return success({ ...opened.value.claim, execution: opened.value.execution }, opened.warnings);
		}
		const applied = await claimWithExecutions(ports, project, operation, asked, target, null);
		if (!applied.ok) return applied;
		const { claim, executions } = applied.value;
		if (session === null) return success(claim, applied.warnings);
		const written = await writeExecutions(
			ports,
			project,
			session,
			target,
			asked.holder,
			executions,
			{
				actor: asked.actor,
			},
		);
		if (!written.ok) return written;
		// A release or revoke names the live execution it ended.
		const ended =
			operation === "release" || operation === "revoke"
				? written.value.ended.find(
						(summary) => summary.state === (operation === "revoke" ? "revoked" : "released"),
					)
				: undefined;
		return success(
			ended === undefined ? claim : { ...claim, execution: { change: "ended", execution: ended } },
			[...applied.warnings, ...written.warnings],
		);
	};
	if (!options.files) return run(null);
	return journaledWrite(
		ports,
		project,
		options.start ? "execution.start" : "execution.append",
		null,
		run,
	);
}

/** The files a claim call's execution changes need: each end appended, a new one created, a lost one made again. */
export async function writeExecutions(
	ports: ExecutionPorts,
	project: ProjectDetail,
	session: WriteSession,
	target: ClaimTarget,
	holder: ClaimHolder | null,
	changes: ExecutionChanges,
	by: { readonly actor: string } | null = null,
): Promise<
	Outcome<{
		readonly started: ExecutionSummary | null;
		readonly live: ExecutionSummary | null;
		readonly ended: readonly ExecutionSummary[];
	}>
> {
	const ended: ExecutionSummary[] = [];
	for (const { record, end } of changes.ended) {
		const closed = await appendTo(ports, project, session, target, record, (file) => ({
			entry: {
				heading: "Ended",
				facts: [
					["At", wholeSeconds(new Date(end.at))],
					["Reason", end.outcome],
					...(end.by !== null && (end.outcome === "revoked" || end.outcome === "reset")
						? ([["By", end.by]] as const)
						: []),
				],
			},
			end: { ended_at: wholeSeconds(new Date(end.at)), outcome: end.outcome },
			skip: file.outcome !== null,
		}));
		// An end the file can't take (gone, invalid, ended by hand) is left: the runtime store has it.
		if (!closed.ok || closed.value === null) continue;
		ended.push(closed.value.summary);
		publish(ports.events, {
			...changeOf(project, target, "execution.ended", closed.value.revision, holder, by),
			execution: { uid: record.uid, id: record.id, file: record.file, outcome: end.outcome },
		});
	}
	let started: ExecutionSummary | null = null;
	let live: ExecutionSummary | null = null;
	const opened = changes.started ?? changes.live;
	if (opened !== null && holder !== null) {
		const created = await createFile(ports, project, session, target, opened, holder);
		if (!created.ok) return created;
		const summary = created.value.summary;
		if (changes.started !== null) started = summary;
		else live = summary;
		if (created.value.created) {
			publish(ports.events, {
				...changeOf(project, target, "execution.started", created.value.revision, holder, null),
				execution: { uid: opened.uid, id: opened.id, file: opened.file },
			});
		}
	}
	return success({ started, live, ended });
}

/** A change event about an execution of the issue. */
export function changeOf(
	project: ProjectDetail,
	target: ClaimTarget,
	kind: "execution.started" | "execution.updated" | "execution.ended",
	revision: string,
	holder: ClaimHolder | null,
	by: { readonly actor: string } | null,
) {
	return {
		kind,
		origin: "shipfr" as const,
		project: { uid: project.uid, key: project.key, path: project.path },
		issue: { uid: target.uid, id: target.id, file: target.name, previous_file: null },
		revision,
		fields: null,
		...attributionOf(holder, by?.actor ?? null),
	};
}

function fileName(record: Pick<ExecutionRecord, "file">): string {
	return record.file.slice(EXECUTIONS_FOLDER.length + 1);
}

/**
 * Creates an execution's file: its frontmatter and no entries (ADR 0014). A file already there for it (a live one
 * returned as it is) is read, not written.
 */
async function createFile(
	ports: ExecutionPorts,
	project: ProjectDetail,
	session: WriteSession,
	target: ClaimTarget,
	record: ExecutionRecord,
	holder: ClaimHolder,
): Promise<
	Outcome<{
		readonly summary: ExecutionSummary;
		readonly revision: string;
		readonly created: boolean;
	}>
> {
	const name = fileName(record);
	const present = await ports.content.readExecutionFile(project.path, name);
	if (present.kind === "read") {
		const file = viewExecution(name, present, project.uid);
		return success({
			summary: await summaryNow(ports, project, file, target),
			revision: file.revision ?? "",
			created: false,
		});
	}
	const journal = session.attempt({
		issueUid: target.uid,
		issueId: target.id,
		expectedRevision: null,
	});
	const write = await ports.content.createExecutionFile(
		project.path,
		name,
		{
			fields: [
				{ key: "schema_version", value: FORMAT_VERSION },
				{ key: "uid", value: record.uid, quote: true },
				{ key: "id", value: record.id, quote: true },
				{ key: "project_uid", value: project.uid, quote: true },
				{ key: "issue_uid", value: target.uid, quote: true },
				...(holder.agent === undefined ? [] : [{ key: "agent", value: holder.agent, quote: true }]),
				{ key: "actor", value: holder.actor, quote: true },
				{ key: "via", value: holder.via, quote: true },
				...(holder.session === undefined
					? []
					: [{ key: "session", value: holder.session, quote: true }]),
				{ key: "generation", value: record.generation },
				{ key: "started_at", value: wholeSeconds(new Date(record.startedAt)), quote: true },
			],
			body: "",
		},
		journal,
	);
	if (write.kind === "exists") {
		await session.discard();
		return failure(
			"io.failure",
			`${record.file} appeared while ShipFR was creating it, so nothing was written over it.`,
			{
				hint: "Look at the file, then run `shipfr execution start` again.",
				details: { file: record.file },
			},
		);
	}
	session.wrote();
	await session.finish();
	const read = await ports.content.readExecutionFile(project.path, name);
	if (read.kind === "missing") {
		return failure(
			"not_found.execution",
			`${record.file} was removed just after ShipFR created it.`,
			{
				details: { file: record.file, reason: "missing" },
			},
		);
	}
	const file = viewExecution(name, read, project.uid);
	return success({
		summary: await summaryNow(ports, project, file, target),
		revision: write.revision,
		created: true,
	});
}

/** What an append gives the file: the entry, the end keys with the last one, or `skip` to write nothing. */
export interface Appending {
	readonly entry: NewExecutionEntry;
	readonly end?: { readonly ended_at: string; readonly outcome: ExecutionOutcome };
	readonly skip?: boolean;
}

/**
 * Appends one entry to an execution's file (ADR 0014, writing safely): the file is read again, must be valid and not
 * ended, and the entry goes after its last byte in one atomic, journaled write. A file a person changed between the
 * read and the rename is read again and the entry appended to their bytes. Null: `build` asked to skip.
 */
export async function appendTo(
	ports: ExecutionPorts,
	project: ProjectDetail,
	session: WriteSession,
	target: Pick<ClaimTarget, "uid" | "id">,
	record: Pick<ExecutionRecord, "file" | "id">,
	build: (file: ExecutionFile) => Appending,
): Promise<
	Outcome<{
		readonly summary: ExecutionSummary;
		readonly revision: string;
		readonly file: ExecutionFile;
	} | null>
> {
	const name = fileName(record);
	// A write to this file that stopped mid-way and found it changed: an append reads the file again, so the bytes a
	// person left stand and the entry goes after them.
	for (const blocked of session.blocked) {
		if (isExecutionWrite(blocked) && blocked.file === name)
			await ports.runtime.dropWrite(blocked.id);
	}
	for (let attempt = 1; ; attempt++) {
		const read = await ports.content.readExecutionFile(project.path, name);
		if (read.kind === "missing") {
			return failure(
				"not_found.execution",
				`${record.file} is gone, so nothing was written to it.`,
				{
					details: { file: record.file, id: record.id, reason: "missing" },
				},
			);
		}
		const file = viewExecution(name, read, project.uid);
		if (file.newerSchema) {
			return failure(
				"schema.unsupported",
				`${record.file} uses a newer file format than this ShipFR supports, so it is never written.`,
				{ hint: "Update ShipFR.", details: { file: record.file } },
			);
		}
		if (!file.valid || file.revision === null) {
			return failure(
				"validation.failed",
				`${record.file} is invalid, so ShipFR won't write to it until it is fixed: ${file.diagnostics[0]?.message ?? "it can't be read"}`,
				{ details: { file: record.file, diagnostics: file.diagnostics } },
			);
		}
		const appending = build(file);
		if (appending.skip === true) return success(null);
		if (file.outcome !== null) {
			return failure(
				"execution.ended",
				`${file.id ?? record.id} ended (${file.outcome}) at ${file.endedAt}, so nothing more is written to it.`,
				{
					hint: "Start a new execution with `shipfr execution start` (MCP: issue_claim with start).",
					details: { outcome: file.outcome, ended_at: file.endedAt, file: record.file },
				},
			);
		}
		const journal = session.attempt({
			issueUid: target.uid,
			issueId: target.id,
			expectedRevision: file.revision,
		});
		const write = await ports.content.appendExecutionFile(
			project.path,
			name,
			{
				entry: appending.entry,
				...(appending.end === undefined ? {} : { end: appending.end }),
				expectedRevision: file.revision,
			},
			journal,
		);
		switch (write.kind) {
			case "written": {
				session.wrote();
				await session.finish();
				const after = await ports.content.readExecutionFile(project.path, name);
				const now = after.kind === "missing" ? file : viewExecution(name, after, project.uid);
				return success({
					summary: await summaryNow(ports, project, now, target),
					revision: write.revision,
					file: now,
				});
			}
			case "stale":
				await session.discard();
				if (attempt >= APPEND_ATTEMPTS) {
					return failure(
						"conflict.stale_revision",
						`${record.file} kept changing while ShipFR appended to it, so nothing was written.`,
						{ hint: "Try again once nobody is editing it.", details: { file: record.file } },
					);
				}
				continue;
			case "missing":
				await session.discard();
				return failure(
					"not_found.execution",
					`${record.file} is gone, so nothing was written to it.`,
					{
						details: { file: record.file, id: record.id, reason: "missing" },
					},
				);
			case "too_large":
				await session.discard();
				return failure(
					"execution.full",
					`${record.file} would grow past 1 MiB with this entry, so it was not written.`,
					{
						hint: "Hand off, release the claim, and start a new execution.",
						details: { file: record.file, size: write.size },
					},
				);
			case "refused":
				await session.discard();
				return failure(
					"validation.failed",
					`${record.file} can't be appended to: ${write.message}`,
					{
						details: { file: record.file },
					},
				);
		}
	}
}

/** An execution's summary as it stands now: its file, and the runtime store's row and claim, read again. */
export async function summaryNow(
	ports: Pick<ExecutionPorts, "runtime" | "clock">,
	project: ProjectDetail,
	file: ExecutionFile,
	target: Pick<ClaimTarget, "uid" | "id">,
): Promise<ExecutionSummary> {
	const read = await ports.runtime.readClaim({ projectUid: project.uid, issueUid: target.uid });
	const liveness: Liveness =
		read.kind === "unavailable"
			? { kind: "unavailable" }
			: {
					kind: "read",
					rows: new Map(read.executions.map((row) => [row.uid, row])),
					claims: new Map(read.record === null ? [] : [[target.uid, read.record]]),
					time: claimTime(ports.clock.now(), read.highWater),
					epoch: { epoch: read.epoch, rotatedAt: null, reason: null, by: null },
				};
	return summarize(file, liveness, target.id);
}

/** An entry an agent posts under its claim: its kind, facts after `At`, text and fields (ADR 0014). */
export interface PostedEntry {
	readonly kind: "Progress" | "Handoff";
	readonly facts: readonly (readonly [label: string, value: string])[];
	readonly text?: string;
	readonly fields?: readonly (readonly [name: string, value: string])[];
}

/**
 * Appends an entry to the issue's live execution, as only its claim's live holder may (ADR 0014, writing safely):
 * under the project lock the caller holds and with the journal, the claim is checked, the file read again, and the
 * entry numbered from the file and appended after its last byte. It depends on nothing else in the file, so it takes
 * no expected revision, and two writers both land, in lock order. Counts as the holder's last call on the issue.
 */
export async function appendEntry(
	ports: ExecutionPorts,
	project: ProjectDetail,
	input: { readonly ref: string; readonly holder: ClaimHolder; readonly entry: PostedEntry },
): Promise<Outcome<{ readonly execution: ExecutionSummary; readonly entry: ExecutionEntry }>> {
	const asked = parseRequest("renew", { holder: input.holder });
	if (!asked.ok) return asked;
	const holder = asked.value.holder as ClaimHolder;
	return journaledWrite(ports, project, "execution.append", null, async (session) => {
		const target = await findTarget(ports.content, project, input.ref, "Write to");
		if (!target.ok) return target;
		const state = await ports.runtime.readFence(
			{ projectUid: project.uid, issueUid: target.value.uid },
			holder.token,
		);
		const shown = target.value.id ?? target.value.file;
		// A session whose claim a resume took (ADR 0014) hears that, with the execution that goes on.
		const superseded = supersededLoss<never>(state, ports.clock.now(), shown, holder);
		if (superseded !== null) return superseded;
		if (!holdsLiveClaim(state, ports.clock.now()) || state.record === null) {
			return failure(
				state.holds || state.record === null ? "conflict.claim_lost" : "conflict.claim_held",
				`You hold no live claim on ${shown}, so nothing was written to its execution.`,
				{
					hint: `Claim it with \`shipfr execution start ${shown}\` (MCP: issue_claim with start).`,
					details: { generation: state.record?.generation ?? null },
				},
			);
		}
		const generation = state.record.generation;
		const row = state.executions.find((r) => r.endedAt === null && r.generation === generation);
		if (row === undefined) {
			return failure("not_found.execution", `${shown} has no live execution under your claim.`, {
				hint: `Start one with \`shipfr execution start ${shown}\`.`,
				details: { ref: input.ref, reason: "none" },
			});
		}
		const at = wholeSeconds(ports.clock.now());
		const appended = await appendTo(ports, project, session, target.value, row, (file) => {
			const n =
				(file.body?.entries.filter((entry) => entry.kind === input.entry.kind).length ?? 0) + 1;
			return {
				entry: {
					heading: `${input.entry.kind} ${n}`,
					facts: [["At", at], ...input.entry.facts],
					...(input.entry.text === undefined ? {} : { text: input.entry.text }),
					...(input.entry.fields === undefined ? {} : { fields: input.entry.fields }),
				},
			};
		});
		if (!appended.ok) return appended;
		if (appended.value === null) throw new Error("an append was skipped");
		await ports.runtime.touchExecution(row.uid, ports.clock.now().toISOString());
		const last = appended.value.file.body?.entries.at(-1);
		if (last === undefined) throw new Error("an appended entry is missing");
		return success({ execution: appended.value.summary, entry: entryOf(last) });
	});
}
