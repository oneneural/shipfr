import type { EditIssueInput, IssueEdit, Outcome, ShipfrError } from "@shipfr/contracts";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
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
			}),
			change: "replaced",
			previous_status: "todo",
			previous_revision: revisionOfText(original),
			revision: revisionOfText(edited),
		});
		expect(content.statusWrites).toStrictEqual([
			{ root: ROOT, name: ONE, status: "in_progress", locked: true },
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
		});
		expect(content.statusWrites).toStrictEqual([]);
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
		expect(content.statusWrites).toStrictEqual([]);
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
		content.beforeStatusWrite = (root, name) => {
			content.issue(root, name, changed);
		};
		const failed = error(await edit({ ref: "ATL-1", status: "done" }));
		expect(failed.code).toBe("conflict.stale_revision");
		expect(failed.details).toMatchObject({
			expected_revision: revisionOfText(original),
			current_revision: revisionOfText(changed),
		});
		expect(text(ONE)).toBe(changed);
		expect(content.statusWrites).toStrictEqual([]);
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
			expect(content.statusWrites).toStrictEqual([]);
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
		expect(content.statusWrites).toStrictEqual([]);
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
		["an alias", ["s: &s todo"], "status: *s", "refused.status_alias"],
		["an anchor", [], "status: &s todo", "refused.status_anchor"],
		["a tag", [], "status: !!str todo", "refused.status_tag"],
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
		expect(content.statusWrites).toStrictEqual([]);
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

	it("fails with not_found.project for a project missing on disk", async () => {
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
		expect(failed.code).toBe("not_found.project");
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
