import type {
	BundleExport,
	BundleImportApplied,
	BundleImportCheck,
	BundleImportInit,
	BundleImportReport,
	ImportBundleInput,
	Outcome,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { parseBundle } from "../src/bundle-check.ts";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryBundles,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// SHIP-315.1: `shipfr export bundle`, a project as an import bundle (ADR 0019) that passes the import's own check, holds
// every record the format can, lists the rest, writes nothing and gives the same bytes for the same project. Imported
// into an empty project, its check finds no difference.

const ROOT = "/home/dana/ShipFR/atlas";
const TARGET = "/home/dana/ShipFR/ops";
const OPS_UID = "019b3fa1-2ce8-7000-8000-0000000000f0";
const OTHER_PROJECT_ISSUE = "019b3fa1-2ce8-7000-8000-0000000000e1";
const BUNDLE = "/home/dana/out/bundle.jsonl";
const M1 = uid(501);
const M2 = uid(502);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const ISSUE_1_BODY = [
	"",
	"Users sign in with a link.",
	"",
	"## Acceptance criteria",
	"",
	"- [x] AC-1 A link signs you in",
	"- [ ] AC-2 An old link is refused",
	"",
	"## Definition of Done",
	"",
	"- [ ] DOD-1 Docs updated",
	"",
	"## Notes",
	"",
	"2026-11-30 dana: started.",
	"",
].join("\n");

/** An issue with every key ShipFR writes, and some it doesn't know. */
const ISSUE_1 = [
	"---",
	"schema_version: 1",
	`uid: "${uid(1)}"`,
	'id: "ATL-1"',
	`project_uid: "${ATLAS_UID}"`,
	'title: "Sign in with email"',
	"status: in_progress",
	'created_at: "2026-11-01T09:00:00Z"',
	"type: feature",
	"priority: high",
	'assignee: "dana"',
	"labels: [auth, ui]",
	"estimate:",
	"  value: 3",
	"  unit: points",
	'due: "2026-12-15"',
	`milestone_uid: "${M1}"`,
	`blocked_by: ["${uid(2)}", "${OTHER_PROJECT_ISSUE}"]`,
	"documents: [docs/guide.md, docs/decisions/decision-1-use-links.md, docs/gone.md]",
	"blocked: true",
	'blocked_reason: "Waiting on the mail provider"',
	'rank: "a0"',
	"custom_note: kept",
	"extensions:",
	"  backlog:",
	"    ordinal: 3",
	"---",
	ISSUE_1_BODY,
].join("\n");

/** A body whose criteria can't come back exactly as items: a struck one. */
const ISSUE_3_BODY =
	"\nOld work.\n\n## Acceptance criteria\n\n- [x] AC-1 Done\n- [ ] ~~AC-2 Dropped~~\n";

const milestoneText = (id: string, milestoneUid: string, extra: string[], body: string): string =>
	[
		"---",
		"schema_version: 1",
		`uid: "${milestoneUid}"`,
		`id: "${id}"`,
		`project_uid: "${ATLAS_UID}"`,
		`title: "Milestone ${id}"`,
		...extra,
		"---",
		body,
	].join("\n");

const commentText = (id: string, n: number, issue: string, extra: string[], body: string): string =>
	[
		"---",
		"schema_version: 1",
		`uid: "${uid(900 + n)}"`,
		`id: "${id}"`,
		`project_uid: "${ATLAS_UID}"`,
		`issue_uid: "${issue}"`,
		...extra,
		"---",
		body,
	].join("\n");

function atlas() {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", [
			'description: "Sign-in work"',
			"documentation:",
			"  - key: docs",
			"    path: docs",
		]),
	);
	content.folder(`${ROOT}/docs`);
	content
		.issue(ROOT, "ATL-1-sign-in-with-email.md", ISSUE_1)
		.issue(ROOT, "ATL-2-mail.md", issueText(2, { title: '"Mail"', status: "todo" }))
		.issue(
			ROOT,
			"ATL-1.1-magic-link.md",
			issueText(3, { id: '"ATL-1.1"', title: '"Magic link"', parent_uid: `"${uid(1)}"` }),
		)
		.issue(
			ROOT,
			"ATL-3-old.md",
			issueText(4, { id: '"ATL-3"', title: '"Old"', status: "done" }).replace(
				"\nBody of 4.\n",
				ISSUE_3_BODY,
			),
		)
		// Invalid: no title. Left out, and listed.
		.issue(ROOT, "ATL-4-broken.md", issueText(5, { id: '"ATL-4"', title: null }))
		.milestone(
			ROOT,
			"m-1-launch.md",
			milestoneText(
				"m-1",
				M1,
				["status: open", 'due: "2026-12-20"', 'created_at: "2026-11-01T09:00:00Z"'],
				"\nShip sign-in.\n",
			),
		)
		.milestone(ROOT, "m-2-later.md", milestoneText("m-2", M2, ["status: done"], ""))
		.comment(
			ROOT,
			"ATL-1-c1.md",
			commentText(
				"ATL-1-c1",
				1,
				uid(1),
				['actor: "dana"', 'via: "cli"', 'created_at: "2026-11-02T10:00:00Z"'],
				"Blocked on mail.\n",
			),
		)
		.comment(
			ROOT,
			"ATL-1-c2.md",
			commentText(
				"ATL-1-c2",
				2,
				uid(1),
				[
					'actor: "ship-cl"',
					'agent: "ship-cl"',
					'via: "mcp claude-code"',
					'created_at: "2026-11-03T09:00:00Z"',
					`reply_to: "${uid(901)}"`,
				],
				"Unblocked: the key came.\n",
			),
		)
		// Its issue is no issue of the project: left out, and listed.
		.comment(
			ROOT,
			"ATL-9-c1.md",
			commentText(
				"ATL-9-c1",
				3,
				uid(99),
				['actor: "asha"', 'via: "cli"', 'created_at: "2026-11-03T09:00:00Z"'],
				"Lost.\n",
			),
		)
		.document(ROOT, "docs/guide.md", "# Guide\n\nHow to sign in.\n")
		.document(
			ROOT,
			"docs/decisions/decision-1-use-links.md",
			[
				"---",
				"id: decision-1",
				"title: Use links",
				"status: accepted",
				'date: "2026-11-01"',
				"tags: [auth]",
				"---",
				"",
				"We sign in with links.",
				"",
			].join("\n"),
		)
		.execution(ROOT, "ATL-1-e1.md", "---\nschema_version: 1\n---\n");
	const target = content;
	target.descriptor(
		TARGET,
		descriptorText(OPS_UID, "OPS", "Ops", ["documentation:", "  - key: docs", "    path: docs"]),
	);
	target.folder(`${TARGET}/docs`);
	const bundles = new MemoryBundles();
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with(
			{ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" },
			{ uid: OPS_UID, path: TARGET, added_at: "2026-11-01T09:00:00Z" },
		),
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		bundles,
	);
	return { content, bundles, api: createShipfr(ports) };
}

type Api = ReturnType<typeof createShipfr>;

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error, null, 2));
	return outcome.value;
}

const exported = async (api: Api): Promise<BundleExport> =>
	value(await api.exportBundle({ scope: { cwd: ROOT } }));

const lines = (bundle: string): Record<string, unknown>[] =>
	bundle
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line) as Record<string, unknown>);

const record = (bundle: string, kind: string, id: string): Record<string, unknown> => {
	const found = lines(bundle).find((line) => line.kind === kind && line.id === id);
	if (found === undefined) throw new Error(`no ${kind} ${id}`);
	return found;
};

/** Every file the memory store holds, as text, to compare before and after. */
function snapshot(content: MemoryContent): string {
	const text = (bytes: Uint8Array | string): string =>
		typeof bytes === "string" ? bytes : decoder.decode(bytes);
	const files = (map: Map<string, Map<string, Uint8Array | string>>) =>
		[...map].map(([root, names]) => [root, [...names].map(([n, b]) => [n, text(b)])]);
	return JSON.stringify({
		descriptors: [...content.descriptors].map(([k, b]) => [k, text(b)]),
		issues: files(content.issues),
		milestones: files(content.milestones),
		comments: files(content.comments),
		documents: [...content.documents].map(([k, b]) => [k, text(b)]),
		folders: [...content.folders].sort(),
	});
}

describe("export bundle", () => {
	it("writes a bundle the import's check accepts, header first, in a fixed order", async () => {
		const { api } = atlas();
		const result = await exported(api);
		const parsed = parseBundle(encoder.encode(result.bundle));
		expect(parsed.problems.filter((p) => p.severity === "error")).toEqual([]);
		const all = lines(result.bundle);
		expect(all[0]).toEqual({
			shipfr_import: 1,
			source: { name: "atl", title: "Atlas", converter: "shipfr export" },
			statuses: [
				{ name: "todo", category: "unstarted" },
				{ name: "in_progress", category: "started" },
				{ name: "review", category: "review" },
				{ name: "done", category: "done" },
				{ name: "canceled", category: "canceled" },
			],
			priorities: ["urgent", "high", "medium", "low"],
		});
		expect(all.slice(1).map((line) => `${line.kind} ${line.id}`)).toEqual([
			"person dana",
			"person ship-cl",
			"milestone m-1",
			"milestone m-2",
			"document decision-1",
			"document docs/guide.md",
			"issue ATL-1",
			"issue ATL-1.1",
			"issue ATL-2",
			"issue ATL-3",
			"comment ATL-1-c1",
			"comment ATL-1-c2",
		]);
		expect(result.counts).toEqual([
			{ kind: "issue", records: 4 },
			{ kind: "milestone", records: 2 },
			{ kind: "document", records: 2 },
			{ kind: "person", records: 2 },
			{ kind: "comment", records: 2 },
			{ kind: "attachment", records: 0 },
		]);
		expect(result.lines).toBe(13);
		expect(result.bytes).toBe(encoder.encode(result.bundle).length);
		expect(result.revision).toMatch(/^sha256:[0-9a-f]{64}$/);
		expect(result.bundle.endsWith("\n")).toBe(true);
	});

	it("holds every issue key the format has a place for, criteria as items, the rest in fields", async () => {
		const { api } = atlas();
		const { bundle } = await exported(api);
		expect(record(bundle, "issue", "ATL-1")).toEqual({
			kind: "issue",
			id: "ATL-1",
			title: "Sign in with email",
			status: "in_progress",
			key: "ATL-1",
			priority: "high",
			type: "feature",
			labels: ["auth", "ui"],
			assignee: "dana",
			created_at: "2026-11-01T09:00:00Z",
			updated_at: "2026-11-29T12:00:00.000Z",
			due: "2026-12-15",
			estimate: { value: 3, unit: "points" },
			milestone: "m-1",
			relations: [
				{ type: "blocked_by", target: "ATL-2" },
				{ type: "blocked_by", target: OTHER_PROJECT_ISSUE },
				{ type: "documents", target: "docs/guide.md" },
				{ type: "documents", target: "decision-1" },
				{ type: "documents", target: "docs/gone.md" },
			],
			body: {
				format: "markdown",
				text: [
					"",
					"Users sign in with a link.",
					"",
					"## Acceptance criteria",
					"",
					"",
					"## Definition of Done",
					"",
					"",
					"## Notes",
					"",
					"2026-11-30 dana: started.",
					"",
				].join("\n"),
			},
			criteria: [
				{ text: "A link signs you in", checked: true },
				{ text: "An old link is refused", checked: false },
			],
			done_criteria: [{ text: "Docs updated", checked: false }],
			fields: {
				blocked: true,
				blocked_reason: "Waiting on the mail provider",
				rank: "a0",
				custom_note: "kept",
				extensions: { backlog: { ordinal: 3 } },
			},
		});
		expect(record(bundle, "issue", "ATL-1.1")).toMatchObject({ key: "ATL-1.1", parent: "ATL-1" });
		// Criteria that don't come back exactly stay in the body.
		const old = record(bundle, "issue", "ATL-3");
		expect(old.body).toEqual({ format: "markdown", text: ISSUE_3_BODY });
		expect(old.criteria).toBeUndefined();
	});

	it("holds milestones, documents, comments and the people they name", async () => {
		const { api } = atlas();
		const { bundle } = await exported(api);
		expect(record(bundle, "milestone", "m-1")).toEqual({
			kind: "milestone",
			id: "m-1",
			title: "Milestone m-1",
			status: "open",
			due: "2026-12-20",
			body: { format: "markdown", text: "\nShip sign-in.\n" },
			fields: { created_at: "2026-11-01T09:00:00Z" },
		});
		expect(record(bundle, "milestone", "m-2")).toEqual({
			kind: "milestone",
			id: "m-2",
			title: "Milestone m-2",
			status: "done",
		});
		expect(record(bundle, "document", "decision-1")).toEqual({
			kind: "document",
			id: "decision-1",
			title: "Use links",
			path: "docs/decisions/decision-1-use-links.md",
			series_id: "decision-1",
			status: "accepted",
			date: "2026-11-01",
			updated_at: "2026-11-29T12:00:00.000Z",
			body: { format: "markdown", text: "\nWe sign in with links.\n" },
			fields: { tags: ["auth"] },
		});
		expect(record(bundle, "document", "docs/guide.md")).toMatchObject({
			title: "Guide",
			path: "docs/guide.md",
			body: { format: "markdown", text: "# Guide\n\nHow to sign in.\n" },
		});
		expect(record(bundle, "comment", "ATL-1-c2")).toEqual({
			kind: "comment",
			id: "ATL-1-c2",
			issue: "ATL-1",
			author: "ship-cl",
			created_at: "2026-11-03T09:00:00Z",
			body: { format: "markdown", text: "Unblocked: the key came." },
			parent: "ATL-1-c1",
		});
		expect(record(bundle, "person", "dana")).toEqual({
			kind: "person",
			id: "dana",
			handle: "dana",
		});
	});

	it("lists what the format can't hold, never dropping it silently", async () => {
		const { api } = atlas();
		const { not_held } = await exported(api);
		expect(not_held.map((n) => [n.item, n.records, n.examples])).toEqual([
			["workflow", 1, ["the default workflow"]],
			["uid", 10, ["m-1", "m-2", "decision-1", "docs/guide.md", "ATL-1"]],
			["fields", 3, ["m-1", "decision-1", "ATL-1"]],
			["criteria_in_body", 1, ["ATL-3"]],
			["unresolved_link", 1, ["ATL-1"]],
			["comment_detail", 2, ["ATL-1-c1", "ATL-1-c2"]],
			["orphan_comment", 1, ["ATL-9-c1"]],
			["execution", 1, ["ATL-1-e1.md"]],
			["project_settings", 2, ["description", "mount docs"]],
			["unreadable_file", 1, [".shipfr/issues/ATL-4-broken.md"]],
		]);
		for (const item of not_held) expect(item.message).not.toBe("");
	});

	it("writes nothing in the project, and gives the same bytes for the same project", async () => {
		const { api, content } = atlas();
		const before = snapshot(content);
		const first = await exported(api);
		const second = await exported(api);
		expect(snapshot(content)).toBe(before);
		expect(second.bundle).toBe(first.bundle);
		expect(second.revision).toBe(first.revision);
	});

	it("changes its bytes when the project changes", async () => {
		const { api, content } = atlas();
		const first = await exported(api);
		content.issue(ROOT, "ATL-2-mail.md", issueText(2, { title: '"Mail service"' }));
		const second = await exported(api);
		expect(second.revision).not.toBe(first.revision);
		expect(record(second.bundle, "issue", "ATL-2").title).toBe("Mail service");
	});

	it("keeps a document's timestamp date in fields, since the bundle's date is a date", async () => {
		const { api, content } = atlas();
		content.document(
			ROOT,
			"docs/notes.md",
			'---\nid: doc-2\ntitle: Notes\ndate: "2026-11-29T08:27:51Z"\n---\nText.\n',
		);
		const { bundle } = await exported(api);
		const notes = record(bundle, "document", "doc-2");
		expect(notes.date).toBeUndefined();
		expect(notes.fields).toEqual({ date: "2026-11-29T08:27:51Z" });
	});

	it("names a record by its UID when another of its kind has the same readable ID", async () => {
		const { api, content } = atlas();
		content.issue(ROOT, "ATL-2-copy.md", issueText(6, { id: '"ATL-2"', title: '"Copy"' }));
		const { bundle } = await exported(api);
		const issues = lines(bundle).filter((line) => line.kind === "issue" && line.key === "ATL-2");
		expect(issues.map((line) => line.id).sort()).toEqual([uid(2), uid(6)]);
		expect(record(bundle, "issue", "ATL-1").relations).toContainEqual({
			type: "blocked_by",
			target: uid(2),
		});
	});

	it("keeps another project's issue as its UID, even when an issue here has that UID, as in a fork", async () => {
		const { api, content } = atlas();
		// ATL-2 waits on Ops' issue whose UID is ATL-1's: a fork's carried entry naming the original's issue reads so.
		content.issue(
			ROOT,
			"ATL-2-mail.md",
			issueText(2, { title: '"Mail"', status: "todo" }, [
				"blocked_by:",
				`  - project_uid: "${OPS_UID}"`,
				`    issue_uid: "${uid(1)}"`,
			]),
		);
		const { bundle, not_held } = await exported(api);
		expect(record(bundle, "issue", "ATL-2").relations).toEqual([
			{ type: "blocked_by", target: uid(1) },
		]);
		expect(not_held.find((n) => n.item === "unresolved_link")?.examples).toContain("ATL-2");
	});

	it("refuses a project that isn't there", async () => {
		const { api } = atlas();
		const outcome = await api.exportBundle({ scope: { cwd: ROOT, project: "NOPE" } });
		expect(outcome.ok).toBe(false);
	});
});

describe("the round trip", () => {
	const call = async <T>(
		api: Api,
		input: Omit<ImportBundleInput, "scope" | "bundle">,
	): Promise<Outcome<T>> =>
		(await api.importBundle({ scope: { cwd: TARGET }, bundle: BUNDLE, ...input })) as Outcome<T>;

	it("imports into an empty project, and the check finds no difference", async () => {
		const { api, content, bundles } = atlas();
		const { bundle } = await exported(api);
		bundles.files.set(BUNDLE, encoder.encode(bundle));
		const check = value(await api.checkImportBundle({ scope: { cwd: TARGET }, bundle: BUNDLE }));
		expect(check.valid).toBe(true);

		const init = value(await call<BundleImportInit>(api, { mode: "init" }));
		expect(init.undecided).toEqual([]);
		const report = value(await call<BundleImportReport>(api, { mode: "dry_run" }));
		expect(report.valid).toBe(true);
		expect(report.invalid).toEqual([]);
		const applied = value(
			await call<BundleImportApplied>(api, {
				mode: "apply",
				source_revision: report.source.revision,
				config_revision: report.config.revision,
			}),
		);
		expect(applied.mode).toBe("apply");
		const verified = value(await call<BundleImportCheck>(api, { mode: "verify" }));
		expect(verified.differences).toEqual([]);
		expect(verified.equal).toBe(true);

		// What came back matches the source: bodies byte for byte, criteria, statuses, links and comments.
		const shown = value(await api.showIssue({ scope: { cwd: TARGET }, ref: "OPS-1" })).issue;
		expect(shown.title).toBe("Sign in with email");
		expect(shown.status).toBe("in_progress");
		expect(shown.body).toBe(ISSUE_1_BODY);
		expect(shown.priority).toBe("high");
		expect(shown.estimate).toEqual({ value: 3, unit: "points" });
		expect(shown.documents).toEqual(["docs/guide.md", "docs/decisions/decision-1-use-links.md"]);
		expect(shown.blocked_by).toHaveLength(1);
		const comments = value(await api.listComments({ scope: { cwd: TARGET }, ref: "OPS-1" }));
		expect(comments.comments.map((c) => [c.actor, c.body?.trim()])).toEqual([
			["dana", "Blocked on mail."],
			["ship-cl", "Unblocked: the key came."],
		]);
		const guide = decoder.decode(content.documents.get(`${TARGET}/docs/guide.md`) as Uint8Array);
		expect(guide).not.toContain("id:");
		expect(guide).toContain("# Guide\n\nHow to sign in.\n");
	});
});
