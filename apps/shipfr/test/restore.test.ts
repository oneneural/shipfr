import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	ActivityList,
	BackupCreated,
	BackupRestored,
	Envelope,
	ExecutionList,
	IssueShow,
	ProjectDetail,
	ReviewList,
	SearchResult,
} from "@shipfr/contracts";
import { createZipWriter, openZipFile } from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { main } from "../src/compose.ts";
import { diedAt } from "./crash-point.ts";
import { failed, machine, type Run, revisionIn, snapshot, success } from "./harness.ts";
import { bin, serviceFiles, shipfr, startService } from "./service-harness.ts";
import { tilded } from "./tilde.ts";

// SHIP-345.4, ADR 0032: `shipfr backup restore` on another machine, two temporary HOME and SHIPFR_HOME pairs. A
// restore writes only a new folder, registers it, imports the runtime rows and moves the claim epoch on (no claim
// live), adds the agent profiles, builds the index, and is finished by running it again after a kill at any step. Only
// a person at the CLI's terminal trusts the backup's review key, for the reviews it carried as verified; MCP, HTTP and
// `--json` never do, and no output holds the key.

type M = ReturnType<typeof machine>;

const crashEntry = fileURLToPath(new URL("./crash-entry.ts", import.meta.url));
const PLAN = "1. Pack the bags.\n2. Check the tickets.";

/** A review key whose encodings no other test value holds. */
const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 0xff));
const KEY_ID = createHash("sha256").update(KEY).digest("hex").slice(0, 16);
const KEY_FORMS = [KEY.toString("hex"), KEY.toString("base64"), KEY.toString("base64url")];

function expectNoKey(text: string, where: string): void {
	for (const form of KEY_FORMS) expect(text.includes(form), `${where} holds the key`).toBe(false);
}

const agents: Client[] = [];
afterEach(async () => {
	for (const client of agents.splice(0)) await client.close().catch(() => undefined);
});

/** `shipfr <args>` in-process as from a terminal, `typed` on standard input. */
async function inTerminal(
	m: M,
	args: readonly string[],
	cwd: string,
	typed: string,
	actor = "dana",
	beforeAnswer: () => void = () => undefined,
): Promise<Run> {
	let stdout = "";
	let stderr = "";
	const code = await main({
		argv: args,
		cwd,
		env: { HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1", SHIPFR_ACTOR: actor },
		platform: process.platform,
		home: m.home,
		stdin: {
			isTTY: true,
			async *[Symbol.asyncIterator]() {
				// What happens while the person reads the prompt, before they answer.
				beforeAnswer();
				yield typed;
			},
		},
		stdout: { write: (text: string) => (stdout += text), isTTY: true },
		stderr: { write: (text: string) => (stderr += text), isTTY: true },
		clock: { now: () => new Date("2026-11-29T12:00:00.500Z") },
	});
	return { code, stdout, stderr };
}

/**
 * Machine A: atlas registered, ATL-42's plan approved at a terminal (sealed with A's key), ATL-43 claimed and started by
 * the agent profile ship-cl with a handoff, and a backup of it. Answers the backup's path.
 */
async function machineA(): Promise<{ a: M; root: string; backup: string; created: BackupCreated }> {
	const a = machine();
	const root = a.project("atlas");
	expect((await a.run(["project", "add"], root)).code).toBe(0);
	writeFileSync(join(a.data, "review.key"), KEY, { mode: 0o600 });
	const noted = await a.run(
		[
			"issue",
			"note",
			"ATL-42",
			"--section",
			"plan",
			"--set",
			"--body-file",
			"-",
			"--expected-revision",
			await revisionIn(a, "issue", "ATL-42", root),
		],
		root,
		undefined,
		`${PLAN}\n`,
	);
	expect(noted.code, noted.stderr).toBe(0);
	const approved = await inTerminal(a, ["issue", "approve", "ATL-42"], root, "yes\n");
	expect(approved.code, approved.stderr).toBe(0);
	expect((await a.run(["agent", "add", "ship-cl", "--client", "claude-code"])).code).toBe(0);
	const claimed = await a.run(["issue", "claim", "ATL-43", "--start", "--actor", "ship-cl"], root);
	expect(claimed.code, claimed.stderr).toBe(0);
	const handoff = await a.run(
		["execution", "handoff", "ATL-43", "--actor", "ship-cl", "--body-file", "-"],
		root,
		undefined,
		"Halfway there.\n\n### Done\n\n- The header.\n\n### Remaining\n\n- The dates.\n\n### Next step\n\nShow the dates.\n",
	);
	expect(handoff.code, handoff.stderr).toBe(0);
	// The claim and its execution under the profile, as an MCP session's would be.
	const db = new DatabaseSync(join(a.data, "runtime.sqlite"));
	db.prepare("UPDATE claims SET agent = 'ship-cl'").run();
	db.prepare("UPDATE executions SET agent = 'ship-cl'").run();
	db.close();
	const made = await a.run(["backup", "create", "--json"], root);
	expect(made.code, made.stderr).toBe(0);
	const created = success<BackupCreated>(made).data;
	expect(created.review_key).toStrictEqual({ included: true, key_id: KEY_ID });
	return { a, root, backup: created.path as string, created };
}

/** Every file under `root`, relative with `/` between its parts on every system, with its SHA-256. */
function hashes(root: string): Record<string, string> {
	const found: Record<string, string> = {};
	const walk = (folder: string): void => {
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			const path = join(folder, entry.name);
			if (entry.isDirectory()) walk(path);
			else
				found[relative(root, path).split(sep).join("/")] = createHash("sha256")
					.update(readFileSync(path))
					.digest("hex");
		}
	};
	walk(root);
	return found;
}

/** The project files A's backup holds, by their hashes on A. */
const backedUp = (root: string): Record<string, string> =>
	Object.fromEntries(
		Object.entries(hashes(root)).filter(
			([path]) => path.startsWith(".shipfr/") || path.startsWith("docs/"),
		),
	);

/** The claim epoch row of a project in a data folder's runtime store. */
function epochRow(m: M, uid: string): { epoch: number; reason: string; rotated_by: string } | null {
	const db = new DatabaseSync(join(m.data, "runtime.sqlite"), { readOnly: true });
	try {
		const row = db
			.prepare("SELECT epoch, reason, rotated_by FROM claim_epochs WHERE project_uid = ?")
			.get(uid) as { epoch: number; reason: string; rotated_by: string } | undefined;
		return row === undefined ? null : { ...row, epoch: Number(row.epoch) };
	} finally {
		db.close();
	}
}

/** The registry's entries. */
const entries = (m: M): { uid: string; path: string; archived_at?: string }[] =>
	((m.registry() as { projects?: { uid: string; path: string }[] } | null)?.projects ?? []) as {
		uid: string;
		path: string;
	}[];

/** MCP's `shipfr mcp start` from `cwd`; each tool answer's text is checked for the key. */
async function mcpAgent(m: M, cwd: string) {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [bin, "mcp", "start", "--actor", "robo"],
		cwd,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: m.home,
			SHIPFR_HOME: m.data,
			NO_COLOR: "1",
		}),
		stderr: "pipe",
	});
	let stderr = "";
	transport.stderr?.on("data", (chunk: Buffer) => {
		stderr += chunk.toString("utf8");
	});
	const client = new Client({ name: "claude-code", version: "0" });
	await client.connect(transport);
	agents.push(client);
	return {
		stderr: () => stderr,
		async call<T>(name: string, args: Record<string, unknown>): Promise<Envelope<T>> {
			const result = await client.callTool({ name, arguments: args });
			const text = (result.content as { type: string; text: string }[])[0]?.text ?? "";
			expectNoKey(text, name);
			return result.structuredContent as unknown as Envelope<T>;
		},
	};
}

/** Runs `crash-entry.ts` (or the built binary) as a real process, killed at a restore step when `step` is given. */
function runProcess(
	m: M,
	args: readonly string[],
	cwd: string,
	{
		step,
		tty,
		input,
		via = bin,
	}: { step?: string; tty?: boolean; input?: string; via?: string } = {},
): Promise<Run & { signal: NodeJS.Signals | null }> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [via, ...args], {
			cwd,
			env: childEnv({
				PATH: process.env.PATH,
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
				SHIPFR_ACTOR: "lee",
				...(step === undefined ? {} : { SHIPFR_TEST_RESTORE: step }),
				...(tty === true ? { SHIPFR_TEST_TTY: "1" } : {}),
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
		child.stdin.end(input ?? "");
		child.once("error", reject);
		// On close, not exit: the line a killed process ends with may still be in the pipe at its exit.
		child.once("close", (code, signal) => resolve({ code: code ?? -1, signal, stdout, stderr }));
	});
}

describe("backup restore on another machine (AC-1)", () => {
	it("gives the same UID, IDs, files and verified seals, a built index, no live claim, and the handoff to go on from", async () => {
		const { a, root, backup } = await machineA();
		const b = machine();
		// A dry run checks the backup and writes nothing, not even the data folder.
		const before = snapshot(b.home);
		const dry = await b.run(["backup", "restore", backup, "--dry-run", "--json"]);
		expect(dry.code, dry.stdout).toBe(0);
		expect(success<BackupRestored>(dry).data).toMatchObject({
			mode: "dry_run",
			target: join(b.home, "ShipFR", "atlas"),
			files: { state: "would_write", count: expect.any(Number) },
			registration: "would_register",
			runtime: { import: "would_import", claims: 1, executions: 1, live_claims: 0 },
			review_key: { included: true, key_id: KEY_ID, trust: "would_ask" },
			index: null,
		});
		expect(snapshot(b.home)).toStrictEqual(before);

		// At a terminal, the person trusts the key for the one approval the backup carried as verified.
		const restored = await inTerminal(b, ["backup", "restore", backup], b.home, "yes\n", "lee");
		expect(restored.code, restored.stderr).toBe(0);
		expect(restored.stdout).toContain(`The backup's review key ${KEY_ID} verifies 1 review of ATL`);
		expect(restored.stdout).toContain("ATL-42-r1");
		expect(restored.stdout).toContain(`Restored ATL  Atlas to ${tilded("ShipFR", "atlas")}.`);
		expect(restored.stdout).toContain("1 of 1 verified review verified here");
		expect(restored.stdout).toContain("No claim is live");
		expect(restored.stderr).not.toContain("restore.seal_unverified");
		expectNoKey(restored.stdout + restored.stderr, "the terminal restore");
		const target = join(b.home, "ShipFR", "atlas");

		// The same files, byte for byte, and nothing else; never the backup's own folder or manifest.
		expect(hashes(target)).toStrictEqual(backedUp(root));
		expect(existsSync(join(target, "shipfr-backup"))).toBe(false);
		expect(existsSync(join(target, "shipfr-export.json"))).toBe(false);
		const sourceTime = statSync(join(root, ".shipfr", "project.md")).mtimeMs;
		expect(Math.floor(statSync(join(target, ".shipfr", "project.md")).mtimeMs / 1000)).toBe(
			Math.floor(sourceTime / 1000),
		);

		// The same UID and IDs, registered here.
		const shownA = success<ProjectDetail>(await a.run(["project", "show", "--json"], root)).data;
		const shownB = success<ProjectDetail>(await b.run(["project", "show", "--json"], target)).data;
		expect(shownB.uid).toBe(shownA.uid);
		expect(shownB.key).toBe("ATL");
		const ids = async (m: M, cwd: string): Promise<string[]> =>
			(
				JSON.parse((await m.run(["issue", "list", "--json"], cwd)).stdout) as {
					data: { issues: { id: string; uid: string }[] };
				}
			).data.issues
				.map((issue) => `${issue.id} ${issue.uid}`)
				.sort();
		expect(await ids(b, target)).toStrictEqual(await ids(a, root));
		expect(entries(b)).toHaveLength(1);

		// The approval verifies here with the trusted key, and the plan counts as approved.
		const reviews = success<ReviewList>(
			await b.run(["issue", "reviews", "ATL-42", "--json"], target),
		).data;
		expect(reviews.reviews[0]).toMatchObject({ id: "ATL-42-r1", unverified: null });
		// Windows has no mode bits: there the data folder's access list keeps the key private (data-folder-acl.test.ts).
		if (process.platform !== "win32") {
			expect(statSync(join(b.data, "review-keys", `${KEY_ID}.key`)).mode & 0o777).toBe(0o400);
			expect(statSync(join(b.data, "review-keys")).mode & 0o777).toBe(0o700);
		}
		expect(existsSync(join(b.data, "review.key"))).toBe(false);

		// The index is built: a body word is found.
		const found = success<SearchResult>(await b.run(["search", "header", "--json"], target)).data;
		expect(found.hits.map((hit) => ("id" in hit ? hit.id : null))).toContain("ATL-43");

		// No claim is live; the execution reads reset, its handoff readable; anyone can claim the issue again.
		const issue = success<IssueShow>(
			await b.run(["issue", "show", "ATL-43", "--json"], target),
		).data;
		expect(issue.claim ?? null).toBeNull();
		const executions = success<ExecutionList>(
			await b.run(["execution", "list", "--json"], target),
		).data;
		expect(executions.executions.map((e) => [e.id, e.state])).toStrictEqual([
			["ATL-43-e1", "reset"],
		]);
		expect(epochRow(b, shownA.uid)).toStrictEqual({
			epoch: 2,
			reason: "reset",
			rotated_by: "restore",
		});
		const shown = await b.run(["execution", "show", "ATL-43-e1"], target);
		expect(shown.stdout).toContain("Show the dates.");
		// The real binary: its new execution gets a random UID, where the test machines count theirs from the same start.
		const again = await runProcess(
			b,
			["issue", "claim", "ATL-43", "--start", "--actor", "lee"],
			target,
		);
		expect(again.code, again.stderr).toBe(0);
		expect(again.stdout).toContain("ATL-43-e2");

		// The agent profile came along; the activity log has one project.restored entry.
		const agentsFile = JSON.parse(readFileSync(join(b.data, "agents.json"), "utf8")) as {
			agents: { name: string; client?: string }[];
		};
		expect(agentsFile.agents).toMatchObject([{ name: "ship-cl", client: "claude-code" }]);
		const activity = await b.run(["activity", "--json"], target);
		const kinds = (
			JSON.parse(activity.stdout) as {
				data: { entries: { kind: string; fields: string[] | null }[] };
			}
		).data.entries.map((entry) => entry.kind);
		expect(kinds.filter((kind) => kind === "project.restored")).toHaveLength(1);
		expect(kinds).not.toContain("project.added");
	});
});

describe("never over a folder or a registered copy (AC-2)", () => {
	it("refuses a target that exists: holding files, empty, or a file, writing nothing", async () => {
		const { backup } = await machineA();
		const b = machine();
		const target = join(b.home, "ShipFR", "atlas");
		for (const make of [
			() => {
				mkdirSync(target, { recursive: true });
				writeFileSync(join(target, "notes.md"), "mine\n");
			},
			() => mkdirSync(target, { recursive: true }),
			() => {
				mkdirSync(join(b.home, "ShipFR"), { recursive: true });
				writeFileSync(target, "a file\n");
			},
		]) {
			make();
			const before = snapshot(b.home);
			const run = await b.run(["backup", "restore", backup, "--json"]);
			expect(run.code, run.stdout).toBe(4);
			expect(failed(run).error.code).toBe("conflict.folder_exists");
			expect(snapshot(b.home)).toStrictEqual(before);
			expect(b.registry()).toBeNull();
			const into = join(b.home, "elsewhere");
			mkdirSync(into);
			writeFileSync(join(into, "x"), "x");
			const viaInto = await b.run(["backup", "restore", backup, "--into", into, "--json"]);
			expect(failed(viaInto).error.code).toBe("conflict.folder_exists");
			expect(readdirSync(into)).toStrictEqual(["x"]);
			execRm(target);
			execRm(into);
		}
	});

	it("refuses a registered UID whose folder is there, and moves the entry of one whose folder is gone", async () => {
		const { a, root, backup } = await machineA();
		const elsewhere = join(a.home, "copy");
		const before = snapshot(a.home);
		const copy = await a.run(["backup", "restore", backup, "--into", elsewhere, "--json"]);
		expect(copy.code, copy.stdout).toBe(4);
		expect(failed(copy).error).toMatchObject({
			code: "conflict.project_moved",
			details: { registered_path: root },
		});
		expect(snapshot(a.home)).toStrictEqual(before);

		// The folder is lost: the restore registers the new folder in the entry's place.
		const uid = entries(a)[0]?.uid;
		renameSync(root, join(a.home, "lost"));
		const restored = await a.run(["backup", "restore", backup, "--json"]);
		expect(restored.code, restored.stdout).toBe(0);
		const value = success<BackupRestored>(restored);
		expect(value.data).toMatchObject({ registration: "relocated", relocated: { from: root } });
		expect(value.meta.warnings.map((w) => w.code)).toContain("restore.relocated");
		expect(entries(a)).toMatchObject([{ uid, path: join(a.home, "ShipFR", "atlas") }]);
		// A's own key verifies its review: nothing to trust.
		expect(value.data.review_key.trust).toBe("own_key");
		expect(value.data.seals).toMatchObject({ verified_at_source: 1, verified_here: 1, lost: [] });
	});
});

function execRm(path: string): void {
	rmSync(path, { recursive: true, force: true });
}

describe("a restore killed after each step is finished by the same command (AC-3)", () => {
	it.each(["files", "rename", "runtime", "registry"])(
		"after %s",
		async (step) => {
			const { backup, root } = await machineA();
			const b = machine();
			const args = ["backup", "restore", backup, "--json"];
			const killed = await runProcess(b, args, b.home, { step, via: crashEntry });
			expect(diedAt(killed, `restore ${step}`, process.platform), killed.stderr).toBe(true);
			const target = join(b.home, "ShipFR", "atlas");
			if (step === "files") {
				// The temporary folder is left beside the target, and the target isn't there.
				expect(
					readdirSync(join(b.home, "ShipFR")).filter((n) => n.startsWith(".atlas.restore-")),
				).toHaveLength(1);
				expect(existsSync(target)).toBe(false);
			}

			const again = await runProcess(b, args, b.home);
			expect(again.code, again.stdout + again.stderr).toBe(0);
			const restored = success<BackupRestored>(again);
			expect(restored.data.files.state).toBe(step === "files" ? "written" : "present");
			expect(restored.data.registration).toBe(
				step === "registry" ? "already_registered" : "registered",
			);
			expect(restored.data.runtime.import).toBe(
				step === "registry" ? "done" : step === "runtime" ? "kept" : "imported",
			);
			expect(restored.data.runtime.live_claims).toBe(0);
			expect(restored.meta.warnings.map((w) => w.code)).not.toContain("restore.import_skipped");
			expect(hashes(target)).toStrictEqual(backedUp(root));
			expect(readdirSync(join(b.home, "ShipFR"))).toStrictEqual(["atlas"]);
			expect(entries(b)).toMatchObject([{ path: target }]);
			const row = epochRow(b, restored.data.project.uid);
			expect(row).toMatchObject({ reason: "reset", rotated_by: "restore" });
			// Once per run that imported: a run killed after runtime moved it on once more.
			expect(row?.epoch).toBe(step === "runtime" ? 3 : 2);
			const executions = success<ExecutionList>(
				await b.run(["execution", "list", "--json"], target),
			).data;
			expect(executions.executions.map((e) => e.state)).toStrictEqual(["reset"]);
			// One project.restored entry, even when the run that registered was killed before recording it (review
			// r1, 5), and no second one from a run after.
			const restoredEntries = async (): Promise<number> =>
				success<ActivityList>(
					await b.run(["activity", "--kind", "project.restored", "--json"], target),
				).data.entries.length;
			expect(await restoredEntries()).toBe(1);
			expect((await runProcess(b, args, b.home)).code).toBe(0);
			expect(await restoredEntries()).toBe(1);
		},
		60_000,
	);

	it("after key: the trust stands, and the same command finds every step done", async () => {
		const { backup } = await machineA();
		const b = machine();
		const args = ["backup", "restore", backup];
		const killed = await runProcess(b, args, b.home, {
			step: "key",
			tty: true,
			input: "yes\n",
			via: crashEntry,
		});
		expect(diedAt(killed, "restore key", process.platform), killed.stdout + killed.stderr).toBe(
			true,
		);
		expect(readdirSync(join(b.data, "review-keys")).sort()).toStrictEqual([
			`${KEY_ID}.json`,
			`${KEY_ID}.key`,
		]);
		const again = await runProcess(b, [...args, "--json"], b.home);
		expect(again.code, again.stdout).toBe(0);
		expect(success<BackupRestored>(again).data).toMatchObject({
			registration: "already_registered",
			runtime: { import: "done" },
			review_key: { trust: "already_trusted" },
			seals: { verified_at_source: 1, verified_here: 1, lost: [] },
		});
	}, 60_000);

	it("flags a restore whose folder someone registered by hand before the rows were imported", async () => {
		const { backup } = await machineA();
		const b = machine();
		const args = ["backup", "restore", backup, "--json"];
		const killed = await runProcess(b, args, b.home, { step: "rename", via: crashEntry });
		expect(diedAt(killed, "restore rename", process.platform), killed.stderr).toBe(true);
		const target = join(b.home, "ShipFR", "atlas");
		expect((await b.run(["project", "add"], target)).code).toBe(0);
		const again = await runProcess(b, args, b.home);
		expect(again.code, again.stdout).toBe(0);
		const restored = success<BackupRestored>(again);
		expect(restored.data.runtime.import).toBe("skipped");
		const warning = restored.meta.warnings.find((w) => w.code === "restore.import_skipped");
		expect(warning?.message).toContain("shipfr project reset-claims");
		expect(warning?.message).toContain("shipfr project unregister");
	}, 60_000);
});

describe("the review key's trust (AC-4)", () => {
	it("keeps a target's own key and verifies both machines' reviews", async () => {
		const { backup } = await machineA();
		const b = machine();
		// B has its own project and approval, sealed with its own key.
		const own = b.folder("dev/beacon");
		expect((await b.run(["project", "add", "--init", "--key", "BCN"], own)).code).toBe(0);
		expect((await b.run(["issue", "create", "--title", "Light the beacon"], own)).code).toBe(0);
		const noted = await b.run(
			[
				"issue",
				"note",
				"BCN-1",
				"--section",
				"plan",
				"--set",
				"--body-file",
				"-",
				"--expected-revision",
				await revisionIn(b, "issue", "BCN-1", own),
			],
			own,
			undefined,
			`${PLAN}\n`,
		);
		expect(noted.code, noted.stderr).toBe(0);
		expect((await inTerminal(b, ["issue", "approve", "BCN-1"], own, "yes\n", "lee")).code).toBe(0);
		const ownKey = readFileSync(join(b.data, "review.key"));

		const restored = await inTerminal(b, ["backup", "restore", backup], b.home, "yes\n", "lee");
		expect(restored.code, restored.stderr).toBe(0);
		expect(readFileSync(join(b.data, "review.key"))).toStrictEqual(ownKey);
		const target = join(b.home, "ShipFR", "atlas");
		const theirs = success<ReviewList>(
			await b.run(["issue", "reviews", "ATL-42", "--json"], target),
		).data;
		const mine = success<ReviewList>(
			await b.run(["issue", "reviews", "BCN-1", "--json"], own),
		).data;
		expect(theirs.reviews[0]?.unverified).toBeNull();
		expect(mine.reviews[0]?.unverified).toBeNull();

		// The trusted key verifies only the listed review with its bytes: a changed copy, or one in B's own project
		// sealed with A's key, doesn't verify with it.
		const file = join(target, ".shipfr", "reviews", "ATL-42-r1.md");
		writeFileSync(file, `${readFileSync(file, "utf8")}\n`);
		const changed = success<ReviewList>(
			await b.run(["issue", "reviews", "ATL-42", "--json"], target),
		).data;
		expect(changed.reviews[0]?.unverified).not.toBeNull();
	});

	it("is never trusted through MCP, HTTP, --json or without a terminal, and no output holds the key", async () => {
		const { backup } = await machineA();

		// MCP: restored, approvals unverified, the command a person runs given.
		const b = machine();
		const tool = await mcpAgent(b, b.home);
		const viaMcp = await tool.call<BackupRestored>("backup_restore", { backup, mode: "apply" });
		if (!viaMcp.ok) throw new Error(JSON.stringify(viaMcp.error));
		expect(viaMcp.data.review_key.trust).toBe("not_trusted");
		expect(viaMcp.data.seals.lost).toMatchObject([{ id: "ATL-42-r1", why: "not_trusted" }]);
		expect(
			viaMcp.meta.warnings.find((w) => w.code === "restore.seal_unverified")?.message,
		).toContain("shipfr backup trust");
		expect(existsSync(join(b.data, "review-keys"))).toBe(false);
		expectNoKey(tool.stderr(), "mcp start's standard error");

		// HTTP, through the service, into a folder named in the home; never a path the caller names.
		const c = machine();
		const service = await startService(c);
		const record = serviceFiles(c).read();
		if (record === null) throw new Error("no service record");
		const post = async (body: unknown) => {
			const response = await fetch(`${service.address}/v1/restoreBackup`, {
				method: "POST",
				headers: { authorization: `Bearer ${record.token}`, "content-type": "application/json" },
				body: JSON.stringify(body),
			});
			const text = await response.text();
			expectNoKey(text, "POST /v1/restoreBackup");
			return {
				status: response.status,
				body: JSON.parse(text) as { ok: boolean; value?: BackupRestored },
			};
		};
		const named = await post({
			scope: { cwd: c.home },
			backup,
			mode: "apply",
			into: join(c.home, "x"),
		});
		expect(named.status).toBe(400);
		const outside = await post({ scope: { cwd: c.home }, backup, mode: "apply", folder: "../x" });
		expect(outside.body.ok).toBe(false);
		const viaHttp = await post({ scope: { cwd: c.home }, backup, mode: "apply", folder: "trip" });
		expect(viaHttp.status).toBe(200);
		expect(viaHttp.body.value).toMatchObject({
			target: join(c.home, "ShipFR", "trip"),
			review_key: { trust: "not_trusted" },
		});
		expect(existsSync(join(c.data, "review-keys"))).toBe(false);
		// A page can't restore.
		const fromPage = await fetch(`${service.address}/v1/restoreBackup`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: service.address },
			body: JSON.stringify({ scope: { cwd: c.home }, backup, mode: "dry_run" }),
		});
		expect(fromPage.status).toBe(401);
		shipfr(["service", "stop"], c.home, c);

		// The CLI with --json, or without a terminal: restored, and nothing trusted; `backup trust` refuses.
		const d = machine();
		const json = await inTerminal(
			d,
			["backup", "restore", backup, "--json"],
			d.home,
			"yes\n",
			"lee",
		);
		expect(json.code, json.stdout).toBe(0);
		expect(success<BackupRestored>(json).data.review_key.trust).toBe("not_trusted");
		expect(existsSync(join(d.data, "review-keys"))).toBe(false);
		const trustJson = await inTerminal(d, ["backup", "trust", backup, "--json"], d.home, "yes\n");
		expect(failed(trustJson).error).toMatchObject({
			code: "review.person_required",
			details: { reason: "json" },
		});
		const trustPiped = await d.run(["backup", "trust", backup]);
		expect(trustPiped.code).toBe(5);
		expect(trustPiped.stderr).toContain("review.person_required");
		const declined = await inTerminal(d, ["backup", "trust", backup], d.home, "no\n");
		expect(declined.code).toBe(2);
		expect(declined.stderr).toContain("Not confirmed");
		expect(existsSync(join(d.data, "review-keys"))).toBe(false);
		const trusted = await inTerminal(d, ["backup", "trust", backup], d.home, "yes\n");
		expect(trusted.code, trusted.stderr).toBe(0);
		expect(trusted.stdout).toContain(`Trusted the backup's key ${KEY_ID} for 1 review`);

		// No output, log or data file but the key files holds the key.
		for (const run of [json, trustJson, trustPiped, declined, trusted]) {
			expectNoKey(run.stdout + run.stderr, "a CLI run");
		}
		for (const m of [b, c, d]) {
			const walk = (folder: string): void => {
				for (const entry of readdirSync(folder, { withFileTypes: true })) {
					const path = join(folder, entry.name);
					if (entry.isDirectory()) walk(path);
					else if (entry.isFile() && !entry.name.endsWith(".key")) {
						const bytes = readFileSync(path);
						expect(bytes.includes(KEY), `${path} holds the key's bytes`).toBe(false);
						expectNoKey(bytes.toString("latin1"), path);
					}
				}
			};
			walk(m.data);
		}
	});
});

describe("a backup that can't be restored", () => {
	it("is refused with its reason before anything is written", async () => {
		const { backup } = await machineA();
		const b = machine();
		const bytes = readFileSync(backup);
		// One byte of a file's data changed: its CRC-32 no longer holds.
		const broken = join(b.home, "broken.zip");
		// The first entry's first byte of data: past its 30-byte local header, its name and its extra field.
		const at = 30 + bytes.readUInt16LE(26) + bytes.readUInt16LE(28);
		const copy = Buffer.from(bytes);
		copy[at] = (copy[at] ?? 0) ^ 0x20;
		writeFileSync(broken, copy);
		const before = snapshot(b.home);
		const run = await b.run(["backup", "restore", broken, "--json"]);
		expect(run.code, run.stdout).toBe(5);
		expect(failed(run).error.code).toBe("restore.invalid_backup");
		expect(snapshot(b.home)).toStrictEqual(before);
		const missing = await b.run(["backup", "restore", join(b.home, "none.zip"), "--json"]);
		expect(failed(missing).error.code).toBe("invalid_input");
	});
});

/** Rewrites a backup's entries as a crafted one would, keeping their order; answers the new file's path. */
async function craft(
	backup: string,
	out: string,
	change: (entries: Map<string, Uint8Array | null>) => void,
): Promise<string> {
	const archive = await openZipFile(backup, { maxTopFolders: 2, collisions: "list" });
	const entries = new Map<string, Uint8Array | null>();
	try {
		for (const entry of archive.entries) {
			entries.set(
				entry.path,
				entry.kind === "folder" ? null : await archive.read(entry, entry.size),
			);
		}
	} finally {
		await archive.close();
	}
	change(entries);
	const opened = await createZipWriter().open(out, { private: true });
	if (opened.kind !== "opened") throw new Error(`${out} exists`);
	for (const [path, bytes] of entries) {
		await opened.sink.add({ path, bytes, modifiedAt: "2026-11-29T12:00:00Z" });
	}
	if ((await opened.sink.commit()).kind !== "written") throw new Error(`${out} exists`);
	return out;
}

const jsonOf = (bytes: Uint8Array | null | undefined): Record<string, unknown> =>
	JSON.parse(Buffer.from(bytes ?? new Uint8Array()).toString("utf8")) as Record<string, unknown>;
const bytesOf = (value: unknown): Uint8Array => Buffer.from(JSON.stringify(value), "utf8");
const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** Adds a content file to a crafted backup, listed in its manifest with the revision made again. */
function listFile(
	entries: Map<string, Uint8Array | null>,
	path: string,
	role: string,
	bytes: Uint8Array,
): void {
	const contentPath = "atlas/shipfr-export.json";
	const content = jsonOf(entries.get(contentPath));
	const files = [
		...(content.files as { path: string; sha256: string }[]),
		{ path, role, size: bytes.length, sha256: sha(bytes) },
	];
	const revision = `sha256:${sha(
		Buffer.from(
			[...files]
				.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0))
				.map((file) => `${file.path}\n${file.sha256}\n`)
				.join(""),
		),
	)}`;
	entries.set(contentPath, bytesOf({ ...content, files, revision }));
	const manifest = jsonOf(entries.get("shipfr-backup/backup.json"));
	entries.set("shipfr-backup/backup.json", bytesOf({ ...manifest, content_revision: revision }));
	entries.set(`atlas/${path}`, bytes);
}

describe("a crafted backup (review r1)", () => {
	it("never restores a Git folder or a file backup create doesn't write (1)", async () => {
		const { backup } = await machineA();
		const b = machine();
		const crafted = await craft(backup, join(b.home, "git.zip"), (entries) => {
			entries.set("atlas/.git/", null);
			listFile(entries, ".git/config", "other", Buffer.from("[core]\n\tfsmonitor = touch pwned\n"));
		});
		const before = snapshot(b.home);
		const run = await b.run([
			"backup",
			"restore",
			crafted,
			"--into",
			join(b.home, "atlas"),
			"--json",
		]);
		expect(run.code, run.stdout).toBe(5);
		expect(failed(run).error).toMatchObject({
			code: "restore.invalid_backup",
			details: { reason: "unsafe_entry", problem: "git_folder" },
		});
		expect(snapshot(b.home)).toStrictEqual(before);
	});

	it("refuses an execution UID this machine holds for another project before writing anything, with what to do (9)", async () => {
		const { backup } = await machineA();
		const b = machine();
		// The same backup as another project's: its UID changed everywhere, its executions' UIDs kept.
		const other = "019b3fa1-2ce8-7000-8000-00000000abcd";
		const copy = await craft(backup, join(b.home, "other.zip"), (entries) => {
			const manifest = jsonOf(entries.get("shipfr-backup/backup.json"));
			const was = (manifest.project as { uid: string }).uid;
			const swap = (bytes: Uint8Array | null | undefined): Uint8Array =>
				Buffer.from(
					Buffer.from(bytes ?? new Uint8Array())
						.toString("utf8")
						.replaceAll(was, other),
					"utf8",
				);
			for (const [path, bytes] of entries) {
				if (bytes !== null && path.startsWith("atlas/.shipfr/")) entries.set(path, swap(bytes));
			}
			const runtime = swap(entries.get("shipfr-backup/runtime.json"));
			entries.set("shipfr-backup/runtime.json", runtime);
			const content = jsonOf(swap(entries.get("atlas/shipfr-export.json")));
			const files = (content.files as { path: string; size: number; sha256: string }[]).map(
				(file) => {
					const bytes = entries.get(`atlas/${file.path}`) ?? new Uint8Array();
					return { ...file, size: bytes.length, sha256: sha(bytes) };
				},
			);
			const revision = `sha256:${sha(
				Buffer.from(
					[...files]
						.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0))
						.map((file) => `${file.path}\n${file.sha256}\n`)
						.join(""),
				),
			)}`;
			entries.set("atlas/shipfr-export.json", bytesOf({ ...content, files, revision }));
			entries.set(
				"shipfr-backup/backup.json",
				bytesOf({
					...jsonOf(swap(entries.get("shipfr-backup/backup.json"))),
					content_revision: revision,
					runtime: { ...(manifest.runtime as object), sha256: sha(runtime) },
				}),
			);
		});
		const first = await b.run([
			"backup",
			"restore",
			backup,
			"--into",
			join(b.home, "atlas"),
			"--json",
		]);
		expect(first.code, first.stdout).toBe(0);
		// Reading runtime.sqlite brings back SQLite's own -shm and -wal files (and so moves the data folder's time): a
		// read, not a write.
		const files = (): Record<string, string> =>
			Object.fromEntries(
				Object.entries(snapshot(b.home)).filter(
					([path]) => !/runtime\.sqlite-(shm|wal)$/.test(path) && path !== "./shipfr-data",
				),
			);
		const before = files();
		for (const mode of [["--dry-run"], []]) {
			const run = await b.run([
				"backup",
				"restore",
				copy,
				"--into",
				join(b.home, "copy"),
				...mode,
				"--json",
			]);
			expect(run.code, run.stdout).toBe(4);
			const error = failed(run).error;
			expect(error.code).toBe("restore.runtime_conflict");
			expect(error.hint).toContain("Restore it on a machine without that project");
			expect(error.details).toMatchObject({ count: 1 });
		}
		expect(files()).toStrictEqual(before);
	}, 60_000);

	it("trusts only what the prompt showed: a backup swapped while it waits is refused, writing nothing (4)", async () => {
		const { a, root, backup } = await machineA();
		// A second backup of the same project, now with two approvals.
		const noted = await a.run(
			[
				"issue",
				"note",
				"ATL-41",
				"--section",
				"plan",
				"--set",
				"--body-file",
				"-",
				"--expected-revision",
				await revisionIn(a, "issue", "ATL-41", root),
			],
			root,
			undefined,
			`${PLAN}\n`,
		);
		expect(noted.code, noted.stderr).toBe(0);
		expect((await inTerminal(a, ["issue", "approve", "ATL-41"], root, "yes\n")).code).toBe(0);
		const second = success<BackupCreated>(await a.run(["backup", "create", "--json"], root)).data;
		const b = machine();
		const restored = await b.run(["backup", "restore", second.path as string, "--json"]);
		expect(restored.code, restored.stdout).toBe(0);
		const target = join(b.home, "ShipFR", "atlas");
		// The person is shown the first backup's one review; the file becomes the second's before they type yes.
		const shown = join(b.home, "shown.zip");
		writeFileSync(shown, readFileSync(backup));
		const run = await inTerminal(b, ["backup", "trust", shown], target, "yes\n", "lee", () =>
			writeFileSync(shown, readFileSync(second.path as string)),
		);
		expect(run.stdout).toContain("verifies 1 review of ATL");
		expect(run.code, run.stdout + run.stderr).toBe(4);
		expect(run.stderr).toContain("conflict.stale_revision");
		expect(existsSync(join(b.data, "review-keys"))).toBe(false);
		// Run again, it shows both and trusts both.
		const again = await inTerminal(b, ["backup", "trust", shown], target, "yes\n", "lee");
		expect(again.code, again.stdout + again.stderr).toBe(0);
		expect(again.stdout).toContain("verifies 2 reviews of ATL");
	}, 60_000);

	it("shows the restored project's own key and name, and no control character a backup carries (6)", async () => {
		const { backup } = await machineA();
		const b = machine();
		const evil = "\u001b]0;owned\u0007\u001b[2J\u202eAtlas";
		const crafted = await craft(backup, join(b.home, "evil.zip"), (entries) => {
			const manifest = jsonOf(entries.get("shipfr-backup/backup.json"));
			entries.set(
				"shipfr-backup/backup.json",
				bytesOf({
					...manifest,
					project: { ...(manifest.project as object), name: evil },
					seals: (manifest.seals as { id: string | null }[]).map((seal) => ({ ...seal, id: evil })),
				}),
			);
		});
		const run = await inTerminal(b, ["backup", "restore", crafted], b.home, "yes\n", "lee");
		expect(run.code, run.stdout + run.stderr).toBe(0);
		const printed = run.stdout + run.stderr;
		expect(printed).toContain("verifies 1 review of ATL  Atlas");
		expect(printed).toContain("ATL-42-r1  .shipfr/reviews/ATL-42-r1.md");
		// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this looks for.
		expect(printed).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202e]/);
		expect(printed).not.toContain("owned");
	}, 60_000);
});

describe("the project.restored entry (review r2, 1)", () => {
	it("is recorded by every restore that registers or relocates, and once by a rerun after a kill", async () => {
		const { backup } = await machineA();
		const b = machine();
		const count = async (at: string): Promise<number> =>
			success<ActivityList>(await b.run(["activity", "--kind", "project.restored", "--json"], at))
				.data.entries.length;
		const restore = async (into: string): Promise<BackupRestored> => {
			const run = await b.run(["backup", "restore", backup, "--into", into, "--json"]);
			expect(run.code, run.stdout).toBe(0);
			return success<BackupRestored>(run).data;
		};
		const unregister = async (): Promise<void> => {
			const run = await b.run(["project", "unregister", "ATL"]);
			expect(run.code, run.stdout + run.stderr).toBe(0);
		};
		const folder = (name: string): string => join(b.home, "r", name);

		expect((await restore(folder("valid"))).registration).toBe("registered");
		expect(await count(folder("valid"))).toBe(1);
		await unregister();
		expect((await restore(folder("valid2"))).registration).toBe("registered");
		expect(await count(folder("valid2"))).toBe(2);
		renameSync(folder("valid2"), folder("aside"));
		expect((await restore(folder("valid3"))).registration).toBe("relocated");
		expect(await count(folder("valid3"))).toBe(3);

		// Killed after registering, with three older entries in the log: the rerun records this restore's, once.
		await unregister();
		const args = ["backup", "restore", backup, "--into", folder("valid4"), "--json"];
		const killed = await runProcess(b, args, b.home, { step: "registry", via: crashEntry });
		expect(diedAt(killed, "restore registry", process.platform), killed.stderr).toBe(true);
		expect(await count(folder("valid4"))).toBe(3);
		expect((await runProcess(b, args, b.home)).code).toBe(0);
		expect(await count(folder("valid4"))).toBe(4);
		expect((await runProcess(b, args, b.home)).code).toBe(0);
		expect(await count(folder("valid4"))).toBe(4);
	}, 60_000);
});
