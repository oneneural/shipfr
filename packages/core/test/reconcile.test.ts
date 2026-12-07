import type { Change, RecordChange } from "@shipfr/contracts";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createReconciler, createShipfr, PortFailure, type ProjectLocks } from "../src/index.ts";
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

// SHIP-11.3: the reconciler finds changes made to a project's files outside ShipFR, and never reports the service's
// own writes a second time.

const ROOT = "/dev/atlas";
const MOVED = "/dev/atlas-moved";
const ENTRY = { uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" };
const ATLAS = descriptorText(ATLAS_UID, "ATL", "Atlas");
const encoder = new TextEncoder();
const rev = (text: string): string => revisionOf(encoder.encode(text));
const project = { uid: ATLAS_UID, key: "ATL", path: ROOT };
/** A workflow file with the simple preset's first state under another label. */
const flow = (label: string): string =>
	`---\nschema_version: 1\nname: "Flow"\nstates:\n  - slug: todo\n    label: "${label}"\n    category: unstarted\n    next: [done]\n  - slug: done\n    label: "Done"\n    category: done\n    next: [todo]\n---\n`;

/** A milestone file as a person writes it (ADR 0017). */
const milestone = (id: string, title: string): string =>
	`---\nschema_version: 1\nuid: "${uid(Number(id.slice(2)) + 900)}"\nid: "${id}"\nproject_uid: "${ATLAS_UID}"\ntitle: "${title}"\nstatus: open\n---\n`;

/** An epic file as a person writes it (ADR 0031). */
const epic = (id: string, title: string): string =>
	`---\nschema_version: 1\nuid: "${uid(Number(id.slice(5)) + 950)}"\nid: "${id}"\nproject_uid: "${ATLAS_UID}"\ntitle: "${title}"\nstatus: open\n---\n`;

function setup(files: Record<string, string> = { "ATL-1-one.md": issueText(1) }) {
	const content = new MemoryContent().descriptor(ROOT, ATLAS);
	for (const [name, text] of Object.entries(files)) content.issue(ROOT, name, text);
	const ports = memoryPorts(content, new MemoryRegistry().with(ENTRY));
	const reconciler = createReconciler(ports);
	const api = createShipfr({ ...ports, events: reconciler.sink });
	const changes = ports.events.changes;
	const external = (): Change[] => changes.filter((c) => c.origin === "external");
	return { content, ports, reconciler, api, changes, external };
}

const issue = (
	kind: RecordChange["kind"],
	file: string,
	n: number | null,
	revision: string | null,
	previous: string | null = null,
): Change => ({
	kind,
	origin: "external",
	project,
	issue: {
		uid: n === null ? null : uid(n),
		id: n === null ? null : `ATL-${n}`,
		file,
		previous_file: previous,
	},
	revision,
	fields: null,
});

describe("the reconciler", () => {
	it("publishes nothing for the baseline, and nothing again while the files stay as they are", async () => {
		const { reconciler, changes } = setup();
		expect(await reconciler.reconcile(ENTRY, "all")).toStrictEqual({
			kind: "reconciled",
			published: 0,
		});
		expect(await reconciler.reconcile(ENTRY, "all")).toStrictEqual({
			kind: "reconciled",
			published: 0,
		});
		expect(await reconciler.reconcile(ENTRY, ["ATL-1-one.md"])).toMatchObject({ published: 0 });
		expect(changes).toStrictEqual([]);
	});

	it("publishes one external change for an added, an edited and a deleted file, in file-name order", async () => {
		const { content, reconciler, external } = setup({
			"ATL-1-one.md": issueText(1),
			"ATL-2-two.md": issueText(2),
		});
		await reconciler.reconcile(ENTRY, "all");
		const edited = issueText(1, { title: '"Edited in an editor"' });
		content.issue(ROOT, "ATL-1-one.md", edited);
		content.issue(ROOT, "ATL-3-three.md", issueText(3));
		content.issues.get(ROOT)?.delete("ATL-2-two.md");
		expect(await reconciler.reconcile(ENTRY, ["ATL-1-one.md"])).toMatchObject({ published: 3 });
		expect(external()).toStrictEqual([
			issue("issue.edited", "ATL-1-one.md", 1, rev(edited)),
			issue("issue.deleted", "ATL-2-two.md", 2, null),
			issue("issue.created", "ATL-3-three.md", 3, rev(issueText(3))),
		]);
	});

	it("reports a rename of a file with the same uid as one issue.renamed", async () => {
		const { content, reconciler, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		content.issues.get(ROOT)?.delete("ATL-1-one.md");
		content.issue(ROOT, "ATL-1-renamed.md", issueText(1));
		await reconciler.reconcile(ENTRY, ["ATL-1-one.md", "ATL-1-renamed.md"]);
		expect(external()).toStrictEqual([
			issue("issue.renamed", "ATL-1-renamed.md", 1, rev(issueText(1)), "ATL-1-one.md"),
		]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toHaveLength(1);
	});

	it("reports a rename of a file without a uid as a delete and a create", async () => {
		const noUid = issueText(1, { uid: null, id: null });
		const { content, reconciler, external } = setup({ "notes.md": noUid });
		await reconciler.reconcile(ENTRY, "all");
		content.issues.get(ROOT)?.delete("notes.md");
		content.issue(ROOT, "notes-2.md", noUid);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([
			issue("issue.created", "notes-2.md", null, rev(noUid)),
			issue("issue.deleted", "notes.md", null, null),
		]);
	});

	it("finds changes no hint named when asked for everything, and only reads the hinted names otherwise", async () => {
		const { content, reconciler, external } = setup({
			"ATL-1-one.md": issueText(1),
			"ATL-2-two.md": issueText(2),
		});
		await reconciler.reconcile(ENTRY, "all");
		const edited = issueText(2, { status: "done" });
		content.issue(ROOT, "ATL-2-two.md", edited);
		await reconciler.reconcile(ENTRY, ["ATL-1-one.md"]);
		expect(external()).toStrictEqual([]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([issue("issue.edited", "ATL-2-two.md", 2, rev(edited))]);
	});

	it("publishes nothing for a hinted file whose bytes are unchanged", async () => {
		const { content, reconciler, changes } = setup();
		await reconciler.reconcile(ENTRY, "all");
		content.issue(ROOT, "ATL-1-one.md", issueText(1));
		await reconciler.reconcile(ENTRY, ["ATL-1-one.md", "ATL-9-never.md"]);
		expect(changes).toStrictEqual([]);
	});

	it("reports an edited descriptor as project.edited, before the issue changes", async () => {
		const { content, reconciler, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		const renamed = descriptorText(ATLAS_UID, "ATL", "Atlas, renamed");
		content.descriptor(ROOT, renamed);
		content.issue(ROOT, "ATL-0-zero.md", issueText(2));
		await reconciler.reconcile(ENTRY, []);
		expect(external()).toStrictEqual([
			{
				kind: "project.edited",
				origin: "external",
				project,
				issue: null,
				revision: rev(renamed),
				fields: null,
			},
			issue("issue.created", "ATL-0-zero.md", 2, rev(issueText(2))),
		]);
	});

	it("reports an outside change to the workflow file the descriptor names as project.edited with fields workflow (SHIP-272)", async () => {
		const { content, reconciler, external } = setup();
		const descriptor = descriptorText(ATLAS_UID, "ATL", "Atlas", ["workflow: flow.md"]);
		content.descriptor(ROOT, descriptor).workflow(ROOT, "flow.md", flow("To do"));
		await reconciler.reconcile(ENTRY, "all");
		const workflowChange = {
			kind: "project.edited",
			origin: "external",
			project,
			issue: null,
			revision: rev(descriptor),
			fields: ["workflow"],
		};

		// Another file in the folder isn't the project's workflow: nothing to say.
		content.workflow(ROOT, "other.md", flow("Other"));
		await reconciler.reconcile(ENTRY, []);
		expect(external()).toStrictEqual([]);

		content.workflow(ROOT, "flow.md", flow("Next up"));
		await reconciler.reconcile(ENTRY, []);
		expect(external()).toStrictEqual([workflowChange]);
		// Once.
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toHaveLength(1);

		// Gone: the workflow is invalid now, which changes the project's states too.
		content.workflows.get(ROOT)?.delete("flow.md");
		await reconciler.reconcile(ENTRY, []);
		expect(external()).toStrictEqual([workflowChange, workflowChange]);
	});

	it("never reports the service's own workflow use again, and still reports the file's next change (SHIP-272)", async () => {
		const { api, content, reconciler, changes, external } = setup();
		content.workflow(ROOT, "flow.md", flow("To do"));
		await reconciler.reconcile(ENTRY, "all");
		const used = await api.useWorkflow({ scope: { cwd: ROOT }, workflow: "flow.md" });
		expect(used.ok).toBe(true);
		await reconciler.reconcile(ENTRY, []);
		expect(external()).toStrictEqual([]);
		expect(changes.map((c) => [c.kind, c.origin, c.fields])).toStrictEqual([
			["project.edited", "shipfr", ["workflow"]],
		]);
		content.workflow(ROOT, "flow.md", flow("Next up"));
		await reconciler.reconcile(ENTRY, []);
		expect(external().map((c) => [c.kind, c.fields])).toStrictEqual([
			["project.edited", ["workflow"]],
		]);
	});

	it("reports an outside change to a milestone file as project.edited with fields milestones, once (SHIP-282.11)", async () => {
		const { content, reconciler, external } = setup();
		content.milestone(ROOT, "m-1-one.md", milestone("m-1", "Email sign-in"));
		await reconciler.reconcile(ENTRY, "all");
		const milestonesChange = {
			kind: "project.edited",
			origin: "external",
			project,
			issue: null,
			revision: rev(ATLAS),
			fields: ["milestones"],
		};
		content.milestone(ROOT, "m-1-one.md", milestone("m-1", "Email sign-in, renamed"));
		await reconciler.reconcile(ENTRY, []);
		expect(external()).toStrictEqual([milestonesChange]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toHaveLength(1);
		// A new file, then a deleted one.
		content.milestone(ROOT, "m-2-two.md", milestone("m-2", "Billing"));
		await reconciler.reconcile(ENTRY, []);
		content.milestones.get(ROOT)?.delete("m-1-one.md");
		await reconciler.reconcile(ENTRY, []);
		expect(external()).toStrictEqual([milestonesChange, milestonesChange, milestonesChange]);
	});

	it("never reports the service's own milestone writes again, and still reports the next outside change (SHIP-282.11)", async () => {
		const { api, content, reconciler, changes, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		const created = await api.createMilestone({ scope: { cwd: ROOT }, title: "Email sign-in" });
		expect(created.ok).toBe(true);
		await reconciler.reconcile(ENTRY, []);
		const edited = await api.editMilestone({ scope: { cwd: ROOT }, ref: "m-1", status: "done" });
		expect(edited.ok).toBe(true);
		// Unchanged: nothing written, nothing said.
		await api.editMilestone({ scope: { cwd: ROOT }, ref: "m-1", status: "done" });
		await reconciler.reconcile(ENTRY, []);
		expect(external()).toStrictEqual([]);
		expect(changes.map((c) => [c.kind, c.origin, c.revision, c.fields])).toStrictEqual([
			["project.edited", "shipfr", rev(ATLAS), ["milestones"]],
			["project.edited", "shipfr", rev(ATLAS), ["milestones"]],
		]);
		const [name] = [...(content.milestones.get(ROOT)?.keys() ?? [])];
		content.milestone(ROOT, name ?? "", milestone("m-1", "Changed in an editor"));
		await reconciler.reconcile(ENTRY, []);
		expect(external().map((c) => [c.kind, c.fields])).toStrictEqual([
			["project.edited", ["milestones"]],
		]);
	});

	it("reports an outside change to an epic file as project.edited with fields epics, and never the service's own epic writes (ADR 0031)", async () => {
		const { api, content, reconciler, changes, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		const created = await api.createEpic({ scope: { cwd: ROOT }, title: "Sign in" });
		expect(created.ok).toBe(true);
		await reconciler.reconcile(ENTRY, []);
		const edited = await api.editEpic({ scope: { cwd: ROOT }, ref: "epic-1", status: "done" });
		expect(edited.ok).toBe(true);
		await reconciler.reconcile(ENTRY, []);
		expect(external()).toStrictEqual([]);
		expect(changes.map((c) => [c.kind, c.origin, c.fields])).toStrictEqual([
			["project.edited", "shipfr", ["epics"]],
			["project.edited", "shipfr", ["epics"]],
		]);
		const [name] = [...(content.epics.get(ROOT)?.keys() ?? [])];
		content.epic(ROOT, name ?? "", epic("epic-1", "Changed in an editor"));
		await reconciler.reconcile(ENTRY, []);
		content.epic(ROOT, "epic-2-two.md", epic("epic-2", "Billing"));
		await reconciler.reconcile(ENTRY, "all");
		expect(external().map((c) => [c.kind, c.origin, c.issue, c.fields])).toStrictEqual([
			["project.edited", "external", null, ["epics"]],
			["project.edited", "external", null, ["epics"]],
		]);
	});

	it("takes a Backlog.md import's files as seen from its one change, and still reports the next outside change (SHIP-282.10)", async () => {
		const { content, reconciler, changes, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		// What the import writes under the lock: the descriptor, the workflow, milestones and many issues.
		const descriptor = `${ATLAS}\n`;
		content.descriptor(ROOT, descriptor);
		content.workflow(ROOT, "atl.md", flow("Backlog"));
		content.milestone(ROOT, "m-0-first.md", milestone("m-0", "First"));
		for (let n = 2; n <= 40; n++) content.issue(ROOT, `ATL-${n}-imported.md`, issueText(n));
		reconciler.sink.publish({
			kind: "project.edited",
			origin: "shipfr",
			project,
			issue: null,
			revision: rev(descriptor),
			fields: ["import"],
		});
		// The watcher's events for those files come after it: nothing more is said.
		await reconciler.reconcile(ENTRY, ["ATL-2-imported.md", "ATL-3-imported.md"]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([]);
		expect(changes.map((c) => [c.kind, c.origin, c.fields])).toStrictEqual([
			["project.edited", "shipfr", ["import"]],
		]);
		content.issue(ROOT, "ATL-7-imported.md", issueText(7, { status: "done" }));
		await reconciler.reconcile(ENTRY, ["ATL-7-imported.md"]);
		expect(external()).toStrictEqual([
			issue("issue.edited", "ATL-7-imported.md", 7, expect.any(String) as unknown as string),
		]);
	});

	it("still reports an outside descriptor edit that came before the service's own milestone write (SHIP-282.11)", async () => {
		const { api, content, reconciler, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		const renamed = descriptorText(ATLAS_UID, "ATL", "Atlas, renamed");
		content.descriptor(ROOT, renamed);
		expect((await api.createMilestone({ scope: { cwd: ROOT }, title: "One" })).ok).toBe(true);
		await reconciler.reconcile(ENTRY, []);
		expect(external().map((c) => [c.kind, c.revision, c.fields])).toStrictEqual([
			["project.edited", rev(renamed), null],
		]);
	});

	it("reports a gone descriptor once, holds the issues back, and compares them when the project is back", async () => {
		const { content, reconciler, external } = setup({
			"ATL-1-one.md": issueText(1),
			"ATL-2-two.md": issueText(2),
		});
		await reconciler.reconcile(ENTRY, "all");
		const issues = content.issues.get(ROOT);
		content.descriptors.delete(ROOT);
		content.issues.delete(ROOT);
		await reconciler.reconcile(ENTRY, "all");
		await reconciler.reconcile(ENTRY, "all");
		const gone: Change = {
			kind: "project.edited",
			origin: "external",
			project,
			issue: null,
			revision: null,
			fields: null,
		};
		expect(external()).toStrictEqual([gone]);

		content.descriptor(ROOT, ATLAS);
		if (issues !== undefined) content.issues.set(ROOT, issues);
		content.issues.get(ROOT)?.delete("ATL-2-two.md");
		await reconciler.reconcile(ENTRY, []);
		expect(external()).toStrictEqual([
			gone,
			{ ...gone, revision: rev(ATLAS) },
			issue("issue.deleted", "ATL-2-two.md", 2, null),
		]);
	});

	it("compares a relocated project's files at the new path with what it saw at the old one", async () => {
		const { content, reconciler, external } = setup({
			"ATL-1-one.md": issueText(1),
			"ATL-2-two.md": issueText(2),
		});
		await reconciler.reconcile(ENTRY, "all");
		content.descriptor(MOVED, ATLAS);
		content.issue(MOVED, "ATL-1-one.md", issueText(1));
		content.issue(MOVED, "ATL-2-two.md", issueText(2));
		const moved = { ...ENTRY, path: MOVED };
		await reconciler.reconcile(moved, "all");
		expect(external()).toStrictEqual([]);
		const edited = issueText(2, { status: "review" });
		content.issue(MOVED, "ATL-2-two.md", edited);
		await reconciler.reconcile(moved, "all");
		expect(external()).toStrictEqual([
			{
				...issue("issue.edited", "ATL-2-two.md", 2, rev(edited)),
				project: { ...project, path: MOVED },
			},
		]);
	});

	it("a project missing at its baseline gives project.edited when it appears, and its files become the baseline", async () => {
		const content = new MemoryContent();
		const ports = memoryPorts(content, new MemoryRegistry().with(ENTRY));
		const reconciler = createReconciler(ports);
		await reconciler.reconcile(ENTRY, "all");
		content.descriptor(ROOT, ATLAS).issue(ROOT, "ATL-1-one.md", issueText(1));
		await reconciler.reconcile(ENTRY, ["ATL-1-one.md"]);
		expect(ports.events.changes.map((c) => [c.kind, c.revision])).toStrictEqual([
			["project.edited", rev(ATLAS)],
		]);
		await reconciler.reconcile(ENTRY, "all");
		expect(ports.events.changes).toHaveLength(1);
	});

	it("never reports the service's own creates and edits again", async () => {
		const { api, reconciler, changes, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		const created = await api.createIssue({ scope: { cwd: ROOT }, title: "Pack the bags" });
		const edited = await api.editIssue({ scope: { cwd: ROOT }, ref: "ATL-1", status: "done" });
		expect(created.ok && edited.ok).toBe(true);
		await reconciler.reconcile(ENTRY, ["ATL-1-one.md", "ATL-2-pack-the-bags.md"]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([]);
		expect(changes.map((c) => [c.kind, c.origin, c.issue?.file])).toStrictEqual([
			["issue.created", "shipfr", "ATL-2-pack-the-bags.md"],
			["issue.edited", "shipfr", "ATL-1-one.md"],
		]);
		expect(changes[0]?.issue?.uid).toBe(NEW_UID);
	});

	it("never reports the service's own mount and unmount again (SHIP-13.2)", async () => {
		const { api, content, reconciler, changes, external } = setup();
		content.document(ROOT, "docs/a.md", "# A\n");
		await reconciler.reconcile(ENTRY, "all");
		const mounted = await api.mountDocs({ scope: { cwd: ROOT }, path: "docs" });
		await reconciler.reconcile(ENTRY, "all");
		const unmounted = await api.unmountDocs({ scope: { cwd: ROOT }, key: "docs" });
		await reconciler.reconcile(ENTRY, "all");
		expect(mounted.ok && unmounted.ok).toBe(true);
		expect(external()).toStrictEqual([]);
		expect(changes.map((c) => [c.kind, c.origin, c.fields])).toStrictEqual([
			["project.edited", "shipfr", ["documentation"]],
			["project.edited", "shipfr", ["documentation"]],
		]);
	});

	it("never takes a claim change, which writes no file, for the file's revision", async () => {
		const { api, reconciler, changes, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		const holder = { token: "a".repeat(43), actor: "ship-cl", via: "cli" };
		const scope = { cwd: ROOT };
		expect((await api.claimIssue({ scope, ref: "ATL-1", holder })).ok).toBe(true);
		expect((await api.renewClaim({ scope, ref: "ATL-1", holder })).ok).toBe(true);
		expect((await api.resetClaims({ scope, actor: "dana" })).ok).toBe(true);
		await reconciler.reconcile(ENTRY, "all");
		await reconciler.reconcile(ENTRY, ["ATL-1-one.md"]);
		expect(external()).toStrictEqual([]);
		expect(changes.map((c) => c.kind)).toStrictEqual([
			"issue.claimed",
			"issue.claim_renewed",
			"project.claims_reset",
		]);
	});

	it("keeps a write the service makes while the baseline is read", async () => {
		const { api, content, reconciler, external } = setup();
		// The edit lands while the baseline lists the folder, before it reads the file.
		const list = content.listIssueFiles.bind(content);
		content.listIssueFiles = async (root) => {
			const listed = await list(root);
			content.listIssueFiles = list;
			const edited = await api.editIssue({ scope: { cwd: ROOT }, ref: "ATL-1", status: "done" });
			expect(edited.ok).toBe(true);
			return listed;
		};
		await reconciler.reconcile(ENTRY, "all");
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([]);
	});

	it("compares again under the project lock, so a write landing between the two reads is not reported", async () => {
		const { api, content, ports, reconciler, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		content.issue(ROOT, "ATL-1-one.md", issueText(1, { status: "review" }));
		// After the first read found the file changed, the service edits it before the lock is taken.
		const take = ports.locks.withProjectLock.bind(ports.locks);
		let first = true;
		const order: string[] = [];
		ports.locks.withProjectLock = async (projectUid, work) => {
			if (first) {
				first = false;
				const edited = await api.editIssue({ scope: { cwd: ROOT }, ref: "ATL-1", status: "done" });
				expect(edited.ok).toBe(true);
			}
			return take(projectUid, async () => {
				order.push(`locked ${ports.locks.held.size}`);
				return work();
			});
		};
		await reconciler.reconcile(ENTRY, ["ATL-1-one.md"]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([]);
		expect(order).toContain("locked 1");
	});

	it("publishes the changes it finds while it holds the project lock", async () => {
		const { content, ports, reconciler, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		ports.locks.taken.length = 0;
		content.issue(ROOT, "ATL-2-two.md", issueText(2));
		await reconciler.reconcile(ENTRY, ["ATL-2-two.md"]);
		expect(external()).toHaveLength(1);
		expect(ports.events.publishedWhileLocked.at(-1)).toBe(true);
		expect(ports.locks.taken).toStrictEqual([ATLAS_UID]);
	});

	it("takes no lock when nothing changed", async () => {
		const { ports, reconciler } = setup();
		await reconciler.reconcile(ENTRY, "all");
		await reconciler.reconcile(ENTRY, "all");
		expect(ports.locks.taken).toStrictEqual([]);
	});

	it("reports a held lock as locked, publishes nothing, and finds the change on the next try", async () => {
		const { content, ports, reconciler, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		content.issue(ROOT, "ATL-2-two.md", issueText(2));
		const take = ports.locks.withProjectLock.bind(ports.locks);
		const held: ProjectLocks["withProjectLock"] = async () => {
			throw new PortFailure({ code: "store.locked", message: "held" });
		};
		ports.locks.withProjectLock = held;
		expect(await reconciler.reconcile(ENTRY, ["ATL-2-two.md"])).toStrictEqual({ kind: "locked" });
		expect(external()).toStrictEqual([]);
		ports.locks.withProjectLock = take;
		await reconciler.reconcile(ENTRY, ["ATL-2-two.md"]);
		expect(external()).toHaveLength(1);
	});

	it("tells its listeners after a project is added or relocated through the service", async () => {
		const { api, content, reconciler } = setup();
		let told = 0;
		reconciler.onProjectsChanged(() => {
			told += 1;
		});
		content.folder("/dev/new");
		expect((await api.addProject({ cwd: "/dev/new", init: { key: "NEW" } })).ok).toBe(true);
		expect(told).toBe(1);
		expect(await reconciler.projects()).toHaveLength(2);
	});

	it("forgets a project, so its next reconcile is a baseline again", async () => {
		const { content, reconciler, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		reconciler.forget(ATLAS_UID);
		content.issue(ROOT, "ATL-2-two.md", issueText(2));
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([]);
	});
});

// SHIP-300.5: comment files (ADR 0021) changed outside ShipFR are reported live, as `comment.changed`, so a browser
// showing the issue reads it again; ShipFR's own `comment.added` is never reported a second time.

/** A comment file as a person or an earlier ShipFR wrote it. */
function commentText(n: number, issue: number, body = "A comment.\n"): string {
	return `---\nschema_version: 1\nuid: "${uid(900 + n)}"\nid: "ATL-${issue}-c${n}"\nproject_uid: "${ATLAS_UID}"\nissue_uid: "${uid(issue)}"\nactor: "asha"\nvia: "cli"\ncreated_at: "2026-11-30T10:00:00Z"\n---\n${body}`;
}

const commentChange = (
	file: string,
	comment: { uid: string | null; id: string },
	revision: string | null,
	on: number | null = 1,
): Change => ({
	kind: "comment.changed",
	origin: "external",
	project,
	issue:
		on === null
			? null
			: { uid: uid(on), id: `ATL-${on}`, file: `ATL-${on}-one.md`, previous_file: null },
	revision,
	fields: null,
	comment: { ...comment, file: `.shipfr/comments/${file}` },
});

describe("the reconciler and comment files (SHIP-300.5)", () => {
	it("reports a comment file created, edited and removed outside ShipFR, once each", async () => {
		const { content, reconciler, external } = setup();
		content.comment(ROOT, "ATL-1-c1.md", commentText(1, 1));
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([]);

		content.comment(ROOT, "ATL-1-c2.md", commentText(2, 1));
		expect(await reconciler.reconcile(ENTRY, ["comments/ATL-1-c2.md"])).toMatchObject({
			published: 1,
		});
		const edited = commentText(1, 1, "Edited by hand.\n");
		content.comment(ROOT, "ATL-1-c1.md", edited);
		await reconciler.reconcile(ENTRY, ["comments/ATL-1-c1.md"]);
		content.comments.get(ROOT)?.delete("ATL-1-c2.md");
		await reconciler.reconcile(ENTRY, ["comments/ATL-1-c2.md"]);
		const c1 = { uid: uid(901), id: "ATL-1-c1" };
		const c2 = { uid: uid(902), id: "ATL-1-c2" };
		expect(external()).toStrictEqual([
			commentChange("ATL-1-c2.md", c2, rev(commentText(2, 1))),
			commentChange("ATL-1-c1.md", c1, rev(edited)),
			commentChange("ATL-1-c2.md", c2, null),
		]);
		// Nothing more while the files stay as they are.
		await reconciler.reconcile(ENTRY, "all");
		await reconciler.reconcile(ENTRY, ["comments/"]);
		expect(external()).toHaveLength(3);
	});

	it("finds a comment change no hint named when asked for every comment or everything", async () => {
		const { content, reconciler, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		content.comment(ROOT, "ATL-1-c1.md", commentText(1, 1));
		await reconciler.reconcile(ENTRY, ["ATL-1-one.md"]);
		expect(external()).toStrictEqual([]);
		await reconciler.reconcile(ENTRY, ["comments/"]);
		expect(external()).toHaveLength(1);
		content.comment(ROOT, "ATL-1-c1.md", commentText(1, 1, "Again.\n"));
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toHaveLength(2);
	});

	it("names no issue for a comment of an unknown issue, and no uid for a file without one", async () => {
		const { content, reconciler, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		content.comment(ROOT, "ATL-9-c1.md", commentText(1, 9).replace("ATL-9-c1", "ATL-9-c1"));
		content.comment(ROOT, "ATL-1-c3.md", "not a comment file\n");
		await reconciler.reconcile(ENTRY, ["comments/"]);
		expect(external()).toStrictEqual([
			commentChange("ATL-1-c3.md", { uid: null, id: "ATL-1-c3" }, rev("not a comment file\n")),
			commentChange("ATL-9-c1.md", { uid: uid(901), id: "ATL-9-c1" }, rev(commentText(1, 9)), null),
		]);
	});

	it("never reports ShipFR's own comment again, nor takes it for an edit of its issue's file", async () => {
		const { api, content, reconciler, changes, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		const added = await api.addComment({
			scope: { cwd: ROOT },
			ref: "ATL-1",
			body: "From the CLI.",
			author: { actor: "dana", via: "cli" },
		});
		expect(added.ok).toBe(true);
		await reconciler.reconcile(ENTRY, ["comments/", "comments/ATL-1-c1.md"]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([]);
		expect(changes.map((c) => [c.kind, c.origin])).toStrictEqual([["comment.added", "shipfr"]]);
		// The next outside change to it is still reported.
		content.comment(ROOT, "ATL-1-c1.md", commentText(1, 1, "Edited.\n"));
		await reconciler.reconcile(ENTRY, ["comments/ATL-1-c1.md"]);
		expect(external().map((c) => c.kind)).toStrictEqual(["comment.changed"]);
	});

	it("takes no execution write for an edit of its issue's file", async () => {
		const { api, reconciler, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		const holder = { token: "a".repeat(43), actor: "dana", via: "cli" };
		const started = await api.claimIssue({
			scope: { cwd: ROOT },
			ref: "ATL-1",
			holder,
			start: true,
		});
		expect(started.ok).toBe(true);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([]);
	});
});

// SHIP-329.2: review files (ADR 0026) changed outside ShipFR are reported live, as `review.changed`; ShipFR's own
// `review.added` is never reported a second time.

/** A review file as a person writes it: no seal, so it shows as unverified wherever it is shown. */
function reviewText(n: number, decision = "approved"): string {
	return `---\nschema_version: 1\nuid: "${uid(950 + n)}"\nid: "ATL-1-r${n}"\nproject_uid: "${ATLAS_UID}"\nissue_uid: "${uid(1)}"\ndecision: ${decision}\nplan_revision: "sha256:${"a".repeat(64)}"\nactor: "asha"\nvia: "web"\ncreated_at: "2026-11-30T10:00:00Z"\n---\n1. Do it.\n`;
}

const reviewChange = (n: number, revision: string | null): Change => ({
	kind: "review.changed",
	origin: "external",
	project,
	issue: { uid: uid(1), id: "ATL-1", file: "ATL-1-one.md", previous_file: null },
	revision,
	fields: null,
	review: {
		uid: uid(950 + n),
		id: `ATL-1-r${n}`,
		file: `.shipfr/reviews/ATL-1-r${n}.md`,
		decision: null,
	},
});

describe("the reconciler and review files (SHIP-329.2)", () => {
	it("reports a review file created, edited and removed outside ShipFR, once each", async () => {
		const { content, reconciler, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		content.review(ROOT, "ATL-1-r1.md", reviewText(1));
		await reconciler.reconcile(ENTRY, ["reviews/ATL-1-r1.md"]);
		const edited = reviewText(1, "changes_requested");
		content.review(ROOT, "ATL-1-r1.md", edited);
		await reconciler.reconcile(ENTRY, ["reviews/"]);
		content.reviews.get(ROOT)?.delete("ATL-1-r1.md");
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([
			reviewChange(1, rev(reviewText(1))),
			reviewChange(1, rev(edited)),
			reviewChange(1, null),
		]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toHaveLength(3);
	});

	it("never reports ShipFR's own review again, and still reports the next outside edit of it", async () => {
		const { api, content, reconciler, changes, external } = setup({
			"ATL-1-one.md": issueText(1).replace("Body of 1.\n", "## Plan\n\n1. Do it.\n"),
		});
		await reconciler.reconcile(ENTRY, "all");
		const listed = await api.listReviews({ scope: { cwd: ROOT }, ref: "ATL-1" });
		if (!listed.ok || listed.value.plan === null) throw new Error("no plan");
		const added = await api.reviewPlan({
			scope: { cwd: ROOT },
			ref: "ATL-1",
			decision: "approved",
			plan_revision: listed.value.plan.revision,
			author: { actor: "dana", via: "terminal" },
		});
		expect(added.ok).toBe(true);
		await reconciler.reconcile(ENTRY, ["reviews/", "reviews/ATL-1-r1.md"]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([]);
		expect(changes.map((c) => [c.kind, c.origin])).toStrictEqual([["review.added", "shipfr"]]);
		content.review(ROOT, "ATL-1-r1.md", `${content.reviewText(ROOT, "ATL-1-r1.md")}Edited.\n`);
		await reconciler.reconcile(ENTRY, ["reviews/ATL-1-r1.md"]);
		expect(external().map((c) => c.kind)).toStrictEqual(["review.changed"]);
	});
});

// SHIP-329.3: evidence files (ADR 0026) changed outside ShipFR are reported live, as `evidence.changed`; ShipFR's own
// `evidence.added` is never reported a second time.

function evidenceText(n: number, outcome = "passed"): string {
	return `---\nschema_version: 1\nuid: "${uid(960 + n)}"\nid: "ATL-1-ev${n}"\nproject_uid: "${ATLAS_UID}"\nissue_uid: "${uid(1)}"\ncriteria:\n  - id: "AC-1"\n    text_sha256: "sha256:${"b".repeat(64)}"\nplan_revision: null\noutcome: ${outcome}\nprovenance: observed\nsource: "ci"\nactor: "ci"\nvia: cli\ncreated_at: "2026-11-30T10:00:00Z"\n---\n`;
}

const evidenceChange = (n: number, revision: string | null): Change => ({
	kind: "evidence.changed",
	origin: "external",
	project,
	issue: { uid: uid(1), id: "ATL-1", file: "ATL-1-one.md", previous_file: null },
	revision,
	fields: null,
	evidence: {
		uid: uid(960 + n),
		id: `ATL-1-ev${n}`,
		file: `.shipfr/evidence/ATL-1-ev${n}.md`,
		outcome: null,
		provenance: null,
		criteria: [],
	},
});

describe("the reconciler and evidence files (SHIP-329.3)", () => {
	it("reports an evidence file created, edited and removed outside ShipFR, once each", async () => {
		const { content, reconciler, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		content.evidenceFile(ROOT, "ATL-1-ev1.md", evidenceText(1));
		await reconciler.reconcile(ENTRY, ["evidence/ATL-1-ev1.md"]);
		const edited = evidenceText(1, "failed");
		content.evidenceFile(ROOT, "ATL-1-ev1.md", edited);
		await reconciler.reconcile(ENTRY, ["evidence/"]);
		content.evidence.get(ROOT)?.delete("ATL-1-ev1.md");
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([
			evidenceChange(1, rev(evidenceText(1))),
			evidenceChange(1, rev(edited)),
			evidenceChange(1, null),
		]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toHaveLength(3);
	});

	it("never reports ShipFR's own evidence again, and still reports the next outside edit of it", async () => {
		const { api, content, reconciler, changes, external } = setup({
			"ATL-1-one.md": issueText(1).replace(
				"Body of 1.\n",
				"## Acceptance criteria\n\n- [ ] AC-1 It works\n",
			),
		});
		await reconciler.reconcile(ENTRY, "all");
		const added = await api.addEvidence({
			scope: { cwd: ROOT },
			ref: "ATL-1",
			criteria: ["AC-1"],
			outcome: "passed",
			source: "ci",
			author: { actor: "ci", via: "cli" },
		});
		expect(added.ok).toBe(true);
		await reconciler.reconcile(ENTRY, ["evidence/", "evidence/ATL-1-ev1.md"]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([]);
		expect(changes.map((c) => [c.kind, c.origin])).toStrictEqual([["evidence.added", "shipfr"]]);
		content.evidenceFile(
			ROOT,
			"ATL-1-ev1.md",
			`${content.evidenceText(ROOT, "ATL-1-ev1.md")}Edited.\n`,
		);
		await reconciler.reconcile(ENTRY, ["evidence/ATL-1-ev1.md"]);
		expect(external().map((c) => c.kind)).toStrictEqual(["evidence.changed"]);
	});
});

// SHIP-329.5: an override's review is written with its move, and the move's change carries it, so the watcher never
// reports ShipFR's own override review as an outside change.
describe("the reconciler and an override's review (SHIP-329.5)", () => {
	it("never reports the review an override wrote with its move, and still reports an outside edit of it", async () => {
		const content = new MemoryContent()
			.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas", ["workflow: software"]))
			.issue(ROOT, "ATL-1-one.md", issueText(1, { status: "ready" }));
		const ports = memoryPorts(content, new MemoryRegistry().with(ENTRY));
		const reconciler = createReconciler(ports);
		const api = createShipfr({ ...ports, events: reconciler.sink });
		const external = (): Change[] => ports.events.changes.filter((c) => c.origin === "external");
		await reconciler.reconcile(ENTRY, "all");
		const moved = await api.editIssue({
			scope: { cwd: ROOT },
			ref: "ATL-1",
			status: "in_progress",
			override: { reason: "Pairing on it." },
			actor: "dana",
		});
		expect(moved.ok && moved.value.move?.override?.review).toBe("ATL-1-r1");
		await reconciler.reconcile(ENTRY, ["ATL-1-one.md", "reviews/", "reviews/ATL-1-r1.md"]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([]);
		expect(ports.events.changes.map((c) => [c.kind, c.origin])).toStrictEqual([
			["issue.edited", "shipfr"],
		]);
		content.review(ROOT, "ATL-1-r1.md", `${content.reviewText(ROOT, "ATL-1-r1.md")}Edited.\n`);
		await reconciler.reconcile(ENTRY, ["reviews/ATL-1-r1.md"]);
		expect(external().map((c) => c.kind)).toStrictEqual(["review.changed"]);
	});
});

// SHIP-331.4: Git link files (ADR 0028) changed outside ShipFR are reported live, as `git_link.changed`, with what the
// file holds now; ShipFR's own `git_link.added` is never reported a second time.

/** A Git link file as a person writes it: a branch told, or a pull request with its state. */
function gitLinkText(n: number, extra = ""): string {
	return `---\nschema_version: 1\nuid: "${uid(850 + n)}"\nid: "ATL-1-g${n}"\nproject_uid: "${ATLAS_UID}"\nissue_uid: "${uid(1)}"\nkind: branch\nbranch: "atl-1-work"\nsource: told\nactor: "asha"\nvia: "cli"\ncreated_at: "2026-11-30T10:00:00Z"\n${extra}---\n`;
}

const gitLinkChange = (
	n: number,
	revision: string | null,
	link: { kind: "branch" | "pull_request" | null; target: string | null; state?: "merged" | null },
): Change => ({
	kind: "git_link.changed",
	origin: "external",
	project,
	issue: { uid: uid(1), id: "ATL-1", file: "ATL-1-one.md", previous_file: null },
	revision,
	fields: null,
	git_link: {
		uid: uid(850 + n),
		id: `ATL-1-g${n}`,
		file: `.shipfr/git-links/ATL-1-g${n}.md`,
		kind: link.kind,
		target: link.target,
		change: null,
		state: link.state ?? null,
	},
});

describe("the reconciler and Git link files (SHIP-331.4)", () => {
	it("reports a Git link file created, edited and removed outside ShipFR, once each, with what it holds", async () => {
		const { content, reconciler, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		content.gitLink(ROOT, "ATL-1-g1.md", gitLinkText(1));
		await reconciler.reconcile(ENTRY, ["git-links/ATL-1-g1.md"]);
		const edited = gitLinkText(1)
			.replace(
				'kind: branch\nbranch: "atl-1-work"',
				'kind: pull_request\nurl: "https://github.com/acme/atlas/pull/9"\nnumber: 9',
			)
			.replace(
				'created_at: "2026-11-30T10:00:00Z"\n',
				'created_at: "2026-11-30T10:00:00Z"\nstate: merged\n',
			);
		content.gitLink(ROOT, "ATL-1-g1.md", edited);
		await reconciler.reconcile(ENTRY, ["git-links/"]);
		content.gitLinks.get(ROOT)?.delete("ATL-1-g1.md");
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([
			gitLinkChange(1, rev(gitLinkText(1)), { kind: "branch", target: "branch atl-1-work" }),
			gitLinkChange(1, rev(edited), { kind: "pull_request", target: "PR #9", state: "merged" }),
			gitLinkChange(1, null, { kind: null, target: null }),
		]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toHaveLength(3);
	});

	it("reports a Git link file with errors with no kind or target, under the issue its name starts with", async () => {
		const { content, reconciler, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		content.gitLink(ROOT, "ATL-1-g2.md", "---\nkind: [\n---\n");
		await reconciler.reconcile(ENTRY, ["git-links/ATL-1-g2.md"]);
		expect(external()).toMatchObject([
			{
				kind: "git_link.changed",
				issue: { id: "ATL-1" },
				git_link: { uid: null, id: "ATL-1-g2", kind: null, target: null, change: null },
			},
		]);
	});

	it("never reports ShipFR's own Git link again, and still reports the next outside edit of it", async () => {
		const { api, content, reconciler, changes, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		const added = await api.addGitLink({
			scope: { cwd: ROOT },
			ref: "ATL-1",
			kind: "branch",
			branch: "atl-1-work",
			author: { actor: "dana", via: "cli" },
		});
		expect(added.ok).toBe(true);
		await reconciler.reconcile(ENTRY, ["git-links/", "git-links/ATL-1-g1.md"]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([]);
		expect(changes.map((c) => [c.kind, c.origin])).toStrictEqual([["git_link.added", "shipfr"]]);
		content.gitLink(ROOT, "ATL-1-g1.md", `${content.gitLinkText(ROOT, "ATL-1-g1.md")}Edited.\n`);
		await reconciler.reconcile(ENTRY, ["git-links/ATL-1-g1.md"]);
		expect(external().map((c) => c.kind)).toStrictEqual(["git_link.changed"]);
	});
});

// SHIP-329.6: an override that reopens the issue writes two reviews with its move; the move's change carries both.
describe("the reconciler and a reopen's reviews (SHIP-329.6)", () => {
	it("reports neither review an override that reopened wrote with its move", async () => {
		const content = new MemoryContent()
			.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas", ["workflow: software"]))
			.issue(ROOT, "ATL-1-one.md", issueText(1, { status: "done" }));
		const ports = memoryPorts(content, new MemoryRegistry().with(ENTRY));
		const reconciler = createReconciler(ports);
		const api = createShipfr({ ...ports, events: reconciler.sink });
		const external = (): Change[] => ports.events.changes.filter((c) => c.origin === "external");
		await reconciler.reconcile(ENTRY, "all");
		const moved = await api.editIssue({
			scope: { cwd: ROOT },
			ref: "ATL-1",
			status: "in_progress",
			override: { reason: "Back to work on it.", via: "terminal" },
			actor: "dana",
		});
		expect(
			moved.ok && [moved.value.move?.override?.review, moved.value.reopen?.review],
		).toStrictEqual(["ATL-1-r1", "ATL-1-r2"]);
		await reconciler.reconcile(ENTRY, [
			"ATL-1-one.md",
			"reviews/",
			"reviews/ATL-1-r1.md",
			"reviews/ATL-1-r2.md",
		]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([]);
		expect(ports.events.changes.map((c) => [c.kind, c.origin])).toStrictEqual([
			["issue.edited", "shipfr"],
		]);
	});
});

// SHIP-333.2: request and resolution files (ADR 0029) changed outside ShipFR are reported live, as `request.changed`;
// ShipFR's own ask and answer (`request.created`, `request.resolved`) are never reported a second time.

/** A request file as a person or an earlier ShipFR wrote it. */
function requestFileText(n: number, title = "Which threshold?"): string {
	return `---\nschema_version: 1\nuid: "${uid(980 + n)}"\nid: "ATL-1-q${n}"\nproject_uid: "${ATLAS_UID}"\nissue_uid: "${uid(1)}"\nkind: question\ntitle: "${title}"\nanswer_by: person\nactor: "asha"\nvia: "cli"\ncreated_at: "2026-12-07T10:00:00Z"\n---\n`;
}

const requestChange = (
	file: string,
	request: { uid: string | null; id: string },
	revision: string | null,
): Change => ({
	kind: "request.changed",
	origin: "external",
	project,
	issue: { uid: uid(1), id: "ATL-1", file: "ATL-1-one.md", previous_file: null },
	revision,
	fields: null,
	request: { ...request, file: `.shipfr/requests/${file}`, state: null },
});

describe("the reconciler and request files (SHIP-333.2)", () => {
	it("reports a request file created, edited and removed outside ShipFR, and a resolution as its request's", async () => {
		const { content, reconciler, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		content.requestFile(ROOT, "ATL-1-q1.md", requestFileText(1));
		expect(await reconciler.reconcile(ENTRY, ["requests/ATL-1-q1.md"])).toMatchObject({
			published: 1,
		});
		const edited = requestFileText(1, "Which threshold, again?");
		content.requestFile(ROOT, "ATL-1-q1.md", edited);
		await reconciler.reconcile(ENTRY, ["requests/ATL-1-q1.md"]);
		const resolution = `---\nschema_version: 1\nuid: "${uid(990)}"\nid: "ATL-1-q1-resolution"\nproject_uid: "${ATLAS_UID}"\nrequest_uid: "${uid(981)}"\noutcome: answered\nactor: "jo"\nvia: "web"\ncreated_at: "2026-12-07T11:00:00Z"\n---\nFive.\n`;
		content.requestFile(ROOT, "ATL-1-q1-resolution.md", resolution);
		await reconciler.reconcile(ENTRY, ["requests/"]);
		content.requests.get(ROOT)?.delete("ATL-1-q1-resolution.md");
		await reconciler.reconcile(ENTRY, ["requests/ATL-1-q1-resolution.md"]);
		const q1 = { uid: uid(981), id: "ATL-1-q1" };
		expect(external()).toStrictEqual([
			requestChange("ATL-1-q1.md", q1, rev(requestFileText(1))),
			requestChange("ATL-1-q1.md", q1, rev(edited)),
			requestChange("ATL-1-q1-resolution.md", q1, rev(resolution)),
			requestChange("ATL-1-q1-resolution.md", q1, null),
		]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toHaveLength(4);
	});

	it("never reports ShipFR's own ask or answer again", async () => {
		const { api, content, reconciler, changes, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		const asked = await api.askRequest({
			scope: { cwd: ROOT },
			ref: "ATL-1",
			kind: "question",
			title: "Which threshold?",
			author: { actor: "dana", via: "cli" },
		});
		if (!asked.ok) throw new Error(asked.error.message);
		const answered = await api.answerRequest({
			scope: { cwd: ROOT },
			id: "ATL-1-q1",
			request_revision: asked.value.request.revision ?? "",
			body: "Five minutes.",
			author: { actor: "jo", via: "terminal" },
		});
		expect(answered.ok).toBe(true);
		await reconciler.reconcile(ENTRY, ["requests/", "requests/ATL-1-q1.md"]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([]);
		expect(changes.map((c) => [c.kind, c.origin])).toStrictEqual([
			["request.created", "shipfr"],
			["request.resolved", "shipfr"],
		]);
		// The next outside change is still reported.
		content.requestFile(ROOT, "ATL-1-q1.md", requestFileText(1, "Edited by hand"));
		await reconciler.reconcile(ENTRY, ["requests/ATL-1-q1.md"]);
		expect(external().map((c) => c.kind)).toStrictEqual(["request.changed"]);
	});
});

// SHIP-335.4: control and acknowledgement files (ADR 0030) changed outside ShipFR are reported live, as
// `control.changed`; ShipFR's own cancel and acknowledgement (`control.created`, `control.acknowledged`) are not.

function controlFileText(n: number, kind = "cancel"): string {
	return `---\nschema_version: 1\nuid: "${uid(960 + n)}"\nid: "ATL-1-e1-c${n}"\nproject_uid: "${ATLAS_UID}"\nissue_uid: "${uid(1)}"\nexecution_uid: "${uid(950)}"\nkind: ${kind}\nactor: "asha"\nvia: "cli"\ncreated_at: "2026-12-07T10:00:00Z"\n---\n`;
}

const controlChange = (
	file: string,
	control: { uid: string | null; id: string },
	revision: string | null,
): Change => ({
	kind: "control.changed",
	origin: "external",
	project,
	issue: { uid: uid(1), id: "ATL-1", file: "ATL-1-one.md", previous_file: null },
	revision,
	fields: null,
	control: { ...control, file: `.shipfr/controls/${file}`, state: null },
});

describe("the reconciler and control files (SHIP-335.4)", () => {
	it("reports a control file created, edited and removed outside ShipFR, and an acknowledgement as its control's", async () => {
		const { content, reconciler, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		content.controlFile(ROOT, "ATL-1-e1-c1.md", controlFileText(1));
		await reconciler.reconcile(ENTRY, ["controls/ATL-1-e1-c1.md"]);
		const edited = controlFileText(1, "retry");
		content.controlFile(ROOT, "ATL-1-e1-c1.md", edited);
		await reconciler.reconcile(ENTRY, ["controls/ATL-1-e1-c1.md"]);
		const ack = `---\nschema_version: 1\nuid: "${uid(970)}"\nid: "ATL-1-e1-c1-ack"\nproject_uid: "${ATLAS_UID}"\nissue_uid: "${uid(1)}"\ncontrol_uid: "${uid(961)}"\noutcome: accepted\nactor: "herdr"\nvia: "cli"\ncreated_at: "2026-12-07T11:00:00Z"\n---\n`;
		content.controlFile(ROOT, "ATL-1-e1-c1-ack.md", ack);
		await reconciler.reconcile(ENTRY, ["controls/"]);
		content.controls.get(ROOT)?.delete("ATL-1-e1-c1-ack.md");
		await reconciler.reconcile(ENTRY, ["controls/ATL-1-e1-c1-ack.md"]);
		const c1 = { uid: uid(961), id: "ATL-1-e1-c1" };
		expect(external()).toStrictEqual([
			controlChange("ATL-1-e1-c1.md", c1, rev(controlFileText(1))),
			controlChange("ATL-1-e1-c1.md", c1, rev(edited)),
			controlChange("ATL-1-e1-c1-ack.md", c1, rev(ack)),
			controlChange("ATL-1-e1-c1-ack.md", c1, null),
		]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toHaveLength(4);
	});

	it("never reports ShipFR's own cancel or acknowledgement again", async () => {
		const { api, reconciler, changes, external } = setup();
		await reconciler.reconcile(ENTRY, "all");
		const scope = { cwd: ROOT };
		const holder = { token: "t".repeat(43), actor: "dana", via: "cli" };
		const started = await api.startExecution({
			scope,
			ref: "ATL-1",
			holder,
			runner: { name: "herdr", controls: ["cancel"] },
		});
		expect(started.ok).toBe(true);
		const made = await api.cancelExecution({
			scope,
			ref: "ATL-1",
			author: { actor: "jo", via: "cli" },
		});
		if (!made.ok) throw new Error(made.error.message);
		const acked = await api.ackControl({
			scope,
			id: made.value.control.id,
			outcome: "accepted",
			author: { actor: "herdr", via: "cli" },
		});
		expect(acked.ok).toBe(true);
		await reconciler.reconcile(ENTRY, ["controls/", `controls/${made.value.control.id}.md`]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([]);
		expect(
			changes.filter((c) => c.kind.startsWith("control.")).map((c) => [c.kind, c.origin]),
		).toStrictEqual([
			["control.created", "shipfr"],
			["control.acknowledged", "shipfr"],
		]);
	});
});
