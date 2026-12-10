import { DEFAULT_LIMITS, type Outcome, type ProjectUpgrade } from "@shipfr/contracts";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { type BackupPorts, createShipfr, PortFailure, type UpgradeStep } from "../src/index.ts";
import { MemoryArchives, MemoryShipfrFiles } from "./archive-memory.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// SHIP-345.6: `project upgrade` (ADR 0032, "Format upgrades", calls 8 and 9), its engine proven by a test-only step. A
// dry run shows each file's diff and a plan revision and writes nothing; apply plans again under the lock, takes a
// snapshot before its first write, writes each file by a journaled replace (records first, the descriptor last), stops
// at a file changed meanwhile with the files done kept, and leaves newer and invalid files listed.

const ROOT = "/home/dana/ShipFR/atlas";
const BACKUPS = "/home/dana/.local/share/shipfr/backups";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The test-only step (ADR 0032, call 8): inserts `upgraded_by`, clears `obsolete`, and moves `schema_version`. */
const STEP: UpgradeStep = {
	id: "test.1-to-2",
	from: 1,
	to: 2,
	applies: () => true,
	edits: (data) => [
		{ key: "upgraded_by", value: "test.1-to-2" },
		...(Object.hasOwn(data, "obsolete") ? [{ key: "obsolete", value: null }] : []),
	],
};

const DESCRIPTOR = descriptorText(ATLAS_UID, "ATL", "Atlas", [
	"# a comment the upgrade keeps",
	"extensions:",
	"  acme:",
	"    team: 'platform'   # and this one",
]);
const ISSUE_1 = issueText(1, {}, ["obsolete: yes", "x-tool: { keep: [1, 2] }"]).replace(
	"Body of 1.",
	"A body with ---\nschema_version: 1\nthat no step touches.",
);
const ISSUE_2 = issueText(2);
const COMMENT = [
	"---",
	"schema_version: 1",
	`uid: "${uid(91)}"`,
	"id: ATL-1-c1",
	`project_uid: "${ATLAS_UID}"`,
	`issue_uid: "${uid(1)}"`,
	"actor: dana",
	"via: cli",
	"created_at: 2026-11-02T09:00:00Z",
	"---",
	"Hi.",
	"",
].join("\n");
const REVIEW = `---\nschema_version: 1\nissue_uid: "${uid(1)}"\n---\n`;

function atlas(steps: readonly UpgradeStep[] = [STEP]) {
	const content = new MemoryContent()
		.descriptor(ROOT, DESCRIPTOR)
		.issue(ROOT, "ATL-1-sign-in.md", ISSUE_1)
		.issue(ROOT, "ATL-2-api.md", ISSUE_2);
	const files = new MemoryShipfrFiles()
		.set(".shipfr/project.md", DESCRIPTOR)
		.set(".shipfr/issues/ATL-1-sign-in.md", ISSUE_1)
		.set(".shipfr/issues/ATL-2-api.md", ISSUE_2)
		.set(".shipfr/comments/ATL-1-c1.md", COMMENT)
		.set(".shipfr/reviews/ATL-1-r1.md", REVIEW)
		.set(".shipfr/requests/ATL-1-q1-resolution.md", REVIEW);
	content.shipfrFiles = files.files as Map<string, Uint8Array | string>;
	const archives = new MemoryArchives();
	let ensure: () => Promise<string> = async () => BACKUPS;
	const backup: BackupPorts = {
		files,
		writer: archives.writer(),
		folder: { path: BACKUPS, ensure: () => ensure(), list: async () => [] },
		rows: {
			readBackupRows: async () => ({
				kind: "read",
				schema: 7,
				claimEpochs: [],
				claims: [],
				executions: [],
			}),
		},
		key: { readKey: async () => ({ kind: "none" }) },
		version: "0.12.0-test",
	};
	const registry = new MemoryRegistry().with({
		uid: ATLAS_UID,
		path: ROOT,
		added_at: "2026-11-01T09:00:00Z",
	});
	const ports = memoryPorts(content, registry);
	const written: number[] = [];
	const api = createShipfr({
		...ports,
		backup,
		upgrade: { steps, afterFile: (n) => written.push(n) },
	});
	return {
		api,
		ports,
		content,
		files,
		archives,
		written,
		failSnapshot: (error: PortFailure) => {
			ensure = async () => {
				throw error;
			};
		},
	};
}

const warningsOf = <T>(outcome: Outcome<T>) => (outcome.ok ? outcome.warnings : []);

/** A valid issue whose frontmatter is one flow mapping, which the editing profile can't splice into. */
function flowIssue(n: number): string {
	const lines = issueText(n).split("\n");
	const end = lines.indexOf("---", 1);
	return ["---", `{${lines.slice(1, end).join(", ")}}`, ...lines.slice(end)].join("\n");
}

/** A journal entry a killed or stopped write left on a file, blocked: its file changed meanwhile. */
async function blockedEntry(
	ports: ReturnType<typeof atlas>["ports"],
	operation: "issue.edit" | "project.upgrade",
	file: string,
	revision: string,
): Promise<string> {
	const id = ports.runtime.interrupted({
		projectUid: ATLAS_UID,
		operation,
		key: null,
		issueUid: operation === "issue.edit" ? uid(2) : null,
		issueId: operation === "issue.edit" ? "ATL-2" : null,
		file,
		expectedRevision: revision,
		newRevision: `sha256:${"b".repeat(64)}`,
		temps: [],
		planned: null,
		startedAt: "2026-12-08T09:00:00.000Z",
	});
	await ports.runtime.blockWrite(id, revision, new Date("2026-12-08T09:00:01.000Z"));
	return id;
}

function ok<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(`${outcome.error.code}: ${outcome.error.message}`);
	return outcome.value;
}

const text = (files: MemoryShipfrFiles, path: string): string =>
	decoder.decode(files.files.get(path) as Uint8Array);

const dryRun = (api: ReturnType<typeof atlas>["api"]): Promise<Outcome<ProjectUpgrade>> =>
	api.upgradeProject({ scope: { cwd: ROOT }, mode: "dry_run" });

const apply = (
	api: ReturnType<typeof atlas>["api"],
	plan_revision: string,
): Promise<Outcome<ProjectUpgrade>> =>
	api.upgradeProject({ scope: { cwd: ROOT }, mode: "apply", plan_revision, actor: "dana" });

describe("project upgrade --dry-run", () => {
	it("shows each file's diff and a plan revision, record files first and the descriptor last, and writes nothing", async () => {
		const { api, content, files, archives } = atlas();
		const before = new Map(files.files);
		const plan = ok(await dryRun(api));

		expect(plan.mode).toBe("dry_run");
		expect(plan.latest).toBe(2);
		expect(plan.descriptor_version).toBe(1);
		expect(plan.up_to_date).toBe(false);
		expect(plan.files.map((f) => f.path)).toEqual([
			".shipfr/comments/ATL-1-c1.md",
			".shipfr/issues/ATL-1-sign-in.md",
			".shipfr/issues/ATL-2-api.md",
			".shipfr/project.md",
		]);
		expect(plan.steps).toEqual([{ id: "test.1-to-2", from: 1, to: 2, files: 4 }]);
		// Reviews and resolutions are sealed: counted, never planned.
		expect(plan.sealed).toBe(2);
		expect(plan.versions).toEqual([
			{ folder: ".shipfr", version: 1, files: 1 },
			{ folder: ".shipfr/comments", version: 1, files: 1 },
			{ folder: ".shipfr/issues", version: 1, files: 2 },
		]);
		const issue = plan.files[1];
		expect(issue?.revision).toBe(revisionOf(encoder.encode(ISSUE_1)));
		expect(issue?.diff).toEqual([
			{ op: " ", line: 1, text: "---" },
			{ op: "-", line: 2, text: "schema_version: 1" },
			{ op: "+", line: 2, text: "schema_version: 2" },
			{ op: " ", line: 3, text: `uid: "${uid(1)}"` },
			{ op: " ", line: 8, text: 'created_at: "2026-11-29T10:00:00Z"' },
			{ op: "-", line: 9, text: "obsolete: yes" },
			{ op: "+", line: 9, text: "obsolete: null" },
			{ op: " ", line: 10, text: "x-tool: { keep: [1, 2] }" },
			{ op: "+", line: 11, text: "upgraded_by: test.1-to-2" },
			{ op: " ", line: 11, text: "---" },
		]);
		expect(plan.plan_revision).toMatch(/^sha256:[0-9a-f]{64}$/);
		expect(plan.snapshot).toBeNull();

		// Nothing written: no file, no snapshot, no journal entry.
		expect(files.files).toEqual(before);
		expect(content.shipfrReplaces).toEqual([]);
		expect(archives.opened).toEqual([]);
		expect(content.plans).toEqual([]);
		// The same project plans the same revision.
		expect(ok(await dryRun(api)).plan_revision).toBe(plan.plan_revision);
	});

	it("without a step answers that the project is at the newest format (call 8)", async () => {
		const { api, archives } = atlas([]);
		const plan = ok(await dryRun(api));
		expect(plan.up_to_date).toBe(true);
		expect(plan.latest).toBe(1);
		expect(plan.files).toEqual([]);
		expect(plan.steps).toEqual([]);
		// Apply with that plan writes nothing, and takes no snapshot.
		const applied = ok(await apply(api, plan.plan_revision));
		expect(applied.snapshot).toBeNull();
		expect(archives.opened).toEqual([]);
	});

	it("leaves newer and invalid files as they are, and lists each with why", async () => {
		const { api, files } = atlas();
		files
			.set(".shipfr/issues/ATL-3-newer.md", issueText(3, { schema_version: "3" }))
			.set(".shipfr/issues/ATL-4-broken.md", "---\nschema_version: [\n---\n")
			.set(".shipfr/issues/ATL-5-no-version.md", issueText(5, { schema_version: null }))
			.set(".shipfr/issues/ATL-6-link.md", "symlink")
			.set(".shipfr/issues/ATL-7-flow.md", flowIssue(7));
		const outcome = await dryRun(api);
		const plan = ok(outcome);
		expect(plan.left.map((l) => [l.path, l.reason, l.version])).toEqual([
			[".shipfr/issues/ATL-3-newer.md", "newer", 3],
			[".shipfr/issues/ATL-4-broken.md", "invalid", null],
			[".shipfr/issues/ATL-5-no-version.md", "invalid", null],
			[".shipfr/issues/ATL-6-link.md", "invalid", null],
			[".shipfr/issues/ATL-7-flow.md", "refused", 1],
			// A valid file a step can't change holds the descriptor back: it moves last, once every such file is there.
			[".shipfr/project.md", "refused", 1],
		]);
		expect(warningsOf(outcome).map((w) => w.code)).toEqual([
			"schema.unsupported",
			"upgrade.file_invalid",
			"upgrade.file_invalid",
			"upgrade.file_invalid",
			"upgrade.file_invalid",
			"upgrade.file_invalid",
		]);
		expect(plan.files.map((f) => f.path)).not.toContain(".shipfr/issues/ATL-3-newer.md");

		// Apply leaves them byte for byte.
		const newer = files.files.get(".shipfr/issues/ATL-3-newer.md");
		const broken = files.files.get(".shipfr/issues/ATL-4-broken.md");
		const applied = ok(await apply(api, plan.plan_revision));
		expect(applied.left).toEqual(plan.left);
		expect(files.files.get(".shipfr/issues/ATL-3-newer.md")).toBe(newer);
		expect(files.files.get(".shipfr/issues/ATL-4-broken.md")).toBe(broken);
	});

	it("never runs from a read: a read notes the upgrade and changes nothing", async () => {
		const { api, files, content, archives } = atlas();
		const before = new Map(files.files);
		const shown = await api.showProject({ cwd: ROOT });
		expect(shown.ok ? null : shown.error).toBeNull();
		const note = warningsOf(shown).find((w) => w.code === "schema.upgrade_available");
		expect(note?.severity).toBe("note");
		expect(note?.message).toContain("shipfr project upgrade --dry-run");
		const listed = await api.listIssues({ scope: { cwd: ROOT } });
		expect(warningsOf(listed).map((w) => w.code)).toContain("schema.upgrade_available");
		expect(files.files).toEqual(before);
		expect(content.shipfrReplaces).toEqual([]);
		expect(archives.opened).toEqual([]);

		// Without a step, no note and nothing read for it.
		const plain = atlas([]);
		const none = await plain.api.showProject({ cwd: ROOT });
		expect(warningsOf(none).map((w) => w.code)).not.toContain("schema.upgrade_available");
	});
});

describe("project upgrade --apply", () => {
	it("takes the snapshot before its first write, then writes each file, records first and the descriptor last", async () => {
		const { api, content, files, archives, written, ports } = atlas();
		const plan = ok(await dryRun(api));
		// The snapshot is committed before any file is replaced.
		let committedAtFirstWrite: boolean | undefined;
		content.beforeShipfrReplace = () => {
			committedAtFirstWrite ??= archives.committed;
		};
		const applied = ok(await apply(api, plan.plan_revision));

		expect(committedAtFirstWrite).toBe(true);
		expect(archives.opened).toEqual([`${BACKUPS}/ATL-20261129T123456Z-pre-upgrade.zip`]);
		expect(archives.private).toBe(true);
		// The snapshot holds the files as they were, and no review key.
		const snapIssue = archives.entries.find(
			(e) => e.path === "atlas/.shipfr/issues/ATL-1-sign-in.md",
		);
		expect(decoder.decode(snapIssue?.bytes ?? new Uint8Array())).toBe(ISSUE_1);
		expect(archives.entries.map((e) => e.path)).not.toContain("shipfr-backup/review.key");
		expect(applied.snapshot).toEqual({
			path: `${BACKUPS}/ATL-20261129T123456Z-pre-upgrade.zip`,
			size: 1234,
		});

		expect(content.shipfrReplaces).toEqual([
			{ file: "comments/ATL-1-c1.md", locked: true },
			{ file: "issues/ATL-1-sign-in.md", locked: true },
			{ file: "issues/ATL-2-api.md", locked: true },
			{ file: "project.md", locked: true },
		]);
		expect(written).toEqual([1, 2, 3, 4]);
		// Each write went through the journal's begin, as `project.upgrade`, named relative to .shipfr/.
		expect(content.plans.map((p) => p.file)).toEqual([
			"comments/ATL-1-c1.md",
			"issues/ATL-1-sign-in.md",
			"issues/ATL-2-api.md",
			"project.md",
		]);
		expect(ports.runtime.writes.size).toBe(0);
		expect(applied.files.map((f) => f.new_revision)).toEqual(plan.files.map((f) => f.new_revision));
		expect(applied.files.every((f) => f.diff === undefined)).toBe(true);
		// Every byte but the edits kept: comments, extensions, unknown keys and the body.
		expect(text(files, ".shipfr/issues/ATL-1-sign-in.md")).toBe(
			ISSUE_1.replace("schema_version: 1\nuid", "schema_version: 2\nuid")
				.replace("obsolete: yes", "obsolete: null")
				.replace(
					"x-tool: { keep: [1, 2] }\n",
					"x-tool: { keep: [1, 2] }\nupgraded_by: test.1-to-2\n",
				),
		);
		expect(text(files, ".shipfr/project.md")).toBe(
			DESCRIPTOR.replace("schema_version: 1", "schema_version: 2").replace(
				"    team: 'platform'   # and this one\n",
				"    team: 'platform'   # and this one\nupgraded_by: test.1-to-2\n",
			),
		);
		// Sealed files are never written.
		expect(text(files, ".shipfr/reviews/ATL-1-r1.md")).toBe(REVIEW);
		// One change for the whole upgrade, so clients read the project again.
		expect(ports.events.changes.filter((c) => c.kind === "project.edited")).toHaveLength(1);

		// Done: a new dry run has nothing left.
		const after = ok(await dryRun(api));
		expect(after.up_to_date).toBe(true);
		expect(after.versions.every((v) => v.version === 2)).toBe(true);
	});

	it("writes nothing when the snapshot can't be taken", async () => {
		const { api, content, files, failSnapshot } = atlas();
		const before = new Map(files.files);
		const plan = ok(await dryRun(api));
		failSnapshot(
			new PortFailure({ code: "io.failure", message: "backups/ is not a folder.", details: {} }),
		);
		const outcome = await apply(api, plan.plan_revision);
		expect(outcome.ok).toBe(false);
		if (outcome.ok) return;
		expect(outcome.error.code).toBe("io.failure");
		expect(outcome.error.message).toMatch(
			/^No file was upgraded: the snapshot couldn't be taken\./,
		);
		expect(content.shipfrReplaces).toEqual([]);
		expect(content.plans).toEqual([]);
		expect(files.files).toEqual(before);
	});

	it("refuses a plan that changed since the dry run, writing nothing (upgrade.stale_plan)", async () => {
		const { api, content, files, archives } = atlas();
		const plan = ok(await dryRun(api));
		files.set(".shipfr/issues/ATL-2-api.md", issueText(2, { title: '"Changed"' }));
		const outcome = await apply(api, plan.plan_revision);
		expect(outcome.ok).toBe(false);
		if (outcome.ok) return;
		expect(outcome.error.code).toBe("upgrade.stale_plan");
		expect(outcome.error.details).toEqual({
			expected: plan.plan_revision,
			current: expect.stringMatching(/^sha256:/),
		});
		expect(content.shipfrReplaces).toEqual([]);
		expect(archives.opened).toEqual([]);

		// A new file at the old version changes the plan too.
		const second = atlas();
		const again = ok(await dryRun(second.api));
		second.files.set(".shipfr/issues/ATL-9-new.md", issueText(9));
		const refused = await apply(second.api, again.plan_revision);
		expect(refused.ok ? null : refused.error.code).toBe("upgrade.stale_plan");
	});

	it("needs the plan revision, and a mode it knows", async () => {
		const { api } = atlas();
		const missing = await api.upgradeProject({ scope: { cwd: ROOT }, mode: "apply" });
		expect(missing.ok ? null : missing.error.code).toBe("invalid_input");
		const mode = await api.upgradeProject({
			scope: { cwd: ROOT },
			mode: "verify" as "apply",
			plan_revision: "sha256:x",
		});
		expect(mode.ok ? null : mode.error.code).toBe("invalid_input");
	});

	it("stops at a file changed during the run, keeping the files done and losing nothing", async () => {
		const { api, content, files, written } = atlas();
		const plan = ok(await dryRun(api));
		const changed = issueText(2, { title: '"Edited in an editor"' });
		content.beforeShipfrReplace = (file) => {
			if (file === "issues/ATL-2-api.md") files.set(".shipfr/issues/ATL-2-api.md", changed);
		};
		const outcome = await apply(api, plan.plan_revision);
		expect(outcome.ok).toBe(false);
		if (outcome.ok) return;
		expect(outcome.error.code).toBe("conflict.stale_revision");
		expect(outcome.error.message).toContain(
			".shipfr/issues/ATL-2-api.md changed since the dry run",
		);
		expect(outcome.error.details).toMatchObject({
			file: ".shipfr/issues/ATL-2-api.md",
			upgraded: [".shipfr/comments/ATL-1-c1.md", ".shipfr/issues/ATL-1-sign-in.md"],
		});
		expect(written).toEqual([1, 2]);
		// The person's edit is kept, the descriptor is still at 1, and no journal entry is left.
		expect(text(files, ".shipfr/issues/ATL-2-api.md")).toBe(changed);
		expect(text(files, ".shipfr/project.md")).toBe(DESCRIPTOR);
		expect(content.shipfrReplaces.map((r) => r.file)).toEqual([
			"comments/ATL-1-c1.md",
			"issues/ATL-1-sign-in.md",
		]);

		// A new dry run lists only the files still to upgrade, and apply finishes them.
		content.beforeShipfrReplace = undefined;
		const rest = ok(await dryRun(api));
		expect(rest.files.map((f) => f.path)).toEqual([
			".shipfr/issues/ATL-2-api.md",
			".shipfr/project.md",
		]);
		expect(rest.versions).toContainEqual({ folder: ".shipfr/issues", version: 1, files: 1 });
		expect(rest.versions).toContainEqual({ folder: ".shipfr/issues", version: 2, files: 1 });
		ok(await apply(api, rest.plan_revision));
		expect(text(files, ".shipfr/issues/ATL-2-api.md")).toContain('title: "Edited in an editor"');
		expect(text(files, ".shipfr/issues/ATL-2-api.md")).toContain("schema_version: 2");
		expect(ok(await dryRun(api)).up_to_date).toBe(true);
	});

	it("refuses a project whose descriptor is newer than any step knows", async () => {
		const { api, content, files } = atlas();
		const newer = DESCRIPTOR.replace("schema_version: 1", "schema_version: 3");
		content.descriptor(ROOT, newer);
		files.set(".shipfr/project.md", newer);
		const outcome = await dryRun(api);
		expect(outcome.ok ? null : outcome.error.code).toBe("schema.unsupported");
	});

	it("refuses steps a bug could give", async () => {
		const { api } = atlas([{ ...STEP, to: 3 }]);
		const outcome = await dryRun(api);
		expect(outcome.ok ? null : outcome.error.code).toBe("internal");
		const twice = atlas([
			STEP,
			{ ...STEP, id: "test.2-to-3", from: 2, to: 3 },
			{ ...STEP, id: "test.3-to-4", from: 3, to: 4 },
		]);
		// Three steps chain: 1 to 4 in one run.
		const plan = ok(await dryRun(twice.api));
		expect(plan.latest).toBe(4);
		expect(plan.files[0]?.steps).toEqual(["test.1-to-2", "test.2-to-3", "test.3-to-4"]);
	});
});

describe("an upgrade stopped mid-write", () => {
	it("is settled by the next write: forward when its file landed, back when it didn't, blocked when it changed", async () => {
		const { api, ports, content, files } = atlas();
		const plan = ok(await dryRun(api));
		const [comment, issue1, issue2] = plan.files;
		if (comment === undefined || issue1 === undefined || issue2 === undefined)
			throw new Error("plan");
		// Three entries a killed process left: the comment landed, issue 1 didn't, issue 2 was edited meanwhile.
		const entry = (file: string, expected: string, next: string) =>
			ports.runtime.interrupted({
				projectUid: ATLAS_UID,
				operation: "project.upgrade",
				key: null,
				issueUid: null,
				issueId: null,
				file,
				expectedRevision: expected,
				newRevision: next,
				temps: [`${file.replace(/[^/]+$/, "")}.${file.replace(/^.*\//, "")}.9.0000000b.tmp`],
				planned: null,
				startedAt: "2026-12-08T09:00:00.000Z",
			});
		// The comment's new bytes are in place, as after the rename.
		files.set(
			".shipfr/comments/ATL-1-c1.md",
			COMMENT.replace("schema_version: 1", "schema_version: 2"),
		);
		const landedRevision = revisionOf(
			files.files.get(".shipfr/comments/ATL-1-c1.md") as Uint8Array,
		);
		entry("comments/ATL-1-c1.md", comment.revision, landedRevision);
		entry("issues/ATL-1-sign-in.md", issue1.revision, issue1.new_revision);
		files.set(".shipfr/issues/ATL-2-api.md", issueText(2, { title: '"Edited meanwhile"' }));
		const blockedId = entry("issues/ATL-2-api.md", issue2.revision, issue2.new_revision);

		// The next write to the project settles them; a dry run never does.
		const again = ok(await dryRun(api));
		expect(ports.runtime.writes.size).toBe(3);
		const applied = await apply(api, again.plan_revision);
		expect(applied.ok ? null : applied.error).toBeNull();
		expect(content.settled.map((s) => [s.file, s.direction])).toEqual([
			["comments/ATL-1-c1.md", "forward"],
			["issues/ATL-1-sign-in.md", "back"],
			["issues/ATL-2-api.md", "back"],
		]);
		// The blocked entry is the upgrade's own, on a file the plan read as it is now: the apply drops it.
		expect(ports.runtime.writes.has(blockedId)).toBe(false);
		expect(ports.runtime.writes.size).toBe(0);
		expect(text(files, ".shipfr/issues/ATL-2-api.md")).toContain('title: "Edited meanwhile"');
		expect(text(files, ".shipfr/issues/ATL-2-api.md")).toContain("schema_version: 2");
	});
});

describe("an upgrade at a low limits.document_bytes (ADR 0033)", () => {
	it("leaves a file over the limit and one a step would take past it, so the apply never stops there", async () => {
		const { api, content, files } = atlas();
		const issue2 = encoder.encode(ISSUE_2).length;
		// ATL-2 fits as it is and not with the step's new key; a file over the limit is never read.
		content.limits = { current: () => ({ ...DEFAULT_LIMITS, document_bytes: issue2 + 5 }) };
		files.set(".shipfr/issues/ATL-3-big.md", `${issueText(3)}${"x".repeat(issue2 + 6)}\n`);
		const plan = ok(await dryRun(api));
		const left = Object.fromEntries(plan.left.map((l) => [l.path, l]));
		expect(left[".shipfr/issues/ATL-3-big.md"]).toMatchObject({ reason: "invalid", version: null });
		expect(left[".shipfr/issues/ATL-3-big.md"]?.message).toContain(
			`it is larger than document_bytes (${issue2 + 5} bytes)`,
		);
		expect(left[".shipfr/issues/ATL-2-api.md"]).toMatchObject({ reason: "refused", version: 1 });
		expect(left[".shipfr/issues/ATL-2-api.md"]?.message).toContain(
			`more than document_bytes (${issue2 + 5}), so it is left as it is.`,
		);
		expect(plan.files.map((f) => f.path)).not.toContain(".shipfr/issues/ATL-2-api.md");
		const applied = ok(await apply(api, plan.plan_revision));
		expect(content.shipfrReplaces.map((r) => r.file)).not.toContain("issues/ATL-2-api.md");
		expect(applied.left).toEqual(plan.left);
		expect(text(files, ".shipfr/issues/ATL-2-api.md")).toBe(ISSUE_2);
	});
});

describe("files an upgrade leaves (review r1)", () => {
	it("leaves a file the store would refuse, holds the descriptor back, and finishes once it can be written", async () => {
		const { api, content, files } = atlas();
		content.shipfrRefused.set(
			"issues/ATL-2-api.md",
			"is read-only for this user; ShipFR leaves it as it is",
		);
		const plan = ok(await dryRun(api));
		expect(plan.files.map((f) => f.path)).toEqual([
			".shipfr/comments/ATL-1-c1.md",
			".shipfr/issues/ATL-1-sign-in.md",
		]);
		expect(plan.left.map((l) => [l.path, l.reason])).toEqual([
			[".shipfr/issues/ATL-2-api.md", "refused"],
			[".shipfr/project.md", "refused"],
		]);
		expect(plan.left[0]?.message).toBe(
			".shipfr/issues/ATL-2-api.md is read-only for this user; ShipFR leaves it as it is.",
		);
		expect(plan.left[1]?.message).toContain("moves last");

		const applied = ok(await apply(api, plan.plan_revision));
		expect(content.shipfrReplaces.map((r) => r.file)).toEqual([
			"comments/ATL-1-c1.md",
			"issues/ATL-1-sign-in.md",
		]);
		expect(applied.left).toEqual(plan.left);
		expect(text(files, ".shipfr/project.md")).toContain("schema_version: 1");

		// Writable again: the next dry run plans the rest, the descriptor last.
		content.shipfrRefused.clear();
		const rest = ok(await dryRun(api));
		expect(rest.files.map((f) => f.path)).toEqual([
			".shipfr/issues/ATL-2-api.md",
			".shipfr/project.md",
		]);
		ok(await apply(api, rest.plan_revision));
		expect(ok(await dryRun(api)).up_to_date).toBe(true);
	});

	it("stops where the store refuses a file during the run, telling what it upgraded and where the snapshot is", async () => {
		const { api, content, files, ports } = atlas();
		const plan = ok(await dryRun(api));
		const issue2 = files.files.get(".shipfr/issues/ATL-2-api.md");
		// Made hard-linked after the plan under the lock was read, while the first file was being written.
		content.beforeShipfrReplace = (file) => {
			if (file === "comments/ATL-1-c1.md") {
				content.shipfrRefused.set(
					"issues/ATL-2-api.md",
					"has 2 hard links; replacing it would split them, so ShipFR leaves it as it is",
				);
			}
		};
		const outcome = await apply(api, plan.plan_revision);
		expect(outcome.ok).toBe(false);
		if (outcome.ok) return;
		expect(outcome.error.code).toBe("io.failure");
		expect(outcome.error.message).toMatch(
			/^The upgrade stopped at \.shipfr\/issues\/ATL-2-api\.md: .*has 2 hard links.* 2 files were upgraded before it and stay upgraded\.$/,
		);
		expect(outcome.error.details).toMatchObject({
			file: ".shipfr/issues/ATL-2-api.md",
			upgraded: [".shipfr/comments/ATL-1-c1.md", ".shipfr/issues/ATL-1-sign-in.md"],
			snapshot: `${BACKUPS}/ATL-20261129T123456Z-pre-upgrade.zip`,
		});
		// The files done stay done and are told to clients; nothing is left open in the journal.
		expect(ports.events.changes.filter((c) => c.kind === "project.edited")).toHaveLength(1);
		expect(ports.runtime.writes.size).toBe(0);
		expect(files.files.get(".shipfr/issues/ATL-2-api.md")).toBe(issue2);
		expect(text(files, ".shipfr/project.md")).toContain("schema_version: 1");
	});

	it("leaves a file that breaks a rule, and a file a step would make break one", async () => {
		const { api, files } = atlas();
		files.set(".shipfr/issues/ATL-8-no-status.md", issueText(8, { status: null }));
		const plan = ok(await dryRun(api));
		const broken = plan.left.find((l) => l.path === ".shipfr/issues/ATL-8-no-status.md");
		expect(broken?.reason).toBe("invalid");
		expect(broken?.message).toMatch(
			/breaks a rule, so it is left as it is: .*status.* is required/,
		);
		// An invalid file doesn't hold the descriptor back: it is not a valid file left behind.
		expect(plan.files.map((f) => f.path)).toContain(".shipfr/project.md");

		const clearsTitle: UpgradeStep = {
			id: "test.clears-title",
			from: 1,
			to: 2,
			applies: (path) => path.startsWith(".shipfr/issues/"),
			edits: () => [{ key: "title", value: null }],
		};
		const bad = atlas([clearsTitle]);
		const refused = ok(await dryRun(bad.api));
		expect(refused.files).toEqual([]);
		expect(refused.left.map((l) => [l.path, l.reason])).toEqual([
			[".shipfr/issues/ATL-1-sign-in.md", "refused"],
			[".shipfr/issues/ATL-2-api.md", "refused"],
		]);
		expect(refused.left[0]?.message).toMatch(
			/^The upgrade step test\.clears-title would make .* break a rule \(.*title.* is required\.\)/,
		);
	});

	it("judges a cycle's dates and an issue's own link entries as a read does (ADR 0037 C12)", async () => {
		const { api, files } = atlas();
		const cycle = (n: number, starts: string, ends: string): string =>
			[
				"---",
				"schema_version: 1",
				`uid: "${uid(700 + n)}"`,
				`id: cycle-${n}`,
				`project_uid: "${ATLAS_UID}"`,
				`starts: "${starts}"`,
				`ends: "${ends}"`,
				"---",
				"",
			].join("\n");
		files.set(".shipfr/cycles/cycle-1.md", cycle(1, "2026-12-07", "2026-12-18"));
		files.set(".shipfr/cycles/cycle-2.md", cycle(2, "2026-12-14", "2026-12-07"));
		// Waiting on itself through a mapping of its own project: the read's one error on `blocked_by`.
		files.set(
			".shipfr/issues/ATL-9-self.md",
			issueText(9, {}, [
				"blocked_by:",
				`  - project_uid: "${ATLAS_UID}"`,
				`    issue_uid: "${uid(9)}"`,
			]),
		);
		const plan = ok(await dryRun(api));
		expect(plan.files.map((f) => f.path)).toContain(".shipfr/cycles/cycle-1.md");
		const left = (path: string) => plan.left.find((l) => l.path === path);
		expect(left(".shipfr/cycles/cycle-2.md")?.message).toMatch(
			/breaks a rule.*`ends` is 2026-12-07, before `starts`/,
		);
		expect(left(".shipfr/issues/ATL-9-self.md")?.message).toMatch(/breaks a rule.*blocked_by/);
	});

	it("judges an import config by the reader its source names, markdown included (ADR 0037 C11)", async () => {
		const onlyMoves: UpgradeStep = {
			id: "test.moves-imports",
			from: 1,
			to: 2,
			applies: (path) => path.startsWith(".shipfr/imports/"),
			edits: () => [],
		};
		const { api, files } = atlas([onlyMoves]);
		const markdown = (extra: readonly string[] = []): string =>
			[
				"---",
				"schema_version: 1",
				"source: markdown",
				"namespace: markdown",
				"split: heading",
				"heading_level: 3",
				"keys:",
				'  "Status": status',
				"statuses:",
				'  "doing": in_progress',
				...extra,
				"---",
				"",
			].join("\n");
		files.set(".shipfr/imports/markdown.md", markdown());
		// The markdown reader's own rules still hold: `columns` is a csv import's.
		files.set(".shipfr/imports/notes.md", markdown(["columns: {}"]));
		const plan = ok(await dryRun(api));
		expect(plan.files.map((f) => f.path)).toContain(".shipfr/imports/markdown.md");
		expect(plan.left.find((l) => l.path === ".shipfr/imports/markdown.md")).toBeUndefined();
		const broken = plan.left.find((l) => l.path === ".shipfr/imports/notes.md");
		expect(broken?.reason).toBe("invalid");
		expect(broken?.message).toMatch(/`columns` has no meaning for a markdown import/);
	});

	it("judges every record as its read does, and never writes one a read then judges invalid (ADR 0037 C12)", async () => {
		const record = (lines: readonly string[]): string =>
			[
				"---",
				"schema_version: 1",
				`project_uid: "${ATLAS_UID}"`,
				`issue_uid: "${uid(1)}"`,
				...lines,
			]
				.concat([
					"actor: dana",
					"via: mcp claude-code",
					"created_at: 2026-11-02T09:00:00Z",
					"---",
					"",
				])
				.join("\n");
		const link = record([
			`uid: "${uid(801)}"`,
			"id: ATL-1-g1",
			"kind: branch",
			"branch: atl-1",
			"source: told",
		]);
		const evidence = record([
			`uid: "${uid(802)}"`,
			"id: ATL-1-ev1",
			"criteria:",
			"  - id: AC-1",
			`    text_sha256: "sha256:${"7".repeat(64)}"`,
			"outcome: passed",
			"provenance: observed",
			"source: pnpm test",
		]);
		const decision = record([
			`uid: "${uid(803)}"`,
			"id: ATL-1-q2",
			"kind: decision",
			"title: Train or car?",
			"options: []",
			"answer_by: person",
		]);
		const clearsBranch: UpgradeStep = {
			id: "test.clears-branch",
			from: 1,
			to: 2,
			applies: (path) => path.startsWith(".shipfr/git-links/"),
			edits: () => [{ key: "branch", value: null }],
		};
		const { api, files } = atlas([
			clearsBranch,
			{ ...STEP, applies: (path) => !path.includes("/git-links/") },
		]);
		files.set(".shipfr/git-links/ATL-1-g1.md", link);
		files.set(".shipfr/evidence/ATL-1-ev1.md", evidence);
		files.set(".shipfr/requests/ATL-1-q2.md", decision);
		files.set(
			".shipfr/comments/ATL-1-c2.md",
			COMMENT.replace(ATLAS_UID, uid(990)).replace("ATL-1-c1", "ATL-1-c2"),
		);
		const plan = ok(await dryRun(api));
		const left = (path: string) => plan.left.find((l) => l.path === path);
		// A step that would leave a branch link without its branch is refused: the read would judge it invalid.
		expect(left(".shipfr/git-links/ATL-1-g1.md")?.reason).toBe("refused");
		expect(left(".shipfr/git-links/ATL-1-g1.md")?.message).toMatch(
			/would make .* break a rule \(`branch` is required for a branch link\.\)/,
		);
		// Files that already break a rule only a read judged before are left as they are.
		expect(left(".shipfr/evidence/ATL-1-ev1.md")?.message).toMatch(
			/breaks a rule.*`plan_revision` is required/,
		);
		expect(left(".shipfr/requests/ATL-1-q2.md")?.message).toMatch(
			/breaks a rule.*found an empty list/,
		);
		expect(left(".shipfr/comments/ATL-1-c2.md")?.message).toMatch(
			/breaks a rule.*`project_uid` is/,
		);
		expect(plan.files.map((f) => f.path)).toContain(".shipfr/comments/ATL-1-c1.md");
	});

	it("leaves a file another write left blocked, and keeps that write's entry", async () => {
		const { api, ports, files, content } = atlas();
		const issue2 = files.files.get(".shipfr/issues/ATL-2-api.md") as Uint8Array;
		const id = await blockedEntry(ports, "issue.edit", "ATL-2-api.md", revisionOf(issue2));
		const plan = ok(await dryRun(api));
		expect(plan.left.map((l) => [l.path, l.reason])).toEqual([
			[".shipfr/issues/ATL-2-api.md", "refused"],
			[".shipfr/project.md", "refused"],
		]);
		expect(plan.left[0]?.message).toContain("left blocked");
		ok(await apply(api, plan.plan_revision));
		expect(content.shipfrReplaces.map((r) => r.file)).not.toContain("issues/ATL-2-api.md");
		expect(files.files.get(".shipfr/issues/ATL-2-api.md")).toBe(issue2);
		expect(ports.runtime.writes.has(id)).toBe(true);
	});

	it("keeps a blocked upgrade entry when the snapshot fails, and drops it once the snapshot stands", async () => {
		const { api, ports, files, failSnapshot } = atlas();
		const issue2 = files.files.get(".shipfr/issues/ATL-2-api.md") as Uint8Array;
		const id = await blockedEntry(
			ports,
			"project.upgrade",
			"issues/ATL-2-api.md",
			revisionOf(issue2),
		);
		const plan = ok(await dryRun(api));
		// The upgrade's own blocked entry doesn't leave the file: the plan reads it as it is.
		expect(plan.files.map((f) => f.path)).toContain(".shipfr/issues/ATL-2-api.md");
		failSnapshot(
			new PortFailure({ code: "io.failure", message: "backups/ is full.", details: {} }),
		);
		const failed = await apply(api, plan.plan_revision);
		expect(failed.ok).toBe(false);
		expect(ports.runtime.writes.has(id)).toBe(true);
	});
});
