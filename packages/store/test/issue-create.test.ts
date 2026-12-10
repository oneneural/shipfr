import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { link, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { NewIssueFile } from "@shipfr/core";
import { PortFailure } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createFileContentStore, type FileOps } from "../src/index.ts";
import { bind, failing, type Step } from "./failing-ops.ts";
import { snapshot, tempFolder } from "./temp.ts";

const NAME = "ATL-1-add-email-sign-in.md";
const FILE: NewIssueFile = {
	fields: [
		{ key: "schema_version", value: 1 },
		{ key: "uid", value: "019b3fa1-2ce8-7000-8000-000000000042", quote: true },
		{ key: "id", value: "ATL-1", quote: true },
		{ key: "project_uid", value: "019b3fa1-2ce8-7000-8000-000000000001", quote: true },
		{ key: "title", value: "Add email sign-in", quote: true },
		{ key: "status", value: "todo" },
		{ key: "created_at", value: "2026-11-29T10:05:00Z", quote: true },
		{ key: "labels", value: ["backend"] },
	],
	body: "Body.\n",
};
/** The real calls, as the store makes them. */
const real: FileOps = { open, rename, link, unlink };

const EXPECTED = [
	"---",
	"schema_version: 1",
	'uid: "019b3fa1-2ce8-7000-8000-000000000042"',
	'id: "ATL-1"',
	'project_uid: "019b3fa1-2ce8-7000-8000-000000000001"',
	'title: "Add email sign-in"',
	"status: todo",
	'created_at: "2026-11-29T10:05:00Z"',
	"labels:",
	"  - backend",
	"---",
	"Body.",
	"",
].join("\n");

/** A project folder with `.shipfr/` and, unless asked not to, `.shipfr/issues/`. */
function project(withIssues = true): string {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr", withIssues ? "issues" : ""), { recursive: true });
	return root;
}

const issues = (root: string): string => join(root, ".shipfr", "issues");

async function failureOf(run: Promise<unknown>): Promise<PortFailure> {
	try {
		await run;
	} catch (error) {
		if (error instanceof PortFailure) return error;
		throw error;
	}
	throw new Error("expected a PortFailure");
}

describe("creating an issue file on disk", () => {
	it("writes the new file, LF and without a BOM, and returns its revision", async () => {
		const root = project();
		const result = await createFileContentStore().createIssueFile(root, NAME, FILE);
		const bytes = readFileSync(join(issues(root), NAME));
		expect(bytes.toString("utf8")).toBe(EXPECTED);
		expect(result).toStrictEqual({ kind: "created", revision: revisionOf(bytes) });
		expect(readdirSync(issues(root))).toStrictEqual([NAME]);
		// One name: the file in place was never hard-linked (SHIP-11.6: macOS reports its delete).
		expect(statSync(join(issues(root), NAME)).nlink).toBe(1);
	});

	it("creates .shipfr/issues/ when it is missing", async () => {
		const root = project(false);
		await createFileContentStore().createIssueFile(root, NAME, FILE);
		expect(statSync(issues(root)).isDirectory()).toBe(true);
		expect(readdirSync(issues(root))).toStrictEqual([NAME]);
	});

	it("gives the file the usual mode for new files (0644 less the umask)", async () => {
		const root = project();
		await createFileContentStore().createIssueFile(root, NAME, FILE);
		const mode = statSync(join(issues(root), NAME)).mode & 0o777;
		// Windows keeps only the read-only attribute: a new, writable file reads back 0666.
		expect(mode).toBe(process.platform === "win32" ? 0o666 : 0o644 & ~process.umask());
	});

	it("never writes over an existing file: exists, with its bytes untouched and no temporary file", async () => {
		const root = project();
		const file = join(issues(root), NAME);
		writeFileSync(file, "a person's file\n");
		const before = statSync(file, { bigint: true });
		const result = await createFileContentStore().createIssueFile(root, NAME, FILE);
		expect(result).toStrictEqual({ kind: "exists" });
		// The folder's own mtime moves (a temporary file came and went); the person's file does not.
		expect(readFileSync(file, "utf8")).toBe("a person's file\n");
		expect(statSync(file, { bigint: true }).mtimeNs).toBe(before.mtimeNs);
		expect(readdirSync(issues(root))).toStrictEqual([NAME]);
	});

	it("fails with io.failure when .shipfr/issues is a file, leaving it as it is", async () => {
		const root = project(false);
		writeFileSync(issues(root), "not a folder\n");
		const before = snapshot(root);
		const failure = await failureOf(createFileContentStore().createIssueFile(root, NAME, FILE));
		expect(failure.error.code).toBe("io.failure");
		expect(snapshot(root)).toStrictEqual(before);
	});

	it("refuses a name that is not an issue file name", async () => {
		const root = project();
		for (const name of ["../project.md", ".ATL-1.md", "ATL-1.txt"]) {
			const failure = await failureOf(createFileContentStore().createIssueFile(root, name, FILE));
			expect(failure.error.code).toBe("io.failure");
		}
		expect(readdirSync(issues(root))).toStrictEqual([]);
		expect(existsSync(join(root, ".shipfr", "project.md"))).toBe(false);
	});

	it.each<Step>(["open", "writeFile", "sync", "close", "link"])(
		"leaves no new file and no temporary file when %s fails",
		async (step) => {
			const root = project();
			const failure = await failureOf(
				createFileContentStore({ fileOps: failing(step) }).createIssueFile(root, NAME, FILE),
			);
			expect(failure.error.code).toBe("io.failure");
			expect(failure.error.message).toMatch(/ENOSPC/);
			expect(readdirSync(issues(root))).toStrictEqual([]);
		},
	);

	it("removes the issues folder it made when the write fails", async () => {
		const root = project(false);
		await failureOf(
			createFileContentStore({ fileOps: failing("writeFile") }).createIssueFile(root, NAME, FILE),
		);
		expect(readdirSync(join(root, ".shipfr"))).toStrictEqual([]);
	});

	it("still reports the file when only the folder flush fails, as on Windows", async () => {
		const root = project();
		const result = await createFileContentStore({
			fileOps: failing("folder-sync"),
		}).createIssueFile(root, NAME, FILE);
		expect(result.kind).toBe("created");
		expect(readdirSync(issues(root))).toStrictEqual([NAME]);
	});

	it.each<Step>(["open", "writeFile", "sync", "close"])(
		"leaves no new file and no temporary file when %s fails for the second temporary file (the copy)",
		async (step) => {
			const root = project();
			const failure = await failureOf(
				createFileContentStore({ fileOps: failing(step, { temp: 2 }) }).createIssueFile(
					root,
					NAME,
					FILE,
				),
			);
			expect(failure.error.code).toBe("io.failure");
			expect(readdirSync(issues(root))).toStrictEqual([]);
		},
	);

	it("still reports the file, complete and with no temporary file, when the copy's rename fails", async () => {
		const root = project();
		const result = await createFileContentStore({ fileOps: failing("rename") }).createIssueFile(
			root,
			NAME,
			FILE,
		);
		expect(result.kind).toBe("created");
		expect(readFileSync(join(issues(root), NAME), "utf8")).toBe(EXPECTED);
		expect(readdirSync(issues(root))).toStrictEqual([NAME]);
	});

	it("never has a partial file under the name: after every call it is absent or complete", async () => {
		const root = project();
		const path = join(issues(root), NAME);
		const seen = new Set<string>();
		const look = (): void => {
			seen.add(existsSync(path) ? readFileSync(path, "utf8") : "<absent>");
		};
		const observed =
			<T>(run: () => Promise<T>) =>
			async (): Promise<T> => {
				const result = await run();
				look();
				return result;
			};
		const ops: FileOps = {
			async open(file, flags, mode) {
				const handle = bind(await real.open(file, flags, mode));
				look();
				return {
					writeFile: (data) => observed(() => handle.writeFile(data))(),
					chmod: (m) => observed(() => handle.chmod(m))(),
					sync: observed(() => handle.sync()),
					close: observed(() => handle.close()),
				};
			},
			rename: (from, to) => observed(() => real.rename(from, to))(),
			link: (from, to) => observed(() => real.link(from, to))(),
			unlink: (file) => observed(() => real.unlink(file))(),
		};
		await createFileContentStore({ fileOps: ops }).createIssueFile(root, NAME, FILE);
		expect([...seen].sort()).toStrictEqual(["<absent>", EXPECTED].sort());
		expect(readdirSync(issues(root))).toStrictEqual([NAME]);
	});

	it.each([
		["written in place", (path: string) => writeFileSync(path, "a person's edit\n")],
		[
			"replaced",
			(path: string) => {
				writeFileSync(`${path}.theirs`, "a person's edit\n");
				renameSync(`${path}.theirs`, path);
			},
		],
	])("keeps a file %s just after the link, dropping the copy", async (_how, change) => {
		const root = project();
		const path = join(issues(root), NAME);
		const ops: FileOps = {
			...real,
			async link(from, to) {
				await real.link(from, to);
				change(path);
			},
		};
		const result = await createFileContentStore({ fileOps: ops }).createIssueFile(root, NAME, FILE);
		expect(result.kind).toBe("created");
		expect(readFileSync(path, "utf8")).toBe("a person's edit\n");
		expect(readdirSync(issues(root))).toStrictEqual([NAME]);
	});
});
