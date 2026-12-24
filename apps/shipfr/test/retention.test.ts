import { spawn } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
	ActivityList,
	DEFAULT_RETENTION,
	ProjectPrune,
	SettingsSet,
	SettingsShow,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { spawns } from "../../../test/timeouts.ts";
import { diedAt } from "./crash-point.ts";
import { failed, machine, type Run, success } from "./harness.ts";

// SHIP-346.8, ADR 0033: retention a person chooses in config.json's `retention`. Activity follows it; `shipfr prune`
// lists, then removes, evidence and finished executions of done or canceled issues, each only at the digest it
// listed, journaled so a killed run settles; `transcripts: refuse` keeps paths outside the project out of records.

type M = ReturnType<typeof machine>;

const entry = fileURLToPath(new URL("./crash-entry.ts", import.meta.url));
const EVIDENCE = [".shipfr", "evidence"];
const EV = "ATL-43-ev1.md";
const ATL_43 = ".shipfr/issues/ATL-43-show-trip-dates-in-the-header.md";
const PROJECT_UID = "019b3fa1-2ce8-7000-8000-000000000001";

async function atlas() {
	const m = machine();
	const project = m.project("atlas");
	expect((await m.run(["project", "add"], project)).code).toBe(0);
	return { m, project };
}

async function set(m: M, project: string, name: string, value: string): Promise<SettingsSet> {
	return success<SettingsSet>(await m.run(["settings", "set", name, value, "--json"], project))
		.data;
}

/**
 * ATL-43 with a criterion and an evidence record made months ago (its `created_at` set back by hand), then done; and
 * ATL-41 (done) with an execution that ended then.
 */
async function prunable(m: M, project: string): Promise<{ evidence: string; execution: string }> {
	const issue = join(project, ATL_43);
	writeFileSync(
		issue,
		`${readFileSync(issue, "utf8")}\n## Acceptance criteria\n\n- [x] AC-1 The header shows the trip's dates.\n`,
	);
	const recorded = await m.run(
		[
			"issue",
			"evidence",
			"ATL-43",
			"--ac",
			"AC-1",
			"--passed",
			"--source",
			"pnpm test",
			"--actor",
			"ci",
		],
		project,
	);
	expect(recorded.code, recorded.stderr + recorded.stdout).toBe(0);
	const evidence = join(project, ...EVIDENCE, EV);
	writeFileSync(
		evidence,
		readFileSync(evidence, "utf8").replace(
			/created_at: "[^"]+"/,
			'created_at: "2026-06-01T09:00:00Z"',
		),
	);
	expect((await m.run(["issue", "move", "ATL-43", "--to", "done"], project)).code).toBe(0);
	mkdirSync(join(project, ".shipfr", "executions"));
	const execution = join(project, ".shipfr", "executions", "ATL-41-e1.md");
	writeFileSync(
		execution,
		[
			"---",
			"schema_version: 1",
			'uid: "019b3fa1-2ce8-7000-8000-000000000411"',
			'id: "ATL-41-e1"',
			`project_uid: "${PROJECT_UID}"`,
			'issue_uid: "019b3fa1-2ce8-7000-8000-000000000041"',
			'agent: "ship-cl"',
			'actor: "dana"',
			'via: "mcp claude-code"',
			'session: "019b3fa1-2ce8-7000-8000-000000000a03"',
			"generation: 1",
			'started_at: "2026-06-01T10:00:00Z"',
			'ended_at: "2026-06-02T10:00:00Z"',
			"outcome: released",
			"---",
			"",
			"## Progress 1",
			"",
			"- At: 2026-06-01T10:30:00Z",
			"",
			"Planned the trip page.",
			"",
			"## Ended",
			"",
			"- At: 2026-06-02T10:00:00Z",
			"- Reason: released",
			"",
		].join("\n"),
	);
	return { evidence, execution };
}

/** Runs `shipfr` from crash-entry.ts in its own process, killed at `crash` (crash-entry.ts names the points). */
function killedAt(
	m: M,
	args: readonly string[],
	cwd: string,
	crash: string,
): Promise<Run & { signal: NodeJS.Signals | null }> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [entry, ...args], {
			cwd,
			env: childEnv({
				PATH: process.env.PATH,
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
				SHIPFR_TEST_CRASH: crash,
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
		child.once("error", reject);
		// On close, not exit: the line a killed process ends with may still be in the pipe at its exit.
		child.once("close", (code, signal) => resolve({ code: code ?? -1, signal, stdout, stderr }));
	});
}

const evidenceNames = (project: string): string[] => readdirSync(join(project, ...EVIDENCE)).sort();

describe("retention settings (AC-1)", () => {
	it("sets, shows and unsets each retention setting, keeping every other key", async () => {
		const { m, project } = await atlas();
		const shown = success<SettingsShow>(await m.run(["settings", "show", "--json"], project));
		expect(shown.data.settings.retention).toStrictEqual({
			activity_days: 90,
			activity_entries: 100_000,
			activity_kinds: null,
			evidence_days: null,
			executions_days: null,
			transcripts: "keep",
		} satisfies typeof DEFAULT_RETENTION);
		expect(
			shown.data.entries.map((e) => e.name).filter((n) => n.startsWith("retention.")),
		).toStrictEqual([
			"retention.activity_days",
			"retention.activity_entries",
			"retention.activity_kinds",
			"retention.evidence_days",
			"retention.executions_days",
			"retention.transcripts",
		]);
		const registry = m.registry() as Record<string, unknown>;
		writeFileSync(m.registryPath, JSON.stringify({ ...registry, retention: { later: 1 } }));

		await set(m, project, "retention.activity_days", "30");
		await set(m, project, "retention.activity_kinds", "issue.moved,issue.created");
		await set(m, project, "retention.evidence_days", "400");
		const refuse = await set(m, project, "retention.transcripts", "refuse");
		expect(refuse.settings.retention).toMatchObject({
			activity_days: 30,
			activity_kinds: ["issue.created", "issue.moved"],
			evidence_days: 400,
			transcripts: "refuse",
		});
		expect(m.registry()).toMatchObject({
			retention: {
				later: 1,
				activity_days: 30,
				activity_kinds: ["issue.created", "issue.moved"],
				evidence_days: 400,
				transcripts: "refuse",
			},
		});
		const human = await m.run(["settings", "show"], project);
		expect(human.stdout).toContain("retention.activity_kinds");
		expect(human.stdout).toContain("issue.created, issue.moved");
		for (const name of [
			"retention.activity_days",
			"retention.activity_kinds",
			"retention.evidence_days",
			"retention.transcripts",
		]) {
			expect((await m.run(["settings", "unset", name, "--json"], project)).code).toBe(0);
		}
		expect(m.registry()).toMatchObject({ retention: { later: 1 } });
		expect((m.registry() as { retention: object }).retention).toStrictEqual({ later: 1 });
	});

	it("records nothing while activity is off, and only the chosen kinds, saying so in every answer", async () => {
		const { m, project } = await atlas();
		await set(m, project, "retention.activity_days", "0");
		await m.run(["issue", "edit", "ATL-43", "--title", "Show the dates"], project);
		const off = success<ActivityList>(await m.run(["activity", "--json"], project)).data;
		expect(off.retention).toStrictEqual({
			days: 0,
			entries: 100_000,
			recording: false,
			kinds: null,
		});
		expect(off.entries.map((e) => e.kind)).toStrictEqual(["project.added"]);
		expect((await m.run(["activity"], project)).stdout).toContain(
			"Activity is off on this machine",
		);

		expect((await m.run(["settings", "unset", "retention.activity_days"], project)).code).toBe(0);
		await set(m, project, "retention.activity_kinds", "issue.moved");
		await m.run(["issue", "edit", "ATL-43", "--title", "Show the trip dates"], project);
		await m.run(["issue", "move", "ATL-43", "--to", "in_progress", "--actor", "dana"], project);
		const some = success<ActivityList>(await m.run(["activity", "--json"], project)).data;
		expect(some.retention).toStrictEqual({
			days: 90,
			entries: 100_000,
			recording: true,
			kinds: ["issue.moved"],
		});
		expect(some.entries.map((e) => e.kind)).toStrictEqual(["issue.moved", "project.added"]);
	});
});

describe("shipfr prune (AC-2)", () => {
	it("lists with --dry-run, writing nothing, then removes with --yes, one activity entry each", async () => {
		const { m, project } = await atlas();
		const { evidence, execution } = await prunable(m, project);
		const before = readFileSync(evidence);
		const listed = success<ProjectPrune>(
			await m.run(["prune", "--dry-run", "--older-than", "30", "--json"], project),
		).data;
		expect(
			listed.files.map(({ id, issue, reason, result }) => [id, issue.id, reason, result]),
		).toStrictEqual([
			["ATL-43-ev1", "ATL-43", "done", "listed"],
			["ATL-41-e1", "ATL-41", "done", "listed"],
		]);
		expect(readFileSync(evidence).equals(before)).toBe(true);
		const human = await m.run(["prune", "--dry-run", "--older-than", "30"], project);
		expect(human.stdout).toContain("2 files would go. Nothing was removed");

		// No terminal and no --yes: nothing goes.
		const unconfirmed = await m.run(["prune", "--older-than", "30"], project);
		expect(unconfirmed.code).toBe(2);
		expect(existsSync(evidence)).toBe(true);

		const removed = await m.run(
			["prune", "--yes", "--older-than", "30", "--actor", "dana"],
			project,
		);
		expect(removed.code, removed.stderr).toBe(0);
		expect(removed.stdout).toContain("Removed 2 of 2");
		expect(existsSync(evidence)).toBe(false);
		expect(existsSync(execution)).toBe(false);
		expect(evidenceNames(project)).toStrictEqual([]);
		const activity = success<ActivityList>(await m.run(["activity", "--json"], project)).data;
		expect(
			activity.entries.slice(0, 2).map(({ kind, actor, fields }) => [kind, actor, fields]),
		).toStrictEqual([
			["execution.removed", "dana", [".shipfr/executions/ATL-41-e1.md"]],
			["evidence.removed", "dana", [".shipfr/evidence/ATL-43-ev1.md"]],
		]);
		expect((await m.run(["activity"], project)).stdout).toContain("pruned");
		// ATL-43 stays done.
		expect(readFileSync(join(project, ATL_43), "utf8")).toContain("status: done");
	});

	it("takes the ages from the settings, and refuses when none is set", async () => {
		const { m, project } = await atlas();
		await prunable(m, project);
		const none = await m.run(["prune", "--dry-run", "--json"], project);
		expect(failed(none).error.code).toBe("invalid_input");
		await set(m, project, "retention.executions_days", "30");
		const listed = success<ProjectPrune>(
			await m.run(["prune", "--dry-run", "--json"], project),
		).data;
		expect(listed).toMatchObject({ evidence_days: null, executions_days: 30 });
		expect(listed.files.map(({ id }) => id)).toStrictEqual(["ATL-41-e1"]);
	});

	it("keeps a reopened issue's evidence until it is done again", async () => {
		const { m, project } = await atlas();
		const { evidence } = await prunable(m, project);
		const moved = await m.run(
			["issue", "move", "ATL-43", "--to", "in_progress", "--actor", "dana"],
			project,
		);
		expect(moved.code, moved.stderr).toBe(0);
		const reopened = success<ProjectPrune>(
			await m.run(["prune", "--dry-run", "--evidence", "--older-than", "30", "--json"], project),
		).data;
		expect(reopened.files).toStrictEqual([]);
		await m.run(["issue", "move", "ATL-43", "--to", "done", "--actor", "dana"], project);
		const done = success<ProjectPrune>(
			await m.run(["prune", "--yes", "--evidence", "--older-than", "30", "--json"], project),
		).data;
		expect(done.files.map(({ result }) => result)).toStrictEqual(["removed"]);
		expect(existsSync(evidence)).toBe(false);
	});
});

describe("a killed prune settles (AC-2)", spawns, () => {
	const args = ["prune", "--yes", "--evidence", "--older-than", "30"];

	it("rolls forward a removal killed after the move aside", async () => {
		const { m, project } = await atlas();
		await prunable(m, project);
		const killed = await killedAt(m, args, project, "renamed");
		expect(diedAt(killed, "renamed", process.platform), killed.stderr).toBe(true);
		expect(evidenceNames(project)).toHaveLength(1);
		expect(evidenceNames(project)[0]).toMatch(/^\.ATL-43-ev1\.md\..+\.tmp$/);
		// The next write to the project settles it.
		expect((await m.run(["issue", "edit", "ATL-9", "--title", "Write it"], project)).code).toBe(0);
		expect(evidenceNames(project)).toStrictEqual([]);
	});

	it("rolls back a removal killed before the move aside, and lists the file again", async () => {
		const { m, project } = await atlas();
		await prunable(m, project);
		const killed = await killedAt(m, args, project, "temp");
		expect(diedAt(killed, "temp", process.platform), killed.stderr).toBe(true);
		expect(evidenceNames(project)).toStrictEqual([EV]);
		const listed = success<ProjectPrune>(
			await m.run(["prune", "--dry-run", "--evidence", "--older-than", "30", "--json"], project),
		).data;
		expect(listed.files.map(({ id }) => id)).toStrictEqual(["ATL-43-ev1"]);
		expect((await m.run(args, project)).code).toBe(0);
		expect(evidenceNames(project)).toStrictEqual([]);
	});

	it("blocks a file restored beside its moved copy, until a prune that lists it now", async () => {
		const { m, project } = await atlas();
		await prunable(m, project);
		const killed = await killedAt(m, args, project, "renamed");
		expect(diedAt(killed, "renamed", process.platform), killed.stderr).toBe(true);
		const [temp] = evidenceNames(project);
		copyFileSync(join(project, ...EVIDENCE, temp ?? ""), join(project, ...EVIDENCE, EV));
		// Other writes go on, and both files stay.
		expect((await m.run(["issue", "edit", "ATL-9", "--title", "Write it"], project)).code).toBe(0);
		expect(evidenceNames(project)).toStrictEqual([temp, EV]);
		const removed = success<ProjectPrune>(await m.run([...args, "--json"], project)).data;
		expect(removed.files.map(({ result }) => result)).toStrictEqual(["removed"]);
		expect(evidenceNames(project)).toStrictEqual([]);
	});
});

describe("transcript references (AC-3)", () => {
	it("refuses a path outside the project under refuse, writing nothing, and keeps it under keep", async () => {
		const { m, project } = await atlas();
		const record = (artifact: string) =>
			m.run(
				[
					"issue",
					"evidence",
					"ATL-43",
					"--ac",
					"AC-1",
					"--passed",
					"--source",
					"pnpm test",
					"--actor",
					"ci",
					"--artifact",
					artifact,
					"--json",
				],
				project,
			);
		const issue = join(project, ATL_43);
		writeFileSync(
			issue,
			`${readFileSync(issue, "utf8")}\n## Acceptance criteria\n\n- [ ] AC-1 The header shows the trip's dates.\n`,
		);
		await set(m, project, "retention.transcripts", "refuse");
		const refused = await record("~/.claude/projects/atlas/session.jsonl");
		expect(failed(refused).error).toMatchObject({
			code: "retention.transcript_refused",
			details: { field: "artifact", index: 0 },
		});
		expect(refused.stdout).not.toContain(".claude");
		expect(existsSync(join(project, ...EVIDENCE))).toBe(false);
		expect((await m.run(["settings", "unset", "retention.transcripts"], project)).code).toBe(0);
		expect((await record("~/.claude/projects/atlas/session.jsonl")).code).toBe(0);
		expect(readFileSync(join(project, ...EVIDENCE, EV), "utf8")).toContain(
			"~/.claude/projects/atlas/session.jsonl",
		);
	});
});
