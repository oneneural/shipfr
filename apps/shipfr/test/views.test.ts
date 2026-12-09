import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	IssueList,
	ViewEdit,
	ViewList,
	ViewRemove,
	ViewSave,
	ViewShow,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, success } from "./harness.ts";

// ADR 0031: saved views from the command line. A view is a file in .shipfr/views/ holding an issue query, never
// issues; `issue list --view` runs it, and the flags given with it narrow it further.

async function atlas() {
	const m = machine();
	const project = m.project("atlas");
	expect((await m.run(["project", "add"], project)).code).toBe(0);
	const json = async <T>(...args: string[]): Promise<T> =>
		success<T>(await m.run([...args, "--json"], project)).data;
	const text = async (...args: string[]): Promise<string> => {
		const run = await m.run(args, project);
		expect(run.code, run.stderr).toBe(0);
		return run.stdout;
	};
	return { m, project, json, text };
}

const ids = (list: IssueList): (string | null)[] => list.issues.map((issue) => issue.id);

describe("shipfr view save, list, show, edit and remove", () => {
	it("saves a query with the next ID in .shipfr/views/, making the folder only then, and runs it", async () => {
		const { project, json, text } = await atlas();
		expect(readdirSync(join(project, ".shipfr"))).not.toContain("views");
		expect(await text("view", "list")).toContain("No saved views yet");

		const saved = await json<ViewSave>(
			"view",
			"save",
			"--name",
			"Open work",
			"--status",
			"todo,in_progress",
			"--sort",
			"priority",
			"--layout",
			"board",
		);
		expect(saved.view).toMatchObject({
			id: "view-1",
			name: "Open work",
			query: { status: ["todo", "in_progress"] },
			sort: "priority",
			direction: null,
			layout: "board",
			valid: true,
		});
		expect(readdirSync(join(project, ".shipfr", "views"))).toStrictEqual(["view-1-open-work.md"]);
		expect(readFileSync(join(project, ".shipfr/views/view-1-open-work.md"), "utf8")).toMatch(
			/^---\nschema_version: 1\nuid: "[0-9a-f-]+"\nid: "view-1"\nproject_uid: "[0-9a-f-]+"\nname: "Open work"\nquery:\n {2}status: \[todo, in_progress\]\nsort: priority\nlayout: board\ncreated_at: "[^"]+"\n---\n$/,
		);
		expect(await text("view", "list")).toMatch(
			/view-1\s+Open work\s+status todo, in_progress\s+priority\s+board/,
		);

		const run = await json<IssueList>("issue", "list", "--view", "view-1");
		expect(ids(run)).toStrictEqual(["ATL-31", "ATL-42", "ATL-43"]);
		expect(run.view).toMatchObject({
			id: "view-1",
			name: "Open work",
			revision: saved.view.revision,
		});
		expect(run.sort).toStrictEqual({ key: "priority", direction: "desc" });
		// The flags narrow it, and a sort given replaces the view's.
		const narrowed = await json<IssueList>(
			"issue",
			"list",
			"--view",
			"VIEW-1",
			"--priority",
			"high,urgent",
			"--sort",
			"id",
		);
		expect(ids(narrowed)).toStrictEqual(["ATL-31", "ATL-42"]);
		expect(narrowed.sort?.key).toBe("id");
		expect(await text("issue", "list", "--view", "view-1")).toContain(
			"View view-1  Open work  status todo, in_progress",
		);
		const shown = await text("view", "show", saved.view.uid ?? "");
		expect(shown).toContain("Query    status todo, in_progress");
		expect(shown).toContain("issue list --view view-1");
	});

	it("counts the issues a view shows and names its filters, as issue list with the same flags (SHIP-343)", async () => {
		const { json, text } = await atlas();
		await json<ViewSave>("view", "save", "--name", "High", "--priority", "high");
		const footer = (out: string): string =>
			out.split("\n").find((line) => /^\d+ (of \d+ )?issues/.test(line)) ?? out;

		// Without a sort or flags: the view's filter, as `--priority high` says it.
		const flags = await text("issue", "list", "--priority", "high");
		expect(footer(flags)).toBe("1 of 5 issues (priority high)");
		expect(footer(await text("issue", "list", "--view", "view-1"))).toBe(footer(flags));
		// A flag narrows it and a sort orders it: each named, the count still the issues shown.
		expect(footer(await text("issue", "list", "--view", "view-1", "--label", "security"))).toBe(
			footer(await text("issue", "list", "--priority", "high", "--label", "security")),
		);
		expect(footer(await text("issue", "list", "--view", "view-1", "--sort", "id"))).toBe(
			"1 of 5 issues (priority high) (sorted by id, asc)",
		);
		expect(await text("issue", "list", "--view", "view-1", "--label", "nothing")).toContain(
			"No issues match (priority high) (labelled nothing); the project has 5 issues.",
		);
		// A view of every issue counts them all.
		await json<ViewSave>("view", "save", "--name", "All");
		expect(footer(await text("issue", "list", "--view", "view-2"))).toBe("5 issues");

		// The JSON is the view's, its filters only the flags.
		const run = await json<IssueList>("issue", "list", "--view", "view-1");
		expect(ids(run)).toStrictEqual(["ATL-42"]);
		expect(run.view?.query).toStrictEqual({ priority: ["high"] });
		expect(run).not.toHaveProperty("priority_filter");
		expect(run).not.toHaveProperty("sort");
	});

	it("edits one filter at a time, keeps the rest, and checks the revision", async () => {
		const { m, project, json } = await atlas();
		const { view } = await json<ViewSave>(
			"view",
			"save",
			"--name",
			"Mine",
			"--status",
			"todo",
			"--assignee",
			"ship-cl",
		);
		const file = join(project, ".shipfr/views/view-1-mine.md");
		const before = readFileSync(file, "utf8");

		const edited = await json<ViewEdit>("view", "edit", "view-1", "--status", "todo,review");
		expect(edited.changes).toStrictEqual([
			{
				field: "query",
				previous: { status: ["todo"], assignee: ["ship-cl"] },
				value: { status: ["todo", "review"], assignee: ["ship-cl"] },
			},
		]);
		expect(readFileSync(file, "utf8")).toBe(
			before.replace("  status: [todo]\n", "  status: [todo, review]\n"),
		);
		const dropped = await json<ViewEdit>("view", "edit", "view-1", "--drop", "assignee");
		expect(dropped.view.query).toStrictEqual({ status: ["todo", "review"] });
		const all = await json<ViewEdit>("view", "edit", "view-1", "--drop", "all", "--name", "All");
		expect(all.view).toMatchObject({ name: "All", query: null });
		expect(readFileSync(file, "utf8")).toContain('name: "All"\nquery: null\n');

		const stale = failed(
			await m.run(
				[
					"view",
					"edit",
					"view-1",
					"--layout",
					"list",
					"--expected-revision",
					view.revision ?? "",
					"--json",
				],
				project,
			),
		);
		expect(stale.error.code).toBe("conflict.stale_revision");
		const usage = await m.run(["view", "edit", "view-1"], project);
		expect(usage.code).toBe(2);
		expect(usage.stderr).toContain("view edit needs a change");
		const badDrop = await m.run(["view", "edit", "view-1", "--drop", "title"], project);
		expect(badDrop.code).toBe(2);
		expect((await m.run(["view", "save"], project)).stderr).toContain("view save needs --name");
	});

	it("runs a view with a query key it doesn't know, with a warning, and never drops that key", async () => {
		const { project, json, text } = await atlas();
		await json<ViewSave>("view", "save", "--name", "Docs", "--label", "docs");
		const file = join(project, ".shipfr/views/view-1-docs.md");
		writeFileSync(
			file,
			readFileSync(file, "utf8").replace("  label: [docs]\n", "  label: [docs]\n  team: core\n"),
		);
		const listed = await json<ViewList>("view", "list");
		expect(listed.views[0]).toMatchObject({ valid: true, query: { label: ["docs"] } });
		expect(listed.views[0]?.diagnostics.map((d) => d.code)).toStrictEqual([
			"view.unknown_query_key",
		]);
		const run = await text("issue", "list", "--view", "view-1");
		expect(run).toContain("ATL-9");

		await json<ViewEdit>("view", "edit", "view-1", "--status", "review");
		expect(readFileSync(file, "utf8")).toContain(
			"query:\n  status: [review]\n  label: [docs]\n  team: core\n",
		);
	});

	it("never runs an invalid view, shows it with its diagnostics and never writes it", async () => {
		const { m, project, json } = await atlas();
		await json<ViewSave>("view", "save", "--name", "Sorted", "--sort", "title");
		const file = join(project, ".shipfr/views/view-1-sorted.md");
		const broken = readFileSync(file, "utf8").replace("sort: title", "sort: colour");
		writeFileSync(file, broken);
		const shown = await json<ViewShow>("view", "show", "view-1");
		expect(shown.view.state).toBe("invalid");
		expect(shown.view.diagnostics.map((d) => d.code)).toStrictEqual(["validation.bad_value"]);
		expect(
			failed(await m.run(["issue", "list", "--view", "view-1", "--json"], project)).error.code,
		).toBe("validation.failed");
		expect(
			failed(await m.run(["view", "edit", "view-1", "--name", "Again", "--json"], project)).error
				.code,
		).toBe("validation.failed");
		expect(readFileSync(file, "utf8")).toBe(broken);
		expect(
			failed(await m.run(["issue", "list", "--view", "view-9", "--json"], project)).error.code,
		).toBe("not_found.view");
	});

	it("answers a view edit resent with the same key with the first answer, though it reads the view again", async () => {
		const { m, project, json } = await atlas();
		await json<ViewSave>("view", "save", "--name", "Bugs", "--type", "bug", "--status", "todo");
		const args = ["view", "edit", "view-1", "--label", "web", "--drop", "status"];
		const edited = await json<ViewEdit>(...args, "--idempotency-key", "edit-web");
		expect(edited.view.query).toStrictEqual({ label: ["web"], type: ["bug"] });
		const file = readdirSync(join(project, ".shipfr/views"))[0] ?? "";
		const bytes = readFileSync(join(project, ".shipfr/views", file), "utf8");
		// The answer was lost: the same command again reads the view at its new revision and replays the first answer.
		const again = success<ViewEdit>(
			await m.run([...args, "--idempotency-key", "edit-web", "--json"], project),
		);
		expect(again.data).toStrictEqual(edited);
		expect(again.meta.warnings.map((w) => w.code)).toStrictEqual(["idempotency.replayed"]);
		expect(readFileSync(join(project, ".shipfr/views", file), "utf8")).toBe(bytes);
	});

	it("removes only the view's file, once, with the same answer for a resend with the same key", async () => {
		const { m, project, json } = await atlas();
		await json<ViewSave>("view", "save", "--name", "One");
		const { view } = await json<ViewSave>("view", "save", "--name", "Two");
		const issuesBefore = readdirSync(join(project, ".shipfr/issues"));
		const stale = failed(
			await m.run(
				["view", "remove", "view-2", "--expected-revision", "sha256:000000000000", "--json"],
				project,
			),
		);
		expect(stale.error.code).toBe("conflict.stale_revision");

		const args = ["view", "remove", "view-2", "--expected-revision", view.revision ?? ""];
		const removed = await json<ViewRemove>(...args, "--idempotency-key", "remove-two");
		expect(removed).toMatchObject({ change: "removed", view: { id: "view-2", name: "Two" } });
		expect(readdirSync(join(project, ".shipfr/views"))).toStrictEqual(["view-1-one.md"]);
		const again = success<ViewRemove>(
			await m.run([...args, "--idempotency-key", "remove-two", "--json"], project),
		);
		expect(again.data).toStrictEqual(removed);
		expect(again.meta.warnings.map((w) => w.code)).toStrictEqual(["idempotency.replayed"]);
		expect(readdirSync(join(project, ".shipfr/issues"))).toStrictEqual(issuesBefore);
		expect(failed(await m.run([...args, "--json"], project)).error.code).toBe("not_found.view");
		// Without the revision read, nothing goes (ADR 0035).
		expect(
			failed(await m.run(["view", "remove", "view-1", "--json"], project)).error,
		).toMatchObject({
			code: "invalid_input",
			details: { field: "expected_revision", reason: "revision_required" },
			hint: "Run `shipfr view show view-1` and send its revision as expected_revision (--expected-revision in the CLI).",
		});
		expect(readdirSync(join(project, ".shipfr/views"))).toStrictEqual(["view-1-one.md"]);
		// The next view takes the number after the highest one left.
		expect((await json<ViewSave>("view", "save", "--name", "Three")).view.id).toBe("view-2");
	});
});
