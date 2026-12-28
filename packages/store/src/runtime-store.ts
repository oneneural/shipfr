import { createHash, timingSafeEqual } from "node:crypto";
import { chmodSync, closeSync, lstatSync, openSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
	type BackupRow,
	CONTROL_KINDS,
	CONTROL_OUTCOMES,
	EXECUTION_CONTROLS,
	EXECUTION_OUTCOMES,
	type RecordedDecision,
} from "@shipfr/contracts";
import {
	type AllClaimsRead,
	type BackupRowsImport,
	type BackupRowsImported,
	type BackupRowsImporter,
	type BackupRowsRead,
	type BackupRowsReader,
	type ClaimDecision,
	type ClaimEpoch,
	type ClaimKey,
	type ClaimRead,
	type ClaimRecord,
	type ClaimState,
	type ClaimsRead,
	type ControlAnswerRow,
	type ControlRead,
	type ControlsRead,
	type ControlWritten,
	type DecisionRecord,
	type DecisionsRead,
	type EpochReason,
	type EpochRotation,
	type EpochRotationAsk,
	type ExecutionMachinePlace,
	type ExecutionRecord,
	type ExecutionStartRecord,
	type ExecutionsRead,
	type InterruptedWrite,
	type KeyedOperation,
	type KeyRequest,
	type KeyState,
	PortFailure,
	type RefusedRow,
	type RemovedRow,
	type RunnerCheckinsRead,
	type RuntimeStore,
	type StartWritten,
	type WriteEnd,
	type WriteEntry,
} from "@shipfr/core";
import { errorCode, ioFailure } from "./io-failure.ts";
import { makeDataFolderSync } from "./windows-acl.ts";

/** A keyed write's result, as core hands it over and gets it back. */
type Receipt = Extract<KeyState, { kind: "done" }>["receipt"];

/** The runtime store's file name in the data folder. */
export const RUNTIME_FILE = "runtime.sqlite";

/** How long a keyed write's receipt is kept: retries come within minutes, a reconnect within a day or two. */
export const RECEIPT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** `PRAGMA application_id`, "SHPR": tells ShipFR's file from any other SQLite database. */
const APPLICATION_ID = 0x53485052;

/**
 * The schema, one step per version: step n takes `user_version` from n to n + 1. A later task appends a step
 * (the write journal, then claims); a step already shipped never changes.
 */
const MIGRATIONS: readonly string[] = [
	`CREATE TABLE receipts (
		key TEXT PRIMARY KEY,
		operation TEXT NOT NULL,
		project_uid TEXT NOT NULL,
		fingerprint TEXT NOT NULL,
		state TEXT NOT NULL CHECK (state IN ('pending', 'done')),
		receipt TEXT,
		created_at TEXT NOT NULL,
		completed_at TEXT
	) STRICT;
	CREATE INDEX receipts_by_created_at ON receipts (created_at);`,
	// v2, the write journal (SHIP-67): one row per issue write from before it touches the file until it is finished.
	`CREATE TABLE writes (
		id INTEGER PRIMARY KEY,
		project_uid TEXT NOT NULL,
		operation TEXT NOT NULL,
		idempotency_key TEXT,
		issue_uid TEXT,
		issue_id TEXT,
		file TEXT NOT NULL,
		expected_revision TEXT,
		new_revision TEXT NOT NULL,
		temps TEXT NOT NULL,
		planned TEXT,
		state TEXT NOT NULL CHECK (state IN ('open', 'blocked')),
		current_revision TEXT,
		started_at TEXT NOT NULL,
		blocked_at TEXT
	) STRICT;
	CREATE INDEX writes_by_project ON writes (project_uid, id);`,
	// v3, claims (SHIP-37): one row per claimed issue, kept after a release or revoke so its generation only grows;
	// the holder is the SHA-256 of the holder's token, never the token. One row of the latest time a claim call saw.
	`CREATE TABLE claims (
		project_uid TEXT NOT NULL,
		issue_uid TEXT NOT NULL,
		generation INTEGER NOT NULL,
		state TEXT NOT NULL CHECK (state IN ('held', 'released', 'revoked')),
		actor TEXT NOT NULL,
		via TEXT NOT NULL,
		holder TEXT NOT NULL,
		lease_ms INTEGER NOT NULL,
		claimed_at TEXT NOT NULL,
		renewed_at TEXT NOT NULL,
		expires_at TEXT NOT NULL,
		ended_at TEXT,
		ended_by TEXT,
		PRIMARY KEY (project_uid, issue_uid)
	) STRICT;
	CREATE TABLE claim_clock (
		id INTEGER PRIMARY KEY CHECK (id = 1),
		high_water TEXT NOT NULL
	) STRICT;`,
	// v4, fencing (SHIP-39, SHIP-40): each claim keeps the project's claim epoch it was granted in (1 until a project
	// first moves on); one row per project whose epoch moved on; and the last generation each holder (a digest) was
	// granted per issue, so a holder whose claim someone else's followed hears that it was superseded.
	`ALTER TABLE claims ADD COLUMN epoch INTEGER NOT NULL DEFAULT 1;
	CREATE TABLE claim_epochs (
		project_uid TEXT PRIMARY KEY,
		epoch INTEGER NOT NULL,
		rotated_at TEXT NOT NULL,
		reason TEXT NOT NULL CHECK (reason IN ('recovery', 'reset')),
		rotated_by TEXT
	) STRICT;
	CREATE TABLE claim_holders (
		project_uid TEXT NOT NULL,
		issue_uid TEXT NOT NULL,
		holder TEXT NOT NULL,
		generation INTEGER NOT NULL,
		PRIMARY KEY (project_uid, issue_uid, holder)
	) STRICT;
	INSERT INTO claim_holders (project_uid, issue_uid, holder, generation)
		SELECT project_uid, issue_uid, holder, generation FROM claims;`,
	// v5, agent profiles and executions (ADR 0014): each claim names the holder's agent profile and MCP session; one
	// row per execution started on this machine, kept after it ends, its liveness changing with its claim's.
	`ALTER TABLE claims ADD COLUMN agent TEXT;
	ALTER TABLE claims ADD COLUMN session TEXT;
	CREATE TABLE executions (
		uid TEXT PRIMARY KEY,
		project_uid TEXT NOT NULL,
		issue_uid TEXT NOT NULL,
		id TEXT NOT NULL,
		file TEXT NOT NULL,
		generation INTEGER NOT NULL,
		agent TEXT,
		session TEXT,
		started_at TEXT NOT NULL,
		last_seen_at TEXT NOT NULL,
		ended_at TEXT,
		outcome TEXT
	) STRICT;
	CREATE INDEX executions_by_issue ON executions (project_uid, issue_uid);`,
	// v6, where an execution works on this machine (ADR 0030, SHIP-335.2): the absolute path of the work tree and its
	// common Git directory its latest Workspace entry was read from; null when told or never read.
	`ALTER TABLE executions ADD COLUMN worktree_path TEXT;
	ALTER TABLE executions ADD COLUMN common_dir TEXT;`,
	// v7, runner check-ins (ADR 0030, SHIP-335.5): when each runner, by name and instance ('' when it named none), last
	// listed a project's controls, so a control it hasn't seen can show blocked with runner_unseen.
	`CREATE TABLE runner_checkins (
		project_uid TEXT NOT NULL,
		runner TEXT NOT NULL,
		instance TEXT NOT NULL,
		seen_at TEXT NOT NULL,
		PRIMARY KEY (project_uid, runner, instance)
	) STRICT;`,
];

/**
 * The decisions given on this machine (ADR 0026): one row per review ShipFR sealed here that a gate reads. Made beside
 * the versioned schema, whose version stays: an earlier ShipFR of the same version goes on using the file and passes
 * this table over. So it may be missing at any version, and every opening for a write makes it when it is.
 */
const DECISIONS_TABLE = `CREATE TABLE IF NOT EXISTS decisions (
		project_uid TEXT NOT NULL,
		uid TEXT NOT NULL,
		issue_uid TEXT NOT NULL,
		id TEXT NOT NULL,
		decision TEXT NOT NULL,
		plan_revision TEXT,
		actor TEXT NOT NULL,
		created_at TEXT NOT NULL,
		PRIMARY KEY (project_uid, uid)
	) STRICT;
	CREATE INDEX IF NOT EXISTS decisions_by_issue ON decisions (project_uid, issue_uid);`;

/**
 * The controls given on this machine and their answers (ADR 0030): one row per cancel, retry and acknowledgement ShipFR
 * sealed here, made beside the versioned schema as the decisions are.
 */
const CONTROLS_TABLES = `CREATE TABLE IF NOT EXISTS controls (
		project_uid TEXT NOT NULL,
		uid TEXT NOT NULL,
		issue_uid TEXT NOT NULL,
		execution_uid TEXT NOT NULL,
		id TEXT NOT NULL,
		kind TEXT NOT NULL,
		actor TEXT NOT NULL,
		agent TEXT,
		via TEXT NOT NULL,
		created_at TEXT NOT NULL,
		PRIMARY KEY (project_uid, uid)
	) STRICT;
	CREATE INDEX IF NOT EXISTS controls_by_issue ON controls (project_uid, issue_uid);
	CREATE TABLE IF NOT EXISTS control_answers (
		project_uid TEXT NOT NULL,
		uid TEXT NOT NULL,
		issue_uid TEXT NOT NULL,
		control_uid TEXT NOT NULL,
		control_id TEXT NOT NULL,
		outcome TEXT NOT NULL,
		runner TEXT,
		actor TEXT NOT NULL,
		agent TEXT,
		via TEXT NOT NULL,
		created_at TEXT NOT NULL,
		PRIMARY KEY (project_uid, uid)
	) STRICT;
	CREATE INDEX IF NOT EXISTS control_answers_by_issue ON control_answers (project_uid, issue_uid);`;

/**
 * What each attempt was started with on this machine (ADR 0014): one row per attempt whose file ShipFR put in place,
 * beside its row in `executions`, which has the rest. `retry_uid` is the retry given here that the start answered (ADR
 * 0030), known when the row is written. Made beside the versioned schema as the decisions are.
 */
const STARTS_TABLE = `CREATE TABLE IF NOT EXISTS execution_starts (
		project_uid TEXT NOT NULL,
		uid TEXT NOT NULL,
		actor TEXT NOT NULL,
		via TEXT NOT NULL,
		runner TEXT,
		runner_instance TEXT,
		runner_controls TEXT,
		dispatch_key TEXT,
		retry_of TEXT,
		retry_uid TEXT,
		PRIMARY KEY (project_uid, uid)
	) STRICT;
	CREATE INDEX IF NOT EXISTS execution_starts_by_retry ON execution_starts (project_uid, retry_uid);`;

/** A project's executions, each with what it was started with when the file has that table. */
function executionsQuery(starts: boolean, where = ""): string {
	return starts
		? `SELECT e.*, s.actor AS start_actor, s.via AS start_via, s.runner, s.runner_instance, s.runner_controls,
				s.dispatch_key, s.retry_of
			FROM executions e LEFT JOIN execution_starts s ON s.project_uid = e.project_uid AND s.uid = e.uid
			WHERE e.project_uid = ?${where}`
		: `SELECT * FROM executions WHERE project_uid = ?${where}`;
}

/** The first schema version with the write journal: an older file has no interrupted writes. */
const JOURNAL_SINCE = 2;

/** The first schema version with claims: an older file has none, and a read says so without migrating it. */
const CLAIMS_SINCE = 3;

/** The first schema version with claim epochs: in an older file every claim is from epoch 1. */
const EPOCHS_SINCE = 4;

/** The first schema version with executions (ADR 0014): an older file has none. */
const EXECUTIONS_SINCE = 5;

/** The first schema version with runner check-ins (ADR 0030): an older file has none. */
const CHECKINS_SINCE = 7;

/** The schema version this ShipFR writes; a newer file is never written. */
export const RUNTIME_SCHEMA_VERSION = MIGRATIONS.length;

export interface RuntimeStoreOptions {
	/** How long a receipt is kept; default `RECEIPT_RETENTION_MS`. */
	readonly retentionMs?: number;
	/** How long to wait for another process's transaction before `store.locked`; default 5 s. */
	readonly busyTimeoutMs?: number;
}

/** The runtime store in `runtime.sqlite`, opened by its first use: the first write. */
export interface FileRuntimeStore extends RuntimeStore, BackupRowsReader, BackupRowsImporter {
	readonly path: string;
	/** Closes the database, if it was opened; the next use opens it again. */
	close(): void;
}

type InvalidReason =
	| "unreadable"
	| "not_a_file"
	| "not_a_database"
	| "damaged"
	| "foreign"
	| "newer_schema";

interface Statements {
	readonly prune: StatementSync;
	readonly find: StatementSync;
	readonly insert: StatementSync;
	readonly complete: StatementSync;
	readonly release: StatementSync;
	readonly beginWrite: StatementSync;
	readonly deleteWrite: StatementSync;
	readonly decide: StatementSync;
	readonly giveControl: StatementSync;
	readonly answerControl: StatementSync;
	readonly recordStart: StatementSync;
	readonly projectWrites: StatementSync;
	readonly blockWrite: StatementSync;
	readonly dropWrite: StatementSync;
	readonly claim: StatementSync;
	readonly highWater: StatementSync;
	readonly grantClaim: StatementSync;
	readonly updateClaim: StatementSync;
	readonly endLeases: StatementSync;
	readonly seen: StatementSync;
	readonly epoch: StatementSync;
	readonly heldGeneration: StatementSync;
	readonly recordHolder: StatementSync;
	readonly liveInEpoch: StatementSync;
	readonly rotate: StatementSync;
	readonly keepClaim: StatementSync;
	readonly executions: StatementSync;
	readonly startExecution: StatementSync;
	readonly endExecution: StatementSync;
	readonly touchExecution: StatementSync;
	readonly resumeExecution: StatementSync;
	readonly placeExecution: StatementSync;
}

interface ExecutionRow {
	readonly uid: string;
	readonly issue_uid: string;
	readonly id: string;
	readonly file: string;
	readonly generation: number | bigint;
	readonly agent: string | null;
	readonly session: string | null;
	readonly started_at: string;
	readonly last_seen_at: string;
	readonly ended_at: string | null;
	readonly outcome: string | null;
	/** Absent in a file older than schema 6, read without migrating it. */
	readonly worktree_path?: string | null;
	readonly common_dir?: string | null;
	/** From `execution_starts`: all null without a row there, and absent when the file has no such table. */
	readonly start_actor?: string | null;
	readonly start_via?: string | null;
	readonly runner?: string | null;
	readonly runner_instance?: string | null;
	readonly runner_controls?: string | null;
	readonly dispatch_key?: string | null;
	readonly retry_of?: string | null;
}

interface EpochRow {
	readonly epoch: number | bigint;
	readonly rotated_at: string;
	readonly reason: string;
	readonly rotated_by: string | null;
}

interface ClaimRow {
	readonly generation: number | bigint;
	/** Missing in a file from before epochs (schema v3), read without migrating it. */
	readonly epoch?: number | bigint;
	readonly state: string;
	readonly actor: string;
	readonly via: string;
	/** Missing in a file from before agent profiles (schema v4), read without migrating it. */
	readonly agent?: string | null;
	readonly session?: string | null;
	readonly holder: string;
	readonly lease_ms: number | bigint;
	readonly claimed_at: string;
	readonly renewed_at: string;
	readonly expires_at: string;
	readonly ended_at: string | null;
	readonly ended_by: string | null;
}

interface WriteRow {
	readonly id: number | bigint;
	readonly project_uid: string;
	readonly operation: string;
	readonly idempotency_key: string | null;
	readonly issue_uid: string | null;
	readonly issue_id: string | null;
	readonly file: string;
	readonly expected_revision: string | null;
	readonly new_revision: string;
	readonly temps: string;
	readonly planned: string | null;
	readonly state: string;
	readonly current_revision: string | null;
	readonly started_at: string;
	readonly blocked_at: string | null;
}

interface DecisionRow {
	readonly project_uid: string;
	readonly uid: string;
	readonly issue_uid: string;
	readonly id: string;
	readonly decision: string;
	readonly plan_revision: string | null;
	readonly actor: string;
	readonly created_at: string;
}

interface ControlTableRow {
	readonly project_uid: string;
	readonly uid: string;
	readonly issue_uid: string;
	readonly execution_uid: string;
	readonly id: string;
	readonly kind: string;
	readonly actor: string;
	readonly agent: string | null;
	readonly via: string;
	readonly created_at: string;
	readonly started_as: string | null;
}

interface AnswerTableRow {
	readonly project_uid: string;
	readonly uid: string;
	readonly issue_uid: string;
	readonly control_uid: string;
	readonly control_id: string;
	readonly outcome: string;
	readonly runner: string | null;
	readonly actor: string;
	readonly agent: string | null;
	readonly via: string;
	readonly created_at: string;
}

interface Open {
	readonly db: DatabaseSync;
	readonly statements: Statements;
}

interface ReceiptRow {
	readonly operation: string;
	readonly fingerprint: string;
	readonly state: string;
	readonly receipt: string | null;
	readonly created_at: string;
}

/**
 * ShipFR's operational records in `<data folder>/runtime.sqlite` (doc-3), through `node:sqlite`: the receipts of
 * keyed writes (SHIP-36), the write journal (SHIP-67) and claims (SHIP-37). Nothing creates the file until the first
 * write or claim call; a read of claims opens an existing file read-only and never creates, migrates or writes it.
 * The file is created 0600 in a 0700 data folder, in WAL mode with `synchronous=FULL`. It is authoritative, never
 * disposable: a file that can't be read, isn't a database, is damaged, belongs to another program or has a newer
 * schema stops writes with `store.runtime_invalid` and is left exactly as it is.
 *
 * Every call is one short `BEGIN IMMEDIATE` transaction, taken while core holds the project lock and never across
 * file I/O, so the lock order is always project lock, then the database.
 */
export function createFileRuntimeStore(
	dataFolder: string,
	options: RuntimeStoreOptions = {},
): FileRuntimeStore {
	const path = join(dataFolder, RUNTIME_FILE);
	const retentionMs = options.retentionMs ?? RECEIPT_RETENTION_MS;
	const busyTimeoutMs = options.busyTimeoutMs ?? 5000;
	let opening: Promise<Open> | undefined;
	/** The writable handle once it opened, so a read in the same process uses it. */
	let opened: Open | undefined;
	/** A read-only handle, for reads in a process that hasn't written. */
	let reading: DatabaseSync | undefined;

	/**
	 * Runs `read` in one read transaction over the claim tables: on the writable handle once this process has written,
	 * otherwise on one read-only handle, opened by the first read and kept. It never creates, migrates or writes the
	 * file: one that doesn't exist, or from before claims, has none (`read` gets null). A store that can't be read is
	 * `unavailable`, never an error.
	 */
	const readClaimTables = async <T>(
		read: (tables: ClaimTables | null) => T,
	): Promise<T | Unavailable> => {
		try {
			if (opened !== undefined) {
				const db = opened.db;
				return inReadTransaction(db, () =>
					read({ db, epochs: true, executions: true, version: RUNTIME_SCHEMA_VERSION }),
				);
			}
			if (!exists(path)) return read(null);
			reading ??= await openReadOnly(path, busyTimeoutMs);
			const db = reading;
			const version = pragma(db, "user_version");
			const applicationId = pragma(db, "application_id");
			if (applicationId !== APPLICATION_ID && !(applicationId === 0 && version === 0)) {
				return unavailable(`${path} is not ShipFR's runtime store.`);
			}
			if (version > RUNTIME_SCHEMA_VERSION) {
				return unavailable(
					`${path} has schema version ${version}, newer than this ShipFR understands (${RUNTIME_SCHEMA_VERSION}).`,
				);
			}
			// A file from before claims has none; a read never brings it up.
			if (version < CLAIMS_SINCE) return read(null);
			return inReadTransaction(db, () =>
				read({
					db,
					epochs: version >= EPOCHS_SINCE,
					executions: version >= EXECUTIONS_SINCE,
					version,
				}),
			);
		} catch (error) {
			const failure = asPortFailure(error, path);
			const named = namingRows(failure, opened?.db ?? reading, path);
			reading?.close();
			reading = undefined;
			const message = named.error.message.replace(/ Nothing was written\.$/, "");
			// A message is all a read's warning has, so it says the way out too.
			return unavailable(named === failure ? message : `${message} ${named.error.hint ?? ""}`);
		}
	};

	/**
	 * Runs `work` in one read transaction: on the writable handle once this process has written, otherwise on one
	 * read-only handle, opened by the first read and kept. It never creates, migrates or writes the file: one that
	 * doesn't exist, or from before `since`, gives `none`. One that isn't ShipFR's, or is newer, fails as a write would.
	 */
	const peek = async <T>(
		none: T,
		since: number,
		work: (db: DatabaseSync, version: number) => T,
	): Promise<T> => {
		try {
			if (opened !== undefined) {
				const db = opened.db;
				return inReadTransaction(db, () => work(db, RUNTIME_SCHEMA_VERSION));
			}
			// Nothing was ever written: the file is not created for asking.
			if (!exists(path)) return none;
			reading ??= await openReadOnly(path, busyTimeoutMs);
			const db = reading;
			const version = pragma(db, "user_version");
			const applicationId = pragma(db, "application_id");
			if (applicationId !== APPLICATION_ID && !(applicationId === 0 && version === 0)) {
				throw invalid(
					path,
					"foreign",
					`${path} is an SQLite database, but not ShipFR's runtime store, so ShipFR won't use it.`,
				);
			}
			if (version > RUNTIME_SCHEMA_VERSION) {
				throw invalid(
					path,
					"newer_schema",
					`${path} has schema version ${version}, newer than this ShipFR understands (${RUNTIME_SCHEMA_VERSION}), so it is never written.`,
					{ schema_version: version, hint: "Update ShipFR." },
				);
			}
			// An older file has none of what `since` brought; asking never brings it up.
			if (version < since) return none;
			return inReadTransaction(db, () => work(db, version));
		} catch (error) {
			const failure = namingRows(asPortFailure(error, path), opened?.db ?? reading, path);
			reading?.close();
			reading = undefined;
			throw failure;
		}
	};

	const use = async <T>(work: (open: Open) => T): Promise<T> => {
		opening ??= openRuntime(dataFolder, path, busyTimeoutMs);
		let open: Open;
		try {
			open = await opening;
			opened = open;
		} catch (error) {
			// Not kept: the next write tries again, once the file is fixed.
			opening = undefined;
			throw error;
		}
		try {
			return immediate(open.db, () => work(open));
		} catch (error) {
			throw namingRows(asPortFailure(error, path), open.db, path);
		}
	};

	return {
		path,
		async reserveKey(request: KeyRequest): Promise<KeyState> {
			const fingerprint = createHash("sha256").update(request.request).digest("hex");
			const now = request.now.toISOString();
			const cutoff = new Date(request.now.getTime() - retentionMs).toISOString();
			return use(({ statements }) => {
				statements.prune.run(cutoff);
				const row = statements.find.get(request.key) as ReceiptRow | undefined;
				if (row === undefined) {
					statements.insert.run(
						request.key,
						request.operation,
						request.projectUid,
						fingerprint,
						now,
					);
					return { kind: "new" };
				}
				if (row.fingerprint !== fingerprint) {
					return { kind: "reused", operation: row.operation, createdAt: row.created_at };
				}
				if (row.state !== "done" || row.receipt === null) {
					return { kind: "pending", createdAt: row.created_at };
				}
				return { kind: "done", receipt: parseReceipt(row.receipt, path) };
			});
		},
		async completeKey(key: string, receipt: Receipt, now: Date): Promise<void> {
			const json = JSON.stringify(receipt);
			await use(({ statements }) => statements.complete.run(json, now.toISOString(), key));
		},
		async releaseKey(key: string): Promise<void> {
			await use(({ statements }) => statements.release.run(key));
		},
		async beginWrite(entry: WriteEntry): Promise<string> {
			const planned = entry.planned === null ? null : JSON.stringify(entry.planned);
			return use(({ statements }) => {
				const { lastInsertRowid } = statements.beginWrite.run(
					entry.projectUid,
					entry.operation,
					entry.key,
					entry.issueUid,
					entry.issueId,
					entry.file,
					entry.expectedRevision,
					entry.newRevision,
					JSON.stringify(entry.temps),
					planned,
					entry.startedAt,
				);
				return String(lastInsertRowid);
			});
		},
		async endWrite(id: string, end: WriteEnd, now: Date): Promise<void> {
			const receipt = end.receipt === null ? null : JSON.stringify(end.receipt);
			await use(({ statements }) => {
				const ended = statements.deleteWrite.run(id);
				// Only with the entry it ends: one another process settled first recorded its decisions then.
				for (const row of Number(ended.changes) === 0 ? [] : (end.decided ?? [])) {
					statements.decide.run(
						row.projectUid,
						row.uid,
						row.issueUid,
						row.id,
						row.decision,
						row.planRevision,
						row.actor,
						row.createdAt,
					);
				}
				if (Number(ended.changes) > 0 && end.controlled !== undefined) {
					recordControl(statements, end.controlled);
				}
				if (Number(ended.changes) > 0 && end.started !== undefined) {
					recordStart(statements, end.started);
				}
				if (end.key === null) return;
				if (receipt === null) statements.release.run(end.key);
				else statements.complete.run(receipt, now.toISOString(), end.key);
			});
		},
		async interruptedWrites(projectUid: string): Promise<readonly InterruptedWrite[]> {
			const rows = await use(
				({ statements }) => statements.projectWrites.all(projectUid) as unknown as WriteRow[],
			);
			return rows.map((row) => writeOf(row, path));
		},
		async projectsWithOpenWrites(): Promise<readonly string[]> {
			const query =
				"SELECT DISTINCT project_uid FROM writes WHERE state = 'open' ORDER BY project_uid";
			return peek([], JOURNAL_SINCE, (db) =>
				(db.prepare(query).all() as { project_uid: string }[]).map((row) => row.project_uid),
			);
		},
		async peekInterruptedWrites(projectUid: string): Promise<readonly InterruptedWrite[]> {
			return peek([], JOURNAL_SINCE, (db) =>
				(
					db
						.prepare("SELECT * FROM writes WHERE project_uid = ? ORDER BY id")
						.all(projectUid) as unknown as WriteRow[]
				).map((row) => writeOf(row, path)),
			);
		},
		async openForks(folder: string): Promise<readonly InterruptedWrite[]> {
			return peek([], JOURNAL_SINCE, (db) =>
				(
					db
						.prepare(
							"SELECT * FROM writes WHERE operation = 'project.fork' AND state = 'open' ORDER BY id",
						)
						.all() as unknown as WriteRow[]
				)
					.map((row) => writeOf(row, path))
					.filter((entry) => {
						const planned = entry.planned as { readonly folder?: unknown } | null;
						return planned !== null && planned.folder === folder;
					}),
			);
		},
		async blockWrite(id: string, currentRevision: string | null, now: Date): Promise<void> {
			await use(({ statements }) =>
				statements.blockWrite.run(currentRevision, now.toISOString(), id),
			);
		},
		async dropWrite(id: string): Promise<void> {
			await use(({ statements }) => statements.dropWrite.run(id));
		},
		async updateClaim<T>(
			key: ClaimKey,
			token: string | null,
			decide: (state: ClaimState) => ClaimDecision<T>,
		): Promise<T> {
			const digest = token === null ? null : sha256(token);
			// A failure of the rule itself is passed on as it is, not as a damaged store.
			let ruleFailed: { error: unknown } | undefined;
			try {
				return await use(({ statements }) => {
					const state = stateOf(statements, key, digest, path);
					let decision: ClaimDecision<T>;
					try {
						decision = decide(state);
					} catch (error) {
						ruleFailed = { error };
						throw error;
					}
					if (decision.endLeasesAt !== null) {
						statements.endLeases.run(decision.endLeasesAt, decision.endLeasesAt);
					}
					const put = decision.put;
					if (put !== null && decision.grant) {
						if (digest === null) throw new Error("a claim was granted without a token");
						statements.grantClaim.run(
							key.projectUid,
							key.issueUid,
							put.generation,
							put.state,
							put.actor,
							put.via,
							digest,
							put.leaseMs,
							put.claimedAt,
							put.renewedAt,
							put.expiresAt,
							put.endedAt,
							put.endedBy,
							put.epoch,
							put.agent,
							put.session,
						);
						statements.recordHolder.run(key.projectUid, key.issueUid, digest, put.generation);
					} else if (put !== null) {
						statements.updateClaim.run(
							put.generation,
							put.state,
							put.actor,
							put.via,
							put.leaseMs,
							put.claimedAt,
							put.renewedAt,
							put.expiresAt,
							put.endedAt,
							put.endedBy,
							key.projectUid,
							key.issueUid,
						);
					}
					// The claim's executions change in the same transaction (ADR 0014).
					const executions = decision.executions;
					if (executions !== undefined) {
						for (const end of executions.end) {
							statements.endExecution.run(end.endedAt, end.outcome, end.uid);
						}
						for (const uid of executions.touch) statements.touchExecution.run(decision.seen, uid);
						const resume = executions.resume;
						if (resume !== undefined) {
							statements.resumeExecution.run(
								resume.generation,
								resume.agent,
								resume.session,
								decision.seen,
								resume.uid,
							);
						}
						const start = executions.start;
						if (start !== null) {
							statements.startExecution.run(
								start.uid,
								key.projectUid,
								key.issueUid,
								start.id,
								start.file,
								start.generation,
								start.agent,
								start.session,
								start.startedAt,
								start.lastSeenAt,
								start.worktreePath,
								start.commonDir,
							);
						}
					}
					statements.seen.run(decision.seen);
					return decision.result;
				});
			} catch (error) {
				if (ruleFailed !== undefined) throw ruleFailed.error;
				throw error;
			}
		},
		async readFence(key: ClaimKey, token: string | null): Promise<ClaimState> {
			const digest = token === null ? null : sha256(token);
			return use(({ statements }) => stateOf(statements, key, digest, path));
		},
		async peekFence(key: ClaimKey, token: string | null): Promise<ClaimState> {
			const digest = token === null ? null : sha256(token);
			const none: ClaimState = {
				record: null,
				holds: false,
				highWater: null,
				epoch: epochOf(undefined, path),
				heldGeneration: null,
				executions: [],
			};
			return peek(none, CLAIMS_SINCE, (db, version) => {
				const row = db
					.prepare("SELECT * FROM claims WHERE project_uid = ? AND issue_uid = ?")
					.get(key.projectUid, key.issueUid) as ClaimRow | undefined;
				const holds = row !== undefined && digest !== null && sameDigest(row.holder, digest);
				const epochs = version >= EPOCHS_SINCE;
				// Before claim epochs the holders' generations were not kept: a migration takes them from the claims.
				const held =
					digest === null
						? undefined
						: epochs
							? (db
									.prepare(
										"SELECT generation FROM claim_holders WHERE project_uid = ? AND issue_uid = ? AND holder = ?",
									)
									.get(key.projectUid, key.issueUid, digest) as
									| { generation: number | bigint }
									| undefined)
							: holds && row !== undefined
								? { generation: row.generation }
								: undefined;
				return {
					record: row === undefined ? null : claimOf(row, path),
					holds,
					highWater: highWaterIn(db),
					epoch: epochs
						? epochOf(
								db
									.prepare(
										"SELECT epoch, rotated_at, reason, rotated_by FROM claim_epochs WHERE project_uid = ?",
									)
									.get(key.projectUid) as EpochRow | undefined,
								path,
							)
						: epochOf(undefined, path),
					heldGeneration: held === undefined ? null : Number(held.generation),
					executions:
						version >= EXECUTIONS_SINCE
							? (
									db
										.prepare(
											executionsQuery(hasTable(db, "execution_starts"), " AND issue_uid = ?"),
										)
										.all(key.projectUid, key.issueUid) as unknown as ExecutionRow[]
								).map((row) => executionOf(row, path))
							: [],
				};
			});
		},
		async rotateEpoch(projectUid: string, rotation: EpochRotationAsk): Promise<EpochRotation> {
			return use(({ db, statements }) => {
				const removed = rotation.mend === true ? removeRefused(db, projectUid) : [];
				if (removed.length > 0) pastEveryClaim(db, projectUid, rotation);
				const before = epochOf(statements.epoch.get(projectUid) as EpochRow | undefined, path);
				const live = statements.liveInEpoch.get(projectUid, before.epoch, rotation.at) as {
					n: number | bigint;
				};
				statements.rotate.run(projectUid, rotation.at, rotation.reason, rotation.by);
				let kept = 0;
				for (const { issueUid, writeBegan } of rotation.keep ?? []) {
					// Once moved on, a claim is no longer in the epoch before: one named twice counts once.
					const moved = statements.keepClaim.run(
						before.epoch + 1,
						projectUid,
						issueUid,
						before.epoch,
						rotation.at,
						writeBegan,
					);
					kept += Number(moved.changes);
				}
				return {
					epoch: before.epoch + 1,
					ended: Number(live.n) - kept,
					...(rotation.mend === true ? { removed } : {}),
				};
			});
		},
		async touchExecution(uid: string, at: string): Promise<void> {
			await use(({ statements }) => statements.touchExecution.run(at, uid));
		},
		async placeExecution(uid: string, place: ExecutionMachinePlace | null): Promise<void> {
			await use(({ statements }) =>
				statements.placeExecution.run(place?.worktreePath ?? null, place?.commonDir ?? null, uid),
			);
		},
		async readDecisions(key: ClaimKey): Promise<DecisionsRead> {
			return readClaimTables((tables): DecisionsRead => {
				// A file no newer ShipFR has written has no such table, whatever its version; a read never makes it.
				if (tables === null || !hasTable(tables.db, "decisions")) {
					return { kind: "read", decisions: [] };
				}
				const rows = tables.db
					.prepare(
						`SELECT project_uid, uid, issue_uid, id, decision, plan_revision, actor, created_at FROM decisions
							WHERE project_uid = ? AND issue_uid = ? ORDER BY created_at, id`,
					)
					.all(key.projectUid, key.issueUid) as unknown as DecisionRow[];
				return { kind: "read", decisions: rows.map((row) => decisionOf(row, path)) };
			});
		},
		async readControls(key: {
			readonly projectUid: string;
			readonly issueUid?: string;
		}): Promise<ControlsRead> {
			return readClaimTables((tables): ControlsRead => {
				// As for the decisions: a file no newer ShipFR has written has neither table, and a read never makes them.
				if (
					tables === null ||
					!hasTable(tables.db, "controls") ||
					!hasTable(tables.db, "control_answers")
				) {
					return { kind: "read", controls: [], answers: [] };
				}
				const { db } = tables;
				const where = `WHERE project_uid = ?${key.issueUid === undefined ? "" : " AND issue_uid = ?"}`;
				const of = key.issueUid === undefined ? [key.projectUid] : [key.projectUid, key.issueUid];
				const startedAs = hasTable(db, "execution_starts")
					? `(SELECT e.id FROM execution_starts s JOIN executions e ON e.uid = s.uid
						WHERE s.project_uid = controls.project_uid AND s.retry_uid = controls.uid)`
					: "NULL";
				const controls = db
					.prepare(
						`SELECT *, ${startedAs} AS started_as FROM controls ${where} ORDER BY created_at, id`,
					)
					.all(...of) as unknown as ControlTableRow[];
				const answers = db
					.prepare(`SELECT * FROM control_answers ${where} ORDER BY created_at, control_id`)
					.all(...of) as unknown as AnswerTableRow[];
				return {
					kind: "read",
					controls: controls.map((row) => controlOf(row, path)),
					answers: answers.map((row) => answerOf(row, path)),
				};
			});
		},
		async readRunnerCheckins(projectUid: string): Promise<RunnerCheckinsRead> {
			try {
				return await peek<RunnerCheckinsRead>(
					{ kind: "read", checkins: [] },
					CHECKINS_SINCE,
					(db) => ({
						kind: "read",
						checkins: (
							db
								.prepare(
									"SELECT runner, instance, seen_at FROM runner_checkins WHERE project_uid = ? ORDER BY runner, instance",
								)
								.all(projectUid) as unknown as {
								runner: string;
								instance: string;
								seen_at: string;
							}[]
						).map((row) => ({ runner: row.runner, instance: row.instance, seenAt: row.seen_at })),
					}),
				);
			} catch (error) {
				const failure = asPortFailure(error, path);
				return {
					kind: "unavailable",
					message: failure.error.message.replace(/ Nothing was written\.$/, ""),
				};
			}
		},
		async checkInRunner(
			projectUid: string,
			runner: string,
			instance: string,
			at: string,
		): Promise<string | null> {
			return use(({ db }) => {
				const before = db
					.prepare(
						"SELECT seen_at FROM runner_checkins WHERE project_uid = ? AND runner = ? AND instance = ?",
					)
					.get(projectUid, runner, instance) as { seen_at: string } | undefined;
				db.prepare(
					`INSERT INTO runner_checkins (project_uid, runner, instance, seen_at) VALUES (?, ?, ?, ?)
						ON CONFLICT (project_uid, runner, instance) DO UPDATE SET seen_at = excluded.seen_at`,
				).run(projectUid, runner, instance, at);
				return before?.seen_at ?? null;
			});
		},
		schema: RUNTIME_SCHEMA_VERSION,
		async refusedRows(projectUid: string, rows: BackupRowsImport): Promise<readonly RefusedRow[]> {
			const { DatabaseSync } = await import("node:sqlite");
			const db = new DatabaseSync(":memory:");
			try {
				for (const step of MIGRATIONS) db.exec(step);
				db.exec(STARTS_TABLE);
				const refused: RefusedRow[] = [];
				const given = [
					["claim_epochs", rows.claimEpochs],
					["claims", rows.claims],
					["executions", rows.executions],
				] as const;
				for (const [table, each] of given) {
					for (const row of each) {
						try {
							insertRows(db, table, projectUid, [row]);
						} catch (error) {
							const uid = row[UID_OF[table]];
							refused.push({
								table,
								uid: table === "claim_epochs" || typeof uid !== "string" ? null : uid,
								why: reasonOf(error),
							});
						}
					}
				}
				refused.push(
					...refusedIn(db, projectUid).map(({ table, uid, why }) => ({ table, uid, why })),
				);
				return refused;
			} finally {
				db.close();
			}
		},
		async importBackupRows(
			projectUid: string,
			rows: BackupRowsImport,
			rotation: { readonly at: string; readonly by: string },
		): Promise<BackupRowsImported> {
			return use(({ db, statements }) => {
				const has = (table: string): boolean =>
					db.prepare(`SELECT 1 FROM ${table} WHERE project_uid = ? LIMIT 1`).get(projectUid) !==
					undefined;
				// This machine's own history of the project, or an earlier run's import: kept, the backup's not inserted.
				const inserted = !has("claims") && !has("executions") && !has("claim_epochs");
				if (inserted) {
					try {
						insertRows(db, "claim_epochs", projectUid, rows.claimEpochs);
						insertRows(db, "claims", projectUid, rows.claims);
						insertRows(db, "executions", projectUid, rows.executions);
						// Read as any epoch row: one ShipFR didn't write throws here, inside the transaction.
						epochOf(statements.epoch.get(projectUid) as EpochRow | undefined, path);
					} catch (error) {
						throw new PortFailure({
							code: "restore.invalid_backup",
							message: `The backup's runtime rows can't be inserted into ${path} (${reasonOf(error)}), so none were. The files stand; nothing else was changed.`,
							hint: "Restore a backup ShipFR made, or unregister the project and restore without its runtime state.",
							details: {
								reason: "no_manifest",
								problem: "runtime_rows",
								path: "shipfr-backup/runtime.json",
							},
						});
					}
				}
				const before = epochOf(statements.epoch.get(projectUid) as EpochRow | undefined, path);
				const from = pastEveryClaim(db, projectUid, rotation);
				statements.rotate.run(projectUid, rotation.at, "reset", rotation.by);
				return { inserted, epoch: { before: before.epoch, after: from + 1 } };
			});
		},
		async takenExecutions(
			projectUid: string,
			uids: readonly string[],
		): Promise<readonly { readonly uid: string; readonly project_uid: string }[]> {
			if (uids.length === 0) return [];
			const read = await readClaimTables((tables) => {
				if (tables === null || !tables.executions) return [];
				const taken: { uid: string; project_uid: string }[] = [];
				const find = tables.db.prepare(
					"SELECT uid, project_uid FROM executions WHERE uid = ? AND project_uid != ?",
				);
				for (const uid of uids) {
					const row = find.get(uid, projectUid) as { uid: string; project_uid: string } | undefined;
					if (row !== undefined) taken.push({ uid: row.uid, project_uid: row.project_uid });
				}
				return taken;
			});
			// A store that can't be read fails the import itself, with its own error.
			return Array.isArray(read) ? read : [];
		},
		async readBackupRows(projectUid: string): Promise<BackupRowsRead> {
			return readClaimTables((tables): BackupRowsRead => {
				if (tables === null) {
					return {
						kind: "read",
						schema: RUNTIME_SCHEMA_VERSION,
						claimEpochs: [],
						claims: [],
						executions: [],
					};
				}
				// Plain objects, in the table's column order, as runtime.json holds them.
				const rows = (sql: string): BackupRow[] =>
					(tables.db.prepare(sql).all(projectUid) as unknown as BackupRow[]).map((row) => ({
						...row,
					}));
				return {
					kind: "read",
					schema: tables.version,
					claimEpochs: tables.epochs
						? rows("SELECT * FROM claim_epochs WHERE project_uid = ?")
						: [],
					// A holder's digest stays this machine's (ADR 0032): a backup never carries it.
					claims: rows("SELECT * FROM claims WHERE project_uid = ? ORDER BY issue_uid").map(
						({ holder: _holder, ...row }) => row,
					),
					// The work tree and the Git folder are this machine's: never in a backup.
					executions: tables.executions
						? rows("SELECT * FROM executions WHERE project_uid = ? ORDER BY uid").map((row) => ({
								...row,
								worktree_path: null,
								common_dir: null,
							}))
						: [],
				};
			});
		},
		async readExecutions(projectUid: string): Promise<ExecutionsRead> {
			return readClaimTables((tables): ExecutionsRead => {
				const none = { epoch: 1, rotatedAt: null, reason: null, by: null };
				if (tables === null) {
					return {
						kind: "read",
						executions: [],
						claims: new Map(),
						appending: new Map(),
						highWater: null,
						epoch: none,
					};
				}
				// Every claim of the project, ended ones too: an execution's end is read from its claim's.
				const claims = tables.db
					.prepare("SELECT * FROM claims WHERE project_uid = ?")
					.all(projectUid) as unknown as (ClaimRow & { issue_uid: string })[];
				const rows = tables.executions
					? (tables.db
							.prepare(executionsQuery(hasTable(tables.db, "execution_starts")))
							.all(projectUid) as unknown as ExecutionRow[])
					: [];
				return {
					kind: "read",
					executions: rows.map((row) => executionOf(row, path)),
					claims: new Map(claims.map((row) => [row.issue_uid, claimOf(row, path)])),
					appending: appendingIn(tables.db, projectUid),
					highWater: highWaterIn(tables.db),
					epoch: tables.epochs
						? epochOf(
								tables.db
									.prepare(
										"SELECT epoch, rotated_at, reason, rotated_by FROM claim_epochs WHERE project_uid = ?",
									)
									.get(projectUid) as EpochRow | undefined,
								path,
							)
						: none,
				};
			});
		},
		async readClaim(key: ClaimKey, token?: string): Promise<ClaimRead> {
			return readClaimTables((tables) => {
				if (tables === null) {
					return {
						kind: "read",
						record: null,
						highWater: null,
						epoch: 1,
						executions: [],
						appending: new Map(),
					};
				}
				const row = tables.db
					.prepare("SELECT * FROM claims WHERE project_uid = ? AND issue_uid = ?")
					.get(key.projectUid, key.issueUid) as ClaimRow | undefined;
				return {
					kind: "read",
					record: row === undefined ? null : claimOf(row, path),
					highWater: highWaterIn(tables.db),
					epoch: epochIn(tables, key.projectUid, path),
					executions: tables.executions
						? (
								tables.db
									.prepare(
										executionsQuery(hasTable(tables.db, "execution_starts"), " AND issue_uid = ?"),
									)
									.all(key.projectUid, key.issueUid) as unknown as ExecutionRow[]
							).map((row) => executionOf(row, path))
						: [],
					appending: appendingIn(tables.db, key.projectUid),
					// Only a digest of the token is compared, as a claim call compares it.
					...(token === undefined
						? {}
						: { holds: row !== undefined && sameDigest(row.holder, sha256(token)) }),
				};
			});
		},
		async readClaims(projectUid: string): Promise<ClaimsRead> {
			return readClaimTables((tables) => {
				if (tables === null) {
					return { kind: "read", records: new Map(), highWater: null, epoch: 1 };
				}
				// Only held claims can be live; released and revoked rows stay for their generation alone.
				const rows = tables.db
					.prepare("SELECT * FROM claims WHERE project_uid = ? AND state = 'held'")
					.all(projectUid) as unknown as (ClaimRow & { issue_uid: string })[];
				return {
					kind: "read",
					records: new Map(rows.map((row) => [row.issue_uid, claimOf(row, path)])),
					highWater: highWaterIn(tables.db),
					epoch: epochIn(tables, projectUid, path),
				};
			});
		},
		async readAllClaims(projectUids: readonly string[]): Promise<AllClaimsRead> {
			const wanted = new Set(projectUids);
			return readClaimTables((tables) => {
				const projects = new Map<string, { records: Map<string, ClaimRecord>; epoch: number }>();
				for (const uid of wanted) projects.set(uid, { records: new Map(), epoch: 1 });
				if (tables === null) return { kind: "read", projects, highWater: null };
				// In one read transaction, a query each for every project: the epochs, then the held claims (only those
				// can be live); rows of unlisted projects are skipped.
				const epochs = tables.epochs
					? (tables.db
							.prepare(
								"SELECT project_uid, epoch, rotated_at, reason, rotated_by FROM claim_epochs",
							)
							.all() as unknown as (EpochRow & { project_uid: string })[])
					: [];
				for (const row of epochs) {
					const project = projects.get(row.project_uid);
					if (project !== undefined) project.epoch = epochOf(row, path).epoch;
				}
				const rows = tables.db
					.prepare("SELECT * FROM claims WHERE state = 'held'")
					.all() as unknown as (ClaimRow & { project_uid: string; issue_uid: string })[];
				for (const row of rows) {
					projects.get(row.project_uid)?.records.set(row.issue_uid, claimOf(row, path));
				}
				return { kind: "read", projects, highWater: highWaterIn(tables.db) };
			});
		},
		close() {
			reading?.close();
			reading = undefined;
			opened = undefined;
			const closing = opening;
			opening = undefined;
			void closing?.then(
				(open) => open.db.close(),
				() => undefined,
			);
		},
	};
}

/** Opens the file, creating it when missing, checks it is ShipFR's, sound and not newer, and brings its schema up. */
async function openRuntime(dataFolder: string, path: string, busyTimeoutMs: number): Promise<Open> {
	// Loaded here, not at the top: only a write needs SQLite, so read commands never load it.
	const { DatabaseSync } = await import("node:sqlite");
	try {
		makeDataFolderSync(dataFolder);
	} catch (error) {
		throw ioFailure("create the data folder", dataFolder, error);
	}
	try {
		// Created by ShipFR with 0600 before SQLite sees it, so the umask can't widen it; SQLite gives the -wal and
		// -shm files the same mode.
		closeSync(openSync(path, "wx", 0o600));
	} catch (error) {
		if (errorCode(error) !== "EEXIST") throw ioFailure("create", path, error);
	}
	const fileMode = checkFile(path);
	// Processes that open a new file at once race to set it up: switching to WAL can find the file busy without
	// waiting for it, so the whole open is tried again, within the busy timeout, while SQLite says busy.
	const deadline = Date.now() + busyTimeoutMs;
	for (;;) {
		try {
			return openOnce(DatabaseSync, path, busyTimeoutMs, fileMode);
		} catch (error) {
			if (!isBusy(error) || Date.now() >= deadline) throw asPortFailure(error, path);
		}
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

function openOnce(
	Database: typeof DatabaseSync,
	path: string,
	busyTimeoutMs: number,
	fileMode: number,
): Open {
	let db: DatabaseSync | undefined;
	try {
		const handle = new Database(path, { timeout: busyTimeoutMs });
		db = handle;
		// One snapshot: a migration another process commits meanwhile can't make a new file look foreign.
		const { applicationId, version, objects } = snapshot(handle, () => ({
			applicationId: pragma(handle, "application_id"),
			version: pragma(handle, "user_version"),
			objects: Number(
				(handle.prepare("SELECT count(*) AS n FROM sqlite_schema").get() as { n: number }).n,
			),
		}));
		const blank = applicationId === 0 && version === 0 && objects === 0;
		if (applicationId !== APPLICATION_ID && !blank) {
			throw invalid(
				path,
				"foreign",
				`${path} is an SQLite database, but not ShipFR's runtime store, so ShipFR won't use it.`,
			);
		}
		if (version > RUNTIME_SCHEMA_VERSION) {
			throw invalid(
				path,
				"newer_schema",
				`${path} has schema version ${version}, newer than this ShipFR understands (${RUNTIME_SCHEMA_VERSION}), so it is never written.`,
				{ schema_version: version, hint: "Update ShipFR." },
			);
		}
		const check = db.prepare("PRAGMA quick_check").all() as { quick_check: string }[];
		if (check.length !== 1 || check[0]?.quick_check !== "ok") {
			throw invalid(
				path,
				"damaged",
				`${path} is damaged: ${check[0]?.quick_check ?? "no answer"}.`,
			);
		}
		// Only now that the file is known to be ShipFR's: a looser mode is set back to 0600.
		if ((fileMode & 0o077) !== 0) chmodSync(path, 0o600);
		db.exec("PRAGMA journal_mode = WAL");
		db.exec("PRAGMA synchronous = FULL");
		migrate(db);
		db.exec(DECISIONS_TABLE);
		db.exec(CONTROLS_TABLES);
		db.exec(STARTS_TABLE);
		return { db, statements: prepare(db) };
	} catch (error) {
		db?.close();
		throw error;
	}
}

/** Runs `work` in one read transaction, so what it reads is one consistent state. */
function snapshot<T>(db: DatabaseSync, work: () => T): T {
	db.exec("BEGIN");
	try {
		return work();
	} finally {
		if (db.isTransaction) db.exec("COMMIT");
	}
}

/** SQLite said the file is busy or locked by another connection. */
function isBusy(error: unknown): boolean {
	const errcode =
		typeof error === "object" && error !== null && "errcode" in error
			? Number(error.errcode) & 0xff
			: undefined;
	return errcode === SQLITE_BUSY || errcode === SQLITE_LOCKED;
}

/** The file must be a regular file, not a link, that this user can read and write. Returns its mode. */
function checkFile(path: string): number {
	let info: ReturnType<typeof lstatSync>;
	try {
		info = lstatSync(path);
	} catch (error) {
		throw invalid(path, "unreadable", `${path} can't be read: ${reasonOf(error)}.`);
	}
	if (!info.isFile()) {
		throw invalid(
			path,
			"not_a_file",
			`${path} is not a regular file (it is a ${info.isSymbolicLink() ? "symbolic link" : "folder or device"}), so ShipFR won't use it.`,
		);
	}
	try {
		closeSync(openSync(path, "r+"));
	} catch (error) {
		throw invalid(path, "unreadable", `${path} can't be read and written: ${reasonOf(error)}.`);
	}
	return info.mode;
}

function migrate(db: DatabaseSync): void {
	immediate(db, () => {
		// Read again inside the transaction: another process may have brought it up meanwhile.
		const from = pragma(db, "user_version");
		if (from >= RUNTIME_SCHEMA_VERSION) return;
		for (const step of MIGRATIONS.slice(from)) db.exec(step);
		db.exec(`PRAGMA application_id = ${APPLICATION_ID}`);
		db.exec(`PRAGMA user_version = ${RUNTIME_SCHEMA_VERSION}`);
	});
}

function prepare(db: DatabaseSync): Statements {
	return {
		prune: db.prepare("DELETE FROM receipts WHERE created_at < ?"),
		find: db.prepare(
			"SELECT operation, fingerprint, state, receipt, created_at FROM receipts WHERE key = ?",
		),
		insert: db.prepare(
			"INSERT INTO receipts (key, operation, project_uid, fingerprint, state, created_at) VALUES (?, ?, ?, ?, 'pending', ?)",
		),
		// Only the pending row this write took; a row someone removed meanwhile stays removed.
		complete: db.prepare(
			"UPDATE receipts SET state = 'done', receipt = ?, completed_at = ? WHERE key = ? AND state = 'pending'",
		),
		release: db.prepare("DELETE FROM receipts WHERE key = ? AND state = 'pending'"),
		beginWrite: db.prepare(
			`INSERT INTO writes (project_uid, operation, idempotency_key, issue_uid, issue_id, file, expected_revision,
				new_revision, temps, planned, state, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
		),
		deleteWrite: db.prepare("DELETE FROM writes WHERE id = ?"),
		// A review's row is written once: settling a write that already recorded it changes nothing.
		decide: db.prepare(
			`INSERT INTO decisions (project_uid, uid, issue_uid, id, decision, plan_revision, actor, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (project_uid, uid) DO NOTHING`,
		),
		giveControl: db.prepare(
			`INSERT INTO controls (project_uid, uid, issue_uid, execution_uid, id, kind, actor, agent, via, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (project_uid, uid) DO NOTHING`,
		),
		answerControl: db.prepare(
			`INSERT INTO control_answers (project_uid, uid, issue_uid, control_uid, control_id, outcome, runner, actor, agent, via, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (project_uid, uid) DO NOTHING`,
		),
		// The retry the start answers is the one given by now that has its key as ID and no attempt yet: the same issue's
		// first, as two may have one ID.
		recordStart: db.prepare(
			`INSERT INTO execution_starts (project_uid, uid, actor, via, runner, runner_instance, runner_controls,
					dispatch_key, retry_of, retry_uid)
				VALUES (:project, :uid, :actor, :via, :runner, :instance, :controls, :key, :retry_of, (
					SELECT c.uid FROM controls c
						WHERE c.project_uid = :project AND c.id = :key AND c.kind = 'retry' AND NOT EXISTS (
							SELECT 1 FROM execution_starts s WHERE s.project_uid = c.project_uid AND s.retry_uid = c.uid)
						ORDER BY c.issue_uid = :issue DESC, c.created_at DESC LIMIT 1))
				ON CONFLICT (project_uid, uid) DO NOTHING`,
		),
		projectWrites: db.prepare("SELECT * FROM writes WHERE project_uid = ? ORDER BY id"),
		blockWrite: db.prepare(
			"UPDATE writes SET state = 'blocked', current_revision = ?, blocked_at = ? WHERE id = ?",
		),
		dropWrite: db.prepare("DELETE FROM writes WHERE id = ? AND state = 'blocked'"),
		claim: db.prepare("SELECT * FROM claims WHERE project_uid = ? AND issue_uid = ?"),
		highWater: db.prepare("SELECT high_water FROM claim_clock WHERE id = 1"),
		grantClaim: db.prepare(
			`INSERT OR REPLACE INTO claims (project_uid, issue_uid, generation, state, actor, via, holder, lease_ms,
				claimed_at, renewed_at, expires_at, ended_at, ended_by, epoch, agent, session)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		),
		// The holder stays: only a grant sets it.
		updateClaim: db.prepare(
			`UPDATE claims SET generation = ?, state = ?, actor = ?, via = ?, lease_ms = ?, claimed_at = ?,
				renewed_at = ?, expires_at = ?, ended_at = ?, ended_by = ? WHERE project_uid = ? AND issue_uid = ?`,
		),
		endLeases: db.prepare(
			"UPDATE claims SET expires_at = ? WHERE state = 'held' AND expires_at > ?",
		),
		seen: db.prepare(
			`INSERT INTO claim_clock (id, high_water) VALUES (1, ?)
				ON CONFLICT (id) DO UPDATE SET high_water = excluded.high_water`,
		),
		epoch: db.prepare(
			"SELECT epoch, rotated_at, reason, rotated_by FROM claim_epochs WHERE project_uid = ?",
		),
		heldGeneration: db.prepare(
			"SELECT generation FROM claim_holders WHERE project_uid = ? AND issue_uid = ? AND holder = ?",
		),
		recordHolder: db.prepare(
			`INSERT INTO claim_holders (project_uid, issue_uid, holder, generation) VALUES (?, ?, ?, ?)
				ON CONFLICT (project_uid, issue_uid, holder) DO UPDATE SET generation = excluded.generation`,
		),
		liveInEpoch: db.prepare(
			`SELECT count(*) AS n FROM claims
				WHERE project_uid = ? AND state = 'held' AND epoch = ? AND expires_at > ?`,
		),
		// The claim an interrupted write was made under goes along (ADR 0014): one granted since the write began doesn't.
		keepClaim: db.prepare(
			`UPDATE claims SET epoch = ? WHERE project_uid = ? AND issue_uid = ? AND state = 'held' AND epoch = ?
				AND expires_at > ? AND claimed_at <= ?`,
		),
		// Epoch 1 has no row, so the first move on writes 2.
		rotate: db.prepare(
			`INSERT INTO claim_epochs (project_uid, epoch, rotated_at, reason, rotated_by) VALUES (?, 2, ?, ?, ?)
				ON CONFLICT (project_uid) DO UPDATE SET epoch = epoch + 1, rotated_at = excluded.rotated_at,
				reason = excluded.reason, rotated_by = excluded.rotated_by`,
		),
		executions: db.prepare(executionsQuery(true, " AND issue_uid = ?")),
		startExecution: db.prepare(
			`INSERT INTO executions (uid, project_uid, issue_uid, id, file, generation, agent, session, started_at,
				last_seen_at, worktree_path, common_dir) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		),
		// An end is recorded once: the first one stands.
		endExecution: db.prepare(
			"UPDATE executions SET ended_at = ?, outcome = ? WHERE uid = ? AND ended_at IS NULL",
		),
		touchExecution: db.prepare(
			"UPDATE executions SET last_seen_at = ? WHERE uid = ? AND ended_at IS NULL",
		),
		// A resume moves a live execution to the claim's next generation and the session that took it (ADR 0014).
		resumeExecution: db.prepare(
			`UPDATE executions SET generation = ?, agent = ?, session = ?, last_seen_at = ?
				WHERE uid = ? AND ended_at IS NULL`,
		),
		// Where a live execution works on this machine (ADR 0030); an ended one keeps where it last was.
		placeExecution: db.prepare(
			"UPDATE executions SET worktree_path = ?, common_dir = ? WHERE uid = ? AND ended_at IS NULL",
		),
	};
}

/**
 * Every operation a journal entry may name: a record over the whole `KeyedOperation` union, so an operation core adds
 * can't be missing here (an entry naming one would read as damaged, and block every write until it was moved aside).
 */
const OPERATION_NAMES: Readonly<Record<KeyedOperation, true>> = {
	"issue.create": true,
	"issue.edit": true,
	"issue.rank": true,
	"doc.mount": true,
	"doc.unmount": true,
	"doc.create": true,
	"doc.update": true,
	"doc.append": true,
	"doc.rename": true,
	"workflow.use": true,
	"project.bind": true,
	"project.unbind": true,
	"execution.start": true,
	"execution.append": true,
	"issue.submit": true,
	"milestone.create": true,
	"milestone.edit": true,
	"milestone.rank": true,
	"epic.create": true,
	"epic.edit": true,
	"cycle.create": true,
	"cycle.edit": true,
	"release.create": true,
	"release.edit": true,
	"view.save": true,
	"view.edit": true,
	"view.remove": true,
	"evidence.remove": true,
	"execution.remove": true,
	"comment.add": true,
	"git_link.add": true,
	"review.add": true,
	"evidence.add": true,
	"request.ask": true,
	"request.resolve": true,
	"control.create": true,
	"control.ack": true,
	"project.upgrade": true,
	"project.fork": true,
	"cycle.move-unfinished": true,
	"import.backlog": true,
	"import.bundle": true,
	"import.config": true,
	"import.init": true,
	"issue.next": true,
	"workflow.create": true,
};
const OPERATIONS: ReadonlySet<string> = new Set(Object.keys(OPERATION_NAMES));

/** A journal row as core sees it; a row ShipFR could not have written means the file is damaged. */
function writeOf(row: WriteRow, path: string): InterruptedWrite {
	let temps: unknown;
	let planned: unknown = null;
	try {
		temps = JSON.parse(row.temps);
		if (row.planned !== null) planned = JSON.parse(row.planned);
	} catch {
		throw invalid(path, "damaged", `${path} holds a write journal entry that isn't valid JSON.`);
	}
	const state = row.state === "blocked" ? "blocked" : "open";
	if (
		!OPERATIONS.has(row.operation) ||
		!Array.isArray(temps) ||
		!temps.every((temp) => typeof temp === "string")
	) {
		throw invalid(path, "damaged", `${path} holds a write journal entry ShipFR didn't write.`);
	}
	return {
		id: String(row.id),
		projectUid: row.project_uid,
		operation: row.operation as KeyedOperation,
		key: row.idempotency_key,
		issueUid: row.issue_uid,
		issueId: row.issue_id,
		file: row.file,
		expectedRevision: row.expected_revision,
		newRevision: row.new_revision,
		temps: temps as string[],
		planned,
		startedAt: row.started_at,
		state,
		currentRevision: row.current_revision,
		blockedAt: row.blocked_at,
	};
}

const DECISIONS: ReadonlySet<string> = new Set<RecordedDecision>([
	"approved",
	"changes_requested",
	"reopened",
]);

/** A decision row as core sees it; a row ShipFR could not have written means the file is damaged. */
function decisionOf(row: DecisionRow, path: string): DecisionRecord {
	if (!DECISIONS.has(row.decision)) {
		throw invalid(path, "damaged", `${path} holds a decision ShipFR didn't write.`);
	}
	return {
		projectUid: row.project_uid,
		uid: row.uid,
		issueUid: row.issue_uid,
		id: row.id,
		decision: row.decision as RecordedDecision,
		planRevision: row.plan_revision,
		actor: row.actor,
		createdAt: row.created_at,
	};
}

/** Keeps what a landed write says of a control (ADR 0030); settling one already recorded changes nothing. */
function recordControl(statements: Statements, written: ControlWritten): void {
	if (written.kind === "control") {
		const row = written.control;
		statements.giveControl.run(
			row.projectUid,
			row.uid,
			row.issueUid,
			row.executionUid,
			row.id,
			row.kind,
			row.actor,
			row.agent,
			row.via,
			row.createdAt,
		);
		return;
	}
	const row = written.answer;
	statements.answerControl.run(
		row.projectUid,
		row.uid,
		row.issueUid,
		row.controlUid,
		row.controlId,
		row.outcome,
		row.runner,
		row.actor,
		row.agent,
		row.via,
		row.createdAt,
	);
}

/** What an attempt whose file is in place was started with, once: settling a write that recorded it changes nothing. */
function recordStart(statements: Statements, row: StartWritten): void {
	statements.recordStart.run({
		project: row.projectUid,
		uid: row.uid,
		issue: row.issueUid,
		actor: row.actor,
		via: row.via,
		runner: row.runner?.name ?? null,
		instance: row.runner?.instance ?? null,
		controls: row.runner === null ? null : row.runner.controls.join(" "),
		key: row.dispatchKey,
		retry_of: row.retryOf,
	});
}

/** A control's row as core sees it; one ShipFR could not have written means the file is damaged. */
function controlOf(row: ControlTableRow, path: string): ControlRead {
	const kind = CONTROL_KINDS.find((one) => one === row.kind);
	if (kind === undefined) {
		throw invalid(path, "damaged", `${path} holds a control ShipFR didn't write.`);
	}
	return {
		projectUid: row.project_uid,
		uid: row.uid,
		issueUid: row.issue_uid,
		executionUid: row.execution_uid,
		id: row.id,
		kind,
		actor: row.actor,
		agent: row.agent,
		via: row.via,
		createdAt: row.created_at,
		startedAs: row.started_as,
	};
}

/** An answer's row as core sees it, as `controlOf`. */
function answerOf(row: AnswerTableRow, path: string): ControlAnswerRow {
	const outcome = CONTROL_OUTCOMES.find((one) => one === row.outcome);
	if (outcome === undefined) {
		throw invalid(path, "damaged", `${path} holds a control's answer ShipFR didn't write.`);
	}
	return {
		projectUid: row.project_uid,
		uid: row.uid,
		issueUid: row.issue_uid,
		controlUid: row.control_uid,
		controlId: row.control_id,
		outcome,
		runner: row.runner,
		actor: row.actor,
		agent: row.agent,
		via: row.via,
		createdAt: row.created_at,
	};
}

/** Whether the open file has this table. */
function hasTable(db: DatabaseSync, name: string): boolean {
	return (
		db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name) !==
		undefined
	);
}

const CLAIM_STATES: ReadonlySet<string> = new Set(["held", "released", "revoked"]);

/** A claim row as core sees it, without its holder; a row ShipFR could not have written means the file is damaged. */
function claimOf(row: ClaimRow, path: string): ClaimRecord {
	if (!CLAIM_STATES.has(row.state)) {
		throw invalid(path, "damaged", `${path} holds a claim ShipFR didn't write.`);
	}
	return {
		generation: Number(row.generation),
		epoch: row.epoch === undefined ? 1 : Number(row.epoch),
		state: row.state as ClaimRecord["state"],
		actor: row.actor,
		via: row.via,
		agent: row.agent ?? null,
		session: row.session ?? null,
		leaseMs: Number(row.lease_ms),
		claimedAt: row.claimed_at,
		renewedAt: row.renewed_at,
		expiresAt: row.expires_at,
		endedAt: row.ended_at,
		endedBy: row.ended_by,
	};
}

/** What a claim call or a fenced edit decides by, inside the caller's transaction. */
function stateOf(
	statements: Statements,
	key: ClaimKey,
	digest: string | null,
	path: string,
): ClaimState {
	const row = statements.claim.get(key.projectUid, key.issueUid) as ClaimRow | undefined;
	const clock = statements.highWater.get() as { high_water: string } | undefined;
	const held =
		digest === null
			? undefined
			: (statements.heldGeneration.get(key.projectUid, key.issueUid, digest) as
					| { generation: number | bigint }
					| undefined);
	return {
		record: row === undefined ? null : claimOf(row, path),
		holds: row !== undefined && digest !== null && sameDigest(row.holder, digest),
		highWater: clock?.high_water ?? null,
		epoch: epochOf(statements.epoch.get(key.projectUid) as EpochRow | undefined, path),
		heldGeneration: held === undefined ? null : Number(held.generation),
		executions: (
			statements.executions.all(key.projectUid, key.issueUid) as unknown as ExecutionRow[]
		).map((row) => executionOf(row, path)),
	};
}

const OUTCOMES: ReadonlySet<string> = new Set(EXECUTION_OUTCOMES);

/** The column that names a row of each table. */
const UID_OF = { claim_epochs: "project_uid", claims: "issue_uid", executions: "uid" } as const;

/** The columns that count, and the most one may hold: a later claim or reset counts on from it, exactly. */
const COUNTERS: ReadonlySet<string> = new Set(["epoch", "generation", "lease_ms"]);
const COUNTER_MAX = 2 ** 52;

/**
 * The claim, epoch and execution rows of the open database that `epochOf`, `claimOf` and `executionOf` refuse, or whose
 * counter isn't a whole number from 1 to `COUNTER_MAX`; of one project, or of every one.
 */
function refusedIn(
	db: DatabaseSync,
	projectUid: string | null,
): (RefusedRow & { readonly rowid: bigint; readonly projectUid: string })[] {
	const readers = {
		claim_epochs: (row: unknown) => epochOf(row as EpochRow, RUNTIME_FILE),
		claims: (row: unknown) => claimOf(row as ClaimRow, RUNTIME_FILE),
		executions: (row: unknown) => executionOf(row as ExecutionRow, RUNTIME_FILE),
	};
	/** The one word each reader checks against ShipFR's own list. */
	const word = { claim_epochs: "reason", claims: "state", executions: "outcome" } as const;
	return (["claim_epochs", "claims", "executions"] as const).flatMap((table) => {
		if (!hasTable(db, table)) return [];
		const all = db.prepare(
			`SELECT rowid AS shipfr_rowid, * FROM ${table}${projectUid === null ? "" : " WHERE project_uid = ?"}`,
		);
		// A number past what JavaScript holds makes a plain read throw for every row.
		all.setReadBigInts(true);
		const rows = (projectUid === null ? all.all() : all.all(projectUid)) as unknown as Record<
			string,
			string | bigint | null
		>[];
		return rows.flatMap(({ shipfr_rowid: rowid, ...row }) => {
			const counter = Object.entries(row).find(
				([name, value]) =>
					COUNTERS.has(name) &&
					(typeof value !== "bigint" || value < 1n || value > BigInt(COUNTER_MAX)),
			);
			let why = counter === undefined ? null : `its ${counter[0]} is ${String(counter[1])}`;
			if (why === null) {
				try {
					readers[table](row);
				} catch {
					why = `its ${word[table]} is ${JSON.stringify(row[word[table]])}`;
				}
			}
			return why === null
				? []
				: [
						{
							table,
							uid: table === "claim_epochs" ? null : String(row[UID_OF[table]]),
							why,
							rowid: rowid as bigint,
							projectUid: String(row.project_uid),
						},
					];
		});
	});
}

const PROJECT_UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * A failure that a row `refusedIn` names explains, told by that row and the command that takes it out; any other
 * failure as it is.
 */
function namingRows(failure: PortFailure, db: DatabaseSync | undefined, path: string): PortFailure {
	if (db === undefined || failure.error.code !== "store.runtime_invalid") return failure;
	let rows: ReturnType<typeof refusedIn>;
	try {
		rows = refusedIn(db, null).filter((row) => PROJECT_UID.test(row.projectUid));
	} catch {
		return failure;
	}
	if (rows.length === 0) return failure;
	const projects = [...new Set(rows.map((row) => row.projectUid))];
	const named = rows
		.slice(0, 3)
		.map((row) => `${rowName(row)} of project ${row.projectUid} (${row.why})`);
	const more = rows.length > named.length ? ` and ${rows.length - named.length} more` : "";
	return invalid(
		path,
		"damaged",
		`${path} holds what ShipFR never wrote and can't read: ${named.join(", ")}${more}.`,
		{
			hint: `Run ${projects.map((uid) => `\`shipfr project reset-claims --project ${uid}\``).join(" and ")}: it takes ${rows.length === 1 ? "that" : "them"} out, says what it took, and ends the project's claims.`,
		},
	);
}

function rowName({ table, uid }: RefusedRow): string {
	return table === "claim_epochs"
		? "the claim epoch"
		: `${table === "claims" ? "the claim of issue" : "the attempt"} ${uid ?? ""}`;
}

/** Takes the project's rows `refusedIn` names out, and says what each was. Its reviews, controls and starts stay. */
function removeRefused(db: DatabaseSync, projectUid: string): RemovedRow[] {
	const started = hasTable(db, "execution_starts");
	return refusedIn(db, projectUid).map(({ rowid, projectUid: _project, ...row }) => {
		let known: Pick<RemovedRow, "id" | "file" | "dispatchKey"> = {};
		if (row.table === "executions") {
			const { id, file, key } = db
				.prepare(
					started
						? `SELECT e.id, e.file, s.dispatch_key AS key FROM executions e
							LEFT JOIN execution_starts s ON s.project_uid = e.project_uid AND s.uid = e.uid WHERE e.rowid = ?`
						: "SELECT id, file, NULL AS key FROM executions WHERE rowid = ?",
				)
				.get(rowid) as { id: string; file: string; key: string | null };
			known = { id, file, ...(key === null ? {} : { dispatchKey: key }) };
		}
		db.prepare(`DELETE FROM ${row.table} WHERE rowid = ?`).run(rowid);
		// The issue's generation starts again, so what an earlier holder was granted no longer compares with it.
		if (row.table === "claims") {
			db.prepare("DELETE FROM claim_holders WHERE project_uid = ? AND issue_uid = ?").run(
				projectUid,
				row.uid,
			);
		}
		return { ...row, ...known };
	});
}

/** Brings the project's epoch up to its claims' highest, so none is live once it moves on; answers the epoch. */
function pastEveryClaim(
	db: DatabaseSync,
	projectUid: string,
	rotation: { readonly at: string; readonly by: string | null },
): number {
	const one = (sql: string): number =>
		Number((db.prepare(sql).get(projectUid) as { epoch: number | null } | undefined)?.epoch ?? 1);
	const before = one("SELECT epoch FROM claim_epochs WHERE project_uid = ?");
	const highest = one("SELECT MAX(epoch) AS epoch FROM claims WHERE project_uid = ?");
	if (highest <= before) return before;
	db.prepare(
		`INSERT INTO claim_epochs (project_uid, epoch, rotated_at, reason, rotated_by) VALUES (?, ?, ?, 'reset', ?)
			ON CONFLICT (project_uid) DO UPDATE SET epoch = excluded.epoch`,
	).run(projectUid, highest, rotation.at, rotation.by);
	return highest;
}

/** An execution row as core sees it; a row ShipFR could not have written means the file is damaged. */
function executionOf(row: ExecutionRow, path: string): ExecutionRecord {
	if (row.outcome !== null && !OUTCOMES.has(row.outcome)) {
		throw invalid(path, "damaged", `${path} holds an execution ShipFR didn't write.`);
	}
	return {
		uid: row.uid,
		issueUid: row.issue_uid,
		id: row.id,
		file: row.file,
		generation: Number(row.generation),
		agent: row.agent,
		session: row.session,
		startedAt: row.started_at,
		lastSeenAt: row.last_seen_at,
		endedAt: row.ended_at,
		outcome: row.outcome as ExecutionRecord["outcome"],
		worktreePath: row.worktree_path ?? null,
		commonDir: row.common_dir ?? null,
		...(row.start_actor == null || row.start_via == null
			? {}
			: { started: startOf(row, row.start_actor, row.start_via) }),
	};
}

function startOf(row: ExecutionRow, actor: string, via: string): ExecutionStartRecord {
	const listed = (row.runner_controls ?? "").split(" ");
	return {
		actor,
		via,
		runner:
			row.runner == null
				? null
				: {
						name: row.runner,
						instance: row.runner_instance ?? null,
						controls: EXECUTION_CONTROLS.filter((control) => listed.includes(control)),
					},
		dispatchKey: row.dispatch_key ?? null,
		retryOf: row.retry_of ?? null,
	};
}

const EPOCH_REASONS: ReadonlySet<string> = new Set<EpochReason>(["recovery", "reset"]);

/** A project's claim epoch: 1 with no row; a row ShipFR could not have written means the file is damaged. */
function epochOf(row: EpochRow | undefined, path: string): ClaimEpoch {
	if (row === undefined) return { epoch: 1, rotatedAt: null, reason: null, by: null };
	if (!EPOCH_REASONS.has(row.reason)) {
		throw invalid(path, "damaged", `${path} holds a claim epoch ShipFR didn't write.`);
	}
	return {
		epoch: Number(row.epoch),
		rotatedAt: row.rotated_at,
		reason: row.reason as EpochReason,
		by: row.rotated_by,
	};
}

/** One issue's claim, the latest time seen and the project's epoch, read in one snapshot. */
/** The claim tables of an open file, and whether it has claim epochs (schema v4) and executions (v5). */
interface ClaimTables {
	readonly db: DatabaseSync;
	readonly epochs: boolean;
	readonly executions: boolean;
	/** The file's `user_version`. */
	readonly version: number;
}

interface Unavailable {
	readonly kind: "unavailable";
	readonly message: string;
}

/** Runs `read` in one transaction, so the claims, the clock and the epoch it reads agree. */
function inReadTransaction<T>(db: DatabaseSync, read: () => T): T {
	db.exec("BEGIN");
	try {
		return read();
	} finally {
		if (db.isTransaction) db.exec("COMMIT");
	}
}

function highWaterIn(db: DatabaseSync): string | null {
	const row = db.prepare("SELECT high_water FROM claim_clock WHERE id = 1").get() as
		| { high_water: string }
		| undefined;
	return row?.high_water ?? null;
}

/** A project's current claim epoch; 1 in a file from before epochs. */
function epochIn(tables: ClaimTables, projectUid: string, path: string): number {
	if (!tables.epochs) return 1;
	const row = tables.db
		.prepare("SELECT epoch, rotated_at, reason, rotated_by FROM claim_epochs WHERE project_uid = ?")
		.get(projectUid) as EpochRow | undefined;
	return epochOf(row, path).epoch;
}

/** The project's open appends to execution files (ADR 0014): file name to the revision the write puts in place. */
function appendingIn(db: DatabaseSync, projectUid: string): Map<string, string> {
	const rows = db
		.prepare(
			`SELECT file, new_revision FROM writes
				WHERE project_uid = ? AND state = 'open' AND operation = 'execution.append' ORDER BY id`,
		)
		.all(projectUid) as { file: string; new_revision: string }[];
	return new Map(rows.map((row) => [row.file, row.new_revision]));
}

/** Opens an existing file for reading only. SQLite may add its `-wal` and `-shm` files beside it; the file stays. */
async function openReadOnly(path: string, busyTimeoutMs: number): Promise<DatabaseSync> {
	const { DatabaseSync } = await import("node:sqlite");
	const info = lstatSync(path);
	if (!info.isFile()) {
		throw invalid(path, "not_a_file", `${path} is not a regular file, so ShipFR won't use it.`);
	}
	return new DatabaseSync(path, { readOnly: true, timeout: busyTimeoutMs });
}

function exists(path: string): boolean {
	try {
		lstatSync(path);
		return true;
	} catch (error) {
		if (errorCode(error) === "ENOENT") return false;
		throw error;
	}
}

function unavailable(message: string): Unavailable {
	return { kind: "unavailable", message };
}

function sha256(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

function sameDigest(stored: string, given: string): boolean {
	const a = Buffer.from(stored, "utf8");
	const b = Buffer.from(given, "utf8");
	return a.length === b.length && timingSafeEqual(a, b);
}

function immediate<T>(db: DatabaseSync, work: () => T): T {
	db.exec("BEGIN IMMEDIATE");
	try {
		const result = work();
		db.exec("COMMIT");
		return result;
	} catch (error) {
		if (db.isTransaction) db.exec("ROLLBACK");
		throw error;
	}
}

function pragma(db: DatabaseSync, name: "application_id" | "user_version"): number {
	const row = db.prepare(`PRAGMA ${name}`).get() as Record<string, number | bigint>;
	return Number(row[name]);
}

function parseReceipt(json: string, path: string): Receipt {
	try {
		return JSON.parse(json) as Receipt;
	} catch {
		throw invalid(path, "damaged", `${path} holds a receipt that isn't valid JSON.`);
	}
}

/** SQLite's primary result codes that say what is wrong with the file. */
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const SQLITE_READONLY = 8;
const SQLITE_CORRUPT = 11;
const SQLITE_CANTOPEN = 14;
const SQLITE_NOTADB = 26;

/** An SQLite error as the typed failure it means; a `PortFailure` is passed through. */
/**
 * Inserts a backup's rows of one project into a table as read (ADR 0032): only the columns the table has at this
 * schema, each row's `project_uid` the project's. A value the table refuses (its type, a CHECK) throws.
 */
function insertRows(
	db: DatabaseSync,
	table: "claim_epochs" | "claims" | "executions",
	projectUid: string,
	rows: readonly BackupRow[],
): void {
	const columns = new Set(
		(db.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[]).map(
			(column) => column.name,
		),
	);
	// This machine's values in place of the backup's: a holder's digest never travels, and a machine path is never
	// another machine's (ADR 0032).
	const own: Readonly<Record<string, string | null>> =
		table === "claims"
			? { holder: "" }
			: table === "executions"
				? { worktree_path: null, common_dir: null }
				: {};
	for (const row of rows) {
		const names = [
			...Object.keys(row).filter(
				(name) => columns.has(name) && name !== "project_uid" && !(name in own),
			),
			...Object.keys(own).filter((name) => columns.has(name)),
		];
		const values = names.map((name) => (name in own ? (own[name] ?? null) : (row[name] ?? null)));
		db.prepare(
			`INSERT INTO ${table} (project_uid${names.map((name) => `, "${name}"`).join("")}) VALUES (?${names.map(() => ", ?").join("")})`,
		).run(projectUid, ...values);
	}
}

function asPortFailure(error: unknown, path: string): PortFailure {
	if (error instanceof PortFailure) return error;
	const errcode =
		typeof error === "object" && error !== null && "errcode" in error
			? Number(error.errcode) & 0xff
			: undefined;
	const reason = reasonOf(error);
	switch (errcode) {
		case SQLITE_BUSY:
		case SQLITE_LOCKED:
			return new PortFailure({
				code: "store.locked",
				message: `${path} is busy: another ShipFR process held it too long (${reason}).`,
				hint: "Try again in a moment.",
				details: { path },
			});
		case SQLITE_NOTADB:
			return invalid(path, "not_a_database", `${path} is not an SQLite database (${reason}).`);
		case SQLITE_CORRUPT:
			return invalid(path, "damaged", `${path} is damaged (${reason}).`);
		case SQLITE_CANTOPEN:
		case SQLITE_READONLY:
			return invalid(path, "unreadable", `${path} can't be opened for writing (${reason}).`);
		default:
			return invalid(path, "unreadable", `${path} can't be used (${reason}).`);
	}
}

function invalid(
	path: string,
	reason: InvalidReason,
	message: string,
	extra: { readonly schema_version?: number; readonly hint?: string } = {},
): PortFailure {
	return new PortFailure({
		code: "store.runtime_invalid",
		message: `${message} Nothing was written.`,
		hint:
			extra.hint ??
			"ShipFR never recreates it, and writes to issues wait for it. Restore it from a backup, or move it aside to start with no receipts and no record of interrupted writes; reading still works.",
		details: {
			path,
			reason,
			...(extra.schema_version === undefined ? {} : { schema_version: extra.schema_version }),
		},
	});
}

function reasonOf(error: unknown): string {
	const code = errorCode(error);
	const message = error instanceof Error ? error.message : String(error);
	return code === undefined || message.includes(code) ? message : `${code}: ${message}`;
}
