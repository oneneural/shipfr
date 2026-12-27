import {
	COMMENT_BODY_MAX,
	type CommentAuthor,
	type Outcome,
	type ShipfrError,
} from "@shipfr/contracts";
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

// SHIP-300.4, ADR 0021: comments are one Markdown file each in `.shipfr/comments/`.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const CLI: CommentAuthor = { actor: "dana", via: "cli" };
const AGENT: CommentAuthor = {
	actor: "ship-cl",
	via: "mcp claude-code",
	agent: "ship-cl",
	session: "019b3fa1-2ce8-7000-8000-0000000000ee",
};

function atlas(issues: Record<string, string> = { "ATL-1-one.md": issueText(1) }) {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	for (const [name, text] of Object.entries(issues)) content.issue(ROOT, name, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	// A new UID each time, so two comments never share one.
	let n = 0;
	const api = createShipfr({
		...ports,
		ids: {
			uuid: () => {
				n += 1;
				return `019b3fa1-2ce8-7000-8000-0000000c${String(n).padStart(4, "0")}`;
			},
		},
	});
	return { api, content, ports };
}

/** A comment file as a person, an import or an earlier ShipFR wrote it. */
function commentText(
	id: string,
	issue: number,
	changes: Record<string, string | null> = {},
	body = "A comment.\n",
): string {
	const keys: Record<string, string | null> = {
		schema_version: "1",
		uid: `"${uid(900 + Number(id.split("-c")[1]))}"`,
		id: `"${id}"`,
		project_uid: `"${ATLAS_UID}"`,
		issue_uid: `"${uid(issue)}"`,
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

describe("issue comment", () => {
	it("writes one new file, attributed, numbered c1, and leaves the issue file as it was", async () => {
		const { api, content, ports } = atlas();
		const before = content.issueBytes(ROOT, "ATL-1-one.md");
		const added = value(
			await api.addComment({
				scope,
				ref: "atl-1",
				body: "\n\nLooks good.\r\nShip it.\n\n",
				author: AGENT,
			}),
		);
		expect(added.comment).toMatchObject({
			id: "ATL-1-c1",
			file: ".shipfr/comments/ATL-1-c1.md",
			actor: "ship-cl",
			agent: "ship-cl",
			via: "mcp claude-code",
			session: AGENT.session,
			created_at: "2026-11-29T12:34:56Z",
			reply_to: null,
			body: "Looks good.\nShip it.",
		});
		expect(added.issue).toStrictEqual({ uid: uid(1), id: "ATL-1" });
		expect(content.commentText(ROOT, "ATL-1-c1.md")).toBe(
			[
				"---",
				"schema_version: 1",
				'uid: "019b3fa1-2ce8-7000-8000-0000000c0001"',
				'id: "ATL-1-c1"',
				`project_uid: "${ATLAS_UID}"`,
				`issue_uid: "${uid(1)}"`,
				'actor: "ship-cl"',
				'agent: "ship-cl"',
				'via: "mcp claude-code"',
				`session: "${AGENT.session}"`,
				'created_at: "2026-11-29T12:34:56Z"',
				"---",
				"Looks good.",
				"Ship it.",
				"",
			].join("\n"),
		);
		expect(content.issueBytes(ROOT, "ATL-1-one.md")).toStrictEqual(before);
		expect(content.commentWrites).toStrictEqual([{ name: "ATL-1-c1.md", locked: true }]);
		expect(ports.events.changes).toMatchObject([
			{
				kind: "comment.added",
				origin: "shipfr",
				issue: { uid: uid(1), id: "ATL-1", file: "ATL-1-one.md" },
				actor: "ship-cl",
				agent: "ship-cl",
				comment: { id: "ATL-1-c1", file: ".shipfr/comments/ATL-1-c1.md" },
			},
		]);
	});

	it("says in its event that a page's comment was made on the web, and nothing of the others (SHIP-428)", async () => {
		const { api, ports } = atlas();
		value(await api.addComment({ scope, ref: "ATL-1", body: "Here.", author: CLI }));
		value(
			await api.addComment({
				scope,
				ref: "ATL-1",
				body: "There.",
				author: { actor: "dana", via: "web" },
			}),
		);
		const [cli, web] = ports.events.changes;
		expect(cli).not.toHaveProperty("via");
		expect(web).toMatchObject({ kind: "comment.added", actor: "dana", via: "web" });
	});

	it("needs an author from every caller the service doesn't name one for (SHIP-428)", async () => {
		const { api, content } = atlas();
		const refused = await api.addComment({ scope, ref: "ATL-1", body: "Whose?" });
		expect(refused).toMatchObject({
			ok: false,
			error: { code: "invalid_input", details: { field: "author" } },
		});
		expect(content.commentWrites).toStrictEqual([]);
	});

	it("numbers past the highest of the issue's names and ids, and ignores other issues' comments", async () => {
		const { api, content } = atlas({
			"ATL-1-one.md": issueText(1),
			"ATL-10-ten.md": issueText(10),
		});
		content
			.comment(ROOT, "ATL-1-c2.md", commentText("ATL-1-c2", 1))
			.comment(ROOT, "atl-1-c3.md", commentText("ATL-1-c3", 1))
			// A file a person renamed: its id still holds number 7.
			.comment(ROOT, "ATL-1-c4.md", commentText("ATL-1-c7", 1))
			.comment(ROOT, "ATL-10-c9.md", commentText("ATL-10-c9", 10));
		const added = value(await api.addComment({ scope, ref: "ATL-1", body: "Next.", author: CLI }));
		expect(added.comment.id).toBe("ATL-1-c8");
		const ten = value(await api.addComment({ scope, ref: "ATL-10", body: "Ten.", author: CLI }));
		expect(ten.comment.id).toBe("ATL-10-c10");
	});

	it("numbers a child's comments under its dotted ID", async () => {
		const { api } = atlas({
			"ATL-1-one.md": issueText(1),
			"ATL-1.2-child.md": issueText(12, { id: '"ATL-1.2"', parent_uid: `"${uid(1)}"` }),
		});
		value(await api.addComment({ scope, ref: "ATL-1", body: "Parent.", author: CLI }));
		const child = value(
			await api.addComment({ scope, ref: "ATL-1.2", body: "Child.", author: CLI }),
		);
		expect(child.comment.id).toBe("ATL-1.2-c1");
	});

	it("keeps both comments when two writers comment on one issue at once (AC-5)", async () => {
		const { api, content, ports } = atlas();
		ports.locks.queue = true;
		const [first, second] = await Promise.all([
			api.addComment({ scope, ref: "ATL-1", body: "From the founder.", author: CLI }),
			api.addComment({ scope, ref: "ATL-1", body: "From an agent.", author: AGENT }),
		]);
		expect(value(first).comment.id).toBe("ATL-1-c1");
		expect(value(second).comment.id).toBe("ATL-1-c2");
		expect(content.commentText(ROOT, "ATL-1-c1.md")).toContain("\n---\nFrom the founder.\n");
		expect(content.commentText(ROOT, "ATL-1-c2.md")).toContain("\n---\nFrom an agent.\n");
		const listed = value(await api.listComments({ scope, ref: "ATL-1" }));
		expect(listed.comments.map((c) => c.body)).toStrictEqual([
			"From the founder.",
			"From an agent.",
		]);
	});

	it("takes the next number when a file of that name appears before it is written", async () => {
		const { api, content } = atlas();
		let raced = false;
		content.duringCommentCreate = (root, name) => {
			if (raced) return;
			raced = true;
			// Another writer without the lock, or a hand copy, takes the name first.
			content.comment(root, name, commentText("ATL-1-c1", 1, {}, "Theirs.\n"));
		};
		const added = value(await api.addComment({ scope, ref: "ATL-1", body: "Mine.", author: CLI }));
		expect(added.comment.id).toBe("ATL-1-c2");
		expect(content.commentText(ROOT, "ATL-1-c1.md")).toContain("Theirs.");
		expect(content.commentText(ROOT, "ATL-1-c2.md")).toContain("Mine.");
	});

	it("refuses empty or oversized text, a bad author and an unknown issue, writing nothing", async () => {
		const { api, content } = atlas();
		expect(
			error(await api.addComment({ scope, ref: "ATL-1", body: " \n\t\n", author: CLI })),
		).toMatchObject({
			code: "invalid_input",
			details: { field: "body" },
		});
		const long = "x".repeat(COMMENT_BODY_MAX + 1);
		expect(
			error(await api.addComment({ scope, ref: "ATL-1", body: long, author: CLI })),
		).toMatchObject({
			code: "invalid_input",
			details: { field: "body", max_bytes: COMMENT_BODY_MAX },
		});
		expect(
			error(
				await api.addComment({
					scope,
					ref: "ATL-1",
					body: "x",
					author: { actor: "a\nb", via: "cli" },
				}),
			),
		).toMatchObject({ code: "invalid_input", details: { field: "author.actor" } });
		expect(
			error(
				await api.addComment({
					scope,
					ref: "ATL-1",
					body: "x",
					author: { actor: "dana", via: "cli", agent: "Not A Profile" },
				}),
			),
		).toMatchObject({ code: "invalid_input", details: { field: "author.agent" } });
		expect(error(await api.addComment({ scope, ref: "ATL-9", body: "x", author: CLI })).code).toBe(
			"not_found.issue",
		);
		expect(content.commentWrites).toStrictEqual([]);
	});

	it("answers a resend with the same idempotency key with the first comment, writing once", async () => {
		const { api, content } = atlas();
		const key = "0b5c2f4e-7a1d-4c3b-9e8f-112233445566";
		const first = value(
			await api.addComment({
				scope,
				ref: "ATL-1",
				body: "Once.",
				author: CLI,
				idempotency_key: key,
			}),
		);
		// A resend from a new session: the author is not compared.
		const again = await api.addComment({
			scope,
			ref: "ATL-1",
			body: "Once.",
			author: AGENT,
			idempotency_key: key,
		});
		expect(value(again)).toStrictEqual(first);
		expect(again.ok && again.warnings.map((w) => w.code)).toStrictEqual(["idempotency.replayed"]);
		expect(content.commentWrites).toHaveLength(1);
		expect(
			error(
				await api.addComment({
					scope,
					ref: "ATL-1",
					body: "Other.",
					author: CLI,
					idempotency_key: key,
				}),
			).code,
		).toBe("conflict.idempotency_reused");
	});
});

describe("reading comments", () => {
	function threaded() {
		const atl = atlas({ "ATL-1-one.md": issueText(1), "ATL-2-two.md": issueText(2) });
		atl.content
			.comment(
				ROOT,
				"ATL-1-c1.md",
				commentText("ATL-1-c1", 1, { created_at: '"2026-11-30T11:00:00Z"' }),
			)
			.comment(
				ROOT,
				"ATL-1-c2.md",
				commentText(
					"ATL-1-c2",
					1,
					{ created_at: '"2026-11-30T09:00:00Z"', actor: '"lee"' },
					"Earlier.\n",
				),
			)
			.comment(
				ROOT,
				"ATL-1-c3.md",
				commentText(
					"ATL-1-c3",
					1,
					{ created_at: '"2026-11-30T11:00:00Z"', reply_to: `"${uid(902)}"` },
					"An answer.\n",
				),
			)
			// Named for ATL-1, but its issue_uid is ATL-2's: it is ATL-2's, under a wrong name.
			.comment(ROOT, "ATL-1-c4.md", commentText("ATL-1-c4", 2))
			.comment(ROOT, "ATL-1-c5.md", "a folder", true);
		return atl;
	}

	it("lists by created_at, then number, with replies by ID and problems shown", async () => {
		const { api } = threaded();
		const listed = value(await api.listComments({ scope, ref: "ATL-1" }));
		expect(listed.total).toBe(4);
		expect(listed.comments.map((c) => c.id)).toStrictEqual([
			"ATL-1-c2",
			"ATL-1-c1",
			"ATL-1-c3",
			"ATL-1-c5",
		]);
		expect(listed.comments[0]).toMatchObject({ actor: "lee", body: "Earlier." });
		expect(listed.comments[2]?.reply_to).toBe("ATL-1-c2");
		expect(listed.comments[3]).toMatchObject({
			body: null,
			diagnostics: [{ code: "file.unreadable" }],
		});
		const page = value(await api.listComments({ scope, ref: "ATL-1", limit: 2, offset: 1 }));
		expect(page.comments.map((c) => c.id)).toStrictEqual(["ATL-1-c1", "ATL-1-c3"]);
		expect(error(await api.listComments({ scope, ref: "ATL-1", limit: 0 })).code).toBe(
			"invalid_input",
		);
	});

	it("shows the count and the latest 20 on issue show, and a warning when the folder can't be read", async () => {
		const { api, content } = atlas();
		for (let n = 1; n <= 22; n += 1) {
			content.comment(
				ROOT,
				`ATL-1-c${n}.md`,
				commentText(`ATL-1-c${n}`, 1, {
					created_at: `"2026-11-30T10:${String(n).padStart(2, "0")}:00Z"`,
				}),
			);
		}
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.comments?.total).toBe(22);
		expect(shown.comments?.latest.map((c) => c.id)).toStrictEqual(
			Array.from({ length: 20 }, (_, i) => `ATL-1-c${i + 3}`),
		);
		content.unlistableComments.set(ROOT, "permission denied");
		const blind = await api.showIssue({ scope, ref: "ATL-1" });
		expect(value(blind).comments).toStrictEqual({ total: 0, latest: [] });
		expect(blind.ok && blind.warnings.map((w) => w.code)).toContain("comments.unreadable");
	});

	it("warns when a file's name, in any case, is another ID than its id (ADR 0037 C9)", async () => {
		const { api, content } = atlas();
		content
			.comment(ROOT, "atl-1-c1.md", commentText("ATL-1-c1", 1))
			.comment(ROOT, "atl-1-c2.md", commentText("ATL-1-c7", 1))
			.comment(ROOT, "ATL-1-C3.md", commentText("ATL-1-c3", 1))
			.comment(ROOT, "ATL-1-c4.md", commentText("ATL-1-c8", 1));
		const listed = value(await api.listComments({ scope, ref: "ATL-1" }));
		expect(
			listed.comments.map((c) => [c.file, c.id, c.diagnostics.map((d) => d.code)]),
		).toStrictEqual([
			[".shipfr/comments/atl-1-c1.md", "ATL-1-c1", []],
			[".shipfr/comments/ATL-1-C3.md", "ATL-1-c3", []],
			[".shipfr/comments/atl-1-c2.md", "ATL-1-c7", ["identity.file_name_mismatch"]],
			[".shipfr/comments/ATL-1-c4.md", "ATL-1-c8", ["identity.file_name_mismatch"]],
		]);
		expect(listed.comments[2]?.diagnostics[0]).toMatchObject({
			severity: "warning",
			message: "The file is named atl-1-c2.md, but its `id` is ATL-1-c7.",
		});
	});

	it("puts the latest comments in the context pack, newest kept first, and says what was left out", async () => {
		const { api, content } = atlas();
		for (let n = 1; n <= 22; n += 1) {
			content.comment(
				ROOT,
				`ATL-1-c${n}.md`,
				commentText(
					`ATL-1-c${n}`,
					1,
					{ created_at: `"2026-11-30T10:${String(n).padStart(2, "0")}:00Z"` },
					`Comment ${n}.\n`,
				),
			);
		}
		const pack = value(await api.issueContext({ scope, ref: "ATL-1", format: "json" }));
		expect(pack.sections?.comments?.map((c) => c.id)).toStrictEqual(
			Array.from({ length: 20 }, (_, i) => `ATL-1-c${i + 3}`),
		);
		expect(pack.sections?.comments?.[19]).toMatchObject({
			actor: "asha",
			via: "cli",
			text: "Comment 22.",
		});
		expect(pack.omitted).toContainEqual({
			section: "comments",
			ref: "ATL-1",
			reason: "limit",
			detail: "2 more",
			bytes: null,
			cut: null,
			read_with: "issue_comments ATL-1",
		});
		expect(pack.sources.filter((s) => s.kind === "comment")).toHaveLength(20);

		const markdown = value(await api.issueContext({ scope, ref: "ATL-1" })).markdown ?? "";
		expect(markdown).toContain(
			"## Comments\n\n### ATL-1-c3\n\n- Source: .shipfr/comments/ATL-1-c3.md\n- By: asha (cli)\n",
		);
		expect(markdown.indexOf("## Comments")).toBeLessThan(markdown.indexOf("Comment 22."));

		// A small budget keeps the newest that fit and leaves the older out, each named.
		const small = value(
			await api.issueContext({ scope, ref: "ATL-1", format: "json", budget_bytes: 3000 }),
		);
		const kept = small.sections?.comments?.map((c) => c.id) ?? [];
		expect(kept.at(-1)).toBe("ATL-1-c22");
		expect(kept.length).toBeLessThan(20);
		expect(
			small.omitted.filter((o) => o.section === "comments" && o.reason === "budget").length,
		).toBe(20 - kept.length);
	});

	it("leaves the Comments section out of a pack for an issue with none", async () => {
		const { api } = atlas();
		const pack = value(await api.issueContext({ scope, ref: "ATL-1", format: "json" }));
		expect(pack.sections?.comments).toBeUndefined();
		expect(value(await api.issueContext({ scope, ref: "ATL-1" })).markdown).not.toContain(
			"## Comments",
		);
	});

	it("finds a comment by its words, as a comment hit naming its issue", async () => {
		const { api } = atlas();
		value(
			await api.addComment({
				scope,
				ref: "ATL-1",
				body: "The mail provider is flaky.",
				author: CLI,
			}),
		);
		const found = value(await api.search({ scope, query: "flaky" }));
		expect(found.hits).toMatchObject([
			{
				kind: "comment",
				match: "text",
				id: "ATL-1-c1",
				issue: { uid: uid(1), id: "ATL-1" },
				title: "Issue 1",
				actor: "dana",
				created_at: "2026-11-29T12:34:56Z",
				file: ".shipfr/comments/ATL-1-c1.md",
			},
		]);
	});
});

describe("a comment write that stopped mid-way", () => {
	const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-1122334455aa";
	const stopped = (): PortFailure =>
		new PortFailure({ code: "store.locked", message: "the process stopped here" });

	it("is rolled forward by the next write when it landed: a resend gets the planned answer, written once", async () => {
		const { api, content, ports } = atlas();
		ports.runtime.endFailure = stopped();
		expect(
			error(
				await api.addComment({
					scope,
					ref: "ATL-1",
					body: "Once.",
					author: CLI,
					idempotency_key: KEY,
				}),
			).code,
		).toBe("store.locked");
		ports.runtime.endFailure = undefined;
		expect([...ports.runtime.writes.values()]).toMatchObject([
			{ operation: "comment.add", file: "ATL-1-c1.md", expectedRevision: null },
		]);
		const again = value(
			await api.addComment({
				scope,
				ref: "ATL-1",
				body: "Once.",
				author: CLI,
				idempotency_key: KEY,
			}),
		);
		expect(again.comment).toMatchObject({ id: "ATL-1-c1", body: "Once." });
		expect(content.commentWrites).toHaveLength(1);
		expect(content.settled).toMatchObject([{ file: "ATL-1-c1.md", direction: "forward" }]);
		expect(ports.runtime.writes.size).toBe(0);
	});

	it("is rolled back when it never landed, and the resend writes it once", async () => {
		const { api, content, ports } = atlas();
		ports.runtime.endFailure = stopped();
		await api.addComment({ scope, ref: "ATL-1", body: "Once.", author: CLI, idempotency_key: KEY });
		ports.runtime.endFailure = undefined;
		content.comments.get(ROOT)?.delete("ATL-1-c1.md");
		const again = value(
			await api.addComment({
				scope,
				ref: "ATL-1",
				body: "Once.",
				author: CLI,
				idempotency_key: KEY,
			}),
		);
		expect(again.comment.id).toBe("ATL-1-c1");
		expect(content.settled).toMatchObject([{ direction: "back" }]);
		expect(content.commentWrites).toHaveLength(2);
	});
});
