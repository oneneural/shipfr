// The journey helper (SHIP-13.7, SHIP-278.4, decision-33): the parts of doc-1's M1 and M2 journeys a person can't time
// by hand, run against the installed `shipfr` with scripted agents, no model and no network. `pnpm release:smoke`
// runs it twice, the second time with `--without-git`.
//
//   node apps/shipfr/scripts/journey.ts [--bin <path to shipfr>] [--rounds <n>] [--writes <n>] [--without-git]
//
// It needs SHIPFR_HOME set (so it never touches a real data folder) and uses HOME, SHIPFR_SERVICE_PORT and PATH as
// given. It makes its own project (key JRN, or JRN2 to JRN9 when taken) in a new folder under HOME, with a mounted
// docs folder and three issues, then:
//   1. two MCP agents (`shipfr mcp start` twice, hand-written JSON-RPC) race to claim one issue, round after round;
//   2. both read another issue, one edits it, and the other's edit with the revision it read is refused;
//   3. one agent runs a loop of keyed edits, and the service is SIGKILLed the moment its temporary file appears (in
//      the middle of a write); the agent's MCP server starts the service again and resends the call with its key;
//   4. with a claim held, the search index is deleted and rebuilt: same hits, same links, same owner, no file changed;
//   5. a person puts the project on the software preset, and an agent that adds acceptance criteria to its issue is
//      refused moving it to Review with every unchecked criterion as a reason (a check-only move says the same, and
//      another agent can't tick them under its claim), checks them, and then moves it, writing only the status line;
//   6. in a second project in a Git repository, on the software preset with one Ready issue, a third agent's move to
//      In Progress without a claim is refused for the claim, and two launchers run the launch recipe
//      (packages/mcp/docs/launch-recipe.md) at once: the winner gets the issue and its claim from issue_next, makes a
//      worktree and moves the issue to In Progress; the loser exits with nothing made (git worktree list).
//   7. doc-1's M2 loop, in a third project whose workflow file adds a Definition of Done to the software preset's
//      states, with one Ready issue a person gave two acceptance criteria: `shipfr mcp doctor` there (the project,
//      MCP 2025-11-25, the tools the server lists); two agents under two profiles (`shipfr agent add`) call issue_next with claim and
//      start at once, and the loser is refused before any work (no issue, no execution, its move to In Progress
//      refused and unwritten); the winner moves the issue to In Progress, reads its context pack (issue_context), posts
//      a progress report and a handoff, each attributed to the profile and session, and closes cleanly, the claim kept
//      with the execution live; the loser's profile can't resume it (execution.wrong_agent); a new session under the
//      winner's profile finds the handle with execution_list, resumes it at the next claim generation, reads the
//      handoff in the pack, is refused the submit with every unchecked criterion and Definition of Done item as a
//      reason, checks them, and submits: the issue in Review, the execution ended as submitted, the claim released.
// --without-git runs only step 7 (SHIP-109), after checking that `git` can't be run and that no folder above the
// project holds a `.git`: release:smoke runs it with a PATH that has node and shipfr and no git.
// It prints Markdown to paste into the task, and exits 0 when every step passed. The projects stay for a look in the
// browser; the service is stopped at the end if none was running before.
import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { delimiter, dirname, join, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { runnable } from "./installed.ts";
import { turn } from "./turn.ts";

interface Envelope {
	readonly ok: boolean;
	readonly command: string;
	readonly data?: Record<string, unknown>;
	readonly error?: { readonly code: string; readonly details?: Record<string, unknown> };
	readonly meta?: {
		readonly warnings?: readonly { readonly code: string }[];
		readonly attribution?: { readonly agent: string | null; readonly session: string };
	};
}

const { values: flags } = parseArgs({
	options: {
		bin: { type: "string" },
		rounds: { type: "string", default: "10" },
		writes: { type: "string", default: "12" },
		"without-git": { type: "boolean", default: false },
	},
});
const rounds = Number(flags.rounds);
const writes = Number(flags.writes);
const withoutGit = flags["without-git"] === true;

const rows: [step: string, result: string, evidence: string][] = [];
const children: ChildProcessWithoutNullStreams[] = [];
let checks = 0;

class StepFailed extends Error {}

/** How many steps a full run has; a step that fails stops the ones after it. */
const STEPS = withoutGit ? 1 : 7;
/** Step 7's name. */
const LOOP = "M2 agent loop";

/** The workflow file step 7's project uses: the software preset's states, and a Definition of Done (ADR 0012). */
const DELIVERY = `---
schema_version: 1
name: "Journey delivery"
description: "The software preset's states, with a Definition of Done."
states:
  - { slug: triage, label: "Triage", category: backlog, next: [specification, ready, canceled] }
  - { slug: specification, label: "Specification", category: backlog, next: [ready, triage, canceled] }
  - { slug: ready, label: "Ready", category: unstarted, next: [in_progress, specification, canceled] }
  - slug: in_progress
    label: "In Progress"
    category: started
    next: [review, ready, canceled]
    requires: [claim, prerequisites]
  - slug: review
    label: "Review"
    category: review
    next: [validation, in_progress, canceled]
    requires: [acceptance_criteria, definition_of_done]
  - { slug: validation, label: "Validation", category: review, next: [done, in_progress, canceled] }
  - { slug: done, label: "Done", category: done, next: [ready] }
  - { slug: canceled, label: "Canceled", category: canceled, next: [triage] }
definition_of_done:
  - "The checks pass"
  - "The docs the change affects are updated"
---

The journey's workflow: written by a person, read by ShipFR, never run.
`;

function check(condition: boolean, what: string): void {
	if (!condition) throw new StepFailed(what);
	checks += 1;
}

function stop(message: string): never {
	process.stderr.write(`journey: ${message}\n`);
	process.exit(2);
}

const dataFolder = process.env.SHIPFR_HOME;
if (dataFolder === undefined || dataFolder === "")
	stop(
		"set SHIPFR_HOME to a data folder for this run (a temporary one), so the helper never touches your real data",
	);
const home = process.env.HOME ?? stop("HOME is not set");

function findBin(): string {
	if (flags.bin !== undefined) return flags.bin;
	const name = process.platform === "win32" ? "shipfr.cmd" : "shipfr";
	for (const folder of (process.env.PATH ?? "").split(delimiter)) {
		const candidate = join(folder, name);
		if (folder !== "" && existsSync(candidate)) return candidate;
	}
	return stop("no shipfr on PATH; install the package or pass --bin <path>");
}
const bin = findBin();
/** The program and leading arguments that run `bin`: on Windows the node and JS file npm's shim names (installed.ts). */
const launch = runnable(bin);
const shipfr = (args: readonly string[]): string[] => [...launch.args, ...args];

function run(args: readonly string[], cwd: string): Envelope {
	const result = spawnSync(launch.file, shipfr([...args, "--json"]), {
		cwd,
		env: process.env,
		encoding: "utf8",
		timeout: 120_000,
	});
	try {
		return JSON.parse(result.stdout) as Envelope;
	} catch {
		throw new StepFailed(
			`shipfr ${args.join(" ")} printed no envelope (exit ${result.status}): ${result.stderr.trim()}`,
		);
	}
}

function must(args: readonly string[], cwd: string): Record<string, unknown> {
	const envelope = run(args, cwd);
	if (!envelope.ok || envelope.data === undefined)
		throw new StepFailed(`shipfr ${args.join(" ")}: ${JSON.stringify(envelope.error)}`);
	return envelope.data;
}

/** Runs git with no user or system configuration of the machine's, as `release:smoke` does; its stdout. */
function git(cwd: string, ...args: string[]): string {
	const result = spawnSync(
		"git",
		[
			"-c",
			"user.name=journey",
			"-c",
			"user.email=journey@example.invalid",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{ cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" }, encoding: "utf8" },
	);
	if (result.status !== 0)
		throw new StepFailed(`git ${args.join(" ")} (exit ${result.status}): ${result.stderr.trim()}`);
	return result.stdout;
}

/**
 * A coding agent's MCP client: `shipfr mcp start --actor <name>` (with `--agent <profile>` when given), spoken to in
 * JSON-RPC lines over stdio.
 */
class Agent {
	readonly name: string;
	readonly child: ChildProcessWithoutNullStreams;
	stderr = "";
	private buffer = "";
	private nextId = 0;
	private readonly waiting = new Map<number, (message: Record<string, unknown>) => void>();

	constructor(name: string, cwd: string, profile?: string) {
		this.name = name;
		const args = ["mcp", "start", "--actor", name];
		if (profile !== undefined) args.push("--agent", profile);
		this.child = spawn(launch.file, shipfr(args), { cwd, env: process.env });
		children.push(this.child);
		this.child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
			this.stderr += chunk;
		});
		this.child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
			this.buffer += chunk;
			for (let at = this.buffer.indexOf("\n"); at >= 0; at = this.buffer.indexOf("\n")) {
				const line = this.buffer.slice(0, at);
				this.buffer = this.buffer.slice(at + 1);
				const message = JSON.parse(line) as Record<string, unknown>;
				this.waiting.get(message.id as number)?.(message);
			}
		});
	}

	rpc(method: string, params: unknown): Promise<Record<string, unknown>> {
		this.nextId += 1;
		const id = this.nextId;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(
				() => reject(new StepFailed(`${this.name}: no answer to ${method} in 60 s`)),
				60_000,
			);
			this.waiting.set(id, (message) => {
				clearTimeout(timer);
				this.waiting.delete(id);
				const result = message.result as Record<string, unknown> | undefined;
				if (result === undefined)
					reject(
						new StepFailed(`${this.name}: ${method} answered ${JSON.stringify(message.error)}`),
					);
				else resolve(result);
			});
			this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
		});
	}

	async start(): Promise<void> {
		await this.rpc("initialize", {
			protocolVersion: "2025-11-25",
			capabilities: {},
			clientInfo: { name: "journey", version: "0" },
		});
		this.child.stdin.write(
			`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
		);
	}

	async tool(name: string, args: Record<string, unknown>): Promise<Envelope> {
		const result = await this.rpc("tools/call", { name, arguments: args });
		return result.structuredContent as Envelope;
	}

	/** `tool`, for a write that races another agent's: sent again while the project's lock is held (turn.ts). */
	racing(name: string, args: Record<string, unknown>): Promise<Envelope> {
		return turn(
			() => this.tool(name, args),
			(answer) => answer.error?.code,
		);
	}

	async close(): Promise<void> {
		this.child.stdin.end();
		await new Promise((done) => {
			if (this.child.exitCode !== null) done(undefined);
			else this.child.once("exit", done);
		});
	}
}

const issueOf = (envelope: Envelope): Record<string, unknown> =>
	(envelope.data?.issue ?? {}) as Record<string, unknown>;

function servicePid(): number | undefined {
	const record = join(dataFolder as string, "service", "service.json");
	if (!existsSync(record)) return undefined;
	return (JSON.parse(readFileSync(record, "utf8")) as { pid?: number }).pid;
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** Every file under `folder` with its bytes and mtime, for "no project byte changed". */
function tree(folder: string): string {
	return JSON.stringify(
		(readdirSync(folder, { recursive: true }) as string[])
			.sort()
			.filter((name) => statSync(join(folder, name)).isFile())
			.map((name) => [
				name,
				readFileSync(join(folder, name), "latin1"),
				statSync(join(folder, name)).mtimeMs,
			]),
	);
}

/** What a connection to 192.0.2.1 (TEST-NET-1, a documentation address no host has) does from here. */
function networkProbe(): Promise<string> {
	return new Promise((done) => {
		const socket = connect({ host: "192.0.2.1", port: 80 });
		const timer = setTimeout(() => {
			socket.destroy();
			done("got no answer within 1.5 s: the network may be on");
		}, 1500);
		socket.once("connect", () => {
			clearTimeout(timer);
			socket.destroy();
			done("connected: the network is on");
		});
		socket.once("error", (error: NodeJS.ErrnoException) => {
			clearTimeout(timer);
			const why =
				error.code === "EPERM" || error.code === "EACCES"
					? "a sandbox denies outbound connections"
					: error.code === "ENETUNREACH"
						? "there is no network route: the network is off"
						: "check the network by hand";
			done(`failed at once (${error.code}): ${why}`);
		});
	});
}

async function step(name: string, body: () => Promise<string>): Promise<boolean> {
	const started = Date.now();
	try {
		const evidence = await body();
		rows.push([name, "PASS", `${evidence} (${((Date.now() - started) / 1000).toFixed(1)} s)`]);
		return true;
	} catch (error) {
		rows.push([name, "FAIL", (error as Error).message]);
		return false;
	}
}

// Setup: a project of its own.
const network = await networkProbe();
const version = spawnSync(launch.file, shipfr(["--version"]), {
	env: process.env,
	encoding: "utf8",
	timeout: 120_000,
}).stdout.trim();
const taken = new Set(
	((must(["project", "list"], home).projects as { key: string | null }[] | undefined) ?? []).map(
		(p) => p.key,
	),
);
const key = ["JRN", ...Array.from({ length: 8 }, (_, i) => `JRN${i + 2}`)].find(
	(k) => !taken.has(k),
);
if (key === undefined) stop("JRN to JRN9 are all registered; use a fresh SHIPFR_HOME");
const folder = withoutGit ? null : realpathSync(mkdtempSync(join(home, "journey-")));
const ranBefore = servicePid() !== undefined && alive(servicePid() as number);
const started = new Date().toISOString();
let ok = true;

try {
	if (folder !== null) await m1Steps(folder, key);
	ok &&= await step(LOOP, agentLoop);
} catch (error) {
	if (!(error instanceof StepFailed)) throw error;
	ok = false;
	rows.push(["Setup", "FAIL", error.message]);
} finally {
	for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
	if (!ranBefore)
		spawnSync(launch.file, shipfr(["service", "stop"]), {
			cwd: home,
			env: process.env,
			timeout: 120_000,
		});
}

const cell = (text: string): string => text.replaceAll("|", "\\|").replaceAll("\n", " ");
process.stdout.write(
	[
		`### Journey helper${withoutGit ? ", without Git" : ""}: shipfr ${version}, ${started}`,
		"",
		folder === null
			? `- Data folder ${dataFolder}; no git on PATH`
			: `- Project ${key} in ${folder}, data folder ${dataFolder}`,
		`- Network: a TCP connection to 192.0.2.1:80 ${network}`,
		"",
		"| Step | Result | Evidence |",
		"| --- | --- | --- |",
		...rows.map(([name, result, evidence]) => `| ${name} | ${result} | ${cell(evidence)} |`),
		"",
		ok
			? `PASS: ${STEPS} of ${STEPS} steps, ${checks} checks`
			: `FAIL: ${rows.filter((r) => r[1] === "PASS").length} of ${STEPS} steps passed, the rest not run after the first failure; ${checks} checks passed`,
		"",
	].join("\n"),
);
process.exit(ok ? 0 : 1);

/** Steps 1 to 6: doc-1's M1 journey (two agents, a crash, an index rebuild, workflow gates) and the launch race. */
async function m1Steps(folder: string, key: string): Promise<void> {
	must(["project", "add", "--init", "--key", key, "--name", "Journey"], folder);
	mkdirSync(join(folder, "docs"));
	writeFileSync(
		join(folder, "docs", "recovery.md"),
		"# Recovery\n\nWhat happens when a write is cut short: the journal settles it on the next write.\n",
	);
	must(["doc", "mount", "docs"], folder);
	for (const title of [
		"Race for the recovery notes",
		"Edit this from two agents",
		"Write this in a loop",
	])
		must(["issue", "create", "--title", title], folder);
	must(["issue", "edit", `${key}-1`, "--add-doc", "docs/recovery.md"], folder);
	const [raceRef, staleRef, loopRef] = [1, 2, 3].map((n) => `${key}-${n}`) as [
		string,
		string,
		string,
	];

	const a = new Agent("agent-a", folder);
	const b = new Agent("agent-b", folder);
	await Promise.all([a.start(), b.start()]);

	ok &&= await step("Claim race", async () => {
		const wins = { "agent-a": 0, "agent-b": 0 };
		for (let round = 1; round <= rounds; round += 1) {
			// Who sends first alternates, so neither has the edge of the first line written.
			const order = round % 2 === 1 ? [a, b] : [b, a];
			const answers = await Promise.all(
				order.map((agent) => agent.racing("issue_claim", { ref: raceRef })),
			);
			const won = answers.findIndex((e) => e.ok && e.data?.change === "claimed");
			const winner = order[won];
			const lost = answers[1 - won];
			check(
				winner !== undefined &&
					lost !== undefined &&
					!lost.ok &&
					lost.error?.code === "conflict.claim_held" &&
					lost.error.details?.actor === winner.name,
				`round ${round}: not one owner and one conflict.claim_held naming it: ${JSON.stringify(answers.map((e) => e.error ?? e.data?.change))}`,
			);
			wins[(winner as Agent).name as keyof typeof wins] += 1;
			const released = await (winner as Agent).tool("issue_release", { ref: raceRef });
			check(
				released.ok && released.data?.change === "released",
				`round ${round}: the winner's release`,
			);
		}
		return `${rounds} of ${rounds} rounds: one owner and one conflict.claim_held naming it (agent-a won ${wins["agent-a"]}, agent-b ${wins["agent-b"]})`;
	});

	ok &&= await step("Stale edit", async () => {
		const readA = await a.tool("issue_show", { ref: staleRef });
		const readB = await b.tool("issue_show", { ref: staleRef });
		const file = join(folder, String(issueOf(readA).file));
		const edited = await b.tool("issue_edit", {
			ref: staleRef,
			expected_revision: issueOf(readB).revision,
			status: "in_progress",
		});
		check(edited.ok, `agent-b's edit: ${JSON.stringify(edited.error)}`);
		const after = readFileSync(file);
		const stale = await a.tool("issue_edit", {
			ref: staleRef,
			expected_revision: issueOf(readA).revision,
			status: "review",
		});
		check(
			!stale.ok &&
				stale.error?.code === "conflict.stale_revision" &&
				stale.error.details?.current_revision === edited.data?.revision,
			`agent-a's stale edit: ${JSON.stringify(stale.error ?? stale.data)}`,
		);
		check(readFileSync(file).equals(after), "the stale edit wrote nothing");
		return "agent-b's edit applied (todo to in_progress); agent-a's edit with the revision it read is conflict.stale_revision naming the current one, and the file is unchanged";
	});

	ok &&= await step("Crash recovery", async () => {
		// agent-b holds a claim through it: a recovery of a killed write ends live claims (ADR 0009, epoch).
		check((await b.tool("issue_claim", { ref: raceRef })).ok, "agent-b claims before the loop");
		const issues = join(folder, ".shipfr", "issues");
		const killAt = Math.max(2, Math.ceil(writes / 2));
		const sent: { key: string; args: Record<string, unknown>; answer: Envelope }[] = [];
		let killed: { pid: number; at: number; midWrite: boolean } | undefined;
		const run = `${Date.now().toString(36)}`;
		for (let i = 1; i <= writes; i += 1) {
			const read = await a.tool("issue_show", { ref: loopRef });
			const args = {
				ref: loopRef,
				expected_revision: issueOf(read).revision,
				title: `Loop write ${i} of ${writes}`,
				idempotency_key: `journey-${run}-${i}`,
			};
			const pid = servicePid();
			let watch: Promise<boolean> = Promise.resolve(false);
			let answered = false;
			if (killed === undefined && i >= killAt && pid !== undefined) {
				// Kill the service the moment its own temporary file appears: in the middle of this write.
				const mark = `.${pid}.`;
				watch = (async () => {
					const deadline = Date.now() + 10_000;
					while (!answered && Date.now() < deadline) {
						if (
							readdirSync(issues).some(
								(n) => n.startsWith(".") && n.includes(mark) && n.endsWith(".tmp"),
							)
						) {
							process.kill(pid, "SIGKILL");
							return true;
						}
						await new Promise((next) => setImmediate(next));
					}
					return false;
				})();
			}
			const answer = await a.tool("issue_edit", args);
			answered = true;
			if (await watch) killed = { pid: pid as number, at: i, midWrite: true };
			check(answer.ok, `write ${i}: ${JSON.stringify(answer.error)}`);
			sent.push({ key: args.idempotency_key, args, answer });
		}
		check(
			killed !== undefined,
			`no write was caught mid-way in writes ${killAt} to ${writes}; run it again`,
		);
		const after = servicePid();
		check(
			after !== undefined && after !== killed?.pid && !alive(killed?.pid as number),
			"the killed service is gone and a new one runs",
		);
		const final = must(["issue", "show", loopRef], folder).issue as Record<string, unknown>;
		const leftovers = readdirSync(issues).filter((n) => n.endsWith(".tmp"));
		check(
			final.title === `Loop write ${writes} of ${writes}` &&
				final.valid === true &&
				leftovers.length === 0,
			`the file after the loop: title ${String(final.title)}, valid ${String(final.valid)}, ${leftovers.length} temporary files`,
		);
		// Each key again: every write was applied exactly once, so each repeat is replayed with the first answer.
		for (const { key: k, args, answer } of sent) {
			const again = await a.tool("issue_edit", args);
			check(
				again.ok &&
					again.meta?.warnings?.some((w) => w.code === "idempotency.replayed") === true &&
					JSON.stringify(again.data) === JSON.stringify(answer.data),
				`${k} repeated is not a replay of its first answer`,
			);
		}
		const renew = await b.tool("issue_renew", { ref: raceRef });
		const claims = renew.ok
			? "agent-b's claim survived (the kill left nothing to recover)"
			: `agent-b's claim ended (${renew.error?.code}, reason ${String(renew.error?.details?.reason)}): ShipFR recovered the interrupted write and moved the claim epoch, as ADR 0009 says`;
		check(
			renew.ok ||
				(renew.error?.code === "conflict.claim_lost" && renew.error.details?.reason === "reset"),
			`agent-b's renew: ${JSON.stringify(renew.error)}`,
		);
		return `${writes} keyed writes by agent-a; the service (pid ${killed?.pid}) SIGKILLed during write ${killed?.at}, its temporary file on disk; agent-a's MCP server started a new one (pid ${after}) and resent the call with its key; all ${writes} applied once (each key repeated is replayed), the file is valid with the last title, no temporary file left; ${claims}`;
	});

	ok &&= await step("Index rebuild", async () => {
		const claim = await b.tool("issue_claim", { ref: raceRef });
		check(claim.ok, `agent-b's claim before the rebuild: ${JSON.stringify(claim.error)}`);
		const view = (): string => {
			const hits = (must(["search", "recovery"], folder).hits as Record<string, unknown>[]).map(
				(h) => (h.kind === "issue" ? String(h.id) : String(h.path)),
			);
			const linked = (
				(must(["doc", "show", "docs/recovery.md"], folder).linked_issues as
					| { id: string }[]
					| undefined) ?? []
			).map((i) => i.id);
			const owner = (must(["issue", "show", raceRef], folder).claim as { actor?: string } | null)
				?.actor;
			return JSON.stringify({ hits, linked, owner });
		};
		const before = view();
		const bytes = tree(folder);
		const index = join(dataFolder as string, "index.sqlite");
		check(existsSync(index), "index.sqlite exists before the delete");
		// Windows deletes no file a process holds open, and the service keeps the index open: there a person stops the
		// service first (the agents' MCP servers start it again on their next call). Elsewhere it is deleted under it.
		if (process.platform === "win32")
			check(
				must(["service", "stop"], folder).outcome === "stopped",
				"service stop before deleting index.sqlite on Windows",
			);
		for (const file of [index, `${index}-wal`, `${index}-shm`]) rmSync(file, { force: true });
		const afterDelete = view();
		must(["index", "rebuild"], folder);
		const afterRebuild = view();
		check(afterDelete === before, `after the delete: ${afterDelete}, before: ${before}`);
		check(afterRebuild === before, `after the rebuild: ${afterRebuild}, before: ${before}`);
		check(tree(folder) === bytes, "a project file changed");
		check(existsSync(index), "index.sqlite is back");
		const shown = JSON.parse(before) as { hits: string[]; linked: string[]; owner: string };
		return `index.sqlite deleted, then index rebuild: the same hits for "recovery" (${shown.hits.join(", ")}), docs/recovery.md still linked from ${shown.linked.join(", ")}, ${raceRef} still claimed by ${shown.owner}, no project file changed`;
	});

	ok &&= await step("Workflow gates", async () => {
		// A person's call: the software preset, its To Do issues mapped to Ready (ADR 0012). Claims fence the map, so
		// agent-b lets go of its issue first.
		check(
			(await b.tool("issue_release", { ref: raceRef })).ok,
			"agent-b releases before the switch",
		);
		const used = must(["workflow", "use", "software", "--map", "todo=ready"], folder);
		check(used.change === "switched", `workflow use software: ${JSON.stringify(used.change)}`);
		const workflow = await a.tool("workflow_show", {});
		const review = (
			(workflow.data?.states ?? []) as { slug: string; requires?: readonly string[] }[]
		).find((state) => state.slug === "review");
		check(
			workflow.ok &&
				workflow.data?.name === "Software" &&
				review?.requires?.includes("acceptance_criteria") === true,
			`workflow_show: ${JSON.stringify(workflow.error ?? workflow.data?.name)}`,
		);
		const revisionOf = async (agent: Agent): Promise<unknown> =>
			issueOf(await agent.tool("issue_show", { ref: loopRef })).revision;

		// agent-a writes its acceptance criteria, claims the issue and starts it.
		const added = await a.tool("issue_criteria", {
			ref: loopRef,
			section: "acceptance_criteria",
			action: "add",
			texts: ["The loop's last title is kept", "No temporary file is left"],
			expected_revision: await revisionOf(a),
		});
		check(added.ok, `agent-a adds two criteria: ${JSON.stringify(added.error)}`);
		check((await a.tool("issue_claim", { ref: loopRef })).ok, "agent-a claims the issue");
		const inProgress = await a.tool("issue_move", {
			ref: loopRef,
			to: "in_progress",
			expected_revision: await revisionOf(a),
		});
		check(inProgress.ok, `agent-a moves it to In Progress: ${JSON.stringify(inProgress.error)}`);

		// Review needs every criterion checked: refused with each as a reason, and nothing written.
		const file = join(folder, String(issueOf(await a.tool("issue_show", { ref: loopRef })).file));
		const before = readFileSync(file);
		const unchecked = (envelope: Envelope): string => {
			const reasons = (envelope.error?.details?.reasons ?? []) as { code: string; id?: string }[];
			return reasons.map((reason) => `${reason.code}:${reason.id ?? ""}`).join(", ");
		};
		const expected = "acceptance_criteria:AC-1, acceptance_criteria:AC-2";
		const refused = await a.tool("issue_move", {
			ref: loopRef,
			to: "review",
			expected_revision: await revisionOf(a),
		});
		check(
			!refused.ok &&
				refused.error?.code === "workflow.transition_refused" &&
				unchecked(refused) === expected,
			`the move to Review: ${JSON.stringify(refused.error ?? refused.data)}`,
		);
		const asked = await a.tool("issue_move", {
			ref: loopRef,
			to: "review",
			check: true,
			expected_revision: await revisionOf(a),
		});
		check(
			!asked.ok &&
				asked.error?.code === "workflow.transition_refused" &&
				unchecked(asked) === expected,
			`the check-only move: ${JSON.stringify(asked.error ?? asked.data)}`,
		);
		const ticked = await b.tool("issue_criteria", {
			ref: loopRef,
			section: "acceptance_criteria",
			action: "check",
			ids: ["AC-1"],
			expected_revision: await revisionOf(b),
		});
		check(
			!ticked.ok && ticked.error?.code === "conflict.claim_held",
			`agent-b ticks AC-1 under agent-a's claim: ${JSON.stringify(ticked.error ?? ticked.data)}`,
		);
		check(readFileSync(file).equals(before), "the refusals wrote nothing");

		// agent-a checks them, asks again, and moves.
		const checked = await a.tool("issue_criteria", {
			ref: loopRef,
			section: "acceptance_criteria",
			action: "check",
			ids: ["AC-1", "AC-2"],
			expected_revision: await revisionOf(a),
		});
		check(checked.ok, `agent-a checks AC-1 and AC-2: ${JSON.stringify(checked.error)}`);
		const allowed = await a.tool("issue_move", {
			ref: loopRef,
			to: "review",
			check: true,
			expected_revision: await revisionOf(a),
		});
		check(
			allowed.ok && allowed.data?.change === "unchanged",
			`the check-only move after the ticks: ${JSON.stringify(allowed.error ?? allowed.data?.change)}`,
		);
		const beforeMove = readFileSync(file, "utf8").split("\n");
		const moved = await a.tool("issue_move", {
			ref: loopRef,
			to: "review",
			expected_revision: await revisionOf(a),
		});
		check(moved.ok, `agent-a moves it to Review: ${JSON.stringify(moved.error)}`);
		const afterMove = readFileSync(file, "utf8").split("\n");
		const changed = afterMove.filter((line, at) => line !== beforeMove[at]);
		check(
			afterMove.length === beforeMove.length &&
				changed.length === 1 &&
				changed[0] === "status: review",
			`the move changed ${JSON.stringify(changed)}`,
		);
		check((await a.tool("issue_release", { ref: loopRef })).ok, "agent-a releases the issue");
		return `the project on the software preset (todo mapped to ready); agent-a added AC-1 and AC-2 to ${loopRef}, claimed it and moved it to In Progress; its move to Review was workflow.transition_refused with both unchecked criteria as reasons, as was the check-only move, agent-b's tick under agent-a's claim was conflict.claim_held, and the file was unchanged; after agent-a checked both, the check-only move passed and the move wrote only "status: review"`;
	});
	await Promise.all([a.close(), b.close()]);

	ok &&= await step("Launch race", async () => {
		// The launch recipe (packages/mcp/docs/launch-recipe.md) in a project of its own, in a Git repository so a
		// winner can make a worktree: one issue Ready under the software preset, and two launchers that each ask for
		// it and claim it in one call, then make a worktree and start only if they got it.
		const lkey = ["LCH", ...Array.from({ length: 8 }, (_, i) => `LCH${i + 2}`)].find(
			(k) => !taken.has(k),
		);
		check(lkey !== undefined, "LCH to LCH9 are all registered; use a fresh SHIPFR_HOME");
		const repo = realpathSync(mkdtempSync(join(home, "launch-")));
		git(repo, "init", "-q", "-b", "main");
		must(["project", "add", "--init", "--key", lkey as string, "--name", "Launch"], repo);
		must(["workflow", "use", "software"], repo);
		must(["issue", "create", "--title", "Start me once", "--status", "ready"], repo);
		git(repo, "add", "-A");
		git(repo, "commit", "-q", "-m", "launch");
		const ref = `${lkey}-1`;
		const worktrees = (): string[] =>
			git(repo, "worktree", "list", "--porcelain")
				.split("\n")
				.filter((line) => line.startsWith("worktree "))
				// Git for Windows writes `C:/…`: the native form, to compare with the paths made here.
				.map((line) => line.slice("worktree ".length))
				.map((path) => (process.platform === "win32" ? resolve(path) : path));
		check(worktrees().length === 1, `before the race: ${JSON.stringify(worktrees())}`);

		const one = new Agent("launcher-1", repo);
		const two = new Agent("launcher-2", repo);
		const c = new Agent("agent-c", repo);
		await Promise.all([one.start(), two.start(), c.start()]);
		const ready = await c.tool("issue_ready", {});
		const listed = ((ready.data?.issues ?? []) as { id: string }[]).map((row) => row.id);
		check(
			ready.ok && listed.length === 1 && listed[0] === ref,
			`one ready issue: ${JSON.stringify(ready.error ?? listed)}`,
		);

		// agent-c skips the recipe and moves the issue to In Progress with no claim: the claim gate refuses it.
		const shown = issueOf(await c.tool("issue_show", { ref }));
		const file = join(repo, String(shown.file));
		const before = readFileSync(file);
		const skipped = await c.tool("issue_move", {
			ref,
			to: "in_progress",
			expected_revision: shown.revision,
		});
		const reasons = ((skipped.error?.details?.reasons ?? []) as { code: string }[]).map(
			(reason) => reason.code,
		);
		check(
			!skipped.ok &&
				skipped.error?.code === "workflow.transition_refused" &&
				JSON.stringify(reasons) === '["claim"]',
			`agent-c's move without a claim: ${JSON.stringify(skipped.error ?? skipped.data)}`,
		);
		check(readFileSync(file).equals(before), "agent-c's refused move wrote nothing");

		// The recipe: claim first; a worktree and the work only for the winner; the loser exits with nothing made.
		const launch = async (
			agent: Agent,
		): Promise<{ name: string; worktree?: string; exit?: string }> => {
			const next = await agent.racing("issue_next", { claim: true });
			if (!next.ok) {
				const code = next.error?.code ?? "";
				check(
					code === "ready.none" || code === "conflict.claim_held",
					`${agent.name}'s issue_next: ${JSON.stringify(next.error)}`,
				);
				return { name: agent.name, exit: code };
			}
			const issue = next.data?.issue as { id: string; revision: string };
			const worktree = `${repo}-${agent.name}`;
			git(repo, "worktree", "add", "-q", worktree, "-b", `${agent.name}/${issue.id.toLowerCase()}`);
			const started = await agent.racing("issue_move", {
				ref: issue.id,
				to: "in_progress",
				expected_revision: issue.revision,
			});
			check(started.ok, `${agent.name} moves ${issue.id}: ${JSON.stringify(started.error)}`);
			return { name: agent.name, worktree };
		};
		const outcomes = await Promise.all([launch(one), launch(two)]);
		const winners = outcomes.filter((o) => o.worktree !== undefined);
		const losers = outcomes.filter((o) => o.exit !== undefined);
		check(
			winners.length === 1 && losers.length === 1,
			`one winner and one loser: ${JSON.stringify(outcomes)}`,
		);
		const [winner, loser] = [winners[0], losers[0]] as [
			{ name: string; worktree: string },
			{ name: string; exit: string },
		];
		const listedAfter = worktrees();
		check(
			listedAfter.length === 2 &&
				listedAfter.includes(winner.worktree) &&
				!existsSync(`${repo}-${loser.name}`),
			`git worktree list after the race: ${JSON.stringify(listedAfter)}`,
		);
		const showed = must(["issue", "show", ref], repo);
		const after = showed.issue as Record<string, unknown>;
		const owner = (showed.claim as { actor?: string } | null)?.actor;
		check(
			after.status === "in_progress" && owner === winner.name,
			`${ref} after the race: status ${String(after.status)}, claimed by ${String(owner)}`,
		);
		await Promise.all([one.close(), two.close(), c.close()]);
		return `project ${lkey} in a Git repository on the software preset, ${ref} the one Ready issue; agent-c's move to In Progress without a claim was workflow.transition_refused with the one reason claim, and the file was unchanged; launcher-1 and launcher-2 ran the recipe at once: ${winner.name} got ${ref} and its claim from issue_next, made a worktree and moved it to In Progress; ${loser.name} got ${loser.exit} and exited; git worktree list shows the repository and ${winner.name}'s worktree only`;
	});
}

/** Step 7: doc-1's M2 loop; its evidence. */
async function agentLoop(): Promise<string> {
	// doc-1's M2 done-when (ADR 0014, ADR 0015), in a project of its own whose workflow has a Definition of Done: the
	// doctor, two agents under profiles racing for the one Ready issue (the loser refused before any work), the
	// winner's context pack, moves, progress and a handoff, a clean close that keeps the claim, a new session that
	// resumes by the handle, a submit refused until every criterion and Definition of Done item is checked, and the
	// submit for review. Every write names the profile and session.
	const akey = ["AGT", ...Array.from({ length: 8 }, (_, i) => `AGT${i + 2}`)].find(
		(k) => !taken.has(k),
	);
	check(akey !== undefined, "AGT to AGT9 are all registered; use a fresh SHIPFR_HOME");
	const project = realpathSync(mkdtempSync(join(home, "loop-")));
	if (withoutGit) {
		const git = spawnSync("git", ["--version"], { env: process.env });
		check(
			(git.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT",
			`git can be run here (${git.error?.message ?? `exit ${git.status}`}): put a PATH without git first`,
		);
		for (let at = project; ; at = dirname(at)) {
			check(
				!existsSync(join(at, ".git")),
				`${at} has a .git: the project is inside a Git repository`,
			);
			if (dirname(at) === at) break;
		}
	}
	must(["project", "add", "--init", "--key", akey as string, "--name", "Loop"], project);
	// A person's workflow file: the software preset's states with a Definition of Done (ADR 0012), copied into the
	// issues created after it.
	mkdirSync(join(project, ".shipfr", "workflows"));
	writeFileSync(join(project, ".shipfr", "workflows", "delivery.md"), DELIVERY);
	must(["workflow", "use", "delivery.md"], project);
	must(["issue", "create", "--title", "Do the work in two sessions", "--status", "ready"], project);
	const ref = `${akey}-1`;
	must(["issue", "ac", "add", ref, "The change does what the issue asks"], project);
	must(["issue", "ac", "add", ref, "Nothing else changed"], project);
	const created = must(["issue", "show", ref], project);
	const file = join(project, String((created.issue as { file?: string }).file));
	check(
		JSON.stringify((created.issue as { criteria_progress?: unknown }).criteria_progress ?? null) ===
			'{"acceptance_criteria":{"checked":0,"total":2},"definition_of_done":{"checked":0,"total":2}}',
		`${ref} as a person made it: ${JSON.stringify((created.issue as { criteria_progress?: unknown }).criteria_progress)}`,
	);

	// The preflight a person runs where the client will start the server: the project, the protocol and the tools.
	const doctor = spawnSync(launch.file, shipfr(["mcp", "doctor", "--json"]), {
		cwd: project,
		timeout: 120_000,
		env: { ...process.env, PATH: `${dirname(bin)}${delimiter}${process.env.PATH ?? ""}` },
		encoding: "utf8",
	});
	let preflight: Envelope;
	try {
		preflight = JSON.parse(doctor.stdout) as Envelope;
	} catch {
		throw new StepFailed(
			`mcp doctor printed no envelope (exit ${doctor.status}): ${doctor.stderr.trim()}`,
		);
	}
	const tools = (preflight.data?.tools ?? {}) as { count?: number; names?: string[] };
	check(
		preflight.ok &&
			(preflight.data?.project as { key?: string } | null)?.key === akey &&
			preflight.data?.protocol_version === "2025-11-25" &&
			tools.names?.includes("issue_context") === true &&
			(preflight.meta?.warnings ?? []).length === 0,
		`mcp doctor: ${JSON.stringify(preflight.error ?? { data: preflight.data, warnings: preflight.meta?.warnings })}`,
	);

	const profiles = [`journey-${Date.now().toString(36)}`, ""];
	profiles[1] = `${profiles[0]}-other`;
	must(["agent", "add", profiles[0] as string, "--notes", "the journey's scripted agent"], project);
	must(["agent", "add", profiles[1] as string], project);
	const sessions = new Map<Agent, { id: string; profile: string }>();
	const attributed = (envelope: Envelope, session: Agent): boolean =>
		envelope.meta?.attribution?.agent === sessions.get(session)?.profile &&
		envelope.meta?.attribution?.session === sessions.get(session)?.id;
	// The tools the installed server itself lists (`tools/list`), which the doctor's count and names must match.
	let listed: string[] | null = null;
	const open = async (name: string, as: string): Promise<Agent> => {
		const agent = new Agent(name, project, as);
		await agent.start();
		if (listed === null) {
			const list = await agent.rpc("tools/list", {});
			listed = ((list.tools as { name: string }[] | undefined) ?? []).map((t) => t.name).sort();
			check(
				listed.length > 0 &&
					tools.count === listed.length &&
					JSON.stringify([...(tools.names ?? [])].sort()) === JSON.stringify(listed),
				`mcp doctor's tools (${tools.count}: ${JSON.stringify(tools.names)}) aren't the ${listed.length} the server lists: ${JSON.stringify(listed)}`,
			);
		}
		const info = await agent.tool("server_info", {});
		const session =
			(info.data?.session as { id?: string; agent?: string | null } | undefined) ?? {};
		check(
			info.ok && typeof session.id === "string" && session.agent === as,
			`${name}'s server_info: ${JSON.stringify(info.error ?? info.data?.session)}`,
		);
		sessions.set(agent, { id: session.id as string, profile: as });
		return agent;
	};
	const revisionOf = (agent: Agent): Promise<unknown> =>
		agent.tool("issue_show", { ref }).then((e) => issueOf(e).revision);

	// Two agents under two profiles ask for the next ready issue, claim it and start it, at the same moment.
	const racers = await Promise.all([
		open("agent-d", profiles[0] as string),
		open("agent-e", profiles[1] as string),
	]);
	const answers = await Promise.all(
		racers.map((agent, n) =>
			agent.racing("issue_next", {
				claim: true,
				start: true,
				idempotency_key: `${profiles[n]}-next`,
			}),
		),
	);
	const won = answers.findIndex((e) => e.ok);
	check(
		won >= 0 && answers.filter((e) => e.ok).length === 1,
		`one of the two gets ${ref}: ${JSON.stringify(answers.map((e) => e.error?.code ?? (e.data?.issue as { id?: string })?.id))}`,
	);
	const first = racers[won] as Agent;
	const loser = racers[1 - won] as Agent;
	const lost = answers[1 - won] as Envelope;
	const next = answers[won] as Envelope;
	const profile = sessions.get(first)?.profile as string;
	const opened = next.data?.execution as
		| { change: string; execution: { id: string; agent: string | null } }
		| undefined;
	const handle = opened?.execution.id;
	check(
		(next.data?.issue as { id?: string } | undefined)?.id === ref &&
			opened?.change === "started" &&
			handle === `${ref}-e1` &&
			opened.execution.agent === profile &&
			attributed(next, first),
		`issue_next with claim and start: ${JSON.stringify(next.data)}`,
	);

	// The loser is refused before any work: no issue, no execution, and the move to start it is refused, unwritten.
	check(
		lost.error?.code === "ready.none" || lost.error?.code === "conflict.claim_held",
		`${loser.name}'s issue_next: ${JSON.stringify(lost.error ?? lost.data)}`,
	);
	const beforeLoser = readFileSync(file);
	const refusedStart = await loser.tool("issue_move", {
		ref,
		to: "in_progress",
		expected_revision: await revisionOf(loser),
	});
	check(
		!refusedStart.ok &&
			(refusedStart.error?.code === "conflict.claim_held" ||
				refusedStart.error?.code === "workflow.transition_refused"),
		`${loser.name}'s move to In Progress: ${JSON.stringify(refusedStart.error ?? refusedStart.data)}`,
	);
	check(readFileSync(file).equals(beforeLoser), `${loser.name}'s refused move wrote nothing`);
	const executions = readdirSync(join(project, ".shipfr", "executions")).filter((n) =>
		n.endsWith(".md"),
	);
	check(
		JSON.stringify(executions) === JSON.stringify([`${handle}.md`]),
		`executions after the race: ${JSON.stringify(executions)}`,
	);

	// The winner starts: In Progress, then its context pack, which says what completing it needs.
	const moved = await first.tool("issue_move", {
		ref,
		to: "in_progress",
		expected_revision: await revisionOf(first),
	});
	check(
		moved.ok && attributed(moved, first),
		`the move to In Progress: ${JSON.stringify(moved.error)}`,
	);
	const pack = await first.tool("issue_context", { ref });
	const again = await first.tool("issue_context", { ref });
	const markdown = String(pack.data?.markdown ?? "");
	check(
		pack.ok &&
			typeof pack.data?.pack_revision === "string" &&
			pack.data.pack_revision === again.data?.pack_revision &&
			["AC-1", "AC-2", "DOD-1", "DOD-2"].every((id) => markdown.includes(id)),
		`issue_context: ${JSON.stringify(pack.error ?? { revision: pack.data?.pack_revision, again: again.data?.pack_revision })}`,
	);
	const sectionsOf = async (agent: Agent): Promise<Record<string, unknown>> => {
		const json = await agent.tool("issue_context", { ref, format: "json" });
		check(json.ok, `issue_context as JSON: ${JSON.stringify(json.error)}`);
		return (json.data?.sections ?? {}) as Record<string, unknown>;
	};
	const sections = await sectionsOf(first);
	const criteria = sections.criteria as Record<string, { checked: number; total: number }>;
	const submitNow = (sections.completion as { submit?: { to?: string; allowed?: boolean } }).submit;
	check(
		criteria.acceptance_criteria?.total === 2 &&
			criteria.acceptance_criteria.checked === 0 &&
			criteria.definition_of_done?.total === 2 &&
			criteria.definition_of_done.checked === 0 &&
			submitNow?.to === "review" &&
			submitNow.allowed === false,
		`the pack's criteria and completion: ${JSON.stringify({ criteria, submit: submitNow })}`,
	);

	const progress = await first.tool("execution_progress", {
		ref: handle,
		summary: "Read the context pack and found where the change goes.",
		phase: "build",
		idempotency_key: `${profile}-progress`,
	});
	check(
		progress.ok && progress.data?.opened === false && attributed(progress, first),
		`execution_progress: ${JSON.stringify(progress.error ?? progress.data?.opened)}`,
	);
	const handoff = await first.tool("execution_handoff", {
		ref: handle,
		done: "The change is written.",
		remaining: "Run the checks, tick the criteria and submit.",
		next_step: "Run the checks.",
		branch: "journey/loop",
		idempotency_key: `${profile}-handoff`,
	});
	check(
		handoff.ok && attributed(handoff, first),
		`execution_handoff: ${JSON.stringify(handoff.error)}`,
	);

	// The connection closes cleanly: the claim stays, since its execution is live, and the server says so.
	await first.close();
	check(
		first.stderr.includes(`kept the claim on ${ref}`) && first.stderr.includes(handle as string),
		`session 1's stderr at close: ${first.stderr.trim()}`,
	);
	const held = must(["issue", "show", ref], project);
	check(
		(held.claim as { agent?: string } | null)?.agent === profile &&
			(held.execution as { id?: string } | null)?.id === handle,
		`${ref} after the close: ${JSON.stringify({ claim: held.claim, execution: held.execution })}`,
	);

	// The other profile can't take it over by the handle, and writes nothing.
	const executionFile = join(project, ".shipfr", "executions", `${handle}.md`);
	const beforeWrong = readFileSync(executionFile);
	const wrong = await loser.tool("execution_resume", { ref: handle });
	check(
		!wrong.ok && wrong.error?.code === "execution.wrong_agent",
		`execution_resume under ${sessions.get(loser)?.profile}: ${JSON.stringify(wrong.error ?? wrong.data?.change)}`,
	);
	check(readFileSync(executionFile).equals(beforeWrong), "the refused resume wrote nothing");
	await loser.close();

	// Session 2, under the same profile: finds the handle, resumes, reads the pack with the handoff in it.
	const second = await open(first.name, profile);
	const live = await second.tool("execution_list", { live: true, agent: profile });
	const found = ((live.data?.executions ?? []) as { id: string }[]).map((row) => row.id);
	check(
		live.ok && JSON.stringify(found) === JSON.stringify([handle]),
		`execution_list live for ${profile}: ${JSON.stringify(live.error ?? found)}`,
	);
	const resumed = await second.tool("execution_resume", { ref: handle });
	const claim = resumed.data?.claim as { generation?: number; session?: string } | undefined;
	check(
		resumed.ok &&
			resumed.data?.change === "resumed" &&
			claim?.generation === 2 &&
			claim.session === sessions.get(second)?.id,
		`execution_resume: ${JSON.stringify(resumed.error ?? { change: resumed.data?.change, claim })}`,
	);
	const lastHandoff = (await sectionsOf(second)).handoff as
		| { execution?: string; text?: string }
		| null
		| undefined;
	check(
		lastHandoff?.execution === handle && String(lastHandoff?.text).includes("Run the checks."),
		`the pack's last handoff after the resume: ${JSON.stringify(lastHandoff)}`,
	);

	// The submit is refused until every criterion and Definition of Done item is checked, and writes nothing.
	const submit = async (): Promise<Envelope> =>
		second.tool("issue_submit", {
			ref,
			summary: "The change is written and its checks pass.",
			revision: "0123456789abcdef0123456789abcdef01234567",
			branch: "journey/loop",
			expected_revision: await revisionOf(second),
			idempotency_key: `${profile}-submit-${(await revisionOf(second)) as string}`,
		});
	const beforeSubmit = readFileSync(file);
	const early = await submit();
	const reasons = ((early.error?.details?.reasons ?? []) as { code: string; id?: string }[])
		.map((reason) => `${reason.code}:${reason.id ?? ""}`)
		.join(", ");
	check(
		!early.ok &&
			early.error?.code === "workflow.transition_refused" &&
			reasons ===
				"acceptance_criteria:AC-1, acceptance_criteria:AC-2, definition_of_done:DOD-1, definition_of_done:DOD-2",
		`the submit before the checks: ${JSON.stringify(early.error ?? early.data)}`,
	);
	check(readFileSync(file).equals(beforeSubmit), "the refused submit wrote nothing");
	for (const [section, ids] of [
		["acceptance_criteria", ["AC-1", "AC-2"]],
		["definition_of_done", ["DOD-1", "DOD-2"]],
	] as const) {
		const ticked = await second.tool("issue_criteria", {
			ref,
			section,
			action: "check",
			ids,
			expected_revision: await revisionOf(second),
		});
		check(
			ticked.ok && attributed(ticked, second),
			`checking ${ids.join(" and ")}: ${JSON.stringify(ticked.error)}`,
		);
	}
	const submitted = await submit();
	const ended = submitted.data?.execution as { id?: string; state?: string } | null | undefined;
	check(
		submitted.ok &&
			JSON.stringify(submitted.data?.move) === '{"from":"in_progress","to":"review"}' &&
			ended?.id === handle &&
			ended?.state === "submitted" &&
			submitted.data?.claim === null &&
			attributed(submitted, second),
		`issue_submit: ${JSON.stringify(submitted.error ?? submitted.data)}`,
	);
	await second.close();

	// What a person reads afterwards.
	const shown = must(["execution", "show", handle as string, "--limit", "50"], project);
	const kinds = ((shown.entries ?? []) as { kind: string }[]).map((entry) => entry.kind).reverse();
	check(
		JSON.stringify(kinds) === '["progress","handoff","resumed","submitted"]',
		`execution show ${handle}: entries ${JSON.stringify(kinds)}`,
	);
	check(
		/^outcome: submitted$/m.test(readFileSync(executionFile, "utf8")),
		`${handle}'s file records no outcome: submitted`,
	);
	const after = must(["issue", "show", ref], project);
	const afterIssue = after.issue as { status?: string; criteria_progress?: unknown };
	check(
		afterIssue.status === "review" &&
			after.claim === null &&
			JSON.stringify(afterIssue.criteria_progress) ===
				'{"acceptance_criteria":{"checked":2,"total":2},"definition_of_done":{"checked":2,"total":2}}',
		`${ref} after the submit: ${JSON.stringify({ status: afterIssue.status, claim: after.claim, criteria: afterIssue.criteria_progress })}`,
	);
	// The profiles are labels: removing them leaves their names on the claims and executions as text.
	must(["agent", "remove", profiles[0] as string], project);
	must(["agent", "remove", profiles[1] as string], project);
	return `project ${akey}${withoutGit ? " outside any Git repository, with no git on PATH," : ""} on a workflow file with a Definition of Done, ${ref} Ready with AC-1, AC-2, DOD-1 and DOD-2; mcp doctor: ${akey}, MCP 2025-11-25, ${tools.count} tools, the ones the server lists; ${first.name} (${profile}) and ${loser.name} (${sessions.get(loser)?.profile}) called issue_next with claim and start at once: ${first.name} got ${ref} and ${handle}, ${loser.name} got ${lost.error?.code} and its move to In Progress was ${refusedStart.error?.code}, nothing written, no second execution; ${first.name} moved it to In Progress, read its context pack (criteria 0/2 and 0/2, submit not allowed; the same pack_revision twice), posted a progress report and a handoff, and closed: the claim stayed; ${loser.name} got execution.wrong_agent resuming it; session 2 found ${handle} with execution_list, resumed it (claim generation 2, the handoff in its pack), was refused the submit with AC-1, AC-2, DOD-1 and DOD-2 as reasons, checked them, and submitted: ${ref} in Review, ${handle} ended as submitted, the claim released; every write attributed to ${profile} and its session; execution show lists Progress, Handoff, Resumed and Submitted`;
}
