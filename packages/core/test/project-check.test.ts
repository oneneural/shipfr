import type { CheckedFile, Outcome, ProjectCheck } from "@shipfr/contracts";
import { parseSource, reviewSealMessage } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { checkProject, checkProjectFiles } from "../src/project-check.ts";
import { MemoryShipfrFiles } from "./archive-memory.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemorySeals,
	uid,
} from "./memory-ports.ts";

// Core's check of a whole project folder (ADR 0037): the cases the corpus can't hold, such as a file that can't be
// read, and that the check writes nothing. The corpus itself runs in conformance.test.ts.

const ROOT = "/work/atlas";

function folder(descriptor: string | { unreadable: string } | null) {
	const content = new MemoryContent().folder(ROOT);
	const files = new MemoryShipfrFiles();
	if (typeof descriptor === "string") {
		content.descriptor(ROOT, descriptor);
		files.set(".shipfr/project.md", descriptor);
	} else if (descriptor !== null) {
		content.unreadableDescriptors.set(ROOT, descriptor.unreadable);
		files.set(".shipfr/project.md", "unreadable");
	}
	return { content, files, seals: new MemorySeals() };
}

function ok(checked: Outcome<ProjectCheck>): ProjectCheck {
	if (!checked.ok) throw new Error(`${checked.error.code}: ${checked.error.message}`);
	return checked.value;
}

const brief = (file: CheckedFile) => [
	file.path,
	file.kind,
	file.state,
	file.diagnostics.map((d) => `${d.code}${d.key === undefined ? "" : ` ${d.key}`}`),
];

describe("checkProjectFiles", () => {
	it("is not_found.project for a folder without a descriptor", async () => {
		const checked = await checkProjectFiles(folder(null), ROOT);
		expect(checked.ok ? null : checked.error.code).toBe("not_found.project");
	});

	it("gives file.unreadable to an entry it can't read, and writes nothing", async () => {
		const ports = folder(descriptorText(ATLAS_UID, "ATL", "Atlas"));
		ports.content.issue(ROOT, "ATL-1-a.md", issueText(1));
		ports.content.issue(ROOT, "ATL-2-b.md", { unreadable: "it is a symbolic link" });
		const check = ok(await checkProjectFiles(ports, ROOT));
		expect(check.files.map(brief)).toStrictEqual([
			[".shipfr/issues/ATL-1-a.md", "issue", "valid", []],
			[".shipfr/issues/ATL-2-b.md", "issue", "invalid", ["file.unreadable"]],
			[".shipfr/project.md", "project", "valid", []],
		]);
		expect(ports.content.writes).toBe(0);
		expect(ports.content.issueWrites).toStrictEqual([]);
		expect(ports.content.issueCreates).toStrictEqual([]);
		expect(ports.content.descriptorWrites).toStrictEqual([]);
	});

	it("judges every file when the descriptor gives no uid, comparing no project_uid", async () => {
		for (const descriptor of [
			{ unreadable: "permission denied" },
			"---\nschema_version: 1\nkey: ATL\nname: Atlas\n",
			"---\nschema_version: 1\nuid: 42\nkey: ATL\nname: Atlas\n---\n",
			'---\nschema_version: 1\nuid: "Atlas"\nkey: ATL\nname: Atlas\n---\n',
		]) {
			const ports = folder(descriptor);
			ports.content.issue(ROOT, "ATL-1-a.md", issueText(1));
			ports.content.issue(ROOT, "ATL-2-b.md", issueText(2, { title: null }));
			const check = ok(await checkProjectFiles(ports, ROOT));
			const issues = check.files.filter((file) => file.kind === "issue").map(brief);
			expect(issues).toStrictEqual([
				[".shipfr/issues/ATL-1-a.md", "issue", "valid", []],
				[".shipfr/issues/ATL-2-b.md", "issue", "invalid", ["validation.missing_key title"]],
			]);
			expect(check.files.find((file) => file.kind === "project")?.state).toBe("invalid");
		}
	});

	it("says newer for a valid file with a newer schema_version", async () => {
		const ports = folder(descriptorText(ATLAS_UID, "ATL", "Atlas"));
		ports.content.issue(ROOT, "ATL-1-a.md", issueText(1, { schema_version: "2" }));
		ports.content.issue(ROOT, "ATL-2-b.md", issueText(2, { schema_version: "2", title: null }));
		const check = ok(await checkProjectFiles(ports, ROOT));
		expect(check.files.filter((file) => file.kind === "issue").map(brief)).toStrictEqual([
			[".shipfr/issues/ATL-1-a.md", "issue", "newer", ["schema.unsupported schema_version"]],
			[
				".shipfr/issues/ATL-2-b.md",
				"issue",
				"invalid",
				["validation.missing_key title", "schema.unsupported schema_version"],
			],
		]);
	});

	it("is io.failure when a folder can't be listed", async () => {
		const ports = folder(descriptorText(ATLAS_UID, "ATL", "Atlas"));
		ports.content.unlistable.set(ROOT, "permission denied");
		const checked = await checkProjectFiles(ports, ROOT);
		expect(checked.ok ? null : checked.error.code).toBe("io.failure");
	});

	it("judges a workflow file found only in the listing", async () => {
		const ports = folder(descriptorText(ATLAS_UID, "ATL", "Atlas"));
		ports.files.set(".shipfr/workflows/gone.md", "---\n");
		ports.content.workflow(ROOT, "odd.md", "no frontmatter\n");
		ports.files.set(".shipfr/workflows/odd.md", "no frontmatter\n");
		ports.files.set(".shipfr/workflows/notes.txt", "not a workflow\n");
		const check = ok(await checkProjectFiles(ports, ROOT));
		// A listed file gone before it is read is no file; one that is there is judged by every rule.
		expect(check.files.map(brief)).toStrictEqual([
			[".shipfr/project.md", "project", "valid", []],
			[".shipfr/workflows/odd.md", "workflow", "invalid", ["refused.no_frontmatter"]],
		]);
	});

	it("checks a review's seal through its port, as a read does", async () => {
		const ports = folder(descriptorText(ATLAS_UID, "ATL", "Atlas"));
		const review = (seal: string | null) =>
			[
				"---",
				"schema_version: 1",
				`uid: "${uid(311)}"`,
				"id: ATL-1-r1",
				`project_uid: "${ATLAS_UID}"`,
				`issue_uid: "${uid(1)}"`,
				"decision: reopened",
				"plan_revision: null",
				"move: { from: done, to: todo }",
				"actor: dana",
				"via: web",
				"created_at: 2026-12-01T09:00:00Z",
				...(seal === null ? [] : [`seal: "${seal}"`]),
				"---",
				"",
			].join("\n");
		const parsed = parseSource(new TextEncoder().encode(review(null)));
		if (!parsed.ok) throw new Error("not parsed");
		const seal = await ports.seals.seal(reviewSealMessage(parsed.data, parsed.body));
		ports.content.review(ROOT, "ATL-1-r1.md", review(seal));
		ports.content.review(
			ROOT,
			"ATL-1-r2.md",
			review(null).replace("ATL-1-r1", "ATL-1-r2").replace(uid(311), uid(312)),
		);
		const check = ok(await checkProjectFiles(ports, ROOT));
		expect(check.files.filter((file) => file.kind === "review").map(brief)).toStrictEqual([
			[".shipfr/reviews/ATL-1-r1.md", "review", "valid", []],
			[".shipfr/reviews/ATL-1-r2.md", "review", "valid", ["review.unverified"]],
		]);
	});

	it("judges a record it can't read, and a resolution without its request, on their own", async () => {
		const ports = folder(descriptorText(ATLAS_UID, "ATL", "Atlas"));
		ports.content.comment(ROOT, "ATL-1-c1.md", "it is a symbolic link", true);
		ports.content.requestFile(
			ROOT,
			"ATL-1-q1-resolution.md",
			[
				"---",
				"schema_version: 1",
				`uid: "${uid(342)}"`,
				"id: ATL-1-q1-resolution",
				`project_uid: "${ATLAS_UID}"`,
				`issue_uid: "${uid(1)}"`,
				`request_uid: "${uid(341)}"`,
				`request_revision: "sha256:${"7".repeat(64)}"`,
				"outcome: withdrawn",
				"actor: dana",
				"via: web",
				"created_at: 2026-12-01T09:00:00Z",
				"---",
				"",
			].join("\n"),
		);
		const check = ok(await checkProjectFiles(ports, ROOT));
		expect(check.files.filter((file) => file.kind !== "project").map(brief)).toStrictEqual([
			[".shipfr/comments/ATL-1-c1.md", "comment", "invalid", ["file.unreadable"]],
			[".shipfr/requests/ATL-1-q1-resolution.md", "request-resolution", "valid", []],
		]);
		// A record folder that can't be listed fails the check, as it fails the reads of that folder.
		ports.content.unlistableComments.set(ROOT, "permission denied");
		const checked = await checkProjectFiles(ports, ROOT);
		expect(checked.ok ? null : checked.error.code).toBe("io.failure");
	});
});

describe("checkProject", () => {
	it("counts the files in each state and the diagnostics of each severity, and names the folder", async () => {
		const ports = folder(descriptorText(ATLAS_UID, "ATL", "Atlas"));
		ports.content.issue(ROOT, "ATL-1-a.md", issueText(1));
		ports.content.issue(ROOT, "ATL-2-b.md", { unreadable: "it is a symbolic link" });
		const check = ok(await checkProject(ports, { cwd: ROOT }));
		expect(check.root).toBe(ROOT);
		expect(check.counts).toStrictEqual({
			files: 3,
			valid: 2,
			newer: 0,
			invalid: 1,
			errors: 1,
			warnings: 0,
			notes: 0,
		});
	});

	it("finds the project at or above the current folder, and checks exactly a folder it is given", async () => {
		const ports = folder(descriptorText(ATLAS_UID, "ATL", "Atlas"));
		ports.content.folder(`${ROOT}/src/app`);
		expect(ok(await checkProject(ports, { cwd: `${ROOT}/src/app` })).root).toBe(ROOT);
		expect(ok(await checkProject(ports, { cwd: "/work", path: "atlas" })).root).toBe(ROOT);
		// A folder given is the project itself: one inside it is not walked up from.
		const inside = await checkProject(ports, { cwd: ROOT, path: "src" });
		expect(inside.ok ? null : inside.error.code).toBe("not_found.project");
	});

	it("is not_found.project with no descriptor at or above, and invalid_input for no folder", async () => {
		const ports = folder(null);
		const none = await checkProject(ports, { cwd: ROOT });
		expect(none.ok ? null : [none.error.code, none.error.message]).toStrictEqual([
			"not_found.project",
			`No .shipfr/project.md at or above ${ROOT}.`,
		]);
		const missing = await checkProject(ports, { cwd: ROOT, path: "gone" });
		expect(missing.ok ? null : missing.error.code).toBe("invalid_input");
	});
});
