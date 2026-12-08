import {
	chmodSync,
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
function contents(folder: string): Record<string, string> {
	const out: Record<string, string> = {};
	const walk = (at: string, prefix: string): void => {
		for (const entry of readdirSync(at, { withFileTypes: true })) {
			const name = `${prefix}${entry.name}`;
			if (entry.isDirectory()) {
				out[`${name}/`] = "";
				walk(join(at, entry.name), `${name}/`);
			} else if (entry.isFile()) out[name] = readFileSync(join(at, entry.name)).toString("base64");
			else out[name] = "other";
		}
	};
	walk(folder, "");
	return out;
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
		const owned = process.getuid === undefined ? null : true;
		expect(folder.exists).toBe(true);
		expect(byName.get("config.json")).toEqual({
			name: "config.json",
			credential: false,
			kind: "file",
			size: 34,
			mode: "0644",
			owned,
		});
		expect(byName.get("review.key")).toEqual({
			name: "review.key",
			credential: true,
			kind: "file",
			size: null,
			mode: "0600",
			owned,
		});
		expect(byName.get("browser.key")?.kind).toBe("link");
		expect(byName.get("holders/")).toMatchObject({
			kind: "folder",
			mode: "0755",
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
		const before = contents(data);
		const { schemas } = await createDiagnosticsFiles(data).inspectDataFolder();
		expect(schemas).toEqual({ runtime: 7, index: null, activity: null });
		expect(contents(data)).toEqual(before);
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
