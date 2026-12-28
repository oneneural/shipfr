import { readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type {
	ControlCreate,
	ControlList,
	Envelope,
	ExecutionList,
	ExecutionPost,
	ExecutionStart,
	IssueClaim,
	NextIssue,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import {
	agentOver,
	attemptFile,
	attemptNames,
	gitIn,
	keyOf,
	shareWith,
} from "./pulled-controls.ts";

// SHIP-751, ADR 0030's amendment: a dispatch key used on this computer names one attempt for good, whatever a real
// `git pull`, a prune, a `git clean` or another branch did to that attempt's file.

const E1 = "ATL-43-e1";
const FILE = `executions/${E1}.md`;
const KEY = ["--dispatch-key", "job-1"];

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

async function setup() {
	const m = machine();
	const atlas = m.project("atlas");
	const run = async <T>(...args: string[]): Promise<Envelope<T>> => {
		const ran = await m.runNow([...args, "--json"], atlas);
		return JSON.parse(ran.stdout || ran.stderr) as Envelope<T>;
	};
	const as = <T>(actor: string, ...args: string[]) => run<T>(...args, "--actor", actor);
	data(await run("project", "add"));
	const folder = join(atlas, ".shipfr", "executions");
	return {
		m,
		atlas,
		run,
		as,
		folder,
		names: () => attemptNames(atlas),
		start: (actor: string, ...more: string[]) =>
			as<ExecutionStart>(actor, "execution", "start", "ATL-43", ...KEY, ...more),
		release: async (actor = "agent-1", issue = "ATL-43") =>
			data(await as(actor, "issue", "release", issue)),
		rows: async (...more: string[]) =>
			data(await run<ExecutionList>("execution", "list", ...more)).executions.map(({ id }) => id),
	};
}

type T = Awaited<ReturnType<typeof setup>>;

/** A pull that takes the first attempt's file away. */
function removed(t: T, theirs = shareWith(t.m, t.atlas)): typeof theirs {
	rmSync(join(theirs.folder, ".shipfr", FILE));
	theirs.pull();
	expect(t.names()).toStrictEqual([]);
	return theirs;
}

const FIRST = {
	dispatched: true,
	execution: { id: E1, dispatch_key: "job-1", missing: "missing" },
};

describe("the same start sent again after a pull took its attempt's file", () => {
	it.each([
		["still runs", "running", async () => undefined],
		["was released", "released", (t: T) => t.release()],
		[
			"was submitted",
			"submitted",
			async (t: T) => {
				const submit = ["issue", "submit", "ATL-43", "--summary", "Done.", "--revision", "abc"];
				data(await t.as("agent-1", ...submit));
			},
		],
	] as const)(
		"answers with the attempt that %s, from every way to start",
		async (_, state, end) => {
			const t = await setup();
			data(await t.start("agent-1"));
			await end(t);
			removed(t);
			const first = { ...FIRST, execution: { ...FIRST.execution, state } };
			for (const actor of ["agent-1", "agent-2"]) {
				// Only the holder of a live one gets its claim: nobody else can act as the holder with the answer.
				const mine = state === "running" && actor === "agent-1";
				const started = data(await t.start(actor));
				expect(started).toMatchObject({ change: "unchanged", ...first });
				expect(started.claim === null).toBe(!mine);
				const claimed = data(
					await t.as<IssueClaim>(actor, "issue", "claim", "ATL-43", "--start", ...KEY),
				);
				expect(claimed).toMatchObject({ change: "none", execution: first });
				expect(claimed.claim === null).toBe(!mine);
				const next = data(
					await t.as<NextIssue>(actor, "issue", "next", "--claim", "--start", ...KEY),
				);
				expect(next).toMatchObject({ issue: { id: "ATL-43" }, execution: first });
				expect(next.claim === null).toBe(!mine);
			}
			expect(t.names()).toStrictEqual([]);
			expect(await t.rows("--live")).toStrictEqual(state === "running" ? [E1] : []);
			const person = await t.m.runNow(
				["execution", "start", "ATL-43", ...KEY, "--actor", "dana"],
				t.atlas,
			);
			expect(person).toMatchObject({ code: 0 });
			expect(person.stdout).toContain(`.shipfr/${FILE} (missing here)`);
		},
	);

	it("over MCP: nothing in the answer lets another agent act as the holder", async () => {
		const t = await setup();
		const one = await agentOver(t.m, t.atlas, "agent-1");
		const two = await agentOver(t.m, t.atlas, "agent-2");
		const claim = { ref: "ATL-43", start: true, dispatch_key: "job-1" };
		expect(data(await one<IssueClaim>("issue_claim", claim)).execution?.change).toBe("started");
		removed(t);
		const again = data(await two<IssueClaim>("issue_claim", claim));
		expect(again).toMatchObject({
			change: "none",
			claim: null,
			execution: { change: "unchanged", ...FIRST },
		});
		expect(JSON.stringify(again)).not.toMatch(/token|expires_at/);
		const post = { ref: E1, summary: "Mine now." };
		expect(await two("execution_progress", post)).toMatchObject({
			ok: false,
			error: { code: "conflict.claim_held" },
		});
		expect(await two("issue_release", { ref: "ATL-43" })).toMatchObject({ ok: false });
		expect(data(await one<ExecutionPost>("execution_progress", post)).execution.id).toBe(E1);
	});

	it("for another issue, answers with the attempt the key named first, as with its file there", async () => {
		const t = await setup();
		data(await t.start("agent-1"));
		await t.release();
		const other = ["execution", "start", "ATL-9", ...KEY];
		const there = data(await t.as<ExecutionStart>("agent-2", ...other));
		expect(there).toMatchObject({ issue: { id: "ATL-43" }, claim: null, dispatched: true });
		removed(t);
		const gone = data(await t.as<ExecutionStart>("agent-2", ...other));
		expect(gone).toMatchObject({ issue: { id: "ATL-43" }, claim: null, ...FIRST });
		expect(await t.rows("--issue", "ATL-9")).toStrictEqual([]);
	});
});

describe("a start with another key, the caller's attempt having lost its file", () => {
	it("takes nothing over: it is refused for that issue, and `issue next` picks another", async () => {
		const t = await setup();
		data(await t.start("agent-1"));
		removed(t);
		const other = ["--dispatch-key", "job-9"];
		expect(await t.as("agent-1", "execution", "start", "ATL-43", ...other)).toMatchObject({
			error: { code: "invalid_input", details: { reason: "live_execution" } },
		});
		data(await t.run("issue", "create", "--title", "Another", "--status", "todo"));
		const next = data(
			await t.as<NextIssue>("agent-1", "issue", "next", "--claim", "--start", ...other),
		);
		expect(next.execution).toMatchObject({ change: "started" });
		expect(next.issue?.id).not.toBe("ATL-43");
		// Each key names its own attempt.
		expect(data(await t.start("agent-1")).execution.id).toBe(E1);
	});
});

describe("a used key without a pull", () => {
	it("counts after `shipfr prune`, which raises no alarm", async () => {
		const t = await setup();
		// Ended under the fixed clock, days before the real one, by which it is pruned.
		const then = async (...args: string[]) =>
			expect((await t.m.run(args, t.atlas)).code, args.join(" ")).toBe(0);
		const start = ["execution", "start", "ATL-43", ...KEY, "--runner", "herdr"];
		await then(...start, "--actor", "agent-1");
		await then("issue", "revoke", "ATL-43", "--actor", "dana");
		await then("issue", "move", "ATL-43", "--to", "done", "--actor", "dana");
		data(await t.run("prune", "--executions", "--older-than", "1", "--yes"));
		expect(t.names()).toStrictEqual([]);
		expect(await t.rows()).toStrictEqual([]);
		const { runner } = data(await t.run<ControlList>("control", "list", "--runner", "herdr"));
		expect(runner?.to_stop).toStrictEqual([]);
		const shown = await t.run("issue", "show", "ATL-43");
		expect(shown.ok).toBe(true);
		expect(JSON.stringify(shown)).not.toContain("execution.missing");
		expect(data(await t.start("agent-2"))).toMatchObject(FIRST);
		expect(t.names()).toStrictEqual([]);
	});

	it("counts after `git clean` took the uncommitted file, and on another branch the project moved to", async () => {
		const t = await setup();
		shareWith(t.m, t.atlas);
		data(await t.start("agent-1"));
		await t.release();
		gitIn(t.m, t.atlas, "clean", "-q", "-f", "-d", ".shipfr/executions");
		expect(data(await t.start("agent-2"))).toMatchObject(FIRST);
		gitIn(t.m, t.atlas, "switch", "-q", "-c", "other");
		data(await t.run("project", "relocate", "."));
		expect(data(await t.start("agent-2"))).toMatchObject(FIRST);
	});
});

describe("an issue renumbered by a pull, another issue taking its number", () => {
	/** ATL-43 with a retry of its attempt accepted; then a pull makes it ATL-93, and ATL-43 another issue. */
	async function renumbered(files: "removed" | "renamed") {
		const t = await setup();
		data(await t.start("agent-1", "--runner", "herdr", "--controls", "retry"));
		data(await t.as<ControlCreate>("dana", "execution", "retry", E1));
		data(await t.as("agent-1", "control", "ack", `${E1}-c1`, "--accept"));
		await t.release();
		const theirs = shareWith(t.m, t.atlas);
		const at = (...path: string[]) => join(theirs.folder, ".shipfr", ...path);
		const name = readdirSync(at("issues")).find((one) => one.startsWith("ATL-43-")) as string;
		const text = theirs.read(`issues/${name}`);
		theirs.put(`issues/${name.replace("43", "93")}`, text.replace(/^id: .*$/m, 'id: "ATL-93"'));
		theirs.put(
			`issues/${name}`,
			text.replace(/^uid: .*$/m, 'uid: "01a2b700-0000-7000-8000-0000000000f1"'),
		);
		for (const folder of ["executions", "controls"]) {
			for (const file of readdirSync(at(folder))) {
				if (files === "removed") rmSync(at(folder, file));
				else renameSync(at(folder, file), at(folder, file.replace("ATL-43", "ATL-93")));
			}
		}
		theirs.pull();
		return {
			...t,
			toStart: async () => {
				const list = ["control", "list", "--runner", "herdr"];
				const { runner } = data(await t.run<ControlList>(...list));
				return runner?.to_start.map((one) => `${one.control.issue.id} ${one.dispatch_key}`);
			},
		};
	}

	it("gives no attempt and no control of the new one an ID that was given here", async () => {
		const t = await renumbered("removed");
		const start = ["execution", "start", "ATL-43", "--runner", "herdr", "--controls", "retry"];
		const other = data(await t.as<ExecutionStart>("agent-3", ...start));
		expect(other.execution.id).toBe("ATL-43-e2");
		const retry = await t.as<ControlCreate>("dana", "execution", "retry", "ATL-43-e2");
		expect(data(retry).control.id).toBe("ATL-43-e2-c1");
		data(await t.as("agent-3", "control", "ack", "ATL-43-e2-c1", "--accept"));
		await t.release("agent-3");
		const again = ["execution", "start", "ATL-43", "--dispatch-key", "ATL-43-e2-c1"];
		expect(data(await t.as<ExecutionStart>("agent-3", ...again)).change).toBe("started");
		// The first issue's retry still waits.
		expect(await t.toStart()).toStrictEqual([`ATL-93 ${E1}-c1`]);
	});

	it.each(["removed", "renamed"] as const)(
		"the first one's retry is started once, with the key its runner was given (its files %s)",
		async (files) => {
			const t = await renumbered(files);
			expect(await t.toStart()).toStrictEqual([`ATL-93 ${E1}-c1`]);
			const start = ["execution", "start", "ATL-93", "--dispatch-key", `${E1}-c1`];
			const started = data(await t.as<ExecutionStart>("agent-2", ...start));
			expect(started).toMatchObject({ change: "started", issue: { id: "ATL-93" } });
			expect(await t.toStart()).toStrictEqual([]);
			await t.release("agent-2", "ATL-93");
			const id = started.execution.id;
			rmSync(join(t.folder, `${id}.md`));
			expect(data(await t.as<ExecutionStart>("agent-2", ...start))).toMatchObject({
				dispatched: true,
				execution: { id },
			});
			expect(await t.toStart()).toStrictEqual([]);
		},
	);
});

describe("a key that comes with a pull", () => {
	it("still names the pulled attempt, which never becomes this computer's own", async () => {
		const t = await setup();
		data(await t.start("agent-1", "--runner", "herdr"));
		const theirs = shareWith(t.m, t.atlas);
		const own = theirs.read(FILE);
		const of = { project: keyOf(own, "project_uid"), issue: keyOf(own, "issue_uid") };
		const text = attemptFile("ATL-43-e2", of, "revoked", 8);
		theirs.put(
			"executions/ATL-43-e2.md",
			text.replace(/^started_at/m, 'dispatch_key: "job-2"\nstarted_at'),
		);
		theirs.pull();
		const again = await t.as<ExecutionStart>(
			"agent-2",
			"execution",
			"start",
			"ATL-9",
			"--dispatch-key",
			"job-2",
		);
		expect(data(again)).toMatchObject({ dispatched: true, execution: { id: "ATL-43-e2" } });
		const { runner } = data(await t.run<ControlList>("control", "list", "--runner", "herdr"));
		expect(runner?.to_stop).toStrictEqual([]);
	});
});
