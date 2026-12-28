import {
	chmodSync,
	existsSync,
	linkSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { link, open, rename, unlink } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { PortFailure } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { keptMode } from "../../../test/private.ts";
import { readOnlyFolder } from "../../../test/read-only-folder.ts";
import { skipped } from "../../../test/skips.ts";
import { createFileContentStore, createFileProjectLocks, type FileOps } from "../src/index.ts";
import { bind, failing } from "./failing-ops.ts";
import { QUEUED_LOCK, queues } from "./queued.ts";
import { snapshot, tempFolder } from "./temp.ts";

const ISSUE = [
	"﻿---",
	"schema_version: 1",
	'uid: "019b3fa1-2ce8-7000-8000-000000000042"',
	'id: "ATL-42"',
	'project_uid: "019b3fa1-2ce8-7000-8000-000000000001"',
	'title: "Add email sign-in"',
	"status: todo # set by hand",
	'created_at: "2026-11-29T10:05:00Z"',
	"---",
	"",
	"Body.",
	"",
].join("\r\n");
const NAME = "ATL-42-add-email-sign-in.md";
const PROJECT_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const isRoot = process.getuid?.() === 0;
const ROOT_WRITES = isRoot ? "root writes any file, in any folder" : undefined;

function project(text = ISSUE): { root: string; file: string; original: Buffer } {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr", "issues"), { recursive: true });
	const file = join(root, ".shipfr", "issues", NAME);
	writeFileSync(file, text);
	return { root, file, original: readFileSync(file) };
}

const edit = (original: Uint8Array, status: "done" | "review" = "done") => ({
	fields: [{ key: "status" as const, value: status }],
	expectedRevision: revisionOf(original),
});

/** The names in `.shipfr/issues/`, to show no temporary file is left. */
function entries(root: string): string[] {
	return readdirSync(join(root, ".shipfr", "issues")).sort();
}

async function ioFailureOf(run: Promise<unknown>): Promise<PortFailure> {
	try {
		await run;
	} catch (error) {
		if (error instanceof PortFailure) return error;
		throw error;
	}
	throw new Error("expected a PortFailure");
}

describe("a write stopped right before its file is put in place (SHIP-714)", () => {
	const stopped = new PortFailure({ code: "store.git_busy", message: "Git came" });
	const journal = (ready: () => void) => ({
		begin: async () => undefined,
		ready: async () => {
			ready();
			throw stopped;
		},
	});

	it("leaves the file, and no temporary file, with the new bytes written by then", async () => {
		const { root, file, original } = project();
		const store = createFileContentStore();
		let seen: string[] = [];
		const run = store.editIssueFields(
			root,
			NAME,
			edit(original),
			journal(() => {
				seen = entries(root);
			}),
		);
		expect(await ioFailureOf(run)).toBe(stopped);
		expect(seen).toHaveLength(2);
		expect(entries(root)).toStrictEqual([NAME]);
		expect(readFileSync(file).equals(original)).toBe(true);
	});

	it("leaves no new file either", async () => {
		const { root } = project();
		let seen: string[] = [];
		const run = createFileContentStore().createIssueFile(
			root,
			"ATL-43-new.md",
			{ fields: [{ key: "schema_version", value: 1 }], body: "" },
			journal(() => {
				seen = entries(root);
			}),
		);
		expect(await ioFailureOf(run)).toBe(stopped);
		// Both temporary files are there, and the name isn't yet.
		expect(seen).toHaveLength(3);
		expect(entries(root)).toStrictEqual([NAME]);
	});
});

describe("setting an issue's status on disk", () => {
	it("replaces only the status value, keeping the BOM, CRLF and comment", async () => {
		const { root, file, original } = project();
		const result = await createFileContentStore().editIssueFields(root, NAME, edit(original));
		const expected = Buffer.from(ISSUE.replace("status: todo #", "status: done #"));
		expect(readFileSync(file).equals(expected)).toBe(true);
		expect(result).toStrictEqual({
			kind: "written",
			revision: revisionOf(expected),
			edited: ["status"],
			body: null,
			modifiedAt: statSync(file).mtime.toISOString(),
		});
		expect(entries(root)).toStrictEqual([NAME]);
	});

	it("writes labels and the body in one atomic write, keeping the mode", async () => {
		const { root, file, original } = project();
		chmodSync(file, 0o640);
		const result = await createFileContentStore().editIssueFields(root, NAME, {
			fields: [{ key: "labels", value: ["a", "b"] }],
			body: "New\n",
			expectedRevision: revisionOf(original),
		});
		const expected = Buffer.from(
			ISSUE.replace(
				'created_at: "2026-11-29T10:05:00Z"\r\n',
				'created_at: "2026-11-29T10:05:00Z"\r\nlabels: [a, b]\r\n',
			).replace("---\r\n\r\nBody.\r\n", "---\r\nNew\r\n"),
		);
		expect(readFileSync(file).equals(expected)).toBe(true);
		expect(result).toStrictEqual({
			kind: "written",
			revision: revisionOf(expected),
			edited: ["labels"],
			body: "New\r\n",
			modifiedAt: statSync(file).mtime.toISOString(),
		});
		expect(statSync(file).mode & 0o777).toBe(keptMode(0o640));
		expect(entries(root)).toStrictEqual([NAME]);
	});

	it("refuses, untouched, an edit that would make the file larger than it reads", async () => {
		const { root, file, original } = project();
		const failure = await ioFailureOf(
			createFileContentStore().editIssueFields(root, NAME, {
				fields: [],
				body: "x".repeat(1024 * 1024),
				expectedRevision: revisionOf(original),
			}),
		);
		expect(failure.error.code).toBe("limit.exceeded");
		expect(failure.error.details).toMatchObject({
			limit: "document_bytes",
			max: 1024 * 1024,
			path: `.shipfr/issues/${NAME}`,
		});
		expect(failure.message).toContain(
			"more than document_bytes (1,048,576), so nothing was written",
		);
		expect(readFileSync(file).equals(original)).toBe(true);
		expect(entries(root)).toStrictEqual([NAME]);
	});

	it("writes several fields in one replace, inserting missing keys with the file's newline", async () => {
		const { root, file, original } = project();
		chmodSync(file, 0o640);
		const result = await createFileContentStore().editIssueFields(root, NAME, {
			fields: [
				{ key: "title", value: "Add passkey sign-in" },
				{ key: "priority", value: "high" },
				{ key: "due", value: "2026-12-31", quote: true },
			],
			expectedRevision: revisionOf(original),
		});
		const expected = Buffer.from(
			ISSUE.replace('"Add email sign-in"', '"Add passkey sign-in"').replace(
				'Z"\r\n---',
				'Z"\r\npriority: high\r\ndue: "2026-12-31"\r\n---',
			),
		);
		expect(readFileSync(file).equals(expected)).toBe(true);
		expect(result).toStrictEqual({
			kind: "written",
			revision: revisionOf(expected),
			edited: ["title", "priority", "due"],
			body: null,
			modifiedAt: statSync(file).mtime.toISOString(),
		});
		expect(statSync(file).mode & 0o7777).toBe(keptMode(0o640));
		expect(entries(root)).toStrictEqual([NAME]);
	});

	it.each([0o600, 0o640, 0o644, 0o755])("keeps the file's mode %s", async (mode) => {
		const { root, file, original } = project();
		chmodSync(file, mode);
		await createFileContentStore().editIssueFields(root, NAME, edit(original));
		expect(statSync(file).mode & 0o7777).toBe(keptMode(mode));
	});

	it("writes nothing when the bytes already hold the status", async () => {
		const { root, file, original } = project();
		const before = snapshot(root);
		const result = await createFileContentStore().editIssueFields(root, NAME, {
			fields: [{ key: "status", value: "todo" }],
			expectedRevision: revisionOf(original),
		});
		expect(result).toStrictEqual({ kind: "unchanged" });
		expect(snapshot(root)).toStrictEqual(before);
		expect(readFileSync(file).equals(original)).toBe(true);
	});

	it("is stale, writing nothing, when the bytes no longer have the expected revision", async () => {
		const { root, original } = project();
		const before = snapshot(root);
		const result = await createFileContentStore().editIssueFields(root, NAME, {
			fields: [{ key: "status", value: "done" }],
			expectedRevision: revisionOf(Buffer.from("something else")),
		});
		expect(result).toStrictEqual({ kind: "stale", currentRevision: revisionOf(original) });
		expect(snapshot(root)).toStrictEqual(before);
	});

	it("is stale, leaving the other program's bytes and no temporary file, when the file changes just before the rename", async () => {
		const { root, file, original } = project();
		const changed = Buffer.from(ISSUE.replace("Body.", "Edited in an editor."));
		let renames = 0;
		// The editor saves after ShipFR read the file and wrote its temporary copy.
		const opsThatRace: FileOps = {
			rename: async (from, to) => {
				renames += 1;
				await rename(from, to);
			},
			link,
			unlink,
			open: async (path, flags, mode) => {
				const handle = await open(path, flags, mode);
				if (!path.endsWith(".tmp")) return handle;
				return {
					...bind(handle),
					close: async () => {
						await handle.close();
						writeFileSync(file, changed);
					},
				};
			},
		};
		const result = await createFileContentStore({ fileOps: opsThatRace }).editIssueFields(
			root,
			NAME,
			edit(original),
		);
		expect(result).toStrictEqual({ kind: "stale", currentRevision: revisionOf(changed) });
		expect(renames).toBe(0);
		expect(readFileSync(file).equals(changed)).toBe(true);
		expect(entries(root)).toStrictEqual([NAME]);
	});

	it("returns missing for a file that is gone", async () => {
		const { root, original } = project();
		expect(
			await createFileContentStore().editIssueFields(root, "ATL-1-gone.md", edit(original)),
		).toStrictEqual({
			kind: "missing",
		});
	});

	it("refuses a status the splice can't change, writing nothing", async () => {
		const text = ISSUE.replace("status: todo # set by hand", "status: !!str todo");
		const { root, original } = project(text);
		const before = snapshot(root);
		const result = await createFileContentStore().editIssueFields(root, NAME, edit(original));
		expect(result).toMatchObject({
			kind: "refused",
			diagnostics: [{ code: "refused.value_tag", severity: "error", line: 7 }],
		});
		expect(snapshot(root)).toStrictEqual(before);
	});

	describe("refuses, untouched, a file a rename would damage or a person protected", () => {
		it("a symbolic link", async () => {
			const { root, original } = project();
			const elsewhere = join(root, "elsewhere.md");
			writeFileSync(elsewhere, ISSUE);
			symlinkSync(elsewhere, join(root, ".shipfr", "issues", "ATL-7-link.md"));
			const before = snapshot(root);
			const failure = await ioFailureOf(
				createFileContentStore().editIssueFields(root, "ATL-7-link.md", edit(original)),
			);
			expect(failure.error).toMatchObject({ code: "io.failure" });
			expect(failure.error.message).toContain("is a symbolic link");
			expect(snapshot(root)).toStrictEqual(before);
		});

		it("a file with another hard link", async () => {
			const { root, file, original } = project();
			linkSync(file, join(root, "other-name.md"));
			const before = snapshot(root);
			const failure = await ioFailureOf(
				createFileContentStore().editIssueFields(root, NAME, edit(original)),
			);
			expect(failure.error.message).toContain("has 2 hard links");
			expect(snapshot(root)).toStrictEqual(before);
		});

		it.skipIf(isRoot)(skipped("a file this user can't write", ROOT_WRITES), async () => {
			const { root, file, original } = project();
			chmodSync(file, 0o444);
			const before = snapshot(root);
			const failure = await ioFailureOf(
				createFileContentStore().editIssueFields(root, NAME, edit(original)),
			);
			expect(failure.error.message).toContain("is read-only for this user");
			expect(snapshot(root)).toStrictEqual(before);
		});

		it("a name that is not an issue file name", async () => {
			const { root, original } = project();
			const failure = await ioFailureOf(
				createFileContentStore().editIssueFields(root, "../project.md", edit(original)),
			);
			expect(failure.error.code).toBe("io.failure");
		});
	});

	it.skipIf(isRoot)(
		skipped(
			"reports io.failure for a read-only folder, with the old file and no temporary file",
			ROOT_WRITES,
		),
		async () => {
			const { root, file, original } = project();
			const writable = readOnlyFolder(join(root, ".shipfr", "issues"));
			try {
				const failure = await ioFailureOf(
					createFileContentStore().editIssueFields(root, NAME, edit(original)),
				);
				expect(failure.error).toMatchObject({ code: "io.failure", details: { path: file } });
				// Windows says EPERM where macOS and Linux say EACCES.
				expect(failure.error.message).toMatch(/^Could not write .*(EACCES|EPERM)/);
				expect(readFileSync(file).equals(original)).toBe(true);
				expect(entries(root)).toStrictEqual([NAME]);
			} finally {
				writable();
			}
		},
	);

	it.each([
		["opening the temporary file", "open"],
		["writing it (a full disk)", "writeFile"],
		["setting its mode", "chmod"],
		["flushing it", "sync"],
		["closing it", "close"],
		["renaming it over the file", "rename"],
	] as const)(
		"leaves the old file complete and no temporary file when %s fails",
		async (_what, step) => {
			const { root, file, original } = project();
			const result = createFileContentStore({ fileOps: failing(step) }).editIssueFields(
				root,
				NAME,
				edit(original),
			);
			const failure = await ioFailureOf(result);
			expect(failure.error).toMatchObject({
				code: "io.failure",
				details: { path: file, errno: "ENOSPC" },
			});
			expect(readFileSync(file).equals(original)).toBe(true);
			expect(entries(root)).toStrictEqual([NAME]);
		},
	);

	it("still reports the write when only the folder flush fails, as on Windows", async () => {
		const { root, file, original } = project();
		const ops = failing("folder-sync");
		const result = await createFileContentStore({ fileOps: ops }).editIssueFields(
			root,
			NAME,
			edit(original),
		);
		expect(result.kind).toBe("written");
		expect(readFileSync(file).toString()).toContain("status: done #");
		expect(entries(root)).toStrictEqual([NAME]);
	});
});

describe("project locks", () => {
	const UID = PROJECT_UID;

	it("creates locks/ with mode 0700 on first use and removes the lock file after", async () => {
		const data = join(tempFolder(), "data");
		const locks = createFileProjectLocks(data);
		let during = false;
		await locks.withProjectLock(UID, async () => {
			during = existsSync(join(data, "locks", `${UID}.lock`));
		});
		expect(during).toBe(true);
		expect(statSync(join(data, "locks")).mode & 0o777).toBe(keptMode(0o700));
		expect(readdirSync(join(data, "locks"))).toStrictEqual([]);
	});

	it("serialises two writers on one project", queues, async () => {
		const locks = createFileProjectLocks(join(tempFolder(), "data"), QUEUED_LOCK);
		const order: string[] = [];
		const work = (name: string) => async () => {
			order.push(`${name} in`);
			await new Promise((resolve) => setTimeout(resolve, 30));
			order.push(`${name} out`);
		};
		await Promise.all([
			locks.withProjectLock(UID, work("a")),
			locks.withProjectLock(UID, work("b")),
		]);
		// Either may go first, but never both at once.
		const first = order[0]?.slice(0, 1) === "a" ? "a" : "b";
		const second = first === "a" ? "b" : "a";
		expect(order).toStrictEqual([`${first} in`, `${first} out`, `${second} in`, `${second} out`]);
	});

	it("fails with store.locked while another live process holds the lock", async () => {
		const data = join(tempFolder(), "data");
		mkdirSync(join(data, "locks"), { recursive: true });
		writeFileSync(
			join(data, "locks", `${UID}.lock`),
			JSON.stringify({
				pid: process.ppid,
				host: hostname(),
				created_at: "2026-11-29T12:00:00Z",
				token: "x",
			}),
		);
		const locks = createFileProjectLocks(data, { timeoutMs: 50, retryMs: 10 });
		const failure = await ioFailureOf(locks.withProjectLock(UID, async () => "never"));
		expect(failure.error.code).toBe("store.locked");
	});

	it("refuses a lock name that is not a UID", async () => {
		const locks = createFileProjectLocks(join(tempFolder(), "data"));
		await expect(locks.withProjectLock("../escape", async () => 1)).rejects.toThrow(
			"not a project UID",
		);
	});
});
