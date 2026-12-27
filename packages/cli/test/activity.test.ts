import type {
	ActivityEntry,
	ActivityList,
	McpControl,
	Outcome,
	ServiceControl,
	ShipfrApi,
	WorkflowState,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { runCli } from "../src/index.ts";

// SHIP-314.3, ADR 0024: `shipfr activity`, attributed changes from the activity log, newest first.

const CWD = "/home/dana/dev/atlas";
const PROJECT = {
	uid: "019b3fa1-2ce8-7000-8000-000000000001",
	key: "ATL",
	name: "Atlas",
	path: CWD,
	state: "ok",
} as const;

const unused = async (): Promise<Outcome<never>> => ({
	ok: false,
	error: { code: "internal", message: "unused" },
});

function entry(cursor: string, overrides: Partial<ActivityEntry>): ActivityEntry {
	return {
		cursor,
		at: "2026-12-06T10:15:00Z",
		kind: "issue.edited",
		origin: "shipfr",
		project: { uid: PROJECT.uid, key: "ATL" },
		actor: "dana",
		agent: null,
		via: null,
		issue: { uid: "u1", id: "ATL-1", title: "Plan the trip" },
		document: null,
		comment: null,
		git_link: null,
		review: null,
		evidence: null,
		execution: null,
		fields: ["title"],
		move: null,
		allow_secret: false as boolean,
		...overrides,
	};
}

/** The project's own workflow, whose labels differ from the presets'. */
function state(slug: string, label: string, order: number): WorkflowState {
	return { slug, label, category: "unstarted", order, next: "any", requires: [] };
}
const STATES: readonly WorkflowState[] = [
	state("todo", "Up Next", 1),
	state("in_progress", "Doing", 2),
];

const LIST: ActivityList = {
	scope: "project",
	project: PROJECT,
	projects: [],
	entries: [
		entry("7", {
			kind: "issue.moved",
			actor: "ship-cl",
			agent: "claude-1",
			fields: ["status"],
			move: { from: "todo", to: "in_progress", override: null },
		}),
		entry("6", { via: "web", allow_secret: true }),
		entry("5", {
			kind: "document.saved",
			issue: null,
			fields: null,
			document: { path: "docs/a.md", mount: "docs", previous_path: null },
		}),
		entry("4", { kind: "issue.edited", origin: "external", actor: null, fields: null }),
		entry("3", {
			kind: "execution.ended",
			fields: null,
			execution: { id: "ATL-1-e1", outcome: "submitted" },
		}),
	],
	workflow_states: { [PROJECT.uid]: STATES },
	next_cursor: "3",
	retention: { days: 90, entries: 100_000, recording: true, kinds: null },
};

function recording(outcome: Outcome<unknown>) {
	const calls: [string, unknown][] = [];
	const api = new Proxy({} as ShipfrApi, {
		get: (_target, name) => async (input: unknown) => {
			calls.push([String(name), input]);
			return outcome;
		},
	});
	return { api, calls };
}

async function run(argv: string[], api: ShipfrApi) {
	let stdout = "";
	let stderr = "";
	const code = await runCli({
		argv,
		cwd: CWD,
		env: { HOME: "/home/dana", TZ: "UTC" },
		stdin: { isTTY: false, readAll: async () => new Uint8Array() },
		writeFile: async (path: string) => path,
		writeNewFile: async (path: string) => path,
		exportArchive: async () => ({
			ok: false,
			error: { code: "internal", message: "export archive is not used here." },
		}),
		exportSite: async () => ({
			ok: false,
			error: { code: "internal", message: "export site is not used here." },
		}),
		writeBackup: async () => ({
			ok: false,
			error: { code: "internal", message: "backup --output is not used here." },
		}),
		restoreBackupInto: async () => ({
			ok: false,
			error: { code: "internal", message: "restore is not used here." },
		}),
		trustBackupKey: async () => ({
			ok: false,
			error: { code: "internal", message: "trust is not used here." },
		}),
		checkProject: async () => ({
			ok: false,
			error: { code: "internal", message: "project check is not used here." },
		}),
		readFile: async () => new Uint8Array(),
		stdout: { write: (t: string) => (stdout += t), isTTY: false },
		stderr: { write: (t: string) => (stderr += t), isTTY: false },
		api,
		service: {} as ServiceControl,
		mcp: { serve: unused, setup: unused, doctor: unused } satisfies McpControl,
		browser: { open: async () => true },
		holders: { tokenFor: unused, existingToken: unused },
		version: "1.2.3",
	});
	return { code, stdout, stderr };
}

describe("shipfr activity", () => {
	it("asks for the project's activity with its filters and page, and prints when, who and what", async () => {
		const { api, calls } = recording({ ok: true, value: LIST, warnings: [] });
		const done = await run(
			[
				"activity",
				"--actor",
				"ship-cl",
				"--kind",
				"issue.moved,comment.added",
				"--kind",
				"document.saved",
				"--limit",
				"5",
				"--cursor",
				"9",
			],
			api,
		);
		expect(done.code).toBe(0);
		expect(calls).toStrictEqual([
			[
				"listActivity",
				{
					scope: { cwd: CWD },
					actor: "ship-cl",
					kind: ["issue.moved", "comment.added", "document.saved"],
					limit: 5,
					cursor: "9",
				},
			],
		]);
		expect(done.stdout).toBe(
			[
				"ATL  Atlas  ~/dev/atlas",
				"",
				"WHEN              WHO                 WHAT",
				"2026-12-06 10:15  ship-cl (claude-1)  moved ATL-1 from Up Next to Doing  Plan the trip",
				"2026-12-06 10:15  dana                edited ATL-1 (title)  Plan the trip  via web  (secret allowed)",
				"2026-12-06 10:15  dana                saved docs/a.md",
				"2026-12-06 10:15  outside ShipFR      changed ATL-1  Plan the trip",
				"2026-12-06 10:15  dana                ended ATL-1-e1 (submitted) on ATL-1  Plan the trip",
				"5 shown. For the next page, run the same command with --cursor 3",
				"",
			].join("\n"),
		);
	});

	it("lists every project with --all, naming each entry's project, and gives the same entries as JSON", async () => {
		const workspace: ActivityList = {
			...LIST,
			scope: "workspace",
			project: null,
			projects: [PROJECT],
		};
		const { api, calls } = recording({ ok: true, value: workspace, warnings: [] });
		const text = await run(["activity", "--all"], api);
		expect(calls[0]?.[1]).toStrictEqual({ scope: { cwd: CWD }, all: true });
		expect(text.stdout.split("\n").slice(0, 4)).toStrictEqual([
			"Activity in every project",
			"",
			"WHEN              PROJECT  WHO                 WHAT",
			"2026-12-06 10:15  ATL      ship-cl (claude-1)  moved ATL-1 from Up Next to Doing  Plan the trip",
		]);
		const json = await run(["activity", "--all", "--json"], api);
		const envelope = JSON.parse(json.stdout) as { ok: boolean; command: string; data: unknown };
		expect(envelope).toMatchObject({ ok: true, command: "activity", data: workspace });
	});

	it("names a move's statuses by the presets when the project's workflow gives none, else by slug (SHIP-314.4)", async () => {
		const moves: ActivityList = {
			...LIST,
			entries: [
				entry("3", {
					kind: "issue.moved",
					fields: ["status", "assignee", "labels"],
					move: { from: "todo", to: "in_progress", override: null },
				}),
				entry("2", {
					kind: "issue.moved",
					fields: ["status"],
					move: { from: null, to: "parked", override: null },
				}),
			],
			// An invalid or unreadable workflow lists no states.
			workflow_states: { [PROJECT.uid]: [] },
			next_cursor: null,
		};
		const { api } = recording({ ok: true, value: moves, warnings: [] });
		const done = await run(["activity"], api);
		expect(done.stdout.split("\n").slice(3, 5)).toStrictEqual([
			"2026-12-06 10:15  dana  moved ATL-1 from To Do to In Progress (and assignee, labels)  Plan the trip",
			"2026-12-06 10:15  dana  moved ATL-1 from no status to parked  Plan the trip",
		]);
	});

	it("says a move was by override, with its reason and review (SHIP-329.5)", async () => {
		const overridden: ActivityList = {
			...LIST,
			entries: [
				entry("3", {
					kind: "issue.moved",
					fields: ["status"],
					move: {
						from: "review",
						to: "done",
						override: { reason: "Checked by hand.", review: "ATL-1-r3" },
					},
				}),
			],
			workflow_states: { [PROJECT.uid]: [] },
			next_cursor: null,
		};
		const { api } = recording({ ok: true, value: overridden, warnings: [] });
		const done = await run(["activity"], api);
		expect(done.stdout.split("\n")[3]).toBe(
			"2026-12-06 10:15  dana  moved ATL-1 from Review to Done by override: Checked by hand. (ATL-1-r3)  Plan the trip",
		);
	});

	it("says when nothing matches, and how long activity is kept", async () => {
		const { api } = recording({
			ok: true,
			value: { ...LIST, entries: [], next_cursor: null },
			warnings: [],
		});
		const done = await run(["activity"], api);
		expect(done.stdout).toBe(
			"ATL  Atlas  ~/dev/atlas\n\nNo activity matches.\nKept 90 days, at most 100,000 entries, on this machine.\n",
		);
	});

	it("refuses a limit that isn't a whole number before asking", async () => {
		const { api, calls } = recording({ ok: true, value: LIST, warnings: [] });
		const done = await run(["activity", "--limit", "many"], api);
		expect(done.code).toBe(2);
		expect(calls).toStrictEqual([]);
	});
});
