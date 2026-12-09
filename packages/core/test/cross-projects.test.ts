import type {
	ClaimHolder,
	EditIssueInput,
	IssueEdit,
	MoveReason,
	Outcome,
	ShipfrError,
} from "@shipfr/contracts";
import { describe, expect, it, vi } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// ADR 0013 and ADR 0031 (cross-project dependencies): a `blocked_by` mapping of `project_uid` and `issue_uid` names an
// issue in another registered project; only the dependent file is written; other projects are read, each once.

const ATL = "/dev/atlas";
const WEB = "/dev/web";
const GONE = "/dev/gone";
const WEB_UID = "019b3fa1-2ce8-7000-8000-000000000200";
const GONE_UID = "019b3fa1-2ce8-7000-8000-000000000300";
const LOST_UID = "019b3fa1-2ce8-7000-8000-000000000400";
const decoder = new TextDecoder();
const A: ClaimHolder = { token: "a".repeat(43), actor: "agent-a", via: "cli" };

/** WEB-n: an issue of Atlas web, its UID `uid(200 + n)`. */
const webUid = (n: number): string => uid(200 + n);
function webIssue(n: number, status = "todo", extra: readonly string[] = []): string {
	return issueText(
		200 + n,
		{ id: `"WEB-${n}"`, project_uid: `"${WEB_UID}"`, status, title: `"Web ${n}"` },
		extra,
	).replace(`Body of ${200 + n}.`, `Body of WEB-${n}.`);
}
function atlIssue(n: number, status = "todo", extra: readonly string[] = []): string {
	return issueText(n, { status }, extra);
}
const mapping = (project: string, issue: string): string[] => [
	`  - project_uid: ${project}`,
	`    issue_uid: ${issue}`,
];

interface Setup {
	readonly atl?: Record<string, string>;
	readonly web?: Record<string, string>;
	readonly webArchived?: boolean;
	readonly gone?: boolean;
	readonly atlWorkflow?: string;
}

function workspace(setup: Setup = {}) {
	const content = new MemoryContent()
		.descriptor(
			ATL,
			descriptorText(ATLAS_UID, "ATL", "Atlas", [`workflow: ${setup.atlWorkflow ?? "simple"}`]),
		)
		.descriptor(WEB, descriptorText(WEB_UID, "WEB", "Atlas web"));
	const atl = setup.atl ?? { "ATL-1-one.md": atlIssue(1), "ATL-2-two.md": atlIssue(2) };
	const web = setup.web ?? { "WEB-7-seven.md": webIssue(7), "WEB-8-eight.md": webIssue(8) };
	for (const [name, text] of Object.entries(atl)) content.issue(ATL, name, text);
	for (const [name, text] of Object.entries(web)) content.issue(WEB, name, text);
	const registry = new MemoryRegistry().with(
		{ uid: ATLAS_UID, path: ATL, added_at: "2026-11-01T09:00:00Z" },
		{
			uid: WEB_UID,
			path: WEB,
			added_at: "2026-11-01T09:00:00Z",
			...(setup.webArchived === true ? { archived_at: "2026-12-01T09:00:00Z" } : {}),
		},
		...(setup.gone === true
			? [{ uid: GONE_UID, path: GONE, added_at: "2026-11-01T09:00:00Z" }]
			: []),
	);
	const ports = memoryPorts(content, registry);
	const api = createShipfr(ports);
	const atlScope = { cwd: ATL };
	const webScope = { cwd: WEB };
	return {
		content,
		api,
		text: (root: string, name: string): string => decoder.decode(content.issueBytes(root, name)),
		edit: (
			ref: string,
			input: Omit<EditIssueInput, "scope" | "ref">,
		): Promise<Outcome<IssueEdit>> => api.editIssue({ scope: atlScope, ref, ...input }),
		editWeb: (
			ref: string,
			input: Omit<EditIssueInput, "scope" | "ref">,
		): Promise<Outcome<IssueEdit>> => api.editIssue({ scope: webScope, ref, ...input }),
		showWarnings: async (ref: string, root = ATL) => {
			const shown = await api.showIssue({ scope: root === ATL ? atlScope : webScope, ref });
			if (!shown.ok) throw new Error(JSON.stringify(shown.error));
			return shown.warnings;
		},
		show: async (ref: string, root = ATL) =>
			value(await api.showIssue({ scope: root === ATL ? atlScope : webScope, ref })),
		ready: async () => value(await api.readyIssues({ scope: atlScope })),
		claim: (ref: string) => api.claimIssue({ scope: atlScope, ref, holder: A }),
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

function reasonsOf(refused: ShipfrError): MoveReason[] {
	return (refused.details as { reasons: MoveReason[] }).reasons;
}

const workflowText = (states: readonly string[]): string =>
	["---", "schema_version: 1", 'name: "Custom"', "states:", ...states, "---", ""].join("\n");

describe("issue dep add across projects", () => {
	it("appends a block mapping to the dependent file only, at the list's dash indent", async () => {
		const t = workspace({
			atl: {
				"ATL-1-one.md": atlIssue(1, "todo", ["blocked_by:", `  - ${uid(2)}`]),
				"ATL-2-two.md": atlIssue(2),
			},
		});
		const before = t.text(ATL, "ATL-1-one.md");
		const webBefore = t.text(WEB, "WEB-7-seven.md");
		const edited = value(await t.edit("ATL-1", { add_blocked_by: ["WEB-7"] }));
		expect(t.text(ATL, "ATL-1-one.md")).toBe(
			before.replace(
				`  - ${uid(2)}\n`,
				`  - ${uid(2)}\n${mapping(WEB_UID, webUid(7)).join("\n")}\n`,
			),
		);
		expect(t.text(WEB, "WEB-7-seven.md")).toBe(webBefore);
		expect(t.content.issueWrites.map(({ root, name }) => [root, name])).toStrictEqual([
			[ATL, "ATL-1-one.md"],
		]);
		expect(edited.changes).toStrictEqual([
			{
				field: "blocked_by",
				previous: [uid(2)],
				value: [uid(2), { project_uid: WEB_UID, issue_uid: webUid(7) }],
			},
		]);
		expect(edited.dependencies?.changed).toStrictEqual([
			{
				uid: webUid(7),
				resolved: true,
				id: "WEB-7",
				title: "Web 7",
				status: "todo",
				status_label: "To Do",
				project_uid: WEB_UID,
				project_key: "WEB",
				project_name: "Atlas web",
				disclosure: null,
				done: false,
			},
		]);
		expect(edited.dependencies?.blockers.map((b) => b.id)).toStrictEqual(["ATL-2", "WEB-7"]);
		// Adding it again changes nothing.
		const again = value(await t.edit("ATL-1", { add_blocked_by: ["web-7"] }));
		expect(again.change).toBe("unchanged");
		expect(again.dependencies?.already.map((b) => b.id)).toStrictEqual(["WEB-7"]);
	});

	it("appends a flow mapping to a flow list, and starts a block list when there is none", async () => {
		const t = workspace({
			atl: {
				"ATL-1-one.md": atlIssue(1, "todo", [`blocked_by: [${uid(2)}]`]),
				"ATL-2-two.md": atlIssue(2),
			},
		});
		const before = t.text(ATL, "ATL-1-one.md");
		value(await t.edit("ATL-1", { add_blocked_by: ["WEB-7"] }));
		expect(t.text(ATL, "ATL-1-one.md")).toBe(
			before.replace(
				`blocked_by: [${uid(2)}]`,
				`blocked_by: [${uid(2)}, { project_uid: ${WEB_UID}, issue_uid: ${webUid(7)} }]`,
			),
		);
		const plain = t.text(ATL, "ATL-2-two.md");
		value(await t.edit("ATL-2", { add_blocked_by: ["WEB-8"] }));
		expect(t.text(ATL, "ATL-2-two.md")).toBe(
			plain.replace(
				"\n---\n\nBody",
				`\nblocked_by:\n${mapping(WEB_UID, webUid(8)).join("\n")}\n---\n\nBody`,
			),
		);
	});

	it("refuses a cycle across projects with its path and the projects it couldn't read", async () => {
		const t = workspace({
			gone: true,
			web: {
				// The search tries the unavailable project before it reaches the cycle through WEB-8.
				"WEB-7-seven.md": webIssue(7, "todo", [
					"blocked_by:",
					...mapping(GONE_UID, uid(301)),
					`  - ${webUid(8)}`,
				]),
				"WEB-8-eight.md": webIssue(8, "todo", ["blocked_by:", ...mapping(ATLAS_UID, uid(1))]),
			},
		});
		const before = t.text(ATL, "ATL-1-one.md");
		const refused = error(await t.edit("ATL-1", { add_blocked_by: ["WEB-7"] }));
		expect(refused.code).toBe("dependency.cycle");
		expect(refused.message).toBe(
			"ATL-1 can't wait on WEB-7: that would make a cycle, ATL-1 → WEB-7 → WEB-8 → ATL-1. Nothing was written.",
		);
		expect(refused.details).toMatchObject({
			ref: "WEB-7",
			path: [
				{ project_uid: ATLAS_UID, project_key: "ATL", uid: uid(1), id: "ATL-1" },
				{ project_uid: WEB_UID, project_key: "WEB", uid: webUid(7), id: "WEB-7" },
				{ project_uid: WEB_UID, project_key: "WEB", uid: webUid(8), id: "WEB-8" },
				{ project_uid: ATLAS_UID, project_key: "ATL", uid: uid(1), id: "ATL-1" },
			],
			unread: [{ uid: GONE_UID, reason: "unavailable" }],
		});
		expect(t.text(ATL, "ATL-1-one.md")).toBe(before);
		expect(t.content.issueWrites).toStrictEqual([]);
	});

	it("warns of the projects a successful add's cycle search couldn't read", async () => {
		const t = workspace({
			gone: true,
			web: {
				"WEB-7-seven.md": webIssue(7, "todo", ["blocked_by:", ...mapping(GONE_UID, uid(301))]),
			},
		});
		const added = await t.edit("ATL-1", { add_blocked_by: ["WEB-7"] });
		value(added);
		expect(added.ok && added.warnings).toMatchObject([
			{
				code: "dependency.unread_projects",
				severity: "warning",
				details: { unread: [{ uid: GONE_UID, path: GONE, reason: "unavailable" }] },
			},
		]);
		// An add whose search reads no other project warns of nothing.
		const plain = await workspace({}).edit("ATL-2", { add_blocked_by: ["ATL-1"] });
		expect(plain.ok && plain.warnings).toStrictEqual([]);
	});

	it("keeps a same-project cycle's error as before when the search also read another project", async () => {
		const t = workspace({
			atl: {
				"ATL-1-one.md": atlIssue(1),
				"ATL-2-two.md": atlIssue(2, "todo", [
					"blocked_by:",
					...mapping(WEB_UID, webUid(7)),
					`  - ${uid(1)}`,
				]),
			},
		});
		const refused = error(await t.edit("ATL-1", { add_blocked_by: ["ATL-2"] }));
		expect(refused.code).toBe("dependency.cycle");
		expect(Object.keys(refused.details ?? {})).toStrictEqual(["ref", "cycle"]);
	});

	it("names a mapping of the issue's own project as the plain issue in the answer's links", async () => {
		const t = workspace({
			atl: {
				"ATL-1-one.md": atlIssue(1, "todo", ["blocked_by:", ...mapping(ATLAS_UID, uid(2))]),
				"ATL-2-two.md": atlIssue(2),
			},
		});
		const edited = value(await t.edit("ATL-1", { add_blocked_by: ["WEB-7"] }));
		expect(
			edited.links?.map((link) => [link.id, link.resolved, link.disclosure ?? null]),
		).toStrictEqual([
			["ATL-2", true, null],
			["WEB-7", true, null],
		]);
	});

	it("finds a cycle that runs from this project through another and back", async () => {
		const t = workspace({
			atl: {
				"ATL-1-one.md": atlIssue(1),
				"ATL-2-two.md": atlIssue(2, "todo", ["blocked_by:", ...mapping(WEB_UID, webUid(7))]),
			},
			web: {
				"WEB-7-seven.md": webIssue(7, "todo", ["blocked_by:", ...mapping(ATLAS_UID, uid(1))]),
			},
		});
		// ATL-1 waiting on ATL-2 closes ATL-1 → ATL-2 → WEB-7 → ATL-1.
		const refused = error(await t.edit("ATL-1", { add_blocked_by: ["ATL-2"] }));
		expect(refused.code).toBe("dependency.cycle");
		expect(refused.message).toContain("ATL-1 → ATL-2 → WEB-7 → ATL-1");
		expect((refused.details as { unread: unknown[] }).unread).toStrictEqual([]);
	});

	it("keeps a same-project cycle's error as before, without path or unread", async () => {
		const t = workspace({
			atl: {
				"ATL-1-one.md": atlIssue(1),
				"ATL-2-two.md": atlIssue(2, "todo", [`blocked_by: [${uid(1)}]`]),
			},
		});
		const refused = error(await t.edit("ATL-1", { add_blocked_by: ["ATL-2"] }));
		expect(refused.details).toStrictEqual({
			ref: "ATL-2",
			cycle: [
				{ uid: uid(1), id: "ATL-1" },
				{ uid: uid(2), id: "ATL-2" },
				{ uid: uid(1), id: "ATL-1" },
			],
		});
	});

	it("refuses an archived target project, a missing issue and a key no project has", async () => {
		const archived = workspace({ webArchived: true });
		expect(error(await archived.edit("ATL-1", { add_blocked_by: ["WEB-7"] }))).toMatchObject({
			code: "project.archived",
			details: { ref: "WEB-7", uid: WEB_UID, path: WEB },
		});
		const t = workspace({ gone: true });
		expect(error(await t.edit("ATL-1", { add_blocked_by: ["WEB-99"] })).code).toBe(
			"not_found.issue",
		);
		// An unavailable project's key can't be read, so the hint names its folder.
		const unknown = error(await t.edit("ATL-1", { add_blocked_by: ["NOPE-1"] }));
		expect(unknown).toMatchObject({
			code: "dependency.cross_project",
			details: { ref: "NOPE-1", unavailable: [{ uid: GONE_UID, path: GONE }] },
		});
		expect(unknown.hint).toContain(GONE);
		expect(t.content.issueWrites).toStrictEqual([]);
	});

	it("removes an entry by its readable ID, or by its UID even when its project can't be read", async () => {
		const t = workspace({
			atl: {
				"ATL-1-one.md": atlIssue(1, "todo", [
					"blocked_by:",
					`  - ${uid(2)}`,
					...mapping(WEB_UID, webUid(7)),
					...mapping(LOST_UID, uid(401)),
				]),
				"ATL-2-two.md": atlIssue(2),
			},
		});
		const before = t.text(ATL, "ATL-1-one.md");
		value(await t.edit("ATL-1", { remove_blocked_by: ["WEB-7"] }));
		expect(t.text(ATL, "ATL-1-one.md")).toBe(
			before.replace(`${mapping(WEB_UID, webUid(7)).join("\n")}\n`, ""),
		);
		const removed = value(await t.edit("ATL-1", { remove_blocked_by: [uid(401)] }));
		expect(removed.dependencies?.changed).toMatchObject([
			{ uid: uid(401), project_uid: LOST_UID, disclosure: "not_registered", resolved: false },
		]);
		expect(t.text(ATL, "ATL-1-one.md")).toBe(
			before
				.replace(`${mapping(WEB_UID, webUid(7)).join("\n")}\n`, "")
				.replace(`${mapping(LOST_UID, uid(401)).join("\n")}\n`, ""),
		);
	});
});

describe("judging a prerequisite in another project", () => {
	it("keeps ATL-1 out of ready work while WEB-7 is open, and offers it once WEB-7 is done", async () => {
		const extra = ["blocked_by:", ...mapping(WEB_UID, webUid(7))];
		const open = workspace({ atl: { "ATL-1-one.md": atlIssue(1, "todo", extra) } });
		const waiting = await open.ready();
		expect(waiting.issues).toStrictEqual([]);
		expect(waiting.excluded.waiting).toBe(1);
		const done = workspace({
			atl: { "ATL-1-one.md": atlIssue(1, "todo", extra) },
			web: { "WEB-7-seven.md": webIssue(7, "done") },
		});
		expect((await done.ready()).issues.map((row) => row.id)).toStrictEqual(["ATL-1"]);
		// Archived, it still counts by its state.
		const archived = workspace({
			webArchived: true,
			atl: { "ATL-1-one.md": atlIssue(1, "todo", extra) },
			web: { "WEB-7-seven.md": webIssue(7, "done") },
		});
		expect((await archived.ready()).issues.map((row) => row.id)).toStrictEqual(["ATL-1"]);
	});

	it("counts an unregistered, unavailable or unresolved target as open", async () => {
		const t = workspace({
			gone: true,
			atl: {
				"ATL-1-one.md": atlIssue(1, "todo", ["blocked_by:", ...mapping(LOST_UID, uid(401))]),
				"ATL-2-two.md": atlIssue(2, "todo", ["blocked_by:", ...mapping(GONE_UID, uid(301))]),
				"ATL-3-three.md": atlIssue(3, "todo", ["blocked_by:", ...mapping(WEB_UID, webUid(99))]),
			},
		});
		const ready = await t.ready();
		expect(ready.issues).toStrictEqual([]);
		expect(ready.excluded.waiting).toBe(3);
	});

	it("gives the move gate a reason with the disclosure for each open target", async () => {
		const t = workspace({
			gone: true,
			atlWorkflow: "software",
			atl: {
				"ATL-1-one.md": atlIssue(1, "ready", [
					"blocked_by:",
					...mapping(WEB_UID, webUid(7)),
					...mapping(GONE_UID, uid(301)),
					...mapping(LOST_UID, uid(401)),
					...mapping(WEB_UID, webUid(99)),
				]),
			},
			web: { "WEB-7-seven.md": webIssue(7, "in_progress") },
		});
		value(await t.claim("ATL-1"));
		const refused = error(await t.edit("ATL-1", { status: "in_progress", holder: A }));
		expect(reasonsOf(refused)).toStrictEqual([
			{
				code: "prerequisites",
				message: "WEB-7 is In Progress",
				uid: webUid(7),
				id: "WEB-7",
				status: "in_progress",
				category: "started",
				project_uid: WEB_UID,
				project_key: "WEB",
				disclosure: null,
			},
			{
				code: "prerequisites",
				message: `${uid(301)}'s project is unavailable, so it counts as open`,
				uid: uid(301),
				id: null,
				status: null,
				category: null,
				project_uid: GONE_UID,
				project_key: null,
				disclosure: "unavailable",
			},
			{
				code: "prerequisites",
				message: `${uid(401)} is in a project not registered here (${LOST_UID}), so it counts as open`,
				uid: uid(401),
				id: null,
				status: null,
				category: null,
				project_uid: LOST_UID,
				project_key: null,
				disclosure: "not_registered",
			},
			{
				code: "prerequisites",
				message: `${webUid(99)} names no issue in WEB, so it counts as open`,
				uid: webUid(99),
				id: null,
				status: null,
				category: null,
				project_uid: WEB_UID,
				project_key: "WEB",
				disclosure: "unresolved",
			},
		]);
	});

	it("lets the move through once the other project's issue is done", async () => {
		const t = workspace({
			atlWorkflow: "software",
			atl: {
				"ATL-1-one.md": atlIssue(1, "ready", ["blocked_by:", ...mapping(WEB_UID, webUid(7))]),
			},
			web: { "WEB-7-seven.md": webIssue(7, "done") },
		});
		value(await t.claim("ATL-1"));
		const moved = value(await t.edit("ATL-1", { status: "in_progress", holder: A }));
		expect(moved.issue.status).toBe("in_progress");
	});
});

describe("issue show across projects", () => {
	it("lists the blockers in file order with their project, and what the issue blocks there", async () => {
		const t = workspace({
			atl: {
				"ATL-1-one.md": atlIssue(1, "todo", [
					"blocked_by:",
					...mapping(WEB_UID, webUid(7)),
					`  - ${uid(2)}`,
				]),
				"ATL-2-two.md": atlIssue(2),
			},
		});
		const shown = await t.show("ATL-1");
		expect(shown.issue.blocked_by).toStrictEqual([uid(2)]);
		expect(shown.issue.cross_project_blocked_by).toStrictEqual([
			{ project_uid: WEB_UID, issue_uid: webUid(7) },
		]);
		expect(shown.blockers.map((b) => [b.id, b.project_key ?? null])).toStrictEqual([
			["WEB-7", "WEB"],
			["ATL-2", null],
		]);
		expect("unread" in shown).toBe(false);
		const web = await t.show("WEB-7", WEB);
		expect(web.blocks).toStrictEqual([
			{
				uid: uid(1),
				resolved: true,
				id: "ATL-1",
				title: "Issue 1",
				status: "todo",
				status_label: "To Do",
				project_uid: ATLAS_UID,
				project_key: "ATL",
				project_name: "Atlas",
				disclosure: null,
			},
		]);
	});

	it("discloses an unavailable target, and lists the projects it couldn't read", async () => {
		const t = workspace({
			gone: true,
			atl: {
				"ATL-1-one.md": atlIssue(1, "todo", ["blocked_by:", ...mapping(GONE_UID, uid(301))]),
			},
		});
		const shown = await t.show("ATL-1");
		expect(shown.blockers).toStrictEqual([
			{
				uid: uid(301),
				resolved: false,
				id: null,
				title: null,
				status: null,
				status_label: null,
				project_uid: GONE_UID,
				project_key: null,
				project_name: null,
				disclosure: "unavailable",
				done: false,
			},
		]);
		expect(shown.unread).toMatchObject([{ uid: GONE_UID, path: GONE, reason: "unavailable" }]);
	});

	it("gives an entry naming the issue itself one error, in either form or both", async () => {
		const self = (lines: readonly string[]) =>
			workspace({ atl: { "ATL-1-one.md": atlIssue(1, "todo", lines) } });
		const errors = async (lines: readonly string[]) => {
			const shown = await self(lines).show("ATL-1");
			return shown.issue.diagnostics
				.filter((d) => d.severity === "error")
				.map((d) => [d.code, d.key]);
		};
		const one = [["validation.bad_value", "blocked_by"]];
		expect(await errors(["blocked_by:", ...mapping(ATLAS_UID, uid(1))])).toStrictEqual(one);
		expect(await errors([`blocked_by: [${uid(1)}]`])).toStrictEqual(one);
		expect(
			await errors(["blocked_by:", `  - ${uid(1)}`, ...mapping(ATLAS_UID, uid(1))]),
		).toStrictEqual(one);
		// The list as `issue list` reads it says the same.
		const listed = value(
			await self([`blocked_by: [${uid(1)}]`]).api.listIssues({ scope: { cwd: ATL } }),
		);
		expect(
			listed.issues[0]?.diagnostics.filter((d) => d.severity === "error").map((d) => d.code),
		).toStrictEqual(["validation.bad_value"]);
	});

	it("shows an issue without cross-project entries exactly as before", async () => {
		const t = workspace({
			atl: {
				"ATL-1-one.md": atlIssue(1, "todo", [`blocked_by: [${uid(2)}]`]),
				"ATL-2-two.md": atlIssue(2),
			},
		});
		const shown = await t.show("ATL-1");
		expect("cross_project_blocked_by" in shown.issue).toBe(false);
		expect("unread" in shown).toBe(false);
		expect(shown.blockers).toStrictEqual([
			{ uid: uid(2), resolved: true, id: "ATL-2", title: "Issue 2", status: "todo" },
		]);
		expect(shown.blocks).toStrictEqual([]);
	});
});

describe("reads of other projects", () => {
	it("reads each named project once, and none that no entry names", async () => {
		const t = workspace({
			gone: true,
			atl: {
				"ATL-1-one.md": atlIssue(1, "todo", ["blocked_by:", ...mapping(WEB_UID, webUid(7))]),
				"ATL-2-two.md": atlIssue(2, "todo", ["blocked_by:", ...mapping(WEB_UID, webUid(8))]),
				"ATL-3-three.md": atlIssue(3),
			},
		});
		const read = vi.spyOn(t.content, "readIssueFile");
		await t.ready();
		const reads = read.mock.calls.map(([root, name]) => `${root}/${name}`);
		// Each of WEB's files once, though two entries name WEB; nothing of the unavailable project.
		expect(reads.filter((path) => path.startsWith(`${WEB}/`)).sort()).toStrictEqual([
			`${WEB}/WEB-7-seven.md`,
			`${WEB}/WEB-8-eight.md`,
		]);
		expect(reads.some((path) => path.startsWith(GONE))).toBe(false);
		// Without cross-project entries, only the project itself is read.
		const plain = workspace({ gone: true });
		const plainRead = vi.spyOn(plain.content, "readIssueFile");
		await plain.ready();
		expect(plainRead.mock.calls.every(([root]) => root === ATL)).toBe(true);
	});
});

describe("related issues (ADR 0031)", () => {
	it("writes a link on one side only and shows it on both, across projects", async () => {
		const t = workspace();
		const webBefore = t.text(WEB, "WEB-7-seven.md");
		const before = t.text(ATL, "ATL-1-one.md");
		const edited = value(await t.edit("ATL-1", { add_related: ["WEB-7"] }));
		expect(t.text(ATL, "ATL-1-one.md")).toBe(
			before.replace(
				"\n---\n\nBody",
				`\nrelated:\n${mapping(WEB_UID, webUid(7)).join("\n")}\n---\n\nBody`,
			),
		);
		expect(t.text(WEB, "WEB-7-seven.md")).toBe(webBefore);
		expect(edited.related?.changed.map((b) => b.id)).toStrictEqual(["WEB-7"]);
		expect((await t.show("ATL-1")).related?.map((b) => [b.id, b.project_key])).toStrictEqual([
			["WEB-7", "WEB"],
		]);
		expect((await t.show("WEB-7", WEB)).related?.map((b) => [b.id, b.project_key])).toStrictEqual([
			["ATL-1", "ATL"],
		]);
		// From the other side it is already related, and nothing is written.
		const again = value(await t.editWeb("WEB-7", { add_related: ["ATL-1"] }));
		expect(again.change).toBe("unchanged");
		expect(again.related?.already.map((b) => b.id)).toStrictEqual(["ATL-1"]);
		expect(t.text(WEB, "WEB-7-seven.md")).toBe(webBefore);
	});

	it("relates issues of one project with a plain UID, and refuses the issue itself", async () => {
		const t = workspace();
		value(await t.edit("ATL-1", { add_related: ["ATL-2"] }));
		expect(t.text(ATL, "ATL-1-one.md")).toContain(`\nrelated: [${uid(2)}]\n`);
		expect((await t.show("ATL-2")).related?.map((b) => b.id)).toStrictEqual(["ATL-1"]);
		const self = error(await t.edit("ATL-1", { add_related: ["ATL-1"] }));
		expect(self.code).toBe("invalid_input");
	});

	it("removes a link from the side that holds it, in a write of its own", async () => {
		const t = workspace({
			atl: {
				"ATL-1-one.md": atlIssue(1, "todo", ["related:", ...mapping(WEB_UID, webUid(7))]),
				"ATL-2-two.md": atlIssue(2),
			},
		});
		const webBefore = t.text(WEB, "WEB-7-seven.md");
		const removed = value(
			await t.editWeb("WEB-7", { remove_related: ["ATL-1"], idempotency_key: "k-unrelate" }),
		);
		expect(removed.change).toBe("unchanged");
		expect(removed.related?.changed.map((b) => b.id)).toStrictEqual(["ATL-1"]);
		expect(removed.other_sides?.map((side) => [side.issue.id, side.change])).toStrictEqual([
			["ATL-1", "replaced"],
		]);
		expect(t.text(ATL, "ATL-1-one.md")).not.toContain(WEB_UID);
		expect(t.text(WEB, "WEB-7-seven.md")).toBe(webBefore);
		expect((await t.show("WEB-7", WEB)).related).toBeUndefined();
	});

	it("writes each other side for two long keys alike in their first 118 characters", async () => {
		const t = workspace({
			atl: {
				"ATL-1-one.md": atlIssue(1, "todo", ["related:", ...mapping(WEB_UID, webUid(7))]),
				"ATL-2-two.md": atlIssue(2, "todo", ["related:", ...mapping(WEB_UID, webUid(7))]),
			},
		});
		const shared = "k".repeat(118);
		for (const [ref, key] of [
			["ATL-1", `${shared}-one`],
			["ATL-2", `${shared}-two`],
		] as const) {
			const removed = await t.editWeb("WEB-7", { remove_related: [ref], idempotency_key: key });
			expect(value(removed).other_sides?.map((side) => [side.issue.id, side.change])).toStrictEqual(
				[[ref, "replaced"]],
			);
			expect(removed.ok && removed.warnings).toStrictEqual([]);
		}
		expect(t.text(ATL, "ATL-1-one.md")).not.toContain(WEB_UID);
		expect(t.text(ATL, "ATL-2-two.md")).not.toContain(WEB_UID);
	});

	it("warns of each entry it can't show, with its disclosure", async () => {
		const t = workspace({
			gone: true,
			atl: {
				"ATL-1-one.md": atlIssue(1, "todo", [
					"related:",
					...mapping(GONE_UID, uid(301)),
					...mapping(LOST_UID, uid(401)),
					`  - ${uid(99)}`,
				]),
			},
		});
		const warnings = await t.showWarnings("ATL-1");
		expect(
			warnings
				.filter((w) => w.code === "link.related_unresolved")
				.map((w) => (w.details as { disclosure: string }).disclosure),
		).toStrictEqual(["unavailable", "not_registered", "unresolved"]);
	});
	it("removes by the other issue's UID when only that issue, in another project, holds the link", async () => {
		const t = workspace({
			web: {
				"WEB-7-seven.md": webIssue(7, "todo", ["related:", ...mapping(ATLAS_UID, uid(1))]),
				"WEB-8-eight.md": webIssue(8),
			},
		});
		const atlBefore = t.text(ATL, "ATL-1-one.md");
		const removed = value(await t.edit("ATL-1", { remove_related: [webUid(7)] }));
		expect(removed.related?.changed.map((b) => [b.id, b.project_key])).toStrictEqual([
			["WEB-7", "WEB"],
		]);
		expect(removed.related?.already).toStrictEqual([]);
		expect(removed.other_sides?.map((side) => [side.issue.id, side.change])).toStrictEqual([
			["WEB-7", "replaced"],
		]);
		expect(t.text(WEB, "WEB-7-seven.md")).not.toContain(ATLAS_UID);
		expect(t.text(ATL, "ATL-1-one.md")).toBe(atlBefore);
	});

	it("keeps the first write when the other side can't be written, and warns", async () => {
		const t = workspace({
			atl: {
				"ATL-1-one.md": atlIssue(1, "todo", ["related:", ...mapping(WEB_UID, webUid(7))]),
				"ATL-2-two.md": atlIssue(2),
			},
		});
		t.content.beforeIssueWrite = (root) => {
			if (root === ATL) throw new Error("The disk is full.");
		};
		const removed = await t.editWeb("WEB-7", { remove_related: ["ATL-1"] });
		expect(value(removed).other_sides).toStrictEqual([]);
		expect(removed.ok && removed.warnings).toContainEqual(
			expect.objectContaining({
				code: "link.other_side_unwritten",
				details: { ref: "ATL-1", error: expect.any(String) },
			}),
		);
		expect(t.text(ATL, "ATL-1-one.md")).toContain(WEB_UID);
	});

	it("warns once for an issue written twice, as its UID and as a mapping of its own project", async () => {
		const t = workspace({
			atl: {
				"ATL-1-one.md": atlIssue(1, "todo", [
					"related:",
					`  - ${uid(99)}`,
					...mapping(ATLAS_UID, uid(99)),
				]),
			},
		});
		const warnings = (await t.showWarnings("ATL-1")).filter(
			(w) => w.code === "link.related_unresolved",
		);
		expect(warnings).toHaveLength(1);
	});
});

describe("duplicates (ADR 0031)", () => {
	it("moves an open issue to the first canceled state in the same write", async () => {
		const t = workspace();
		const before = t.text(ATL, "ATL-1-one.md");
		const edited = value(await t.edit("ATL-1", { duplicate_of: "ATL-2" }));
		expect(edited.issue.status).toBe("canceled");
		expect(edited.duplicate?.id).toBe("ATL-2");
		expect(t.text(ATL, "ATL-1-one.md")).toBe(
			before
				.replace("status: todo", "status: canceled")
				.replace("\n---\n\nBody", `\nduplicate_of: "${uid(2)}"\n---\n\nBody`),
		);
		expect((await t.show("ATL-2")).duplicates?.map((b) => b.id)).toStrictEqual(["ATL-1"]);
		expect((await t.show("ATL-1")).duplicate_of?.id).toBe("ATL-2");
	});

	it("keeps the status with keep_status, and clears without moving", async () => {
		const t = workspace();
		value(await t.edit("ATL-1", { duplicate_of: "WEB-7", keep_status: true }));
		expect(t.text(ATL, "ATL-1-one.md")).toContain(
			`duplicate_of: { project_uid: ${WEB_UID}, issue_uid: ${webUid(7)} }`,
		);
		expect((await t.show("WEB-7", WEB)).duplicates?.map((b) => b.id)).toStrictEqual(["ATL-1"]);
		// From another project's issue to one of its own: the mapping becomes a UID.
		const moved = value(await t.edit("ATL-1", { duplicate_of: "ATL-2", keep_status: true }));
		expect(moved.issue.status).toBe("todo");
		expect(t.text(ATL, "ATL-1-one.md")).toContain(`duplicate_of: "${uid(2)}"`);
		const cleared = value(await t.edit("ATL-1", { duplicate_of: null }));
		expect(cleared.issue.status).toBe("todo");
		expect(t.text(ATL, "ATL-1-one.md")).toContain("duplicate_of: null");
	});

	it("refuses itself and a loop, and warns of a loop made by hand", async () => {
		const t = workspace({
			atl: {
				"ATL-1-one.md": atlIssue(1),
				"ATL-2-two.md": atlIssue(2, "todo", [`duplicate_of: "${uid(1)}"`]),
			},
		});
		expect(error(await t.edit("ATL-1", { duplicate_of: "ATL-1" }))).toMatchObject({
			code: "dependency.cycle",
			details: { reason: "duplicate" },
		});
		const loop = error(await t.edit("ATL-1", { duplicate_of: "ATL-2" }));
		expect(loop.code).toBe("dependency.cycle");
		expect(loop.message).toContain("ATL-1 → ATL-2 → ATL-1");
		const hand = workspace({
			atl: {
				"ATL-1-one.md": atlIssue(1, "todo", [`duplicate_of: "${uid(2)}"`]),
				"ATL-2-two.md": atlIssue(2, "todo", [`duplicate_of: "${uid(1)}"`]),
			},
		});
		expect((await hand.showWarnings("ATL-1")).map((w) => w.code)).toContain("link.duplicate_cycle");
	});

	it("needs the holder's claim to move a claimed issue", async () => {
		const t = workspace();
		value(await t.claim("ATL-1"));
		const before = t.text(ATL, "ATL-1-one.md");
		const refused = error(await t.edit("ATL-1", { duplicate_of: "ATL-2", actor: "someone" }));
		expect(refused.code).toBe("conflict.claim_held");
		expect(t.text(ATL, "ATL-1-one.md")).toBe(before);
		value(await t.edit("ATL-1", { duplicate_of: "ATL-2", keep_status: true, actor: "someone" }));
	});

	it("leaves a done or canceled issue where it is", async () => {
		const t = workspace({
			atl: {
				"ATL-1-one.md": atlIssue(1, "done"),
				"ATL-2-two.md": atlIssue(2),
				"ATL-3-three.md": atlIssue(3, "canceled"),
			},
		});
		expect(value(await t.edit("ATL-1", { duplicate_of: "ATL-2" })).issue.status).toBe("done");
		expect(value(await t.edit("ATL-3", { duplicate_of: "ATL-2" })).issue.status).toBe("canceled");
		expect(t.text(ATL, "ATL-1-one.md")).toContain("status: done");
	});

	it("refuses to close an issue in a workflow with no canceled state, unless keep_status", async () => {
		const t = workspace({
			atlWorkflow: "nocancel.md",
			atl: { "ATL-1-one.md": atlIssue(1, "open"), "ATL-2-two.md": atlIssue(2, "open") },
		});
		t.content.workflow(
			ATL,
			"nocancel.md",
			workflowText([
				"  - slug: open",
				'    label: "Open"',
				"    category: unstarted",
				"    next: any",
				"  - slug: closed",
				'    label: "Closed"',
				"    category: done",
				"    next: any",
			]),
		);
		const before = t.text(ATL, "ATL-1-one.md");
		const refused = error(await t.edit("ATL-1", { duplicate_of: "ATL-2" }));
		expect(refused).toMatchObject({
			code: "invalid_input",
			details: { field: "duplicate_of", reason: "no_canceled_state" },
		});
		expect(refused.hint).toContain("--keep-status");
		expect(t.text(ATL, "ATL-1-one.md")).toBe(before);
		const kept = value(await t.edit("ATL-1", { duplicate_of: "ATL-2", keep_status: true }));
		expect(kept.issue.status).toBe("open");
	});

	it("says how to keep the status when the workflow refuses the move", async () => {
		const t = workspace({
			atlWorkflow: "stuck.md",
			atl: { "ATL-1-one.md": atlIssue(1, "open"), "ATL-2-two.md": atlIssue(2, "open") },
		});
		t.content.workflow(
			ATL,
			"stuck.md",
			workflowText([
				"  - slug: open",
				'    label: "Open"',
				"    category: unstarted",
				"    next: []",
				"  - slug: closed",
				'    label: "Closed"',
				"    category: done",
				"    next: any",
				"  - slug: dropped",
				'    label: "Dropped"',
				"    category: canceled",
				"    next: any",
			]),
		);
		const refused = error(await t.edit("ATL-1", { duplicate_of: "ATL-2" }));
		expect(refused.code).toBe("workflow.transition_refused");
		expect(refused.hint).toContain("--keep-status (MCP: keep_status: true)");
		// A move asked for on its own says nothing of it.
		const asked = error(await t.edit("ATL-1", { status: "dropped" }));
		expect(asked.hint).not.toContain("--keep-status");
	});

	it("marks it anyway, and warns, when the loop search can't read a project", async () => {
		const t = workspace({
			gone: true,
			web: {
				"WEB-7-seven.md": webIssue(7, "todo", [
					`duplicate_of: { project_uid: "${GONE_UID}", issue_uid: "${uid(301)}" }`,
				]),
			},
		});
		const marked = await t.edit("ATL-1", { duplicate_of: "WEB-7" });
		expect(value(marked).duplicate?.id).toBe("WEB-7");
		expect(marked.ok && marked.warnings).toContainEqual(
			expect.objectContaining({
				code: "dependency.unread_projects",
				details: { unread: [expect.objectContaining({ uid: GONE_UID, reason: "unavailable" })] },
			}),
		);
	});

	it("finds the other side in this project once the index stands in for its files", async () => {
		const t = workspace({
			atl: {
				"ATL-1-one.md": atlIssue(1, "todo", [`related: ["${uid(2)}"]`]),
				"ATL-2-two.md": atlIssue(2, "todo", [`duplicate_of: "${uid(3)}"`]),
				"ATL-3-three.md": atlIssue(3, "todo", [`duplicate_of: "${uid(4)}"`]),
				"ATL-4-four.md": atlIssue(4, "todo", [`duplicate_of: "${uid(2)}"`]),
			},
		});
		// The first read fills the index; each read after it reads only the issue shown and what names it.
		for (let round = 0; round < 2; round += 1) {
			expect((await t.show("ATL-2")).related?.map((b) => b.id)).toStrictEqual(["ATL-1"]);
			expect((await t.show("ATL-3")).duplicates?.map((b) => b.id)).toStrictEqual(["ATL-2"]);
			expect(
				(await t.showWarnings("ATL-2")).find((w) => w.code === "link.duplicate_cycle")?.message,
			).toContain("ATL-2 → ATL-3 → ATL-4 → ATL-2");
		}
	});

	it("warns of a hand-made loop through another project on every issue on it", async () => {
		const t = workspace({
			atl: {
				"ATL-1-one.md": atlIssue(1, "todo", [
					`duplicate_of: { project_uid: "${WEB_UID}", issue_uid: "${webUid(1)}" }`,
				]),
				"ATL-2-two.md": atlIssue(2),
			},
			web: {
				"WEB-1-one.md": webIssue(1, "todo", [`duplicate_of: "${webUid(2)}"`]),
				"WEB-2-two.md": webIssue(2, "todo", [
					`duplicate_of: { project_uid: "${ATLAS_UID}", issue_uid: "${uid(1)}" }`,
				]),
				"WEB-3-three.md": webIssue(3),
			},
		});
		const loopOf = async (ref: string, root: string) =>
			(await t.showWarnings(ref, root)).find((w) => w.code === "link.duplicate_cycle")?.message;
		expect(await loopOf("ATL-1", ATL)).toContain("ATL-1 → WEB-1 → WEB-2 → ATL-1");
		expect(await loopOf("WEB-1", WEB)).toContain("WEB-1 → WEB-2 → ATL-1 → WEB-1");
		expect(await loopOf("WEB-2", WEB)).toContain("WEB-2 → ATL-1 → WEB-1 → WEB-2");
		// Off the loop, nothing.
		expect(await loopOf("ATL-2", ATL)).toBeUndefined();
	});
});
