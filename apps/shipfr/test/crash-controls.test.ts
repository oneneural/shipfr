import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { ControlList, Envelope } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { diedAt } from "./crash-point.ts";
import { machine, type Run } from "./harness.ts";
import { startService, until } from "./service-harness.ts";

// SHIP-749: a real `shipfr` process killed at any step of a control, of its answer, or of the start a retry's key opens.
// Each is on record exactly when its file is in place, whether the next write settles it or a service's start does.

type M = ReturnType<typeof machine>;

const entry = fileURLToPath(new URL("./crash-entry.ts", import.meta.url));
const E1 = "ATL-43-e1";
const C1 = "ATL-43-e1-c1";
const RUNNER = ["--runner", "herdr", "--controls", "cancel,retry"];

/** `shipfr <args>` in a process of its own, killed at `point`. */
function killed(m: M, cwd: string, args: readonly string[], point: string): void {
	const died = spawnSync(process.execPath, [entry, ...args], {
		cwd,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: m.home,
			SHIPFR_HOME: m.data,
			NO_COLOR: "1",
			SHIPFR_TEST_CRASH: point,
		}),
		encoding: "utf8",
		timeout: 30_000,
	});
	expect(
		diedAt(
			{ code: died.status, signal: died.signal, stderr: died.stderr },
			point,
			process.platform,
		),
		died.stderr,
	).toBe(true);
}

function ok(run: Run): Run {
	expect(run.code, `${run.stdout}\n${run.stderr}`).toBe(0);
	return run;
}

/** What is on record, and how many journal entries are left. */
function record(m: M): { controls: string[]; answers: string[]; writes: number } {
	const db = new DatabaseSync(join(m.data, "runtime.sqlite"), { readOnly: true });
	try {
		const { n } = db.prepare("SELECT count(*) AS n FROM writes").get() as { n: number };
		return {
			controls: db
				.prepare(
					`SELECT c.id, c.kind, c.actor, (SELECT e.id FROM execution_starts s JOIN executions e ON e.uid = s.uid
						WHERE s.retry_uid = c.uid) AS started_as FROM controls c ORDER BY c.id`,
				)
				.all()
				.map((row) => `${row.id} ${row.kind} ${row.actor} ${row.started_as}`),
			answers: db
				.prepare("SELECT control_id, outcome, actor FROM control_answers ORDER BY control_id")
				.all()
				.map((row) => `${row.control_id} ${row.outcome} ${row.actor}`),
			writes: Number(n),
		};
	} finally {
		db.close();
	}
}

async function setup() {
	const m = machine();
	const atlas = m.project("atlas");
	const run = async (...args: string[]) => ok(await m.runNow([...args, "--json"], atlas));
	await run("project", "add");
	await run("issue", "claim", "ATL-43", "--start", ...RUNNER, "--actor", "agent-1");
	const settle = {
		"the next write": async () => {
			await run("issue", "comment", "ATL-9", "Hello", "--actor", "lee");
		},
		"a service's start": async () => {
			await startService(m);
			await until(() => record(m).writes === 0);
		},
	};
	const file = (id: string): string => join(atlas, ".shipfr", "controls", `${id}.md`);
	return {
		m,
		atlas,
		run,
		file,
		settle: (by: keyof typeof settle) => settle[by](),
		groups: async () => {
			const listed = JSON.parse(
				(await run("control", "list", "--runner", "herdr")).stdout,
			) as Envelope<ControlList>;
			if (!listed.ok || listed.data.runner === undefined) throw new Error("no runner groups");
			return {
				answer: listed.data.runner.to_answer.map((one) => one.id),
				start: listed.data.runner.to_start.map((one) => one.control.id),
			};
		},
	};
}

const BY = ["the next write", "a service's start"] as const;
const POINTS = [
	["journaled", false],
	["renamed", true],
	["receipt", true],
] as const;

// A retry, not a cancel: settling a killed write ends every claim, and a cancel of an attempt that ended is over.
describe.each(BY)("killed mid-way, settled by %s:", (by) => {
	it.each(POINTS)("a retry at %s", async (point, landed) => {
		const { m, atlas, settle, file, groups } = await setup();
		killed(m, atlas, ["execution", "retry", E1, "--actor", "dana"], point);
		expect(record(m)).toMatchObject({ controls: [], writes: 1 });
		await settle(by);
		expect(existsSync(file(C1))).toBe(landed);
		expect(record(m)).toStrictEqual({
			controls: landed ? [`${C1} retry dana null`] : [],
			answers: [],
			writes: 0,
		});
		// A file taken away then is missed only when it was there.
		rmSync(file(C1), { force: true });
		expect((await groups()).answer).toStrictEqual(landed ? [C1] : []);
	});

	it.each(POINTS)("a refusal at %s", async (point, landed) => {
		const { m, atlas, run, settle, file, groups } = await setup();
		await run("execution", "retry", E1, "--actor", "dana");
		killed(
			m,
			atlas,
			["control", "ack", C1, "--refuse", "--reason", "Nearly done", "--actor", "agent-1"],
			point,
		);
		expect(record(m)).toMatchObject({ answers: [], writes: 1 });
		await settle(by);
		expect(record(m)).toMatchObject({
			answers: landed ? [`${C1} refused agent-1`] : [],
			writes: 0,
		});
		rmSync(file(`${C1}-ack`), { force: true });
		expect((await groups()).answer).toStrictEqual(landed ? [] : [C1]);
	});
});

describe("the start a retry's key opens, killed", () => {
	it.each([
		// The claim and the attempt's row are there, and no file: nothing runs, so the retry is still offered.
		["claimed", false],
		["journaled", false],
		["renamed", true],
		["receipt", true],
	] as const)("at %s", async (point, landed) => {
		const { m, atlas, run, settle, groups } = await setup();
		await run("execution", "retry", E1, "--actor", "dana");
		await run("control", "ack", C1, "--accept", "--actor", "agent-1");
		await run("issue", "release", "ATL-43", "--actor", "agent-1");
		const start = ["issue", "claim", "ATL-43", "--start", ...RUNNER, "--dispatch-key", C1];
		killed(m, atlas, [...start, "--actor", "agent-2"], point);
		await settle("the next write");
		expect(record(m)).toMatchObject({
			controls: [`${C1} retry dana ${landed ? "ATL-43-e2" : "null"}`],
			writes: 0,
		});
		const file = join(atlas, ".shipfr", "executions", "ATL-43-e2.md");
		expect(existsSync(file)).toBe(landed);
		expect((await groups()).start).toStrictEqual(landed ? [] : [C1]);
		rmSync(file, { force: true });
		expect((await groups()).start).toStrictEqual(landed ? [] : [C1]);
	});
});
