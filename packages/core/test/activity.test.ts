import {
	type Change,
	type RecordChange,
	SIMPLE_WORKFLOW,
	SOFTWARE_WORKFLOW,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	type ActivityQuery,
	type ActivityRead,
	type ActivityRecord,
	type ActivityRecorded,
	type ActivityStore,
	activityOf,
	createActivitySink,
	createShipfr,
	fanOut,
} from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryEvents,
	MemoryRegistry,
	memoryPorts,
	RESEARCH_UID,
	uid,
} from "./memory-ports.ts";

// SHIP-314.3, ADR 0024: every change a write makes is recorded in the activity log, and `listActivity` pages it.

const ROOT = "/dev/atlas";
const OTHER = "/dev/research";
const ADDED = "2026-11-01T09:00:00Z";
const ONE = "ATL-1-one.md";
const AT = new Date("2026-12-06T10:00:00.123Z");
const project = { uid: ATLAS_UID, key: "ATL", path: ROOT };

/** The log in memory: the newest entry has the largest sequence number, as in `activity.sqlite`. */
class MemoryActivity implements ActivityStore {
	readonly rows: (ActivityRecord & { seq: number })[] = [];
	state: ActivityRead | null = null;
	recorded: ActivityRecorded = { kind: "recorded" };

	record(record: ActivityRecord): ActivityRecorded {
		if (this.recorded.kind === "recorded") this.rows.push({ ...record, seq: this.rows.length + 1 });
		return this.recorded;
	}

	async read(query: ActivityQuery): Promise<ActivityRead> {
		if (this.state !== null) return this.state;
		const fold = (name: string | null) => name?.toLowerCase();
		const matching = this.rows
			.filter(
				(row) =>
					query.projects.includes(row.project.uid) &&
					(query.actor === undefined ||
						fold(row.actor) === fold(query.actor) ||
						fold(row.agent) === fold(query.actor)) &&
					(query.kinds === undefined || query.kinds.includes(row.kind)) &&
					(query.before === undefined || row.seq < query.before),
			)
			.reverse();
		return {
			kind: "read",
			records: matching.slice(0, query.limit),
			more: matching.length > query.limit,
		};
	}
}

/** Two registered projects, Atlas with one issue, recording into the log; `more` adds to their content first. */
function workspace(more: (content: MemoryContent) => void = () => undefined) {
	const content = new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"))
		.descriptor(OTHER, descriptorText(RESEARCH_UID, "RES", "Research"));
	content.issue(ROOT, ONE, issueText(1));
	more(content);
	const registry = new MemoryRegistry()
		.with({ uid: ATLAS_UID, path: ROOT, added_at: ADDED })
		.with({ uid: RESEARCH_UID, path: OTHER, added_at: ADDED });
	const activity = new MemoryActivity();
	const events = new MemoryEvents();
	const base = memoryPorts(content, registry, undefined, events);
	const ports = {
		...base,
		activity,
		events: fanOut(createActivitySink(activity, base.clock), events),
	};
	return { api: createShipfr(ports), activity, events, content };
}

function value<T>(outcome: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
	if (!outcome.ok) throw new Error(outcome.error.message);
	return outcome.value;
}

const edited = (fields: RecordChange["fields"]) =>
	({
		kind: "issue.edited",
		origin: "shipfr",
		project,
		issue: { uid: uid(1), id: "ATL-1", file: ONE, previous_file: null },
		revision: "sha256:abc",
		fields,
	}) as const;

describe("activityOf", () => {
	it("records an edit with its fields, its actor and agent, at the second it happened", () => {
		expect(
			activityOf({ ...edited(["title", "labels"]), actor: "dana", agent: "ship-cl" }, AT),
		).toStrictEqual({
			at: "2026-12-06T10:00:00Z",
			origin: "shipfr",
			project: { uid: ATLAS_UID, key: "ATL" },
			actor: "dana",
			via: null,
			document: null,
			comment: null,
			review: null,
			evidence: null,
			execution: null,
			git_link: null,
			fields: ["title", "labels"],
			move: null,
			allow_secret: false,
			kind: "issue.edited",
			agent: "ship-cl",
			issue: { uid: uid(1), id: "ATL-1", file: ONE },
		});
	});

	it("records where an edit was made, when its write said (SHIP-427)", () => {
		expect(activityOf({ ...edited(["body"]), actor: "dana", via: "web" }, AT)).toMatchObject({
			actor: "dana",
			via: "web",
		});
	});

	it("records that a write added a secret because it said allow_secret (ADR 0033)", () => {
		expect(activityOf({ ...edited(["body"]), allow_secret: true }, AT)?.allow_secret).toBe(true);
		expect(activityOf(edited(["body"]), AT)?.allow_secret).toBe(false);
	});

	it("makes an edit that changed the status a move, with where from and to", () => {
		const record = activityOf(
			{ ...edited(["status", "priority"]), move: { from: "todo", to: "in_progress" } },
			AT,
		);
		expect(record?.kind).toBe("issue.moved");
		expect(record?.move).toStrictEqual({ from: "todo", to: "in_progress", override: null });
		expect(record?.fields).toStrictEqual(["status", "priority"]);
	});

	it("records a move made by override with its reason and its review (SHIP-329.5)", () => {
		const record = activityOf(
			{
				...edited(["status"]),
				move: { from: "review", to: "done" },
				override: {
					reason: "Checked by hand.",
					actor: "dana",
					refused: [{ code: "acceptance_criteria", message: "AC-2 is not checked" }],
					review: "ATL-1-r3",
				},
				review: {
					uid: uid(9),
					id: "ATL-1-r3",
					file: ".shipfr/reviews/ATL-1-r3.md",
					decision: "override",
					revision: `sha256:${"a".repeat(64)}`,
				},
			},
			AT,
		);
		expect(record?.kind).toBe("issue.moved");
		expect(record?.move).toStrictEqual({
			from: "review",
			to: "done",
			override: { reason: "Checked by hand.", review: "ATL-1-r3" },
		});
		expect(record?.review).toStrictEqual({ id: "ATL-1-r3", decision: "override" });
	});

	it("names the claim changes plainly and leaves out renewals, progress, relocations and unregistrations", () => {
		const claim = (kind: Change["kind"]): Change =>
			({ ...edited(null), kind, revision: null, actor: "ship-cl" }) as Change;
		expect(activityOf(claim("issue.claimed"), AT)?.kind).toBe("issue.claimed");
		expect(activityOf(claim("issue.claim_released"), AT)?.kind).toBe("issue.released");
		expect(activityOf(claim("issue.claim_revoked"), AT)?.kind).toBe("issue.revoked");
		for (const kind of [
			"issue.claim_renewed",
			"execution.updated",
			"project.relocated",
			"project.unregistered",
		] as const) {
			expect(activityOf(claim(kind), AT)).toBeNull();
		}
	});

	it("records a document saved, with who saved it, and a file changed outside ShipFR without anyone", () => {
		expect(
			activityOf(
				{
					kind: "document.changed",
					origin: "shipfr",
					project,
					issue: null,
					document: { path: "docs/a.md", mount: "docs", previous_path: null },
					revision: "sha256:abc",
					fields: null,
					actor: "dana",
				},
				AT,
			),
		).toMatchObject({
			kind: "document.saved",
			actor: "dana",
			issue: null,
			document: { path: "docs/a.md", mount: "docs", previous_path: null },
		});
		expect(activityOf({ ...edited(null), origin: "external" }, AT)).toMatchObject({
			kind: "issue.edited",
			origin: "external",
			actor: null,
			fields: null,
		});
	});

	it("keeps the comment and the execution an entry is about", () => {
		expect(
			activityOf(
				{
					...edited(null),
					kind: "execution.ended",
					execution: { uid: uid(9), id: "ATL-1-e1", file: "x", outcome: "submitted" },
				},
				AT,
			)?.execution,
		).toStrictEqual({ id: "ATL-1-e1", outcome: "submitted" });
		expect(
			activityOf(
				{
					...edited(null),
					kind: "comment.added",
					comment: { uid: uid(8), id: "ATL-1-c1", file: "c" },
				},
				AT,
			)?.comment,
		).toStrictEqual({ id: "ATL-1-c1" });
	});
});

describe("the recording sink", () => {
	it("never throws into a write, and tells the others when one sink fails", () => {
		const throwing: ActivityStore = {
			record: () => {
				throw new Error("disk on fire");
			},
			read: async () => ({ kind: "missing" }),
		};
		const events = new MemoryEvents();
		const sink = fanOut(createActivitySink(throwing, { now: () => AT }), events);
		expect(() => sink.publish(edited(["title"]))).not.toThrow();
		expect(events.changes).toHaveLength(1);
	});

	it("passes a skipped entry on, for the service log", () => {
		const skipped: string[] = [];
		const store: ActivityStore = {
			record: () => ({ kind: "skipped", reason: "damaged", message: "it is damaged" }),
			read: async () => ({ kind: "missing" }),
		};
		createActivitySink(store, { now: () => AT }, (s) => skipped.push(s.reason)).publish(
			edited(["title"]),
		);
		expect(skipped).toStrictEqual(["damaged"]);
	});
});

describe("listActivity", () => {
	it("lists a project's writes newest first, with who, what and the issue's title now", async () => {
		const { api } = workspace();
		value(
			await api.editIssue({ scope: { cwd: ROOT }, ref: "ATL-1", title: "Renamed", actor: "dana" }),
		);
		value(
			await api.editIssue({
				scope: { cwd: ROOT },
				ref: "ATL-1",
				status: "in_progress",
				actor: "dana",
			}),
		);
		value(await api.createIssue({ scope: { cwd: ROOT }, title: "Second", actor: "ship-cl" }));
		const list = value(await api.listActivity({ scope: { cwd: ROOT } }));
		expect(list.scope).toBe("project");
		expect(list.project?.key).toBe("ATL");
		expect(list.retention).toStrictEqual({
			days: 90,
			entries: 100_000,
			recording: true,
			kinds: null,
		});
		expect(
			list.entries.map((entry) => [entry.kind, entry.actor, entry.issue?.id, entry.issue?.title]),
		).toStrictEqual([
			["issue.created", "ship-cl", "ATL-2", "Second"],
			["issue.moved", "dana", "ATL-1", "Renamed"],
			["issue.edited", "dana", "ATL-1", "Renamed"],
		]);
		expect(list.entries[1]?.move).toStrictEqual({
			from: "todo",
			to: "in_progress",
			override: null,
		});
		// The project's workflow states, so a client names the move "from To Do to In Progress" (SHIP-314.4).
		expect(list.workflow_states).toStrictEqual({ [ATLAS_UID]: SIMPLE_WORKFLOW.states });
		expect(list.next_cursor).toBeNull();
	});

	it("pages by cursor and filters by actor (any case, or the agent profile) and kind", async () => {
		const { api } = workspace();
		for (const title of ["a", "b", "c"]) {
			value(await api.editIssue({ scope: { cwd: ROOT }, ref: "ATL-1", title, actor: "dana" }));
		}
		value(await api.createIssue({ scope: { cwd: ROOT }, title: "By an agent", actor: "ship-cl" }));
		const first = value(await api.listActivity({ scope: { cwd: ROOT }, limit: 2 }));
		expect(first.entries).toHaveLength(2);
		expect(first.next_cursor).toBe(first.entries[1]?.cursor);
		const second = value(
			await api.listActivity({ scope: { cwd: ROOT }, limit: 2, cursor: first.next_cursor ?? "" }),
		);
		expect(second.entries.map((entry) => entry.cursor)).toStrictEqual(["2", "1"]);
		expect(second.next_cursor).toBeNull();
		const dana = value(await api.listActivity({ scope: { cwd: ROOT }, actor: "DANA" }));
		expect(dana.entries.every((entry) => entry.actor === "dana")).toBe(true);
		expect(dana.entries).toHaveLength(3);
		const created = value(
			await api.listActivity({ scope: { cwd: ROOT }, kind: ["issue.created"] }),
		);
		expect(created.entries.map((entry) => entry.actor)).toStrictEqual(["ship-cl"]);
	});

	it("lists every project's activity with all, or from a folder in no project, and names the projects", async () => {
		const { api } = workspace();
		value(await api.createIssue({ scope: { cwd: OTHER }, title: "Elsewhere", actor: "dana" }));
		value(await api.createIssue({ scope: { cwd: ROOT }, title: "Here", actor: "dana" }));
		const all = value(await api.listActivity({ scope: { cwd: ROOT }, all: true }));
		expect(all.scope).toBe("workspace");
		expect(all.project).toBeNull();
		expect(all.projects.map((each) => each.key)).toStrictEqual(["ATL", "RES"]);
		expect(all.entries.map((entry) => entry.project.key)).toStrictEqual(["ATL", "RES"]);
		expect(Object.keys(all.workflow_states)).toStrictEqual([ATLAS_UID, RESEARCH_UID]);
		const outside = value(await api.listActivity({ scope: { cwd: "/elsewhere" } }));
		expect(outside.scope).toBe("workspace");
		expect(outside.entries).toHaveLength(2);
		const one = value(await api.listActivity({ scope: { cwd: "/elsewhere", project: "RES" } }));
		expect(one.entries.map((entry) => entry.issue?.title)).toStrictEqual(["Elsewhere"]);
	});

	it("refuses a bad filter before reading anything", async () => {
		const { api } = workspace();
		const refused = async (input: object, field: string) => {
			const outcome = await api.listActivity({ scope: { cwd: ROOT }, ...input });
			expect(outcome.ok ? null : [outcome.error.code, outcome.error.details?.field]).toStrictEqual([
				"invalid_input",
				field,
			]);
		};
		await refused({ limit: 0 }, "limit");
		await refused({ limit: 201 }, "limit");
		await refused({ cursor: "abc" }, "cursor");
		await refused({ cursor: "01" }, "cursor");
		await refused({ kind: [] }, "kind");
		await refused({ kind: ["issue.renewed"] }, "kind");
		await refused({ actor: " " }, "actor");
		await refused({ all: true, scope: { cwd: ROOT, project: "ATL" } }, "all");
		const unknown = await api.listActivity({ scope: { cwd: ROOT, project: "NOPE" } });
		expect(unknown.ok).toBe(false);
	});

	it("answers an empty page for a log not made yet, and warns when it can't be read", async () => {
		const { api, activity } = workspace();
		activity.state = { kind: "missing" };
		const missing = await api.listActivity({ scope: { cwd: ROOT } });
		expect(missing.ok && missing.value.entries).toStrictEqual([]);
		expect(missing.ok && missing.warnings).toStrictEqual([]);
		activity.state = { kind: "unavailable", message: "/data/activity.sqlite is damaged." };
		const damaged = await api.listActivity({ scope: { cwd: ROOT } });
		expect(damaged.ok && damaged.value.entries).toStrictEqual([]);
		expect(damaged.ok && damaged.warnings.map((warning) => warning.code)).toStrictEqual([
			"activity.unavailable",
		]);
	});

	it("keeps writing when the log skips an entry", async () => {
		const { api, activity } = workspace();
		activity.recorded = { kind: "skipped", reason: "damaged", message: "damaged" };
		value(await api.editIssue({ scope: { cwd: ROOT }, ref: "ATL-1", title: "Still saved" }));
		const shown = value(await api.showIssue({ scope: { cwd: ROOT }, ref: "ATL-1" }));
		expect(shown.issue.title).toBe("Still saved");
		expect(activity.rows).toStrictEqual([]);
	});

	it("names the saver of a document, and keeps the actor out of a keyed write's comparison", async () => {
		const content = new MemoryContent().descriptor(
			ROOT,
			descriptorText(ATLAS_UID, "ATL", "Atlas", [
				"documentation:",
				"  - key: docs",
				"    path: docs",
			]),
		);
		content.folder(`${ROOT}/docs`);
		const activity = new MemoryActivity();
		const base = memoryPorts(
			content,
			new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: ADDED }),
		);
		const api = createShipfr({
			...base,
			activity,
			events: fanOut(createActivitySink(activity, base.clock), base.events),
		});
		const key = "0b5c2f4e-7a1d-4c3b-9e8f-112233445566";
		const made = value(
			await api.createDoc({
				scope: { cwd: ROOT },
				path: "docs/a.md",
				body: "A\n",
				actor: "dana",
				idempotency_key: key,
			}),
		);
		// The same key and request by someone else answers the first result: who asks is not what is asked.
		const again = await api.createDoc({
			scope: { cwd: ROOT },
			path: "docs/a.md",
			body: "A\n",
			actor: "ship-cl",
			idempotency_key: key,
		});
		expect(again.ok && again.value.document.revision).toBe(made.document.revision);
		value(
			await api.updateDoc({
				scope: { cwd: ROOT },
				path: "docs/a.md",
				expected_revision: made.document.revision,
				body: "B\n",
				actor: "ship-cl",
			}),
		);
		expect(activity.rows.map((row) => [row.kind, row.actor, row.document?.path])).toStrictEqual([
			["document.saved", "dana", "docs/a.md"],
			["document.saved", "ship-cl", "docs/a.md"],
		]);
		expect((await api.createDoc({ scope: { cwd: ROOT }, path: "docs/b.md", actor: "" })).ok).toBe(
			false,
		);
	});
});

describe("project writes name who made them (SHIP-314.4)", () => {
	const NEW = "/dev/new";
	const NEW_UID = uid(90);

	it("records the actor of an add, a mount and unmount, a milestone and a workflow switch", async () => {
		const t = workspace((c) => {
			c.descriptor(NEW, descriptorText(NEW_UID, "NEW", "New"));
			c.folder(`${ROOT}/docs`);
		});
		value(await t.api.addProject({ cwd: NEW, actor: "dana" }));
		value(await t.api.mountDocs({ scope: { cwd: ROOT }, path: "docs", actor: "ship-cl" }));
		value(await t.api.unmountDocs({ scope: { cwd: ROOT }, key: "docs", actor: "ship-cl" }));
		const milestone = value(
			await t.api.createMilestone({ scope: { cwd: ROOT }, title: "Beta", actor: "dana" }),
		);
		value(
			await t.api.editMilestone({
				scope: { cwd: ROOT },
				ref: "m-1",
				expected_revision: milestone.milestone.revision ?? "",
				status: "done",
				actor: "dana",
			}),
		);
		// A page with no entries reads no workflow.
		const none = value(await t.api.listActivity({ scope: { cwd: ROOT }, kind: ["issue.moved"] }));
		expect(none.workflow_states).toStrictEqual({});
		value(
			await t.api.useWorkflow({
				scope: { cwd: ROOT },
				workflow: "software",
				map: { todo: "ready" },
				actor: "dana",
			}),
		);
		expect(
			t.activity.rows.map((row) => [row.kind, row.project.key, row.actor, row.fields]),
		).toStrictEqual([
			["project.added", "NEW", "dana", null],
			["project.edited", "ATL", "ship-cl", ["documentation"]],
			["project.edited", "ATL", "ship-cl", ["documentation"]],
			["project.edited", "ATL", "dana", ["milestones"]],
			["project.edited", "ATL", "dana", ["milestones"]],
			["issue.moved", "ATL", "dana", ["status"]],
			["project.edited", "ATL", "dana", ["workflow"]],
		]);
		const moved = value(await t.api.listActivity({ scope: { cwd: ROOT }, kind: ["issue.moved"] }));
		expect(moved.entries[0]?.move).toStrictEqual({ from: "todo", to: "ready", override: null });
		expect(moved.workflow_states).toStrictEqual({ [ATLAS_UID]: SOFTWARE_WORKFLOW.states });
	});

	it("names who relocated a project in its change event, and names no one when the write names no one", async () => {
		const t = workspace((c) => c.descriptor(NEW, descriptorText(NEW_UID, "NEW", "New")));
		value(await t.api.addProject({ cwd: NEW }));
		t.content.descriptors.delete(NEW);
		t.content.descriptor("/dev/moved", descriptorText(NEW_UID, "NEW", "New"));
		value(await t.api.relocateProject({ cwd: "/dev/moved", actor: "dana" }));
		expect(
			t.events.changes
				.filter((change) => change.project.uid === NEW_UID)
				.map((change) => [change.kind, change.actor]),
		).toStrictEqual([
			["project.added", undefined],
			["project.relocated", "dana"],
		]);
	});

	it("refuses a bad actor before writing, and keeps the actor out of a keyed write's comparison", async () => {
		const t = workspace((c) => {
			c.descriptor(NEW, descriptorText(NEW_UID, "NEW", "New"));
			c.folder(`${ROOT}/docs`);
		});
		const bad = await t.api.addProject({ cwd: NEW, actor: " " });
		expect(bad.ok ? null : [bad.error.code, bad.error.details?.field]).toStrictEqual([
			"invalid_input",
			"actor",
		]);
		expect(t.activity.rows).toStrictEqual([]);
		const key = "0b5c2f4e-7a1d-4c3b-9e8f-112233445566";
		const mounted = value(
			await t.api.mountDocs({
				scope: { cwd: ROOT },
				path: "docs",
				idempotency_key: key,
				actor: "dana",
			}),
		);
		const again = await t.api.mountDocs({
			scope: { cwd: ROOT },
			path: "docs",
			idempotency_key: key,
			actor: "ship-cl",
		});
		expect(again.ok && again.value.revision).toBe(mounted.revision);
		expect(t.activity.rows.map((row) => row.actor)).toStrictEqual(["dana"]);
	});
});
