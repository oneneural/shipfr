import type { DocRenameResult, Outcome, ShipfrError } from "@shipfr/contracts";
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
} from "./memory-ports.ts";

// ADR 0027, rename with link updates (SHIP-330.6): the plan, applying it, refusing a stale one, and a killed rename.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const MOUNTS = [
	"documentation:",
	"  - key: docs",
	"    path: docs",
	"  - key: archive",
	"    path: archive",
	"    editable: false",
];
const FROM = "docs/guide/setup.md";
const TO = "docs/install.md";

const SETUP = ["# Setup", "", "See [intro](intro.md) and [spec](../spec.md).", ""].join("\n");
const SPEC = [
	"---",
	"title: Spec",
	`superseded_by: ${FROM}`,
	"---",
	"\r",
	"Read [setup](guide/setup.md#run) first.\r",
	"Also [[setup]] and [[docs/guide/setup.md|the guide]] and [[decision-1]].",
	"",
].join("\n");
const ISSUE_BODY = "Follow [setup](docs/guide/setup.md) and [[setup]].";

function atlas(extra: Readonly<Record<string, string>> = {}) {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", MOUNTS),
	);
	content
		.document(ROOT, FROM, SETUP)
		.document(ROOT, "docs/guide/intro.md", "# Intro\n")
		.document(ROOT, "docs/spec.md", SPEC)
		.issue(
			ROOT,
			"ATL-1-setup.md",
			issueText(1, {}, ["documents:", `  - ${FROM}`, "  - docs/spec.md"]).replace(
				"Body of 1.",
				ISSUE_BODY,
			),
		);
	for (const [path, text] of Object.entries(extra)) content.document(ROOT, path, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api = createShipfr(ports);
	const has = (path: string): boolean => content.documents.has(`${ROOT}/${path}`);
	const text = (path: string): string => {
		const held = content.documents.get(`${ROOT}/${path}`);
		if (held === undefined) throw new Error(`no document ${path}`);
		return decoder.decode(held);
	};
	const issue = (): string => decoder.decode(content.issueBytes(ROOT, "ATL-1-setup.md"));
	const plan = async (to = TO): Promise<DocRenameResult> =>
		value(await api.renameDoc({ scope, from: FROM, to, dry_run: true }));
	return { ports, content, api, has, text, issue, plan };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected a failure, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

const RENAMED_SPEC = SPEC.replace(`superseded_by: ${FROM}`, `superseded_by: ${TO}`)
	.replace("(guide/setup.md#run)", "(install.md#run)")
	.replace("[[setup]]", "[[install]]")
	.replace("[[docs/guide/setup.md|", "[[docs/install.md|");

describe("renameDoc", () => {
	it("plans every file, its revision and each changed line, writing nothing", async () => {
		const { plan, content, ports, issue } = atlas();
		const done = await plan();
		expect(done.change).toBe("planned");
		expect(done.document).toBeNull();
		expect(content.documentWrites).toStrictEqual([]);
		expect(ports.runtime.calls.filter((call) => call.startsWith("begin"))).toStrictEqual([]);
		const { files, will_break, digest } = done.plan;
		expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
		expect(will_break).toStrictEqual([]);
		expect(files.map(({ path, kind, action }) => [path, kind, action])).toStrictEqual([
			[FROM, "document", "move"],
			[".shipfr/issues/ATL-1-setup.md", "issue", "edit"],
			["docs/spec.md", "document", "edit"],
		]);
		expect(files[0]).toMatchObject({
			revision: revisionOf(encoder.encode(SETUP)),
			changes: [
				{
					line: 3,
					before: "See [intro](intro.md) and [spec](../spec.md).",
					after: "See [intro](guide/intro.md) and [spec](spec.md).",
				},
			],
		});
		expect(files[2]).toMatchObject({
			revision: revisionOf(encoder.encode(SPEC)),
			new_revision: revisionOf(encoder.encode(RENAMED_SPEC)),
			changes: [
				{ line: 3, before: `superseded_by: ${FROM}`, after: `superseded_by: ${TO}` },
				{
					line: 6,
					before: "Read [setup](guide/setup.md#run) first.",
					after: "Read [setup](install.md#run) first.",
				},
				{
					line: 7,
					after: "Also [[install]] and [[docs/install.md|the guide]] and [[decision-1]].",
				},
			],
		});
		expect(files[1]).toMatchObject({
			id: "ATL-1",
			new_revision: null,
			changes: [
				// The block list's entry line as the file has it, not the key's line.
				{
					line: issue().split("\n").indexOf(`  - ${FROM}`) + 1,
					before: `  - ${FROM}`,
					after: `  - ${TO}`,
				},
				{ before: ISSUE_BODY, after: "Follow [setup](docs/install.md) and [[install]]." },
			],
		});
		// The same files give the same digest.
		expect((await plan()).plan.digest).toBe(digest);
	});

	it("applies the plan: the document moves, every link follows, every other byte stays, each step journaled", async () => {
		const { api, plan, has, text, issue, ports } = atlas();
		const planned = await plan();
		const done = value(
			await api.renameDoc({ scope, from: FROM, to: TO, plan: planned.plan.digest }),
		);
		expect(done.change).toBe("renamed");
		expect(done.document).toMatchObject({ path: TO, title: "Setup" });
		expect(has(FROM)).toBe(false);
		expect(text(TO)).toBe(
			SETUP.replace("(intro.md)", "(guide/intro.md)").replace("(../spec.md)", "(spec.md)"),
		);
		expect(text("docs/spec.md")).toBe(RENAMED_SPEC);
		expect(issue()).toContain(`documents:\n  - ${TO}\n  - docs/spec.md\n`);
		expect(issue()).toContain("Follow [setup](docs/install.md) and [[install]].");
		expect(revisionOf(encoder.encode(text(TO)))).toBe(planned.plan.files[0]?.new_revision);
		expect(ports.runtime.calls.filter((call) => call.startsWith("begin"))).toStrictEqual([
			`begin doc.rename ${FROM}`,
			`begin doc.create ${TO}`,
			"begin issue.edit ATL-1-setup.md",
			"begin doc.update docs/spec.md",
		]);
		expect(ports.runtime.writes.size).toBe(0);
		expect(
			ports.events.changes.map((change) => [
				change.kind,
				"document" in change ? change.document : null,
			]),
		).toMatchObject([
			["document.changed", { path: TO, previous_path: FROM }],
			["document.changed", { path: "docs/spec.md", previous_path: null }],
			["issue.edited", null],
		]);
	});

	it("refuses the whole rename, with nothing written, when a file changed since the plan", async () => {
		const { api, plan, content, has, ports } = atlas();
		const planned = await plan();
		content.document(ROOT, "docs/spec.md", `${SPEC}More.\n`);
		const refused = error(
			await api.renameDoc({ scope, from: FROM, to: TO, plan: planned.plan.digest }),
		);
		expect(refused.code).toBe("conflict.stale_revision");
		expect(has(TO)).toBe(false);
		expect(has(FROM)).toBe(true);
		expect(content.documentWrites).toStrictEqual([]);
		expect(ports.runtime.writes.size).toBe(0);
	});

	it("refuses links in a read-only mount unless allow_broken, then leaves them", async () => {
		const old = "Old [setup](../docs/guide/setup.md).\n";
		const { api, plan, text, has } = atlas({ "archive/old.md": old });
		const planned = await plan();
		expect(planned.plan.will_break).toStrictEqual([
			{
				path: "archive/old.md",
				line: 1,
				why: "it is in mount `archive`, which says `editable: false`",
			},
		]);
		expect(planned.plan.files.map((file) => file.path)).not.toContain("archive/old.md");
		const refused = error(
			await api.renameDoc({ scope, from: FROM, to: TO, plan: planned.plan.digest }),
		);
		expect(refused).toMatchObject({ code: "invalid_input", details: { reason: "will_break" } });
		expect(has(TO)).toBe(false);
		value(
			await api.renameDoc({
				scope,
				from: FROM,
				to: TO,
				plan: planned.plan.digest,
				allow_broken: true,
			}),
		);
		expect(has(TO)).toBe(true);
		expect(text("archive/old.md")).toBe(old);
	});

	it("refuses a path a file has, one outside every mount, or the same path", async () => {
		const { api } = atlas();
		expect(error(await api.renameDoc({ scope, from: FROM, to: "docs/spec.md" })).code).toBe(
			"conflict.document_exists",
		);
		expect(
			error(await api.renameDoc({ scope, from: FROM, to: "notes/x.md" })).details,
		).toMatchObject({
			reason: "outside_mount",
		});
		expect(
			error(await api.renameDoc({ scope, from: FROM, to: "archive/x.md" })).details,
		).toMatchObject({
			reason: "read_only",
		});
		expect(error(await api.renameDoc({ scope, from: FROM, to: FROM })).details).toMatchObject({
			reason: "same_path",
		});
		expect(
			error(await api.renameDoc({ scope, from: FROM, to: "docs/x.txt" })).details,
		).toMatchObject({
			reason: "not_markdown",
		});
	});

	it("finishes a rename killed after it created the new file, at the next write; links resolve meanwhile", async () => {
		const { api, plan, content, has, text, issue, ports } = atlas();
		const planned = await plan();
		let writes = 0;
		content.beforeDocumentWrite = () => {
			writes += 1;
			// The second document write is the first referrer: the process dies before it.
			if (writes === 2) throw new Error("killed");
		};
		const killed = await api.renameDoc({ scope, from: FROM, to: TO, plan: planned.plan.digest });
		expect(killed.ok).toBe(false);
		content.beforeDocumentWrite = undefined;
		// Both paths exist: a link not yet rewritten still leads to a document.
		expect(has(FROM) && has(TO)).toBe(true);
		expect([...ports.runtime.writes.values()].map((entry) => entry.operation)).toStrictEqual([
			"doc.rename",
		]);
		// Any next write to the project settles it forward.
		value(await api.createDoc({ scope, path: "docs/new.md", body: "# New\n" }));
		expect(ports.runtime.writes.size).toBe(0);
		expect(has(FROM)).toBe(false);
		expect(text("docs/spec.md")).toBe(RENAMED_SPEC);
		expect(issue()).toContain("Follow [setup](docs/install.md) and [[install]].");
	});

	it("skips a referrer the store refuses: its links break, the old path still goes, and the journal ends", async () => {
		const { api, has, text, issue, ports, content } = atlas();
		content.beforeDocumentWrite = (_root, path) => {
			if (path === "docs/spec.md") {
				throw new PortFailure({
					code: "invalid_input",
					message: "docs/spec.md is a symbolic link",
				});
			}
		};
		const done = await api.renameDoc({ scope, from: FROM, to: TO });
		content.beforeDocumentWrite = undefined;
		if (!done.ok) throw new Error(JSON.stringify(done.error));
		expect(done.warnings.map((warning) => warning.message)).toStrictEqual([
			"docs/spec.md still links docs/guide/setup.md: ShipFR can't edit it in place (a link, hard links, read-only, or a frontmatter it can't splice). Those links lead nowhere now; `shipfr doc links --problems` lists them.",
		]);
		expect(done.warnings[0]?.code).toBe("document.rename_incomplete");
		expect(has(FROM)).toBe(false);
		expect(has(TO)).toBe(true);
		expect(text("docs/spec.md")).toBe(SPEC);
		expect(issue()).toContain("Follow [setup](docs/install.md) and [[install]].");
		expect(ports.runtime.writes.size).toBe(0);
		expect(ports.events.changes[0]).toMatchObject({
			kind: "document.changed",
			document: { path: TO, previous_path: FROM },
		});
	});

	it("keeps the old path only when it changed meanwhile, and says what then names both: its name and record ID", async () => {
		const from = "docs/old/keep.md";
		const to = "docs/new/keep.md";
		const { api, has, content } = atlas({
			[from]: "---\nid: decision-1\ntitle: Keep\n---\nKeep it.\n",
			"docs/new/other.md": "# Other\n",
		});
		const planned = value(await api.renameDoc({ scope, from, to, dry_run: true }));
		content.beforeDocumentWrite = (root, path) => {
			// An editor saves the old file just before ShipFR removes it.
			if (path === from) {
				content.documents.set(
					`${root}/${path}`,
					encoder.encode("---\nid: decision-1\ntitle: Keep\n---\nKeep it, edited.\n"),
				);
			}
		};
		const done = await api.renameDoc({ scope, from, to, plan: planned.plan.digest });
		content.beforeDocumentWrite = undefined;
		if (!done.ok) throw new Error(JSON.stringify(done.error));
		expect(done.warnings.map((warning) => warning.message)).toStrictEqual([
			"docs/old/keep.md was kept: it changed while the rename ran. It and docs/new/keep.md both exist now, so a wiki link by its name ([[keep]]) and its record ID decision-1 name both: compare them and remove one.",
		]);
		expect(has(from) && has(to)).toBe(true);
		// What the warning says holds: the record ID now names two documents.
		expect(error(await api.showDoc({ scope, path: "decision-1" })).details).toMatchObject({
			reason: "duplicate",
		});
		expect(done.ok && done.value.document?.path).toBe(to);
	});

	it("settles back a rename killed before the new file was made, and blocks one whose new file someone else made", async () => {
		const { api, plan, content, has, text, ports } = atlas();
		const planned = await plan();
		const entry = {
			projectUid: ATLAS_UID,
			operation: "doc.rename" as const,
			key: null,
			issueUid: null,
			issueId: null,
			file: FROM,
			expectedRevision: planned.plan.files[0]?.revision ?? null,
			newRevision: planned.plan.files[0]?.new_revision ?? "",
			temps: [],
			planned: { to: TO },
			startedAt: "2026-12-07T10:00:00.000Z",
		};
		ports.runtime.interrupted(entry);
		value(await api.createDoc({ scope, path: "docs/new.md", body: "# New\n" }));
		expect(ports.runtime.writes.size).toBe(0);
		expect(has(FROM)).toBe(true);

		content.document(ROOT, TO, "# Someone else's\n");
		const id = ports.runtime.interrupted(entry);
		value(await api.createDoc({ scope, path: "docs/other.md", body: "# Other\n" }));
		expect(ports.runtime.writes.get(id)?.state).toBe("blocked");
		expect(has(FROM) && has(TO)).toBe(true);
		expect(text(TO)).toBe("# Someone else's\n");
	});
});
