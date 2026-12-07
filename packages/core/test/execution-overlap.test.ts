import type { ClaimHolder, Outcome, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import type { CheckoutRead } from "../src/ports.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// SHIP-335.2, ADR 0030: live attempts that share a known path, or a work tree on this machine, warn on every read and
// on the write that recorded it; ended ones never do. Git is a fake here; the app's tests run the real one.

const ROOT = "/dev/atlas";
const CODE = "/code/atlas";
const CODE_GIT = "/code/atlas/.git";
const HEAD = "4f2c9e1d0a7b3e5f60c1d2e3f4a5b6c7d8e9f001";
const START = Date.parse("2026-12-07T10:00:00.000Z");
const A: ClaimHolder = { token: "a".repeat(43), actor: "dana", via: "cli" };
const B: ClaimHolder = { token: "b".repeat(43), actor: "eli", via: "cli" };

function atlas() {
	const content = new MemoryContent()
		.descriptor(
			ROOT,
			descriptorText(ATLAS_UID, "ATL", "Atlas", [
				"repositories:",
				"  - key: atlas",
				"    remote: github.com/acme/atlas",
				"  - key: site",
				"    remote: github.com/acme/site",
			]),
		)
		.issue(ROOT, "ATL-42-login.md", issueText(42))
		.issue(ROOT, "ATL-43-other.md", issueText(43))
		.issue(ROOT, "ATL-44-third.md", issueText(44));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({
			uid: ATLAS_UID,
			path: ROOT,
			added_at: "2026-11-01T09:00:00Z",
			bindings: [{ key: "atlas", common_dir: CODE_GIT, path: CODE }],
		}),
	);
	ports.git.add(CODE, CODE_GIT, "main");
	let now = START;
	let next = 0x701;
	const api = createShipfr({
		...ports,
		clock: { now: () => new Date(now) },
		ids: { uuid: () => uid(next++) },
	});
	const tree = (name: string, paths: string[], more: Partial<Checkout> = {}): string => {
		const folder = `/work/${name}`;
		ports.git.checkoutReads.set(
			folder,
			checkout({
				root: folder,
				gitDir: `${CODE_GIT}/worktrees/${name}`,
				branch: `b-${name}`,
				paths,
				...more,
			}),
		);
		return folder;
	};
	const start = (ref: string, holder: ClaimHolder, folder: string) =>
		api.startExecution({ scope: { cwd: ROOT }, ref, holder, folder });
	return {
		ports,
		api,
		content,
		tree,
		start,
		tick: (ms: number) => {
			now += ms;
		},
	};
}

type Checkout = Extract<CheckoutRead, { kind: "checkout" }>;

function checkout(changes: Partial<Checkout> = {}): CheckoutRead {
	return {
		kind: "checkout",
		commonDir: CODE_GIT,
		gitDir: CODE_GIT,
		root: CODE,
		branch: "main",
		head: HEAD,
		origin: "git@github.com:acme/atlas.git",
		base: "origin/main",
		paths: [],
		dirty: false,
		...changes,
	};
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function warningsOf<T>(outcome: Outcome<T>): { code: string; details?: unknown }[] {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error as ShipfrError));
	return outcome.warnings.map(({ code, details }) =>
		details === undefined ? { code } : { code, details },
	);
}

describe("overlap (ADR 0030)", () => {
	it("warns both live attempts that share a path, on the write that recorded it and on every read", async () => {
		const t = atlas();
		const one = t.tree("wt17", ["src/login.ts", "src/session.ts"]);
		const two = t.tree("wt18", ["src/session.ts", "src/other.ts", "src/login.ts"]);
		const first = await t.start("ATL-42", A, one);
		expect(warningsOf(first)).toStrictEqual([]);
		t.tick(60_000);
		const second = await t.start("ATL-43", B, two);
		const shared = {
			paths: ["src/login.ts", "src/session.ts"],
			count: 2,
		};
		expect(warningsOf(second)).toStrictEqual([
			{
				code: "execution.overlap",
				details: {
					execution: { uid: uid(0x701), id: "ATL-42-e1" },
					issue: { uid: expect.any(String), id: "ATL-42" },
					...shared,
				},
			},
		]);
		expect(value(second).execution.overlaps).toMatchObject([
			{ kind: "overlap", execution: { id: "ATL-42-e1" }, ...shared },
		]);

		const shown = await t.api.showExecution({ scope: { cwd: ROOT }, ref: "ATL-42" });
		expect(warningsOf(shown).map((w) => w.code)).toStrictEqual(["execution.overlap"]);
		expect(value(shown).execution.overlaps).toMatchObject([
			{ kind: "overlap", execution: { id: "ATL-43-e1" }, issue: { id: "ATL-43" }, ...shared },
		]);
		const issue = await t.api.showIssue({ scope: { cwd: ROOT }, ref: "ATL-43" });
		expect(warningsOf(issue).map((w) => w.code)).toContain("execution.overlap");
		expect(value(issue).execution?.overlaps).toMatchObject([{ execution: { id: "ATL-42-e1" } }]);
		const list = value(await t.api.listExecutions({ scope: { cwd: ROOT } }));
		expect(
			list.executions.map((row) => [row.id, row.overlaps.map((o) => o.execution.id)]),
		).toStrictEqual([
			["ATL-43-e1", ["ATL-42-e1"]],
			["ATL-42-e1", ["ATL-43-e1"]],
		]);
		// The worktree's absolute path is this machine's, never the file's.
		expect(value(shown).execution.worktree_path).toBe(one);
	});

	it("counts a handoff's files and the issue's Git link paths for the attempt's branch", async () => {
		const t = atlas();
		value(await t.start("ATL-42", A, t.tree("wt17", [])));
		value(await t.start("ATL-43", B, t.tree("wt18", [])));
		const handoff = await t.api.postHandoff({
			scope: { cwd: ROOT },
			ref: "ATL-42",
			holder: A,
			done: "D",
			remaining: "R",
			next_step: "N",
			// Read as paths: `./`, a trailing `/` and a note in parentheses are left out.
			files: ["./docs/plan.md (new)", "src/"],
		});
		expect(warningsOf(handoff)).toStrictEqual([]);
		const linked = await t.api.addGitLink({
			scope: { cwd: ROOT },
			ref: "ATL-43",
			kind: "branch",
			branch: "b-wt18",
			repository: "atlas",
			paths: ["docs/plan.md", "README.md", "src"],
			author: {
				actor: "eli",
				via: "cli",
				agent: "ship-cl",
				session: "019b3fa1-2ce8-7000-8000-0000000000ee",
			},
		});
		value(linked);
		const shown = await t.api.showExecution({ scope: { cwd: ROOT }, ref: "ATL-42" });
		expect(value(shown).execution.overlaps).toMatchObject([
			{ kind: "overlap", execution: { id: "ATL-43-e1" }, paths: ["docs/plan.md", "src"], count: 2 },
		]);
		// A link for another branch counts for nothing.
		value(
			await t.api.addGitLink({
				scope: { cwd: ROOT },
				ref: "ATL-43",
				kind: "branch",
				branch: "other",
				repository: "atlas",
				paths: ["src/x.ts"],
				author: {
					actor: "eli",
					via: "cli",
					agent: "ship-cl",
					session: "019b3fa1-2ce8-7000-8000-0000000000ee",
				},
			}),
		);
		expect(
			value(await t.api.showExecution({ scope: { cwd: ROOT }, ref: "ATL-43" })).execution.overlaps,
		).toMatchObject([{ paths: ["docs/plan.md", "src"] }]);
	});

	it("warns two live attempts in one work tree, whatever their paths, and never an ended one", async () => {
		const t = atlas();
		const shared = t.tree("wt17", ["a.ts"]);
		value(await t.start("ATL-42", A, shared));
		t.ports.git.checkoutReads.set(
			shared,
			checkout({
				root: shared,
				gitDir: `${CODE_GIT}/worktrees/wt17`,
				branch: "b-wt17",
				paths: ["b.ts"],
			}),
		);
		const second = await t.start("ATL-43", B, shared);
		expect(warningsOf(second)).toMatchObject([
			{
				code: "execution.shared_worktree",
				details: { execution: { id: "ATL-42-e1" }, paths: [], count: 0 },
			},
		]);
		// Released, the first is no attempt to warn about, and hears of none.
		value(await t.api.releaseClaim({ scope: { cwd: ROOT }, ref: "ATL-42", holder: A }));
		const after = await t.api.showExecution({ scope: { cwd: ROOT }, ref: "ATL-43" });
		expect(warningsOf(after)).toStrictEqual([]);
		expect(value(after).execution.overlaps).toStrictEqual([]);
		expect(
			value(await t.api.showExecution({ scope: { cwd: ROOT }, ref: "ATL-42-e1" })).execution
				.overlaps,
		).toStrictEqual([]);
	});

	it("leaves out attempts in another repository, and those with no repository known", async () => {
		const t = atlas();
		value(await t.start("ATL-42", A, t.tree("wt17", ["src/a.ts"])));
		value(
			await t.api.startExecution({
				scope: { cwd: ROOT },
				ref: "ATL-43",
				holder: B,
				workspace: { repository: "site", paths: ["src/a.ts"] },
			}),
		);
		value(
			await t.api.startExecution({
				scope: { cwd: ROOT },
				ref: "ATL-44",
				holder: { ...B, token: "c".repeat(43) },
				workspace: { isolation: "container", paths: ["src/a.ts"] },
			}),
		);
		const list = value(await t.api.listExecutions({ scope: { cwd: ROOT } }));
		expect(list.executions.every((row) => row.overlaps.length === 0)).toBe(true);
	});

	it("records where it works on this machine at start and on a read place, and clears it for a told one", async () => {
		const t = atlas();
		const one = t.tree("wt17", []);
		value(await t.start("ATL-42", A, one));
		const row = () => [...t.ports.runtime.executions.values()][0];
		expect(row()).toMatchObject({ worktreePath: one, commonDir: CODE_GIT });
		const two = t.tree("wt18", []);
		value(
			await t.api.postProgress({
				scope: { cwd: ROOT },
				ref: "ATL-42",
				holder: A,
				summary: "Moved.",
				checkout: true,
				folder: two,
			}),
		);
		expect(row()).toMatchObject({ worktreePath: two });
		value(
			await t.api.postProgress({
				scope: { cwd: ROOT },
				ref: "ATL-42",
				holder: A,
				summary: "Boxed.",
				workspace: { isolation: "container" },
			}),
		);
		expect(row()).toMatchObject({ worktreePath: null, commonDir: null });
	});
});

describe("the submit's place, told apart by this machine's path (ADR 0030)", () => {
	it("records nothing from a submit in another work tree of the same name, and in an unbound repository", async () => {
		const t = atlas();
		// Two unbound clones: both read as worktree main of no repository.
		for (const root of ["/x/one", "/x/two"]) {
			t.ports.git.checkoutReads.set(
				root,
				checkout({
					root,
					commonDir: `${root}/.git`,
					gitDir: `${root}/.git`,
					origin: null,
					base: null,
					paths: null,
				}),
			);
		}
		value(await t.start("ATL-42", A, "/x/one"));
		// A row with no recorded work tree (an older build, or a place told since): only the repositories can be
		// compared, and two unknown ones never match, though both read as worktree main.
		const [row] = [...t.ports.runtime.executions.values()];
		if (row === undefined) throw new Error("no row");
		await t.ports.runtime.placeExecution(row.uid, null);
		expect([...t.ports.runtime.executions.values()][0]?.worktreePath).toBeNull();
		value(
			await t.api.submitIssue({
				scope: { cwd: "/x/two", project: "ATL" },
				ref: "ATL-42",
				holder: A,
				summary: "Done.",
			}),
		);
		const text = t.content.executionText(ROOT, "ATL-42-e1.md");
		expect(text).not.toContain("## Workspace 2");
	});

	it("records the submit's place from the attempt's own work tree", async () => {
		const t = atlas();
		const one = t.tree("wt17", ["a.ts"]);
		value(await t.start("ATL-42", A, one));
		t.ports.git.checkoutReads.set(
			one,
			checkout({
				root: one,
				gitDir: `${CODE_GIT}/worktrees/wt17`,
				branch: "b-wt17",
				paths: ["a.ts", "b.ts"],
			}),
		);
		value(
			await t.api.submitIssue({
				scope: { cwd: one, project: "ATL" },
				ref: "ATL-42",
				holder: A,
				summary: "Done.",
			}),
		);
		expect(t.content.executionText(ROOT, "ATL-42-e1.md")).toContain("## Workspace 2");
	});
});

describe("a failed diff (ADR 0030)", () => {
	it("warns execution.diff_unavailable and writes the entry without Base and Paths", async () => {
		const t = atlas();
		t.ports.git.checkoutReads.set(
			"/work/shallow",
			checkout({
				root: "/work/shallow",
				base: null,
				paths: null,
				diffFailed: "fatal: no merge base",
			}),
		);
		const started = await t.start("ATL-42", A, "/work/shallow");
		expect(warningsOf(started).map((w) => w.code)).toStrictEqual(["execution.diff_unavailable"]);
		expect(t.content.executionText(ROOT, "ATL-42-e1.md")).not.toContain("- Base:");
	});
});

describe("what overlap reads (SHIP-335.2 r2)", () => {
	it("reads only the files of attempts that may be live, and none with one live among many ended", async () => {
		const t = atlas();
		const C: ClaimHolder = { token: "c".repeat(43), actor: "frank", via: "cli" };
		const past = t.tree("wt-past", ["src/shared.ts"]);
		for (let n = 0; n < 30; n++) {
			value(await t.start("ATL-44", C, past));
			value(await t.api.releaseClaim({ scope: { cwd: ROOT }, ref: "ATL-44", holder: C }));
		}
		const reads: string[] = [];
		const read = t.content.readExecutionFile.bind(t.content);
		t.content.readExecutionFile = async (root, name) => {
			reads.push(name);
			return read(root, name);
		};
		const one = t.tree("wt17", ["src/shared.ts"]);
		value(await t.start("ATL-42", A, one));
		const scope = { cwd: ROOT };
		const progress = { scope, ref: "ATL-42", holder: A, summary: "On it.", checkout: true };
		value(await t.api.postProgress({ ...progress, folder: one }));
		value(await t.api.showIssue({ scope, ref: "ATL-42" }));
		value(await t.api.showExecution({ scope, ref: "ATL-42-e1" }));
		value(await t.api.issueContext({ scope, ref: "ATL-42" }));
		const pastReads = () => reads.filter((name) => name.startsWith("ATL-44-"));
		// One live attempt: no past attempt's file is read by any of them.
		expect(pastReads()).toStrictEqual([]);

		// Two live: the other one's file is read, still never a past one.
		const two = t.tree("wt18", ["src/shared.ts"]);
		reads.length = 0;
		const second = await t.start("ATL-43", B, two);
		expect(warningsOf(second).map((w) => w.code)).toStrictEqual(["execution.overlap"]);
		value(await t.api.postProgress({ ...progress, summary: "Still on it.", folder: one }));
		expect(reads).toContain("ATL-42-e1.md");
		expect(pastReads()).toStrictEqual([]);
	});
});

describe("overlap after round 2 (SHIP-335.2 r3)", () => {
	it("shows another issue's live attempt in the context pack's last handoff, in both forms", async () => {
		const t = atlas();
		value(await t.start("ATL-42", A, t.tree("wt17", ["src/shared.ts"])));
		value(await t.start("ATL-43", B, t.tree("wt18", ["src/shared.ts"])));
		value(
			await t.api.postHandoff({
				scope: { cwd: ROOT },
				ref: "ATL-42",
				holder: A,
				done: "D",
				remaining: "R",
				next_step: "N",
			}),
		);
		const json = value(
			await t.api.issueContext({ scope: { cwd: ROOT }, ref: "ATL-42", format: "json" }),
		);
		expect(json.sections?.handoff?.overlaps).toMatchObject([
			{ kind: "overlap", execution: { id: "ATL-43-e1" }, paths: ["src/shared.ts"] },
		]);
		const markdown = value(await t.api.issueContext({ scope: { cwd: ROOT }, ref: "ATL-42" }));
		expect(markdown.markdown).toContain("- Overlap: shares src/shared.ts with ATL-43-e1 (ATL-43)");
	});

	it("answers a post with where it works now, alone or not", async () => {
		const t = atlas();
		value(await t.start("ATL-42", A, t.tree("wt17", [])));
		const moved = t.tree("wt18", []);
		const posted = value(
			await t.api.postProgress({
				scope: { cwd: ROOT },
				ref: "ATL-42",
				holder: A,
				summary: "Moved.",
				checkout: true,
				folder: moved,
			}),
		);
		expect(posted.execution.worktree_path).toBe(moved);
		const handed = value(
			await t.api.postHandoff({
				scope: { cwd: ROOT },
				ref: "ATL-42",
				holder: A,
				done: "D",
				remaining: "R",
				next_step: "N",
				workspace: { isolation: "container" },
			}),
		);
		expect(handed.execution.worktree_path).toBeNull();
	});

	it("never overlaps two handoffs on an empty path", async () => {
		const t = atlas();
		value(await t.start("ATL-42", A, t.tree("wt17", [])));
		value(await t.start("ATL-43", B, t.tree("wt18", [])));
		for (const [ref, holder] of [
			["ATL-42", A],
			["ATL-43", B],
		] as const) {
			value(
				await t.api.postHandoff({
					scope: { cwd: ROOT },
					ref,
					holder,
					done: "D",
					remaining: "R",
					next_step: "N",
					files: ["./", "/"],
				}),
			);
		}
		const shown = value(await t.api.showExecution({ scope: { cwd: ROOT }, ref: "ATL-42" }));
		expect(shown.execution.overlaps).toStrictEqual([]);
	});
});
