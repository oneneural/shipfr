import type {
	IssueCreate,
	IssueEdit,
	McpControl,
	Outcome,
	ServiceControl,
	ShipfrApi,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { runCli } from "../src/index.ts";

// SHIP-300.6: `issue create --input` and `issue edit --input`, a change as one JSON object, and `--dry-run`.

const CWD = "/home/dana/dev/atlas";
const scope = { cwd: CWD };
const encoder = new TextEncoder();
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

/** An API that records every call and answers each with `outcome`. */
function recording(
	outcome: Outcome<unknown> = { ok: false, error: { code: "internal", message: "stop" } },
) {
	const calls: [string, unknown][] = [];
	const api = new Proxy({} as ShipfrApi, {
		get: (_target, name) => async (input: unknown) => {
			calls.push([String(name), input]);
			return outcome;
		},
	});
	return { api, calls };
}

async function run(
	argv: string[],
	api: ShipfrApi,
	{
		stdin = new Uint8Array(),
		stdinTTY = false,
		files = {},
		env = {},
	}: {
		stdin?: Uint8Array;
		stdinTTY?: boolean;
		files?: Record<string, string | Uint8Array>;
		env?: Record<string, string>;
	} = {},
) {
	let stdout = "";
	let stderr = "";
	const code = await runCli({
		argv,
		cwd: CWD,
		env: { HOME: "/home/dana", TZ: "UTC", ...env },
		stdin: { isTTY: stdinTTY, readAll: async () => stdin },
		writeFile: async (path: string) => `${CWD}/${path}`,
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
		readFile: async (path: string) => {
			const file = files[path];
			if (file === undefined) throw new Error(`ENOENT: no such file or directory, open '${path}'`);
			return typeof file === "string" ? encoder.encode(file) : file;
		},
		stdout: { write: (t: string) => (stdout += t), isTTY: false },
		stderr: { write: (t: string) => (stderr += t), isTTY: false },
		api,
		service: {} as ServiceControl,
		mcp: { serve: unused, setup: unused, doctor: unused } satisfies McpControl,
		browser: { open: async () => true },
		holders: {
			tokenFor: async (actor: string) => ({
				ok: true,
				value: `tok_${actor}`.padEnd(43, "x"),
				warnings: [],
			}),
			existingToken: async (actor: string) => ({
				ok: true,
				value: `tok_${actor}`.padEnd(43, "x"),
				warnings: [],
			}),
		},
		version: "1.2.3",
	});
	return { code, stdout, stderr };
}

/** Every key `issue edit --input` takes, one value each. */
const EVERY_EDIT_KEY = {
	title: "Share a trip",
	type: null,
	parent: "ATL-1",
	milestone: "m-2",
	status: "review",
	priority: null,
	assignee: "dana",
	delegate: "codex",
	due: "2026-12-15",
	labels: ["a"],
	add_labels: ["b"],
	remove_labels: ["c"],
	documents: null,
	add_documents: ["docs/a.md"],
	remove_documents: ["docs/b.md"],
	add_blocked_by: ["ATL-2"],
	remove_blocked_by: ["ATL-3"],
	blocked: true,
	blocked_type: "decision",
	blocked_reason: "Waiting on the founder",
	blocked_owner: "dana",
	blocked_next_action: null,
	estimate: { value: 3, unit: "points" },
	body: "# Why\n",
	criteria: { section: "acceptance_criteria", action: "add", texts: ["Works offline"] },
};

/** Every key `issue create --input` takes, one value each. */
const EVERY_CREATE_KEY = {
	title: "Share a trip",
	parent: "ATL-1",
	type: "feature",
	status: "todo",
	priority: "high",
	assignee: "dana",
	delegate: "codex",
	labels: ["web"],
	estimate: { value: 2, unit: "days" },
	due: "2026-12-15",
	documents: ["docs/share.md"],
	body: "Why.\n",
	acceptance_criteria: ["The link opens it"],
};

const SUMMARY = {
	uid: "019b3fa1-2ce8-7000-8000-000000000042",
	id: "ATL-42",
	title: "Share a trip",
	status: "in_progress",
	priority: "high",
	blocked: false,
	blocked_type: null,
	blocked_reason: null,
	blocked_owner: null,
	blocked_next_action: null,
	assignee: null,
	delegate: null,
	labels: [],
	criteria_progress: null,
	file: ".shipfr/issues/ATL-42-share-a-trip.md",
	state: "ok",
	valid: true,
	diagnostics: [],
	revision: `sha256:${"a".repeat(64)}`,
	updated_at: "2026-11-30T08:00:00.000Z",
} as const;

const DRY_EDIT: IssueEdit = {
	project: PROJECT,
	issue: SUMMARY,
	change: "replaced",
	changes: [
		{ field: "status", previous: "todo", value: "in_progress" },
		{ field: "priority", previous: null, value: "high" },
	],
	move: { from: "todo", to: "in_progress", check: false, override: null },
	previous_status: "todo",
	previous_revision: `sha256:${"a".repeat(64)}`,
	revision: `sha256:${"a".repeat(64)}`,
	dry_run: true,
};

const DRY_CREATE: IssueCreate = {
	project: PROJECT,
	issue: {
		...SUMMARY,
		id: "ATL-43",
		status: "todo",
		file: ".shipfr/issues/ATL-43-share-a-trip.md",
		project_uid: PROJECT.uid,
		created_at: "2026-11-30T09:00:00Z",
		type: null,
		parent_uid: null,
		milestone_uid: null,
		estimate: null,
		due: null,
		blocked_by: [],
		documents: [],
		body: "",
		body_line: 10,
		criteria: null,
		updated_at: null,
	},
	dry_run: true,
};

function envelope(stdout: string): {
	ok: boolean;
	data?: Record<string, unknown>;
	error?: { code: string; message: string; hint: string | null; details: Record<string, unknown> };
} {
	return JSON.parse(stdout);
}

describe("issue edit --input", () => {
	it("passes every key of a file to one edit, exactly", async () => {
		const { api, calls } = recording();
		await run(["issue", "edit", "ATL-42", "--input", "change.json"], api, {
			files: { "change.json": JSON.stringify(EVERY_EDIT_KEY) },
			env: { SHIPFR_ACTOR: "dana" },
		});
		const edits = calls.filter(([name]) => name === "editIssue");
		expect(edits).toHaveLength(1);
		expect(edits[0]?.[1]).toStrictEqual({
			scope,
			ref: "ATL-42",
			// The status and the blocked keys are the holder's on a claimed issue.
			holder: { token: "tok_dana".padEnd(43, "x"), actor: "dana", via: "cli" },
			...EVERY_EDIT_KEY,
			// A status change says how it was made, should it reopen the issue (ADR 0026).
			reopen: { via: "cli" },
		});
	});

	it("reads standard input with -, dropping a byte order mark, and goes with the other flags", async () => {
		const { api, calls } = recording();
		await run(
			[
				"issue",
				"edit",
				"ATL-42",
				"--input",
				"-",
				"--assignee",
				"lee",
				"--expected-revision",
				"sha256:abcdefabcdef",
				"--idempotency-key",
				"k-1",
			],
			api,
			{ stdin: encoder.encode('﻿{"title": "From stdin", "add_labels": ["x"]}') },
		);
		expect(calls).toStrictEqual([
			[
				"editIssue",
				{
					scope,
					ref: "ATL-42",
					title: "From stdin",
					add_labels: ["x"],
					assignee: "lee",
					expected_revision: "sha256:abcdefabcdef",
					idempotency_key: "k-1",
				},
			],
		]);
	});

	it("sends the holder for a criteria check from the input, and only the actor for an add", async () => {
		const { api, calls } = recording();
		const env = { SHIPFR_ACTOR: "dana" };
		const check = { criteria: { section: "acceptance_criteria", action: "check", ids: ["AC-1"] } };
		await run(["issue", "edit", "ATL-42", "--input", "c.json"], api, {
			files: { "c.json": JSON.stringify(check) },
			env,
		});
		expect(calls[0]?.[1]).toMatchObject({ holder: { actor: "dana" }, ...check });
		const add = { criteria: { section: "acceptance_criteria", action: "add", texts: ["New"] } };
		await run(["issue", "edit", "ATL-42", "--input", "a.json"], api, {
			files: { "a.json": JSON.stringify(add) },
			env,
		});
		expect(calls[1]?.[1]).toStrictEqual({ scope, ref: "ATL-42", actor: "dana", ...add });
	});

	it("refuses an input with no change", async () => {
		const { api, calls } = recording();
		const result = await run(["issue", "edit", "ATL-42", "--input", "-", "--json"], api, {
			stdin: encoder.encode("{}"),
		});
		expect(result.code).toBe(2);
		expect(envelope(result.stdout).error?.message).toBe(
			'The input has no change: give at least one key, such as {"status": "in_progress"}; or only --expected-revision to check it.',
		);
		expect(calls).toStrictEqual([]);
	});

	it.each<[string, string, string]>([
		["not JSON", "{title: 1}", "The input in c.json is not JSON: "],
		["a list", "[]", 'must be one JSON object, such as {"status": "in_progress"}, not a list.'],
		["null", "null", "not null."],
		["a string", '"done"', "not a string."],
		["an unknown key", '{"titel": "x"}', 'Unknown key "titel".'],
		["unknown keys", '{"titel": "x", "statu": "y"}', 'Unknown keys "titel", "statu".'],
		[
			"a key the edit leaves to a flag",
			'{"expected_revision": "sha256:abc"}',
			'Unknown key "expected_revision".',
		],
		["a section entry", '{"section": {"name": "notes"}}', 'Unknown key "section".'],
		[
			"an unknown nested key",
			'{"estimate": {"value": 3, "unit": "points", "per": "day"}}',
			'Unknown key "estimate.per".',
		],
		["a number for the title", '{"title": 3}', '"title" must be a string, not a number.'],
		["null for the title", '{"title": null}', '"title" must be a string, not null.'],
		[
			"a string for labels",
			'{"labels": "a,b"}',
			'"labels" must be a list of strings, or null to clear it, not a string.',
		],
		["a number in a list", '{"add_labels": ["a", 2]}', '"add_labels.1": '],
		[
			"a string for the estimate",
			'{"estimate": "3 points"}',
			'"estimate" must be an object such as {"value": 3, "unit": "points"}, or null to clear it, not a string.',
		],
		[
			"a string for blocked",
			'{"blocked": "yes"}',
			'"blocked" must be true or false, not a string.',
		],
		[
			"a criteria section that isn't one",
			'{"criteria": {"section": "notes", "action": "add", "texts": ["x"]}}',
			'"criteria.section": ',
		],
	])("refuses %s, exit 2, without calling the API", async (_what, json, message) => {
		const { api, calls } = recording();
		const result = await run(["issue", "edit", "ATL-42", "--input", "c.json", "--json"], api, {
			files: { "c.json": json },
		});
		expect(result.code).toBe(2);
		const { error } = envelope(result.stdout);
		expect(error).toMatchObject({
			code: "invalid_input",
			details: { field: "input", path: "c.json" },
		});
		expect(error?.message).toContain(message);
		expect(error?.message).toMatch(/Nothing was written\.$/);
		expect(calls).toStrictEqual([]);
	});

	it("names each problem in details, and the keys in the hint", async () => {
		const { api } = recording();
		const result = await run(["issue", "edit", "ATL-42", "--input", "c.json", "--json"], api, {
			files: { "c.json": '{"titel": "x", "due": 15}' },
		});
		const { error } = envelope(result.stdout);
		expect(error?.details.problems).toStrictEqual([
			{
				key: "due",
				reason: "wrong_type",
				message: '"due" must be a string, or null to clear it, not a number.',
			},
			{ key: "titel", reason: "unknown_key", message: 'Unknown key "titel".' },
		]);
		expect(error?.hint).toContain(
			"The keys are title, type, parent, milestone, epic, cycle, release, status,",
		);
	});

	it.each<[string, string[], string, string]>([
		[
			"--priority",
			["--priority", "high"],
			'{"priority": "low"}',
			'"priority" (--priority or --clear priority)',
		],
		[
			"--clear priority",
			["--clear", "priority"],
			'{"priority": "low"}',
			'"priority" (--priority or --clear priority)',
		],
		["--no-type", ["--no-type"], '{"type": "bug"}', '"type" (--type or --no-type)'],
		[
			"--no-milestone",
			["--no-milestone"],
			'{"milestone": "m-1"}',
			'"milestone" (--milestone or --no-milestone)',
		],
		["--add-label", ["--add-label", "x"], '{"add_labels": ["y"]}', '"add_labels" (--add-label)'],
		[
			"--add-doc",
			["--add-doc", "a.md"],
			'{"add_documents": ["b.md"]}',
			'"add_documents" (--add-doc)',
		],
		[
			"--estimate",
			["--estimate", "3 points"],
			'{"estimate": null}',
			'"estimate" (--estimate or --clear estimate)',
		],
		["--body-file", ["--body-file", "b.md"], '{"body": "x"}', '"body" (--body-file)'],
	])("refuses a value given both in the input and by %s", async (_flag, flags, json, named) => {
		const { api, calls } = recording();
		const result = await run(
			["issue", "edit", "ATL-42", "--input", "c.json", ...flags, "--json"],
			api,
			{ files: { "c.json": json, "b.md": "body" } },
		);
		expect(result.code).toBe(2);
		expect(envelope(result.stdout).error?.message).toBe(
			`Give each value once: ${named} is in c.json and in a flag too. Nothing was written.`,
		);
		expect(calls).toStrictEqual([]);
	});

	it("refuses --input - with --body-file -: standard input is read once", async () => {
		const { api, calls } = recording();
		const result = await run(
			["issue", "edit", "ATL-42", "--input", "-", "--body-file", "-", "--json"],
			api,
			{ stdin: encoder.encode('{"title": "x"}') },
		);
		expect(result.code).toBe(2);
		expect(envelope(result.stdout).error?.message).toContain(
			"Standard input can be read only once",
		);
		expect(calls).toStrictEqual([]);
	});

	it.each<[string, Parameters<typeof run>[2], string, string | null]>([
		[
			"standard input is a terminal",
			{ stdinTTY: true },
			"--input - reads the input from standard input, which is a terminal here.",
			"Pipe or redirect the JSON: shipfr issue edit ATL-42 --input - < change.json",
		],
		[
			"the input is not UTF-8",
			{ stdin: new Uint8Array([0x7b, 0xff, 0x7d]) },
			"The input in standard input is not valid UTF-8 text.",
			null,
		],
		[
			"the input is too large",
			{ stdin: new Uint8Array(4 * 1024 * 1024 + 1) },
			"The input in standard input is larger than 4194304 bytes. Nothing was written.",
			null,
		],
	])("refuses --input - when %s", async (_what, options, message, hint) => {
		const { api, calls } = recording();
		const result = await run(["issue", "edit", "ATL-42", "--input", "-", "--json"], api, options);
		expect(result.code).toBe(2);
		const { error } = envelope(result.stdout);
		expect(error?.message).toBe(message);
		if (hint !== null) expect(error?.hint).toBe(hint);
		// Only an input past 4 MiB asks for the settings, to see whether limits.document_bytes allows more.
		expect(calls.filter(([name]) => name !== "showSettings")).toStrictEqual([]);
	});

	it("takes an input past 4 MiB up to four times limits.document_bytes (ADR 0033)", async () => {
		const calls: string[] = [];
		const api = new Proxy({} as ShipfrApi, {
			get: (_target, name) => async () => {
				calls.push(String(name));
				return name === "showSettings"
					? {
							ok: true,
							value: { settings: { limits: { document_bytes: 2 * 1024 * 1024 } } },
							warnings: [],
						}
					: { ok: false, error: { code: "internal", message: "stop" } };
			},
		});
		const input = JSON.stringify({ body: "x".repeat(5 * 1024 * 1024) });
		const taken = await run(["issue", "edit", "ATL-42", "--input", "-", "--json"], api, {
			stdin: new TextEncoder().encode(input),
		});
		expect(calls).toStrictEqual(["showSettings", "editIssue"]);
		expect(envelope(taken.stdout).error?.message).toBe("stop. This is a bug in ShipFR.");
		calls.length = 0;
		const over = await run(["issue", "edit", "ATL-42", "--input", "-", "--json"], api, {
			stdin: new Uint8Array(8 * 1024 * 1024 + 1),
		});
		expect(envelope(over.stdout).error?.message).toBe(
			"The input in standard input is larger than 8388608 bytes. Nothing was written.",
		);
		expect(calls).toStrictEqual(["showSettings"]);
	});

	it("refuses a file it can't read", async () => {
		const { api, calls } = recording();
		const result = await run(["issue", "edit", "ATL-42", "--input", "none.json", "--json"], api);
		expect(result.code).toBe(2);
		expect(envelope(result.stdout).error?.message).toContain(
			"Can't read the input from none.json: ENOENT",
		);
		expect(calls).toStrictEqual([]);
	});
});

describe("issue edit --dry-run", () => {
	it("sends dry_run with the change, the key and the revision", async () => {
		const { api, calls } = recording();
		await run(
			["issue", "edit", "ATL-42", "--input", "-", "--dry-run", "--idempotency-key", "k-1"],
			api,
			{ stdin: encoder.encode('{"priority": "high"}') },
		);
		expect(calls).toStrictEqual([
			[
				"editIssue",
				{ scope, ref: "ATL-42", priority: "high", dry_run: true, idempotency_key: "k-1" },
			],
		]);
		await run(["issue", "edit", "ATL-42", "--title", "T", "--dry-run"], api);
		expect(calls[1]?.[1]).toStrictEqual({ scope, ref: "ATL-42", title: "T", dry_run: true });
	});

	it("says what would change and that nothing was written; --json carries dry_run", async () => {
		const { api } = recording({ ok: true, value: DRY_EDIT, warnings: [] });
		const human = await run(
			["issue", "edit", "ATL-42", "--status", "in_progress", "--dry-run"],
			api,
		);
		expect(human.code).toBe(0);
		expect(human.stdout).toBe(
			[
				"ATL  Atlas  ~/dev/atlas",
				"",
				"ATL-42  Share a trip",
				"Would change these values. Nothing was written (--dry-run).",
				"Status    To Do -> In Progress",
				"Priority  (none) -> High",
				`Revision  sha256:${"a".repeat(12)}`,
				"File      .shipfr/issues/ATL-42-share-a-trip.md",
				"",
			].join("\n"),
		);
		const json = await run(
			["issue", "edit", "ATL-42", "--status", "in_progress", "--dry-run", "--json"],
			api,
		);
		expect(envelope(json.stdout)).toMatchObject({
			ok: true,
			data: { dry_run: true, change: "replaced" },
		});
	});

	it("says when nothing would change", async () => {
		const unchanged: IssueEdit = { ...DRY_EDIT, change: "unchanged", changes: [] };
		const { api } = recording({ ok: true, value: unchanged, warnings: [] });
		const human = await run(["issue", "edit", "ATL-42", "--status", "todo", "--dry-run"], api);
		expect(human.stdout).toContain(
			"ATL-42 already has these values; nothing would change (--dry-run).",
		);
	});
});

describe("issue create --input", () => {
	it("passes every key of a file, the title included, to one create", async () => {
		const { api, calls } = recording();
		await run(["issue", "create", "--input", "new.json"], api, {
			files: { "new.json": JSON.stringify(EVERY_CREATE_KEY) },
		});
		expect(calls).toStrictEqual([["createIssue", { scope, ...EVERY_CREATE_KEY }]]);
	});

	it("takes the title from --title and the rest from standard input", async () => {
		const { api, calls } = recording();
		await run(
			["issue", "create", "--title", "T", "--input", "-", "--idempotency-key", "k-1"],
			api,
			{
				stdin: encoder.encode('{"labels": ["web"], "acceptance_criteria": ["Opens"]}'),
			},
		);
		expect(calls).toStrictEqual([
			[
				"createIssue",
				{
					scope,
					labels: ["web"],
					acceptance_criteria: ["Opens"],
					title: "T",
					idempotency_key: "k-1",
				},
			],
		]);
	});

	it("needs a title from one of them", async () => {
		const { api, calls } = recording();
		const result = await run(["issue", "create", "--input", "-", "--json"], api, {
			stdin: encoder.encode('{"priority": "high"}'),
		});
		expect(result.code).toBe(2);
		expect(envelope(result.stdout).error?.message).toBe(
			'issue create needs a title: "title" in the input, or --title.',
		);
		expect(calls).toStrictEqual([]);
	});

	it.each<[string, string[], string, string]>([
		["--title", ["--title", "T"], '{"title": "U"}', '"title" (--title)'],
		[
			"--ac",
			["--ac", "x"],
			'{"title": "U", "acceptance_criteria": ["y"]}',
			'"acceptance_criteria" (--ac)',
		],
		[
			"--labels",
			["--labels", "a"],
			'{"title": "U", "labels": ["b"]}',
			'"labels" (--labels or --clear labels)',
		],
		[
			"--add-doc",
			["--add-doc", "a.md"],
			'{"title": "U", "documents": ["b.md"]}',
			'"documents" (--add-doc)',
		],
	])("refuses a value given both in the input and by %s", async (_flag, flags, json, named) => {
		const { api, calls } = recording();
		const result = await run(["issue", "create", "--input", "n.json", ...flags, "--json"], api, {
			files: { "n.json": json },
		});
		expect(result.code).toBe(2);
		expect(envelope(result.stdout).error?.message).toBe(
			`Give each value once: ${named} is in n.json and in a flag too. Nothing was written.`,
		);
		expect(calls).toStrictEqual([]);
	});

	it.each<[string, string, string]>([
		[
			"null, since a new issue has nothing to clear",
			'{"title": "T", "priority": null}',
			'"priority" must be a string, not null.',
		],
		[
			"a key only an edit takes",
			'{"title": "T", "add_labels": ["x"]}',
			'Unknown key "add_labels".',
		],
		["a list for the title", '{"title": ["T"]}', '"title" must be a string, not a list.'],
	])("refuses %s", async (_what, json, message) => {
		const { api, calls } = recording();
		const result = await run(["issue", "create", "--input", "n.json", "--json"], api, {
			files: { "n.json": json },
		});
		expect(result.code).toBe(2);
		expect(envelope(result.stdout).error?.message).toContain(message);
		expect(calls).toStrictEqual([]);
	});
});

describe("issue create --dry-run", () => {
	it("sends dry_run, and says what it would create", async () => {
		const { api, calls } = recording({ ok: true, value: DRY_CREATE, warnings: [] });
		const human = await run(["issue", "create", "--title", "Share a trip", "--dry-run"], api);
		expect(calls).toStrictEqual([["createIssue", { scope, title: "Share a trip", dry_run: true }]]);
		expect(human.code).toBe(0);
		expect(human.stdout).toContain("Would create ATL-43  Share a trip\n");
		expect(human.stdout).toContain(
			"Nothing was written (--dry-run). The ID is the next free one now: another create first would take it.",
		);
		const json = await run(
			["issue", "create", "--title", "Share a trip", "--dry-run", "--json"],
			api,
		);
		expect(envelope(json.stdout)).toMatchObject({
			ok: true,
			data: { dry_run: true, issue: { id: "ATL-43" } },
		});
	});
});

describe("issue edit's output names linked issues by ID and title", () => {
	const PREREQ = "01a243f1-0000-7000-8000-000000000002";
	const OLD = "01a243f1-0000-7000-8000-000000000003";
	const GONE = "01a243f1-0000-7000-8000-000000000009";
	const PARENT = "01a243f1-0000-7000-8000-000000000001";
	const { move: _move, ...unmoved } = DRY_EDIT;
	const linked: IssueEdit = {
		...unmoved,
		changes: [
			{ field: "parent_uid", previous: null, value: PARENT },
			{ field: "blocked_by", previous: [OLD, GONE], value: [OLD, GONE, PREREQ] },
		],
		links: [
			{ uid: PARENT, resolved: true, id: "ATL-1", title: "Trips", status: "todo" },
			{ uid: OLD, resolved: true, id: "ATL-3", title: "Old", status: "done" },
			{ uid: GONE, resolved: false, id: null, title: null, status: null },
			{ uid: PREREQ, resolved: true, id: "ATL-2", title: "Other", status: "todo" },
		],
	};

	it("for the parent and what it waits on, keeping the UID of one that resolves to nothing", async () => {
		const { api } = recording({ ok: true, value: linked, warnings: [] });
		const result = await run(["issue", "edit", "ATL-42", "--input", "-", "--dry-run"], api, {
			stdin: encoder.encode('{"parent": "ATL-1", "add_blocked_by": ["ATL-2"]}'),
		});
		expect(result.code).toBe(0);
		expect(result.stdout).toContain("Parent    (none) -> ATL-1  Trips\n");
		expect(result.stdout).toContain(
			`Waits on  ATL-3  Old, ${GONE} -> ATL-3  Old, ${GONE}, ATL-2  Other\n`,
		);
		expect(result.stdout).not.toContain(PREREQ);
		expect(result.stdout).not.toContain(PARENT);
	});

	it("and still prints UIDs from a service that sends no links", async () => {
		const { links: _links, ...old } = linked;
		const { api } = recording({ ok: true, value: old, warnings: [] });
		const result = await run(["issue", "edit", "ATL-42", "--parent", "ATL-1"], api);
		expect(result.stdout).toContain(`Parent    (none) -> ${PARENT}\n`);
	});
});

describe("doc update --clear", () => {
	it.each(["constructor", "__proto__", "toString"])(
		"refuses %s, a name every object inherits, as any unknown name",
		async (name) => {
			const { api, calls } = recording();
			const result = await run(["doc", "update", "docs/a.md", "--clear", name, "--json"], api);
			expect(result.code).toBe(2);
			expect(envelope(result.stdout).error?.message).toContain(
				`--clear takes title, status, date, superseded-by, type, owner or review, not ${JSON.stringify(name)}.`,
			);
			expect(calls).toStrictEqual([]);
		},
	);
});
