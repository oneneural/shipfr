import {
	accessSync,
	chmodSync,
	closeSync,
	constants,
	lstatSync,
	openSync,
	unlinkSync,
} from "node:fs";
import { join } from "node:path";
import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import type { IndexFileState, IndexFileView } from "@shipfr/contracts";
import {
	type CredentialSource,
	type IndexAnswer,
	type IndexBatch,
	type IndexCount,
	type IndexEntry,
	type IndexedDocument,
	type IndexedIssue,
	type IndexFilter,
	type IndexFilterField,
	type IndexHeading,
	type IndexInspection,
	type IndexKey,
	type IndexNote,
	type IndexQuery,
	type IndexRow,
	type IndexSession,
	type MarkedText,
	maskSecrets,
	PortFailure,
	type SearchIndex,
} from "@shipfr/core";
import { errorCode } from "./io-failure.ts";
import { highlightLong, MARKED_WHOLE_CHARS } from "./long-marks.ts";

// The search index, `index.sqlite` (ADR 0011): a projection of the project files, kept apart from `runtime.sqlite`
// so nothing done to it can touch claims, receipts or the journal. Only mechanics live here: the file's states, the
// schema and the SQL. What is indexed, when and in which order hits come is core's rule.

/**
 * `PRAGMA user_version`: a schema change raises it, and an older file is emptied and built again, never migrated. 3
 * (SHIP-282.5): an earlier build indexed a dotted ID (`ATL-42.1`, ADR 0017) as no ID, so its rows are built again. 4
 * (SHIP-300.3): each issue's `blocked_by` and `parent_uid`, for finding issues by UID without reading every file. 5
 * (SHIP-300.4, ADR 0021): comment files, each with its issue's UID (in `parent_uid`), its `actor` and `created_at`. 6
 * (SHIP-311.1): bodies as plain text with their headings (a column of their own and their places), and each issue's
 * `blocked_by` as rows, for ranking by links. 8 (SHIP-330.1, ADR 0027): each link row has its `kind`, an issue's
 * `documents` entry or a link written in an issue's or a document's body, and that body link's `line`. 9 (SHIP-330.2):
 * wiki links, raw, as rows of kind `wiki` (their target in `path`), so an index built before them is built again. 10
 * (SHIP-330.3): a body link's `line` counts the file's lines, frontmatter included, so a broken link is reported where
 * a person finds it; an index whose lines counted from the body is built again. 11 (SHIP-330.5): a document's
 * `archived_at`, so an archived document ranks after active hits and is marked. 12 (SHIP-346.4, ADR 0033): every
 * text column has its secrets masked, so an index that stored them unmasked is built again. 13 (ADR 0037, C6): an
 * issue's `blocked_by` rows take a link mapping as this project's when it names the descriptor's `uid`, not the
 * file's `project_uid`, so a fork's rows split the old way are built again.
 */
export const INDEX_SCHEMA_VERSION = 13;

/** `PRAGMA application_id`, "SHPI": tells the index from the runtime store ("SHPR") and any other database. */
const APPLICATION_ID = 0x53485049;

export const INDEX_FILE = "index.sqlite";

/** SQLite's own files beside a database: a stale one must never be applied to a new file of the same name. */
const SIDE_FILES = ["-journal", "-wal", "-shm"];

/** The markers `snippet()` puts around a match; private-use characters, taken out of every indexed text. */
const OPEN_MARK = "";
const CLOSE_MARK = "";
const MARKS = /[]/gu;

/** How the texts are split into words (FTS5's `tokenize`). */
const TOKENIZER = "unicode61 remove_diacritics 2";

/** How many characters of a body are kept to show for an exact hit. */
const HEAD_CHARS = 400;

/** bm25 weights, in column order: the ID or path, the title, the labels, the headings, the body. */
const WEIGHTS = "5.0, 10.0, 3.0, 4.0, 1.0";

export interface FileSearchIndex extends SearchIndex {
	/** Closes the file, if open. The index in memory, if any, goes with it. */
	close(): void;
}

export interface SearchIndexOptions {
	/** How long a write waits for another process's transaction. Default 5 s. */
	readonly busyTimeoutMs?: number;
	/** ShipFR's own live credentials, masked as the secret patterns are (ADR 0033). */
	readonly credentials?: CredentialSource;
}

/** The index file's state as one open found it, with its connection when it can be used. */
type Classified =
	| { readonly state: "ok" | "older"; readonly db: DatabaseSync }
	| {
			readonly state: Exclude<IndexFileState, "ok" | "older">;
			readonly version: number | null;
			readonly why: string;
	  }
	| { readonly state: "busy"; readonly why: string };

interface OpenFile {
	readonly db: DatabaseSync;
	readonly dev: number;
	readonly ino: number;
}

export function createFileSearchIndex(
	dataFolder: string,
	options: SearchIndexOptions = {},
): FileSearchIndex {
	const path = join(dataFolder, INDEX_FILE);
	const busyTimeoutMs = options.busyTimeoutMs ?? 5000;
	const { credentials } = options;
	let sqlite: typeof import("node:sqlite") | undefined;
	let file: OpenFile | undefined;
	let memory: DatabaseSync | undefined;
	let fts5: boolean | undefined;

	const load = async (): Promise<typeof import("node:sqlite")> => {
		// Loaded on first use: only search and the index commands need SQLite here.
		sqlite ??= await import("node:sqlite");
		return sqlite;
	};

	const hasFts5 = (Database: typeof DatabaseSync): boolean => {
		if (fts5 === undefined) {
			const probe = new Database(":memory:");
			try {
				probe.exec("CREATE VIRTUAL TABLE probe USING fts5(text)");
				fts5 = true;
			} catch {
				fts5 = false;
			} finally {
				probe.close();
			}
		}
		return fts5;
	};

	const closeFile = (): void => {
		file?.db.close();
		file = undefined;
	};

	/** The file as it is now: ShipFR's (current or older), or why it can't be used. Writes nothing. */
	const classify = (Database: typeof DatabaseSync, readOnly: boolean): Classified => {
		let db: DatabaseSync;
		try {
			db = new Database(path, { timeout: busyTimeoutMs, readOnly });
		} catch (error) {
			return { state: "unreadable", version: null, why: reasonOf(error) };
		}
		try {
			const head = snapshot(db, () => ({
				id: pragma(db, "application_id"),
				version: pragma(db, "user_version"),
				objects: Number(
					(db.prepare("SELECT count(*) AS n FROM sqlite_schema").get() as { n: number }).n,
				),
			}));
			const blank = head.id === 0 && head.version === 0 && head.objects === 0;
			if (head.id !== APPLICATION_ID && !blank) {
				db.close();
				return {
					state: "foreign",
					version: head.version,
					why: "it is another program's SQLite database",
				};
			}
			if (head.version > INDEX_SCHEMA_VERSION) {
				db.close();
				return {
					state: "newer",
					version: head.version,
					why: `schema version ${head.version}`,
				};
			}
			if (head.version < INDEX_SCHEMA_VERSION) return { state: "older", db };
			return { state: "ok", db };
		} catch (error) {
			db.close();
			const code = sqliteCode(error);
			if (code === SQLITE_BUSY || code === SQLITE_LOCKED) {
				return { state: "busy", why: reasonOf(error) };
			}
			if (code === SQLITE_NOTADB || code === SQLITE_CORRUPT) {
				return { state: "damaged", version: null, why: reasonOf(error) };
			}
			return { state: "unreadable", version: null, why: reasonOf(error) };
		}
	};

	/** Removes the file and SQLite's files beside it, each only when it is a regular file. */
	const remove = (): void => {
		closeFile();
		for (const name of [path, ...SIDE_FILES.map((suffix) => `${path}${suffix}`)]) {
			try {
				if (lstatSync(name).isFile()) unlinkSync(name);
			} catch (error) {
				if (errorCode(error) !== "ENOENT") throw unavailable("unwritable", reasonOf(error));
			}
		}
	};

	/** Makes a new file, 0600 before SQLite opens it, with the schema; null if another process made one first. */
	const create = (Database: typeof DatabaseSync): DatabaseSync | null => {
		// A stale journal or WAL left from a deleted file would be applied to the new one: they go first.
		for (const suffix of SIDE_FILES) {
			try {
				const side = `${path}${suffix}`;
				if (lstatSync(side).isFile()) unlinkSync(side);
			} catch {
				// None there, or not ours to remove: SQLite then refuses the new file, and the search is bypassed.
			}
		}
		try {
			closeSync(openSync(path, "wx", 0o600));
		} catch (error) {
			if (errorCode(error) === "EEXIST") return null;
			throw error;
		}
		const db = new Database(path, { timeout: busyTimeoutMs });
		try {
			configure(db);
			immediate(db, () => createSchema(db));
			return db;
		} catch (error) {
			db.close();
			throw error;
		}
	};

	/** The file for writing, made or repaired as needed; or why the search runs in memory instead. */
	const openFile = (
		Database: typeof DatabaseSync,
		rebuild: boolean,
	): { db: DatabaseSync; notes: IndexNote[] } | IndexNote => {
		const bypass = (reason: string, message: string): IndexNote => {
			if (rebuild) {
				throw unavailable(
					reason,
					`${path} ${message}, so ShipFR won't replace it.`,
					"Move it out of the data folder, then run `shipfr index rebuild` again.",
				);
			}
			return {
				kind: "bypassed",
				reason,
				message: `${path} ${message}, so this search used an index built in memory.`,
			};
		};
		const notes: IndexNote[] = [];
		for (let attempt = 0; attempt < 3; attempt += 1) {
			let info: ReturnType<typeof lstatSync> | null;
			try {
				info = lstatSync(path);
			} catch (error) {
				if (errorCode(error) !== "ENOENT")
					return bypass("unreadable", `can't be read (${reasonOf(error)})`);
				info = null;
			}
			if (info === null) {
				if (!writable(dataFolder)) {
					return bypass("unwritable", "can't be made: the data folder isn't writable");
				}
				let db: DatabaseSync | null;
				try {
					db = create(Database);
				} catch (error) {
					return bypass("unwritable", `can't be made (${reasonOf(error)})`);
				}
				if (db === null) continue;
				return { db, notes };
			}
			if (!info.isFile()) {
				return bypass(
					"not_a_file",
					`is not a regular file (it is a ${info.isSymbolicLink() ? "symbolic link" : "folder or device"})`,
				);
			}
			const found = classify(Database, false);
			switch (found.state) {
				case "busy":
					if (rebuild) throw busy(found.why);
					return bypass("busy", `is busy: another ShipFR process held it too long (${found.why})`);
				case "foreign":
					return bypass(
						"foreign",
						"is not ShipFR's search index: it is another program's SQLite database",
					);
				case "unreadable":
					return bypass("unreadable", `can't be opened (${found.why})`);
				case "newer":
					if (!rebuild) return bypass("newer", `belongs to a newer ShipFR (${found.why})`);
					remove();
					notes.push({
						kind: "rebuilt",
						reason: "newer",
						message: `${path} was a newer ShipFR's index; it was replaced.`,
					});
					continue;
				case "damaged":
				case "missing":
				case "not_a_file":
					remove();
					notes.push({
						kind: "rebuilt",
						reason: "damaged",
						message: `${path} was damaged (${found.why}); it was replaced and built again.`,
					});
					continue;
			}
			const { db } = found;
			if (!writable(dataFolder) || !writable(path)) {
				db.close();
				return bypass("unwritable", "can't be written by this user");
			}
			try {
				if (found.state === "ok") {
					const check = db.prepare("PRAGMA quick_check").all() as { quick_check: string }[];
					if (check.length !== 1 || check[0]?.quick_check !== "ok") {
						db.close();
						remove();
						notes.push({
							kind: "rebuilt",
							reason: "damaged",
							message: `${path} was damaged (${check[0]?.quick_check ?? "no answer"}); it was replaced and built again.`,
						});
						continue;
					}
				}
				// Known to be ShipFR's now: a looser mode goes back to 0600.
				if ((info.mode & 0o077) !== 0) chmodSync(path, 0o600);
				configure(db);
				if (found.state === "older") {
					// An earlier version may hold what this one masks (secrets before schema 12, ADR 0033). VACUUM first
					// writes the file again without its free pages (an entry it dropped earlier), then the pages the
					// rebuild frees are overwritten with zeros, so none of its text stays in the file. Busy, the file is
					// still the earlier version's, and the next open does it all again.
					db.exec("VACUUM");
					db.exec("PRAGMA secure_delete = ON");
					// Looked at again under the write lock: another process may have just made this file (an empty
					// one is a file being made, not an earlier version) or already upgraded it.
					let done: "current" | "made" | "emptied";
					try {
						done = immediate(db, () => {
							if (
								pragma(db, "application_id") === APPLICATION_ID &&
								pragma(db, "user_version") === INDEX_SCHEMA_VERSION
							) {
								return "current";
							}
							const blank =
								Number(
									(db.prepare("SELECT count(*) AS n FROM sqlite_schema").get() as { n: number }).n,
								) === 0;
							dropSchema(db);
							createSchema(db);
							return blank ? "made" : "emptied";
						});
					} finally {
						db.exec("PRAGMA secure_delete = OFF");
					}
					if (done === "emptied") {
						notes.push({
							kind: "rebuilt",
							reason: "older",
							message: `${path} was an earlier version's index; it was emptied and built again.`,
						});
					}
				}
				return { db, notes };
			} catch (error) {
				db.close();
				const code = sqliteCode(error);
				if (code === SQLITE_BUSY || code === SQLITE_LOCKED) {
					if (rebuild) throw busy(reasonOf(error));
					return bypass(
						"busy",
						`is busy: another ShipFR process held it too long (${reasonOf(error)})`,
					);
				}
				return bypass("unwritable", `can't be written (${reasonOf(error)})`);
			}
		}
		return bypass("unwritable", "kept changing while ShipFR opened it");
	};

	/** The open file, still the one at the path and still ShipFR's index; closed when not. */
	const stillOpen = (): OpenFile | undefined => {
		if (file === undefined) return undefined;
		try {
			const info = lstatSync(path);
			if (info.isFile() && info.dev === file.dev && info.ino === file.ino) {
				// Read again from the file: an overwrite in place shows here.
				if (
					pragma(file.db, "application_id") === APPLICATION_ID &&
					pragma(file.db, "user_version") === INDEX_SCHEMA_VERSION
				) {
					return file;
				}
			}
		} catch {
			// Deleted, replaced or damaged since: opened again below.
		}
		closeFile();
		return undefined;
	};

	const inMemory = (Database: typeof DatabaseSync): DatabaseSync => {
		if (memory === undefined) {
			memory = new Database(":memory:");
			createSchema(memory);
		}
		return memory;
	};

	/**
	 * One read of the file as `inspect` reads it, nothing created, changed or repaired: null when there is no usable
	 * index file (missing, damaged, older, newer, foreign, busy), so the caller reads the project's files instead.
	 */
	const readOnly = async <T>(read: (db: DatabaseSync) => T): Promise<T | null> => {
		const { DatabaseSync: Database } = await load();
		try {
			if (!lstatSync(path).isFile()) return null;
		} catch {
			return null;
		}
		const found = classify(Database, true);
		if (found.state !== "ok") {
			if ("db" in found) found.db.close();
			return null;
		}
		try {
			return snapshot(found.db, () => read(found.db));
		} catch {
			// Damaged or busy: the caller reads the files instead.
			return null;
		} finally {
			found.db.close();
		}
	};

	return {
		async open(openOptions = {}) {
			const { DatabaseSync: Database } = await load();
			if (!hasFts5(Database)) throw noFts5();
			if (openOptions.memory === true)
				return session(inMemory(Database), "memory", [], credentials, Database);
			const kept = stillOpen();
			if (kept !== undefined) return session(kept.db, "file", [], credentials, Database);
			const opened = openFile(Database, openOptions.rebuild === true);
			if ("kind" in opened)
				return session(inMemory(Database), "memory", [opened], credentials, Database);
			const info = lstatSync(path);
			file = { db: opened.db, dev: info.dev, ino: info.ino };
			// A file that works again replaces the index in memory.
			memory?.close();
			memory = undefined;
			return session(opened.db, "file", opened.notes, credentials, Database);
		},

		async inspect(): Promise<IndexInspection> {
			const { DatabaseSync: Database } = await load();
			const fts = hasFts5(Database);
			const view = (
				state: IndexFileState,
				version: number | null,
				size: number | null,
			): IndexFileView => ({ path, state, schema_version: version, size });
			let info: ReturnType<typeof lstatSync>;
			try {
				info = lstatSync(path);
			} catch (error) {
				const state = errorCode(error) === "ENOENT" ? "missing" : "unreadable";
				return { file: view(state, null, null), fts5: fts, projects: new Map() };
			}
			if (!info.isFile()) {
				return { file: view("not_a_file", null, null), fts5: fts, projects: new Map() };
			}
			const found = classify(Database, true);
			if (found.state === "busy") {
				return { file: view("unreadable", null, info.size), fts5: fts, projects: new Map() };
			}
			if (found.state !== "ok") {
				const version = "db" in found ? pragma(found.db, "user_version") : found.version;
				if ("db" in found) found.db.close();
				return { file: view(found.state, version, info.size), fts5: fts, projects: new Map() };
			}
			try {
				const projects = snapshot(found.db, () => readProjects(found.db));
				return { file: view("ok", INDEX_SCHEMA_VERSION, info.size), fts5: fts, projects };
			} catch (error) {
				const code = sqliteCode(error);
				const state = code === SQLITE_NOTADB || code === SQLITE_CORRUPT ? "damaged" : "unreadable";
				return { file: view(state, null, info.size), fts5: fts, projects: new Map() };
			} finally {
				found.db.close();
			}
		},

		async issueLinks(projectUid) {
			return readOnly((db) => readIssueLinks(db, projectUid));
		},

		async documentLinks(projectUid) {
			return readOnly((db) => readDocumentLinks(db, projectUid));
		},

		close() {
			closeFile();
			memory?.close();
			memory = undefined;
		},
	};
}

/** One open index, file or memory: the session core uses for a search or a rebuild. */
function session(
	db: DatabaseSync,
	mode: "file" | "memory",
	notes: readonly IndexNote[],
	credentials: CredentialSource | undefined,
	Database: typeof DatabaseSync,
): IndexSession {
	return {
		mode,
		notes,
		async stamps(projectUid) {
			const rows = db
				.prepare("SELECT key, stamp FROM entries WHERE project_uid = ?")
				.all(projectUid) as { key: IndexKey; stamp: string }[];
			return new Map(rows.map((row) => [row.key, row.stamp]));
		},
		async count(projectUid) {
			const rows = db
				.prepare("SELECT kind, count(*) AS n FROM entries WHERE project_uid = ? GROUP BY kind")
				.all(projectUid) as { kind: string; n: number }[];
			const of = (kind: string): number => Number(rows.find((row) => row.kind === kind)?.n ?? 0);
			return { issues: of("issue"), documents: of("document") };
		},
		async commit(batch) {
			try {
				return immediate(db, () =>
					apply(db, batch, credentials?.live() ?? [], () => new Database(":memory:")),
				);
			} catch (error) {
				const code = sqliteCode(error);
				if (code === SQLITE_BUSY || code === SQLITE_LOCKED) throw busy(reasonOf(error));
				throw error;
			}
		},
	};
}

/** The batch's writes, then its query, inside the caller's transaction. */
function apply(
	db: DatabaseSync,
	batch: IndexBatch,
	credentials: readonly string[],
	memory: () => DatabaseSync,
): IndexAnswer | null {
	const forget = (where: string, ...args: string[]): void => {
		db.prepare(`DELETE FROM texts WHERE rowid IN (SELECT id FROM entries WHERE ${where})`).run(
			...args,
		);
		db.prepare(`DELETE FROM links WHERE entry_id IN (SELECT id FROM entries WHERE ${where})`).run(
			...args,
		);
		db.prepare(`DELETE FROM deps WHERE entry_id IN (SELECT id FROM entries WHERE ${where})`).run(
			...args,
		);
		db.prepare(`DELETE FROM entries WHERE ${where}`).run(...args);
		db.prepare(`DELETE FROM projects WHERE ${where.replaceAll("project_uid", "uid")}`).run(...args);
	};
	if (batch.clear === "all") {
		db.exec(
			"DELETE FROM texts; DELETE FROM links; DELETE FROM deps; DELETE FROM entries; DELETE FROM projects;",
		);
	} else if (batch.clear !== undefined) {
		for (const uid of batch.clear) forget("project_uid = ?", uid);
	}
	if (batch.keepOnly !== undefined) {
		forget("project_uid NOT IN (SELECT value FROM json_each(?))", JSON.stringify(batch.keepOnly));
	}

	const find = db.prepare("SELECT id, stamp FROM entries WHERE project_uid = ? AND key = ?");
	const removeText = db.prepare("DELETE FROM texts WHERE rowid = ?");
	const removeLinks = db.prepare("DELETE FROM links WHERE entry_id = ?");
	const removeDeps = db.prepare("DELETE FROM deps WHERE entry_id = ?");
	const removeEntryRow = db.prepare("DELETE FROM entries WHERE id = ?");
	const removeEntry = {
		run(id: number): void {
			removeLinks.run(id);
			removeDeps.run(id);
			removeEntryRow.run(id);
		},
	};
	const insert: Inserts = {
		link: db.prepare(
			"INSERT OR IGNORE INTO links (entry_id, kind, path, line) VALUES (?, ?, ?, ?)",
		),
		dep: db.prepare("INSERT OR IGNORE INTO deps (entry_id, uid) VALUES (?, ?)"),
		entry: db.prepare(
			`INSERT INTO entries (project_uid, key, kind, path, stamp, ref_id, id_key, uid, status, mount, title, blocked_by,
			parent_uid, actor, created_at, path_fold, path_nfc, searchable, head, headings, issue_type, assignee,
			assignee_fold, labels_fold, place, unread, archived_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
		),
		text: db.prepare(
			"INSERT INTO texts (rowid, ref, title, labels, headings, body) VALUES (?, ?, ?, ?, ?, ?)",
		),
	};
	const touch = db.prepare(
		"INSERT INTO projects (uid, indexed_at) VALUES (?, ?) ON CONFLICT (uid) DO UPDATE SET indexed_at = excluded.indexed_at",
	);
	for (const update of batch.updates) {
		for (const { entry, expected } of update.put) {
			const key: IndexKey = `${entry.kind}:${entry.path}`;
			const row = find.get(update.projectUid, key) as { id: number; stamp: string } | undefined;
			// Another search got here first with a newer read: keep what it wrote.
			if ((row?.stamp ?? null) !== expected) continue;
			if (row !== undefined) {
				removeText.run(row.id);
				removeEntry.run(row.id);
			}
			put(insert, update.projectUid, key, masked(entry, credentials));
		}
		for (const { key, expected } of update.drop) {
			const row = find.get(update.projectUid, key) as { id: number; stamp: string } | undefined;
			if (row === undefined || row.stamp !== expected) continue;
			removeText.run(row.id);
			removeEntry.run(row.id);
		}
		touch.run(update.projectUid, update.indexedAt);
	}
	return batch.query === undefined ? null : answer(db, batch.query, memory);
}

/**
 * The entry with every secret in each text it stores replaced by `•` of the same length (ADR 0033), once, before any
 * column is written, so every column agrees: a search for a secret finds nothing, and no snippet or title shows it.
 * Lengths stay, so the headings' places in the body stay true.
 */
function masked(entry: IndexEntry, credentials: readonly string[] = []): IndexEntry {
	const mask = (text: string): string => maskSecrets(text, credentials);
	const maybe = (text: string | null | undefined): string | null | undefined =>
		text === null || text === undefined ? text : mask(text);
	return {
		...entry,
		title: maybe(entry.title) ?? null,
		assignee: maybe(entry.assignee) ?? null,
		labels: entry.labels.map(mask),
		...(entry.actor === undefined ? {} : { actor: maybe(entry.actor) ?? null }),
		links: entry.links.map(mask),
		bodyLinks: entry.bodyLinks.map((link) => ({ ...link, path: mask(link.path) })),
		wikiLinks: entry.wikiLinks.map((link) => ({ ...link, target: mask(link.target) })),
		headings: entry.headings.map((heading) => ({ ...heading, text: mask(heading.text) })),
		text: {
			ref: mask(entry.text.ref),
			title: mask(entry.text.title),
			labels: mask(entry.text.labels),
			headings: mask(entry.text.headings),
			body: mask(entry.text.body),
		},
	};
}

/** The statements that write one entry. */
interface Inserts {
	readonly link: StatementSync;
	readonly dep: StatementSync;
	readonly entry: StatementSync;
	readonly text: StatementSync;
}

function put(insert: Inserts, projectUid: string, key: IndexKey, entry: IndexEntry): void {
	// NFC and a marker replaced by a space keep the length, so the headings' places stay true in the body.
	const clean = (text: string): string => text.normalize("NFC").replace(MARKS, " ");
	const body = clean(entry.text.body);
	const { id } = insert.entry.get(
		projectUid,
		key,
		entry.kind,
		entry.path,
		entry.stamp,
		entry.id,
		entry.idKey,
		entry.uid,
		entry.status,
		entry.mount,
		entry.title,
		JSON.stringify(entry.blockedBy),
		entry.parentUid,
		entry.actor ?? null,
		entry.createdAt ?? null,
		entry.path.normalize("NFC").toLowerCase(),
		entry.path.normalize("NFC"),
		entry.searchable ? 1 : 0,
		body.slice(0, HEAD_CHARS),
		JSON.stringify(entry.headings.map(({ at, end, text }) => [at, end, text])),
		entry.issueType?.toLowerCase() ?? null,
		entry.assignee,
		entry.assignee?.toLowerCase() ?? null,
		JSON.stringify([...new Set(entry.labels.map((label) => label.toLowerCase()))]),
		entry.place,
		entry.unread.length === 0 ? "" : `,${entry.unread.join(",")},`,
		entry.archivedAt ?? null,
	) as { id: number };
	for (const link of entry.links) insert.link.run(id, "documents", link.normalize("NFC"), null);
	for (const link of entry.bodyLinks) {
		insert.link.run(id, "body", link.path.normalize("NFC"), link.line);
	}
	for (const link of entry.wikiLinks) {
		insert.link.run(id, "wiki", link.target.normalize("NFC"), link.line);
	}
	for (const uid of entry.blockedBy) insert.dep.run(id, uid);
	if (!entry.searchable) return;
	insert.text.run(
		id,
		clean(entry.text.ref),
		clean(entry.text.title),
		clean(entry.text.labels),
		clean(entry.text.headings),
		body,
	);
}

interface RowData {
	readonly id: number;
	readonly project_uid: string;
	readonly kind: IndexEntry["kind"];
	readonly path: string;
	readonly ref_id: string | null;
	readonly uid: string | null;
	readonly status: string | null;
	readonly mount: string | null;
	readonly title: string | null;
	readonly head: string;
	readonly parent_uid: string | null;
	readonly actor: string | null;
	readonly created_at: string | null;
	readonly archived_at: string | null;
	readonly issue_id: string | null;
	readonly issue_title: string | null;
	readonly headings: string;
	readonly hb?: string;
	readonly ht?: string;
}

/** A comment's issue as indexed now (ADR 0021): the first issue row with its UID, read at answer time. */
const COMMENT_ISSUE = (column: string): string =>
	`CASE WHEN e.kind = 'comment' THEN (SELECT i.${column} FROM entries i WHERE i.project_uid = e.project_uid
		AND i.kind = 'issue' AND i.uid = e.parent_uid ORDER BY i.path LIMIT 1) END`;

const COLUMNS = `e.id, e.project_uid, e.kind, e.path, e.ref_id, e.uid, e.status, e.mount, e.title, e.head,
	e.headings, e.parent_uid, e.actor, e.created_at, e.archived_at, ${COMMENT_ISSUE("ref_id")} AS issue_id,
	${COMMENT_ISSUE("title")} AS issue_title`;

/**
 * How linked an entry is (SHIP-311.1), for ranking between equals: the documents an issue links (its `documents` and,
 * since schema 8, its body's links; since 9, its wiki links), its `blocked_by` and the issues of its project it blocks;
 * the issues and documents of its project that link a document (a wiki link only when it names the document's path);
 * nothing for a comment.
 * `CROSS JOIN` keeps SQLite from starting at `entries` by project, which walked every entry of the project for each
 * match: from the link's indexed `uid` or `path` it is a few lookups (SHIP-148: 400 ms to 6 ms for a workspace search).
 */
export const LINKS = `CASE e.kind
	WHEN 'issue' THEN (SELECT count(*) FROM links l WHERE l.entry_id = e.id)
		+ (SELECT count(*) FROM deps d WHERE d.entry_id = e.id)
		+ (SELECT count(*) FROM deps d CROSS JOIN entries o ON o.id = d.entry_id
			WHERE d.uid = e.uid AND o.project_uid = e.project_uid)
	WHEN 'document' THEN (SELECT count(*) FROM links l CROSS JOIN entries o ON o.id = l.entry_id
		WHERE l.path = e.path_nfc AND o.project_uid = e.project_uid)
	ELSE 0 END`;

/** 1 when every term is in the ID or path or the title, 2 when in the headings or labels, else 3 (SHIP-311.1). */
const TIER = `CASE WHEN e.id IN (SELECT rowid FROM texts WHERE texts MATCH ?) THEN 1
	WHEN e.id IN (SELECT rowid FROM texts WHERE texts MATCH ?) THEN 2 ELSE 3 END`;

/** One filter's part of a WHERE clause, and its values in order. */
interface Where {
	readonly sql: string;
	readonly params: SQLInputValue[];
}

type Omit = "kinds" | "status" | "type" | "assignee" | "uids" | null;

/**
 * The filter as SQL over `entries e` (SHIP-311.2), leaving out one field for its facet. Any issue filter keeps issues
 * only; a field the file breaks (`unread`) is kept by that field's filter, and so is an issue without a status.
 */
function filterWhere(filter: IndexFilter | undefined, omit: Omit = null): Where {
	if (filter === undefined) return { sql: "1", params: [] };
	const parts: string[] = [];
	const params: SQLInputValue[] = [];
	const unread = (field: IndexFilterField): string => `instr(e.unread, ',${field},') > 0`;
	if (filter.kinds !== null && omit !== "kinds") {
		parts.push("e.kind IN (SELECT value FROM json_each(?))");
		params.push(JSON.stringify(filter.kinds));
	}
	if (
		filter.statuses !== null ||
		filter.type !== null ||
		filter.labels.length > 0 ||
		filter.assignee !== null ||
		filter.uids !== null
	) {
		parts.push("e.kind = 'issue'");
	}
	if (filter.statuses !== null && omit !== "status") {
		parts.push(
			`(e.status IS NULL OR ${unread("status")} OR e.project_uid || char(31) || e.status IN (SELECT value FROM json_each(?)))`,
		);
		params.push(
			JSON.stringify(
				filter.statuses.flatMap(({ projectUid, slugs }) =>
					slugs.map((slug) => `${projectUid}\u001f${slug}`),
				),
			),
		);
	}
	if (filter.type !== null && omit !== "type") {
		parts.push(`(${unread("type")} OR e.issue_type = ?)`);
		params.push(filter.type);
	}
	if (filter.labels.length > 0) {
		parts.push(
			`(${unread("labels")} OR NOT EXISTS (SELECT 1 FROM json_each(?) w
				WHERE w.value NOT IN (SELECT value FROM json_each(e.labels_fold))))`,
		);
		params.push(JSON.stringify(filter.labels));
	}
	if (filter.assignee !== null && omit !== "assignee") {
		parts.push(`(${unread("assignee")} OR e.assignee_fold = ?)`);
		params.push(filter.assignee);
	}
	if (filter.uids !== null && omit !== "uids") {
		parts.push("e.uid IN (SELECT value FROM json_each(?))");
		params.push(JSON.stringify(filter.uids));
	}
	return { sql: parts.length === 0 ? "1" : parts.join(" AND "), params };
}

/** Most first, then by value. */
function counted(rows: readonly { value: string; n: number | bigint }[]): IndexCount[] {
	return rows
		.map((row) => ({ value: row.value, count: Number(row.n) }))
		.filter((row) => row.count > 0)
		.sort((a, b) => b.count - a.count || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
}

/** `memory` opens an empty database in memory. */
function answer(db: DatabaseSync, query: IndexQuery, memory: () => DatabaseSync): IndexAnswer {
	const projects = JSON.stringify(query.projectUids);
	const filter = query.filter;
	const where = filterWhere(filter);
	const exactWhere = `e.project_uid IN (SELECT value FROM json_each(?)) AND (
		(e.kind = 'issue' AND ((? IS NOT NULL AND e.id_key = ?) OR (? IS NOT NULL AND e.uid = ?)))
		OR (e.kind = 'document' AND e.path_fold = ?))`;
	const exactParams: SQLInputValue[] = [
		projects,
		query.exact.idKey,
		query.exact.idKey,
		query.exact.uid,
		query.exact.uid,
		query.exact.pathFold,
	];
	// Every exact row, before the filter: none of them is a text row too, and each kind's count holds them.
	const exactAll = (
		db.prepare(`SELECT e.id FROM entries e WHERE ${exactWhere}`).all(...exactParams) as {
			id: number;
		}[]
	).map((row) => row.id);
	const exact = (
		exactAll.length === 0
			? []
			: (db
					.prepare(
						`SELECT ${COLUMNS} FROM entries e WHERE ${exactWhere} AND ${where.sql}
						ORDER BY e.kind DESC, e.project_uid, e.path`,
					)
					.all(...exactParams, ...where.params) as unknown as RowData[])
	).map(rowOf);
	const listing = query.terms.length === 0 && query.list === true;
	if (query.terms.length === 0 && !listing) return { exact, rows: [], total: 0 };

	const phrases = query.terms.map(
		(term) => `"${term.text.replaceAll('"', '""')}"${term.prefix ? "*" : ""}`,
	);
	const terms = phrases.join(" ");
	const skip = JSON.stringify(exactAll);
	// The matches, over `entries e`: every row in the projects with no words; else the text matches and the exact rows.
	const matched: Where = listing
		? { sql: "e.project_uid IN (SELECT value FROM json_each(?))", params: [projects] }
		: {
				sql: `e.project_uid IN (SELECT value FROM json_each(?)) AND (e.id IN (SELECT rowid FROM texts
					WHERE texts MATCH ?) OR e.id IN (SELECT value FROM json_each(?)))`,
				params: [projects, terms, skip],
			};
	const count = (
		extra: Where,
		select = "count(*) AS n",
		group = "",
	): { value: string; n: number }[] =>
		db
			.prepare(`SELECT ${select} FROM entries e WHERE ${matched.sql} AND ${extra.sql} ${group}`)
			.all(...matched.params, ...extra.params) as { value: string; n: number }[];

	const textWhere = listing
		? `e.project_uid IN (SELECT value FROM json_each(?)) AND e.id NOT IN (SELECT value FROM json_each(?))`
		: `texts MATCH ? AND e.project_uid IN (SELECT value FROM json_each(?))
			AND e.id NOT IN (SELECT value FROM json_each(?))`;
	const textParams: SQLInputValue[] = listing ? [projects, skip] : [terms, projects, skip];
	const from = listing ? "entries e" : "texts JOIN entries e ON e.id = texts.rowid";
	const total = Number(
		(
			db
				.prepare(`SELECT count(*) AS n FROM ${from} WHERE ${textWhere} AND ${where.sql}`)
				.get(...textParams, ...where.params) as { n: number }
		).n,
	);
	const extras: {
		kinds?: Record<IndexEntry["kind"], number>;
		types?: string[];
		facets?: NonNullable<IndexAnswer["facets"]>;
	} = {};
	if (filter !== undefined) {
		const kinds: Record<IndexEntry["kind"], number> = { issue: 0, document: 0, comment: 0 };
		for (const row of count(
			filterWhere(filter, "kinds"),
			"e.kind AS value, count(*) AS n",
			"GROUP BY e.kind",
		)) {
			kinds[row.value as IndexEntry["kind"]] = Number(row.n);
		}
		extras.kinds = kinds;
		if (filter.type !== null) {
			extras.types = (
				db
					.prepare(
						`SELECT DISTINCT e.issue_type AS t FROM entries e WHERE e.project_uid IN (SELECT value FROM json_each(?))
						AND e.kind = 'issue' AND e.issue_type IS NOT NULL ORDER BY e.issue_type`,
					)
					.all(projects) as { t: string }[]
			).map((row) => row.t);
		}
		if (filter.facets !== null) {
			const issues = (omit: Omit): Where => {
				const w = filterWhere(filter, omit);
				return { sql: `e.kind = 'issue' AND ${w.sql}`, params: w.params };
			};
			const facet = (omit: Omit, value: string, group: string, extraSql = "") => {
				const w = issues(omit);
				return counted(
					count(
						{ sql: `${w.sql}${extraSql}`, params: w.params },
						`${value} AS value, count(*) AS n`,
						group,
					),
				);
			};
			const holders = issues("uids");
			extras.facets = {
				status: facet("status", "e.status", "GROUP BY e.status", " AND e.status IS NOT NULL"),
				type: facet(
					"type",
					"e.issue_type",
					"GROUP BY e.issue_type",
					" AND e.issue_type IS NOT NULL",
				),
				label: (() => {
					const w = issues(null);
					return counted(
						db
							.prepare(
								`SELECT l.value AS value, count(*) AS n FROM entries e, json_each(e.labels_fold) l
								WHERE ${matched.sql} AND ${w.sql} GROUP BY l.value`,
							)
							.all(...matched.params, ...w.params) as { value: string; n: number }[],
					);
				})(),
				assignee: facet(
					"assignee",
					"min(e.assignee)",
					"GROUP BY e.assignee_fold",
					" AND e.assignee_fold IS NOT NULL",
				),
				holder: counted(
					filter.facets.holders.map(({ name, uids }) => ({
						value: name,
						n:
							count({
								sql: `${holders.sql} AND e.uid IN (SELECT value FROM json_each(?))`,
								params: [...holders.params, JSON.stringify(uids)],
							})[0]?.n ?? 0,
					})),
				),
			};
		}
	}
	// The page is of the whole answer, the exact rows first.
	const offset = Math.max(0, query.offset - exact.length);
	const limit = query.limit - Math.max(0, Math.min(exact.length - query.offset, query.limit));
	if (limit <= 0) return { exact, rows: [], total, ...extras };
	if (listing) {
		// No words: issues in their project's manual order (ADR 0018), then documents and comments by path.
		const rows = (
			db
				.prepare(
					`SELECT ${COLUMNS} FROM entries e WHERE ${textWhere} AND ${where.sql}
					ORDER BY CASE e.kind WHEN 'issue' THEN 0 WHEN 'document' THEN 1 ELSE 2 END, e.project_uid,
						e.archived_at IS NOT NULL, e.place IS NULL, e.place, e.path LIMIT ? OFFSET ?`,
				)
				.all(...textParams, ...where.params, limit, offset) as unknown as RowData[]
		).map(rowOf);
		return { exact, rows, total, ...extras };
	}
	const page = (
		db
			.prepare(
				`SELECT e.id FROM texts JOIN entries e ON e.id = texts.rowid WHERE ${textWhere} AND ${where.sql}
				ORDER BY ${TIER}, e.archived_at IS NOT NULL, ${LINKS} DESC, bm25(texts, ${WEIGHTS}), e.project_uid, e.path
				LIMIT ? OFFSET ?`,
			)
			.all(
				...textParams,
				...where.params,
				`{ref title} : (${terms})`,
				`{headings labels} : (${terms})`,
				limit,
				offset,
			) as { id: number }[]
	).map((row) => row.id);
	// Marked only for the rows shown: highlight() returns a whole column. A long one comes as it is and is marked after.
	const column = (n: number, name: string, as: string): string =>
		`CASE WHEN length(texts.${name}) > ${MARKED_WHOLE_CHARS} THEN NULL
			ELSE highlight(texts, ${n}, '${OPEN_MARK}', '${CLOSE_MARK}') END AS h${as},
		CASE WHEN length(texts.${name}) > ${MARKED_WHOLE_CHARS} THEN texts.${name} END AS l${as}`;
	const long = (text: string): string =>
		highlightLong(text, {
			open: memory,
			tokenizer: TOKENIZER,
			phrases,
			openMark: OPEN_MARK,
			closeMark: CLOSE_MARK,
		});
	const marked = new Map(
		(
			db
				.prepare(
					`SELECT ${COLUMNS}, ${column(4, "body", "b")}, ${column(1, "title", "t")}
				FROM texts JOIN entries e ON e.id = texts.rowid
				WHERE texts MATCH ? AND e.id IN (SELECT value FROM json_each(?))`,
				)
				.all(terms, JSON.stringify(page)) as unknown as (Required<RowData> & {
				readonly lb: string | null;
				readonly lt: string | null;
			})[]
		).map((row) => [
			row.id,
			{
				...row,
				hb: row.lb === null ? row.hb : long(row.lb),
				ht: row.lt === null ? row.ht : long(row.lt),
			},
		]),
	);
	const rows = page.flatMap((id) => {
		const row = marked.get(id);
		return row === undefined ? [] : [rowOf(row)];
	});
	return { exact, rows, total, ...extras };
}

function rowOf(row: RowData): IndexRow {
	return {
		projectUid: row.project_uid,
		kind: row.kind,
		path: row.path,
		id: row.ref_id,
		uid: row.uid,
		status: row.status,
		mount: row.mount,
		title: row.title,
		archivedAt: row.archived_at,
		...(row.kind === "comment"
			? {
					comment: {
						issueUid: row.parent_uid,
						issueId: row.issue_id,
						issueTitle: row.issue_title,
						actor: row.actor,
						createdAt: row.created_at,
					},
				}
			: {}),
		matches:
			row.hb === undefined || row.ht === undefined
				? null
				: { body: unmarked(row.hb), title: marked(row.ht) },
		head: row.head,
		headings: headingsOf(row.headings),
	};
}

/**
 * A highlighted column with its markers taken out, as it was indexed (white space kept, so the headings' places hold),
 * and each marked match as a `[start, end)` range of it.
 */
export function unmarked(highlighted: string): MarkedText {
	let text = "";
	const highlights: [number, number][] = [];
	let start = -1;
	for (const char of highlighted) {
		if (char === OPEN_MARK) {
			start = text.length;
		} else if (char === CLOSE_MARK) {
			if (start >= 0 && text.length > start) highlights.push([start, text.length]);
			start = -1;
		} else {
			text += char;
		}
	}
	return { text, highlights };
}

/** The headings `put` wrote; none for anything else. */
function headingsOf(json: string): IndexHeading[] {
	try {
		const value: unknown = JSON.parse(json);
		if (!Array.isArray(value)) return [];
		return value.flatMap((item: unknown) =>
			Array.isArray(item) &&
			typeof item[0] === "number" &&
			typeof item[1] === "number" &&
			typeof item[2] === "string"
				? [{ at: item[0], end: item[1], text: item[2] }]
				: [],
		);
	} catch {
		return [];
	}
}

/**
 * A snippet with its markers taken out, on one line: runs of white space become one space, and each marked match
 * becomes a `[start, end)` range of the plain text.
 */
export function marked(snippet: string): MarkedText {
	let text = "";
	const highlights: [number, number][] = [];
	let start = -1;
	let space = false;
	for (const char of snippet) {
		if (char === OPEN_MARK) {
			if (space && text.length > 0) text += " ";
			space = false;
			start = text.length;
		} else if (char === CLOSE_MARK) {
			if (start >= 0 && text.length > start) highlights.push([start, text.length]);
			start = -1;
		} else if (/\s/u.test(char)) {
			space = true;
		} else {
			if (space && text.length > 0) text += " ";
			space = false;
			text += char;
		}
	}
	return { text, highlights };
}

/**
 * A project's indexed issues by file name, each with its links (`doc show`'s reverse side), its `blocked_by` and its
 * `parent_uid` (the lookup by UID).
 */
function readIssueLinks(db: DatabaseSync, projectUid: string): Map<string, IndexedIssue> {
	const issues = new Map<string, { -readonly [K in keyof IndexedIssue]: IndexedIssue[K] }>();
	const rows = db
		.prepare(
			`SELECT id, path, stamp, ref_id, uid, status, title, blocked_by, parent_uid FROM entries
			WHERE project_uid = ? AND kind = 'issue'`,
		)
		.all(projectUid) as {
		id: number;
		path: string;
		stamp: string;
		ref_id: string | null;
		uid: string | null;
		status: string | null;
		title: string | null;
		blocked_by: string;
		parent_uid: string | null;
	}[];
	const byId = new Map<number, Record<string, { paths: string[]; lines: (number | null)[] }>>();
	for (const row of rows) {
		const blockedBy = listOf(row.blocked_by);
		// A row whose list can't be read stands in for nothing: the caller reads that file.
		if (blockedBy === null) continue;
		const links: string[] = [];
		const bodyLinks: string[] = [];
		const wikiLinks: string[] = [];
		const bodyLinkLines: (number | null)[] = [];
		const wikiLinkLines: (number | null)[] = [];
		byId.set(row.id, {
			documents: { paths: links, lines: [] },
			body: { paths: bodyLinks, lines: bodyLinkLines },
			wiki: { paths: wikiLinks, lines: wikiLinkLines },
		});
		issues.set(row.path, {
			stamp: row.stamp,
			id: row.ref_id,
			uid: row.uid,
			title: row.title,
			status: row.status,
			links,
			bodyLinks,
			wikiLinks,
			bodyLinkLines,
			wikiLinkLines,
			blockedBy,
			parentUid: row.parent_uid,
		});
	}
	for (const link of linkRows(db, projectUid, "issue")) {
		const list = byId.get(link.entry_id)?.[link.kind];
		list?.paths.push(link.path);
		list?.lines.push(link.line);
	}
	return issues;
}

/** A project's indexed documents by path, each with the document paths and wiki targets its body links to (ADR 0027). */
function readDocumentLinks(db: DatabaseSync, projectUid: string): Map<string, IndexedDocument> {
	const documents = new Map<string, IndexedDocument>();
	const rows = db
		.prepare(
			"SELECT id, path, stamp, title FROM entries WHERE project_uid = ? AND kind = 'document'",
		)
		.all(projectUid) as { id: number; path: string; stamp: string; title: string | null }[];
	const byId = new Map<number, Record<string, { paths: string[]; lines: (number | null)[] }>>();
	for (const row of rows) {
		const bodyLinks: string[] = [];
		const wikiLinks: string[] = [];
		const bodyLinkLines: (number | null)[] = [];
		const wikiLinkLines: (number | null)[] = [];
		byId.set(row.id, {
			body: { paths: bodyLinks, lines: bodyLinkLines },
			wiki: { paths: wikiLinks, lines: wikiLinkLines },
		});
		documents.set(row.path, {
			stamp: row.stamp,
			title: row.title,
			bodyLinks,
			wikiLinks,
			bodyLinkLines,
			wikiLinkLines,
		});
	}
	for (const link of linkRows(db, projectUid, "document")) {
		const list = byId.get(link.entry_id)?.[link.kind];
		list?.paths.push(link.path);
		list?.lines.push(link.line);
	}
	return documents;
}

/** The link rows of a project's entries of one kind, in the order they were written. */
function linkRows(
	db: DatabaseSync,
	projectUid: string,
	kind: "issue" | "document",
): { entry_id: number; kind: string; path: string; line: number | null }[] {
	return db
		.prepare(
			`SELECT l.entry_id, l.kind, l.path, l.line FROM links l JOIN entries e ON e.id = l.entry_id
			WHERE e.project_uid = ? AND e.kind = ? ORDER BY l.rowid`,
		)
		.all(projectUid, kind) as {
		entry_id: number;
		kind: string;
		path: string;
		line: number | null;
	}[];
}

/** A JSON list of strings as `put` writes it; null for anything else. */
function listOf(json: string): string[] | null {
	try {
		const value: unknown = JSON.parse(json);
		return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : null;
	} catch {
		return null;
	}
}

function readProjects(db: DatabaseSync): IndexInspection["projects"] {
	const projects = new Map<string, { stamps: Map<IndexKey, string>; indexedAt: string | null }>();
	for (const row of db.prepare("SELECT uid, indexed_at FROM projects").all() as {
		uid: string;
		indexed_at: string;
	}[]) {
		projects.set(row.uid, { stamps: new Map(), indexedAt: row.indexed_at });
	}
	for (const row of db.prepare("SELECT project_uid, key, stamp FROM entries").all() as {
		project_uid: string;
		key: IndexKey;
		stamp: string;
	}[]) {
		let project = projects.get(row.project_uid);
		if (project === undefined) {
			project = { stamps: new Map(), indexedAt: null };
			projects.set(row.project_uid, project);
		}
		project.stamps.set(row.key, row.stamp);
	}
	return projects;
}

function configure(db: DatabaseSync): void {
	// A projection: a rollback journal (no -wal or -shm files, so a read-only look writes nothing) and NORMAL sync.
	db.exec("PRAGMA journal_mode = DELETE");
	db.exec("PRAGMA synchronous = NORMAL");
}

function createSchema(db: DatabaseSync): void {
	db.exec(`
		CREATE TABLE projects (uid TEXT PRIMARY KEY, indexed_at TEXT NOT NULL);
		CREATE TABLE entries (
			id INTEGER PRIMARY KEY,
			project_uid TEXT NOT NULL,
			key TEXT NOT NULL,
			kind TEXT NOT NULL,
			path TEXT NOT NULL,
			stamp TEXT NOT NULL,
			ref_id TEXT,
			id_key TEXT,
			uid TEXT,
			status TEXT,
			mount TEXT,
			title TEXT,
			blocked_by TEXT NOT NULL DEFAULT '[]',
			parent_uid TEXT,
			actor TEXT,
			created_at TEXT,
			path_fold TEXT NOT NULL,
			path_nfc TEXT NOT NULL,
			searchable INTEGER NOT NULL,
			head TEXT NOT NULL,
			headings TEXT NOT NULL DEFAULT '[]',
			issue_type TEXT,
			assignee TEXT,
			assignee_fold TEXT,
			labels_fold TEXT NOT NULL DEFAULT '[]',
			place TEXT,
			unread TEXT NOT NULL DEFAULT '',
			archived_at TEXT,
			UNIQUE (project_uid, key)
		);
		CREATE INDEX entries_id_key ON entries (id_key);
		CREATE INDEX entries_uid ON entries (uid);
		CREATE INDEX entries_path_fold ON entries (path_fold);
		CREATE TABLE links (entry_id INTEGER NOT NULL, kind TEXT NOT NULL, path TEXT NOT NULL, line INTEGER,
			UNIQUE (entry_id, kind, path));
		CREATE INDEX links_path ON links (path);
		CREATE TABLE deps (entry_id INTEGER NOT NULL, uid TEXT NOT NULL, UNIQUE (entry_id, uid));
		CREATE INDEX deps_uid ON deps (uid);
		CREATE VIRTUAL TABLE texts USING fts5(ref, title, labels, headings, body,
			tokenize = '${TOKENIZER}');
		PRAGMA application_id = ${APPLICATION_ID};
		PRAGMA user_version = ${INDEX_SCHEMA_VERSION};
	`);
}

/** Drops every table an earlier version made (their indexes go with them): what is left is an empty database. */
function dropSchema(db: DatabaseSync): void {
	const tables = (virtual: boolean): string[] =>
		(
			db
				.prepare(
					"SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
				)
				.all() as { name: string; sql: string | null }[]
		)
			.filter(
				(row) => (row.sql?.toUpperCase().startsWith("CREATE VIRTUAL TABLE") ?? false) === virtual,
			)
			.map((row) => row.name);
	// Virtual tables first: dropping one drops its shadow tables.
	for (const name of tables(true)) db.exec(`DROP TABLE "${name.replaceAll('"', '""')}"`);
	for (const name of tables(false)) db.exec(`DROP TABLE "${name.replaceAll('"', '""')}"`);
	for (const row of db.prepare("SELECT name FROM sqlite_schema WHERE type = 'view'").all() as {
		name: string;
	}[]) {
		db.exec(`DROP VIEW "${row.name.replaceAll('"', '""')}"`);
	}
}

function writable(path: string): boolean {
	try {
		accessSync(path, constants.W_OK);
		return true;
	} catch {
		return false;
	}
}

function snapshot<T>(db: DatabaseSync, work: () => T): T {
	db.exec("BEGIN");
	try {
		return work();
	} finally {
		if (db.isTransaction) db.exec("COMMIT");
	}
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

const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;

function sqliteCode(error: unknown): number | undefined {
	return typeof error === "object" && error !== null && "errcode" in error
		? Number(error.errcode) & 0xff
		: undefined;
}

function noFts5(): PortFailure {
	return unavailable(
		"no_fts5",
		"This Node's SQLite has no FTS5 full-text search, which ShipFR's search needs.",
		"Use an official Node.js build: its SQLite includes FTS5. Everything else in ShipFR works without it.",
	);
}

function unavailable(reason: string, message: string, hint?: string): PortFailure {
	return new PortFailure({
		code: "store.index_unavailable",
		message,
		...(hint === undefined ? {} : { hint }),
		details: { reason },
	});
}

function busy(why: string): PortFailure {
	return new PortFailure({
		code: "store.locked",
		message: `The search index is busy: another ShipFR process held it too long (${why}).`,
		hint: "Try again in a moment.",
	});
}

function reasonOf(error: unknown): string {
	const code = errorCode(error);
	const message = error instanceof Error ? error.message : String(error);
	return code === undefined || message.includes(code) ? message : `${code}: ${message}`;
}
