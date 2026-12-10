import type { Outcome, ShipfrError } from "@shipfr/contracts";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import { parseViewRef } from "../src/views.ts";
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

// ADR 0031 (call 11): saved views in `.shipfr/views/`, a query and never issues, the same in every client.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const V1_UID = "019b3fa1-2ce8-7000-8000-0000000000d1";
const V2_UID = "019b3fa1-2ce8-7000-8000-0000000000d2";
const E1_UID = "019b3fa1-2ce8-7000-8000-0000000000e1";
const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-112233445566";

/** A view file as a person writes it. */
function viewText(id: string, viewUid: string, lines: readonly string[], body = ""): string {
	return [
		"---",
		"schema_version: 1",
		`uid: "${viewUid}"`,
		`id: "${id}"`,
		`project_uid: "${ATLAS_UID}"`,
		...lines,
		"---",
		body,
	].join("\n");
}

const OPEN_BUGS = viewText("view-2", V2_UID, [
	'name: "Open bugs"',
	"query:",
	"  type: [bug]",
	"  status: [todo, in_progress]",
	"sort: priority",
	"direction: desc",
	"layout: list",
	'created_at: "2026-12-08T10:00:00Z"',
]);

/** Six issues: bugs and features in several states, priorities and labels; ATL-6 in epic-1. */
function atlas(views: Record<string, string> = {}) {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	const issues: [number, Record<string, string>][] = [
		[1, { type: "bug", status: "todo", priority: "low", labels: "[web]" }],
		[2, { type: "bug", status: "in_progress", priority: "urgent" }],
		[3, { type: "bug", status: "done", priority: "high" }],
		[4, { type: "feature", status: "todo", priority: "high", labels: "[web]" }],
		[5, { type: "bug", status: "todo", priority: "medium", labels: "[api]" }],
		[6, { type: "feature", status: "todo", epic_uid: `"${E1_UID}"` }],
	];
	for (const [n, changes] of issues)
		content.issue(ROOT, `ATL-${n}-issue.md`, issueText(n, changes));
	content.epic(
		ROOT,
		"epic-1-sign-in.md",
		[
			"---",
			"schema_version: 1",
			`uid: "${E1_UID}"`,
			'id: "epic-1"',
			`project_uid: "${ATLAS_UID}"`,
			'title: "Sign in"',
			"status: open",
			"---",
			"",
		].join("\n"),
	);
	for (const [name, text] of Object.entries(views)) content.view(ROOT, name, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	return { api: createShipfr(ports), content, ports };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function warned<T>(outcome: Outcome<T>): string[] {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.warnings.map((w) => w.code);
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

async function ids(
	api: ReturnType<typeof atlas>["api"],
	ask: Record<string, unknown>,
): Promise<string[]> {
	const listed = value(await api.listIssues({ scope, ...ask }));
	return listed.issues.map((issue) => issue.id ?? "");
}

describe("view references", () => {
	it("reads an ID in any case or a UID", () => {
		expect(value(parseViewRef("VIEW-02"))).toMatchObject({ kind: "id", id: "view-2" });
		expect(value(parseViewRef(V1_UID))).toMatchObject({ kind: "uid", uid: V1_UID });
		expect(error(parseViewRef("epic-1")).code).toBe("invalid_input");
	});
});

describe("view save", () => {
	it("writes ADR 0031's example: the query's lists on one line, sort, direction and layout", async () => {
		const { api, content } = atlas();
		const saved = value(
			await api.saveView({
				scope,
				name: "Open bugs in this cycle",
				query: { type: ["bug"], status: ["todo,in_progress"], cycle: "current" },
				sort: "priority",
				direction: "desc",
				layout: "list",
			}),
		);
		expect(saved.view).toMatchObject({
			uid: NEW_UID,
			id: "view-1",
			name: "Open bugs in this cycle",
			query: { status: ["todo", "in_progress"], cycle: ["current"], type: ["bug"] },
			sort: "priority",
			direction: "desc",
			layout: "list",
			file: ".shipfr/views/view-1-open-bugs-in-this-cycle.md",
			valid: true,
			diagnostics: [],
		});
		expect(content.viewText(ROOT, "view-1-open-bugs-in-this-cycle.md")).toBe(
			[
				"---",
				"schema_version: 1",
				`uid: "${NEW_UID}"`,
				'id: "view-1"',
				`project_uid: "${ATLAS_UID}"`,
				'name: "Open bugs in this cycle"',
				"query:",
				"  status: [todo, in_progress]",
				"  cycle: [current]",
				"  type: [bug]",
				"sort: priority",
				"direction: desc",
				"layout: list",
				'created_at: "2026-11-29T12:34:56Z"',
				"---",
				"",
			].join("\n"),
		);
	});

	it("stores the query, never issues, and leaves out what filters nothing or the manual order", async () => {
		const { api, content } = atlas();
		value(await api.saveView({ scope, name: "Everything", query: {}, sort: "manual" }));
		const text = content.viewText(ROOT, "view-1-everything.md");
		expect(text).not.toContain("query");
		expect(text).not.toContain("sort");
		expect(text).not.toMatch(/ATL-\d/);
		for (const n of [2, 3, 4, 5, 6]) expect(text).not.toContain(uid(n));
	});

	it("refuses a bad value before writing, and repeats a keyed call", async () => {
		const { api, content } = atlas({ "view-2-open-bugs.md": OPEN_BUGS });
		for (const bad of [
			{ name: " " },
			{ name: "X", query: { colour: ["red"] } },
			{ name: "X", query: { priority: ["soon"] } },
			{ name: "X", query: { epic: ["banana"] } },
			{ name: "X", query: { blocked: "yes" } },
			{ name: "X", sort: "colour" },
			{ name: "X", layout: "grid" },
		]) {
			expect(error(await api.saveView({ scope, ...bad } as never)).code).toBe("invalid_input");
		}
		expect(content.viewWrites).toStrictEqual([]);
		const first = value(
			await api.saveView({ scope, name: "Web", query: { label: ["web"] }, idempotency_key: KEY }),
		);
		expect(first.view.id).toBe("view-3");
		const again = value(
			await api.saveView({ scope, name: "Web", query: { label: ["web"] }, idempotency_key: KEY }),
		);
		expect(again).toStrictEqual(first);
		expect(content.viewWrites).toHaveLength(1);
	});

	it("settles a save that landed before its process stopped, and answers its key from the file", async () => {
		const { api, ports, content } = atlas();
		ports.runtime.endFailure = new PortFailure({ code: "store.locked", message: "stopped here" });
		expect(error(await api.saveView({ scope, name: "Bugs", idempotency_key: KEY })).code).toBe(
			"store.locked",
		);
		ports.runtime.endFailure = undefined;
		expect([...ports.runtime.writes.values()]).toMatchObject([
			{ operation: "view.save", file: "view-1-bugs.md", state: "open" },
		]);
		const again = value(await api.saveView({ scope, name: "Bugs", idempotency_key: KEY }));
		expect(again.view).toMatchObject({ id: "view-1", file: ".shipfr/views/view-1-bugs.md" });
		expect([...ports.runtime.writes.values()]).toStrictEqual([]);
		expect(content.settled).toMatchObject([{ file: "view-1-bugs.md", direction: "forward" }]);
		expect(content.viewWrites).toHaveLength(1);
		expect(ports.events.changes.at(-1)).toMatchObject({
			kind: "project.edited",
			fields: ["views"],
		});
	});
});

describe("view list and show", () => {
	it("lists nothing, and makes no folder, in a project without views", async () => {
		const { api, content } = atlas();
		expect(value(await api.listViews({ scope }))).toMatchObject({ views: [], total: 0 });
		expect(content.views.size).toBe(0);
	});

	it("lists each view with its query as written, by ID, and shows one with its body", async () => {
		const { api } = atlas({
			"view-2-open-bugs.md": OPEN_BUGS,
			"view-1-web.md": viewText(
				"view-1",
				V1_UID,
				['name: "Web"', "query: { label: web, priority: [1] }"],
				"\nMine.\n",
			),
		});
		const listed = value(await api.listViews({ scope }));
		expect(listed.views.map(({ id, name, query }) => ({ id, name, query }))).toStrictEqual([
			{ id: "view-1", name: "Web", query: { label: ["web"], priority: ["1"] } },
			{
				id: "view-2",
				name: "Open bugs",
				query: { status: ["todo", "in_progress"], type: ["bug"] },
			},
		]);
		expect(listed.views[0]).not.toHaveProperty("body");
		expect(value(await api.showView({ scope, ref: "VIEW-1" })).view).toMatchObject({
			name: "Web",
			body: "\nMine.\n",
		});
		expect(error(await api.showView({ scope, ref: "view-9" })).code).toBe("not_found.view");
	});

	it("warns of an unknown query key, and makes a wrong-typed one, a bad sort or layout invalid", async () => {
		const { api } = atlas({
			"view-1-a.md": viewText("view-1", V1_UID, [
				'name: "A"',
				"query: { type: [bug], colour: red }",
			]),
			"view-2-b.md": viewText("view-2", V2_UID, [
				'name: "B"',
				"query: { blocked: maybe }",
				"layout: grid",
			]),
		});
		const [a, b] = value(await api.listViews({ scope })).views;
		expect(a).toMatchObject({ valid: true, query: { type: ["bug"] } });
		expect(a?.diagnostics.map((d) => [d.code, d.severity])).toStrictEqual([
			["view.unknown_query_key", "warning"],
		]);
		expect(b).toMatchObject({ valid: false, state: "invalid", query: null, layout: null });
		expect(b?.diagnostics.map((d) => d.code)).toStrictEqual([
			"validation.wrong_type",
			"validation.bad_value",
		]);
	});
});

describe("issue list --view", () => {
	it("lists the view's issues in its order, and names the view", async () => {
		const { api } = atlas({ "view-2-open-bugs.md": OPEN_BUGS });
		const listed = value(await api.listIssues({ scope, view: "view-2" }));
		expect(listed.issues.map((i) => i.id)).toStrictEqual(["ATL-2", "ATL-5", "ATL-1"]);
		expect(listed.view).toStrictEqual({
			uid: V2_UID,
			id: "view-2",
			name: "Open bugs",
			query: { status: ["todo", "in_progress"], type: ["bug"] },
			revision: expect.stringMatching(/^sha256:/),
		});
		expect(listed.status_filter).toBeNull();
		expect(listed.sort).toStrictEqual({ key: "priority", direction: "desc" });
	});

	it("narrows the view by the filters given, and a sort given replaces its own", async () => {
		const { api } = atlas({ "view-2-open-bugs.md": OPEN_BUGS });
		expect(await ids(api, { view: "view-2", label: ["web"] })).toStrictEqual(["ATL-1"]);
		// A flag on the view's own field narrows it: done is outside todo and in progress.
		expect(await ids(api, { view: "view-2", status: ["done"] })).toStrictEqual([]);
		expect(await ids(api, { view: "view-2", sort: "id" })).toStrictEqual([
			"ATL-1",
			"ATL-2",
			"ATL-5",
		]);
		expect(await ids(api, { view: "view-2", direction: "asc" })).toStrictEqual([
			"ATL-1",
			"ATL-5",
			"ATL-2",
		]);
	});

	it("filters to nothing by a value no issue has, and runs without an unknown key, warning of it", async () => {
		const { api } = atlas({
			"view-1-a.md": viewText("view-1", V1_UID, [
				'name: "A"',
				"query: { epic: [epic-9], status: [someday], colour: red }",
			]),
			"view-2-b.md": viewText("view-2", V2_UID, [
				'name: "B"',
				"query: { epic: [epic-1, epic-9, none], type: bug }",
			]),
		});
		const a = await api.listIssues({ scope, view: "view-1" });
		expect(value(a).issues).toStrictEqual([]);
		expect(warned(a)).toStrictEqual(["view.unknown_query_key"]);
		// An epic that names nothing adds nothing; `none` and epic-1 still match.
		expect(await ids(api, { view: "view-2" })).toStrictEqual(["ATL-1", "ATL-2", "ATL-3", "ATL-5"]);
		expect(await ids(api, { view: "view-2", type: ["feature"] })).toStrictEqual([]);
	});

	it("refuses an invalid view, an unknown one, and a bad reference", async () => {
		const { api } = atlas({
			"view-1-a.md": viewText("view-1", V1_UID, ['name: "A"', "query: [bug]"]),
		});
		expect(error(await api.listIssues({ scope, view: "view-1" })).code).toBe("validation.failed");
		expect(error(await api.listIssues({ scope, view: "view-3" })).code).toBe("not_found.view");
		expect(error(await api.listIssues({ scope, view: "bugs" })).code).toBe("invalid_input");
	});

	it("binds a page's cursor to the view", async () => {
		const { api } = atlas({ "view-2-open-bugs.md": OPEN_BUGS });
		const first = value(await api.listIssues({ scope, view: "view-2", limit: 2 }));
		expect(first.issues.map((i) => i.id)).toStrictEqual(["ATL-2", "ATL-5"]);
		const cursor = first.next_cursor ?? "";
		expect(await ids(api, { view: "view-2", cursor })).toStrictEqual(["ATL-1"]);
		expect(error(await api.listIssues({ scope, cursor })).code).toBe("invalid_input");
	});
});

describe("view edit", () => {
	it("replaces the query whole, keeping a key ShipFR doesn't know, and only the lines that differ", async () => {
		const text = viewText("view-1", V1_UID, [
			'name: "A" # mine',
			"query:",
			"  type: [bug]",
			"  colour: red",
			"layout: board",
		]);
		const { api, content } = atlas({ "view-1-a.md": text });
		// A comma-separated value, as a client may send one, is read as its list.
		const label = "web,api" as unknown as readonly string[];
		const edited = value(
			await api.editView({ scope, ref: "view-1", query: { status: ["todo"], label } }),
		);
		expect(edited).toMatchObject({
			change: "replaced",
			changes: [
				{
					field: "query",
					previous: { type: ["bug"] },
					value: { status: ["todo"], label: ["web", "api"] },
				},
			],
			view: { query: { status: ["todo"], label: ["web", "api"] } },
		});
		expect(content.viewText(ROOT, "view-1-a.md")).toBe(
			text.replace(
				"  type: [bug]\n  colour: red",
				"  status: [todo]\n  label: [web, api]\n  colour: red",
			),
		);
	});

	it("renames, sets and clears the order and layout, says when nothing changed, and checks the revision", async () => {
		const { api, content } = atlas({ "view-2-open-bugs.md": OPEN_BUGS });
		const before = content.viewText(ROOT, "view-2-open-bugs.md");
		const same = value(
			await api.editView({ scope, ref: "view-2", name: "Open bugs", layout: "list" }),
		);
		expect(same.change).toBe("unchanged");
		const renamed = value(
			await api.editView({ scope, ref: "view-2", name: "Bugs", sort: "manual", layout: "board" }),
		);
		expect(renamed.changes.map((c) => c.field)).toStrictEqual([
			"name",
			"sort",
			"direction",
			"layout",
		]);
		expect(content.viewText(ROOT, "view-2-open-bugs.md")).toBe(
			before
				.replace('name: "Open bugs"', 'name: "Bugs"')
				.replace("sort: priority", "sort: null")
				.replace("direction: desc", "direction: null")
				.replace("layout: list", "layout: board"),
		);
		const stale = error(
			await api.editView({ scope, ref: "view-2", name: "X", expected_revision: same.revision }),
		);
		expect(stale.code).toBe("conflict.stale_revision");
		expect(content.viewWrites).toHaveLength(1);
	});

	it("never writes an invalid view or one changed outside ShipFR since it was read", async () => {
		const { api, content } = atlas({
			"view-1-a.md": viewText("view-1", V1_UID, ['name: "A"', "layout: grid"]),
			"view-2-open-bugs.md": OPEN_BUGS,
		});
		expect(error(await api.editView({ scope, ref: "view-1", name: "B" })).code).toBe(
			"validation.failed",
		);
		const read = value(await api.showView({ scope, ref: "view-2" })).view;
		content.view(ROOT, "view-2-open-bugs.md", OPEN_BUGS.replace("Open bugs", "Bugs by hand"));
		expect(
			error(
				await api.editView({
					scope,
					ref: "view-2",
					layout: "board",
					expected_revision: read.revision ?? "",
				}),
			).code,
		).toBe("conflict.stale_revision");
		expect(content.viewWrites).toStrictEqual([]);
	});

	it("refuses, naming the key, a query whose unknown key ShipFR can't write back, and writes nothing", async () => {
		for (const unknown of ['"x.y": z', 'foo: " a"', 'foo: ""']) {
			const text = viewText("view-1", V1_UID, [
				'name: "A"',
				"query:",
				"  type: [bug]",
				`  ${unknown}`,
			]);
			const { api, content } = atlas({ "view-1-a.md": text });
			const refused = error(
				await api.editView({ scope, ref: "view-1", query: { label: ["web"] } }),
			);
			expect(refused, unknown).toMatchObject({
				code: "edit.refused",
				details: { key: `query.${unknown.startsWith('"x.y"') ? "x.y" : "foo"}` },
			});
			expect(content.viewWrites).toStrictEqual([]);
			expect(content.viewText(ROOT, "view-1-a.md")).toBe(text);
			// A change that leaves the query alone still lands.
			expect(value(await api.editView({ scope, ref: "view-1", layout: "board" })).change).toBe(
				"replaced",
			);
		}
	});

	it("reads a hand-written empty query as none, and edits around it or fills it", async () => {
		const text = viewText("view-1", V1_UID, ['name: "A"', "query: {}", "layout: list"]);
		const { api, content } = atlas({ "view-1-a.md": text });
		expect(value(await api.showView({ scope, ref: "view-1" })).view).toMatchObject({
			query: null,
			valid: true,
		});
		expect(await ids(api, { view: "view-1" })).toHaveLength(6);
		// The web saves the whole state: a null query is no change, so only the layout's line is written.
		const board = value(await api.editView({ scope, ref: "view-1", query: null, layout: "board" }));
		expect(board.changes.map((change) => change.field)).toStrictEqual(["layout"]);
		expect(content.viewText(ROOT, "view-1-a.md")).toBe(
			text.replace("layout: list", "layout: board"),
		);
		value(await api.editView({ scope, ref: "view-1", query: { label: ["web"] } }));
		expect(content.viewText(ROOT, "view-1-a.md")).toBe(
			text.replace("query: {}", "query: { label: [web] }").replace("layout: list", "layout: board"),
		);
	});

	it("replays a keyed edit resent at a newer revision, as the CLI's resend reads it, and checks only the first", async () => {
		const { api, content } = atlas({ "view-2-open-bugs.md": OPEN_BUGS });
		const read = value(await api.showView({ scope, ref: "view-2" })).view.revision ?? "";
		const first = await api.editView({
			scope,
			ref: "view-2",
			query: { label: ["web"] },
			expected_revision: read,
			idempotency_key: KEY,
		});
		const landed = value(first);
		const again = await api.editView({
			scope,
			ref: "view-2",
			query: { label: ["web"] },
			expected_revision: landed.revision,
			idempotency_key: KEY,
		});
		expect(value(again)).toStrictEqual(landed);
		expect(warned(again)).toContain("idempotency.replayed");
		expect(content.viewWrites).toHaveLength(1);
		// What is asked is still the key's: another change under it is refused.
		expect(
			error(
				await api.editView({
					scope,
					ref: "view-2",
					query: { label: ["api"] },
					idempotency_key: KEY,
				}),
			).code,
		).toBe("conflict.idempotency_reused");
	});

	it("settles an edit that landed before its process stopped, and answers its key", async () => {
		const { api, ports, content } = atlas({ "view-2-open-bugs.md": OPEN_BUGS });
		ports.runtime.endFailure = new PortFailure({ code: "store.locked", message: "stopped here" });
		expect(
			error(await api.editView({ scope, ref: "view-2", name: "Bugs", idempotency_key: KEY })).code,
		).toBe("store.locked");
		ports.runtime.endFailure = undefined;
		expect([...ports.runtime.writes.values()]).toMatchObject([
			{ operation: "view.edit", file: "view-2-open-bugs.md", state: "open" },
		]);
		const again = value(
			await api.editView({ scope, ref: "view-2", name: "Bugs", idempotency_key: KEY }),
		);
		expect(again).toMatchObject({ change: "replaced", view: { name: "Bugs" } });
		expect(content.viewWrites).toHaveLength(1);
	});
});

/** A view file's revision as its bytes are now. */
function at(content: ReturnType<typeof atlas>["content"], name: string): string {
	return revisionOf(new TextEncoder().encode(content.viewText(ROOT, name)));
}

describe("view remove", () => {
	it("deletes only its own file, under the lock, and says the views changed", async () => {
		const { api, content, ports } = atlas({
			"view-2-open-bugs.md": OPEN_BUGS,
			"view-1-web.md": viewText("view-1", V1_UID, ['name: "Web"']),
		});
		const issuesBefore = [...(content.issues.get(ROOT)?.keys() ?? [])];
		const read = at(content, "view-2-open-bugs.md");
		// Removing it deletes a whole file, so it needs the revision read (ADR 0035).
		expect(error(await api.removeView({ scope, ref: "view-2" }))).toMatchObject({
			code: "invalid_input",
			details: { field: "expected_revision", reason: "revision_required" },
			hint: "Run `shipfr view show view-2` and send its revision as expected_revision (--expected-revision in the CLI).",
		});
		expect(content.viewWrites).toStrictEqual([]);
		const removed = value(await api.removeView({ scope, ref: "view-2", expected_revision: read }));
		expect(removed).toMatchObject({ change: "removed", view: { id: "view-2", name: "Open bugs" } });
		expect([...(content.views.get(ROOT)?.keys() ?? [])]).toStrictEqual(["view-1-web.md"]);
		expect([...(content.issues.get(ROOT)?.keys() ?? [])]).toStrictEqual(issuesBefore);
		expect(content.viewWrites).toStrictEqual([
			{ name: "view-2-open-bugs.md", kind: "remove", locked: true },
		]);
		expect(ports.runtime.calls).toContain("begin view.remove view-2-open-bugs.md");
		expect(ports.events.changes.at(-1)).toMatchObject({
			kind: "project.edited",
			fields: ["views"],
		});
		expect(
			error(await api.removeView({ scope, ref: "view-2", expected_revision: read })).code,
		).toBe("not_found.view");
	});

	it("keeps a view changed since the revision read, or by an editor just before it goes", async () => {
		const { api, content } = atlas({ "view-2-open-bugs.md": OPEN_BUGS });
		const read = value(await api.showView({ scope, ref: "view-2" })).view.revision ?? "";
		content.view(ROOT, "view-2-open-bugs.md", `${OPEN_BUGS}\nNotes.\n`);
		expect(
			error(await api.removeView({ scope, ref: "view-2", expected_revision: read })).code,
		).toBe("conflict.stale_revision");
		content.beforeViewRemove = (root, name) => {
			content.view(root, name, `${OPEN_BUGS}\nMore notes.\n`);
		};
		const now = at(content, "view-2-open-bugs.md");
		expect(error(await api.removeView({ scope, ref: "view-2", expected_revision: now })).code).toBe(
			"conflict.stale_revision",
		);
		expect(content.viewText(ROOT, "view-2-open-bugs.md")).toContain("More notes.");
	});

	it("answers a resend with the same key with the first answer, also when it landed before its process stopped", async () => {
		const { api, ports, content } = atlas({ "view-2-open-bugs.md": OPEN_BUGS });
		ports.runtime.endFailure = new PortFailure({ code: "store.locked", message: "stopped here" });
		const keyed = { expected_revision: at(content, "view-2-open-bugs.md"), idempotency_key: KEY };
		expect(error(await api.removeView({ scope, ref: "view-2", ...keyed })).code).toBe(
			"store.locked",
		);
		ports.runtime.endFailure = undefined;
		expect([...ports.runtime.writes.values()]).toMatchObject([
			{ operation: "view.remove", file: "view-2-open-bugs.md", state: "open" },
		]);
		const again = value(await api.removeView({ scope, ref: "view-2", ...keyed }));
		expect(again).toMatchObject({ change: "removed", view: { id: "view-2" } });
		expect(content.settled).toMatchObject([{ file: "view-2-open-bugs.md", direction: "forward" }]);
		const third = value(await api.removeView({ scope, ref: "view-2", ...keyed }));
		expect(third).toStrictEqual(again);
		expect(content.viewWrites).toHaveLength(1);
	});

	it("replays a keyed remove resent with another revision", async () => {
		const { api, content } = atlas({ "view-2-open-bugs.md": OPEN_BUGS });
		const read = value(await api.showView({ scope, ref: "view-2" })).view.revision ?? "";
		const first = value(
			await api.removeView({ scope, ref: "view-2", expected_revision: read, idempotency_key: KEY }),
		);
		const again = await api.removeView({
			scope,
			ref: "view-2",
			expected_revision: "sha256:0123456789ab",
			idempotency_key: KEY,
		});
		expect(value(again)).toStrictEqual(first);
		expect(warned(again)).toContain("idempotency.replayed");
		expect(content.viewWrites).toHaveLength(1);
	});

	it("removes a broken view, but never one in a newer format", async () => {
		const { api, content } = atlas({
			"view-1-a.md": viewText("view-1", V1_UID, ['name: "A"', "layout: grid"]),
			"view-2-b.md": viewText("view-2", V2_UID, ['name: "B"']).replace(
				"schema_version: 1",
				"schema_version: 2",
			),
		});
		const one = at(content, "view-1-a.md");
		const two = at(content, "view-2-b.md");
		expect(
			value(await api.removeView({ scope, ref: "view-1", expected_revision: one })).change,
		).toBe("removed");
		expect(error(await api.removeView({ scope, ref: "view-2", expected_revision: two })).code).toBe(
			"schema.unsupported",
		);
		expect([...(content.views.get(ROOT)?.keys() ?? [])]).toStrictEqual(["view-2-b.md"]);
	});
});
