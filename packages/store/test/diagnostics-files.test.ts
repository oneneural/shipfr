import {
	chmodSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { keptMode } from "../../../test/private.ts";
import { createDiagnosticsFiles, DIAGNOSTICS_DATA_FILES } from "../src/index.ts";

// ADR 0033, SHIP-346.6: what `shipfr diagnostics` reads of the data folder. Files are looked at, never followed or
// changed; a credential is never opened; a SQLite file is read without being created.

const folders: string[] = [];
afterEach(() => {
	for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function dataFolder(): string {
	const root = mkdtempSync(join(tmpdir(), "shipfr-diagnostics-files-"));
	folders.push(root);
	return join(root, "data");
}

/** Every entry under a folder, with its bytes (or `folder/`), to show a read changed nothing. */
/** Each entry's modification time, to see that reading touched nothing. */
function mtimes(folder: string): Record<string, number> {
	return Object.fromEntries(
		readdirSync(folder, { recursive: true }).map((name) => [
			String(name),
			lstatSync(join(folder, String(name))).mtimeMs,
		]),
	);
}

function contents(folder: string): Record<string, string> {
	const out: Record<string, string> = {};
	const walk = (at: string, prefix: string): void => {
		for (const entry of readdirSync(at, { withFileTypes: true })) {
			const name = `${prefix}${entry.name}`;
			if (entry.isDirectory()) {
				out[`${name}/`] = "";
				walk(join(at, entry.name), `${name}/`);
			} else if (entry.isFile()) out[name] = bytesOf(join(at, entry.name));
			else out[name] = "other";
		}
	};
	walk(folder, "");
	return out;
}

/**
 * A file's bytes, or its size where Windows refuses the read because another handle locks a range of it (SQLite's
 * `-shm` beside a database a writer holds open in WAL mode). Linux and macOS never refuse it.
 */
function bytesOf(path: string): string {
	try {
		return readFileSync(path).toString("base64");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EBUSY") throw error;
		return `locked, ${lstatSync(path).size} bytes`;
	}
}

const SECRET = `ghp_${"b".repeat(36)}`;

describe("the data folder for diagnostics", () => {
	it("says a data folder that doesn't exist is absent, and creates nothing", async () => {
		const data = dataFolder();
		const files = createDiagnosticsFiles(data);
		const folder = await files.inspectDataFolder();
		expect(folder.exists).toBe(false);
		expect(folder.files.map((file) => file.name)).toEqual(
			DIAGNOSTICS_DATA_FILES.map((f) => f.name),
		);
		expect(folder.files.every((file) => file.kind === null && file.mode === null)).toBe(true);
		expect(folder.schemas).toEqual({ runtime: null, index: null, activity: null });
		expect(await files.readLog(200)).toBeNull();
		expect(await files.readSettings()).toEqual({
			readable: true,
			service: { port: null, network: false },
			limits: null,
			retention: null,
		});
		expect(readdirSync(join(data, ".."))).toEqual([]);
	});

	it("gives each file's kind, size, mode and owner, a credential's mode and owner only, and never follows a link", async () => {
		const data = dataFolder();
		mkdirSync(join(data, "service"), { recursive: true, mode: 0o700 });
		mkdirSync(join(data, "holders"), { mode: 0o755 });
		writeFileSync(join(data, "config.json"), '{"schema_version":1,"projects":[]}', { mode: 0o644 });
		writeFileSync(join(data, "review.key"), SECRET, { mode: 0o600 });
		writeFileSync(join(data, "service", "service.json"), `{"token":"${SECRET}"}`, { mode: 0o600 });
		symlinkSync(join(data, "review.key"), join(data, "browser.key"));
		chmodSync(join(data, "holders"), 0o755);
		const before = contents(data);
		const folder = await createDiagnosticsFiles(data).inspectDataFolder();
		const byName = new Map(folder.files.map((file) => [file.name, file]));
		const mode = (given: number): string => `0${keptMode(given).toString(8)}`;
		const owned = process.getuid === undefined ? null : true;
		expect(folder.exists).toBe(true);
		expect(byName.get("config.json")).toEqual({
			name: "config.json",
			credential: false,
			kind: "file",
			size: 34,
			mode: mode(0o644),
			owned,
		});
		expect(byName.get("review.key")).toEqual({
			name: "review.key",
			credential: true,
			kind: "file",
			size: null,
			mode: mode(0o600),
			owned,
		});
		// A link's own mode (0777 on Linux) says nothing about who can read what it points at.
		expect(byName.get("browser.key")).toMatchObject({ kind: "link", mode: null, size: null });
		expect(byName.get("holders/")).toMatchObject({
			kind: "folder",
			mode: mode(0o755),
			credential: true,
		});
		expect(byName.get("service/service.json")).toMatchObject({
			kind: "file",
			size: null,
			credential: true,
		});
		expect(byName.get("agents.json")).toMatchObject({ kind: null, size: null, owned: null });
		expect(JSON.stringify(folder)).not.toContain(SECRET);
		expect(contents(data)).toEqual(before);
	});

	it("reads each SQLite file's schema version without writing it, and null for one that isn't SQLite", async () => {
		const data = dataFolder();
		mkdirSync(data, { recursive: true });
		const db = new DatabaseSync(join(data, "runtime.sqlite"));
		db.exec("PRAGMA user_version = 7; CREATE TABLE t (x)");
		db.close();
		writeFileSync(join(data, "index.sqlite"), "not a database");
		// As the stores keep it: in WAL mode, closed, so no -wal or -shm is beside it.
		const activity = new DatabaseSync(join(data, "activity.sqlite"));
		activity.exec("PRAGMA journal_mode = WAL; PRAGMA user_version = 6; CREATE TABLE a (x)");
		activity.close();
		const before = contents(data);
		const times = mtimes(data);
		const { schemas } = await createDiagnosticsFiles(data).inspectDataFolder();
		expect(schemas).toEqual({ runtime: 7, index: null, activity: 6 });
		// Nothing written, touched or made beside them (a SQLite open of a WAL file would make its -shm).
		expect(contents(data)).toEqual(before);
		expect(mtimes(data)).toEqual(times);
	});

	it("reads a schema version while a writer holds the database open in WAL mode, taking no lock", async () => {
		const data = dataFolder();
		mkdirSync(data, { recursive: true });
		const writer = new DatabaseSync(join(data, "runtime.sqlite"));
		try {
			writer.exec("PRAGMA journal_mode = WAL; PRAGMA user_version = 7; CREATE TABLE t (x)");
			writer.exec("PRAGMA wal_checkpoint(TRUNCATE)");
			writer.exec("BEGIN EXCLUSIVE; INSERT INTO t VALUES (1)");
			const before = contents(data);
			const { schemas } = await createDiagnosticsFiles(data).inspectDataFolder();
			expect(schemas.runtime).toBe(7);
			expect(contents(data)).toEqual(before);
			writer.exec("COMMIT");
		} finally {
			writer.close();
		}
	});

	it("keeps the log's last lines and counts the ones before", async () => {
		const data = dataFolder();
		mkdirSync(join(data, "service"), { recursive: true });
		const lines = Array.from(
			{ length: 250 },
			(_, i) => `2026-12-08T10:00:00.000Z service: line ${i + 1}`,
		);
		writeFileSync(join(data, "service", "service.log"), `${lines.join("\n")}\n`);
		const log = await createDiagnosticsFiles(data).readLog(200);
		expect(log?.lines).toEqual(lines.slice(50));
		expect(log?.omitted).toBe(50);
		writeFileSync(join(data, "service", "service.log"), "one\ntwo");
		expect(await createDiagnosticsFiles(data).readLog(200)).toEqual({
			lines: ["one", "two"],
			omitted: 0,
		});
	});

	it("gives the service settings with their defaults, and limits and retention as written", async () => {
		const data = dataFolder();
		mkdirSync(data, { recursive: true });
		const limits = { document_bytes: 2_097_152 };
		writeFileSync(
			join(data, "config.json"),
			JSON.stringify({ schema_version: 1, projects: [], service: { network: true }, limits }),
		);
		expect(await createDiagnosticsFiles(data).readSettings()).toEqual({
			readable: true,
			service: { port: null, network: true },
			limits,
			retention: null,
		});
		writeFileSync(join(data, "config.json"), "{ not json");
		expect(await createDiagnosticsFiles(data).readSettings()).toEqual({
			readable: false,
			service: { port: null, network: false },
			limits: null,
			retention: null,
		});
	});
});
