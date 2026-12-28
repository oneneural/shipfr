import type { ClaimHolder, Outcome, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryGit,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

// SHIP-12.4, ADR 0008: every Git worktree of a project's repository works on the registered checkout's queue, and a
// branch switch on that checkout pauses writes and new claims. Git is the fake in memory-ports.

const REPO = "/dev/atlas";
const COMMON = "/dev/atlas/.git";
const WT = "/dev/wt-b";
const ADDED = "2026-11-01T09:00:00Z";
const HOME = { common_dir: COMMON, branch: "refs/heads/main" };
const A: ClaimHolder = { token: "a".repeat(43), actor: "ship-cl", via: "cli" };

/**
 * Atlas registered at REPO (on main), a worktree at WT on feat-b holding a copy of `.shipfr/`, and `recorded`
 * deciding whether the registry already records the Git repository (as `project add` now does).
 */
function setup({ recorded = true, copy = true }: { recorded?: boolean; copy?: boolean } = {}) {
	const content = new MemoryContent()
		.descriptor(REPO, descriptorText(ATLAS_UID, "ATL", "Atlas"))
		.issue(REPO, "ATL-1-one.md", issueText(1))
		.folder(`${WT}/src`);
	if (copy) content.descriptor(WT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	const entry = recorded
		? { uid: ATLAS_UID, path: REPO, added_at: ADDED, git: HOME }
		: { uid: ATLAS_UID, path: REPO, added_at: ADDED };
	const ports = memoryPorts(content, new MemoryRegistry().with(entry));
	const main = ports.git.add(REPO, COMMON, "main");
	const wt = ports.git.add(WT, COMMON, "feat-b");
	const api = createShipfr(ports);
	const from = (cwd: string) => ({ cwd });
	return { ports, content, api, main, wt, from };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

describe("a command in another worktree", () => {
	it("reaches the registered checkout's queue, and says which worktree it ran in", async () => {
		const t = setup();
		const listed = await t.api.listIssues({ scope: t.from(`${WT}/src`) });
		expect(listed).toMatchObject({ ok: true, worktree: WT, warnings: [] });
		expect(value(listed).project.path).toBe(REPO);
		expect(value(listed).issues.map((i) => i.id)).toStrictEqual(["ATL-1"]);

		const created = await t.api.createIssue({ scope: t.from(WT), title: "From the worktree" });
		expect(created).toMatchObject({ ok: true, worktree: WT });
		expect(t.content.issues.get(REPO)?.has("ATL-2-from-the-worktree.md")).toBe(true);
		expect(t.content.issues.get(WT)).toBeUndefined();

		const shown = await t.api.showIssue({ scope: t.from(WT), ref: "ATL-2" });
		expect(shown).toMatchObject({ ok: true, worktree: WT });
		expect(await t.api.showProject(t.from(WT))).toMatchObject({
			ok: true,
			worktree: WT,
			value: { path: REPO, git: { common_dir: COMMON, home_branch: "refs/heads/main" } },
		});
	});

	it("finds the project in a worktree without `.shipfr/` (rule 1), only inside the project folder's copy", async () => {
		const t = setup({ copy: false });
		expect(await t.api.listIssues({ scope: t.from(`${WT}/src`) })).toMatchObject({
			ok: true,
			worktree: WT,
		});
		// Registered at a subfolder: only that subfolder's copy in the worktree is the project.
		const sub = setup({ copy: false });
		sub.ports.registry.entries = [
			{ uid: ATLAS_UID, path: `${REPO}/app`, added_at: ADDED, git: HOME },
		];
		sub.content
			.descriptor(`${REPO}/app`, descriptorText(ATLAS_UID, "ATL", "Atlas"))
			.folder(`${WT}/app/x`);
		expect(await sub.api.listIssues({ scope: sub.from(`${WT}/app/x`) })).toMatchObject({
			ok: true,
			worktree: WT,
			value: { project: { path: `${REPO}/app` } },
		});
		expect(error(await sub.api.listIssues({ scope: sub.from(`${WT}/src`) })).code).toBe(
			"scope.no_project",
		);
	});

	it("keeps another project's descriptor nearer the folder, as the nearest descriptor always wins", async () => {
		const t = setup({ copy: false });
		t.content.descriptor(
			`${WT}/tools`,
			descriptorText("019b3fa1-2ce8-7000-8000-0000000000ff", "TOO", "Tools"),
		);
		expect(error(await t.api.listIssues({ scope: t.from(`${WT}/tools`) })).code).toBe(
			"scope.no_project",
		);
	});

	it("finds a project registered before ADR 0008 through its descriptor (rule 2), asking Git about the registered path", async () => {
		const t = setup({ recorded: false });
		expect(await t.api.listIssues({ scope: t.from(WT) })).toMatchObject({ ok: true, worktree: WT });
		// Rule 1 needs the recorded repository.
		const bare = setup({ recorded: false, copy: false });
		expect(error(await bare.api.listIssues({ scope: bare.from(`${WT}/src`) })).code).toBe(
			"scope.no_project",
		);
	});

	it("names a nested linked worktree even for a project registered before ADR 0008", async () => {
		const t = setup({ recorded: false, copy: false });
		const nested = `${REPO}/.claude/worktrees/feat`;
		const cwd = `${nested}/src`;
		t.content.folder(cwd);
		t.ports.git.add(nested, COMMON, "feat");
		expect(await t.api.listIssues({ scope: t.from(cwd) })).toMatchObject({
			ok: true,
			worktree: nested,
			value: { project: { path: REPO } },
		});
	});

	it("is still a copy in another repository, outside Git, or when Git can't be run", async () => {
		const other = setup();
		other.ports.git.worktrees.splice(1, 1);
		other.ports.git.add(WT, "/elsewhere/.git", "main");
		expect(error(await other.api.listIssues({ scope: other.from(WT) })).code).toBe(
			"conflict.project_moved",
		);
		const outside = setup();
		outside.ports.git.worktrees.splice(1, 1);
		expect(error(await outside.api.listIssues({ scope: outside.from(WT) })).code).toBe(
			"conflict.project_moved",
		);
		const noGit = setup();
		noGit.ports.git.unavailable = "spawn git ENOENT";
		expect(error(await noGit.api.listIssues({ scope: noGit.from(WT) })).code).toBe(
			"conflict.project_moved",
		);
	});

	it("is a move, not a worktree, when the descriptor moved within the registered checkout's own work tree", async () => {
		const t = setup();
		t.content.descriptor(`${REPO}/moved`, descriptorText(ATLAS_UID, "ATL", "Atlas"));
		t.ports.registry.entries = [
			{ uid: ATLAS_UID, path: `${REPO}/old`, added_at: ADDED, git: HOME },
		];
		expect(error(await t.api.listIssues({ scope: t.from(`${REPO}/moved`) })).code).toBe(
			"conflict.project_moved",
		);
	});

	it("resolves --project as before, and asks Git once (the pause check) in the registered checkout itself", async () => {
		const t = setup();
		expect(await t.api.listIssues({ scope: { cwd: "/", project: "ATL" } })).toMatchObject({
			ok: true,
			warnings: [],
		});
		const calls = t.ports.git.calls;
		const listed = await t.api.listIssues({ scope: t.from(REPO) });
		expect(listed).toMatchObject({ ok: true });
		expect(listed.ok ? listed.worktree : "failed").toBeUndefined();
		// One call: the pause check on the registered path.
		expect(t.ports.git.calls - calls).toBe(1);
	});

	it("registers nothing new: project add there answers already_registered with the registered checkout", async () => {
		const t = setup();
		expect(await t.api.addProject({ cwd: WT })).toMatchObject({
			ok: true,
			worktree: WT,
			value: { outcome: "already_registered", project: { path: REPO } },
		});
		expect(t.ports.registry.writes).toBe(0);
	});
});

describe("a branch switch on the registered checkout", () => {
	it("pauses writes, claims and renewals with conflict.branch_switched, writing nothing", async () => {
		const t = setup();
		value(await t.api.claimIssue({ scope: t.from(REPO), ref: "ATL-1", holder: A }));
		MemoryGit.switch(t.main, "feature-x");
		const before = t.content.writes;
		for (const scope of [t.from(REPO), t.from(WT)]) {
			const create = error(await t.api.createIssue({ scope, title: "No" }));
			expect(create).toMatchObject({
				code: "conflict.branch_switched",
				details: {
					registered_path: REPO,
					home_branch: "refs/heads/main",
					current_branch: "refs/heads/feature-x",
					head: null,
				},
			});
			expect(create.hint).toContain(`git -C ${REPO} switch main`);
			expect(create.hint).toContain("shipfr project relocate");
			expect(create.hint).toContain(`git -C ${REPO} worktree add ../<folder> feature-x`);
			expect(error(await t.api.editIssue({ scope, ref: "ATL-1", status: "done" })).code).toBe(
				"conflict.branch_switched",
			);
			expect(error(await t.api.claimIssue({ scope, ref: "ATL-1", holder: A })).code).toBe(
				"conflict.branch_switched",
			);
			expect(error(await t.api.renewClaim({ scope, ref: "ATL-1", holder: A })).code).toBe(
				"conflict.branch_switched",
			);
		}
		expect(t.content.writes).toBe(before);
		expect(t.content.issueWrites).toStrictEqual([]);
		expect(t.ports.runtime.calls.filter((c) => c.startsWith("begin"))).toStrictEqual([]);
	});

	it("pauses mount and unmount too, and still lets doc list and show read (SHIP-13.2)", async () => {
		const t = setup();
		t.content.document(REPO, "docs/a.md", "# A\n");
		MemoryGit.switch(t.main, "feature-x");
		for (const scope of [t.from(REPO), t.from(WT)]) {
			expect(error(await t.api.mountDocs({ scope, path: "docs" })).code).toBe(
				"conflict.branch_switched",
			);
			expect(error(await t.api.unmountDocs({ scope, key: "docs" })).code).toBe(
				"conflict.branch_switched",
			);
		}
		expect(t.content.descriptorWrites).toStrictEqual([]);
		const listed = await t.api.listDocs({ scope: t.from(REPO) });
		if (!listed.ok) throw new Error(JSON.stringify(listed.error));
		expect(listed.warnings.map((w) => w.code)).toContain("project.branch_switched");
	});

	it("mounts in the registered checkout's descriptor from another worktree (SHIP-13.2)", async () => {
		const t = setup();
		t.content.document(REPO, "docs/a.md", "# A\n");
		const mounted = value(await t.api.mountDocs({ scope: t.from(WT), path: "docs" }));
		expect(mounted.project.path).toBe(REPO);
		expect(t.content.descriptorWrites).toMatchObject([{ root: REPO, locked: true }]);
		expect(
			value(await t.api.listDocs({ scope: t.from(WT) })).documents.map((d) => d.path),
		).toStrictEqual(["docs/a.md"]);
	});

	it("still lets release and revoke end ownership, with the warning", async () => {
		const t = setup();
		value(await t.api.claimIssue({ scope: t.from(WT), ref: "ATL-1", holder: A }));
		MemoryGit.switch(t.main, "feature-x");
		const released = await t.api.releaseClaim({ scope: t.from(WT), ref: "ATL-1", holder: A });
		expect(released).toMatchObject({
			ok: true,
			value: { change: "released" },
			warnings: [{ code: "project.branch_switched", severity: "warning" }],
		});
		MemoryGit.switch(t.main, "main");
		value(await t.api.claimIssue({ scope: t.from(WT), ref: "ATL-1", holder: A }));
		MemoryGit.switch(t.main, null);
		expect(
			await t.api.revokeClaim({ scope: t.from(REPO), ref: "ATL-1", actor: "dana" }),
		).toMatchObject({ ok: true, value: { change: "revoked" } });
	});

	it("lets reads work with the warning project.branch_switched", async () => {
		const t = setup();
		MemoryGit.switch(t.main, null);
		const listed = await t.api.listIssues({ scope: t.from(WT) });
		expect(listed).toMatchObject({ ok: true, worktree: WT });
		expect(listed.ok ? listed.warnings : []).toMatchObject([
			{
				code: "project.branch_switched",
				message: expect.stringContaining("a detached HEAD (1a2b3c4)"),
			},
		]);
		expect(await t.api.showIssue({ scope: t.from(REPO), ref: "ATL-1" })).toMatchObject({
			ok: true,
			warnings: [{ code: "project.branch_switched" }],
		});
		expect(await t.api.showProject({ cwd: "/", project: ATLAS_UID })).toMatchObject({
			ok: true,
			warnings: [{ code: "project.branch_switched" }],
		});
	});

	it("leaves an interrupted write's entry alone while paused, and settles it after switching back", async () => {
		const t = setup();
		await t.ports.runtime.beginWrite({
			projectUid: ATLAS_UID,
			operation: "issue.create",
			key: null,
			issueUid: null,
			issueId: null,
			file: "ATL-9-gone.md",
			expectedRevision: null,
			newRevision: "sha256:0",
			temps: [],
			planned: null,
			startedAt: "2026-12-02T10:00:00.000Z",
		});
		MemoryGit.switch(t.main, "other");
		expect(error(await t.api.createIssue({ scope: t.from(WT), title: "x" })).code).toBe(
			"conflict.branch_switched",
		);
		expect(t.ports.runtime.writes.size).toBe(1);
		expect(t.content.settled).toStrictEqual([]);
		MemoryGit.switch(t.main, "main");
		value(await t.api.createIssue({ scope: t.from(WT), title: "x" }));
		expect(t.ports.runtime.writes.size).toBe(0);
		expect(t.content.settled).toHaveLength(1);
	});

	it("changes nothing when it happens in another worktree", async () => {
		const t = setup();
		MemoryGit.switch(t.wt, "feat-c");
		expect(await t.api.createIssue({ scope: t.from(WT), title: "Still live" })).toMatchObject({
			ok: true,
			warnings: [],
		});
	});

	it("is cleared by switching back, with no ShipFR command", async () => {
		const t = setup();
		MemoryGit.switch(t.main, "feature-x");
		expect(error(await t.api.createIssue({ scope: t.from(WT), title: "x" })).code).toBe(
			"conflict.branch_switched",
		);
		MemoryGit.switch(t.main, "main");
		expect((await t.api.createIssue({ scope: t.from(WT), title: "x" })).ok).toBe(true);
	});
});

describe("when Git can't tell the branch", () => {
	it("refuses writes and claims with store.git_unavailable and warns on reads, for an entry that records a repository", async () => {
		const t = setup();
		t.ports.git.unavailable = "spawn git ENOENT";
		const refused = error(await t.api.createIssue({ scope: t.from(REPO), title: "x" }));
		expect(refused).toMatchObject({ code: "store.git_unavailable" });
		expect(refused.message).toContain("spawn git ENOENT");
		expect(
			error(await t.api.claimIssue({ scope: t.from(REPO), ref: "ATL-1", holder: A })).code,
		).toBe("store.git_unavailable");
		expect(await t.api.listIssues({ scope: t.from(REPO) })).toMatchObject({
			ok: true,
			warnings: [{ code: "project.git_unavailable" }],
		});
	});

	it("treats a checkout that left the recorded repository the same way (3-A)", async () => {
		const t = setup();
		t.ports.git.worktrees.splice(0, 1);
		expect(
			error(await t.api.editIssue({ scope: t.from(REPO), ref: "ATL-1", status: "done" })),
		).toMatchObject({
			code: "store.git_unavailable",
			hint: expect.stringContaining("shipfr project relocate"),
		});
		expect(await t.api.listIssues({ scope: t.from(REPO) })).toMatchObject({
			ok: true,
			warnings: [{ code: "project.git_unavailable" }],
		});
	});

	it("works as before for a project outside Git, or registered before ADR 0008 when Git can't be run", async () => {
		const plain = setup({ recorded: false });
		plain.ports.git.worktrees.splice(0);
		expect(await plain.api.createIssue({ scope: plain.from(REPO), title: "x" })).toMatchObject({
			ok: true,
			warnings: [],
		});
		expect(plain.ports.registry.writes).toBe(0);
		const noGit = setup({ recorded: false });
		noGit.ports.git.unavailable = "spawn git ENOENT";
		expect((await noGit.api.createIssue({ scope: noGit.from(REPO), title: "x" })).ok).toBe(true);
		expect(noGit.ports.registry.writes).toBe(0);
	});
});

describe("an entry registered before ADR 0008", () => {
	it("gets its home branch recorded by the first write, with a warning, under the project lock", async () => {
		const t = setup({ recorded: false });
		const created = await t.api.createIssue({ scope: t.from(REPO), title: "First" });
		expect(created).toMatchObject({
			ok: true,
			warnings: [
				{ code: "project.home_branch_recorded", message: expect.stringContaining("main") },
			],
		});
		expect(t.ports.registry.entries).toStrictEqual([
			{ uid: ATLAS_UID, path: REPO, added_at: ADDED, git: HOME },
		]);
		expect(t.ports.registry.movedWhileLocked).toStrictEqual([true]);
		// Then it is protected.
		MemoryGit.switch(t.main, "feature-x");
		expect(error(await t.api.createIssue({ scope: t.from(REPO), title: "x" })).code).toBe(
			"conflict.branch_switched",
		);
	});

	it("doesn't get it recorded by a dry run, which writes nothing (SHIP-300.6)", async () => {
		const t = setup({ recorded: false });
		const dry = await t.api.createIssue({ scope: t.from(REPO), title: "First", dry_run: true });
		expect(dry).toMatchObject({ ok: true, warnings: [], value: { dry_run: true } });
		const edit = await t.api.editIssue({
			scope: t.from(REPO),
			ref: "ATL-1",
			title: "New",
			dry_run: true,
		});
		expect(edit).toMatchObject({ ok: true, warnings: [], value: { dry_run: true } });
		expect(t.ports.registry.writes).toBe(0);
		expect(t.ports.registry.entries).toStrictEqual([
			{ uid: ATLAS_UID, path: REPO, added_at: ADDED },
		]);
		// A recorded home branch still pauses a dry run as it pauses the write.
		const paused = setup();
		MemoryGit.switch(paused.main, "feature-x");
		expect(
			error(
				await paused.api.editIssue({
					scope: paused.from(REPO),
					ref: "ATL-1",
					title: "New",
					dry_run: true,
				}),
			).code,
		).toBe("conflict.branch_switched");
	});

	it("gets it recorded by a first claim too, which takes the project lock only for that", async () => {
		const t = setup({ recorded: false });
		expect(await t.api.claimIssue({ scope: t.from(REPO), ref: "ATL-1", holder: A })).toMatchObject({
			ok: true,
			warnings: [{ code: "project.home_branch_recorded" }],
		});
		expect(t.ports.locks.taken).toStrictEqual([ATLAS_UID]);
		value(await t.api.renewClaim({ scope: t.from(REPO), ref: "ATL-1", holder: A }));
		expect(t.ports.locks.taken).toStrictEqual([ATLAS_UID]);
	});

	it("refuses that first write on a detached HEAD, recording nothing", async () => {
		const t = setup({ recorded: false });
		MemoryGit.switch(t.main, null);
		const refused = error(await t.api.createIssue({ scope: t.from(REPO), title: "x" }));
		expect(refused).toMatchObject({
			code: "conflict.branch_switched",
			details: { home_branch: null, current_branch: null, head: expect.any(String) },
		});
		expect(t.ports.registry.writes).toBe(0);
		// Reads never record it.
		MemoryGit.switch(t.main, "main");
		value(await t.api.listIssues({ scope: t.from(REPO) }));
		expect(t.ports.registry.writes).toBe(0);
	});
});

describe("asking Git before the project lock (SHIP-401)", () => {
	/** Notes whether each question to Git came under the lock, and runs `onLock` just before each hold. */
	function watched(onLock: (hold: number) => void = () => undefined) {
		const t = setup();
		const { locks, git } = t.ports;
		const asked: ("before" | "under")[] = [];
		locks.beforeLock = () => onLock(locks.taken.length + 1);
		const inspect = git.inspect.bind(git);
		git.inspect = (folder) => {
			asked.push(locks.held.size > 0 ? "under" : "before");
			return inspect(folder);
		};
		const edit = () =>
			t.api.editIssue({ scope: t.from(REPO), ref: "ATL-1", title: "Renamed", actor: "dana" });
		return { ...t, asked, edit, holds: () => locks.taken.length };
	}

	it("never asks under the lock while HEAD stays where it was, whatever the write", async () => {
		const t = watched();
		value(await t.edit());
		value(await t.api.createIssue({ scope: t.from(REPO), title: "Two" }));
		value(await t.api.claimIssue({ scope: t.from(REPO), ref: "ATL-1", holder: A }));
		value(await t.api.releaseClaim({ scope: t.from(REPO), ref: "ATL-1", holder: A }));
		// A release asks twice: it reads the project first, for its warnings.
		expect(t.asked).toStrictEqual(["before", "before", "before", "before", "before"]);
		expect(t.holds()).toBe(4);
	});

	it("never asks under the lock for a milestone's move, and refuses one whose checkout switched meanwhile", async () => {
		const t = watched((hold) => {
			if (hold === 4) MemoryGit.switch(t.main, "feature");
		});
		const scope = t.from(REPO);
		let made = 0;
		t.ports.ids.uuid = () => {
			made += 1;
			return `019b3fa1-2ce8-7000-8000-0000000001a${made}`;
		};
		value(await t.api.createMilestone({ scope, title: "One" }));
		value(await t.api.createMilestone({ scope, title: "Two" }));
		value(await t.api.rankMilestone({ scope, ref: "m-2", to: "top" }));
		expect(t.asked).toStrictEqual(["before", "before", "before"]);
		const written = t.content.milestoneWrites.length;
		const refused = error(await t.api.rankMilestone({ scope, ref: "m-1", to: "top" }));
		expect(refused.code).toBe("conflict.branch_switched");
		expect(t.asked).not.toContain("under");
		expect(t.content.milestoneWrites).toHaveLength(written);
	});

	it("refuses a write whose checkout switched branch while it waited for the lock, writing nothing", async () => {
		const t = watched((hold) => {
			if (hold === 1) MemoryGit.switch(t.main, "feature");
		});
		const before = t.content.issues.get(REPO)?.get("ATL-1-one.md");
		expect(error(await t.edit()).code).toBe("conflict.branch_switched");
		expect(t.asked).toStrictEqual(["before", "before"]);
		expect(t.content.issues.get(REPO)?.get("ATL-1-one.md")).toStrictEqual(before);
	});

	it("writes when the checkout came back to its home branch while the write waited", async () => {
		const t = watched((hold) => {
			if (hold === 1) MemoryGit.switch(t.main, "main");
		});
		MemoryGit.switch(t.main, "feature");
		value(await t.edit());
		expect(t.asked).toStrictEqual(["before", "before"]);
	});

	it("asks under the lock after three tries when HEAD never stays", async () => {
		const t = watched((hold) => {
			MemoryGit.switch(t.main, hold % 2 === 0 ? "main" : "feature");
		});
		value(await t.edit());
		expect(t.asked).toStrictEqual(["before", "before", "before", "under"]);
		expect(t.holds()).toBe(4);
	});

	it("asks under the lock when HEAD has no mark, or its mark is of another work tree than Git found", async () => {
		const t = watched();
		t.ports.git.unmarked = true;
		value(await t.edit());
		expect(t.asked).toStrictEqual(["under"]);

		const u = watched();
		u.ports.git.headMark = async () => ({ root: "/dev", state: "", lock: null, recent: false });
		value(await u.edit());
		expect(u.asked).toStrictEqual(["before", "under"]);
	});
});

describe("project add and relocate", () => {
	it("add records the repository and the branch checked out, and none outside Git", async () => {
		const ports = memoryPorts(
			new MemoryContent().descriptor(REPO, descriptorText(ATLAS_UID, "ATL", "Atlas")),
		);
		ports.git.add(REPO, COMMON, "trunk");
		expect(await createShipfr(ports).addProject({ cwd: REPO })).toMatchObject({
			ok: true,
			value: {
				outcome: "registered",
				project: { git: { common_dir: COMMON, home_branch: "refs/heads/trunk" } },
			},
		});
		const plain = memoryPorts(
			new MemoryContent().descriptor(REPO, descriptorText(ATLAS_UID, "ATL", "Atlas")),
		);
		expect(await createShipfr(plain).addProject({ cwd: REPO })).toMatchObject({
			ok: true,
			value: { project: { git: null } },
		});
		expect(plain.registry.entries[0]).not.toHaveProperty("git");
	});

	it("relocate in the registered checkout accepts the branch it is on, ending the pause", async () => {
		const t = setup();
		MemoryGit.switch(t.main, "release");
		expect(await t.api.relocateProject({ cwd: REPO })).toMatchObject({
			ok: true,
			value: {
				outcome: "branch_accepted",
				previous_path: REPO,
				previous_state: null,
				previous_home_branch: "refs/heads/main",
				project: { path: REPO, git: { home_branch: "refs/heads/release" } },
			},
		});
		expect((await t.api.createIssue({ scope: t.from(WT), title: "x" })).ok).toBe(true);
		expect(t.ports.events.changes.map((c) => c.kind)).toContain("project.relocated");
		// Again: nothing to change.
		expect(await t.api.relocateProject({ cwd: REPO })).toMatchObject({
			ok: true,
			value: { outcome: "already_registered", previous_home_branch: null },
		});
	});

	it("relocate refuses a detached HEAD", async () => {
		const t = setup();
		MemoryGit.switch(t.main, null);
		expect(error(await t.api.relocateProject({ cwd: REPO })).code).toBe("conflict.branch_switched");
		expect(t.ports.registry.writes).toBe(0);
	});

	it("relocate records the repository of an entry registered before ADR 0008", async () => {
		const t = setup({ recorded: false });
		expect(await t.api.relocateProject({ cwd: REPO })).toMatchObject({
			ok: true,
			value: {
				outcome: "branch_accepted",
				previous_home_branch: null,
				project: { git: { home_branch: "refs/heads/main" } },
			},
		});
	});

	it("relocate in another worktree moves the queue there, although the old checkout still holds the project", async () => {
		const t = setup();
		expect(await t.api.relocateProject({ cwd: WT })).toMatchObject({
			ok: true,
			value: {
				outcome: "relocated",
				previous_path: REPO,
				previous_state: "other_worktree",
				previous_home_branch: "refs/heads/main",
				project: { path: WT, git: { home_branch: "refs/heads/feat-b" } },
			},
		});
		// Now the old checkout is the other worktree.
		expect(await t.api.listIssues({ scope: t.from(REPO) })).toMatchObject({
			ok: true,
			worktree: REPO,
		});
	});

	it("relocate still refuses a real copy in another repository", async () => {
		const t = setup();
		t.ports.git.worktrees.splice(1, 1);
		t.ports.git.add(WT, "/elsewhere/.git", "main");
		expect(error(await t.api.relocateProject({ cwd: WT })).code).toBe("conflict.project_present");
	});

	it("relocate removes the record when the checkout left Git", async () => {
		const t = setup();
		t.ports.git.worktrees.splice(0);
		expect(await t.api.relocateProject({ cwd: REPO })).toMatchObject({
			ok: true,
			value: {
				outcome: "branch_accepted",
				previous_home_branch: "refs/heads/main",
				project: { git: null },
			},
		});
		expect((await t.api.createIssue({ scope: t.from(REPO), title: "x" })).ok).toBe(true);
	});
});
