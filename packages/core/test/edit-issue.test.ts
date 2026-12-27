import type { EditIssueInput, IssueEdit, Outcome, ShipfrError } from "@shipfr/contracts";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { sideKey } from "../src/edit-issue.ts";
import { createShipfr, PortFailure } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MEMORY_MTIME,
	MEMORY_WRITTEN_MTIME,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function atlas(
	files: Record<string, string | { unreadable: string }> = {},
	descriptor = descriptorText(ATLAS_UID, "ATL", "Atlas"),
) {
	const content = new MemoryContent().descriptor(ROOT, descriptor);
	for (const [name, text] of Object.entries(files)) content.issue(ROOT, name, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api = createShipfr(ports);
	const edit = (input: Omit<EditIssueInput, "scope">): Promise<Outcome<IssueEdit>> =>
		api.editIssue({ scope, ...input });
	const text = (name: string): string => decoder.decode(content.issueBytes(ROOT, name));
	return { ports, content, edit, text };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

const ONE = "ATL-1-one.md";
const revisionOfText = (text: string): string => revisionOf(encoder.encode(text));

describe("editIssue", () => {
	it("sets the status, splicing only its value, under the project lock", async () => {
		const original = issueText(1, {}, ["# a comment", "reviewer: dana"]);
		const { edit, text, content, ports } = atlas({ [ONE]: original });
		const result = value(await edit({ ref: "ATL-1", status: "in_progress" }));
		const edited = original.replace("status: todo", "status: in_progress");
		expect(text(ONE)).toBe(edited);
		expect(result).toStrictEqual({
			project: { uid: ATLAS_UID, key: "ATL", name: "Atlas", path: ROOT, state: "ok" },
			issue: expect.objectContaining({
				uid: uid(1),
				id: "ATL-1",
				status: "in_progress",
				file: `.shipfr/issues/${ONE}`,
				state: "ok",
				valid: true,
				revision: revisionOfText(edited),
				updated_at: MEMORY_WRITTEN_MTIME,
			}),
			change: "replaced",
			changes: [{ field: "status", previous: "todo", value: "in_progress" }],
			move: { from: "todo", to: "in_progress", check: false, override: null },
			previous_status: "todo",
			previous_revision: revisionOfText(original),
			revision: revisionOfText(edited),
		});
		expect(content.issueWrites).toStrictEqual([
			{ root: ROOT, name: ONE, fields: [{ key: "status", value: "in_progress" }], locked: true },
		]);
		expect(ports.locks.taken).toStrictEqual([ATLAS_UID]);
	});

	it.each([
		["a lowercase ID", "atl-1", "done"],
		["a UID", uid(1), "done"],
		["a label", "ATL-1", "In Progress"],
		["a hyphenated slug", "ATL-1", "in-progress"],
		["a label in another case", "ATL-1", "to do"],
	])("finds the issue by %s and writes the slug", async (_what, ref, status) => {
		const { edit, text } = atlas({ [ONE]: issueText(1, { status: "review" }) });
		const result = value(await edit({ ref, status }));
		const slug = status === "done" ? "done" : status === "to do" ? "todo" : "in_progress";
		expect(result.issue.status).toBe(slug);
		expect(text(ONE)).toContain(`\nstatus: ${slug}\n`);
	});

	it("keeps the value's quoting style", async () => {
		const { edit, text } = atlas({ [ONE]: issueText(1, { status: '"todo"' }) });
		value(await edit({ ref: "ATL-1", status: "review" }));
		expect(text(ONE)).toContain('\nstatus: "review"\n');
	});

	it("writes nothing when the issue already has the status", async () => {
		const original = issueText(1, { status: "review" });
		const { edit, content } = atlas({ [ONE]: original });
		const result = value(await edit({ ref: "ATL-1", status: "Review" }));
		expect(result).toMatchObject({
			change: "unchanged",
			previous_status: "review",
			previous_revision: revisionOfText(original),
			revision: revisionOfText(original),
			issue: { updated_at: MEMORY_MTIME },
		});
		expect(content.issueWrites).toStrictEqual([]);
	});

	it("accepts the full expected revision, or its first 12 digits in any case", async () => {
		const original = issueText(1);
		const revision = revisionOfText(original);
		for (const expected of [revision, revision.slice(0, 19), revision.slice(0, 19).toUpperCase()]) {
			const { edit } = atlas({ [ONE]: original });
			expect(
				value(await edit({ ref: "ATL-1", status: "done", expected_revision: expected })).change,
			).toBe("replaced");
		}
	});

	it("fails with conflict.stale_revision, before any write, when the expected revision doesn't match", async () => {
		const original = issueText(1);
		const { edit, content } = atlas({ [ONE]: original });
		const old = revisionOfText(issueText(1, { title: '"Older title"' }));
		expect(
			error(await edit({ ref: "ATL-1", status: "done", expected_revision: old })),
		).toStrictEqual({
			code: "conflict.stale_revision",
			message: `ATL-1 changed since revision ${old.slice(0, 19)}: it is now ${revisionOfText(original).slice(0, 19)}. Nothing was written.`,
			hint: "Run `shipfr issue show ATL-1` to see the change, then edit again.",
			details: {
				file: `.shipfr/issues/${ONE}`,
				expected_revision: old,
				current_revision: revisionOfText(original),
			},
		});
		expect(content.issueWrites).toStrictEqual([]);
	});

	it("checks the revision before the same-status shortcut", async () => {
		const { edit } = atlas({ [ONE]: issueText(1) });
		const stale = `sha256:${"0".repeat(64)}`;
		expect(error(await edit({ ref: "ATL-1", status: "todo", expected_revision: stale })).code).toBe(
			"conflict.stale_revision",
		);
	});

	it("never overwrites a change made after core read the file", async () => {
		const original = issueText(1);
		const changed = issueText(1, { title: '"Changed in an editor"' });
		const { edit, content, text } = atlas({ [ONE]: original });
		content.beforeIssueWrite = (root, name) => {
			content.issue(root, name, changed);
		};
		const failed = error(await edit({ ref: "ATL-1", status: "done" }));
		expect(failed.code).toBe("conflict.stale_revision");
		expect(failed.details).toMatchObject({
			expected_revision: revisionOfText(original),
			current_revision: revisionOfText(changed),
		});
		expect(text(ONE)).toBe(changed);
		expect(content.issueWrites).toStrictEqual([]);
	});

	it.each([
		["an invalid value", { [ONE]: issueText(1, { priority: "soon" }) }, "validation.bad_value"],
		[
			"a missing required key",
			{ [ONE]: issueText(1, { created_at: null }) },
			"validation.missing_key",
		],
		["malformed YAML", { [ONE]: "---\nstatus: [todo\n---\n" }, "malformed.yaml"],
		["no frontmatter", { [ONE]: "# Just a document\n" }, "refused.no_frontmatter"],
		[
			"another project's uid",
			{ [ONE]: issueText(1, { project_uid: `"${uid(77)}"` }) },
			"validation.project_mismatch",
		],
		[
			"a duplicate uid",
			{ [ONE]: issueText(1), "ATL-2-copy.md": issueText(1, { id: '"ATL-2"' }) },
			"identity.duplicate_uid",
		],
		[
			"a self block",
			{ [ONE]: issueText(1, { blocked_by: `["${uid(1)}"]` }) },
			"validation.bad_value",
		],
	])(
		"refuses a file with %s with validation.failed and its diagnostics",
		async (_what, files, code) => {
			const { edit, content } = atlas(files);
			const failed = error(await edit({ ref: "ATL-1", status: "done" }));
			expect(failed).toMatchObject({
				code: "validation.failed",
				message: `ATL-1 (.shipfr/issues/${ONE}) has problems, so ShipFR won't write it until they are fixed.`,
				details: { file: `.shipfr/issues/${ONE}` },
			});
			const diagnostics = failed.details?.diagnostics as { code: string }[];
			expect(diagnostics.map((d) => d.code)).toContain(code);
			expect(content.issueWrites).toStrictEqual([]);
		},
	);

	it("refuses an unreadable entry", async () => {
		const { edit } = atlas({ [ONE]: { unreadable: "it is a symbolic link" } });
		expect(error(await edit({ ref: "ATL-1", status: "done" }))).toMatchObject({
			code: "validation.failed",
			details: { diagnostics: [expect.objectContaining({ code: "file.unreadable" })] },
		});
	});

	it("refuses a newer-schema issue with schema.unsupported", async () => {
		const { edit, content } = atlas({ [ONE]: issueText(1, { schema_version: "2" }) });
		expect(error(await edit({ ref: "ATL-1", status: "done" }))).toMatchObject({
			code: "schema.unsupported",
			details: { file: `.shipfr/issues/${ONE}` },
		});
		expect(content.issueWrites).toStrictEqual([]);
	});

	it("writes despite warnings and notes", async () => {
		const { edit } = atlas({
			"ATL-9-renamed.md": issueText(
				1,
				{
					blocked_by: `["${uid(55)}"]`,
				},
				["stauts: typo"],
			),
		});
		const result = value(await edit({ ref: "ATL-1", status: "done" }));
		expect(result.change).toBe("replaced");
		expect(result.issue.diagnostics.map((d) => d.code).sort()).toStrictEqual([
			"identity.file_name_mismatch",
			"link.unresolved",
			"metadata.unknown_key",
		]);
	});

	it("fails a shared readable ID as ambiguous, and edits each by UID", async () => {
		const { edit, text } = atlas({
			"ATL-1-a.md": issueText(1),
			"ATL-1-b.md": issueText(2, { id: '"ATL-1"' }),
		});
		expect(error(await edit({ ref: "ATL-1", status: "done" }))).toMatchObject({
			code: "identity.ambiguous_id",
			hint: "Edit one by its UID. To resolve it, give one of them a new id.",
		});
		value(await edit({ ref: uid(2), status: "done" }));
		expect(text("ATL-1-b.md")).toContain("status: done");
		expect(text("ATL-1-a.md")).toContain("status: todo");
	});

	it.each([
		["an alias", ["s: &s todo"], "status: *s", "refused.value_alias"],
		["an anchor", [], "status: &s todo", "refused.value_anchor"],
		["a tag", [], "status: !!str todo", "refused.value_tag"],
	])("refuses a status written as %s with edit.refused", async (_what, before, line, code) => {
		const original = issueText(1, { status: null }, [...before, line]);
		const { edit, text } = atlas({ [ONE]: original });
		const failed = error(await edit({ ref: "ATL-1", status: "done" }));
		expect(failed).toMatchObject({
			code: "edit.refused",
			details: { file: `.shipfr/issues/${ONE}`, diagnostics: [expect.objectContaining({ code })] },
		});
		expect(text(ONE)).toBe(original);
	});

	it.each([
		["a newer schema", "schema_version: 1", "schema_version: 2", "schema.unsupported"],
		["an invalid key", 'key: "ATL"', 'key: "atl"', "validation.failed"],
	])("refuses every write in a project whose descriptor has %s", async (_what, from, to, code) => {
		const descriptor = descriptorText(ATLAS_UID, "ATL", "Atlas").replace(from, to);
		const { edit, content } = atlas({ [ONE]: issueText(1) }, descriptor);
		const failed = error(await edit({ ref: "ATL-1", status: "done" }));
		expect(failed).toMatchObject({ code, details: { file: ".shipfr/project.md" } });
		expect(content.issueWrites).toStrictEqual([]);
	});

	it("fails with not_found.issue for an unknown issue", async () => {
		const { edit } = atlas({ [ONE]: issueText(1) });
		expect(error(await edit({ ref: "ATL-2", status: "done" })).code).toBe("not_found.issue");
	});

	it.each([
		[{ ref: "ATL-1", status: "nope" }, '"nope" is not a status.'],
		[{ ref: "not an id", status: "done" }, '"not an id" is not an issue reference'],
		[
			{ ref: "ATL-1", status: "done", expected_revision: "sha256:abc" },
			'"sha256:abc" is not a revision',
		],
		[{ ref: "ATL-1", status: "done", expected_revision: "0".repeat(64) }, "is not a revision"],
	])("rejects bad input before taking the lock: %o", async (input, message) => {
		const { edit, ports } = atlas({ [ONE]: issueText(1) });
		const failed = error(await edit(input));
		expect(failed.code).toBe("invalid_input");
		expect(failed.message).toContain(message);
		expect(ports.locks.taken).toStrictEqual([]);
	});

	it("fails with project.unavailable for a project missing on disk (SHIP-300.7)", async () => {
		const content = new MemoryContent().folder(ROOT);
		const ports = memoryPorts(
			content,
			new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
		);
		const failed = error(
			await createShipfr(ports).editIssue({
				scope: { cwd: ROOT, project: ATLAS_UID },
				ref: "ATL-1",
				status: "done",
			}),
		);
		expect(failed.code).toBe("project.unavailable");
	});

	it("reports a lock failure from the port as that error", async () => {
		const { ports } = atlas({ [ONE]: issueText(1) });
		const api = createShipfr({
			...ports,
			locks: {
				withProjectLock: async () => {
					throw new PortFailure({ code: "store.locked", message: "held" });
				},
			},
		});
		expect(error(await api.editIssue({ scope, ref: "ATL-1", status: "done" })).code).toBe(
			"store.locked",
		);
	});
});

describe("editIssue: title, priority, assignee and due", () => {
	const RICH = issueText(1, {}, [
		"priority: high",
		"assignee: 'dana' # owner",
		'due: "2026-12-15"',
		"reviewer: lee",
	]);

	it("sets several fields in one write, splicing only their values", async () => {
		const { edit, text, content } = atlas({ [ONE]: RICH });
		const result = value(
			await edit({
				ref: "ATL-1",
				title: "A new title",
				status: "review",
				priority: "Urgent",
				assignee: "ship-cl",
				due: "2027-01-31",
			}),
		);
		const edited = RICH.replace('title: "Issue 1"', 'title: "A new title"')
			.replace("status: todo", "status: review")
			.replace("priority: high", "priority: urgent")
			.replace("assignee: 'dana'", "assignee: 'ship-cl'")
			.replace('due: "2026-12-15"', 'due: "2027-01-31"');
		expect(text(ONE)).toBe(edited);
		expect(result).toMatchObject({
			change: "replaced",
			changes: [
				{ field: "title", previous: "Issue 1", value: "A new title" },
				{ field: "status", previous: "todo", value: "review" },
				{ field: "priority", previous: "high", value: "urgent" },
				{ field: "assignee", previous: "dana", value: "ship-cl" },
				{ field: "due", previous: "2026-12-15", value: "2027-01-31" },
			],
			issue: { title: "A new title", status: "review", priority: "urgent", assignee: "ship-cl" },
			previous_status: "todo",
			previous_revision: revisionOfText(RICH),
			revision: revisionOfText(edited),
		});
		expect(content.issueWrites).toHaveLength(1);
	});

	it("clears optional fields with null in place of the value", async () => {
		const { edit, text } = atlas({ [ONE]: RICH });
		const result = value(await edit({ ref: "ATL-1", priority: null, assignee: null, due: null }));
		expect(text(ONE)).toBe(
			RICH.replace("priority: high", "priority: null")
				.replace("assignee: 'dana'", "assignee: null")
				.replace('due: "2026-12-15"', "due: null"),
		);
		expect(result.changes).toStrictEqual([
			{ field: "priority", previous: "high", value: null },
			{ field: "assignee", previous: "dana", value: null },
			{ field: "due", previous: "2026-12-15", value: null },
		]);
		expect(result.issue).toMatchObject({ priority: null, assignee: null });
	});

	it("inserts missing keys before the closing delimiter, quoting a new date", async () => {
		const original = issueText(1);
		const { edit, text } = atlas({ [ONE]: original });
		value(await edit({ ref: "ATL-1", due: "2026-12-31", priority: "low", assignee: "dana" }));
		expect(text(ONE)).toBe(
			original.replace(
				"---\n\nBody",
				'priority: low\nassignee: dana\ndue: "2026-12-31"\n---\n\nBody',
			),
		);
	});

	it("sends only the fields that differ, and writes nothing when none do", async () => {
		const { edit, content } = atlas({ [ONE]: RICH });
		const partly = value(await edit({ ref: "ATL-1", title: "Issue 1", priority: "medium" }));
		expect(partly.changes).toStrictEqual([
			{ field: "priority", previous: "high", value: "medium" },
		]);
		expect(content.issueWrites[0]?.fields).toStrictEqual([{ key: "priority", value: "medium" }]);

		const { edit: again, content: untouched } = atlas({ [ONE]: RICH });
		const none = value(
			await again({ ref: "ATL-1", title: "Issue 1", assignee: "dana", due: "2026-12-15" }),
		);
		expect(none).toMatchObject({
			change: "unchanged",
			changes: [],
			revision: revisionOfText(RICH),
		});
		expect(untouched.issueWrites).toStrictEqual([]);
	});

	it("treats clearing a value that is already empty as no change", async () => {
		const { edit, content } = atlas({ [ONE]: issueText(1, {}, ["assignee: ~"]) });
		const result = value(await edit({ ref: "ATL-1", assignee: null, due: null }));
		expect(result.change).toBe("unchanged");
		expect(content.issueWrites).toStrictEqual([]);
	});

	it("checks the revision before deciding nothing changes", async () => {
		const { edit } = atlas({ [ONE]: RICH });
		const stale = `sha256:${"0".repeat(64)}`;
		const failed = error(
			await edit({ ref: "ATL-1", title: "Issue 1", priority: "high", expected_revision: stale }),
		);
		expect(failed.code).toBe("conflict.stale_revision");
	});

	it.each([
		"2026",
		"3.5",
		"true",
		"no",
		"null",
		"~",
		"- a list?",
		"# not a comment",
		"*star",
		"&amp",
		"!bang",
		'"quoted"',
		"'single'",
		"key: value",
		"hash # inside",
		"Ünïcödé 👀 タイトル",
	])("writes the title %j so that it reads back as the same string", async (title) => {
		const { edit, ports } = atlas({ [ONE]: issueText(1, { title: "Plain" }) });
		value(await edit({ ref: "ATL-1", title, assignee: title }));
		const shown = value(await createShipfr(ports).showIssue({ scope, ref: "ATL-1" }));
		expect(shown.issue).toMatchObject({ title, assignee: title, valid: true, diagnostics: [] });
	});

	it.each([
		[{ title: "" }, "title can't be cleared or empty"],
		[{ title: "   " }, "title can't be cleared or empty"],
		[{ title: null }, "title can't be cleared or empty"],
		[{ status: null }, "status can't be cleared"],
		[{ title: " padded" }, "is not a valid title"],
		[{ title: "two\nlines" }, "is not a valid title"],
		[{ title: "tab\there" }, "is not a valid title"],
		[{ assignee: "" }, "is not a valid assignee"],
		[{ assignee: "dana " }, "is not a valid assignee"],
		[{ assignee: `a${String.fromCharCode(0x2028)}b` }, "is not a valid assignee"],
		[{ priority: "p0" }, '"p0" is not a priority. Use one of urgent, high, medium, low.'],
		[{ due: "2026-02-30" }, "is not a date"],
		[{ due: "2026-1-5" }, "is not a date"],
		[{ due: "tomorrow" }, "is not a date"],
		[{}, "Nothing to change"],
	])("rejects %o before taking the lock", async (fields, message) => {
		const { edit, ports, text } = atlas({ [ONE]: RICH });
		// A JSON client can send null for any field; core refuses it for the title and status.
		const input = { ref: "ATL-1", ...fields } as unknown as Omit<EditIssueInput, "scope">;
		const failed = error(await edit(input));
		expect(failed.code).toBe("invalid_input");
		expect(failed.message).toContain(message);
		expect(ports.locks.taken).toStrictEqual([]);
		expect(text(ONE)).toBe(RICH);
	});

	it.each([
		[
			"an alias",
			["p: &p high", "priority: *p"],
			{ priority: "low" },
			"refused.value_alias",
			"priority",
		],
		["an anchor", ["assignee: &a dana"], { assignee: "lee" }, "refused.value_anchor", "assignee"],
		["a tag", ["due: !!str 2026-12-15"], { due: "2026-12-31" }, "refused.value_tag", "due"],
		[
			"a block",
			["assignee: >-", "  dana"],
			{ assignee: null },
			"refused.value_multiline",
			"assignee",
		],
	])("refuses a field written as %s, naming the key", async (_what, lines, fields, code, key) => {
		const original = issueText(1, {}, lines);
		const { edit, text } = atlas({ [ONE]: original });
		const failed = error(await edit({ ref: "ATL-1", title: "New", ...fields }));
		expect(failed).toMatchObject({
			code: "edit.refused",
			hint: `Write \`${key}\` as one plain value in an editor; the problem below says what stops ShipFR.`,
			details: { diagnostics: [expect.objectContaining({ code, key })] },
		});
		expect(text(ONE)).toBe(original);
	});

	it("refuses a multi-line title, which is already invalid", async () => {
		const original = issueText(1, { title: "|" }, []).replace(
			"title: |\n",
			"title: |\n  two\n  lines\n",
		);
		const { edit, text } = atlas({ [ONE]: original });
		expect(error(await edit({ ref: "ATL-1", title: "One line" })).code).toBe("validation.failed");
		expect(text(ONE)).toBe(original);
	});

	it.each([
		["an invalid file", issueText(1, { priority: "soon" }), "validation.failed"],
		["a newer schema", issueText(1, { schema_version: "2" }), "schema.unsupported"],
		["malformed YAML", "---\ntitle: [x\n---\n", "validation.failed"],
	])("refuses a field edit of %s untouched", async (_what, original, code) => {
		const { edit, text } = atlas({ [ONE]: original });
		expect(error(await edit({ ref: "ATL-1", priority: "high" })).code).toBe(code);
		expect(text(ONE)).toBe(original);
	});

	it("never overwrites a change made after core read the file, for any field", async () => {
		const changed = RICH.replace("reviewer: lee", "reviewer: kim");
		const { edit, content, text } = atlas({ [ONE]: RICH });
		content.beforeIssueWrite = (root, name) => {
			content.issue(root, name, changed);
		};
		expect(error(await edit({ ref: "ATL-1", due: "2027-01-01" })).code).toBe(
			"conflict.stale_revision",
		);
		expect(text(ONE)).toBe(changed);
	});
});

describe("editIssue: labels, estimate and body", () => {
	const LISTS = issueText(1, {}, [
		"labels:",
		"  - backend",
		"  - security",
		"# about reviewer",
		"reviewer: lee",
	]);

	it("adds and removes labels in one write, deleting and inserting only item lines", async () => {
		const { edit, text, content } = atlas({ [ONE]: LISTS });
		const result = value(
			await edit({
				ref: "ATL-1",
				add_labels: ["ux", "ux"],
				remove_labels: ["backend"],
				priority: "high",
			}),
		);
		expect(text(ONE)).toBe(
			LISTS.replace("  - backend\n", "")
				.replace("  - security\n", "  - security\n  - ux\n")
				.replace("reviewer: lee\n", "reviewer: lee\npriority: high\n"),
		);
		expect(result.changes).toStrictEqual([
			{ field: "priority", previous: null, value: "high" },
			{ field: "labels", previous: ["backend", "security"], value: ["security", "ux"] },
		]);
		expect(result.issue.labels).toStrictEqual(["security", "ux"]);
		expect(content.issueWrites).toHaveLength(1);
	});

	it("replaces the whole list, and writes a new one as one flow line", async () => {
		const { edit, text } = atlas({ [ONE]: LISTS, "ATL-2-two.md": issueText(2) });
		value(await edit({ ref: "ATL-1", labels: ["security", "docs"] }));
		expect(text(ONE)).toBe(
			LISTS.replace("  - backend\n  - security\n", "  - security\n  - docs\n"),
		);
		value(await edit({ ref: "ATL-2", labels: ["a", "b c"] }));
		expect(text("ATL-2-two.md")).toBe(issueText(2, { labels: "[a, b c]" }));
	});

	it.each([
		["a clear", { labels: null }],
		["an empty list", { labels: [] }],
		["removing every label", { remove_labels: ["backend", "security"] }],
	])("writes null in place of the list for %s", async (_what, fields) => {
		const { edit, text } = atlas({ [ONE]: LISTS });
		const result = value(await edit({ ref: "ATL-1", ...fields }));
		expect(text(ONE)).toBe(LISTS.replace("labels:\n  - backend\n  - security\n", "labels: null\n"));
		expect(result.changes).toStrictEqual([
			{ field: "labels", previous: ["backend", "security"], value: [] },
		]);
	});

	it.each([
		["adding a label already there", { add_labels: ["backend"] }],
		["removing a label that isn't there", { remove_labels: ["nope"] }],
		["the same list", { labels: ["backend", "security"] }],
	])("writes nothing for %s", async (_what, fields) => {
		const { edit, text, content } = atlas({ [ONE]: LISTS });
		expect(value(await edit({ ref: "ATL-1", ...fields })).change).toBe("unchanged");
		expect(text(ONE)).toBe(LISTS);
		expect(content.issueWrites).toStrictEqual([]);
	});

	it("sets, changes and clears the estimate, keeping its form", async () => {
		const block = issueText(1, {}, ["estimate:", "  value: 3", "  unit: points"]);
		const { edit, text } = atlas({ [ONE]: block, "ATL-2-two.md": issueText(2) });
		const result = value(await edit({ ref: "ATL-1", estimate: { value: 2.5, unit: "Day" } }));
		expect(text(ONE)).toBe(
			block.replace("value: 3", "value: 2.5").replace("unit: points", "unit: days"),
		);
		expect(result.changes).toStrictEqual([
			{
				field: "estimate",
				previous: { value: 3, unit: "points" },
				value: { value: 2.5, unit: "days" },
			},
		]);
		value(await edit({ ref: "ATL-1", estimate: null }));
		expect(text(ONE)).toBe(issueText(1, {}, ["estimate: null"]));
		value(await edit({ ref: "ATL-2", estimate: { value: 1, unit: "hour" } }));
		expect(text("ATL-2-two.md")).toBe(issueText(2, { estimate: "{ value: 1, unit: hours }" }));
		expect(value(await edit({ ref: "ATL-2", estimate: { value: 1, unit: "hours" } })).change).toBe(
			"unchanged",
		);
	});

	it("replaces the body, keeping every frontmatter byte, and reports the text as written", async () => {
		const crlf = issueText(1).replaceAll("\n", "\r\n");
		const { edit, content } = atlas({ [ONE]: crlf });
		const result = value(
			await edit({
				ref: "ATL-1",
				body: "# New\n\nText.\n",
				expected_revision: revisionOfText(crlf),
			}),
		);
		const bytes = decoder.decode(content.issueBytes(ROOT, ONE));
		expect(bytes).toBe(`${crlf.slice(0, crlf.indexOf("---\r\n", 5) + 5)}# New\r\n\r\nText.\r\n`);
		expect(result.changes).toStrictEqual([
			{ field: "body", previous: "\r\nBody of 1.\r\n", value: "# New\r\n\r\nText.\r\n" },
		]);
		expect(result.issue.title).toBe("Issue 1");
	});

	it("refuses a new body without the revision read, before the lock, even as a dry run (ADR 0035)", async () => {
		const { edit, ports, text } = atlas({ [ONE]: LISTS });
		for (const extra of [{}, { dry_run: true }, { title: "Also" }]) {
			expect(error(await edit({ ref: "ATL-1", body: "Blind.\n", ...extra }))).toStrictEqual({
				code: "invalid_input",
				message:
					"Setting the whole body replaces text you must have read, so it needs the revision you read (expected_revision). Nothing was written.",
				hint: "Run `shipfr issue show ATL-1` and send its revision as expected_revision (--expected-revision in the CLI).",
				details: { field: "expected_revision", reason: "revision_required" },
			});
		}
		expect(ports.locks.taken).toStrictEqual([]);
		expect(text(ONE)).toBe(LISTS);
	});

	it("names the project the caller named in the refusal's command, as they named it", async () => {
		const { ports } = atlas({ [ONE]: LISTS });
		const api = createShipfr(ports);
		const hint = async (project: string): Promise<string | undefined> =>
			error(await api.editIssue({ scope: { cwd: "/", project }, ref: "ATL-1", body: "Blind.\n" }))
				.hint;
		for (const project of ["ATL", ATLAS_UID]) {
			expect(await hint(project)).toBe(
				`Run \`shipfr issue show ATL-1 --project ${project}\` and send its revision as expected_revision (--expected-revision in the CLI).`,
			);
		}
	});

	it("treats a body that differs only in its newlines as unchanged, and lists only what was written", async () => {
		const crlf = issueText(1).replaceAll("\n", "\r\n");
		const { edit, text } = atlas({ [ONE]: crlf });
		const alone = value(
			await edit({ ref: "ATL-1", body: "\nBody of 1.\n", expected_revision: revisionOfText(crlf) }),
		);
		expect(alone).toMatchObject({ change: "unchanged", changes: [] });
		const withTitle = value(
			await edit({
				ref: "ATL-1",
				body: "\nBody of 1.\n",
				title: "T",
				expected_revision: revisionOfText(crlf),
			}),
		);
		expect(withTitle.changes).toStrictEqual([{ field: "title", previous: "Issue 1", value: "T" }]);
		expect(text(ONE)).toBe(crlf.replace('title: "Issue 1"', 'title: "T"'));
	});

	it("checks the revision before deciding a label or body edit changes nothing", async () => {
		const { edit } = atlas({ [ONE]: LISTS });
		const stale = `sha256:${"0".repeat(64)}`;
		for (const fields of [{ add_labels: ["backend"] }, { body: "\nBody of 1.\n" }]) {
			expect(error(await edit({ ref: "ATL-1", ...fields, expected_revision: stale })).code).toBe(
				"conflict.stale_revision",
			);
		}
	});

	it.each([
		[{ labels: ["a", "a"] }, 'The label "a" is given more than once.'],
		[{ labels: ["a"], add_labels: ["b"] }, "not both"],
		[{ add_labels: ["a"], remove_labels: ["a"] }, 'The label "a" is both added and removed.'],
		[{ add_labels: [""] }, "is not a valid label"],
		[{ add_labels: [" a"] }, "is not a valid label"],
		[{ remove_labels: ["a\nb"] }, "is not a valid label"],
		[{ estimate: { value: 0, unit: "points" } }, "is not an estimate value"],
		[{ estimate: { value: -1, unit: "points" } }, "is not an estimate value"],
		[{ estimate: { value: Number.NaN, unit: "points" } }, "is not an estimate value"],
		[{ estimate: { value: Number.POSITIVE_INFINITY, unit: "days" } }, "is not an estimate value"],
		[{ estimate: { value: "3", unit: "points" } }, "is not an estimate value"],
		[{ estimate: { value: 3, unit: "weeks" } }, '"weeks" is not an estimate unit'],
		// A unit is the table's own word, never a name every object inherits.
		[{ estimate: { value: 3, unit: "constructor" } }, '"constructor" is not an estimate unit'],
		[{ estimate: { value: 3, unit: "__proto__" } }, '"__proto__" is not an estimate unit'],
		[{ estimate: { value: 3, unit: "toString" } }, '"toString" is not an estimate unit'],
		[{ body: "a\0b" }, "without NUL characters"],
		[{ add_labels: [], remove_labels: [] }, "Nothing to change"],
	])("rejects %o before taking the lock", async (fields, message) => {
		const { edit, ports, text } = atlas({ [ONE]: LISTS });
		const input = { ref: "ATL-1", ...fields } as unknown as Omit<EditIssueInput, "scope">;
		const failed = error(await edit(input));
		expect(failed.code).toBe("invalid_input");
		expect(failed.message).toContain(message);
		expect(ports.locks.taken).toStrictEqual([]);
		expect(text(ONE)).toBe(LISTS);
	});

	it.each([
		[
			"a comment inside",
			["labels:", "  - a # why"],
			"refused.value_comment",
			"Move the comment out of `labels`",
		],
		["an anchor", ["labels: &l [a]"], "refused.value_anchor", "Write `labels` as one plain value"],
		["a tag", ["labels: !!seq [a]"], "refused.value_tag", "Write `labels` as one plain value"],
	])("refuses labels written with %s, untouched", async (_what, lines, code, hint) => {
		const original = issueText(1, {}, lines);
		const { edit, text } = atlas({ [ONE]: original });
		const failed = error(await edit({ ref: "ATL-1", add_labels: ["b"], title: "New" }));
		expect(failed).toMatchObject({
			code: "edit.refused",
			details: { diagnostics: [expect.objectContaining({ code, key: "labels" })] },
		});
		expect(failed.hint).toContain(hint);
		expect(text(ONE)).toBe(original);
	});

	it.each([
		["an invalid file", issueText(1, { labels: "[a, 2]" }), "validation.failed"],
		["a newer schema", issueText(1, { schema_version: "2" }), "schema.unsupported"],
		["malformed YAML", "---\ntitle: [x\n---\n", "validation.failed"],
		["a duplicate uid", issueText(1), "validation.failed"],
	])("refuses a label, estimate or body edit of %s untouched", async (what, original, code) => {
		const files: Record<string, string> = { [ONE]: original };
		if (what === "a duplicate uid") files["ATL-2-copy.md"] = issueText(1, { id: '"ATL-2"' });
		const { edit, text } = atlas(files);
		for (const fields of [
			{ add_labels: ["x"] },
			{ estimate: { value: 1, unit: "days" } },
			{ body: "x", expected_revision: revisionOfText(original) },
		]) {
			expect(error(await edit({ ref: "ATL-1", ...fields })).code).toBe(code);
		}
		expect(text(ONE)).toBe(original);
	});

	it("never overwrites a change made after core read the file, for a body edit", async () => {
		const changed = LISTS.replace("reviewer: lee", "reviewer: kim");
		const { edit, content, text } = atlas({ [ONE]: LISTS });
		content.beforeIssueWrite = (root, name) => {
			content.issue(root, name, changed);
		};
		expect(
			error(await edit({ ref: "ATL-1", body: "New\n", expected_revision: revisionOfText(LISTS) }))
				.code,
		).toBe("conflict.stale_revision");
		expect(text(ONE)).toBe(changed);
	});
});

describe("sideKey", () => {
	it("keeps a key that fits, so a receipt written before still replays", () => {
		expect(sideKey("k-unrelate", 1)).toBe("k-unrelate:side-1");
		const fits = "a".repeat(118);
		expect(sideKey(fits, 2)).toBe(`${fits}:side-2`);
	});

	it("gives two long keys alike in their first 118 characters different side keys", () => {
		const shared = "a".repeat(118);
		const one = sideKey(`${shared}-one`, 1);
		const two = sideKey(`${shared}-two`, 1);
		expect(one).not.toBe(two);
		expect(one).toBe(`h-${revisionOf(new TextEncoder().encode(`${shared}-one`)).slice(7)}:side-1`);
		expect(sideKey(`${shared}-one`, 1)).toBe(one);
		expect(sideKey("b".repeat(128), 9999).length).toBeLessThanOrEqual(128);
	});
});

describe("editIssue: description (SHIP-427)", () => {
	const body = [
		"",
		"Why.",
		"",
		"## Acceptance criteria",
		"",
		"- [ ] AC-1 One",
		"",
		"## Notes",
		"",
		"Kept.",
		"",
	].join("\n");
	const file = (text = body): string => `${issueText(1).split("\n\n")[0]}\n${text}`;

	it("writes the changed lines alone, as the body's change, and names who and where from", async () => {
		const { edit, text, content, ports } = atlas({ [ONE]: file() });
		const result = value(
			await edit({
				ref: "ATL-1",
				description: "Why, exactly.",
				expected_revision: revisionOfText(file()),
				actor: "dana",
				via: "web",
			}),
		);
		expect(text(ONE)).toBe(file(body.replace("Why.", "Why, exactly.")));
		expect(result.changes.map((change) => change.field)).toStrictEqual(["body"]);
		expect(content.issueWrites).toHaveLength(1);
		expect(ports.events.changes.at(-1)).toMatchObject({
			kind: "issue.edited",
			fields: ["body"],
			actor: "dana",
			via: "web",
		});
	});

	it("needs the revision read, and refuses one the file has moved past, writing nothing", async () => {
		const { edit, text } = atlas({ [ONE]: file() });
		expect(error(await edit({ ref: "ATL-1", description: "New." }))).toMatchObject({
			code: "invalid_input",
			details: { field: "expected_revision", reason: "revision_required" },
		});
		const stale = await edit({
			ref: "ATL-1",
			// A refused text too: a stale caller hears of the revision first.
			description: "New.\n\n## Plan",
			expected_revision: revisionOfText("another"),
		});
		expect(error(stale).code).toBe("conflict.stale_revision");
		expect(text(ONE)).toBe(file());
	});

	it("is unchanged for the text the file has, and refused with another change to the body", async () => {
		const { edit, content } = atlas({ [ONE]: file() });
		const expected_revision = revisionOfText(file());
		expect(
			value(await edit({ ref: "ATL-1", description: "\nWhy.\n\n", expected_revision })).change,
		).toBe("unchanged");
		for (const other of [
			{ body: "x" },
			{ section: { name: "Notes", mode: "append" as const, text: "x" } },
			{ task_item: { line: 1, checked: true } },
		]) {
			expect(
				error(await edit({ ref: "ATL-1", description: "x", expected_revision, ...other })),
			).toMatchObject({ code: "invalid_input", details: { field: "description" } });
		}
		expect(content.issueWrites).toStrictEqual([]);
	});

	it("refuses a heading that would take a section over, and a file that isn't valid", async () => {
		const { edit, text } = atlas({ [ONE]: file() });
		expect(
			error(
				await edit({
					ref: "ATL-1",
					description: "Why.\n\n## Plan\n\nMine.",
					expected_revision: revisionOfText(file()),
				}),
			),
		).toMatchObject({
			code: "invalid_input",
			details: { field: "description", reason: "section_heading", line: 3 },
		});
		expect(text(ONE)).toBe(file());
		const broken = file().replace("status: todo", "status: [todo");
		const invalid = atlas({ [ONE]: broken });
		expect(
			error(
				await invalid.edit({
					ref: "ATL-1",
					description: "New.",
					expected_revision: revisionOfText(broken),
				}),
			).code,
		).toBe("validation.failed");
		expect(invalid.text(ONE)).toBe(broken);
	});

	it("answers a second send of one key with the first's result, whoever and wherever it says it is", async () => {
		const { edit, content } = atlas({ [ONE]: file() });
		const asked = {
			ref: "ATL-1",
			description: "New.",
			expected_revision: revisionOfText(file()),
			idempotency_key: "one-key",
		};
		const first = value(await edit({ ...asked, via: "web" }));
		const again = value(await edit(asked));
		expect(again.revision).toBe(first.revision);
		expect(content.issueWrites).toHaveLength(1);
	});
});
