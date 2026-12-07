import type { ClaimHolder, Outcome, ShipfrApi, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr, settleOnStart } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	RESEARCH_UID,
	uid,
} from "./memory-ports.ts";

// SHIP-300.7: archive, unarchive and unregister a project (ADR 0013), and an unavailable project shown as unavailable.

const ATLAS = "/dev/atlas";
const RESEARCH = "/dev/research";
const ADDED = "2026-11-01T09:00:00Z";
/** The memory clock's time, to the second. */
const ARCHIVED = "2026-11-29T12:34:56Z";
const HOLDER: ClaimHolder = { token: "a".repeat(43), actor: "ship-cl", via: "cli" };

/** Atlas (with ATL-1, ready, and ATL-2, done) and Research, both registered; `atlasGone` leaves Atlas's folder out. */
function workspace({ atlasGone = false, archived = false } = {}) {
	const content = new MemoryContent().descriptor(
		RESEARCH,
		descriptorText(RESEARCH_UID, "RES", "Research"),
	);
	if (!atlasGone) {
		content
			.descriptor(ATLAS, descriptorText(ATLAS_UID, "ATL", "Atlas"))
			.issue(ATLAS, "ATL-1-i.md", issueText(1, { title: '"Shared trip"' }))
			.issue(ATLAS, "ATL-2-i.md", issueText(2, { status: "done", title: '"Shared done"' }));
	}
	const registry = new MemoryRegistry().with(
		{
			uid: ATLAS_UID,
			path: ATLAS,
			added_at: ADDED,
			...(archived ? { archived_at: "2026-11-20T10:00:00Z" } : {}),
		},
		{ uid: RESEARCH_UID, path: RESEARCH, added_at: ADDED },
	);
	const ports = memoryPorts(content, registry);
	const api: ShipfrApi = createShipfr(ports);
	return { content, registry, ports, api };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

describe("project archive and unarchive", () => {
	it("sets archived_at on the registry entry only, under the project lock, and says how to undo it", async () => {
		const t = workspace();
		const archived = value(await t.api.archiveProject({ cwd: "/", ref: "atl" }));
		expect(archived).toMatchObject({
			changed: true,
			project: { uid: ATLAS_UID, key: "ATL", archived_at: ARCHIVED },
			undo: "shipfr project unarchive ATL",
		});
		expect(t.registry.entries).toStrictEqual([
			{ uid: ATLAS_UID, path: ATLAS, added_at: ADDED, archived_at: ARCHIVED },
			{ uid: RESEARCH_UID, path: RESEARCH, added_at: ADDED },
		]);
		expect(t.content.writes).toBe(0);
		expect(t.ports.locks.taken).toStrictEqual([ATLAS_UID]);
		expect(t.ports.events.changes.map((c) => [c.kind, c.project.uid])).toStrictEqual([
			["project.archived", ATLAS_UID],
		]);
		expect(t.ports.events.publishedWhileLocked).toStrictEqual([true]);

		const list = value(await t.api.listProjects());
		expect(list.projects.map((p) => [p.key, p.archived_at])).toStrictEqual([
			["ATL", ARCHIVED],
			["RES", null],
		]);
	});

	it("changes nothing when the project already is as asked", async () => {
		const t = workspace({ archived: true });
		const again = value(await t.api.archiveProject({ cwd: ATLAS, ref: "." }));
		expect(again).toMatchObject({
			changed: false,
			project: { archived_at: "2026-11-20T10:00:00Z" },
			undo: "shipfr project unarchive ATL",
		});
		expect(t.registry.writes).toBe(0);
		const research = value(await t.api.unarchiveProject({ cwd: "/", ref: RESEARCH_UID }));
		expect(research).toMatchObject({
			changed: false,
			project: { archived_at: null },
			undo: "shipfr project archive RES",
		});
		expect(t.registry.writes).toBe(0);
		expect(t.ports.events.changes).toStrictEqual([]);
	});

	it("unarchive removes the key and nothing else; archive undoes it", async () => {
		const t = workspace({ archived: true });
		const result = value(await t.api.unarchiveProject({ cwd: "/", ref: ATLAS }));
		expect(result).toMatchObject({
			changed: true,
			project: { archived_at: null },
			undo: "shipfr project archive ATL",
		});
		expect(t.registry.entries[0]).toStrictEqual({ uid: ATLAS_UID, path: ATLAS, added_at: ADDED });
		expect(t.ports.events.changes.map((c) => c.kind)).toStrictEqual(["project.unarchived"]);
		value(await t.api.archiveProject({ cwd: "/", ref: "ATL" }));
		expect(t.registry.entries[0]).toStrictEqual({
			uid: ATLAS_UID,
			path: ATLAS,
			added_at: ADDED,
			archived_at: ARCHIVED,
		});
		expect(t.content.writes).toBe(0);
	});

	it("names the actor a call sends in its event, written to no file; a bad one is refused before anything (SHIP-301)", async () => {
		const t = workspace();
		value(await t.api.archiveProject({ cwd: "/", ref: ATLAS_UID, actor: "dana" }));
		value(await t.api.unarchiveProject({ cwd: "/", ref: ATLAS_UID, actor: "dana" }));
		value(await t.api.archiveProject({ cwd: "/", ref: "RES" }));
		expect(
			t.ports.events.changes.map((c) => [c.kind, "actor" in c ? c.actor : undefined]),
		).toStrictEqual([
			["project.archived", "dana"],
			["project.unarchived", "dana"],
			["project.archived", undefined],
		]);
		expect(JSON.stringify(t.registry.entries)).not.toContain("dana");
		expect(t.content.writes).toBe(0);
		const writes = t.registry.writes;
		expect(error(await t.api.archiveProject({ cwd: "/", ref: "ATL", actor: "" }))).toMatchObject({
			code: "invalid_input",
		});
		expect(t.registry.writes).toBe(writes);
	});

	it("is refused while the project has a live claim, with nothing written; unarchive never is", async () => {
		const t = workspace();
		value(await t.api.claimIssue({ scope: { cwd: ATLAS }, ref: "ATL-1", holder: HOLDER }));
		const refused = error(await t.api.archiveProject({ cwd: "/", ref: "ATL" }));
		expect(refused).toMatchObject({
			code: "conflict.claim_held",
			hint: expect.stringContaining("shipfr project reset-claims --project ATL"),
			details: { uid: ATLAS_UID, claims: [{ issue_uid: uid(1), actor: "ship-cl" }] },
		});
		expect(t.registry.entries[0]?.archived_at).toBeUndefined();
		value(await t.api.releaseClaim({ scope: { cwd: ATLAS }, ref: "ATL-1", holder: HOLDER }));
		expect(value(await t.api.archiveProject({ cwd: "/", ref: "ATL" })).changed).toBe(true);
	});

	it("is refused while a write in the project never finished", async () => {
		const t = workspace();
		t.ports.runtime.interrupted({
			projectUid: ATLAS_UID,
			operation: "issue.edit",
			key: null,
			issueUid: uid(1),
			issueId: "ATL-1",
			file: "ATL-1-i.md",
			expectedRevision: null,
			newRevision: "sha256:0",
			temps: [],
			planned: null,
			startedAt: "2026-11-29T10:00:00Z",
		});
		expect(error(await t.api.archiveProject({ cwd: "/", ref: "ATL" }))).toMatchObject({
			code: "conflict.write_interrupted",
			details: { files: ["ATL-1-i.md"] },
		});
		expect(error(await t.api.unregisterProject({ cwd: "/", ref: "ATL" })).code).toBe(
			"conflict.write_interrupted",
		);
		expect(t.registry.writes).toBe(0);
	});

	it("isn't refused for a settled rename's warning waiting to be told (SHIP-336)", async () => {
		for (const unregister of [false, true]) {
			const t = workspace();
			t.ports.runtime.interrupted({
				projectUid: ATLAS_UID,
				operation: "doc.rename",
				key: null,
				issueUid: null,
				issueId: null,
				file: "docs/a.md",
				expectedRevision: null,
				newRevision: "",
				temps: [],
				planned: {
					to: "docs/b.md",
					warnings: [{ code: "document.rename_incomplete", severity: "warning", message: "kept" }],
				},
				startedAt: "2026-12-07T10:00:00Z",
			});
			const done = unregister
				? await t.api.unregisterProject({ cwd: "/", ref: "ATL" })
				: await t.api.archiveProject({ cwd: "/", ref: "ATL" });
			expect(done.ok ? "ok" : done.error.code, unregister ? "unregister" : "archive").toBe("ok");
		}
	});

	it("needs the project named", async () => {
		const t = workspace();
		expect(error(await t.api.archiveProject({ cwd: ATLAS, ref: " " }))).toMatchObject({
			code: "invalid_input",
			details: { field: "ref" },
		});
		expect(error(await t.api.archiveProject({ cwd: "/", ref: "NOPE" })).code).toBe(
			"not_found.project",
		);
	});
});

describe("an archived project", () => {
	it("still answers reads: issue list, issue show, project show and search inside it", async () => {
		const t = workspace({ archived: true });
		const scope = { cwd: ATLAS };
		expect(value(await t.api.listIssues({ scope })).issues.map((i) => i.id)).toStrictEqual([
			"ATL-1",
			"ATL-2",
		]);
		expect(value(await t.api.showIssue({ scope, ref: "ATL-1" })).issue.id).toBe("ATL-1");
		expect(value(await t.api.showProject(scope)).archived_at).toBe("2026-11-20T10:00:00Z");
		expect(value(await t.api.search({ scope, query: "shared" })).total).toBe(2);
	});

	it("refuses every write and claim with project.archived, and writes nothing", async () => {
		const t = workspace({ archived: true });
		const scope = { cwd: ATLAS };
		const refusals: Outcome<unknown>[] = [
			await t.api.createIssue({ scope, title: "New", actor: "ship-cl" }),
			await t.api.editIssue({ scope, ref: "ATL-1", title: "Renamed", actor: "ship-cl" }),
			await t.api.addComment({
				scope,
				ref: "ATL-1",
				body: "Hi",
				author: { actor: "ship-cl", via: "cli" },
			}),
			await t.api.claimIssue({ scope, ref: "ATL-1", holder: HOLDER }),
			await t.api.nextIssue({ scope, claim: true, holder: HOLDER }),
			await t.api.useWorkflow({ scope, workflow: "software" }),
		];
		for (const refused of refusals) {
			expect(error(refused)).toMatchObject({
				code: "project.archived",
				hint: "Run `shipfr project unarchive ATL` to work in it again.",
				details: { uid: ATLAS_UID, archived_at: "2026-11-20T10:00:00Z" },
			});
		}
		expect(t.content.writes).toBe(0);
	});

	it("offers no ready work, says why, and issue next is project.archived", async () => {
		const t = workspace({ archived: true });
		const scope = { cwd: ATLAS };
		const ready = await t.api.readyIssues({ scope });
		expect(ready).toMatchObject({
			ok: true,
			value: { issues: [], ready: 0, next_cursor: null },
			warnings: [{ code: "project.archived", severity: "warning" }],
		});
		expect(error(await t.api.nextIssue({ scope })).code).toBe("project.archived");
	});

	it("is left out of a workspace search unless asked, and counted", async () => {
		const t = workspace({ archived: true });
		const all = value(await t.api.search({ scope: { cwd: "/" }, query: "shared", all: true }));
		expect(all).toMatchObject({ total: 0, archived_left_out: 1, unavailable: [] });
		expect(all.projects.map((p) => p.key)).toStrictEqual(["RES"]);
		const archived = value(
			await t.api.search({ scope: { cwd: "/" }, query: "shared", all: true, archived: true }),
		);
		expect(archived).toMatchObject({ total: 2, archived_left_out: 0 });
		expect(
			error(await t.api.search({ scope: { cwd: "/", project: "ATL" }, query: "x", archived: true }))
				.code,
		).toBe("invalid_input");
	});

	it("refuses a write that resolved before it was archived (the write gate reads the registry under the lock)", async () => {
		const t = workspace();
		// Another process archives Atlas between this write's resolution and its lock.
		t.ports.locks.beforeLock = () => {
			const [atlas, ...rest] = t.registry.entries;
			if (atlas !== undefined) t.registry.entries = [{ ...atlas, archived_at: ARCHIVED }, ...rest];
		};
		const refused = await t.api.claimIssue({ scope: { cwd: ATLAS }, ref: "ATL-1", holder: HOLDER });
		expect(error(refused).code).toBe("project.archived");
	});
});

describe("project unregister", () => {
	it("deletes the registry entry and nothing else, and says how to bring it back", async () => {
		const t = workspace();
		const result = value(await t.api.unregisterProject({ cwd: "/", ref: "ATL" }));
		expect(result).toMatchObject({
			project: { uid: ATLAS_UID, key: "ATL", path: ATLAS },
			undo: "shipfr project add /dev/atlas",
		});
		expect(t.registry.entries).toStrictEqual([
			{ uid: RESEARCH_UID, path: RESEARCH, added_at: ADDED },
		]);
		expect(t.content.writes).toBe(0);
		expect(t.ports.events.changes.map((c) => c.kind)).toStrictEqual(["project.unregistered"]);
		expect(value(await t.api.listProjects()).projects.map((p) => p.key)).toStrictEqual(["RES"]);

		// `project add` in its folder brings it back with the same UID, its files as they were.
		const added = value(await t.api.addProject({ cwd: ATLAS }));
		expect(added.project.uid).toBe(ATLAS_UID);
		expect(value(await t.api.listIssues({ scope: { cwd: ATLAS } })).issues).toHaveLength(2);
	});

	it("tells a settled rename's waiting warnings on its answer, so no later start reports them (SHIP-339)", async () => {
		for (const missing of [false, true]) {
			const t = workspace();
			const warning = {
				code: "document.rename_incomplete",
				severity: "warning",
				message: "docs/spec.md still links docs/a.md",
			} as const;
			t.ports.runtime.interrupted({
				projectUid: ATLAS_UID,
				operation: "doc.rename",
				key: null,
				issueUid: null,
				issueId: null,
				file: "docs/a.md",
				expectedRevision: null,
				newRevision: "",
				temps: [],
				planned: { to: "docs/b.md", warnings: [warning] },
				startedAt: "2026-12-07T10:00:00Z",
			});
			// Its folder gone, it is unregistered all the same, and the warnings still told.
			if (missing) t.content.descriptors.delete(ATLAS);
			const done = await t.api.unregisterProject({ cwd: "/", ref: missing ? ATLAS_UID : "ATL" });
			expect(done.ok && done.warnings, missing ? "missing" : "readable").toStrictEqual([warning]);
			expect(await t.ports.runtime.projectsWithOpenWrites()).toStrictEqual([]);
			expect(await settleOnStart(t.ports)).toStrictEqual([]);
		}
	});

	it("lets a start end the waiting warnings of a project no longer registered, and still name its other writes (SHIP-339)", async () => {
		const t = workspace();
		const gone = uid(0x991);
		const other = uid(0x992);
		const entry = (projectUid: string, planned: unknown) =>
			t.ports.runtime.interrupted({
				projectUid,
				operation: "doc.rename",
				key: null,
				issueUid: null,
				issueId: null,
				file: "docs/a.md",
				expectedRevision: null,
				newRevision: "",
				temps: [],
				planned: planned as { to: string },
				startedAt: "2026-12-07T10:00:00Z",
			});
		// Left by a kill between the registry's delete and the answer, or by an earlier build.
		entry(gone, {
			to: "docs/b.md",
			warnings: [{ code: "document.rename_incomplete", severity: "warning", message: "kept" }],
		});
		// A rename left open in a project that isn't registered waits for it to come back.
		entry(other, { to: "docs/b.md" });
		expect(await settleOnStart(t.ports)).toStrictEqual([
			{ kind: "skipped", project: other, uid: other, reason: "not registered" },
		]);
		expect(await t.ports.runtime.projectsWithOpenWrites()).toStrictEqual([other]);
		expect(await settleOnStart(t.ports)).toHaveLength(1);
	});

	it("quotes a path that needs it in the undo", async () => {
		const content = new MemoryContent().descriptor(
			"/dev/my atlas",
			descriptorText(ATLAS_UID, "ATL", "Atlas"),
		);
		const ports = memoryPorts(
			content,
			new MemoryRegistry().with({ uid: ATLAS_UID, path: "/dev/my atlas", added_at: ADDED }),
		);
		const result = value(await createShipfr(ports).unregisterProject({ cwd: "/", ref: "ATL" }));
		expect(result.undo).toBe("shipfr project add '/dev/my atlas'");
	});

	it("is refused while the project has a live claim", async () => {
		const t = workspace();
		value(await t.api.claimIssue({ scope: { cwd: ATLAS }, ref: "ATL-1", holder: HOLDER }));
		expect(error(await t.api.unregisterProject({ cwd: "/", ref: "ATL" })).code).toBe(
			"conflict.claim_held",
		);
		expect(t.registry.entries).toHaveLength(2);
	});

	it("forgets an unavailable project by UID or path, even with claims it can't settle", async () => {
		const t = workspace({ atlasGone: true });
		const result = value(await t.api.unregisterProject({ cwd: "/dev", ref: "atlas" }));
		expect(result).toMatchObject({ project: { uid: ATLAS_UID, state: "missing" } });
		expect(t.registry.entries.map((e) => e.uid)).toStrictEqual([RESEARCH_UID]);
	});
});

describe("an unavailable project (SHIP-108)", () => {
	it("is listed as missing, never left out", async () => {
		const t = workspace({ atlasGone: true });
		const list = value(await t.api.listProjects());
		expect(list.projects.map((p) => [p.uid, p.state, p.issue_count])).toStrictEqual([
			[RESEARCH_UID, "ok", 0],
			[ATLAS_UID, "missing", null],
		]);
	});

	it("is project.unavailable by UID or path, for reads and writes, never an empty list", async () => {
		const t = workspace({ atlasGone: true });
		for (const project of [ATLAS_UID, ATLAS]) {
			const scope = { cwd: "/", project };
			const outcomes: Outcome<unknown>[] = [
				await t.api.listIssues({ scope }),
				await t.api.readyIssues({ scope }),
				await t.api.nextIssue({ scope }),
				await t.api.showIssue({ scope, ref: "ATL-1" }),
				await t.api.createIssue({ scope, title: "New", actor: "ship-cl" }),
				await t.api.listDocs({ scope }),
				await t.api.search({ scope, query: "shared" }),
			];
			for (const outcome of outcomes) {
				expect(error(outcome)).toMatchObject({
					code: "project.unavailable",
					details: { uid: ATLAS_UID, path: ATLAS },
					hint: expect.stringContaining(`shipfr project unregister ${ATLAS_UID}`),
				});
			}
		}
		expect(t.content.writes).toBe(0);
	});

	// SHIP-301 AC-4, decided: the registry records no key (only the descriptor does), so it never knows an unavailable
	// project's key. Naming one by key stays not_found.project with the unavailable projects and the hint, while its
	// UID and path answer project.unavailable.
	it("can't be named by key: not_found.project lists the unavailable projects", async () => {
		const t = workspace({ atlasGone: true });
		expect(t.registry.entries.every((entry) => !("key" in entry))).toBe(true);
		for (const ref of ["ATL", "atl"]) {
			expect(error(await t.api.listIssues({ scope: { cwd: "/", project: ref } }))).toMatchObject({
				code: "not_found.project",
				details: { ref, unavailable: [{ uid: ATLAS_UID, path: ATLAS }] },
				hint: expect.stringContaining(
					"is unavailable, so its key can't be read: name it by its UID or path",
				),
			});
		}
		for (const ref of [ATLAS_UID, ATLAS]) {
			expect(error(await t.api.listIssues({ scope: { cwd: "/", project: ref } }))).toMatchObject({
				code: "project.unavailable",
			});
		}
	});

	it("is listed by a workspace search, with a warning, never searched as empty", async () => {
		const t = workspace({ atlasGone: true });
		const found = await t.api.search({ scope: { cwd: "/" }, query: "shared", all: true });
		expect(found).toMatchObject({
			ok: true,
			value: { unavailable: [{ uid: ATLAS_UID, path: ATLAS }], archived_left_out: 0 },
			warnings: [{ code: "project.unavailable", severity: "warning" }],
		});
	});
});
