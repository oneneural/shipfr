import type { DocRenameResult, Outcome, ShipfrError } from "@shipfr/contracts";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure, settleOnStart } from "../src/index.ts";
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

	it("lists the moved document's links to the project root or above in will_break, and keeps a folder link's slash", async () => {
		const own = `${SETUP}[repo](../..) [up](../../../x.md) [src](../../src/)\n`;
		const { api, plan, text } = atlas({ [FROM]: own });
		const planned = await plan();
		// One folder up: `../..` now climbs above the root, and `../../../x.md` climbs one folder higher than it did, so
		// it names another file above the root (SHIP-336).
		expect(planned.plan.will_break).toStrictEqual([
			{
				path: FROM,
				line: 4,
				why: "it leads to the project root, and from the new folder it would lead elsewhere",
			},
			{
				path: FROM,
				line: 4,
				why: "it climbs above the project root, and from the new folder it would lead somewhere else above it",
			},
		]);
		value(
			await api.renameDoc({
				scope,
				from: FROM,
				to: TO,
				plan: planned.plan.digest,
				allow_broken: true,
			}),
		);
		expect(text(TO)).toBe(
			`${SETUP.replace("(intro.md)", "(guide/intro.md)").replace("(../spec.md)", "(spec.md)")}[repo](../..) [up](../../../x.md) [src](../src/)\n`,
		);
	});

	it("doesn't list a root link a move to a folder as deep keeps working, so no allow_broken is needed (SHIP-336)", async () => {
		const from = "docs/a/x.md";
		const to = "docs/b/x.md";
		const own = "# X\n\n[r](../..) and [up](../../../y.md)\n";
		const { api, text, has } = atlas({ [from]: own });
		const planned = value(await api.renameDoc({ scope, from, to, dry_run: true }));
		expect(planned.plan.will_break).toStrictEqual([]);
		value(await api.renameDoc({ scope, from, to, plan: planned.plan.digest }));
		expect(has(from)).toBe(false);
		expect(text(to)).toBe(own);
	});

	it("doesn't list a percent-encoded link above the root at the same depth (SHIP-339)", async () => {
		const from = "docs/a/x.md";
		const own = "# X\n\n[up](%2E%2E/%2E%2E/%2E%2E/y.md)\n";
		const { api } = atlas({ [from]: own });
		const same = value(await api.renameDoc({ scope, from, to: "docs/b/x.md", dry_run: true }));
		expect(same.plan.will_break).toStrictEqual([]);
		const shallower = value(await api.renameDoc({ scope, from, to: "docs/x.md", dry_run: true }));
		expect(shallower.plan.will_break.map((link) => link.line)).toStrictEqual([3]);
	});

	it("lists a link above the root in will_break when a move to a shallower or deeper folder changes where it leads (SHIP-336)", async () => {
		const own = "# X\n\n[up](../../../y.md)\n";
		const above = {
			path: "",
			line: 3,
			why: "it climbs above the project root, and from the new folder it would lead somewhere else above it",
		};
		for (const [from, to] of [
			["docs/a/x.md", "docs/x.md"],
			["docs/x.md", "docs/a/x.md"],
		] as const) {
			const { api, text } = atlas({ [from]: own });
			const planned = value(await api.renameDoc({ scope, from, to, dry_run: true }));
			expect(planned.plan.will_break, `${from} to ${to}`).toStrictEqual([{ ...above, path: from }]);
			const refused = await api.renameDoc({ scope, from, to, plan: planned.plan.digest });
			expect(refused).toMatchObject({ ok: false, error: { details: { reason: "will_break" } } });
			value(
				await api.renameDoc({ scope, from, to, plan: planned.plan.digest, allow_broken: true }),
			);
			expect(text(to)).toBe(own);
		}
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

	it.each(["docs/con.md", "docs/aux/x.md", "docs/x./y.md", "docs/x|y.md"])(
		"refuses the new path %s, which Windows can't hold, with nothing written (SHIP-364.3)",
		async (to) => {
			const { api, has } = atlas();
			const refused = error(await api.renameDoc({ scope, from: FROM, to }));
			expect(refused).toMatchObject({
				code: "invalid_input",
				details: { reason: "windows_name", path: to },
			});
			expect(has(FROM)).toBe(true);
			expect(has(to)).toBe(false);
		},
	);

	it("moves a document into a folder already there whatever its name (SHIP-364.3)", async () => {
		const { api, content, has } = atlas();
		content.document(ROOT, "docs/Notes: inbox/old.md", "old\n");
		const to = "docs/Notes: inbox/setup.md";
		const planned = value(await api.renameDoc({ scope, from: FROM, to, dry_run: true }));
		value(await api.renameDoc({ scope, from: FROM, to, plan: planned.plan.digest }));
		expect(has(FROM)).toBe(false);
		expect(has(to)).toBe(true);
	});

	it("finishes a rename killed after it created the new file, at the next write; links resolve meanwhile", async () => {
		const { api, plan, content, has, text, issue, ports } = atlas();
		const planned = await plan();
		let writes = 0;
		content.beforeDocumentWrite = () => {
			writes += 1;
			// The first document write after the new file is the first referrer: the process dies before it.
			if (writes === 1) throw new Error("killed");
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

	it("tells a settle that skips a referrer as the rename would: its warning on the settling write, and its events", async () => {
		// Referrers are written by path: the issue, then docs/spec.md (where the kill falls), then docs/zz.md.
		const { api, plan, content, has, text, issue, ports } = atlas({
			"docs/zz.md": "See [setup](guide/setup.md).\n",
		});
		const planned = await plan();
		let writes = 0;
		content.beforeDocumentWrite = () => {
			writes += 1;
			if (writes === 1) throw new Error("killed");
		};
		expect((await api.renameDoc({ scope, from: FROM, to: TO, plan: planned.plan.digest })).ok).toBe(
			false,
		);
		// The referrer the kill stopped at is refused when the next write finishes the rename.
		content.beforeDocumentWrite = (_root, path) => {
			if (path === "docs/spec.md") {
				throw new PortFailure({
					code: "invalid_input",
					message: "docs/spec.md is a symbolic link",
				});
			}
		};
		const seen = ports.events.changes.length;
		const next = await api.createDoc({ scope, path: "docs/new.md", body: "# New\n" });
		content.beforeDocumentWrite = undefined;
		if (!next.ok) throw new Error(JSON.stringify(next.error));
		expect(next.warnings).toStrictEqual([
			{
				code: "document.rename_incomplete",
				severity: "warning",
				message:
					"docs/spec.md still links docs/guide/setup.md: ShipFR can't edit it in place (a link, hard links, read-only, or a frontmatter it can't splice). Those links lead nowhere now; `shipfr doc links --problems` lists them.",
			},
		]);
		expect(ports.runtime.writes.size).toBe(0);
		expect(has(FROM)).toBe(false);
		expect(text("docs/spec.md")).toBe(SPEC);
		expect(issue()).toContain("Follow [setup](docs/install.md) and [[install]].");
		// The old path's removal is ShipFR's own (`previous_path`), and the referrer it rewrote is told.
		const told = ports.events.changes.slice(seen);
		expect(told).toContainEqual(
			expect.objectContaining({
				kind: "document.changed",
				origin: "shipfr",
				document: { path: TO, mount: "docs", previous_path: FROM },
			}),
		);
		expect(text("docs/zz.md")).toBe("See [setup](install.md).\n");
		expect(told).toContainEqual(
			expect.objectContaining({
				kind: "document.changed",
				origin: "shipfr",
				document: { path: "docs/zz.md", mount: "docs", previous_path: null },
			}),
		);
		// Told once: the write after it has nothing to add.
		const after = await api.createDoc({ scope, path: "docs/after.md", body: "# After\n" });
		expect(after.ok && after.warnings).toStrictEqual([]);
	});

	describe("a settle's warning waits for a write that can tell it (SHIP-336)", () => {
		const SKIPPED =
			"docs/spec.md still links docs/guide/setup.md: ShipFR can't edit it in place (a link, hard links, read-only, or a frontmatter it can't splice). Those links lead nowhere now; `shipfr doc links --problems` lists them.";

		/** A rename killed before its first referrer, whose next settle finds docs/spec.md refused by the store. */
		async function killed() {
			const atlasOf = atlas();
			const { api, plan, content } = atlasOf;
			const planned = await plan();
			content.beforeDocumentWrite = () => {
				throw new Error("killed");
			};
			expect(
				(await api.renameDoc({ scope, from: FROM, to: TO, plan: planned.plan.digest })).ok,
			).toBe(false);
			content.beforeDocumentWrite = (_root, path) => {
				if (path === "docs/spec.md") {
					throw new PortFailure({
						code: "invalid_input",
						message: "docs/spec.md is a symbolic link",
					});
				}
			};
			return atlasOf;
		}

		const waiting = (ports: ReturnType<typeof atlas>["ports"]) =>
			[...ports.runtime.writes.values()].filter((entry) => entry.operation === "doc.rename");

		it("keeps it when the settling write fails, tells it on the next write that succeeds, and only once", async () => {
			const { api, content, has, ports } = await killed();
			// The settle runs, then the write itself is refused: the path is taken.
			const refused = await api.createDoc({ scope, path: "docs/spec.md", body: "# Spec\n" });
			expect(refused.ok).toBe(false);
			expect(has(FROM)).toBe(false);
			expect(waiting(ports)).toMatchObject([{ state: "open", planned: { to: TO } }]);
			content.beforeDocumentWrite = undefined;
			const next = await api.createDoc({ scope, path: "docs/new.md", body: "# New\n" });
			if (!next.ok) throw new Error(JSON.stringify(next.error));
			expect(next.warnings.map((warning) => warning.message)).toStrictEqual([SKIPPED]);
			expect(waiting(ports)).toStrictEqual([]);
			const after = await api.createDoc({ scope, path: "docs/after.md", body: "# After\n" });
			expect(after.ok && after.warnings).toStrictEqual([]);
		});

		it("never moves the claim epoch: a claim made before it is still held once it is told", async () => {
			const { api, ports } = atlas();
			const holder = { token: "a".repeat(43), actor: "ada", via: "cli" };
			value(await api.claimIssue({ scope, ref: "ATL-1", holder }));
			const warning = {
				code: "document.rename_incomplete",
				severity: "warning",
				message: SKIPPED,
			} as const;
			ports.runtime.interrupted({
				projectUid: ATLAS_UID,
				operation: "doc.rename",
				key: null,
				issueUid: null,
				issueId: null,
				file: FROM,
				expectedRevision: null,
				newRevision: "",
				temps: [],
				planned: { to: TO, warnings: [warning] },
				startedAt: "2026-12-07T10:00:00.000Z",
			});
			const next = await api.createDoc({ scope, path: "docs/new.md", body: "# New\n" });
			expect(next.ok && next.warnings).toStrictEqual([warning]);
			expect(waiting(ports)).toStrictEqual([]);
			expect(value(await api.showIssue({ scope, ref: "ATL-1" })).claim).toMatchObject({
				actor: "ada",
			});
		});

		it("keeps it when the settling write throws", async () => {
			const { api, content, ports } = await killed();
			const hook = content.beforeDocumentWrite;
			content.beforeDocumentWrite = (root, path) => {
				hook?.(root, path);
				if (path === "docs/guide/intro.md") throw new Error("the disk is gone");
			};
			const intro = value(await api.showDoc({ scope, path: "docs/guide/intro.md" }));
			const thrown = await api
				.updateDoc({
					scope,
					path: "docs/guide/intro.md",
					expected_revision: intro.document.revision,
					body: "# Intro, edited\n",
				})
				.catch((error: unknown) => ({ ok: false as const, error }));
			expect(thrown.ok).toBe(false);
			expect(waiting(ports)).toHaveLength(1);
			content.beforeDocumentWrite = undefined;
			const next = await api.createDoc({ scope, path: "docs/new.md", body: "# New\n" });
			expect(next.ok && next.warnings.map((warning) => warning.message)).toStrictEqual([SKIPPED]);
			expect(waiting(ports)).toStrictEqual([]);
		});

		it("gives a waiting warning to the service's start, which logs it", async () => {
			const { api, ports } = await killed();
			expect((await api.createDoc({ scope, path: "docs/spec.md", body: "# Spec\n" })).ok).toBe(
				false,
			);
			expect(await settleOnStart(ports)).toMatchObject([
				{ kind: "settled", settled: 0, blocked: 0, warnings: [SKIPPED] },
			]);
			expect(waiting(ports)).toStrictEqual([]);
		});

		it("logs every waiting warning at the service's start, even when one entry can't be ended", async () => {
			const { ports } = atlas();
			const told = (n: number) => ({
				code: "document.rename_incomplete",
				severity: "warning",
				message: `kept ${n}`,
			});
			const ids = [1, 2].map((n) =>
				ports.runtime.interrupted({
					projectUid: ATLAS_UID,
					operation: "doc.rename",
					key: null,
					issueUid: null,
					issueId: null,
					file: `docs/${n}.md`,
					expectedRevision: null,
					newRevision: "",
					temps: [],
					planned: { to: `docs/${n}-b.md`, warnings: [told(n)] },
					startedAt: "2026-12-07T10:00:00.000Z",
				}),
			);
			const endWrite = ports.runtime.endWrite.bind(ports.runtime);
			ports.runtime.endWrite = (async (...args: Parameters<typeof endWrite>) => {
				if (args[0] === ids[0])
					throw new PortFailure({ code: "store.locked", message: "the store is busy" });
				return endWrite(...args);
			}) as typeof ports.runtime.endWrite;
			expect(await settleOnStart(ports)).toMatchObject([
				{ kind: "settled", warnings: ["kept 1", "kept 2"] },
			]);
			expect(waiting(ports).map((entry) => entry.file)).toStrictEqual(["docs/1.md"]);
		});
	});

	it("blocks a settle that keeps the old path, saying what names both, so the next rename of it looks again", async () => {
		const from = "docs/old/keep.md";
		const to = "docs/new/keep.md";
		const { api, has, content, ports } = atlas({
			[from]: "---\nid: decision-1\ntitle: Keep\n---\nKeep it.\n",
		});
		let writes = 0;
		content.beforeDocumentWrite = () => {
			writes += 1;
			// With no referrer, the first document write after the new file is the old path's removal: the process dies before it.
			if (writes === 1) throw new Error("killed");
		};
		expect((await api.renameDoc({ scope, from, to })).ok).toBe(false);
		content.beforeDocumentWrite = undefined;
		// An editor saves the old file before the next write.
		content.document(ROOT, from, "---\nid: decision-1\ntitle: Keep\n---\nKeep it, edited.\n");
		const seen = ports.events.changes.length;
		const next = await api.createDoc({ scope, path: "docs/new.md", body: "# New\n" });
		if (!next.ok) throw new Error(JSON.stringify(next.error));
		expect(next.warnings.map((warning) => warning.message)).toStrictEqual([
			"docs/old/keep.md was kept: it changed while the rename ran. It and docs/new/keep.md both exist now, so a wiki link by its name ([[keep]]) and its record ID decision-1 name both: compare them and remove one.",
		]);
		expect(has(from) && has(to)).toBe(true);
		const [entry] = [...ports.runtime.writes.values()];
		expect(entry).toMatchObject({ operation: "doc.rename", file: from, state: "blocked" });
		// Kept, so `to` is a new document: no `previous_path`, and the watcher reports nothing of the old path.
		expect(ports.events.changes.slice(seen)).toContainEqual(
			expect.objectContaining({
				kind: "document.changed",
				document: { path: to, mount: "docs", previous_path: null },
			}),
		);
		// The blocked entry stays for someone to look; a rename of the old path again goes on from the files as they are.
		expect(ports.runtime.writes.size).toBe(1);
		const again = await api.renameDoc({ scope, from, to: "docs/new/keep-old.md" });
		if (!again.ok) throw new Error(JSON.stringify(again.error));
		expect(ports.runtime.writes.size).toBe(0);
		expect(has(from)).toBe(false);
	});

	it("gives the service's start the warnings of a rename it finishes, for its log", async () => {
		const from = "docs/old/keep.md";
		const to = "docs/new/keep.md";
		const { api, content, ports } = atlas({ [from]: "# Keep\n" });
		content.beforeDocumentWrite = () => {
			throw new Error("killed");
		};
		expect((await api.renameDoc({ scope, from, to })).ok).toBe(false);
		content.beforeDocumentWrite = undefined;
		content.document(ROOT, from, "# Keep, edited\n");
		expect(await settleOnStart(ports)).toStrictEqual([
			{
				kind: "settled",
				project: "ATL",
				uid: ATLAS_UID,
				settled: 1,
				blocked: 1,
				warnings: [
					"docs/old/keep.md was kept: it changed while the rename ran. It and docs/new/keep.md both exist now, so a wiki link by its name ([[keep]]) names both: compare them and remove one.",
				],
			},
		]);
	});

	describe("a settle that finds the old path gone (SHIP-339)", () => {
		/** A rename that finished, then an entry left open as if the process died before ending it. */
		async function finishedButOpen() {
			const atlasOf = atlas();
			const { api, content, ports } = atlasOf;
			value(await api.renameDoc({ scope, from: FROM, to: TO }));
			const bytes = content.documents.get(`${ROOT}/${TO}`);
			if (bytes === undefined) throw new Error("no new file");
			ports.runtime.interrupted({
				projectUid: ATLAS_UID,
				operation: "doc.rename",
				key: null,
				issueUid: null,
				issueId: null,
				file: FROM,
				expectedRevision: revisionOf(encoder.encode(SETUP)),
				newRevision: revisionOf(bytes),
				temps: [],
				planned: { to: TO },
				startedAt: "2026-12-07T10:00:00.000Z",
			});
			return atlasOf;
		}

		const renamesOf = (ports: ReturnType<typeof atlas>["ports"], seen: number) =>
			ports.events.changes
				.slice(seen)
				.flatMap((change) =>
					change.kind === "document.changed" && change.document.path === TO
						? [change.document]
						: [],
				);

		it("tells the move when every link already leads to the new path: killed after its last step", async () => {
			const { api, ports } = await finishedButOpen();
			const seen = ports.events.changes.length;
			value(await api.createDoc({ scope, path: "docs/new.md", body: "# New\n" }));
			expect(renamesOf(ports, seen)).toStrictEqual([
				{ path: TO, mount: "docs", previous_path: FROM },
			]);
			expect(ports.runtime.writes.size).toBe(0);
		});

		it("tells a deletion someone made before the rename reached its referrers as no rename", async () => {
			const { api, plan, content, text, ports } = atlas();
			const planned = await plan();
			let writes = 0;
			content.beforeDocumentWrite = () => {
				writes += 1;
				if (writes === 1) throw new Error("killed");
			};
			expect(
				(await api.renameDoc({ scope, from: FROM, to: TO, plan: planned.plan.digest })).ok,
			).toBe(false);
			content.beforeDocumentWrite = undefined;
			// A person deletes the old file before the next write; docs/spec.md still links it.
			content.documents.delete(`${ROOT}/${FROM}`);
			const seen = ports.events.changes.length;
			value(await api.createDoc({ scope, path: "docs/new.md", body: "# New\n" }));
			expect(renamesOf(ports, seen)).toStrictEqual([
				{ path: TO, mount: "docs", previous_path: null },
			]);
			expect(text("docs/spec.md")).toBe(SPEC);
			expect(ports.runtime.writes.size).toBe(0);
		});

		it("counts a referrer that names the deleted file only by a wiki link", async () => {
			const from = "docs/old/solo.md";
			const to = "docs/new/solo.md";
			const { api, content, text, ports } = atlas({
				[from]: "# Solo\n",
				"docs/wiki.md": "See [[solo]] and [[docs/old/solo.md|it]].\n",
			});
			let writes = 0;
			content.beforeDocumentWrite = () => {
				writes += 1;
				// The first document write after the new file is docs/wiki.md: the process dies before it.
				if (writes === 1) throw new Error("killed");
			};
			expect((await api.renameDoc({ scope, from, to })).ok).toBe(false);
			content.beforeDocumentWrite = undefined;
			content.documents.delete(`${ROOT}/${from}`);
			const seen = ports.events.changes.length;
			value(await api.createDoc({ scope, path: "docs/new.md", body: "# New\n" }));
			const told = ports.events.changes
				.slice(seen)
				.flatMap((change) =>
					change.kind === "document.changed" && change.document.path === to
						? [change.document]
						: [],
				);
			expect(told).toStrictEqual([{ path: to, mount: "docs", previous_path: null }]);
			expect(text("docs/wiki.md")).toBe("See [[solo]] and [[docs/old/solo.md|it]].\n");
		});

		it("never guesses the new path's mount: one no mount shows as a document is told by no event", async () => {
			const { api, content, ports } = await finishedButOpen();
			content.descriptor(
				ROOT,
				descriptorText(ATLAS_UID, "ATL", "Atlas", [
					...MOUNTS.slice(0, 3),
					"    exclude:",
					"      - install.md",
					...MOUNTS.slice(3),
				]),
			);
			const seen = ports.events.changes.length;
			value(await api.createDoc({ scope, path: "docs/new.md", body: "# New\n" }));
			expect(renamesOf(ports, seen)).toStrictEqual([]);
			expect(ports.runtime.writes.size).toBe(0);
		});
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
