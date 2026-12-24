import { spawn } from "node:child_process";
import {
	chmodSync,
	existsSync,
	linkSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Envelope, ProjectUpgrade } from "@shipfr/contracts";
import { nodeFolderGuard, openZipFile } from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { expectPrivate } from "../../../test/private.ts";
import { diedAt } from "./crash-point.ts";
import { failed, machine, type Run, snapshot, success } from "./harness.ts";
import { INDEXED, READS } from "./read-commands.ts";
import { bin, serviceFiles, shipfr, startService } from "./service-harness.ts";

// SHIP-345.6, ADR 0032 "Format upgrades" (calls 8 and 9): `shipfr project upgrade` with the test-only step
// (`upgrade-step.ts`), on real files. The dry run shows each file's diff and a plan revision and writes nothing; apply
// takes a snapshot in backups/ before its first write; a kill after N files is finished by a new dry run and apply; a
// file changed since the dry run stops it with nothing lost; newer and invalid files are left and listed; unknown keys,
// extensions, comments and bodies are byte-equal; and every read leaves every byte and modification time unchanged.

type M = ReturnType<typeof machine>;

const crashEntry = fileURLToPath(new URL("./crash-entry.ts", import.meta.url));
const UPGRADING = { SHIPFR_TEST_UPGRADE: "1" };
const ISSUES = [".shipfr", "issues"];

/** Every byte an upgrade must keep: comments, quoting, flow style, unknown keys, extensions and a body like frontmatter. */
const KEPT = [
	"---",
	"# a comment above the version",
	"schema_version: 1   # and one after it",
	'uid: "019b3fa1-2ce8-7000-8000-000000000050"',
	'id: "ATL-50"',
	'project_uid: "019b3fa1-2ce8-7000-8000-000000000001"',
	"title: 'Keep every byte'",
	"status: todo",
	'created_at: "2026-11-29T10:00:00Z"',
	"labels: [one,  two]",
	"obsolete: true",
	"x-unknown-key:",
	"  nested: { a: 1 }",
	"extensions:",
	"  acme:",
	"    score: 0x10   # hex stays hex",
	"---",
	"",
	"A body that looks like frontmatter:",
	"---",
	"schema_version: 1",
	"---",
	"",
].join("\n");
const KEPT_UPGRADED = KEPT.replace(
	"schema_version: 1   # and one after it",
	"schema_version: 2   # and one after it",
)
	.replace("obsolete: true", "obsolete: null")
	.replace(
		"    score: 0x10   # hex stays hex\n---",
		"    score: 0x10   # hex stays hex\nupgraded_by: test.1-to-2\n---",
	);

/** CRLF line endings and a byte order mark. */
const CRLF = `﻿${[
	"---",
	"schema_version: 1",
	'uid: "019b3fa1-2ce8-7000-8000-000000000051"',
	'id: "ATL-51"',
	'project_uid: "019b3fa1-2ce8-7000-8000-000000000001"',
	'title: "Windows line endings"',
	"status: todo",
	'created_at: "2026-11-29T10:00:00Z"',
	"---",
	"",
	"Body.",
	"",
].join("\r\n")}`;
const CRLF_UPGRADED = CRLF.replace("schema_version: 1", "schema_version: 2").replace(
	'created_at: "2026-11-29T10:00:00Z"\r\n---',
	'created_at: "2026-11-29T10:00:00Z"\r\nupgraded_by: test.1-to-2\r\n---',
);
const NEWER = KEPT.replace("schema_version: 1   # and one after it", "schema_version: 3")
	.replace(/ATL-50/g, "ATL-60")
	.replace("000000000050", "000000000060");
const BROKEN = "---\nschema_version: 1\ntitle: [unclosed\n---\nBody.\n";
const COMMENT = [
	"---",
	"schema_version: 1",
	'uid: "019b3fa1-2ce8-7000-8000-0000000000c1"',
	"id: ATL-42-c1",
	'project_uid: "019b3fa1-2ce8-7000-8000-000000000001"',
	'issue_uid: "019b3fa1-2ce8-7000-8000-000000000042"',
	'actor: "dana"',
	"via: cli",
	'created_at: "2026-11-29T11:00:00Z"',
	"---",
	"",
	"A comment.",
	"",
].join("\n");
const REVIEW = "---\nschema_version: 1\nid: ATL-42-r1\n---\n";

/** Atlas with the files above, registered. */
/** A CSV import's config, every column decided (ADR 0019): read by the csv reader its `source` names. */
const CSV_CONFIG = [
	"---",
	"schema_version: 1",
	"source: csv",
	"namespace: csv",
	"columns:",
	'  "Ticket": key',
	'  "Summary": title',
	'  "Stage": status',
	"statuses:",
	'  "Open": todo',
	'  "Closed": done',
	"---",
	"",
].join("\n");

/** A JSON import's config: read by the json reader its `source` names. */
const JSON_CONFIG = [
	"---",
	"schema_version: 1",
	"source: json",
	"namespace: json",
	"records: issues",
	"paths:",
	'  "key": key',
	'  "fields.summary": title',
	'  "fields.status.name": status',
	"statuses:",
	'  "Open": todo',
	'  "Closed": done',
	"---",
	"",
].join("\n");

async function upgradable(m: M): Promise<string> {
	const atlas = m.project("atlas");
	const write = (path: string, text: string): void => {
		const at = join(atlas, ".shipfr", path);
		mkdirSync(dirname(at), { recursive: true });
		writeFileSync(at, text);
	};
	write("issues/ATL-50-keep-every-byte.md", KEPT);
	write("issues/ATL-51-windows-line-endings.md", CRLF);
	write("issues/ATL-60-from-a-newer-shipfr.md", NEWER);
	write("issues/ATL-61-broken.md", BROKEN);
	write("comments/ATL-42-c1.md", COMMENT);
	write("reviews/ATL-42-r1.md", REVIEW);
	write("imports/csv.md", CSV_CONFIG);
	write("imports/json.md", JSON_CONFIG);
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	return atlas;
}

/** The project folders' files in a snapshot: an apply opens the project lock and the runtime store as any write does. */
const projects = (files: Record<string, string>): Record<string, string> =>
	Object.fromEntries(Object.entries(files).filter(([path]) => path.startsWith("./dev/")));
const fileOf = (atlas: string, path: string): string => readFileSync(join(atlas, path), "utf8");
const versionOf = (text: string): number | null => {
	const match = /^﻿?---\r?\n(?:[^\n]*\n)*?schema_version: (\d+)/.exec(text);
	return match?.[1] === undefined ? null : Number(match[1]);
};
/** Each ShipFR file of the project the upgrade reads, by version. */
function versions(atlas: string): Record<string, number | null> {
	const result: Record<string, number | null> = {
		".shipfr/project.md": versionOf(fileOf(atlas, ".shipfr/project.md")),
	};
	for (const folder of ["issues", "comments", "reviews", "imports"]) {
		for (const name of readdirSync(join(atlas, ".shipfr", folder)).sort()) {
			const path = `.shipfr/${folder}/${name}`;
			result[path] = versionOf(fileOf(atlas, path));
		}
	}
	return result;
}

/** The planned paths of the fixture, records by path and the descriptor last. */
const PLANNED = [
	".shipfr/comments/ATL-42-c1.md",
	".shipfr/imports/csv.md",
	".shipfr/imports/json.md",
	".shipfr/issues/ATL-31-design-the-session-flow.md",
	".shipfr/issues/ATL-41-plan-the-trip-page.md",
	".shipfr/issues/ATL-42-add-email-sign-in.md",
	".shipfr/issues/ATL-43-show-trip-dates-in-the-header.md",
	".shipfr/issues/ATL-50-keep-every-byte.md",
	".shipfr/issues/ATL-51-windows-line-endings.md",
	".shipfr/issues/ATL-9-write-the-readme.md",
	".shipfr/project.md",
];

/** Runs `crash-entry.ts` with the test step, killed after `kill` files or at a write step when given. */
function runProcess(
	m: M,
	args: readonly string[],
	cwd: string,
	env: Record<string, string> = {},
): Promise<Run & { signal: NodeJS.Signals | null }> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [crashEntry, ...args], {
			cwd,
			env: childEnv({
				PATH: process.env.PATH,
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
				SHIPFR_ACTOR: "lee",
				...UPGRADING,
				...env,
			}),
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.stdin.end("");
		child.once("error", reject);
		// On close, not exit: the line a killed process ends with may still be in the pipe at its exit.
		child.once("close", (code, signal) => resolve({ code: code ?? -1, signal, stdout, stderr }));
	});
}

/** The journal entries left in runtime.sqlite. */
function openWrites(m: M): number {
	const db = new DatabaseSync(join(m.data, "runtime.sqlite"), { readOnly: true });
	try {
		return (db.prepare("SELECT count(*) AS n FROM writes").get() as { n: number }).n;
	} finally {
		db.close();
	}
}

/** Temporary files left in the project's `.shipfr/` folders. */
function temps(atlas: string): string[] {
	return ["", "issues", "comments", "imports"].flatMap((folder) =>
		readdirSync(join(atlas, ".shipfr", folder)).filter((name) => name.startsWith(".")),
	);
}

async function dryRun(m: M, atlas: string): Promise<ProjectUpgrade> {
	const run = await m.runUpgrading(["project", "upgrade", "--dry-run", "--json"], atlas);
	expect(run.code, run.stdout + run.stderr).toBe(0);
	return success<ProjectUpgrade>(run).data;
}

const agents: Client[] = [];
afterEach(async () => {
	for (const agent of agents.splice(0)) await agent.close().catch(() => undefined);
});

describe("project upgrade, with the test step", () => {
	it("dry-runs each file's diff and a plan revision writing nothing, then applies it after a snapshot (AC-1, AC-3)", async () => {
		const m = machine();
		const atlas = await upgradable(m);
		const before = snapshot(m.home);

		const plan = await dryRun(m, atlas);
		expect(plan.files.map((f) => f.path)).toEqual(PLANNED);
		expect(plan.left.map((l) => l.path)).not.toContain(".shipfr/imports/csv.md");
		expect(plan.left.map((l) => l.path)).not.toContain(".shipfr/imports/json.md");
		expect(plan.latest).toBe(2);
		expect(plan.descriptor_version).toBe(1);
		expect(plan.sealed).toBe(1);
		expect(plan.steps).toEqual([{ id: "test.1-to-2", from: 1, to: 2, files: PLANNED.length }]);
		expect(plan.plan_revision).toMatch(/^sha256:[0-9a-f]{64}$/);
		const kept = plan.files.find((f) => f.path.endsWith("ATL-50-keep-every-byte.md"));
		expect(kept?.diff).toEqual([
			{ op: " ", line: 2, text: "# a comment above the version" },
			{ op: "-", line: 3, text: "schema_version: 1   # and one after it" },
			{ op: "+", line: 3, text: "schema_version: 2   # and one after it" },
			{ op: " ", line: 4, text: 'uid: "019b3fa1-2ce8-7000-8000-000000000050"' },
			{ op: " ", line: 10, text: "labels: [one,  two]" },
			{ op: "-", line: 11, text: "obsolete: true" },
			{ op: "+", line: 11, text: "obsolete: null" },
			{ op: " ", line: 12, text: "x-unknown-key:" },
			{ op: " ", line: 16, text: "    score: 0x10   # hex stays hex" },
			{ op: "+", line: 17, text: "upgraded_by: test.1-to-2" },
			{ op: " ", line: 17, text: "---" },
		]);
		// Newer and invalid files are left and listed, each with a warning.
		expect(plan.left.map((l) => [l.path, l.reason, l.version])).toEqual([
			[".shipfr/issues/ATL-60-from-a-newer-shipfr.md", "newer", 3],
			[".shipfr/issues/ATL-61-broken.md", "invalid", null],
		]);

		const human = await m.runUpgrading(["project", "upgrade", "--dry-run"], atlas);
		expect(human.code).toBe(0);
		expect(human.stdout).toContain(
			`Upgrading ATL  Atlas would change ${PLANNED.length} files to format 2.`,
		);
		expect(human.stdout).toContain("  11 + obsolete: null");
		expect(human.stdout).toContain("  .shipfr/issues/ATL-60-from-a-newer-shipfr.md  newer");
		expect(human.stdout).toContain(
			`To upgrade, run: shipfr project upgrade --apply --plan-revision ${plan.plan_revision}`,
		);
		expect(human.stderr).toContain("schema_version 3");
		// Nothing written: every byte and modification time as it was.
		expect(snapshot(m.home)).toStrictEqual(before);

		const applied = await m.runUpgrading(
			["project", "upgrade", "--apply", "--plan-revision", plan.plan_revision, "--json"],
			atlas,
		);
		expect(applied.code, applied.stdout).toBe(0);
		const result = success<ProjectUpgrade>(applied).data;
		expect(result.files.map((f) => [f.path, f.new_revision])).toEqual(
			plan.files.map((f) => [f.path, f.new_revision]),
		);
		const path = result.snapshot?.path ?? "";
		expect(path.startsWith(join(m.data, "backups", "ATL-"))).toBe(true);
		expect(path).toMatch(/-\d{8}T\d{6}Z-pre-upgrade\.zip$/);
		await expectPrivate(path, 0o600, nodeFolderGuard.read);
		// The snapshot holds the files as they were before the first write, and no review key.
		const zip = await openZipFile(path);
		try {
			const entry = zip.entries.find(
				(e) => e.path === "atlas/.shipfr/issues/ATL-50-keep-every-byte.md",
			);
			if (entry === undefined) throw new Error("not in the snapshot");
			expect(Buffer.from(await zip.read(entry, entry.size)).toString("utf8")).toBe(KEPT);
			const descriptor = zip.entries.find((e) => e.path === "atlas/.shipfr/project.md");
			if (descriptor === undefined) throw new Error("no descriptor in the snapshot");
			expect(
				versionOf(Buffer.from(await zip.read(descriptor, descriptor.size)).toString("utf8")),
			).toBe(1);
			expect(zip.entries.map((e) => e.path)).not.toContain("shipfr-backup/review.key");
		} finally {
			await zip.close();
		}

		// AC-3: every byte but the step's edits kept.
		expect(fileOf(atlas, ".shipfr/issues/ATL-50-keep-every-byte.md")).toBe(KEPT_UPGRADED);
		// A CSV and a JSON import config, each judged by the reader its `source` names (review r2): upgraded, and only
		// their version moved.
		for (const [path, before] of [
			[".shipfr/imports/csv.md", CSV_CONFIG],
			[".shipfr/imports/json.md", JSON_CONFIG],
		] as const) {
			expect(fileOf(atlas, path)).toBe(before.replace("schema_version: 1", "schema_version: 2"));
		}
		expect(fileOf(atlas, ".shipfr/issues/ATL-51-windows-line-endings.md")).toBe(CRLF_UPGRADED);
		const after = snapshot(m.home);
		for (const left of ["ATL-60-from-a-newer-shipfr.md", "ATL-61-broken.md"]) {
			const key = `./dev/atlas/.shipfr/issues/${left}`;
			expect(after[key]).toBe(before[key]);
		}
		expect(after["./dev/atlas/.shipfr/reviews/ATL-42-r1.md"]).toBe(
			before["./dev/atlas/.shipfr/reviews/ATL-42-r1.md"],
		);
		expect(versions(atlas)).toEqual({
			...Object.fromEntries(PLANNED.map((p) => [p, 2])),
			".shipfr/issues/ATL-60-from-a-newer-shipfr.md": 3,
			".shipfr/issues/ATL-61-broken.md": 1,
			".shipfr/reviews/ATL-42-r1.md": 1,
		});
		expect(openWrites(m)).toBe(0);
		expect(temps(atlas)).toEqual([]);

		// Done: a new dry run has nothing left, and reads no longer note an upgrade.
		const done = await dryRun(m, atlas);
		expect(done.up_to_date).toBe(true);
		const shown = await m.runUpgrading(["project", "show", "--json"], atlas);
		expect(shown.stdout).not.toContain("schema.upgrade_available");
	});

	it("stops with nothing written when a file changed since the dry run, and finishes from a new one (AC-2)", async () => {
		const m = machine();
		const atlas = await upgradable(m);
		const plan = await dryRun(m, atlas);
		const issue = join(atlas, ...ISSUES, "ATL-42-add-email-sign-in.md");
		const edited = `${readFileSync(issue, "utf8")}\nA line added in an editor.\n`;
		writeFileSync(issue, edited);
		const before = snapshot(m.home);

		const refused = await m.runUpgrading(
			["project", "upgrade", "--apply", "--plan-revision", plan.plan_revision, "--json"],
			atlas,
		);
		expect(refused.code).toBe(4);
		expect(failed(refused).error.code).toBe("upgrade.stale_plan");
		expect(projects(snapshot(m.home))).toStrictEqual(projects(before));
		expect(existsSync(join(m.data, "backups"))).toBe(false);

		const again = await dryRun(m, atlas);
		expect(again.plan_revision).not.toBe(plan.plan_revision);
		const applied = await m.runUpgrading(
			["project", "upgrade", "--apply", "--plan-revision", again.plan_revision],
			atlas,
		);
		expect(applied.code, applied.stderr).toBe(0);
		expect(applied.stdout).toContain(
			`Upgraded ATL  Atlas: ${PLANNED.length} files now at format 2.`,
		);
		expect(applied.stdout).toContain("Snapshot");
		// The test step's two edits, spliced; the editor's line kept.
		const closing = edited.indexOf("\n---\n", 4);
		expect(readFileSync(issue, "utf8")).toBe(
			`${edited.slice(0, closing)}\nupgraded_by: test.1-to-2${edited.slice(closing)}`.replace(
				"schema_version: 1",
				"schema_version: 2",
			),
		);
		expect(readFileSync(issue, "utf8")).toContain("A line added in an editor.");
	});

	it("killed after N files, is finished by a new dry run and apply (AC-2)", async () => {
		const m = machine();
		const atlas = await upgradable(m);
		const plan = await dryRun(m, atlas);

		const killed = await runProcess(
			m,
			["project", "upgrade", "--apply", "--plan-revision", plan.plan_revision],
			atlas,
			{ SHIPFR_TEST_UPGRADE_KILL: "3" },
		);
		expect(diedAt(killed, "upgrade file 3", process.platform), killed.stderr).toBe(true);
		const now = versions(atlas);
		expect(PLANNED.filter((p) => now[p] === 2)).toEqual(PLANNED.slice(0, 3));
		// The descriptor moves last: the project still reads as needing the upgrade.
		expect(now[".shipfr/project.md"]).toBe(1);
		expect(readdirSync(join(m.data, "backups"))).toHaveLength(1);

		// Each file's version is the progress: the new dry run lists only the rest.
		const rest = await runProcess(m, ["project", "upgrade", "--dry-run", "--json"], atlas);
		expect(rest.code, rest.stderr).toBe(0);
		const restPlan = success<ProjectUpgrade>(rest).data;
		expect(restPlan.files.map((f) => f.path)).toEqual(PLANNED.slice(3));
		const finished = await runProcess(
			m,
			["project", "upgrade", "--apply", "--plan-revision", restPlan.plan_revision],
			atlas,
		);
		expect(finished.code, finished.stderr).toBe(0);
		const end = versions(atlas);
		expect(PLANNED.every((p) => end[p] === 2)).toBe(true);
		expect(fileOf(atlas, ".shipfr/issues/ATL-50-keep-every-byte.md")).toBe(KEPT_UPGRADED);
		// A new snapshot for the second run.
		expect(readdirSync(join(m.data, "backups"))).toHaveLength(2);
		expect(openWrites(m)).toBe(0);
		expect(temps(atlas)).toEqual([]);
	});

	for (const step of ["temp", "renamed"] as const) {
		it(`killed mid-write (${step}), its journal entry is settled by the next apply (AC-2)`, async () => {
			const m = machine();
			const atlas = await upgradable(m);
			const plan = await dryRun(m, atlas);
			const killed = await runProcess(
				m,
				["project", "upgrade", "--apply", "--plan-revision", plan.plan_revision],
				atlas,
				{ SHIPFR_TEST_CRASH: step },
			);
			expect(diedAt(killed, step, process.platform), killed.stderr).toBe(true);
			expect(openWrites(m)).toBe(1);
			const first = PLANNED[0] as string;
			// `temp`: the file is as it was, its temporary file beside it; `renamed`: it landed.
			expect(versions(atlas)[first]).toBe(step === "temp" ? 1 : 2);
			if (step === "temp") expect(temps(atlas)).toHaveLength(1);

			const rest = await runProcess(m, ["project", "upgrade", "--dry-run", "--json"], atlas);
			const restPlan = success<ProjectUpgrade>(rest).data;
			expect(restPlan.files.map((f) => f.path)).toEqual(
				step === "temp" ? PLANNED : PLANNED.slice(1),
			);
			// A dry run settles nothing.
			expect(openWrites(m)).toBe(1);
			const finished = await runProcess(
				m,
				["project", "upgrade", "--apply", "--plan-revision", restPlan.plan_revision],
				atlas,
			);
			expect(finished.code, finished.stderr).toBe(0);
			expect(openWrites(m)).toBe(0);
			expect(temps(atlas)).toEqual([]);
			const end = versions(atlas);
			expect(PLANNED.every((p) => end[p] === 2)).toBe(true);
		});
	}

	it("never runs from a read: every read command leaves every byte and modification time unchanged (AC-3)", async () => {
		const m = machine();
		const atlas = await upgradable(m);
		const messy = m.project("messy");
		await m.run(["project", "add"], messy);
		// Issue show and the context pack bring the index's rows up to date first (SHIP-300.3).
		for (const cwd of [atlas, messy, m.home]) {
			for (const args of INDEXED) await m.runUpgrading(args, cwd);
		}
		const before = snapshot(m.home);
		const notes: string[] = [];
		for (const cwd of [atlas, join(atlas, "src"), messy, m.home]) {
			for (const args of READS) {
				await m.runUpgrading(args, cwd);
				const json = await m.runUpgrading([...args, "--json"], cwd);
				if (json.stdout.includes('"schema.upgrade_available"')) notes.push(args.join(" "));
			}
		}
		expect(snapshot(m.home)).toStrictEqual(before);
		// The reads of Atlas note the upgrade, with the command.
		expect(notes).toContain("project show");
		expect(notes).toContain("issue list");
		const shown = await m.runUpgrading(["project", "show"], atlas);
		expect(shown.stderr).toContain("shipfr project upgrade --dry-run");

		// The same through a service with the step, and its MCP read tools.
		const service = await startService(m, UPGRADING, crashEntry);
		const settle = snapshot(m.home);
		for (const args of INDEXED) await m.run(args, atlas);
		// The service's own files, and SQLite's sidecars beside the activity log (its `activity_list` opens it), aren't project data.
		const viaService = (paths: Record<string, string>): Record<string, string> =>
			Object.fromEntries(
				Object.entries(paths).filter(
					([path]) =>
						!path.includes("/service") &&
						path !== "./shipfr-data" &&
						!/\.sqlite-(wal|shm)$/.test(path),
				),
			);
		const served = viaService(snapshot(m.home));
		expect(viaService(settle)).toStrictEqual(served);
		for (const args of READS) {
			await m.run(args, atlas);
			await m.run([...args, "--json"], atlas);
		}
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start", "--actor", "robo"],
			cwd: atlas,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
				// Node's compile cache would write under HOME: not a read's doing.
				NODE_DISABLE_COMPILE_CACHE: "1",
			}),
			stderr: "pipe",
		});
		const client = new Client({ name: "claude-code", version: "0" });
		await client.connect(transport);
		agents.push(client);
		const { tools } = await client.listTools();
		const reads = tools.filter((tool) => tool.annotations?.readOnlyHint === true);
		expect(reads.length).toBeGreaterThan(20);
		for (const tool of reads) {
			const required = (tool.inputSchema as { required?: string[] }).required ?? [];
			const args: Record<string, unknown> = {};
			if (required.includes("ref")) args.ref = "ATL-42";
			if (required.includes("query")) args.query = "trip";
			if (required.includes("path")) args.path = "docs/guide.md";
			await client.callTool({ name: tool.name, arguments: args });
		}
		const shownTool = await client.callTool({ name: "project_show", arguments: {} });
		expect(JSON.stringify(shownTool.structuredContent)).toContain("schema.upgrade_available");
		expect(viaService(snapshot(m.home))).toStrictEqual(served);
		expect(service.pid).toBeGreaterThan(0);
	});

	it("upgrades through HTTP and MCP, writing only through the plan (AC-1)", async () => {
		const m = machine();
		const atlas = await upgradable(m);
		const service = await startService(m, UPGRADING, crashEntry);
		const record = serviceFiles(m).read();
		if (record === null) throw new Error("no service record");
		const post = async (body: unknown) => {
			const response = await fetch(`${service.address}/v1/upgradeProject`, {
				method: "POST",
				headers: { authorization: `Bearer ${record.token}`, "content-type": "application/json" },
				body: JSON.stringify(body),
			});
			return { status: response.status, body: (await response.json()) as Record<string, unknown> };
		};
		const dry = await post({ scope: { cwd: atlas }, mode: "dry_run" });
		expect(dry.status).toBe(200);
		const plan = (dry.body as { value: ProjectUpgrade }).value;
		expect(plan.files.map((f) => f.path)).toEqual(PLANNED);
		// A plan revision that isn't this plan's writes nothing.
		const stale = await post({
			scope: { cwd: atlas },
			mode: "apply",
			plan_revision: `sha256:${"0".repeat(64)}`,
		});
		expect(stale.status).toBe(409);
		expect((stale.body as { error: { code: string } }).error.code).toBe("upgrade.stale_plan");
		expect(versions(atlas)[".shipfr/project.md"]).toBe(1);
		// No path to write, and a page can't upgrade.
		const extra = await post({ scope: { cwd: atlas }, mode: "dry_run", output: "/tmp/x" });
		expect(extra.status).toBe(400);
		const fromPage = await fetch(`${service.address}/v1/upgradeProject`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: service.address },
			body: JSON.stringify({ scope: { cwd: atlas }, mode: "dry_run" }),
		});
		expect(fromPage.status).toBe(401);

		// MCP: the dry run, then apply with its revision.
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start", "--actor", "robo"],
			cwd: atlas,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
				// Node's compile cache would write under HOME: not a read's doing.
				NODE_DISABLE_COMPILE_CACHE: "1",
			}),
			stderr: "pipe",
		});
		const client = new Client({ name: "claude-code", version: "0" });
		await client.connect(transport);
		agents.push(client);
		const call = async (args: Record<string, unknown>): Promise<Envelope<ProjectUpgrade>> =>
			(await client.callTool({ name: "project_upgrade", arguments: args }))
				.structuredContent as unknown as Envelope<ProjectUpgrade>;
		const mcpDry = await call({ mode: "dry_run" });
		if (!mcpDry.ok) throw new Error(JSON.stringify(mcpDry));
		expect(mcpDry.data.plan_revision).toBe(plan.plan_revision);
		const mcpApplied = await call({ mode: "apply", plan_revision: mcpDry.data.plan_revision });
		if (!mcpApplied.ok) throw new Error(JSON.stringify(mcpApplied));
		expect(mcpApplied.data.snapshot?.path.startsWith(join(m.data, "backups"))).toBe(true);
		expect(fileOf(atlas, ".shipfr/issues/ATL-50-keep-every-byte.md")).toBe(KEPT_UPGRADED);
		expect((await call({ mode: "dry_run" })).ok).toBe(true);
		shipfr(["service", "stop"], atlas, m);
	});
});

describe("project upgrade, files it can't write (review r1)", () => {
	it("leaves a read-only and a hard-linked file, holds the descriptor back, and finishes once they can be written", async () => {
		const m = machine();
		const atlas = await upgradable(m);
		const linked = join(atlas, ".shipfr", "issues", "ATL-41-plan-the-trip-page.md");
		const readOnly = join(atlas, ".shipfr", "issues", "ATL-9-write-the-readme.md");
		const outside = join(m.home, "linked-copy.md");
		linkSync(linked, outside);
		const asRoot = process.getuid?.() === 0;
		if (!asRoot) chmodSync(readOnly, 0o444);
		const before = { linked: readFileSync(linked), readOnly: readFileSync(readOnly) };

		const plan = await dryRun(m, atlas);
		const held = [
			".shipfr/issues/ATL-41-plan-the-trip-page.md",
			...(asRoot ? [] : [".shipfr/issues/ATL-9-write-the-readme.md"]),
			".shipfr/project.md",
		];
		expect(plan.files.map((f) => f.path)).toEqual(PLANNED.filter((p) => !held.includes(p)));
		const refused = plan.left.filter((l) => l.reason === "refused");
		expect(refused.map((l) => l.path).sort()).toEqual([...held].sort());
		expect(refused.find((l) => l.path.includes("ATL-41"))?.message).toContain("hard links");

		const applied = await m.runUpgrading(
			["project", "upgrade", "--apply", "--plan-revision", plan.plan_revision],
			atlas,
		);
		expect(applied.code, applied.stdout + applied.stderr).toBe(0);
		expect(applied.stdout).toContain("Left as they are");
		// Neither file nor the outside link changed, and the descriptor waits at format 1.
		expect(readFileSync(linked)).toEqual(before.linked);
		expect(readFileSync(outside)).toEqual(before.linked);
		expect(readFileSync(readOnly)).toEqual(before.readOnly);
		expect(versions(atlas)[".shipfr/project.md"]).toBe(1);
		expect(readdirSync(join(m.data, "backups"))).toHaveLength(1);

		// Writable again: a new dry run plans the rest, the descriptor last, and apply finishes.
		rmSync(outside);
		if (!asRoot) chmodSync(readOnly, 0o644);
		const rest = await dryRun(m, atlas);
		expect(rest.files.map((f) => f.path)).toEqual(held);
		const finished = await m.runUpgrading(
			["project", "upgrade", "--apply", "--plan-revision", rest.plan_revision],
			atlas,
		);
		expect(finished.code, finished.stdout + finished.stderr).toBe(0);
		expect(versions(atlas)[".shipfr/project.md"]).toBe(2);
		expect((await dryRun(m, atlas)).up_to_date).toBe(true);
	});
});

describe("project upgrade, as shipped (no step, call 8)", () => {
	it("answers that the project is at the newest format, and writes nothing", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect((await m.run(["project", "add"], atlas)).code).toBe(0);
		const before = snapshot(m.home);
		const human = await m.run(["project", "upgrade", "--dry-run"], atlas);
		expect(human.code).toBe(0);
		expect(human.stdout).toContain(
			"ATL  Atlas is at format 1, the newest this ShipFR knows: nothing to upgrade.",
		);
		const plan = success<ProjectUpgrade>(
			await m.run(["project", "upgrade", "--dry-run", "--json"], atlas),
		).data;
		expect(plan.up_to_date).toBe(true);
		expect(plan.files).toEqual([]);
		const applied = await m.run(
			["project", "upgrade", "--apply", "--plan-revision", plan.plan_revision, "--json"],
			atlas,
		);
		expect(success<ProjectUpgrade>(applied).data.snapshot).toBeNull();
		expect(projects(snapshot(m.home))).toStrictEqual(projects(before));
		expect(existsSync(join(m.data, "backups"))).toBe(false);
		// Reads note nothing.
		expect((await m.run(["project", "show", "--json"], atlas)).stdout).not.toContain(
			"schema.upgrade_available",
		);
	});

	it("needs exactly one of --dry-run and --apply, and --plan-revision with --apply", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		for (const args of [
			["project", "upgrade"],
			["project", "upgrade", "--dry-run", "--apply"],
			["project", "upgrade", "--apply"],
			["project", "upgrade", "--dry-run", "--plan-revision", "sha256:x"],
		]) {
			expect((await m.run(args, atlas)).code).toBe(2);
		}
	});
});
