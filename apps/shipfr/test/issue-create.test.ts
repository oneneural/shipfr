import { existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { link, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { IssueCreate, IssueShow } from "@shipfr/contracts";
import type { FileOps } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { failed, fixtureBytes, machine, snapshot, success } from "./harness.ts";
import { tilded } from "./tilde.ts";

const ISSUES = ".shipfr/issues";
const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const NEW_UID = "019b3fa1-2ce8-7000-8000-aaaaaaaaaaa1";

/** A machine with Atlas registered; its highest issue is ATL-43. */
async function registered() {
	const m = machine();
	const atlas = m.project("atlas");
	await m.run(["project", "add"], atlas);
	return { m, atlas };
}

const names = (root: string): string[] => readdirSync(join(root, ISSUES)).sort();

const BODY = "\n## Goal\n\nBook the venue.\n\n```yaml\n---\nstatus: done\n---\n```\n";
const EVERY_FIELD = [
	"issue",
	"create",
	"--title",
	"Plan the offsite: day #1",
	"--status",
	"In Progress",
	"--priority",
	"URGENT",
	"--assignee",
	"yes",
	"--labels",
	"ops,no,#food",
	"--estimate",
	"1.5 days",
	"--due",
	"2026-12-15",
	"--body-file",
	"-",
];

describe("shipfr issue create", () => {
	it("creates the next issue from a folder inside the project and prints its ID, title, revision and file", async () => {
		const { m, atlas } = await registered();
		const before = names(atlas);
		const run = await m.run(
			["issue", "create", "--title", "Add a packing list"],
			join(atlas, "src"),
		);
		const name = "ATL-44-add-a-packing-list.md";
		const bytes = readFileSync(join(atlas, ISSUES, name));
		expect(bytes.equals(fixtureBytes(`create-expected/${name}`))).toBe(true);
		const show = success<IssueShow>(await m.run(["issue", "show", "ATL-44", "--json"], atlas));
		const revision = show.data.issue.revision ?? "";
		expect(run).toStrictEqual({
			code: 0,
			stdout: [
				`ATL  Atlas  ${tilded("dev", "atlas")}`,
				"",
				"Created ATL-44  Add a packing list",
				"Status    To Do",
				`Revision  ${revision.slice(0, "sha256:".length + 12)}`,
				`File      ${ISSUES}/${name}`,
				"",
			].join("\n"),
			stderr: "",
		});
		expect(names(atlas)).toStrictEqual([...before, name].sort());
		expect(show.data.issue).toMatchObject({
			uid: NEW_UID,
			id: "ATL-44",
			title: "Add a packing list",
			status: "todo",
			created_at: "2026-11-29T12:00:00Z",
			project_uid: ATLAS_UID,
			valid: true,
			diagnostics: [],
			body: "",
		});
	});

	it("takes every field and the body from standard input, and issue show reads them back as given", async () => {
		const { m, atlas } = await registered();
		const created = success<IssueCreate>(
			await m.run([...EVERY_FIELD, "--json"], atlas, undefined, BODY),
		);
		const name = "ATL-44-plan-the-offsite-day-1.md";
		const bytes = readFileSync(join(atlas, ISSUES, name));
		expect(bytes.equals(fixtureBytes(`create-expected/${name}`))).toBe(true);
		// LF only, no BOM, a final newline, and no H1 the body didn't have.
		expect(bytes.includes("\r")).toBe(false);
		expect(bytes[0]).toBe(0x2d);
		expect(bytes.toString("utf8")).not.toMatch(/^# /m);

		expect(created.command).toBe("issue.create");
		expect(created.meta.warnings).toStrictEqual([]);
		const show = success<IssueShow>(await m.run(["issue", "show", "ATL-44", "--json"], atlas));
		expect(created.data).toStrictEqual({ project: show.data.project, issue: show.data.issue });
		expect(show.data.issue).toMatchObject({
			title: "Plan the offsite: day #1",
			status: "in_progress",
			priority: "urgent",
			assignee: "yes",
			labels: ["ops", "no", "#food"],
			estimate: { value: 1.5, unit: "days" },
			due: "2026-12-15",
			body: BODY,
			valid: true,
			diagnostics: [],
		});
	});

	it("takes the body from a file, writing its CRLF line breaks as LF", async () => {
		const { m, atlas } = await registered();
		writeFileSync(join(m.home, "notes.md"), "One\r\nTwo\r\n");
		const run = await m.run(
			["issue", "create", "--title", "Notes", "--body-file", join(m.home, "notes.md"), "--json"],
			atlas,
		);
		expect(success<IssueCreate>(run).data.issue.body).toBe("One\nTwo\n");
		expect(readFileSync(join(atlas, ISSUES, "ATL-44-notes.md"), "utf8")).toMatch(
			/---\nOne\nTwo\n$/,
		);
	});

	it("creates .shipfr/issues/ in a project started with --init, beginning at 1", async () => {
		const m = machine();
		const demo = m.folder("dev/demo");
		await m.run(["project", "add", "--init", "--key", "DEMO"], demo);
		expect(existsSync(join(demo, ISSUES))).toBe(false);
		const run = await m.run(["issue", "create", "--title", "First issue", "--json"], demo);
		expect(success<IssueCreate>(run).data.issue).toMatchObject({
			id: "DEMO-1",
			file: `${ISSUES}/DEMO-1-first-issue.md`,
			valid: true,
		});
		expect(names(demo)).toStrictEqual(["DEMO-1-first-issue.md"]);
		const second = await m.run(["issue", "create", "--title", "東京"], demo);
		expect(second.code).toBe(0);
		expect(names(demo)).toStrictEqual(["DEMO-1-first-issue.md", "DEMO-2.md"]);
	});

	it.each([
		[["--title", ""], "title"],
		[["--title", " padded"], "title"],
		[["--title", "T", "--status", "doing"], "status"],
		[["--title", "T", "--priority", "p1"], "priority"],
		[["--title", "T", "--assignee", " "], "assignee"],
		[["--title", "T", "--labels", "a,a"], "labels"],
		[["--title", "T", "--estimate", "0 points"], "estimate"],
		[["--title", "T", "--estimate", "2 weeks"], "estimate"],
		[["--title", "T", "--due", "2026-02-30"], "due"],
		[["--title", "T", "--due", "tomorrow"], "due"],
		[["--title", "T", "--body-file", "missing.md"], "body"],
		[[], "title"],
	])("refuses %j with exit 2 and creates nothing", async (args, field) => {
		const { m } = await registered();
		const before = snapshot(m.home);
		const run = await m.run(["issue", "create", ...args, "--json"], join(m.home, "dev", "atlas"));
		expect(run.code).toBe(2);
		expect(failed(run).error.code).toBe("invalid_input");
		expect(run.stdout).toContain(field);
		expect(snapshot(m.home)).toStrictEqual(before);
	});

	it("counts every number in the folder: invalid, unparsable and unreadable files, ids and names", async () => {
		const m = machine();
		const messy = m.project("messy");
		await m.run(["project", "add"], messy);
		// MSY-8-renamed.md holds id MSY-80, the highest; archive/MSY-99 is in a subfolder, which v1 doesn't read.
		const first = success<IssueCreate>(
			await m.run(["issue", "create", "--title", "A", "--json"], messy),
		);
		expect(first.data.issue.id).toBe("MSY-81");
		// A symbolic link is unreadable, but its name still holds its number.
		symlinkSync(join(messy, "README.md"), join(messy, ISSUES, "MSY-200-link.md"));
		const second = success<IssueCreate>(
			await m.run(["issue", "create", "--title", "B", "--json"], messy),
		);
		expect(second.data.issue.id).toBe("MSY-201");
		expect(existsSync(join(messy, ISSUES, "MSY-201-b.md"))).toBe(true);
	});

	it("never overwrites a file that appears with the chosen name: it takes the next number", async () => {
		const { m, atlas } = await registered();
		const theirs = join(atlas, ISSUES, "ATL-44-race.md");
		const editorWins: FileOps = {
			open,
			rename,
			unlink,
			async link(from, to) {
				// An editor saves a file with the same name between ShipFR's scan and its write.
				if (to === theirs && !existsSync(theirs)) writeFileSync(theirs, "an editor's file\n");
				await link(from, to);
			},
		};
		const run = await m.run(["issue", "create", "--title", "Race", "--json"], atlas, editorWins);
		expect(success<IssueCreate>(run).data.issue.id).toBe("ATL-45");
		expect(readFileSync(theirs, "utf8")).toBe("an editor's file\n");
		expect(existsSync(join(atlas, ISSUES, "ATL-45-race.md"))).toBe(true);
		expect(names(atlas).filter((name) => name.startsWith("."))).toStrictEqual([]);
	});

	it("leaves no new or temporary file when the write fails, with exit 6", async () => {
		const { m, atlas } = await registered();
		const before = names(atlas);
		const fullDisk: FileOps = {
			async open(path, flags, mode) {
				const handle = await open(path, flags, mode);
				if (!path.endsWith(".tmp")) return handle;
				return {
					writeFile: async () => {
						throw Object.assign(new Error("ENOSPC: no space left on device, write"), {
							code: "ENOSPC",
						});
					},
					chmod: (mode) => handle.chmod(mode),
					sync: () => handle.sync(),
					close: () => handle.close(),
				};
			},
			rename,
			link,
			unlink,
		};
		const run = await m.run(["issue", "create", "--title", "Full", "--json"], atlas, fullDisk);
		expect(run.code).toBe(6);
		expect(failed(run).error).toMatchObject({ code: "io.failure" });
		expect(failed(run).error.message).toContain("ENOSPC");
		expect(names(atlas)).toStrictEqual(before);
	});

	it("refuses a project whose descriptor is not valid v1, exit 5, writing nothing", async () => {
		const { m, atlas } = await registered();
		const descriptor = join(atlas, ".shipfr", "project.md");
		writeFileSync(descriptor, readFileSync(descriptor, "utf8").replace('key: "ATL"', 'key: "atl"'));
		const before = snapshot(atlas);
		const run = await m.run(["issue", "create", "--title", "T", "--json"], atlas);
		expect(run.code).toBe(5);
		expect(failed(run).error.code).toBe("validation.failed");
		expect(snapshot(atlas)).toStrictEqual(before);
	});

	it("names the issue in another project with --project", async () => {
		const { m } = await registered();
		const run = await m.run([
			"issue",
			"create",
			"--title",
			"From home",
			"--project",
			"ATL",
			"--json",
		]);
		expect(success<IssueCreate>(run).data.issue.id).toBe("ATL-44");
	});
});
