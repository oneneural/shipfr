import type { Outcome, ShipfrError } from "@shipfr/contracts";
import { parseSource } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { EPIC, parseEpicRef } from "../src/epics.ts";
import { createShipfr, PortFailure } from "../src/index.ts";
import { nextRecordId, viewRecord } from "../src/planning-records.ts";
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

// ADR 0031 (calls 1 to 3): epic files in `.shipfr/epics/`, `epic_uid` on issues, a sub-issue's copied epic and the
// derived progress, built on the milestone's rules.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const decoder = new TextDecoder();
const E1_UID = "019b3fa1-2ce8-7000-8000-0000000000e1";
const E2_UID = "019b3fa1-2ce8-7000-8000-0000000000e2";
const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-112233445566";

/** An epic file as a person writes it. */
function epicText(
	id: string,
	epicUid: string,
	changes: Record<string, string | null> = {},
	body = "\nWhat it delivers.\n",
): string {
	const keys: Record<string, string | null> = {
		schema_version: "1",
		uid: `"${epicUid}"`,
		id: `"${id}"`,
		project_uid: `"${ATLAS_UID}"`,
		title: `"Epic ${id}"`,
		status: "open",
		...changes,
	};
	const lines = Object.entries(keys)
		.filter(([, value]) => value !== null)
		.map(([key, value]) => `${key}: ${value}`);
	return `---\n${lines.join("\n")}\n---\n${body}`;
}

function atlas(issues: Record<string, string> = {}, epics: Record<string, string> = {}) {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	for (const [name, text] of Object.entries(issues)) content.issue(ROOT, name, text);
	for (const [name, text] of Object.entries(epics)) content.epic(ROOT, name, text);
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

/** The codes of a successful outcome's warnings. */
function warned<T>(outcome: Outcome<T>): string[] {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.warnings.map((w) => w.code);
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

/** Issue `ATL-<n>` in a status, in an epic when one is given. */
function filed(
	n: number,
	status: string,
	epic?: string,
	extra: Record<string, string> = {},
): string {
	return issueText(n, {
		status,
		...(epic === undefined ? {} : { epic_uid: `"${epic}"` }),
		...extra,
	});
}

/** epic-1 with five issues (done, todo, in progress, canceled, todo), epic-2 with none, and one issue in neither. */
function planned() {
	return atlas(
		{
			"ATL-1-one.md": filed(1, "done", E1_UID),
			"ATL-2-two.md": filed(2, "todo", E1_UID),
			"ATL-3-three.md": filed(3, "in_progress", E1_UID),
			"ATL-4-four.md": filed(4, "canceled", E1_UID),
			"ATL-5-five.md": filed(5, "todo", E1_UID),
			"ATL-6-six.md": filed(6, "todo"),
		},
		{
			"epic-1-sign-in.md": epicText("epic-1", E1_UID, { title: '"Sign in"' }),
			"epic-2-billing.md": epicText("epic-2", E2_UID, { title: '"Billing"', due: '"2027-01-15"' }),
		},
	);
}

describe("epic references and IDs", () => {
	it("reads an ID in any case, with leading zeros, or a UID; epic-0 is no epic", () => {
		expect(value(parseEpicRef("EPIC-03"))).toMatchObject({ kind: "id", id: "epic-3" });
		expect(value(parseEpicRef(E1_UID.toUpperCase()))).toMatchObject({ kind: "uid", uid: E1_UID });
		expect(error(parseEpicRef("epic-0")).code).toBe("invalid_input");
		expect(error(parseEpicRef("m-1")).code).toBe("invalid_input");
		expect(error(parseEpicRef("epic-")).code).toBe("invalid_input");
	});

	it("numbers a new epic one past the highest ID or file name, epic-1 when there is none", () => {
		const read = (name: string, text: string) =>
			viewRecord(EPIC, name, {
				kind: "read",
				source: parseSource(new TextEncoder().encode(text)),
				modifiedAt: null,
			});
		expect(nextRecordId(EPIC, [])).toBe("epic-1");
		expect(nextRecordId(EPIC, [read("epic-4-x.md", epicText("epic-2", E1_UID))])).toBe("epic-5");
		// An id that breaks its rule still counts: `EPIC-07` is taken.
		expect(nextRecordId(EPIC, [read("notes.md", epicText("EPIC-07", E1_UID))])).toBe("epic-8");
	});
});

describe("epic create", () => {
	it("writes ADR 0031's example, with its due date quoted as a milestone's", async () => {
		const { api, content } = atlas();
		const created = value(
			await api.createEpic({
				scope,
				title: "Sign in",
				due: "2027-01-15",
				body: "\nPeople sign in with an email code or Google.\n",
			}),
		);
		expect(created.epic).toMatchObject({
			uid: NEW_UID,
			id: "epic-1",
			title: "Sign in",
			status: "open",
			due: "2027-01-15",
			file: ".shipfr/epics/epic-1-sign-in.md",
			valid: true,
			progress: { done: 0, open: 0, total: 0, canceled: 0, by_status: [] },
		});
		expect(content.epicText(ROOT, "epic-1-sign-in.md")).toBe(
			[
				"---",
				"schema_version: 1",
				`uid: "${NEW_UID}"`,
				'id: "epic-1"',
				`project_uid: "${ATLAS_UID}"`,
				'title: "Sign in"',
				"status: open",
				'created_at: "2026-11-29T12:34:56Z"',
				'due: "2027-01-15"',
				"---",
				"",
				"People sign in with an email code or Google.",
				"",
			].join("\n"),
		);
	});

	it("continues from the highest ID, refuses a bad value before writing, and repeats a keyed call", async () => {
		const { api, content } = planned();
		expect(error(await api.createEpic({ scope, title: "  " })).code).toBe("invalid_input");
		expect(error(await api.createEpic({ scope, title: "X", status: "closed" })).code).toBe(
			"invalid_input",
		);
		expect(error(await api.createEpic({ scope, title: "X", due: "2026-02-30" })).code).toBe(
			"invalid_input",
		);
		expect(content.epicWrites).toStrictEqual([]);
		const first = value(
			await api.createEpic({ scope, title: "Search", status: "Canceled", idempotency_key: KEY }),
		);
		expect(first.epic).toMatchObject({ id: "epic-3", status: "canceled" });
		const again = value(
			await api.createEpic({ scope, title: "Search", status: "Canceled", idempotency_key: KEY }),
		);
		expect(again).toStrictEqual(first);
		expect(content.epicWrites).toHaveLength(1);
	});

	it("settles a create that landed before its process stopped, and answers its key from the file", async () => {
		const { api, ports, content } = planned();
		ports.runtime.endFailure = new PortFailure({ code: "store.locked", message: "stopped here" });
		expect(error(await api.createEpic({ scope, title: "Launch", idempotency_key: KEY })).code).toBe(
			"store.locked",
		);
		ports.runtime.endFailure = undefined;
		expect([...ports.runtime.writes.values()]).toMatchObject([
			{ operation: "epic.create", file: "epic-3-launch.md", state: "open" },
		]);
		const again = value(await api.createEpic({ scope, title: "Launch", idempotency_key: KEY }));
		expect(again.epic).toMatchObject({ id: "epic-3", file: ".shipfr/epics/epic-3-launch.md" });
		expect([...ports.runtime.writes.values()]).toStrictEqual([]);
		expect(content.settled).toMatchObject([{ file: "epic-3-launch.md", direction: "forward" }]);
		expect(content.epicWrites).toHaveLength(1);
	});
});

describe("epic list and show", () => {
	it("lists nothing, and makes no folder, in a project without epics", async () => {
		const { api, content } = atlas({ "ATL-1-one.md": filed(1, "todo") });
		expect(value(await api.listEpics({ scope }))).toMatchObject({ epics: [], total: 0 });
		expect(content.epics.size).toBe(0);
	});

	it("lists each epic's status and done out of the non-canceled issues, by ID", async () => {
		const { api } = planned();
		const listed = value(await api.listEpics({ scope }));
		expect(
			listed.epics.map(({ id, title, status, due, progress }) => ({
				id,
				title,
				status,
				due,
				progress,
			})),
		).toStrictEqual([
			{
				id: "epic-1",
				title: "Sign in",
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
				id: "epic-2",
				title: "Billing",
				status: "open",
				due: "2027-01-15",
				progress: { done: 0, open: 0, total: 0, canceled: 0, by_status: [] },
			},
		]);
		expect(listed.epics[0]).not.toHaveProperty("body");
	});

	it("shows one epic with its issues by state in workflow order, then ID", async () => {
		const { api } = planned();
		const shown = value(await api.showEpic({ scope, ref: "EPIC-1" }));
		expect(shown.epic).toMatchObject({ id: "epic-1", body: "\nWhat it delivers.\n" });
		expect(shown.issues.map((i) => i.id)).toStrictEqual([
			"ATL-2",
			"ATL-5",
			"ATL-3",
			"ATL-1",
			"ATL-4",
		]);
		expect(error(await api.showEpic({ scope, ref: "epic-9" })).code).toBe("not_found.epic");
	});

	it("lists an invalid file with its diagnostics, flags duplicates and a name that doesn't match, and never writes it", async () => {
		const { api, content } = atlas(
			{},
			{
				"epic-1-a.md": epicText("epic-1", E1_UID, { status: "closed" }),
				"epic-2-b.md": epicText("epic-2", E2_UID),
				"epic-3-c.md": epicText("epic-2", uid(77)),
				"epic-4-d.md": epicText("epic-0", uid(78)),
				"epic-5-e.md": epicText("epic-5", uid(79), { project_uid: `"${uid(9)}"` }),
			},
		);
		const listed = value(await api.listEpics({ scope }));
		expect(
			listed.epics.map((e) => [e.file.split("/").pop(), e.state, e.diagnostics.map((d) => d.code)]),
		).toStrictEqual([
			["epic-1-a.md", "invalid", ["validation.bad_value"]],
			["epic-2-b.md", "ok", ["identity.duplicate_id"]],
			["epic-3-c.md", "ok", ["identity.file_name_mismatch", "identity.duplicate_id"]],
			// An id that breaks its rule sorts by its file name's number.
			["epic-4-d.md", "invalid", ["validation.bad_value"]],
			["epic-5-e.md", "invalid", ["validation.project_mismatch"]],
		]);
		const before = content.epicText(ROOT, "epic-1-a.md");
		const refused = error(await api.editEpic({ scope, ref: "epic-1", title: "Again" }));
		expect(refused.code).toBe("validation.failed");
		expect(content.epicText(ROOT, "epic-1-a.md")).toBe(before);
		expect(content.epicWrites).toStrictEqual([]);
	});
});

describe("epic edit", () => {
	it("cancels an epic with open issues, keeps its progress, and changes only that value", async () => {
		const { api, content } = planned();
		const before = content.epicText(ROOT, "epic-1-sign-in.md");
		const edited = value(await api.editEpic({ scope, ref: "epic-1", status: "canceled" }));
		expect(edited).toMatchObject({
			change: "replaced",
			changes: [{ field: "status", previous: "open", value: "canceled" }],
			epic: { status: "canceled", progress: { done: 1, total: 4 } },
		});
		expect(content.epicText(ROOT, "epic-1-sign-in.md")).toBe(
			before.replace("status: open", "status: canceled"),
		);
	});

	it("sets and clears the due date, retitles, and says when nothing changed", async () => {
		const { api, content } = planned();
		value(await api.editEpic({ scope, ref: "epic-1", due: "2027-02-01", title: "Signing in" }));
		expect(content.epicText(ROOT, "epic-1-sign-in.md")).toContain('due: "2027-02-01"');
		expect(content.epicText(ROOT, "epic-1-sign-in.md")).toContain('title: "Signing in"');
		const cleared = value(await api.editEpic({ scope, ref: "epic-1", due: null }));
		expect(cleared.epic.due).toBeNull();
		const same = value(await api.editEpic({ scope, ref: "epic-1", title: "Signing in" }));
		expect(same).toMatchObject({ change: "unchanged", changes: [] });
	});

	it("checks the revision and asks for a change", async () => {
		const { api, content } = planned();
		const stale = error(
			await api.editEpic({
				scope,
				ref: "epic-1",
				status: "done",
				expected_revision: "sha256:000000000000",
			}),
		);
		expect(stale.code).toBe("conflict.stale_revision");
		expect(error(await api.editEpic({ scope, ref: "epic-1" })).code).toBe("invalid_input");
		expect(content.epicWrites).toStrictEqual([]);
	});

	it("settles an edit that landed before its process stopped, and answers its key from the file", async () => {
		const { api, ports, content } = planned();
		const before = content.epicText(ROOT, "epic-1-sign-in.md");
		ports.runtime.endFailure = new PortFailure({ code: "store.locked", message: "stopped here" });
		expect(
			error(await api.editEpic({ scope, ref: "epic-1", status: "done", idempotency_key: KEY }))
				.code,
		).toBe("store.locked");
		ports.runtime.endFailure = undefined;
		expect([...ports.runtime.writes.values()]).toMatchObject([
			{ operation: "epic.edit", file: "epic-1-sign-in.md", state: "open" },
		]);
		const again = value(
			await api.editEpic({ scope, ref: "epic-1", status: "done", idempotency_key: KEY }),
		);
		expect(again).toMatchObject({ change: "replaced", epic: { status: "done" } });
		expect([...ports.runtime.writes.values()]).toStrictEqual([]);
		expect(content.epicText(ROOT, "epic-1-sign-in.md")).toBe(
			before.replace("status: open", "status: done"),
		);
		expect(content.epicWrites).toHaveLength(1);
	});

	it("journals the write under the lock and says the epics changed", async () => {
		const { api, ports } = planned();
		value(await api.editEpic({ scope, ref: "epic-1", status: "done", idempotency_key: KEY }));
		expect(ports.runtime.calls).toContain("begin epic.edit epic-1-sign-in.md");
		expect([...ports.runtime.writes.values()]).toStrictEqual([]);
		expect(ports.events.changes.at(-1)).toMatchObject({
			kind: "project.edited",
			fields: ["epics"],
		});
	});
});

describe("issues and their epic", () => {
	it("issue edit --epic puts an issue in an epic, done or canceled, and --no-epic takes it out", async () => {
		const { api, issue } = planned();
		value(await api.editEpic({ scope, ref: "epic-2", status: "canceled" }));
		const put = value(await api.editIssue({ scope, ref: "ATL-6", epic: "epic-2" }));
		expect(put.changes).toStrictEqual([{ field: "epic_uid", previous: null, value: E2_UID }]);
		expect(issue("ATL-6-six.md")).toContain(`epic_uid: "${E2_UID}"`);
		const shown = value(await api.showIssue({ scope, ref: "ATL-6" }));
		expect(shown.issue.epic_uid).toBe(E2_UID);
		expect(shown.epic).toStrictEqual({
			uid: E2_UID,
			resolved: true,
			id: "epic-2",
			title: "Billing",
			status: "canceled",
		});
		const out = value(await api.editIssue({ scope, ref: "ATL-6", epic: null }));
		expect(out.changes).toStrictEqual([{ field: "epic_uid", previous: E2_UID, value: null }]);
		const after = value(await api.showIssue({ scope, ref: "ATL-6" }));
		expect(after.issue).not.toHaveProperty("epic_uid");
		expect(after).not.toHaveProperty("epic");
	});

	it("refuses an epic that doesn't exist, writing nothing", async () => {
		const { api, issue } = planned();
		const before = issue("ATL-6-six.md");
		expect(error(await api.editIssue({ scope, ref: "ATL-6", epic: "epic-9" })).code).toBe(
			"not_found.epic",
		);
		expect(error(await api.editIssue({ scope, ref: "ATL-6", epic: "m-1" })).code).toBe(
			"invalid_input",
		);
		expect(issue("ATL-6-six.md")).toBe(before);
	});

	it("issue list --epic keeps only its issues, none keeps those in no epic, and both are named", async () => {
		const { api } = planned();
		const one = value(await api.listIssues({ scope, epic: "epic-1" }));
		expect(one.epic_filter).toStrictEqual({ uid: E1_UID, id: "epic-1" });
		expect(one.issues.map((i) => [i.id, i.epic_uid])).toStrictEqual([
			["ATL-1", E1_UID],
			["ATL-2", E1_UID],
			["ATL-3", E1_UID],
			["ATL-4", E1_UID],
			["ATL-5", E1_UID],
		]);
		const none = value(await api.listIssues({ scope, epic: "None" }));
		expect(none.epic_filter).toBe("none");
		expect(none.issues.map((i) => i.id)).toStrictEqual(["ATL-6"]);
		expect(none.issues[0]).not.toHaveProperty("epic_uid");
		expect(error(await api.listIssues({ scope, epic: "epic-9" })).code).toBe("not_found.epic");
	});

	it("warns of an epic_uid that names no epic, and shows it unresolved", async () => {
		const { api } = atlas({ "ATL-1-one.md": filed(1, "todo", uid(99)) });
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.issue.valid).toBe(true);
		expect(shown.issue.diagnostics.map((d) => d.code)).toStrictEqual(["link.epic_unresolved"]);
		expect(shown.epic).toStrictEqual({
			uid: uid(99),
			resolved: false,
			id: null,
			title: null,
			status: null,
		});
		const listed = value(await api.listIssues({ scope }));
		expect(listed.issues[0]?.epic_uid).toBe(uid(99));
	});

	it("reads epic_uid as a UID: anything else makes the issue invalid", async () => {
		const { api } = atlas({ "ATL-1-one.md": issueText(1, { epic_uid: '"epic-1"' }) });
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.issue.state).toBe("invalid");
		expect(shown.issue.diagnostics.map((d) => [d.code, d.key])).toContainEqual([
			"validation.bad_value",
			"epic_uid",
		]);
	});

	it("gives a new sub-issue its parent's epic, unless the create names another or none", async () => {
		const { api, issue } = planned();
		const child = value(await api.createIssue({ scope, title: "Send the code", parent: "ATL-2" }));
		expect(child.issue).toMatchObject({ id: "ATL-2.1", epic_uid: E1_UID });
		expect(issue("ATL-2.1-send-the-code.md")).toContain(`epic_uid: "${E1_UID}"`);
		const other = value(
			await api.createIssue({ scope, title: "Bill it", parent: "ATL-2", epic: "epic-2" }),
		);
		expect(other.issue.epic_uid).toBe(E2_UID);
		const none = value(
			await api.createIssue({ scope, title: "Alone", parent: "ATL-2", epic: null }),
		);
		expect(none.issue).not.toHaveProperty("epic_uid");
		expect(issue("ATL-2.3-alone.md")).not.toContain("epic_uid");
		// A top-level issue gets none unless asked, and moving the parent later doesn't move its child (call 3).
		const top = value(await api.createIssue({ scope, title: "Top" }));
		expect(top.issue).not.toHaveProperty("epic_uid");
		value(await api.editIssue({ scope, ref: "ATL-2", epic: "epic-2" }));
		expect(value(await api.showIssue({ scope, ref: "ATL-2.1" })).issue.epic_uid).toBe(E1_UID);
	});

	it("reads issues as before when .shipfr/epics can't be read: links unresolved, with a warning", async () => {
		const { api, content } = planned();
		content.listEpicFiles = async () => ({
			kind: "unreadable",
			message: ".shipfr/epics is not a folder.",
		});
		const listed = await api.listIssues({ scope });
		expect(listed.ok).toBe(true);
		expect(warned(listed)).toStrictEqual(["epics.unreadable"]);
		expect(value(listed).issues.map((i) => i.id)).toStrictEqual([
			"ATL-1",
			"ATL-2",
			"ATL-3",
			"ATL-4",
			"ATL-5",
			"ATL-6",
		]);
		expect(
			value(await api.listIssues({ scope, epic: "none" })).issues.map((i) => i.id),
		).toStrictEqual(["ATL-6"]);
		// A filter that names an epic needs the folder.
		expect(error(await api.listIssues({ scope, epic: "epic-1" })).code).toBe("io.failure");
		const shown = await api.showIssue({ scope, ref: "ATL-2" });
		expect(warned(shown)).toContain("epics.unreadable");
		expect(value(shown).issue.diagnostics.map((d) => d.code)).toStrictEqual([
			"link.epic_unresolved",
		]);
		expect(value(shown).epic).toMatchObject({ uid: E1_UID, resolved: false });
		const plain = await api.showIssue({ scope, ref: "ATL-6" });
		expect(value(plain)).not.toHaveProperty("epic");
	});

	it("copies a parent's epic that names no epic, with the warning on the create", async () => {
		const { api, issue } = atlas({ "ATL-1-one.md": filed(1, "todo", uid(99)) });
		const created = await api.createIssue({ scope, title: "Child", parent: "ATL-1" });
		expect(value(created).issue.epic_uid).toBe(uid(99));
		expect(warned(created)).toStrictEqual(["link.epic_unresolved"]);
		expect(issue("ATL-1.1-child.md")).toContain(`epic_uid: "${uid(99)}"`);
		// A parent in a real epic gives no warning.
		const { api: other } = planned();
		const fine = await other.createIssue({ scope, title: "Child", parent: "ATL-2" });
		expect(warned(fine)).toStrictEqual([]);
	});

	it("refuses an invalid epic as the target of a new link, with its diagnostics, writing nothing", async () => {
		const { api, issue } = atlas(
			{ "ATL-1-one.md": filed(1, "todo") },
			{
				"epic-1-sign-in.md": epicText("epic-1", E1_UID, { project_uid: `"${uid(42)}"` }),
				"epic-2-billing.md": epicText("epic-2", E2_UID),
				"epic-3-billing.md": epicText("epic-3", E2_UID),
				"epic-4-trips.md": epicText("epic-4", uid(44)),
				"epic-4-twin.md": epicText("epic-4", uid(45)),
			},
		);
		const before = issue("ATL-1-one.md");
		for (const [ref, code] of [
			["epic-1", "validation.project_mismatch"],
			["epic-2", "identity.duplicate_uid"],
		] as const) {
			const refused = error(await api.editIssue({ scope, ref: "ATL-1", epic: ref }));
			expect(refused.code).toBe("validation.failed");
			expect(refused.message).toContain(code);
			expect(
				((refused.details?.diagnostics ?? []) as { code: string }[]).map((d) => d.code),
			).toContain(code);
			expect(error(await api.createIssue({ scope, title: "New", epic: ref })).code).toBe(
				"validation.failed",
			);
		}
		expect(issue("ATL-1-one.md")).toBe(before);
		// Two epics sharing an ID is a warning: each is named by its UID, and takes issues.
		expect(error(await api.editIssue({ scope, ref: "ATL-1", epic: "epic-4" })).code).toBe(
			"identity.ambiguous_id",
		);
		const put = value(await api.editIssue({ scope, ref: "ATL-1", epic: uid(45) }));
		expect(put.changes).toStrictEqual([{ field: "epic_uid", previous: null, value: uid(45) }]);
	});

	it("names the issue's epic in the context pack", async () => {
		const { api } = planned();
		const pack = value(await api.issueContext({ scope, ref: "ATL-2", format: "json" }));
		expect(pack.sections?.issue.epic).toStrictEqual({
			uid: E1_UID,
			resolved: true,
			id: "epic-1",
			title: "Sign in",
			status: "open",
		});
		const text = value(await api.issueContext({ scope, ref: "ATL-2" }));
		expect(text.markdown).toContain("- Epic: epic-1 Sign in (open)");
		const plain = value(await api.issueContext({ scope, ref: "ATL-6", format: "json" }));
		expect(plain.sections?.issue).not.toHaveProperty("epic");
	});
});
