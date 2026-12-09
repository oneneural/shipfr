import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type {
	ClaimHolder,
	CreateIssueInput,
	EditIssueInput,
	IssueEdit,
	Outcome,
	ShipfrError,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	readFor,
} from "./memory-ports.ts";

// SHIP-84, ADR 0012 (Acceptance criteria and Definition of Done): task lists with stable IDs in the issue's body.

const ROOT = "/dev/atlas";
const FILE = "ATL-1-one.md";
const decoder = new TextDecoder();
const A: ClaimHolder = { token: "a".repeat(43), actor: "agent-a", via: "mcp claude-code" };
const B: ClaimHolder = { token: "b".repeat(43), actor: "agent-b", via: "cli" };
const fixtures = fileURLToPath(new URL("../../markdown/test/fixtures/", import.meta.url));
const ATL_44 = readFileSync(
	`${fixtures}format-v1-workflows/ATL-44-share-a-trip-by-link.md`,
	"utf8",
);
const DELIVERY = readFileSync(`${fixtures}format-v1-workflows/delivery.md`);

/** An issue file whose body is `body`, after the usual blank line. */
function withBody(body: string, n = 1): string {
	return issueText(n).replace(`\nBody of ${n}.\n`, `\n${body}`);
}

const BODY = [
	"## Goal",
	"",
	"Share it.",
	"",
	"## Acceptance criteria",
	"",
	"- [x] AC-1 Opens without signing in.",
	"- [ ] AC-2 A revoked link says so.",
	"- [ ] AC-3 ~~Expires after seven days.~~",
	"",
	"## Notes",
	"",
	"- [ ] Ask Dana",
	"",
].join("\n");

function atlas(text = withBody(BODY), descriptorExtra: readonly string[] = []) {
	const content = new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas", descriptorExtra))
		.issue(ROOT, FILE, text)
		.issue(ROOT, "ATL-2-two.md", issueText(2));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api = createShipfr(ports);
	const scope = { cwd: ROOT };
	return {
		content,
		ports,
		api,
		text: (name = FILE): string => decoder.decode(content.issueBytes(ROOT, name)),
		// A whole body replaces only the text read (ADR 0035): the issue's revision as it is now, unless given.
		edit: async (
			input: Omit<EditIssueInput, "scope" | "ref"> & { ref?: string },
		): Promise<Outcome<IssueEdit>> => {
			const ref = input.ref ?? "ATL-1";
			return api.editIssue({ scope, ref, ...(await readFor(api, scope, ref, input)), ...input });
		},
		criteria: (
			section: "acceptance_criteria" | "definition_of_done",
			action: "add" | "check" | "uncheck" | "remove",
			list: readonly string[],
			extra: Omit<EditIssueInput, "scope" | "ref" | "criteria"> = {},
		): Promise<Outcome<IssueEdit>> =>
			api.editIssue({
				scope,
				ref: "ATL-1",
				criteria: { section, action, ...(action === "add" ? { texts: list } : { ids: list }) },
				...extra,
			}),
		create: (input: Omit<CreateIssueInput, "scope">) => api.createIssue({ scope, ...input }),
		show: async (ref = "ATL-1") => value(await api.showIssue({ scope, ref })).issue,
	};
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

describe("reading criteria", () => {
	it("reads ADR 0012's example: items, removed ones, progress and file lines", async () => {
		const t = atlas();
		t.content.issue(ROOT, "ATL-44-share-a-trip-by-link.md", ATL_44);
		const issue = await t.show("ATL-44");
		expect(issue.diagnostics).toStrictEqual([]);
		expect(issue.criteria).toStrictEqual({
			acceptance_criteria: {
				items: [
					{
						id: "AC-1",
						text: "The link opens the trip without signing in.",
						checked: true,
						removed: false,
						line: 17,
					},
					{
						id: "AC-2",
						text: "A revoked link says the trip is no longer shared.",
						checked: false,
						removed: false,
						line: 18,
					},
					{
						id: "AC-3",
						text: "The link expires after seven days.",
						checked: false,
						removed: true,
						line: 19,
					},
					{
						id: "AC-4",
						text: "The owner revokes the link from the trip page.",
						checked: false,
						removed: false,
						line: 20,
					},
				],
				checked: 1,
				total: 3,
			},
			definition_of_done: {
				items: [
					{ id: "DOD-1", text: "Tests cover the change", checked: true, removed: false, line: 24 },
					{
						id: "DOD-2",
						text: "The docs the change affects are updated",
						checked: false,
						removed: false,
						line: 25,
					},
				],
				checked: 1,
				total: 2,
			},
			checked_is_self_reported: true,
		});
		expect(ATL_44.split("\n")[16]).toBe("- [x] AC-1 The link opens the trip without signing in.");
		// The body starts after the closing `---` (line 9), so the page can place line 17 as the body's line 9.
		expect(issue.body_line).toBe(10);
		expect(issue.body?.split("\n")[17 - 10]).toBe(ATL_44.split("\n")[16]);
	});

	it("gives lists each issue's progress, removed items left out, and none for a body it can't read", async () => {
		const t = atlas();
		t.content.issue(ROOT, "ATL-44-share-a-trip-by-link.md", ATL_44);
		t.content.issue(ROOT, "ATL-45-broken.md", "---\nnot: [closed\n---\n");
		const listed = value(await t.api.listIssues({ scope: { cwd: ROOT } }));
		const progress = Object.fromEntries(listed.issues.map((i) => [i.file, i.criteria_progress]));
		expect(progress).toMatchObject({
			".shipfr/issues/ATL-44-share-a-trip-by-link.md": {
				acceptance_criteria: { checked: 1, total: 3 },
				definition_of_done: { checked: 1, total: 2 },
			},
			".shipfr/issues/ATL-45-broken.md": null,
		});
	});

	it("follows the section and item rules", async () => {
		const body = [
			"## acceptance CRITERIA ##",
			"",
			"* [X] AC-1: Colon form.",
			"+ [ ] AC-2 Plus bullet.",
			"  - [ ] AC-9 nested: not an item",
			"- [ ] DOD-1 the other prefix",
			"- [ ] No ID at all",
			" - [ ] AC-8 indented: not an item",
			"### Still in the section",
			"- [ ] AC-3 under a level-3 heading",
			"```",
			"- [ ] AC-7 in code",
			"## Definition of Done",
			"```",
			"# Title ends it",
			"- [ ] AC-6 outside",
			"## Acceptance criteria",
			"- [x] AC-4 second heading counts",
			"## Definition of Done",
			"- [ ] DOD-01 leading zero",
			"",
		].join("\n");
		const issue = await atlas(withBody(body)).show();
		expect(
			issue.criteria?.acceptance_criteria.items.map((item) => [item.id, item.text, item.checked]),
		).toStrictEqual([
			["AC-1", "Colon form.", true],
			["AC-2", "Plus bullet.", false],
			[null, "DOD-1 the other prefix", false],
			[null, "No ID at all", false],
			["AC-3", "under a level-3 heading", false],
			["AC-4", "second heading counts", true],
		]);
		expect(issue.criteria?.acceptance_criteria).toMatchObject({ checked: 2, total: 6 });
		expect(issue.criteria?.definition_of_done.items.map((item) => item.id)).toStrictEqual([null]);
		expect(issue.diagnostics.map((d) => [d.code, d.severity, d.line])).toStrictEqual([
			["criteria.missing_id", "note", 16],
			["criteria.missing_id", "note", 17],
			["criteria.missing_id", "note", 30],
		]);
		expect(issue.state).toBe("ok");
	});

	it("warns once about an ID two items share, which commands then refuse", async () => {
		const t = atlas(
			withBody("## Acceptance criteria\n\n- [ ] AC-1 one\n- [ ] AC-1 two\n- [ ] AC-1 three\n"),
		);
		const issue = await t.show();
		expect(issue.diagnostics).toStrictEqual([
			{
				code: "criteria.duplicate_id",
				severity: "warning",
				message:
					"AC-1 is the ID of more than one item (lines 13 and 14), so commands refuse it until one is renumbered by hand.",
				line: 14,
			},
		]);
		expect(issue.state).toBe("ok");
		const refused = error(await t.criteria("acceptance_criteria", "check", ["AC-1"]));
		expect(refused).toMatchObject({
			code: "not_found.criterion",
			details: { id: "AC-1", reason: "duplicate", section: "acceptance_criteria" },
		});
	});

	it("gives an inherited name no meaning: ## Constructor or ## __proto__ is no section (ADR 0037 C7)", async () => {
		const body = ["constructor", "__proto__", "toString", "hasOwnProperty"]
			.map((name) => `## ${name}\n\n- [ ] AC-1 Not a criterion.\n`)
			.join("\n");
		const t = atlas(withBody(`${body}\n## Acceptance criteria\n\n- [x] AC-1 The one item.\n`));
		const issue = await t.show();
		expect(issue.diagnostics).toStrictEqual([]);
		expect(issue.criteria?.acceptance_criteria.items.map((item) => item.text)).toStrictEqual([
			"The one item.",
		]);
		expect(issue.criteria?.definition_of_done.items).toStrictEqual([]);
		const checked = value(await t.criteria("acceptance_criteria", "uncheck", ["AC-1"]));
		expect(checked.criteria?.list.items.map((item) => [item.id, item.checked])).toStrictEqual([
			["AC-1", false],
		]);
		expect(t.text()).toContain("## constructor\n\n- [ ] AC-1 Not a criterion.\n");
	});

	it("gives ADR 0001's ID-less example a note per item, never a warning", async () => {
		const t = atlas(
			withBody("## Acceptance criteria\n\n- [ ] Import a file.\n- [x] Show progress.\n"),
		);
		const issue = await t.show();
		expect(issue.diagnostics.map((d) => d.code)).toStrictEqual([
			"criteria.missing_id",
			"criteria.missing_id",
		]);
		expect(issue.criteria?.acceptance_criteria).toMatchObject({ checked: 1, total: 2 });
	});
});

describe("checking and unchecking", () => {
	it("changes only the box's one character, and says what it did", async () => {
		const t = atlas();
		const before = t.text();
		const edited = value(await t.criteria("acceptance_criteria", "check", ["AC-2"]));
		expect(t.text()).toBe(before.replace("- [ ] AC-2", "- [x] AC-2"));
		expect(edited.change).toBe("replaced");
		expect(edited.changes.map((change) => change.field)).toStrictEqual(["body"]);
		expect(edited.criteria).toStrictEqual({
			section: "acceptance_criteria",
			action: "check",
			changed: [
				{ id: "AC-2", text: "A revoked link says so.", checked: true, removed: false, line: 18 },
			],
			already: [],
			list: {
				items: [
					{
						id: "AC-1",
						text: "Opens without signing in.",
						checked: true,
						removed: false,
						line: 17,
					},
					{ id: "AC-2", text: "A revoked link says so.", checked: true, removed: false, line: 18 },
					{
						id: "AC-3",
						text: "Expires after seven days.",
						checked: false,
						removed: true,
						line: 19,
					},
				],
				checked: 2,
				total: 2,
			},
		});
		const unchecked = value(await t.criteria("acceptance_criteria", "uncheck", ["ac-1", "AC-02"]));
		expect(t.text()).toBe(before.replace("- [x] AC-1", "- [ ] AC-1"));
		expect(unchecked.criteria?.changed.map((item) => item.id)).toStrictEqual(["AC-1", "AC-2"]);
	});

	it("answers the issue's progress as the change left it, agreeing with the list (SHIP-288)", async () => {
		const t = atlas(withBody(`${BODY}## Definition of Done\n\n- [ ] DOD-1 Docs\n`));
		const progress = (edit: IssueEdit) => edit.issue.criteria_progress;
		const checked = value(await t.criteria("acceptance_criteria", "check", ["AC-2"]));
		expect(checked.criteria?.list).toMatchObject({ checked: 2, total: 2 });
		expect(progress(checked)).toStrictEqual({
			acceptance_criteria: { checked: 2, total: 2 },
			definition_of_done: { checked: 0, total: 1 },
		});
		const unchecked = value(await t.criteria("acceptance_criteria", "uncheck", ["AC-1", "AC-2"]));
		expect(progress(unchecked)?.acceptance_criteria).toStrictEqual({ checked: 0, total: 2 });
		const done = value(await t.criteria("definition_of_done", "check", ["DOD-1"]));
		expect(progress(done)?.definition_of_done).toStrictEqual({ checked: 1, total: 1 });
		const added = value(await t.criteria("acceptance_criteria", "add", ["Four"]));
		expect(progress(added)?.acceptance_criteria).toStrictEqual({ checked: 0, total: 3 });
		const removed = value(await t.criteria("acceptance_criteria", "remove", ["AC-4"]));
		expect(progress(removed)?.acceptance_criteria).toStrictEqual({ checked: 0, total: 2 });
		// The answer agrees with a fresh read, and so does a keyed write's replay.
		expect((await t.show()).criteria_progress).toStrictEqual(progress(removed));
		const key = "progress-1";
		const first = value(
			await t.criteria("acceptance_criteria", "check", ["AC-1"], { idempotency_key: key }),
		);
		expect(progress(first)?.acceptance_criteria).toStrictEqual({ checked: 1, total: 2 });
		const replayed = value(
			await t.criteria("acceptance_criteria", "check", ["AC-1"], { idempotency_key: key }),
		);
		expect(progress(replayed)).toStrictEqual(progress(first));
		// A body edit that flips a box answers its new progress too.
		const body = (await t.show()).body ?? "";
		const flipped = value(await t.edit({ body: body.replace("- [ ] AC-2", "- [x] AC-2") }));
		expect(progress(flipped)?.acceptance_criteria).toStrictEqual({ checked: 2, total: 2 });
	});

	it("writes nothing for an item already in that state, and lists it as already", async () => {
		const t = atlas();
		const before = t.text();
		const edited = value(await t.criteria("acceptance_criteria", "check", ["AC-1"]));
		expect(edited.change).toBe("unchanged");
		expect(edited.criteria?.already.map((item) => item.id)).toStrictEqual(["AC-1"]);
		expect(t.text()).toBe(before);
	});

	it("refuses a missing or removed ID with the reason, and an ID of the other section as invalid", async () => {
		const t = atlas();
		const before = t.text();
		expect(error(await t.criteria("acceptance_criteria", "check", ["AC-9"]))).toMatchObject({
			code: "not_found.criterion",
			details: { id: "AC-9", reason: "missing" },
		});
		expect(error(await t.criteria("acceptance_criteria", "check", ["AC-2", "AC-3"]))).toMatchObject(
			{
				code: "not_found.criterion",
				details: { id: "AC-3", reason: "removed" },
			},
		);
		expect(error(await t.criteria("acceptance_criteria", "remove", ["AC-3"]))).toMatchObject({
			code: "not_found.criterion",
			details: { reason: "removed" },
		});
		expect(error(await t.criteria("definition_of_done", "check", ["DOD-1"]))).toMatchObject({
			code: "not_found.criterion",
			details: { reason: "missing" },
		});
		for (const id of ["DOD-1", "AC-0", "AC-", "1", ""]) {
			expect(error(await t.criteria("acceptance_criteria", "check", [id])).code).toBe(
				"invalid_input",
			);
		}
		expect(error(await t.criteria("acceptance_criteria", "check", [])).code).toBe("invalid_input");
		expect(t.text()).toBe(before);
	});
});

describe("removing", () => {
	it("strikes the text through, keeping the line, the box and the ID", async () => {
		const t = atlas();
		const before = t.text();
		const edited = value(await t.criteria("acceptance_criteria", "remove", ["AC-1"]));
		expect(t.text()).toBe(
			before.replace(
				"- [x] AC-1 Opens without signing in.",
				"- [x] AC-1 ~~Opens without signing in.~~",
			),
		);
		expect(edited.criteria?.changed).toStrictEqual([
			{ id: "AC-1", text: "Opens without signing in.", checked: true, removed: true, line: 17 },
		]);
		expect(edited.criteria?.list).toMatchObject({ checked: 0, total: 1 });
	});
});

describe("adding", () => {
	it("numbers after the highest ID, removed ones included, after the last item", async () => {
		const t = atlas();
		const before = t.text();
		const edited = value(await t.criteria("acceptance_criteria", "add", ["Four.", "Five."]));
		expect(t.text()).toBe(
			before.replace(
				"Expires after seven days.~~\n",
				"Expires after seven days.~~\n- [ ] AC-4 Four.\n- [ ] AC-5 Five.\n",
			),
		);
		expect(edited.criteria?.changed.map((item) => [item.id, item.text, item.line])).toStrictEqual([
			["AC-4", "Four.", 20],
			["AC-5", "Five.", 21],
		]);
	});

	it("never reuses a removed item's number", async () => {
		const t = atlas(withBody("## Acceptance criteria\n\n- [ ] AC-1 ~~gone~~\n"));
		value(await t.criteria("acceptance_criteria", "add", ["New"]));
		expect(t.text()).toContain("- [ ] AC-1 ~~gone~~\n- [ ] AC-2 New\n");
	});

	it("adds the section at the end of the body, Acceptance criteria before an existing Definition of Done", async () => {
		const t = atlas(withBody("Some text.\n\n## Definition of Done\n\n- [ ] DOD-1 Tested\n"));
		value(await t.criteria("acceptance_criteria", "add", ["One"]));
		expect(t.text()).toContain(
			"\n\nSome text.\n\n## Acceptance criteria\n\n- [ ] AC-1 One\n\n## Definition of Done\n\n- [ ] DOD-1 Tested\n",
		);
		const plain = atlas(withBody("Some text.\n"));
		value(await plain.criteria("definition_of_done", "add", ["Docs"]));
		expect(plain.text()).toContain("\n\nSome text.\n\n## Definition of Done\n\n- [ ] DOD-1 Docs\n");
		const empty = atlas(issueText(1).replace("\nBody of 1.\n", ""));
		value(await empty.criteria("acceptance_criteria", "add", ["One"]));
		expect(empty.text().endsWith("---\n\n## Acceptance criteria\n\n- [ ] AC-1 One\n")).toBe(true);
	});

	it("adds under a heading without items, keeping a paragraph after it apart", async () => {
		const t = atlas(withBody("## Acceptance criteria\n\nTo be written.\n"));
		value(await t.criteria("acceptance_criteria", "add", ["One"]));
		expect(t.text()).toContain("## Acceptance criteria\n\n- [ ] AC-1 One\n\nTo be written.\n");
		const bare = atlas(withBody("## Acceptance criteria\n## Notes\n"));
		value(await bare.criteria("acceptance_criteria", "add", ["One"]));
		expect(bare.text()).toContain("## Acceptance criteria\n\n- [ ] AC-1 One\n\n## Notes\n");
	});

	it("keeps CRLF line breaks and a missing final newline", async () => {
		const text = withBody("## Acceptance criteria\r\n\r\n- [ ] AC-1 one")
			.replace(/\n/g, "\r\n")
			.replace(/\r\r\n/g, "\r\n");
		const t = atlas(text);
		const before = t.text();
		value(await t.criteria("acceptance_criteria", "add", ["two"]));
		expect(t.text()).toBe(`${before}\r\n- [ ] AC-2 two`);
	});

	it("refuses text it can't write as one item", async () => {
		const t = atlas();
		for (const texts of [[""], ["a\nb"], [" lead"], ["~~struck~~"], []]) {
			expect(error(await t.criteria("acceptance_criteria", "add", texts)).code).toBe(
				"invalid_input",
			);
		}
	});

	it("refuses an item that would land inside an unclosed code block", async () => {
		const t = atlas(withBody("Text.\n\n```\nnever closed\n"));
		const before = t.text();
		expect(error(await t.criteria("acceptance_criteria", "add", ["One"])).code).toBe(
			"edit.refused",
		);
		expect(t.text()).toBe(before);
	});
});

describe("criteria writes are like any edit", () => {
	it("refuses a body and criteria in one edit", async () => {
		const t = atlas();
		const refused = error(
			await t.edit({
				body: "x",
				criteria: { section: "acceptance_criteria", action: "check", ids: ["AC-2"] },
			}),
		);
		expect(refused).toMatchObject({ code: "invalid_input", details: { field: "criteria" } });
	});

	it("checks the revision, is idempotent and journaled", async () => {
		const t = atlas();
		const stale = error(
			await t.criteria("acceptance_criteria", "check", ["AC-2"], {
				expected_revision: `sha256:${"0".repeat(64)}`,
			}),
		);
		expect(stale.code).toBe("conflict.stale_revision");
		const key = "criteria-1";
		const first = value(
			await t.criteria("acceptance_criteria", "add", ["New"], { idempotency_key: key }),
		);
		const text = t.text();
		const again = await t.criteria("acceptance_criteria", "add", ["New"], { idempotency_key: key });
		expect(again.ok && again.value).toStrictEqual(first);
		expect(again.ok && again.warnings.map((w) => w.code)).toContain("idempotency.replayed");
		expect(t.text()).toBe(text);
		expect(
			error(await t.criteria("acceptance_criteria", "add", ["Other"], { idempotency_key: key }))
				.code,
		).toBe("conflict.idempotency_reused");
		expect(
			t.ports.runtime.calls.filter((call) => call.startsWith("begin") || call.startsWith("end")),
		).toStrictEqual(["begin issue.edit ATL-1-one.md", "end 1 with receipt"]);
	});
});

describe("the fence on checking", () => {
	it("lets only the live holder check or uncheck a claimed issue; adding and removing stay open", async () => {
		const t = atlas();
		value(await t.api.claimIssue({ scope: { cwd: ROOT }, ref: "ATL-1", holder: A }));
		const before = t.text();
		for (const action of ["check", "uncheck"] as const) {
			for (const holder of [B, null]) {
				const held = error(
					await t.criteria(
						"acceptance_criteria",
						action,
						["AC-1"],
						holder === null ? {} : { holder },
					),
				);
				expect(held.code).toBe("conflict.claim_held");
				expect(held.details?.fields).toStrictEqual(["acceptance_criteria"]);
			}
		}
		expect(t.text()).toBe(before);
		value(await t.criteria("acceptance_criteria", "check", ["AC-2"], { holder: A }));
		value(await t.criteria("acceptance_criteria", "add", ["By B"], { holder: B }));
		value(await t.criteria("acceptance_criteria", "remove", ["AC-4"]));
		expect(t.text()).toContain(
			"- [x] AC-2 A revoked link says so.\n- [ ] AC-3 ~~Expires after seven days.~~\n- [ ] AC-4 ~~By B~~\n",
		);
	});

	it("fences a body edit that flips a box, and lets other body edits through", async () => {
		const t = atlas();
		value(await t.api.claimIssue({ scope: { cwd: ROOT }, ref: "ATL-1", holder: A }));
		const flipped = BODY.replace("- [ ] AC-2", "- [x] AC-2");
		const held = error(await t.edit({ body: flipped, holder: B }));
		expect(held).toMatchObject({
			code: "conflict.claim_held",
			details: { fields: ["acceptance_criteria"] },
		});
		// A new item that is already checked checks something too, as does a Definition of Done box.
		const added = `${BODY}## Definition of Done\n\n- [x] DOD-1 Done\n`;
		expect(error(await t.edit({ body: added })).details?.fields).toStrictEqual([
			"definition_of_done",
		]);
		value(await t.edit({ body: BODY.replace("Share it.", "Share it with anyone."), holder: B }));
		value(await t.edit({ body: `${BODY}## Definition of Done\n\n- [ ] DOD-1 Open\n` }));
		value(await t.edit({ body: flipped, holder: A }));
		expect((await t.show()).criteria?.acceptance_criteria.checked).toBe(2);
	});
});

describe("new issues", () => {
	it("get their acceptance criteria and the workflow's Definition of Done, DOD-1 up", async () => {
		const t = atlas(withBody(BODY), ["workflow: delivery.md"]);
		t.content.workflows.set(ROOT, new Map([["delivery.md", DELIVERY]]));
		const created = value(
			await t.create({
				title: "Share a trip",
				body: "## Goal\n\nShare it.\n",
				acceptance_criteria: ["Opens.", "Revokes."],
			}),
		);
		expect(created.issue.body).toBe(
			[
				"## Goal",
				"",
				"Share it.",
				"",
				"## Acceptance criteria",
				"",
				"- [ ] AC-1 Opens.",
				"- [ ] AC-2 Revokes.",
				"",
				"## Definition of Done",
				"",
				"- [ ] DOD-1 Tests cover the change",
				"- [ ] DOD-2 The docs the change affects are updated",
				"",
			].join("\n"),
		);
		expect(created.issue.criteria?.definition_of_done).toMatchObject({ checked: 0, total: 2 });
		expect(created.issue.diagnostics).toStrictEqual([]);
	});

	it("get no Definition of Done from a preset, and are refused when the workflow file is missing", async () => {
		const preset = atlas(withBody(BODY), ["workflow: software"]);
		const plain = value(await preset.create({ title: "Plain", acceptance_criteria: ["One"] }));
		expect(plain.issue.body).toBe("\n## Acceptance criteria\n\n- [ ] AC-1 One\n");
		const none = value(await preset.create({ title: "Nothing" }));
		expect(none.issue.body).toBe("");
		const missing = atlas(withBody(BODY), ["workflow: delivery.md"]);
		expect(error(await missing.create({ title: "X" }))).toMatchObject({
			code: "workflow.invalid",
			details: { file: ".shipfr/workflows/delivery.md" },
		});
	});

	it("refuses criteria text it can't write", async () => {
		const t = atlas();
		expect(error(await t.create({ title: "X", acceptance_criteria: ["a\nb"] })).code).toBe(
			"invalid_input",
		);
	});
});
