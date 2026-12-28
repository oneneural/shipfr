import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
	BackupCreated,
	BackupRestored,
	ClaimsReset,
	LiveClaimList,
	ProjectDetail,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, snapshot, success } from "./harness.ts";
import { bytesOf, craft, jsonOf, listFile, sha } from "./restore-craft.ts";

// A backup is checked whole before a restore writes anything (ADR 0032, step 1): each runtime row by reading it back
// as every claim will, and the manifests. A store that holds a row it can't read has a way out, `project reset-claims`.

type M = ReturnType<typeof machine>;
type Row = Record<string, unknown>;
interface Runtime {
	claim_epochs: Row[];
	claims: Row[];
	executions: Row[];
}
type Entries = Map<string, Uint8Array | null>;

const MANIFEST = "shipfr-backup/backup.json";
const RUNTIME = "shipfr-backup/runtime.json";
const CONTENT = "atlas/shipfr-export.json";

/** Atlas on its machine, ATL-43 claimed and started and ATL-41 claimed, and a backup of it. */
async function source(): Promise<{ backup: string; uid: string }> {
	const m = machine();
	const root = m.project("atlas");
	for (const args of [
		["project", "add"],
		["issue", "claim", "ATL-43", "--start", "--actor", "dana"],
		["issue", "claim", "ATL-41", "--actor", "dana"],
	]) {
		const run = await m.run(args, root);
		expect(run.code, run.stderr).toBe(0);
	}
	const made = success<BackupCreated>(await m.run(["backup", "create", "--json"], root)).data;
	const { uid } = success<ProjectDetail>(await m.run(["project", "show", "--json"], root)).data;
	return { backup: made.path as string, uid };
}

/** A machine with a project of its own, OTH, whose one issue is claimed. */
async function target(): Promise<{ m: M; other: string }> {
	const m = machine();
	const other = m.folder("other");
	for (const args of [
		["project", "add", "--init", "--key", "OTH", "--name", "Other"],
		["issue", "create", "--title", "One"],
		["issue", "claim", "OTH-1", "--actor", "dana"],
	]) {
		const run = await m.run(args, other);
		expect(run.code, run.stderr).toBe(0);
	}
	return { m, other };
}

/** Changes a backup's runtime rows, with the manifest's SHA-256 of them made again. */
function rows(change: (runtime: Runtime, uid: string) => void) {
	return (entries: Entries, uid: string): void => {
		const runtime = jsonOf(entries.get(RUNTIME)) as unknown as Runtime;
		change(runtime, uid);
		// JSON holds a number past 2^53 only as text, so a crafted one is put in as it would be written.
		const bytes = bytesOf(runtime);
		entries.set(RUNTIME, bytes);
		const manifest = jsonOf(entries.get(MANIFEST));
		entries.set(
			MANIFEST,
			bytesOf({ ...manifest, runtime: { ...(manifest.runtime as object), sha256: sha(bytes) } }),
		);
	};
}

const first = (table: "claims" | "executions", change: Row) =>
	rows((runtime) => {
		expect(runtime[table].length).toBeGreaterThan(0);
		Object.assign(runtime[table][0] as Row, change);
	});

const inFile =
	(name: string, change: (data: Row) => void) =>
	(entries: Entries): void => {
		const data = jsonOf(entries.get(name));
		change(data);
		entries.set(name, bytesOf(data));
	};

/** What `restore` says of a crafted backup, tried and for real: refused alike, with nothing written. */
async function refused(change: (entries: Entries, uid: string) => void): Promise<string> {
	const { backup, uid } = await source();
	const { m } = await target();
	const crafted = await craft(backup, join(m.home, "crafted.zip"), (entries) =>
		change(entries, uid),
	);
	const into = join(m.home, "atlas");
	const files = (): object =>
		Object.fromEntries(
			Object.entries(snapshot(m.home)).filter(
				// SQLite's own files beside the runtime store, which a read brings back.
				([path]) => !/runtime\.sqlite-(shm|wal)$/.test(path) && path !== "./shipfr-data",
			),
		);
	const before = files();
	const said: string[] = [];
	for (const mode of [["--dry-run"], []]) {
		const run = await m.run(["backup", "restore", crafted, "--into", into, ...mode, "--json"]);
		expect(run.code, run.stdout).toBe(5);
		const { code, message } = failed(run).error;
		expect(code).toBe("restore.invalid_backup");
		said.push(message);
		expect(existsSync(into)).toBe(false);
	}
	expect(said[1]).toBe(said[0]);
	expect(files()).toStrictEqual(before);
	return said[0] as string;
}

describe("a backup whose runtime rows no claim could read", () => {
	it.each([
		[
			"an epoch at the end of the whole numbers",
			rows((runtime, uid) => {
				runtime.claim_epochs = [
					{
						project_uid: uid,
						epoch: Number.MAX_SAFE_INTEGER,
						rotated_at: "2026-12-01T00:00:00.000Z",
						reason: "reset",
						rotated_by: "dana",
					},
				];
			}),
			"its epoch is 9007199254740991",
		],
		["a generation of 2^60", first("claims", { generation: 2 ** 60 }), "its generation is"],
		["a generation below 1", first("claims", { generation: -5 }), "its generation is -5"],
		["a lease of 2^62 ms", first("claims", { lease_ms: 2 ** 62 }), "its lease_ms is"],
		["an unknown state", first("claims", { state: "stolen" }), "the claim of issue"],
		["no actor", first("claims", { actor: null }), "the claim of issue"],
		[
			"an unknown outcome",
			first("executions", { outcome: "exploded" }),
			'its outcome is "exploded"',
		],
		[
			"one claim twice",
			rows((runtime) => {
				runtime.claims.push(runtime.claims[0] as Row);
			}),
			"the claim of issue",
		],
	])("is refused before anything is written: %s", async (_name, change, why) => {
		expect(await refused(change)).toContain(why);
	});

	it("has every such row named at once", async () => {
		const said = await refused((entries, uid) => {
			first("claims", { generation: 2 ** 60 })(entries, uid);
			first("executions", { outcome: "exploded" })(entries, uid);
		});
		expect(said).toContain("2 rows");
		expect(said).toContain("its generation is");
		expect(said).toContain("its outcome is");
	});
});

describe("a backup whose manifests aren't whole", () => {
	it.each([
		["the archive's without `skipped`", inFile(CONTENT, (data) => delete data.skipped)],
		["a skipped file without a name", inFile(CONTENT, (data) => (data.skipped = [{ path: 7 }]))],
		["what it leaves out, not said", inFile(MANIFEST, (data) => (data.left_out = [7, null]))],
		[
			"a project UID that is none",
			(entries: Entries, uid: string) => {
				for (const [path, bytes] of entries) {
					if (bytes === null || !/\.(md|json)$/.test(path)) continue;
					const text = Buffer.from(bytes).toString("utf8").replaceAll(uid, "not-a-uid");
					entries.set(path, Buffer.from(text, "utf8"));
				}
				// Every hash as a backup of such a project would have it, so only the UID is wrong.
				const content = jsonOf(entries.get(CONTENT));
				entries.set(CONTENT, bytesOf({ ...content, files: [] }));
				for (const { path, role } of content.files as { path: string; role: string }[]) {
					listFile(entries, path, role, entries.get(`atlas/${path}`) ?? new Uint8Array());
				}
				rows(() => undefined)(entries, uid);
			},
		],
	])("is refused before anything is written: %s", async (_name, change) => {
		await refused(change);
	});
});

describe("a backup of a project that `project add` refuses", () => {
	it("is restored as it is, with a warning, its key printed as text", async () => {
		const { backup } = await source();
		const { m } = await target();
		const path = ".shipfr/project.md";
		const crafted = await craft(backup, join(m.home, "crafted.zip"), (entries) => {
			const was = Buffer.from(entries.get(`atlas/${path}`) ?? []).toString("utf8");
			const text = was.replace(/\nkey: .*/, '\nkey: "a/b\\e[31m"');
			expect(text).not.toBe(was);
			const content = jsonOf(entries.get(CONTENT));
			const files = (content.files as { path: string }[]).filter((file) => file.path !== path);
			entries.set(CONTENT, bytesOf({ ...content, files }));
			listFile(entries, path, "descriptor", Buffer.from(text, "utf8"));
			const manifest = jsonOf(entries.get(MANIFEST));
			const project = { ...(manifest.project as object), key: "a/b\u001b[31m" };
			entries.set(MANIFEST, bytesOf({ ...manifest, project }));
		});
		const into = join(m.home, "atlas");
		for (const mode of [["--dry-run"], []]) {
			const args = ["backup", "restore", crafted, "--into", into, ...mode];
			const run = await m.run([...args, "--json"]);
			expect(run.code, run.stdout).toBe(0);
			const { warnings } = success<BackupRestored>(run).meta;
			expect(warnings).toContainEqual(
				expect.objectContaining({
					severity: "warning",
					message: expect.stringContaining("isn't one `shipfr project add` takes"),
				}),
			);
			const printed = await m.run([...args.slice(0, 4), join(m.home, "seen"), "--dry-run"]);
			// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this looks for.
			expect(printed.stdout + printed.stderr).not.toMatch(/\u001b/);
		}
		expect(existsSync(into)).toBe(true);
	});
});

describe("a runtime store that holds a row it can't read", () => {
	it("is mended by `project reset-claims`: claims, `claim list --all` and `project unregister` work again", async () => {
		const { backup } = await source();
		const { m, other } = await target();
		const root = join(m.home, "atlas");
		expect((await m.run(["backup", "restore", backup, "--into", root])).code).toBe(0);
		// What a restore of such a backup left behind before it was refused.
		const db = new DatabaseSync(join(m.data, "runtime.sqlite"));
		const uid = success<ProjectDetail>(await m.run(["project", "show", "--json"], root)).data.uid;
		db.prepare("UPDATE claim_epochs SET epoch = 9007199254740992 WHERE project_uid = ?").run(uid);
		db.prepare("UPDATE executions SET outcome = 'exploded' WHERE project_uid = ?").run(uid);
		db.close();

		const claim = await m.run(["issue", "claim", "ATL-41", "--actor", "dana", "--json"], root);
		expect(failed(claim).error).toMatchObject({
			code: "store.runtime_invalid",
			hint: expect.stringContaining(`shipfr project reset-claims --project ${uid}`),
		});
		const hidden = await m.run(["claim", "list", "--all", "--json"], other);
		expect(success<LiveClaimList>(hidden).meta.warnings).toMatchObject([
			{ code: "claims.unavailable", message: expect.stringContaining("reset-claims") },
		]);
		expect((await m.run(["project", "unregister", "ATL"], other)).code).not.toBe(0);

		const reset = success<ClaimsReset>(
			await m.run(
				["project", "reset-claims", "--project", uid, "--actor", "dana", "--json"],
				other,
			),
		).data;
		expect(reset.removed).toMatchObject([
			{ kind: "epoch", uid: null, why: "its epoch is 9007199254740992" },
			{ kind: "execution", id: "ATL-43-e1", why: 'its outcome is "exploded"' },
		]);

		expect((await m.run(["issue", "claim", "ATL-41", "--actor", "dana"], root)).code).toBe(0);
		expect((await m.run(["issue", "release", "ATL-41", "--actor", "dana"], root)).code).toBe(0);
		const list = success<LiveClaimList>(await m.run(["claim", "list", "--all", "--json"], other));
		expect(list.meta.warnings).toStrictEqual([]);
		expect(JSON.stringify(list.data)).toContain("OTH");
		const gone = await m.run(["project", "unregister", "ATL"], other);
		expect(gone.code, gone.stderr).toBe(0);
	});
});
