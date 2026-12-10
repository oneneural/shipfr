import { readFileSync } from "node:fs";
import type { Outcome, ShipfrError } from "@shipfr/contracts";
import { parseSource } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import { nextMilestoneId, parseMilestoneRef, viewMilestone } from "../src/milestones.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	NEW_UID,
	uid,
} from "./memory-ports.ts";

// SHIP-282.6, ADR 0017: milestone files, `milestone_uid` on issues and derived progress.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const decoder = new TextDecoder();
const M1_UID = "019b3fa1-2ce8-7000-8000-0000000000a1";
const M2_UID = "019b3fa1-2ce8-7000-8000-0000000000a2";
const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-112233445566";

/** A milestone file as a person or the import writes it. */
function milestoneText(
	id: string,
	milestoneUid: string,
	changes: Record<string, string | null> = {},
	body = "\nWhat it delivers.\n",
): string {
	const keys: Record<string, string | null> = {
		schema_version: "1",
		uid: `"${milestoneUid}"`,
		id: `"${id}"`,
		project_uid: `"${ATLAS_UID}"`,
		title: `"Milestone ${id}"`,
		status: "open",
		...changes,
	};
	const lines = Object.entries(keys)
		.filter(([, value]) => value !== null)
		.map(([key, value]) => `${key}: ${value}`);
	return `---\n${lines.join("\n")}\n---\n${body}`;
}

function atlas(issues: Record<string, string> = {}, milestones: Record<string, string> = {}) {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	for (const [name, text] of Object.entries(issues)) content.issue(ROOT, name, text);
	for (const [name, text] of Object.entries(milestones)) content.milestone(ROOT, name, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api = createShipfr(ports);
	const issue = (name: string): string => decoder.decode(content.issueBytes(ROOT, name));
	return { api, content, ports, issue };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

/** Issue `ATL-<n>` in a status, filed under a milestone when one is given. */
function filed(n: number, status: string, milestone?: string): string {
	return issueText(n, {
		status,
		...(milestone === undefined ? {} : { milestone_uid: `"${milestone}"` }),
	});
}

/** m-1 with five issues (done, todo, in progress, canceled, todo), m-2 with none, and one issue under neither. */
function sprint() {
	return atlas(
		{
			"ATL-1-one.md": filed(1, "done", M1_UID),
			"ATL-2-two.md": filed(2, "todo", M1_UID),
			"ATL-3-three.md": filed(3, "in_progress", M1_UID),
			"ATL-4-four.md": filed(4, "canceled", M1_UID),
			"ATL-5-five.md": filed(5, "todo", M1_UID),
			"ATL-6-six.md": filed(6, "todo"),
		},
		{
			"m-1-email-sign-in.md": milestoneText("m-1", M1_UID, { title: '"Email sign-in"' }),
			"m-2-billing.md": milestoneText("m-2", M2_UID, { title: '"Billing"', due: '"2026-12-20"' }),
		},
	);
}

describe("milestone references and IDs", () => {
	it("reads an ID in any case, with leading zeros, or a UID", () => {
		expect(value(parseMilestoneRef("M-01"))).toMatchObject({ kind: "id", id: "m-1" });
		expect(value(parseMilestoneRef("m-0"))).toMatchObject({ kind: "id", id: "m-0" });
		expect(value(parseMilestoneRef(M1_UID.toUpperCase()))).toMatchObject({
			kind: "uid",
			uid: M1_UID,
		});
		expect(error(parseMilestoneRef("ATL-1")).code).toBe("invalid_input");
		expect(error(parseMilestoneRef("m-")).code).toBe("invalid_input");
	});

	it("numbers a new milestone one past the highest ID or file name, m-1 when there is none", () => {
		const read = (name: string, text: string) =>
			viewMilestone(name, {
				kind: "read",
				source: parseSource(new TextEncoder().encode(text)),
				modifiedAt: null,
			});
		expect(nextMilestoneId([])).toBe("m-1");
		expect(nextMilestoneId([read("m-0-m1.md", milestoneText("m-0", M1_UID))])).toBe("m-1");
		expect(
			nextMilestoneId([
				read("m-6-a.md", milestoneText("m-6", M1_UID)),
				// Breaks its rule (uppercase, leading zero) but still holds its number, as does the name.
				read("m-2-b.md", milestoneText("M-09", M2_UID)),
			]),
		).toBe("m-10");
	});
});

describe("milestone create", () => {
	it("writes ADR 0017's example byte for byte", async () => {
		const { api, content } = atlas();
		const created = value(
			await api.createMilestone({
				scope,
				title: "Email sign-in",
				due: "2026-12-20",
				body: "\nPeople sign in to Atlas with an email address and a one-time code. Done when ATL-42 and its subtasks are done.\n",
			}),
		);
		expect(created.milestone).toMatchObject({
			uid: NEW_UID,
			id: "m-1",
			title: "Email sign-in",
			status: "open",
			due: "2026-12-20",
			file: ".shipfr/milestones/m-1-email-sign-in.md",
			valid: true,
			progress: { done: 0, open: 0, total: 0, canceled: 0, by_status: [] },
		});
		const fixture = readFileSync(
			new URL(
				"../../markdown/test/fixtures/format-v1-records/m-1-email-sign-in.md",
				import.meta.url,
			),
			"utf8",
		)
			.replace(M1_UID, NEW_UID)
			.replace("2026-12-03T15:30:00Z", "2026-11-29T12:34:56Z");
		expect(content.milestoneText(ROOT, "m-1-email-sign-in.md")).toBe(fixture);
	});

	it("continues from the highest ID, refuses a bad value before writing, and repeats a keyed call", async () => {
		const { api, content } = sprint();
		expect(error(await api.createMilestone({ scope, title: "  " })).code).toBe("invalid_input");
		expect(error(await api.createMilestone({ scope, title: "X", status: "closed" })).code).toBe(
			"invalid_input",
		);
		expect(error(await api.createMilestone({ scope, title: "X", due: "2026-02-30" })).code).toBe(
			"invalid_input",
		);
		expect(content.milestoneWrites).toStrictEqual([]);
		const first = value(
			await api.createMilestone({
				scope,
				title: "Café launch!",
				status: "DONE",
				idempotency_key: KEY,
			}),
		);
		expect(first.milestone).toMatchObject({ id: "m-3", status: "done" });
		expect(first.milestone.file).toBe(".shipfr/milestones/m-3-cafe-launch.md");
		const again = value(
			await api.createMilestone({
				scope,
				title: "Café launch!",
				status: "DONE",
				idempotency_key: KEY,
			}),
		);
		expect(again).toStrictEqual(first);
		expect(content.milestoneWrites).toStrictEqual([
			{ name: "m-3-cafe-launch.md", kind: "create", locked: true },
		]);
	});
});

describe("milestone list and show", () => {
	it("lists each milestone's status and done out of total, by ID", async () => {
		const { api } = sprint();
		const listed = value(await api.listMilestones({ scope }));
		expect(listed.total).toBe(2);
		expect(
			listed.milestones.map(({ id, status, due, progress }) => ({ id, status, due, progress })),
		).toStrictEqual([
			{
				id: "m-1",
				status: "open",
				due: null,
				progress: {
					done: 1,
					open: 3,
					total: 4,
					canceled: 1,
					by_status: [
						{ status: "todo", count: 2 },
						{ status: "in_progress", count: 1 },
						{ status: "done", count: 1 },
						{ status: "canceled", count: 1 },
					],
				},
			},
			{
				id: "m-2",
				status: "open",
				due: "2026-12-20",
				progress: { done: 0, open: 0, total: 0, canceled: 0, by_status: [] },
			},
		]);
		// A list row has no body.
		expect(listed.milestones[0]).not.toHaveProperty("body");
	});

	it("shows one milestone with its issues by state in workflow order, then ID", async () => {
		const { api } = sprint();
		const shown = value(await api.showMilestone({ scope, ref: "M-1" }));
		expect(shown.milestone).toMatchObject({ id: "m-1", body: "\nWhat it delivers.\n" });
		expect(shown.issues.map(({ id, status }) => `${id} ${status}`)).toStrictEqual([
			"ATL-2 todo",
			"ATL-5 todo",
			"ATL-3 in_progress",
			"ATL-1 done",
			"ATL-4 canceled",
		]);
		expect(shown.states.map((state) => state.slug)).toContain("todo");
		expect(value(await api.showMilestone({ scope, ref: M2_UID })).issues).toStrictEqual([]);
		expect(error(await api.showMilestone({ scope, ref: "m-9" })).code).toBe("not_found.milestone");
	});

	it("shows an invalid file with its diagnostics, and flags duplicates and a name that doesn't match", async () => {
		const { api } = atlas(
			{},
			{
				"m-1-a.md": milestoneText("m-1", M1_UID, { status: "closed" }),
				"m-2-b.md": milestoneText("m-1", M2_UID),
				"m-3-c.md": milestoneText("m-3", M2_UID, { title: null }),
			},
		);
		const listed = value(await api.listMilestones({ scope }));
		const codes = Object.fromEntries(
			listed.milestones.map((m) => [m.file.split("/").pop(), m.diagnostics.map((d) => d.code)]),
		);
		expect(codes).toStrictEqual({
			"m-1-a.md": ["validation.bad_value", "identity.duplicate_id"],
			"m-2-b.md": [
				"identity.duplicate_uid",
				"identity.file_name_mismatch",
				"identity.duplicate_id",
			],
			"m-3-c.md": ["identity.duplicate_uid", "validation.missing_key"],
		});
		expect(listed.milestones.map((m) => m.valid)).toStrictEqual([false, false, false]);
	});
});

describe("milestone edit", () => {
	it("marks a milestone done with open issues, keeps its progress, and changes only that value", async () => {
		const { api, content } = sprint();
		const before = content.milestoneText(ROOT, "m-1-email-sign-in.md");
		const edited = value(await api.editMilestone({ scope, ref: "m-1", status: "done" }));
		expect(edited.change).toBe("replaced");
		expect(edited.changes).toStrictEqual([{ field: "status", previous: "open", value: "done" }]);
		expect(edited.milestone).toMatchObject({
			status: "done",
			progress: { done: 1, open: 3, total: 4 },
		});
		expect(content.milestoneText(ROOT, "m-1-email-sign-in.md")).toBe(
			before.replace("status: open", "status: done"),
		);
		// The same value again writes nothing.
		const again = value(await api.editMilestone({ scope, ref: "m-1", status: "done" }));
		expect(again.change).toBe("unchanged");
		expect(content.milestoneWrites).toHaveLength(1);
	});

	it("sets and clears the due date, retitles and replaces the body", async () => {
		const { api, content } = sprint();
		const read = value(await api.showMilestone({ scope, ref: "m-1" })).milestone.revision ?? "";
		const before = content.milestoneText(ROOT, "m-1-email-sign-in.md");
		// A whole body replaces what the caller must have read (ADR 0035).
		expect(error(await api.editMilestone({ scope, ref: "m-1", body: "\nBlind.\n" }))).toMatchObject(
			{
				code: "invalid_input",
				details: { field: "expected_revision", reason: "revision_required" },
				hint: "Run `shipfr milestone show m-1` and send its revision as expected_revision (--expected-revision in the CLI).",
			},
		);
		expect(content.milestoneText(ROOT, "m-1-email-sign-in.md")).toBe(before);
		value(
			await api.editMilestone({
				scope,
				ref: "m-1",
				title: "Sign-in by email",
				due: "2027-01-15",
				body: "\nNew scope.\n",
				expected_revision: read,
			}),
		);
		const text = content.milestoneText(ROOT, "m-1-email-sign-in.md");
		expect(text).toContain('title: "Sign-in by email"\n');
		expect(text).toContain('due: "2027-01-15"\n---\n\nNew scope.\n');
		const cleared = value(await api.editMilestone({ scope, ref: "m-1", due: null }));
		expect(cleared.changes).toStrictEqual([{ field: "due", previous: "2027-01-15", value: null }]);
		expect(cleared.milestone.due).toBeNull();
	});

	it("checks the revision, refuses an invalid file, and asks for a change", async () => {
		const { api, content } = sprint();
		const shown = value(await api.showMilestone({ scope, ref: "m-2" }));
		const revision = shown.milestone.revision ?? "";
		content.milestone(ROOT, "m-2-billing.md", milestoneText("m-2", M2_UID, { title: '"Changed"' }));
		const stale = error(
			await api.editMilestone({ scope, ref: "m-2", status: "done", expected_revision: revision }),
		);
		expect(stale.code).toBe("conflict.stale_revision");
		expect(error(await api.editMilestone({ scope, ref: "m-2" })).code).toBe("invalid_input");
		content.milestone(ROOT, "m-2-billing.md", milestoneText("m-2", M2_UID, { status: "later" }));
		expect(error(await api.editMilestone({ scope, ref: "m-2", title: "Y" })).code).toBe(
			"validation.failed",
		);
		expect(error(await api.editMilestone({ scope, ref: "m-7", title: "Y" })).code).toBe(
			"not_found.milestone",
		);
	});

	it("settles a create that landed before its process stopped, and answers its key from the file", async () => {
		const { api, ports, content } = sprint();
		ports.runtime.endFailure = new PortFailure({ code: "store.locked", message: "stopped here" });
		expect(
			error(await api.createMilestone({ scope, title: "Launch", idempotency_key: KEY })).code,
		).toBe("store.locked");
		ports.runtime.endFailure = undefined;
		expect([...ports.runtime.writes.values()]).toMatchObject([
			{ operation: "milestone.create", file: "m-3-launch.md", state: "open" },
		]);
		const again = value(
			await api.createMilestone({ scope, title: "Launch", idempotency_key: KEY }),
		);
		expect(again.milestone).toMatchObject({ id: "m-3", file: ".shipfr/milestones/m-3-launch.md" });
		expect([...ports.runtime.writes.values()]).toStrictEqual([]);
		expect(content.settled).toMatchObject([{ file: "m-3-launch.md", direction: "forward" }]);
		expect(content.milestoneWrites).toHaveLength(1);
	});

	it("journals the write under the lock", async () => {
		const { api, ports } = sprint();
		value(await api.editMilestone({ scope, ref: "m-1", status: "done", idempotency_key: KEY }));
		expect(ports.runtime.calls).toContain("begin milestone.edit m-1-email-sign-in.md");
		expect([...ports.runtime.writes.values()]).toStrictEqual([]);
	});
});

describe("issues and their milestone", () => {
	it("issue edit --milestone files an issue under a milestone, done or not, and --no-milestone clears it", async () => {
		const { api, issue } = sprint();
		value(await api.editMilestone({ scope, ref: "m-2", status: "done" }));
		const filedUnder = value(await api.editIssue({ scope, ref: "ATL-6", milestone: "m-2" }));
		expect(filedUnder.changes).toStrictEqual([
			{ field: "milestone_uid", previous: null, value: M2_UID },
		]);
		expect(issue("ATL-6-six.md")).toContain(`milestone_uid: "${M2_UID}"\n`);
		const shown = value(await api.showIssue({ scope, ref: "ATL-6" }));
		expect(shown.issue.milestone_uid).toBe(M2_UID);
		expect(shown.milestone).toStrictEqual({
			uid: M2_UID,
			resolved: true,
			id: "m-2",
			title: "Billing",
			status: "done",
		});
		const cleared = value(await api.editIssue({ scope, ref: "ATL-6", milestone: null }));
		expect(cleared.changes).toStrictEqual([
			{ field: "milestone_uid", previous: M2_UID, value: null },
		]);
		expect(issue("ATL-6-six.md")).toContain("milestone_uid: null\n");
		expect(value(await api.showIssue({ scope, ref: "ATL-6" })).milestone).toBeNull();
	});

	it("refuses a milestone that doesn't exist, writing nothing", async () => {
		const { api, content } = sprint();
		expect(error(await api.editIssue({ scope, ref: "ATL-6", milestone: "m-9" })).code).toBe(
			"not_found.milestone",
		);
		expect(error(await api.editIssue({ scope, ref: "ATL-6", milestone: "nine" })).code).toBe(
			"invalid_input",
		);
		expect(content.issueWrites).toStrictEqual([]);
	});

	it("issue list --milestone keeps only its issues, and names it", async () => {
		const { api } = sprint();
		const listed = value(await api.listIssues({ scope, milestone: "m-1" }));
		expect(listed.issues.map((i) => i.id)).toStrictEqual([
			"ATL-1",
			"ATL-2",
			"ATL-3",
			"ATL-4",
			"ATL-5",
		]);
		expect(listed.milestone_filter).toStrictEqual({ uid: M1_UID, id: "m-1" });
		const todo = value(await api.listIssues({ scope, milestone: "m-1", status: ["todo"] }));
		expect(todo.issues.map((i) => i.id)).toStrictEqual(["ATL-2", "ATL-5"]);
		expect(value(await api.listIssues({ scope, milestone: "m-2" })).issues).toStrictEqual([]);
		expect(error(await api.listIssues({ scope, milestone: "m-9" })).code).toBe(
			"not_found.milestone",
		);
		expect(value(await api.listIssues({ scope })).milestone_filter).toBeUndefined();
	});

	it("warns of a milestone_uid that names no milestone, and shows it unresolved", async () => {
		const { api } = sprint();
		const gone = "019b3fa1-2ce8-7000-8000-0000000000ff";
		const { api: other } = atlas({ "ATL-7-seven.md": filed(7, "todo", gone) });
		const shown = value(await other.showIssue({ scope, ref: "ATL-7" }));
		expect(shown.issue.diagnostics.map((d) => d.code)).toStrictEqual(["link.milestone_unresolved"]);
		expect(shown.issue.valid).toBe(true);
		expect(shown.milestone).toStrictEqual({
			uid: gone,
			resolved: false,
			id: null,
			title: null,
			status: null,
		});
		const listed = value(await api.listIssues({ scope }));
		expect(listed.issues.flatMap((i) => i.diagnostics)).toStrictEqual([]);
	});

	it("reads milestone_uid as a UID", async () => {
		const { api } = atlas({ "ATL-8-eight.md": issueText(8, { milestone_uid: "m-1" }) });
		const shown = value(await api.showIssue({ scope, ref: "ATL-8" }));
		expect(shown.issue.diagnostics.map((d) => [d.code, d.key])).toStrictEqual([
			["validation.bad_value", "milestone_uid"],
		]);
		expect(uid(8)).toBe(shown.issue.uid);
	});
});
