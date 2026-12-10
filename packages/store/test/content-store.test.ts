import { execFileSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { holdFile } from "../../../test/held-file.ts";
import { skipped } from "../../../test/skips.ts";
import { spawns } from "../../../test/timeouts.ts";
import { createFileContentStore } from "../src/index.ts";
import { snapshot, tempFolder } from "./temp.ts";

// Windows has no named pipes in the file system, so there is nothing to wait on.
const NO_FIFO = process.platform === "win32" ? "Windows has no FIFOs (mkfifo)" : undefined;

const store = createFileContentStore();
const DESCRIPTOR =
	'---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-000000000001"\nkey: "ATL"\nname: "Atlas"\n---\n\nOverview.\n';

function project(): string {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr"));
	writeFileSync(join(root, ".shipfr", "project.md"), DESCRIPTOR);
	mkdirSync(join(root, "src", "deep"), { recursive: true });
	return root;
}

describe("reading", () => {
	it("resolves folders to real paths, and anything else to null", async () => {
		const root = project();
		symlinkSync(join(root, "src"), join(root, "link"));
		expect(await store.resolveDirectory(root, "link/deep")).toBe(join(root, "src", "deep"));
		expect(await store.resolveDirectory("/", root)).toBe(root);
		expect(await store.resolveDirectory(root, "missing")).toBeNull();
		expect(await store.resolveDirectory(root, ".shipfr/project.md")).toBeNull();
	});

	it("says whether a folder is at a path relative to the root (SHIP-364.3)", async () => {
		const root = project();
		expect(await store.folderExists(root, "src")).toBe(true);
		expect(await store.folderExists(root, "src/deep")).toBe(true);
		expect(await store.folderExists(root, "missing")).toBe(false);
		expect(await store.folderExists(root, ".shipfr/project.md")).toBe(false);
		expect(await store.folderExists(root, ".shipfr/project.md/below")).toBe(false);
	});

	it("finds the nearest project root at or above a folder", async () => {
		const root = project();
		expect(await store.findProjectRoot(join(root, "src", "deep"))).toBe(root);
		expect(await store.findProjectRoot(root)).toBe(root);
		expect(await store.findProjectRoot(tempFolder())).toBeNull();
	});

	it("ignores a .shipfr/project.md that is a folder", async () => {
		const root = tempFolder();
		mkdirSync(join(root, ".shipfr", "project.md"), { recursive: true });
		expect(await store.findProjectRoot(root)).toBeNull();
		expect(await store.readDescriptor(root)).toMatchObject({ kind: "unreadable" });
	});

	it("reads the descriptor's parse result", async () => {
		const read = await store.readDescriptor(project());
		expect(read).toMatchObject({
			kind: "read",
			source: { ok: true, data: { key: "ATL" }, body: "\nOverview.\n" },
		});
	});

	it("reports a missing descriptor", async () => {
		expect(await store.readDescriptor(tempFolder())).toStrictEqual({ kind: "missing" });
		expect(await store.readDescriptor("/nonexistent/shipfr/test")).toStrictEqual({
			kind: "missing",
		});
	});

	it("refuses a descriptor over 1 MiB", async () => {
		const root = project();
		writeFileSync(join(root, ".shipfr", "project.md"), `${DESCRIPTOR}${"x".repeat(1024 * 1024)}`);
		expect(await store.readDescriptor(root)).toMatchObject({ kind: "unreadable" });
	});

	it("never changes a byte, mtime or entry", async () => {
		const root = project();
		const before = snapshot(root);
		await store.resolveDirectory(root, "src");
		await store.findProjectRoot(join(root, "src", "deep"));
		await store.readDescriptor(root);
		await store.readDescriptor(join(root, "src"));
		expect(snapshot(root)).toStrictEqual(before);
	});
});

describe("reading issue files", () => {
	const ISSUE = '---\nschema_version: 1\nid: "ATL-1"\n---\n\nBody.\n';

	function withIssues(): string {
		const root = project();
		const issues = join(root, ".shipfr", "issues");
		mkdirSync(join(issues, "archive"), { recursive: true });
		writeFileSync(join(issues, "ATL-2-two.md"), ISSUE);
		writeFileSync(join(issues, "ATL-1-one.md"), ISSUE);
		writeFileSync(join(issues, "notes.txt"), "not an issue");
		writeFileSync(join(issues, "README.MD"), "not lowercase .md");
		writeFileSync(join(issues, ".ATL-1-one.md"), "an editor's lock file");
		writeFileSync(join(issues, "archive", "ATL-9.md"), ISSUE);
		symlinkSync(join(root, "src"), join(issues, "ATL-3-link.md"));
		mkdirSync(join(issues, "ATL-4-folder.md"));
		return root;
	}

	it("lists the .md entries directly in .shipfr/issues, sorted, without dot files, subfolders or other files", async () => {
		expect(await store.listIssueFiles(withIssues())).toStrictEqual({
			kind: "read",
			names: ["ATL-1-one.md", "ATL-2-two.md", "ATL-3-link.md"],
		});
	});

	it("skips a subfolder in every record folder, whatever its name, never reading it as a file (ADR 0037 C8)", async () => {
		const root = withIssues();
		const lists = {
			issues: store.listIssueFiles,
			executions: store.listExecutionFiles,
			comments: store.listCommentFiles,
			"git-links": store.listGitLinkFiles,
			reviews: store.listReviewFiles,
			evidence: store.listEvidenceFiles,
			requests: store.listRequestFiles,
			controls: store.listControlFiles,
			milestones: store.listMilestoneFiles,
			epics: store.listEpicFiles,
			cycles: store.listCycleFiles,
			releases: store.listReleaseFiles,
			views: store.listViewFiles,
		};
		for (const [folder, list] of Object.entries(lists)) {
			const at = join(root, ".shipfr", folder);
			mkdirSync(join(at, "ATL-1-c1.md"), { recursive: true });
			writeFileSync(join(at, "ATL-2-c1.md"), ISSUE);
			const listed = await list.call(store, root);
			if (listed.kind !== "read" || listed.names.includes("ATL-1-c1.md")) {
				expect({ folder, listed }).toBeNull();
			}
			expect(listed).toMatchObject({ kind: "read" });
		}
		expect(await store.stampIssueFiles(root)).toMatchObject({
			kind: "read",
			files: [
				{ name: "ATL-1-one.md" },
				{ name: "ATL-2-c1.md" },
				{ name: "ATL-2-two.md" },
				{ name: "ATL-3-link.md" },
			],
		});
		expect(await store.stampCommentFiles(root)).toMatchObject({
			kind: "read",
			files: [{ name: "ATL-2-c1.md" }],
		});
	});

	it("lists nothing without an issues folder", async () => {
		expect(await store.listIssueFiles(project())).toStrictEqual({ kind: "read", names: [] });
	});

	it("reports an issues path that isn't a folder", async () => {
		const root = project();
		writeFileSync(join(root, ".shipfr", "issues"), "a file");
		expect(await store.listIssueFiles(root)).toStrictEqual({
			kind: "unreadable",
			message: "it is not a folder",
		});
	});

	it("reads an issue file's parse result", async () => {
		expect(await store.readIssueFile(withIssues(), "ATL-1-one.md")).toMatchObject({
			kind: "read",
			source: { ok: true, data: { id: "ATL-1" }, body: "\nBody.\n" },
		});
	});

	it("reads an issue file's modification time with its bytes, never changing it", async () => {
		const root = withIssues();
		const file = join(root, ".shipfr", "issues", "ATL-1-one.md");
		const at = new Date("2026-11-28T10:20:30.456Z");
		utimesSync(file, at, at);
		expect(await store.readIssueFile(root, "ATL-1-one.md")).toMatchObject({
			kind: "read",
			modifiedAt: "2026-11-28T10:20:30.456Z",
		});
		expect(await store.readIssueFile(root, "ATL-1-one.md")).toMatchObject({
			modifiedAt: "2026-11-28T10:20:30.456Z",
		});
	});

	it("doesn't follow symbolic links, and reports entries that aren't regular files", async () => {
		const root = withIssues();
		const file = join(root, "src", "real.md");
		writeFileSync(file, ISSUE);
		symlinkSync(file, join(root, ".shipfr", "issues", "ATL-5-file-link.md"));
		const link = {
			kind: "unreadable",
			message: "it is a symbolic link, which ShipFR doesn't follow here",
		};
		expect(await store.readIssueFile(root, "ATL-3-link.md")).toStrictEqual(link);
		expect(await store.readIssueFile(root, "ATL-5-file-link.md")).toStrictEqual(link);
		expect(await store.readIssueFile(root, "ATL-4-folder.md")).toStrictEqual({
			kind: "unreadable",
			message: "it is not a regular file",
		});
	});

	it("finds the issue files whose bytes hold a string, without following links or reading other entries", async () => {
		const root = withIssues();
		const file = join(root, "src", "real.md");
		writeFileSync(file, ISSUE);
		symlinkSync(file, join(root, ".shipfr", "issues", "ATL-5-file-link.md"));
		writeFileSync(
			join(root, ".shipfr", "issues", "ATL-6-six.md"),
			`${ISSUE}\nNames 019b3fa1-2ce8.\n`,
		);
		writeFileSync(join(root, "src", "other.md"), "Names 019b3fa1-2ce8.");
		symlinkSync(join(root, "src", "other.md"), join(root, ".shipfr", "issues", "ATL-7-link.md"));
		expect(await store.findIssueFiles(root, "019b3fa1-2ce8")).toStrictEqual({
			kind: "read",
			names: ["ATL-6-six.md"],
		});
		const all = await store.findIssueFiles(root, "Body.");
		expect(all.kind === "read" && all.names).not.toContain("ATL-5-file-link.md");
		expect(all.kind === "read" && all.names).not.toContain("ATL-4-folder.md");
		expect(await store.findIssueFiles(root, "no such text")).toStrictEqual({
			kind: "read",
			names: [],
		});
		expect(await store.findIssueFiles(project(), "Body.")).toStrictEqual({
			kind: "read",
			names: [],
		});
	});

	it("reports a file over 1 MiB, or one it may not read, as unreadable", spawns, async () => {
		const root = withIssues();
		const issues = join(root, ".shipfr", "issues");
		writeFileSync(join(issues, "ATL-6-big.md"), `${ISSUE}${"x".repeat(1024 * 1024)}`);
		const size = Buffer.byteLength(`${ISSUE}${"x".repeat(1024 * 1024)}`);
		expect(await store.readIssueFile(root, "ATL-6-big.md")).toStrictEqual({
			kind: "unreadable",
			message: "it is larger than document_bytes (1,048,576 bytes)",
			limit: {
				limit: "document_bytes",
				max: 1024 * 1024,
				size,
				path: ".shipfr/issues/ATL-6-big.md",
			},
		});
		const locked = join(issues, "ATL-7-locked.md");
		writeFileSync(locked, ISSUE);
		// A file it may not read: on Windows one another program holds open without sharing (EBUSY), as `chmod` can't
		// take away reading there; elsewhere mode 0000 (EACCES).
		const held = process.platform === "win32" ? await holdFile(locked, "None") : undefined;
		if (held === undefined) chmodSync(locked, 0o000);
		try {
			const read = await store.readIssueFile(root, "ATL-7-locked.md");
			// Root reads anything, so the refusal shows only for other users.
			if (process.getuid?.() !== 0) {
				expect(read).toMatchObject({
					kind: "unreadable",
					message: expect.stringContaining(held === undefined ? "EACCES" : "EBUSY"),
				});
			}
		} finally {
			if (held === undefined) chmodSync(locked, 0o644);
			await held?.release();
		}
	});

	it.skipIf(NO_FIFO !== undefined)(
		skipped(
			"never waits on a pipe named like an issue file or the descriptor: the read is synchronous",
			NO_FIFO,
		),
		async () => {
			const root = withIssues();
			execFileSync("mkfifo", [join(root, ".shipfr", "issues", "ATL-10-pipe.md")]);
			const notRegular = { kind: "unreadable", message: "it is not a regular file" };
			expect(await store.readIssueFile(root, "ATL-10-pipe.md")).toStrictEqual(notRegular);
			rmSync(join(root, ".shipfr", "project.md"));
			execFileSync("mkfifo", [join(root, ".shipfr", "project.md")]);
			expect(await store.readDescriptor(root)).toStrictEqual(notRegular);
		},
	);

	it("reports a file removed since the listing as missing", async () => {
		expect(await store.readIssueFile(withIssues(), "ATL-8-gone.md")).toStrictEqual({
			kind: "missing",
		});
	});

	it.each(["../project.md", "archive/ATL-9.md", ".ATL-1-one.md", ".."])(
		"refuses the name %s",
		async (name) => {
			expect(await store.readIssueFile(withIssues(), name)).toStrictEqual({
				kind: "unreadable",
				message: "it is not an issue file name",
			});
		},
	);

	it("never changes a byte, mtime or entry", async () => {
		const root = withIssues();
		const before = snapshot(root);
		const listed = await store.listIssueFiles(root);
		for (const name of listed.kind === "read" ? listed.names : []) {
			await store.readIssueFile(root, name);
		}
		await store.listIssueFiles(join(root, "src"));
		expect(snapshot(root)).toStrictEqual(before);
	});
});

describe("createDescriptor", () => {
	const fields = [
		{ key: "schema_version", value: 1, quote: false },
		{ key: "key", value: "ATL", quote: true },
	] as const;

	it("creates .shipfr/project.md and nothing else", async () => {
		const root = tempFolder();
		expect(await store.createDescriptor(root, fields)).toBe("created");
		expect(readFileSync(join(root, ".shipfr", "project.md"), "utf8")).toBe(
			'---\nschema_version: 1\nkey: "ATL"\n---\n',
		);
		expect(Object.keys(snapshot(root)).sort()).toStrictEqual([
			".",
			"./.shipfr",
			"./.shipfr/project.md",
		]);
	});

	it("never overwrites an existing descriptor", async () => {
		const root = project();
		const before = readFileSync(join(root, ".shipfr", "project.md"));
		expect(await store.createDescriptor(root, fields)).toBe("exists");
		expect(readFileSync(join(root, ".shipfr", "project.md"))).toStrictEqual(before);
		expect(Object.keys(snapshot(join(root, ".shipfr"))).sort()).toStrictEqual([
			".",
			"./project.md",
		]);
	});

	it("keeps other files in an existing .shipfr folder", async () => {
		const root = tempFolder();
		mkdirSync(join(root, ".shipfr", "issues"), { recursive: true });
		expect(await store.createDescriptor(root, fields)).toBe("created");
		expect(Object.keys(snapshot(join(root, ".shipfr"))).sort()).toStrictEqual([
			".",
			"./issues",
			"./project.md",
		]);
	});

	it("reports a folder it can't write as io.failure and leaves nothing", async () => {
		const root = tempFolder();
		writeFileSync(join(root, ".shipfr"), "a file, not a folder");
		await expect(store.createDescriptor(root, fields)).rejects.toMatchObject({
			error: { code: "io.failure" },
		});
	});
});
