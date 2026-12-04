import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
	IssueEdit,
	IssueList,
	IssueShow,
	MilestoneCreate,
	MilestoneEdit,
	MilestoneList,
	MilestoneShow,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, success } from "./harness.ts";

// SHIP-282.6, ADR 0017: milestones from the command line.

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

describe("shipfr milestone create, list, show and edit", () => {
	it("creates milestones with the next ID, in .shipfr/milestones/, open unless given", async () => {
		const { project, json, text } = await atlas();
		expect(await text("milestone", "list")).toContain("No milestones yet");
		const first = (
			await json<MilestoneCreate>(
				"milestone",
				"create",
				"--title",
				"Email sign-in",
				"--due",
				"2026-12-20",
			)
		).milestone;
		expect(first).toMatchObject({
			id: "m-1",
			title: "Email sign-in",
			status: "open",
			due: "2026-12-20",
			valid: true,
		});
		const second = await text("milestone", "create", "--title", "Trip sharing", "--status", "done");
		expect(second).toContain("Created m-2  Trip sharing");
		expect(readdirSync(join(project, ".shipfr", "milestones"))).toStrictEqual([
			"m-1-email-sign-in.md",
			"m-2-trip-sharing.md",
		]);
		expect(readFileSync(join(project, ".shipfr/milestones/m-1-email-sign-in.md"), "utf8")).toMatch(
			/^---\nschema_version: 1\nuid: "[0-9a-f-]+"\nid: "m-1"\nproject_uid: "[0-9a-f-]+"\ntitle: "Email sign-in"\nstatus: open\ncreated_at: "[^"]+"\ndue: "2026-12-20"\n---\n$/,
		);
	});

	it("files issues under a milestone, shows done out of total, its issues by state, and filters the issue list", async () => {
		const { m, project, json, text } = await atlas();
		await json<MilestoneCreate>("milestone", "create", "--title", "Email sign-in");
		for (const ref of ["ATL-42", "ATL-41", "ATL-31"]) {
			const edit = await json<IssueEdit>("issue", "edit", ref, "--milestone", "M-1");
			expect(edit.changes.map((c) => c.field)).toStrictEqual(["milestone_uid"]);
		}

		const list = await json<MilestoneList>("milestone", "list");
		expect(list.milestones[0]?.progress).toMatchObject({ done: 1, open: 2, total: 3 });
		expect(await text("milestone", "list")).toMatch(/m-1\s+open\s+1\/3 done\s+Email sign-in/);

		const shown = await json<MilestoneShow>("milestone", "show", "m-1");
		expect(shown.issues.map((i) => [i.id, i.status])).toStrictEqual([
			["ATL-42", "todo"],
			["ATL-31", "in_progress"],
			["ATL-41", "done"],
		]);
		const human = await text("milestone", "show", "m-1");
		expect(human).toContain("Progress  1/3 done");
		expect(human).toContain("To Do (1)\n  ATL-42  Add email sign-in");
		expect(human).toContain("In Progress (1)\n  ATL-31  Design the session flow");
		expect(human).toContain("Done (1)\n  ATL-41  Plan the trip page");

		const filtered = await json<IssueList>("issue", "list", "--milestone", "m-1");
		expect(filtered.issues.map((i) => i.id)).toStrictEqual(["ATL-31", "ATL-41", "ATL-42"]);
		expect(filtered.milestone_filter).toMatchObject({ id: "m-1" });
		// SHIP-289.5: each listed issue names its milestone, type and created time, for the browser's filters and sorts.
		await json<IssueEdit>("issue", "edit", "ATL-31", "--type", "bug");
		const fields = (await json<IssueList>("issue", "list", "--milestone", "m-1")).issues.map(
			({ id, type, milestone_uid, created_at }) => ({ id, type, milestone_uid, created_at }),
		);
		expect(fields).toStrictEqual([
			{
				id: "ATL-31",
				type: "bug",
				milestone_uid: shown.milestone.uid,
				created_at: "2026-11-20T09:00:00Z",
			},
			{
				id: "ATL-41",
				type: null,
				milestone_uid: shown.milestone.uid,
				created_at: "2026-11-25T14:30:00Z",
			},
			{
				id: "ATL-42",
				type: null,
				milestone_uid: shown.milestone.uid,
				created_at: "2026-11-29T10:05:00Z",
			},
		]);
		expect(await text("issue", "show", "ATL-42")).toMatch(
			/Milestone +m-1 {2}Email sign-in {2}\(open\)/,
		);
		const issue = await json<IssueShow>("issue", "show", "ATL-42");
		expect(issue.milestone).toMatchObject({ id: "m-1", resolved: true, status: "open" });
		expect(
			readFileSync(join(project, ".shipfr/issues/ATL-42-add-email-sign-in.md"), "utf8"),
		).toContain(`milestone_uid: "${shown.milestone.uid}"\n`);

		const out = await json<IssueEdit>("issue", "edit", "ATL-42", "--no-milestone");
		expect(out.changes).toStrictEqual([
			{ field: "milestone_uid", previous: shown.milestone.uid, value: null },
		]);
		const after = await json<IssueList>("issue", "list", "--milestone", "m-1");
		expect(after.issues.map((i) => i.id)).toStrictEqual(["ATL-31", "ATL-41"]);
		// As --parent: the footer counts the issues kept out of every issue file, and names the filter.
		expect(after.total).toBe(5);
		expect(after.milestone_filter).toStrictEqual({ uid: shown.milestone.uid, id: "m-1" });
		expect(await text("issue", "list", "--milestone", "m-1")).toContain(
			"2 of 5 issues (milestone m-1)",
		);
		expect(await text("issue", "list", "--milestone", "m-1", "--status", "todo")).toContain(
			"No issues match (To Do) (milestone m-1); the project has 5 issues.",
		);

		const missing = failed(
			await m.run(["issue", "edit", "ATL-9", "--milestone", "m-7", "--json"], project),
		);
		expect(missing.error.code).toBe("not_found.milestone");
	});

	it("marks a milestone done with open issues, and shows how many are still open", async () => {
		const { m, project, json, text } = await atlas();
		const { milestone } = await json<MilestoneCreate>(
			"milestone",
			"create",
			"--title",
			"Email sign-in",
		);
		await json<IssueEdit>("issue", "edit", "ATL-42", "--milestone", "m-1");
		await json<IssueEdit>("issue", "edit", "ATL-41", "--milestone", "m-1");

		const stale = failed(
			await m.run(
				[
					"milestone",
					"edit",
					"m-1",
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

		const done = await json<MilestoneEdit>(
			"milestone",
			"edit",
			"m-1",
			"--status",
			"done",
			"--due",
			"2026-12-31",
			"--expected-revision",
			milestone.revision ?? "",
		);
		expect(done.changes).toStrictEqual([
			{ field: "status", previous: "open", value: "done" },
			{ field: "due", previous: null, value: "2026-12-31" },
		]);
		expect(done.milestone.progress).toMatchObject({ done: 1, open: 1, total: 2 });
		expect(await text("milestone", "list")).toMatch(
			/m-1\s+done\s+1\/2 done, 1 open issue\s+2026-12-31/,
		);
		expect(await text("milestone", "show", "m-1")).toContain("Progress  1/2 done, 1 open issue");

		const cleared = await json<MilestoneEdit>("milestone", "edit", "m-1", "--no-due");
		expect(cleared.changes).toStrictEqual([{ field: "due", previous: "2026-12-31", value: null }]);
		const same = await json<MilestoneEdit>("milestone", "edit", "m-1", "--status", "done");
		expect(same.change).toBe("unchanged");
		expect(
			readFileSync(join(project, ".shipfr/milestones/m-1-email-sign-in.md"), "utf8"),
		).toContain("status: done\n");
	});

	it("refuses a milestone edit without a change, and an unknown milestone", async () => {
		const { m, project } = await atlas();
		const usage = await m.run(["milestone", "edit", "m-1"], project);
		expect(usage.code).toBe(2);
		expect(usage.stderr).toContain("milestone edit needs a change");
		const unknown = failed(await m.run(["milestone", "show", "m-3", "--json"], project));
		expect(unknown.error.code).toBe("not_found.milestone");
		const noTitle = await m.run(["milestone", "create"], project);
		expect(noTitle.stderr).toContain("milestone create needs --title");
	});
});
