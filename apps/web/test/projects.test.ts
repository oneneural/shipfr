import type { Diagnostic, IssueListItem, WorkflowState } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	addInput,
	addPathProblem,
	archiveAction,
	archiveRefusal,
	copyQuestionOf,
	createInput,
	createsNote,
	defaultFolder,
	folderProblem,
	joinPath,
	keyProblem,
	lostNotice,
	projectProblem,
	projectStats,
	refusalOf,
	unchangedNotice,
} from "../src/projects.ts";

const state = (slug: string, category: WorkflowState["category"]): WorkflowState =>
	({ slug, label: slug, category, next: "any", requires: [] }) as unknown as WorkflowState;
const STATES = [
	state("backlog", "backlog"),
	state("todo", "unstarted"),
	state("in_progress", "started"),
	state("done", "done"),
	state("canceled", "canceled"),
];
const issue = (status: string | null, updated_at: string | null): IssueListItem =>
	({ status, updated_at }) as IssueListItem;

describe("projectStats", () => {
	it("counts every issue not done or canceled as open, and gives the newest change", () => {
		expect(
			projectStats({
				states: STATES,
				issues: [
					issue("backlog", "2026-12-01T10:00:00Z"),
					issue("in_progress", "2026-12-04T09:30:00Z"),
					issue("done", "2026-12-05T08:00:00Z"),
					issue("canceled", null),
					issue("todo", "2026-12-03T00:00:00Z"),
				],
			}),
		).toStrictEqual({ open: 3, lastChange: "2026-12-05T08:00:00Z" });
	});

	it("counts an issue with no status, or one the workflow lacks, as open", () => {
		expect(
			projectStats({ states: STATES, issues: [issue(null, null), issue("triage", "nonsense")] }),
		).toStrictEqual({ open: 2, lastChange: null });
	});

	it("gives none for a project with no issues", () => {
		expect(projectStats({ states: STATES, issues: [] })).toStrictEqual({
			open: 0,
			lastChange: null,
		});
	});
});

const project = (state: "ok" | "missing" | "invalid" | "read_only", diagnostics: Diagnostic[]) => ({
	state,
	diagnostics,
	key: "ATL",
	path: "/home/dana/dev/atlas",
});

describe("projectProblem", () => {
	it("has none for an ok project", () => {
		expect(projectProblem(project("ok", []))).toBeNull();
	});

	it("says a missing project's folder is gone and gives relocate, without repeating its line", () => {
		const problem = projectProblem(
			project("missing", [
				{
					code: "registry.project_missing",
					severity: "error",
					message:
						"There is no .shipfr/project.md at /home/dana/dev/atlas. The folder was moved, deleted or is not mounted. If it moved, run `shipfr project relocate` in its new folder.",
				},
			]),
		);
		expect(problem).toStrictEqual({
			message:
				"There is no .shipfr/project.md at /home/dana/dev/atlas. The folder was moved, deleted or is not mounted.",
			fix: "If it moved, run this in its new folder. If it was deleted, put it back.",
			command: "shipfr project relocate",
		});
	});

	it("also offers to unregister a missing project by its UID, deleting no file (SHIP-300.7)", () => {
		const problem = projectProblem({
			...project("missing", [
				{ code: "registry.project_missing", severity: "error", message: "There is no project." },
			]),
			uid: "019b3fa1-2ce8-7000-8000-000000000001",
		});
		expect(problem?.fix).toBe(
			"If it moved, run this in its new folder. If it was deleted, put it back, or forget it with `shipfr project unregister 019b3fa1-2ce8-7000-8000-000000000001` (no file is deleted).",
		);
		expect(problem?.command).toBe("shipfr project relocate");
	});

	it("offers no relocate for a folder that can't be read", () => {
		const problem = projectProblem(
			project("missing", [
				{ code: "registry.project_unreadable", severity: "error", message: "EACCES" },
			]),
		);
		expect(problem?.command).toBeNull();
	});

	it("gives an invalid project's first error with its line, and the command that lists every one", () => {
		const problem = projectProblem(
			project("invalid", [
				{ code: "metadata.unknown_key", severity: "note", message: "kept as written" },
				{
					code: "schema.unsupported",
					severity: "error",
					message: "key must be 2 to 10 characters",
					line: 4,
				},
			] as Diagnostic[]),
		);
		expect(problem).toMatchObject({
			message: "key must be 2 to 10 characters (line 4)",
			command: "shipfr project show ATL",
		});
	});

	it("names an invalid project by its path when its key isn't one, quoted when it must be", () => {
		const bad = { ...project("invalid", []), key: "brk!" };
		expect(projectProblem(bad)?.command).toBe("shipfr project show /home/dana/dev/atlas");
		expect(projectProblem({ ...bad, path: "/home/dana/my trips" })?.command).toBe(
			"shipfr project show '/home/dana/my trips'",
		);
	});

	it("names a project by its UID, and says no path, to a page that isn't told its folder (ADR 0034)", () => {
		const hidden = { ...project("invalid", []), key: "brk!", path: "", uid: "019b3fa1-0001" };
		expect(projectProblem(hidden)?.command).toBe("shipfr project show 019b3fa1-0001");
		const { uid: _uid, ...noUid } = hidden;
		expect(projectProblem(noUid)?.command).toBe("shipfr project show <folder>");
		expect(projectProblem({ ...project("missing", []), path: "" })?.message).toBe(
			"There is no project in its folder.",
		);
	});

	it("says a read-only project needs a newer ShipFR", () => {
		expect(projectProblem(project("read_only", []))?.fix).toBe("Update ShipFR to edit it.");
	});
});

describe("the new-project form", () => {
	it("checks a key as core does", () => {
		expect(keyProblem("ATL")).toBeNull();
		expect(keyProblem("A1B2C3D4E5")).toBeNull();
		expect(keyProblem("")).toMatch(/Give it a key/);
		for (const bad of ["A", "atl", "1AB", "ABCDEFGHIJK", "AT-L"])
			expect(keyProblem(bad)).not.toBeNull();
	});

	it("defaults the folder to the name's slug, else the key in lowercase", () => {
		expect(defaultFolder("Atlas Trips", "ATL")).toBe("atlas-trips");
		expect(defaultFolder("Café Ünder", "CAF")).toBe("cafe-under");
		expect(defaultFolder("", "ATL")).toBe("atl");
		expect(defaultFolder("!!!", "ATL")).toBe("atl");
		expect(defaultFolder(`${"word ".repeat(12)}`, "W").length).toBeLessThanOrEqual(50);
	});

	it("takes one folder name inside the home and nothing else", () => {
		expect(folderProblem("atlas")).toBeNull();
		expect(folderProblem("")).toBeNull();
		for (const bad of ["../atlas", "a/b", "a\\b", ".hidden", "..", "x".repeat(65)]) {
			expect(folderProblem(bad), bad).not.toBeNull();
		}
	});

	it("sends the name and folder only when typed", () => {
		expect(createInput({ key: "ATL", name: " ", folder: "" })).toStrictEqual({ key: "ATL" });
		expect(createInput({ key: "ATL", name: "Atlas ", folder: " atlas" })).toStrictEqual({
			key: "ATL",
			name: "Atlas",
			folder: "atlas",
		});
	});

	it("puts each refusal under its field", () => {
		expect(refusalOf({ code: "conflict.key_taken", message: "taken" }).field).toBe("key");
		expect(refusalOf({ code: "conflict.folder_exists", message: "exists" })).toMatchObject({
			field: "folder",
			hint: expect.stringContaining("Add a folder"),
		});
		expect(
			refusalOf({ code: "invalid_input", message: "bad", details: { folder: "../x" } }).field,
		).toBe("folder");
		expect(refusalOf({ code: "invalid_input", message: "bad", details: { name: "" } }).field).toBe(
			"name",
		);
		expect(
			refusalOf({ code: "invalid_input", message: "no home", details: { reason: "not_a_folder" } })
				.field,
		).toBe("form");
		expect(refusalOf({ code: "service.unavailable", message: "down" }).field).toBe("form");
	});

	it("joins a folder to the home", () => {
		expect(joinPath("/home/dana/ShipFR", "atlas")).toBe("/home/dana/ShipFR/atlas");
		expect(joinPath("/home/dana/ShipFR/", "atlas")).toBe("/home/dana/ShipFR/atlas");
		expect(joinPath("C:\\Users\\dana\\ShipFR", "atlas")).toBe("C:\\Users\\dana\\ShipFR\\atlas");
	});

	it("says what the form creates, with no path when a page on the network is told none", () => {
		expect(createsNote("/home/dana/ShipFR", "atlas")).toStrictEqual({
			kind: "path",
			path: "/home/dana/ShipFR/atlas",
		});
		expect(createsNote("", "atlas")).toStrictEqual({
			kind: "words",
			text: "Creates atlas inside the ShipFR home.",
		});
		expect(createsNote(null, "atlas")).toStrictEqual({
			kind: "words",
			text: "Creates atlas inside the ShipFR home.",
		});
		expect(createsNote("", "")).toStrictEqual({
			kind: "words",
			text: "One folder name, made inside the ShipFR home.",
		});
	});
});

describe("archiving from the projects page (SHIP-301)", () => {
	const ARCHIVED = { archived_at: "2026-12-05T10:00:00Z" };
	const ACTIVE = { archived_at: null };

	it("offers Archive on an active project and Unarchive on an archived one", () => {
		expect(archiveAction(ACTIVE)).toMatchObject({ change: "archive", label: "Archive" });
		// A service older than archiving sends no archived_at: the project is active.
		expect(archiveAction({})).toMatchObject({ change: "archive" });
		expect(archiveAction(ARCHIVED)).toMatchObject({ change: "unarchive", label: "Unarchive" });
		expect(archiveAction(ACTIVE).description).toContain("Its files stay as they are");
	});

	it("says a change someone else had made already is so, and shows a refusal in the service's words", () => {
		expect(unchangedNotice("archive", "Atlas")).toStrictEqual({
			tone: "note",
			message: "Atlas was already archived.",
			hint: null,
		});
		expect(unchangedNotice("unarchive", "Atlas").message).toBe("Atlas was already unarchived.");
		expect(
			archiveRefusal({
				message: "ATL has a live claim, so ShipFR won't archive it.",
				hint: "Let the holders release them.",
			}),
		).toStrictEqual({
			tone: "refused",
			message: "ATL has a live claim, so ShipFR won't archive it.",
			hint: "Let the holders release them.",
		});
		expect(archiveRefusal({ message: "No." }).hint).toBeNull();
	});

	it("after a lost answer, says nothing when the projects show it done, and says it may not be otherwise", () => {
		expect(lostNotice("archive", "Atlas", ARCHIVED)).toBeNull();
		expect(lostNotice("unarchive", "Atlas", ACTIVE)).toBeNull();
		expect(lostNotice("archive", "Atlas", ACTIVE)).toMatchObject({
			tone: "refused",
			message: "ShipFR didn't answer, so Atlas may not have been archived.",
		});
		expect(lostNotice("unarchive", "Atlas", undefined)?.message).toContain(
			"may not have been unarchived",
		);
	});
});

describe("adding a folder from a page (ADR 0034)", () => {
	it("asks for a whole path, since a page has no folder of its own", () => {
		expect(addPathProblem("")).toBe("Give the folder's path.");
		expect(addPathProblem("~/dev/atlas")).toContain("~");
		expect(addPathProblem("dev/atlas")).toContain("whole path");
		expect(addPathProblem(" /home/dana/atlas ")).toBeNull();
		expect(addPathProblem("C:\\Users\\dana\\atlas")).toBeNull();
		expect(addPathProblem("\\\\server\\share\\atlas")).toBeNull();
	});

	it("reads the copy question from project.copy_found, and nothing from another refusal", () => {
		const details = {
			uid: "01a2",
			key: "ATL",
			registered_path: "/a/atlas",
			path: "/b/atlas",
			revision: "sha256:abcdef012345",
		};
		expect(copyQuestionOf({ code: "project.copy_found", message: "copy", details })).toStrictEqual({
			uid: "01a2",
			key: "ATL",
			registeredPath: "/a/atlas",
			path: "/b/atlas",
			revision: "sha256:abcdef012345",
			differs: null,
		});
		const differs = { paths: [".shipfr/issues/ATL-1-x.md"], more: 0 };
		expect(
			copyQuestionOf({
				code: "project.copy_found",
				message: "copy",
				details: { ...details, differs },
			})?.differs,
		).toStrictEqual(differs);
		expect(
			copyQuestionOf({ code: "conflict.project_moved", message: "moved", details }),
		).toBeNull();
		expect(copyQuestionOf({ code: "project.copy_found", message: "copy" })).toBeNull();
	});

	it("sends the path from /, and the answer: attach, or fork with the copy's revision and a name if typed", () => {
		expect(addInput(" /b/atlas ")).toStrictEqual({ cwd: "/", path: "/b/atlas" });
		expect(addInput("/b/atlas", { copy: "attach" })).toStrictEqual({
			cwd: "/",
			path: "/b/atlas",
			copy: "attach",
		});
		expect(addInput("/b/atlas", { copy: "fork", revision: "sha256:abc", name: " " })).toStrictEqual(
			{
				cwd: "/",
				path: "/b/atlas",
				copy: "fork",
				expected_revision: "sha256:abc",
			},
		);
		expect(
			addInput("/b/atlas", { copy: "fork", revision: "sha256:abc", name: "Atlas 2" }),
		).toMatchObject({ name: "Atlas 2" });
	});
});
