import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
	GIT_LINK_NOTE_MAX,
	GIT_LINK_PATHS_MAX,
	type GitLinkAuthor,
	type Outcome,
	type ShipfrError,
} from "@shipfr/contracts";
import { parseSource } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { currentGitLinks, viewGitLink } from "../src/git-links.ts";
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

// SHIP-331.1, ADR 0028: Git links are one Markdown file each in `.shipfr/git-links/`, recorded as told.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const CLI: GitLinkAuthor = { actor: "dana", via: "cli" };
const AGENT: GitLinkAuthor = {
	actor: "ship-cl",
	via: "mcp claude-code",
	agent: "ship-cl",
	session: "019b3fa1-2ce8-7000-8000-0000000000ee",
};
const REPOSITORIES = [
	"repositories:",
	"  - key: atlas",
	"    remote: github.com/acme/atlas",
	"  - key: site",
	"    remote: gitlab.com/acme/site",
];

function atlas(
	issues: Record<string, string> = { "ATL-1-one.md": issueText(1) },
	extra: readonly string[] = REPOSITORIES,
) {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", extra),
	);
	for (const [name, text] of Object.entries(issues)) content.issue(ROOT, name, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	let n = 0;
	const api = createShipfr({
		...ports,
		ids: {
			uuid: () => {
				n += 1;
				return `019b3fa1-2ce8-7000-8000-0000000d${String(n).padStart(4, "0")}`;
			},
		},
	});
	return { api, content, ports };
}

/** A Git link file as a person or another ShipFR wrote it. */
function linkText(
	id: string,
	issue: number,
	changes: Record<string, string | null> = {},
	body = "",
): string {
	const keys: Record<string, string | null> = {
		schema_version: "1",
		uid: `"${uid(800 + Number(id.split("-g")[1]))}"`,
		id: `"${id}"`,
		project_uid: `"${ATLAS_UID}"`,
		issue_uid: `"${uid(issue)}"`,
		kind: "branch",
		branch: '"atl-1-work"',
		source: "told",
		actor: '"asha"',
		via: '"cli"',
		created_at: '"2026-11-30T10:00:00Z"',
		...changes,
	};
	const lines = Object.entries(keys)
		.filter((entry): entry is [string, string] => entry[1] !== null)
		.map(([key, value]) => `${key}: ${value}`);
	return `---\n${lines.join("\n")}\n---\n${body}`;
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

describe("issue link", () => {
	it("writes a pull request link as one new file, attributed, and leaves the issue file as it was", async () => {
		const { api, content, ports } = atlas();
		const before = content.issueBytes(ROOT, "ATL-1-one.md");
		const added = value(
			await api.addGitLink({
				scope,
				ref: "atl-1",
				kind: "pull_request",
				url: "https://GitHub.com/acme/atlas/pull/812/?tab=files#top",
				branch: "atl-1-share-links",
				note: "\n\nOpened for review.\r\n\n",
				author: AGENT,
			}),
		);
		expect(added.link).toMatchObject({
			id: "ATL-1-g1",
			file: ".shipfr/git-links/ATL-1-g1.md",
			kind: "pull_request",
			repository: "atlas",
			remote: "github.com/acme/atlas",
			url: "https://github.com/acme/atlas/pull/812",
			number: 812,
			branch: "atl-1-share-links",
			state: null,
			removed: false,
			source: "told",
			actor: "ship-cl",
			agent: "ship-cl",
			via: "mcp claude-code",
			session: AGENT.session,
			created_at: "2026-11-29T12:34:56Z",
			note: "Opened for review.",
			diagnostics: [],
		});
		expect(content.gitLinkText(ROOT, "ATL-1-g1.md")).toBe(
			[
				"---",
				"schema_version: 1",
				'uid: "019b3fa1-2ce8-7000-8000-0000000d0001"',
				'id: "ATL-1-g1"',
				`project_uid: "${ATLAS_UID}"`,
				`issue_uid: "${uid(1)}"`,
				"kind: pull_request",
				"repository: atlas",
				'remote: "github.com/acme/atlas"',
				'url: "https://github.com/acme/atlas/pull/812"',
				"number: 812",
				'branch: "atl-1-share-links"',
				"source: told",
				'actor: "ship-cl"',
				'agent: "ship-cl"',
				'via: "mcp claude-code"',
				`session: "${AGENT.session}"`,
				'created_at: "2026-11-29T12:34:56Z"',
				"---",
				"Opened for review.",
				"",
			].join("\n"),
		);
		expect(content.issueBytes(ROOT, "ATL-1-one.md")).toStrictEqual(before);
		expect(content.gitLinkWrites).toStrictEqual([{ name: "ATL-1-g1.md", locked: true }]);
		expect(ports.events.changes).toMatchObject([
			{
				kind: "git_link.added",
				origin: "shipfr",
				issue: { uid: uid(1), id: "ATL-1", file: "ATL-1-one.md" },
				actor: "ship-cl",
				agent: "ship-cl",
				git_link: {
					id: "ATL-1-g1",
					file: ".shipfr/git-links/ATL-1-g1.md",
					kind: "pull_request",
					target: "PR #812",
				},
			},
		]);
	});

	it("records a branch and a commit as given, with paths, a repository key and a remote", async () => {
		const { api, content } = atlas();
		const branch = value(
			await api.addGitLink({
				scope,
				ref: "ATL-1",
				kind: "branch",
				branch: "refs/heads/feat/atl-1",
				repository: "atlas",
				paths: ["apps/web/src/share.ts", "packages/core/src/token.ts", "apps/web/src/share.ts"],
				author: CLI,
			}),
		);
		expect(branch.link).toMatchObject({
			id: "ATL-1-g1",
			kind: "branch",
			branch: "feat/atl-1",
			repository: "atlas",
			remote: "github.com/acme/atlas",
			paths: ["apps/web/src/share.ts", "packages/core/src/token.ts"],
		});
		expect(content.gitLinkText(ROOT, "ATL-1-g1.md")).toContain(
			"paths:\n  - apps/web/src/share.ts\n  - packages/core/src/token.ts\n",
		);
		const commit = value(
			await api.addGitLink({
				scope,
				ref: "ATL-1",
				kind: "commit",
				commit: "3310ADC",
				remote: "git@gitlab.com:acme/site.git",
				author: CLI,
			}),
		);
		// A remote a binding has picks its key.
		expect(commit.link).toMatchObject({
			id: "ATL-1-g2",
			commit: "3310adc",
			repository: "site",
			remote: "gitlab.com/acme/site",
		});
		const elsewhere = value(
			await api.addGitLink({
				scope,
				ref: "ATL-1",
				kind: "commit",
				commit: "9d81b07",
				remote: "https://example.org/team/tool",
				author: CLI,
			}),
		);
		expect(elsewhere.link).toMatchObject({ repository: null, remote: "example.org/team/tool" });
	});

	it("works in a project that binds no repository and names none", async () => {
		const { api } = atlas(undefined, []);
		const added = value(
			await api.addGitLink({
				scope,
				ref: "ATL-1",
				kind: "branch",
				branch: "atl-1",
				author: CLI,
			}),
		);
		expect(added.link).toMatchObject({ repository: null, remote: null, branch: "atl-1" });
		const unknown = value(
			await api.addGitLink({
				scope,
				ref: "ATL-1",
				kind: "pull_request",
				url: "https://code.example.org/review/77",
				author: CLI,
			}),
		);
		expect(unknown.link).toMatchObject({
			url: "https://code.example.org/review/77",
			number: null,
			remote: null,
		});
	});

	it("parses the number and remote of GitLab, Bitbucket and Gitea URLs", async () => {
		const { api } = atlas();
		const cases: [string, number, string][] = [
			["https://gitlab.com/acme/site/-/merge_requests/14", 14, "gitlab.com/acme/site"],
			["https://bitbucket.org/acme/api/pull-requests/3", 3, "bitbucket.org/acme/api"],
			["https://codeberg.org/acme/cli/pulls/21", 21, "codeberg.org/acme/cli"],
		];
		for (const [url, number, remote] of cases) {
			const added = value(
				await api.addGitLink({ scope, ref: "ATL-1", kind: "pull_request", url, author: CLI }),
			);
			if (added.link.number !== number || added.link.remote !== remote) {
				expect({ url, number: added.link.number, remote: added.link.remote }).toStrictEqual({
					url,
					number,
					remote,
				});
			}
		}
	});

	it("refuses invalid branches, commits, URLs, paths, repositories and notes, writing nothing", async () => {
		const { api, content } = atlas();
		const refused = async (
			input: Partial<Parameters<typeof api.addGitLink>[0]>,
			field: string,
		): Promise<void> => {
			const outcome = await api.addGitLink({
				scope,
				ref: "ATL-1",
				kind: "branch",
				author: CLI,
				...input,
			} as Parameters<typeof api.addGitLink>[0]);
			const got = error(outcome);
			if (got.code !== "invalid_input" || got.details?.field !== field) {
				expect({ input, code: got.code, field: got.details?.field }).toStrictEqual({
					input,
					code: "invalid_input",
					field,
				});
			}
		};
		for (const branch of ["has space", "a..b", "-x", "x.lock", "x/", "@", "a~1", ""]) {
			await refused({ branch }, "branch");
		}
		await refused({ kind: "commit", commit: "xyz1234" }, "commit");
		await refused({ kind: "commit", commit: "abc12" }, "commit");
		await refused({ kind: "commit", commit: "abc1234", branch: "x" }, "commit");
		await refused({ kind: "pull_request", url: "http://github.com/a/b/pull/1" }, "url");
		await refused(
			{ kind: "pull_request", url: "https://dana:secret@github.com/a/b/pull/1" },
			"url",
		);
		await refused({ kind: "pull_request", url: "https://token@github.com/a/b/pull/1" }, "url");
		await refused({ kind: "pull_request", url: "not a url" }, "url");
		await refused({ kind: "pull_request", url: "https://github.com/" }, "url");
		await refused({ branch: "x", repository: "nope" }, "repository");
		await refused({ branch: "x", repository: "atlas", remote: "github.com/other/repo" }, "remote");
		await refused({ branch: "x", remote: "/local/folder" }, "remote");
		const leaked = error(
			await api.addGitLink({
				scope,
				ref: "ATL-1",
				kind: "pull_request",
				url: "https://dana:hunter2@github.com/a/b/pull/1",
				author: CLI,
			}),
		);
		expect(JSON.stringify(leaked)).not.toContain("hunter2");
		const remoteLeak = error(
			await api.addGitLink({
				scope,
				ref: "ATL-1",
				kind: "branch",
				branch: "x",
				remote: "https://dana:hunter2@/no-host",
				author: CLI,
			}),
		);
		expect(JSON.stringify(remoteLeak)).not.toContain("hunter2");
		await refused(
			{
				kind: "pull_request",
				url: "https://github.com/acme/atlas/pull/2",
				remote: "github.com/x/y",
			},
			"remote",
		);
		await refused({ branch: "x", paths: ["../outside"] }, "paths");
		await refused({ branch: "x", paths: ["/abs/path"] }, "paths");
		await refused(
			{ branch: "x", paths: Array.from({ length: GIT_LINK_PATHS_MAX + 1 }, (_, i) => `f${i}`) },
			"paths",
		);
		await refused({ branch: "x", note: "x".repeat(GIT_LINK_NOTE_MAX + 1) }, "note");
		await refused({ branch: "x", author: { actor: "a\nb", via: "cli" } }, "author.actor");
		expect(
			error(await api.addGitLink({ scope, ref: "ATL-9", kind: "branch", branch: "x", author: CLI }))
				.code,
		).toBe("not_found.issue");
		expect(content.gitLinkWrites).toStrictEqual([]);
	});

	it("numbers past the highest of the issue's names and ids, and under a child's dotted ID", async () => {
		const { api, content } = atlas({
			"ATL-1-one.md": issueText(1),
			"ATL-1.2-child.md": issueText(12, { id: '"ATL-1.2"', parent_uid: `"${uid(1)}"` }),
		});
		content
			.gitLink(ROOT, "ATL-1-g2.md", linkText("ATL-1-g2", 1))
			// A file a person renamed: its id still holds number 5.
			.gitLink(ROOT, "ATL-1-g3.md", linkText("ATL-1-g5", 1));
		const added = value(
			await api.addGitLink({ scope, ref: "ATL-1", kind: "branch", branch: "b", author: CLI }),
		);
		expect(added.link.id).toBe("ATL-1-g6");
		const child = value(
			await api.addGitLink({ scope, ref: "ATL-1.2", kind: "branch", branch: "c", author: CLI }),
		);
		expect(child.link.id).toBe("ATL-1.2-g1");
	});

	it("keeps both links when two writers link one issue at once", async () => {
		const { api, content, ports } = atlas();
		ports.locks.queue = true;
		const [first, second] = await Promise.all([
			api.addGitLink({ scope, ref: "ATL-1", kind: "branch", branch: "one", author: CLI }),
			api.addGitLink({ scope, ref: "ATL-1", kind: "commit", commit: "abcdef1", author: AGENT }),
		]);
		expect(value(first).link.id).toBe("ATL-1-g1");
		expect(value(second).link.id).toBe("ATL-1-g2");
		expect(content.gitLinkWrites.map((write) => write.name)).toStrictEqual([
			"ATL-1-g1.md",
			"ATL-1-g2.md",
		]);
	});

	it("takes the next number when a hand-made file of that name appears before it is written", async () => {
		const { api, content } = atlas();
		let raced = false;
		content.duringGitLinkCreate = (root, name) => {
			if (raced) return;
			raced = true;
			content.gitLink(root, name, linkText("ATL-1-g1", 1, { branch: '"theirs"' }));
		};
		const added = value(
			await api.addGitLink({ scope, ref: "ATL-1", kind: "branch", branch: "mine", author: CLI }),
		);
		expect(added.link.id).toBe("ATL-1-g2");
		expect(content.gitLinkText(ROOT, "ATL-1-g1.md")).toContain('branch: "theirs"');
		expect(content.gitLinkText(ROOT, "ATL-1-g2.md")).toContain('branch: "mine"');
	});

	it("answers a resend with the same idempotency key with the first link, writing once", async () => {
		const { api, content } = atlas();
		const key = "0b5c2f4e-7a1d-4c3b-9e8f-112233445577";
		const input = {
			scope,
			ref: "ATL-1",
			kind: "pull_request" as const,
			url: "https://github.com/acme/atlas/pull/9",
			idempotency_key: key,
		};
		const first = value(await api.addGitLink({ ...input, author: CLI }));
		const again = await api.addGitLink({ ...input, author: AGENT });
		expect(value(again)).toStrictEqual(first);
		expect(again.ok && again.warnings.map((w) => w.code)).toStrictEqual(["idempotency.replayed"]);
		expect(content.gitLinkWrites).toHaveLength(1);
		expect(
			error(
				await api.addGitLink({
					...input,
					url: "https://github.com/acme/atlas/pull/10",
					author: CLI,
				}),
			).code,
		).toBe("conflict.idempotency_reused");
	});
});

describe("reading Git links", () => {
	function linked() {
		const atl = atlas({ "ATL-1-one.md": issueText(1), "ATL-2-two.md": issueText(2) });
		atl.content
			.gitLink(
				ROOT,
				"ATL-1-g1.md",
				linkText("ATL-1-g1", 1, {
					kind: "pull_request",
					branch: null,
					url: '"https://github.com/acme/atlas/pull/5"',
					number: "5",
					created_at: '"2026-11-30T09:00:00Z"',
				}),
			)
			.gitLink(
				ROOT,
				"ATL-1-g2.md",
				linkText("ATL-1-g2", 1, { created_at: '"2026-11-30T10:00:00Z"' }),
			)
			// The same pull request later, told merged: it replaces g1.
			.gitLink(
				ROOT,
				"ATL-1-g3.md",
				linkText("ATL-1-g3", 1, {
					kind: "pull_request",
					branch: null,
					url: '"https://github.com/acme/atlas/pull/5"',
					number: "5",
					state: "merged",
					merge_commit: '"3310adc9e1f0"',
					created_at: '"2026-11-30T11:00:00Z"',
				}),
			)
			// The branch removed.
			.gitLink(
				ROOT,
				"ATL-1-g4.md",
				linkText("ATL-1-g4", 1, { removed: "true", created_at: '"2026-11-30T12:00:00Z"' }),
			)
			.gitLink(
				ROOT,
				"ATL-1-g5.md",
				linkText("ATL-1-g5", 1, {
					branch: '"bad name"',
					created_at: '"2026-11-30T13:00:00Z"',
				}),
			)
			.gitLink(ROOT, "ATL-2-g1.md", linkText("ATL-2-g1", 2));
		return atl;
	}

	it("shows the newest record of each target, without removed ones, and lists every record", async () => {
		const { api } = linked();
		const listed = value(await api.listGitLinks({ scope, ref: "ATL-1" }));
		expect(listed.current.map((link) => [link.id, link.state])).toStrictEqual([
			["ATL-1-g3", "merged"],
		]);
		expect(listed.records.map((link) => link.id)).toStrictEqual([
			"ATL-1-g1",
			"ATL-1-g2",
			"ATL-1-g3",
			"ATL-1-g4",
			"ATL-1-g5",
		]);
		expect(listed.records[3]).toMatchObject({ removed: true, branch: "atl-1-work" });
		expect(listed.records[4]?.diagnostics).toMatchObject([
			{ code: "validation.bad_value", key: "branch" },
		]);
	});

	it("warns when a file's name, in any case, is another ID than its id (ADR 0037 C9)", async () => {
		const { api, content } = atlas();
		const at = (minute: number): Record<string, string> => ({
			created_at: `"2026-11-30T10:0${minute}:00Z"`,
			branch: `"atl-1-work-${minute}"`,
		});
		content
			.gitLink(ROOT, "atl-1-g1.md", linkText("ATL-1-g1", 1, at(1)))
			.gitLink(ROOT, "atl-1-g2.md", linkText("ATL-1-g7", 1, at(2)))
			.gitLink(ROOT, "ATL-1-G3.md", linkText("ATL-1-g3", 1, at(3)))
			.gitLink(ROOT, "ATL-1-g4.md", linkText("ATL-1-g8", 1, at(4)));
		const listed = value(await api.listGitLinks({ scope, ref: "ATL-1" }));
		expect(
			listed.records.map((link) => [link.file, link.id, link.diagnostics.map((d) => d.code)]),
		).toStrictEqual([
			[".shipfr/git-links/atl-1-g1.md", "ATL-1-g1", []],
			[".shipfr/git-links/atl-1-g2.md", "ATL-1-g7", ["identity.file_name_mismatch"]],
			[".shipfr/git-links/ATL-1-G3.md", "ATL-1-g3", []],
			[".shipfr/git-links/ATL-1-g4.md", "ATL-1-g8", ["identity.file_name_mismatch"]],
		]);
		expect(listed.records[1]?.diagnostics[0]).toMatchObject({
			severity: "warning",
			message: "The file is named atl-1-g2.md, but its `id` is ATL-1-g7.",
		});
	});

	it("gives a whole number out of range bad_value, and any other number wrong_type, as files.md says", async () => {
		const { api, content } = atlas();
		const at = (minute: number, changes: Record<string, string>): Record<string, string> => ({
			created_at: `"2026-11-30T10:0${minute}:00Z"`,
			branch: `"atl-1-work-${minute}"`,
			...changes,
		});
		content
			.gitLink(ROOT, "ATL-1-g1.md", linkText("ATL-1-g1", 1, at(1, { number: "0" })))
			.gitLink(ROOT, "ATL-1-g2.md", linkText("ATL-1-g2", 1, at(2, { paths_truncated: "-1" })))
			.gitLink(ROOT, "ATL-1-g3.md", linkText("ATL-1-g3", 1, at(3, { number: "1.5" })))
			.gitLink(ROOT, "ATL-1-g4.md", linkText("ATL-1-g4", 1, at(4, { paths_truncated: '"2"' })))
			.gitLink(ROOT, "ATL-1-g5.md", linkText("ATL-1-g5", 1, at(5, { number: "9007199254740992" })))
			.gitLink(ROOT, "ATL-1-g6.md", linkText("ATL-1-g6", 1, at(6, { paths_truncated: "0" })));
		const listed = value(await api.listGitLinks({ scope, ref: "ATL-1" }));
		expect(
			listed.records.map((link) => link.diagnostics.map((d) => [d.code, d.key])),
		).toStrictEqual([
			[["validation.bad_value", "number"]],
			[["validation.bad_value", "paths_truncated"]],
			[["validation.wrong_type", "number"]],
			[["validation.wrong_type", "paths_truncated"]],
			[["validation.bad_value", "number"]],
			[],
		]);
	});

	it("carries them on issue show, warns of a record with errors, and never changes the revision", async () => {
		const { api } = linked();
		const before = value(await api.showIssue({ scope, ref: "ATL-1" }));
		const shown = await api.showIssue({ scope, ref: "ATL-1" });
		expect(value(shown).git_links).toMatchObject({
			current: [{ id: "ATL-1-g3", merge_commit: "3310adc9e1f0" }],
			records: 5,
			invalid: [{ id: "ATL-1-g5" }],
		});
		expect(shown.ok && shown.warnings.map((w) => w.code)).toStrictEqual(["git_links.invalid"]);
		await api.addGitLink({ scope, ref: "ATL-1", kind: "branch", branch: "next", author: CLI });
		expect(value(await api.showIssue({ scope, ref: "ATL-1" })).issue.revision).toBe(
			before.issue.revision,
		);
		const other = value(await api.showIssue({ scope, ref: "ATL-2" }));
		expect(other.git_links?.current.map((link) => link.id)).toStrictEqual(["ATL-2-g1"]);
	});

	it("shows an issue without links as none, and warns when the folder can't be read", async () => {
		const { api, content } = atlas();
		expect(value(await api.showIssue({ scope, ref: "ATL-1" })).git_links).toStrictEqual({
			current: [],
			records: 0,
			invalid: [],
			derived: [],
		});
		content.unlistableGitLinks.set(ROOT, "permission denied");
		const shown = await api.showIssue({ scope, ref: "ATL-1" });
		expect(shown.ok && shown.warnings.map((w) => w.code)).toStrictEqual(["git_links.unreadable"]);
	});

	it("reads a malformed or unreadable file as a record with errors, never failing the show", async () => {
		const { api, content } = atlas();
		content
			.gitLink(ROOT, "ATL-1-g1.md", "---\nkind: [unclosed\n---\n")
			.gitLink(ROOT, "ATL-1-g2.md", "permission denied", true)
			.gitLink(ROOT, "ATL-1-g3.md", linkText("ATL-1-g3", 1, { kind: "commit", branch: null }));
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.git_links?.current).toStrictEqual([]);
		// Ordered by time: the files without one go last, by number.
		expect(shown.git_links?.invalid.map((link) => link.id)).toStrictEqual([
			"ATL-1-g3",
			"ATL-1-g1",
			"ATL-1-g2",
		]);
		expect(shown.git_links?.invalid[0]?.diagnostics).toMatchObject([
			{ code: "validation.missing_key", message: "`commit` is required for a commit link." },
		]);
	});
});

describe("a Git link write that stopped mid-way", () => {
	const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-1122334455bb";
	const stopped = (): PortFailure =>
		new PortFailure({ code: "store.locked", message: "the process stopped here" });
	const input = {
		scope,
		ref: "ATL-1",
		kind: "branch" as const,
		branch: "atl-1",
		author: CLI,
		idempotency_key: KEY,
	};

	it("is rolled forward by the next write when it landed: a resend gets the planned answer, written once", async () => {
		const { api, content, ports } = atlas();
		ports.runtime.endFailure = stopped();
		expect(error(await api.addGitLink(input)).code).toBe("store.locked");
		ports.runtime.endFailure = undefined;
		expect([...ports.runtime.writes.values()]).toMatchObject([
			{ operation: "git_link.add", file: "ATL-1-g1.md", expectedRevision: null },
		]);
		const again = value(await api.addGitLink(input));
		expect(again.link).toMatchObject({ id: "ATL-1-g1", branch: "atl-1" });
		expect(content.gitLinkWrites).toHaveLength(1);
		expect(content.settled).toMatchObject([{ file: "ATL-1-g1.md", direction: "forward" }]);
		expect(ports.runtime.writes.size).toBe(0);
	});

	it("is rolled back when it never landed, and the resend writes it once", async () => {
		const { api, content, ports } = atlas();
		ports.runtime.endFailure = stopped();
		await api.addGitLink(input);
		ports.runtime.endFailure = undefined;
		content.gitLinks.get(ROOT)?.delete("ATL-1-g1.md");
		const again = value(await api.addGitLink(input));
		expect(again.link.id).toBe("ATL-1-g1");
		expect(content.settled).toMatchObject([{ direction: "back" }]);
		expect(content.gitLinkWrites).toHaveLength(2);
	});
});

describe("ADR 0028's examples", () => {
	const adr = readFileSync(
		fileURLToPath(
			new URL("../../../docs/adr/0028-git-links-are-one-markdown-file-each.md", import.meta.url),
		),
		"utf8",
	).split("\n");
	const example = (name: string) => {
		const marker = adr.indexOf(`<!-- fixture: ${name}.md -->`);
		const end = adr.indexOf("````", marker + 2);
		const text = `${adr.slice(marker + 2, end).join("\n")}\n`;
		return viewGitLink(
			`${name}.md`,
			{ kind: "read", source: parseSource(new TextEncoder().encode(text)), modifiedAt: null },
			{
				uid: "019b3fa1-2ce8-7000-8000-000000000001",
				descriptor: { file: ".shipfr/project.md", revision: null },
			},
		);
	};

	it("reads the four valid records and the one with errors, and picks the current links as the ADR says", () => {
		const files = ["ATL-44-g1", "ATL-44-g2", "ATL-44-g3", "ATL-44-g4", "ATL-44-g5"].map(example);
		expect(files.map((file) => file.valid)).toStrictEqual([true, true, true, true, false]);
		expect(files[4]?.view.diagnostics.map((d) => [d.code, d.key])).toStrictEqual([
			// In file order: `url` is missing for the kind, located at `kind`.
			["validation.missing_key", "kind"],
			["validation.bad_value", "branch"],
			["validation.bad_value", "commit"],
			["validation.bad_value", "source"],
		]);
		expect(currentGitLinks(files).map((link) => link.id)).toStrictEqual(["ATL-44-g2", "ATL-44-g3"]);
	});
});
