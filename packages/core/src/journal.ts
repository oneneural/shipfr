import {
	COMMENTS_FOLDER,
	CONTROLS_FOLDER,
	CYCLES_FOLDER,
	type CycleEdit,
	type Diagnostic,
	EPICS_FOLDER,
	type EpicEdit,
	EVIDENCE_FOLDER,
	EXECUTIONS_FOLDER,
	GIT_LINKS_FOLDER,
	type IssueEdit,
	LIMIT_SPECS,
	MILESTONES_FOLDER,
	type MilestoneEdit,
	type Outcome,
	type ProjectDetail,
	RELEASES_FOLDER,
	REQUESTS_FOLDER,
	REVIEWS_FOLDER,
	type ReleaseEdit,
	VIEWS_FOLDER,
	type ViewEdit,
} from "@shipfr/contracts";
import { claimsReset, recordSubmittedEnd } from "./claims.ts";
import { controlWrittenBy } from "./control-records.ts";
import { createdCycle } from "./cycle-views.ts";
import { findDocument } from "./docs.ts";
import { createdEpic } from "./epic-views.ts";
import { startWrittenBy, submittedBy, viewExecution } from "./executions.ts";
import { type KeyedWrite, takeKey } from "./idempotency.ts";
import { ISSUES_FOLDER } from "./issue-view.ts";
import { loadIssues, refOf } from "./issues.ts";
import { documentBytes, limitFailure } from "./limits.ts";
import { errorText } from "./log-line.ts";
import { createdResult } from "./milestone-views.ts";
import { caught, failure, success } from "./outcome.ts";
import {
	type Clock,
	type ContentReader,
	type ContentStore,
	type ControlWritten,
	type CredentialSource,
	type DecisionRecord,
	type EventSink,
	type InterruptedWrite,
	type KeyedOperation,
	type Ports,
	type ProjectLocks,
	REVIEW_TEMP_PREFIX,
	type ReviewSeals,
	type RuntimeStore,
	type SourceRead,
	type StartWritten,
	type WriteEntry,
	type WriteJournal,
	type WritePlan,
} from "./ports.ts";
import { DESCRIPTOR_FILE, entryOf, viewProject } from "./project-view.ts";
import { createdRelease } from "./release-views.ts";
import { isToTell, settleRename } from "./rename-plan.ts";
import { decisionRecordOf, reviewFileOf, viewReview } from "./reviews.ts";
import {
	checkWrittenText,
	policyOf,
	type SecretPolicy,
	type SecretSubject,
} from "./secret-writes.ts";
import { createdView } from "./view-reads.ts";
import { beforeFirstChange, withGate } from "./worktree.ts";

interface JournalPorts {
	readonly content: ContentStore;
	readonly runtime: RuntimeStore;
	readonly locks: ProjectLocks;
	readonly clock: Clock;
	readonly events?: EventSink;
	/** The call's secret policy (ADR 0033); none: a secret a write would add refuses it. */
	readonly secrets?: SecretPolicy;
	readonly credentials?: CredentialSource;
	/** To know a reopen's review as ShipFR's own when an interrupted move is settled (ADR 0026). */
	readonly seals?: ReviewSeals;
}

/** The issue one attempt writes, and for a keyed edit what its receipt holds before the write. */
interface AttemptTarget {
	readonly issueUid: string | null;
	readonly issueId: string | null;
	/** An edit's revision; null for a create. */
	readonly expectedRevision: string | null;
	/** A keyed write's result as far as the plan tells it; the rest is read from the file if it is finished later. */
	readonly planned?: (plan: WritePlan) => unknown;
	/**
	 * What the journal entry records, when it isn't the write's own operation: a submit's execution writes are
	 * `execution.start` and `execution.append`, so settling one reads the execution file.
	 */
	readonly operation?: KeyedOperation;
	/** Text the write moves rather than adds (a document's rename): its secrets aren't new (ADR 0033). */
	readonly held?: Uint8Array | null;
	/** The decisions whose reviews this attempt writes (ADR 0026): recorded with its end, only once it is in place. */
	readonly decided?: readonly DecisionRecord[];
	/** What this attempt writes about a control (ADR 0030): recorded with its end, only once it is in place. */
	readonly controlled?: ControlWritten;
	/** The attempt whose new file this writes (ADR 0014): recorded with its end, only once it is in place. */
	readonly started?: StartWritten;
}

/** One journaled write, as the command running it sees it. */
export interface WriteSession {
	/** The blocked entries of this project: issues whose interrupted write found the file changed meanwhile. */
	readonly blocked: readonly InterruptedWrite[];
	/** The journal to give the writer for one attempt at an issue file. */
	attempt(target: AttemptTarget): WriteJournal;
	/** The attempt's write reached the file. */
	wrote(): void;
	/**
	 * The attempt's file is in place, and the runtime store must still hear what it means (a submit's end, ADR 0014):
	 * until `finish`, a write that fails leaves its entry open, for the project's next write to settle. One that succeeds
	 * ends it with its receipt, as any.
	 */
	hold(): void;
	/** Ends an attempt that wrote nothing, before trying again (a create numbering again). */
	discard(): Promise<void>;
	/**
	 * Ends an attempt whose write is in place, so the same write can go on to another file (an execution's entries,
	 * ADR 0014); its key stays pending until the whole write ends.
	 */
	finish(): Promise<void>;
}

/**
 * Runs a dry run of a write (SHIP-300.6), outside the project lock (`withWriteLock`), with a session that writes nothing:
 * interrupted writes are neither settled nor dropped (the blocked ones are read, so the dry run refuses what the write
 * would), no key is taken, and an attempt to begin a write throws, so a dry run that reached the writer fails loudly.
 */
export async function dryRunWrite<T>(
	ports: Pick<JournalPorts, "runtime">,
	project: ProjectDetail,
	run: (session: WriteSession) => Promise<Outcome<T>>,
): Promise<Outcome<T>> {
	const entries = await ports.runtime.peekInterruptedWrites(project.uid);
	const refuse = (): never => {
		throw new Error("a dry run began a write");
	};
	return run({
		blocked: entries.filter((entry) => entry.state === "blocked"),
		attempt: () => ({ begin: async () => refuse() }),
		wrote: refuse,
		hold: refuse,
		discard: async () => undefined,
		finish: async () => undefined,
	});
}

/** Refuses a write whose files would hold a secret they don't hold now (ADR 0033): its own file, then those with it. */
function checkTexts(
	secrets: SecretPolicy,
	{ text, also = [] }: Pick<WritePlan, "text" | "also">,
	{ held, ...subject }: Pick<SecretSubject, "issueId" | "held" | "dryRun">,
): void {
	checkWrittenText(secrets, text, { ...subject, ...(held === undefined ? {} : { held }) });
	for (const other of also) checkWrittenText(secrets, other, subject);
}

/**
 * What the writer and the journal would refuse of the files a dry run would write, in their order: one over
 * `document_bytes`, then a new secret (ADR 0033). Throws the same `PortFailure`, or adds the same warning to the call's
 * policy. The caller makes the bytes as the writer does (`editSource`, `formatNewFile`), so nothing is touched.
 */
export function checkDryRun(
	ports: Pick<Ports, "secrets" | "credentials"> & {
		readonly content: Pick<ContentReader, "limits">;
	},
	texts: Pick<WritePlan, "text" | "also">,
	issueId: string | null,
): void {
	const max = documentBytes(ports.content);
	for (const { path, after } of [texts.text, ...(texts.also ?? [])]) {
		if (after.length > max) throw limitFailure("document_bytes", max, after.length, path, path);
	}
	checkTexts(policyOf(ports), texts, { issueId, dryRun: true });
}

/**
 * Runs a write to a project's issue files with the write journal (SHIP-67, doc-3 write path steps 4 and 6), under
 * the project lock the caller holds:
 * 1. writes that stopped mid-way in this project are settled first (`settleInterrupted`);
 * 2. an idempotency key is taken (`takeKey`), which may answer at once;
 * 3. the write runs; its writer records each attempt in the journal before it touches the file;
 * 4. the entry is removed and the key completed with the outcome (or freed, when nothing was written), in one
 *    transaction.
 * A process killed anywhere in 3 or 4 leaves the entry, which the next write to the project settles.
 */
export async function journaledWrite<T>(
	ports: JournalPorts,
	project: ProjectDetail,
	operation: KeyedOperation,
	keyed: KeyedWrite | null,
	run: (session: WriteSession) => Promise<Outcome<T>>,
): Promise<Outcome<T>> {
	const settled = await settleInterrupted(ports, project);
	const { blocked } = settled;
	// A write run inside another (a workflow switch moving each issue's status) leaves the waiting warnings to the
	// outermost: it tells them on its own answer, or keeps them for the next write when it fails.
	const writing = writingIn(ports.runtime);
	const outermost = !writing.has(project.uid);
	const warnings = outermost ? settled.warnings : [];
	const toTell = outermost ? settled.toTell : [];
	if (outermost) writing.add(project.uid);
	try {
		return await journaled(ports, project, operation, keyed, run, { blocked, warnings, toTell });
	} finally {
		if (outermost) writing.delete(project.uid);
	}
}

/** The projects a journaled write is running in, by runtime store: one process's own writes, under their locks. */
const running = new WeakMap<object, Set<string>>();

function writingIn(runtime: object): Set<string> {
	let projects = running.get(runtime);
	if (projects === undefined) {
		projects = new Set();
		running.set(runtime, projects);
	}
	return projects;
}

async function journaled<T>(
	ports: JournalPorts,
	project: ProjectDetail,
	operation: KeyedOperation,
	keyed: KeyedWrite | null,
	run: (session: WriteSession) => Promise<Outcome<T>>,
	{ blocked, warnings, toTell }: Pick<Settled, "blocked" | "warnings" | "toTell">,
): Promise<Outcome<T>> {
	const { runtime, clock } = ports;
	const secrets = policyOf(ports);
	// Warnings a settle keeps are ended only by an answer that carries them; a failure leaves them for the next write.
	const told = async <R>(outcome: Outcome<R>): Promise<Outcome<R>> => {
		if (!outcome.ok) return outcome;
		for (const id of toTell) {
			await runtime.endWrite(id, { key: null, receipt: null }, clock.now()).catch(() => undefined);
		}
		return withWarnings(outcome, warnings);
	};
	const key = keyed?.key ?? null;
	if (keyed !== null) {
		const taken = await takeKey<T>(runtime, clock, keyed);
		if (taken !== null) {
			// A key held by a write that found its file changed: say what happened to it, not only that it is pending.
			const block =
				!taken.ok && taken.error.code === "conflict.idempotency_pending"
					? blocked.find((entry) => entry.key === keyed.key)
					: undefined;
			if (block === undefined) return told(taken);
			return interrupted(
				isDescriptorWrite(block) ? (project.key ?? project.path) : (block.issueId ?? block.file),
				journaledFile(block),
				block.currentRevision,
				block,
			);
		}
	}

	let open: string | null = null;
	let wrote = false;
	/** What the open attempt records beside its files, and whether they are in place: only then is it recorded. */
	let records: Pick<AttemptTarget, "decided" | "controlled" | "started"> = {};
	let landed = false;
	const recorded = (): typeof records => (landed ? records : {});
	let held = false;
	const end = async (): Promise<void> => {
		if (open === null) return;
		const id = open;
		open = null;
		held = false;
		await runtime.endWrite(id, { key: null, receipt: null, ...recorded() }, clock.now());
	};
	const session: WriteSession = {
		blocked,
		attempt: (target) => ({
			begin: async (plan) => {
				if (open !== null) throw new Error("a journaled attempt began while another was open");
				// Before anything is recorded or written: a secret the write would add refuses it here (ADR 0033).
				checkTexts(secrets, plan, {
					issueId: target.issueId,
					...(target.held === undefined ? {} : { held: target.held }),
				});
				landed = false;
				records = {
					...(target.decided === undefined ? {} : { decided: target.decided }),
					...(target.controlled === undefined ? {} : { controlled: target.controlled }),
					...(target.started === undefined ? {} : { started: target.started }),
				};
				open = await runtime.beginWrite({
					projectUid: project.uid,
					operation: target.operation ?? operation,
					key,
					issueUid: target.issueUid,
					issueId: target.issueId,
					file: plan.file,
					expectedRevision: target.expectedRevision,
					newRevision: plan.newRevision,
					temps: plan.temps,
					planned: key === null ? null : (target.planned?.(plan) ?? null),
					startedAt: clock.now().toISOString(),
				});
			},
			ready: () => beforeFirstChange(ports.locks, project.uid),
		}),
		wrote: () => {
			wrote = true;
			landed = true;
		},
		hold: () => {
			held = true;
		},
		discard: end,
		finish: end,
	};

	let outcome: Outcome<T>;
	try {
		outcome = await run(session);
	} catch (error) {
		if (!wrote) {
			// Nothing reached the file: undo the entry and free the key. If that fails too, the next write settles it.
			const id: string | null = open;
			if (id !== null) {
				await runtime.endWrite(id, { key, receipt: null }, clock.now()).catch(() => undefined);
			} else if (key !== null) {
				await runtime.releaseKey(key).catch(() => undefined);
			}
			throw error;
		}
		outcome = caught(error);
	}
	// What the file means isn't in the runtime store: the entry stays, and settling it finishes that and frees the key.
	if (held && !outcome.ok) return outcome;
	// Once the file was written its outcome is the receipt, even a failure after the write; an `unchanged` edit is
	// a receipt too. A write that changed nothing frees the key.
	const receipt = outcome.ok || wrote ? outcome : null;
	const id: string | null = open;
	// Without a key there is no one to answer, so no receipt is kept.
	if (id !== null) {
		await runtime.endWrite(
			id,
			{ key, receipt: key === null ? null : receipt, ...recorded() },
			clock.now(),
		);
	} else if (key !== null) {
		if (receipt !== null) await runtime.completeKey(key, receipt, clock.now());
		else await runtime.releaseKey(key);
	}
	// After the receipt: a call run again with its key isn't told again of a rename this one finished.
	return told(outcome);
}

/**
 * A write's outcome with the warnings of the interrupted writes settled before it (a rename finished part way, ADR
 * 0027): the first write that succeeds after the settle is the one to tell. A failure has no warnings to carry.
 */
function withWarnings<T>(outcome: Outcome<T>, warnings: readonly Diagnostic[]): Outcome<T> {
	if (warnings.length === 0 || !outcome.ok) return outcome;
	return { ...outcome, warnings: [...warnings, ...outcome.warnings] };
}

/** What settling at the service's start did in one project. */
export type StartSettle =
	| {
			readonly kind: "settled";
			/** The project's key, or its path when it has none. */
			readonly project: string;
			readonly uid: string;
			/** Entries settled: rolled back, rolled forward or newly blocked. */
			readonly settled: number;
			/** Entries of the project now blocked, waiting for someone to see the file. */
			readonly blocked: number;
			/** What a settled write left to tell (a rename finished part way, ADR 0027), by message. */
			readonly warnings: readonly string[];
	  }
	| {
			readonly kind: "skipped";
			readonly project: string;
			readonly uid: string;
			/** Why it was left for its next write to settle. */
			readonly reason: string;
	  };

/**
 * Settles every project's writes that a process left open when it died, without waiting for the next write to each
 * project (SHIP-262): the service runs it when it starts, before it answers anything. Each project is settled as its
 * next write would settle it, under its lock and after its branch check: the same rule, the claim epoch moved on
 * first. A project that isn't registered, whose folder can't be read, that is paused (ADR 0008) or whose lock or
 * files fail is left for its next write, and the rest go on. Asking which projects have open entries only reads the
 * runtime store; nothing is opened for writing when none has.
 */
/**
 * Ends an unregistered project's entries that only keep a settled rename's warnings (`isToTell`), under its lock;
 * whether any other open entry is left.
 */
async function endUntold(ports: Ports, uid: string): Promise<boolean> {
	return ports.locks.withProjectLock(uid, async () => {
		const open = await ports.runtime.peekInterruptedWrites(uid);
		let left = false;
		for (const write of open) {
			if (!isToTell(write)) {
				left = true;
				continue;
			}
			await ports.runtime.endWrite(write.id, { key: null, receipt: null }, ports.clock.now());
		}
		return left;
	});
}

export async function settleOnStart(ports: Ports): Promise<readonly StartSettle[]> {
	const uids = await ports.runtime.projectsWithOpenWrites();
	if (uids.length === 0) return [];
	const { entries } = await ports.registry.read();
	const results: StartSettle[] = [];
	for (const uid of uids) {
		const entry = entries.find((registered) => registered.uid === uid);
		if (entry === undefined) {
			// A rename's warnings kept for a project no longer registered can never be told: they are ended, so no
			// later start reports them (an unregister tells them on its answer). Its other writes wait for it.
			const left = await endUntold(ports, uid).catch(() => true);
			if (left) results.push({ kind: "skipped", project: uid, uid, reason: "not registered" });
			continue;
		}
		const skipped = (reason: string): StartSettle => ({
			kind: "skipped",
			project: entry.path,
			uid,
			reason,
		});
		try {
			const project = await viewProject(ports.content, entry);
			const shown = project.key ?? project.path;
			if (project.state === "missing") {
				results.push({
					...skipped(project.diagnostics[0]?.message ?? "its folder can't be read"),
					project: shown,
				});
				continue;
			}
			results.push(
				await withGate(ports, project, async (check): Promise<StartSettle> => {
					// A paused project writes nothing and settles nothing (ADR 0008).
					const gate = await check();
					if (!gate.ok) return { ...skipped(gate.error.message), project: shown };
					const { settled, blocked, warnings, toTell } = await settleInterrupted(ports, project);
					// The service's log is where these are told when it settles them as it starts. One that can't be
					// ended is told again later, and the others are still told now.
					for (const id of toTell) {
						await ports.runtime
							.endWrite(id, { key: null, receipt: null }, ports.clock.now())
							.catch(() => undefined);
					}
					return {
						kind: "settled",
						project: shown,
						uid,
						settled,
						blocked: blocked.length,
						warnings: warnings.map((warning) => warning.message),
					};
				}),
			);
		} catch (error) {
			// Logged at the start: said as a log may say it, so a parser's quote of a file stays out (ADR 0033).
			results.push(skipped(errorText(error)));
		}
	}
	return results;
}

/** What settling a project's interrupted writes found. */
interface Settled {
	/** Entries settled now: rolled back, rolled forward or blocked; the claim epoch moved on when any were. */
	readonly settled: number;
	/** Every blocked entry of the project, new or old. */
	readonly blocked: readonly InterruptedWrite[];
	/** What the writes settled now, or before and not told yet, left to tell: a rename finished part way (ADR 0027). */
	readonly warnings: readonly Diagnostic[];
	/** The entries keeping `warnings` (`isToTell`), to end once they are told. */
	readonly toTell: readonly string[];
}

/**
 * Settles the writes to a project that stopped mid-way (SHIP-67). Called under the project lock, so every open
 * entry belongs to a writer that died: a live one would hold the lock. For each, the file is read now:
 * - it has the new revision: the write landed, so it is rolled forward: a create's last step is finished, the
 *   temporary files go, and the key gets the receipt the write would have returned;
 * - it has the revision the write expected (a create: the name is free): the write never landed, so it is rolled
 *   back: the temporary files go and the key is freed, so the same call can run again;
 * - anything else: the file changed meanwhile, so ShipFR can't tell what happened. The file is left as it is, the
 *   temporary files go, the key stays pending, and the entry is `blocked` until someone has seen the file.
 * Nothing is published for the files: a rolled-forward file has the bytes it had, and temporary files are never
 * listed. A rename's own entry is the exception (`settleRename`): finishing it writes the files it hadn't reached, so
 * it publishes those changes and returns its warnings, as the rename would have.
 *
 * Finding any entry to settle first moves the project to its next claim epoch (SHIP-40), so every claim from before
 * the crash is over and its holder claims again with the issue as it is now. It goes first, so a process killed while
 * settling rotates again next time rather than never. One claim goes on (`heldBy`): the one a submit or an execution's
 * entry was made under, so its holder sends the same call again (ADR 0014). A submit that landed is finished here: its
 * execution's end goes into the runtime store.
 */
async function settleInterrupted(ports: JournalPorts, project: ProjectDetail): Promise<Settled> {
	const { content, runtime, clock } = ports;
	const entries = await runtime.interruptedWrites(project.uid);
	// Warnings waiting to be told are no interrupted write: they never move the epoch.
	if (entries.some((entry) => entry.state === "open" && !isToTell(entry))) {
		const rotated = await runtime.rotateEpoch(project.uid, {
			reason: "recovery",
			by: null,
			at: clock.now().toISOString(),
			keep: entries.flatMap(heldBy),
		});
		if (rotated.ended > 0) claimsReset(ports.events, project);
	}
	const blocked: InterruptedWrite[] = [];
	/** What settling a removal left to tell: a file kept under its temporary name (ADR 0033), and the entries keeping it. */
	const removals: Diagnostic[] = [];
	const removalsToTell: string[] = [];
	let settled = 0;
	// A rename's own entry goes last: its steps' entries are settled first, so it finishes from the files they left.
	const renames = entries.filter((entry) => entry.operation === "doc.rename");
	for (const entry of entries) {
		if (entry.state === "blocked") {
			blocked.push(entry);
			continue;
		}
		if (entry.operation === "doc.rename") continue;
		settled += 1;
		if (isRemoval(entry) && isToTell(entry)) {
			// A kept-aside warning a settle before this one kept: told now, ended once a write's answer carries it.
			settled -= 1;
			removals.push(...((entry.planned as { warnings: Diagnostic[] }).warnings ?? []));
			removalsToTell.push(entry.id);
			continue;
		}
		if (isRemoval(entry)) {
			// A removal by `shipfr prune` (ADR 0033): read the name and the temporary name, then the settle table.
			const found = await content.readRemoval(project.path, entry);
			const expected = entry.expectedRevision;
			if (found.file === null && (found.temp === null || found.temp === expected)) {
				// Landed: the file is gone; its listed bytes, if still aside, go too. No activity entry (the journal's rule).
				await content.dropRemovalTemp(project.path, entry);
				await runtime.endWrite(entry.id, { key: null, receipt: null }, clock.now());
			} else if (found.file !== null && found.file === expected && found.temp === null) {
				// Never landed: the next prune lists the file again.
				await runtime.endWrite(entry.id, { key: null, receipt: null }, clock.now());
			} else if (found.file === null) {
				// Moved aside, then changed: never deleted, since its bytes were never listed. Told, so a person renames it
				// back: kept in an entry of its own until a write's answer carries it, made before this one ends, so a kill
				// between the two loses nothing (as a rename's warnings are kept).
				const warning = keptAsideWarning(entry.file, entry.temps[0] ?? "a temporary file");
				const kept = await runtime.beginWrite({
					projectUid: entry.projectUid,
					operation: entry.operation,
					key: null,
					issueUid: null,
					issueId: entry.issueId,
					file: entry.file,
					expectedRevision: entry.expectedRevision,
					newRevision: "",
					temps: [],
					planned: { warnings: [warning] },
					startedAt: clock.now().toISOString(),
				});
				await runtime.endWrite(entry.id, { key: null, receipt: null }, clock.now());
				removals.push(warning);
				removalsToTell.push(kept);
			} else {
				// Made again, edited, or restored beside its moved copy: can't be told, so both stay as they are.
				const at = clock.now();
				await runtime.blockWrite(entry.id, found.file, at);
				blocked.push({
					...entry,
					state: "blocked",
					currentRevision: found.file,
					blockedAt: at.toISOString(),
				});
			}
			continue;
		}
		if (isUpgradeWrite(entry)) {
			// `project upgrade` (ADR 0032): the file is relative to `.shipfr/`, replaced whole by one rename.
			const read = await content.shipfrFileRevision(project.path, entry.file);
			const now = read.kind === "read" ? read.revision : read.kind === "missing" ? null : undefined;
			if (now === entry.newRevision) {
				await content.settleShipfrWrite(project.path, entry, "forward");
				await runtime.endWrite(entry.id, { key: null, receipt: null }, clock.now());
			} else if (now !== undefined && now === entry.expectedRevision) {
				await content.settleShipfrWrite(project.path, entry, "back");
				await runtime.endWrite(entry.id, { key: null, receipt: null }, clock.now());
			} else {
				await content.settleShipfrWrite(project.path, entry, "back");
				const at = clock.now();
				await runtime.blockWrite(entry.id, now ?? null, at);
				blocked.push({
					...entry,
					state: "blocked",
					currentRevision: now ?? null,
					blockedAt: at.toISOString(),
				});
			}
			continue;
		}
		if (isDocumentWrite(entry)) {
			// A document write (ADR 0017): the file is the path relative to the root.
			const read = await content.documentRevision(project.path, entry.file);
			const now = read.kind === "read" ? read.revision : read.kind === "missing" ? null : undefined;
			const before =
				now !== undefined &&
				(entry.expectedRevision === null ? now === null : now === entry.expectedRevision);
			if (now === entry.newRevision) {
				await content.settleDocumentWrite(project.path, entry, "forward");
				const receipt = entry.key === null ? null : await documentReceipt(ports, project, entry);
				await runtime.endWrite(entry.id, { key: entry.key, receipt }, clock.now());
			} else if (before) {
				await content.settleDocumentWrite(project.path, entry, "back");
				await runtime.endWrite(entry.id, { key: entry.key, receipt: null }, clock.now());
			} else {
				await content.settleDocumentWrite(project.path, entry, "back");
				const at = clock.now();
				await runtime.blockWrite(entry.id, now ?? null, at);
				blocked.push({
					...entry,
					state: "blocked",
					currentRevision: now ?? null,
					blockedAt: at.toISOString(),
				});
			}
			continue;
		}
		const descriptor = isDescriptorWrite(entry);
		const execution = isExecutionWrite(entry);
		const milestone = isMilestoneWrite(entry);
		const epic = isEpicWrite(entry);
		const cycle = isCycleWrite(entry);
		const release = isReleaseWrite(entry);
		const view = isViewWrite(entry);
		const workflow = entry.operation === "workflow.create";
		const comment = isCommentWrite(entry);
		const gitLink = isGitLinkWrite(entry);
		const review = isReviewWrite(entry);
		const evidence = isEvidenceWrite(entry);
		const request = isRequestWrite(entry);
		const control = isControlWrite(entry);
		const importConfig = isImportConfigWrite(entry);
		const read = descriptor
			? await content.readDescriptor(project.path)
			: importConfig
				? await content.readImportConfig(project.path, entry.file)
				: comment
					? await content.readCommentFile(project.path, entry.file)
					: gitLink
						? await content.readGitLinkFile(project.path, entry.file)
						: review
							? await content.readReviewFile(project.path, entry.file)
							: evidence
								? await content.readEvidenceFile(project.path, entry.file)
								: request
									? await content.readRequestFile(project.path, entry.file)
									: control
										? await content.readControlFile(project.path, entry.file)
										: execution
											? await content.readExecutionFile(project.path, entry.file)
											: milestone
												? await content.readMilestoneFile(project.path, entry.file)
												: epic
													? await content.readEpicFile(project.path, entry.file)
													: cycle
														? await content.readCycleFile(project.path, entry.file)
														: release
															? await content.readReleaseFile(project.path, entry.file)
															: view
																? await content.readViewFile(project.path, entry.file)
																: workflow
																	? await content.readWorkflowFile(project.path, entry.file)
																	: await content.readIssueFile(project.path, entry.file);
		// Only temporary files remain to settle for a descriptor write: it replaces the file by one rename.
		const settle = (direction: "back" | "forward"): Promise<void> =>
			descriptor
				? content.settleDescriptorWrite(project.path, entry.temps)
				: importConfig
					? content.settleImportConfigWrite(project.path, entry, direction)
					: comment
						? content.settleCommentWrite(project.path, entry, direction)
						: gitLink
							? content.settleGitLinkWrite(project.path, entry, direction)
							: review
								? content.settleReviewWrite(project.path, entry, direction)
								: evidence
									? content.settleEvidenceWrite(project.path, entry, direction)
									: request
										? content.settleRequestWrite(project.path, entry, direction)
										: control
											? content.settleControlWrite(project.path, entry, direction)
											: execution
												? content.settleExecutionWrite(project.path, entry, direction)
												: milestone
													? content.settleMilestoneWrite(project.path, entry, direction)
													: epic
														? content.settleEpicWrite(project.path, entry, direction)
														: cycle
															? content.settleCycleWrite(project.path, entry, direction)
															: release
																? content.settleReleaseWrite(project.path, entry, direction)
																: view
																	? content.settleViewWrite(project.path, entry, direction)
																	: workflow
																		? content.settleWorkflowWrite(project.path, entry, direction)
																		: content.settleWrite(project.path, entry, direction);
		const now =
			read.kind === "read" ? read.source.revision : read.kind === "missing" ? null : undefined;
		const before =
			now !== undefined &&
			(entry.expectedRevision === null ? now === null : now === entry.expectedRevision);
		// The reviews written with an issue edit (an override's, a reopen's, ADR 0026) go the way the issue file went: kept when
		// the edit landed, removed when it never did. Blocked, only their temporary files go.
		const companions = reviewsOf(entry);
		// A view's remove landed when its file is gone (ADR 0031); every other write when the file has its new bytes.
		const landed = entry.operation === "view.remove" ? now === null : now === entry.newRevision;
		if (landed) {
			await settle("forward");
			if (execution && read.kind === "read" && entry.issueUid !== null) {
				const file = viewExecution(entry.file, read, project);
				if (file.endedAt !== null && submittedBy(file, entry.newRevision)) {
					const key = { projectUid: project.uid, issueUid: entry.issueUid };
					await recordSubmittedEnd(ports, key, file.file, file.endedAt);
				}
			}
			for (const companion of companions) {
				await content.settleReviewWrite(project.path, companion, "forward");
			}
			// An execution write's key is freed, sent again to open or append from the claim as it is now, unless it is
			// a keyed entry's append, planned in full: its key gets that answer, so a resend never appends twice. A
			// submit's status is its first step of three: its key is freed, so the same submit runs again and finishes. A
			// move in the manual order frees its key too, so the same move runs again from the order as it is then. A
			// comment was planned in full (ADR 0021): its key gets that answer, so a resend never adds it twice; a review
			// too (ADR 0026).
			const receipt =
				entry.key === null ||
				((execution || comment || gitLink || review || evidence || request || control) &&
					entry.planned === null) ||
				entry.operation === "issue.submit" ||
				entry.operation === "issue.rank" ||
				entry.operation === "milestone.rank"
					? null
					: execution ||
							comment ||
							gitLink ||
							review ||
							evidence ||
							request ||
							control ||
							entry.operation === "view.remove"
						? success(entry.planned)
						: await receiptOf(ports, project, entry, read.kind === "read" ? read.modifiedAt : null);
			const decided = await decidedBy(
				ports,
				project,
				review ? { name: entry.file, read } : null,
				companions,
			);
			// The file has the bytes the journal names, so what it says is what the write would have recorded (ADR 0030).
			const controlled = control ? controlWrittenBy(entry.file, read, project) : null;
			const started =
				execution && entry.expectedRevision === null
					? startWrittenBy(entry.file, read, project)
					: null;
			await runtime.endWrite(
				entry.id,
				{
					key: entry.key,
					receipt,
					...(decided.length === 0 ? {} : { decided }),
					...(controlled === null ? {} : { controlled }),
					...(started === null ? {} : { started }),
				},
				clock.now(),
			);
		} else if (before) {
			await settle("back");
			for (const companion of companions) await content.undoReviewWrite(project.path, companion);
			await runtime.endWrite(entry.id, { key: entry.key, receipt: null }, clock.now());
		} else {
			await settle("back");
			for (const companion of companions) {
				await content.settleReviewWrite(project.path, companion, "back");
			}
			const at = clock.now();
			await runtime.blockWrite(entry.id, now ?? null, at);
			blocked.push({
				...entry,
				state: "blocked",
				currentRevision: now ?? null,
				blockedAt: at.toISOString(),
			});
		}
	}
	const warnings: Diagnostic[] = [...removals];
	const toTell: string[] = [...removalsToTell];
	for (const entry of renames) {
		if (entry.state === "blocked") continue;
		if (!isToTell(entry)) settled += 1;
		const done = await settleRename(ports, project, entry);
		warnings.push(...done.warnings);
		if (done.toTell !== null) toTell.push(done.toTell);
		if (done.block !== null) blocked.push({ ...entry, state: "blocked", ...done.block });
	}
	return { settled, blocked, warnings, toTell };
}

/**
 * The claim an interrupted write was made under, which outlives its settling (ADR 0014, SHIP-570): a submit's and an
 * execution entry's, on their own issue. None for any other write, nor for one already seen (`blocked`).
 */
function heldBy(
	entry: InterruptedWrite,
): { readonly issueUid: string; readonly writeBegan: string }[] {
	const under = entry.operation === "issue.submit" || entry.operation === "execution.append";
	return entry.state !== "open" || !under || entry.issueUid === null
		? []
		: [{ issueUid: entry.issueUid, writeBegan: entry.startedAt }];
}

/**
 * The reviews an issue edit wrote with it (`FieldsEdit.reviews`: an override's, a reopen's, ADR 0026), from the
 * entry's temporary files named `reviews/.<name>.<pid>.<hex>.tmp`: each file name, once, with its own temporary files.
 * None for any other write.
 */
function reviewsOf(entry: WriteEntry): { readonly file: string; readonly temps: string[] }[] {
	const temps = entry.temps
		.filter((temp) => temp.startsWith(REVIEW_TEMP_PREFIX))
		.map((temp) => temp.slice(REVIEW_TEMP_PREFIX.length));
	const files = new Map<string, string[]>();
	for (const temp of temps) {
		const file = REVIEW_TEMP.exec(temp)?.[1];
		if (file !== undefined) files.set(file, [...(files.get(file) ?? []), temp]);
	}
	return [...files].map(([file, own]) => ({ file, temps: own }));
}

/**
 * The decisions of a landed write, from its review files (ADR 0026): what the write itself would have recorded. `own` is
 * a review's own file, which holds the bytes the journal names; a review written with an issue edit has no revision of its
 * own there, so it counts only when its seal checks.
 */
async function decidedBy(
	{ content, seals }: JournalPorts,
	project: ProjectDetail,
	own: { readonly name: string; readonly read: SourceRead } | null,
	companions: readonly { readonly file: string }[],
): Promise<DecisionRecord[]> {
	const decided: (DecisionRecord | null)[] = [];
	if (own !== null && own.read.kind !== "missing") {
		decided.push(decisionRecordOf(project.uid, reviewFileOf(own.name, own.read, project)));
	}
	for (const { file } of seals === undefined ? [] : companions) {
		const read = await content.readReviewFile(project.path, file);
		if (read.kind === "missing" || seals === undefined) continue;
		const review = await viewReview(file, read, project, seals);
		if (review.unverified === null) decided.push(decisionRecordOf(project.uid, review));
	}
	return decided.filter((one) => one !== null);
}

const REVIEW_TEMP = /^\.(.+\.md)\.\d+\.[0-9a-f]{8}\.tmp$/;

/** The result a write that landed would have returned, for its key. */
async function receiptOf(
	{ content, clock }: JournalPorts,
	project: ProjectDetail,
	entry: InterruptedWrite,
	modifiedAt: string | null,
): Promise<Outcome<unknown>> {
	if (isDescriptorWrite(entry)) {
		// Planned in full before the write: the descriptor's new revision is all a mount result learns from the file.
		return entry.planned === null
			? failure("internal", "A descriptor write left no plan.")
			: success(entry.planned);
	}
	if (entry.operation === "issue.edit" && entry.planned !== null) {
		const planned = entry.planned as IssueEdit;
		return success({ ...planned, issue: { ...planned.issue, updated_at: modifiedAt } });
	}
	if (entry.operation === "milestone.edit" && entry.planned !== null) {
		const planned = entry.planned as MilestoneEdit;
		return success({ ...planned, milestone: { ...planned.milestone, updated_at: modifiedAt } });
	}
	// A milestone create: read back as `milestone create` does.
	if (entry.operation === "milestone.create") {
		return createdResult(content, await viewProject(content, entryOf(project)), entry.file);
	}
	if (entry.operation === "epic.edit" && entry.planned !== null) {
		const planned = entry.planned as EpicEdit;
		return success({ ...planned, epic: { ...planned.epic, updated_at: modifiedAt } });
	}
	// An epic create: read back as `epic create` does.
	if (entry.operation === "epic.create") {
		return createdEpic(content, await viewProject(content, entryOf(project)), entry.file);
	}
	if (entry.operation === "cycle.edit" && entry.planned !== null) {
		const planned = entry.planned as CycleEdit;
		return success({ ...planned, cycle: { ...planned.cycle, updated_at: modifiedAt } });
	}
	// A cycle create: read back as `cycle create` does.
	if (entry.operation === "cycle.create") {
		return createdCycle(content, await viewProject(content, entryOf(project)), entry.file, clock);
	}
	if (entry.operation === "release.edit" && entry.planned !== null) {
		const planned = entry.planned as ReleaseEdit;
		return success({ ...planned, release: { ...planned.release, updated_at: modifiedAt } });
	}
	// A release create: read back as `release create` does.
	if (entry.operation === "release.create") {
		return createdRelease(content, await viewProject(content, entryOf(project)), entry.file);
	}
	if (entry.operation === "view.edit" && entry.planned !== null) {
		const planned = entry.planned as ViewEdit;
		return success({ ...planned, view: { ...planned.view, updated_at: modifiedAt } });
	}
	// A view save: read back as `view save` does.
	if (entry.operation === "view.save") {
		return createdView(content, await viewProject(content, entryOf(project)), entry.file);
	}
	// A create: read back as `issue create` does.
	const current = await viewProject(content, entryOf(project));
	const loaded = await loadIssues(content, current);
	if (!loaded.ok) return loaded;
	const created = loaded.value.find((file) => file.name === entry.file);
	if (created === undefined) {
		return failure(
			"not_found.issue",
			`${ISSUES_FOLDER}/${entry.file} was removed just after ShipFR created it.`,
			{ details: { file: `${ISSUES_FOLDER}/${entry.file}` } },
		);
	}
	return success({ project: refOf(current), issue: created.detail });
}

/** The result a document write that landed would have returned, for its key: the document read back. */
async function documentReceipt(
	{ content }: JournalPorts,
	project: ProjectDetail,
	entry: InterruptedWrite,
): Promise<Outcome<unknown>> {
	const current = await viewProject(content, entryOf(project));
	// Read as the settle did, up to the highest document_bytes: a limit lowered since the write never makes the file
	// it landed look gone (ADR 0033).
	const found = await findDocument(content, current, entry.file, LIMIT_SPECS.document_bytes.max);
	if (found.kind === "refused") {
		return failure(
			"not_found.document",
			`${entry.file} was changed or removed just after ShipFR wrote it.`,
			{ details: { path: entry.file, reason: found.reason } },
		);
	}
	return success({
		project: refOf(current),
		change: entry.operation === "doc.create" ? "created" : "updated",
		document: found.document,
		previous_revision: entry.expectedRevision,
		// An append's heading and line are not in the journal (ADR 0027).
		...(entry.operation === "doc.append" ? { heading: null, line: null } : {}),
	});
}

/** An issue whose interrupted write found it changed meanwhile: what happened, and how to go on. */
export function interrupted<T>(
	shown: string,
	file: string,
	current: string | null,
	entry: InterruptedWrite,
): Outcome<T> {
	const what =
		entry.operation === "comment.add"
			? "commenting on"
			: entry.operation === "git_link.add"
				? "linking Git to"
				: entry.operation === "review.add"
					? "reviewing the plan of"
					: entry.operation === "evidence.add"
						? "recording evidence on"
						: entry.operation === "doc.rename"
							? "renaming"
							: entry.operation === "request.ask"
								? "asking on"
								: entry.operation === "request.resolve"
									? "resolving a request on"
									: entry.operation === "control.create"
										? "asking an attempt to stop or start again on"
										: entry.operation === "control.ack"
											? "acknowledging a control on"
											: entry.operation === "project.upgrade"
												? "upgrading a file of"
												: isRemoval(entry)
													? "removing a file of"
													: entry.operation === "issue.create" ||
															entry.operation === "doc.create" ||
															entry.operation === "milestone.create" ||
															entry.operation === "epic.create" ||
															entry.operation === "cycle.create" ||
															entry.operation === "release.create" ||
															entry.operation === "view.save" ||
															entry.operation === "workflow.create"
														? "creating"
														: entry.operation === "view.remove"
															? "removing"
															: entry.operation === "import.backlog"
																? "importing Backlog.md into"
																: isImportConfigWrite(entry)
																	? "writing the import config of"
																	: entry.operation === "doc.mount"
																		? "mounting documents in"
																		: entry.operation === "doc.unmount"
																			? "unmounting documents from"
																			: entry.operation === "workflow.use"
																				? "choosing the workflow of"
																				: entry.operation === "project.bind"
																					? "binding a repository to"
																					: entry.operation === "project.unbind"
																						? "unbinding a repository from"
																						: isExecutionWrite(entry)
																							? "writing the execution of"
																							: entry.operation === "issue.submit"
																								? "submitting"
																								: "editing";
	const revisions =
		entry.expectedRevision === null
			? `it now holds other bytes than ShipFR was writing (${short(entry.newRevision)})`
			: `it is neither the revision ShipFR started from (${short(entry.expectedRevision)}) nor the one it was writing (${short(entry.newRevision)})`;
	return failure(
		"conflict.write_interrupted",
		`ShipFR stopped while ${what} ${shown} (${file}) at ${entry.startedAt}, and the file was changed before ShipFR could finish: ${revisions}. ShipFR left it as it is; nothing was written.`,
		{
			hint: isImportConfigWrite(entry)
				? `Look at ${file}, then run \`shipfr import bundle <bundle> --dry-run\` again: it reads the file as it is.`
				: isRemoval(entry)
					? `Look at ${file} and any temporary file beside it, then run \`shipfr prune --dry-run\` again: a prune that lists the file as it is now goes on.`
					: isUpgradeWrite(entry)
						? `Look at ${file}, then run \`shipfr project upgrade --dry-run\` again: it reads the file as it is.`
						: entry.operation === "doc.rename"
							? `Look at ${file} and the path it was going to, and remove the one you don't want: until then a wiki link by a name they share, or their record ID, names both. Rename again with \`shipfr doc rename\` if you kept ${file}.`
							: isDocumentWrite(entry)
								? current === null
									? `Look at ${file}, then run the write again.`
									: `Check it with \`shipfr doc show ${file}\`, then run \`shipfr doc update ${file} --expected-revision ${short(current)}\` with the change you want.`
								: isDescriptorWrite(entry)
									? current === null
										? `Fix ${file} in an editor so \`shipfr project show\` reads it, then ${entry.operation === "workflow.use" ? "choose the workflow" : "mount or unmount"} again with \`--expected-revision\` set to the revision it shows.`
										: `Check it with \`shipfr project show\`, then run ${entry.operation === "workflow.use" ? "`shipfr workflow use`" : "`shipfr doc mount` or `shipfr doc unmount`"} again with \`--expected-revision ${short(current)}\` to go on from the file as it is.`
									: current === null
										? `Fix ${file} in an editor so \`shipfr ${noun(entry)} show ${shown}\` reads it, then edit it with \`--expected-revision\` set to the revision it shows.`
										: `Check it with \`shipfr ${noun(entry)} show ${shown}\`, then run \`shipfr ${noun(entry)} edit ${shown} --expected-revision ${short(current)}\` (with the change you want, or none) to go on from the file as it is.`,
			details: {
				file,
				issue_uid: entry.issueUid,
				operation: entry.operation,
				started_at: entry.startedAt,
				expected_revision: entry.expectedRevision,
				new_revision: entry.newRevision,
				current_revision: current,
				idempotency_key: entry.key,
			},
		},
	);
}

/**
 * True for an entry of a write to `.shipfr/project.md` (`doc.mount`, `doc.unmount`, `workflow.use`, a fork's
 * `project.fork`, ADR 0034) rather than to an issue file.
 */
export function isDescriptorWrite(entry: Pick<WriteEntry, "operation">): boolean {
	return (
		entry.operation === "doc.mount" ||
		entry.operation === "doc.unmount" ||
		entry.operation === "workflow.use" ||
		entry.operation === "import.backlog" ||
		entry.operation === "project.bind" ||
		entry.operation === "project.unbind" ||
		entry.operation === "project.fork"
	);
}

/** True for an entry of a removal by `shipfr prune` (ADR 0033): its `file` is relative to the project root. */
/**
 * `prune.kept_aside`: a file `shipfr prune` moved aside and didn't remove (changed meanwhile, or it couldn't be put
 * back) is kept under its temporary name in the same folder; never deleted, since its bytes weren't the listed ones.
 */
export function keptAsideWarning(path: string, temp: string): Diagnostic {
	return {
		code: "prune.kept_aside",
		severity: "warning",
		message: `ShipFR moved ${path} aside to remove it and didn't remove it: it is kept as ${temp} in the same folder, so nothing is lost. Rename it back if you want it.`,
		details: { path, temp },
	};
}

export function isRemoval(entry: Pick<WriteEntry, "operation">): boolean {
	return entry.operation === "evidence.remove" || entry.operation === "execution.remove";
}

/** True for an entry of `project upgrade` (ADR 0032): its `file` is relative to `.shipfr/`. */
function isUpgradeWrite(entry: Pick<WriteEntry, "operation">): boolean {
	return entry.operation === "project.upgrade";
}

/** True for an entry of a write to an import config file in `.shipfr/imports/` (SHIP-293.5). */
function isImportConfigWrite(entry: Pick<WriteEntry, "operation">): boolean {
	return entry.operation === "import.init" || entry.operation === "import.config";
}

/** True for an entry of a write to a mounted document (ADR 0017); its `file` is the path relative to the root. */
export function isDocumentWrite(entry: Pick<WriteEntry, "operation">): boolean {
	return (
		entry.operation === "doc.create" ||
		entry.operation === "doc.update" ||
		entry.operation === "doc.append"
	);
}

/** True for an entry of a write to an execution file in `.shipfr/executions/` (ADR 0014). */
export function isExecutionWrite(entry: Pick<WriteEntry, "operation">): boolean {
	return entry.operation === "execution.start" || entry.operation === "execution.append";
}

/** True for an entry of a write to a comment file in `.shipfr/comments/` (ADR 0021). */
function isCommentWrite(entry: Pick<WriteEntry, "operation">): boolean {
	return entry.operation === "comment.add";
}

/** True for an entry of a write to a Git link file in `.shipfr/git-links/` (ADR 0028). */
function isGitLinkWrite(entry: Pick<WriteEntry, "operation">): boolean {
	return entry.operation === "git_link.add";
}

/** True for an entry of a write to a review file in `.shipfr/reviews/` (ADR 0026). */
function isReviewWrite(entry: Pick<WriteEntry, "operation">): boolean {
	return entry.operation === "review.add";
}

/** True for an entry of a write to an evidence file in `.shipfr/evidence/` (ADR 0026). */
function isEvidenceWrite(entry: Pick<WriteEntry, "operation">): boolean {
	return entry.operation === "evidence.add";
}

/** True for an entry of a write to a request or resolution file in `.shipfr/requests/` (ADR 0029). */
function isRequestWrite(entry: Pick<WriteEntry, "operation">): boolean {
	return entry.operation === "request.ask" || entry.operation === "request.resolve";
}

/** True for an entry of a write to a control or acknowledgement file in `.shipfr/controls/` (ADR 0030). */
function isControlWrite(entry: Pick<WriteEntry, "operation">): boolean {
	return entry.operation === "control.create" || entry.operation === "control.ack";
}

/** True for an entry of a write to a milestone file in `.shipfr/milestones/` (ADR 0017). */
export function isMilestoneWrite(entry: Pick<WriteEntry, "operation">): boolean {
	return (
		entry.operation === "milestone.create" ||
		entry.operation === "milestone.edit" ||
		entry.operation === "milestone.rank"
	);
}

/** True for an entry of a write to an epic file in `.shipfr/epics/` (ADR 0031). */
export function isEpicWrite(entry: Pick<WriteEntry, "operation">): boolean {
	return entry.operation === "epic.create" || entry.operation === "epic.edit";
}

/** True for an entry of a write to a cycle file in `.shipfr/cycles/` (ADR 0031). */
export function isCycleWrite(entry: Pick<WriteEntry, "operation">): boolean {
	return entry.operation === "cycle.create" || entry.operation === "cycle.edit";
}

/** True for an entry of a write to a release file in `.shipfr/releases/` (ADR 0031). */
export function isReleaseWrite(entry: Pick<WriteEntry, "operation">): boolean {
	return entry.operation === "release.create" || entry.operation === "release.edit";
}

/** True for an entry of a write to a saved view's file in `.shipfr/views/` (ADR 0031). */
export function isViewWrite(entry: Pick<WriteEntry, "operation">): boolean {
	return (
		entry.operation === "view.save" ||
		entry.operation === "view.edit" ||
		entry.operation === "view.remove"
	);
}

/** The command noun that shows and edits what an entry writes. */
function noun(
	entry: Pick<WriteEntry, "operation">,
): "issue" | "milestone" | "epic" | "cycle" | "release" | "view" {
	return isViewWrite(entry)
		? "view"
		: isMilestoneWrite(entry)
			? "milestone"
			: isEpicWrite(entry)
				? "epic"
				: isCycleWrite(entry)
					? "cycle"
					: isReleaseWrite(entry)
						? "release"
						: "issue";
}

/** The file an entry writes, relative to the project root. */
export function journaledFile(entry: Pick<WriteEntry, "operation" | "file">): string {
	if (isDescriptorWrite(entry)) return DESCRIPTOR_FILE;
	if (isUpgradeWrite(entry)) return `.shipfr/${entry.file}`;
	if (isRemoval(entry)) return entry.file;
	if (isDocumentWrite(entry) || entry.operation === "doc.rename") return entry.file;
	const folder = isCommentWrite(entry)
		? COMMENTS_FOLDER
		: isGitLinkWrite(entry)
			? GIT_LINKS_FOLDER
			: isReviewWrite(entry)
				? REVIEWS_FOLDER
				: isEvidenceWrite(entry)
					? EVIDENCE_FOLDER
					: isRequestWrite(entry)
						? REQUESTS_FOLDER
						: isControlWrite(entry)
							? CONTROLS_FOLDER
							: isExecutionWrite(entry)
								? EXECUTIONS_FOLDER
								: isMilestoneWrite(entry)
									? MILESTONES_FOLDER
									: isEpicWrite(entry)
										? EPICS_FOLDER
										: isCycleWrite(entry)
											? CYCLES_FOLDER
											: isReleaseWrite(entry)
												? RELEASES_FOLDER
												: isViewWrite(entry)
													? VIEWS_FOLDER
													: entry.operation === "workflow.create"
														? WORKFLOWS_FOLDER
														: isImportConfigWrite(entry)
															? IMPORTS_FOLDER
															: ISSUES_FOLDER;
	return `${folder}/${entry.file}`;
}

const WORKFLOWS_FOLDER = ".shipfr/workflows";
const IMPORTS_FOLDER = ".shipfr/imports";

/** A revision as `issue show` prints it: `sha256:` and the first 12 hex digits. */
function short(revision: string): string {
	return revision.slice(0, "sha256:".length + 12);
}
