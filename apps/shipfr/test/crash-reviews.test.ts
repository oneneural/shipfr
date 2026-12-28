import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { IssueShow } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { diedAt } from "./crash-point.ts";
import { machine, type Run, success } from "./harness.ts";
import { reviewed } from "./pulled-reviews.ts";
import { startService, until } from "./service-harness.ts";

// SHIP-710: a real `shipfr` process killed at any step of a review or a reopen. The decision is on record exactly when its
// file is in place, whether the next write settles it or a service's start does.

type M = ReturnType<typeof machine>;

const entry = fileURLToPath(new URL("./crash-entry.ts", import.meta.url));

/** `shipfr <args>` in a process of its own, at a terminal answering yes, killed at `crash` when given. */
function person(m: M, cwd: string, args: readonly string[], crash?: Record<string, string>) {
	const run = spawnSync(process.execPath, [entry, ...args], {
		cwd,
		env: childEnv({
			PATH: process.env.PATH ?? "",
			HOME: m.home,
			SHIPFR_HOME: m.data,
			SHIPFR_ACTOR: "dana",
			NO_COLOR: "1",
			SHIPFR_TEST_TTY: "1",
			...crash,
		}),
		input: "yes\n",
		encoding: "utf8",
		timeout: 30_000,
	});
	return { code: run.status ?? -1, signal: run.signal, stdout: run.stdout, stderr: run.stderr };
}

function killed(m: M, cwd: string, args: readonly string[], point: string, file = 1): void {
	const died = person(m, cwd, args, {
		SHIPFR_TEST_CRASH: point,
		SHIPFR_TEST_CRASH_FILE: String(file),
	});
	expect(diedAt(died, point, process.platform), JSON.stringify(died)).toBe(true);
}

function ok(run: Run): Run {
	expect(run.code, `${run.stdout}\n${run.stderr}`).toBe(0);
	return run;
}

/** The decisions on record, and how many journal entries are left. */
function record(m: M): { decisions: string[]; writes: number } {
	const db = new DatabaseSync(join(m.data, "runtime.sqlite"), { readOnly: true });
	try {
		const rows = db.prepare("SELECT id, decision, actor FROM decisions ORDER BY id").all();
		const { n } = db.prepare("SELECT count(*) AS n FROM writes").get() as { n: number };
		return {
			decisions: rows.map((row) => `${row.id} ${row.decision} ${row.actor}`),
			writes: Number(n),
		};
	} finally {
		db.close();
	}
}

async function setup() {
	const m = machine();
	const atlas = m.project("atlas");
	await reviewed(m, atlas);
	const settle = {
		"the next write": async () => {
			ok(await m.runNow(["issue", "comment", "ATL-9", "Hello", "--actor", "lee", "--json"], atlas));
		},
		"a service's start": async () => {
			await startService(m);
			await until(() => record(m).writes === 0);
		},
	};
	return {
		m,
		atlas,
		settle: (by: keyof typeof settle) => settle[by](),
		there: (n: number) => existsSync(join(atlas, ".shipfr", "reviews", `ATL-41-r${n}.md`)),
	};
}

const BY = ["the next write", "a service's start"] as const;

describe.each(BY)("a review killed mid-way, settled by %s", (by) => {
	it.each([
		["journaled", false],
		["temp", false],
		["renamed", true],
		["receipt", true],
	] as const)("at %s", async (point, landed) => {
		const { m, atlas, settle, there } = await setup();
		killed(m, atlas, ["issue", "request-changes", "ATL-41", "--reason", "Not this"], point);
		expect(record(m).writes).toBe(1);
		await settle(by);
		expect(there(1)).toBe(landed);
		const on = landed ? ["ATL-41-r1 changes_requested dana"] : [];
		expect(record(m)).toStrictEqual({ decisions: on, writes: 0 });

		// A file taken away then is missed only when it was there.
		rmSync(join(atlas, ".shipfr", "reviews", "ATL-41-r1.md"), { force: true });
		const shown = success<IssueShow>(await m.runNow(["issue", "show", "ATL-41", "--json"], atlas))
			.data.reviews;
		expect(shown?.state).toBe(landed ? "changes_requested" : "unreviewed");
		expect(shown?.missing?.map((one) => one.id) ?? []).toStrictEqual(landed ? ["ATL-41-r1"] : []);
	});
});

describe.each(BY)("a reopen killed mid-way, settled by %s", (by) => {
	it.each([
		// The review is linked first, then the issue file is replaced: only then has the reopen happened.
		["renamed", false],
		["receipt", true],
	] as const)("at %s", async (point, landed) => {
		const { m, atlas, settle, there } = await setup();
		ok(person(m, atlas, ["issue", "approve", "ATL-41"]));
		const move = (to: string) => ["issue", "move", "ATL-41", "--to", to];
		ok(person(m, atlas, [...move("done"), "--override", "--reason", "Shipped by hand"]));
		expect(record(m).decisions).toStrictEqual(["ATL-41-r1 approved dana"]);
		killed(m, atlas, move("in_progress"), point);
		await settle(by);
		expect(there(3)).toBe(landed);
		expect(record(m)).toStrictEqual({
			decisions: ["ATL-41-r1 approved dana", ...(landed ? ["ATL-41-r3 reopened dana"] : [])],
			writes: 0,
		});
	});
});
