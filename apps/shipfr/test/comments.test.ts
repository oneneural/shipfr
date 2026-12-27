import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	CommentAdd,
	CommentList,
	IssueContext,
	IssueShow,
	SearchResult,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, success } from "./harness.ts";
import { saidBy, turn } from "./racing.ts";

// SHIP-300.4, ADR 0021: comments from the CLI, one file each in .shipfr/comments/, read by issue show, issue
// comments, the context pack and search.

const COMMENTS = ".shipfr/comments";

async function atlas() {
	const m = machine();
	const project = m.project("atlas");
	expect((await m.run(["project", "add"], project)).code).toBe(0);
	const comment = (args: readonly string[], stdin?: string) =>
		m.run(["issue", "comment", ...args, "--actor", "dana", "--json"], project, undefined, stdin);
	return { m, project, comment };
}

describe("issue comment", () => {
	it("writes one file per comment from the text, a file or standard input, and leaves the issue file alone", async () => {
		const { m, project, comment } = await atlas();
		const issueFile = join(project, ".shipfr/issues/ATL-42-add-email-sign-in.md");
		const before = readFileSync(issueFile);
		const first = success<CommentAdd>(await comment(["ATL-42", "Looks good."]));
		expect(first.data.comment).toMatchObject({
			id: "ATL-42-c1",
			file: `${COMMENTS}/ATL-42-c1.md`,
			actor: "dana",
			via: "cli",
			body: "Looks good.",
		});
		expect(first.meta.attribution).toBeUndefined();
		writeFileSync(join(project, "note.md"), "From a file.\n");
		expect(
			success<CommentAdd>(await comment(["ATL-42", "--body-file", "note.md"])).data.comment.id,
		).toBe("ATL-42-c2");
		expect(
			success<CommentAdd>(await comment(["ATL-42", "--body-file", "-"], "From a pipe.\n")).data
				.comment.id,
		).toBe("ATL-42-c3");
		expect(readdirSync(join(project, COMMENTS)).sort()).toStrictEqual([
			"ATL-42-c1.md",
			"ATL-42-c2.md",
			"ATL-42-c3.md",
		]);
		expect(readFileSync(join(project, COMMENTS, "ATL-42-c3.md"), "utf8")).toMatch(
			/^---\nschema_version: 1\nuid: "[0-9a-f-]+"\nid: "ATL-42-c3"\nproject_uid: "[0-9a-f-]+"\nissue_uid: "[0-9a-f-]+"\nactor: "dana"\nvia: "cli"\ncreated_at: "[0-9T:-]+Z"\n---\nFrom a pipe\.\n$/,
		);
		expect(readFileSync(issueFile)).toStrictEqual(before);

		const both = await m.run(
			["issue", "comment", "ATL-42", "Text", "--body-file", "note.md", "--json"],
			project,
		);
		expect(both.code).toBe(2);
		expect(failed(both).error.message).toContain("not both");
		const unknown = await comment(["ATL-404", "Hello"]);
		expect(failed(unknown).error.code).toBe("not_found.issue");
	});

	it("keeps every comment when writers comment on one issue at once (AC-5)", async () => {
		const { project, comment } = await atlas();
		const runs = await Promise.all(
			Array.from({ length: 6 }, (_, i) => turn(() => comment(["ATL-42", `Writer ${i + 1}.`]))),
		);
		expect(
			runs.map((run) => run.code),
			saidBy(...runs),
		).toStrictEqual([0, 0, 0, 0, 0, 0]);
		const ids = runs.map((run) => success<CommentAdd>(run).data.comment.id).sort();
		expect(ids).toStrictEqual([
			"ATL-42-c1",
			"ATL-42-c2",
			"ATL-42-c3",
			"ATL-42-c4",
			"ATL-42-c5",
			"ATL-42-c6",
		]);
		const bodies = readdirSync(join(project, COMMENTS))
			.map((name) => readFileSync(join(project, COMMENTS, name), "utf8").split("\n---\n")[1])
			.sort();
		expect(bodies).toStrictEqual(Array.from({ length: 6 }, (_, i) => `Writer ${i + 1}.\n`));
	});
});

describe("reading comments", () => {
	it("lists them on issue show, issue comments and the context pack, oldest first, and search finds them", async () => {
		const { m, project, comment } = await atlas();
		await comment(["ATL-42", "The mail provider is flaky."]);
		await comment(["ATL-42", "Switched to the backup provider."]);

		const shown = success<IssueShow>(await m.run(["issue", "show", "ATL-42", "--json"], project));
		expect(shown.data.comments?.total).toBe(2);
		expect(shown.data.comments?.latest.map((c) => c.id)).toStrictEqual(["ATL-42-c1", "ATL-42-c2"]);
		const human = await m.run(["issue", "show", "ATL-42"], project);
		expect(human.stdout).toContain("Comments  2\n\nATL-42-c1  dana (cli)  ");
		expect(human.stdout).toContain("\n  Switched to the backup provider.\n");

		const listed = success<CommentList>(
			await m.run(
				["issue", "comments", "ATL-42", "--limit", "1", "--offset", "1", "--json"],
				project,
			),
		);
		expect(listed.data).toMatchObject({ total: 2, offset: 1, limit: 1 });
		expect(listed.data.comments.map((c) => c.body)).toStrictEqual([
			"Switched to the backup provider.",
		]);

		const pack = success<IssueContext>(
			await m.run(["issue", "context", "ATL-42", "--format", "json", "--json"], project),
		);
		expect(pack.data.sections?.comments?.map((c) => c.text)).toStrictEqual([
			"The mail provider is flaky.",
			"Switched to the backup provider.",
		]);
		const markdown = await m.run(["issue", "context", "ATL-42"], project);
		expect(markdown.stdout).toContain("## Comments\n\n### ATL-42-c1\n");

		const found = success<SearchResult>(await m.run(["search", "flaky", "--json"], project));
		expect(found.data.hits).toMatchObject([
			{ kind: "comment", id: "ATL-42-c1", issue: { id: "ATL-42" }, actor: "dana" },
		]);
		const text = await m.run(["search", "flaky"], project);
		expect(text.stdout).toContain("ATL-42-c1");
	});
});
