import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
	BackupCreated,
	BackupRestored,
	Envelope,
	ExecutionList,
	IssueShow,
	ProjectDetail,
	ProjectUpgrade,
	ReviewList,
	SearchResult,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { expectMode } from "../../../test/private.ts";
import { failed, machine, type Run, snapshot, success } from "./harness.ts";
import { bin } from "./service-harness.ts";
import { tilded } from "./tilde.ts";

// SHIP-345.7: back up, restore and upgrade, end to end (SHIP-345 plan 1.9, ADR 0032), the way a person does it on
// two machines. Each machine is its own temporary HOME, SHIPFR_HOME and SHIPFR_PROJECTS_HOME, and every step is a real
// `shipfr` process (the built binary; the test entry only for a terminal's "yes" and the test-only format step), each
// loading network-guard.ts, so the run also shows that nothing reached beyond the machine.
//
// Machine A has Atlas with a cross-project dependency on Bags, a parent and a milestone, a mounted document with its
// image, a body image, a comment, an approved plan, evidence, and an agent's execution with a handoff under a live
// claim. Machine B restores Atlas from A's backup: the dry run lists the Bags link it would lose, the restore keeps
// every UID, ID, byte and verified approval with no claim live, `--verify` names the loss until Bags is restored too,
// the agent's work goes on from the handoff, and the format upgrades with its snapshot.

type M = ReturnType<typeof machine> & { readonly projects: string; readonly log: string };

const crashEntry = fileURLToPath(new URL("./crash-entry.ts", import.meta.url));
/** The network guard, as a file URL: Node on Windows takes no `D:\` path for `--import`. */
const guard = new URL("./network-guard.ts", import.meta.url).href;
/** A PNG's first bytes, so each file reads as the image it is named. */
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const ATL_41 = ".shipfr/issues/ATL-41-plan-the-trip-page.md";

/** How `sh` runs a command: standard input, the actor, at a terminal, with the test format step. */
interface Options {
	readonly input?: string;
	readonly actor?: string;
	readonly terminal?: boolean;
	readonly upgrading?: boolean;
}

/** A machine with its own home of projects, every process of it logging to one network guard log. */
function computer(): M {
	const m = machine();
	return { ...m, projects: join(m.home, "Projects"), log: join(m.root, "network.log") };
}

/** The environment every `shipfr` process of a machine runs with: its homes, the network guard, no colour. */
function envOf(m: M, actor: string): Record<string, string> {
	return childEnv({
		PATH: process.env.PATH ?? "",
		HOME: m.home,
		SHIPFR_HOME: m.data,
		SHIPFR_PROJECTS_HOME: m.projects,
		SHIPFR_ACTOR: actor,
		NO_COLOR: "1",
		NODE_OPTIONS: `--import ${guard}`,
		SHIPFR_NETWORK_LOG: m.log,
	});
}

/**
 * `shipfr <args>` as its own process from `cwd`, `input` on standard input. `terminal` runs the test entry with
 * standard input and output read as a terminal, where a person answers a prompt; `upgrading` gives it the test step.
 */
function sh(
	m: M,
	args: readonly string[],
	cwd: string,
	{ input = "", actor = "dana", terminal = false, upgrading = false }: Options = {},
): Run {
	const run = spawnSync(process.execPath, [terminal || upgrading ? crashEntry : bin, ...args], {
		cwd,
		env: {
			...envOf(m, actor),
			...(terminal ? { SHIPFR_TEST_TTY: "1" } : {}),
			...(upgrading ? { SHIPFR_TEST_UPGRADE: "1" } : {}),
		},
		input,
		encoding: "utf8",
		timeout: 30_000,
	});
	return { code: run.status ?? -1, stdout: run.stdout, stderr: run.stderr };
}

/** `sh`, expecting exit 0; answers the run. */
function ok(m: M, args: readonly string[], cwd: string, options: Options = {}): Run {
	const run = sh(m, args, cwd, options);
	expect(run.code, `shipfr ${args.join(" ")}\n${run.stdout}\n${run.stderr}`).toBe(0);
	return run;
}

/** `sh --json`, expecting exit 0; answers the envelope's data. */
function data<T>(m: M, args: readonly string[], cwd: string, options: Options = {}): T {
	return success<T>(ok(m, [...args, "--json"], cwd, options)).data;
}

const agents: Client[] = [];
afterEach(async () => {
	for (const client of agents.splice(0)) await client.close().catch(() => undefined);
});

/** An agent's MCP session, `shipfr mcp start` under the profile `agent`, through the network guard. */
async function mcpAgent(m: M, cwd: string, agent: string) {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [bin, "mcp", "start", "--agent", agent],
		cwd,
		env: envOf(m, agent),
		stderr: "pipe",
	});
	const client = new Client({ name: "claude-code", version: "0" });
	await client.connect(transport);
	agents.push(client);
	return async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
		const result = await client.callTool({ name, arguments: args });
		const envelope = result.structuredContent as unknown as Envelope<T>;
		if (!envelope.ok) throw new Error(`${name}: ${JSON.stringify(envelope.error)}`);
		return envelope.data;
	};
}

/** Every file under `root`, relative with `/` between its parts on every system, with its SHA-256. */
function hashes(
	root: string,
	keep: (path: string) => boolean = () => true,
): Record<string, string> {
	const found: Record<string, string> = {};
	const walk = (folder: string): void => {
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			const path = join(folder, entry.name);
			const name = relative(root, path).split(sep).join("/");
			if (entry.isDirectory()) walk(path);
			else if (keep(name))
				found[name] = createHash("sha256").update(readFileSync(path)).digest("hex");
		}
	};
	walk(root);
	return found;
}

/** Each issue's readable ID and UID, sorted. */
function ids(m: M, cwd: string): string[] {
	return data<{ issues: { id: string; uid: string }[] }>(m, ["issue", "list"], cwd)
		.issues.map((issue) => `${issue.id} ${issue.uid}`)
		.sort();
}

/** The `schema_version` of every project file under `.shipfr/`. */
function versions(root: string): Record<string, number> {
	return Object.fromEntries(
		Object.keys(hashes(root, (path) => path.startsWith(".shipfr/") && path.endsWith(".md"))).map(
			(path) => [
				path,
				Number(/^schema_version: (\d+)/m.exec(readFileSync(join(root, path), "utf8"))?.[1]),
			],
		),
	);
}

/**
 * Every path under a machine's home, less the compile cache the built binary keeps in `~/.cache` (Node's, not ShipFR's
 * data), the home folder's own entry, which that cache's folder changes, and SQLite's `-wal` and `-shm` beside a store,
 * which a read may add or touch (as backup.test.ts leaves them out).
 */
function homeState(m: M): Record<string, string> {
	return Object.fromEntries(
		Object.entries(snapshot(m.home)).filter(
			([path]) =>
				path !== "." &&
				!path.startsWith("./.cache") &&
				!path.endsWith("-shm") &&
				!path.endsWith("-wal"),
		),
	);
}

/** The guard's log: which processes loaded it, and every attempt to reach the network it refused. */
function guardLog(log: string): { loaded: number; attempts: string[] } {
	const lines = existsSync(log) ? readFileSync(log, "utf8").split("\n") : [];
	return {
		loaded: lines.filter((line) => line.startsWith("loaded ")).length,
		attempts: lines.filter((line) => line.startsWith("attempt ")),
	};
}

/**
 * Machine A: Bags (BAG-1) and Atlas, both registered. ATL-41 waits on BAG-1; ATL-43 has a child, a milestone, a body
 * image, a criterion with evidence, and the agent ship-cl's execution with a handoff under a live claim; ATL-42 has a
 * comment, a mounted document with its image, and a plan dana approved at a terminal.
 */
async function machineA() {
	const a = computer();
	ok(a, ["project", "create", "BAG", "--name", "Bags"], a.home);
	const bags = join(a.projects, "bags");
	ok(a, ["issue", "create", "--title", "Pack the bags"], bags);

	const atlas = a.project("atlas");
	ok(a, ["project", "add"], atlas);
	ok(a, ["issue", "dep", "add", "ATL-41", "BAG-1"], atlas);
	ok(a, ["issue", "create", "--title", "Format the dates", "--parent", "ATL-43"], atlas);
	ok(a, ["milestone", "create", "--title", "Trips"], atlas);
	ok(a, ["issue", "edit", "ATL-43", "--milestone", "m-1"], atlas);
	mkdirSync(join(atlas, "assets"));
	writeFileSync(join(atlas, "assets", "mock.png"), PNG);
	const read = (ref: string): string =>
		data<{ issue: { revision: string } }>(a, ["issue", "show", ref], atlas).issue.revision;
	ok(
		a,
		["issue", "edit", "ATL-43", "--body-file", "-", "--expected-revision", read("ATL-43")],
		atlas,
		{
			input: "Show the trip dates under a zeppelin.\n\n![mock](assets/mock.png)\n",
		},
	);
	ok(a, ["issue", "ac", "add", "ATL-43", "The dates show"], atlas);
	ok(
		a,
		["issue", "evidence", "ATL-43", "--ac", "AC-1", "--passed", "--source", "pnpm test"],
		atlas,
		{ actor: "ci" },
	);

	mkdirSync(join(atlas, "docs"));
	writeFileSync(join(atlas, "docs", "sketch.png"), PNG);
	writeFileSync(join(atlas, "docs", "guide.md"), "# Guide\n\n![sketch](sketch.png)\n");
	ok(a, ["doc", "mount", "docs"], atlas);
	ok(a, ["issue", "edit", "ATL-42", "--add-doc", "docs/guide.md"], atlas);
	ok(a, ["issue", "comment", "ATL-42", "Tried it on Safari: works"], atlas);
	const plan = ["issue", "note", "ATL-42", "--section", "plan", "--set", "--body-file", "-"];
	ok(a, [...plan, "--expected-revision", read("ATL-42")], atlas, {
		input: "1. Send a one-time code.\n2. Sign the person in.\n",
	});
	ok(a, ["issue", "approve", "ATL-42"], atlas, { terminal: true, input: "yes\n" });

	// The agent claims ATL-43 and starts it over MCP under its profile, then hands off; its claim stays live.
	ok(a, ["agent", "add", "ship-cl", "--client", "claude-code"], a.home);
	const call = await mcpAgent(a, atlas, "ship-cl");
	await call("issue_claim", { ref: "ATL-43", start: true });
	await call("execution_handoff", {
		ref: "ATL-43",
		done: "- The header.",
		remaining: "- The dates.",
		next_step: "Show the dates under the zeppelin.",
	});
	const claimed = data<IssueShow>(a, ["issue", "show", "ATL-43"], atlas);
	expect(claimed.claim?.actor).toBe("ship-cl");

	const created = data<BackupCreated>(a, ["backup", "create"], atlas);
	expect(created.review_key.included).toBe(true);
	expectMode(created.path as string, 0o600);
	return { a, atlas, bags, backup: created.path as string };
}

describe("back up, restore and upgrade on two machines (SHIP-345.7)", () => {
	it("keeps every UID, ID, byte, link and approval, starts with no claim live, goes on from the handoff, and upgrades", async () => {
		const { a, atlas, bags, backup } = await machineA();
		const b = computer();
		const target = join(b.projects, "atlas");

		// The dry run on B lists the link to Bags it would lose, with why, and writes nothing.
		const before = homeState(b);
		const dry = data<BackupRestored>(b, ["backup", "restore", backup, "--dry-run"], b.home);
		expect(dry).toMatchObject({ mode: "dry_run", target, registration: "would_register" });
		expect(dry.links.missing).toStrictEqual([
			{
				kind: "blocked_by",
				from: ATL_41,
				to: expect.objectContaining({ project_uid: expect.any(String) }),
				why: "not_registered",
			},
		]);
		expect(homeState(b)).toStrictEqual(before);

		// At a terminal, lee restores it and trusts the backup's key for the approval it carried.
		const restored = ok(b, ["backup", "restore", backup], b.home, {
			terminal: true,
			input: "yes\n",
			actor: "lee",
		});
		expect(restored.stdout).toContain(`Restored ATL  Atlas to ${tilded("Projects", "atlas")}.`);
		expect(restored.stdout).toContain("1 of 1 verified review verified here");
		expect(restored.stdout).toContain("No claim is live");

		// The same UID, IDs and bytes: the project's files, the mounted document and both images.
		const carried = (path: string): boolean =>
			path.startsWith(".shipfr/") || path.startsWith("docs/") || path.startsWith("assets/");
		expect(hashes(target)).toStrictEqual(hashes(atlas, carried));
		expect(hashes(target)).toHaveProperty(["assets/mock.png"]);
		expect(hashes(target)).toHaveProperty(["docs/sketch.png"]);
		const shownA = data<ProjectDetail>(a, ["project", "show"], atlas);
		const shownB = data<ProjectDetail>(b, ["project", "show"], target);
		expect([shownB.uid, shownB.key]).toStrictEqual([shownA.uid, "ATL"]);
		const idsA = ids(a, atlas);
		expect(ids(b, target)).toStrictEqual(idsA);
		expect(idsA).toContainEqual(expect.stringMatching(/^ATL-43\.1 /));

		// The approval verifies here; no claim is live; the execution reads reset; the index finds a body word.
		const reviews = data<ReviewList>(b, ["issue", "reviews", "ATL-42"], target);
		expect(reviews.state).toBe("approved");
		expect(reviews.reviews[0]).toMatchObject({ id: "ATL-42-r1", unverified: null });
		expect(data<IssueShow>(b, ["issue", "show", "ATL-43"], target).claim).toBeNull();
		expect(
			data<ExecutionList>(b, ["execution", "list"], target).executions.map((e) => [e.id, e.state]),
		).toStrictEqual([["ATL-43-e1", "reset"]]);
		const found = data<SearchResult>(b, ["search", "zeppelin"], target);
		expect(found.hits.map((hit) => ("id" in hit ? hit.id : null))).toContain("ATL-43");

		// --verify: every part counted, the Bags link lost, the runtime left out listed, the handoff claimable.
		const lost = sh(b, ["backup", "restore", backup, "--verify", "--json"], b.home);
		expect(lost.code, lost.stdout).toBe(5);
		expect(failed(lost).error.code).toBe("restore.differences");
		const report = (failed(lost).error.details as { report: BackupRestored }).report;
		expect(report.identity?.differ).toStrictEqual([]);
		expect(report.identity?.checked).toBeGreaterThan(idsA.length);
		expect(report.files).toMatchObject({ state: "present", missing: [], changed: [] });
		expect(report.files.count).toBe(Object.keys(hashes(target)).length);
		expect(report.links.missing).toStrictEqual(dry.links.missing);
		expect(report.attachments).toMatchObject({ images: 2, documents: 1, missing: [], changed: [] });
		expect(report.seals).toMatchObject({ verified_at_source: 1, verified_here: 1, lost: [] });
		expect(report.runtime).toMatchObject({ claims: 1, executions: 1, live_claims: 0 });
		expect(report.runtime.left_out.length).toBeGreaterThan(0);
		expect(report.handoffs).toMatchObject([
			{
				execution: { id: "ATL-43-e1" },
				issue: { id: "ATL-43" },
				state: "reset",
				last_handoff: true,
				claimable: true,
			},
		]);

		// Bags comes over too, and the restore verifies with nothing lost.
		const bagsBackup = data<BackupCreated>(a, ["backup", "create"], bags).path as string;
		data<BackupRestored>(b, ["backup", "restore", bagsBackup], b.home);
		const whole = data<BackupRestored>(b, ["backup", "restore", backup, "--verify"], b.home);
		expect(whole).toMatchObject({ mode: "verify", ok: true, links: { missing: [] } });

		// The work goes on from the handoff on B.
		const again = ok(b, ["issue", "claim", "ATL-43", "--start"], target, { actor: "lee" });
		expect(again.stdout).toContain("ATL-43-e2");
		expect(ok(b, ["execution", "show", "ATL-43-e1"], target).stdout).toContain(
			"Show the dates under the zeppelin.",
		);

		// With a format step, B upgrades Atlas: a dry run with each file and a plan revision, then the apply after a
		// snapshot. The IDs, links and approval stay; a second dry run finds nothing left.
		const beforePlan = homeState(b);
		const plan = data<ProjectUpgrade>(b, ["project", "upgrade", "--dry-run"], target, {
			upgrading: true,
		});
		expect(homeState(b)).toStrictEqual(beforePlan);
		expect(plan.files.length).toBeGreaterThan(idsA.length);
		expect(plan.plan_revision).toMatch(/^sha256:[0-9a-f]{64}$/);
		const applied = data<ProjectUpgrade>(
			b,
			["project", "upgrade", "--apply", "--plan-revision", plan.plan_revision],
			target,
			{ upgrading: true, actor: "lee" },
		);
		expect(applied.snapshot?.path).toMatch(/[\\/]backups[\\/]ATL-\d{8}T\d{6}Z-pre-upgrade\.zip$/);
		expect(existsSync(applied.snapshot?.path ?? "")).toBe(true);
		const upgraded = versions(target);
		for (const file of plan.files) expect(upgraded[file.path], file.path).toBe(2);
		expect(
			data<ProjectUpgrade>(b, ["project", "upgrade", "--dry-run"], target, { upgrading: true })
				.up_to_date,
		).toBe(true);
		expect(ids(b, target)).toStrictEqual(idsA);
		expect(data<ReviewList>(b, ["issue", "reviews", "ATL-42"], target).state).toBe("approved");
		expect(JSON.stringify(data<IssueShow>(b, ["issue", "show", "ATL-41"], target))).toContain(
			"BAG-1",
		);

		// Nothing reached the network: each process loaded the guard, and it refused nothing.
		for (const m of [a, b]) {
			const log = guardLog(m.log);
			expect(log.loaded).toBeGreaterThan(10);
			expect(log.attempts).toStrictEqual([]);
		}
	}, 240_000);
});
