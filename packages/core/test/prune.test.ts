import { createHash } from "node:crypto";
import {
	type Change,
	DEFAULT_RETENTION,
	type ProjectPrune,
	type Retention,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	type ActivityRecord,
	type ActivityStore,
	createActivitySink,
	createShipfr,
} from "../src/index.ts";
import { isTranscriptReference } from "../src/retention.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// SHIP-346.8, ADR 0033: retention you choose. Activity follows the settings; `pruneProject` lists, then removes each
// listed file only at its listed digest, journaled; a transcript reference is refused under `transcripts: refuse`.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const sha = (text: string | Uint8Array): string =>
	`sha256:${createHash("sha256").update(text).digest("hex")}`;
const AC1 = "A signed-out visitor opens the link";
const PLAN = "1. Add a share token.";
const NOW = Date.parse("2026-12-06T10:00:00Z");

const body = (plan = PLAN): string =>
	["## Plan", "", plan, "", "## Acceptance criteria", "", `- [x] AC-1 ${AC1}`, ""].join("\n");

function evidenceText(id: string, issue: number, changes: Record<string, unknown> = {}): string {
	const data: Record<string, unknown> = {
		schema_version: 1,
		uid: uid(800 + Number(id.split("-ev")[1]) + issue * 10),
		id,
		project_uid: ATLAS_UID,
		issue_uid: uid(issue),
		criteria: [{ id: "AC-1", text_sha256: sha(AC1) }],
		plan_revision: sha(PLAN),
		outcome: "passed",
		provenance: "observed",
		source: "ci: run 812",
		actor: "ci",
		via: "cli",
		created_at: "2026-06-01T09:00:00Z",
		...changes,
	};
	const lines = Object.entries(data).map(([name, value]) => `${name}: ${JSON.stringify(value)}`);
	return `---\n${lines.join("\n")}\n---\n\nRun 812 passed.\n`;
}

function executionText(id: string, issue: number, last: "Ended" | "Submitted" | null): string {
	const end =
		last === "Ended"
			? ['ended_at: "2026-06-02T10:00:00Z"', "outcome: released"]
			: last === "Submitted"
				? ['ended_at: "2026-06-02T10:00:00Z"', "outcome: submitted"]
				: [];
	const entry =
		last === "Ended"
			? ["## Ended", "", "- At: 2026-06-02T10:00:00Z", "- Reason: released", ""]
			: last === "Submitted"
				? ["## Submitted", "", "- At: 2026-06-02T10:00:00Z", "- To: review", "", "Done.", ""]
				: [];
	return [
		"---",
		"schema_version: 1",
		`uid: "${uid(900 + issue)}"`,
		`id: "${id}"`,
		`project_uid: "${ATLAS_UID}"`,
		`issue_uid: "${uid(issue)}"`,
		'agent: "ship-cl"',
		'actor: "dana"',
		'via: "mcp claude-code"',
		'session: "019b3fa1-2ce8-7000-8000-000000000a03"',
		"generation: 1",
		'started_at: "2026-06-01T10:00:00Z"',
		...end,
		"---",
		"",
		"## Progress 1",
		"",
		"- At: 2026-06-01T10:30:00Z",
		"",
		"Working.",
		"",
		...entry,
	].join("\n");
}

class Log implements ActivityStore {
	readonly rows: ActivityRecord[] = [];
	record(record: ActivityRecord) {
		this.rows.push(record);
		return { kind: "recorded" as const };
	}
	async read() {
		return { kind: "read" as const, records: [], more: false };
	}
}

/** Atlas with ATL-1 done, ATL-2 open, ATL-3 canceled, and the retention chosen. */
function atlas(retention: Partial<Retention> = {}) {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	const issue = (n: number, status: string, text = body()) =>
		content.issue(
			ROOT,
			`ATL-${n}-issue.md`,
			issueText(n, { status }).replace(`Body of ${n}.\n`, text),
		);
	issue(1, "done");
	issue(2, "in_progress");
	issue(3, "canceled");
	const events: Change[] = [];
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const chosen = { current: { ...DEFAULT_RETENTION, ...retention } };
	const log = new Log();
	const sink = createActivitySink(log, { now: () => new Date(NOW) }, undefined, {
		current: () => chosen.current,
	});
	const api = createShipfr({
		...ports,
		events: {
			publish: (change) => {
				events.push(change);
				sink.publish(change);
			},
		},
		retention: { current: () => chosen.current },
		clock: { now: () => new Date(NOW) },
	});
	return { api, content, ports, events, log, chosen, issue };
}

const removable = (prune: ProjectPrune) =>
	prune.files.map(({ path, sha256 }) => ({ path, sha256 }));

async function dryRun(api: ReturnType<typeof atlas>["api"], extra = {}) {
	const listed = await api.pruneProject({ scope, dry_run: true, ...extra });
	if (!listed.ok) throw new Error(JSON.stringify(listed.error));
	return listed.value;
}

describe("activity follows the retention settings (AC-1)", () => {
	it("records nothing while activity_days is 0, and only the chosen kinds", async () => {
		const { api, log, chosen } = atlas({ activity_days: 0 });
		await api.editIssue({ scope, ref: "ATL-2", title: "Renamed" });
		expect(log.rows).toStrictEqual([]);
		chosen.current = { ...DEFAULT_RETENTION, activity_kinds: ["issue.moved"] };
		await api.editIssue({ scope, ref: "ATL-2", title: "Renamed again" });
		await api.editIssue({ scope, ref: "ATL-2", status: "review" });
		expect(log.rows.map((row) => row.kind)).toStrictEqual(["issue.moved"]);
	});

	it("records as the defaults do when the settings can't be read", () => {
		const log = new Log();
		const sink = createActivitySink(log, { now: () => new Date(NOW) }, undefined, {
			current: () => {
				throw new Error("config.json is not valid JSON");
			},
		});
		sink.publish({
			kind: "issue.created",
			origin: "shipfr",
			project: { uid: ATLAS_UID, key: "ATL", path: ROOT },
			issue: { uid: uid(1), id: "ATL-1", file: "ATL-1-issue.md", previous_file: null },
			revision: null,
			fields: null,
		});
		expect(log.rows.map((row) => row.kind)).toStrictEqual(["issue.created"]);
	});

	it("reports what it keeps and records in every activity answer", async () => {
		const { api, chosen } = atlas({ activity_days: 1, activity_entries: 1000 });
		const one = await api.listActivity({ scope });
		expect(one.ok && one.value.retention).toStrictEqual({
			days: 1,
			entries: 1000,
			recording: true,
			kinds: null,
		});
		chosen.current = { ...DEFAULT_RETENTION, activity_days: 0, activity_kinds: ["issue.created"] };
		const off = await api.listActivity({ scope });
		expect(off.ok && off.value.retention).toStrictEqual({
			days: 0,
			entries: 100_000,
			recording: false,
			kinds: ["issue.created"],
		});
	});
});

describe("pruneProject (AC-2)", () => {
	it("lists evidence older than the age on done or canceled issues, and stale evidence, writing nothing", async () => {
		const { api, content, issue } = atlas();
		content.evidenceFile(ROOT, "ATL-1-ev1.md", evidenceText("ATL-1-ev1", 1));
		content.evidenceFile(
			ROOT,
			"ATL-1-ev2.md",
			evidenceText("ATL-1-ev2", 1, { created_at: "2026-12-01T09:00:00Z" }),
		);
		content.evidenceFile(ROOT, "ATL-2-ev1.md", evidenceText("ATL-2-ev1", 2));
		content.evidenceFile(ROOT, "ATL-3-ev1.md", evidenceText("ATL-3-ev1", 3));
		// ATL-2's plan changed after its second record: that record is stale, on an open issue.
		content.evidenceFile(ROOT, "ATL-2-ev2.md", evidenceText("ATL-2-ev2", 2));
		issue(2, "in_progress", body("1. Another plan."));
		const before = content.evidence.get(ROOT)?.size;
		const listed = await dryRun(api, { older_than_days: 30 });
		expect(
			listed.files.map(({ id, reason, result, age_days }) => [id, reason, result, age_days]),
		).toStrictEqual([
			["ATL-1-ev1", "done", "listed", 188],
			["ATL-2-ev1", "stale", "listed", 188],
			["ATL-2-ev2", "stale", "listed", 188],
			["ATL-3-ev1", "canceled", "listed", 188],
		]);
		expect(listed.files[0]?.sha256).toBe(sha(evidenceText("ATL-1-ev1", 1)));
		expect(listed).toMatchObject({ dry_run: true, evidence_days: 30, removed: 0, skipped: 0 });
		expect(content.evidence.get(ROOT)?.size).toBe(before);
	});

	it("takes the ages from the settings, and refuses when nothing says how old", async () => {
		const { api, chosen } = atlas();
		const none = await api.pruneProject({ scope, dry_run: true });
		expect(none.ok ? null : none.error).toMatchObject({
			code: "invalid_input",
			details: { field: "older_than_days" },
		});
		const asked = await api.pruneProject({ scope, dry_run: true, executions: true });
		expect(asked.ok ? null : asked.error.code).toBe("invalid_input");
		chosen.current = { ...DEFAULT_RETENTION, evidence_days: 400 };
		// Executions have no age, so only evidence is pruned.
		expect(await dryRun(api)).toMatchObject({
			evidence_days: 400,
			executions_days: null,
			files: [],
		});
		const without = await api.pruneProject({ scope, dry_run: true, executions: true });
		expect(without.ok ? null : without.error.code).toBe("invalid_input");
	});

	it("lists executions that ended on done or canceled issues, never one with a live claim", async () => {
		const { api, content, ports } = atlas({ executions_days: 30 });
		content.execution(ROOT, "ATL-1-e1.md", executionText("ATL-1-e1", 1, "Submitted"));
		content.execution(ROOT, "ATL-3-e1.md", executionText("ATL-3-e1", 3, "Ended"));
		content.execution(ROOT, "ATL-2-e1.md", executionText("ATL-2-e1", 2, "Ended"));
		content.execution(ROOT, "ATL-1-e2.md", executionText("ATL-1-e2", 1, null));
		const listed = await dryRun(api);
		expect(listed.files.map(({ id, reason }) => [id, reason])).toStrictEqual([
			["ATL-1-e1", "done"],
			["ATL-3-e1", "canceled"],
		]);
		// A live claim on ATL-3 keeps its execution.
		await api.claimIssue({
			scope,
			ref: "ATL-3",
			holder: { token: "b".repeat(43), actor: "dana", via: "cli" },
		});
		expect(ports.runtime).toBeDefined();
		const claimed = await dryRun(api);
		expect(claimed.files.map(({ id }) => id)).toStrictEqual(["ATL-1-e1"]);
	});

	it("removes each listed file at its digest, journaled, with one activity entry each", async () => {
		const { api, content, ports, log } = atlas({ evidence_days: 30, executions_days: 30 });
		content.evidenceFile(ROOT, "ATL-1-ev1.md", evidenceText("ATL-1-ev1", 1));
		content.execution(ROOT, "ATL-1-e1.md", executionText("ATL-1-e1", 1, "Submitted"));
		const listed = await dryRun(api);
		const removed = await api.pruneProject({ scope, expected: removable(listed), actor: "dana" });
		expect(removed.ok && removed.value).toMatchObject({
			dry_run: false,
			removed: 2,
			skipped: 0,
			files: [
				{ id: "ATL-1-ev1", result: "removed" },
				{ id: "ATL-1-e1", result: "removed" },
			],
		});
		expect(content.evidence.get(ROOT)?.has("ATL-1-ev1.md")).toBe(false);
		expect(content.executions.get(ROOT)?.has("ATL-1-e1.md")).toBe(false);
		expect(content.asides.get(ROOT)?.size ?? 0).toBe(0);
		expect(ports.runtime.writes.size).toBe(0);
		expect(log.rows.map(({ kind, actor, fields }) => [kind, actor, fields])).toStrictEqual([
			["evidence.removed", "dana", [".shipfr/evidence/ATL-1-ev1.md"]],
			["execution.removed", "dana", [".shipfr/executions/ATL-1-e1.md"]],
		]);
		// The Done gate isn't judged again: ATL-1 stays done.
		const shown = await api.showIssue({ scope, ref: "ATL-1" });
		expect(shown.ok && shown.value.issue.status).toBe("done");
	});

	it("keeps a file changed since the list, and goes on with the rest", async () => {
		const { api, content, log } = atlas({ evidence_days: 30 });
		content.evidenceFile(ROOT, "ATL-1-ev1.md", evidenceText("ATL-1-ev1", 1));
		content.evidenceFile(ROOT, "ATL-3-ev1.md", evidenceText("ATL-3-ev1", 3));
		const listed = await dryRun(api);
		const edited = evidenceText("ATL-1-ev1", 1, { source: "ci: run 813" });
		content.evidenceFile(ROOT, "ATL-1-ev1.md", edited);
		const removed = await api.pruneProject({ scope, expected: removable(listed) });
		if (!removed.ok) throw new Error(removed.error.message);
		expect(removed.value.files.map(({ id, result }) => [id, result])).toStrictEqual([
			["ATL-1-ev1", "changed"],
			["ATL-3-ev1", "removed"],
		]);
		expect(removed.value.files[0]?.error).toMatchObject({
			code: "conflict.stale_revision",
			details: { expected_revision: listed.files[0]?.sha256, current_revision: sha(edited) },
		});
		expect(removed.value.skipped).toBe(1);
		expect(content.evidence.get(ROOT)?.get("ATL-1-ev1.md")).toStrictEqual(
			new TextEncoder().encode(edited),
		);
		expect(log.rows.map(({ kind }) => kind)).toStrictEqual(["evidence.removed"]);
	});

	it("never deletes a file edited after it was moved aside: it goes back under its name", async () => {
		const { api, content, ports, log } = atlas({ evidence_days: 30 });
		content.evidenceFile(ROOT, "ATL-1-ev1.md", evidenceText("ATL-1-ev1", 1));
		const listed = await dryRun(api);
		const edited = new TextEncoder().encode(evidenceText("ATL-1-ev1", 1, { source: "by hand" }));
		content.beforeRemovalHash = (root, _path, temp) => {
			content.asides.get(root)?.set(temp, edited);
		};
		const removed = await api.pruneProject({ scope, expected: removable(listed) });
		expect(removed.ok && removed.value.files[0]).toMatchObject({
			result: "changed",
			error: { code: "conflict.stale_revision", details: { current_revision: sha(edited) } },
		});
		expect(content.evidence.get(ROOT)?.get("ATL-1-ev1.md")).toStrictEqual(edited);
		expect(ports.runtime.writes.size).toBe(0);
		expect(log.rows).toStrictEqual([]);
	});

	it("keeps a moved file that changed while a new one took its name, and says where", async () => {
		const { api, content, log } = atlas({ evidence_days: 30 });
		content.evidenceFile(ROOT, "ATL-1-ev1.md", evidenceText("ATL-1-ev1", 1));
		const listed = await dryRun(api);
		const edited = new TextEncoder().encode("edited by hand");
		content.beforeRemovalHash = (root, _path, temp) => {
			content.asides.get(root)?.set(temp, edited);
			content.evidence.get(root)?.set("ATL-1-ev1.md", "made again");
		};
		const removed = await api.pruneProject({ scope, expected: removable(listed) });
		if (!removed.ok) throw new Error(removed.error.message);
		expect(removed.value.files[0]?.result).toBe("changed");
		const [temp] = [...(content.asides.get(ROOT)?.keys() ?? [])];
		expect(removed.warnings).toContainEqual(
			expect.objectContaining({
				code: "prune.kept_aside",
				details: { path: ".shipfr/evidence/ATL-1-ev1.md", temp },
			}),
		);
		expect(log.rows).toStrictEqual([]);
	});

	it("keeps a file the rules no longer name, and says when one is already gone", async () => {
		const { api, content, issue } = atlas({ evidence_days: 30 });
		content.evidenceFile(ROOT, "ATL-1-ev1.md", evidenceText("ATL-1-ev1", 1));
		content.evidenceFile(ROOT, "ATL-3-ev1.md", evidenceText("ATL-3-ev1", 3));
		const listed = await dryRun(api);
		issue(1, "in_progress");
		content.evidence.get(ROOT)?.delete("ATL-3-ev1.md");
		const removed = await api.pruneProject({ scope, expected: removable(listed) });
		expect(removed.ok && removed.value).toMatchObject({
			removed: 0,
			skipped: 1,
			files: [
				{ path: ".shipfr/evidence/ATL-1-ev1.md", result: "kept" },
				{ path: ".shipfr/evidence/ATL-3-ev1.md", result: "gone" },
			],
		});
		expect(content.evidence.get(ROOT)?.has("ATL-1-ev1.md")).toBe(true);
	});

	it("refuses an apply without the dry run's list, or with a path outside the two folders", async () => {
		const { api } = atlas({ evidence_days: 30 });
		const missing = await api.pruneProject({ scope });
		expect(missing.ok ? null : missing.error).toMatchObject({
			code: "invalid_input",
			details: { field: "expected" },
		});
		const outside = await api.pruneProject({
			scope,
			expected: [{ path: ".shipfr/reviews/ATL-1-r1.md", sha256: `sha256:${"0".repeat(64)}` }],
		});
		expect(outside.ok ? null : outside.error.code).toBe("invalid_input");
	});
});

describe("an interrupted removal settles by ADR 0033's table (AC-2)", () => {
	const PATH = ".shipfr/evidence/ATL-1-ev1.md";
	const TEMP = ".ATL-1-ev1.md.1.0000000a.tmp";

	async function interrupted(state: { file?: string; temp?: string }) {
		const setup = atlas({ evidence_days: 30 });
		const text = evidenceText("ATL-1-ev1", 1);
		await setup.ports.runtime.beginWrite({
			projectUid: ATLAS_UID,
			operation: "evidence.remove",
			key: null,
			issueUid: null,
			issueId: "ATL-1-ev1",
			file: PATH,
			expectedRevision: sha(text),
			newRevision: "",
			temps: [TEMP],
			planned: null,
			startedAt: "2026-12-06T09:59:00Z",
		});
		const evidence = new Map<string, Uint8Array | string>();
		setup.content.evidence.set(ROOT, evidence);
		if (state.file !== undefined)
			evidence.set("ATL-1-ev1.md", new TextEncoder().encode(state.file));
		if (state.temp !== undefined) {
			setup.content.asides.set(ROOT, new Map([[TEMP, new TextEncoder().encode(state.temp)]]));
		}
		// Any write to the project settles it first.
		const write = await setup.api.editIssue({ scope, ref: "ATL-2", title: "Settles" });
		return { ...setup, text, write };
	}

	it("rolls forward a removal that landed: the listed bytes aside go, and no activity entry is made", async () => {
		const text = evidenceText("ATL-1-ev1", 1);
		const { content, ports, log } = await interrupted({ temp: text });
		expect(content.asides.get(ROOT)?.size).toBe(0);
		expect(ports.runtime.writes.size).toBe(0);
		expect(log.rows.map(({ kind }) => kind)).toStrictEqual(["issue.edited"]);
	});

	it("rolls back a removal that never landed: the next prune lists the file again", async () => {
		const text = evidenceText("ATL-1-ev1", 1);
		const { api, ports } = await interrupted({ file: text });
		expect(ports.runtime.writes.size).toBe(0);
		expect((await dryRun(api)).files.map(({ path }) => path)).toStrictEqual([PATH]);
	});

	it("keeps a file changed after it was moved aside, and says where", async () => {
		const { content, ports, write } = await interrupted({ temp: "edited by hand" });
		expect(content.asides.get(ROOT)?.has(TEMP)).toBe(true);
		expect(ports.runtime.writes.size).toBe(0);
		expect(write.ok && write.warnings).toContainEqual(
			expect.objectContaining({
				code: "prune.kept_aside",
				details: { path: PATH, temp: TEMP },
			}),
		);
	});

	it("keeps that warning when the settling write fails, and tells it on the next one that succeeds, once", async () => {
		const setup = atlas({ evidence_days: 30 });
		const text = evidenceText("ATL-1-ev1", 1);
		await setup.ports.runtime.beginWrite({
			projectUid: ATLAS_UID,
			operation: "evidence.remove",
			key: null,
			issueUid: null,
			issueId: "ATL-1-ev1",
			file: PATH,
			expectedRevision: sha(text),
			newRevision: "",
			temps: [TEMP],
			planned: null,
			startedAt: "2026-12-06T09:59:00Z",
		});
		setup.content.evidence.set(ROOT, new Map());
		setup.content.asides.set(ROOT, new Map([[TEMP, new TextEncoder().encode("edited by hand")]]));
		const { api, ports } = setup;
		const failed = await api.editIssue({
			scope,
			ref: "ATL-2",
			title: "Refused",
			expected_revision: `sha256:${"0".repeat(64)}`,
		});
		expect(failed.ok).toBe(false);
		expect([...ports.runtime.writes.values()]).toMatchObject([
			{
				state: "open",
				operation: "evidence.remove",
				temps: [],
				planned: { warnings: [{ code: "prune.kept_aside" }] },
			},
		]);
		const next = await api.editIssue({ scope, ref: "ATL-2", title: "Told" });
		expect(next.ok && next.warnings).toStrictEqual([
			expect.objectContaining({ code: "prune.kept_aside", details: { path: PATH, temp: TEMP } }),
		]);
		expect(ports.runtime.writes.size).toBe(0);
		const after = await api.editIssue({ scope, ref: "ATL-2", title: "Quiet" });
		expect(after.ok && after.warnings).toStrictEqual([]);
	});

	it("says a temporary file of another revision left when a prune clears a blocked removal", async () => {
		const text = evidenceText("ATL-1-ev1", 1);
		const { api, content, ports } = await interrupted({ file: text, temp: "edited aside" });
		expect([...ports.runtime.writes.values()]).toMatchObject([{ state: "blocked" }]);
		const removed = await api.pruneProject({ scope, expected: removable(await dryRun(api)) });
		if (!removed.ok) throw new Error(removed.error.message);
		expect(removed.value.files.map(({ result }) => result)).toStrictEqual(["removed"]);
		expect(removed.warnings).toContainEqual(
			expect.objectContaining({ code: "prune.kept_aside", details: { path: PATH, temp: TEMP } }),
		);
		expect(content.asides.get(ROOT)?.has(TEMP)).toBe(true);
		expect(ports.runtime.writes.size).toBe(0);
	});

	it("blocks a file restored beside its moved copy, until a prune that lists it as it is now", async () => {
		const text = evidenceText("ATL-1-ev1", 1);
		const { api, content, ports, log } = await interrupted({ file: text, temp: text });
		const [entry] = [...ports.runtime.writes.values()];
		expect(entry).toMatchObject({ state: "blocked", currentRevision: sha(text) });
		// Other writes go on.
		expect((await api.editIssue({ scope, ref: "ATL-2", title: "Still writable" })).ok).toBe(true);
		const listed = await dryRun(api);
		const removed = await api.pruneProject({ scope, expected: removable(listed) });
		expect(removed.ok && removed.value.files.map(({ result }) => result)).toStrictEqual([
			"removed",
		]);
		expect(content.evidence.get(ROOT)?.has("ATL-1-ev1.md")).toBe(false);
		expect(content.asides.get(ROOT)?.size).toBe(0);
		expect(ports.runtime.writes.size).toBe(0);
		expect(log.rows.filter(({ kind }) => kind === "evidence.removed")).toHaveLength(1);
	});
});

describe("transcript references (AC-3)", () => {
	it("finds an absolute path, a ~/ path or a file: URL where a path can start, never an https URL", () => {
		for (const text of [
			"/home/dana/.claude/session.jsonl",
			"~/logs/run.txt",
			"file:///tmp/x",
			"FILE:x",
			"session log: /tmp/agent.log",
			"[log](/var/log/agent.log)",
			"C:\\Users\\dana\\log.txt",
			"c:/logs/run.txt",
			"\\\\server\\share\\log",
			// Every other form outside the project (review r1): `..` leaving the root, a host, another user's home and a
			// Windows drive without a slash.
			"../notes/session.md",
			"docs/../../outside.md",
			"see ..\\..\\x.log",
			"[log](../run.log)",
			"//host/share/log",
			"\\\\host\\share",
			"\\Windows\\Temp\\x.log",
			"~bob/logs/run.txt",
			"~bob\\logs",
			"C:foo\\run.log",
			"d:run.log",
		]) {
			expect([text, isTranscriptReference(text)]).toStrictEqual([text, true]);
		}
		for (const text of [
			"https://github.com/acme/atlas/pull/812",
			"http://ci.example/run/1",
			"https://example.com/a/../../b",
			"docs/plan.md",
			"docs/../README.md",
			"./docs/plan.md",
			"apps/web/../shipfr/src/bin.ts",
			"and/or",
			"PR 812",
			"a / b",
			"about ~5/10 passed",
			"step 1: done",
			"wait...",
		]) {
			expect([text, isTranscriptReference(text)]).toStrictEqual([text, false]);
		}
	});

	it("refuses an evidence artifact outside the project under refuse, writing nothing, and keeps it under keep", async () => {
		const { api, content, chosen } = atlas({ transcripts: "refuse" });
		const add = (artifact: string) =>
			api.addEvidence({
				scope,
				ref: "ATL-2",
				criteria: ["AC-1"],
				outcome: "passed",
				source: "pnpm test",
				author: { actor: "ci", via: "cli" },
				artifact,
			});
		const refused = await add("~/.claude/projects/session.jsonl");
		expect(refused.ok ? null : refused.error).toStrictEqual({
			code: "retention.transcript_refused",
			message: expect.stringContaining("retention.transcripts"),
			hint: expect.stringContaining("retention.transcripts keep"),
			details: { field: "artifact", index: 0 },
		});
		expect(JSON.stringify(refused)).not.toContain(".claude");
		expect(content.evidence.get(ROOT)?.size ?? 0).toBe(0);
		expect((await add("docs/run.txt")).ok).toBe(true);
		chosen.current = { ...DEFAULT_RETENTION };
		expect((await add("~/.claude/projects/session.jsonl")).ok).toBe(true);
	});
});
