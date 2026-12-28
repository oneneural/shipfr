import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { Envelope, ExecutionStart, NextIssue } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { diedAt } from "./crash-point.ts";
import { machine } from "./harness.ts";
import { startService, until } from "./service-harness.ts";

// SHIP-751: a real `shipfr execution start` killed at any step. The attempt's key is used exactly when its file is in
// place, whether the next write settles it or a service's start does; a start killed before that is finished by its
// holder's resend, and none opens a second attempt.

type M = ReturnType<typeof machine>;

const entry = fileURLToPath(new URL("./crash-entry.ts", import.meta.url));
const E1 = "ATL-43-e1";
const START = [
	...["--runner", "herdr", "--runner-instance", "pane-1", "--controls", "cancel"],
	...["--dispatch-key", "job-1"],
];

/** Each attempt with what is recorded of its start, and how many journal entries are left. */
function record(m: M): { starts: string[]; writes: number } {
	const db = new DatabaseSync(join(m.data, "runtime.sqlite"), { readOnly: true });
	try {
		const { n } = db.prepare("SELECT count(*) AS n FROM writes").get() as { n: number };
		return {
			starts: db
				.prepare(
					`SELECT e.id, s.actor, s.runner, s.runner_instance, s.runner_controls, s.dispatch_key
						FROM executions e LEFT JOIN execution_starts s ON s.uid = e.uid ORDER BY e.id`,
				)
				.all()
				.map((row) => Object.values(row).join(" ")),
			writes: Number(n),
		};
	} finally {
		db.close();
	}
}

async function killed(point: string) {
	const m = machine();
	const atlas = m.project("atlas");
	const run = async <T>(...args: string[]): Promise<T> => {
		const ran = await m.runNow([...args, "--json"], atlas);
		const envelope = JSON.parse(ran.stdout || ran.stderr) as Envelope<T>;
		if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
		return envelope.data;
	};
	await run("project", "add");
	const died = spawnSync(
		process.execPath,
		[entry, "execution", "start", "ATL-43", ...START, "--actor", "agent-1"],
		{
			cwd: atlas,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
				SHIPFR_TEST_CRASH: point,
			}),
			encoding: "utf8",
			timeout: 30_000,
		},
	);
	expect(
		diedAt(
			{ code: died.status, signal: died.signal, stderr: died.stderr },
			point,
			process.platform,
		),
		died.stderr,
	).toBe(true);
	const folder = join(atlas, ".shipfr", "executions");
	return {
		m,
		atlas,
		run,
		file: join(folder, `${E1}.md`),
		names: () => (existsSync(folder) ? readdirSync(folder).filter((n) => n.endsWith(".md")) : []),
	};
}

const POINTS = [
	["claimed", false],
	["journaled", false],
	["renamed", true],
	["receipt", true],
] as const;
const RECORDED = `${E1} agent-1 herdr pane-1 cancel job-1`;

describe.each(["the next write", "a service's start"] as const)("settled by %s:", (by) => {
	it.each(POINTS)("a start killed at %s", async (point, landed) => {
		const t = await killed(point);
		if (by === "the next write") {
			await t.run("issue", "comment", "ATL-9", "Hello", "--actor", "lee");
		} else {
			await startService(t.m);
			await until(() => record(t.m).writes === 0);
		}
		expect(existsSync(t.file)).toBe(landed);
		const { starts, writes } = record(t.m);
		expect(writes).toBe(0);
		expect(starts.map((one) => one.trim())).toStrictEqual([landed ? RECORDED : E1]);
		// A key counts without its file exactly when that file was there.
		rmSync(t.file, { force: true });
		const again = await t
			.run<ExecutionStart>(...["execution", "start", "ATL-43", ...START, "--actor", "agent-2"])
			.catch((error: unknown) => String(error));
		if (landed) {
			expect(again).toMatchObject({ dispatched: true, execution: { id: E1, missing: "missing" } });
			expect(t.names()).toStrictEqual([]);
		}
	});
});

describe("the same start sent again by its holder, right after the kill", () => {
	it.each([
		["claimed", E1],
		// Settling the write ends the claim it was made under, so the attempt is the next one.
		["journaled", "ATL-43-e2"],
		["renamed", E1],
		["receipt", E1],
	] as const)("at %s, gives one attempt with its runner and key", async (point, id) => {
		const t = await killed(point);
		const next = ["issue", "next", "--claim", "--start", ...START, "--actor", "agent-1"];
		const { execution } = await t.run<NextIssue>(...next);
		expect(execution?.execution).toMatchObject({
			id,
			runner: { name: "herdr", instance: "pane-1", controls: ["cancel"] },
			dispatch_key: "job-1",
		});
		expect(t.names()).toStrictEqual([`${id}.md`]);
		await t.run("issue", "comment", "ATL-9", "Hello", "--actor", "lee");
		const { starts, writes } = record(t.m);
		expect(writes).toBe(0);
		expect(starts.filter((one) => one.endsWith("job-1"))).toStrictEqual([RECORDED.replace(E1, id)]);
	});
});
