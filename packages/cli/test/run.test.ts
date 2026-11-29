import {
	ERROR_CATEGORY,
	type ErrorCode,
	type IssueList,
	type IssueSummary,
	type Outcome,
	type ProjectDetail,
	type ShipfrApi,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { tilde } from "../src/human.ts";
import { runCli } from "../src/index.ts";

const detail: ProjectDetail = {
	uid: "019b3fa1-2ce8-7000-8000-000000000001",
	key: "ATL",
	name: "Atlas",
	path: "/home/dana/dev/atlas",
	added_at: "2026-11-29T10:00:00Z",
	state: "ok",
	diagnostics: [],
	description: null,
	created_at: null,
	overview: null,
	descriptor: { file: ".shipfr/project.md", revision: null },
	issue_count: 2,
};

function fakeApi(outcome: Outcome<unknown>): ShipfrApi {
	const answer = async () => outcome as never;
	return {
		addProject: answer,
		listProjects: answer,
		showProject: answer,
		workspace: answer,
		listIssues: answer,
		showIssue: answer,
		editIssue: answer,
	};
}

async function run(
	argv: string[],
	api: ShipfrApi,
	{ tty = false, env = {}, columns }: { tty?: boolean; env?: object; columns?: number } = {},
) {
	let stdout = "";
	let stderr = "";
	const code = await runCli({
		argv,
		cwd: "/home/dana/dev/atlas",
		env: { HOME: "/home/dana", ...env },
		stdout: {
			write: (t: string) => (stdout += t),
			isTTY: tty,
			...(columns === undefined ? {} : { columns }),
		},
		stderr: { write: (t: string) => (stderr += t), isTTY: tty },
		api,
		version: "1.2.3",
	});
	return { code, stdout, stderr };
}

describe("exit codes follow the error's category", () => {
	const expected: Record<string, number> = {
		internal: 1,
		invalid_argument: 2,
		not_found: 3,
		ambiguous_project: 4,
		ambiguous_issue: 4,
		recovery_required: 4,
		conflict: 4,
		validation_failed: 5,
		schema_unsupported: 5,
		store_unavailable: 6,
		io_failure: 6,
	};
	it.each(Object.keys(ERROR_CATEGORY) as ErrorCode[])("%s", async (code) => {
		const result = await run(
			["project", "list", "--json"],
			fakeApi({ ok: false, error: { code, message: "m" } }),
		);
		expect(result.code).toBe(expected[ERROR_CATEGORY[code]]);
		expect(JSON.parse(result.stdout).error).toStrictEqual({
			code,
			category: ERROR_CATEGORY[code],
			message: "m",
			hint: null,
			retryable: code === "store.locked",
			details: {},
		});
	});
});

describe("output", () => {
	it("uses colour only on a TTY without NO_COLOR and without --json", async () => {
		const api = fakeApi({ ok: true, value: { projects: [detail] }, warnings: [] });
		expect((await run(["project", "list"], api, { tty: true })).stdout).toContain("\u001b[");
		expect(
			(await run(["project", "list"], api, { tty: true, env: { NO_COLOR: "1" } })).stdout,
		).not.toContain("\u001b[");
		expect((await run(["project", "list"], api)).stdout).not.toContain("\u001b[");
		expect((await run(["project", "list", "--json"], api, { tty: true })).stdout).not.toContain(
			"\u001b[",
		);
	});

	it("sends warnings to stderr as text and into meta.warnings as JSON", async () => {
		const warning = {
			code: "registry.duplicate_key",
			severity: "warning",
			message: "Shared key.",
		} as const;
		const api = fakeApi({
			ok: true,
			value: { outcome: "registered", project: detail },
			warnings: [warning],
		});
		const text = await run(["project", "add"], api);
		expect(text.stderr).toBe("warning: Shared key. (registry.duplicate_key)\n");
		const json = await run(["project", "add", "--json"], api);
		expect(json.stderr).toBe("");
		expect(JSON.parse(json.stdout).meta.warnings).toStrictEqual([warning]);
	});

	it("passes --project and the cwd to the API", async () => {
		let seen: unknown;
		const api = fakeApi({ ok: true, value: detail, warnings: [] });
		api.showProject = async (scope) => {
			seen = scope;
			return { ok: true, value: detail, warnings: [] };
		};
		await run(["--project", "ATL", "project", "show"], api);
		expect(seen).toStrictEqual({ cwd: "/home/dana/dev/atlas", project: "ATL" });
		await run(["project", "show"], api);
		expect(seen).toStrictEqual({ cwd: "/home/dana/dev/atlas" });
	});

	it("ignores a --json after --", async () => {
		const api = fakeApi({ ok: true, value: detail, warnings: [] });
		const result = await run(["project", "show", "--", "--json"], api);
		expect(result.stdout.startsWith("ATL  Atlas")).toBe(true);
	});

	it("prints its version", async () => {
		expect((await run(["-V"], fakeApi({ ok: true, value: null, warnings: [] }))).stdout).toBe(
			"1.2.3\n",
		);
	});
});

describe("issue commands", () => {
	const issue: IssueSummary = {
		uid: "019b3fa1-2ce8-7000-8000-000000000042",
		id: "ATL-42",
		title: "Add email sign-in with a one-time code sent to the address",
		status: "in_progress",
		priority: "high",
		blocked: true,
		assignee: null,
		labels: [],
		file: ".shipfr/issues/ATL-42-add-email-sign-in.md",
		state: "ok",
		valid: true,
		diagnostics: [],
	};
	const list: IssueList = {
		project: { uid: detail.uid, key: "ATL", name: "Atlas", path: detail.path, state: "ok" },
		status_filter: null,
		issues: [issue],
		total: 1,
	};

	it("passes the scope and every --status to the API", async () => {
		let seen: unknown;
		const api = fakeApi({ ok: true, value: list, warnings: [] });
		api.listIssues = async (input) => {
			seen = input;
			return { ok: true, value: list, warnings: [] };
		};
		await run(["issue", "list", "--status", "todo,review", "--status", "In Progress"], api);
		expect(seen).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas" },
			status: ["todo,review", "In Progress"],
		});
		await run(["--project", "ATL", "issue", "list"], api);
		expect(seen).toStrictEqual({ scope: { cwd: "/home/dana/dev/atlas", project: "ATL" } });
	});

	it("passes the ref to the API", async () => {
		let seen: unknown;
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		api.showIssue = async (input) => {
			seen = input;
			return { ok: false, error: { code: "not_found.issue", message: "No." } };
		};
		const result = await run(["issue", "show", "atl-42", "--project", "/x"], api);
		expect(seen).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas", project: "/x" },
			ref: "atl-42",
		});
		expect(result.code).toBe(3);
	});

	it("names the issue command in a usage error", async () => {
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		const missing = await run(["issue", "show", "--json"], api);
		expect(missing.code).toBe(2);
		expect(JSON.parse(missing.stdout)).toMatchObject({
			command: "issue.show",
			error: { code: "invalid_input" },
		});
		const unknown = await run(["issue", "list", "--status", "x", "--sort", "id", "--json"], api);
		expect(JSON.parse(unknown.stdout)).toMatchObject({ command: "issue.list" });
	});

	it("cuts long titles to the terminal width only on a TTY", async () => {
		const api = fakeApi({ ok: true, value: list, warnings: [] });
		const wide = await run(["issue", "list"], api, { columns: 60 });
		expect(wide.stdout).toContain(issue.title);
		const narrow = await run(["issue", "list"], api, {
			tty: true,
			columns: 60,
			env: { NO_COLOR: "1" },
		});
		const row = narrow.stdout.split("\n").find((line) => line.startsWith("ATL-42"));
		expect(row).toBe("ATL-42  In Progress  high      Add email sign-in w\u2026  blocked");
		expect(row?.length).toBe(60);
	});

	it("passes the ref, the status and the expected revision of issue edit to the API", async () => {
		let seen: unknown;
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		api.editIssue = async (input) => {
			seen = input;
			return { ok: false, error: { code: "conflict.stale_revision", message: "Changed." } };
		};
		const result = await run(
			["issue", "edit", "ATL-42", "--status", "In Progress", "--expected-revision", "sha256:abc"],
			api,
		);
		expect(seen).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas" },
			ref: "ATL-42",
			status: "In Progress",
			expected_revision: "sha256:abc",
		});
		expect(result.code).toBe(4);
		await run(["issue", "edit", "ATL-42", "--status", "done", "--project", "ATL"], api);
		expect(seen).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas", project: "ATL" },
			ref: "ATL-42",
			status: "done",
		});
	});

	it("needs a change for issue edit, and names the command in usage errors", async () => {
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		const none = await run(["issue", "edit", "ATL-42", "--json"], api);
		expect(none.code).toBe(2);
		expect(JSON.parse(none.stdout)).toMatchObject({
			command: "issue.edit",
			error: {
				code: "invalid_input",
				message:
					"issue edit needs a change: --title, --status, --priority, --assignee, --due or --clear, such as --status in_progress.",
			},
		});
		const unknown = await run(
			["issue", "edit", "ATL-42", "--expected-revision", "x", "--colour", "y", "--json"],
			api,
		);
		expect(JSON.parse(unknown.stdout)).toMatchObject({
			command: "issue.edit",
			error: { code: "invalid_input" },
		});
	});

	it("prints the status change in colour on a TTY", async () => {
		const api = fakeApi({
			ok: true,
			value: {
				project: list.project,
				issue: { ...issue, status: "done" },
				change: "replaced",
				changes: [{ field: "status", previous: "in_progress", value: "done" }],
				previous_status: "in_progress",
				previous_revision: `sha256:${"a".repeat(64)}`,
				revision: `sha256:${"b".repeat(64)}`,
			},
			warnings: [],
		});
		const plain = await run(["issue", "edit", "ATL-42", "--status", "done"], api);
		expect(plain.stdout).toBe(
			[
				"ATL  Atlas  ~/dev/atlas",
				"",
				"ATL-42  Add email sign-in with a one-time code sent to the address",
				"Status    In Progress -> Done",
				`Revision  sha256:${"b".repeat(12)} (was sha256:${"a".repeat(12)})`,
				"File      .shipfr/issues/ATL-42-add-email-sign-in.md",
				"",
			].join("\n"),
		);
		const coloured = await run(["issue", "edit", "ATL-42", "--status", "done"], api, { tty: true });
		expect(coloured.stdout).toContain("\u001b[");
	});

	it("passes every field and each --clear of issue edit to the API", async () => {
		let seen: unknown;
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		api.editIssue = async (input) => {
			seen = input;
			return { ok: false, error: { code: "invalid_input", message: "Stop." } };
		};
		await run(
			[
				"issue",
				"edit",
				"ATL-42",
				"--title",
				"New: title",
				"--priority",
				"High",
				"--assignee",
				"dana",
				"--due",
				"2026-12-15",
				"--status",
				"done",
			],
			api,
		);
		expect(seen).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas" },
			ref: "ATL-42",
			title: "New: title",
			status: "done",
			priority: "High",
			assignee: "dana",
			due: "2026-12-15",
		});
		await run(["issue", "edit", "ATL-42", "--clear", "Assignee, due", "--clear", "priority"], api);
		expect(seen).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas" },
			ref: "ATL-42",
			priority: null,
			assignee: null,
			due: null,
		});
		// An empty title reaches core, which refuses it; the CLI doesn't turn it into a clear.
		await run(["issue", "edit", "ATL-42", "--title", ""], api);
		expect(seen).toMatchObject({ title: "" });
	});

	it.each([
		[["--clear", "title"], "An issue's title can't be cleared; give a new one with --title."],
		[["--clear", "status"], "An issue's status can't be cleared; give a new one with --status."],
		[["--clear", "labels"], '"labels" can\'t be cleared: use priority, assignee, due.'],
		[["--clear", "due", "--due", "2026-12-15"], "Set --due or clear it, not both."],
	])("refuses issue edit %j as a usage error without calling the API", async (args, message) => {
		let called = false;
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		api.editIssue = async () => {
			called = true;
			return { ok: false, error: { code: "internal", message: "no" } };
		};
		const result = await run(["issue", "edit", "ATL-42", ...args, "--json"], api);
		expect(result.code).toBe(2);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "issue.edit",
			error: { code: "invalid_input", message },
		});
		expect(called).toBe(false);
	});

	it("prints each changed field's old and new value", async () => {
		const api = fakeApi({
			ok: true,
			value: {
				project: list.project,
				issue: { ...issue, title: "Add passkey sign-in", priority: "urgent", assignee: null },
				change: "replaced",
				changes: [
					{ field: "title", previous: "Add email sign-in", value: "Add passkey sign-in" },
					{ field: "priority", previous: "high", value: "urgent" },
					{ field: "assignee", previous: "dana", value: null },
					{ field: "due", previous: null, value: "2026-12-31" },
				],
				previous_status: "in_progress",
				previous_revision: `sha256:${"a".repeat(64)}`,
				revision: `sha256:${"b".repeat(64)}`,
			},
			warnings: [],
		});
		const plain = await run(["issue", "edit", "ATL-42", "--priority", "urgent"], api);
		expect(plain.stdout).toBe(
			[
				"ATL  Atlas  ~/dev/atlas",
				"",
				"ATL-42  Add passkey sign-in",
				'Title     "Add email sign-in" -> "Add passkey sign-in"',
				"Priority  High -> Urgent",
				"Assignee  dana -> (none)",
				"Due       (none) -> 2026-12-31",
				`Revision  sha256:${"b".repeat(12)} (was sha256:${"a".repeat(12)})`,
				"File      .shipfr/issues/ATL-42-add-email-sign-in.md",
				"",
			].join("\n"),
		);
	});

	it("lists the files sharing an ID when a lookup is ambiguous", async () => {
		const api = fakeApi({
			ok: false,
			error: {
				code: "identity.ambiguous_id",
				message: "2 files have the id ATL-3.",
				details: {
					candidates: [
						{ uid: "u1", id: "ATL-3", title: "A", file: ".shipfr/issues/ATL-3-a.md" },
						{ uid: "u2", id: "ATL-3", title: "B", file: ".shipfr/issues/ATL-3-b.md" },
					],
				},
			},
		});
		const result = await run(["issue", "show", "ATL-3"], api);
		expect(result).toStrictEqual({
			code: 4,
			stdout: "",
			stderr: [
				"error: 2 files have the id ATL-3. (identity.ambiguous_id)",
				"  ATL-3  .shipfr/issues/ATL-3-a.md  u1",
				"  ATL-3  .shipfr/issues/ATL-3-b.md  u2",
				"",
			].join("\n"),
		});
	});
});

describe("tilde", () => {
	it.each([
		["/home/dana/dev/atlas", "/home/dana", "~/dev/atlas"],
		["/home/dana", "/home/dana", "~"],
		["/home/danaX/atlas", "/home/dana", "/home/danaX/atlas"],
		["/srv/atlas", "/home/dana", "/srv/atlas"],
		["/home/dana/x", undefined, "/home/dana/x"],
		["/x", "/", "/x"],
	])("%s with home %s is %s", (path, home, expected) => {
		expect(tilde(path, home)).toBe(expected);
	});
});
