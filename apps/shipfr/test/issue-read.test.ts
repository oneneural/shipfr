import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IssueList, IssueShow } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, success } from "./harness.ts";
import { tilded } from "./tilde.ts";

const uid = (n: number): string => `019b3fa1-2ce8-7000-8000-${String(n).padStart(12, "0")}`;

/** Atlas (valid issues) and Messy (every problem file format v1 reports), both registered with the CLI. */
async function registered() {
	const m = machine();
	const atlas = m.project("atlas");
	const messy = m.project("messy");
	await m.run(["project", "add"], atlas);
	await m.run(["project", "add"], messy);
	return { m, atlas, messy };
}

describe("shipfr issue list", () => {
	it("prints the project, then its issues by readable number with ID, status, priority and title", async () => {
		const { m, atlas } = await registered();
		expect(await m.run(["issue", "list"], join(atlas, "src"))).toStrictEqual({
			code: 0,
			stdout: [
				`ATL  Atlas  ${tilded("dev", "atlas")}`,
				"",
				"ID      STATUS       PRIORITY  TITLE",
				"ATL-9   Review       -         Write the README",
				"ATL-31  In Progress  Urgent    Design the session flow",
				"ATL-41  Done         Medium    Plan the trip page",
				"ATL-42  To Do        High      Add email sign-in              blocked",
				"ATL-43  To Do        -         Show trip dates in the header",
				"",
				"5 issues",
				"",
				"Blocked",
				"ATL-42  Type unspecified: Waiting for the session design review",
				"",
				"ATL-42  .shipfr/issues/ATL-42-add-email-sign-in.md",
				"  note    line 23  `reviewer` is not a ShipFR key; it is kept as written. Third-party data belongs under `extensions`. (metadata.unknown_key)",
				"  note    line 35  An item under Acceptance criteria has no ID such as AC-1, so commands can't name it; it still counts by its box. (criteria.missing_id)",
				"  note    line 36  An item under Acceptance criteria has no ID such as AC-1, so commands can't name it; it still counts by its box. (criteria.missing_id)",
				"",
			].join("\n"),
			stderr: "",
		});
	});

	it("skips a subfolder named like an issue, and an inherited heading means nothing (ADR 0037 C7, C8)", async () => {
		const { m, atlas } = await registered();
		const issues = join(atlas, ".shipfr", "issues");
		mkdirSync(join(issues, "ATL-50-a-folder.md"));
		writeFileSync(
			join(issues, "ATL-43-show-trip-dates-in-the-header.md"),
			"\n## Constructor\n\n- [ ] AC-1 Not a criterion.\n\n## __proto__\n\n- [x] AC-2 Nor this.\n",
			{ flag: "a" },
		);
		const listed = await m.run(["issue", "list"], atlas);
		expect(listed.code).toBe(0);
		expect(listed.stdout).toContain("\n5 issues\n");
		expect(listed.stdout).not.toContain("ATL-50");
		expect(listed.stdout).not.toContain("file.unreadable");
		const shown = success<IssueShow>(await m.run(["issue", "show", "ATL-43", "--json"], atlas));
		expect(shown.data.issue.criteria?.acceptance_criteria.items).toStrictEqual([]);
		expect(shown.data.issue.diagnostics).toStrictEqual([]);
	});

	it("keeps the statuses asked for, by slug or label", async () => {
		const { m, atlas } = await registered();
		const run = await m.run(["issue", "list", "--status", "In Progress,review"], atlas);
		expect(run.stdout).toBe(
			[
				`ATL  Atlas  ${tilded("dev", "atlas")}`,
				"",
				"ID      STATUS       PRIORITY  TITLE",
				"ATL-9   Review       -         Write the README",
				"ATL-31  In Progress  Urgent    Design the session flow",
				"",
				"2 of 5 issues (In Progress, Review)",
				"",
			].join("\n"),
		);
		const json = success<IssueList>(
			await m.run(["issue", "list", "--status", "done", "--status", "to-do", "--json"], atlas),
		);
		expect(json.command).toBe("issue.list");
		expect(json.data.status_filter).toStrictEqual(["todo", "done"]);
		expect(json.data.issues.map((i) => i.id)).toStrictEqual(["ATL-41", "ATL-42", "ATL-43"]);
		expect(json.data.total).toBe(5);
	});

	it("says when there are no issues, and when none matches", async () => {
		const { m } = await registered();
		const research = m.folder("dev/research");
		await m.run(["project", "add", "--init", "--key", "RES"], research);
		expect((await m.run(["issue", "list"], research)).stdout).toBe(
			`RES  research  ${tilded("dev", "research")}\n\nNo issues yet: each issue is a Markdown file in .shipfr/issues/ (file format v1).\n`,
		);
		const uidLine = (await m.run(["project", "show", "--json"], research)).stdout.match(
			/"uid": "([^"]+)"/,
		)?.[1];
		mkdirSync(join(research, ".shipfr", "issues"));
		writeFileSync(
			join(research, ".shipfr", "issues", "RES-1-done.md"),
			`---\nschema_version: 1\nuid: "${uid(701)}"\nid: "RES-1"\nproject_uid: "${uidLine}"\ntitle: "Done"\nstatus: done\ncreated_at: "2026-11-29T10:00:00Z"\n---\n`,
		);
		expect((await m.run(["issue", "list", "--status", "todo"], research)).stdout).toBe(
			`RES  research  ${tilded("dev", "research")}\n\nNo issues match (To Do); the project has 1 issue.\n`,
		);
	});

	it("refuses an unknown status with exit 2", async () => {
		const { m, atlas } = await registered();
		const run = await m.run(["issue", "list", "--status", "someday", "--json"], atlas);
		expect(run.code).toBe(2);
		expect(failed(run).error).toMatchObject({
			code: "invalid_input",
			category: "invalid_argument",
		});
	});

	it("lists every problem file with its diagnostics, never refusing, and exits 0", async () => {
		const { m, messy } = await registered();
		const run = await m.run(["issue", "list"], messy);
		expect(run.code).toBe(0);
		expect(run.stderr).toBe("");
		expect(run.stdout).toBe(
			[
				`MSY  Messy  ${tilded("dev", "messy")}`,
				"",
				"ID      STATUS       PRIORITY  TITLE",
				"MSY-1   To Do        -         Waits on an issue that isn't here",
				"MSY-2   -            -         MSY-2-bad-values.md                invalid",
				"MSY-3   -            -         MSY-3-missing-keys.md              invalid",
				"MSY-4   To Do        -         One of two MSY-4s",
				"MSY-4   To Do        -         The other MSY-4",
				"MSY-5   To Do        -         The original                       invalid",
				"MSY-6   To Do        -         A copy that kept the uid           invalid",
				"MSY-7   To Do        -         Copied from Atlas                  invalid",
				"-       -            -         MSY-9-broken-yaml.md               invalid",
				"-       -            -         MSY-10-binary.md                   invalid",
				"MSY-11  -            -         Written by a later ShipFR          read-only",
				"MSY-12  To Do        -         Blocked by itself                  invalid",
				"MSY-13  In Progress  -         Waits on MSY-14",
				"MSY-14  Review       -         Waits on MSY-13",
				"-       -            -         MSY-15-no-frontmatter.md           invalid",
				"MSY-16  To Do        -         A file name without an ID",
				"MSY-80  To Do        -         Renumbered by hand",
				"",
				"17 issues, 17 with problems",
				"",
				"MSY-1  .shipfr/issues/MSY-1-valid.md",
				"  warning line 9   `blocked_by` lists 019b3fa1-2ce8-7000-8000-000000000599, which matches no issue in this project. (link.unresolved)",
				"MSY-2  .shipfr/issues/MSY-2-bad-values.md",
				"  error   line 6   `title` must be a string; found 2026. (validation.wrong_type)",
				'  error   line 7   `status` must be one of todo, in_progress, review, done, canceled; found "doing". (validation.bad_value)',
				'  error   line 8   `created_at` must be an RFC 3339 UTC timestamp such as "2026-11-29T10:05:00Z"; found "2026-11-29 10:00". (validation.bad_value)',
				'  error   line 9   `blocked` must be true or false; found "yes". (validation.wrong_type)',
				'  error   line 10  `priority` must be one of urgent, high, medium, low; found "p1". (validation.bad_value)',
				'  error   line 11  `assignee` must be a non-empty string without line breaks; found "". (validation.bad_value)',
				"  error   line 12  `labels` must be a list of non-empty strings without line breaks; found a list. (validation.bad_value)",
				"  error   line 14  `estimate` must be a mapping of value, a positive number, and unit, one of points, hours, days; found a mapping. (validation.bad_value)",
				'  error   line 17  `due` must be a date such as "2026-12-15"; found "2026-02-30". (validation.bad_value)',
				"  error   line 19  `extensions` must be a mapping of namespaces such as acme or com.example.sync; the shipfr namespace is reserved; found a mapping. (validation.bad_value)",
				"  note    line 18  `stauts` is not a ShipFR key; it is kept as written. Third-party data belongs under `extensions`. (metadata.unknown_key)",
				"MSY-3  .shipfr/issues/MSY-3-missing-keys.md",
				"  error            `project_uid` is required. (validation.missing_key)",
				"  error            `title` is required. (validation.missing_key)",
				"  error            `status` is required. (validation.missing_key)",
				"  error            `created_at` is required. (validation.missing_key)",
				"MSY-4  .shipfr/issues/MSY-4-first.md",
				"  warning line 4   .shipfr/issues/MSY-4-second.md has the same id, MSY-4. Look these issues up by UID until one has a new id. (identity.duplicate_id)",
				"MSY-4  .shipfr/issues/MSY-4-second.md",
				"  warning line 4   .shipfr/issues/MSY-4-first.md has the same id, MSY-4. Look these issues up by UID until one has a new id. (identity.duplicate_id)",
				"MSY-5  .shipfr/issues/MSY-5-original.md",
				"  error   line 3   .shipfr/issues/MSY-6-copy.md has the same uid, 019b3fa1-2ce8-7000-8000-000000000505. None of these files is written until each has its own uid. (identity.duplicate_uid)",
				"MSY-6  .shipfr/issues/MSY-6-copy.md",
				"  error   line 3   .shipfr/issues/MSY-5-original.md has the same uid, 019b3fa1-2ce8-7000-8000-000000000505. None of these files is written until each has its own uid. (identity.duplicate_uid)",
				"MSY-7  .shipfr/issues/MSY-7-from-another-project.md",
				"  error   line 5   `project_uid` is 019b3fa1-2ce8-7000-8000-000000000001, but this project's uid is 019b3fa1-2ce8-7000-8000-000000000005; the file may have been copied from another project. (validation.project_mismatch)",
				".shipfr/issues/MSY-9-broken-yaml.md",
				'  error   line 6   Frontmatter YAML: Missing closing "quote (malformed.yaml)',
				".shipfr/issues/MSY-10-binary.md",
				"  error   line 2   The file contains a NUL byte; binary content is not an issue file (byte 21). (malformed.binary)",
				"MSY-11  .shipfr/issues/MSY-11-newer.md",
				'  error   line 7   `status` must be one of todo, in_progress, review, done, canceled; found "waiting". (validation.bad_value)',
				"  warning line 2   The issue uses schema_version 2; this ShipFR supports 1. It is shown read-only and never written. (schema.unsupported)",
				"MSY-12  .shipfr/issues/MSY-12-self.md",
				"  error   line 9   `blocked_by` must be a list of issue UIDs, or mappings of project_uid and issue_uid; one names the issue itself. (validation.bad_value)",
				"MSY-13  .shipfr/issues/MSY-13-cycle-a.md",
				"  warning line 9   `blocked_by` forms a cycle: MSY-13, MSY-14 wait on each other. (link.cycle)",
				"MSY-14  .shipfr/issues/MSY-14-cycle-b.md",
				"  warning line 9   `blocked_by` forms a cycle: MSY-13, MSY-14 wait on each other. (link.cycle)",
				".shipfr/issues/MSY-15-no-frontmatter.md",
				"  error   line 1   The file has no YAML frontmatter (a first line of `---`), so it is not an issue file. (refused.no_frontmatter)",
				"MSY-16  .shipfr/issues/untitled.md",
				"  warning line 4   The file name doesn't start with the issue's id, MSY-16; the name is only a hint. (identity.file_name_mismatch)",
				"MSY-80  .shipfr/issues/MSY-8-renamed.md",
				"  warning line 4   The file name starts with MSY-8, but `id` is MSY-80; the name is only a hint. (identity.file_name_mismatch)",
				"",
			].join("\n"),
		);
	});

	it("keeps files whose status can't be read in a filtered list", async () => {
		const { m, messy } = await registered();
		const json = success<IssueList>(
			await m.run(["issue", "list", "--status", "done", "--json"], messy),
		);
		expect(json.data.issues.map((i) => [i.file.slice(15), i.state])).toStrictEqual([
			["MSY-2-bad-values.md", "invalid"],
			["MSY-3-missing-keys.md", "invalid"],
			["MSY-9-broken-yaml.md", "invalid"],
			["MSY-10-binary.md", "invalid"],
			["MSY-11-newer.md", "read_only"],
			["MSY-15-no-frontmatter.md", "invalid"],
		]);
	});

	it("reports a symbolic link in .shipfr/issues without following it", async () => {
		const { m, atlas } = await registered();
		const target = join(atlas, "src", "linked.md");
		writeFileSync(target, "---\nschema_version: 1\n---\n");
		symlinkSync(target, join(atlas, ".shipfr", "issues", "ATL-50-linked.md"));
		const json = success<IssueList>(await m.run(["issue", "list", "--json"], atlas));
		expect(json.data.issues.at(-1)).toMatchObject({
			id: null,
			file: ".shipfr/issues/ATL-50-linked.md",
			state: "invalid",
			valid: false,
			diagnostics: [
				{
					code: "file.unreadable",
					severity: "error",
					message:
						".shipfr/issues/ATL-50-linked.md can't be read: it is a symbolic link, which ShipFR doesn't follow here.",
				},
			],
		});
	});

	it("fails outside every project, like the project commands", async () => {
		const { m } = await registered();
		const run = await m.run(["issue", "list", "--json"], m.folder("elsewhere"));
		expect(run.code).toBe(3);
		expect(failed(run).error.code).toBe("scope.no_project");
	});
});

describe("shipfr issue show", () => {
	it("prints the fields, the blockers, the revision, the diagnostics and the body", async () => {
		const { m, atlas } = await registered();
		const json = success<IssueShow>(await m.run(["issue", "show", "ATL-42", "--json"], atlas));
		const revision = json.data.issue.revision ?? "";
		expect(revision).toMatch(/^sha256:[0-9a-f]{64}$/);
		expect(await m.run(["issue", "show", "ATL-42"], atlas)).toStrictEqual({
			code: 0,
			stdout: [
				"ATL-42  Add email sign-in",
				"Status    To Do",
				"Priority  High",
				"Blocked   Type unspecified: Waiting for the session design review",
				"Assignee  ship-cl",
				"Labels    backend, security",
				"Estimate  3 points",
				"Due       2026-12-15",
				"Waits on  ATL-31  Design the session flow  (In Progress)",
				"Plan      none",
				"Created   2026-11-29T10:05:00Z",
				`UID       ${uid(42)}`,
				`Project   ATL  Atlas  ${tilded("dev", "atlas")}`,
				`File      .shipfr/issues/ATL-42-add-email-sign-in.md  ${revision.slice(0, 19)}`,
				"",
				"Acceptance criteria  0/2 checked (self-reported)",
				"  [ ]   A code sent to the address signs the person in. (no ID)",
				"  [ ]   A used or expired code is refused. (no ID)",
				"",
				"Problems",
				"  note    line 23  `reviewer` is not a ShipFR key; it is kept as written. Third-party data belongs under `extensions`. (metadata.unknown_key)",
				"  note    line 35  An item under Acceptance criteria has no ID such as AC-1, so commands can't name it; it still counts by its box. (criteria.missing_id)",
				"  note    line 36  An item under Acceptance criteria has no ID such as AC-1, so commands can't name it; it still counts by its box. (criteria.missing_id)",
				"",
				"  ## Goal",
				"",
				"  People sign in to Atlas with an email address and a one-time code.",
				"",
				"  ## Acceptance criteria",
				"",
				"  - [ ] A code sent to the address signs the person in.",
				"  - [ ] A used or expired code is refused.",
				"",
				"  ## Notes",
				"",
				"  The body is free Markdown. ShipFR v1 gives its headings no meaning and never rewrites it:",
				"",
				"  ```yaml",
				"  ---",
				"  status: done",
				"  ---",
				"  ```",
				"",
			].join("\n"),
			stderr: "",
		});
		expect(json.data.issue).toMatchObject({
			uid: uid(42),
			id: "ATL-42",
			status: "todo",
			estimate: { value: 3, unit: "points" },
			blocked_by: [uid(31)],
			state: "ok",
			valid: true,
		});
		expect(json.data.issue.body).toContain("## Goal");
		expect(json.data.blockers).toStrictEqual([
			{
				uid: uid(31),
				resolved: true,
				id: "ATL-31",
				title: "Design the session flow",
				status: "in_progress",
			},
		]);
	});

	it.each([["atl-42"], [uid(42)], [uid(42).toUpperCase()]])("finds %s", async (ref) => {
		const { m, atlas } = await registered();
		const json = success<IssueShow>(await m.run(["issue", "show", ref, "--json"], atlas));
		expect(json.data.issue.id).toBe("ATL-42");
	});

	it("works from another folder with --project", async () => {
		const { m } = await registered();
		const run = await m.run(["--project", "MSY", "issue", "show", "MSY-13"]);
		expect(run.code).toBe(0);
		expect(run.stdout).toContain("Waits on  MSY-14  Waits on MSY-13  (Review)");
		// A hand-made cycle: MSY-14 waits on MSY-13 too, so it is listed both ways and flagged.
		expect(run.stdout).toContain("Blocks    MSY-14  Waits on MSY-13  (Review)");
		expect(run.stdout).toContain("(link.cycle)");
	});

	it("fails for a readable ID two files share, listing both UIDs, with exit 4", async () => {
		const { m, messy } = await registered();
		const run = await m.run(["issue", "show", "MSY-4"], messy);
		expect(run).toStrictEqual({
			code: 4,
			stdout: "",
			stderr: [
				"error: 2 files have the id MSY-4: .shipfr/issues/MSY-4-first.md, .shipfr/issues/MSY-4-second.md. (identity.ambiguous_id)",
				`  MSY-4  .shipfr/issues/MSY-4-first.md   ${uid(504)}`,
				`  MSY-4  .shipfr/issues/MSY-4-second.md  ${uid(514)}`,
				"hint: Show one by its UID. To resolve it, give one of them a new id.",
				"",
			].join("\n"),
		});
		const json = failed(await m.run(["issue", "show", "MSY-4", "--json"], messy));
		expect(json.error).toMatchObject({
			code: "identity.ambiguous_id",
			category: "ambiguous_issue",
		});
		expect((json.error.details.candidates as { uid: string }[]).map((c) => c.uid)).toStrictEqual([
			uid(504),
			uid(514),
		]);
		expect(
			success<IssueShow>(await m.run(["issue", "show", uid(514), "--json"], messy)).data.issue
				.title,
		).toBe("The other MSY-4");
	});

	it("shows an invalid file with its diagnostics and valid: false, exit 0", async () => {
		const { m, messy } = await registered();
		const run = await m.run(["issue", "show", "MSY-2"], messy);
		expect(run.code).toBe(0);
		expect(run.stdout).toContain(
			"State    invalid: shown as far as it reads, never written until fixed",
		);
		const json = success<IssueShow>(await m.run(["issue", "show", "MSY-2", "--json"], messy));
		expect(json.data.issue).toMatchObject({
			id: "MSY-2",
			state: "invalid",
			valid: false,
			status: null,
		});
		expect(json.data.issue.diagnostics).toHaveLength(11);
	});

	it("shows a file whose frontmatter can't be read by the ID its name starts with", async () => {
		const { m, messy } = await registered();
		const run = await m.run(["issue", "show", "msy-9"], messy);
		expect(run.code).toBe(0);
		expect(run.stdout).toContain("MSY-9-broken-yaml.md\nStatus   -\n");
		expect(run.stdout).toContain("(malformed.yaml)");
	});

	it("shows a newer-schema file read-only with valid: false, exit 0", async () => {
		const { m, messy } = await registered();
		const json = success<IssueShow>(await m.run(["issue", "show", "MSY-11", "--json"], messy));
		expect(json.data.issue).toMatchObject({ state: "read_only", valid: false });
		expect(json.data.issue.diagnostics.map((d) => d.code)).toStrictEqual([
			"validation.bad_value",
			"schema.unsupported",
		]);
		expect((await m.run(["issue", "show", "MSY-11"], messy)).stdout).toContain(
			"State    read-only: a newer schema, never written by this ShipFR",
		);
	});

	it("fails for an issue that isn't there with exit 3, and for a bad ref with exit 2", async () => {
		const { m, messy } = await registered();
		const missing = await m.run(["issue", "show", "MSY-99"], messy);
		expect(missing).toStrictEqual({
			code: 3,
			stdout: "",
			stderr:
				"error: No issue in MSY has the id MSY-99. (not_found.issue)\nhint: Run `shipfr issue list` to see the project's issues.\n",
		});
		expect((await m.run(["issue", "show", "foo"], messy)).code).toBe(2);
		expect((await m.run(["issue", "show"], messy)).code).toBe(2);
	});
});
