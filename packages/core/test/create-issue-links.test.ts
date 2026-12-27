import type {
	CreateIssueInput,
	EditIssueInput,
	IssueCreate,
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
	NEW_UID,
	uid,
} from "./memory-ports.ts";

// SHIP-430.2: a new issue takes every field an edit can set, by the edit's own rules, in one write of one file.

const ATL = "/dev/atlas";
const WEB = "/dev/web";
const WEB_UID = "019b3fa1-2ce8-7000-8000-000000000200";
const M_1 = "019b3fa1-2ce8-7000-8000-0000000000a1";
const decoder = new TextDecoder();

type Create = Omit<CreateIssueInput, "scope" | "title">;
type Edit = Omit<EditIssueInput, "scope" | "ref">;

const web = (n: number, status = "todo"): string =>
	issueText(200 + n, { id: `"WEB-${n}"`, project_uid: `"${WEB_UID}"`, status });

function workspace(setup: { readonly archived?: boolean; readonly workflow?: string } = {}) {
	const content = new MemoryContent()
		.descriptor(
			ATL,
			descriptorText(ATLAS_UID, "ATL", "Atlas", [
				`workflow: ${setup.workflow === undefined ? "simple" : "gated.md"}`,
			]),
		)
		.descriptor(WEB, descriptorText(WEB_UID, "WEB", "Atlas web"));
	if (setup.workflow !== undefined) content.workflow(ATL, "gated.md", setup.workflow);
	content.issue(ATL, "ATL-1-one.md", issueText(1));
	content.issue(ATL, "ATL-2-two.md", issueText(2, { status: "done" }));
	content.issue(ATL, "ATL-3-three.md", issueText(3));
	content.issue(WEB, "WEB-7-seven.md", web(7));
	content.milestone(
		ATL,
		"m-1-beta.md",
		[
			"---",
			`uid: "${M_1}"`,
			"id: m-1",
			`project_uid: "${ATLAS_UID}"`,
			'title: "Beta"',
			"status: done",
			"---",
			"",
		].join("\n"),
	);
	const added_at = "2026-11-01T09:00:00Z";
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with(
			{ uid: ATLAS_UID, path: ATL, added_at },
			{
				uid: WEB_UID,
				path: WEB,
				added_at,
				...(setup.archived === true ? { archived_at: "2026-12-01T09:00:00Z" } : {}),
			},
		),
	);
	const api = createShipfr(ports);
	const scope = { cwd: ATL };
	return {
		content,
		api,
		create: (input: Create): Promise<Outcome<IssueCreate>> =>
			api.createIssue({ scope, title: "New", ...input }),
		edit: (input: Edit): Promise<Outcome<IssueEdit>> =>
			api.editIssue({ scope, ref: "ATL-3", ...input }),
		/** The new file's frontmatter lines after `created_at`, and its body. */
		written: (name = "ATL-4-new.md"): { keys: string[]; body: string } => {
			const [, front = "", body = ""] = /^---\n(.*?)\n---\n(.*)$/s.exec(
				decoder.decode(content.issueBytes(ATL, name)),
			) as RegExpExecArray;
			const lines = front.split("\n");
			return {
				keys: lines.slice(lines.findIndex((line) => line.startsWith("created_at")) + 1),
				body,
			};
		},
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

describe("creating an issue with every field an edit sets", () => {
	it("writes them all in one file, in the format's order, and nothing else", async () => {
		const t = workspace();
		const before = decoder.decode(t.content.issueBytes(WEB, "WEB-7-seven.md"));
		const created = value(
			await t.create({
				parent: "ATL-1",
				milestone: "M-1",
				type: "bug",
				priority: "high",
				blocked: true,
				blocked_type: "Decision",
				blocked_reason: "Which provider?",
				blocked_owner: "dana",
				blocked_next_action: "Dana picks one",
				blocked_by: ["atl-2", "WEB-7", uid(2)],
				related: ["WEB-7", "ATL-3"],
				duplicate_of: "ATL-3",
				status: "todo",
				description: "Send it.\n\n- by email\n",
				acceptance_criteria: ["It arrives."],
			}),
		);
		const cross = [`  - project_uid: "${WEB_UID}"`, `    issue_uid: "${uid(207)}"`];
		expect(t.written("ATL-1.1-new.md")).toStrictEqual({
			keys: [
				"blocked: true",
				"blocked_type: decision",
				'blocked_reason: "Which provider?"',
				'blocked_owner: "dana"',
				'blocked_next_action: "Dana picks one"',
				"type: bug",
				`parent_uid: "${uid(1)}"`,
				`milestone_uid: "${M_1}"`,
				"priority: high",
				"blocked_by:",
				`  - "${uid(2)}"`,
				...cross,
				"related:",
				...cross,
				`  - "${uid(3)}"`,
				`duplicate_of: "${uid(3)}"`,
			],
			body: "\nSend it.\n\n- by email\n\n## Acceptance criteria\n\n- [ ] AC-1 It arrives.\n",
		});
		expect(created.issue).toMatchObject({
			uid: NEW_UID,
			state: "ok",
			diagnostics: [],
			status: "todo",
			blocked: true,
			milestone_uid: M_1,
			blocked_by: [uid(2)],
			cross_project_blocked_by: [{ project_uid: WEB_UID, issue_uid: uid(207) }],
		});
		expect(t.content.issueCreates).toHaveLength(1);
		expect(t.content.issueWrites).toHaveLength(0);
		expect(decoder.decode(t.content.issueBytes(WEB, "WEB-7-seven.md"))).toBe(before);
		// An edit that asks for the same changes nothing: both write one thing.
		const again = value(
			await t.api.editIssue({
				scope: { cwd: ATL },
				ref: "ATL-1.1",
				blocked: true,
				blocked_reason: "Which provider?",
				milestone: "m-1",
				add_blocked_by: ["WEB-7"],
				add_related: ["ATL-3"],
				duplicate_of: "ATL-3",
				keep_status: true,
			}),
		);
		expect(again.change).toBe("unchanged");
	});

	it("writes a duplicate in another project as a mapping", async () => {
		const t = workspace();
		value(await t.create({ duplicate_of: "WEB-7" }));
		expect(t.written().keys).toStrictEqual([
			"duplicate_of:",
			`  project_uid: "${WEB_UID}"`,
			`  issue_uid: "${uid(207)}"`,
		]);
	});

	it("writes no key for an empty list or `blocked: false`", async () => {
		const t = workspace();
		value(await t.create({ blocked_by: [], related: [], blocked: false }));
		expect(t.written()).toStrictEqual({ keys: [], body: "" });
	});

	it("shows them all in a dry run, and writes nothing", async () => {
		const t = workspace();
		const { issue } = value(
			await t.create({ blocked_by: ["ATL-1"], milestone: "m-1", blocked: true, dry_run: true }),
		);
		expect(issue).toMatchObject({ blocked: true, blocked_by: [uid(1)], milestone_uid: M_1 });
		expect(t.content.issueCreates).toHaveLength(0);
	});

	it("creates one issue under one key, and refuses the key for a changed draft", async () => {
		const t = workspace();
		const first = value(await t.create({ blocked_by: ["ATL-1"], idempotency_key: "k" }));
		const again = value(await t.create({ blocked_by: ["ATL-1"], idempotency_key: "k" }));
		expect(again.issue.id).toBe(first.issue.id);
		expect(error(await t.create({ blocked_by: ["ATL-3"], idempotency_key: "k" })).code).toBe(
			"conflict.idempotency_reused",
		);
		expect(t.content.issueCreates).toHaveLength(1);
	});
});

describe("the status of a duplicate", () => {
	it("is the first canceled state, as an edit moves one, unless a status is given", async () => {
		const t = workspace();
		expect(value(await t.create({ duplicate_of: "ATL-3" })).issue.status).toBe("canceled");
		expect(value(await t.create({ duplicate_of: "ATL-3", status: "todo" })).issue.status).toBe(
			"todo",
		);
	});
});

const GATED = `---
schema_version: 1
name: "Gated"
states:
  - slug: todo
    label: "To Do"
    category: unstarted
    next: any
  - slug: doing
    label: "Doing"
    category: started
    next: any
    requires: [prerequisites]
  - slug: done
    label: "Done"
    category: done
    next: any
---
`;

describe("the gates of the state it is created in", () => {
	it("see what it waits on, in this project and another", async () => {
		const t = workspace({ workflow: GATED });
		value(await t.create({ status: "doing", blocked_by: ["ATL-2"] }));
		const refused = error(
			await t.create({ status: "doing", blocked_by: ["ATL-2", "ATL-1", "WEB-7"] }),
		);
		expect(refused.code).toBe("workflow.transition_refused");
		expect(refused.message).toContain("ATL-1 is To Do; WEB-7 is To Do");
		expect(t.content.issueCreates).toHaveLength(1);
	});

	it("refuse a duplicate without a status when the workflow has no canceled state", async () => {
		const t = workspace({ workflow: GATED });
		const edited = error(await t.edit({ duplicate_of: "ATL-1" }));
		const created = error(await t.create({ duplicate_of: "ATL-1" }));
		expect(created.code).toBe(edited.code);
		expect(created.message).toBe(edited.message.replace(/^ATL-3\b/, "The new issue"));
		expect(created.details).toStrictEqual(edited.details);
		expect(value(await t.create({ duplicate_of: "ATL-1", status: "todo" })).issue.status).toBe(
			"todo",
		);
	});
});

describe("a refusal", () => {
	/** The same thing asked of a new issue and of ATL-3. */
	const both: readonly [string, Create, Edit, string][] = [
		["a milestone that isn't one", { milestone: "m-9" }, { milestone: "m-9" }, "milestone"],
		["a milestone's bad ID", { milestone: "beta" }, { milestone: "beta" }, "milestone"],
		["no block, with a reason", { blocked_reason: "x" }, { blocked_reason: "x" }, "blocked_reason"],
		[
			"an unblocked issue, with a reason",
			{ blocked: false, blocked_reason: "x" },
			{ blocked: false, blocked_reason: "x" },
			"blocked_reason",
		],
		[
			"an unknown type of block",
			{ blocked: true, blocked_type: "mood" },
			{ blocked: true, blocked_type: "mood" },
			"blocked_type",
		],
		[
			"a reason of two lines",
			{ blocked: true, blocked_reason: "a\nb" },
			{ blocked: true, blocked_reason: "a\nb" },
			"blocked_reason",
		],
		[
			"a prerequisite that isn't there",
			{ blocked_by: ["ATL-99"] },
			{ add_blocked_by: ["ATL-99"] },
			"blocked_by",
		],
		["no reference", { blocked_by: ["one two"] }, { add_blocked_by: ["one two"] }, "blocked_by"],
		[
			"another key nobody has",
			{ blocked_by: ["OPS-1"] },
			{ add_blocked_by: ["OPS-1"] },
			"blocked_by",
		],
		[
			"a related issue that isn't there",
			{ related: ["WEB-9"] },
			{ add_related: ["WEB-9"] },
			"related",
		],
		[
			"a duplicate of a key nobody has",
			{ duplicate_of: "OPS-1" },
			{ duplicate_of: "OPS-1" },
			"duplicate_of",
		],
		[
			"a heading that starts a section",
			{ description: "Text\n\n## Notes\n" },
			{ description: "Text\n\n## Notes\n" },
			"description",
		],
		["a code block left open", { description: "```\nx" }, { description: "```\nx" }, "description"],
		["HTML left open", { description: "<!-- x" }, { description: "<!-- x" }, "description"],
	];
	it.each(both)(
		"of %s is an edit's, names the field and writes nothing",
		async (_, c, e, field) => {
			const t = workspace();
			const shown = value(await t.api.showIssue({ scope: { cwd: ATL }, ref: "ATL-3" }));
			const revision =
				e.description === undefined ? {} : { expected_revision: shown.issue.revision as string };
			const edited = error(await t.edit({ ...e, ...revision }));
			const created = error(await t.create(c));
			expect(created.code).toBe(edited.code);
			expect(created.message).toBe(edited.message.replace(/^ATL-3\b/, "The new issue"));
			expect(created.details).toStrictEqual({ ...edited.details, field });
			expect(t.content.issueCreates).toHaveLength(0);
		},
	);

	it("of a link into an archived project says so at its field", async () => {
		const t = workspace({ archived: true });
		expect(error(await t.create({ blocked_by: ["WEB-7"] }))).toMatchObject({
			code: "project.archived",
			message:
				"The new issue can't wait on WEB-7: WEB is archived, so nothing new can wait on its work.",
			details: { field: "blocked_by", ref: "WEB-7" },
		});
		expect(t.content.issueCreates).toHaveLength(0);
	});

	it.each([
		["parent", { parent: "ATL-99" }],
		["epic", { epic: "epic-9" }],
		["cycle", { cycle: "cycle-9" }],
		["release", { release: "release-9" }],
		["documents", { documents: ["docs/none.md"] }],
	] as const)("of a missing %s names the field", async (field, input) => {
		const t = workspace();
		expect(error(await t.create(input)).details).toMatchObject({ field });
		expect(t.content.issueCreates).toHaveLength(0);
	});

	it("of a description with a body names the description", async () => {
		const t = workspace();
		expect(error(await t.create({ description: "a", body: "b" }))).toMatchObject({
			code: "invalid_input",
			details: { field: "description" },
		});
	});

	it("of a list that is none names it", async () => {
		const t = workspace();
		const blocked_by = "ATL-1" as unknown as string[];
		expect(error(await t.create({ blocked_by }))).toMatchObject({
			code: "invalid_input",
			message: "`blocked_by` must be a list of issues.",
			details: { field: "blocked_by" },
		});
	});
});
