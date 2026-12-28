import {
	type ClaimHolder,
	type ClaimView,
	type Diagnostic,
	EXECUTIONS_FOLDER,
	type ExecutionChange,
	type ExecutionEntry,
	type ExecutionOutcome,
	type ExecutionPost,
	type ExecutionRunner,
	type ExecutionStart,
	type ExecutionSummary,
	FORMAT_VERSION,
	type IssueClaim,
	type Outcome,
	type ProjectDetail,
	type StartExecutionInput,
} from "@shipfr/contracts";
import {
	type ExecutionEntrySource,
	formatExecutionEntry,
	type NewExecutionEntry,
} from "@shipfr/markdown";
import {
	type Asked,
	attributionOf,
	type ClaimOperation,
	type ClaimTarget,
	callerClaimOf,
	claimTime,
	claimWithExecutions,
	type EndedExecution,
	type ExecutionChanges,
	endSubmitted,
	type NewExecution,
	parseRequest,
} from "./claims.ts";
import { checkRetryOf } from "./dispatch.ts";
import { publish } from "./events.ts";
import { namesIssueEvidence } from "./evidence.ts";
import { overlapsNow, overlapWarnings } from "./execution-overlap.ts";
import {
	machinePlaceOf,
	type PlaceRead,
	runnerMapping,
	workspaceEntry,
} from "./execution-places.ts";
import {
	afterEntry,
	byRecord,
	type ExecutionFile,
	entryOf,
	findAttempts,
	type Liveness,
	latestWorkspace,
	livenessOf,
	loadExecutions,
	lostAttempt,
	namesIssue,
	parseExecutionRef,
	splitExecutionId,
	stateMismatchWarning,
	summarize,
	takesEntries,
	viewExecution,
	workspaceOf,
} from "./executions.ts";
import { namesIssueGitLink } from "./git-links.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { findIssue, loadIssues, parseIssueRef, refOf } from "./issues.ts";
import { isExecutionWrite, journaledWrite, type WriteSession } from "./journal.ts";
import { grouped } from "./limits.ts";
import { failure, success } from "./outcome.ts";
import type {
	Clock,
	ContentStore,
	EventSink,
	ExecutionMachinePlace,
	ExecutionRecord,
	ExecutionStartRecord,
	IdGenerator,
	Ports,
	ProjectLocks,
	ReviewSeals,
	RuntimeStore,
	SourceRead,
} from "./ports.ts";
import { askingExecutions } from "./requests.ts";
import { wholeSeconds } from "./time.ts";
import { beforeFirstChange } from "./worktree.ts";

/** What writing executions needs: the files, the runtime store, the clock, new UIDs, and whom to tell. */
export interface ExecutionPorts {
	readonly content: ContentStore;
	readonly runtime: RuntimeStore;
	readonly locks: ProjectLocks;
	readonly clock: Clock;
	readonly ids: IdGenerator;
	readonly events?: EventSink;
	/** The review key's seals, for judging the pending requests that make an execution `waiting` (ADR 0029). */
	readonly seals: ReviewSeals;
	/** The secret detector's live credentials and the call's policy (ADR 0033). */
	readonly credentials?: NonNullable<Ports["credentials"]>;
	readonly secrets?: NonNullable<Ports["secrets"]>;
	/** Whether a progress report's links may name a place outside the project (ADR 0033's `retention.transcripts`). */
	readonly retention?: NonNullable<Ports["retention"]>;
}

/**
 * What a new execution file starts with besides ADR 0014's keys (ADR 0030): the runner in its frontmatter, and the
 * Workspace 1 entry the start's place gives, already checked.
 */
export interface Opening {
	readonly runner: ExecutionRunner | null;
	readonly workspace: NewExecutionEntry | null;
	/** The start's dispatch key (ADR 0030): looked for first, and written into the file a start creates. */
	readonly dispatchKey?: string | null;
	/** The attempt this one retries, by ID, checked against the issue's executions under the lock. */
	readonly retryOf?: string | null;
	/** Where it works on this machine, when Workspace 1 was read from Git (ADR 0030): kept in the runtime store. */
	readonly machine?: ExecutionMachinePlace | null;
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
	input: Omit<StartExecutionInput, "scope" | "runner" | "workspace" | "folder">,
	opening: Opening = { runner: null, workspace: null },
): Promise<Outcome<ExecutionStart>> {
	const started = await startOnce(ports, project, input, opening);
	if (!started.ok) return started;
	const execution = await withOverlapsNow(ports, project, started.value.execution);
	return success({ ...started.value, execution }, [
		...started.warnings,
		...overlapWarnings(execution),
	]);
}

async function startOnce(
	ports: ExecutionPorts,
	project: ProjectDetail,
	input: Omit<StartExecutionInput, "scope" | "runner" | "workspace" | "folder">,
	opening: Opening,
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
					input: {
						ref: input.ref,
						lease_minutes: input.lease_minutes,
						...(opening.dispatchKey == null ? {} : { dispatch_key: opening.dispatchKey }),
						...(opening.retryOf == null ? {} : { retry_of: opening.retryOf }),
					},
				};
	return journaledWrite<ExecutionStart>(
		ports,
		project,
		"execution.start",
		keyed,
		async (session) => {
			const dispatched = await dispatchedFirst(ports, project, opening, asked.value);
			if (!dispatched.ok) return dispatched;
			if (dispatched.value !== null) {
				const { target, claim, execution } = dispatched.value;
				return success({
					project: refOf(project),
					issue: { uid: target.uid, id: target.id, title: target.title, file: target.file },
					change: "unchanged",
					dispatched: true,
					claim,
					execution,
				});
			}
			const target = await findTarget(ports.content, project, input.ref, "Start");
			if (!target.ok) return target;
			const opened = await openExecution(
				ports,
				project,
				session,
				asked.value,
				target.value,
				undefined,
				opening,
			);
			if (!opened.ok) return opened;
			const { claim, execution } = opened.value;
			if (claim.claim === null || execution === null)
				throw new Error("a started execution has no claim");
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
		},
	);
}

/**
 * Claims the issue (or renews the caller's claim) and opens an execution under it, inside a journaled write: the
 * number is the next of the issue's executions, from its files and the runtime store's rows; the row is recorded in
 * the claim's transaction, then the file is created, and with it what the attempt was started with. A live one under the
 * caller's claim is returned as it is, and its file made again if it went missing, which the answer says.
 */
async function openExecution(
	ports: ExecutionPorts,
	project: ProjectDetail,
	session: WriteSession,
	asked: Asked,
	target: ClaimTarget,
	how: { readonly operation: "claim" | "renew"; readonly start: boolean } = {
		operation: "claim",
		start: true,
	},
	opening: Opening | null = null,
): Promise<
	Outcome<{
		readonly claim: IssueClaim;
		readonly execution: ExecutionChange | null;
		readonly ended: readonly ExecutionSummary[];
		/** The issue's execution files as read under the lock, before any write of this call. */
		readonly files: readonly ExecutionFile[];
	}>
> {
	if (target.id === null && how.start) {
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
		project,
		// An issue without an ID has no execution named for it.
		target.id === null ? () => false : namesIssue(target.id),
	);
	if (!files.ok) return files;
	const before = await ports.runtime.readClaim({ projectUid: project.uid, issueUid: target.uid });
	const rows = before.kind === "read" ? before.executions : [];
	if (opening?.retryOf != null) {
		const retry = checkRetryOf(opening.retryOf, target, files.value, rows);
		if (!retry.ok) return retry;
	}
	let start: NewExecution | null = null;
	if (how.start && target.id !== null) {
		// Every attempt recorded in the project: another issue may have had this ID before a pull renumbered it.
		const all = await ports.runtime.readExecutions(project.uid);
		const given = all.kind === "read" ? all.executions : rows;
		const id = `${target.id}-e${nextNumber(target.id, files.value, given)}`;
		start = {
			uid: ports.ids.uuid(),
			id,
			file: `${EXECUTIONS_FOLDER}/${id}.md`,
			place: opening?.machine ?? null,
		};
	}
	if (opening?.dispatchKey != null) {
		const live = await liveUnkeyed(ports, project, target, asked, files.value, opening.dispatchKey);
		if (live !== null) return live;
	}

	// A renewal can run again, so the look is left for the file; a claim is granted once.
	if (how.operation === "claim") await beforeFirstChange(ports.locks, project.uid);
	const applied = await claimWithExecutions(ports, project, how.operation, asked, target, start);
	if (!applied.ok) return applied;
	const { claim, executions } = applied.value;
	// Ends this machine recorded before without writing the file (a paused project's release), closed now.
	const earlier: EndedExecution[] = files.value.flatMap((file) => {
		const row = rows.find((r) => r.uid === file.uid);
		if (file.outcome !== null || row?.endedAt == null || row.outcome === null) return [];
		if (executions.ended.some((ended) => ended.record.uid === row.uid)) return [];
		return [{ record: row, end: { outcome: row.outcome, at: row.endedAt, by: null } }];
	});
	const written = await writeExecutions(
		ports,
		project,
		session,
		target,
		asked.holder,
		{ ...executions, ended: [...earlier, ...executions.ended] },
		null,
		files.value,
		opening,
	);
	if (!written.ok) return written;
	const opened = written.value.started ?? written.value.live;
	if (opened === null && how.start) throw new Error("a claim with start opened no execution");
	return success(
		{
			claim,
			execution:
				opened === null
					? null
					: {
							change: written.value.started === null ? "unchanged" : "started",
							execution: opened,
						},
			ended: written.value.ended,
			files: files.value,
		},
		[...applied.warnings, ...written.warnings],
	);
}

/**
 * A keyed start's refusal when the caller already holds a live attempt at the issue started without that key (ADR
 * 0030): the start would return that attempt, so the key would name nothing for good. Null to go on, also when the
 * live attempt has neither a file nor a record of its start (it was killed before the file landed): the start makes the
 * file, with the key.
 */
async function liveUnkeyed(
	ports: ExecutionPorts,
	project: ProjectDetail,
	target: ClaimTarget,
	asked: Asked,
	files: readonly ExecutionFile[],
	key: string,
): Promise<Outcome<never> | null> {
	const read = await ports.runtime.readClaim(
		{ projectUid: project.uid, issueUid: target.uid },
		asked.holder?.token,
	);
	const claim = callerClaimOf(read, ports.clock.now());
	if (read.kind !== "read" || claim === null) return null;
	const row = read.executions.find(
		(candidate) => candidate.endedAt === null && candidate.generation === claim.generation,
	);
	if (row === undefined) return null;
	const startedWith = row.started ?? files.find((one) => one.uid === row.uid);
	if (startedWith === undefined || startedWith.dispatchKey === key) return null;
	return failure(
		"invalid_input",
		`You hold ${row.id}, a live attempt started without dispatch key ${key}, so a start with that key would name no attempt of its own.`,
		{
			hint: `Release ${row.id} first (\`shipfr issue release\`), or start without the dispatch key to go on with it.`,
			details: { field: "dispatch_key", reason: "live_execution", execution: row.id },
		},
	);
}

/**
 * The issue of the caller's live attempt in the project with neither a file nor a record of its start: a keyed start
 * killed after its claim and row, before its file landed (ADR 0030). A keyed `issue next` resends there, as `execution start` and
 * `issue claim` do, instead of picking another issue. Null when there is none.
 */
export async function orphanedStart(
	ports: ExecutionPorts,
	project: ProjectDetail,
	asked: Asked,
): Promise<string | null> {
	if (asked.holder == null) return null;
	const claims = await ports.runtime.readClaims(project.uid);
	const listed = await ports.content.listExecutionFiles(project.path);
	if (claims.kind !== "read" || listed.kind !== "read") return null;
	const names = new Set(listed.names);
	const held = [...claims.records]
		.filter(([, record]) => record.state === "held")
		.map(([uid]) => uid);
	for (const issueUid of held.sort()) {
		const read = await ports.runtime.readClaim(
			{ projectUid: project.uid, issueUid },
			asked.holder.token,
		);
		const claim = callerClaimOf(read, ports.clock.now());
		if (read.kind !== "read" || claim === null) continue;
		const row = read.executions.find(
			(candidate) => candidate.endedAt === null && candidate.generation === claim.generation,
		);
		if (row !== undefined && row.started === undefined && !names.has(fileName(row)))
			return issueUid;
	}
	return null;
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

/** What a claim call does besides claiming. */
interface ClaimOptions {
	readonly start: boolean;
	readonly files: boolean;
	readonly opening?: Opening;
	/** The dispatch key was looked for already under this lock (`issue next`), so it isn't looked for again. */
	readonly looked?: true;
	/** A release's control, checked already: its ID goes in the `## Ended` entry (ADR 0030). */
	readonly control?: string;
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
	options: ClaimOptions,
): Promise<Outcome<IssueClaim>> {
	const claimed = await claimOnce(ports, project, operation, asked, target, options);
	// Only a start says where an attempt works: its overlaps come with the answer (ADR 0030).
	const change = claimed.ok && options.start ? claimed.value.execution : undefined;
	if (!claimed.ok || change === undefined || change.change === "ended") return claimed;
	const execution = await withOverlapsNow(ports, project, change.execution);
	return success({ ...claimed.value, execution: { ...change, execution } }, [
		...claimed.warnings,
		...overlapWarnings(execution),
	]);
}

async function claimOnce(
	ports: ExecutionPorts,
	project: ProjectDetail,
	operation: ClaimOperation,
	asked: Asked,
	target: ClaimTarget,
	options: ClaimOptions,
): Promise<Outcome<IssueClaim>> {
	const run = async (session: WriteSession | null): Promise<Outcome<IssueClaim>> => {
		if (options.start && session !== null) {
			const dispatched =
				options.looked === true
					? success(null)
					: await dispatchedFirst(ports, project, options.opening ?? null, asked);
			if (!dispatched.ok) return dispatched;
			if (dispatched.value !== null) {
				const { target: named, claim, execution } = dispatched.value;
				return success({
					project: refOf(project),
					issue: { uid: named.uid, id: named.id, title: named.title, file: named.file },
					change: "none",
					claim,
					execution: { change: "unchanged", dispatched: true, execution },
				});
			}
			const opened = await openExecution(
				ports,
				project,
				session,
				asked,
				target,
				undefined,
				options.opening ?? null,
			);
			if (!opened.ok) return opened;
			const { claim, execution } = opened.value;
			return success(execution === null ? claim : { ...claim, execution }, opened.warnings);
		}
		// Without a session it writes no file: a renewal, or a release the gate refused.
		if (session !== null) await beforeFirstChange(ports.locks, project.uid);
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
				...(options.control === undefined ? {} : { control: options.control }),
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
	/** Who ended it, for `revoked` and `reset`; with `control`, the control a release answers (ADR 0030). */
	by: { readonly actor: string; readonly control?: string } | null = null,
	/** Files already read and parsed under this lock, so the same revision isn't parsed again. */
	known: readonly ExecutionFile[] = [],
	/** What a file this call creates starts with (ADR 0030). */
	opening: Opening | null = null,
): Promise<
	Outcome<{
		readonly started: ExecutionSummary | null;
		readonly live: ExecutionSummary | null;
		readonly ended: readonly ExecutionSummary[];
	}>
> {
	const ended: ExecutionSummary[] = [];
	const warnings: Diagnostic[] = [];
	for (const { record: row, end } of changes.ended) {
		const held = await holderOf(ports, project, row, known);
		if (held.kind !== "held") {
			// The runtime store has the end; the next line says so of one just given to an attempt started here.
			if (row.started !== undefined && (end.outcome === "released" || end.outcome === "revoked")) {
				ended.push(await summaryNow(ports, project, lostAttempt(row, held.file), target));
				warnings.push(endNotWritten(row, held));
			}
			continue;
		}
		const record = { ...row, file: held.file.file };
		const closed = await appendTo(
			ports,
			project,
			session,
			target,
			record,
			(file) => ({
				entry: {
					heading: "Ended",
					facts: [
						["At", wholeSeconds(new Date(end.at))],
						["Reason", end.outcome],
						...(end.by !== null && (end.outcome === "revoked" || end.outcome === "reset")
							? ([["By", end.by]] as const)
							: []),
						...(by?.control !== undefined && end.outcome === "released"
							? ([["Control", by.control]] as const)
							: []),
					],
				},
				end: { ended_at: wholeSeconds(new Date(end.at)), outcome: end.outcome },
				// Whose end is in it can't be told, so it is never put in place of: the runtime store has this one.
				skip: file.outcome !== null && file.endedAt !== null,
			}),
			{ known: held.file },
		);
		// An end the file can't take (gone, invalid) is left: the runtime store has it.
		if (!closed.ok) continue;
		if (closed.value === null) {
			ended.push(await summaryNow(ports, project, held.file, target));
			continue;
		}
		ended.push((await readAfter(ports, project, record, closed.value.file, target)).summary);
		publish(ports.events, {
			...changeOf(project, target, "execution.ended", closed.value.revision, holder, by),
			execution: { uid: record.uid, id: record.id, file: record.file, outcome: end.outcome },
		});
	}
	let started: ExecutionSummary | null = null;
	let live: ExecutionSummary | null = null;
	const opened = changes.started ?? changes.live;
	if (opened !== null && holder !== null) {
		const created = await createFile(
			ports,
			project,
			session,
			target,
			opened,
			holder,
			known,
			// Only a file made now takes the start's runner and workspace; a live one's file made again doesn't, unless a
			// keyed start makes it again: that start was killed before its file landed, so the file is the resend's
			// whole opening, its runner and workspace with its key (ADR 0030).
			changes.started !== null || opening?.dispatchKey != null ? opening : null,
		);
		if (!created.ok) return created;
		warnings.push(...created.warnings);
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
	return success({ started, live, ended }, warnings);
}

/** Where an attempt's next write goes. */
type Holder =
	| { readonly kind: "held"; readonly file: ExecutionFile }
	/** No file: `file` is null. `altered`: the file under its name can't be read as it. `taken`: it is another attempt's. */
	| { readonly kind: "missing"; readonly file: null }
	| { readonly kind: "altered" | "taken"; readonly file: ExecutionFile };

/** The file that holds an attempt: the one with its UID, under its own name first, else under any other. */
async function holderOf(
	{ content }: Pick<ExecutionPorts, "content">,
	project: ProjectDetail,
	record: Pick<ExecutionRecord, "uid" | "file" | "started">,
	/** Files already read under this lock. */
	known: readonly ExecutionFile[],
): Promise<Holder> {
	const name = fileName(record);
	let there = known.find((file) => file.name === name) ?? null;
	if (there === null) {
		const read = await content.readExecutionFile(project.path, name);
		if (read.kind !== "missing") there = viewExecution(name, read, project);
	}
	if (there?.uid === record.uid) return { kind: "held", file: there };
	// A new attempt, or a start killed before its file landed: no file under any name is its own yet.
	if (there === null && record.started === undefined) return { kind: "missing", file: null };
	const all = await loadExecutions(content, project.path, project);
	const file = all.ok ? all.value.find((one) => one.uid === record.uid) : undefined;
	if (file !== undefined) return { kind: "held", file };
	if (there === null) return { kind: "missing", file: null };
	return { kind: there.uid === null ? "altered" : "taken", file: there };
}

/** The warning on an end that no file could take: it counts all the same. */
function endNotWritten(record: Pick<ExecutionRecord, "id" | "file">, holder: Holder): Diagnostic {
	const why =
		holder.kind === "taken"
			? `${record.file} is another attempt's file now`
			: holder.kind === "altered"
				? `${record.file} can't be read as its file any more`
				: `${record.file} is missing here`;
	return {
		code: "execution.missing",
		severity: "warning",
		message: `${record.id} has ended, by this machine's record. The end wasn't written to a file, because ${why}.`,
		details: {
			execution: record.id,
			file: record.file,
			problem: holder.kind === "altered" ? "altered" : "missing",
		},
	};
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
 * returned as it is) is read, not written, and so is an altered one, or another attempt's under its name: the attempt
 * then comes from its record. One made again has what the attempt was started with, by that record.
 */
export async function createFile(
	ports: ExecutionPorts,
	project: ProjectDetail,
	session: WriteSession,
	target: ClaimTarget,
	record: ExecutionRecord,
	holder: ClaimHolder,
	known: readonly ExecutionFile[],
	opening: Opening | null,
): Promise<
	Outcome<{
		readonly file: ExecutionFile;
		readonly summary: ExecutionSummary;
		readonly revision: string;
		readonly created: boolean;
	}>
> {
	const name = fileName(record);
	const held = await holderOf(ports, project, record, known);
	if (held.kind !== "missing") {
		const file =
			held.kind === "held" ? byRecord(held.file, record) : lostAttempt(record, held.file);
		return success({
			file,
			summary: await summaryNow(ports, project, file, target),
			revision: file.revision ?? "",
			created: false,
		});
	}
	const again = record.started !== undefined;
	const start: ExecutionStartRecord = record.started ?? {
		actor: holder.actor,
		via: holder.via,
		runner: opening?.runner ?? null,
		dispatchKey: opening?.dispatchKey ?? null,
		retryOf: opening?.retryOf ?? null,
	};
	const agent = again ? record.agent : (holder.agent ?? null);
	const by = again ? record.session : (holder.session ?? null);
	const journal = session.attempt({
		issueUid: target.uid,
		issueId: target.id,
		expectedRevision: null,
		// With the file, not with the claim before it: a start killed between the two is still to be started.
		started: { projectUid: project.uid, issueUid: target.uid, uid: record.uid, ...start },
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
				...(agent === null ? [] : [{ key: "agent", value: agent, quote: true }]),
				{ key: "actor", value: start.actor, quote: true },
				{ key: "via", value: start.via, quote: true },
				...(by === null ? [] : [{ key: "session", value: by, quote: true }]),
				{ key: "generation", value: record.generation },
				{ key: "started_at", value: wholeSeconds(new Date(record.startedAt)), quote: true },
				...(start.runner === null
					? []
					: [{ key: "runner", value: runnerMapping(start.runner), quote: true }]),
				...(start.dispatchKey === null
					? []
					: [{ key: "dispatch_key", value: start.dispatchKey, quote: true }]),
				...(start.retryOf === null ? [] : [{ key: "retry_of", value: start.retryOf, quote: true }]),
			],
			// Workspace 1 after one blank line, as an append would write it, at the start's own time (ADR 0030).
			body:
				again || opening?.workspace == null
					? ""
					: `\n${formatExecutionEntry(startedAt(opening.workspace, wholeSeconds(new Date(record.startedAt))))}`,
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
	const file = viewExecution(name, read, project);
	return success(
		{
			file,
			summary: await summaryNow(ports, project, file, target),
			revision: write.revision,
			created: true,
		},
		again
			? [
					{
						code: "execution.missing",
						severity: "warning",
						message: `${record.file} was missing here, so ShipFR made it again, without the entries it had.`,
						details: { execution: record.id, file: record.file, problem: "missing" },
					},
				]
			: [],
	);
}

/** What an append gives the file: the entry, the end keys with the last one, or `skip` to write nothing. */
export interface Appending {
	readonly entry: NewExecutionEntry;
	/** Entries written just before `entry` in the same write (ADR 0030: a Workspace entry). */
	readonly before?: readonly NewExecutionEntry[];
	readonly end?: { readonly ended_at: string; readonly outcome: ExecutionOutcome };
	readonly skip?: boolean;
}

/**
 * Appends one entry to an execution's file (ADR 0014, writing safely): the file is read again, must take entries
 * (`takesEntries`) and be this attempt's by its UID, and the entry goes after its last byte in one atomic, journaled write. That the execution still runs
 * is the caller's to know, from the runtime store: an end the file has, as after a `git pull`, stops nothing here. A file
 * a person changed between the read and the rename is read again and the entry appended to their bytes. Null: `build`
 * asked to skip.
 */
export async function appendTo(
	ports: ExecutionPorts,
	project: ProjectDetail,
	session: WriteSession,
	target: Pick<ClaimTarget, "uid" | "id">,
	record: Pick<ExecutionSummary, "uid" | "file" | "id">,
	build: (file: ExecutionFile) => Appending,
	options: {
		/** The answer a keyed write's resend gets if the process stops after the entry is in place. */
		readonly planned?: (file: ExecutionFile, newRevision: string) => unknown;
		/** The file as read and parsed under this lock; the first attempt appends to it, guarded by its revision. */
		readonly known?: ExecutionFile | null;
		/** The live claim's actor, so a file that lost its `actor` line is refused with the line to put back. */
		readonly actor?: string | null;
		/** Leave the journal entry open once the file is in place (`WriteSession.hold`): the caller finishes it. */
		readonly hold?: true;
	} = {},
): Promise<
	Outcome<{
		/** The revision written. */
		readonly revision: string;
		/** The file as it was read before the entry was appended to it. */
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
		// The store appends only if the bytes still have the known revision; if not, the next attempt reads them.
		let file: ExecutionFile;
		if (attempt === 1 && options.known != null && options.known.revision !== null) {
			file = options.known;
		} else {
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
			file = viewExecution(name, read, project);
		}
		if (file.uid !== null && record.uid !== null && file.uid !== record.uid) {
			return anothersFile(record, file, target);
		}
		if (file.newerSchema) {
			return failure(
				"schema.unsupported",
				`${record.file} uses a newer file format than this ShipFR supports, so it is never written.`,
				{ hint: "Update ShipFR.", details: { file: record.file } },
			);
		}
		if (!takesEntries(file) || file.revision === null) {
			const stops = file.diagnostics.find(
				(one) => one.severity === "error" && one.key !== "outcome" && one.key !== "ended_at",
			);
			return failure(
				"validation.failed",
				`${record.file} is invalid, so ShipFR won't write to it until it is fixed: ${(stops ?? file.diagnostics[0])?.message ?? "it can't be read"}`,
				{
					...(options.actor == null || !file.diagnostics.some((one) => one.key === "actor")
						? {}
						: {
								hint: `Put the line \`actor: ${JSON.stringify(options.actor)}\` back between the \`---\` lines at the top of ${record.file}, then send this again. ${record.id} and its claim stay yours meanwhile.`,
							}),
					details: { file: record.file, diagnostics: file.diagnostics },
				},
			);
		}
		const appending = build(file);
		if (appending.skip === true) return success(null);
		const journal = session.attempt({
			issueUid: target.uid,
			issueId: target.id,
			expectedRevision: file.revision,
			...(options.planned === undefined
				? {}
				: { planned: (plan) => options.planned?.(file, plan.newRevision) }),
		});
		const write = await ports.content.appendExecutionFile(
			project.path,
			name,
			{
				entry: appending.entry,
				...(appending.before === undefined || appending.before.length === 0
					? {}
					: { before: appending.before }),
				...(appending.end === undefined ? {} : { end: appending.end }),
				expectedRevision: file.revision,
			},
			journal,
		);
		switch (write.kind) {
			case "written": {
				session.wrote();
				if (options.hold === true) session.hold();
				else await session.finish();
				return success({ revision: write.revision, file });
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
					`${record.file} would grow to ${grouped(write.size)} bytes with this entry, more than document_bytes (${grouped(write.max)}), so it was not written.`,
					{
						hint: "Hand off, release the claim, and start a new execution.",
						details: {
							file: record.file,
							size: write.size,
							limit: "document_bytes",
							max: write.max,
						},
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

/** A report's refusal when another attempt's file has this one's name: what to do next, from any client. */
function anothersFile(
	record: Pick<ExecutionSummary, "id" | "file">,
	file: ExecutionFile,
	target: Pick<ClaimTarget, "uid" | "id">,
): Outcome<never> {
	const issue = target.id ?? target.uid;
	return failure(
		"validation.failed",
		`${record.file} is another attempt's file now (its uid is ${file.uid}), so nothing was written to it. ${record.id} and its claim stay yours.`,
		{
			hint: `To go on now, end ${record.id} with \`shipfr issue release ${issue}\` (MCP: issue_release), open a new attempt with \`shipfr execution start ${issue}\` (MCP: issue_claim with start: true), and send this again to ${issue}. To keep ${record.id}, have a person rename ${record.file}, then send this again.`,
			details: { file: record.file, execution: record.id, reason: "another_attempt" },
		},
	);
}

/** The issue's file for this execution among those already read, if it was. */
function knownFile(
	known: readonly ExecutionFile[],
	record: Pick<ExecutionRecord, "file" | "id">,
): ExecutionFile | null {
	const name = fileName(record);
	return known.find((file) => file.name === name) ?? null;
}

/** An execution after an append: its file read again (or as it was, if it went meanwhile), and its summary. */
export async function readAfter(
	ports: ExecutionPorts,
	project: ProjectDetail,
	record: Pick<ExecutionRecord, "file" | "id">,
	before: ExecutionFile,
	target: Pick<ClaimTarget, "uid" | "id">,
): Promise<{ readonly file: ExecutionFile; readonly summary: ExecutionSummary }> {
	const name = fileName(record);
	const after = await ports.content.readExecutionFile(project.path, name);
	const file = after.kind === "missing" ? before : viewExecution(name, after, project);
	return { file, summary: await summaryNow(ports, project, file, target) };
}

/** An execution's summary as it stands now: its file, and the runtime store's row and claim, read again. */
export async function summaryNow(
	ports: Pick<ExecutionPorts, "runtime" | "clock" | "content" | "seals">,
	project: ProjectDetail,
	file: ExecutionFile,
	target: Pick<ClaimTarget, "uid" | "id">,
): Promise<ExecutionSummary> {
	return summarize(file, await issueLiveness(ports, project, target), target.id);
}

/** Where one issue's executions stand now (ADR 0014), from its claim record in the runtime store. */
export async function issueLiveness(
	ports: Pick<ExecutionPorts, "runtime" | "clock" | "content" | "seals">,
	project: ProjectDetail,
	target: Pick<ClaimTarget, "uid">,
): Promise<Liveness> {
	const read = await ports.runtime.readClaim({ projectUid: project.uid, issueUid: target.uid });
	return read.kind === "unavailable"
		? { kind: "unavailable" }
		: {
				kind: "read",
				rows: new Map(read.executions.map((row) => [row.uid, row])),
				claims: new Map(read.record === null ? [] : [[target.uid, read.record]]),
				time: claimTime(ports.clock.now(), read.highWater),
				epoch: { epoch: read.epoch, rotatedAt: null, reason: null, by: null },
				asking: await askingExecutions(ports, project),
				appending: read.appending,
			};
}

/** An entry an agent posts under its claim: its kind, facts after `At`, text and fields (ADR 0014), checked. */
export interface PostedEntry {
	readonly kind: "Progress" | "Handoff";
	readonly facts: readonly (readonly [label: string, value: string])[];
	readonly text?: string;
	readonly fields?: readonly (readonly [name: string, value: string])[];
}

/**
 * Appends an entry to the caller's live execution (ADR 0014, progress and handoff), under the project lock the caller
 * holds and with the journal. `ref` is the execution's ID or UID, or its issue. The caller's claim is renewed for its
 * length from now in the runtime store's transaction (call 6), which is also the check that the caller holds the live
 * claim: someone else's is `conflict.claim_held`, the caller's lapsed one `conflict.claim_lost` with its reason, and
 * nothing is written. With no execution live under the claim, one is opened first (call 9), unless the ref named an
 * execution that has ended. The entry is numbered from the file and appended after its last byte; it takes no
 * expected revision, so two writers both land, in lock order. With a key, a resend returns the first answer, even
 * after a crash once the entry was in place.
 */
export async function appendEntry(
	ports: ExecutionPorts,
	project: ProjectDetail,
	input: PostInput,
): Promise<Outcome<ExecutionPost>> {
	const posted = await appendOnce(ports, project, input);
	if (!posted.ok) return posted;
	const execution = await withOverlapsNow(ports, project, posted.value.execution);
	return success({ ...posted.value, execution }, [
		...posted.warnings,
		...overlapWarnings(execution),
	]);
}

/** A post's input, as `appendEntry` takes it. */
interface PostInput {
	readonly ref: string;
	readonly holder: ClaimHolder;
	readonly entry: PostedEntry;
	/** The idempotency key and the input it stands for, compared on a resend. */
	readonly key?: { readonly key: string; readonly input: Readonly<Record<string, unknown>> };
	/** A workspace read or told before the lock (ADR 0030): its entry goes just before this one. */
	readonly place?: PlaceRead;
}

/**
 * A live execution's summary with its overlaps as the project stands after a write (ADR 0030), so the agent hears of
 * an overlap on the write that recorded it.
 */
function withOverlapsNow(
	ports: ExecutionPorts,
	project: ProjectDetail,
	summary: ExecutionSummary,
): Promise<ExecutionSummary> {
	return overlapsNow(
		ports.content,
		{ reader: ports.runtime, clock: ports.clock },
		project,
		summary,
	);
}

async function appendOnce(
	ports: ExecutionPorts,
	project: ProjectDetail,
	input: PostInput,
): Promise<Outcome<ExecutionPost>> {
	const asked = parseRequest("renew", { holder: input.holder });
	if (!asked.ok) return asked;
	const place = input.place ?? null;
	// A told repository the project doesn't have is refused before anything is claimed or written.
	if (place !== null) {
		const checked = workspaceEntry(place, project, 1, wholeSeconds(ports.clock.now()));
		if (!checked.ok) return checked;
	}
	const keyed =
		input.key === undefined
			? null
			: {
					key: input.key.key,
					operation: "execution.append" as const,
					projectUid: project.uid,
					input: input.key.input,
				};
	return journaledWrite(ports, project, "execution.append", keyed, async (session) => {
		const found = await findPostTarget(ports, project, input.ref);
		if (!found.ok) return found;
		const { target, named } = found.value;
		if (named !== null && named.outcome !== null) {
			// Its file says that it ended: this computer's record, when it has one, says whether it did.
			const now = await summaryNow(ports, project, named, target);
			if (now.state !== "running" && now.state !== "waiting") return endedFailure(named, now);
		}
		const opened = await openExecution(ports, project, session, asked.value, target, {
			operation: "renew",
			start: named === null,
		});
		if (!opened.ok) return refusedPost(opened, target);
		const { claim, execution, ended, files } = opened.value;
		if (claim.claim === null) throw new Error("a renewed claim is missing");
		const live = execution?.execution ?? null;
		if (named !== null && (live === null || live.uid !== named.uid)) {
			const end = ended.find((summary) => summary.uid === named.uid);
			if (end !== undefined) return endedFailure(named, end);
			const now = await summaryNow(ports, project, named, target);
			if (now.state !== "orphaned" && now.state !== "running" && now.state !== "waiting") {
				return endedFailure(named, now);
			}
			return failure(
				"not_found.execution",
				`${named.id ?? named.file} is not your live execution${live === null ? "" : ` on ${target.id ?? target.file} (${live.id} is)`}: this machine has no record of it, so ShipFR never writes to it.`,
				{
					hint: `Post to ${target.id ?? target.file} to write to your live execution.`,
					details: { ref: input.ref, reason: "missing", live: live?.id ?? null },
				},
			);
		}
		if (live === null || live.uid === null)
			throw new Error("a renewed claim has no live execution");
		const liveUid = live.uid;
		const renewed = claim.claim;
		const at = wholeSeconds(ports.clock.now());
		let written: ExecutionEntry | null = null;
		let workspace: ExecutionSummary["workspace"] = live.workspace;
		let placed = false;
		// The answer, from the file as read before the entry and the revision written: also what a resend gets when
		// the process stops after the entry is in place, before it answers, so the file is never read again for it.
		const answerOf = (file: ExecutionFile, revision: string): ExecutionPost => {
			if (written === null) throw new Error("an append wrote no entry");
			return {
				project: claim.project,
				issue: claim.issue,
				opened: execution?.change === "started",
				claim: renewed,
				execution: {
					...live,
					revision,
					entries: (file.body?.entries.length ?? 0) + (placed ? 2 : 1),
					workspace,
					last_update: at,
					state: asksForAnswer(input.entry) ? "waiting" : "running",
					...afterEntry(live, written),
				},
				entry: written,
			};
		};
		const appended = await appendTo(
			ports,
			project,
			session,
			target,
			live,
			(file) => {
				const n =
					(file.body?.entries.filter((entry) => entry.kind === input.entry.kind).length ?? 0) + 1;
				const before = placeEntry(place, project, file, at);
				placed = before !== null;
				if (before !== null) workspace = workspaceOf({ ...before.source, line: 0 });
				written = entryOf({
					kind: input.entry.kind,
					n,
					line: 0,
					facts: [["At", at], ...input.entry.facts],
					text: input.entry.text ?? "",
					fields: (input.entry.fields ?? []).filter(([, value]) => value.trim() !== ""),
				});
				return {
					entry: {
						heading: `${input.entry.kind} ${n}`,
						facts: [["At", at], ...input.entry.facts],
						...(input.entry.text === undefined ? {} : { text: input.entry.text }),
						...(input.entry.fields === undefined ? {} : { fields: input.entry.fields }),
					},
					...(before === null ? {} : { before: [before.entry] }),
				};
			},
			{ planned: answerOf, known: knownFile(files, live), actor: renewed.actor },
		);
		if (!appended.ok) return appended;
		if (appended.value === null) throw new Error("an append was skipped");
		await ports.runtime.touchExecution(liveUid, ports.clock.now().toISOString());
		if (placed && place !== null)
			await ports.runtime.placeExecution(liveUid, machinePlaceOf(place));
		publish(ports.events, {
			...changeOf(
				project,
				target,
				"execution.updated",
				appended.value.revision,
				asked.value.holder,
				null,
			),
			execution: { uid: liveUid, id: live.id, file: live.file },
		});
		return success(answerOf(appended.value.file, appended.value.revision), opened.warnings);
	});
}

/**
 * The submit's Workspace entry, unless the folder it read isn't the attempt's place (ADR 0030): a submit that names
 * no folder reads the caller's own, which for an MCP server is where its client was launched. So without a named
 * folder, an attempt whose latest place was told, or was another work tree, keeps that place. The work tree is told
 * apart by the absolute path this machine recorded for the attempt; without one, by the repository and worktree
 * name, and not at all when neither repository is known (two unbound repositories both have a `main`).
 */
function submitPlace(
	built: ReturnType<typeof placeEntry>,
	place: PlaceRead | null,
	file: ExecutionFile,
	machine: ExecutionRecord | null,
): ReturnType<typeof placeEntry> {
	if (built === null || place?.kind !== "checkout" || place.named) return built;
	const latest = latestWorkspace(file);
	if (latest === null) return built;
	if (latest.source === "told") return null;
	if (machine?.worktreePath != null) return machine.worktreePath === place.read.root ? built : null;
	const now = workspaceOf({ ...built.source, line: 0 });
	if (now.repository === null && latest.repository === null) return null;
	return now.repository === latest.repository && now.worktree === latest.worktree ? built : null;
}

/**
 * The Workspace entry a place gives a file as it is now (ADR 0030), numbered after its Workspace entries; null when
 * there is none. The place was checked against the project before the lock, so building it can't fail here.
 */
function placeEntry(
	place: PlaceRead | null,
	project: ProjectDetail,
	file: ExecutionFile,
	at: string,
): {
	readonly entry: NewExecutionEntry;
	readonly source: Omit<ExecutionEntrySource, "line">;
} | null {
	if (place === null) return null;
	const n = (file.body?.entries.filter((entry) => entry.kind === "Workspace").length ?? 0) + 1;
	const built = workspaceEntry(place, project, n, at);
	if (!built.ok) throw new Error(`a checked workspace failed: ${built.error.message}`);
	if (built.value === null) return null;
	const entry = built.value;
	return {
		entry,
		source: {
			kind: "Workspace",
			n,
			facts: entry.facts,
			text: "",
			fields: entry.fields ?? [],
		},
	};
}

/** A Progress with a Blocker, or a Handoff with Open input: the execution then waits for an answer. */
function asksForAnswer(entry: PostedEntry): boolean {
	const asks = entry.kind === "Progress" ? "Blocker" : "Open input";
	return (entry.fields ?? []).some(([name, value]) => name === asks && value.trim() !== "");
}

/**
 * What a post names: an execution by its ID or UID (then its issue), or an issue. An execution ID that neither a file
 * nor this machine's record has is `not_found.execution`; two files with one ID, `not_found.execution` with `duplicate`.
 */
async function findPostTarget(
	{ content, runtime, clock }: Pick<ExecutionPorts, "content" | "runtime" | "clock">,
	project: ProjectDetail,
	ref: string,
): Promise<Outcome<{ readonly target: ClaimTarget; readonly named: ExecutionFile | null }>> {
	const parsed = parseExecutionRef(ref);
	if (parsed.kind !== "other") {
		// As `execution show` finds it: also one started here whose file is gone or has another name.
		const liveness = livenessOf(await runtime.readExecutions(project.uid), clock.now());
		const named = await findAttempts(content, project, parsed, liveness);
		if (!named.ok) return named;
		const unique = named.value;
		if (unique.length > 1) {
			return failure(
				"not_found.execution",
				`${unique.length} files in ${EXECUTIONS_FOLDER} are ${ref}: ${unique.map((file) => file.file).join(", ")}.`,
				{
					hint: "Post to the issue instead, and give the copied file a new uid and id.",
					details: { ref, reason: "duplicate" },
				},
			);
		}
		const file = unique[0];
		if (file !== undefined) {
			if (file.issueUid === null) {
				return failure(
					"validation.failed",
					`${file.file} names no issue, so ShipFR won't write to it until it is fixed.`,
					{ details: { file: file.file, diagnostics: file.diagnostics } },
				);
			}
			const target = await findTarget(content, project, file.issueUid, "Write to");
			if (!target.ok) return target;
			return success({ target: target.value, named: file });
		}
		if (parsed.kind === "id") {
			return failure(
				"not_found.execution",
				`No execution in ${project.key ?? project.path} is ${ref}.`,
				{
					hint: "Run `shipfr execution list` (MCP: execution_list), or post to the issue.",
					details: { ref, reason: "missing" },
				},
			);
		}
	}
	const target = await findTarget(content, project, ref, "Write to");
	if (!target.ok) return target;
	return success({ target: target.value, named: null });
}

function endedFailure<T>(
	file: ExecutionFile,
	{ state: outcome, ended_at: at }: Pick<ExecutionSummary, "state" | "ended_at">,
): Outcome<T> {
	return failure(
		"execution.ended",
		`${file.id ?? file.file} ended (${outcome})${at === null ? "" : ` at ${at}`}, so nothing more is written to it.`,
		{
			hint: "Post to the issue instead: with its live claim held, ShipFR opens a new execution for it.",
			details: { outcome, ended_at: at, file: file.file },
		},
	);
}

/** A refused renewal, said as a refused post: the claim's reason stays in the code and details. */
function refusedPost<T>(refused: Outcome<unknown>, target: ClaimTarget): Outcome<T> {
	if (refused.ok) throw new Error("not a refusal");
	const { error } = refused;
	if (error.code !== "conflict.claim_held") return refused as Outcome<T>;
	const shown = target.id ?? target.file;
	const d = error.details as { actor?: string; via?: string; expires_at?: string } | undefined;
	return {
		ok: false,
		error: {
			...error,
			message: `${shown} is claimed by ${d?.actor ?? "someone else"} (${d?.via ?? "?"}) until ${d?.expires_at ?? "its lease ends"}, so nothing was written to its execution.`,
		},
	};
}

/** What a submit records on the execution (ADR 0014's `Submitted` entry), checked. */
export interface SubmittedEntry {
	/** The facts after `At`: `Branch` and `Revision` when given, then `To`. */
	readonly facts: readonly (readonly [label: string, value: string])[];
	/** The summary. */
	readonly text: string;
	readonly keepClaim: boolean;
	/** The submit moved the issue to review; one sent again finds it there. */
	readonly moved: boolean;
}

/**
 * An execution's file when it already ends with this very submit, so sending it again has nothing to add; else null.
 * Everything a person would see must be the same: the issue was in review already, the last entry is a `Submitted` with
 * the same text, state, branch and revision, the work is at the same place, and neither the issue (a criterion checked)
 * nor its evidence or Git links were written since. Whoever wrote that entry, the execution's end is the runtime store's.
 */
async function sentAgain(
	ports: ExecutionPorts,
	project: ProjectDetail,
	target: ClaimTarget,
	row: ExecutionRecord,
	submitted: SubmittedEntry,
	place: PlaceRead | null,
): Promise<ExecutionFile | null> {
	if (submitted.moved) return null;
	const there = await ports.content.readExecutionFile(project.path, fileName(row));
	if (there.kind !== "read" || there.modifiedAt === null) return null;
	const file = viewExecution(fileName(row), there, project);
	const last = file.body?.entries.at(-1);
	if (file.uid !== row.uid || file.outcome !== "submitted" || last?.kind !== "Submitted")
		return null;
	const facts = last.facts.filter(([label]) => label !== "At");
	const lines = (text: string): string => text.replaceAll("\r\n", "\n").trim();
	const same =
		lines(last.text) === lines(submitted.text) &&
		JSON.stringify(facts) === JSON.stringify(submitted.facts);
	if (!same) return null;
	const at = wholeSeconds(ports.clock.now());
	const now = submitPlace(placeEntry(place, project, file, at), place, file, row);
	const before = file.body?.entries.findLast((entry) => entry.kind === "Workspace");
	if (now !== null && (before === undefined || placeText(now.source) !== placeText(before))) {
		return null;
	}
	return (await issueWrittenSince(ports, project, target, there.modifiedAt)) ? null : file;
}

/** A Workspace entry as compared: without its time, and without ShipFR's own files, which a submit itself changes. */
function placeText({ facts, fields }: Pick<ExecutionEntrySource, "facts" | "fields">): string {
	const paths = fields
		.flatMap(([, value]) => value.split(/\r?\n/))
		.filter((line) => !/^- (?:.*\/)?\.shipfr\//.test(line));
	return JSON.stringify([facts.filter(([label]) => label !== "At"), paths]);
}

/** Whether the issue's file, or any of its evidence or Git links, was written after `at`, or can't be told not to be. */
async function issueWrittenSince(
	{ content }: Pick<ExecutionPorts, "content">,
	{ path }: ProjectDetail,
	target: ClaimTarget,
	at: string,
): Promise<boolean> {
	const since = (read: SourceRead): boolean =>
		read.kind !== "missing" &&
		(read.kind !== "read" ||
			read.modifiedAt === null ||
			Date.parse(read.modifiedAt) > Date.parse(at));
	if (since(await content.readIssueFile(path, target.name))) return true;
	if (target.id === null) return false;
	const evidence = await content.listEvidenceFiles(path);
	const links = await content.listGitLinkFiles(path);
	if (evidence.kind !== "read" || links.kind !== "read") return true;
	const reads = await Promise.all([
		...evidence.names
			.filter(namesIssueEvidence(target.id))
			.map((name) => content.readEvidenceFile(path, name)),
		...links.names
			.filter(namesIssueGitLink(target.id))
			.map((name) => content.readGitLinkFile(path, name)),
	]);
	return reads.some(since);
}

/**
 * The execution a submit sent again already ended, under the caller's live claim (`sentAgain`): a killed submit's,
 * which settling finished. Null when the claim has a live execution, or this is a submit of its own.
 */
async function alreadySubmitted(
	ports: ExecutionPorts,
	project: ProjectDetail,
	asked: Asked,
	target: ClaimTarget,
	submitted: SubmittedEntry,
	place: PlaceRead | null,
): Promise<{ readonly row: ExecutionRecord; readonly file: ExecutionFile } | null> {
	const read = await ports.runtime.readClaim(
		{ projectUid: project.uid, issueUid: target.uid },
		asked.holder?.token,
	);
	const claim = callerClaimOf(read, ports.clock.now());
	if (read.kind !== "read" || claim === null) return null;
	const mine = read.executions.filter((row) => row.generation === claim.generation);
	const number = (row: ExecutionRecord): number => splitExecutionId(row.id)?.n ?? 0;
	const last = mine.sort((a, b) => number(b) - number(a))[0];
	if (last?.outcome !== "submitted" || mine.some((row) => row.endedAt === null)) return null;
	const file = await sentAgain(ports, project, target, last, submitted, place);
	return file === null ? null : { row: last, file };
}

/**
 * A submit's execution steps (ADR 0014, call 10), after the issue's status is written, inside the submit's journaled
 * write: the caller's live execution (opened first when none is live, call 9) gets the `Submitted` entry and its end
 * (`ended_at`, `outcome: submitted`) in one append, then one runtime transaction ends it and releases the claim unless
 * `keepClaim`; the append's journal entry ends only after that, so a process killed between the two leaves the end known as
 * ShipFR's own, for settling to record. A submit sent again (`sentAgain`) writes no second entry, and the rest is
 * finished. An end a pull brought is replaced by the submit's own, which the answer says. Its
 * writes are journaled as execution writes, so settling one reads the execution file.
 */
export async function recordSubmit(
	ports: ExecutionPorts,
	project: ProjectDetail,
	submitSession: WriteSession,
	asked: Asked,
	target: ClaimTarget,
	submitted: SubmittedEntry,
	/** The submitting folder's workspace (ADR 0030), read before the lock: its entry goes just before Submitted. */
	place: PlaceRead | null = null,
): Promise<
	Outcome<{
		readonly opened: boolean;
		readonly execution: ExecutionSummary;
		readonly entry: ExecutionEntry;
		readonly claim: ClaimView | null;
	}>
> {
	const session: WriteSession = {
		...submitSession,
		attempt: (attempt) => submitSession.attempt({ ...attempt, operation: "execution.append" }),
	};
	const done = await alreadySubmitted(ports, project, asked, target, submitted, place);
	if (done !== null) {
		const kept = done.file.body?.entries.at(-1) as ExecutionEntrySource;
		const claim = await endSubmitted(
			ports,
			project,
			asked,
			target,
			{ uid: done.row.uid, at: done.row.endedAt as string },
			submitted.keepClaim,
		);
		if (!claim.ok) return claim;
		return success({
			opened: false,
			execution: await summaryNow(ports, project, done.file, target),
			entry: entryOf(kept),
			claim: claim.value,
		});
	}
	const opened = await openExecution(ports, project, session, asked, target, {
		operation: "renew",
		start: true,
	});
	if (!opened.ok) return opened;
	const { execution, files } = opened.value;
	const live = execution?.execution ?? null;
	if (live === null || live.uid === null) throw new Error("a submit's claim has no live execution");
	const liveUid = live.uid;
	const at = wholeSeconds(ports.clock.now());
	const facts: (readonly [string, string])[] = [["At", at], ...submitted.facts];
	let entry: ExecutionEntry = entryOf({
		kind: "Submitted",
		n: null,
		line: 0,
		facts,
		text: submitted.text,
		fields: [],
	});
	let endedAt = at;
	const read: { file: ExecutionFile | null } = { file: null };
	// Where this machine last saw the attempt work (ADR 0030), to tell the submit's own folder from the attempt's.
	const claimRead = await ports.runtime.readClaim({
		projectUid: project.uid,
		issueUid: target.uid,
	});
	const machine =
		claimRead.kind === "read"
			? (claimRead.executions.find((row) => row.uid === liveUid) ?? null)
			: null;
	// A killed submit's file that a pull changed before the settling, or a pulled copy of this very submit.
	const same =
		machine === null ? null : await sentAgain(ports, project, target, machine, submitted, place);
	let placed = false;
	// Another attempt's file has its name, so none is its own: the end goes in the record, and the submit isn't held up.
	const unwritten =
		live.missing === "missing" && machine !== null ? lostAttempt(machine, null) : null;
	const appended: Awaited<ReturnType<typeof appendTo>> =
		unwritten !== null
			? success(null)
			: await appendTo(
					ports,
					project,
					session,
					target,
					live,
					(file) => {
						read.file = file;
						if (same === null || same.revision !== file.revision) {
							const before = submitPlace(
								placeEntry(place, project, file, at),
								place,
								file,
								machine,
							);
							placed = before !== null;
							return {
								entry: { heading: "Submitted", facts, text: submitted.text },
								...(before === null ? {} : { before: [before.entry] }),
								end: { ended_at: at, outcome: "submitted" },
							};
						}
						// It is there already: the rest is finished, and the answer is the entry in the file.
						const kept = file.body?.entries.at(-1);
						if (kept !== undefined) entry = entryOf(kept);
						endedAt = file.endedAt ?? at;
						return { entry: { heading: "Submitted", facts }, skip: true };
					},
					{ known: knownFile(files, live), actor: live.actor, hold: true },
				);
	if (!appended.ok) return appended;
	if (placed && place !== null) await ports.runtime.placeExecution(liveUid, machinePlaceOf(place));
	if (appended.value !== null) {
		publish(ports.events, {
			...changeOf(project, target, "execution.ended", appended.value.revision, asked.holder, null),
			execution: { uid: liveUid, id: live.id, file: live.file, outcome: "submitted" },
		});
	}
	const claim = await endSubmitted(
		ports,
		project,
		asked,
		target,
		{ uid: liveUid, at: new Date(endedAt).toISOString() },
		submitted.keepClaim,
	);
	if (!claim.ok) {
		// Refused, with the end recorded all the same: there is nothing left to settle.
		await session.finish();
		return claim;
	}
	// The runtime store has the end. The journal entry ends with the submit's own receipt, in one transaction.
	const before = appended.value?.file ?? read.file ?? unwritten;
	if (before === null) throw new Error("a submit read no execution file");
	const after =
		unwritten === null
			? await readAfter(ports, project, live, before, target)
			: { summary: await summaryNow(ports, project, unwritten, target) };
	// What stood in the file, by the format's own values: an outcome or a time that breaks its rule isn't repeated.
	const said = [before.outcome, before.endedAt].filter((one) => one !== null).join(", ");
	const replaced =
		appended.value !== null &&
		(said !== "" || before.diagnostics.some(({ key }) => key === "outcome" || key === "ended_at"));
	return success(
		{
			opened: execution?.change === "started",
			execution: after.summary,
			entry,
			claim: claim.value,
		},
		[
			...opened.warnings,
			...(unwritten === null ? [] : [endNotWritten(live, { kind: "taken", file: unwritten })]),
			...(replaced
				? [
						stateMismatchWarning(
							before,
							live.id,
							"submitted",
							endedAt,
							`${before.file} said that ${live.id} had ended (${said === "" ? "in a way ShipFR can't read" : said}), which this computer's record didn't. The submit's own end stands there now.`,
						),
					]
				: []),
		],
	);
}

/** The opening's Workspace entry with the start's time as its `At`: it was built before the start's own clock read. */
function startedAt(entry: NewExecutionEntry, at: string): NewExecutionEntry {
	return {
		...entry,
		facts: entry.facts.map((fact) => (fact[0] === "At" ? (["At", at] as const) : fact)),
	};
}

/**
 * A start's dispatch key looked for first, under the project lock (ADR 0030): the attempt it names, or null to start
 * as usual (no key, or no attempt has it).
 */
export async function dispatchedFirst(
	ports: ExecutionPorts,
	project: ProjectDetail,
	opening: Opening | null,
	asked: Asked,
): Promise<Outcome<Dispatched | null>> {
	if (opening?.dispatchKey == null) return success(null);
	const key = opening.dispatchKey;
	// This machine's record first: a key used here counts for good, whatever became of the attempt's file (ADR 0030).
	const read = await ports.runtime.readExecutions(project.uid);
	if (read.kind === "unavailable") {
		return failure(
			"store.runtime_invalid",
			`Whether dispatch key ${key} was used here can't be told, because the runtime store can't be read, so nothing was started: ${read.message}`,
			{ hint: "Run shipfr doctor, then send it again.", details: { dispatch_key: key } },
		);
	}
	const row = read.executions
		.filter((one) => one.started?.dispatchKey === key)
		.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id))[0];
	if (row === undefined) return findDispatched(ports, project, key, asked.holder, read.executions);
	const liveness = livenessOf(read, ports.clock.now());
	const files = await findAttempts(ports.content, project, { kind: "uid", uid: row.uid }, liveness);
	if (!files.ok) return files;
	const file = files.value[0] ?? lostAttempt(row, null);
	return success(await dispatchedAs(ports, project, file, row.issueUid, row.id, asked.holder));
}

/** The attempt a dispatch key already names (ADR 0030), as a start returns it. */
export interface Dispatched {
	readonly target: ClaimTarget;
	/** The caller's live claim on its issue now; null when it holds none. Never another holder's. */
	readonly claim: ClaimView | null;
	readonly execution: ExecutionSummary;
}

/**
 * Whether an execution file's text may hold `key` as its `dispatch_key`, so it must be parsed. A file without the
 * fences the parser accepts is parsed anyway; otherwise only its frontmatter is looked at, so a short key that many
 * files' text happens to contain still parses only the file that names it:
 * - its one top-level `dispatch_key:` line has a plain or simply quoted value: it may when that value is the key;
 * - that value is anything else (empty, so it is on the next lines; a block scalar, anchor, alias, tag or flow value;
 *   a YAML escape), the line is there twice, or the key is spelled otherwise (`"dispatch_key":`): it may. The parse
 *   decides.
 */
function mayName(text: string, key: string): boolean {
	const front = frontmatterText(text);
	if (front === null) return true;
	const lines = [...front.matchAll(/^dispatch_key:(.*)$/gm)].map((match) =>
		(match[1] ?? "").trim(),
	);
	if (lines.length === 0) return front.includes("dispatch_key");
	const [raw] = lines;
	if (lines.length > 1 || raw === undefined) return true;
	const quoted = /^"([^"\\]*)"\s*(?:#.*)?$/.exec(raw) ?? /^'([^']*)'\s*(?:#.*)?$/.exec(raw);
	if (quoted !== null) return quoted[1] === key;
	const comment = raw.search(/\s#/);
	const plain = (comment === -1 ? raw : raw.slice(0, comment)).trim();
	if (plain === "" || plain.includes("\\") || /^["'|>&*!%@`[{]/.test(plain)) return true;
	return plain === key;
}

/**
 * A file's frontmatter text by the parser's own fences (`@shipfr/markdown`'s `findFrontmatter`): an opening `---` line
 * after an optional BOM and the next `---` line, each with trailing blanks allowed. Null when there is none, so the
 * caller parses the file and lets the parser decide.
 */
function frontmatterText(text: string): string | null {
	const opening = /^\uFEFF?---[ \t]*\r?\n/.exec(text);
	if (opening === null) return null;
	const rest = text.slice(opening[0].length);
	const closing = /^---[ \t]*\r?$/m.exec(rest);
	return closing === null ? null : rest.slice(0, closing.index);
}

/** The issue ID an execution ID is made of (`ATL-42` of `ATL-42-e1`), or null. */
function issueIdOf(executionId: string | null): string | null {
	return executionId === null ? null : (/^(.+)-e[1-9][0-9]*$/.exec(executionId)?.[1] ?? null);
}

/**
 * The attempt of the project whose frontmatter `dispatch_key` is `key`, under the project lock (ADR 0030); null when
 * none has it. For an attempt this machine has no record of starting, its file says it: every one is read, and only one
 * naming the key is checked in full, so the scan costs one read per file. Two files with the key (a copy) give the first
 * by name.
 */
async function findDispatched(
	ports: ExecutionPorts,
	project: ProjectDetail,
	key: string,
	holder: ClaimHolder | null,
	rows: readonly ExecutionRecord[],
): Promise<Outcome<Dispatched | null>> {
	const texts = await ports.content.readExecutionTexts(project.path);
	if (texts.kind === "unreadable") {
		return failure(
			"io.failure",
			`${EXECUTIONS_FOLDER} at ${project.path} can't be read to look for dispatch key ${key}: ${texts.message}.`,
			{ details: { path: project.path } },
		);
	}
	// Only a file whose bytes may name the key is parsed: parsing every one costs about 150 ms at 2,000 files.
	const candidates = texts.files
		.filter((file) => file.text === null || mayName(file.text, key))
		.map((file) => file.name)
		.sort();
	const reads = await Promise.all(
		candidates.map(
			async (name): Promise<[string, SourceRead]> => [
				name,
				await ports.content.readExecutionFile(project.path, name),
			],
		),
	);
	let found: ExecutionFile | null = null;
	for (const [name, read] of reads) {
		if (read.kind !== "read" || !read.source.ok || read.source.data.dispatch_key !== key) continue;
		const file = viewExecution(name, read, project);
		// One started here under another key, or none, whose file a pull changed: its record counts.
		if (rows.some((row) => row.uid === file.uid && row.started !== undefined)) continue;
		if (file.dispatchKey === key && file.issueUid !== null) {
			found = file;
			break;
		}
	}
	if (found === null) return success(null);
	return success(
		await dispatchedAs(ports, project, found, found.issueUid as string, found.id, holder),
	);
}

/** An attempt a dispatch key names, as a start answers with it: with the caller's own claim at most. */
async function dispatchedAs(
	ports: ExecutionPorts,
	project: ProjectDetail,
	file: ExecutionFile,
	issueUid: string,
	id: string | null,
	holder: ClaimHolder | null,
): Promise<Dispatched> {
	// The key names the attempt for good, so it is the answer even when its issue file is gone or ambiguous now: the
	// target is then what the attempt's file or record knows of it.
	const read = await findTarget(ports.content, project, issueUid, "Start");
	const target: ClaimTarget = read.ok
		? read.value
		: { uid: issueUid, id: issueIdOf(id), title: null, file: "", name: "" };
	const claim = callerClaimOf(
		await ports.runtime.readClaim({ projectUid: project.uid, issueUid }, holder?.token),
		ports.clock.now(),
	);
	return { target, claim, execution: await summaryNow(ports, project, file, target) };
}
