import type { ClaimHolder, Outcome, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import type { CheckoutRead, MachinePaths } from "../src/ports.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";
import { WINDOWS_PATHS } from "./windows-paths.ts";

// SHIP-335.1, ADR 0030: what runs an attempt (the `runner` frontmatter mapping) and where it works (`## Workspace <n>`
// entries), checked and written by core. Git is a fake here; the app's tests run the real one.

const ROOT = "/dev/atlas";
const CODE = "/code/atlas";
const CODE_GIT = "/code/atlas/.git";
const HEAD = "4f2c9e1d0a7b3e5f60c1d2e3f4a5b6c7d8e9f001";
const START = Date.parse("2026-12-07T10:00:00.000Z");
const A: ClaimHolder = { token: "a".repeat(43), actor: "dana", via: "cli" };

function atlas(paths?: MachinePaths) {
	const content = new MemoryContent()
		.descriptor(
			ROOT,
			descriptorText(ATLAS_UID, "ATL", "Atlas", [
				"repositories:",
				"  - key: atlas",
				"    remote: github.com/acme/atlas",
			]),
		)
		.issue(ROOT, "ATL-42-login.md", issueText(42))
		.issue(ROOT, "ATL-43-other.md", issueText(43));
	if (paths !== undefined) Object.assign(content, { paths });
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({
			uid: ATLAS_UID,
			path: ROOT,
			added_at: "2026-11-01T09:00:00Z",
			bindings: [{ key: "atlas", common_dir: CODE_GIT, path: CODE }],
		}),
	);
	ports.git.add(CODE, CODE_GIT, "atl-42-login");
	ports.git.origins.set(CODE_GIT, "git@github.com:acme/atlas.git");
	let now = START;
	let next = 0x601;
	const api = createShipfr({
		...ports,
		clock: { now: () => new Date(now) },
		ids: { uuid: () => uid(next++) },
	});
	return {
		ports,
		api,
		content,
		tick: (ms: number) => {
			now += ms;
		},
		file: (name = "ATL-42-e1.md") => content.executionText(ROOT, name),
	};
}

/** A checkout read, as the store gives it: by default the bound checkout itself. */
function checkout(
	changes: Partial<Extract<CheckoutRead, { kind: "checkout" }>> = {},
): CheckoutRead {
	return {
		kind: "checkout",
		commonDir: CODE_GIT,
		gitDir: CODE_GIT,
		root: CODE,
		branch: "atl-42-login",
		head: HEAD,
		origin: "git@github.com:acme/atlas.git",
		base: "origin/main",
		paths: ["src/login.ts"],
		dirty: false,
		...changes,
	};
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

describe("the runner (ADR 0030)", () => {
	it("writes the runner mapping after started_at, its controls in a fixed order, and none without one", async () => {
		const t = atlas();
		value(
			await t.api.startExecution({
				scope: { cwd: ROOT },
				ref: "ATL-42",
				holder: A,
				runner: { name: "herdr", instance: "ship-cl16", controls: ["retry", "cancel", "retry"] },
			}),
		);
		expect(t.file()).toContain(
			'started_at: "2026-12-07T10:00:00Z"\nrunner:\n  name: "herdr"\n  instance: "ship-cl16"\n  controls:\n    - "cancel"\n    - "retry"\n---\n',
		);
		const bare = value(
			await t.api.startExecution({
				scope: { cwd: ROOT },
				ref: "ATL-43",
				holder: A,
				runner: { name: "ci", controls: [] },
			}),
		);
		expect(bare.execution.runner).toStrictEqual({ name: "ci", instance: null, controls: [] });
		expect(t.file("ATL-43-e1.md")).toContain('\nrunner:\n  name: "ci"\n---\n');
	});

	it("refuses a runner that breaks the rules, writing nothing", async () => {
		const t = atlas();
		const cases: [unknown, string][] = [
			[{ name: "Herdr" }, "runner.name"],
			[{ name: "" }, "runner.name"],
			[{ name: "herdr", instance: "two\nlines" }, "runner.instance"],
			[{ name: "herdr", instance: "x".repeat(101) }, "runner.instance"],
			[{ name: "herdr", controls: ["pause"] }, "runner.controls"],
			[{ name: "herdr", colour: "red" }, "runner"],
		];
		for (const [runner, field] of cases) {
			const refused = error(
				await t.api.startExecution({
					scope: { cwd: ROOT },
					ref: "ATL-42",
					holder: A,
					runner: runner as never,
				}),
			);
			expect(refused).toMatchObject({ code: "invalid_input", details: { field } });
		}
		expect(t.content.executions.get(ROOT)?.size ?? 0).toBe(0);
		const without = error(
			await t.api.claimIssue({
				scope: { cwd: ROOT },
				ref: "ATL-42",
				holder: A,
				runner: { name: "ci" },
			}),
		);
		expect(without.code).toBe("invalid_input");
	});

	it("takes a runner name of 64 characters in the profile form, and refuses 65", async () => {
		const t = atlas();
		const long = `r${"x".repeat(63)}`;
		const refused = error(
			await t.api.startExecution({
				scope: { cwd: ROOT },
				ref: "ATL-42",
				holder: A,
				runner: { name: `${long}x` },
			}),
		);
		expect(refused).toMatchObject({ code: "invalid_input", details: { field: "runner.name" } });
		const started = value(
			await t.api.startExecution({
				scope: { cwd: ROOT },
				ref: "ATL-42",
				holder: A,
				runner: { name: long },
			}),
		);
		expect(started.execution.runner?.name).toBe(long);
	});

	it("reads a runner that breaks the rule as none, with a warning, and the file stays valid and writable", async () => {
		const bad = [
			`runner:\n  name: "Bad Name"\n`,
			`runner:\n  name: "r${"x".repeat(100)}"\n`,
			`runner:\n  name: "herdr"\n  instance: "${"i".repeat(101)}"\n`,
			`runner:\n  name: "herdr"\n  controls: "cancel"\n`,
			`runner: "herdr"\n`,
		];
		for (const runner of bad) {
			const t = atlas();
			value(await t.api.startExecution({ scope: { cwd: ROOT }, ref: "ATL-42", holder: A }));
			const text = t.file().replace(/started_at: "[^"]+"\n/, (line) => `${line}${runner}`);
			t.content.execution(ROOT, "ATL-42-e1.md", text);
			const shown = value(await t.api.showExecution({ scope: { cwd: ROOT }, ref: "ATL-42-e1" }));
			expect(shown.execution.runner, runner).toBeNull();
			expect(
				shown.execution.diagnostics.map((d) => [d.code, d.severity]),
				runner,
			).toStrictEqual([["execution.runner_ignored", "warning"]]);
			t.tick(60_000);
			value(
				await t.api.postProgress({
					scope: { cwd: ROOT },
					ref: "ATL-42",
					holder: A,
					summary: "Still going.",
				}),
			);
			t.tick(60_000);
			value(
				await t.api.submitIssue({
					scope: { cwd: ROOT },
					ref: "ATL-42",
					holder: A,
					summary: "Done.",
				}),
			);
			expect(t.file(), runner).toContain(runner);
			expect(t.file()).toContain("## Progress 1");
			expect(t.file()).toContain("## Submitted");
		}
	});

	it("ignores a control this build doesn't know with a note, and keeps the known ones", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope: { cwd: ROOT }, ref: "ATL-42", holder: A }));
		const text = t
			.file()
			.replace(
				/started_at: "[^"]+"\n/,
				(line) =>
					`${line}runner:\n  name: "herdr"\n  controls:\n    - "pause"\n    - "retry"\n    - "cancel"\n    - "retry"\n`,
			);
		t.content.execution(ROOT, "ATL-42-e1.md", text);
		// An attempt from elsewhere: only its file says what runs it.
		t.ports.runtime.starts.clear();
		const shown = value(await t.api.showExecution({ scope: { cwd: ROOT }, ref: "ATL-42-e1" }));
		expect(shown.execution.runner).toStrictEqual({
			name: "herdr",
			instance: null,
			controls: ["cancel", "retry"],
		});
		expect(shown.execution.diagnostics.map((d) => [d.code, d.severity])).toStrictEqual([
			["execution.unknown_control", "note"],
		]);
		value(
			await t.api.postProgress({ scope: { cwd: ROOT }, ref: "ATL-42", holder: A, summary: "On." }),
		);
	});
});

describe("the workspace (ADR 0030)", () => {
	it("writes Workspace 1 at start from the bound checkout: shared, with its paths, and no machine path", async () => {
		const t = atlas();
		t.ports.git.checkoutReads.set(CODE, checkout());
		const started = value(
			await t.api.startExecution({
				scope: { cwd: CODE, project: "ATL" },
				ref: "ATL-42",
				holder: A,
			}),
		);
		expect(started.execution.workspace).toStrictEqual({
			n: 1,
			at: "2026-12-07T10:00:00Z",
			repository: "atlas",
			branch: "atl-42-login",
			head: HEAD,
			base: "origin/main",
			worktree: "main",
			isolation: "shared",
			source: "checkout",
			paths: ["src/login.ts"],
			paths_truncated: 0,
		});
		expect(t.file()).toMatch(
			/---\n\n## Workspace 1\n\n- At: 2026-12-07T10:00:00Z\n- Repository: atlas\n- Branch: atl-42-login\n- Head: 4f2c9e1d0a7b3e5f60c1d2e3f4a5b6c7d8e9f001\n- Base: origin\/main\n- Worktree: main\n- Isolation: shared\n- Source: checkout\n\n### Paths\n\n- src\/login\.ts\n$/,
		);
		expect(t.file()).not.toContain(CODE);
	});

	it("names a linked worktree by its Git directory, and a clone matched by remote", async () => {
		const t = atlas();
		t.ports.git.checkoutReads.set(
			"/work/wt17",
			checkout({ root: "/work/wt17", gitDir: `${CODE_GIT}/worktrees/wt17`, branch: "atl-42-wt" }),
		);
		const linked = value(
			await t.api.startExecution({
				scope: { cwd: ROOT },
				ref: "ATL-42",
				holder: A,
				folder: "/work/wt17",
			}),
		);
		expect(linked.execution.workspace).toMatchObject({ worktree: "wt17", isolation: "worktree" });
		t.ports.git.checkoutReads.set(
			"/clones/atlas",
			checkout({
				root: "/clones/atlas",
				commonDir: "/clones/atlas/.git",
				gitDir: "/clones/atlas/.git",
				origin: "https://github.com/acme/atlas",
				paths: Array.from({ length: 502 }, (_, i) => `src/f${i}.ts`),
			}),
		);
		t.tick(60_000);
		const posted = value(
			await t.api.postProgress({
				scope: { cwd: ROOT },
				ref: "ATL-42",
				holder: A,
				summary: "Moved to a clone.",
				checkout: true,
				folder: "/clones/atlas",
			}),
		);
		expect(posted.execution.workspace).toMatchObject({
			n: 2,
			repository: "atlas",
			worktree: "main",
			isolation: "clone",
			paths_truncated: 2,
		});
		expect(posted.execution.workspace?.paths).toHaveLength(500);
		expect(posted.execution.entries).toBe(3);
		expect(t.file()).toContain("- Paths truncated: 2\n");
		expect(t.file().indexOf("## Workspace 2")).toBeLessThan(t.file().indexOf("## Progress 1"));
		expect(t.file()).not.toContain("/clones/atlas");
	});

	it("leaves the repository and isolation out for a work tree of no bound repository", async () => {
		const t = atlas();
		t.ports.git.checkoutReads.set(
			"/elsewhere",
			checkout({
				root: "/elsewhere",
				commonDir: "/elsewhere/.git",
				gitDir: "/elsewhere/.git",
				origin: null,
				base: null,
				paths: null,
			}),
		);
		const started = value(
			await t.api.startExecution({
				scope: { cwd: ROOT },
				ref: "ATL-42",
				holder: A,
				folder: "/elsewhere",
			}),
		);
		expect(started.execution.workspace).toMatchObject({
			repository: null,
			isolation: null,
			worktree: "main",
			paths: [],
		});
		expect(t.file()).not.toContain("- Repository:");
		expect(t.file()).not.toContain("- Isolation:");
		expect(t.file()).not.toContain("### Paths");
	});

	it("starts with no entry outside a work tree, and warns only when a checkout was asked for", async () => {
		const t = atlas();
		const started = await t.api.startExecution({
			scope: { cwd: ROOT },
			ref: "ATL-42",
			holder: A,
			folder: "/not/a/repo",
		});
		expect(started.ok && started.warnings).toStrictEqual([]);
		expect(value(started).execution.workspace).toBeNull();
		expect(t.file()).not.toContain("## Workspace");
		const posted = await t.api.postProgress({
			scope: { cwd: ROOT },
			ref: "ATL-42",
			holder: A,
			summary: "Here.",
			checkout: true,
			folder: "/not/a/repo",
		});
		expect(posted.ok && posted.warnings.map((w) => w.code)).toStrictEqual([
			"execution.no_checkout",
		]);
		expect(t.file()).not.toContain("## Workspace");
	});

	it("writes a told container as told, and refuses a bad told place or a relative folder, writing nothing", async () => {
		const t = atlas();
		const started = value(
			await t.api.startExecution({
				scope: { cwd: ROOT },
				ref: "ATL-42",
				holder: A,
				workspace: { isolation: "container", repository: "atlas", worktree: "box-1" },
			}),
		);
		expect(started.execution.workspace).toMatchObject({
			repository: "atlas",
			worktree: "box-1",
			isolation: "container",
			source: "told",
			branch: null,
			head: null,
		});
		expect(t.file()).toMatch(
			/\n## Workspace 1\n\n- At: [0-9TZ:-]+\n- Repository: atlas\n- Worktree: box-1\n- Isolation: container\n- Source: told\n$/,
		);
		const before = t.file();
		const cases: [Record<string, unknown>, string][] = [
			[{ workspace: { repository: "site" } }, "workspace.repository"],
			[{ workspace: { branch: "bad..branch" } }, "workspace.branch"],
			[{ workspace: { worktree: "../up" } }, "workspace.worktree"],
			[{ workspace: { isolation: "sandbox" } }, "workspace.isolation"],
			[{ workspace: { paths: ["/abs/path"] } }, "workspace.paths"],
			[{ workspace: { paths: ["../outside.ts"] } }, "workspace.paths"],
			[{ workspace: { paths: ["src/a\nb.ts"] } }, "workspace.paths"],
			[{ workspace: { branch: "atl-42\nmain" } }, "workspace.branch"],
			[{ workspace: { worktree: "box\n1" } }, "workspace.worktree"],
			[{ workspace: {} }, "workspace"],
			[{ workspace: { isolation: "vm" }, checkout: true }, "checkout"],
			[{ checkout: true, folder: "relative/dir" }, "folder"],
		];
		for (const [place, field] of cases) {
			const refused = error(
				await t.api.postProgress({
					scope: { cwd: ROOT },
					ref: "ATL-42",
					holder: A,
					summary: "x",
					...place,
				}),
			);
			expect(refused, JSON.stringify(place)).toMatchObject({
				code: "invalid_input",
				details: { field },
			});
		}
		expect(t.file()).toBe(before);
	});

	it("takes a folder that is absolute on this system, and refuses any other", async () => {
		const drive = "C:\\work\\wt17";
		const share = "\\\\server\\share\\wt17";
		const systems: [MachinePaths | undefined, string[], string[]][] = [
			[
				WINDOWS_PATHS,
				[drive, "c:/work/wt17", share, "\\work\\wt17", "/work/wt17"],
				["C:work\\wt17", "C:", "work\\wt17", "work/wt17", ""],
			],
			[undefined, ["/work/wt17", "//work/wt17"], [drive, "c:/work/wt17", share, "work/wt17", ""]],
		];
		for (const [paths, taken, refused] of systems) {
			const t = atlas(paths);
			const start = (folder: string) =>
				t.api.startExecution({ scope: { cwd: ROOT }, ref: "ATL-42", holder: A, folder });
			for (const folder of refused) {
				expect(error(await start(folder)), folder).toMatchObject({
					code: "invalid_input",
					details: { field: "folder" },
				});
			}
			value(await start(taken[0] as string));
			for (const folder of taken) {
				const posted = await t.api.postProgress({
					scope: { cwd: ROOT },
					ref: "ATL-42",
					holder: A,
					summary: "x",
					checkout: true,
					folder,
				});
				expect(posted.ok, folder).toBe(true);
			}
		}
	});

	it("puts the submitting folder's workspace just before Submitted", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope: { cwd: ROOT }, ref: "ATL-42", holder: A }));
		t.ports.git.checkoutReads.set(CODE, checkout({ branch: "atl-42-done" }));
		const submitted = await t.api.submitIssue({
			scope: { cwd: CODE, project: "ATL" },
			ref: "ATL-42",
			holder: A,
			summary: "Done.",
		});
		value(submitted);
		expect(t.file()).toMatch(
			/\n- Source: checkout\n\n### Paths\n\n- src\/login\.ts\n\n## Submitted\n/,
		);
	});

	it("keeps a told place at submit: the caller's own folder is not the attempt's", async () => {
		const t = atlas();
		value(
			await t.api.startExecution({
				scope: { cwd: ROOT },
				ref: "ATL-42",
				holder: A,
				workspace: { isolation: "container", worktree: "box-1" },
			}),
		);
		t.ports.git.checkoutReads.set(CODE, checkout({ branch: "server-branch" }));
		const submitted = value(
			await t.api.submitIssue({
				scope: { cwd: CODE, project: "ATL" },
				ref: "ATL-42",
				holder: A,
				summary: "Done.",
			}),
		);
		expect(submitted.execution?.workspace ?? null).toMatchObject({ n: 1, source: "told" });
		expect(t.file()).not.toContain("## Workspace 2");
		expect(t.file()).not.toContain("server-branch");
	});

	it("keeps a start's named folder at submit unless the submit names one", async () => {
		const run = async (submitFolder: string | undefined) => {
			const t = atlas();
			t.ports.git.checkoutReads.set(
				"/work/wt17",
				checkout({ root: "/work/wt17", gitDir: `${CODE_GIT}/worktrees/wt17`, branch: "atl-42-wt" }),
			);
			value(
				await t.api.startExecution({
					scope: { cwd: ROOT },
					ref: "ATL-42",
					holder: A,
					folder: "/work/wt17",
				}),
			);
			t.ports.git.checkoutReads.set(CODE, checkout({ branch: "server-branch" }));
			t.tick(60_000);
			value(
				await t.api.submitIssue({
					scope: { cwd: CODE, project: "ATL" },
					ref: "ATL-42",
					holder: A,
					summary: "Done.",
					...(submitFolder === undefined ? {} : { folder: submitFolder }),
				}),
			);
			return t.file();
		};
		// The server's folder is the bound checkout, not the attempt's worktree: nothing is recorded.
		const unnamed = await run(undefined);
		expect(unnamed).not.toContain("## Workspace 2");
		expect(unnamed).not.toContain("server-branch");
		// Named, it is the agent's word: recorded, even in another worktree.
		const named = await run(CODE);
		expect(named).toMatch(
			/## Workspace 2\n\n- At: [^\n]+\n- Repository: atlas\n- Branch: server-branch\n/,
		);
	});

	it("records the submit's place when it is the attempt's worktree, its branch moved on", async () => {
		const t = atlas();
		t.ports.git.checkoutReads.set(CODE, checkout());
		value(
			await t.api.startExecution({
				scope: { cwd: CODE, project: "ATL" },
				ref: "ATL-42",
				holder: A,
			}),
		);
		t.ports.git.checkoutReads.set(CODE, checkout({ head: "b".repeat(40) }));
		t.tick(60_000);
		value(
			await t.api.submitIssue({
				scope: { cwd: CODE, project: "ATL" },
				ref: "ATL-42",
				holder: A,
				summary: "Done.",
			}),
		);
		expect(t.file()).toContain(`## Workspace 2\n\n- At:`);
		expect(t.file()).toContain(`- Head: ${"b".repeat(40)}\n`);
	});

	it("leaves out a worktree name from Git that breaks the told rule", async () => {
		const t = atlas();
		t.ports.git.checkoutReads.set(
			"/work/odd",
			checkout({ root: "/work/odd", gitDir: `${CODE_GIT}/worktrees/wt 17` }),
		);
		const started = value(
			await t.api.startExecution({
				scope: { cwd: ROOT },
				ref: "ATL-42",
				holder: A,
				folder: "/work/odd",
			}),
		);
		expect(started.execution.workspace).toMatchObject({ worktree: null, isolation: "worktree" });
		expect(t.file()).not.toContain("- Worktree:");
	});

	it("writes the entry without Base and Paths when the diff failed", async () => {
		const t = atlas();
		t.ports.git.checkoutReads.set(
			CODE,
			checkout({ base: null, paths: null, diffFailed: "fatal: no merge base" }),
		);
		const started = value(
			await t.api.startExecution({
				scope: { cwd: CODE, project: "ATL" },
				ref: "ATL-42",
				holder: A,
			}),
		);
		expect(started.execution.workspace).toMatchObject({ base: null, paths: [], head: HEAD });
		expect(t.file()).not.toContain("- Base:");
		expect(t.file()).toContain("- Branch: atl-42-login\n");
	});

	it("says what a clone made with a depth or a filter lacks, and what to run", async () => {
		for (const [gap, run] of [
			["shallow", "git fetch --unshallow"],
			["partial", "git diff --name-only origin/HEAD...HEAD"],
		] as const) {
			const t = atlas();
			t.ports.git.checkoutReads.set(
				CODE,
				checkout({ base: null, paths: null, diffFailed: "fatal: unable to read tree", gap }),
			);
			const started = await t.api.startExecution({
				scope: { cwd: CODE, project: "ATL" },
				ref: "ATL-42",
				holder: A,
			});
			const warning = started.ok
				? started.warnings.find((one) => one.code === "execution.diff_unavailable")
				: undefined;
			expect(warning?.message).toContain(run);
			expect(warning?.message).not.toContain("unable to read tree");
		}
	});

	it("writes the start's file whole, Workspace entry included, even when the process dies just after", async () => {
		const t = atlas();
		t.ports.git.checkoutReads.set(CODE, checkout());
		const runtime = t.ports.runtime;
		const endWrite = runtime.endWrite.bind(runtime);
		// The process dies right after the file lands: nothing more reaches the runtime store.
		runtime.endWrite = (id, end) =>
			t.content.executionWrites.length > 0
				? Promise.reject(new Error("killed"))
				: endWrite(id, end);
		const first = await t.api.startExecution({
			scope: { cwd: CODE, project: "ATL" },
			ref: "ATL-42",
			holder: A,
		});
		expect(first.ok).toBe(false);
		runtime.endWrite = endWrite;
		expect(t.content.executionWrites).toStrictEqual([
			{ name: "ATL-42-e1.md", kind: "create", locked: true },
		]);
		expect(t.file()).toMatch(
			/---\n\n## Workspace 1\n\n- At: [^\n]+\n(- [^\n]+\n)+\n### Paths\n\n- src\/login\.ts\n$/,
		);
		const shown = value(await t.api.showExecution({ scope: { cwd: ROOT }, ref: "ATL-42-e1" }));
		expect(shown.execution.diagnostics).toStrictEqual([]);
		expect(shown.execution.workspace).toMatchObject({ n: 1, isolation: "shared" });
	});
});

describe("the folders an issue's work is in (SHIP-418)", () => {
	const TREE = "/code/wt-42";
	const started = async (changes: Parameters<typeof checkout>[0] = {}) => {
		const t = atlas();
		t.content.folder(CODE).folder(CODE_GIT).folder(TREE);
		t.ports.git.checkoutReads.set(TREE, checkout({ root: TREE, ...changes }));
		value(
			await t.api.startExecution({
				scope: { cwd: ROOT },
				ref: "ATL-42",
				holder: A,
				folder: TREE,
			}),
		);
		t.content.foldersAsked.length = 0;
		return t;
	};
	const live = async (t: ReturnType<typeof atlas>) =>
		value(await t.api.listExecutions({ scope: { cwd: ROOT }, issue: "ATL-42", live: true }))
			.executions[0];

	it("gives a live attempt's work tree for one issue, and null once it is gone or doesn't answer", async () => {
		const t = await started();
		expect(await live(t)).toMatchObject({ worktree_path: TREE, work_folder: TREE });
		t.content.silent.add(TREE);
		expect(await live(t)).toMatchObject({ worktree_path: TREE, work_folder: null });
		t.content.silent.clear();
		t.content.folders.delete(TREE);
		expect(await live(t)).toMatchObject({ worktree_path: TREE, work_folder: null });
	});

	it("looks at no folder for a longer list, and gives it no such key", async () => {
		const t = await started();
		const listed = value(await t.api.listExecutions({ scope: { cwd: ROOT }, live: true }));
		expect(listed.executions).toHaveLength(1);
		expect(listed.executions[0]).not.toHaveProperty("work_folder");
		expect(t.content.foldersAsked).toStrictEqual([]);
	});

	it("starts at the binding's path_base in the work tree", async () => {
		const t = await started();
		t.content.descriptor(
			ROOT,
			descriptorText(ATLAS_UID, "ATL", "Atlas", [
				"repositories:",
				"  - key: atlas",
				"    path_base: apps/web",
			]),
		);
		expect(await live(t)).toMatchObject({ work_folder: null });
		t.content.folder(`${TREE}/apps/web`);
		expect(await live(t)).toMatchObject({ work_folder: `${TREE}/apps/web` });
	});

	it("is null for a work tree of a repository the project doesn't have", async () => {
		const t = await started({
			commonDir: "/code/other/.git",
			gitDir: "/code/other/.git",
			origin: null,
		});
		expect(await live(t)).toMatchObject({ worktree_path: TREE, work_folder: null });
	});

	it.each([
		["the main checkout", "/code/mono"],
		["a linked work tree", "/code/mono-home"],
	])("starts at the project's own folder in its repository, registered in %s", async (_, at) => {
		const mono = "/code/mono";
		const root = `${at}/apps/atlas`;
		const content = new MemoryContent()
			.descriptor(root, descriptorText(ATLAS_UID, "ATL", "Atlas"))
			.issue(root, "ATL-42-login.md", issueText(42))
			.folder(`${TREE}/apps/atlas`);
		const ports = memoryPorts(
			content,
			new MemoryRegistry().with({
				uid: ATLAS_UID,
				path: root,
				added_at: "2026-11-01T09:00:00Z",
				git: { common_dir: `${mono}/.git`, branch: "refs/heads/main" },
			}),
		);
		ports.git.add(at, `${mono}/.git`, "main");
		ports.git.checkoutReads.set(
			TREE,
			checkout({ root: TREE, commonDir: `${mono}/.git`, gitDir: `${mono}/.git/worktrees/wt-42` }),
		);
		let next = 0x601;
		const api = createShipfr({ ...ports, ids: { uuid: () => uid(next++) } });
		const scope = { cwd: root };
		value(await api.startExecution({ scope, ref: "ATL-42", holder: A, folder: TREE }));
		const [row] = value(
			await api.listExecutions({ scope, issue: "ATL-42", live: true }),
		).executions;
		expect(row).toMatchObject({ worktree_path: TREE, work_folder: `${TREE}/apps/atlas` });
	});

	it("gives a bound checkout's folder on showProject, null once gone, and no stale warning for a silent disk", async () => {
		const t = atlas();
		t.content.folder(CODE).folder(CODE_GIT);
		const shown = async () => {
			const answer = await t.api.showProject({ cwd: ROOT });
			return [
				value(answer).repositories?.[0]?.local?.folder,
				(answer.ok ? answer.warnings : []).filter(({ code }) => code === "project.binding_stale")
					.length,
			];
		};
		expect(await shown()).toStrictEqual([CODE, 0]);
		t.content.silent.add(CODE).add(CODE_GIT);
		expect(await shown()).toStrictEqual([null, 0]);
		t.content.silent.clear();
		t.content.folders.delete(CODE);
		expect(await shown()).toStrictEqual([null, 0]);
		t.content.folders.delete(CODE_GIT);
		expect(await shown()).toStrictEqual([null, 1]);
	});
});
