import type { GitLinkAuthor, Outcome, ShipfrError } from "@shipfr/contracts";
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
} from "./memory-ports.ts";

// SHIP-331.2, ADR 0028: `issue link --checkout` reads the caller's checkout, and a told commit the caller's repository
// has is stored in full. Git is a fake here; the store's tests run the real one.

const ROOT = "/dev/atlas";
const CODE = "/code/atlas";
const CODE_GIT = "/code/atlas/.git";
const scope = { cwd: CODE, project: "ATL" };
const AGENT: GitLinkAuthor = {
	actor: "ship-cl",
	via: "mcp claude-code",
	agent: "ship-cl",
	session: "019b3fa1-2ce8-7000-8000-0000000000ee",
};
const HEAD = "4f2c9e1d0a7b3e5f60c1d2e3f4a5b6c7d8e9f001";
const COMMIT = "3310adc9e1f04b7a8c2d5e6f708192a3b4c5d6e7";

function atlas() {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", [
			"repositories:",
			"  - key: atlas",
			"    remote: github.com/acme/atlas",
			"  - key: site",
			"    remote: gitlab.com/acme/site",
		]),
	);
	content.issue(ROOT, "ATL-1-one.md", issueText(1));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({
			uid: ATLAS_UID,
			path: ROOT,
			added_at: "2026-11-01T09:00:00Z",
			bindings: [{ key: "atlas", common_dir: CODE_GIT, path: CODE }],
		}),
	);
	ports.git.add(CODE, CODE_GIT, "atl-1-work");
	ports.git.origins.set(CODE_GIT, "git@github.com:acme/atlas.git");
	let n = 0;
	const api = createShipfr({
		...ports,
		ids: {
			uuid: () => {
				n += 1;
				return `019b4a10-7c00-7000-8000-${String(300 + n).padStart(12, "0")}`;
			},
		},
	});
	return { api, content, git: ports.git };
}

/** A checkout read of CODE, as the store gives it. */
function checkout(
	changes: Partial<Extract<CheckoutRead, { kind: "checkout" }>> = {},
): CheckoutRead {
	return {
		kind: "checkout",
		commonDir: CODE_GIT,
		gitDir: CODE_GIT,
		root: CODE,
		branch: "atl-44-share-links",
		head: HEAD,
		origin: "https://github.com/acme/atlas.git",
		base: "main",
		paths: ["apps/web/src/share.ts", "packages/core/src/share-token.ts"],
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

describe("issue link --checkout", () => {
	it("records the checkout's branch, head, base, remote, bound repository and paths, as ADR 0028's example", async () => {
		const { api, content, git } = atlas();
		git.checkoutReads.set(CODE, checkout());
		const added = await api.addGitLink({
			scope,
			ref: "ATL-1",
			checkout: true,
			base: "main",
			author: AGENT,
		});
		expect(added.ok && added.warnings).toStrictEqual([]);
		expect(value(added).link).toMatchObject({
			id: "ATL-1-g1",
			kind: "branch",
			branch: "atl-44-share-links",
			head: HEAD,
			base: "main",
			repository: "atlas",
			remote: "github.com/acme/atlas",
			paths: ["apps/web/src/share.ts", "packages/core/src/share-token.ts"],
			paths_truncated: 0,
			source: "checkout",
		});
		expect(git.checkoutCalls).toStrictEqual([{ folder: CODE, base: "main" }]);
		// The same keys, in the same order, as the ADR's captured branch.
		expect(content.gitLinkText(ROOT, "ATL-1-g1.md")).toMatch(
			/^---\nschema_version: 1\nuid: "019b4a10-7c00-7000-8000-000000000301"\nid: "ATL-1-g1"\nproject_uid: "[0-9a-f-]+"\nissue_uid: "[0-9a-f-]+"\nkind: branch\nrepository: atlas\nremote: "github.com\/acme\/atlas"\nbranch: "atl-44-share-links"\nhead: "4f2c9e1d0a7b3e5f60c1d2e3f4a5b6c7d8e9f001"\nbase: "main"\npaths:\n {2}- apps\/web\/src\/share.ts\n {2}- packages\/core\/src\/share-token.ts\nsource: checkout\nactor: "ship-cl"\nagent: "ship-cl"\nvia: "mcp claude-code"\nsession: "019b3fa1-2ce8-7000-8000-0000000000ee"\ncreated_at: "[0-9T:-]+Z"\n---\n$/,
		);
	});

	it("warns of a dirty work tree and of no base, recording no paths without a base", async () => {
		const { api, content, git } = atlas();
		git.checkoutReads.set(CODE, checkout({ base: null, paths: null, dirty: true }));
		const added = await api.addGitLink({ scope, ref: "ATL-1", checkout: true, author: AGENT });
		expect(added.ok && added.warnings.map((w) => [w.code, w.severity])).toStrictEqual([
			["git_link.dirty", "warning"],
			["git_link.no_base", "warning"],
		]);
		expect(value(added).link).toMatchObject({ head: HEAD, base: null, paths: [] });
		expect(git.checkoutCalls).toStrictEqual([{ folder: CODE, base: null }]);
		const text = content.gitLinkText(ROOT, "ATL-1-g1.md");
		expect(text).not.toContain("base:");
		expect(text).not.toContain("paths:");
	});

	it("keeps the first 500 paths and counts the rest in paths_truncated", async () => {
		const { api, content, git } = atlas();
		const paths = Array.from(
			{ length: 503 },
			(_, i) => `src/file-${String(i).padStart(3, "0")}.ts`,
		);
		git.checkoutReads.set(CODE, checkout({ paths }));
		const { link } = value(
			await api.addGitLink({ scope, ref: "ATL-1", checkout: true, author: AGENT }),
		);
		expect(link.paths).toHaveLength(500);
		expect(link.paths.at(-1)).toBe("src/file-499.ts");
		expect(link.paths_truncated).toBe(3);
		expect(content.gitLinkText(ROOT, "ATL-1-g1.md")).toContain(
			"  - src/file-499.ts\npaths_truncated: 3\nsource: checkout\n",
		);
	});

	it("records a detached HEAD as its commit, with the subject and paths, and a base doesn't apply", async () => {
		const { api, git } = atlas();
		git.checkoutReads.set(CODE, checkout({ branch: null, head: COMMIT, base: null, paths: null }));
		git.commits.set(CODE_GIT, [
			{ kind: "commit", commit: COMMIT, subject: "Fix the share token", paths: ["a.ts"] },
		]);
		const { link } = value(
			await api.addGitLink({ scope, ref: "ATL-1", checkout: true, base: "main", author: AGENT }),
		);
		expect(link).toMatchObject({
			kind: "commit",
			commit: COMMIT,
			subject: "Fix the share token",
			paths: ["a.ts"],
			branch: null,
			base: null,
			repository: "atlas",
			source: "checkout",
		});
	});

	it("records an unborn branch with no head and no paths, without a base warning", async () => {
		const { api, content, git } = atlas();
		git.checkoutReads.set(CODE, checkout({ branch: "main", head: null, base: null, paths: null }));
		const added = await api.addGitLink({ scope, ref: "ATL-1", checkout: true, author: AGENT });
		expect(added.ok && added.warnings).toStrictEqual([]);
		expect(value(added).link).toMatchObject({ kind: "branch", branch: "main", head: null });
		expect(content.gitLinkText(ROOT, "ATL-1-g1.md")).not.toContain("head:");
	});

	it("names a repository by a listed remote when this machine binds none", async () => {
		const { api, git } = atlas();
		git.checkoutReads.set(
			CODE,
			checkout({ commonDir: "/elsewhere/.git", origin: "git@gitlab.com:acme/site.git" }),
		);
		const { link } = value(
			await api.addGitLink({ scope, ref: "ATL-1", checkout: true, author: AGENT }),
		);
		expect(link).toMatchObject({ repository: "site", remote: "gitlab.com/acme/site" });
	});

	it("records the branch and its head without paths in a clone that can't tell them, with why", async () => {
		const { api, content, git } = atlas();
		const cut = checkout({ base: null, paths: null, diffFailed: "no merge base with x" });
		const cases = [
			["shallow", undefined, "since origin's HEAD", "run `git fetch --unshallow` there"],
			["partial", "main", "since main", "run `git diff --name-only main...HEAD` there"],
		] as const;
		for (const [gap, base, since, run] of cases) {
			git.checkoutReads.set(CODE, { ...cut, gap } as CheckoutRead);
			const added = await api.addGitLink({
				scope,
				ref: "ATL-1",
				checkout: true,
				...(base === undefined ? {} : { base }),
				author: AGENT,
			});
			expect(value(added).link).toMatchObject({
				branch: "atl-44-share-links",
				head: HEAD,
				base: null,
				paths: [],
			});
			const warnings = added.ok ? added.warnings : [];
			expect(warnings.map((w) => w.code)).toStrictEqual(["git_link.incomplete"]);
			expect(warnings[0]?.message).toContain(since);
			expect(warnings[0]?.message).toContain(run);
		}
		const text = content.gitLinks.get(ROOT)?.get("ATL-1-g1.md") ?? "";
		expect(String(text)).not.toMatch(/^(base|paths|gap):/m);
	});

	it("refuses outside a work tree, without Git, and with a base Git doesn't have, writing nothing", async () => {
		const { api, content, git } = atlas();
		const cases: [CheckoutRead, string, Record<string, unknown>][] = [
			[{ kind: "none" }, "git_link.no_checkout", { reason: "not_a_work_tree", path: CODE }],
			[
				{ kind: "unavailable", message: "spawn git ENOENT" },
				"git_link.no_checkout",
				{ reason: "git_unavailable" },
			],
			[
				{ kind: "unavailable", message: "git took longer than 5000 ms" },
				"git_link.no_checkout",
				{},
			],
			[{ kind: "no_such_base", base: "trunk" }, "invalid_input", { field: "base" }],
			[
				checkout({ base: null, paths: null, diffFailed: "fatal: no merge base" }),
				"git_link.no_checkout",
				{ reason: "diff_failed" },
			],
		];
		for (const [read, code, details] of cases) {
			git.checkoutReads.set(CODE, read);
			const refused = error(
				await api.addGitLink({ scope, ref: "ATL-1", checkout: true, base: "trunk", author: AGENT }),
			);
			expect(refused).toMatchObject({ code, details });
			expect(refused.message).toContain("nothing was written");
		}
		expect(content.gitLinks.get(ROOT)?.size ?? 0).toBe(0);
	});

	it("refuses a target, a remote or paths with it, and a base that isn't a ref, before asking Git", async () => {
		const { api, git } = atlas();
		const cases: [Record<string, unknown>, string][] = [
			[{ kind: "branch" }, "kind"],
			[{ branch: "x" }, "branch"],
			[{ commit: "3310adc" }, "commit"],
			[{ url: "https://github.com/acme/atlas/pull/1" }, "url"],
			[{ remote: "github.com/acme/atlas" }, "remote"],
			[{ paths: ["a.ts"] }, "paths"],
			[{ base: "two words" }, "base"],
			[{ base: "-main" }, "base"],
		];
		for (const [extra, field] of cases) {
			const refused = error(
				await api.addGitLink({ scope, ref: "ATL-1", checkout: true, ...extra, author: AGENT }),
			);
			expect(refused).toMatchObject({ code: "invalid_input", details: { field } });
		}
		expect(git.checkoutCalls).toStrictEqual([]);
	});
});

describe("a told commit and local Git", () => {
	it("stores a short commit the caller's repository has in full, with its subject and paths", async () => {
		const { api, git } = atlas();
		git.commits.set(CODE_GIT, [
			{ kind: "commit", commit: COMMIT, subject: "Squash: sign-in", paths: ["src/auth.ts"] },
		]);
		const { link } = value(
			await api.addGitLink({
				scope,
				ref: "ATL-1",
				kind: "commit",
				commit: "3310ADC",
				author: AGENT,
			}),
		);
		expect(link).toMatchObject({
			commit: COMMIT,
			subject: "Squash: sign-in",
			paths: ["src/auth.ts"],
			source: "told",
		});
		expect(git.commitCalls).toStrictEqual([{ folder: CODE, commit: "3310adc" }]);
	});

	it("keeps told paths, and stores the commit as told when it names another repository", async () => {
		const { api, git } = atlas();
		git.commits.set(CODE_GIT, [
			{ kind: "commit", commit: COMMIT, subject: "Squash", paths: ["src/auth.ts"] },
		]);
		const told = value(
			await api.addGitLink({
				scope,
				ref: "ATL-1",
				kind: "commit",
				commit: "3310adc",
				paths: ["docs/a.md"],
				author: AGENT,
			}),
		);
		expect(told.link).toMatchObject({ commit: COMMIT, paths: ["docs/a.md"] });
		// The caller's origin is github.com/acme/atlas; the link names the site repository.
		const other = value(
			await api.addGitLink({
				scope,
				ref: "ATL-1",
				kind: "commit",
				commit: "3310adc",
				repository: "site",
				author: AGENT,
			}),
		);
		expect(other.link).toMatchObject({ commit: "3310adc", subject: null, paths: [] });
	});

	it("stores it as told outside a work tree and without Git, where told links still work", async () => {
		const { api, git } = atlas();
		git.commits.set(CODE_GIT, [{ kind: "commit", commit: COMMIT, subject: "S", paths: [] }]);
		const outside = value(
			await api.addGitLink({
				scope: { cwd: ROOT },
				ref: "ATL-1",
				kind: "commit",
				commit: "3310adc",
				author: AGENT,
			}),
		);
		expect(outside.link).toMatchObject({ commit: "3310adc", subject: null });
		git.unavailable = "spawn git ENOENT";
		const branch = value(
			await api.addGitLink({ scope, ref: "ATL-1", kind: "branch", branch: "atl-1", author: AGENT }),
		);
		expect(branch.link).toMatchObject({ id: "ATL-1-g2", branch: "atl-1", source: "told" });
	});

	it("says what a clone couldn't tell of a told commit, and keeps what the record had", async () => {
		const { api, git } = atlas();
		const link = (commit: string, more: Record<string, unknown> = {}) =>
			api.addGitLink({ scope, ref: "ATL-1", kind: "commit", commit, author: AGENT, ...more });
		const said = (outcome: Awaited<ReturnType<typeof link>>) =>
			outcome.ok ? outcome.warnings.map((w) => `${w.code}: ${w.message}`) : [];
		const cut = {
			kind: "commit",
			commit: COMMIT,
			subject: "Squash",
			paths: null,
			gap: { kind: "shallow", message: "fatal: bad object" },
		} as const;
		git.commitReads.set(CODE, cut);
		const first = await link(COMMIT.slice(0, 7));
		expect(value(first).link).toMatchObject({ commit: COMMIT, subject: "Squash", paths: [] });
		expect(said(first)).toStrictEqual([
			"git_link.incomplete: The files commit 3310adc9e1f0 changed can't be told, so none are recorded: the local clone's history is cut; run `git fetch --unshallow` there to bring the rest. Then link it again.",
		]);
		// Paths a person gives are the record's, so nothing is missing; and a later read never drops them.
		const told = await link(COMMIT, { paths: ["a.ts"] });
		expect(value(told).link.paths).toStrictEqual(["a.ts"]);
		expect(said(told)).toStrictEqual([]);
		const again = await link(COMMIT);
		expect(value(again)).toMatchObject({ change: "unchanged", link: { paths: ["a.ts"] } });
		expect(said(again)).toStrictEqual([]);

		// A commit the clone lacks: as told. A remote gives one by its full ID only.
		git.commitReads.set(CODE, { kind: "none", gap: { kind: "partial", message: "" } });
		expect(said(await link("abcdef1"))).toStrictEqual([
			"git_link.incomplete: Commit abcdef1 isn't here, so it is recorded as told, without its subject and files: the local clone was made with a filter, and ShipFR fetches nothing; run `git fetch origin` there to let Git fetch it. Then link it again.",
		]);
		expect(said(await link("a".repeat(40)))[0]).toContain(`git fetch origin ${"a".repeat(40)}`);
		git.commitReads.set(CODE, { kind: "none", gap: { kind: "failed", message: "too slow" } });
		expect(said(await link("abcdef2"))).toStrictEqual([
			"git_link.incomplete: Commit abcdef2 can't be read, so it is recorded as told, without its subject and files: too slow.",
		]);
		// Another repository's commit isn't this clone's to have.
		expect(said(await link("abcdef3", { remote: "https://github.com/acme/other" }))).toStrictEqual(
			[],
		);
	});
});
