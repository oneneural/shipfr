import { createHash } from "node:crypto";
import type {
	BackupCreated,
	BackupList,
	BackupManifest,
	BackupRuntime,
	ExportManifest,
	Outcome,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	type BackupFileRead,
	type BackupFolder,
	type BackupKeyReader,
	type BackupPorts,
	type BackupRowsRead,
	createShipfr,
	type MachinePaths,
	type PortFailure,
} from "../src/index.ts";
import { MemoryArchives, MemoryShipfrFiles } from "./archive-memory.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";
import { WINDOWS_PATHS } from "./windows-paths.ts";

// SHIP-345.3: `shipfr backup create` and `backup list` (ADR 0032). The content part as `export archive` writes it, the
// runtime part beside it, the key only in its entry, a dry run that writes nothing, and every failure leaving nothing.

const ROOT = "/home/dana/ShipFR/atlas";
const DATA = "/home/dana/.local/share/shipfr";
const BACKUPS = `${DATA}/backups`;
const OTHER_PROJECT = "019b3fa1-2ce8-7000-8000-0000000000ff";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** A review key whose every encoding is easy to find in text: 32 bytes no other test value holds. */
const KEY = new Uint8Array(Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 0xff));
const KEY_ID = createHash("sha256").update(KEY).digest("hex").slice(0, 16);
const KEY_FORMS = [
	Buffer.from(KEY).toString("hex"),
	Buffer.from(KEY).toString("base64"),
	Buffer.from(KEY).toString("base64url"),
];

const DESCRIPTOR = descriptorText(ATLAS_UID, "ATL", "Atlas", [
	"documentation:",
	"  - key: docs",
	"    path: docs",
	"repositories:",
	"  - key: atlas-code",
	"    remote: github.com/example/atlas",
]);

const CLAIM = {
	project_uid: ATLAS_UID,
	issue_uid: uid(1),
	generation: 2,
	state: "held",
	actor: "dana",
	via: "cli",
	holder: "9f".repeat(32),
	lease_ms: 3_600_000,
	claimed_at: "2026-11-29T10:00:00.000Z",
	renewed_at: "2026-11-29T10:00:00.000Z",
	expires_at: "2026-11-29T11:00:00.000Z",
	ended_at: null,
	ended_by: null,
	epoch: 2,
	agent: "ship-cl",
	session: null,
};
const EXECUTION = {
	uid: uid(900),
	project_uid: ATLAS_UID,
	issue_uid: uid(1),
	id: "ATL-1-e1",
	file: "ATL-1-e1.md",
	generation: 2,
	agent: "ship-cl",
	session: null,
	started_at: "2026-11-29T10:00:00.000Z",
	last_seen_at: "2026-11-29T10:30:00.000Z",
	ended_at: null,
	outcome: null,
	worktree_path: null,
	common_dir: null,
};
const EPOCH = {
	project_uid: ATLAS_UID,
	epoch: 2,
	rotated_at: "2026-11-28T09:00:00.000Z",
	reason: "recovery",
	rotated_by: "dana",
};

class MemoryBackupFolder implements BackupFolder {
	readonly path: string;
	ensured = 0;
	files: BackupFileRead[] = [];
	constructor(path: string = BACKUPS) {
		this.path = path;
	}
	async ensure(): Promise<string> {
		this.ensured += 1;
		return this.path;
	}
	async list(): Promise<readonly BackupFileRead[]> {
		return this.files;
	}
}

class MemoryKey implements BackupKeyReader {
	key: Uint8Array | null = KEY;
	failure: PortFailure | undefined;
	async readKey() {
		if (this.failure !== undefined) throw this.failure;
		return this.key === null
			? ({ kind: "none" } as const)
			: ({ kind: "read", bytes: this.key, keyId: KEY_ID } as const);
	}
}

/** Where the project and the data folder are, and the machine's path rules (none: `/`, as on macOS and Linux). */
interface Place {
	readonly root: string;
	readonly backups: string;
	readonly paths?: MachinePaths;
}

function atlas(projectKey = "ATL", place: Place = { root: ROOT, backups: BACKUPS }) {
	const root = place.root;
	const descriptor =
		projectKey === "ATL" ? DESCRIPTOR : DESCRIPTOR.replace('key: "ATL"', `key: "${projectKey}"`);
	const issue1 = issueText(1, {}, [
		"blocked_by:",
		`  - project_uid: "${OTHER_PROJECT}"`,
		`    issue_uid: "${uid(77)}"`,
		"documents:",
		'  - "docs/guide.md"',
	]).replace(
		"Body of 1.",
		"See [the guide](docs/guide.md).\n\n![sketch](assets/sketch.png)\n![big](assets/big.png)\n![up](../up.png)",
	);
	const issue2 = issueText(2, { milestone_uid: `"${uid(500)}"` }, [`parent_uid: "${uid(1)}"`]);
	const content = new MemoryContent()
		.descriptor(root, descriptor)
		.issue(root, "ATL-1-sign-in.md", issue1)
		.issue(root, "ATL-2-api.md", issue2)
		.document(root, "docs/guide.md", "# Guide\n")
		.document(root, "assets/sketch.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 7]))
		.document(root, "assets/big.png", new Uint8Array(10 * 1024 * 1024 + 1));
	const files = new MemoryShipfrFiles()
		.set(".shipfr/project.md", descriptor)
		.set(".shipfr/issues/ATL-1-sign-in.md", issue1)
		.set(".shipfr/issues/ATL-2-api.md", issue2)
		.set(
			".shipfr/comments/ATL-1-c1.md",
			`---\nschema_version: 1\nissue_uid: "${uid(1)}"\n---\nHi.\n`,
		)
		.set(".shipfr/reviews/ATL-1-r1.md", `---\nschema_version: 1\nissue_uid: "${uid(1)}"\n---\n`);
	const archives = new MemoryArchives();
	const folder = new MemoryBackupFolder(place.backups);
	const key = new MemoryKey();
	let onRows: (() => void) | undefined;
	let rows: BackupRowsRead = {
		kind: "read",
		schema: 7,
		claimEpochs: [EPOCH],
		claims: [CLAIM],
		executions: [EXECUTION],
	};
	const backup: BackupPorts = {
		files,
		writer: archives.writer(),
		folder,
		rows: {
			readBackupRows: async () => {
				onRows?.();
				return rows;
			},
		},
		key,
		version: "0.12.0-test",
	};
	const registry = new MemoryRegistry().with({
		uid: ATLAS_UID,
		path: root,
		added_at: "2026-11-01T09:00:00Z",
	});
	if (place.paths !== undefined) Object.assign(content, { paths: place.paths });
	const ports = memoryPorts(content, registry);
	ports.agents.agents = [
		{ name: "ship-cl", client: "claude-code", notes: null, added_at: "2026-11-01T09:00:00Z" },
		{ name: "unused", client: null, notes: null, added_at: "2026-11-01T09:00:00Z" },
	];
	const api = createShipfr({ ...ports, backup });
	return {
		api,
		ports,
		content,
		files,
		archives,
		folder,
		key,
		setRows: (next: BackupRowsRead) => {
			rows = next;
		},
		onRows: (hook: () => void) => {
			onRows = hook;
		},
	};
}

function ok<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(`${outcome.error.code}: ${outcome.error.message}`);
	return outcome.value;
}

function entry(archives: MemoryArchives, path: string): Uint8Array {
	const found = archives.entries.find((e) => e.path === path);
	if (found?.bytes == null) throw new Error(`no ${path}`);
	return found.bytes;
}

const json = <T>(bytes: Uint8Array): T => JSON.parse(decoder.decode(bytes)) as T;

/** Fails when any encoding of the key is in `text`. */
function expectNoKey(text: string): void {
	for (const form of KEY_FORMS) expect(text).not.toContain(form);
}

const create = (
	api: ReturnType<typeof atlas>["api"],
	extra: { review_key?: boolean; dry_run?: boolean } = {},
): Promise<Outcome<BackupCreated>> =>
	api.createBackup({ scope: { cwd: ROOT, project: "ATL" }, ...extra });

describe("backup create", () => {
	it("writes the content part as export archive does, then shipfr-backup/ with its manifest, the runtime rows and the key", async () => {
		const { api, archives, folder } = atlas();
		const result = ok(await create(api));
		expect(folder.ensured).toBe(1);
		expect(archives.opened).toEqual([`${BACKUPS}/ATL-20261129T123456Z.zip`]);
		expect(archives.private).toBe(true);
		expect(archives.committed).toBe(true);
		const paths = archives.entries.map((e) => e.path);
		expect(paths[0]).toBe("atlas/shipfr-export.json");
		expect(paths.slice(-4)).toEqual([
			"shipfr-backup/",
			"shipfr-backup/backup.json",
			"shipfr-backup/runtime.json",
			"shipfr-backup/review.key",
		]);
		expect(paths.filter((p) => !p.startsWith("atlas/") && !p.startsWith("shipfr-backup/"))).toEqual(
			[],
		);
		// The issue body's image is in the content part, and the manifest lists it (call 10).
		expect(paths).toContain("atlas/assets/sketch.png");
		const content = json<ExportManifest>(entry(archives, "atlas/shipfr-export.json"));
		expect(content.files.map((f) => f.path)).toContain("assets/sketch.png");

		const key = archives.entries.find((e) => e.path === "shipfr-backup/review.key");
		expect(key?.bytes).toEqual(KEY);
		expect(key?.mode).toBe(0o600);

		const manifest = json<BackupManifest>(entry(archives, "shipfr-backup/backup.json"));
		expect(Object.keys(manifest)).toEqual([
			"shipfr_backup",
			"shipfr_version",
			"created_at",
			"project",
			"root",
			"content_revision",
			"runtime",
			"review_key",
			"registry",
			"bindings",
			"links",
			"seals",
			"left_out",
		]);
		const runtimeBytes = entry(archives, "shipfr-backup/runtime.json");
		expect(manifest).toMatchObject({
			shipfr_backup: 1,
			shipfr_version: "0.12.0-test",
			created_at: "2026-11-29T12:34:56Z",
			project: { uid: ATLAS_UID, key: "ATL", name: "Atlas" },
			root: "atlas",
			content_revision: content.revision,
			runtime: {
				sha256: createHash("sha256").update(runtimeBytes).digest("hex"),
				schema: 7,
				counts: { claims: 1, claim_epochs: 1, executions: 1, agents: 1 },
			},
			review_key: { included: true, key_id: KEY_ID },
			registry: { archived_at: null },
			bindings: ["atlas-code"],
		});
		expect(manifest.seals).toEqual([
			{ path: ".shipfr/reviews/ATL-1-r1.md", id: null, seal: "invalid" },
		]);
		expect(manifest.left_out.map((item) => item.what)).toEqual([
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

		const runtime = json<BackupRuntime>(runtimeBytes);
		expect(Object.keys(runtime)).toEqual([
			"runtime_schema",
			"claim_epochs",
			"claims",
			"executions",
			"agents",
		]);
		expect(runtime).toEqual({
			runtime_schema: 7,
			claim_epochs: [EPOCH],
			claims: [CLAIM],
			executions: [EXECUTION],
			// Only the profiles a claim or an execution names.
			agents: [{ name: "ship-cl", added_at: "2026-11-01T09:00:00Z", client: "claude-code" }],
		});

		expect(result).toMatchObject({
			dry_run: false,
			path: `${BACKUPS}/ATL-20261129T123456Z.zip`,
			size: 1234,
			created_at: "2026-11-29T12:34:56Z",
			content_revision: content.revision,
			runtime: { claims: 1, claim_epochs: 1, executions: 1, agents: 1 },
			review_key: { included: true, key_id: KEY_ID },
		});
	});

	it("notes that the backup holds the key, and never puts the key's bytes in an answer, a warning or a manifest", async () => {
		const { api, archives } = atlas();
		const outcome = await create(api);
		expect(outcome.ok ? outcome.warnings[0] : null).toEqual({
			code: "backup.holds_review_key",
			severity: "note",
			message: "This backup holds the key that seals approvals: keep it like a password",
		});
		expectNoKey(JSON.stringify(outcome));
		for (const { path, bytes } of archives.entries) {
			if (path === "shipfr-backup/review.key" || bytes === null) continue;
			expectNoKey(decoder.decode(bytes));
		}
		expectNoKey(JSON.stringify(await create(api, { dry_run: true })));
	});

	it("leaves the key out with review_key false, or when this machine has none", async () => {
		const { api, archives, key } = atlas();
		const without = await create(api, { review_key: false });
		expect(ok(without).review_key).toEqual({ included: false, key_id: null });
		expect(without.ok ? without.warnings : []).toEqual([]);
		expect(archives.entries.some((e) => e.path === "shipfr-backup/review.key")).toBe(false);
		key.key = null;
		expect(ok(await create(api)).review_key).toEqual({ included: false, key_id: null });
	});

	it("lists every link leaving the backup and what it leaves out with a dry run, and writes nothing", async () => {
		const { api, archives, folder } = atlas();
		const result = ok(await create(api, { dry_run: true }));
		expect(archives.opened).toEqual([]);
		expect(folder.ensured).toBe(0);
		expect(result).toMatchObject({
			dry_run: true,
			path: null,
			size: null,
			review_key: { included: true, key_id: KEY_ID },
		});
		expect(result.links_leaving).toEqual([
			{
				kind: "blocked_by",
				from: ".shipfr/issues/ATL-1-sign-in.md",
				to: { project_uid: OTHER_PROJECT, issue_uid: uid(77) },
				at_source: "not_registered",
				why: "other_project",
			},
			{
				kind: "image",
				from: ".shipfr/issues/ATL-1-sign-in.md",
				to: "../up.png",
				at_source: "unresolved",
				why: "outside_root",
			},
			{
				kind: "image",
				from: ".shipfr/issues/ATL-1-sign-in.md",
				to: "assets/big.png",
				at_source: "resolved",
				why: "too_large",
			},
			{
				kind: "repository",
				from: ".shipfr/project.md",
				to: "atlas-code",
				at_source: "unresolved",
				why: "bound_repository",
			},
		]);
		expect(result.skipped).toContainEqual({
			path: "assets/big.png",
			reason: "too_large",
			limit: "image_bytes",
			max: 10 * 1024 * 1024,
		});
		expect(result.left_out.map((item) => item.what)).toContain("browser_key");
	});

	it("audits each link of the project with how it stood on the source", async () => {
		const { api, archives } = atlas();
		ok(await create(api));
		const { links } = json<BackupManifest>(entry(archives, "shipfr-backup/backup.json"));
		expect(links).toContainEqual({
			kind: "parent_uid",
			from: ".shipfr/issues/ATL-2-api.md",
			to: uid(1),
			at_source: "resolved",
		});
		expect(links).toContainEqual({
			kind: "milestone_uid",
			from: ".shipfr/issues/ATL-2-api.md",
			to: uid(500),
			at_source: "unresolved",
		});
		expect(links).toContainEqual({
			kind: "document",
			from: ".shipfr/issues/ATL-1-sign-in.md",
			to: "docs/guide.md",
			at_source: "resolved",
		});
		expect(links).toContainEqual({
			kind: "issue_uid",
			from: ".shipfr/comments/ATL-1-c1.md",
			to: uid(1),
			at_source: "resolved",
		});
		expect(links).toContainEqual({
			kind: "image",
			from: ".shipfr/issues/ATL-1-sign-in.md",
			to: "assets/sketch.png",
			at_source: "resolved",
		});
		// Sorted by from, kind, then to.
		const keys = links.map((l) => `${l.from}\u0000${l.kind}`);
		expect(keys).toEqual([...keys].sort());
	});

	it("fails with export.changed when a file changes between the passes, and leaves nothing", async () => {
		const { api, archives, files } = atlas();
		files.beforeRead = (path, read) => {
			if (path === ".shipfr/issues/ATL-2-api.md" && read > 6) files.set(path, issueText(2));
		};
		const outcome = await create(api);
		expect(outcome.ok ? null : outcome.error.code).toBe("export.changed");
		expect(outcome.ok ? null : outcome.error.message).toContain("changed while backing up");
		expect(outcome.ok ? null : outcome.error.details).toEqual({
			paths: [".shipfr/issues/ATL-2-api.md"],
		});
		expect(archives.committed).toBe(false);
		expect(archives.aborted).toBe(true);
		expect(archives.entries.some((e) => e.path.startsWith("shipfr-backup/"))).toBe(false);
	});

	it("never replaces a file: the next free name in backups/, and export.exists for --output", async () => {
		const { api, archives } = atlas();
		archives.existing.add(`${BACKUPS}/ATL-20261129T123456Z.zip`);
		archives.existing.add(`${BACKUPS}/ATL-20261129T123456Z-2.zip`);
		expect(ok(await create(api)).path).toBe(`${BACKUPS}/ATL-20261129T123456Z-3.zip`);

		const out = "/home/dana/out/atlas-backup.zip";
		archives.existing.add(out);
		const reads = archives.opened.length;
		const outcome = await api.writeBackup({ scope: { cwd: ROOT, project: "ATL" }, output: out });
		expect(outcome.ok ? null : outcome.error).toMatchObject({
			code: "export.exists",
			details: { path: out },
		});
		expect(archives.opened.length).toBe(reads + 1);
	});

	it("writes --output only through writeBackup, never through createBackup", async () => {
		const { api, archives } = atlas();
		const out = "/home/dana/out/atlas-backup.zip";
		ok(await api.writeBackup({ scope: { cwd: ROOT, project: "ATL" }, output: out }));
		expect(archives.opened).toEqual([out]);
		expect(archives.private).toBe(true);
		const smuggled = { scope: { cwd: ROOT, project: "ATL" }, output: out } as Parameters<
			typeof api.createBackup
		>[0];
		expect(ok(await api.createBackup(smuggled)).path).toBe(`${BACKUPS}/ATL-20261129T123456Z.zip`);
	});

	it("refuses an --output inside the project's .shipfr folder", async () => {
		const { api, archives } = atlas();
		const out = `${ROOT}/.shipfr/backup.zip`;
		const outcome = await api.writeBackup({ scope: { cwd: ROOT, project: "ATL" }, output: out });
		expect(outcome.ok ? null : outcome.error.code).toBe("invalid_input");
		expect(archives.aborted).toBe(true);
	});

	it("has no runtime rows without a runtime store, and refuses one it can't read", async () => {
		const { api, archives, setRows } = atlas();
		setRows({ kind: "read", schema: 7, claimEpochs: [], claims: [], executions: [] });
		const result = ok(await create(api));
		expect(result.runtime).toEqual({ claims: 0, claim_epochs: 0, executions: 0, agents: 0 });
		expect(json<BackupRuntime>(entry(archives, "shipfr-backup/runtime.json"))).toEqual({
			runtime_schema: 7,
			claim_epochs: [],
			claims: [],
			executions: [],
			agents: [],
		});
		setRows({ kind: "unavailable", message: "runtime.sqlite is damaged." });
		const outcome = await create(api);
		expect(outcome.ok ? null : outcome.error.code).toBe("store.runtime_invalid");
	});

	it("lists each open journal entry in left_out by issue, and backs its file up as read", async () => {
		const { api, ports } = atlas();
		ports.runtime.writes.set("w1", {
			id: "w1",
			projectUid: ATLAS_UID,
			operation: "issue.edit",
			key: null,
			issueUid: uid(2),
			issueId: "ATL-2",
			file: "ATL-2-api.md",
			expectedRevision: null,
			newRevision: "sha256:00",
			temps: [],
			planned: null,
			startedAt: "2026-11-29T12:00:00.000Z",
			state: "open",
			currentRevision: null,
			blockedAt: null,
			locked: false,
		} as never);
		const result = ok(await create(api, { dry_run: true }));
		expect(result.left_out.filter((item) => item.issue !== undefined)).toEqual([
			{ what: "journal", why: expect.any(String), issue: "ATL-2" },
		]);
	});

	it("warns of names a case-insensitive or normalising volume can't tell apart, and keeps both", async () => {
		const { api, content, archives } = atlas();
		content.document(ROOT, "docs/Guide.md", "# Other guide\n");
		content.document(ROOT, "docs/café.md", "# NFD\n");
		content.document(ROOT, "docs/café.md", "# NFC\n");
		const outcome = await create(api);
		const warnings = outcome.ok
			? outcome.warnings.filter((w) => w.code === "backup.name_collision")
			: [];
		expect(warnings).toHaveLength(2);
		expect(warnings.map((w) => w.severity)).toEqual(["warning", "warning"]);
		expect(warnings.some((w) => w.message.includes('"docs/Guide.md" and "docs/guide.md"'))).toBe(
			true,
		);
		expect(archives.entries.some((e) => e.path === "atlas/docs/Guide.md")).toBe(true);
		expect(archives.entries.some((e) => e.path === "atlas/docs/guide.md")).toBe(true);
	});

	it("skips a file whose name in the zip is longer than a restore reads, as name_too_long, and keeps one at the caps", async () => {
		const { api, files, archives } = atlas();
		// "atlas/.shipfr/x/" is 16 bytes: three 250-byte levels and a 255-byte one make 1,024 exactly.
		const atCaps = `.shipfr/x/${"k".repeat(250)}/${"k".repeat(250)}/${"k".repeat(250)}/${"k".repeat(255)}`;
		const long = `.shipfr/x/${`${"l".repeat(250)}/`.repeat(4)}${"l".repeat(8)}`;
		const deep = `.shipfr/x/${"d/".repeat(61)}f.md`;
		const segment = `.shipfr/x/${"s".repeat(253)}.md`;
		const accented = `.shipfr/x/${"é".repeat(128)}.md`;
		for (const path of [atCaps, long, deep, segment, accented]) files.set(path, "kept?\n");
		expect(new TextEncoder().encode(`atlas/${atCaps}`).length).toBe(1024);
		expect(`atlas/${deep}`.split("/")).toHaveLength(65);

		const dry = ok(await create(api, { dry_run: true }));
		const tooLong = dry.skipped.filter((s) => s.reason === "name_too_long").map((s) => s.path);
		expect(tooLong).toEqual([deep, long, segment, accented].sort());

		const made = ok(await create(api));
		expect(made.skipped).toEqual(dry.skipped);
		const names = archives.entries.map((e) => e.path);
		expect(names).toContain(`atlas/${atCaps}`);
		for (const path of tooLong) expect(names).not.toContain(`atlas/${path}`);
		for (const name of names) {
			expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(1024);
			expect(name.replace(/\/$/, "").split("/").length).toBeLessThanOrEqual(64);
		}
		const manifest = json<ExportManifest>(entry(archives, "atlas/shipfr-export.json"));
		expect(manifest.skipped.filter((s) => s.reason === "name_too_long")).toHaveLength(4);
		expect(manifest.files.some((f) => f.path === atCaps)).toBe(true);
	});

	it("names the file from the project folder when the descriptor's key isn't a project key, never as a path", async () => {
		for (const key of ["../../../escaped", "a/b", "..", "ATL/../.."]) {
			const { api, archives } = atlas(key);
			const made = ok(await api.createBackup({ scope: { cwd: ROOT } }));
			expect(made.project.key).toBe(key);
			expect(archives.opened).toEqual([`${BACKUPS}/atlas-20261129T123456Z.zip`]);
			expect(made.path).toBe(`${BACKUPS}/atlas-20261129T123456Z.zip`);
		}
	});

	it("names the backup and checks its folder by the machine's rules: on Windows a path of its own, with \\", async () => {
		const root = "C:\\Users\\dana\\ShipFR\\atlas";
		const backups = "C:\\Users\\dana\\AppData\\Local\\shipfr\\backups";
		const { api, archives } = atlas("ATL", { root, backups, paths: WINDOWS_PATHS });
		const made = ok(await api.createBackup({ scope: { cwd: root, project: "ATL" } }));
		expect(made.path).toBe(`${backups}\\ATL-20261129T123456Z.zip`);
		expect(archives.committed).toBe(true);
		// The real path Windows gives may differ in case: still backups/ itself.
		archives.existing.add(made.path ?? "");
		archives.real = (target) => target.toLowerCase();
		expect(ok(await api.createBackup({ scope: { cwd: root, project: "ATL" } })).path).toBe(
			`${backups}\\ATL-20261129T123456Z-2.zip`,
		);
		// A file whose real path is elsewhere is still refused.
		archives.real = (target) => target.replace("\\backups\\", "\\elsewhere\\");
		const outside = await api.createBackup({ scope: { cwd: root, project: "ATL" } });
		expect(outside.ok ? null : outside.error.code).toBe("internal");
	});

	it("refuses an --output in .shipfr on Windows, by either separator and any case", async () => {
		const root = "C:\\Users\\dana\\ShipFR\\atlas";
		const backups = "C:\\Users\\dana\\AppData\\Local\\shipfr\\backups";
		for (const out of [
			`${root}\\.shipfr\\backup.zip`,
			"c:/users/dana/shipfr/atlas/.SHIPFR/b.zip",
		]) {
			const { api, archives } = atlas("ATL", { root, backups, paths: WINDOWS_PATHS });
			const outcome = await api.writeBackup({ scope: { cwd: root, project: "ATL" }, output: out });
			expect(outcome.ok ? null : outcome.error.code, out).toBe("invalid_input");
			expect(archives.aborted).toBe(true);
		}
		const { api } = atlas("ATL", { root, backups, paths: WINDOWS_PATHS });
		const beside = "C:\\Users\\dana\\ShipFR\\atlas-backup.zip";
		expect(
			ok(await api.writeBackup({ scope: { cwd: root, project: "ATL" }, output: beside })).path,
		).toBe(beside);
	});

	it("writes nothing when the opened file's real folder isn't backups/ itself", async () => {
		const { api, archives } = atlas();
		archives.real = (target) => target.replace("/backups/", "/elsewhere/");
		const outcome = await create(api);
		expect(outcome.ok ? null : outcome.error.code).toBe("internal");
		expect(archives.aborted).toBe(true);
		expect(archives.committed).toBe(false);
		expect(archives.entries).toEqual([]);
	});

	it("reads the runtime rows between pass 1 and pass 2, and audits the links only after pass 2", async () => {
		const { api, files, archives, ports, onRows } = atlas();
		const shipfrFiles = files.files.size;
		let atRows: { reads: number; entries: number } | null = null;
		onRows(() => {
			atRows = { reads: files.reads, entries: archives.entries.length };
		});
		const entriesAtAudit: number[] = [];
		const documentLinks = ports.index.documentLinks.bind(ports.index);
		ports.index.documentLinks = (uid) => {
			entriesAtAudit.push(archives.entries.length);
			return documentLinks(uid);
		};
		ok(await create(api));
		// Pass 1 had read every .shipfr file once, and nothing was written yet.
		expect(atRows).toEqual({ reads: shipfrFiles, entries: 0 });
		// Pass 2 read each again; the audit came after the content part was written, before shipfr-backup/.
		expect(files.reads).toBe(2 * shipfrFiles);
		const content = archives.entries.findIndex((e) => e.path === "shipfr-backup/");
		expect(entriesAtAudit).toEqual([content]);
	});

	it("lists an absolute image address as a link leaving the backup, from an issue and a document", async () => {
		const { api, content, files } = atlas();
		const issue = issueText(3, {}, []).replace(
			"Body of 3.",
			"![abs](/etc/shot.png)\n![win](C:/x.png)",
		);
		content.issue(ROOT, "ATL-3-abs.md", issue);
		files.set(".shipfr/issues/ATL-3-abs.md", issue);
		content.document(ROOT, "docs/abs.md", "# Abs\n\n![abs](/etc/shot.png)\n");
		const dry = ok(await create(api, { dry_run: true }));
		const absolute = dry.links_leaving.filter(
			(l) => l.kind === "image" && /^(\/|C:)/.test(String(l.to)),
		);
		expect(absolute).toEqual([
			{
				kind: "image",
				from: ".shipfr/issues/ATL-3-abs.md",
				to: "/etc/shot.png",
				at_source: "unresolved",
				why: "outside_root",
			},
			{
				kind: "image",
				from: ".shipfr/issues/ATL-3-abs.md",
				to: "C:/x.png",
				at_source: "unresolved",
				why: "outside_root",
			},
			{
				kind: "image",
				from: "docs/abs.md",
				to: "/etc/shot.png",
				at_source: "unresolved",
				why: "outside_root",
			},
		]);
	});

	it("is unavailable without the backup ports", async () => {
		const content = new MemoryContent().descriptor(ROOT, DESCRIPTOR);
		const registry = new MemoryRegistry().with({
			uid: ATLAS_UID,
			path: ROOT,
			added_at: "2026-11-01T09:00:00Z",
		});
		const api = createShipfr(memoryPorts(content, registry));
		const outcome = await create(api);
		expect(outcome.ok ? null : outcome.error.code).toBe("internal");
	});
});

describe("backup list", () => {
	const manifest = (created: string, key: string | null, included = true): Uint8Array =>
		encoder.encode(
			JSON.stringify({
				shipfr_backup: 1,
				shipfr_version: "0.12.0",
				created_at: created,
				project: { uid: ATLAS_UID, key, name: "Atlas" },
				review_key: { included, key_id: included ? KEY_ID : null },
			}),
		);

	it("lists backups newest first, then the files that aren't readable backups with why", async () => {
		const { api, folder } = atlas();
		folder.files = [
			{
				name: "ATL-1.zip",
				path: `${BACKUPS}/ATL-1.zip`,
				size: 10,
				manifest: { kind: "read", bytes: manifest("2026-11-01T00:00:00Z", "ATL") },
			},
			{
				name: "ATL-2.zip",
				path: `${BACKUPS}/ATL-2.zip`,
				size: 20,
				manifest: { kind: "read", bytes: manifest("2026-11-02T00:00:00Z", null, false) },
			},
			{
				name: "junk.zip",
				path: `${BACKUPS}/junk.zip`,
				size: 3,
				manifest: { kind: "unreadable", why: "it is not a zip file" },
			},
			{
				name: "newer.zip",
				path: `${BACKUPS}/newer.zip`,
				size: 4,
				manifest: {
					kind: "read",
					bytes: encoder.encode(JSON.stringify({ shipfr_backup: 2 })),
				},
			},
			{
				name: "text.zip",
				path: `${BACKUPS}/text.zip`,
				size: 5,
				manifest: { kind: "read", bytes: encoder.encode("not json") },
			},
		];
		const list: BackupList = ok(await api.listBackups());
		expect(list.folder).toBe(BACKUPS);
		expect(list.backups.map((b) => [b.name, b.problem])).toEqual([
			["ATL-2.zip", null],
			["ATL-1.zip", null],
			["junk.zip", "it is not a zip file"],
			["newer.zip", "it is a backup of format 2, newer than this ShipFR reads (1)"],
			["text.zip", "its backup.json is not JSON"],
		]);
		expect(list.backups[0]).toEqual({
			name: "ATL-2.zip",
			path: `${BACKUPS}/ATL-2.zip`,
			size: 20,
			project: { uid: ATLAS_UID, key: null, name: "Atlas" },
			created_at: "2026-11-02T00:00:00Z",
			review_key: false,
			problem: null,
		});
	});

	it("lists an empty or missing folder as no backups", async () => {
		const { api } = atlas();
		expect(ok(await api.listBackups()).backups).toEqual([]);
	});
});
