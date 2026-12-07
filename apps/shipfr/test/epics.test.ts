import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	EpicCreate,
	EpicEdit,
	EpicList,
	EpicShow,
	IssueCreate,
	IssueEdit,
	IssueList,
	IssueShow,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, success } from "./harness.ts";

// ADR 0031: epics from the command line, with their progress, a child's epic and the diagnostics.

async function atlas() {
	const m = machine();
	const project = m.project("atlas");
	expect((await m.run(["project", "add"], project)).code).toBe(0);
	const json = async <T>(...args: string[]): Promise<T> =>
		success<T>(await m.run([...args, "--json"], project)).data;
	const text = async (...args: string[]): Promise<string> => {
		const run = await m.run(args, project);
		expect(run.code).toBe(0);
		return run.stdout;
	};
	return { m, project, json, text };
}

describe("shipfr epic create, list, show and edit", () => {
	it("creates epics with the next ID in .shipfr/epics/, open unless given, and makes the folder only then", async () => {
		const { project, json, text } = await atlas();
		expect(readdirSync(join(project, ".shipfr"))).not.toContain("epics");
		expect(await text("epic", "list")).toContain("No epics yet");
		const first = (
			await json<EpicCreate>("epic", "create", "--title", "Sign in", "--due", "2026-12-20")
		).epic;
		expect(first).toMatchObject({
			id: "epic-1",
			title: "Sign in",
			status: "open",
			due: "2026-12-20",
			valid: true,
		});
		expect(
			await text("epic", "create", "--title", "Trip sharing", "--status", "canceled"),
		).toContain("Created epic-2  Trip sharing");
		expect(readdirSync(join(project, ".shipfr", "epics"))).toStrictEqual([
			"epic-1-sign-in.md",
			"epic-2-trip-sharing.md",
		]);
		expect(readFileSync(join(project, ".shipfr/epics/epic-1-sign-in.md"), "utf8")).toMatch(
			/^---\nschema_version: 1\nuid: "[0-9a-f-]+"\nid: "epic-1"\nproject_uid: "[0-9a-f-]+"\ntitle: "Sign in"\nstatus: open\ncreated_at: "[^"]+"\ndue: "2026-12-20"\n---\n$/,
		);
	});

	it("puts issues in an epic, counts done out of the issues not canceled, and filters the issue list", async () => {
		const { m, project, json, text } = await atlas();
		const { epic } = await json<EpicCreate>("epic", "create", "--title", "Sign in");
		for (const ref of ["ATL-42", "ATL-41", "ATL-31", "ATL-43"]) {
			const edit = await json<IssueEdit>("issue", "edit", ref, "--epic", "EPIC-1");
			expect(edit.changes.map((c) => c.field)).toStrictEqual(["epic_uid"]);
		}
		await json<IssueEdit>("issue", "edit", "ATL-43", "--status", "canceled");

		const list = await json<EpicList>("epic", "list");
		expect(list.epics[0]?.progress).toMatchObject({ done: 1, open: 2, total: 3 });
		expect(await text("epic", "list")).toMatch(/epic-1\s+open\s+1\/3 done\s+Sign in/);

		const shown = await json<EpicShow>("epic", "show", "epic-1");
		expect(shown.issues.map((i) => [i.id, i.status])).toStrictEqual([
			["ATL-42", "todo"],
			["ATL-31", "in_progress"],
			["ATL-41", "done"],
			["ATL-43", "canceled"],
		]);
		const human = await text("epic", "show", "epic-1");
		expect(human).toContain("Progress  1/3 done");
		expect(human).toContain("Done (1)\n  ATL-41  Plan the trip page");

		const filtered = await json<IssueList>("issue", "list", "--epic", "epic-1");
		expect(filtered.issues.map((i) => i.id)).toStrictEqual([
			"ATL-31",
			"ATL-41",
			"ATL-42",
			"ATL-43",
		]);
		expect(filtered.epic_filter).toStrictEqual({ uid: epic.uid, id: "epic-1" });
		expect(filtered.issues.every((i) => i.epic_uid === epic.uid)).toBe(true);
		const none = await json<IssueList>("issue", "list", "--epic", "none");
		expect(none.issues.map((i) => i.id)).toStrictEqual(["ATL-9"]);
		expect(none.issues[0]).not.toHaveProperty("epic_uid");
		expect(await text("issue", "list", "--epic", "none")).toContain("(in no epic)");

		expect(await text("issue", "show", "ATL-42")).toMatch(/Epic +epic-1 {2}Sign in {2}\(open\)/);
		const issue = await json<IssueShow>("issue", "show", "ATL-42");
		expect(issue.epic).toMatchObject({ id: "epic-1", resolved: true, status: "open" });
		expect(
			readFileSync(join(project, ".shipfr/issues/ATL-42-add-email-sign-in.md"), "utf8"),
		).toContain(`epic_uid: "${epic.uid}"\n`);
		expect(await text("context", "ATL-42")).toContain("- Epic: epic-1 Sign in (open)");

		const out = await json<IssueEdit>("issue", "edit", "ATL-42", "--no-epic");
		expect(out.changes).toStrictEqual([{ field: "epic_uid", previous: epic.uid, value: null }]);
		expect((await json<IssueShow>("issue", "show", "ATL-42")).epic).toBeUndefined();

		const missing = failed(
			await m.run(["issue", "edit", "ATL-9", "--epic", "epic-7", "--json"], project),
		);
		expect(missing.error.code).toBe("not_found.epic");
		const unknownFilter = failed(
			await m.run(["issue", "list", "--epic", "epic-7", "--json"], project),
		);
		expect(unknownFilter.error.code).toBe("not_found.epic");
	});

	it("gives a new sub-issue its parent's epic, unless --epic or --no-epic says otherwise", async () => {
		const { json } = await atlas();
		const { epic } = await json<EpicCreate>("epic", "create", "--title", "Sign in");
		const other = (await json<EpicCreate>("epic", "create", "--title", "Trips")).epic;
		await json<IssueEdit>("issue", "edit", "ATL-42", "--epic", "epic-1");

		const child = await json<IssueCreate>(
			"issue",
			"create",
			"--title",
			"Send the code",
			"--parent",
			"ATL-42",
		);
		expect(child.issue).toMatchObject({ id: "ATL-42.1", epic_uid: epic.uid });
		const moved = await json<IssueCreate>(
			"issue",
			"create",
			"--title",
			"Check the code",
			"--parent",
			"ATL-42",
			"--epic",
			"epic-2",
		);
		expect(moved.issue.epic_uid).toBe(other.uid);
		const out = await json<IssueCreate>(
			"issue",
			"create",
			"--title",
			"Resend the code",
			"--parent",
			"ATL-42",
			"--no-epic",
		);
		expect(out.issue).not.toHaveProperty("epic_uid");
		const top = await json<IssueCreate>("issue", "create", "--title", "Plain");
		expect(top.issue).not.toHaveProperty("epic_uid");
	});

	it("cancels an epic with open issues, checks the revision, and refuses an edit without a change", async () => {
		const { m, project, json, text } = await atlas();
		const { epic } = await json<EpicCreate>("epic", "create", "--title", "Sign in");
		await json<IssueEdit>("issue", "edit", "ATL-42", "--epic", "epic-1");
		const stale = failed(
			await m.run(
				[
					"epic",
					"edit",
					"epic-1",
					"--status",
					"done",
					"--expected-revision",
					"sha256:000000000000",
					"--json",
				],
				project,
			),
		);
		expect(stale.error.code).toBe("conflict.stale_revision");
		const canceled = await json<EpicEdit>(
			"epic",
			"edit",
			"epic-1",
			"--status",
			"canceled",
			"--expected-revision",
			epic.revision ?? "",
		);
		expect(canceled.changes).toStrictEqual([
			{ field: "status", previous: "open", value: "canceled" },
		]);
		expect(canceled.epic.progress).toMatchObject({ done: 0, open: 1, total: 1 });
		expect(await text("epic", "list")).toMatch(/epic-1\s+canceled\s+0\/1 done, 1 open issue/);
		const usage = await m.run(["epic", "edit", "epic-1"], project);
		expect(usage.code).toBe(2);
		expect(usage.stderr).toContain("epic edit needs a change");
		expect(failed(await m.run(["epic", "show", "epic-3", "--json"], project)).error.code).toBe(
			"not_found.epic",
		);
		expect((await m.run(["epic", "create"], project)).stderr).toContain(
			"epic create needs --title",
		);
	});

	it("lists an invalid epic file with its diagnostics and never writes it, and warns of an epic_uid that names no epic", async () => {
		const { m, project, json, text } = await atlas();
		await json<EpicCreate>("epic", "create", "--title", "Sign in");
		const file = join(project, ".shipfr/epics/epic-1-sign-in.md");
		const broken = readFileSync(file, "utf8").replace("status: open", "status: closed");
		writeFileSync(file, broken);

		const listed = await json<EpicList>("epic", "list");
		expect(listed.epics.map((e) => [e.state, e.diagnostics.map((d) => d.code)])).toStrictEqual([
			["invalid", ["validation.bad_value"]],
		]);
		expect(await text("epic", "list")).toMatch(/epic-1 .*Sign in {2}\(invalid\)/);
		expect(await text("epic", "show", "epic-1")).toMatch(/Problems\n.*validation\.bad_value/);
		const refused = failed(
			await m.run(["epic", "edit", "epic-1", "--title", "Again", "--json"], project),
		);
		expect(refused.error.code).toBe("validation.failed");
		expect(readFileSync(file, "utf8")).toBe(broken);

		const issueFile = join(project, ".shipfr/issues/ATL-9-write-the-readme.md");
		const ghost = "0b8a3c1e-7d2f-4e5a-9c6b-1f0e2d3c4b5a";
		writeFileSync(
			issueFile,
			readFileSync(issueFile, "utf8").replace(/\nstatus: /, `\nepic_uid: "${ghost}"\nstatus: `),
		);
		const shown = success<IssueShow>(await m.run(["issue", "show", "ATL-9", "--json"], project));
		expect(shown.data.issue.valid).toBe(true);
		expect(shown.data.issue.diagnostics.map((d) => d.code)).toContain("link.epic_unresolved");
		expect(shown.data.epic).toMatchObject({ uid: ghost, resolved: false });
		expect(await text("issue", "show", "ATL-9")).toContain("(no such epic in this project)");
	});

	it("lists and shows issues as before when .shipfr/epics can't be read, with a warning", async () => {
		const { m, project, json } = await atlas();
		// A plain file where the folder would be: a project without epics, made unreadable for them.
		writeFileSync(join(project, ".shipfr/epics"), "not a folder\n");
		const listed = success<IssueList>(await m.run(["issue", "list", "--json"], project));
		expect(listed.data.issues.length).toBeGreaterThan(0);
		expect(listed.meta.warnings.map((w) => w.code)).toStrictEqual(["epics.unreadable"]);
		const shown = success<IssueShow>(await m.run(["issue", "show", "ATL-9", "--json"], project));
		expect(shown.data.issue.id).toBe("ATL-9");
		expect(shown.meta.warnings.map((w) => w.code)).toContain("epics.unreadable");
		const human = await m.run(["issue", "show", "ATL-9"], project);
		expect(human.code, human.stderr).toBe(0);
		expect((await m.run(["issue", "list"], project)).code).toBe(0);
		// A filter by an epic needs the folder; none doesn't.
		expect(
			failed(await m.run(["issue", "list", "--epic", "epic-1", "--json"], project)).error.code,
		).toBe("io.failure");
		expect((await json<IssueList>("issue", "list", "--epic", "none")).issues.length).toBe(
			listed.data.issues.length,
		);
	});

	it("warns on a new sub-issue that copies an epic its parent names but the project hasn't", async () => {
		const { m, project } = await atlas();
		const issueFile = join(project, ".shipfr/issues/ATL-9-write-the-readme.md");
		const ghost = "0b8a3c1e-7d2f-4e5a-9c6b-1f0e2d3c4b5a";
		writeFileSync(
			issueFile,
			readFileSync(issueFile, "utf8").replace(/\nstatus: /, `\nepic_uid: "${ghost}"\nstatus: `),
		);
		const created = success<IssueCreate>(
			await m.run(["issue", "create", "--title", "Child", "--parent", "ATL-9", "--json"], project),
		);
		expect(created.data.issue.epic_uid).toBe(ghost);
		expect(created.meta.warnings.map((w) => w.code)).toStrictEqual(["link.epic_unresolved"]);
	});
});
