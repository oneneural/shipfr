import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import {
	BACKUP_LEFT_OUT,
	type BackupCreated,
	type BackupList,
	type BackupManifest,
	type BackupRuntime,
	type Envelope,
	type ExportManifest,
} from "@shipfr/contracts";
import type { BackupRowsReader } from "@shipfr/core";
import { BROWSER_KEY_FILE, createBrowserKey, nodeFolderGuard } from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { expectMode, expectPrivate } from "../../../test/private.ts";
import { main } from "../src/compose.ts";
import { failed, machine, snapshot, success } from "./harness.ts";
import { bin, serviceFiles, shipfr, startService, until } from "./service-harness.ts";

// SHIP-345.3, ADR 0032: `shipfr backup create` and `backup list` from a project folder, through the service's HTTP API
// and over MCP. A backup is the content part as `export archive` writes it and shipfr-backup/ beside it, written only
// into the data folder's backups/ (0700, the file 0600) unless the CLI's own --output names a file; it never replaces
// one, a dry run writes nothing, and the review key's bytes are in no output, log or event.

type M = ReturnType<typeof machine>;

const UNZIP = spawnSync("unzip", ["-v"], { stdio: "ignore" }).error === undefined;

/** A review key whose encodings no other test value holds. */
const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 59 + 3) & 0xff));
const KEY_ID = createHash("sha256").update(KEY).digest("hex").slice(0, 16);
const KEY_FORMS = [KEY.toString("hex"), KEY.toString("base64"), KEY.toString("base64url")];

function expectNoKey(text: string, where: string): void {
	for (const form of KEY_FORMS) expect(text.includes(form), `${where} holds the key`).toBe(false);
}

/** Every file of the data folder but the key and the backups: none may hold the key in any form. */
function expectNoKeyInDataFolder(m: M): void {
	const walk = (folder: string): void => {
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			const path = join(folder, entry.name);
			if (entry.isDirectory()) {
				if (entry.name !== "backups") walk(path);
			} else if (entry.isFile() && entry.name !== "review.key") {
				const bytes = readFileSync(path);
				expect(bytes.includes(KEY), `${path} holds the key's bytes`).toBe(false);
				expectNoKey(bytes.toString("latin1"), path);
			}
		}
	};
	walk(m.data);
}

/** The atlas fixture registered, with an issue body naming a local image, a claim and the review key. */
async function atlas(m: M): Promise<string> {
	const root = m.project("atlas");
	expect((await m.run(["project", "add"], root)).code).toBe(0);
	mkdirSync(join(root, "assets"));
	writeFileSync(join(root, "assets", "shot.png"), Buffer.from("89504e470d0a1a0a0000000d", "hex"));
	appendFileSync(
		join(root, ".shipfr", "issues", "ATL-9-write-the-readme.md"),
		"\n![shot](assets/shot.png)\n",
	);
	const claimed = await m.run(["issue", "claim", "ATL-43", "--actor", "ship-cl"], root);
	expect(claimed.code, claimed.stderr).toBe(0);
	writeFileSync(join(m.data, "review.key"), KEY, { mode: 0o600 });
	return root;
}

/** The data folder's files, less SQLite's `-wal` and `-shm`, which a read may add beside a store (as other reads do). */
const dataFiles = (m: M): Record<string, string> =>
	Object.fromEntries(
		Object.entries(snapshot(m.data)).filter(
			([path]) => path !== "." && !path.endsWith("-shm") && !path.endsWith("-wal"),
		),
	);

/** One entry's bytes, through unzip. */
const unzipped = (zip: string, entry: string): Buffer =>
	execFileSync("unzip", ["-p", zip, entry], { maxBuffer: 64 * 1024 * 1024 });

/** `shipfr <args>` in-process, as `machine().run` does, with a hook on the backup's runtime-rows read. */
async function runWithRows(
	m: M,
	args: readonly string[],
	cwd: string,
	wrap: (rows: BackupRowsReader) => BackupRowsReader,
): Promise<{ code: number; stdout: string; stderr: string }> {
	let stdout = "";
	let stderr = "";
	const code = await main({
		argv: args,
		cwd,
		env: { HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1" },
		platform: process.platform,
		home: m.home,
		stdout: { write: (text: string) => (stdout += text), isTTY: false },
		stderr: { write: (text: string) => (stderr += text), isTTY: false },
		clock: { now: () => new Date("2026-11-29T12:00:00.500Z") },
		backupRows: wrap,
	});
	return { code, stdout, stderr };
}

/** MCP's `shipfr mcp start` from `cwd`, and a call that answers the envelope's data or throws its error. */
async function mcpAgent(m: M, cwd: string) {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [bin, "mcp", "start", "--actor", "dana"],
		cwd,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: m.home,
			SHIPFR_HOME: m.data,
			NO_COLOR: "1",
		}),
		stderr: "pipe",
	});
	const client = new Client({ name: "claude-code", version: "0" });
	await client.connect(transport);
	agents.push(client);
	return async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
		const result = await client.callTool({ name, arguments: args });
		const envelope = result.structuredContent as unknown as Envelope<T>;
		if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
		return envelope.data;
	};
}

/** Every file or folder under `folder` whose name starts with `prefix`. */
function namedUnder(folder: string, prefix: string): string[] {
	const found: string[] = [];
	for (const entry of readdirSync(folder, { withFileTypes: true })) {
		const path = join(folder, entry.name);
		if (entry.name.startsWith(prefix)) found.push(path);
		if (entry.isDirectory() && !entry.isSymbolicLink()) found.push(...namedUnder(path, prefix));
	}
	return found;
}

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

describe("shipfr backup create and backup list", () => {
	it.skipIf(!UNZIP)(
		"backs the project up into backups/ with its runtime state and key, and lists it (AC-1, AC-2, AC-4)",
		async () => {
			const m = machine();
			const root = await atlas(m);
			const before = snapshot(root);

			const run = await m.run(["backup", "create", "--json"], root);
			expect(run.code, run.stderr).toBe(0);
			expectNoKey(run.stdout + run.stderr, "backup create --json");
			expect(snapshot(root)).toStrictEqual(before);
			const envelope = success<BackupCreated>(run);
			const result = envelope.data;
			const backups = join(m.data, "backups");
			expect(result.path).toBe(join(backups, "ATL-20261129T120000Z.zip"));
			expect(envelope.meta.warnings.map((w) => w.code)).toContain("backup.holds_review_key");
			const zip = result.path as string;
			await expectPrivate(backups, 0o700, nodeFolderGuard.read);
			await expectPrivate(zip, 0o600, nodeFolderGuard.read);
			expect(result.size).toBe(statSync(zip).size);
			expect(result.review_key).toEqual({ included: true, key_id: KEY_ID });

			// Two top folders: the project's, which is export archive's, and shipfr-backup/.
			expect(execFileSync("unzip", ["-tq", zip], { encoding: "utf8" })).toContain(
				"No errors detected",
			);
			const names = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).trim().split("\n");
			expect(new Set(names.map((name) => name.split("/")[0]))).toEqual(
				new Set(["atlas", "shipfr-backup"]),
			);
			expect(names).toContain("atlas/assets/shot.png");
			expect(names.slice(-3)).toEqual([
				"shipfr-backup/backup.json",
				"shipfr-backup/runtime.json",
				"shipfr-backup/review.key",
			]);
			expect(unzipped(zip, "shipfr-backup/review.key")).toEqual(KEY);

			// The content part checks against its manifest, file by file.
			const content = JSON.parse(
				unzipped(zip, "atlas/shipfr-export.json").toString("utf8"),
			) as ExportManifest;
			for (const file of content.files) {
				const bytes = unzipped(zip, `atlas/${file.path}`);
				expect(createHash("sha256").update(bytes).digest("hex"), file.path).toBe(file.sha256);
				expect(bytes).toEqual(readFileSync(join(root, file.path)));
			}
			expect(content.files.find((f) => f.path === "assets/shot.png")?.role).toBe("image");

			const manifest = JSON.parse(
				unzipped(zip, "shipfr-backup/backup.json").toString("utf8"),
			) as BackupManifest;
			const runtimeBytes = unzipped(zip, "shipfr-backup/runtime.json");
			expect(manifest).toMatchObject({
				shipfr_backup: 1,
				project: { key: "ATL", name: "Atlas" },
				root: "atlas",
				content_revision: content.revision,
				runtime: {
					sha256: createHash("sha256").update(runtimeBytes).digest("hex"),
					schema: 7,
					counts: { claims: 1, executions: 0 },
				},
				review_key: { included: true, key_id: KEY_ID },
			});
			expect(manifest.left_out.map((item) => item.what)).toContain("browser_key");

			// The claim's row, without the holder's digest and never the CLI's token for it.
			const runtime = JSON.parse(runtimeBytes.toString("utf8")) as BackupRuntime;
			expect(runtime.claims).toHaveLength(1);
			expect(runtime.claims[0]).toMatchObject({ actor: "ship-cl", state: "held" });
			expect(runtime.claims[0]).not.toHaveProperty("holder");
			const holders = join(m.data, "holders");
			for (const name of existsSync(holders) ? readdirSync(holders) : []) {
				const token = readFileSync(join(holders, name), "utf8").trim();
				expect(runtimeBytes.toString("utf8")).not.toContain(token);
			}

			// The human answer and the list name the key only by its ID.
			const human = await m.run(["backup", "create"], root);
			expect(human.code, human.stderr).toBe(0);
			expectNoKey(human.stdout + human.stderr, "backup create");
			expect(human.stdout).toContain(`included, key ID ${KEY_ID}`);
			expect(human.stdout).toContain("ATL-20261129T120000Z-2.zip");
			expect(human.stderr).toContain("keep it like a password");

			const list = success<BackupList>(await m.run(["backup", "list", "--json"], root)).data;
			expect(list.folder).toBe(backups);
			expect(list.backups.map((b) => [b.name, b.review_key, b.problem])).toEqual([
				["ATL-20261129T120000Z-2.zip", true, null],
				["ATL-20261129T120000Z.zip", true, null],
			]);
			const listed = await m.run(["backup", "list"], root);
			expect(listed.stdout).toContain("2 backups in");
			expectNoKey(listed.stdout + listed.stderr, "backup list");
			expectNoKeyInDataFolder(m);
		},
	);

	it("writes --output in this process, never over a file, and leaves the key out with --no-review-key (AC-2)", async () => {
		const m = machine();
		const root = await atlas(m);
		const out = m.folder("out");
		const run = await m.run(
			[
				"backup",
				"create",
				"--output",
				relative(join(root, "src"), join(out, "atlas.zip")),
				"--no-review-key",
				"--json",
			],
			join(root, "src"),
		);
		expect(run.code, run.stderr).toBe(0);
		const result = success<BackupCreated>(run).data;
		const target = join(out, "atlas.zip");
		expect(result.path).toBe(target);
		expect(result.review_key).toEqual({ included: false, key_id: null });
		expectMode(target, 0o600);
		expect(success<BackupCreated>(run).meta.warnings.map((w) => w.code)).not.toContain(
			"backup.holds_review_key",
		);
		expect(existsSync(join(m.data, "backups"))).toBe(false);
		const bytes = readFileSync(target);
		expect(bytes.includes(KEY)).toBe(false);

		const again = await m.run(["backup", "create", "--output", target, "--json"], root);
		expect(again.code).toBe(4);
		expect(failed(again).error).toMatchObject({ code: "export.exists", details: { path: target } });
		expect(readFileSync(target)).toEqual(bytes);
		expect(readdirSync(out)).toEqual(["atlas.zip"]);
		const inside = await m.run(
			["backup", "create", "--output", join(root, ".shipfr", "b.zip"), "--json"],
			root,
		);
		expect(failed(inside).error.code).toBe("invalid_input");
		expect(existsSync(join(root, ".shipfr", "b.zip"))).toBe(false);
	});

	it("lists what a backup would hold and every link leaving it with --dry-run, and writes nothing (AC-3)", async () => {
		const m = machine();
		const root = await atlas(m);
		appendFileSync(
			join(root, ".shipfr", "issues", "ATL-9-write-the-readme.md"),
			"![up](../outside.png)\n",
		);
		const project = snapshot(root);
		const data = dataFiles(m);
		const run = await m.run(["backup", "create", "--dry-run", "--json"], root);
		expect(run.code, run.stderr).toBe(0);
		expect(snapshot(root)).toStrictEqual(project);
		expect(dataFiles(m)).toStrictEqual(data);
		expectNoKey(run.stdout + run.stderr, "backup create --dry-run");
		const result = success<BackupCreated>(run).data;
		expect(result).toMatchObject({
			dry_run: true,
			path: null,
			size: null,
			review_key: { included: true, key_id: KEY_ID },
			runtime: { claims: 1 },
		});
		expect(result.links_leaving).toContainEqual({
			kind: "image",
			from: ".shipfr/issues/ATL-9-write-the-readme.md",
			to: "../outside.png",
			at_source: "unresolved",
			why: "outside_root",
		});
		expect(result.left_out.map((item) => item.what)).toEqual([
			"claim_holders",
			"holder_tokens",
			"receipts",
			"journal",
			"runner_checkins",
			"decisions",
			"activity",
			"search_index",
			"machine_paths",
			"browser_key",
			"service",
			"git",
			"other_mount_files",
			"bound_repository_documents",
		]);
		const human = await m.run(["backup", "create", "--dry-run"], root);
		expect(human.stdout).toContain("A backup of ATL  Atlas would hold");
		expect(human.stdout).toContain("Links leaving the backup (1)");
		expect(human.stdout).toContain("Nothing was written.");
		expect(dataFiles(m)).toStrictEqual(data);
	});

	it("stops with export.changed when a project file changes between the passes, on real files, leaving no file (AC-2)", async () => {
		const m = machine();
		const root = await atlas(m);
		const issue = join(root, ".shipfr", "issues", "ATL-42-add-email-sign-in.md");
		const changeBetweenPasses = (rows: BackupRowsReader): BackupRowsReader => ({
			readBackupRows: async (uid) => {
				appendFileSync(issue, "\nChanged while backing up.\n");
				return rows.readBackupRows(uid);
			},
		});
		const run = await runWithRows(m, ["backup", "create", "--json"], root, changeBetweenPasses);
		expect(run.code, run.stderr).toBe(4);
		const error = failed(run).error;
		expect(error.code).toBe("export.changed");
		expect(error.details).toMatchObject({ paths: [".shipfr/issues/ATL-42-add-email-sign-in.md"] });
		expect(readdirSync(join(m.data, "backups"))).toEqual([]);

		const out = m.folder("out");
		const target = join(out, "atlas.zip");
		const viaOutput = await runWithRows(
			m,
			["backup", "create", "--output", target, "--json"],
			root,
			changeBetweenPasses,
		);
		expect(failed(viaOutput).error.code).toBe("export.changed");
		expect(readdirSync(out)).toEqual([]);
	});

	it.skipIf(!UNZIP)(
		"keeps the backup in backups/ when the descriptor's key is a path, from the CLI, HTTP and MCP",
		async () => {
			const m = machine();
			const root = await atlas(m);
			const descriptor = join(root, ".shipfr", "project.md");
			writeFileSync(
				descriptor,
				readFileSync(descriptor, "utf8").replace('key: "ATL"', 'key: "../../../escaped"'),
			);
			const backups = join(m.data, "backups");
			const inBackups = (path: string | null): void => {
				expect(dirname(path ?? "")).toBe(backups);
				expect(path?.slice(backups.length + 1)).toMatch(/^atlas-\d{8}T\d{6}Z(-\d+)?\.zip$/);
			};

			const cli = await m.run(["backup", "create", "--json"], root);
			expect(cli.code, cli.stderr).toBe(0);
			inBackups(success<BackupCreated>(cli).data.path);

			const service = await startService(m);
			const record = serviceFiles(m).read();
			if (record === null) throw new Error("no service record");
			const response = await fetch(`${service.address}/v1/createBackup`, {
				method: "POST",
				headers: { authorization: `Bearer ${record.token}`, "content-type": "application/json" },
				body: JSON.stringify({ scope: { cwd: root } }),
			});
			expect(response.status).toBe(200);
			inBackups(((await response.json()) as { value: BackupCreated }).value.path);

			const tool = await mcpAgent(m, root);
			inBackups((await tool<BackupCreated>("backup_create", {})).path);
			await agents.splice(0)[0]?.close();
			shipfr(["service", "stop"], root, m);

			expect(readdirSync(backups)).toHaveLength(3);
			expect(namedUnder(dirname(m.home), "escaped")).toEqual([]);
		},
	);

	it.skipIf(!UNZIP)(
		"writes only into backups/ through the service's HTTP API and MCP, and no answer, log or event holds the key (AC-2, AC-4)",
		async () => {
			const m = machine();
			const root = await atlas(m);
			const service = await startService(m);
			const record = serviceFiles(m).read();
			if (record === null) throw new Error("no service record");
			const post = async (method: string, body: unknown) => {
				const response = await fetch(`${service.address}/v1/${method}`, {
					method: "POST",
					headers: { authorization: `Bearer ${record.token}`, "content-type": "application/json" },
					body: JSON.stringify(body),
				});
				const text = await response.text();
				expectNoKey(text, `POST /v1/${method}`);
				return {
					status: response.status,
					body: JSON.parse(text) as Envelope<unknown> & { ok: boolean },
				};
			};

			// Every event the service sends while backups are made, read to the end below.
			const stream = new AbortController();
			const events = await fetch(`${service.address}/v1/events`, {
				headers: { authorization: `Bearer ${record.token}` },
				signal: stream.signal,
			});
			expect(events.status).toBe(200);
			let eventText = "";
			const reading = (async () => {
				const decoder = new TextDecoder();
				try {
					for await (const chunk of events.body as unknown as AsyncIterable<Uint8Array>) {
						eventText += decoder.decode(chunk, { stream: true });
					}
				} catch {
					// Aborted at the end of the test.
				}
			})();

			const made = await post("createBackup", { scope: { cwd: root } });
			expect(made.status).toBe(200);
			const created = (made.body as unknown as { value: BackupCreated }).value;
			expect(created.path?.startsWith(join(m.data, "backups", "ATL-"))).toBe(true);
			await expectPrivate(created.path as string, 0o600, nodeFolderGuard.read);
			expect(unzipped(created.path as string, "shipfr-backup/review.key")).toEqual(KEY);

			// No route writes a path its caller names.
			const named = await post("createBackup", {
				scope: { cwd: root },
				output: join(m.home, "elsewhere.zip"),
			});
			expect(named.status).toBe(400);
			expect(existsSync(join(m.home, "elsewhere.zip"))).toBe(false);
			// A page can't make or list a backup.
			const fromPage = await fetch(`${service.address}/v1/listBackups`, {
				method: "POST",
				headers: { "content-type": "application/json", origin: service.address },
				body: "{}",
			});
			expect(fromPage.status).toBe(401);

			// The CLI goes through the running service for backups/, as MCP does.
			const viaCli = shipfr(["backup", "create", "--json"], root, m);
			expect(viaCli.code, viaCli.stderr).toBe(0);
			expectNoKey(viaCli.stdout + viaCli.stderr, "backup create through the service");

			const transport = new StdioClientTransport({
				command: process.execPath,
				args: [bin, "mcp", "start", "--actor", "dana"],
				cwd: root,
				env: childEnv({
					PATH: process.env.PATH ?? "",
					HOME: m.home,
					SHIPFR_HOME: m.data,
					NO_COLOR: "1",
				}),
				stderr: "pipe",
			});
			let mcpStderr = "";
			transport.stderr?.on("data", (chunk: Buffer) => {
				mcpStderr += chunk.toString("utf8");
			});
			const client = new Client({ name: "claude-code", version: "0" });
			await client.connect(transport);
			agents.push(client);
			const tool = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
				const result = await client.callTool({ name, arguments: args });
				const text = (result.content as { type: string; text: string }[])[0]?.text ?? "";
				expectNoKey(text, name);
				const envelope = result.structuredContent as unknown as Envelope<T>;
				if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
				return envelope.data;
			};
			const dry = await tool<BackupCreated>("backup_create", { dry_run: true });
			expect(dry).toMatchObject({ dry_run: true, path: null, review_key: { key_id: KEY_ID } });
			const viaMcp = await tool<BackupCreated>("backup_create", { review_key: false });
			expect(viaMcp.path?.startsWith(join(m.data, "backups"))).toBe(true);
			expect(viaMcp.review_key.included).toBe(false);
			const list = await tool<BackupList>("backup_list", {});
			expect(list.backups).toHaveLength(3);
			expect(list.backups.filter((b) => b.review_key === false)).toHaveLength(1);
			const refused = await client.callTool({
				name: "backup_create",
				arguments: { output: join(m.home, "x.zip") },
			});
			expect(refused.isError).toBe(true);
			expect(existsSync(join(m.home, "x.zip"))).toBe(false);
			await client.close();
			agents.splice(0);
			expectNoKey(mcpStderr, "mcp start's standard error");

			// A write still arrives on the stream, so it was open throughout.
			const comment = await post("addComment", {
				scope: { cwd: root },
				ref: "ATL-42",
				body: "Backed up.",
				author: { actor: "dana", via: "cli" },
			});
			expect(comment.status).toBe(200);
			await until(() => eventText.includes("ATL-42"), 30_000);
			stream.abort();
			await reading;
			expectNoKey(eventText, "the event stream");

			// The service's log and event files, and every other file of the data folder.
			shipfr(["service", "stop"], root, m);
			expectNoKeyInDataFolder(m);
		},
	);
});

// ADR 0032 and 0033: the web app's browser key seals two preferences on this machine only. A backup never holds it,
// in any entry or encoding, lists it as left out with why, and leaves the file as it was.
describe("shipfr backup create and the browser key", () => {
	it.skipIf(!UNZIP)("leaves browser.key out and lists it as left_out: browser_key", async () => {
		const m = machine();
		const root = await atlas(m);
		const made = await createBrowserKey(m.data).read();
		if (!made.ok) throw new Error(made.error.message);
		const path = join(m.data, BROWSER_KEY_FILE);
		const key = readFileSync(path);
		expect(key).toHaveLength(32);
		const forms = [key.toString("hex"), key.toString("base64"), key.toString("base64url")];

		const run = await m.run(["backup", "create", "--json"], root);
		expect(run.code, run.stderr).toBe(0);
		for (const form of forms) expect(run.stdout + run.stderr).not.toContain(form);
		const zip = success<BackupCreated>(run).data.path as string;

		const names = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).trim().split("\n");
		expect(names.filter((name) => name.endsWith(BROWSER_KEY_FILE))).toEqual([]);
		for (const name of names.filter((entry) => !entry.endsWith("/"))) {
			const bytes = unzipped(zip, name);
			const text = bytes.toString("latin1");
			if (bytes.includes(key) || forms.some((form) => text.includes(form))) {
				expect.fail(`${name} holds the browser key`);
			}
		}

		const manifest = JSON.parse(
			unzipped(zip, "shipfr-backup/backup.json").toString("utf8"),
		) as BackupManifest;
		expect(manifest.left_out.filter((item) => item.what === "browser_key")).toEqual([
			{ what: "browser_key", why: BACKUP_LEFT_OUT.browser_key },
		]);
		expect(readFileSync(path)).toEqual(key);
		await expectPrivate(path, 0o600, nodeFolderGuard.read);
	});
});
