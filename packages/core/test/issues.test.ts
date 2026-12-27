import type { IssueList, IssueShow, Outcome } from "@shipfr/contracts";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MEMORY_MTIME,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
function atlas(files: Record<string, string | Uint8Array | { unreadable: string }> = {}) {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	for (const [name, text] of Object.entries(files)) content.issue(ROOT, name, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	return { ports, api: createShipfr(ports) };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

async function list(files: Parameters<typeof atlas>[0], status?: string[]): Promise<IssueList> {
	return value(
		await atlas(files).api.listIssues({ scope, ...(status === undefined ? {} : { status }) }),
	);
}

/** Each listed file with its diagnostic codes. */
async function codesByFile(files: Parameters<typeof atlas>[0]): Promise<Record<string, string[]>> {
	const { issues } = await list(files);
	return Object.fromEntries(
		issues.map((i) => [i.file.slice(15), i.diagnostics.map((d) => d.code)]),
	);
}

describe("listIssues", () => {
	it("lists every issue with its summary fields and revision, sorted by readable number", async () => {
		const nine = issueText(9, { status: "in_progress", blocked: "true", assignee: "dana" });
		const result = await list({
			"ATL-10-ten.md": issueText(10, { priority: "high", labels: "[a]" }),
			"ATL-9-nine.md": nine,
			"ATL-100-hundred.md": issueText(100),
		});
		expect(result.project).toStrictEqual({
			uid: ATLAS_UID,
			key: "ATL",
			name: "Atlas",
			path: ROOT,
			state: "ok",
		});
		expect(result.total).toBe(3);
		expect(result.status_filter).toBeNull();
		expect(result.blocked_filter).toBeNull();
		expect(result.issues.map((i) => i.id)).toStrictEqual(["ATL-9", "ATL-10", "ATL-100"]);
		expect(result.issues[0]).toStrictEqual({
			uid: uid(9),
			id: "ATL-9",
			title: "Issue 9",
			status: "in_progress",
			priority: null,
			blocked: true,
			blocked_type: null,
			blocked_reason: null,
			blocked_owner: null,
			blocked_next_action: null,
			assignee: "dana",
			delegate: null,
			labels: [],
			criteria_progress: {
				acceptance_criteria: { checked: 0, total: 0 },
				definition_of_done: { checked: 0, total: 0 },
			},
			file: ".shipfr/issues/ATL-9-nine.md",
			state: "ok",
			valid: true,
			diagnostics: [],
			revision: revisionOf(new TextEncoder().encode(nine)),
			updated_at: MEMORY_MTIME,
			rank: null,
			type: null,
			milestone_uid: null,
			created_at: "2026-11-29T10:00:00Z",
			claim: null,
		});
		expect(result.issues[1]).toMatchObject({ priority: "high", labels: ["a"], blocked: false });
	});

	it("gives each issue its type, milestone and created time, so a list filters and sorts by them (SHIP-289.5)", async () => {
		const result = await list({
			"ATL-1-one.md": issueText(1, {
				type: "bug",
				milestone_uid: `"${uid(900)}"`,
				created_at: '"2026-11-30T08:15:00Z"',
			}),
			"ATL-2-two.md": issueText(2, { created_at: null }),
		});
		const fields = result.issues.map(({ type, milestone_uid, created_at }) => ({
			type,
			milestone_uid,
			created_at,
		}));
		expect(fields).toStrictEqual([
			{ type: "bug", milestone_uid: uid(900), created_at: "2026-11-30T08:15:00Z" },
			{ type: null, milestone_uid: null, created_at: null },
		]);
	});

	it("gives each issue its file's modification time as updated_at, and null for a file it can't read", async () => {
		const { ports, api } = atlas({
			"ATL-1-one.md": issueText(1),
			"ATL-2-two.md": issueText(2),
			"ATL-3-locked.md": { unreadable: "EACCES" },
		});
		ports.content.modified(ROOT, "ATL-2-two.md", "2026-11-28T08:00:00.000Z");
		const { issues } = value(await api.listIssues({ scope }));
		expect(issues.map((i) => i.updated_at)).toStrictEqual([
			MEMORY_MTIME,
			"2026-11-28T08:00:00.000Z",
			null,
		]);
		const shown = value(await api.showIssue({ scope, ref: "ATL-2" }));
		expect(shown.issue.updated_at).toBe("2026-11-28T08:00:00.000Z");
	});

	it("is empty without an issues folder", async () => {
		expect(await list({})).toMatchObject({ issues: [], total: 0 });
	});

	it("sorts files without a readable id by their file name's number, and those with neither last", async () => {
		const result = await list({
			"notes.md": "no frontmatter\n",
			"ATL-2-broken.md": "---\ntitle: [\n---\n",
			"ATL-3-three.md": issueText(3),
			"ATL-1-one.md": issueText(1),
		});
		expect(result.issues.map((i) => i.file.slice(15))).toStrictEqual([
			"ATL-1-one.md",
			"ATL-2-broken.md",
			"ATL-3-three.md",
			"notes.md",
		]);
	});

	it("compares numbers of any length exactly", async () => {
		const result = await list({
			"ATL-12345678901234567891.md": issueText(1, { id: '"ATL-12345678901234567891"' }),
			"ATL-12345678901234567890.md": issueText(2, { id: '"ATL-12345678901234567890"' }),
		});
		expect(result.issues.map((i) => i.id)).toStrictEqual([
			"ATL-12345678901234567890",
			"ATL-12345678901234567891",
		]);
	});

	it("keeps the statuses asked for, by slug or label, in any case, and every file whose status can't be read", async () => {
		const files = {
			"ATL-1.md": issueText(1),
			"ATL-2.md": issueText(2, { status: "in_progress" }),
			"ATL-3.md": issueText(3, { status: "review" }),
			"ATL-4.md": issueText(4, { status: "done" }),
			"ATL-5.md": issueText(5, { status: "doing" }),
			"ATL-6.md": "---\nid: [\n---\n",
		};
		const result = await list(files, ["In Progress", "DONE,to-do"]);
		expect(result.status_filter).toStrictEqual(["todo", "in_progress", "done"]);
		expect(result.issues.map((i) => i.file.slice(15))).toStrictEqual([
			"ATL-1.md",
			"ATL-2.md",
			"ATL-4.md",
			"ATL-5.md",
			"ATL-6.md",
		]);
		expect(result.total).toBe(6);
		expect((await list(files, ["todo", "in_progress", "review"])).issues).toHaveLength(5);
	});

	it("refuses an unknown status, naming the valid ones", async () => {
		const result = await atlas({}).api.listIssues({ scope, status: ["todo,someday"] });
		expect(result).toStrictEqual({
			ok: false,
			error: {
				code: "invalid_input",
				message:
					'"someday" is not a status. Use one of todo, in_progress, review, done, canceled (or To Do, In Progress, Review, Done, Canceled).',
				details: {
					status: "someday",
					allowed: ["todo", "in_progress", "review", "done", "canceled"],
					states: [
						{ slug: "todo", label: "To Do" },
						{ slug: "in_progress", label: "In Progress" },
						{ slug: "review", label: "Review" },
						{ slug: "done", label: "Done" },
						{ slug: "canceled", label: "Canceled" },
					],
				},
			},
		});
		expect(await atlas({}).api.listIssues({ scope, status: [" "] })).toMatchObject({
			ok: false,
			error: { code: "invalid_input" },
		});
	});

	it("names each file it works on, and none that it couldn't read", async () => {
		const { api, ports } = atlas({
			"ATL-1-one.md": issueText(1),
			"ATL-2-link.md": { unreadable: "it is a symbolic link, which ShipFR doesn't follow here" },
		});
		const named: string[] = [];
		ports.content.workingOn = (root, file) => named.push(`${root}/${file}`);
		expect((await api.listIssues({ scope: { cwd: ROOT } })).ok).toBe(true);
		expect(named).toStrictEqual([`${ROOT}/.shipfr/issues/ATL-1-one.md`]);
	});

	it("lists files that can't be read or parsed as invalid, with their diagnostics", async () => {
		const result = await list({
			"ATL-1-link.md": { unreadable: "it is a symbolic link, which ShipFR doesn't follow here" },
			"ATL-2-binary.md": new Uint8Array([0x2d, 0x2d, 0x2d, 0x0a, 0x00, 0x0a]),
			"ATL-3-plain.md": "# Just Markdown\n",
		});
		expect(
			result.issues.map(({ id, state, valid, diagnostics }) => ({
				id,
				state,
				valid,
				codes: diagnostics.map((d) => d.code),
			})),
		).toStrictEqual([
			{ id: null, state: "invalid", valid: false, codes: ["file.unreadable"] },
			{ id: null, state: "invalid", valid: false, codes: ["malformed.binary"] },
			{ id: null, state: "invalid", valid: false, codes: ["refused.no_frontmatter"] },
		]);
		expect(result.issues[0]?.diagnostics[0]?.message).toBe(
			".shipfr/issues/ATL-1-link.md can't be read: it is a symbolic link, which ShipFR doesn't follow here.",
		);
	});

	it("shows a newer-schema issue read-only and not valid", async () => {
		const { issues } = await list({ "ATL-1.md": issueText(1, { schema_version: "2" }) });
		expect(issues[0]).toMatchObject({ state: "read_only", valid: false, status: "todo" });
	});

	it("blanks values that break their rule", async () => {
		const { issues } = await list({
			"ATL-1.md": issueText(1, {
				status: "doing",
				priority: "p1",
				labels: '[""]',
				blocked: '"yes"',
			}),
		});
		expect(issues[0]).toMatchObject({
			status: null,
			priority: null,
			labels: [],
			blocked: false,
			state: "invalid",
		});
	});

	it("fails as unavailable for a project that is missing on disk, never as an empty list (SHIP-300.7)", async () => {
		const { ports, api } = atlas({});
		ports.content.descriptors.delete(ROOT);
		expect(await api.listIssues({ scope: { cwd: ROOT, project: ATLAS_UID } })).toMatchObject({
			ok: false,
			error: {
				code: "project.unavailable",
				message:
					"The project at /dev/atlas is unavailable. There is no .shipfr/project.md at /dev/atlas. The folder was moved, deleted or is not mounted. If it moved, run `shipfr project relocate` in its new folder.",
				details: { uid: ATLAS_UID, path: ROOT },
			},
		});
	});

	it("fails with io.failure when the issues folder can't be listed", async () => {
		const { ports, api } = atlas({});
		ports.content.unlistable.set(ROOT, "permission denied");
		expect(await api.listIssues({ scope })).toMatchObject({
			ok: false,
			error: {
				code: "io.failure",
				message: ".shipfr/issues at /dev/atlas can't be read: permission denied.",
			},
		});
	});

	it("reports scope errors as the project commands do", async () => {
		expect(await atlas({}).api.listIssues({ scope: { cwd: "/elsewhere" } })).toMatchObject({
			ok: false,
			error: { code: "scope.no_project" },
		});
	});

	it("never writes", async () => {
		const { ports, api } = atlas({ "ATL-1.md": issueText(1) });
		await api.listIssues({ scope });
		await api.showIssue({ scope, ref: "ATL-1" });
		expect(ports.content.writes).toBe(0);
		expect(ports.registry.writes).toBe(0);
	});
});

describe("cross-file checks", () => {
	it("reports a project_uid or key from another project", async () => {
		const other = uid(999);
		expect(
			await codesByFile({
				"ATL-1.md": issueText(1, { project_uid: `"${other}"` }),
				"ATL-2.md": issueText(2, { id: '"OTH-2"' }),
			}),
		).toStrictEqual({
			"ATL-1.md": ["validation.project_mismatch"],
			"ATL-2.md": ["validation.project_mismatch", "identity.file_name_mismatch"],
		});
	});

	it("skips the key check when the descriptor's key is itself invalid", async () => {
		const content = new MemoryContent()
			.descriptor(ROOT, descriptorText(ATLAS_UID, "atl", "Atlas"))
			.issue(ROOT, "ATL-1.md", issueText(1));
		const api = createShipfr(
			memoryPorts(
				content,
				new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "x" }),
			),
		);
		const result = value(await api.listIssues({ scope }));
		expect(result.project.state).toBe("invalid");
		expect(result.issues[0]?.diagnostics).toStrictEqual([]);
	});

	it("reports duplicate UIDs as errors and duplicate IDs as warnings, on every file", async () => {
		const result = await list({
			"ATL-1-a.md": issueText(1),
			"ATL-2-b.md": issueText(1, { id: '"ATL-2"' }),
			"ATL-3-a.md": issueText(3),
			"ATL-3-b.md": issueText(4, { id: '"ATL-3"' }),
			"ATL-3-c.md": issueText(5, { id: '"ATL-3"' }),
		});
		const byFile = Object.fromEntries(result.issues.map((i) => [i.file.slice(15), i]));
		expect(byFile["ATL-1-a.md"]).toMatchObject({ state: "invalid", valid: false });
		expect(byFile["ATL-1-a.md"]?.diagnostics).toStrictEqual([
			{
				code: "identity.duplicate_uid",
				severity: "error",
				message: `.shipfr/issues/ATL-2-b.md has the same uid, ${uid(1)}. None of these files is written until each has its own uid.`,
				key: "uid",
				line: 3,
			},
		]);
		expect(byFile["ATL-2-b.md"]?.diagnostics.map((d) => d.code)).toStrictEqual([
			"identity.duplicate_uid",
		]);
		expect(byFile["ATL-3-a.md"]).toMatchObject({ state: "ok", valid: true });
		expect(byFile["ATL-3-a.md"]?.diagnostics).toStrictEqual([
			{
				code: "identity.duplicate_id",
				severity: "warning",
				message:
					".shipfr/issues/ATL-3-b.md, .shipfr/issues/ATL-3-c.md have the same id, ATL-3. Look these issues up by UID until one has a new id.",
				key: "id",
				line: 4,
			},
		]);
	});

	it("warns when the file name's ID differs from id, or there is none", async () => {
		const result = await list({
			"ATL-7-renamed.md": issueText(70),
			"untitled.md": issueText(8),
			"ATL-9.md": issueText(9),
		});
		expect(result.issues.map((i) => i.diagnostics.map((d) => d.message))).toStrictEqual([
			["The file name doesn't start with the issue's id, ATL-8; the name is only a hint."],
			[],
			["The file name starts with ATL-7, but `id` is ATL-70; the name is only a hint."],
		]);
	});

	it("refuses an issue blocked by itself, warns on unknown blockers and on cycles", async () => {
		const missing = uid(404);
		expect(
			await codesByFile({
				"ATL-1.md": issueText(1, { blocked_by: `["${uid(1)}"]` }),
				"ATL-2.md": issueText(2, { blocked_by: `["${missing}", "${missing}"]` }),
				"ATL-3.md": issueText(3, { blocked_by: `["${uid(4)}"]` }),
				"ATL-4.md": issueText(4, { blocked_by: `["${uid(5)}"]` }),
				"ATL-5.md": issueText(5, { blocked_by: `["${uid(3)}", "${uid(2)}"]` }),
				"ATL-6.md": issueText(6, { blocked_by: `["${uid(3)}"]` }),
			}),
		).toStrictEqual({
			"ATL-1.md": ["validation.bad_value"],
			"ATL-2.md": ["link.unresolved"],
			"ATL-3.md": ["link.cycle"],
			"ATL-4.md": ["link.cycle"],
			"ATL-5.md": ["link.cycle"],
			"ATL-6.md": [],
		});
		const { issues } = await list({
			"ATL-3.md": issueText(3, { blocked_by: `["${uid(4)}"]` }),
			"ATL-4.md": issueText(4, { blocked_by: `["${uid(3)}"]` }),
		});
		expect(issues[0]?.diagnostics[0]?.message).toBe(
			"`blocked_by` forms a cycle: ATL-3, ATL-4 wait on each other.",
		);
		expect(issues[0]?.state).toBe("ok");
	});

	it("resolves blockers against files that are otherwise invalid", async () => {
		expect(
			await codesByFile({
				"ATL-1.md": issueText(1, { blocked_by: `["${uid(2)}"]` }),
				"ATL-2.md": issueText(2, { status: "doing" }),
			}),
		).toStrictEqual({ "ATL-1.md": [], "ATL-2.md": ["validation.bad_value"] });
	});
});

describe("showIssue", () => {
	const files = {
		"ATL-31-session.md": issueText(31, { status: "in_progress", title: '"Session design"' }),
		"ATL-42-sign-in.md": issueText(
			42,
			{
				blocked: "true",
				blocked_reason: '"Waiting"',
				priority: "high",
				estimate: "{ value: 3, unit: points }",
				due: '"2026-12-15"',
				blocked_by: `["${uid(31)}", "${uid(404)}"]`,
			},
			["reviewer: dana"],
		),
		"ATL-7-broken.md": "---\nid: [\n---\n",
	};

	async function show(
		ref: string,
		extra: Parameters<typeof atlas>[0] = files,
	): Promise<Outcome<IssueShow>> {
		return atlas(extra).api.showIssue({ scope, ref });
	}

	it("shows every field, the body, the revision, the diagnostics and the blockers", async () => {
		const result = value(await show("ATL-42"));
		expect(result.project).toMatchObject({ key: "ATL", path: ROOT });
		expect(result.issue).toMatchObject({
			uid: uid(42),
			id: "ATL-42",
			status: "todo",
			blocked: true,
			blocked_reason: "Waiting",
			priority: "high",
			estimate: { value: 3, unit: "points" },
			due: "2026-12-15",
			created_at: "2026-11-29T10:00:00Z",
			project_uid: ATLAS_UID,
			blocked_by: [uid(31), uid(404)],
			body: "\nBody of 42.\n",
			state: "ok",
			valid: true,
		});
		expect(result.issue.revision).toMatch(/^sha256:[0-9a-f]{64}$/);
		expect(result.issue.diagnostics.map((d) => d.code)).toStrictEqual([
			"link.unresolved",
			"metadata.unknown_key",
		]);
		expect(result.blockers).toStrictEqual([
			{
				uid: uid(31),
				resolved: true,
				id: "ATL-31",
				title: "Session design",
				status: "in_progress",
			},
			{ uid: uid(404), resolved: false, id: null, title: null, status: null },
		]);
	});

	it.each(["atl-42", "ATL-042", " ATL-42 ", uid(42).toUpperCase()])("finds %s", async (ref) => {
		expect(value(await show(ref)).issue.id).toBe("ATL-42");
	});

	it("finds a file whose frontmatter can't be read by its file name, and shows it as invalid", async () => {
		const result = value(await show("ATL-7"));
		expect(result.issue).toMatchObject({
			id: null,
			file: ".shipfr/issues/ATL-7-broken.md",
			state: "invalid",
			valid: false,
			body: null,
		});
		expect(result.issue.diagnostics.map((d) => d.code)).toStrictEqual(["malformed.yaml"]);
	});

	it("doesn't fall back to the file name when another file has the id", async () => {
		const result = value(
			await show("ATL-7", {
				"ATL-7-renamed.md": issueText(70),
				"ATL-8-moved.md": issueText(80, { id: '"ATL-7"' }),
			}),
		);
		expect(result.issue.file).toBe(".shipfr/issues/ATL-8-moved.md");
	});

	it("fails for an ID two files share, listing both UIDs", async () => {
		const result = await show("ATL-3", {
			"ATL-3-a.md": issueText(3),
			"ATL-3-b.md": issueText(4, { id: '"ATL-3"' }),
		});
		expect(result).toStrictEqual({
			ok: false,
			error: {
				code: "identity.ambiguous_id",
				message: "2 files have the id ATL-3: .shipfr/issues/ATL-3-a.md, .shipfr/issues/ATL-3-b.md.",
				hint: "Show one by its UID. To resolve it, give one of them a new id.",
				details: {
					ref: "ATL-3",
					candidates: [
						{ uid: uid(3), id: "ATL-3", title: "Issue 3", file: ".shipfr/issues/ATL-3-a.md" },
						{ uid: uid(4), id: "ATL-3", title: "Issue 4", file: ".shipfr/issues/ATL-3-b.md" },
					],
				},
			},
		});
	});

	it("fails for a UID two files share", async () => {
		const result = await show(uid(3), {
			"ATL-3.md": issueText(3),
			"ATL-4.md": issueText(3, { id: '"ATL-4"' }),
		});
		expect(result).toMatchObject({
			ok: false,
			error: {
				code: "identity.ambiguous_id",
				hint: "To resolve it, give the copied file a new uid.",
			},
		});
	});

	it("fails for an issue that isn't there", async () => {
		expect(await show("ATL-99")).toStrictEqual({
			ok: false,
			error: {
				code: "not_found.issue",
				message: "No issue in ATL has the id ATL-99.",
				hint: "Run `shipfr issue list` to see the project's issues.",
				details: { ref: "ATL-99" },
			},
		});
		expect(await show(uid(99))).toMatchObject({ ok: false, error: { code: "not_found.issue" } });
	});

	it.each(["42", "ATL", "ATL-0", "ATL-", "issue 42", ""])("refuses the ref %j", async (ref) => {
		expect(await show(ref)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
	});
});

describe("issue counts", () => {
	it("count every issue file, valid or not, in project list and show", async () => {
		const { api } = atlas({ "ATL-1.md": issueText(1), "broken.md": "nope\n" });
		expect(value(await api.listProjects()).projects[0]?.issue_count).toBe(2);
		expect(value(await api.showProject(scope)).issue_count).toBe(2);
	});

	it("are null for a missing project or an issues folder that can't be listed", async () => {
		const { ports, api } = atlas({});
		ports.content.unlistable.set(ROOT, "permission denied");
		expect(value(await api.showProject(scope)).issue_count).toBeNull();
		ports.content.descriptors.delete(ROOT);
		expect(value(await api.listProjects()).projects[0]).toMatchObject({
			state: "missing",
			issue_count: null,
		});
	});
});

describe("listing by label, assignee and type (SHIP-282.8)", () => {
	const files = {
		"ATL-1-one.md": issueText(1, { labels: "[ux, API]", assignee: "dana", type: "bug" }),
		"ATL-2-two.md": issueText(2, { labels: "[api]", assignee: "ship-cl", status: "done" }),
		"ATL-3-three.md": issueText(3, { labels: "[docs]", assignee: "Dana", type: "feature" }),
		"ATL-4-four.md": issueText(4),
		// Its labels break their rule, so a label filter keeps it, as a status filter keeps an unreadable status.
		"ATL-5-five.md": issueText(5, { labels: "7" }),
	};
	const ids = (result: IssueList): (string | null)[] => result.issues.map((issue) => issue.id);

	it("keeps issues with any of the values, ignoring case, each value list comma-separated", async () => {
		const { api } = atlas(files);
		expect(ids(value(await api.listIssues({ scope, label: ["Api"] })))).toEqual([
			"ATL-1",
			"ATL-2",
			"ATL-5",
		]);
		expect(ids(value(await api.listIssues({ scope, label: ["docs,ux"] })))).toEqual([
			"ATL-1",
			"ATL-3",
			"ATL-5",
		]);
		expect(ids(value(await api.listIssues({ scope, assignee: ["DANA"] })))).toEqual([
			"ATL-1",
			"ATL-3",
		]);
		expect(ids(value(await api.listIssues({ scope, type: ["Bug", "feature"] })))).toEqual([
			"ATL-1",
			"ATL-3",
		]);
	});

	it("combines every filter, status included, and names them in the result", async () => {
		const { api } = atlas(files);
		const result = value(
			await api.listIssues({
				scope,
				label: ["api", "API"],
				assignee: ["dana", "ship-cl"],
				status: ["todo"],
				type: ["BUG"],
			}),
		);
		expect(ids(result)).toEqual(["ATL-1"]);
		expect(result).toMatchObject({
			status_filter: ["todo"],
			label_filter: ["api"],
			assignee_filter: ["dana", "ship-cl"],
			type_filter: ["bug"],
		});
		const none = value(await api.listIssues({ scope }));
		expect(none).not.toHaveProperty("label_filter");
	});

	it("binds the filters into the cursor", async () => {
		const { api } = atlas(files);
		const first = value(await api.listIssues({ scope, label: ["api"], limit: 1 }));
		expect(ids(first)).toEqual(["ATL-1"]);
		const cursor = first.next_cursor ?? "";
		expect(ids(value(await api.listIssues({ scope, label: ["api"], limit: 1, cursor })))).toEqual([
			"ATL-2",
		]);
		const other = await api.listIssues({ scope, label: ["docs"], limit: 1, cursor });
		expect(other.ok).toBe(false);
	});

	it("refuses an empty value", async () => {
		const { api } = atlas(files);
		const refused = await api.listIssues({ scope, label: ["ux,"] });
		expect(refused.ok ? null : refused.error).toMatchObject({
			code: "invalid_input",
			details: { field: "label" },
		});
	});
});
