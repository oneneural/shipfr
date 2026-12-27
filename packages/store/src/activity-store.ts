import { chmodSync, closeSync, lstatSync, openSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
	ACTIVITY_KINDS,
	ACTIVITY_MAX_ENTRIES,
	ACTIVITY_RETENTION_DAYS,
	type ActivityKind,
	type ChangeOrigin,
	type EvidenceOutcome,
	type EvidenceProvenance,
	type ReviewDecision,
} from "@shipfr/contracts";
import type {
	ActivityQuery,
	ActivityRead,
	ActivityRecord,
	ActivityRecorded,
	ActivityStore,
} from "@shipfr/core";
import { errorCode } from "./io-failure.ts";
import { makeDataFolderSync } from "./windows-acl.ts";

/** The activity log's file in the data folder (ADR 0024). */
export const ACTIVITY_FILE = "activity.sqlite";

/** "SHPA": ShipFR's activity log. */
const APPLICATION_ID = 0x53485041;

/** One step per schema version; a step already shipped never changes. */
const MIGRATIONS: readonly string[] = [
	`CREATE TABLE activity (
		seq INTEGER PRIMARY KEY AUTOINCREMENT,
		at TEXT NOT NULL,
		at_ms INTEGER NOT NULL,
		project_uid TEXT NOT NULL,
		project_key TEXT,
		kind TEXT NOT NULL,
		origin TEXT NOT NULL,
		actor TEXT,
		actor_folded TEXT,
		agent TEXT,
		agent_folded TEXT,
		issue_uid TEXT,
		issue_id TEXT,
		issue_file TEXT,
		document_path TEXT,
		document_mount TEXT,
		document_previous TEXT,
		comment_id TEXT,
		execution_id TEXT,
		execution_outcome TEXT,
		fields TEXT,
		move_from TEXT,
		move_to TEXT
	);
	CREATE INDEX activity_project ON activity (project_uid, seq);
	CREATE INDEX activity_actor ON activity (actor_folded, seq);
	CREATE INDEX activity_agent ON activity (agent_folded, seq);
	CREATE INDEX activity_at ON activity (at_ms);`,
	// 2: the Git link a `git_link.added` entry is about (ADR 0028), as JSON: its ID, kind and target.
	"ALTER TABLE activity ADD COLUMN git_link TEXT;",
	// 3: a review's entry (ADR 0026): its ID, and its decision for `review.added`.
	`ALTER TABLE activity ADD COLUMN review_id TEXT;
	ALTER TABLE activity ADD COLUMN review_decision TEXT;`,
	// 4: the evidence an `evidence.*` entry is about (ADR 0026), as JSON: its ID, outcome, provenance and criteria.
	"ALTER TABLE activity ADD COLUMN evidence TEXT;",
	// 5: the override an `issue.moved` was made by (ADR 0026), as JSON: its reason and the review that records it.
	"ALTER TABLE activity ADD COLUMN move_override TEXT;",
	// 6: the write added a secret because it said `allow_secret` (ADR 0033): 1, else 0.
	"ALTER TABLE activity ADD COLUMN allow_secret INTEGER NOT NULL DEFAULT 0;",
	// 7: where the change was made, when its write said (SHIP-427): `web`.
	"ALTER TABLE activity ADD COLUMN via TEXT;",
];

export const ACTIVITY_SCHEMA_VERSION = MIGRATIONS.length;

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long an entry is kept by default: 90 days (ADR 0024); `retention.activity_days` chooses another (ADR 0033). */
export const ACTIVITY_RETENTION_MS = ACTIVITY_RETENTION_DAYS * DAY_MS;

/** How often a process prunes, at most, as it records: once an hour by the entries' own times. */
const PRUNE_EVERY_MS = 60 * 60 * 1000;

export interface ActivityStoreOptions {
	readonly retentionMs?: number;
	readonly maxEntries?: number;
	/**
	 * The retention chosen in `config.json` (ADR 0033), asked as each entry is recorded: entries older than `days` and
	 * beyond `entries` are pruned. Over `retentionMs` and `maxEntries`; none: those, or the defaults.
	 */
	readonly retention?: () => { readonly days: number; readonly entries: number };
	readonly busyTimeoutMs?: number;
	/** Tests: prune at every record. */
	readonly pruneEveryMs?: number;
}

export interface FileActivityStore extends ActivityStore {
	close(): void;
}

/** Why the file can't be used; the file is left exactly as it was. */
type Refusal = {
	readonly reason:
		| "unreadable"
		| "not_a_file"
		| "not_a_database"
		| "foreign"
		| "newer_schema"
		| "damaged"
		| "busy";
	readonly message: string;
};

class Refused extends Error {
	readonly refusal: Refusal;
	constructor(refusal: Refusal) {
		super(refusal.message);
		this.refusal = refusal;
	}
}

interface Row {
	readonly seq: number | bigint;
	readonly at: string;
	readonly project_uid: string;
	readonly project_key: string | null;
	readonly kind: string;
	readonly origin: string;
	readonly actor: string | null;
	readonly agent: string | null;
	readonly issue_uid: string | null;
	readonly issue_id: string | null;
	readonly issue_file: string | null;
	readonly document_path: string | null;
	readonly document_mount: string | null;
	readonly document_previous: string | null;
	readonly comment_id: string | null;
	/** Absent from a log of schema version 1, read before a write migrates it. */
	readonly git_link?: string | null;
	/** Absent from a log of schema version 1 or 2, read before a write migrates it. */
	readonly review_id?: string | null;
	readonly review_decision?: string | null;
	/** Absent from a log of schema version 1 to 3, read before a write migrates it. */
	readonly evidence?: string | null;
	readonly move_override?: string | null;
	/** Absent from a log of schema version 1 to 5, read before a write migrates it. */
	readonly allow_secret?: number | bigint | null;
	/** Absent from a log of schema version 1 to 6, read before a write migrates it. */
	readonly via?: string | null;
	readonly execution_id: string | null;
	readonly execution_outcome: string | null;
	readonly fields: string | null;
	readonly move_from: string | null;
	readonly move_to: string | null;
}

/**
 * The activity log, `activity.sqlite` in the data folder (ADR 0024): SQLite in WAL mode, mode 0600, opened by the
 * first entry recorded. Recording is synchronous and never throws: a file that isn't ShipFR's current log, or one
 * that is damaged or busy, skips the entry and is left as it was; once a check fails, the file is checked again only
 * when its stats change. A read never creates, migrates or writes the file.
 */
export function createFileActivityStore(
	dataFolder: string,
	options: ActivityStoreOptions = {},
): FileActivityStore {
	const path = join(dataFolder, ACTIVITY_FILE);
	const fixedMs = options.retentionMs ?? ACTIVITY_RETENTION_MS;
	const fixedEntries = options.maxEntries ?? ACTIVITY_MAX_ENTRIES;
	/** The chosen days and entries, or the fixed ones when none is chosen or it can't be read (a bad config.json). */
	const keep = (): { readonly ms: number; readonly entries: number } => {
		if (options.retention === undefined) return { ms: fixedMs, entries: fixedEntries };
		try {
			const { days, entries } = options.retention();
			// 0 days is recording off: nothing is recorded, so nothing is pruned on its account.
			return { ms: days > 0 ? days * DAY_MS : fixedMs, entries };
		} catch {
			return { ms: fixedMs, entries: fixedEntries };
		}
	};
	const busyTimeoutMs = options.busyTimeoutMs ?? 5000;
	const pruneEveryMs = options.pruneEveryMs ?? PRUNE_EVERY_MS;
	let writable: DatabaseSync | undefined;
	let reading: DatabaseSync | undefined;
	/** The last refusal and the file's stats then: the file is tried again once they differ. */
	let refused: { readonly refusal: Refusal; readonly stats: string } | undefined;
	let prunedAt: number | undefined;
	/** The values the last prune used: a change (a lowered setting) prunes at the next record. */
	let prunedBy: string | undefined;

	const openWritable = (): DatabaseSync => {
		if (writable !== undefined) return writable;
		if (refused !== undefined && refused.stats === statsOf(path))
			throw new Refused(refused.refusal);
		try {
			writable = openForWriting(dataFolder, path, busyTimeoutMs);
			refused = undefined;
			reading?.close();
			reading = undefined;
			return writable;
		} catch (error) {
			const refusal = refusalOf(error, path);
			// A busy file is tried again at the next entry; anything else waits for the file to change.
			if (refusal.reason !== "busy") refused = { refusal, stats: statsOf(path) };
			throw new Refused(refusal);
		}
	};

	const prune = (db: DatabaseSync, nowMs: number): void => {
		const { ms, entries } = keep();
		const by = `${ms}:${entries}`;
		if (
			prunedBy === by &&
			prunedAt !== undefined &&
			nowMs - prunedAt < pruneEveryMs &&
			nowMs >= prunedAt
		)
			return;
		prunedAt = nowMs;
		prunedBy = by;
		db.prepare("DELETE FROM activity WHERE at_ms < ?").run(nowMs - ms);
		db.prepare(
			"DELETE FROM activity WHERE seq <= (SELECT seq FROM activity ORDER BY seq DESC LIMIT 1 OFFSET ?)",
		).run(entries);
	};

	return {
		record(record: ActivityRecord): ActivityRecorded {
			try {
				const db = openWritable();
				const atMs = Date.parse(record.at);
				db.prepare(
					`INSERT INTO activity (at, at_ms, project_uid, project_key, kind, origin, actor, actor_folded, agent,
						agent_folded, issue_uid, issue_id, issue_file, document_path, document_mount, document_previous,
						comment_id, execution_id, execution_outcome, fields, move_from, move_to, git_link, review_id, review_decision,
						evidence, move_override, allow_secret, via)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				).run(
					record.at,
					Number.isFinite(atMs) ? atMs : 0,
					record.project.uid,
					record.project.key,
					record.kind,
					record.origin,
					record.actor,
					fold(record.actor),
					record.agent,
					fold(record.agent),
					record.issue?.uid ?? null,
					record.issue?.id ?? null,
					record.issue?.file ?? null,
					record.document?.path ?? null,
					record.document?.mount ?? null,
					record.document?.previous_path ?? null,
					record.comment?.id ?? null,
					record.execution?.id ?? null,
					record.execution?.outcome ?? null,
					record.fields === null ? null : JSON.stringify(record.fields),
					record.move?.from ?? null,
					record.move?.to ?? null,
					record.git_link === null ? null : JSON.stringify(record.git_link),
					record.review?.id ?? null,
					record.review?.decision ?? null,
					record.evidence === null ? null : JSON.stringify(record.evidence),
					record.move?.override == null ? null : JSON.stringify(record.move.override),
					record.allow_secret ? 1 : 0,
					record.via,
				);
				if (Number.isFinite(atMs)) {
					try {
						prune(db, atMs);
					} catch {
						// Pruning waits for the next try; the entry is kept.
						prunedAt = undefined;
						prunedBy = undefined;
					}
				}
				return { kind: "recorded" };
			} catch (error) {
				const refusal = error instanceof Refused ? error.refusal : refusalOf(error, path);
				if (!(error instanceof Refused) && refusal.reason !== "busy") {
					// The open handle met a damaged file: close it, and check the file again once it changes.
					writable?.close();
					writable = undefined;
					refused = { refusal, stats: statsOf(path) };
				}
				return { kind: "skipped", reason: refusal.reason, message: refusal.message };
			}
		},

		async read(query: ActivityQuery): Promise<ActivityRead> {
			try {
				let db = writable;
				if (db === undefined) {
					if (!exists(path)) return { kind: "missing" };
					reading ??= openForReading(path, busyTimeoutMs);
					db = reading;
					const applicationId = pragma(db, "application_id");
					const version = pragma(db, "user_version");
					// An empty database (a file made and never set up) is no log yet; one with tables is another program's.
					if (applicationId === 0 && version === 0 && objectsIn(db) === 0)
						return { kind: "missing" };
					if (applicationId !== APPLICATION_ID) {
						throw new Refused({
							reason: "foreign",
							message: `${path} is an SQLite database, but not ShipFR's activity log.`,
						});
					}
					if (version > ACTIVITY_SCHEMA_VERSION) {
						throw new Refused({
							reason: "newer_schema",
							message: `${path} has schema version ${version}, newer than this ShipFR understands (${ACTIVITY_SCHEMA_VERSION}).`,
						});
					}
				}
				return readPage(db, query);
			} catch (error) {
				const refusal = error instanceof Refused ? error.refusal : refusalOf(error, path);
				reading?.close();
				reading = undefined;
				return { kind: "unavailable", message: refusal.message };
			}
		},

		close() {
			writable?.close();
			writable = undefined;
			reading?.close();
			reading = undefined;
		},
	};
}

function readPage(db: DatabaseSync, query: ActivityQuery): ActivityRead {
	if (query.projects.length === 0) return { kind: "read", records: [], more: false };
	const where: string[] = [`project_uid IN (${query.projects.map(() => "?").join(", ")})`];
	const values: SQLInputValue[] = [...query.projects];
	if (query.actor !== undefined) {
		where.push("(actor_folded = ? OR agent_folded = ?)");
		const folded = fold(query.actor);
		values.push(folded, folded);
	}
	if (query.kinds !== undefined && query.kinds.length > 0) {
		where.push(`kind IN (${query.kinds.map(() => "?").join(", ")})`);
		values.push(...query.kinds);
	}
	if (query.before !== undefined) {
		where.push("seq < ?");
		values.push(query.before);
	}
	values.push(query.limit + 1);
	const rows = db
		.prepare(`SELECT * FROM activity WHERE ${where.join(" AND ")} ORDER BY seq DESC LIMIT ?`)
		.all(...values) as unknown as Row[];
	const records: (ActivityRecord & { readonly seq: number })[] = [];
	for (const row of rows.slice(0, query.limit)) {
		const record = recordOf(row);
		// A row this ShipFR can't read (a kind from a later version) is left out, never an error.
		if (record !== null) records.push(record);
	}
	return { kind: "read", records, more: rows.length > query.limit };
}

const KINDS: ReadonlySet<string> = new Set(ACTIVITY_KINDS);
const ORIGINS: ReadonlySet<string> = new Set<ChangeOrigin>(["shipfr", "external"]);

/** A `git_link` column's JSON as an entry's link; null when absent or not what ShipFR writes. */
function gitLinkOf(text: string | null): ActivityRecord["git_link"] {
	if (text === null) return null;
	try {
		const value: unknown = JSON.parse(text);
		if (value === null || typeof value !== "object") return null;
		const { id, kind, target, change, state } = value as Record<string, unknown>;
		if (typeof id !== "string") return null;
		if (kind !== null && typeof kind !== "string") return null;
		if (target !== null && typeof target !== "string") return null;
		return {
			id,
			kind,
			target,
			// Entries from before changes and removals (SHIP-331.3) were all additions; an outside change has none.
			change:
				change === "changed" || change === "removed" ? change : change === null ? null : "added",
			state: state === "open" || state === "merged" || state === "closed" ? state : null,
		};
	} catch {
		return null;
	}
}

const OUTCOMES: ReadonlySet<string> = new Set<EvidenceOutcome>(["passed", "failed"]);
const PROVENANCES: ReadonlySet<string> = new Set<EvidenceProvenance>(["self_reported", "observed"]);

function evidenceOf(text: string | null): ActivityRecord["evidence"] {
	if (text === null) return null;
	try {
		const value: unknown = JSON.parse(text);
		if (value === null || typeof value !== "object") return null;
		const { id, outcome, provenance, criteria } = value as Record<string, unknown>;
		if (typeof id !== "string") return null;
		return {
			id,
			outcome:
				typeof outcome === "string" && OUTCOMES.has(outcome) ? (outcome as EvidenceOutcome) : null,
			provenance:
				typeof provenance === "string" && PROVENANCES.has(provenance)
					? (provenance as EvidenceProvenance)
					: null,
			criteria: Array.isArray(criteria)
				? criteria.filter((one): one is string => typeof one === "string")
				: [],
		};
	} catch {
		return null;
	}
}

/** A `move_override` column's JSON as the move's override; null when absent or not what ShipFR writes. */
function overrideOf(text: string | null): NonNullable<ActivityRecord["move"]>["override"] {
	if (text === null) return null;
	try {
		const value: unknown = JSON.parse(text);
		if (value === null || typeof value !== "object") return null;
		const { reason, review } = value as Record<string, unknown>;
		if (typeof reason !== "string") return null;
		return { reason, review: typeof review === "string" ? review : null };
	} catch {
		return null;
	}
}

function recordOf(row: Row): (ActivityRecord & { readonly seq: number }) | null {
	if (!KINDS.has(row.kind) || !ORIGINS.has(row.origin)) return null;
	const kind = row.kind as ActivityKind;
	return {
		seq: Number(row.seq),
		at: row.at,
		kind,
		origin: row.origin as ChangeOrigin,
		project: { uid: row.project_uid, key: row.project_key },
		actor: row.actor,
		agent: row.agent,
		via: row.via ?? null,
		issue:
			row.issue_file === null
				? null
				: { uid: row.issue_uid, id: row.issue_id, file: row.issue_file },
		document:
			row.document_path === null || row.document_mount === null
				? null
				: {
						path: row.document_path,
						mount: row.document_mount,
						previous_path: row.document_previous,
					},
		comment: row.comment_id === null ? null : { id: row.comment_id },
		git_link: gitLinkOf(row.git_link ?? null),
		review:
			row.review_id === null || row.review_id === undefined
				? null
				: { id: row.review_id, decision: decisionOf(row.review_decision ?? null) },
		evidence: evidenceOf(row.evidence ?? null),
		execution:
			row.execution_id === null ? null : { id: row.execution_id, outcome: row.execution_outcome },
		fields: fieldsOf(row.fields),
		move:
			kind === "issue.moved"
				? {
						from: row.move_from,
						to: row.move_to,
						override: overrideOf(row.move_override ?? null),
					}
				: null,
		allow_secret: Number(row.allow_secret ?? 0) === 1,
	};
}

const DECISIONS: ReadonlySet<string> = new Set<ReviewDecision>([
	"approved",
	"changes_requested",
	"override",
	"reopened",
]);

function decisionOf(value: string | null): ReviewDecision | null {
	return value !== null && DECISIONS.has(value) ? (value as ReviewDecision) : null;
}

function fieldsOf(json: string | null): readonly string[] | null {
	if (json === null) return null;
	try {
		const value: unknown = JSON.parse(json);
		return Array.isArray(value) && value.every((field) => typeof field === "string") ? value : null;
	} catch {
		return null;
	}
}

function fold(name: string | null): string | null {
	return name === null ? null : name.trim().toLowerCase();
}

/** SQLite from Node's built-in module, loaded only when the log is first used, synchronously. */
function sqlite(): typeof import("node:sqlite") {
	return process.getBuiltinModule("node:sqlite");
}

function openForWriting(dataFolder: string, path: string, busyTimeoutMs: number): DatabaseSync {
	makeDataFolderSync(dataFolder);
	try {
		// Made with 0600 before SQLite sees it, so the umask can't widen it; SQLite gives -wal and -shm the same mode.
		closeSync(openSync(path, "wx", 0o600));
	} catch (error) {
		if (errorCode(error) !== "EEXIST") throw error;
	}
	const mode = checkFile(path);
	const deadline = Date.now() + busyTimeoutMs;
	// Processes setting up a new file at once can find it busy without waiting: the open is tried again meanwhile.
	for (;;) {
		try {
			return openOnce(path, busyTimeoutMs, mode);
		} catch (error) {
			if (!isBusy(error) || Date.now() >= deadline) throw error;
		}
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
	}
}

function openOnce(path: string, busyTimeoutMs: number, mode: number): DatabaseSync {
	const db = new (sqlite().DatabaseSync)(path, { timeout: busyTimeoutMs });
	try {
		db.exec("BEGIN");
		let applicationId: number;
		let version: number;
		let objects: number;
		try {
			applicationId = pragma(db, "application_id");
			version = pragma(db, "user_version");
			objects = objectsIn(db);
		} finally {
			if (db.isTransaction) db.exec("COMMIT");
		}
		const blank = applicationId === 0 && version === 0 && objects === 0;
		if (applicationId !== APPLICATION_ID && !blank) {
			throw new Refused({
				reason: "foreign",
				message: `${path} is an SQLite database, but not ShipFR's activity log, so ShipFR won't use it.`,
			});
		}
		if (version > ACTIVITY_SCHEMA_VERSION) {
			throw new Refused({
				reason: "newer_schema",
				message: `${path} has schema version ${version}, newer than this ShipFR understands (${ACTIVITY_SCHEMA_VERSION}).`,
			});
		}
		const check = db.prepare("PRAGMA quick_check").all() as { quick_check: string }[];
		if (check.length !== 1 || check[0]?.quick_check !== "ok") {
			throw new Refused({
				reason: "damaged",
				message: `${path} is damaged: ${check[0]?.quick_check ?? "no answer"}.`,
			});
		}
		if ((mode & 0o077) !== 0) chmodSync(path, 0o600);
		db.exec("PRAGMA journal_mode = WAL");
		db.exec("PRAGMA synchronous = NORMAL");
		db.exec("BEGIN IMMEDIATE");
		try {
			const from = pragma(db, "user_version");
			for (const step of MIGRATIONS.slice(from)) db.exec(step);
			db.exec(`PRAGMA application_id = ${APPLICATION_ID}`);
			db.exec(`PRAGMA user_version = ${ACTIVITY_SCHEMA_VERSION}`);
			db.exec("COMMIT");
		} catch (error) {
			if (db.isTransaction) db.exec("ROLLBACK");
			throw error;
		}
		return db;
	} catch (error) {
		db.close();
		throw error;
	}
}

function openForReading(path: string, busyTimeoutMs: number): DatabaseSync {
	const info = lstatSync(path);
	if (!info.isFile()) {
		throw new Refused({
			reason: "not_a_file",
			message: `${path} is not a regular file, so ShipFR won't use it.`,
		});
	}
	return new (sqlite().DatabaseSync)(path, { readOnly: true, timeout: busyTimeoutMs });
}

/** The file must be a regular file, not a link, that this user can read and write. Returns its mode. */
function checkFile(path: string): number {
	let info: ReturnType<typeof lstatSync>;
	try {
		info = lstatSync(path);
	} catch (error) {
		throw new Refused({
			reason: "unreadable",
			message: `${path} can't be read: ${reasonOf(error)}.`,
		});
	}
	if (!info.isFile()) {
		throw new Refused({
			reason: "not_a_file",
			message: `${path} is not a regular file (it is a ${info.isSymbolicLink() ? "symbolic link" : "folder or device"}), so ShipFR won't use it.`,
		});
	}
	try {
		closeSync(openSync(path, "r+"));
	} catch (error) {
		throw new Refused({
			reason: "unreadable",
			message: `${path} can't be read and written: ${reasonOf(error)}.`,
		});
	}
	return info.mode;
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

/** The file's identity and stats, to tell when a refused file has changed; empty when it is gone. */
function statsOf(path: string): string {
	try {
		const info = lstatSync(path, { bigint: true });
		return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}:${info.mode}`;
	} catch {
		return "";
	}
}

function objectsIn(db: DatabaseSync): number {
	return Number((db.prepare("SELECT count(*) AS n FROM sqlite_schema").get() as { n: number }).n);
}

function pragma(db: DatabaseSync, name: "application_id" | "user_version"): number {
	const row = db.prepare(`PRAGMA ${name}`).get() as Record<string, number | bigint>;
	return Number(row[name]);
}

const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;

function errcodeOf(error: unknown): number | undefined {
	return typeof error === "object" && error !== null && "errcode" in error
		? Number(error.errcode) & 0xff
		: undefined;
}

function isBusy(error: unknown): boolean {
	const code = errcodeOf(error);
	return code === SQLITE_BUSY || code === SQLITE_LOCKED;
}

function refusalOf(error: unknown, path: string): Refusal {
	if (error instanceof Refused) return error.refusal;
	const reason = reasonOf(error);
	switch (errcodeOf(error)) {
		case SQLITE_BUSY:
		case SQLITE_LOCKED:
			return {
				reason: "busy",
				message: `${path} is busy: another ShipFR process held it too long (${reason}).`,
			};
		case SQLITE_NOTADB:
			return {
				reason: "not_a_database",
				message: `${path} is not an SQLite database (${reason}).`,
			};
		case SQLITE_CORRUPT:
			return { reason: "damaged", message: `${path} is damaged (${reason}).` };
		default:
			return { reason: "unreadable", message: `${path} can't be used (${reason}).` };
	}
}

function reasonOf(error: unknown): string {
	const code = errorCode(error);
	const message = error instanceof Error ? error.message : String(error);
	return code === undefined || message.includes(code) ? message : `${code}: ${message}`;
}
