import type { AddGitLinkInput, GitLinkAuthor, Outcome, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// SHIP-331.3, ADR 0028: a later word on a link's target is a new record that wins (a pull request's state and merge
// commit, a removal), a repeat writes nothing, and one issue's read words each link with local Git's answer.

const ROOT = "/dev/atlas";
const CODE = "/code/atlas";
const CODE_GIT = "/code/atlas/.git";
const scope = { cwd: ROOT };
const DANA: GitLinkAuthor = { actor: "dana", via: "cli" };
const LEE: GitLinkAuthor = { actor: "lee", via: "cli" };
const PR = "https://github.com/acme/atlas/pull/812";
const MERGE = "3310adc9e1f04b7a8c2d5e6f708192a3b4c5d6e7";
const HEAD = "4f2c9e1d0a7b3e5f60c1d2e3f4a5b6c7d8e9f001";

function atlas({ bound = true }: { bound?: boolean } = {}) {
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
	content.issue(ROOT, "ATL-2-two.md", issueText(2));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({
			uid: ATLAS_UID,
			path: ROOT,
			added_at: "2026-11-01T09:00:00Z",
			...(bound ? { bindings: [{ key: "atlas", common_dir: CODE_GIT, path: CODE }] } : {}),
		}),
	);
	ports.git.add(CODE, CODE_GIT, "main");
	ports.git.origins.set(CODE_GIT, "git@github.com:acme/atlas.git");
	let n = 0;
	const api = createShipfr({
		...ports,
		ids: {
			uuid: () => {
				n += 1;
				return `019b4a10-7c00-7000-8000-${String(500 + n).padStart(12, "0")}`;
			},
		},
	});
	return { api, content, ports, git: ports.git };
}

type LinkInput = Omit<AddGitLinkInput, "scope" | "ref" | "author">;

function link(
	api: ReturnType<typeof atlas>["api"],
	input: LinkInput,
	author: GitLinkAuthor = DANA,
	ref = "ATL-1",
) {
	return api.addGitLink({ scope, ref, author, ...input });
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

/** Commits the bound repository has, and which of them are in `main`. */
function repository(
	git: ReturnType<typeof atlas>["git"],
	inMain: string[],
	elsewhere: string[] = [],
) {
	git.commits.set(
		CODE_GIT,
		[...inMain, ...elsewhere].map((commit) => ({
			kind: "commit",
			commit,
			subject: null,
			paths: [],
		})),
	);
	git.ancestors.set(CODE_GIT, new Map([["main", inMain]]));
}

describe("a pull request's state, merge commit and history", () => {
	it("writes a record per change, carries the rest forward, answers a repeat unchanged, and words who told it", async () => {
		const { api, content, ports } = atlas();
		const added = value(await link(api, { kind: "pull_request", url: PR, branch: "atl-1" }));
		expect(added.change).toBe("added");
		const open = value(await link(api, { kind: "pull_request", url: PR, state: "open" }, LEE));
		expect(open).toMatchObject({
			change: "changed",
			link: { id: "ATL-1-g2", state: "open", branch: "atl-1" },
		});
		const merged = value(
			await link(api, { kind: "pull_request", url: PR, merge_commit: MERGE.slice(0, 12) }),
		);
		// A merge commit told without a state says the pull request merged; the head branch is carried forward.
		expect(merged).toMatchObject({
			change: "changed",
			link: { id: "ATL-1-g3", state: "merged", merge_commit: MERGE.slice(0, 12), branch: "atl-1" },
		});
		expect(content.gitLinkText(ROOT, "ATL-1-g3.md")).toContain(
			'branch: "atl-1"\nstate: merged\nmerge_commit: "3310adc9e1f0"\nsource: told',
		);
		const writes = content.gitLinkWrites.length;
		const events = ports.events.changes.length;
		const repeat = value(await link(api, { kind: "pull_request", url: PR, state: "merged" }, LEE));
		expect(repeat).toMatchObject({ change: "unchanged", link: { id: "ATL-1-g3" } });
		expect(content.gitLinkWrites).toHaveLength(writes);
		expect(ports.events.changes).toHaveLength(events);

		const listed = value(await api.listGitLinks({ scope, ref: "ATL-1" }));
		expect(listed.current.map((view) => view.id)).toStrictEqual(["ATL-1-g3"]);
		expect(listed.records.map((view) => [view.id, view.state])).toStrictEqual([
			["ATL-1-g1", null],
			["ATL-1-g2", "open"],
			["ATL-1-g3", "merged"],
		]);
		expect(listed.current[0]?.proof).toMatch(
			/^merged \(told by dana\); merge commit 3310adc9e1f0 is /,
		);

		// Closed drops the merge commit; a later merged is told by whoever said it.
		const closed = value(await link(api, { kind: "pull_request", url: PR, state: "closed" }, LEE));
		expect(closed.link).toMatchObject({ state: "closed", merge_commit: null });
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.git_links?.current[0]?.proof).toBe("closed (told by lee)");
	});

	it("says state not told until someone tells it, and a new note alone is a change", async () => {
		const { api } = atlas();
		value(await link(api, { kind: "pull_request", url: PR }));
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.git_links?.current[0]).toMatchObject({ proof: "state not told", local: null });
		const noted = value(await link(api, { kind: "pull_request", url: PR, note: "Reviewed." }));
		expect(noted.change).toBe("changed");
		// The note isn't carried forward, and leaving it out says nothing new.
		expect(value(await link(api, { kind: "pull_request", url: PR })).change).toBe("unchanged");
	});

	it("records the events and activity of a change, with its state", async () => {
		const { api, ports } = atlas();
		value(await link(api, { kind: "pull_request", url: PR }));
		value(await link(api, { kind: "pull_request", url: PR, state: "merged" }));
		value(
			await api.addGitLink({ scope, ref: "ATL-1", link: "ATL-1-g1", removed: true, author: DANA }),
		);
		expect(ports.events.changes).toMatchObject([
			{ git_link: { id: "ATL-1-g1", change: "added", state: null, target: "PR #812" } },
			{ git_link: { id: "ATL-1-g2", change: "changed", state: "merged" } },
			{ git_link: { id: "ATL-1-g3", change: "removed", state: null } },
		]);
	});
});

describe("carrying facts forward", () => {
	it("keeps a told branch's paths and a told commit's paths when a change leaves them out", async () => {
		const { api } = atlas({ bound: false });
		value(
			await link(api, { kind: "branch", branch: "atl-1", repository: "atlas", paths: ["a.ts"] }),
		);
		const noted = value(
			await link(api, { kind: "branch", branch: "atl-1", repository: "atlas", note: "Rebased." }),
		);
		expect(noted).toMatchObject({
			change: "changed",
			link: { paths: ["a.ts"], note: "Rebased." },
		});
		// The same note again says nothing new.
		const same = await link(api, {
			kind: "branch",
			branch: "atl-1",
			repository: "atlas",
			note: "Rebased.\r\n\n",
		});
		expect(value(same).change).toBe("unchanged");
		const moved = value(
			await link(api, { kind: "branch", branch: "atl-1", repository: "atlas", paths: ["b.ts"] }),
		);
		expect(moved).toMatchObject({ change: "changed", link: { paths: ["b.ts"] } });
		value(await link(api, { kind: "commit", commit: "abcdef1234567", paths: ["c.ts"] }));
		// A short ID names the same commit.
		const again = value(await link(api, { kind: "commit", commit: "abcdef1" }));
		expect(again).toMatchObject({ change: "unchanged", link: { commit: "abcdef1234567" } });
	});
});

describe("removing a link", () => {
	it("writes a removal by link ID or by target, keeps the history, and re-adds as a new link", async () => {
		const { api, content } = atlas({ bound: false });
		value(await link(api, { kind: "branch", branch: "atl-1", repository: "atlas" }));
		value(await link(api, { kind: "commit", commit: "abcdef1234567" }));
		const removed = value(
			await api.addGitLink({
				scope,
				ref: "ATL-1",
				link: "atl-1-g1",
				removed: true,
				note: "Wrong branch.",
				author: LEE,
			}),
		);
		expect(removed).toMatchObject({
			change: "removed",
			link: {
				id: "ATL-1-g3",
				kind: "branch",
				branch: "atl-1",
				repository: "atlas",
				removed: true,
				actor: "lee",
			},
		});
		expect(content.gitLinkText(ROOT, "ATL-1-g3.md")).toContain("removed: true\nsource: told");
		const byTarget = value(await link(api, { kind: "commit", commit: "abcdef1", removed: true }));
		expect(byTarget).toMatchObject({ change: "removed", link: { commit: "abcdef1234567" } });
		const listed = value(await api.listGitLinks({ scope, ref: "ATL-1" }));
		expect(listed.current).toStrictEqual([]);
		expect(listed.records).toHaveLength(4);
		// Removing it again writes nothing; removing what was never linked is not found.
		const writes = content.gitLinkWrites.length;
		expect(
			value(
				await link(api, { kind: "branch", branch: "atl-1", repository: "atlas", removed: true }),
			).change,
		).toBe("unchanged");
		expect(content.gitLinkWrites).toHaveLength(writes);
		expect(
			error(await link(api, { kind: "branch", branch: "never", removed: true })),
		).toMatchObject({
			code: "not_found.git_link",
		});
		expect(
			error(
				await api.addGitLink({
					scope,
					ref: "ATL-1",
					link: "ATL-1-g9",
					removed: true,
					author: DANA,
				}),
			),
		).toMatchObject({ code: "not_found.git_link", details: { link: "ATL-1-g9" } });
		// Another issue's link ID is not this issue's.
		value(await link(api, { kind: "branch", branch: "two" }, DANA, "ATL-2"));
		expect(
			error(
				await api.addGitLink({
					scope,
					ref: "ATL-1",
					link: "ATL-2-g1",
					removed: true,
					author: DANA,
				}),
			).code,
		).toBe("not_found.git_link");
		const back = value(await link(api, { kind: "branch", branch: "atl-1", repository: "atlas" }));
		expect(back).toMatchObject({ change: "added", link: { id: "ATL-1-g5", removed: false } });
	});

	it("changes a pull request named by its link ID", async () => {
		const { api } = atlas();
		value(await link(api, { kind: "pull_request", url: PR }));
		const merged = value(
			await api.addGitLink({
				scope,
				ref: "ATL-1",
				link: "ATL-1-g1",
				state: "merged",
				author: DANA,
			}),
		);
		expect(merged).toMatchObject({
			change: "changed",
			link: { url: PR, number: 812, state: "merged" },
		});
	});
});

describe("what a change may be given", () => {
	it.each<[LinkInput, string]>([
		[{ kind: "branch", branch: "a", state: "merged" }, "state"],
		[{ kind: "commit", commit: "abcdef1", merge_commit: "abcdef1" }, "merge_commit"],
		[{ kind: "pull_request", url: PR, state: "closed", merge_commit: "abcdef1" }, "merge_commit"],
		[{ kind: "pull_request", url: PR, state: "done" as "open" }, "state"],
		[{ kind: "pull_request", url: PR, merge_commit: "xyz" }, "merge_commit"],
		[{ kind: "pull_request", url: PR, removed: true, state: "open" }, "state"],
		[{ kind: "branch", branch: "a", removed: true, paths: ["a.ts"] }, "paths"],
		[{ kind: "branch", branch: "a", removed: "yes" as unknown as boolean }, "removed"],
		[{ checkout: true, state: "open" }, "state"],
		[{ checkout: true, removed: true }, "removed"],
		[{ link: "ATL-1-g1", kind: "branch" }, "kind"],
		[{ link: "ATL-1-g1", repository: "atlas" }, "repository"],
		[{ link: "not an id" }, "link"],
	])("refuses %j as invalid_input on %s, writing nothing", async (input, field) => {
		const { api, content } = atlas();
		expect(error(await link(api, input))).toMatchObject({
			code: "invalid_input",
			details: { field },
		});
		expect(content.gitLinkWrites).toStrictEqual([]);
	});

	it("refuses a state on a branch named by its link ID", async () => {
		const { api } = atlas();
		value(await link(api, { kind: "branch", branch: "a" }));
		expect(
			error(
				await api.addGitLink({
					scope,
					ref: "ATL-1",
					link: "ATL-1-g1",
					state: "merged",
					author: DANA,
				}),
			),
		).toMatchObject({ code: "invalid_input", details: { field: "state" } });
	});
});

describe("two changes, a stopped write and a malformed record", () => {
	it("keeps both changes made at once, the later one current; the same change twice at once writes once", async () => {
		const { api, content, ports } = atlas();
		value(await link(api, { kind: "pull_request", url: PR }));
		ports.locks.queue = true;
		const [open, merged] = await Promise.all([
			link(api, { kind: "pull_request", url: PR, state: "open" }),
			link(api, { kind: "pull_request", url: PR, state: "merged" }, LEE),
		]);
		expect([value(open).change, value(merged).change]).toStrictEqual(["changed", "changed"]);
		const listed = value(await api.listGitLinks({ scope, ref: "ATL-1" }));
		expect(listed.current.map((view) => [view.id, view.state])).toStrictEqual([
			["ATL-1-g3", "merged"],
		]);
		const writes = content.gitLinkWrites.length;
		const [a, b] = await Promise.all([
			link(api, { kind: "pull_request", url: PR, state: "closed" }),
			link(api, { kind: "pull_request", url: PR, state: "closed" }),
		]);
		expect([value(a).change, value(b).change]).toStrictEqual(["changed", "unchanged"]);
		expect(content.gitLinkWrites).toHaveLength(writes + 1);
	});

	it("rolls a stopped change forward: the keyed resend gets the planned change, written once", async () => {
		const { api, content, ports } = atlas();
		value(await link(api, { kind: "pull_request", url: PR }));
		const input = {
			kind: "pull_request" as const,
			url: PR,
			state: "merged" as const,
			idempotency_key: "0b5c2f4e-7a1d-4c3b-9e8f-1122334455cc",
		};
		ports.runtime.endFailure = new PortFailure({
			code: "store.locked",
			message: "the process stopped here",
		});
		expect(error(await link(api, input)).code).toBe("store.locked");
		ports.runtime.endFailure = undefined;
		const again = value(await link(api, input));
		expect(again).toMatchObject({ change: "changed", link: { id: "ATL-1-g2", state: "merged" } });
		expect(content.gitLinkWrites).toHaveLength(2);
	});

	it("passes over a malformed record of the target: the change is against the newest valid one", async () => {
		const { api, content } = atlas();
		value(await link(api, { kind: "pull_request", url: PR, state: "open" }));
		content.gitLink(
			ROOT,
			"ATL-1-g2.md",
			[
				"---",
				"schema_version: 1",
				`uid: "${uid(902)}"`,
				'id: "ATL-1-g2"',
				`project_uid: "${ATLAS_UID}"`,
				`issue_uid: "${uid(1)}"`,
				"kind: pull_request",
				`url: "${PR}"`,
				"state: maybe",
				"source: told",
				'actor: "kim"',
				'via: "cli"',
				'created_at: "2026-12-06T23:00:00Z"',
				"---",
				"",
			].join("\n"),
		);
		expect(value(await link(api, { kind: "pull_request", url: PR, state: "open" })).change).toBe(
			"unchanged",
		);
		const shown = await api.showIssue({ scope, ref: "ATL-1" });
		expect(shown.ok && shown.warnings.map((w) => w.code)).toStrictEqual(["git_links.invalid"]);
		expect(value(shown).git_links?.current.map((view) => [view.id, view.proof])).toStrictEqual([
			["ATL-1-g1", "open (told by dana)"],
		]);
	});
});

describe("local Git, for one issue's read (ADR 0028's table)", () => {
	it("words a merged pull request, a branch named merged and a commit from the bound checkout, one Git call", async () => {
		const { api, git } = atlas();
		repository(git, [MERGE, "abcdef1234567890abcdef1234567890abcdef12"], [HEAD]);
		value(await link(api, { kind: "pull_request", url: PR, merge_commit: MERGE }));
		value(await link(api, { kind: "branch", branch: "merged", repository: "atlas" }));
		git.checkoutReads.set(CODE, {
			kind: "checkout",
			commonDir: CODE_GIT,
			gitDir: CODE_GIT,
			root: CODE,
			branch: "atl-1-merged",
			head: HEAD,
			origin: "git@github.com:acme/atlas.git",
			base: "main",
			paths: [],
			dirty: false,
		});
		value(
			await api.addGitLink({
				scope: { cwd: CODE, project: "ATL" },
				ref: "ATL-1",
				checkout: true,
				base: "main",
				author: DANA,
			}),
		);
		value(
			await link(api, {
				kind: "commit",
				commit: "abcdef1234567890abcdef1234567890abcdef12",
				repository: "atlas",
			}),
		);
		value(await link(api, { kind: "commit", commit: "1111111", repository: "atlas" }));
		git.placesCalls.length = 0;
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.git_links?.current.map((view) => [view.kind, view.proof])).toStrictEqual([
			["pull_request", "merged (told by dana); merge commit 3310adc9e1f0 is in local main"],
			["branch", "head not recorded"],
			["branch", "head 4f2c9e1d0a7b is present locally, not in main"],
			["commit", "in local main"],
			["commit", "not found locally"],
		]);
		expect(shown.git_links?.current[0]?.local).toStrictEqual({
			commit: MERGE,
			status: "in_base",
			base: "main",
			reason: null,
			message: null,
		});
		// One `places` call for the one repository, newest first.
		expect(git.placesCalls).toStrictEqual([
			{
				folder: CODE,
				asks: [
					{ commit: "1111111", base: null },
					{ commit: "abcdef1234567890abcdef1234567890abcdef12", base: null },
					{ commit: HEAD, base: "main" },
					{ commit: MERGE, base: null },
				],
			},
		]);
		// Lists ask Git nothing.
		git.placesCalls.length = 0;
		value(await api.listIssues({ scope }));
		expect(git.placesCalls).toStrictEqual([]);
	});

	it("never words a branch merged, whatever its name, when its head is in main", async () => {
		const { api, git } = atlas();
		repository(git, [HEAD]);
		git.checkoutReads.set(CODE, {
			kind: "checkout",
			commonDir: CODE_GIT,
			gitDir: CODE_GIT,
			root: CODE,
			branch: "merged-into-main",
			head: HEAD,
			origin: null,
			base: "main",
			paths: [],
			dirty: false,
		});
		value(
			await api.addGitLink({
				scope: { cwd: CODE, project: "ATL" },
				ref: "ATL-1",
				checkout: true,
				base: "main",
				author: DANA,
			}),
		);
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.git_links?.current[0]?.proof).toBe("head 4f2c9e1d0a7b is in local main");
		expect(shown.git_links?.current[0]?.proof).not.toContain("merged");
	});

	it("says not checked, with the reason: no repository, no Git, a timeout, a missing base, past the newest 20", async () => {
		const { api, git } = atlas({ bound: false });
		value(await link(api, { kind: "commit", commit: "abcdef1", repository: "site" }));
		let shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.git_links?.current[0]?.proof).toBe("not checked (no local repository for it)");
		expect(git.placesCalls).toStrictEqual([]);

		// A commit naming no repository asks the caller's folder.
		const caller = { cwd: CODE, project: "ATL" };
		value(
			await api.addGitLink({
				scope: caller,
				ref: "ATL-2",
				kind: "commit",
				commit: "2222222",
				author: DANA,
			}),
		);
		git.placesReads.set(CODE, { kind: "unavailable", message: "git took longer than 5000 ms" });
		shown = value(await api.showIssue({ scope: caller, ref: "ATL-2" }));
		expect(shown.git_links?.current[0]).toMatchObject({
			proof: "not checked (git took longer than 5000 ms)",
			local: {
				status: "not_checked",
				reason: "git_unavailable",
				message: "git took longer than 5000 ms",
			},
		});
		git.placesReads.set(CODE, {
			kind: "places",
			places: [{ status: "base_not_found", base: "trunk" }],
		});
		shown = value(await api.showIssue({ scope: caller, ref: "ATL-2" }));
		expect(shown.git_links?.current[0]?.proof).toBe("not checked (base trunk not found locally)");
		// A clone made with a depth: what it can't know is never worded as a fact.
		git.placesReads.set(CODE, {
			kind: "places",
			places: [{ status: "unknown", base: "origin/main" }],
		});
		shown = value(await api.showIssue({ scope: caller, ref: "ATL-2" }));
		const cut =
			"the local clone's history is cut; run `git fetch --unshallow` there to bring the rest";
		expect(shown.git_links?.current[0]).toMatchObject({
			proof: `not checked (${cut})`,
			local: {
				status: "not_checked",
				base: "origin/main",
				reason: "incomplete_clone",
				message: cut,
			},
		});
		git.placesReads.set(CODE, { kind: "places", places: [{ status: "no_base" }] });
		shown = value(await api.showIssue({ scope: caller, ref: "ATL-2" }));
		expect(shown.git_links?.current[0]?.proof).toBe("not checked (no base branch)");
		git.placesReads.delete(CODE);
		// Outside any repository.
		shown = value(
			await api.showIssue({ scope: { cwd: "/elsewhere", project: "ATL" }, ref: "ATL-2" }),
		);
		expect(shown.git_links?.current[0]?.proof).toBe("not checked (no local repository for it)");
	});

	it("checks only the newest 20 commits", async () => {
		const { api, git } = atlas();
		for (let n = 1; n <= 21; n += 1) {
			value(
				await link(api, {
					kind: "commit",
					commit: `${String(n).padStart(7, "0")}`,
					repository: "atlas",
				}),
			);
		}
		git.placesCalls.length = 0;
		const listed = value(await api.listGitLinks({ scope, ref: "ATL-1" }));
		expect(git.placesCalls).toHaveLength(1);
		expect(git.placesCalls[0]?.asks).toHaveLength(20);
		expect(listed.current[0]?.proof).toBe("not checked (only the newest 20 commits are checked)");
		expect(listed.current[1]?.proof).toBe("not found locally");
	});
});

describe("links an issue's executions name", () => {
	const execution = (n: number, entries: string[]) =>
		[
			"---",
			"schema_version: 1",
			`uid: "${uid(0x700 + n)}"`,
			`id: "ATL-1-e${n}"`,
			`project_uid: "${ATLAS_UID}"`,
			`issue_uid: "${uid(1)}"`,
			'actor: "ship-cl"',
			'via: "cli"',
			`generation: ${n}`,
			'started_at: "2026-12-01T10:00:00Z"',
			"---",
			"",
			...entries,
		].join("\n");

	it("derives each execution's newest Handoff or Submitted branch and revision, never merged, never a record", async () => {
		const { api, content, git } = atlas();
		repository(git, [MERGE]);
		content.execution(
			ROOT,
			"ATL-1-e1.md",
			execution(1, [
				"## Handoff 1",
				"",
				"- At: 2026-12-01T11:00:00Z",
				"- Branch: atl-1-old",
				"- Revision: 1111111",
				"",
				"Over to you.",
				"",
			]),
		);
		content.execution(
			ROOT,
			"ATL-1-e2.md",
			execution(2, [
				"## Handoff 1",
				"",
				"- At: 2026-12-02T11:00:00Z",
				"- Branch: atl-1",
				"",
				"Half.",
				"",
				"## Submitted",
				"",
				"- At: 2026-12-02T12:00:00Z",
				"- Branch: merged",
				`- Revision: ${MERGE}`,
				"- To: review",
				"",
				"Done.",
				"",
			]),
		);
		content.execution(
			ROOT,
			"ATL-1-e3.md",
			execution(3, ["## Progress 1", "", "- At: 2026-12-03T10:00:00Z", "", "Started.", ""]),
		);
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.git_links?.records).toBe(0);
		expect(shown.git_links?.derived).toStrictEqual([
			{
				execution: "ATL-1-e2",
				entry: "Submitted",
				at: "2026-12-02T12:00:00Z",
				branch: "merged",
				revision: MERGE,
				local: { commit: MERGE, status: "in_base", base: "main", reason: null, message: null },
				proof: "revision 3310adc9e1f0 is in local main",
			},
			{
				execution: "ATL-1-e1",
				entry: "Handoff 1",
				at: "2026-12-01T11:00:00Z",
				branch: "atl-1-old",
				revision: "1111111",
				local: { commit: "1111111", status: "not_found", base: null, reason: null, message: null },
				proof: "revision 1111111 is not found locally",
			},
		]);
		const listed = value(await api.listGitLinks({ scope, ref: "ATL-1" }));
		expect(listed.derived.map((d) => d.execution)).toStrictEqual(["ATL-1-e2", "ATL-1-e1"]);
	});
});
