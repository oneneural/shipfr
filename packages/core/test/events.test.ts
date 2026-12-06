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
	NEW_UID,
	uid,
} from "./memory-ports.ts";

const ROOT = "/dev/atlas";
const ADDED = "2026-11-01T09:00:00Z";
const ATLAS = descriptorText(ATLAS_UID, "ATL", "Atlas");
const ONE = "ATL-1-one.md";
const scope = { cwd: ROOT };
const project = { uid: ATLAS_UID, key: "ATL", path: ROOT };
const encoder = new TextEncoder();

function atlas(files: Record<string, string> = { [ONE]: issueText(1) }) {
	const content = new MemoryContent().descriptor(ROOT, ATLAS);
	for (const [name, text] of Object.entries(files)) content.issue(ROOT, name, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: ADDED }),
	);
	return { ports, api: createShipfr(ports), events: ports.events };
}

describe("change events", () => {
	it("publishes issue.edited once, under the project lock, with the new revision, the changed fields and the move", async () => {
		const { api, events } = atlas();
		const result = await api.editIssue({
			scope,
			ref: "ATL-1",
			status: "in_progress",
			assignee: "dana",
		});
		if (!result.ok) throw new Error(result.error.message);
		expect(events.changes).toStrictEqual([
			{
				kind: "issue.edited",
				origin: "shipfr",
				project,
				issue: { uid: uid(1), id: "ATL-1", file: ONE, previous_file: null },
				revision: result.value.revision,
				fields: ["status", "assignee"],
				move: { from: "todo", to: "in_progress" },
			},
		]);
		expect(events.publishedWhileLocked).toStrictEqual([true]);
	});

	it("publishes issue.created once, under the project lock, with the file's revision", async () => {
		const { api, events, ports } = atlas();
		const result = await api.createIssue({ scope, title: "Plan the trip" });
		if (!result.ok) throw new Error(result.error.message);
		const bytes = ports.content.issueBytes(ROOT, "ATL-2-plan-the-trip.md");
		expect(events.changes).toStrictEqual([
			{
				kind: "issue.created",
				origin: "shipfr",
				project,
				issue: { uid: NEW_UID, id: "ATL-2", file: "ATL-2-plan-the-trip.md", previous_file: null },
				revision: revisionOf(bytes),
				fields: null,
			},
		]);
		expect(result.value.issue.revision).toBe(revisionOf(bytes));
		expect(events.publishedWhileLocked).toStrictEqual([true]);
	});

	it("names a create's actor in its issue.created, never in the file, and leaves it out of the key's comparison (ADR 0020)", async () => {
		const { api, events, ports } = atlas();
		const input = { scope, title: "Plan the trip", idempotency_key: "web-1" };
		const result = await api.createIssue({ ...input, actor: "dana" });
		if (!result.ok) throw new Error(result.error.message);
		expect(
			events.changes.map((change) => [change.kind, "actor" in change ? change.actor : undefined]),
		).toStrictEqual([["issue.created", "dana"]]);
		const text = new TextDecoder().decode(ports.content.issueBytes(ROOT, "ATL-2-plan-the-trip.md"));
		expect(text).not.toContain("dana");
		// The same key and values from another caller is the same create: no second issue, no second event.
		const again = await api.createIssue({ ...input, actor: "erin" });
		if (!again.ok) throw new Error(again.error.message);
		expect(again.value.issue.id).toBe("ATL-2");
		expect(events.changes).toHaveLength(1);
		const bad = await api.createIssue({ scope, title: "Another", actor: " " });
		expect(bad.ok ? null : bad.error.code).toBe("invalid_input");
	});

	it("publishes project.added for a registered project and for a new one, with the descriptor's revision", async () => {
		const ports = memoryPorts(new MemoryContent().descriptor(ROOT, ATLAS).folder("/dev/new"));
		const api = createShipfr(ports);
		expect((await api.addProject({ cwd: ROOT })).ok).toBe(true);
		expect((await api.addProject({ cwd: "/dev/new", init: { key: "NEW" } })).ok).toBe(true);
		const created = ports.content.descriptors.get("/dev/new") ?? new Uint8Array();
		expect(ports.events.changes).toStrictEqual([
			{
				kind: "project.added",
				origin: "shipfr",
				project,
				issue: null,
				revision: revisionOf(encoder.encode(ATLAS)),
				fields: null,
			},
			{
				kind: "project.added",
				origin: "shipfr",
				project: { uid: NEW_UID, key: "NEW", path: "/dev/new" },
				issue: null,
				revision: revisionOf(created),
				fields: null,
			},
		]);
	});

	it("names createProject's actor in its project.added, never in the descriptor, and checks it (SHIP-299.3)", async () => {
		const ports = memoryPorts();
		const api = createShipfr(ports);
		expect((await api.createProject({ key: "ATL", name: "Atlas", actor: "dana" })).ok).toBe(true);
		const made = ports.content.descriptors.get("/home/dana/ShipFR/atlas") ?? new Uint8Array();
		expect(new TextDecoder().decode(made)).not.toContain('dana"');
		expect(ports.events.changes).toStrictEqual([
			{
				kind: "project.added",
				origin: "shipfr",
				project: { uid: NEW_UID, key: "ATL", path: "/home/dana/ShipFR/atlas" },
				issue: null,
				revision: revisionOf(made),
				fields: null,
				actor: "dana",
			},
		]);
		const bad = await api.createProject({ key: "STU", actor: " " });
		expect(bad.ok ? null : bad.error.code).toBe("invalid_input");
		expect(ports.registry.entries).toHaveLength(1);
	});

	it("publishes project.relocated, under the project lock, with no revision", async () => {
		const ports = memoryPorts(
			new MemoryContent().descriptor("/work/atlas", ATLAS),
			new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: ADDED }),
		);
		expect((await createShipfr(ports).relocateProject({ cwd: "/work/atlas" })).ok).toBe(true);
		expect(ports.events.changes).toStrictEqual([
			{
				kind: "project.relocated",
				origin: "shipfr",
				project: { uid: ATLAS_UID, key: "ATL", path: "/work/atlas" },
				issue: null,
				revision: null,
				fields: null,
			},
		]);
		expect(ports.events.publishedWhileLocked).toStrictEqual([true]);
	});

	it("publishes nothing for a write that failed, was refused or changed nothing", async () => {
		const { api, events, ports } = atlas({
			[ONE]: issueText(1),
			"ATL-2-alias.md": issueText(2, { status: null }, ["s: &s todo", "status: *s"]),
			"ATL-3-newer.md": issueText(3, { schema_version: "2" }),
		});
		const results = [
			await api.editIssue({ scope, ref: "ATL-1", status: "todo" }),
			await api.editIssue({
				scope,
				ref: "ATL-1",
				status: "done",
				expected_revision: "sha256:0123456789ab",
			}),
			await api.editIssue({ scope, ref: "ATL-1", priority: "p0" }),
			await api.editIssue({ scope, ref: "ATL-2", status: "done" }),
			await api.editIssue({ scope, ref: "ATL-3", status: "done" }),
			await api.editIssue({ scope, ref: "ATL-9", status: "done" }),
			await api.createIssue({ scope, title: "" }),
			await api.addProject({ cwd: ROOT }),
			await api.relocateProject({ cwd: ROOT }),
		];
		expect(results.map((r) => (r.ok ? "ok" : r.error.code))).toStrictEqual([
			"ok",
			"conflict.stale_revision",
			"invalid_input",
			"edit.refused",
			"schema.unsupported",
			"not_found.issue",
			"invalid_input",
			"ok",
			"ok",
		]);
		const locked = createShipfr({
			...ports,
			locks: {
				withProjectLock: async () => {
					throw new PortFailure({ code: "store.locked", message: "held" });
				},
			},
		});
		const held = await locked.editIssue({ scope, ref: "ATL-1", status: "done" });
		expect(held.ok || held.error.code).toBe("store.locked");
		expect(events.changes).toStrictEqual([]);
	});

	it("keeps the write and its result when the sink throws", async () => {
		const { ports } = atlas();
		const api = createShipfr({
			...ports,
			events: {
				publish: () => {
					throw new Error("the sink broke");
				},
			},
		});
		const edited = await api.editIssue({ scope, ref: "ATL-1", status: "done" });
		const created = await api.createIssue({ scope, title: "Still written" });
		expect(edited.ok && edited.value.change).toBe("replaced");
		expect(created.ok && created.value.issue.id).toBe("ATL-2");
		const bytes = ports.content.issueBytes(ROOT, ONE);
		expect(new TextDecoder().decode(bytes)).toContain("status: done");
		expect(edited.ok && edited.value.revision).toBe(revisionOf(bytes));
	});

	it("publishes nothing without a sink", async () => {
		const { ports } = atlas();
		const { events: _events, ...withoutSink } = ports;
		const result = await createShipfr(withoutSink).editIssue({
			scope,
			ref: "ATL-1",
			status: "done",
		});
		expect(result.ok).toBe(true);
		expect(ports.events.changes).toStrictEqual([]);
	});
});
