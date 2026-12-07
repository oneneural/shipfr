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

// SHIP-335.1, ADR 0030: what runs an attempt (the `runner` frontmatter mapping) and where it works (`## Workspace <n>`
// entries), checked and written by core. Git is a fake here; the app's tests run the real one.

const ROOT = "/dev/atlas";
const CODE = "/code/atlas";
const CODE_GIT = "/code/atlas/.git";
const HEAD = "4f2c9e1d0a7b3e5f60c1d2e3f4a5b6c7d8e9f001";
const START = Date.parse("2026-12-07T10:00:00.000Z");
const A: ClaimHolder = { token: "a".repeat(43), actor: "dana", via: "cli" };

function atlas() {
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

	it("reads a runner from an older build's file as none, with a note, and an unknown key as a note", async () => {
		const t = atlas();
		value(await t.api.startExecution({ scope: { cwd: ROOT }, ref: "ATL-42", holder: A }));
		const text = t
			.file()
			.replace(/started_at: "[^"]+"\n/, (line) => `${line}runner:\n  name: "Bad Name"\n`);
		t.content.execution(ROOT, "ATL-42-e1.md", text);
		const shown = value(await t.api.showExecution({ scope: { cwd: ROOT }, ref: "ATL-42-e1" }));
		expect(shown.execution.runner).toBeNull();
		expect(shown.execution.diagnostics.map((d) => d.code)).toContain("validation.bad_value");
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
